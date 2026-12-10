import request from "supertest";
import type { Express } from "express";
import { createApp } from "../src/app.js";
import { ensureIndexes, waitForSearchIndexes, collections } from "../src/db/mongo.js";
import { getEmbedder } from "../src/ai/embeddings.js";
import { makeSamplePdf } from "./fixtures/makeSamplePdf.js";

let app: Express | null = null;

export async function setupApp(): Promise<Express> {
  if (!app) {
    app = createApp();
    await ensureIndexes(() => getEmbedder().dims());
    await waitForSearchIndexes();
  }
  return app;
}

export type Agent = ReturnType<typeof request.agent>;

export async function newUser(app: Express, email: string): Promise<Agent> {
  const agent = request.agent(app);
  const r = await agent.post("/api/auth/signup").set("x-docchat", "1").send({ email, password: "a-long-test-password" });
  if (r.status !== 201) throw new Error(`signup failed: ${r.status} ${JSON.stringify(r.body)}`);
  return agent;
}

export async function upload(agent: Agent, opts: { fee?: string; title?: string; filename?: string; documentId?: string } = {}) {
  const pdf = await makeSamplePdf({ monthlyFee: opts.fee ?? "$49", title: opts.title });
  const req = agent.post("/api/uploads/direct").set("x-docchat", "1");
  if (opts.documentId) req.field("documentId", opts.documentId);
  const r = await req.attach("file", pdf, { filename: opts.filename ?? "agreement.pdf", contentType: "application/pdf" });
  if (r.status !== 201) throw new Error(`upload failed: ${r.status} ${JSON.stringify(r.body)}`);
  return r.body as { documentId: string; versionId: string; versionN: number };
}

export async function eventually<T>(fn: () => Promise<T | null | undefined | false>, timeoutMs = 60_000, label = "condition"): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  let last: unknown;
  while (Date.now() < deadline) {
    try {
      const v = await fn();
      if (v) return v as T;
    } catch (e) {
      last = e;
    }
    await new Promise((r) => setTimeout(r, 400));
  }
  throw new Error(`Timed out waiting for ${label}${last ? `: ${(last as Error).message}` : ""}`);
}

export async function waitReady(agent: Agent, documentId: string, versionId: string) {
  return eventually(
    async () => {
      const r = await agent.get(`/api/documents/${documentId}`);
      const v = (r.body.versions as { id: string; status: string; error: string | null }[] | undefined)?.find((x) => x.id === versionId);
      if (v?.status === "failed") throw new Error(`ingestion failed: ${v.error}`);
      return v?.status === "ready" ? r.body : null;
    },
    60_000,
    "document ready",
  );
}

export interface SseMessage {
  id: string;
  outcome: string;
  content: string;
  citations: { chunkId: string; documentId: string; versionId: string; citedText: string; superseded: boolean }[];
}

/** Sends a question and returns the final `done` message from the SSE stream. */
export async function ask(agent: Agent, chatId: string, content: string): Promise<SseMessage> {
  const r = await agent
    .post(`/api/chats/${chatId}/messages`)
    .set("x-docchat", "1")
    .send({ content })
    .buffer(true)
    .parse((res, cb) => {
      let data = "";
      res.on("data", (c: Buffer) => (data += c.toString()));
      res.on("end", () => cb(null, data));
    });
  const raw = r.body as string;
  const done = raw.split("\n\n").find((e) => e.startsWith("event: done"));
  if (!done) throw new Error(`no done event in: ${raw.slice(0, 300)}`);
  return JSON.parse(done.split("\n").find((l) => l.startsWith("data: "))!.slice(6)) as SseMessage;
}

export async function newChat(agent: Agent, documentIds?: string[]) {
  const r = await agent.post("/api/chats").set("x-docchat", "1").send(documentIds ? { documentIds } : {});
  return r;
}

/** Ask until search indexes have caught up with freshly written chunks. */
export async function askUntil(agent: Agent, chatId: string, q: string, ok: (m: SseMessage) => boolean) {
  return eventually(async () => {
    const m = await ask(agent, chatId, q);
    return ok(m) ? m : null;
  }, 60_000, `answer to "${q}"`);
}

export { collections };
