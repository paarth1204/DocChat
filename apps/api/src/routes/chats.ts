import { Router } from "express";
import { z } from "zod";
import { requireAuth, type AuthedRequest } from "../auth/sessions.js";
import { toId } from "../db/repo.js";
import { h } from "../lib/http.js";
import { rateLimit } from "../lib/rateLimit.js";
import { answerQuestion } from "../rag/answer.js";
import { config } from "../config.js";
import * as S from "./serialize.js";
import { EmbeddingBusyError } from "../ai/embeddings.js";
import { getLlm } from "../ai/claude.js";

export const chatsRouter = Router();
chatsRouter.use(requireAuth);

chatsRouter.get(
  "/",
  h<AuthedRequest>(async (req, res) => {
    const projectId = toId(z.string().min(1).parse(req.query.projectId ?? ""));
    await req.repo.getProject(projectId);
    res.json({ chats: (await req.repo.listChats(projectId)).map(S.chat) });
  }),
);

chatsRouter.post(
  "/",
  h<AuthedRequest>(async (req, res) => {
    const { projectId } = z.object({ projectId: z.string().min(1, "Choose a project for this chat.") }).parse(req.body ?? {});
    const chat = await req.repo.createChat("New chat", toId(projectId));
    res.status(201).json({ chat: S.chat(chat) });
  }),
);

chatsRouter.get(
  "/:id",
  h<AuthedRequest>(async (req, res) => {
    const chat = await req.repo.getChat(toId(String(req.params.id)));
    const messages = await req.repo.listMessages(chat._id);
    const versionIds = [...new Map(messages.flatMap((m) => m.citations ?? []).map((c) => [c.versionId.toHexString(), c.versionId])).values()];
    const versions = await req.repo.versionsByIds(versionIds);
    const status = new Map(versions.map((v) => [v._id.toHexString(), v.status]));
    res.json({ chat: S.chat(chat), messages: messages.map((m) => S.message(m, status)) });
  }),
);

chatsRouter.delete(
  "/:id",
  h<AuthedRequest>(async (req, res) => {
    await req.repo.deleteChat(toId(String(req.params.id)));
    res.json({ ok: true });
  }),
);

/** Ask a question. Streams Server-Sent Events: status, delta, done | error. */
chatsRouter.post(
  "/:id/messages",
  rateLimit("ask", config.ASK_PER_MINUTE, 60, (req) => (req as AuthedRequest).user.id.toHexString()),
  h<AuthedRequest>(async (req, res) => {
    const { content } = z.object({ content: z.string().trim().min(1, "Ask a question.").max(4000) }).parse(req.body);
    const chat = await req.repo.getChat(toId(String(req.params.id)));
    const existing = await req.repo.listMessages(chat._id, 1);
    const userMsg = await req.repo.addMessage(chat._id, { role: "user", content });
    // First question: provisional title now, a short topic title once the light model replies
    // (awaited before the response ends, so the client's chat-list refresh sees it).
    let titled: Promise<void> = Promise.resolve();
    if (existing.length === 0) {
      await req.repo.touchChat(chat._id, content.slice(0, 80));
      titled = getLlm()
        .chatTitle(content)
        .then((t) => req.repo.touchChat(chat._id, t))
        .catch(() => undefined); // keep the provisional title
    } else await req.repo.touchChat(chat._id);
    await req.repo.touchProject(chat.projectId);

    res.status(200);
    res.setHeader("Content-Type", "text/event-stream; charset=utf-8");
    res.setHeader("Cache-Control", "no-cache, no-transform");
    res.setHeader("X-Accel-Buffering", "no");
    res.flushHeaders();
    const send = (event: string, data: unknown) => res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
    send("user", S.message(userMsg));

    try {
      const msg = await answerQuestion(req.repo, chat, content, (e) => {
        if (e.type === "delta") send("delta", { text: e.text });
        else if (e.type === "status") send("status", { status: e.status });
      });
      send("done", S.message(msg));
    } catch (err) {
      console.error("[chat] answer failed:", (err as Error).message);
      const busy = err instanceof EmbeddingBusyError;
      const msg = await req.repo.addMessage(chat._id, {
        role: "assistant",
        content: busy
          ? "Search is busy right now because too many questions came in at once. Wait a minute, then ask again."
          : "Something went wrong while answering. Please try again.",
        outcome: "error",
      });
      send("done", S.message(msg));
    } finally {
      await titled;
      res.end();
    }
  }),
);
