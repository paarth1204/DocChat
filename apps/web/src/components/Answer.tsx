"use client";

import { useState } from "react";
import { AlertCircleIcon, CheckIcon, CopyIcon, FileTextIcon, HistoryIcon, SearchXIcon, Trash2Icon } from "lucide-react";
import type { Citation, Message } from "@/lib/api";
import { locationLabel } from "@/lib/api";
import { cn } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import { HoverCard, HoverCardContent, HoverCardTrigger } from "@/components/ui/hover-card";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { CITE_CLOSE, CITE_OPEN, Markdown } from "./Markdown";

function Notice({ icon: Icon, title, children, tone = "muted" }: { icon: typeof SearchXIcon; title?: string; children: React.ReactNode; tone?: "muted" | "error" }) {
  return (
    <div
      className={cn(
        "flex gap-3 rounded-xl border px-4 py-3 text-sm",
        tone === "error" ? "border-destructive/30 bg-destructive/5 text-destructive" : "bg-card text-muted-foreground",
      )}
    >
      <Icon className="mt-0.5 size-4 shrink-0" />
      <div className="min-w-0">
        {title && <p className="mb-0.5 font-medium text-foreground">{title}</p>}
        <div>{children}</div>
      </div>
    </div>
  );
}

export function Answer({
  message,
  activeCite,
  onCite,
}: {
  message: Message;
  activeCite: { messageId: string; n: number } | null;
  onCite: (c: Citation) => void;
}) {
  if (message.outcome === "redacted") {
    return (
      <Notice icon={Trash2Icon}>
        <span className="italic">This answer was removed because the document it came from was deleted.</span>
      </Notice>
    );
  }
  if (message.outcome === "not_found" && message.citations.length === 0) {
    return (
      <Notice icon={SearchXIcon} title="Not found in your documents">
        {message.content}
      </Notice>
    );
  }
  if (message.outcome === "error") {
    return (
      <Notice icon={AlertCircleIcon} tone="error">
        {message.content}
      </Notice>
    );
  }

  const byN = new Map(message.citations.map((c) => [c.n, c]));
  const text = (message.blocks ?? [{ text: message.content, cites: [] }])
    .map((b) => (b.cites.length ? `${b.text}${CITE_OPEN}${b.cites.join(",")}${CITE_CLOSE}` : b.text))
    .join("");
  const anySuperseded = message.citations.some((c) => c.superseded);
  const notFound = message.outcome === "not_found";

  return (
    <div className="group/answer rounded-xl border bg-card px-4 py-3 text-card-foreground shadow-xs">
      {notFound && (
        <p className="mb-1.5 flex items-center gap-2 text-sm font-medium">
          <SearchXIcon className="size-4 text-muted-foreground" /> Not found in your documents
        </p>
      )}
      {anySuperseded && (
        <p className="mb-3 flex gap-2 rounded-lg bg-warning px-3 py-2 text-xs text-warning-foreground">
          <HistoryIcon className="mt-px size-3.5 shrink-0" />
          Some sources of this answer came from an older version that has since been replaced. Ask again to get an answer from the current version.
        </p>
      )}
      <div className={cn("prose-answer leading-relaxed", notFound ? "text-sm text-muted-foreground" : "text-[15px]")}>
        <Markdown
          text={text}
          renderCite={(n) => {
            const c = byN.get(n);
            if (!c) return null;
            const active = activeCite?.messageId === message.id && activeCite.n === n;
            return <CiteChip key={n} c={c} active={active} onClick={() => onCite(c)} />;
          }}
        />
      </div>
      <SourceList message={message} onCite={onCite} label={notFound ? "Closest passages" : "Sources"} />
    </div>
  );
}

