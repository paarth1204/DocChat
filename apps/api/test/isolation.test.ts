import { beforeAll, describe, expect, it } from "vitest";
import type { Express } from "express";
import { setupApp, newUser, upload, waitReady, newChat, ask, askUntil, collections, type Agent } from "./helpers.js";

/** "My documents are private. Nobody else should ever see them, or anything taken from them." */
describe("tenant isolation", () => {
  let app: Express;
  let alice: Agent;
  let bob: Agent;
  let aliceDoc: { documentId: string; versionId: string };
  let aliceChunkId: string;
  let aliceFileKey: string;

  beforeAll(async () => {
    app = await setupApp();
    alice = await newUser(app, `alice-${Date.now()}@example.com`);
    bob = await newUser(app, `bob-${Date.now()}@example.com`);
    aliceDoc = await upload(alice, { filename: "alice-contract.pdf" });
    await waitReady(alice, aliceDoc.documentId, aliceDoc.versionId);
    const chat = (await newChat(alice)).body.chat;
    const m = await askUntil(alice, chat.id, "What is the termination notice period?", (x) => x.citations.length > 0);
    aliceChunkId = m.citations[0]!.chunkId;
    const c = await collections();
    aliceFileKey = (await c.versions.findOne({}, { sort: { createdAt: -1 } }))!.fileKey!;
  });

  it("does not list another user's documents", async () => {
    const r = await bob.get("/api/documents");
    expect(r.status).toBe(200);
    expect(r.body.documents).toEqual([]);
  });

  it("404s on another user's document, chunk, file and version", async () => {
    expect((await bob.get(`/api/documents/${aliceDoc.documentId}`)).status).toBe(404);
    expect((await bob.get(`/api/chunks/${aliceChunkId}`)).status).toBe(404);
    expect((await bob.get(`/api/versions/${aliceDoc.versionId}/file`)).status).toBe(404);
  });

  it("never retrieves another user's content when answering", async () => {
    const chat = (await newChat(bob)).body.chat;
    const m = await ask(bob, chat.id, "What is the termination notice period?");
    expect(m.outcome).toBe("not_found");
    expect(m.citations).toEqual([]);
    expect(m.content).not.toMatch(/thirty days/i);
  });

  it("cannot scope a chat to, rename, delete or version another user's document", async () => {
    expect((await newChat(bob, [aliceDoc.documentId])).status).toBe(404);
    expect((await bob.patch(`/api/documents/${aliceDoc.documentId}`).set("x-docchat", "1").send({ title: "x" })).status).toBe(404);
    expect((await bob.delete(`/api/documents/${aliceDoc.documentId}`).set("x-docchat", "1")).status).toBe(404);
    await expect(upload(bob, { documentId: aliceDoc.documentId })).rejects.toThrow(/404/);
    // Alice's document is untouched.
    expect((await alice.get(`/api/documents/${aliceDoc.documentId}`)).status).toBe(200);
  });

  it("cannot register another user's stored file", async () => {
    const r = await bob.post("/api/documents").set("x-docchat", "1").send({ fileKey: aliceFileKey, filename: "stolen.pdf" });
    expect(r.status).toBe(403);
  });

  it("cannot read another user's chat", async () => {
    const aliceChats = (await alice.get("/api/chats")).body.chats as { id: string }[];
    expect(aliceChats.length).toBeGreaterThan(0);
    expect((await bob.get(`/api/chats/${aliceChats[0]!.id}`)).status).toBe(404);
    expect((await bob.post(`/api/chats/${aliceChats[0]!.id}/messages`).set("x-docchat", "1").send({ content: "hi" })).status).toBe(404);
  });

  it("rejects unauthenticated and cross-site requests", async () => {
    const { default: request } = await import("supertest");
    expect((await request(app).get("/api/documents")).status).toBe(401);
    expect((await alice.post("/api/chats").send({})).status).toBe(403); // missing app header (CSRF guard)
  });
});
