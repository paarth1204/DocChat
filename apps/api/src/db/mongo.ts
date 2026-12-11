import { MongoClient, type Db, type Collection, type Document } from "mongodb";
import { config } from "../config.js";
import type {
  ChatDoc,
  ChunkDoc,
  DocumentDoc,
  JobDoc,
  MessageDoc,
  MetaDoc,
  PageDoc,
  ProjectDoc,
  RateLimitDoc,
  SessionDoc,
  UserDoc,
  VersionDoc,
} from "./types.js";

let clientPromise: Promise<MongoClient> | null = null;

export function mongoClient(): Promise<MongoClient> {
  if (!clientPromise) {
    // Reused across warm serverless invocations. A failed connect is not cached, so a warm
    // instance recovers on the next request (e.g. after the database's IP allow list changes).
    const client = new MongoClient(config.MONGODB_URI, { maxPoolSize: 10 });
    clientPromise = client.connect().catch(async (err: unknown) => {
      clientPromise = null;
      await client.close().catch(() => {});
      throw err;
    });
  }
  return clientPromise;
}

export async function db(): Promise<Db> {
  return (await mongoClient()).db(config.MONGODB_DB);
}

export interface Collections {
  users: Collection<UserDoc>;
  sessions: Collection<SessionDoc>;
  projects: Collection<ProjectDoc>;
  documents: Collection<DocumentDoc>;
  versions: Collection<VersionDoc>;
  pages: Collection<PageDoc>;
  chunks: Collection<ChunkDoc>;
  jobs: Collection<JobDoc>;
  chats: Collection<ChatDoc>;
  messages: Collection<MessageDoc>;
  rateLimits: Collection<RateLimitDoc>;
  meta: Collection<MetaDoc>;
}

/**
 * Raw collection handles. Only `repo.ts`, `auth/*` and index setup may import this:
 * everything that touches user content goes through the user-scoped repository.
 */
export async function collections(): Promise<Collections> {
  const d = await db();
  return {
    users: d.collection("users"),
    sessions: d.collection("sessions"),
    projects: d.collection("projects"),
    documents: d.collection("documents"),
    versions: d.collection("versions"),
    pages: d.collection("pages"),
    chunks: d.collection("chunks"),
    jobs: d.collection("jobs"),
    chats: d.collection("chats"),
    messages: d.collection("messages"),
    rateLimits: d.collection("rate_limits"),
    meta: d.collection("meta"),
  };
}

export const VECTOR_INDEX = "chunks_vector";
export const TEXT_INDEX = "chunks_text";

let indexesReady: Promise<void> | null = null;

/** Idempotent. Creates regular indexes and the Atlas Vector/Search indexes. */
export function ensureIndexes(embeddingDims: () => Promise<number>): Promise<void> {
  if (!indexesReady) {
    indexesReady = createIndexes(embeddingDims).catch((err) => {
      indexesReady = null;
      throw err;
    });
  }
  return indexesReady;
}

async function createIndexes(embeddingDims: () => Promise<number>) {
  const c = await collections();
  await Promise.all([
    c.users.createIndex({ email: 1 }, { unique: true }),
    c.sessions.createIndex({ expiresAt: 1 }, { expireAfterSeconds: 0 }),
    c.sessions.createIndex({ userId: 1 }),
    c.projects.createIndex({ userId: 1, updatedAt: -1 }),
    c.documents.createIndex({ userId: 1, projectId: 1, updatedAt: -1 }),
    c.versions.createIndex({ userId: 1, documentId: 1, n: -1 }),
    c.pages.createIndex({ userId: 1, versionId: 1, page: 1 }),
    c.chunks.createIndex({ userId: 1, versionId: 1, ord: 1 }),
    c.chunks.createIndex({ userId: 1, documentId: 1 }),
    c.jobs.createIndex({ stage: 1, lockedUntil: 1 }),
    c.jobs.createIndex({ versionId: 1 }, { unique: true }),
    c.chats.createIndex({ userId: 1, projectId: 1, updatedAt: -1 }),
    c.messages.createIndex({ userId: 1, chatId: 1, createdAt: 1 }),
    c.messages.createIndex({ userId: 1, sourceDocumentIds: 1 }),
    c.rateLimits.createIndex({ expiresAt: 1 }, { expireAfterSeconds: 0 }),
  ]);

  // The chunks collection must exist before search indexes can be created on it.
  const d = await db();
  const existingCols = await d.listCollections({ name: "chunks" }).toArray();
  if (existingCols.length === 0) await d.createCollection("chunks");

  const dims = await embeddingDims();
  const stored = await c.meta.findOne({ _id: "embedding_dims" });
  if (stored && stored.value !== dims) {
    throw new Error(
      `Embedding dimensions changed (${String(stored.value)} -> ${dims}). ` +
        `Existing vectors are incompatible; re-index or use a fresh database.`,
    );
  }
  await c.meta.updateOne({ _id: "embedding_dims" }, { $set: { value: dims } }, { upsert: true });

  const existing = (await c.chunks.listSearchIndexes().toArray()) as Document[];
  const names = new Set(existing.map((i) => i.name as string));

  if (!names.has(VECTOR_INDEX)) {
    await c.chunks.createSearchIndex({
      name: VECTOR_INDEX,
      type: "vectorSearch",
      definition: {
        fields: [
          { type: "vector", path: "embedding", numDimensions: dims, similarity: "cosine" },
          // Pre-filters: every vector query is restricted to one user's active versions.
          { type: "filter", path: "userId" },
          { type: "filter", path: "versionId" },
        ],
      },
    });
  }
  if (!names.has(TEXT_INDEX)) {
    await c.chunks.createSearchIndex({
      name: TEXT_INDEX,
      type: "search",
      definition: {
        mappings: {
          dynamic: false,
          fields: {
            text: { type: "string", analyzer: "lucene.english" },
            heading: { type: "string", analyzer: "lucene.english" },
            userId: { type: "objectId" },
            versionId: { type: "objectId" },
          },
        },
      },
    });
  }
}

/** Wait until both search indexes report queryable (Atlas builds them asynchronously). */
export async function waitForSearchIndexes(timeoutMs = 120_000): Promise<void> {
  const c = await collections();
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const idx = (await c.chunks.listSearchIndexes().toArray()) as Document[];
    const ok = [VECTOR_INDEX, TEXT_INDEX].every((n) => idx.find((i) => i.name === n)?.queryable === true);
    if (ok) return;
    await new Promise((r) => setTimeout(r, 1000));
  }
  throw new Error("Timed out waiting for Atlas search indexes to become queryable");
}
