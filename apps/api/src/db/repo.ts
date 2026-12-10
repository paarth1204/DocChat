/**
 * User-scoped data access. THE privacy boundary of the app.
 *
 * Rules (enforced by review + tests/isolation.test.ts):
 *  - Projects partition a user's content: documents and chats each belong to one project,
 *    and a chat only ever retrieves from its own project's documents.
 *  - Every function here is reached through `forUser(userId)`; `userId` is captured once
 *    and added to EVERY filter, insert, search pre-filter and authoritative re-fetch.
 *  - Nothing outside this file (and auth/) touches content collections directly.
 *  - Search index hits are only candidate ids. Chunks are always re-read from the
 *    collection filtered by userId + active version, because Atlas search indexes are
 *    eventually consistent and may briefly return deleted/superseded chunks.
 */
import { ObjectId, type AnyBulkWriteOperation, type Document } from "mongodb";
import { collections, mongoClient, TEXT_INDEX, VECTOR_INDEX } from "./mongo.js";
import type {
  AnswerBlock,
  ChatDoc,
  ChunkDoc,
  Citation,
  DocumentDoc,
  JobDoc,
  MessageDoc,
  MessageOutcome,
  PageDoc,
  ProjectDoc,
  VersionDoc,
  VersionStatus,
} from "./types.js";

export class NotFound extends Error {
  status = 404;
}

export function toId(id: string): ObjectId {
  if (!ObjectId.isValid(id)) throw new NotFound("Not found");
  return new ObjectId(id);
}

export interface NewFile {
  filename: string;
  mime: string;
  size: number;
  fileKey: string;
}

function newVersion(userId: ObjectId, documentId: ObjectId, n: number, f: NewFile): VersionDoc {
  return {
    _id: new ObjectId(),
    userId,
    documentId,
    n,
    filename: f.filename,
    mime: f.mime,
    size: f.size,
    fileKey: f.fileKey,
    status: "queued",
    progress: { done: 0, total: 0 },
    pageCount: null,
    visionPages: 0,
    summary: null,
    topics: [],
    suggestedQuestions: [],
    warnings: [],
    error: null,
    createdAt: new Date(),
    readyAt: null,
    supersededAt: null,
  };
}

function newJob(v: VersionDoc): JobDoc {
  return {
    _id: new ObjectId(),
    userId: v.userId,
    documentId: v.documentId,
    versionId: v._id,
    stage: "parse",
    cursor: 0,
    attempts: 0,
    lockedUntil: new Date(0),
    updatedAt: new Date(),
    error: null,
  };
}

export interface ScoredChunk {
  chunk: ChunkDoc;
  score: number;
  vectorRank: number | null;
  textRank: number | null;
}

