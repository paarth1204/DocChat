import OpenAI from "openai";
import { createHash } from "node:crypto";
import { config } from "../config.js";

/**
 * Embeddings go through an OpenAI-compatible /v1/embeddings client. Default: xAI.
 * Swappable by env (EMBEDDING_BASE_URL / EMBEDDING_MODEL) without code changes.
 */
export interface Embedder {
  dims(): Promise<number>;
  embed(texts: string[]): Promise<number[][]>;
}

const BATCH = 64;

class OpenAICompatibleEmbedder implements Embedder {
  private client: OpenAI;
  private model: string;
  private cachedDims: number | null = null;

  constructor() {
    if (!config.EMBEDDING_API_KEY) throw new Error("EMBEDDING_API_KEY is not set (your xAI API key).");
    if (!config.EMBEDDING_MODEL) throw new Error("EMBEDDING_MODEL is not set (the xAI embedding model id).");
    this.client = new OpenAI({ apiKey: config.EMBEDDING_API_KEY, baseURL: config.EMBEDDING_BASE_URL, maxRetries: 4 });
    this.model = config.EMBEDDING_MODEL;
  }

  async dims() {
    if (this.cachedDims) return this.cachedDims;
    const [v] = await this.embed(["dimension probe"]);
    this.cachedDims = v!.length;
    return this.cachedDims;
  }

  async embed(texts: string[]) {
    const out: number[][] = [];
    for (let i = 0; i < texts.length; i += BATCH) {
      const batch = texts.slice(i, i + BATCH).map((t) => t.slice(0, 24_000) || " ");
      const r = await this.client.embeddings.create({ model: this.model, input: batch, encoding_format: "float" });
      const sorted = [...r.data].sort((a, b) => a.index - b.index);
      for (const d of sorted) out.push(d.embedding as number[]);
    }
    return out;
  }
}

/**
 * Deterministic hashed bag-of-words vectors. Only for tests / offline dev: lexical
 * overlap gives real-ish similarity so retrieval tests are meaningful.
 */
export class FakeEmbedder implements Embedder {
  static readonly DIMS = 256;
  async dims() {
    return FakeEmbedder.DIMS;
  }
  async embed(texts: string[]) {
    return texts.map((t) => {
      const v = new Array<number>(FakeEmbedder.DIMS).fill(0);
      for (const tok of t.toLowerCase().match(/[a-z0-9]{2,}/g) ?? []) {
        const hsh = createHash("md5").update(tok).digest();
        v[hsh.readUInt16LE(0) % FakeEmbedder.DIMS]! += 1;
      }
      const norm = Math.sqrt(v.reduce((s, x) => s + x * x, 0)) || 1;
      return v.map((x) => x / norm);
    });
  }
}

let embedder: Embedder | null = null;
export function getEmbedder(): Embedder {
  if (!embedder) embedder = config.EMBEDDING_PROVIDER === "fake" ? new FakeEmbedder() : new OpenAICompatibleEmbedder();
  return embedder;
}
