"use client";

import { AlertCircleIcon, FileIcon, FileSpreadsheetIcon, FileTextIcon, Loader2Icon } from "lucide-react";
import { isProcessing, statusLabel, type DocumentItem } from "@/lib/api";
import { cn } from "@/lib/utils";

function FileGlyph({ filename }: { filename?: string }) {
  const ext = filename?.split(".").pop()?.toLowerCase();
  const Icon = ext === "pdf" ? FileTextIcon : ext === "docx" ? FileSpreadsheetIcon : FileIcon;
  return (
    <span
      className={cn(
        "flex size-7 shrink-0 items-center justify-center rounded-md",
        ext === "pdf" ? "bg-red-500/10 text-red-600 dark:text-red-400" : ext === "docx" ? "bg-blue-500/10 text-blue-600 dark:text-blue-400" : "bg-muted text-muted-foreground",
      )}
    >
      <Icon className="size-3.5" />
    </span>
  );
}

export function StatusPill({ doc, chatCount }: { doc: DocumentItem; chatCount?: number }) {
  const cur = doc.current;
  const pend = doc.pending;
  if (pend && isProcessing(pend)) {
    return (
      <span className="inline-flex items-center gap-1 text-[11px] text-primary">
        <Loader2Icon className="size-3 animate-spin" />
        {cur ? `v${pend.n}: ${statusLabel(pend)}` : statusLabel(pend)}
      </span>
    );
  }
  if (pend?.status === "failed")
    return (
      <span className="inline-flex items-center gap-1 text-[11px] text-destructive">
        <AlertCircleIcon className="size-3" />
        {cur ? `v${pend.n} failed` : "Couldn't process"}
      </span>
    );
  if (cur) {
    const warn = cur.warnings.length > 0;
    return (
      <span className={cn("text-[11px]", warn ? "text-warning-foreground" : "text-muted-foreground")}>
        v{cur.n}
        {cur.pageCount && cur.mime === "application/pdf" ? ` · ${cur.pageCount} pages` : ""}
        {warn ? " · see notes" : ""}
        {chatCount ? ` · ${chatCount} chat${chatCount === 1 ? "" : "s"}` : ""}
      </span>
    );
  }
  return <span className="text-[11px] text-muted-foreground">Queued</span>;
}

export function DocumentRow({ doc, active, onOpen, chatCount }: { doc: DocumentItem; active?: boolean; onOpen: () => void; chatCount?: number }) {
  return (
    <button
      onClick={onOpen}
      className={cn(
        "flex w-full items-center gap-2.5 rounded-lg py-1.5 pr-8 pl-1.5 text-left transition-colors hover:bg-sidebar-accent focus-visible:ring-2 focus-visible:ring-sidebar-ring focus-visible:outline-none",
        active && "bg-sidebar-accent",
      )}
    >
      <FileGlyph filename={(doc.current ?? doc.pending)?.filename} />
      <span className="min-w-0 flex-1">
        <span className="block truncate text-sm">{doc.title}</span>
        <StatusPill doc={doc} chatCount={chatCount} />
      </span>
    </button>
  );
}
