import { beforeAll, describe, expect, it } from "vitest";
import type { Express } from "express";
import { ObjectId } from "mongodb";
import { setupApp, newUser, upload, waitReady, newChat, ask, askUntil, collections, defaultProject, type Agent } from "./helpers.js";

/** "My documents are private. Nobody else should ever see them, or anything taken from them." */
describe("tenant isolation", () => {
  let app: Express;
  let alice: Agent;
  let bob: Agent;
  let aliceDoc: { documentId: string; versionId: string };
  let aliceChunkId: string;
  let aliceFileKey: string;
  let aliceProject: string;

  beforeAll(async () => {
    app = await setupApp();
    alice = await newUser(app, `alice-${Date.now()}@example.com`);
    bob = await newUser(app, `bob-${Date.now()}@example.com`);
    aliceProject = await defaultProject(alice);
    aliceDoc = await upload(alice, { filename: "alice-contract.pdf" });
    await waitReady(alice, aliceDoc.documentId, aliceDoc.versionId);
    const chat = (await newChat(alice)).body.chat;
    const m = await askUntil(alice, chat.id, "What is the termination notice period?", (x) => x.citations.length > 0);
    aliceChunkId = m.citations[0]!.chunkId;
    const c = await collections();
    aliceFileKey = (await c.versions.findOne({}, { sort: { createdAt: -1 } }))!.fileKey!;
  });

  it("does not list another user's projects or documents", async () => {
    const projects = (await bob.get("/api/projects")).body.projects as { id: string }[];
    expect(projects.map((p) => p.id)).not.toContain(aliceProject);
    const r = await bob.get(`/api/documents?projectId=${projects[0]!.id}`);
    expect(r.status).toBe(200);
    expect(r.body.documents).toEqual([]);
    expect((await bob.get(`/api/documents?projectId=${aliceProject}`)).status).toBe(404);
    expect((await bob.get(`/api/chats?projectId=${aliceProject}`)).status).toBe(404);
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

  it("cannot chat in, upload to, rename or delete another user's project", async () => {
    expect((await newChat(bob, aliceProject)).status).toBe(404);
    await expect(upload(bob, { projectId: aliceProject })).rejects.toThrow(/404/);
    expect((await bob.patch(`/api/projects/${aliceProject}`).set("x-docchat", "1").send({ name: "x" })).status).toBe(404);
    expect((await bob.delete(`/api/projects/${aliceProject}`).set("x-docchat", "1")).status).toBe(404);
    const c = await collections();
    expect(await c.documents.countDocuments({ projectId: new ObjectId(aliceProject) })).toBe(1);
  });

  it("cannot move another user's document, or move a document into another user's project", async () => {
    const bobProject = await defaultProject(bob);
    const r = await bob.post(`/api/documents/${aliceDoc.documentId}/move`).set("x-docchat", "1").send({ projectId: bobProject });
    expect(r.status).toBe(404);
    const r2 = await alice.post(`/api/documents/${aliceDoc.documentId}/move`).set("x-docchat", "1").send({ projectId: bobProject });
    expect(r2.status).toBe(404);
    const c = await collections();
    expect((await c.documents.findOne({ _id: new ObjectId(aliceDoc.documentId) }))?.projectId.toHexString()).toBe(aliceProject);
  });

  it("cannot rename, delete or version another user's document", async () => {
    expect((await bob.patch(`/api/documents/${aliceDoc.documentId}`).set("x-docchat", "1").send({ title: "x" })).status).toBe(404);
    expect((await bob.delete(`/api/documents/${aliceDoc.documentId}`).set("x-docchat", "1")).status).toBe(404);
    await expect(upload(bob, { documentId: aliceDoc.documentId })).rejects.toThrow(/404/);
    // Alice's document is untouched.
    expect((await alice.get(`/api/documents/${aliceDoc.documentId}`)).status).toBe(200);
  });

  it("cannot register another user's stored file", async () => {
    const r = await bob
      .post("/api/documents")
      .set("x-docchat", "1")
      .send({ fileKey: aliceFileKey, filename: "stolen.pdf", projectId: await defaultProject(bob) });
    expect(r.status).toBe(403);
  });

  it("cannot read another user's chat", async () => {
    const aliceChats = (await alice.get(`/api/chats?projectId=${aliceProject}`)).body.chats as { id: string }[];
    expect(aliceChats.length).toBeGreaterThan(0);
    expect((await bob.get(`/api/chats/${aliceChats[0]!.id}`)).status).toBe(404);
    expect((await bob.post(`/api/chats/${aliceChats[0]!.id}/messages`).set("x-docchat", "1").send({ content: "hi" })).status).toBe(404);
  });

  it("rejects unauthenticated and cross-site requests", async () => {
    const { default: request } = await import("supertest");
    expect((await request(app).get(`/api/documents?projectId=${aliceProject}`)).status).toBe(401);
    expect((await alice.post("/api/chats").send({})).status).toBe(403); // missing app header (CSRF guard)
  });
});
