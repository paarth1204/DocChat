/**
 * Structure-aware chunking.
 *  - Headings are tracked and stored with every chunk (and prefixed when embedding),
 *    so a chunk deep inside "Section 4.2 Termination" still knows where it is.
 *  - Tables are never mixed with prose. Large tables split by rows with the header
 *    repeated, so every table chunk is self-describing.
 *  - Chunks may span page boundaries; pageStart/pageEnd record that.
 */
export interface InputPage {
  page: number;
  text: string;
}

export interface OutChunk {
  kind: "text" | "table";
  pageStart: number;
  pageEnd: number;
  heading: string | null;
  text: string;
}

const TARGET = 1200;
const MAX = 1800;
const TABLE_MAX = 2200;

type Block = { kind: "heading"; level: number; text: string; page: number } | { kind: "para" | "table"; text: string; page: number };

function toBlocks(pages: InputPage[]): Block[] {
  const blocks: Block[] = [];
  for (const p of pages) {
    const lines = p.text.split(/\r?\n/);
    let para: string[] = [];
    let table: string[] = [];
    const flushPara = () => {
      const t = para.join("\n").trim();
      if (t) blocks.push({ kind: "para", text: t, page: p.page });
      para = [];
    };
    const flushTable = () => {
      if (table.length) blocks.push({ kind: "table", text: table.join("\n"), page: p.page });
      table = [];
    };
    for (const raw of lines) {
      const line = raw.trimEnd();
      const h = /^(#{1,6})\s+(.*)$/.exec(line);
      if (/^\s*\|.*\|\s*$/.test(line)) {
        flushPara();
        table.push(line.trim());
        continue;
      }
      flushTable();
      if (h) {
        flushPara();
        blocks.push({ kind: "heading", level: h[1]!.length, text: h[2]!.trim(), page: p.page });
      } else if (!line.trim()) {
        flushPara();
      } else {
        para.push(line);
      }
    }
    flushPara();
    flushTable();
  }
  return blocks;
}

function splitLong(text: string, max: number): string[] {
  if (text.length <= max) return [text];
  const sentences = text.match(/[^.!?\n]+[.!?]*[\s\n]*/g) ?? [text];
  const out: string[] = [];
  let cur = "";
  for (const s of sentences) {
    if ((cur + s).length > max && cur) {
      out.push(cur.trim());
      cur = "";
    }
    if (s.length > max) {
      for (let i = 0; i < s.length; i += max) out.push(s.slice(i, i + max).trim());
    } else cur += s;
  }
  if (cur.trim()) out.push(cur.trim());
  return out;
}

const isTableSeparator = (r: string) => /^\|?[\s:|-]+\|?$/.test(r.trim()) && r.includes("--");

function splitTable(table: string): string[] {
  const rows = table.split("\n");
  const header = rows.length > 1 && isTableSeparator(rows[1]!) ? rows.slice(0, 2) : rows.slice(0, 1);
  const body = rows.slice(header.length);
  if (table.length <= TABLE_MAX) return [table];
  const headerText = header.join("\n");
  const parts: string[] = [];
  let cur: string[] = [];
  let len = headerText.length;
  for (const r of body) {
    if (len + r.length > TABLE_MAX && cur.length) {
      parts.push([headerText, ...cur].join("\n"));
      cur = [];
      len = headerText.length;
    }
    cur.push(r);
    len += r.length + 1;
  }
  if (cur.length) parts.push([headerText, ...cur].join("\n"));
  return parts;
}

export function chunkPages(pages: InputPage[]): OutChunk[] {
  const blocks = toBlocks(pages);
  const chunks: OutChunk[] = [];
  const path: string[] = [];
  let buf: { text: string; page: number }[] = [];

  const heading = () => (path.length ? path.filter(Boolean).join(" › ") : null);
  const flush = () => {
    if (!buf.length) return;
    const text = buf.map((b) => b.text).join("\n\n").trim();
    if (text) chunks.push({ kind: "text", pageStart: buf[0]!.page, pageEnd: buf[buf.length - 1]!.page, heading: heading(), text });
    buf = [];
  };
  const bufLen = () => buf.reduce((s, b) => s + b.text.length + 2, 0);

  for (const b of blocks) {
    if (b.kind === "heading") {
      flush();
      path.length = Math.min(path.length, b.level - 1);
      while (path.length < b.level - 1) path.push("");
      path.push(b.text.slice(0, 160));
      continue;
    }
    if (b.kind === "table") {
      // A short lead-in paragraph ("Table 3: Fees") stays attached to its table.
      const lead = buf.length && bufLen() < 300 ? buf.map((x) => x.text).join("\n\n") : null;
      if (lead) buf = [];
      flush();
      for (const part of splitTable(b.text)) {
        chunks.push({ kind: "table", pageStart: b.page, pageEnd: b.page, heading: heading(), text: lead ? `${lead}\n\n${part}` : part });
      }
      continue;
    }
    for (const piece of splitLong(b.text, MAX)) {
      if (bufLen() + piece.length > TARGET && buf.length) flush();
      buf.push({ text: piece, page: b.page });
    }
  }
  flush();
  return chunks;
}

/**
 * Splits a chunk into the minimal units Claude may cite (search_result content blocks).
 * Tables: the header first, then one block per row. Prose: sentence groups of ~220 chars.
 */
export function citationBlocks(kind: "text" | "table", text: string): string[] {
  if (kind === "table") {
    const lines = text.split("\n");
    const firstRow = lines.findIndex((l) => l.trim().startsWith("|"));
    if (firstRow >= 0) {
      const lead = lines.slice(0, firstRow).join("\n").trim();
      const hasSep = isTableSeparator(lines[firstRow + 1] ?? "");
      const headerEnd = firstRow + (hasSep ? 2 : 1);
      const header = lines.slice(firstRow, headerEnd).join("\n");
      const rows = lines.slice(headerEnd).filter((l) => l.trim());
      return [lead ? `${lead}\n${header}` : header, ...rows];
    }
  }
  const sentences = text.match(/[^.!?\n]+(?:[.!?]+|\n|$)\s*/g) ?? [text];
  const blocks: string[] = [];
  let cur = "";
  for (const s of sentences) {
    if (cur && (cur + s).length > 220) {
      blocks.push(cur.trim());
      cur = "";
    }
    cur += s;
  }
  if (cur.trim()) blocks.push(cur.trim());
  return blocks.length ? blocks : [text];
}

/** Text actually embedded: document + section context, then the chunk. */
export function embeddingText(title: string, heading: string | null, text: string): string {
  return `${title}${heading ? ` › ${heading}` : ""}\n\n${text}`;
}
