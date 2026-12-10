"use client";

import { useEffect, useRef, useState } from "react";
import { ArrowUpIcon, FileTextIcon, FilesIcon, Loader2Icon, MessagesSquareIcon, SparklesIcon, UploadIcon } from "lucide-react";
import { api, ApiError, askStream, type Chat, type Citation, type DocumentItem, type Message } from "@/lib/api";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { Textarea } from "@/components/ui/textarea";
import { Answer } from "./Answer";

interface Props {
  chatId: string | null;
  documents: DocumentItem[];
  /** Creates the chat this view should use (scope decided by the parent). */
  ensureChat: () => Promise<Chat>;
  onChatsChanged: () => void;
  onCite: (c: Citation, messageId: string) => void;
  activeCite: { messageId: string; n: number } | null;
  initialQuestion: string | null;
  onInitialQuestionUsed: () => void;
  onUploadClick: () => void;
  /** Bumped by the parent to force a reload (e.g. after a document was deleted). */
  reloadToken: number;
  title: string | null;
  /** Rendered at the left of the header (the mobile menu button). */
  headerStart?: React.ReactNode;
  /** Scope of a new chat that hasn't been saved yet (null = all documents). */
  draftScope: string[] | null;
  onOpenDocument: (id: string) => void;
}

export function ChatView(p: Props) {
  const [chat, setChat] = useState<Chat | null>(null);
  const [messages, setMessages] = useState<Message[]>([]);
  const [input, setInput] = useState("");
  const [streaming, setStreaming] = useState<{ text: string; status: string } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const bottomRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const skipLoadFor = useRef<string | null>(null);

  useEffect(() => {
    setError(null);
    if (!p.chatId) {
      setChat(null);
      setMessages([]);
      inputRef.current?.focus();
      return;
    }
    if (skipLoadFor.current === p.chatId) {
      skipLoadFor.current = null; // just created locally; messages are already in state
      return;
    }
    let alive = true;
    setLoading(true);
    api<{ chat: Chat; messages: Message[] }>(`/chats/${p.chatId}`)
      .then((r) => {
        if (!alive) return;
        setChat(r.chat);
        setMessages(r.messages);
      })
      .catch((e) => alive && setError(e instanceof ApiError ? e.message : "Could not load this chat."))
      .finally(() => alive && setLoading(false));
    return () => {
      alive = false;
    };
  }, [p.chatId, p.reloadToken]);

  useEffect(() => {
    bottomRef.current?.scrollIntoView({ behavior: "smooth", block: "end" });
  }, [messages, streaming?.text]);

  async function send(question: string) {
    const q = question.trim();
    if (!q || streaming) return;
    setError(null);
    setInput("");
    let id = p.chatId;
    try {
      if (!id) {
        const created = await p.ensureChat();
        id = created.id;
        skipLoadFor.current = id;
        setChat(created);
      }
    } catch (e) {
      setError(e instanceof ApiError ? e.message : "Could not start a chat.");
      return;
    }
    const tempId = `temp-${Date.now()}`;
    setMessages((m) => [...m, { id: tempId, role: "user", content: q, outcome: null, blocks: null, citations: [], createdAt: new Date().toISOString() }]);
    setStreaming({ text: "", status: "Searching your documents…" });
    try {
      for await (const ev of askStream(id, q)) {
        if (ev.event === "user") setMessages((m) => m.map((x) => (x.id === tempId ? ev.data : x)));
        else if (ev.event === "status")
          setStreaming((s) => ({ text: s?.text ?? "", status: ev.data.status === "searching" ? "Searching your documents…" : "Writing the answer and checking sources…" }));
        else if (ev.event === "delta") setStreaming((s) => ({ status: s?.status ?? "", text: (s?.text ?? "") + ev.data.text }));
        else if (ev.event === "done") setMessages((m) => [...m, ev.data]);
      }
    } catch (e) {
      setError(e instanceof ApiError ? e.message : "The answer was interrupted. Please try again.");
    } finally {
      setStreaming(null);
      p.onChatsChanged();
      inputRef.current?.focus();
    }
  }

  useEffect(() => {
    if (p.initialQuestion) {
      const q = p.initialQuestion;
      p.onInitialQuestionUsed();
      void send(q);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [p.initialQuestion]);

  const ready = p.documents.filter((d) => d.current);
  const scopeIds = p.chatId ? (chat?.documentIds ?? null) : p.draftScope;
  const scoped = scopeIds ? p.documents.filter((d) => scopeIds.includes(d.id)) : null;
  const suggestionSource = scoped ?? ready;
  const suggestions = suggestionSource.flatMap((d) => (d.current?.suggestedQuestions ?? []).slice(0, scoped ? 4 : 2)).slice(0, 4);
  const processing = p.documents.some((d) => !d.current && d.pending);
  const canAsk = ready.length > 0;

  return (
    <div className="flex h-full min-h-0 flex-col">
      <header className="flex h-14 shrink-0 items-center gap-2 border-b bg-background/80 px-3 backdrop-blur md:px-5">
        {p.headerStart}
        <h1 className="min-w-0 truncate font-medium">{p.title ?? chat?.title ?? "New chat"}</h1>
        {scoped?.length === 1 ? (
          <Badge asChild variant="secondary" className="max-w-[45%] shrink-0 truncate">
            <button onClick={() => p.onOpenDocument(scoped[0]!.id)} title="Open document details" className="hover:bg-accent hover:text-accent-foreground">
              <FileTextIcon />
              <span className="truncate">{scoped[0]!.title}</span>
            </button>
          </Badge>
        ) : (
          <Badge variant="secondary" className="max-w-[45%] shrink-0 truncate">
            <FilesIcon />
            <span className="truncate">{scoped ? `${scoped.length} documents` : "All documents"}</span>
          </Badge>
        )}
      </header>

      <div className="flex-1 overflow-y-auto">
        <div className="mx-auto max-w-3xl space-y-5 px-4 py-6 md:px-6">
          {loading && (
            <div className="space-y-5" aria-label="Loading chat">
              <Skeleton className="ml-auto h-10 w-2/3 rounded-2xl" />
              <Skeleton className="h-28 w-full rounded-xl" />
            </div>
          )}

          {!loading && messages.length === 0 && !streaming && (
            <div className="flex flex-col items-center py-10 text-center md:py-16">
              <span className="mb-4 flex size-12 items-center justify-center rounded-2xl bg-primary/10 text-primary">
                {canAsk ? <MessagesSquareIcon className="size-6" /> : processing ? <Loader2Icon className="size-6 animate-spin" /> : <UploadIcon className="size-6" />}
              </span>
              {!canAsk ? (
                <>
                  <h2 className="text-lg font-semibold">{processing ? "Your documents are being processed" : "Start by uploading a document"}</h2>
                  <p className="mt-2 max-w-md text-sm text-muted-foreground">
                    {processing
                      ? "Long PDFs with tables can take a minute. You can ask questions as soon as a document is ready."
                      : "PDF, Word, text or Markdown. Answers come only from your documents, and every answer shows the passage it came from."}
                  </p>
                  {!processing && (
                    <Button className="mt-5" size="lg" onClick={p.onUploadClick}>
                      <UploadIcon /> Upload documents
                    </Button>
                  )}
                </>
              ) : (
                <>
                  <h2 className="text-lg font-semibold">Ask about {scoped?.length === 1 ? `“${scoped[0]!.title}”` : "your documents"}</h2>
                  <p className="mt-2 max-w-md text-sm text-muted-foreground">
                    Answers quote your documents with numbered sources. If the answer isn’t in them, you’ll be told so.
                  </p>
                  {suggestions.length > 0 && (
                    <div className="mt-8 grid w-full max-w-2xl gap-2 sm:grid-cols-2">
                      {suggestions.map((s, i) => (
                        <button
                          key={i}
                          onClick={() => send(s)}
                          className="flex items-start gap-2 rounded-xl border bg-card px-3.5 py-3 text-left text-sm shadow-xs transition-colors hover:border-primary/40 hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
                        >
                          <SparklesIcon className="mt-0.5 size-3.5 shrink-0 text-primary" />
                          {s}
                        </button>
                      ))}
                    </div>
                  )}
                </>
              )}
            </div>
          )}

          {messages.map((m) =>
            m.role === "user" ? (
              <div key={m.id} className="flex justify-end">
                <div className="max-w-[85%] rounded-2xl rounded-br-md bg-primary px-4 py-2 text-[15px] whitespace-pre-wrap text-primary-foreground">{m.content}</div>
              </div>
            ) : (
              <Answer key={m.id} message={m} activeCite={p.activeCite} onCite={(c) => p.onCite(c, m.id)} />
            ),
          )}

          {streaming && (
            <div className="rounded-xl border bg-card px-4 py-3" aria-live="polite">
              <p className="mb-2 flex items-center gap-2 text-xs text-muted-foreground">
                <Loader2Icon className="size-3.5 animate-spin text-primary" />
                {streaming.status}
              </p>
              {streaming.text ? (
                <p className="text-[15px] leading-relaxed whitespace-pre-wrap text-muted-foreground">{streaming.text}</p>
              ) : (
                <div className="space-y-2">
                  <Skeleton className="h-3 w-11/12" />
                  <Skeleton className="h-3 w-4/5" />
                  <Skeleton className="h-3 w-2/3" />
                </div>
              )}
            </div>
          )}
          {error && <p className="rounded-lg bg-destructive/10 px-3 py-2 text-sm text-destructive">{error}</p>}
          <div ref={bottomRef} />
        </div>
      </div>

      <form
        onSubmit={(e) => {
          e.preventDefault();
          void send(input);
        }}
        className="shrink-0 px-3 pb-3 md:px-5"
      >
        <div className="mx-auto max-w-3xl">
          <div className="flex items-end gap-2 rounded-2xl border bg-card p-2 shadow-sm transition-shadow focus-within:border-ring focus-within:ring-3 focus-within:ring-ring/30">
            <Textarea
              ref={inputRef}
              value={input}
              onChange={(e) => setInput(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
                  e.preventDefault();
                  void send(input);
                }
              }}
              rows={1}
              maxLength={4000}
              aria-label="Your question"
              placeholder={canAsk ? "Ask a question about your documents…" : "Upload a document to start asking questions"}
              disabled={!!streaming || !canAsk}
              className="max-h-48 min-h-9 flex-1 resize-none border-0 bg-transparent px-2 py-1.5 text-[15px] shadow-none focus-visible:ring-0 disabled:bg-transparent md:text-[15px] dark:bg-transparent dark:disabled:bg-transparent"
            />
            <Button type="submit" size="icon" className="size-9 shrink-0 rounded-xl" disabled={!input.trim() || !!streaming} aria-label="Ask">
              {streaming ? <Loader2Icon className="animate-spin" /> : <ArrowUpIcon />}
            </Button>
          </div>
          <p className="mt-1.5 px-1 text-[11px] text-muted-foreground">
            Answers use only your documents. Always check the cited passages before acting on them.
            <span className="hidden sm:inline"> · Enter to send, Shift+Enter for a new line</span>
          </p>
        </div>
      </form>
    </div>
  );
}
