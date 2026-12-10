"use client";

import { useState } from "react";
import {
  ChevronRightIcon,
  FilesIcon,
  LogOutIcon,
  MessageSquareIcon,
  MessageSquarePlusIcon,
  MoreHorizontalIcon,
  PaletteIcon,
  PlusIcon,
  SearchIcon,
  Trash2Icon,
  UploadIcon,
  UserIcon,
  XIcon,
} from "lucide-react";
import type { AppConfig, Chat, DocumentItem, User } from "@/lib/api";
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
import { Avatar, AvatarFallback } from "@/components/ui/avatar";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Input } from "@/components/ui/input";
import { Progress } from "@/components/ui/progress";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { DocumentRow } from "./DocumentRow";
import { Logo } from "./Logo";
import { ThemeRadioItems } from "./ThemeToggle";

export interface UploadItem {
  key: string;
  name: string;
  pct: number;
  error: string | null;
}

interface Props {
  user: User | null;
  cfg: AppConfig | null;
  docs: DocumentItem[];
  chats: Chat[];
  uploads: UploadItem[];
  chatId: string | null;
  /** Document a new, not-yet-sent chat is about (null = all documents). */
  draftDocId: string | null;
  openDocId: string | null;
  onNewChat: (documentId: string | null) => void;
  onOpenChat: (id: string) => void;
  onDeleteChat: (c: Chat) => Promise<void>;
  onOpenDoc: (id: string) => void;
  onUpload: () => void;
  onDismissUpload: (key: string) => void;
  onAccount: () => void;
  onSignOut: () => void;
}

/** A chat belongs to a document when it is scoped to exactly that one document. */
export const chatDocumentId = (c: Chat) => (c.documentIds?.length === 1 ? c.documentIds[0]! : null);

/** Shows on hover (and keyboard focus) on devices with a pointer; always visible on touch screens. */
const revealOnHover = "focus-visible:opacity-100 aria-expanded:opacity-100 md:opacity-0 md:group-hover/row:opacity-100";

function SectionHeader({ children, action }: { children: React.ReactNode; action?: React.ReactNode }) {
  return (
    <div className="flex h-7 items-center justify-between px-3">
      <h2 className="flex items-center gap-1.5 text-xs font-medium text-muted-foreground">{children}</h2>
      {action}
    </div>
  );
}

function ChatItem({ chat, active, nested, onOpen, onDelete }: { chat: Chat; active: boolean; nested?: boolean; onOpen: () => void; onDelete: () => void }) {
  return (
    <div className={cn("group/row flex items-center rounded-lg transition-colors hover:bg-sidebar-accent", active && "bg-sidebar-accent text-sidebar-accent-foreground")}>
      <button
        onClick={onOpen}
        aria-current={active ? "page" : undefined}
        className={cn(
          "flex min-w-0 flex-1 items-center gap-2 rounded-lg py-1.5 pr-1 text-left text-sm focus-visible:ring-2 focus-visible:ring-sidebar-ring focus-visible:outline-none",
          nested ? "pl-9" : "pl-2",
        )}
      >
        <MessageSquareIcon className="size-3.5 shrink-0 text-muted-foreground" />
        <span className="truncate">{chat.title}</span>
      </button>
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button variant="ghost" size="icon-xs" className={cn("mr-1", revealOnHover)} aria-label={`Options for ${chat.title}`}>
            <MoreHorizontalIcon />
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="start" side="right">
          <DropdownMenuItem variant="destructive" onSelect={onDelete}>
            <Trash2Icon /> Delete chat
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
    </div>
  );
}

function DraftItem({ nested }: { nested?: boolean }) {
  return (
    <div className={cn("flex items-center gap-2 rounded-lg bg-sidebar-accent py-1.5 pr-2 text-sm text-sidebar-accent-foreground", nested ? "pl-9" : "pl-2")}>
      <MessageSquarePlusIcon className="size-3.5 shrink-0" />
      <span className="truncate italic">New chat</span>
    </div>
  );
}

