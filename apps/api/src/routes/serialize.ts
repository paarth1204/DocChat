import type { ChatDoc, DocumentDoc, MessageDoc, ProjectDoc, VersionDoc } from "../db/types.js";

export function project(p: ProjectDoc, documents: number, chats: number) {
  return { id: p._id.toHexString(), name: p.name, documents, chats, createdAt: p.createdAt, updatedAt: p.updatedAt };
}

export function version(v: VersionDoc) {
  return {
    id: v._id.toHexString(),
    n: v.n,
    filename: v.filename,
    mime: v.mime,
    size: v.size,
    status: v.status,
    progress: v.progress,
    pageCount: v.pageCount,
    visionPages: v.visionPages,
    summary: v.summary,
    topics: v.topics,
    suggestedQuestions: v.suggestedQuestions,
    warnings: v.warnings,
    error: v.error,
    createdAt: v.createdAt,
    readyAt: v.readyAt,
    supersededAt: v.supersededAt,
  };
}

export function document(d: DocumentDoc, current: VersionDoc | null, pending: VersionDoc | null) {
  return {
    id: d._id.toHexString(),
    projectId: d.projectId.toHexString(),
    title: d.title,
    createdAt: d.createdAt,
    updatedAt: d.updatedAt,
    current: current ? version(current) : null,
    pending: pending ? version(pending) : null,
  };
}

export function chat(c: ChatDoc) {
  return {
    id: c._id.toHexString(),
    title: c.title,
    projectId: c.projectId.toHexString(),
    createdAt: c.createdAt,
    updatedAt: c.updatedAt,
  };
}

/** `liveVersions` = versions that still exist and are current, to flag stale citations. */
export function message(m: MessageDoc, versionStatus: Map<string, VersionDoc["status"]> = new Map()) {
  return {
    id: m._id.toHexString(),
    role: m.role,
    content: m.content,
    outcome: m.outcome ?? null,
    blocks: m.blocks ?? null,
    citations:
      m.citations?.map((c) => {
        const status = versionStatus.get(c.versionId.toHexString());
        return {
          n: c.n,
          chunkId: c.chunkId.toHexString(),
          documentId: c.documentId.toHexString(),
          versionId: c.versionId.toHexString(),
          versionN: c.versionN,
          filename: c.filename,
          pageStart: c.pageStart,
          pageEnd: c.pageEnd,
          paginated: c.paginated,
          heading: c.heading,
          citedText: c.citedText,
          superseded: status === "superseded",
        };
      }) ?? [],
    createdAt: m.createdAt,
  };
}
