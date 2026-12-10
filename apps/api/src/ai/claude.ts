import Anthropic from "@anthropic-ai/sdk";
import { zodOutputFormat } from "@anthropic-ai/sdk/helpers/zod";
import { z } from "zod";
import { config } from "../config.js";
import { ANSWER_SYSTEM, NOT_FOUND, REWRITE_SYSTEM, SUMMARY_SYSTEM, TITLE_SYSTEM, TRANSCRIBE_PROMPT } from "./prompts.js";

export interface SourceForModel {
  /** Our chunk id; echoed back as the search result `source`. */
  id: string;
  title: string;
  /** The minimal citable units. Claude cites whole blocks, so keep them sentence/row sized. */
  blocks: string[];
}

export interface ModelCitation {
  sourceIndex: number;
  startBlock: number;
  endBlock: number;
  citedText: string;
}

export interface ModelAnswer {
  blocks: { text: string; citations: ModelCitation[] }[];
  refused: boolean;
}

export interface Llm {
  transcribePage(pdfPage: Buffer): Promise<string>;
  summarize(excerpt: string, filename: string): Promise<{ summary: string; topics: string[]; suggestedQuestions: string[] }>;
  rewriteQuery(history: { role: "user" | "assistant"; text: string }[], question: string): Promise<string>;
  /** A 2–6 word chat title from the first question (the user's own words, no document text). */
  chatTitle(question: string): Promise<string>;
  answer(question: string, sources: SourceForModel[], onText: (delta: string) => void): Promise<ModelAnswer>;
}

