import { beforeAll, describe, expect, it } from "vitest";
import { existsSync } from "node:fs";
import path from "node:path";
import { ObjectId } from "mongodb";
import { setupApp, newUser, upload, waitReady, newChat, ask, askUntil, collections, type Agent } from "./helpers.js";
import { config } from "../src/config.js";

/** "When I delete something, I expect it to be gone." */
describe("hard delete", () => {
  let user: Agent;
  let doc: { documentId: string; versionId: string };
  let chatId: string;
  let fileKey: string;

  beforeAll(async () => {
    const app = await setupApp();
    user = await newUser(app, `delete-${Date.now()}@example.com`);
    doc = await upload(user, { filename: "to-delete.pdf" });
    await waitReady(user, doc.documentId, doc.versionId);
    chatId = (await newChat(user)).body.chat.id;
    await askUntil(user, chatId, "What is the termination notice period?", (m) => m.citations.length > 0);
    const c = await collections();
    fileKey = (await c.versions.findOne({ _id: new ObjectId(doc.versionId) }))!.fileKey!;
  });

  it("deletes chats about only this document, and drops it from multi-document chats", async () => {
    // Own user, so these extra documents can't answer the other tests' questions.
    const u = await newUser(await setupApp(), `delete-chats-${Date.now()}@example.com`);
    const other = await upload(u, { filename: "keeper.pdf", title: "Keeper Agreement" });
    const victim = await upload(u, { filename: "victim.pdf", title: "Victim Agreement" });
    const own = (await newChat(u, [victim.documentId])).body.chat.id as string;
    const both = (await newChat(u, [victim.documentId, other.documentId])).body.chat.id as string;
    expect((await u.delete(`/api/documents/${victim.documentId}`).set("x-docchat", "1")).status).toBe(200);
    const c = await collections();
    expect(await c.chats.countDocuments({ _id: new ObjectId(own) })).toBe(0);
    expect(await c.messages.countDocuments({ chatId: new ObjectId(own) })).toBe(0);
    const kept = await c.chats.findOne({ _id: new ObjectId(both) });
    expect(kept?.documentIds?.map(String)).toEqual([other.documentId]);
    expect((await u.get(`/api/chats/${own}`)).status).toBe(404);
  });

  it("removes the file, versions, pages, chunks and jobs, and redacts derived answers", async () => {
    const r = await user.delete(`/api/documents/${doc.documentId}`).set("x-docchat", "1");
    expect(r.status).toBe(200);
    const c = await collections();
    const docId = new ObjectId(doc.documentId);
    const vId = new ObjectId(doc.versionId);
    expect(await c.documents.countDocuments({ _id: docId })).toBe(0);
    expect(await c.versions.countDocuments({ documentId: docId })).toBe(0);
    expect(await c.chunks.countDocuments({ documentId: docId })).toBe(0);
    expect(await c.pages.countDocuments({ versionId: vId })).toBe(0);
    expect(await c.jobs.countDocuments({ documentId: docId })).toBe(0);
    expect(existsSync(path.resolve(config.LOCAL_DATA_DIR, "files", fileKey))).toBe(false);

    const chat = await user.get(`/api/chats/${chatId}`);
    const assistant = (chat.body.messages as { role: string; outcome: string; content: string; citations: unknown[] }[]).filter(
      (m) => m.role === "assistant",
    );
    const redacted = assistant.filter((m) => m.outcome === "redacted");
    expect(redacted.length).toBeGreaterThan(0);
    for (const m of redacted) {
      expect(m.content).toBe("");
      expect(m.citations).toEqual([]);
    }
    expect(JSON.stringify(chat.body)).not.toMatch(/thirty days/i);
  });

  it("never answers from the deleted document afterwards", async () => {
    const m = await ask(user, chatId, "What is the termination notice period?");
    expect(m.citations).toEqual([]);
    expect(m.content).not.toMatch(/thirty days/i);
  });

  it("account deletion removes every trace of the user", async () => {
    const d2 = await upload(user, { filename: "second.pdf" });
    await waitReady(user, d2.documentId, d2.versionId);
    const me = await user.get("/api/auth/me");
    const uid = new ObjectId(me.body.user.id as string);
    const r = await user.delete("/api/auth/account").set("x-docchat", "1").send({ password: "a-long-test-password" });
    expect(r.status).toBe(200);
    const c = await collections();
    for (const col of [c.documents, c.versions, c.pages, c.chunks, c.jobs, c.chats, c.messages, c.sessions] as const) {
      expect(await (col as typeof c.chunks).countDocuments({ userId: uid })).toBe(0);
    }
    expect(await c.users.countDocuments({ _id: uid })).toBe(0);
    expect((await user.get("/api/documents")).status).toBe(401);
  });
});