function CiteChip({ c, active, onClick }: { c: Citation; active: boolean; onClick: () => void }) {
  const loc = locationLabel(c);
  return (
    <HoverCard openDelay={250} closeDelay={80}>
      <HoverCardTrigger asChild>
        <button
          onClick={onClick}
          aria-label={`Source ${c.n}: ${c.filename}${loc ? `, ${loc}` : ""}`}
          className={cn(
            "mx-0.5 inline-flex h-[18px] min-w-[18px] -translate-y-0.5 items-center justify-center rounded-md px-1 align-middle text-[11px] font-semibold tabular-nums transition-colors focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none",
            active
              ? "bg-primary text-primary-foreground"
              : c.superseded
                ? "bg-warning text-warning-foreground hover:brightness-95"
                : "bg-primary/12 text-primary hover:bg-primary/20",
          )}
        >
          {c.n}
        </button>
      </HoverCardTrigger>
      <HoverCardContent className="w-80 p-3" side="top">
        <p className="mb-1.5 flex items-center gap-1.5 text-xs text-muted-foreground">
          <FileTextIcon className="size-3.5 shrink-0" />
          <span className="truncate font-medium text-foreground">{c.filename}</span>
          <span className="shrink-0">
            · v{c.versionN}
            {loc ? ` · ${loc}` : ""}
          </span>
        </p>
        <blockquote className="line-clamp-5 border-l-2 border-quote-border pl-2.5 text-sm text-foreground/90">
          {c.citedText.trim().startsWith("|") ? c.citedText.replace(/\s*\|\s*/g, "  ·  ").replace(/^\s*·\s*|\s*·\s*$/g, "") : c.citedText}
        </blockquote>
        <p className="mt-2 text-[11px] text-muted-foreground">Click to see it in context</p>
      </HoverCardContent>
    </HoverCard>
  );
}

function plainText(message: Message) {
  const body = (message.blocks ?? [{ text: message.content, cites: [] }]).map((b) => b.text + (b.cites.length ? ` [${b.cites.join(", ")}]` : "")).join("");
  const sources = message.citations.map((c) => `[${c.n}] ${c.filename}, v${c.versionN}${locationLabel(c) ? `, ${locationLabel(c)}` : ""}`);
  return sources.length ? `${body}\n\nSources:\n${sources.join("\n")}` : body;
}

function CopyButton({ message }: { message: Message }) {
  const [copied, setCopied] = useState(false);
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <Button
          variant="ghost"
          size="icon-xs"
          className="text-muted-foreground"
          aria-label="Copy answer with sources"
          onClick={async () => {
            await navigator.clipboard.writeText(plainText(message));
            setCopied(true);
            setTimeout(() => setCopied(false), 1500);
          }}
        >
          {copied ? <CheckIcon /> : <CopyIcon />}
        </Button>
      </TooltipTrigger>
      <TooltipContent>{copied ? "Copied" : "Copy answer with sources"}</TooltipContent>
    </Tooltip>
  );
}

function SourceList({ message, onCite, label }: { message: Message; onCite: (c: Citation) => void; label: string }) {
  // One row per document+location, listing which citation numbers point there.
  const groups = new Map<string, { c: Citation; ns: number[] }>();
  for (const c of message.citations) {
    const k = `${c.versionId}:${c.pageStart}:${c.pageEnd}`;
    const g = groups.get(k);
    if (g) g.ns.push(c.n);
    else groups.set(k, { c, ns: [c.n] });
  }
  return (
    <div className="mt-3 border-t pt-2">
      <div className="mb-1 flex items-center justify-between">
        <p className="text-xs font-medium tracking-wide text-muted-foreground uppercase">{label}</p>
        <CopyButton message={message} />
      </div>
      <ul className="space-y-0.5">
        {[...groups.values()].map(({ c, ns }) => (
          <li key={`${c.versionId}:${c.pageStart}:${c.pageEnd}`}>
            <button
              onClick={() => onCite(c)}
              className="flex w-full items-center gap-2 rounded-md px-1.5 py-1 text-left text-sm transition-colors hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
            >
              <span className="shrink-0 text-xs font-semibold text-primary tabular-nums">[{ns.join(", ")}]</span>
              <FileTextIcon className="size-3.5 shrink-0 text-muted-foreground" />
              <span className="min-w-0 truncate">
                {c.filename}
                <span className="text-muted-foreground">
                  {" "}
                  · v{c.versionN}
                  {locationLabel(c) ? ` · ${locationLabel(c)}` : ""}
                  {c.heading ? ` · ${c.heading}` : ""}
                </span>
              </span>
              {c.superseded && <span className="ml-auto shrink-0 rounded bg-warning px-1.5 text-[11px] text-warning-foreground">replaced</span>}
            </button>
          </li>
        ))}
      </ul>
    </div>
  );
}