export function forUser(userId: ObjectId) {
  const uid = userId;

  return {
    userId: uid,

    // ---------------------------------------------------------------- projects
    /**
     * The user's projects, newest activity first. Every user has at least one: the first
     * call creates "My documents" and files any documents and chats from before projects
     * existed into it.
     */
    async listProjects() {
      const c = await collections();
      let projects = await c.projects.find({ userId: uid }).sort({ updatedAt: -1 }).toArray();
      if (projects.length === 0) {
        const now = new Date();
        const p: ProjectDoc = { _id: new ObjectId(), userId: uid, name: "My documents", createdAt: now, updatedAt: now };
        await c.projects.insertOne(p);
        projects = [p];
      }
      const home = projects[projects.length - 1]!._id; // oldest
      await c.documents.updateMany({ userId: uid, projectId: { $exists: false } }, { $set: { projectId: home } });
      await c.chats.updateMany({ userId: uid, projectId: { $exists: false } }, { $set: { projectId: home }, $unset: { documentIds: "" } });
      const [docCounts, chatCounts] = await Promise.all([
        c.documents.aggregate<{ _id: ObjectId; n: number }>([{ $match: { userId: uid } }, { $group: { _id: "$projectId", n: { $sum: 1 } } }]).toArray(),
        c.chats.aggregate<{ _id: ObjectId; n: number }>([{ $match: { userId: uid } }, { $group: { _id: "$projectId", n: { $sum: 1 } } }]).toArray(),
      ]);
      const count = (rows: { _id: ObjectId; n: number }[], id: ObjectId) => rows.find((r) => r._id?.equals(id))?.n ?? 0;
      return projects.map((p) => ({ project: p, documents: count(docCounts, p._id), chats: count(chatCounts, p._id) }));
    },

    async getProject(projectId: ObjectId) {
      const c = await collections();
      const p = await c.projects.findOne({ _id: projectId, userId: uid });
      if (!p) throw new NotFound("Project not found");
      return p;
    },

    async createProject(name: string) {
      const c = await collections();
      const now = new Date();
      const p: ProjectDoc = { _id: new ObjectId(), userId: uid, name, createdAt: now, updatedAt: now };
      await c.projects.insertOne(p);
      return p;
    },

    async renameProject(projectId: ObjectId, name: string) {
      const c = await collections();
      const r = await c.projects.updateOne({ _id: projectId, userId: uid }, { $set: { name, updatedAt: new Date() } });
      if (r.matchedCount === 0) throw new NotFound("Project not found");
    },

    async touchProject(projectId: ObjectId) {
      const c = await collections();
      await c.projects.updateOne({ _id: projectId, userId: uid }, { $set: { updatedAt: new Date() } });
    },

    /**
     * Hard delete of a project and everything in it, in one transaction: its documents
     * (versions, pages, chunks, jobs), its chats and their messages. Returns file keys to
     * remove from storage once the transaction has committed.
     */
    async deleteProject(projectId: ObjectId): Promise<string[]> {
      const c = await collections();
      const client = await mongoClient();
      const session = client.startSession();
      let fileKeys: string[] = [];
      try {
        await session.withTransaction(async () => {
          const p = await c.projects.findOne({ _id: projectId, userId: uid }, { session });
          if (!p) throw new NotFound("Project not found");
          const docIds = (await c.documents.find({ userId: uid, projectId }, { session, projection: { _id: 1 } }).toArray()).map((d) => d._id);
          const versions = await c.versions.find({ userId: uid, documentId: { $in: docIds } }, { session }).toArray();
          fileKeys = versions.map((v) => v.fileKey).filter((k): k is string => !!k);
          const versionIds = versions.map((v) => v._id);
          const chatIds = (await c.chats.find({ userId: uid, projectId }, { session, projection: { _id: 1 } }).toArray()).map((x) => x._id);
          await c.chunks.deleteMany({ userId: uid, documentId: { $in: docIds } }, { session });
          await c.pages.deleteMany({ userId: uid, versionId: { $in: versionIds } }, { session });
          await c.jobs.deleteMany({ userId: uid, documentId: { $in: docIds } }, { session });
          await c.versions.deleteMany({ userId: uid, documentId: { $in: docIds } }, { session });
          await c.documents.deleteMany({ userId: uid, projectId }, { session });
          await c.messages.deleteMany({ userId: uid, chatId: { $in: chatIds } }, { session });
          await c.chats.deleteMany({ userId: uid, projectId }, { session });
          // Chats only search their own project, so no other answer should cite these
          // documents; redact defensively in case one does.
          await c.messages.updateMany(
            { userId: uid, sourceDocumentIds: { $in: docIds } },
            { $set: { content: "", blocks: [], citations: [], outcome: "redacted" satisfies MessageOutcome } },
            { session },
          );
          await c.projects.deleteOne({ _id: projectId, userId: uid }, { session });
        });
      } finally {
        await session.endSession();
      }
      return fileKeys;
    },

    // ---------------------------------------------------------------- documents
    async listDocuments(projectId: ObjectId) {
      const c = await collections();
      const docs = await c.documents.find({ userId: uid, projectId }).sort({ updatedAt: -1 }).toArray();
      const versions = await c.versions
        .find({ userId: uid, documentId: { $in: docs.map((d) => d._id) }, status: { $ne: "superseded" } })
        .sort({ n: -1 })
        .toArray();
      return docs.map((d) => ({
        doc: d,
        current: versions.find((v) => d.currentVersionId && v._id.equals(d.currentVersionId)) ?? null,
        // Newest version that is still being processed (or failed) and not yet current.
        pending:
          versions.find(
            (v) => v.documentId.equals(d._id) && !(d.currentVersionId && v._id.equals(d.currentVersionId)) && v.status !== "ready",
          ) ?? null,
      }));
    },

    async getDocument(documentId: ObjectId) {
      const c = await collections();
      const doc = await c.documents.findOne({ _id: documentId, userId: uid });
      if (!doc) throw new NotFound("Document not found");
      const versions = await c.versions.find({ userId: uid, documentId }).sort({ n: -1 }).toArray();
      return { doc, versions };
    },

    async createDocument(projectId: ObjectId, title: string, file: NewFile) {
      const c = await collections();
      if (!(await c.projects.findOne({ _id: projectId, userId: uid }, { projection: { _id: 1 } }))) throw new NotFound("Project not found");
      const now = new Date();
      const doc: DocumentDoc = { _id: new ObjectId(), userId: uid, projectId, title, currentVersionId: null, createdAt: now, updatedAt: now };
      const version = newVersion(uid, doc._id, 1, file);
      const job = newJob(version);
      await c.documents.insertOne(doc);
      await c.versions.insertOne(version);
      await c.jobs.insertOne(job);
      return { doc, version, job };
    },

    async addVersion(documentId: ObjectId, file: NewFile) {
      const c = await collections();
      const doc = await c.documents.findOne({ _id: documentId, userId: uid });
      if (!doc) throw new NotFound("Document not found");
      const last = await c.versions.find({ userId: uid, documentId }).sort({ n: -1 }).limit(1).next();
      const version = newVersion(uid, documentId, (last?.n ?? 0) + 1, file);
      const job = newJob(version);
      await c.versions.insertOne(version);
      await c.jobs.insertOne(job);
      await c.documents.updateOne({ _id: documentId, userId: uid }, { $set: { updatedAt: new Date() } });
      return { doc, version, job };
    },

    /**
     * Moves a document (all its versions) to another of the user's projects. From then on only
     * chats in the new project retrieve from it. Earlier answers in the old project's chats
     * keep their quotes: they were answered from it while it was there.
     */
    async moveDocument(documentId: ObjectId, projectId: ObjectId) {
      const c = await collections();
      const doc = await c.documents.findOne({ _id: documentId, userId: uid });
      if (!doc) throw new NotFound("Document not found");
      if (!(await c.projects.findOne({ _id: projectId, userId: uid }, { projection: { _id: 1 } }))) throw new NotFound("Project not found");
      if (doc.projectId.equals(projectId)) return { from: doc.projectId };
      const now = new Date();
      await c.documents.updateOne({ _id: documentId, userId: uid }, { $set: { projectId, updatedAt: now } });
      await c.projects.updateOne({ _id: projectId, userId: uid }, { $set: { updatedAt: now } });
      return { from: doc.projectId };
    },

    async renameDocument(documentId: ObjectId, title: string) {
      const c = await collections();
      const r = await c.documents.updateOne({ _id: documentId, userId: uid }, { $set: { title, updatedAt: new Date() } });
      if (r.matchedCount === 0) throw new NotFound("Document not found");
    },

    /**
     * Hard delete: document, every version, parsed pages, chunks + embeddings, jobs,
     * and redaction of every answer that drew on it. Returns file keys to remove from
     * storage once the transaction has committed.
     */
    async deleteDocument(documentId: ObjectId): Promise<string[]> {
      const c = await collections();
      const client = await mongoClient();
      const session = client.startSession();
      let fileKeys: string[] = [];
      try {
        await session.withTransaction(async () => {
          const doc = await c.documents.findOne({ _id: documentId, userId: uid }, { session });
          if (!doc) throw new NotFound("Document not found");
          const versions = await c.versions.find({ userId: uid, documentId }, { session }).toArray();
          fileKeys = versions.map((v) => v.fileKey).filter((k): k is string => !!k);
          const versionIds = versions.map((v) => v._id);
          await c.chunks.deleteMany({ userId: uid, documentId }, { session });
          await c.pages.deleteMany({ userId: uid, versionId: { $in: versionIds } }, { session });
          await c.jobs.deleteMany({ userId: uid, documentId }, { session });
          await c.versions.deleteMany({ userId: uid, documentId }, { session });
          await c.documents.deleteOne({ _id: documentId, userId: uid }, { session });
          // Answers are derived content: remove them, keep only a tombstone.
          await c.messages.updateMany(
            { userId: uid, sourceDocumentIds: documentId },
            {
              $set: {
                content: "",
                blocks: [],
                citations: [],
                outcome: "redacted" satisfies MessageOutcome,
              },
            },
            { session },
          );
        });
      } finally {
        await session.endSession();
      }
      return fileKeys;
    },

    // ---------------------------------------------------------------- versions / ingestion
    async getVersion(versionId: ObjectId) {
      const c = await collections();
      const v = await c.versions.findOne({ _id: versionId, userId: uid });
      if (!v) throw new NotFound("Version not found");
      return v;
    },

    async findVersion(versionId: ObjectId) {
      const c = await collections();
      return c.versions.findOne({ _id: versionId, userId: uid });
    },

    async updateVersion(versionId: ObjectId, set: Partial<Omit<VersionDoc, "_id" | "userId">>) {
      const c = await collections();
      await c.versions.updateOne({ _id: versionId, userId: uid }, { $set: set });
    },

    async setVersionStatus(versionId: ObjectId, status: VersionStatus, progress?: { done: number; total: number }) {
      const c = await collections();
      await c.versions.updateOne({ _id: versionId, userId: uid }, { $set: progress ? { status, progress } : { status } });
    },

    async addVersionWarning(versionId: ObjectId, warning: string) {
      const c = await collections();
      await c.versions.updateOne({ _id: versionId, userId: uid }, { $addToSet: { warnings: warning } });
    },

    async upsertPages(versionId: ObjectId, pages: Omit<PageDoc, "_id" | "userId" | "versionId">[]) {
      if (pages.length === 0) return;
      const c = await collections();
      const ops: AnyBulkWriteOperation<PageDoc>[] = pages.map((p) => ({
        updateOne: {
          filter: { userId: uid, versionId, page: p.page },
          update: { $set: { ...p, userId: uid, versionId } },
          upsert: true,
        },
      }));
      await c.pages.bulkWrite(ops);
    },

    async listPages(versionId: ObjectId, filter: Partial<Pick<PageDoc, "needsVision">> = {}) {
      const c = await collections();
      return c.pages.find({ userId: uid, versionId, ...filter }).sort({ page: 1 }).toArray();
    },

    async getPage(versionId: ObjectId, page: number) {
      const c = await collections();
      const p = await c.pages.findOne({ userId: uid, versionId, page });
      if (!p) throw new NotFound("Page not found");
      return p;
    },

    async replaceChunks(versionId: ObjectId, documentId: ObjectId, chunks: Omit<ChunkDoc, "_id" | "userId" | "versionId" | "documentId">[]) {
      const c = await collections();
      await c.chunks.deleteMany({ userId: uid, versionId });
      if (chunks.length === 0) return;
      await c.chunks.insertMany(chunks.map((ch) => ({ ...ch, _id: new ObjectId(), userId: uid, versionId, documentId })));
    },

    async chunksNeedingEmbedding(versionId: ObjectId, limit: number) {
      const c = await collections();
      return c.chunks.find({ userId: uid, versionId, embedding: null }).sort({ ord: 1 }).limit(limit).toArray();
    },

    async countChunks(versionId: ObjectId, onlyEmbedded = false) {
      const c = await collections();
      return c.chunks.countDocuments(onlyEmbedded ? { userId: uid, versionId, embedding: { $ne: null } } : { userId: uid, versionId });
    },

    async setEmbeddings(items: { id: ObjectId; embedding: number[] }[]) {
      if (items.length === 0) return;
      const c = await collections();
      await c.chunks.bulkWrite(
        items.map((it) => ({ updateOne: { filter: { _id: it.id, userId: uid }, update: { $set: { embedding: it.embedding } } } })),
      );
    },

    async listChunks(versionId: ObjectId, limit = 10_000) {
      const c = await collections();
      return c.chunks.find({ userId: uid, versionId }, { projection: { embedding: 0 } }).sort({ ord: 1 }).limit(limit).toArray();
    },

    /**
     * Make `versionId` the only answerable version of its document, atomically.
     * Old version: chunks + pages removed, marked superseded. Returns old file keys.
     */
    async activateVersion(versionId: ObjectId): Promise<string[]> {
      const c = await collections();
      const client = await mongoClient();
      const session = client.startSession();
      let oldFileKeys: string[] = [];
      try {
        await session.withTransaction(async () => {
          const v = await c.versions.findOne({ _id: versionId, userId: uid }, { session });
          if (!v) throw new NotFound("Version not found");
          const doc = await c.documents.findOne({ _id: v.documentId, userId: uid }, { session });
          if (!doc) throw new NotFound("Document not found");
          // Every older version of this doc (current or failed) is retired.
          const older = await c.versions
            .find({ userId: uid, documentId: v.documentId, _id: { $ne: v._id }, n: { $lt: v.n }, status: { $ne: "superseded" } }, { session })
            .toArray();
          const olderIds = older.map((o) => o._id);
          oldFileKeys = older.map((o) => o.fileKey).filter((k): k is string => !!k);
          if (olderIds.length) {
            await c.chunks.deleteMany({ userId: uid, versionId: { $in: olderIds } }, { session });
            await c.pages.deleteMany({ userId: uid, versionId: { $in: olderIds } }, { session });
            await c.jobs.deleteMany({ userId: uid, versionId: { $in: olderIds } }, { session });
            await c.versions.updateMany(
              { userId: uid, _id: { $in: olderIds } },
              { $set: { status: "superseded", supersededAt: new Date(), fileKey: null, summary: null, topics: [], suggestedQuestions: [] } },
              { session },
            );
          }
          await c.versions.updateOne(
            { _id: v._id, userId: uid },
            { $set: { status: "ready", readyAt: new Date(), progress: { done: 1, total: 1 } } },
            { session },
          );
          await c.documents.updateOne(
            { _id: v.documentId, userId: uid },
            { $set: { currentVersionId: v._id, updatedAt: new Date() } },
            { session },
          );
        });
      } finally {
        await session.endSession();
      }
      return oldFileKeys;
    },

    // ---------------------------------------------------------------- retrieval
    /** Version ids retrieval may read: the current version of each document in the project. */
    async activeVersionIds(projectId: ObjectId): Promise<ObjectId[]> {
      const c = await collections();
      const filter: Document = { userId: uid, projectId, currentVersionId: { $ne: null } };
      const docs = await c.documents.find(filter, { projection: { currentVersionId: 1 } }).toArray();
      return docs.map((d) => d.currentVersionId!).filter(Boolean);
    },

    async vectorSearch(queryVector: number[], versionIds: ObjectId[], limit: number) {
      if (versionIds.length === 0) return [] as { _id: ObjectId; score: number }[];
      const c = await collections();
      return c.chunks
        .aggregate<{ _id: ObjectId; score: number }>([
          {
            $vectorSearch: {
              index: VECTOR_INDEX,
              path: "embedding",
              queryVector,
              numCandidates: Math.max(limit * 10, 100),
              limit,
              filter: { $and: [{ userId: { $eq: uid } }, { versionId: { $in: versionIds } }] },
            },
          },
          { $project: { _id: 1, score: { $meta: "vectorSearchScore" } } },
        ])
        .toArray();
    },

    async textSearch(query: string, versionIds: ObjectId[], limit: number) {
      if (versionIds.length === 0 || !query.trim()) return [] as { _id: ObjectId; score: number }[];
      const c = await collections();
      return c.chunks
        .aggregate<{ _id: ObjectId; score: number }>([
          {
            $search: {
              index: TEXT_INDEX,
              compound: {
                filter: [
                  { equals: { path: "userId", value: uid } },
                  { in: { path: "versionId", value: versionIds } },
                ],
                should: [
                  { text: { query, path: "text" } },
                  { text: { query, path: "heading", score: { boost: { value: 1.5 } } } },
                ],
                minimumShouldMatch: 1,
              },
            },
          },
          { $limit: limit },
          { $project: { _id: 1, score: { $meta: "searchScore" } } },
        ])
        .toArray();
    },

    /** Authoritative read: only chunks that belong to this user AND an active version. */
    async fetchChunks(ids: ObjectId[], versionIds: ObjectId[]) {
      if (ids.length === 0) return [];
      const c = await collections();
      return c.chunks
        .find({ _id: { $in: ids }, userId: uid, versionId: { $in: versionIds } }, { projection: { embedding: 0 } })
        .toArray();
    },

    async getChunk(chunkId: ObjectId) {
      const c = await collections();
      const ch = await c.chunks.findOne({ _id: chunkId, userId: uid }, { projection: { embedding: 0 } });
      if (!ch) throw new NotFound("Source not found — it may have been deleted or replaced by a newer version");
      return ch;
    },

    async versionsByIds(ids: ObjectId[]) {
      const c = await collections();
      return c.versions.find({ _id: { $in: ids }, userId: uid }).toArray();
    },

    // ---------------------------------------------------------------- chats
    async listChats(projectId: ObjectId) {
      const c = await collections();
      return c.chats.find({ userId: uid, projectId }).sort({ updatedAt: -1 }).limit(200).toArray();
    },

    async createChat(title: string, projectId: ObjectId) {
      const c = await collections();
      if (!(await c.projects.findOne({ _id: projectId, userId: uid }, { projection: { _id: 1 } }))) throw new NotFound("Project not found");
      const now = new Date();
      const chat: ChatDoc = { _id: new ObjectId(), userId: uid, projectId, title, createdAt: now, updatedAt: now };
      await c.chats.insertOne(chat);
      return chat;
    },

    async getChat(chatId: ObjectId) {
      const c = await collections();
      const chat = await c.chats.findOne({ _id: chatId, userId: uid });
      if (!chat) throw new NotFound("Chat not found");
      return chat;
    },

    async touchChat(chatId: ObjectId, title?: string) {
      const c = await collections();
      await c.chats.updateOne({ _id: chatId, userId: uid }, { $set: title ? { updatedAt: new Date(), title } : { updatedAt: new Date() } });
    },

    async deleteChat(chatId: ObjectId) {
      const c = await collections();
      const r = await c.chats.deleteOne({ _id: chatId, userId: uid });
      if (r.deletedCount === 0) throw new NotFound("Chat not found");
      await c.messages.deleteMany({ userId: uid, chatId });
    },

    async listMessages(chatId: ObjectId, limit = 200) {
      const c = await collections();
      return c.messages.find({ userId: uid, chatId }).sort({ createdAt: 1 }).limit(limit).toArray();
    },

    async addMessage(
      chatId: ObjectId,
      m: { role: "user" | "assistant"; content: string; blocks?: AnswerBlock[]; citations?: Citation[]; outcome?: MessageOutcome },
    ) {
      const c = await collections();
      const sourceDocumentIds = m.citations ? dedupeIds(m.citations.map((ci) => ci.documentId)) : undefined;
      const msg: MessageDoc = { _id: new ObjectId(), userId: uid, chatId, ...m, sourceDocumentIds, createdAt: new Date() };
      await c.messages.insertOne(msg);
      return msg;
    },

    // ---------------------------------------------------------------- account
    /** Deletes the account and everything derived from it. Returns file keys to remove. */
    async deleteAccount(): Promise<string[]> {
      const c = await collections();
      const versions = await c.versions.find({ userId: uid }, { projection: { fileKey: 1 } }).toArray();
      const keys = versions.map((v) => v.fileKey).filter((k): k is string => !!k);
      await Promise.all([
        c.chunks.deleteMany({ userId: uid }),
        c.pages.deleteMany({ userId: uid }),
        c.jobs.deleteMany({ userId: uid }),
        c.versions.deleteMany({ userId: uid }),
        c.documents.deleteMany({ userId: uid }),
        c.messages.deleteMany({ userId: uid }),
        c.chats.deleteMany({ userId: uid }),
        c.projects.deleteMany({ userId: uid }),
        c.sessions.deleteMany({ userId: uid }),
      ]);
      await c.users.deleteOne({ _id: uid });
      return keys;
    },
  };
}

export type UserRepo = ReturnType<typeof forUser>;

function dedupeIds(ids: ObjectId[]): ObjectId[] {
  const seen = new Set<string>();
  return ids.filter((i) => (seen.has(i.toHexString()) ? false : (seen.add(i.toHexString()), true)));
}
