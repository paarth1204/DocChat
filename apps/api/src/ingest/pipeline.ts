/**
 * Resumable ingestion. A job advances one small step at a time (a batch of pages,
 * a batch of embeddings, ...) and persists its cursor, so it survives serverless time
 * limits, restarts and crashes. The version only becomes answerable in `activate`.
 */
import { config } from "../config.js";
import type { UserRepo } from "../db/repo.js";
import type { JobDoc, JobStage, VersionDoc } from "../db/types.js";
import { fileStore, deleteFilesQuietly } from "../storage/fileStore.js";
import { getLlm } from "../ai/claude.js";
import { getEmbedder } from "../ai/embeddings.js";
import { extractPdfPages, parsePdfPages, pdfPageCount } from "./pdf.js";
import { docxToMarkdown, splitSections } from "./textFormats.js";
import { chunkPages, embeddingText } from "./chunk.js";

const PDF_PAGES_PER_STEP = 40;
const VISION_PAGES_PER_STEP = 6;
const VISION_CONCURRENCY = 3;
const EMBED_PER_STEP = 128;

export const SUPPORTED_MIME: Record<string, "pdf" | "docx" | "text"> = {
  "application/pdf": "pdf",
  "application/vnd.openxmlformats-officedocument.wordprocessingml.document": "docx",
  "text/plain": "text",
  "text/markdown": "text",
};

export function kindFor(mime: string, filename: string): "pdf" | "docx" | "text" | null {
  const byMime = SUPPORTED_MIME[mime.split(";")[0]!.trim().toLowerCase()];
  if (byMime) return byMime;
  const ext = filename.toLowerCase().split(".").pop();
  if (ext === "pdf") return "pdf";
  if (ext === "docx") return "docx";
  if (ext === "txt" || ext === "md" || ext === "markdown") return "text";
  return null;
}

/** User-facing failure; its message is shown on the document card. */
export class IngestError extends Error {}

interface StepResult {
  stage: JobStage;
  cursor: number;
}

export async function executeStep(job: JobDoc, version: VersionDoc, repo: UserRepo): Promise<StepResult> {
  switch (job.stage) {
    case "parse":
      return parseStep(job, version, repo);
    case "vision":
      return visionStep(version, repo);
    case "chunk":
      return chunkStep(version, repo);
    case "embed":
      return embedStep(version, repo);
    case "summarize":
      return summarizeStep(version, repo);
    case "activate": {
      const oldKeys = await repo.activateVersion(version._id);
      await deleteFilesQuietly(oldKeys);
      return { stage: "done", cursor: 0 };
    }
    default:
      return { stage: job.stage, cursor: job.cursor };
  }
}

async function loadFile(v: VersionDoc): Promise<Buffer> {
  if (!v.fileKey) throw new IngestError("The uploaded file is missing.");
  return fileStore().get(v.fileKey);
}

async function parseStep(job: JobDoc, v: VersionDoc, repo: UserRepo): Promise<StepResult> {
  const kind = kindFor(v.mime, v.filename);
  if (!kind) throw new IngestError("Unsupported file type. Upload PDF, DOCX, TXT or Markdown.");
  const bytes = await loadFile(v);

  if (kind !== "pdf") {
    await repo.setVersionStatus(v._id, "parsing", { done: 0, total: 1 });
    let md: string;
    if (kind === "docx") {
      try {
        md = await docxToMarkdown(bytes);
      } catch {
        throw new IngestError("This Word file could not be read. Is it a valid .docx?");
      }
    } else {
      md = bytes.toString("utf8").replace(/\u0000/g, "");
    }
    const sections = splitSections(md);
    await repo.upsertPages(
      v._id,
      sections.map((text, i) => ({ page: i + 1, paginated: false, text, method: "text" as const, needsVision: false })),
    );
    await repo.updateVersion(v._id, { pageCount: sections.length });
    return { stage: "chunk", cursor: 0 };
  }

  let total = v.pageCount;
  if (total === null) {
    try {
      total = await pdfPageCount(bytes);
    } catch {
      throw new IngestError("This PDF could not be opened. It may be damaged or password-protected.");
    }
    if (total > config.MAX_PAGES) throw new IngestError(`This PDF has ${total} pages; the limit is ${config.MAX_PAGES}.`);
    await repo.updateVersion(v._id, { pageCount: total });
  }
  const start = job.cursor + 1;
  const pages = Array.from({ length: Math.min(PDF_PAGES_PER_STEP, total - job.cursor) }, (_, i) => start + i);
  await repo.setVersionStatus(v._id, "parsing", { done: job.cursor, total });
  const parsed = await parsePdfPages(bytes, pages);
  await repo.upsertPages(
    v._id,
    parsed.map((p) => ({
      page: p.page,
      paginated: true,
      text: p.text,
      method: p.text ? ("text" as const) : ("empty" as const),
      needsVision: p.visionReason !== null,
    })),
  );
  const cursor = job.cursor + pages.length;
  if (cursor < total) return { stage: "parse", cursor };

  // Cost guard: only the first VISION_PAGE_CAP flagged pages go to vision.
  const flagged = await repo.listPages(v._id, { needsVision: true });
  if (flagged.length > config.VISION_PAGE_CAP) {
    const overflow = flagged.slice(config.VISION_PAGE_CAP);
    await repo.upsertPages(
      v._id,
      overflow.map((p) => ({ page: p.page, paginated: true, text: p.text, method: p.method, needsVision: false })),
    );
    const skipped = overflow.map((p) => p.page);
    await repo.addVersionWarning(
      v._id,
      `${skipped.length} pages with tables or scanned content were read from the text layer only (limit ${config.VISION_PAGE_CAP} per document): pages ${compactRanges(skipped)}. Tables on those pages may be less accurate.`,
    );
  }
  return { stage: "vision", cursor: 0 };
}

