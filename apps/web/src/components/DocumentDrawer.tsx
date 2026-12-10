"use client";

import { useEffect, useState } from "react";
import { api, isProcessing, statusLabel, type DocumentItem, type Version } from "@/lib/api";
import { Button, Modal } from "./Modal";

export function DocumentDrawer({
  doc,
  onClose,
  onDelete,
  onUploadVersion,
  onAsk,
}: {
  doc: DocumentItem;
  onClose: () => void;
  onDelete: () => Promise<void>;
  onUploadVersion: () => void;
  onAsk: (question?: string) => void;
}) {
  const [versions, setVersions] = useState<Version[]>([]);
  const [confirming, setConfirming] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const cur = doc.current;
  const pend = doc.pending;

  useEffect(() => {
    api<{ versions: Version[] }>(`/documents/${doc.id}`)
      .then((r) => setVersions(r.versions))
      .catch(() => undefined);
  }, [doc.id, doc.updatedAt, cur?.status, pend?.status]);

  const shown = cur ?? pend;
  return (
    <Modal title={doc.title} onClose={onClose} wide>
      <div className="space-y-5 text-sm">
        {pend && isProcessing(pend) && (
          <div className="rounded-lg bg-indigo-50 px-3 py-2 text-indigo-800">
            <p className="font-medium">
              {cur ? `Version ${pend.n} is processing — ${statusLabel(pend)}` : `Processing — ${statusLabel(pend)}`}
            </p>
            <p className="mt-0.5 text-xs">
              {cur
                ? `Answers still come from version ${cur.n} until version ${pend.n} is ready. Then version ${cur.n} is removed.`
                : "You can ask questions once processing finishes."}
            </p>
            {pend.progress.total > 0 && (
              <div className="mt-2 h-1.5 rounded bg-indigo-100">
                <div className="h-1.5 rounded bg-indigo-500 transition-all" style={{ width: `${Math.max(4, (pend.progress.done / pend.progress.total) * 100)}%` }} />
              </div>
            )}
          </div>
        )}
        {pend?.status === "failed" && (
          <div className="rounded-lg bg-red-50 px-3 py-2 text-red-800">
            <p className="font-medium">{cur ? `Version ${pend.n} couldn't be processed` : "This file couldn't be processed"}</p>
            <p className="mt-0.5 text-xs">{pend.error}</p>
            {cur && <p className="mt-0.5 text-xs">Answers continue to come from version {cur.n}.</p>}
          </div>
        )}

        {cur && (
          <>
            <section>
              <h3 className="mb-1 text-xs font-semibold uppercase tracking-wide text-stone-500">What’s in this document</h3>
              <p className="text-stone-700">{cur.summary ?? "No summary available."}</p>
              {cur.topics.length > 0 && (
                <div className="mt-2 flex flex-wrap gap-1.5">
                  {cur.topics.map((t, i) => (
                    <span key={i} className="rounded-full bg-stone-100 px-2 py-0.5 text-xs text-stone-700">
                      {t}
                    </span>
                  ))}
                </div>
              )}
              <p className="mt-2 text-[11px] text-stone-500">Summary generated automatically — check the document for anything important.</p>
            </section>

            {cur.suggestedQuestions.length > 0 && (
              <section>
                <h3 className="mb-1 text-xs font-semibold uppercase tracking-wide text-stone-500">Questions you could ask</h3>
                <ul className="space-y-1">
                  {cur.suggestedQuestions.map((q, i) => (
                    <li key={i}>
                      <button onClick={() => onAsk(q)} className="text-left text-indigo-700 hover:underline">
                        {q}
                      </button>
                    </li>
                  ))}
                </ul>
              </section>
            )}

            {cur.warnings.length > 0 && (
              <section className="rounded-lg bg-amber-50 px-3 py-2 text-amber-900">
                <h3 className="mb-1 text-xs font-semibold uppercase tracking-wide">Notes about this file</h3>
                <ul className="list-disc space-y-1 pl-4 text-xs">
                  {cur.warnings.map((w, i) => (
                    <li key={i}>{w}</li>
                  ))}
                </ul>
              </section>
            )}
          </>
        )}

        <section>
          <h3 className="mb-1 text-xs font-semibold uppercase tracking-wide text-stone-500">Versions</h3>
          <ul className="divide-y divide-stone-100 rounded-lg border border-stone-200">
            {versions.map((v) => (
              <li key={v.id} className="flex items-center justify-between gap-2 px-3 py-2">
                <span className="min-w-0">
                  <span className="font-medium">v{v.n}</span> <span className="truncate text-stone-600">{v.filename}</span>
                  <span className="block text-xs text-stone-500">
                    Uploaded {new Date(v.createdAt).toLocaleString()}
                    {v.pageCount && v.mime === "application/pdf" ? ` · ${v.pageCount} pages` : ""}
                    {v.visionPages ? ` · ${v.visionPages} pages read visually (tables/scans)` : ""}
                  </span>
                </span>
                <span
                  className={`shrink-0 rounded-full px-2 py-0.5 text-xs ${
                    v.id === cur?.id
                      ? "bg-emerald-50 text-emerald-700"
                      : v.status === "superseded"
                        ? "bg-stone-100 text-stone-500"
                        : v.status === "failed"
                          ? "bg-red-50 text-red-700"
                          : "bg-indigo-50 text-indigo-700"
                  }`}
                >
                  {v.id === cur?.id ? "Current — used for answers" : v.status === "superseded" ? "Replaced · deleted" : statusLabel(v)}
                </span>
              </li>
            ))}
          </ul>
        </section>

        <div className="flex flex-wrap items-center justify-between gap-2 border-t border-stone-100 pt-4">
          <Button variant="ghost" className="text-red-600 hover:bg-red-50" onClick={() => setConfirming(true)}>
            Delete document
          </Button>
          <div className="flex flex-wrap gap-2">
            {cur && (
              <a href={`/api/versions/${cur.id}/file`} target="_blank" rel="noreferrer" className="inline-flex items-center rounded-lg px-3 py-1.5 text-sm font-medium text-stone-700 hover:bg-stone-100">
                Open file ↗
              </a>
            )}
            <Button onClick={onUploadVersion} disabled={!!pend && isProcessing(pend)}>
              Upload new version
            </Button>
            {cur && (
              <Button variant="primary" onClick={() => onAsk()}>
                Ask about this document
              </Button>
            )}
          </div>
        </div>
        {shown && <p className="text-[11px] text-stone-400">Only you can see this document.</p>}
      </div>

      {confirming && (
        <Modal title="Delete this document?" onClose={() => setConfirming(false)}>
          <p className="text-sm text-stone-700">
            This permanently deletes <strong>“{doc.title}”</strong>: the file, all its versions and everything extracted from it. Answers in your chats that
            used it are removed too. This can’t be undone.
          </p>
          <div className="mt-5 flex justify-end gap-2">
            <Button variant="ghost" onClick={() => setConfirming(false)}>
              Cancel
            </Button>
            <Button
              variant="danger"
              disabled={deleting}
              onClick={async () => {
                setDeleting(true);
                try {
                  await onDelete();
                } finally {
                  setDeleting(false);
                  setConfirming(false);
                }
              }}
            >
              {deleting ? "Deleting…" : "Delete permanently"}
            </Button>
          </div>
        </Modal>
      )}
    </Modal>
  );
}
