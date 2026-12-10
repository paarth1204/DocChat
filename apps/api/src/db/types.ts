import type { ObjectId } from "mongodb";

export interface UserDoc {
  _id: ObjectId;
  email: string;
  passwordHash: string;
  createdAt: Date;
}

export interface SessionDoc {
  /** sha256 of the session token; the raw token only lives in the cookie. */
  _id: string;
  userId: ObjectId;
  createdAt: Date;
  expiresAt: Date;
}

/** A user's workspace: its documents, and chats that search only those documents. */
export interface ProjectDoc {
  _id: ObjectId;
  userId: ObjectId;
  name: string;
  createdAt: Date;
  updatedAt: Date;
}

export interface DocumentDoc {
  _id: ObjectId;
  userId: ObjectId;
  projectId: ObjectId;
  title: string;
  /** The only version retrieval may read from. Null until the first version is ready. */
  currentVersionId: ObjectId | null;
  createdAt: Date;
  updatedAt: Date;
}

export type VersionStatus =
  | "queued"
  | "parsing"
  | "reading_tables"
  | "chunking"
  | "embedding"
  | "summarizing"
  | "ready"
  | "failed"
  | "superseded";

export interface VersionDoc {
  _id: ObjectId;
  userId: ObjectId;
  documentId: ObjectId;
  n: number;
  filename: string;
  mime: string;
  size: number;
  fileKey: string | null;
  status: VersionStatus;
  progress: { done: number; total: number };
  pageCount: number | null;
  visionPages: number;
  summary: string | null;
  topics: string[];
  suggestedQuestions: string[];
  warnings: string[];
  error: string | null;
  createdAt: Date;
  readyAt: Date | null;
  supersededAt: Date | null;
}

export type PageMethod = "text" | "vision" | "empty";

export interface PageDoc {
  _id: ObjectId;
  userId: ObjectId;
  versionId: ObjectId;
  /** 1-based page number; for non-paginated formats every section is "page" 1..n. */
  page: number;
  paginated: boolean;
  text: string;
  method: PageMethod;
  needsVision: boolean;
}

export interface ChunkDoc {
  _id: ObjectId;
  userId: ObjectId;
  documentId: ObjectId;
  versionId: ObjectId;
  ord: number;
  kind: "text" | "table";
  pageStart: number;
  pageEnd: number;
  paginated: boolean;
  heading: string | null;
  text: string;
  embedding: number[] | null;
}

export type JobStage = "parse" | "vision" | "chunk" | "embed" | "summarize" | "activate" | "done" | "failed";

export interface JobDoc {
  _id: ObjectId;
  userId: ObjectId;
  documentId: ObjectId;
  versionId: ObjectId;
  stage: JobStage;
  cursor: number;
  attempts: number;
  lockedUntil: Date;
  updatedAt: Date;
  error: string | null;
}

export interface ChatDoc {
  _id: ObjectId;
  userId: ObjectId;
  title: string;
  /** Retrieval reads only this project's documents. */
  projectId: ObjectId;
  createdAt: Date;
  updatedAt: Date;
}

export interface Citation {
  n: number;
  chunkId: ObjectId;
  documentId: ObjectId;
  versionId: ObjectId;
  versionN: number;
  filename: string;
  pageStart: number;
  pageEnd: number;
  paginated: boolean;
  heading: string | null;
  citedText: string;
  /** Set when the source document was deleted; citedText is then blanked. */
  deleted?: boolean;
}

export interface AnswerBlock {
  text: string;
  cites: number[];
}

export type MessageOutcome = "answered" | "not_found" | "redacted" | "error";

export interface MessageDoc {
  _id: ObjectId;
  userId: ObjectId;
  chatId: ObjectId;
  role: "user" | "assistant";
  content: string;
  blocks?: AnswerBlock[];
  citations?: Citation[];
  /** Documents this answer drew on — used to redact it if any of them is deleted. */
  sourceDocumentIds?: ObjectId[];
  outcome?: MessageOutcome;
  createdAt: Date;
}

export interface RateLimitDoc {
  _id: string;
  count: number;
  expiresAt: Date;
}

export interface MetaDoc {
  _id: string;
  value: unknown;
}
