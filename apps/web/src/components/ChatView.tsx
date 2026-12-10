"use client";

import { useEffect, useRef, useState } from "react";
import { api, ApiError, askStream, type Chat, type Citation, type DocumentItem, type Message } from "@/lib/api";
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
}

export function ChatView(p: Props) {
  const [chat, setChat] = useState<Chat | null>(null);
  const [messages, setMessages] = useState<Message[]>([]);
  const [input, setInput] = useState("");
  const [streaming, setStreaming] = useState<{ text: string; status: string } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const bottomRef = useRef<HTMLDivElement>(null);
  const skipLoadFor = useRef<string | null>(null);

  useEffect(() => {
    setError(null);
    if (!p.chatId) {
      setChat(null);
      setMessages([]);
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
          setStreaming((s) => ({ text: s?.text ?? "", status: ev.data.status === "searching" ? "Searching your documents…" : "Writing answer, checking sources…" }));
        else if (ev.event === "delta") setStreaming((s) => ({ status: s?.status ?? "", text: (s?.text ?? "") + ev.data.text }));
        else if (ev.event === "done") setMessages((m) => [...m, ev.data]);
      }
    } catch (e) {
      setError(e instanceof ApiError ? e.message : "The answer was interrupted. Please try again.");
    } finally {
      setStreaming(null);
      p.onChatsChanged();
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
  const scoped = chat?.documentIds ? p.documents.filter((d) => chat.documentIds!.includes(d.id)) : null;
  const suggestionSource = scoped ?? ready;
  const suggestions = suggestionSource.flatMap((d) => (d.current?.suggestedQuestions ?? []).slice(0, scoped ? 5 : 2)).slice(0, 6);
  const processing = p.documents.some((d) => !d.current && d.pending);

  return (
    <div className="flex h-full min-h-0 flex-col">
      <header className="flex items-center gap-2 border-b border-stone-200 bg-white px-5 py-3">
        <h1 className="truncate pl-8 font-medium md:pl-0">{p.title ?? chat?.title ?? "New chat"}</h1>
        <span className="shrink-0 rounded-full bg-stone-100 px-2 py-0.5 text-xs text-stone-600">
          {scoped ? `${scoped.length === 1 ? scoped[0]!.title : `${scoped.length} documents`}` : "All documents"}
        </span>
      </header>

      <div className="flex-1 overflow-y-auto">
        <div className="mx-auto max-w-3xl space-y-5 px-5 py-6">
          {loading && <p className="text-sm text-stone-500">Loading…</p>}

          {!loading && messages.length === 0 && !streaming && (
            <div className="py-10 text-center">
              {ready.length === 0 ? (
                <>
                  <h2 className="text-lg font-semibold">{processing ? "Your documents are being processed" : "Start by uploading a document"}</h2>
                  <p className="mx-auto mt-2 max-w-md text-sm text-stone-600">
                    {processing
                      ? "Long PDFs with tables can take a minute. You can ask questions as soon as a document shows Ready."
                      : "PDF, Word, text or Markdown. Answers come only from your documents, and every answer shows the passage it came from."}
                  </p>
                  {!processing && (
                    <button onClick={p.onUploadClick} className="mt-5 rounded-lg bg-indigo-600 px-4 py-2 text-sm font-medium text-white hover:bg-indigo-700">
                      Upload documents
                    </button>
                  )}
                </>
              ) : (
                <>
                  <h2 className="text-lg font-semibold">Ask about {scoped?.length === 1 ? `“${scoped[0]!.title}”` : "your documents"}</h2>
                  <p className="mx-auto mt-2 max-w-md text-sm text-stone-600">
                    Answers quote your documents with numbered sources. If the answer isn’t in them, you’ll be told so.
                  </p>
                  {suggestions.length > 0 && (
                    <div className="mx-auto mt-6 grid max-w-2xl gap-2 sm:grid-cols-2">
                      {suggestions.map((s, i) => (
                        <button
                          key={i}
                          onClick={() => send(s)}
                          className="rounded-lg border border-stone-200 bg-white px-3 py-2 text-left text-sm text-stone-700 hover:border-indigo-300 hover:bg-indigo-50"
                        >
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
                <div className="max-w-[85%] whitespace-pre-wrap rounded-xl bg-indigo-600 px-4 py-2 text-[15px] text-white">{m.content}</div>
              </div>
            ) : (
              <div key={m.id}>
                <Answer message={m} activeCite={p.activeCite} onCite={(c) => p.onCite(c, m.id)} />
              </div>
            ),
          )}

          {streaming && (
            <div className="rounded-xl border border-stone-200 bg-white px-4 py-3">
              <p className="mb-1 flex items-center gap-2 text-xs text-stone-500">
                <span className="h-2 w-2 animate-pulse rounded-full bg-indigo-500" />
                {streaming.status}
              </p>
              {streaming.text && <p className="whitespace-pre-wrap text-[15px] leading-relaxed text-stone-500">{streaming.text}</p>}
            </div>
          )}
          {error && <p className="rounded-lg bg-red-50 px-3 py-2 text-sm text-red-700">{error}</p>}
          <div ref={bottomRef} />
        </div>
      </div>

      <form
        onSubmit={(e) => {
          e.preventDefault();
          void send(input);
        }}
        className="border-t border-stone-200 bg-white px-5 py-3"
      >
        <div className="mx-auto flex max-w-3xl items-end gap-2">
          <textarea
            value={input}
            onChange={(e) => setInput(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter" && !e.shiftKey) {
                e.preventDefault();
                void send(input);
              }
            }}
            rows={1}
            maxLength={4000}
            placeholder={ready.length ? "Ask a question about your documents…" : "Upload a document to start asking questions"}
            disabled={!!streaming}
            className="max-h-40 min-h-[42px] flex-1 resize-none rounded-lg border border-stone-300 px-3 py-2 text-[15px] outline-none focus:border-indigo-500 focus:ring-2 focus:ring-indigo-100 disabled:bg-stone-50"
          />
          <button
            type="submit"
            disabled={!input.trim() || !!streaming}
            className="h-[42px] rounded-lg bg-indigo-600 px-4 text-sm font-medium text-white hover:bg-indigo-700 disabled:opacity-50"
          >
            Ask
          </button>
        </div>
        <p className="mx-auto mt-1.5 max-w-3xl text-[11px] text-stone-500">
          Answers use only your documents. Always check the cited passages before acting on them.
        </p>
      </form>
    </div>
  );
}
