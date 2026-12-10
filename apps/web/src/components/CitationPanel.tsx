"use client";

import { useEffect, useState } from "react";
import { ExternalLinkIcon, FileTextIcon, HistoryIcon, XIcon } from "lucide-react";
import { api, ApiError, locationLabel, type ChunkDetail, type Citation } from "@/lib/api";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { Markdown } from "./Markdown";

const norm = (s: string) => s.replace(/\s+/g, " ").trim();

export function CitationPanel({ citation, onClose }: { citation: Citation; onClose?: () => void }) {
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
    <aside className="flex h-full flex-col bg-card text-card-foreground">
      <div className="flex items-start gap-3 border-b px-4 py-3">
        <span className="mt-0.5 flex size-8 shrink-0 items-center justify-center rounded-md bg-primary/10 text-primary">
          <FileTextIcon className="size-4" />
        </span>
        <div className="min-w-0 flex-1">
          <p className="text-xs font-medium text-primary">Source {citation.n}</p>
          <p className="truncate font-medium" title={citation.filename}>
            {citation.filename}
          </p>
          <div className="mt-1 flex flex-wrap gap-1">
            <Badge variant="secondary">Version {citation.versionN}</Badge>
            {loc && <Badge variant="secondary">{loc}</Badge>}
            {citation.heading && (
              <Badge variant="outline" className="max-w-full truncate">
                {citation.heading}
              </Badge>
            )}
          </div>
        </div>
        {onClose && (
          <Button variant="ghost" size="icon-sm" onClick={onClose} aria-label="Close source">
            <XIcon />
          </Button>
        )}
      </div>

      <div className="flex-1 overflow-y-auto px-4 py-4 text-sm">
        {(citation.superseded || chunk?.superseded) && (
          <p className="mb-4 flex gap-2 rounded-lg bg-warning px-3 py-2 text-xs text-warning-foreground">
            <HistoryIcon className="mt-px size-3.5 shrink-0" />
            This passage is from version {citation.versionN}, which has been replaced by a newer upload. Answers now come only from the newest version.
          </p>
        )}
        <p className="mb-1.5 text-xs font-medium tracking-wide text-muted-foreground uppercase">Quoted passage</p>
        <blockquote className="prose-answer mb-5 rounded-lg border-l-4 border-quote-border bg-quote px-3 py-2 text-quote-foreground">
          {citation.citedText.trim().startsWith("|") ? (
            <Markdown text={citation.citedText} />
          ) : (
            <span className="whitespace-pre-wrap">{citation.citedText}</span>
          )}
        </blockquote>

        {gone && !citation.superseded && (
          <p className="text-xs text-muted-foreground">The full section is no longer available. The document may have been changed or deleted.</p>
        )}
        {!chunk && !gone && (
          <div className="space-y-2">
            <Skeleton className="h-3 w-24" />
            <Skeleton className="h-24 w-full" />
          </div>
        )}
        {chunk && (
          <>
            <p className="mb-1.5 text-xs font-medium tracking-wide text-muted-foreground uppercase">In context</p>
            <div className="prose-answer rounded-lg border bg-background/50 px-3 py-2 text-[13px] leading-relaxed">
              {chunk.kind === "table" ? (
                <Markdown text={chunk.text} highlightRows={(row) => norm(citation.citedText).includes(norm(row))} />
              ) : (
                <ContextText text={chunk.text} quote={citation.citedText} />
              )}
            </div>
            {!chunk.superseded && (
              <Button asChild variant="outline" size="sm" className="mt-4">
                <a href={`/api/versions/${chunk.versionId}/file${isPdf && chunk.paginated ? `#page=${chunk.pageStart}` : ""}`} target="_blank" rel="noreferrer">
                  <ExternalLinkIcon />
                  Open original{isPdf && loc ? ` at ${loc}` : ""}
                </a>
              </Button>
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
      <mark className="rounded bg-quote px-0.5 text-quote-foreground ring-1 ring-quote-border/60">{m[0]}</mark>
      {text.slice(m.index + m[0].length)}
    </p>
  );
}
