"use client";

import type { Citation, Message } from "@/lib/api";
import { locationLabel } from "@/lib/api";
import { CITE_CLOSE, CITE_OPEN, Markdown } from "./Markdown";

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
      <div className="rounded-xl border border-dashed border-stone-300 bg-stone-50 px-4 py-3 text-sm text-stone-500">
        This answer was removed because the document it came from was deleted.
      </div>
    );
  }

  if (message.outcome === "not_found") {
    return (
      <div className="rounded-xl border border-stone-200 bg-white px-4 py-3">
        <p className="mb-1 flex items-center gap-2 text-sm font-medium text-stone-700">
          <span className="inline-flex h-5 w-5 items-center justify-center rounded-full bg-stone-200 text-xs">?</span>
          Not found in your documents
        </p>
        <p className="text-sm text-stone-600">{message.content}</p>
      </div>
    );
  }

  if (message.outcome === "error") {
    return <div className="rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-700">{message.content}</div>;
  }

  const byN = new Map(message.citations.map((c) => [c.n, c]));
  const text = (message.blocks ?? [{ text: message.content, cites: [] }])
    .map((b) => (b.cites.length ? `${b.text}${CITE_OPEN}${b.cites.join(",")}${CITE_CLOSE}` : b.text))
    .join("");
  const anySuperseded = message.citations.some((c) => c.superseded);

  return (
    <div className="rounded-xl border border-stone-200 bg-white px-4 py-3">
      {anySuperseded && (
        <p className="mb-2 rounded-lg bg-amber-50 px-3 py-2 text-xs text-amber-800">
          Some sources of this answer came from an older version that has since been replaced. Ask again to get an answer from the current version.
        </p>
      )}
      <div className="prose-answer text-[15px] leading-relaxed">
        <Markdown
          text={text}
          renderCite={(n) => {
            const c = byN.get(n);
            if (!c) return null;
            const active = activeCite?.messageId === message.id && activeCite.n === n;
            return (
              <button
                key={n}
                onClick={() => onCite(c)}
                title={`${c.filename}${locationLabel(c) ? `, ${locationLabel(c)}` : ""}`}
                className={`mx-0.5 inline-flex h-[18px] min-w-[18px] -translate-y-0.5 items-center justify-center rounded px-1 align-middle text-[11px] font-semibold ${
                  active
                    ? "bg-indigo-600 text-white"
                    : c.superseded
                      ? "bg-amber-100 text-amber-800 hover:bg-amber-200"
                      : "bg-indigo-100 text-indigo-700 hover:bg-indigo-200"
                }`}
              >
                {n}
              </button>
            );
          }}
        />
      </div>
      <SourceList message={message} onCite={onCite} />
    </div>
  );
}

function SourceList({ message, onCite }: { message: Message; onCite: (c: Citation) => void }) {
  // One row per document+location, listing which citation numbers point there.
  const groups = new Map<string, { c: Citation; ns: number[] }>();
  for (const c of message.citations) {
    const k = `${c.versionId}:${c.pageStart}:${c.pageEnd}`;
    const g = groups.get(k);
    if (g) g.ns.push(c.n);
    else groups.set(k, { c, ns: [c.n] });
  }
  if (groups.size === 0) return null;
  return (
    <div className="mt-3 border-t border-stone-100 pt-2">
      <p className="mb-1 text-xs font-medium uppercase tracking-wide text-stone-500">Sources</p>
      <ul className="space-y-1">
        {[...groups.values()].map(({ c, ns }) => (
          <li key={`${c.versionId}:${c.pageStart}:${c.pageEnd}`}>
            <button onClick={() => onCite(c)} className="flex w-full items-baseline gap-2 rounded px-1 py-0.5 text-left text-sm hover:bg-stone-50">
              <span className="shrink-0 text-xs font-semibold text-indigo-700">[{ns.join(", ")}]</span>
              <span className="truncate text-stone-700">
                {c.filename}
                <span className="text-stone-500">
                  {" "}
                  · v{c.versionN}
                  {locationLabel(c) ? ` · ${locationLabel(c)}` : ""}
                  {c.heading ? ` · ${c.heading}` : ""}
                </span>
                {c.superseded && <span className="ml-1 text-xs text-amber-700">(replaced)</span>}
              </span>
            </button>
          </li>
        ))}
      </ul>
    </div>
  );
}
