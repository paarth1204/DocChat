export interface User {
  id: string;
  email: string;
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

export interface Version {
  id: string;
  n: number;
  filename: string;
  mime: string;
  size: number;
  status: VersionStatus;
  progress: { done: number; total: number };
  pageCount: number | null;
  visionPages: number;
  summary: string | null;
  topics: string[];
  suggestedQuestions: string[];
  warnings: string[];
  error: string | null;
  createdAt: string;
  readyAt: string | null;
  supersededAt: string | null;
}

export interface Project {
  id: string;
  name: string;
  documents: number;
  chats: number;
  createdAt: string;
  updatedAt: string;
}

export interface DocumentItem {
  id: string;
  projectId: string;
  title: string;
  createdAt: string;
  updatedAt: string;
  current: Version | null;
  pending: Version | null;
}

export interface Chat {
  id: string;
  title: string;
  projectId: string;
  createdAt: string;
  updatedAt: string;
}

export interface Citation {
  n: number;
  chunkId: string;
  documentId: string;
  versionId: string;
  versionN: number;
  filename: string;
  pageStart: number;
  pageEnd: number;
  paginated: boolean;
  heading: string | null;
  citedText: string;
  superseded: boolean;
}

export interface Message {
  id: string;
  role: "user" | "assistant";
  content: string;
  outcome: "answered" | "not_found" | "redacted" | "error" | null;
  blocks: { text: string; cites: number[] }[] | null;
  citations: Citation[];
  createdAt: string;
}

export interface ChunkDetail {
  id: string;
  documentId: string;
  versionId: string;
  versionN: number;
  filename: string;
  mime: string;
  kind: "text" | "table";
  heading: string | null;
  pageStart: number;
  pageEnd: number;
  paginated: boolean;
  text: string;
  superseded: boolean;
}

export interface AppConfig {
  uploadMode: "local" | "blob";
  maxUploadMb: number;
  accept: string[];
  maxPages: number;
}

export class ApiError extends Error {
  constructor(
    public status: number,
    message: string,
  ) {
    super(message);
  }
}

export async function api<T>(path: string, init: RequestInit & { json?: unknown } = {}): Promise<T> {
  const headers = new Headers(init.headers);
  headers.set("x-docchat", "1");
  let body = init.body;
  if (init.json !== undefined) {
    headers.set("content-type", "application/json");
    body = JSON.stringify(init.json);
  }
  const res = await fetch(`/api${path}`, { ...init, headers, body, credentials: "same-origin" });
  if (!res.ok) {
    let message = `Request failed (${res.status})`;
    try {
      const j = (await res.json()) as { error?: string };
      if (j.error) message = j.error;
    } catch {
      /* not JSON */
    }
    throw new ApiError(res.status, message);
  }
  return (await res.json()) as T;
}

export type AskEvent =
  | { event: "user"; data: Message }
  | { event: "status"; data: { status: "searching" | "answering" } }
  | { event: "delta"; data: { text: string } }
  | { event: "done"; data: Message };

/** POSTs a question and yields Server-Sent Events as they arrive. */
export async function* askStream(chatId: string, content: string, signal?: AbortSignal): AsyncGenerator<AskEvent> {
  const res = await fetch(`/api/chats/${chatId}/messages`, {
    method: "POST",
    headers: { "content-type": "application/json", "x-docchat": "1", accept: "text/event-stream" },
    body: JSON.stringify({ content }),
    credentials: "same-origin",
    signal,
  });
  if (!res.ok || !res.body) {
    let message = `Request failed (${res.status})`;
    try {
      message = ((await res.json()) as { error?: string }).error ?? message;
    } catch {
      /* ignore */
    }
    throw new ApiError(res.status, message);
  }
  const reader = res.body.pipeThrough(new TextDecoderStream()).getReader();
  let buf = "";
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    buf += value;
    let idx: number;
    while ((idx = buf.indexOf("\n\n")) >= 0) {
      const raw = buf.slice(0, idx);
      buf = buf.slice(idx + 2);
      const event = /^event: (.*)$/m.exec(raw)?.[1];
      const data = /^data: (.*)$/m.exec(raw)?.[1];
      if (event && data) yield { event, data: JSON.parse(data) } as AskEvent;
    }
  }
}

export function locationLabel(c: { paginated: boolean; pageStart: number; pageEnd: number }) {
  if (!c.paginated) return null;
  return c.pageStart === c.pageEnd ? `p. ${c.pageStart}` : `pp. ${c.pageStart}–${c.pageEnd}`;
}

export function statusLabel(v: Version): string {
  const pct = v.progress.total ? ` ${Math.round((v.progress.done / v.progress.total) * 100)}%` : "";
  switch (v.status) {
    case "queued":
      return "Queued";
    case "parsing":
      return `Reading pages${v.progress.total > 1 ? ` ${v.progress.done}/${v.progress.total}` : ""}`;
    case "reading_tables":
      return `Reading tables & scans${v.progress.total ? ` ${v.progress.done}/${v.progress.total}` : ""}`;
    case "chunking":
      return "Organizing";
    case "embedding":
      return `Indexing${pct}`;
    case "summarizing":
      return "Summarizing";
    case "ready":
      return "Ready";
    case "failed":
      return "Failed";
    case "superseded":
      return "Replaced";
  }
}

export const isProcessing = (v: Version | null) => !!v && !["ready", "failed", "superseded"].includes(v.status);