/** Trims a model-written title; falls back to the question when it's empty or runs long. */
function cleanTitle(raw: string, question: string): string {
  const t = raw.trim().split("\n")[0]!.replace(/^["'“”‘’]+|["'“”‘’.?!:]+$/g, "").trim();
  return t && t.length <= 60 ? t : question.slice(0, 60);
}

/** Server-side refusal fallbacks are only offered on these model families. */
const supportsFallbacks = (model: string) => /opus|sonnet|fable/.test(model);

class ClaudeLlm implements Llm {
  private client: Anthropic;
  constructor() {
    if (!config.ANTHROPIC_API_KEY) throw new Error("ANTHROPIC_API_KEY is not set.");
    this.client = new Anthropic({ apiKey: config.ANTHROPIC_API_KEY });
  }

  private fallbackParams(model: string) {
    return supportsFallbacks(model)
      ? { betas: ["server-side-fallback-2026-07-01" as const], fallbacks: "default" as const }
      : {};
  }

  async transcribePage(pdfPage: Buffer): Promise<string> {
    const model = config.ANSWER_MODEL;
    const msg = await this.client.beta.messages.create({
      model,
      max_tokens: 16000,
      output_config: { effort: "low" },
      ...this.fallbackParams(model),
      messages: [
        {
          role: "user",
          content: [
            { type: "document", source: { type: "base64", media_type: "application/pdf", data: pdfPage.toString("base64") } },
            { type: "text", text: TRANSCRIBE_PROMPT },
          ],
        },
      ],
    });
    if (msg.stop_reason === "refusal") throw new Error("Page transcription was declined");
    return msg.content
      .filter((b) => b.type === "text")
      .map((b) => b.text)
      .join("")
      .replace(/^```(?:markdown|md)?\s*\n([\s\S]*?)\n```\s*$/i, "$1")
      .trim();
  }

  async summarize(excerpt: string, filename: string) {
    const Schema = z.object({
      summary: z.string().describe("2-4 sentences: what this document is, who it is from/for, and its purpose."),
      topics: z.array(z.string()).describe("3-8 key topics or sections, a few words each."),
      suggestedQuestions: z
        .array(z.string())
        .describe("5 specific questions this document can answer, phrased the way its owner would ask them."),
    });
    const r = await this.client.messages.parse({
      model: config.LIGHT_MODEL,
      max_tokens: 4000,
      system: SUMMARY_SYSTEM,
      output_config: { format: zodOutputFormat(Schema), effort: "low" },
      messages: [
        {
          role: "user",
          content: `<document filename="${filename.replace(/"/g, "'")}">\n${excerpt}\n</document>\n\nDescribe this document.`,
        },
      ],
    });
    const p = r.parsed_output;
    if (!p) throw new Error("Summary could not be parsed");
    return { summary: p.summary, topics: p.topics.slice(0, 8), suggestedQuestions: p.suggestedQuestions.slice(0, 5) };
  }

  async chatTitle(question: string) {
    const r = await this.client.messages.create({
      model: config.LIGHT_MODEL,
      max_tokens: 200,
      system: TITLE_SYSTEM,
      output_config: { effort: "low" },
      messages: [{ role: "user", content: question.slice(0, 1000) }],
    });
    return cleanTitle(
      r.content
        .filter((b) => b.type === "text")
        .map((b) => b.text)
        .join(""),
      question,
    );
  }

  async rewriteQuery(history: { role: "user" | "assistant"; text: string }[], question: string) {
    if (history.length === 0) return question;
    const convo = history.map((m) => `${m.role === "user" ? "User" : "Assistant"}: ${m.text.slice(0, 600)}`).join("\n");
    const r = await this.client.messages.create({
      model: config.LIGHT_MODEL,
      max_tokens: 400,
      system: REWRITE_SYSTEM,
      output_config: { effort: "low" },
      messages: [{ role: "user", content: `<conversation>\n${convo}\n</conversation>\n\nLatest message: ${question}` }],
    });
    const text = r.content
      .filter((b) => b.type === "text")
      .map((b) => b.text)
      .join("")
      .trim();
    return text && text.length < 1000 ? text : question;
  }

  async answer(question: string, sources: SourceForModel[], onText: (delta: string) => void): Promise<ModelAnswer> {
    const model = config.ANSWER_MODEL;
    const stream = this.client.beta.messages.stream({
      model,
      max_tokens: 8000,
      system: ANSWER_SYSTEM,
      output_config: { effort: "medium" },
      ...this.fallbackParams(model),
      messages: [
        {
          role: "user",
          content: [
            ...sources.map((s) => ({
              type: "search_result" as const,
              source: s.id,
              title: s.title,
              content: s.blocks.map((b) => ({ type: "text" as const, text: b })),
              citations: { enabled: true },
            })),
            { type: "text" as const, text: `Question: ${question}` },
          ],
        },
      ],
    });
    stream.on("text", (delta) => onText(delta));
    const final = await stream.finalMessage();
    if (final.stop_reason === "refusal") return { blocks: [], refused: true };
    const blocks: ModelAnswer["blocks"] = [];
    for (const b of final.content) {
      if (b.type !== "text") continue;
      const citations: ModelCitation[] = [];
      for (const c of b.citations ?? []) {
        if (c.type !== "search_result_location") continue;
        citations.push({
          sourceIndex: c.search_result_index,
          startBlock: c.start_block_index,
          endBlock: c.end_block_index,
          citedText: c.cited_text,
        });
      }
      blocks.push({ text: b.text, citations });
    }
    return { blocks, refused: false };
  }
}

/** Deterministic stand-in used by the test suite: cites the first block of the best source. */
export class FakeLlm implements Llm {
  async transcribePage(): Promise<string> {
    return "";
  }
  async summarize(excerpt: string) {
    const first = excerpt.replace(/\s+/g, " ").trim().slice(0, 200);
    return { summary: first, topics: ["general"], suggestedQuestions: ["What is this document about?"] };
  }
  async rewriteQuery(_h: unknown, q: string) {
    return q;
  }
  async chatTitle(question: string) {
    return cleanTitle(question.split(/\s+/).slice(0, 6).join(" "), question);
  }
  async answer(question: string, sources: SourceForModel[], onText: (d: string) => void): Promise<ModelAnswer> {
    const qTokens = new Set(question.toLowerCase().match(/[a-z0-9]{4,}/g) ?? []);
    for (let si = 0; si < sources.length; si++) {
      const s = sources[si]!;
      const bi = s.blocks.findIndex((b) => (b.toLowerCase().match(/[a-z0-9]{4,}/g) ?? []).some((t) => qTokens.has(t)));
      if (bi >= 0) {
        const text = `According to your documents: ${s.blocks[bi]}`;
        onText(text);
        return {
          refused: false,
          blocks: [{ text, citations: [{ sourceIndex: si, startBlock: bi, endBlock: bi + 1, citedText: s.blocks[bi]! }] }],
        };
      }
    }
    onText(NOT_FOUND);
    return { refused: false, blocks: [{ text: NOT_FOUND, citations: [] }] };
  }
}

let llm: Llm | null = null;
export function getLlm(): Llm {
  if (!llm) llm = config.LLM_PROVIDER === "fake" ? new FakeLlm() : new ClaudeLlm();
  return llm;
}
