import type { ObjectId } from "mongodb";
import type { UserRepo } from "../db/repo.js";
import type { AnswerBlock, ChatDoc, Citation, MessageDoc, VersionDoc } from "../db/types.js";
import { getLlm, type SourceForModel } from "../ai/claude.js";
import { NOT_FOUND } from "../ai/prompts.js";
import { citationBlocks } from "../ingest/chunk.js";
import { retrieve } from "./retrieve.js";

export type AnswerEvent =
  | { type: "status"; status: "searching" | "answering" }
  | { type: "delta"; text: string }
  | { type: "done"; message: MessageDoc };

export function locationLabel(c: { paginated: boolean; pageStart: number; pageEnd: number }) {
  if (!c.paginated) return null;
  return c.pageStart === c.pageEnd ? `p. ${c.pageStart}` : `pp. ${c.pageStart}–${c.pageEnd}`;
}

/**
 * One question → one stored assistant message.
 * Policy: no citation, no claim. An answer the model produced without any citation is
 * withheld and replaced by the not-found message.
 */
export async function answerQuestion(
  repo: UserRepo,
  chat: ChatDoc,
  question: string,
  emit: (e: AnswerEvent) => void,
): Promise<MessageDoc> {
  const llm = getLlm();
  emit({ type: "status", status: "searching" });

  // History is used ONLY to make the question standalone. The answer itself is built
  // from fresh retrieval, never from earlier answers (which may cite replaced versions).
  const history = (await repo.listMessages(chat._id))
    .filter((m) => m.outcome !== "redacted")
    .slice(-7, -1)
    .map((m) => ({ role: m.role, text: m.content }));
  const standalone = await llm.rewriteQuery(history, question).catch(() => question);

  const { reason, results } = await retrieve(repo, standalone, chat.documentIds);

  if (reason !== "ok") {
    const content =
      reason === "no_documents"
        ? chat.documentIds
          ? "The documents in this chat aren't ready yet (or were deleted). Wait for processing to finish, or start a chat across all documents."
          : "You don't have any processed documents yet. Upload a document and wait until it shows Ready."
        : `${NOT_FOUND} Nothing in your documents closely matches this question. Try different wording, or check that the right document is uploaded.`;
    emit({ type: "delta", text: content });
    return repo.addMessage(chat._id, { role: "assistant", content, outcome: "not_found", blocks: [{ text: content, cites: [] }], citations: [] });
  }

  const versionIds = dedupe(results.map((r) => r.chunk.versionId));
  const versions = new Map<string, VersionDoc>((await repo.versionsByIds(versionIds)).map((v) => [v._id.toHexString(), v]));

  const sources: SourceForModel[] = results.map((r) => {
    const v = versions.get(r.chunk.versionId.toHexString());
    const loc = locationLabel(r.chunk);
    const title = [v?.filename ?? "Document", v ? `version ${v.n}` : null, loc, r.chunk.heading].filter(Boolean).join(" · ");
    return { id: r.chunk._id.toHexString(), title, blocks: citationBlocks(r.chunk.kind, r.chunk.text) };
  });

  emit({ type: "status", status: "answering" });
  const prompt = standalone !== question ? `${question}\n\n(Standalone form of this question: ${standalone})` : question;
  const out = await llm.answer(prompt, sources, (d) => emit({ type: "delta", text: d }));

  if (out.refused) {
    const content = "I can't help with that request.";
    return repo.addMessage(chat._id, { role: "assistant", content, outcome: "error", blocks: [{ text: content, cites: [] }], citations: [] });
  }

  // Map model citations to numbered, deduplicated source references.
  const citations: Citation[] = [];
  const keyToN = new Map<string, number>();
  const blocks: AnswerBlock[] = out.blocks.map((b) => {
    const cites: number[] = [];
    for (const c of b.citations) {
      const r = results[c.sourceIndex];
      if (!r) continue;
      const key = `${r.chunk._id.toHexString()}:${c.startBlock}:${c.endBlock}`;
      let n = keyToN.get(key);
      if (!n) {
        const v = versions.get(r.chunk.versionId.toHexString());
        n = citations.length + 1;
        keyToN.set(key, n);
        citations.push({
          n,
          chunkId: r.chunk._id,
          documentId: r.chunk.documentId,
          versionId: r.chunk.versionId,
          versionN: v?.n ?? 1,
          filename: v?.filename ?? "Document",
          pageStart: r.chunk.pageStart,
          pageEnd: r.chunk.pageEnd,
          paginated: r.chunk.paginated,
          heading: r.chunk.heading,
          citedText: c.citedText,
        });
      }
      if (!cites.includes(n)) cites.push(n);
    }
    return { text: b.text, cites };
  });

  const fullText = blocks.map((b) => b.text).join("").trim();
  if (citations.length === 0) {
    const content = fullText.startsWith(NOT_FOUND)
      ? fullText
      : `${NOT_FOUND} A draft answer couldn't be tied to specific passages in your documents, so it was withheld.`;
    return repo.addMessage(chat._id, { role: "assistant", content, outcome: "not_found", blocks: [{ text: content, cites: [] }], citations: [] });
  }

  // "Not found, but the closest passage is …" — a refusal, even though it cites where it looked.
  // The citations are kept so the user can check the closest passages themselves.
  const outcome = fullText.startsWith(NOT_FOUND) ? "not_found" : "answered";
  return repo.addMessage(chat._id, { role: "assistant", content: fullText, outcome, blocks, citations });
}

function dedupe(ids: ObjectId[]): ObjectId[] {
  const m = new Map(ids.map((i) => [i.toHexString(), i]));
  return [...m.values()];
}
