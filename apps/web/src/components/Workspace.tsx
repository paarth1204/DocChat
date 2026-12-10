"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import { api, ApiError, isProcessing, type AppConfig, type Chat, type Citation, type DocumentItem, type User } from "@/lib/api";
import { titleFromFilename, uploadFile } from "@/lib/upload";
import { Logo } from "./Logo";
import { ChatView } from "./ChatView";
import { CitationPanel } from "./CitationPanel";
import { DocumentRow } from "./DocumentRow";
import { DocumentDrawer } from "./DocumentDrawer";
import { AccountDialog } from "./AccountDialog";
import { Button, Modal } from "./Modal";

interface UploadItem {
  key: string;
  name: string;
  pct: number;
  error: string | null;
}

export function Workspace() {
  const router = useRouter();
  const params = useSearchParams();
  const chatId = params.get("chat");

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
  const [dragging, setDragging] = useState(false);
  const fileInput = useRef<HTMLInputElement>(null);
  const versionTarget = useRef<string | null>(null);

  const currentVersions = useRef<Map<string, string | null>>(new Map());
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
    await api(`/documents/${doc.id}`, { method: "DELETE" });
    setDrawerDocId(null);
    setCite(null);
    await Promise.all([loadDocs(), loadChats()]);
    // Reload the open chat so redacted answers disappear immediately.
    setChatReload((n) => n + 1);
  }

  async function logout() {
    await api("/auth/logout", { method: "POST" }).catch(() => undefined);
    router.replace("/login");
  }

  const drawerDoc = docs.find((d) => d.id === drawerDocId) ?? null;

  return (
    <div
      className="flex h-full"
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

      {/* Sidebar */}
      <aside
        className={`${sidebarOpen ? "fixed inset-y-0 left-0 z-40 flex" : "hidden"} w-72 shrink-0 flex-col border-r border-stone-200 bg-white md:static md:flex`}
      >
        <div className="flex items-center gap-2 px-4 py-3">
          <Logo />
          <span className="font-semibold tracking-tight">DocChat</span>
        </div>
        <div className="px-3">
          <Button variant="primary" className="w-full" onClick={() => openChat(null)}>
            + New chat
          </Button>
        </div>

        <div className="mt-4 flex items-center justify-between px-4">
          <h2 className="text-xs font-semibold uppercase tracking-wide text-stone-500">Documents</h2>
          <button onClick={() => pickFiles()} className="text-xs font-medium text-indigo-600 hover:underline">
            Upload
          </button>
        </div>
        <div className="mt-1 max-h-[45%] overflow-y-auto px-2">
          {uploads.map((u) => (
            <div key={u.key} className="rounded-lg px-2 py-1.5 text-sm">
              <p className="truncate text-stone-700">{u.name}</p>
              {u.error ? (
                <p className="flex items-center justify-between text-xs text-red-600">
                  {u.error}
                  <button className="text-stone-500 hover:underline" onClick={() => setUploads((x) => x.filter((y) => y.key !== u.key))}>
                    Dismiss
                  </button>
                </p>
              ) : (
                <div className="mt-1 h-1 rounded bg-stone-100">
                  <div className="h-1 rounded bg-indigo-500 transition-all" style={{ width: `${Math.max(3, u.pct)}%` }} />
                </div>
              )}
            </div>
          ))}
          {docs.length === 0 && uploads.length === 0 && (
            <button
              onClick={() => pickFiles()}
              className="mx-2 my-1 block w-[calc(100%-1rem)] rounded-lg border border-dashed border-stone-300 px-3 py-4 text-center text-xs text-stone-500 hover:border-indigo-300 hover:text-indigo-600"
            >
              Drop files here or click to upload
              <br />
              PDF, DOCX, TXT, MD · up to {cfg?.maxUploadMb ?? 50} MB
            </button>
          )}
          {docs.map((d) => (
            <DocumentRow key={d.id} doc={d} onOpen={() => setDrawerDocId(d.id)} />
          ))}
        </div>

        <h2 className="mt-4 px-4 text-xs font-semibold uppercase tracking-wide text-stone-500">Chats</h2>
        <nav className="mt-1 min-h-0 flex-1 overflow-y-auto px-2 pb-2">
          {chats.length === 0 && <p className="px-2 py-1 text-xs text-stone-500">No chats yet.</p>}
          {chats.map((c) => (
            <div key={c.id} className={`group flex items-center rounded-lg ${c.id === chatId ? "bg-indigo-50" : "hover:bg-stone-50"}`}>
              <button onClick={() => openChat(c.id)} className="min-w-0 flex-1 truncate px-2 py-1.5 text-left text-sm text-stone-700">
                {c.title}
              </button>
              <button
                aria-label="Delete chat"
                title="Delete chat"
                onClick={async () => {
                  await api(`/chats/${c.id}`, { method: "DELETE" });
                  setChats((x) => x.filter((y) => y.id !== c.id));
                  if (c.id === chatId) openChat(null);
                }}
                className="mr-1 hidden rounded px-1 text-stone-400 hover:bg-stone-200 hover:text-stone-700 group-hover:block"
              >
                ✕
              </button>
            </div>
          ))}
        </nav>

        <div className="flex items-center justify-between border-t border-stone-100 px-4 py-2 text-sm">
          <span className="truncate text-stone-600" title={user?.email}>
            {user?.email}
          </span>
          <div className="flex shrink-0 gap-2 text-xs">
            <button onClick={() => setAccountOpen(true)} className="text-stone-500 hover:text-stone-800">
              Account
            </button>
            <button onClick={logout} className="text-stone-500 hover:text-stone-800">
              Sign out
            </button>
          </div>
        </div>
      </aside>
      {sidebarOpen && <div className="fixed inset-0 z-30 bg-stone-900/30 md:hidden" onClick={() => setSidebarOpen(false)} />}

      {/* Main */}
      <main className="relative flex min-w-0 flex-1 flex-col">
        <button
          className="absolute left-2 top-2.5 z-10 rounded p-1.5 text-stone-600 hover:bg-stone-100 md:hidden"
          onClick={() => setSidebarOpen(true)}
          aria-label="Open menu"
        >
          ☰
        </button>
        <div className="min-h-0 flex-1">
          <ChatView
            chatId={chatId}
            title={chats.find((c) => c.id === chatId)?.title ?? null}
            reloadToken={chatReload}
            documents={docs}
            ensureChat={async () => {
              const c = await createChat(null);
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
        </div>
        {dragging && (
          <div className="pointer-events-none absolute inset-3 z-20 flex items-center justify-center rounded-2xl border-2 border-dashed border-indigo-400 bg-indigo-50/80 text-indigo-700">
            Drop to upload
          </div>
        )}
      </main>

      {cite && (
        <div className="fixed inset-y-0 right-0 z-40 w-full max-w-md lg:static lg:z-auto lg:w-[26rem]">
          <CitationPanel citation={cite.c} onClose={() => setCite(null)} />
        </div>
      )}

      {drawerDoc && (
        <DocumentDrawer
          doc={drawerDoc}
          onClose={() => setDrawerDocId(null)}
          onDelete={() => deleteDocument(drawerDoc)}
          onUploadVersion={() => pickFiles(drawerDoc.id)}
          onAsk={async (question) => {
            const c = await createChat([drawerDoc.id]);
            setDrawerDocId(null);
            openChat(c.id);
            if (question) setInitialQuestion(question);
          }}
        />
      )}

      {versionPrompt && (
        <Modal title="Is this a new version?" onClose={() => versionPrompt.resolve("skip")}>
          <p className="text-sm text-stone-700">
            You already have <strong>“{versionPrompt.existing.title}”</strong>
            {versionPrompt.existing.current ? ` (version ${versionPrompt.existing.current.n})` : ""}.
          </p>
          <p className="mt-2 text-sm text-stone-600">
            Uploading <strong>{versionPrompt.file.name}</strong> as a new version replaces the old one: once it’s processed, answers come only
            from the new version and the old file is deleted. Until then, the current version keeps answering.
          </p>
          <div className="mt-5 flex flex-wrap justify-end gap-2">
            <Button variant="ghost" onClick={() => versionPrompt.resolve("skip")}>
              Cancel
            </Button>
            <Button onClick={() => versionPrompt.resolve(null)}>Keep both</Button>
            <Button variant="primary" onClick={() => versionPrompt.resolve(versionPrompt.existing.id)}>
              Replace with new version
            </Button>
          </div>
        </Modal>
      )}

      {accountOpen && <AccountDialog onClose={() => setAccountOpen(false)} onDeleted={() => router.replace("/signup")} />}
    </div>
  );
}