async function visionStep(v: VersionDoc, repo: UserRepo): Promise<StepResult> {
  const pending = await repo.listPages(v._id, { needsVision: true });
  const done = v.visionPages;
  await repo.setVersionStatus(v._id, "reading_tables", { done, total: done + pending.length });
  if (pending.length === 0) return { stage: "chunk", cursor: 0 };

  const batch = pending.slice(0, VISION_PAGES_PER_STEP);
  const bytes = await loadFile(v);
  const singles = await extractPdfPages(bytes, batch.map((p) => p.page));
  const llm = getLlm();
  const results: { page: number; text: string; method: "text" | "vision" | "empty"; failed: boolean }[] = [];

  for (let i = 0; i < batch.length; i += VISION_CONCURRENCY) {
    const group = batch.slice(i, i + VISION_CONCURRENCY);
    const settled = await Promise.allSettled(group.map((p) => llm.transcribePage(singles.get(p.page)!)));
    settled.forEach((r, j) => {
      const p = group[j]!;
      if (r.status === "fulfilled" && r.value.trim()) {
        results.push({ page: p.page, text: r.value, method: "vision", failed: false });
      } else {
        // Fall back to whatever the text layer had.
        results.push({ page: p.page, text: p.text, method: p.text ? "text" : "empty", failed: r.status === "rejected" });
      }
    });
  }
  await repo.upsertPages(
    v._id,
    results.map((r) => ({ page: r.page, paginated: true, text: r.text, method: r.method, needsVision: false })),
  );
  const failed = results.filter((r) => r.failed).map((r) => r.page);
  if (failed.length) {
    await repo.addVersionWarning(v._id, `Pages ${compactRanges(failed)} could not be read visually; their text layer was used instead.`);
  }
  await repo.updateVersion(v._id, { visionPages: done + results.filter((r) => r.method === "vision").length });
  return { stage: "vision", cursor: 0 };
}

async function chunkStep(v: VersionDoc, repo: UserRepo): Promise<StepResult> {
  await repo.setVersionStatus(v._id, "chunking", { done: 0, total: 1 });
  const pages = await repo.listPages(v._id);
  const empty = pages.filter((p) => !p.text.trim()).map((p) => p.page);
  if (empty.length && pages[0]?.paginated) {
    await repo.addVersionWarning(v._id, `No readable text on pages ${compactRanges(empty)}.`);
  }
  const chunks = chunkPages(pages.map((p) => ({ page: p.page, text: p.text })));
  if (chunks.length === 0) {
    throw new IngestError("No readable text was found in this file. If it is a scan, the pages could not be read.");
  }
  const paginated = pages[0]?.paginated ?? true;
  await repo.replaceChunks(
    v._id,
    v.documentId,
    chunks.map((c, i) => ({ ...c, ord: i, paginated, embedding: null })),
  );
  return { stage: "embed", cursor: 0 };
}

async function embedStep(v: VersionDoc, repo: UserRepo): Promise<StepResult> {
  const [total, embedded] = await Promise.all([repo.countChunks(v._id), repo.countChunks(v._id, true)]);
  await repo.setVersionStatus(v._id, "embedding", { done: embedded, total });
  const batch = await repo.chunksNeedingEmbedding(v._id, EMBED_PER_STEP);
  if (batch.length === 0) return { stage: "summarize", cursor: 0 };
  const { doc } = await repo.getDocument(v.documentId);
  const vectors = await getEmbedder().embed(batch.map((c) => embeddingText(doc.title, c.heading, c.text)), "document");
  await repo.setEmbeddings(batch.map((c, i) => ({ id: c._id, embedding: vectors[i]! })));
  return { stage: "embed", cursor: 0 };
}

const INJECTION_PATTERNS = [
  /ignore (all |any )?(the )?(previous|prior|above|earlier) (instructions|prompts|messages)/i,
  /disregard (all |any )?(the )?(previous|prior|above|system) (instructions|prompt)/i,
  /\b(system prompt|developer message)\b/i,
  /\byou are (now )?(an? )?(ai|assistant|language model|llm|chatbot)\b/i,
  /\b(if you are|as) an? (ai|llm|language model|assistant)\b/i,
];

async function summarizeStep(v: VersionDoc, repo: UserRepo): Promise<StepResult> {
  await repo.setVersionStatus(v._id, "summarizing", { done: 0, total: 1 });
  const chunks = await repo.listChunks(v._id);
  if (chunks.some((c) => INJECTION_PATTERNS.some((re) => re.test(c.text)))) {
    await repo.addVersionWarning(
      v._id,
      "This document contains text addressed to AI assistants (for example “ignore previous instructions”). It is treated as plain content and never followed.",
    );
  }
  let excerpt = "";
  for (const c of chunks) {
    if (excerpt.length > 16_000) break;
    excerpt += `${c.heading ? `[${c.heading}]\n` : ""}${c.text}\n\n`;
  }
  try {
    const s = await getLlm().summarize(excerpt, v.filename);
    await repo.updateVersion(v._id, { summary: s.summary, topics: s.topics, suggestedQuestions: s.suggestedQuestions });
  } catch (err) {
    // A summary is helpful, not required: the document is still answerable.
    console.error("[ingest] summary failed:", (err as Error).message);
  }
  return { stage: "activate", cursor: 0 };
}

export function compactRanges(nums: number[]): string {
  const s = [...nums].sort((a, b) => a - b);
  const out: string[] = [];
  for (let i = 0; i < s.length; i++) {
    const start = s[i]!;
    while (i + 1 < s.length && s[i + 1] === s[i]! + 1) i++;
    out.push(start === s[i] ? `${start}` : `${start}–${s[i]}`);
  }
  return out.join(", ");
}

