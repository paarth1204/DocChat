"use client";

import { Fragment, type ReactNode } from "react";

/**
 * Small Markdown renderer for answers and source passages: paragraphs, lists, headings,
 * tables, **bold**, `code`. Citation markers (\u0001 1,2 \u0002) become chips.
 * No raw HTML is ever rendered, so document text can't inject markup.
 */
export const CITE_OPEN = "\u0001";
export const CITE_CLOSE = "\u0002";

interface Props {
  text: string;
  renderCite?: (n: number) => ReactNode;
  highlightRows?: (row: string) => boolean;
}

export function Markdown({ text, renderCite, highlightRows }: Props) {
  const lines = text.replace(/\r\n/g, "\n").split("\n");
  const out: ReactNode[] = [];
  let i = 0;
  let key = 0;

  const inline = (s: string) => renderInline(s, renderCite);

  while (i < lines.length) {
    const line = lines[i]!;
    if (!line.trim()) {
      i++;
      continue;
    }
    // Table
    if (/^\s*\|.*\|\s*$/.test(line)) {
      const rows: string[] = [];
      while (i < lines.length && /^\s*\|.*\|\s*$/.test(lines[i]!)) rows.push(lines[i++]!.trim());
      const isSep = (r: string) => /^\|?[\s:|-]+\|?$/.test(r) && r.includes("--");
      const hasHeader = rows.length > 1 && isSep(rows[1]!);
      const cells = (r: string) =>
        r
          .replace(/^\|/, "")
          .replace(/\|$/, "")
          .split(/(?<!\\)\|/)
          .map((c) => c.trim().replace(/\\\|/g, "|"));
      const body = rows.filter((r, idx) => !(hasHeader && idx === 1) && !(hasHeader && idx === 0));
      out.push(
        <div key={key++} className="overflow-x-auto">
          <table>
            {hasHeader && (
              <thead>
                <tr>
                  {cells(rows[0]!).map((c, j) => (
                    <th key={j}>{inline(c)}</th>
                  ))}
                </tr>
              </thead>
            )}
            <tbody>
              {body.map((r, ri) => (
                <tr key={ri} className={highlightRows?.(r) ? "bg-amber-100" : undefined}>
                  {cells(r).map((c, j) => (
                    <td key={j}>{inline(c)}</td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>,
      );
      continue;
    }
    // Heading
    const h = /^(#{1,6})\s+(.*)$/.exec(line);
    if (h) {
      out.push(
        <p key={key++} className="font-semibold">
          {inline(h[2]!)}
        </p>,
      );
      i++;
      continue;
    }
    // Lists
    if (/^\s*([-*•]|\d+[.)])\s+/.test(line)) {
      const ordered = /^\s*\d+[.)]\s+/.test(line);
      const items: string[] = [];
      while (i < lines.length && /^\s*([-*•]|\d+[.)])\s+/.test(lines[i]!)) {
        let item = lines[i]!.replace(/^\s*([-*•]|\d+[.)])\s+/, "");
        i++;
        // Continuation lines (indented, or citation markers on their own line)
        while (i < lines.length && lines[i]!.trim() && /^\s{2,}\S/.test(lines[i]!)) item += " " + lines[i++]!.trim();
        items.push(item);
      }
      const List = ordered ? "ol" : "ul";
      out.push(
        <List key={key++}>
          {items.map((it, j) => (
            <li key={j}>{inline(it)}</li>
          ))}
        </List>,
      );
      continue;
    }
    // Paragraph
    const para: string[] = [];
    while (
      i < lines.length &&
      lines[i]!.trim() &&
      !/^\s*\|.*\|\s*$/.test(lines[i]!) &&
      !/^#{1,6}\s/.test(lines[i]!) &&
      !/^\s*([-*•]|\d+[.)])\s+/.test(lines[i]!)
    ) {
      para.push(lines[i++]!);
    }
    out.push(
      <p key={key++}>
        {para.map((p, j) => (
          <Fragment key={j}>
            {j > 0 && <br />}
            {inline(p)}
          </Fragment>
        ))}
      </p>,
    );
  }
  return <>{out}</>;
}

function renderInline(s: string, renderCite?: (n: number) => ReactNode): ReactNode[] {
  const nodes: ReactNode[] = [];
  const re = new RegExp(`(\\*\\*[^*]+\\*\\*|\`[^\`]+\`|${CITE_OPEN}[\\d,]+${CITE_CLOSE})`, "g");
  let last = 0;
  let m: RegExpExecArray | null;
  let k = 0;
  while ((m = re.exec(s))) {
    if (m.index > last) nodes.push(s.slice(last, m.index));
    const tok = m[0];
    if (tok.startsWith("**")) nodes.push(<strong key={k++}>{tok.slice(2, -2)}</strong>);
    else if (tok.startsWith("`")) nodes.push(<code key={k++}>{tok.slice(1, -1)}</code>);
    else if (renderCite) {
      const ns = tok.slice(1, -1).split(",").map(Number);
      nodes.push(<Fragment key={k++}>{ns.map((n) => renderCite(n))}</Fragment>);
    }
    last = m.index + tok.length;
  }
  if (last < s.length) nodes.push(s.slice(last));
  return nodes;
}
