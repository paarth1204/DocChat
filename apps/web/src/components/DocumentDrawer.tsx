"use client";

import { useEffect, useState } from "react";
import { AlertCircleIcon, ExternalLinkIcon, FolderInputIcon, FolderIcon, FolderPlusIcon, Loader2Icon, LockIcon, MessageSquarePlusIcon, SparklesIcon, Trash2Icon, TriangleAlertIcon, UploadIcon } from "lucide-react";
import { api, isProcessing, statusLabel, type DocumentItem, type Project, type Version } from "@/lib/api";
import { cn } from "@/lib/utils";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Progress } from "@/components/ui/progress";
import { Sheet, SheetContent, SheetDescription, SheetFooter, SheetHeader, SheetTitle } from "@/components/ui/sheet";

function SectionTitle({ children }: { children: React.ReactNode }) {
  return <h3 className="mb-2 text-xs font-medium tracking-wide text-muted-foreground uppercase">{children}</h3>;
}

export function DocumentDrawer({
  doc,
  onClose,
  onDelete,
  onUploadVersion,
  onAsk,
  projects,
  onMove,
  onNewProject,
}: {
  doc: DocumentItem;
  /** The user's other projects, as move targets. */
  projects: Project[];
  onMove: (projectId: string) => void;
  onNewProject: () => void;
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

  return (
    <Sheet open onOpenChange={(o) => !o && onClose()}>
      <SheetContent className="w-full gap-0 sm:max-w-lg">
        <SheetHeader className="border-b">
          <SheetTitle className="pr-6 text-base">{doc.title}</SheetTitle>
          <SheetDescription className="flex items-center gap-1.5 text-xs">
            <LockIcon className="size-3" /> Only you can see this document.
          </SheetDescription>
        </SheetHeader>

        <div className="flex-1 space-y-6 overflow-y-auto p-4 text-sm">
          {pend && isProcessing(pend) && (
            <div className="rounded-lg border border-primary/20 bg-primary/5 px-3 py-2.5">
              <p className="flex items-center gap-2 font-medium text-primary">
                <Loader2Icon className="size-4 animate-spin" />
                {cur ? `Version ${pend.n} is processing: ${statusLabel(pend)}` : `Processing: ${statusLabel(pend)}`}
              </p>
              <p className="mt-1 text-xs text-muted-foreground">
                {cur
                  ? `Answers still come from version ${cur.n} until version ${pend.n} is ready. Then version ${cur.n} is removed.`
                  : "You can ask questions once processing finishes."}
              </p>
              {pend.progress.total > 0 && <Progress className="mt-2.5" value={Math.max(4, (pend.progress.done / pend.progress.total) * 100)} />}
            </div>
          )}
          {pend?.status === "failed" && (
            <div className="flex gap-2 rounded-lg border border-destructive/30 bg-destructive/5 px-3 py-2.5 text-destructive">
              <AlertCircleIcon className="mt-0.5 size-4 shrink-0" />
              <div>
                <p className="font-medium">{cur ? `Version ${pend.n} couldn't be processed` : "This file couldn't be processed"}</p>
                <p className="mt-0.5 text-xs">{pend.error}</p>
                {cur && <p className="mt-0.5 text-xs">Answers continue to come from version {cur.n}.</p>}
              </div>
            </div>
          )}

          {cur && (
            <>
              <section>
                <SectionTitle>What’s in this document</SectionTitle>
                <p className="leading-relaxed">{cur.summary ?? "No summary available."}</p>
                {cur.topics.length > 0 && (
                  <div className="mt-3 flex flex-wrap gap-1.5">
                    {cur.topics.map((t, i) => (
                      <Badge key={i} variant="secondary" className="h-auto py-0.5 whitespace-normal">
                        {t}
                      </Badge>
                    ))}
                  </div>
                )}
                <p className="mt-2 text-[11px] text-muted-foreground">Summary generated automatically. Check the document for anything important.</p>
              </section>

              {cur.suggestedQuestions.length > 0 && (
                <section>
                  <SectionTitle>Questions you could ask</SectionTitle>
                  <div className="space-y-1.5">
                    {cur.suggestedQuestions.map((q, i) => (
                      <button
                        key={i}
                        onClick={() => onAsk(q)}
                        className="flex w-full items-start gap-2 rounded-lg border bg-background px-3 py-2 text-left transition-colors hover:border-primary/40 hover:bg-accent"
                      >
                        <SparklesIcon className="mt-0.5 size-3.5 shrink-0 text-primary" />
                        {q}
                      </button>
                    ))}
                  </div>
                </section>
              )}

              {cur.warnings.length > 0 && (
                <section className="rounded-lg bg-warning px-3 py-2.5 text-warning-foreground">
                  <h3 className="mb-1 flex items-center gap-1.5 text-xs font-semibold">
                    <TriangleAlertIcon className="size-3.5" /> Notes about this file
                  </h3>
                  <ul className="list-disc space-y-1 pl-5 text-xs">
                    {cur.warnings.map((w, i) => (
                      <li key={i}>{w}</li>
                    ))}
                  </ul>
                </section>
              )}
            </>
          )}

          <section>
            <SectionTitle>Versions</SectionTitle>
            <ol className="relative space-y-3 border-l pl-4">
              {versions.map((v) => {
                const isCurrent = v.id === cur?.id;
                return (
                  <li key={v.id} className="relative">
                    <span
                      className={cn(
                        "absolute top-1.5 -left-[21px] size-2.5 rounded-full ring-4 ring-background",
                        isCurrent ? "bg-success-foreground" : v.status === "failed" ? "bg-destructive" : v.status === "superseded" ? "bg-muted-foreground/40" : "bg-primary",
                      )}
                    />
                    <div className="flex items-start justify-between gap-2">
                      <div className="min-w-0">
                        <p className="truncate">
                          <span className="font-medium">v{v.n}</span> <span className="text-muted-foreground">{v.filename}</span>
                        </p>
                        <p className="text-xs text-muted-foreground">
                          {new Date(v.createdAt).toLocaleString()}
                          {v.pageCount && v.mime === "application/pdf" ? ` · ${v.pageCount} pages` : ""}
                          {v.visionPages ? ` · ${v.visionPages} read visually` : ""}
                        </p>
                      </div>
                      <Badge
                        variant="secondary"
                        className={cn(
                          "shrink-0",
                          isCurrent && "bg-success text-success-foreground",
                          v.status === "failed" && "bg-destructive/10 text-destructive",
                          isProcessing(v) && "bg-primary/10 text-primary",
                        )}
                      >
                        {isCurrent ? "Current" : v.status === "superseded" ? "Replaced · deleted" : statusLabel(v)}
                      </Badge>
                    </div>
                  </li>
                );
              })}
            </ol>
          </section>
        </div>

        <SheetFooter className="flex-row flex-wrap items-center gap-1.5 border-t">
          <Button variant="ghost" size="sm" className="mr-auto text-destructive hover:bg-destructive/10 hover:text-destructive" onClick={() => setConfirming(true)}>
            <Trash2Icon /> Delete
          </Button>
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button variant="ghost" size="sm">
                <FolderInputIcon /> Move
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end" side="top" className="min-w-56">
              <DropdownMenuLabel className="text-xs font-normal text-muted-foreground">Move to project</DropdownMenuLabel>
              <div className="max-h-64 overflow-y-auto">
                {[...projects].sort((a, b) => a.name.localeCompare(b.name)).map((x) => (
                  <DropdownMenuItem key={x.id} onSelect={() => onMove(x.id)}>
                    <FolderIcon />
                    <span className="truncate">{x.name}</span>
                  </DropdownMenuItem>
                ))}
              </div>
              {projects.length === 0 && <p className="px-2 py-1.5 text-xs text-muted-foreground">You have no other projects yet.</p>}
              <DropdownMenuSeparator />
              <DropdownMenuItem onSelect={onNewProject}>
                <FolderPlusIcon /> New project…
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
          {cur && (
            <Button asChild variant="ghost" size="sm">
              <a href={`/api/versions/${cur.id}/file`} target="_blank" rel="noreferrer">
                <ExternalLinkIcon /> Open file
              </a>
            </Button>
          )}
          <Button variant="outline" size="sm" onClick={onUploadVersion} disabled={!!pend && isProcessing(pend)}>
            <UploadIcon /> New version
          </Button>
          {cur && (
            <Button size="sm" onClick={() => onAsk()}>
              <MessageSquarePlusIcon /> Ask about it
            </Button>
          )}
        </SheetFooter>
      </SheetContent>

      <AlertDialog open={confirming} onOpenChange={setConfirming}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Delete “{doc.title}”?</AlertDialogTitle>
            <AlertDialogDescription>
              This permanently deletes the file, all its versions and everything extracted from it. Answers in your chats that used it are removed too. This
              can’t be undone.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={deleting}>Cancel</AlertDialogCancel>
            <AlertDialogAction
              className="bg-destructive text-white hover:bg-destructive/90"
              disabled={deleting}
              onClick={async (e) => {
                e.preventDefault();
                setDeleting(true);
                try {
                  await onDelete();
                } finally {
                  setDeleting(false);
                  setConfirming(false);
                }
              }}
            >
              {deleting && <Loader2Icon className="animate-spin" />}
              {deleting ? "Deleting…" : "Delete permanently"}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </Sheet>
  );
}
