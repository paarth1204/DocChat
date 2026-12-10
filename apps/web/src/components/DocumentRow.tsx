"use client";

import { isProcessing, statusLabel, type DocumentItem } from "@/lib/api";

export function StatusPill({ doc }: { doc: DocumentItem }) {
  const cur = doc.current;
  const pend = doc.pending;
  if (pend && isProcessing(pend)) {
    return (
      <span className="inline-flex items-center gap-1 text-[11px] text-indigo-700">
        <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-indigo-500" />
        {cur ? `v${pend.n}: ${statusLabel(pend)}` : statusLabel(pend)}
      </span>
    );
  }
  if (pend?.status === "failed") return <span className="text-[11px] text-red-600">{cur ? `v${pend.n} failed` : "Failed"}</span>;
  if (cur) {
    const warn = cur.warnings.length > 0;
    return (
      <span className={`text-[11px] ${warn ? "text-amber-700" : "text-stone-500"}`}>
        v{cur.n}
        {cur.pageCount && cur.mime === "application/pdf" ? ` · ${cur.pageCount} pages` : ""}
        {warn ? " · see notes" : ""}
      </span>
    );
  }
  return <span className="text-[11px] text-stone-500">Queued</span>;
}

export function DocumentRow({ doc, onOpen }: { doc: DocumentItem; onOpen: () => void }) {
  return (
    <button onClick={onOpen} className="flex w-full items-start gap-2 rounded-lg px-2 py-1.5 text-left hover:bg-stone-50">
      <span className="mt-0.5 flex h-6 w-5 shrink-0 items-center justify-center rounded-sm bg-stone-100 text-[8px] font-bold uppercase text-stone-500">
        {(doc.current ?? doc.pending)?.filename.split(".").pop()?.slice(0, 4) ?? "doc"}
      </span>
      <span className="min-w-0 flex-1">
        <span className="block truncate text-sm text-stone-800">{doc.title}</span>
        <StatusPill doc={doc} />
      </span>
    </button>
  );
}
