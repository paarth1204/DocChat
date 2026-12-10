"use client";

import { useState } from "react";
import { LogOutIcon, MessageSquareIcon, MoreHorizontalIcon, PaletteIcon, PlusIcon, SearchIcon, Trash2Icon, UploadIcon, UserIcon, XIcon } from "lucide-react";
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
  openDocId: string | null;
  onNewChat: () => void;
  onOpenChat: (id: string) => void;
  onDeleteChat: (c: Chat) => Promise<void>;
  onOpenDoc: (id: string) => void;
  onUpload: () => void;
  onDismissUpload: (key: string) => void;
  onAccount: () => void;
  onSignOut: () => void;
}

function SectionHeader({ children, action }: { children: React.ReactNode; action?: React.ReactNode }) {
  return (
    <div className="flex h-7 items-center justify-between px-3">
      <h2 className="text-xs font-medium text-muted-foreground">{children}</h2>
      {action}
    </div>
  );
}

export function Sidebar(p: Props) {
  const [filter, setFilter] = useState("");
  const [deleting, setDeleting] = useState<Chat | null>(null);
  const [busy, setBusy] = useState(false);
  const q = filter.trim().toLowerCase();
  const docs = q ? p.docs.filter((d) => d.title.toLowerCase().includes(q)) : p.docs;
  const initial = p.user?.email?.[0]?.toUpperCase() ?? "?";

  return (
    <div className="flex h-full flex-col bg-sidebar text-sidebar-foreground">
      <div className="flex h-14 shrink-0 items-center gap-2 px-4">
        <Logo />
        <span className="font-semibold tracking-tight">DocChat</span>
      </div>
      <div className="px-3">
        <Button className="w-full justify-start" onClick={p.onNewChat}>
          <PlusIcon /> New chat
        </Button>
      </div>

      {/* Documents */}
      <div className="mt-5 flex max-h-[48%] min-h-0 flex-col">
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
          Documents{p.docs.length > 0 && <span className="ml-1 tabular-nums">· {p.docs.length}</span>}
        </SectionHeader>
        {p.docs.length > 5 && (
          <div className="relative mx-3 mt-1 mb-1">
            <SearchIcon className="pointer-events-none absolute top-1/2 left-2 size-3.5 -translate-y-1/2 text-muted-foreground" />
            <Input value={filter} onChange={(e) => setFilter(e.target.value)} placeholder="Filter documents" className="h-7 pl-7 text-xs" aria-label="Filter documents" />
          </div>
        )}
        <div className="min-h-0 flex-1 overflow-y-auto px-1.5">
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
          {docs.map((d) => (
            <DocumentRow key={d.id} doc={d} active={d.id === p.openDocId} onOpen={() => p.onOpenDoc(d.id)} />
          ))}
          {q && docs.length === 0 && <p className="px-2 py-1 text-xs text-muted-foreground">No documents match “{filter}”.</p>}
        </div>
      </div>

      {/* Chats */}
      <div className="mt-4 flex min-h-0 flex-1 flex-col">
        <SectionHeader>Chats</SectionHeader>
        <nav className="min-h-0 flex-1 overflow-y-auto px-1.5 pb-2" aria-label="Chats">
          {p.chats.length === 0 && <p className="px-2 py-1 text-xs text-muted-foreground">No chats yet.</p>}
          {p.chats.map((c) => (
            <div
              key={c.id}
              className={cn(
                "group flex items-center rounded-lg transition-colors hover:bg-sidebar-accent",
                c.id === p.chatId && "bg-sidebar-accent text-sidebar-accent-foreground",
              )}
            >
              <button
                onClick={() => p.onOpenChat(c.id)}
                aria-current={c.id === p.chatId ? "page" : undefined}
                className="flex min-w-0 flex-1 items-center gap-2 rounded-lg px-2 py-1.5 text-left text-sm focus-visible:ring-2 focus-visible:ring-sidebar-ring focus-visible:outline-none"
              >
                <MessageSquareIcon className="size-3.5 shrink-0 text-muted-foreground" />
                <span className="truncate">{c.title}</span>
              </button>
              <DropdownMenu>
                <DropdownMenuTrigger asChild>
                  <Button
                    variant="ghost"
                    size="icon-xs"
                    className="mr-1 focus-visible:opacity-100 aria-expanded:opacity-100 md:opacity-0 md:group-hover:opacity-100"
                    aria-label={`Options for ${c.title}`}
                  >
                    <MoreHorizontalIcon />
                  </Button>
                </DropdownMenuTrigger>
                <DropdownMenuContent align="start" side="right">
                  <DropdownMenuItem variant="destructive" onSelect={() => setDeleting(c)}>
                    <Trash2Icon /> Delete chat
                  </DropdownMenuItem>
                </DropdownMenuContent>
              </DropdownMenu>
            </div>
          ))}
        </nav>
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
