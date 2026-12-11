import { extractTextItems, getDocumentProxy, inspectPages } from "unpdf";
import { PDFDocument } from "pdf-lib";

export interface ParsedPage {
  page: number;
  text: string;
  /** Why this page should go to vision, if at all. */
  visionReason: "table" | "scan" | null;
}

interface Item {
  str: string;
  x: number;
  y: number;
  width: number;
  height: number;
  fontSize: number;
}

export async function pdfPageCount(bytes: Uint8Array): Promise<number> {
  const pdf = await getDocumentProxy(new Uint8Array(bytes));
  const n = pdf.numPages;
  await pdf.loadingTask.destroy();
  return n;
}

/** Text-layer extraction with layout heuristics, for the given 1-based page numbers. */
export async function parsePdfPages(bytes: Uint8Array, pages: number[]): Promise<ParsedPage[]> {
  const pdf = await getDocumentProxy(new Uint8Array(bytes));
  try {
    const [{ items }, { pages: inspections }] = await Promise.all([
      extractTextItems(pdf, { pages }),
      inspectPages(pdf, { pages }),
    ]);
    return pages.map((page, i) => {
      const pageItems = (items[i] ?? []) as Item[];
      const insp = inspections[i];
      const { text, tableLike } = layoutPage(pageItems);
      const visibleChars = (insp?.textLength ?? 0) - (insp?.invisibleTextLength ?? 0);
      const scanned = visibleChars < 40 && (insp?.imageCoverage ?? 0) > 0.25;
      return {
        page,
        text,
        visionReason: scanned ? "scan" : tableLike ? "table" : null,
      };
    });
  } finally {
    await pdf.loadingTask.destroy();
  }
}

/**
 * Rebuilds lines from positioned text items and flags pages that look tabular:
 * several lines split into 3+ cells by wide horizontal gaps, in a run.
 */
export function layoutPage(items: Item[]): { text: string; tableLike: boolean } {
  const usable = items.filter((it) => it.str && it.str.trim());
  if (usable.length === 0) return { text: "", tableLike: false };

  const sizes = usable.map((i) => i.fontSize || i.height || 10).sort((a, b) => a - b);
  const medianSize = sizes[Math.floor(sizes.length / 2)] || 10;

  // Group into lines by y (PDF origin is bottom-left, so sort descending).
  const sorted = [...usable].sort((a, b) => b.y - a.y || a.x - b.x);
  const lines: { y: number; size: number; items: Item[] }[] = [];
  for (const it of sorted) {
    const tol = Math.max(2, (it.fontSize || medianSize) * 0.45);
    const line = lines.find((l) => Math.abs(l.y - it.y) <= tol);
    if (line) line.items.push(it);
    else lines.push({ y: it.y, size: it.fontSize || medianSize, items: [it] });
  }
  lines.sort((a, b) => b.y - a.y);

  type Rec = { cells: string[]; heading: boolean; gapBefore: boolean; y: number };
  const recs: Rec[] = [];
  let prevY: number | null = null;

  for (const line of lines) {
    line.items.sort((a, b) => a.x - b.x);
    const cells: string[] = [];
    let cur = "";
    let lastEnd: number | null = null;
    for (const it of line.items) {
      const charW = (it.fontSize || medianSize) * 0.5;
      const gap = lastEnd === null ? 0 : it.x - lastEnd;
      if (lastEnd !== null && gap > charW * 3) {
        cells.push(cur.trim());
        cur = "";
      } else if (lastEnd !== null && gap > charW * 0.25 && !cur.endsWith(" ") && !it.str.startsWith(" ")) {
        cur += " ";
      }
      cur += it.str;
      lastEnd = it.x + it.width;
    }
    cells.push(cur.trim());
    const nonEmpty = cells.filter(Boolean);
    const gapBefore = prevY !== null && prevY - line.y > line.size * 1.9;
    prevY = line.y;
    const heading = line.size >= medianSize * 1.3 && nonEmpty.join(" ").length < 120 && nonEmpty.length === 1;
    recs.push({ cells: nonEmpty, heading, gapBefore, y: line.y });
  }

  // A row continues a table run if it follows without a paragraph-sized gap, or if it sits at
  // the run's own row pitch: padded table rows are often spaced about 2x the font size, which
  // would otherwise read as a paragraph break after every row.
  const continuesRun = (start: number, j: number) => {
    const r = recs[j]!;
    if (r.cells.length < 3) return false;
    if (j === start || j - start < 2 || !r.gapBefore) return true;
    const pitch = recs[start]!.y - recs[start + 1]!.y;
    const gap = recs[j - 1]!.y - r.y;
    return Math.abs(gap - pitch) <= Math.max(1, pitch * 0.2);
  };

  // Runs of 3+ consecutive multi-cell lines are rendered as Markdown tables. This is the
  // text-layer fallback; pages flagged tableLike are re-read by vision when allowed.
  const out: string[] = [];
  let maxRun = 0;
  let multiCellLines = 0;
  for (let i = 0; i < recs.length; ) {
    let j = i;
    while (j < recs.length && continuesRun(i, j)) j++;
    const run = j - i;
    if (run >= 3) {
      multiCellLines += run;
      maxRun = Math.max(maxRun, run);
      const width = Math.max(...recs.slice(i, j).map((r) => r.cells.length));
      const row = (cells: string[]) => `| ${[...cells, ...Array(width - cells.length).fill("")].map((c) => c.replace(/\|/g, "\\|")).join(" | ")} |`;
      out.push("");
      out.push(row(recs[i]!.cells));
      out.push(`| ${Array(width).fill("---").join(" | ")} |`);
      for (let k = i + 1; k < j; k++) out.push(row(recs[k]!.cells));
      out.push("");
      i = j;
      continue;
    }
    const r = recs[i]!;
    if (r.cells.length >= 3) multiCellLines++;
    if (r.gapBefore) out.push("");
    const text = r.cells.join("   ");
    out.push(r.heading ? `## ${text}` : text);
    i++;
  }

  const tableLike = maxRun >= 3 && multiCellLines >= 4;
  return { text: out.join("\n").replace(/\n{3,}/g, "\n\n").trim(), tableLike };
}

/** Single-page PDFs for vision, built from one load of the source. */
export async function extractPdfPages(bytes: Uint8Array, pages: number[]): Promise<Map<number, Buffer>> {
  const src = await PDFDocument.load(bytes, { ignoreEncryption: true });
  const out = new Map<number, Buffer>();
  for (const p of pages) {
    const doc = await PDFDocument.create();
    const [copied] = await doc.copyPages(src, [p - 1]);
    doc.addPage(copied!);
    out.set(p, Buffer.from(await doc.save()));
  }
  return out;
}
