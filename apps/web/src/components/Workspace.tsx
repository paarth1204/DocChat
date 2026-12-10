"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import { MenuIcon, UploadCloudIcon } from "lucide-react";
import { toast } from "sonner";
import { api, ApiError, isProcessing, type AppConfig, type Chat, type Citation, type DocumentItem, type User } from "@/lib/api";
import { titleFromFilename, uploadFile } from "@/lib/upload";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Sheet, SheetContent, SheetDescription, SheetTitle } from "@/components/ui/sheet";
import { ChatView } from "./ChatView";
import { CitationPanel } from "./CitationPanel";
import { DocumentDrawer } from "./DocumentDrawer";
import { AccountDialog } from "./AccountDialog";
import { Sidebar, type UploadItem } from "./Sidebar";

/** Matches Tailwind's `lg` breakpoint: the source panel docks beside the chat from here up. */
function useIsWide() {
  const [wide, setWide] = useState(true);
  useEffect(() => {
    const mq = window.matchMedia("(min-width: 1024px)");
    const update = () => setWide(mq.matches);
    update();
    mq.addEventListener("change", update);
    return () => mq.removeEventListener("change", update);
  }, []);
  return wide;
}

export function Workspace() {
  const router = useRouter();
  const params = useSearchParams();
  const chatId = params.get("chat");
  const wide = useIsWide();

  const [user, setUser] = useState<User | null>(null);
  const [cfg, setCfg] = useState<AppConfig | null>(null);
  const [docs, setDocs] = useState<DocumentItem[]>([]);
  const [chats, setChats] = useState<Chat[]>([]);
  const [uploads, setUploads] = useState<UploadItem[]>([]);
  const [versionPrompt, setVersionPrompt] = useState<{ file: File; existing: DocumentItem; resolve: (docId: string | null | "skip") => void } | null>(null);
  const [drawerDocId, setDrawerDocId] = useState<string | null>(null);
  const [cite, setCite] = useState<{ c: Citation; messageId: string } | null>(null);
  const [chatReload, setChatReload] = useState(0);
  const [accountOpen, setAccountOpen] = useState(false);
  const [sidebarOpen, setSidebarOpen] = useState(false);
  const [initialQuestion, setInitialQuestion] = useState<string | null>(null);
  /** Document a new chat will be about, until its first question creates it (null = all documents). */
  const [draftDocId, setDraftDocId] = useState<string | null>(null);
  const [dragging, setDragging] = useState(false);
  const fileInput = useRef<HTMLInputElement>(null);
  const versionTarget = useRef<string | null>(null);

  const currentVersions = useRef<Map<string, string | null>>(new Map());
  const processingIds = useRef<Set<string>>(new Set());
  const loadDocs = useCallback(async () => {
    try {
      const r = await api<{ documents: DocumentItem[] }>("/documents");
      // When a new version becomes current, earlier answers' sources are now outdated:
      // reload the chat so they're flagged, and close a panel showing the old passage.
      const prev = currentVersions.current;
      const replaced = r.documents.some((d) => prev.get(d.id) && prev.get(d.id) !== (d.current?.id ?? null));
      currentVersions.current = new Map(r.documents.map((d) => [d.id, d.current?.id ?? null]));
      if (replaced) {
        setChatReload((n) => n + 1);
        setCite(null);
      }
      // Tell the user when something they were waiting on finishes.
      const nowProcessing = new Set<string>();
      for (const d of r.documents) {
        if (isProcessing(d.pending)) nowProcessing.add(d.id);
        else if (processingIds.current.has(d.id)) {
          if (d.pending?.status === "failed") toast.error(`“${d.title}” couldn't be processed`, { description: d.pending.error ?? undefined });
          else toast.success(`“${d.title}” is ready`, { description: d.current && d.current.n > 1 ? `Answers now come from version ${d.current.n}.` : "You can ask questions about it now." });
        }
      }
      processingIds.current = nowProcessing;
      setDocs(r.documents);
    } catch (e) {
      if (e instanceof ApiError && e.status === 401) router.replace("/login");
    }
  }, [router]);

  const loadChats = useCallback(async () => {
    try {
      setChats((await api<{ chats: Chat[] }>("/chats")).chats);
    } catch {
      /* ignore */
    }
  }, []);

  useEffect(() => {
    api<{ user: User }>("/auth/me")
      .then((r) => setUser(r.user))
      .catch(() => router.replace("/login"));
    api<AppConfig>("/config").then(setCfg).catch(() => undefined);
    void loadDocs();
    void loadChats();
  }, [router, loadDocs, loadChats]);

  // Poll while anything is processing.
  const anyProcessing = docs.some((d) => isProcessing(d.current) || isProcessing(d.pending));
  useEffect(() => {
    if (!anyProcessing) return;
    const t = setInterval(loadDocs, 2000);
    return () => clearInterval(t);
  }, [anyProcessing, loadDocs]);

  const openChat = useCallback(
    (id: string | null) => {
      setCite(null);
      setSidebarOpen(false);
      router.replace(id ? `/app?chat=${id}` : "/app");
    },
    [router],
  );

  /** Starts a new chat about one document, or across all documents. Saved on the first question. */
  const newChat = useCallback(
    (documentId: string | null) => {
      setDraftDocId(documentId);
      openChat(null);
    },
    [openChat],
  );

  async function createChat(documentIds: string[] | null): Promise<Chat> {
    const r = await api<{ chat: Chat }>("/chats", { method: "POST", json: { documentIds } });
    setChats((c) => [r.chat, ...c]);
    return r.chat;
  }

  // ---------------------------------------------------------------- uploads
  function askVersion(file: File, existing: DocumentItem) {
    return new Promise<string | null | "skip">((resolve) => setVersionPrompt({ file, existing, resolve }));
  }

  async function handleFiles(files: FileList | File[], forDocumentId?: string) {
    if (!cfg) return;
    setSidebarOpen(false);
    for (const file of Array.from(files)) {
      let documentId: string | undefined = forDocumentId;
      if (!documentId) {
        const existing = docs.find(
          (d) => d.title.toLowerCase() === titleFromFilename(file.name).toLowerCase() || d.current?.filename === file.name,
        );
        if (existing) {
          const choice = await askVersion(file, existing);
          setVersionPrompt(null);
          if (choice === "skip") continue;
          documentId = choice ?? undefined;
        }
      }
      const key = `${file.name}-${Date.now()}-${Math.random()}`;
      setUploads((u) => [...u, { key, name: file.name, pct: 0, error: null }]);
      try {
        await uploadFile(cfg, file, documentId, (pct) => setUploads((u) => u.map((x) => (x.key === key ? { ...x, pct } : x))));
        setUploads((u) => u.filter((x) => x.key !== key));
        toast(`Uploaded ${file.name}`, { description: "Reading and indexing it now. This can take a minute for long PDFs." });
        await loadDocs();
      } catch (e) {
        const msg = e instanceof ApiError ? e.message : "Upload failed.";
        setUploads((u) => u.map((x) => (x.key === key ? { ...x, error: msg } : x)));
      }
    }
  }

  function pickFiles(forDocumentId?: string) {
    versionTarget.current = forDocumentId ?? null;
    fileInput.current?.click();
  }

  async function deleteDocument(doc: DocumentItem) {
    try {
      await api(`/documents/${doc.id}`, { method: "DELETE" });
    } catch (e) {
      toast.error(e instanceof ApiError ? e.message : "Could not delete the document. Please try again.");
      return;
    }
    setDrawerDocId(null);
    setCite(null);
    await Promise.all([loadDocs(), loadChats()]);
    // Reload the open chat so redacted answers disappear immediately.
    setChatReload((n) => n + 1);
    toast.success(`Deleted “${doc.title}”`, { description: "The file, its versions and answers that used it are gone." });
  }

  async function deleteChat(c: Chat) {
    try {
      await api(`/chats/${c.id}`, { method: "DELETE" });
    } catch (e) {
      toast.error(e instanceof ApiError ? e.message : "Could not delete the chat.");
      return;
    }
    setChats((x) => x.filter((y) => y.id !== c.id));
    if (c.id === chatId) newChat(null);
  }

  async function logout() {
    await api("/auth/logout", { method: "POST" }).catch(() => undefined);
    router.replace("/login");
  }

  const drawerDoc = docs.find((d) => d.id === drawerDocId) ?? null;

  const sidebar = (
    <Sidebar
      user={user}
      cfg={cfg}
      docs={docs}
      chats={chats}
      uploads={uploads}
      chatId={chatId}
      draftDocId={draftDocId}
      openDocId={drawerDocId}
      onNewChat={newChat}
      onOpenChat={openChat}
      onDeleteChat={deleteChat}
      onOpenDoc={(id) => {
        setSidebarOpen(false);
        setDrawerDocId(id);
      }}
      onUpload={() => pickFiles()}
      onDismissUpload={(key) => setUploads((x) => x.filter((y) => y.key !== key))}
      onAccount={() => setAccountOpen(true)}
      onSignOut={logout}
    />
  );

  return (
    <div
      className="flex h-full bg-background"
      onDragOver={(e) => {
        if (e.dataTransfer.types.includes("Files")) {
          e.preventDefault();
          setDragging(true);
        }
      }}
      onDragLeave={(e) => e.currentTarget === e.target && setDragging(false)}
      onDrop={(e) => {
        e.preventDefault();
        setDragging(false);
        if (e.dataTransfer.files.length) void handleFiles(e.dataTransfer.files);
      }}
    >
      <input
        ref={fileInput}
        type="file"
        multiple
        accept={cfg?.accept.join(",") ?? ".pdf,.docx,.txt,.md"}
        className="hidden"
        onChange={(e) => {
          if (e.target.files?.length) void handleFiles(e.target.files, versionTarget.current ?? undefined);
          e.target.value = "";
        }}
      />

      <aside className="hidden w-72 shrink-0 border-r md:block">{sidebar}</aside>
      <Sheet open={sidebarOpen} onOpenChange={setSidebarOpen}>
        <SheetContent side="left" className="w-72 p-0 sm:max-w-72" showCloseButton={false}>
          <SheetTitle className="sr-only">Menu</SheetTitle>
          <SheetDescription className="sr-only">Documents, chats and account</SheetDescription>
          {sidebar}
        </SheetContent>
      </Sheet>

      <main className="relative flex min-w-0 flex-1 flex-col">
        <ChatView
          chatId={chatId}
          title={chats.find((c) => c.id === chatId)?.title ?? null}
          reloadToken={chatReload}
          documents={docs}
          draftScope={draftDocId ? [draftDocId] : null}
          onOpenDocument={(id) => setDrawerDocId(id)}
          headerStart={
            <Button variant="ghost" size="icon-sm" className="md:hidden" onClick={() => setSidebarOpen(true)} aria-label="Open menu">
              <MenuIcon />
            </Button>
          }
          ensureChat={async () => {
            const c = await createChat(draftDocId ? [draftDocId] : null);
            router.replace(`/app?chat=${c.id}`);
            return c;
          }}
          onChatsChanged={loadChats}
          onCite={(c, messageId) => setCite({ c, messageId })}
          activeCite={cite ? { messageId: cite.messageId, n: cite.c.n } : null}
          initialQuestion={initialQuestion}
          onInitialQuestionUsed={() => setInitialQuestion(null)}
          onUploadClick={() => pickFiles()}
        />
        {dragging && (
          <div className="pointer-events-none absolute inset-3 z-20 flex flex-col items-center justify-center gap-2 rounded-2xl border-2 border-dashed border-primary bg-primary/10 text-primary backdrop-blur-sm">
            <UploadCloudIcon className="size-8" />
            <p className="font-medium">Drop to upload</p>
            <p className="text-xs">PDF, DOCX, TXT or MD</p>
          </div>
        )}
      </main>

      {cite && wide && (
        <div className="w-[26rem] shrink-0 border-l">
          <CitationPanel citation={cite.c} onClose={() => setCite(null)} />
        </div>
      )}
      <Sheet open={!!cite && !wide} onOpenChange={(o) => !o && setCite(null)}>
        <SheetContent side="right" className="w-full p-0 sm:max-w-md">
          <SheetTitle className="sr-only">Source</SheetTitle>
          <SheetDescription className="sr-only">The passage this part of the answer came from</SheetDescription>
          {cite && <CitationPanel citation={cite.c} />}
        </SheetContent>
      </Sheet>

      {drawerDoc && (
        <DocumentDrawer
          doc={drawerDoc}
          onClose={() => setDrawerDocId(null)}
          onDelete={() => deleteDocument(drawerDoc)}
          onUploadVersion={() => pickFiles(drawerDoc.id)}
          onAsk={(question) => {
            setDrawerDocId(null);
            newChat(drawerDoc.id);
            if (question) setInitialQuestion(question);
          }}
        />
      )}

      <Dialog open={!!versionPrompt} onOpenChange={(o) => !o && versionPrompt?.resolve("skip")}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>Is this a new version?</DialogTitle>
            <DialogDescription>
              You already have <strong className="text-foreground">“{versionPrompt?.existing.title}”</strong>
              {versionPrompt?.existing.current ? ` (version ${versionPrompt.existing.current.n})` : ""}.
            </DialogDescription>
          </DialogHeader>
          <p className="text-sm text-muted-foreground">
            Uploading <strong className="text-foreground">{versionPrompt?.file.name}</strong> as a new version replaces the old one: once it’s processed, answers
            come only from the new version and the old file is deleted. Until then, the current version keeps answering.
          </p>
          <DialogFooter>
            <Button variant="ghost" onClick={() => versionPrompt?.resolve("skip")}>
              Cancel
            </Button>
            <Button variant="outline" onClick={() => versionPrompt?.resolve(null)}>
              Keep both
            </Button>
            <Button onClick={() => versionPrompt && versionPrompt.resolve(versionPrompt.existing.id)}>Replace with new version</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {accountOpen && <AccountDialog email={user?.email} onClose={() => setAccountOpen(false)} onDeleted={() => router.replace("/signup")} />}
    </div>
  );
}
