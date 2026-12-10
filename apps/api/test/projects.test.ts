import { beforeAll, describe, expect, it } from "vitest";
import { existsSync } from "node:fs";
import path from "node:path";
import { ObjectId } from "mongodb";
import { setupApp, newUser, newProject, upload, waitReady, newChat, ask, askUntil, collections, type Agent } from "./helpers.js";
import { config } from "../src/config.js";

/** Projects keep sets of documents apart: a chat only answers from its own project. */
describe("projects", () => {
  let user: Agent;
  let pricing: string;
  let empty: string;
  let doc: { documentId: string; versionId: string };

  beforeAll(async () => {
    const app = await setupApp();
    user = await newUser(app, `projects-${Date.now()}@example.com`);
    pricing = await newProject(user, "Pricing");
    empty = await newProject(user, "Empty");
    doc = await upload(user, { projectId: pricing, filename: "pricing.pdf" });
    await waitReady(user, doc.documentId, doc.versionId);
  });

  it("lists documents and chats per project", async () => {
    const projects = (await user.get("/api/projects")).body.projects as { id: string; name: string; documents: number }[];
    expect(projects.find((p) => p.id === pricing)?.documents).toBe(1);
    expect(projects.find((p) => p.id === empty)?.documents).toBe(0);
    expect((await user.get(`/api/documents?projectId=${empty}`)).body.documents).toEqual([]);
    const chat = (await newChat(user, empty)).body.chat;
    expect(chat.projectId).toBe(empty);
    expect(((await user.get(`/api/chats?projectId=${pricing}`)).body.chats as { id: string }[]).map((c) => c.id)).not.toContain(chat.id);
  });

  it("answers only from the chat's own project", async () => {
    const inPricing = (await newChat(user, pricing)).body.chat.id as string;
    const m = await askUntil(user, inPricing, "What is the termination notice period?", (x) => x.citations.length > 0);
    expect(m.citations.every((c) => c.documentId === doc.documentId)).toBe(true);

    const inEmpty = (await newChat(user, empty)).body.chat.id as string;
    const none = await ask(user, inEmpty, "What is the termination notice period?");
    expect(none.outcome).toBe("not_found");
    expect(none.citations).toEqual([]);
    expect(none.content).not.toMatch(/thirty days/i);
  });

  it("files documents and chats from before projects into the first project", async () => {
    const app = await setupApp();
    const legacy = await newUser(app, `legacy-${Date.now()}@example.com`);
    const c = await collections();
    const me = (await legacy.get("/api/auth/me")).body.user.id as string;
    const uid = new ObjectId(me);
    const now = new Date();
    const docId = new ObjectId();
    const chatId = new ObjectId();
    // Shapes as stored before projects existed (no projectId; chats had documentIds).
    await c.documents.insertOne({ _id: docId, userId: uid, title: "Old", currentVersionId: null, createdAt: now, updatedAt: now } as never);
    await c.chats.insertOne({ _id: chatId, userId: uid, title: "Old chat", documentIds: null, createdAt: now, updatedAt: now } as never);
    const projects = (await legacy.get("/api/projects")).body.projects as { id: string; name: string; documents: number; chats: number }[];
    expect(projects).toHaveLength(1);
    expect(projects[0]).toMatchObject({ name: "My documents", documents: 1, chats: 1 });
    expect((await c.chats.findOne({ _id: chatId }))?.projectId?.toHexString()).toBe(projects[0]!.id);
    expect(await c.chats.findOne({ _id: chatId, documentIds: { $exists: true } })).toBeNull();
  });

  it("deleting a project removes its documents, files, chats and answers, and nothing else", async () => {
    const keep = await newProject(user, "Keep");
    const kept = await upload(user, { projectId: keep, filename: "kept.pdf" });
    const doomed = await newProject(user, "Doomed");
    const d = await upload(user, { projectId: doomed, filename: "doomed.pdf" });
    await waitReady(user, d.documentId, d.versionId);
    const chatId = (await newChat(user, doomed)).body.chat.id as string;
    await askUntil(user, chatId, "What is the termination notice period?", (m) => m.citations.length > 0);
    const c = await collections();
    const fileKey = (await c.versions.findOne({ _id: new ObjectId(d.versionId) }))!.fileKey!;

    expect((await user.delete(`/api/projects/${doomed}`).set("x-docchat", "1")).status).toBe(200);

    const docId = new ObjectId(d.documentId);
    expect(await c.projects.countDocuments({ _id: new ObjectId(doomed) })).toBe(0);
    expect(await c.documents.countDocuments({ _id: docId })).toBe(0);
    expect(await c.versions.countDocuments({ documentId: docId })).toBe(0);
    expect(await c.chunks.countDocuments({ documentId: docId })).toBe(0);
    expect(await c.pages.countDocuments({ versionId: new ObjectId(d.versionId) })).toBe(0);
    expect(await c.jobs.countDocuments({ documentId: docId })).toBe(0);
    expect(await c.chats.countDocuments({ _id: new ObjectId(chatId) })).toBe(0);
    expect(await c.messages.countDocuments({ chatId: new ObjectId(chatId) })).toBe(0);
    expect(existsSync(path.resolve(config.LOCAL_DATA_DIR, "files", fileKey))).toBe(false);
    expect((await user.get(`/api/chats/${chatId}`)).status).toBe(404);
    // Other projects are untouched.
    expect((await user.get(`/api/documents/${kept.documentId}`)).status).toBe(200);
    expect((await user.get(`/api/documents/${doc.documentId}`)).status).toBe(200);
  });

  it("moving a file moves which project's chats can answer from it", async () => {
    const from = await newProject(user, "Move from");
    const to = await newProject(user, "Move to");
    const d = await upload(user, { projectId: from, filename: "moving.pdf" });
    await waitReady(user, d.documentId, d.versionId);
    const oldChat = (await newChat(user, from)).body.chat.id as string;
    await askUntil(user, oldChat, "What is the termination notice period?", (m) => m.citations.length > 0);

    const r = await user.post(`/api/documents/${d.documentId}/move`).set("x-docchat", "1").send({ projectId: to });
    expect(r.status).toBe(200);
    expect(r.body.fromProjectId).toBe(from);
    expect(((await user.get(`/api/documents?projectId=${to}`)).body.documents as { id: string }[]).map((x) => x.id)).toEqual([d.documentId]);
    expect((await user.get(`/api/documents?projectId=${from}`)).body.documents).toEqual([]);

    // The old project's chat no longer finds it; its earlier answer keeps its quote.
    const after = await ask(user, oldChat, "What is the termination notice period?");
    expect(after.outcome).toBe("not_found");
    expect(after.citations).toEqual([]);
    const history = (await user.get(`/api/chats/${oldChat}`)).body.messages as { outcome: string; citations: unknown[] }[];
    expect(history.some((m) => m.outcome === "answered" && m.citations.length > 0)).toBe(true);

    // A chat in the new project does.
    const newChatId = (await newChat(user, to)).body.chat.id as string;
    const m = await ask(user, newChatId, "What is the termination notice period?");
    expect(m.citations.every((c) => c.documentId === d.documentId)).toBe(true);
    expect(m.citations.length).toBeGreaterThan(0);

    expect((await user.post(`/api/documents/${d.documentId}/move`).set("x-docchat", "1").send({ projectId: "nope" })).status).toBe(404);
  });

  it("validates project names", async () => {
    expect((await user.post("/api/projects").set("x-docchat", "1").send({ name: "  " })).status).toBe(400);
    expect((await user.post("/api/projects").set("x-docchat", "1").send({ name: "x".repeat(81) })).status).toBe(400);
  });
});