export function Sidebar(p: Props) {
  const [filter, setFilter] = useState("");
  const [deleting, setDeleting] = useState<Chat | null>(null);
  const [busy, setBusy] = useState(false);
  const [openState, setOpenState] = useState<Record<string, boolean>>({});

  const q = filter.trim().toLowerCase();
  const chatsByDoc = new Map<string, Chat[]>();
  const crossChats: Chat[] = [];
  for (const c of p.chats) {
    const d = chatDocumentId(c);
    if (d) chatsByDoc.set(d, [...(chatsByDoc.get(d) ?? []), c]);
    else crossChats.push(c);
  }
  const activeChatDoc = p.chats.find((c) => c.id === p.chatId);
  const activeDocId = (activeChatDoc && chatDocumentId(activeChatDoc)) ?? (p.chatId ? null : p.draftDocId);
  const docs = q
    ? p.docs.filter((d) => d.title.toLowerCase().includes(q) || (chatsByDoc.get(d.id) ?? []).some((c) => c.title.toLowerCase().includes(q)))
    : p.docs;
  // Expanded unless the user collapsed it; with many documents, only the active one starts open.
  const isOpen = (id: string) => openState[id] ?? (!!q || id === activeDocId || p.docs.length <= 6);
  const initial = p.user?.email?.[0]?.toUpperCase() ?? "?";
  const draftAcross = !p.chatId && !p.draftDocId;

  return (
    <div className="flex h-full flex-col bg-sidebar text-sidebar-foreground">
      <div className="flex h-14 shrink-0 items-center gap-2 px-4">
        <Logo />
        <span className="font-semibold tracking-tight">DocChat</span>
      </div>
      <div className="px-3">
        <Button className="w-full justify-start" onClick={() => p.onNewChat(null)}>
          <PlusIcon /> New chat
          <span className="ml-auto text-[11px] font-normal opacity-75">all documents</span>
        </Button>
      </div>

      <div className="mt-4 min-h-0 flex-1 overflow-y-auto pb-2">
        {/* Documents, each with its own chats */}
        <SectionHeader
          action={
            <Tooltip>
              <TooltipTrigger asChild>
                <Button variant="ghost" size="icon-xs" onClick={p.onUpload} aria-label="Upload documents">
                  <UploadIcon />
                </Button>
              </TooltipTrigger>
              <TooltipContent side="right">Upload documents</TooltipContent>
            </Tooltip>
          }
        >
          Documents{p.docs.length > 0 && <span className="tabular-nums">· {p.docs.length}</span>}
        </SectionHeader>
        {p.docs.length > 5 && (
          <div className="relative mx-3 mt-1 mb-1">
            <SearchIcon className="pointer-events-none absolute top-1/2 left-2 size-3.5 -translate-y-1/2 text-muted-foreground" />
            <Input value={filter} onChange={(e) => setFilter(e.target.value)} placeholder="Filter documents and chats" className="h-7 pl-7 text-xs" aria-label="Filter documents and chats" />
          </div>
        )}
        <div className="px-1.5">
          {p.uploads.map((u) => (
            <div key={u.key} className="rounded-lg px-2 py-1.5 text-sm">
              <p className="truncate">{u.name}</p>
              {u.error ? (
                <p className="mt-0.5 flex items-start justify-between gap-2 text-xs text-destructive">
                  {u.error}
                  <button className="shrink-0 text-muted-foreground hover:text-foreground" onClick={() => p.onDismissUpload(u.key)} aria-label="Dismiss">
                    <XIcon className="size-3.5" />
                  </button>
                </p>
              ) : (
                <Progress className="mt-1.5" value={Math.max(3, u.pct)} aria-label={`Uploading ${u.name}`} />
              )}
            </div>
          ))}
          {p.docs.length === 0 && p.uploads.length === 0 && (
            <button
              onClick={p.onUpload}
              className="mx-1.5 my-1 flex w-[calc(100%-0.75rem)] flex-col items-center gap-1.5 rounded-lg border border-dashed px-3 py-5 text-center text-xs text-muted-foreground transition-colors hover:border-primary/50 hover:text-primary"
            >
              <UploadIcon className="size-4" />
              Drop files here or click to upload
              <span className="text-[11px]">PDF, DOCX, TXT, MD · up to {p.cfg?.maxUploadMb ?? 50} MB</span>
            </button>
          )}

          {docs.map((d) => {
            const own = (chatsByDoc.get(d.id) ?? []).filter((c) => !q || c.title.toLowerCase().includes(q) || d.title.toLowerCase().includes(q));
            const open = isOpen(d.id);
            const draftHere = !p.chatId && p.draftDocId === d.id;
            const canChat = !!d.current;
            return (
              <div key={d.id} className="mb-0.5">
                <div className="group/row relative flex items-center">
                  <button
                    onClick={() => setOpenState((s) => ({ ...s, [d.id]: !open }))}
                    aria-expanded={open}
                    aria-label={`${open ? "Hide" : "Show"} chats about ${d.title}`}
                    className="flex size-5 shrink-0 items-center justify-center rounded text-muted-foreground hover:bg-sidebar-accent hover:text-foreground"
                  >
                    <ChevronRightIcon className={cn("size-3.5 transition-transform", open && "rotate-90")} />
                  </button>
                  <div className="min-w-0 flex-1">
                    <DocumentRow doc={d} active={d.id === p.openDocId} onOpen={() => p.onOpenDoc(d.id)} chatCount={open ? undefined : own.length} />
                  </div>
                  {canChat && (
                    <Tooltip>
                      <TooltipTrigger asChild>
                        <Button
                          variant="ghost"
                          size="icon-xs"
                          className={cn("absolute right-1", revealOnHover)}
                          onClick={() => {
                            setOpenState((s) => ({ ...s, [d.id]: true }));
                            p.onNewChat(d.id);
                          }}
                          aria-label={`New chat about ${d.title}`}
                        >
                          <MessageSquarePlusIcon />
                        </Button>
                      </TooltipTrigger>
                      <TooltipContent side="right">New chat about this document</TooltipContent>
                    </Tooltip>
                  )}
                </div>
                {open && (
                  <div className="mt-0.5 space-y-0.5">
                    {draftHere && <DraftItem nested />}
                    {own.map((c) => (
                      <ChatItem key={c.id} chat={c} nested active={c.id === p.chatId} onOpen={() => p.onOpenChat(c.id)} onDelete={() => setDeleting(c)} />
                    ))}
                    {own.length === 0 && !draftHere && canChat && (
                      <button
                        onClick={() => p.onNewChat(d.id)}
                        className="flex w-full items-center gap-2 rounded-lg py-1 pl-9 text-left text-xs text-muted-foreground transition-colors hover:bg-sidebar-accent hover:text-foreground"
                      >
                        <PlusIcon className="size-3" /> Ask about this document
                      </button>
                    )}
                  </div>
                )}
              </div>
            );
          })}
          {q && docs.length === 0 && <p className="px-2 py-1 text-xs text-muted-foreground">No documents match “{filter}”.</p>}
        </div>

        {/* Chats across all (or several) documents */}
        <div className="mt-4">
          <SectionHeader
            action={
              <Tooltip>
                <TooltipTrigger asChild>
                  <Button variant="ghost" size="icon-xs" onClick={() => p.onNewChat(null)} aria-label="New chat across all documents">
                    <PlusIcon />
                  </Button>
                </TooltipTrigger>
                <TooltipContent side="right">New chat across all documents</TooltipContent>
              </Tooltip>
            }
          >
            <FilesIcon className="size-3.5" /> Across all documents
          </SectionHeader>
          <nav className="space-y-0.5 px-1.5" aria-label="Chats across all documents">
            {draftAcross && <DraftItem />}
            {crossChats
              .filter((c) => !q || c.title.toLowerCase().includes(q))
              .map((c) => (
                <ChatItem key={c.id} chat={c} active={c.id === p.chatId} onOpen={() => p.onOpenChat(c.id)} onDelete={() => setDeleting(c)} />
              ))}
            {crossChats.length === 0 && !draftAcross && (
              <p className="px-2 py-1 text-xs text-muted-foreground">Questions that span several documents, like comparing two contracts.</p>
            )}
          </nav>
        </div>
      </div>

      {/* Account */}
      <div className="border-t p-2">
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <button className="flex w-full items-center gap-2.5 rounded-lg px-2 py-1.5 text-left transition-colors hover:bg-sidebar-accent focus-visible:ring-2 focus-visible:ring-sidebar-ring focus-visible:outline-none">
              <Avatar className="size-7">
                <AvatarFallback className="bg-primary/15 text-xs font-semibold text-primary">{initial}</AvatarFallback>
              </Avatar>
              <span className="min-w-0 flex-1 truncate text-sm">{p.user?.email}</span>
              <MoreHorizontalIcon className="size-4 shrink-0 text-muted-foreground" />
            </button>
          </DropdownMenuTrigger>
          <DropdownMenuContent side="top" align="start" className="w-(--radix-dropdown-menu-trigger-width) min-w-56">
            <DropdownMenuLabel className="truncate font-normal text-muted-foreground">{p.user?.email}</DropdownMenuLabel>
            <DropdownMenuSeparator />
            <DropdownMenuSub>
              <DropdownMenuSubTrigger>
                <PaletteIcon /> Theme
              </DropdownMenuSubTrigger>
              <DropdownMenuSubContent>
                <ThemeRadioItems />
              </DropdownMenuSubContent>
            </DropdownMenuSub>
            <DropdownMenuItem onSelect={p.onAccount}>
              <UserIcon /> Account
            </DropdownMenuItem>
            <DropdownMenuSeparator />
            <DropdownMenuItem onSelect={p.onSignOut}>
              <LogOutIcon /> Sign out
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      </div>

      <AlertDialog open={!!deleting} onOpenChange={(o) => !o && setDeleting(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Delete this chat?</AlertDialogTitle>
            <AlertDialogDescription>“{deleting?.title}” and its answers will be deleted. Your documents are not affected.</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={busy}>Cancel</AlertDialogCancel>
            <AlertDialogAction
              className="bg-destructive text-white hover:bg-destructive/90"
              disabled={busy}
              onClick={async (e) => {
                e.preventDefault();
                if (!deleting) return;
                setBusy(true);
                try {
                  await p.onDeleteChat(deleting);
                } finally {
                  setBusy(false);
                  setDeleting(null);
                }
              }}
            >
              Delete chat
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}
