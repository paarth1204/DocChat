import { beforeAll, describe, expect, it } from "vitest";
import { existsSync } from "node:fs";
import path from "node:path";
import { ObjectId } from "mongodb";
import { setupApp, newUser, upload, waitReady, newChat, askUntil, collections, type Agent } from "./helpers.js";
import { config } from "../src/config.js";

/** "I often upload a newer version of a document. I can't have answers coming from the old one." */
describe("document versions", () => {
  let user: Agent;
  let v1: { documentId: string; versionId: string };
  let chatId: string;

  beforeAll(async () => {
    const app = await setupApp();
    user = await newUser(app, `versions-${Date.now()}@example.com`);
    v1 = await upload(user, { fee: "$49", filename: "pricing.pdf" });
    await waitReady(user, v1.documentId, v1.versionId);
    chatId = (await newChat(user)).body.chat.id;
  });

  it("answers from v1 before a new version exists", async () => {
    const m = await askUntil(user, chatId, "What is the Starter plan monthly fee?", (x) => x.citations.length > 0);
    expect(m.citations.every((c) => c.versionId === v1.versionId)).toBe(true);
  });

  it("after v2 is ready, only v2 is ever cited and v1's content is gone", async () => {
    const c = await collections();
    const v1File = (await c.versions.findOne({ _id: new ObjectId(v1.versionId) }))!.fileKey!;
    const v2 = await upload(user, { fee: "$59", filename: "pricing.pdf", documentId: v1.documentId });
    expect(v2.documentId).toBe(v1.documentId);
    expect(v2.versionN).toBe(2);
    await waitReady(user, v1.documentId, v2.versionId);

    const m = await askUntil(user, chatId, "What is the Starter plan monthly fee?", (x) => x.citations.length > 0 && x.citations.every((ci) => ci.versionId === v2.versionId));
    expect(m.citations.some((ci) => ci.versionId === v1.versionId)).toBe(false);
    const chunk = await user.get(`/api/chunks/${m.citations[0]!.chunkId}`);
    expect(chunk.body.chunk.versionN).toBe(2);

    // v1: superseded, its chunks/pages removed, its original file deleted.
    const v1Doc = await c.versions.findOne({ _id: new ObjectId(v1.versionId) });
    expect(v1Doc?.status).toBe("superseded");
    expect(await c.chunks.countDocuments({ versionId: new ObjectId(v1.versionId) })).toBe(0);
    expect(await c.pages.countDocuments({ versionId: new ObjectId(v1.versionId) })).toBe(0);
    expect(existsSync(path.resolve(config.LOCAL_DATA_DIR, "files", v1File))).toBe(false);
    // No chunk anywhere still says $49 for this document.
    const stale = await c.chunks.countDocuments({ documentId: new ObjectId(v1.documentId), text: /\$49/ });
    expect(stale).toBe(0);
  });

  it("flags earlier answers that cited the replaced version", async () => {
    const r = await user.get(`/api/chats/${chatId}`);
    const first = (r.body.messages as { role: string; citations: { versionId: string; superseded: boolean }[] }[]).find(
      (m) => m.role === "assistant" && m.citations.some((c) => c.versionId === v1.versionId),
    );
    expect(first?.citations.every((c) => c.superseded)).toBe(true);
  });
});
