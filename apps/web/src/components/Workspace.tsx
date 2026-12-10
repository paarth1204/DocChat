"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import { Loader2Icon, MenuIcon, UploadCloudIcon } from "lucide-react";
import { toast } from "sonner";
import { api, ApiError, isProcessing, type AppConfig, type Chat, type Citation, type DocumentItem, type Project, type User } from "@/lib/api";
import { titleFromFilename, uploadFile } from "@/lib/upload";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Sheet, SheetContent, SheetDescription, SheetTitle } from "@/components/ui/sheet";
import { ChatView } from "./ChatView";
import { CitationPanel } from "./CitationPanel";
import { DocumentDrawer } from "./DocumentDrawer";
import { AccountDialog } from "./AccountDialog";
import { Sidebar, type UploadItem } from "./Sidebar";
import { DeleteProjectDialog, ProjectNameDialog } from "./ProjectDialogs";

const LAST_PROJECT = "docchat.project";

/** /app?project=…&chat=… — the project is always in the URL once projects have loaded. */
const appUrl = (projectId: string | null, chatId?: string | null) => {
  const q = new URLSearchParams();
  if (projectId) q.set("project", projectId);
  if (chatId) q.set("chat", chatId);
  const s = q.toString();
  return s ? `/app?${s}` : "/app";
};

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
  const projectParam = params.get("project");
  const wide = useIsWide();

  const [user, setUser] = useState<User | null>(null);
  const [cfg, setCfg] = useState<AppConfig | null>(null);
  const [projects, setProjects] = useState<Project[] | null>(null);
  const [projectDialog, setProjectDialog] = useState<"create" | "rename" | null>(null);
  const [deletingProject, setDeletingProject] = useState<Project | null>(null);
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

  // The project in the URL, once it is known to be one of the user's.
  const project = projects?.find((x) => x.id === projectParam) ?? null;
  const projectId = project?.id ?? null;
  const liveProject = useRef<string | null>(null);
  liveProject.current = projectId;

  const loadProjects = useCallback(async () => {
    try {
      const r = await api<{ projects: Project[] }>("/projects");
      setProjects(r.projects);
      return r.projects;
    } catch (e) {
      if (e instanceof ApiError && e.status === 401) router.replace("/login");
      return null;
    }
  }, [router]);

  // Pick a project when the URL has none (or one that no longer exists): the project of the
  // linked chat, else the last one used, else the most recently active.
  useEffect(() => {
    if (!projects || project) return;
    let alive = true;
    void (async () => {
      const chatProject = chatId ? await api<{ chat: Chat }>(`/chats/${chatId}`).then((r) => r.chat.projectId).catch(() => null) : null;
      const last = localStorage.getItem(LAST_PROJECT);
      const fromChat = !!chatProject && projects.some((x) => x.id === chatProject);
      const pick = fromChat ? chatProject : (projects.find((x) => x.id === last)?.id ?? projects[0]?.id ?? null);
      if (alive && pick) router.replace(appUrl(pick, fromChat ? chatId : null));
    })();
    return () => {
      alive = false;
    };
  }, [projects, project, chatId, router]);

  useEffect(() => {
    if (projectId) localStorage.setItem(LAST_PROJECT, projectId);
  }, [projectId]);

  const currentVersions = useRef<Map<string, string | null>>(new Map());
  const processingIds = useRef<Set<string>>(new Set());
  const loadDocs = useCallback(async () => {
    const pid = liveProject.current;
    if (!pid) return;
    try {
      const r = await api<{ documents: DocumentItem[] }>(`/documents?projectId=${pid}`);
      if (liveProject.current !== pid) return; // switched projects while loading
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
    const pid = liveProject.current;
    if (!pid) return;
    try {
      const r = await api<{ chats: Chat[] }>(`/chats?projectId=${pid}`);
      if (liveProject.current === pid) setChats(r.chats);
    } catch {
      /* ignore */
    }
  }, []);

  useEffect(() => {
    api<{ user: User }>("/auth/me")
      .then((r) => setUser(r.user))
      .catch(() => router.replace("/login"));
    api<AppConfig>("/config").then(setCfg).catch(() => undefined);
    void loadProjects();
  }, [router, loadProjects]);

  // Switching projects: start from a clean slate, then load that project's files and chats.
  useEffect(() => {
    setDocs([]);
    setChats([]);
    setCite(null);
    setDrawerDocId(null);
    currentVersions.current = new Map();
    processingIds.current = new Set();
    if (!projectId) return;
    void loadDocs();
    void loadChats();
  }, [projectId, loadDocs, loadChats]);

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
      router.replace(appUrl(liveProject.current, id));
    },
    [router],
  );

  /** A new chat in the current project. It's saved when its first question is sent. */
  const newChat = useCallback(() => openChat(null), [openChat]);

  async function createChat(): Promise<Chat> {
    const r = await api<{ chat: Chat }>("/chats", { method: "POST", json: { projectId } });
    setChats((c) => [r.chat, ...c]);
    void loadProjects();
    return r.chat;
  }

  // ---------------------------------------------------------------- projects
  function switchProject(id: string) {
    setSidebarOpen(false);
    if (id !== projectId) router.replace(appUrl(id));
  }

  async function saveProjectName(name: string): Promise<string | null> {
    try {
      if (projectDialog === "create") {
        const r = await api<{ project: Project }>("/projects", { method: "POST", json: { name } });
        await loadProjects();
        setProjectDialog(null);
        const moving = moveAfterCreate.current;
        moveAfterCreate.current = null;
        if (moving) {
          await moveDocument(moving, r.project.id);
          return null;
        }
        switchProject(r.project.id);
        toast.success(`Created “${name}”`, { description: "Upload files to it, then ask questions. Its chats answer only from its files." });
      } else if (projectId) {
        await api(`/projects/${projectId}`, { method: "PATCH", json: { name } });
        await loadProjects();
        setProjectDialog(null);
      }
      return null;
    } catch (e) {
      return e instanceof ApiError ? e.message : "Could not save the project. Please try again.";
    }
  }

  async function deleteProject(p: Project) {
    try {
      await api(`/projects/${p.id}`, { method: "DELETE" });
    } catch (e) {
      toast.error(e instanceof ApiError ? e.message : "Could not delete the project. Please try again.");
      return;
    }
    setDeletingProject(null);
    const rest = await loadProjects();
    router.replace(appUrl(rest?.[0]?.id ?? null));
    toast.success(`Deleted “${p.name}”`, { description: "Its files, versions, chats and answers are gone." });
  }

  // ---------------------------------------------------------------- uploads
  function askVersion(file: File, existing: DocumentItem) {
    return new Promise<string | null | "skip">((resolve) => setVersionPrompt({ file, existing, resolve }));
  }

  async function handleFiles(files: FileList | File[], forDocumentId?: string) {
    if (!cfg || !projectId) return;
    const target = projectId;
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
        await uploadFile(cfg, file, { documentId, projectId: target }, (pct) => setUploads((u) => u.map((x) => (x.key === key ? { ...x, pct } : x))));
        setUploads((u) => u.filter((x) => x.key !== key));
        toast(`Uploaded ${file.name}`, { description: "Reading and indexing it now. This can take a minute for long PDFs." });
        await Promise.all([loadDocs(), loadProjects()]);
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
    await Promise.all([loadDocs(), loadChats(), loadProjects()]);
    // Reload the open chat so redacted answers disappear immediately.
    setChatReload((n) => n + 1);
    toast.success(`Deleted “${doc.title}”`, { description: "The file, its versions and answers that used it are gone." });
  }

  /** Moves a file to another project; the toast offers to move it back. */
  async function moveDocument(doc: DocumentItem, toProjectId: string, undo = false) {
    const to = projects?.find((x) => x.id === toProjectId);
    let fromProjectId: string;
    try {
      fromProjectId = (await api<{ fromProjectId: string }>(`/documents/${doc.id}/move`, { method: "POST", json: { projectId: toProjectId } })).fromProjectId;
    } catch (e) {
      toast.error(e instanceof ApiError ? e.message : "Could not move the file. Please try again.");
      return;
    }
    setDrawerDocId(null);
    setCite(null);
    await Promise.all([loadDocs(), loadProjects()]);
    if (undo) {
      toast(`Moved “${doc.title}” back`);
      return;
    }
    toast.success(`Moved “${doc.title}” to “${to?.name ?? "another project"}”`, {
      description: "Chats in that project can answer from it now. Earlier answers here keep their quotes.",
      action: { label: "Undo", onClick: () => void moveDocument(doc, fromProjectId, true) },
      duration: 10_000, // long enough to reach Undo
    });
  }

  /** "New project…" from the move menu: create it, then move the file there. */
  const moveAfterCreate = useRef<DocumentItem | null>(null);

  async function deleteChat(c: Chat) {
    try {
      await api(`/chats/${c.id}`, { method: "DELETE" });
    } catch (e) {
      toast.error(e instanceof ApiError ? e.message : "Could not delete the chat.");
      return;
    }
    setChats((x) => x.filter((y) => y.id !== c.id));
    void loadProjects();
    if (c.id === chatId) newChat();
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
      projects={projects ?? []}
      project={project}
      docs={docs}
      chats={chats}
      uploads={uploads}
      chatId={chatId}
      openDocId={drawerDocId}
      onSwitchProject={switchProject}
      onNewProject={() => {
        setSidebarOpen(false);
        setProjectDialog("create");
      }}
      onRenameProject={() => {
        setSidebarOpen(false);
        setProjectDialog("rename");
      }}
      onDeleteProject={() => {
        setSidebarOpen(false);
        setDeletingProject(project);
      }}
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
          <SheetDescription className="sr-only">Project, files, chats and account</SheetDescription>
          {sidebar}
        </SheetContent>
      </Sheet>

      <main className="relative flex min-w-0 flex-1 flex-col">
        {project ? (
          <ChatView
            chatId={chatId}
            title={chats.find((c) => c.id === chatId)?.title ?? null}
            reloadToken={chatReload}
            documents={docs}
            projectName={project?.name ?? "…"}
            headerStart={
              <Button variant="ghost" size="icon-sm" className="md:hidden" onClick={() => setSidebarOpen(true)} aria-label="Open menu">
                <MenuIcon />
              </Button>
            }
            ensureChat={async () => {
              const c = await createChat();
              router.replace(appUrl(c.projectId, c.id));
              return c;
            }}
            onChatsChanged={loadChats}
            onCite={(c, messageId) => setCite({ c, messageId })}
            activeCite={cite ? { messageId: cite.messageId, n: cite.c.n } : null}
            initialQuestion={initialQuestion}
            onInitialQuestionUsed={() => setInitialQuestion(null)}
            onUploadClick={() => pickFiles()}
          />
        ) : (
          <div className="flex flex-1 items-center justify-center" aria-label="Loading project">
            <Loader2Icon className="size-5 animate-spin text-muted-foreground" />
          </div>
        )}
        {dragging && (
          <div className="pointer-events-none absolute inset-3 z-20 flex flex-col items-center justify-center gap-2 rounded-2xl border-2 border-dashed border-primary bg-primary/10 text-primary backdrop-blur-sm">
            <UploadCloudIcon className="size-8" />
            <p className="font-medium">Drop to add to “{project?.name}”</p>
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
          projects={(projects ?? []).filter((x) => x.id !== projectId)}
          onMove={(id) => void moveDocument(drawerDoc, id)}
          onNewProject={() => {
            moveAfterCreate.current = drawerDoc;
            setProjectDialog("create");
          }}
          onAsk={(question) => {
            setDrawerDocId(null);
            newChat();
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

      <ProjectNameDialog
        open={!!projectDialog}
        mode={projectDialog ?? "create"}
        initial={projectDialog === "rename" ? project?.name : ""}
        onClose={() => {
          moveAfterCreate.current = null;
          setProjectDialog(null);
        }}
        onSubmit={saveProjectName}
      />
      <DeleteProjectDialog project={deletingProject} onClose={() => setDeletingProject(null)} onConfirm={() => deleteProject(deletingProject!)} />

      {accountOpen && <AccountDialog email={user?.email} onClose={() => setAccountOpen(false)} onDeleted={() => router.replace("/signup")} />}
    </div>
  );
}
