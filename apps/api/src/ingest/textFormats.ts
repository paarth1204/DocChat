import mammoth from "mammoth";

/**
 * Non-paginated formats become a list of "sections" (stored like pages, with
 * paginated=false) so the rest of the pipeline is identical.
 */
export async function docxToMarkdown(bytes: Buffer): Promise<string> {
  const { value: html } = await mammoth.convertToHtml({ buffer: bytes });
  return htmlToMarkdown(html);
}

const decode = (s: string) =>
  s
    .replace(/<[^>]+>/g, "")
    .replace(/&nbsp;/g, " ")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&amp;/g, "&")
    .replace(/\s+/g, " ")
    .trim();

/** Minimal converter for mammoth's simple, well-formed HTML. Keeps tables as Markdown tables. */
export function htmlToMarkdown(html: string): string {
  const out: string[] = [];
  const re = /<(h[1-6]|p|li|table)\b[^>]*>([\s\S]*?)<\/\1>/gi;
  let m: RegExpExecArray | null;
  while ((m = re.exec(html))) {
    const tag = m[1]!.toLowerCase();
    const inner = m[2]!;
    if (tag === "table") {
      const rows = [...inner.matchAll(/<tr\b[^>]*>([\s\S]*?)<\/tr>/gi)].map((r) =>
        [...r[1]!.matchAll(/<t[dh]\b[^>]*>([\s\S]*?)<\/t[dh]>/gi)].map((c) => decode(c[1]!).replace(/\|/g, "\\|")),
      );
      if (rows.length === 0) continue;
      const width = Math.max(...rows.map((r) => r.length));
      const pad = (r: string[]) => [...r, ...Array(width - r.length).fill("")];
      out.push("");
      out.push(`| ${pad(rows[0]!).join(" | ")} |`);
      out.push(`| ${Array(width).fill("---").join(" | ")} |`);
      for (const r of rows.slice(1)) out.push(`| ${pad(r).join(" | ")} |`);
      out.push("");
    } else if (tag.startsWith("h")) {
      const t = decode(inner);
      if (t) out.push("", `${"#".repeat(Number(tag[1]))} ${t}`, "");
    } else if (tag === "li") {
      const t = decode(inner);
      if (t) out.push(`- ${t}`);
    } else {
      const t = decode(inner);
      if (t) out.push(t, "");
    }
  }
  return out.join("\n").replace(/\n{3,}/g, "\n\n").trim();
}

/** Split long markdown/plain text into sections at headings, ~6k chars each. */
export function splitSections(md: string, target = 6000): string[] {
  const lines = md.split(/\r?\n/);
  const sections: string[] = [];
  let cur: string[] = [];
  let len = 0;
  const flush = () => {
    const s = cur.join("\n").trim();
    if (s) sections.push(s);
    cur = [];
    len = 0;
  };
  for (const line of lines) {
    const isHeading = /^#{1,2}\s/.test(line);
    if ((isHeading && len > target * 0.5) || len > target) {
      // Never cut inside a table.
      if (!/^\s*\|/.test(line)) flush();
    }
    cur.push(line);
    len += line.length + 1;
  }
  flush();
  return sections.length ? sections : [""];
}
