"use client";

import { useEffect, useState } from "react";
import { api, ApiError, locationLabel, type ChunkDetail, type Citation } from "@/lib/api";
import { Markdown } from "./Markdown";

const norm = (s: string) => s.replace(/\s+/g, " ").trim();

export function CitationPanel({ citation, onClose }: { citation: Citation; onClose: () => void }) {
  const [chunk, setChunk] = useState<ChunkDetail | null>(null);
  const [gone, setGone] = useState(false);

  useEffect(() => {
    let alive = true;
    setChunk(null);
    setGone(false);
    api<{ chunk: ChunkDetail }>(`/chunks/${citation.chunkId}`)
      .then((r) => alive && setChunk(r.chunk))
      .catch((e) => alive && e instanceof ApiError && e.status === 404 && setGone(true));
    return () => {
      alive = false;
    };
  }, [citation.chunkId]);

  const loc = locationLabel(citation);
  const isPdf = (chunk?.mime ?? "").includes("pdf") || citation.filename.toLowerCase().endsWith(".pdf");

  return (
    <aside className="flex h-full flex-col border-l border-stone-200 bg-white">
      <div className="flex items-start justify-between gap-2 border-b border-stone-100 px-4 py-3">
        <div className="min-w-0">
          <p className="text-xs font-medium uppercase tracking-wide text-indigo-600">Source [{citation.n}]</p>
          <p className="truncate font-medium" title={citation.filename}>
            {citation.filename}
          </p>
          <p className="text-xs text-stone-500">
            Version {citation.versionN}
            {loc ? ` · ${loc}` : ""}
            {citation.heading ? ` · ${citation.heading}` : ""}
          </p>
        </div>
        <button onClick={onClose} className="rounded p-1 text-stone-500 hover:bg-stone-100" aria-label="Close source">
          ✕
        </button>
      </div>

      <div className="flex-1 overflow-y-auto px-4 py-3 text-sm">
        {(citation.superseded || chunk?.superseded) && (
          <p className="mb-3 rounded-lg bg-amber-50 px-3 py-2 text-xs text-amber-800">
            This passage is from version {citation.versionN}, which has been replaced by a newer upload. Answers now come only from the newest version.
          </p>
        )}
        <p className="mb-1 text-xs font-medium uppercase tracking-wide text-stone-500">Quoted passage</p>
        <blockquote className="prose-answer mb-4 rounded-lg border-l-4 border-amber-400 bg-amber-50 px-3 py-2 text-stone-800">
          {citation.citedText.trim().startsWith("|") ? (
            <Markdown text={citation.citedText} />
          ) : (
            <span className="whitespace-pre-wrap">{citation.citedText}</span>
          )}
        </blockquote>

        {gone && !citation.superseded && (
          <p className="text-xs text-stone-500">The full section is no longer available — the document may have been changed.</p>
        )}
        {chunk && (
          <>
            <p className="mb-1 text-xs font-medium uppercase tracking-wide text-stone-500">In context</p>
            <div className="prose-answer rounded-lg border border-stone-200 px-3 py-2 text-[13px] leading-relaxed">
              {chunk.kind === "table" ? (
                <Markdown text={chunk.text} highlightRows={(row) => norm(citation.citedText).includes(norm(row))} />
              ) : (
                <ContextText text={chunk.text} quote={citation.citedText} />
              )}
            </div>
            {!chunk.superseded && (
              <a
                href={`/api/versions/${chunk.versionId}/file${isPdf && chunk.paginated ? `#page=${chunk.pageStart}` : ""}`}
                target="_blank"
                rel="noreferrer"
                className="mt-3 inline-block text-sm font-medium text-indigo-600 hover:underline"
              >
                Open original{isPdf && loc ? ` at ${loc}` : ""} ↗
              </a>
            )}
          </>
        )}
      </div>
    </aside>
  );
}

function ContextText({ text, quote }: { text: string; quote: string }) {
  // Highlight the quote inside the chunk (whitespace-insensitive).
  const words = quote.trim().split(/\s+/).map((w) => w.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"));
  const re = words.length ? new RegExp(words.join("\\s+")) : null;
  const m = re?.exec(text);
  if (!m) return <p className="whitespace-pre-wrap">{text}</p>;
  return (
    <p className="whitespace-pre-wrap">
      {text.slice(0, m.index)}
      <mark className="rounded bg-amber-200 px-0.5">{m[0]}</mark>
      {text.slice(m.index + m[0].length)}
    </p>
  );
}
