import OpenAI from "openai";
import { createHash } from "node:crypto";
import { config } from "../config.js";

/**
 * Embeddings. Default: Voyage AI (Anthropic's recommended embeddings partner), which
 * embeds questions and passages differently: `kind` says which one we're sending.
 * Any OpenAI-compatible /v1/embeddings endpoint also works (EMBEDDING_PROVIDER=openai-compatible).
 */
export type EmbedKind = "document" | "query";
export interface Embedder {
  dims(): Promise<number>;
  embed(texts: string[], kind: EmbedKind): Promise<number[][]>;
}

const BATCH = 64; // chunks are ≤ ~2.2k chars, so 64 stays far below per-request token limits

/** The embeddings provider is rate-limiting us even after retries. */
export class EmbeddingBusyError extends Error {
  constructor() {
    super("Embeddings provider rate limit");
  }
}

function requireSetting(value: string | undefined, name: string, hint: string): string {
  if (!value) throw new Error(`${name} is not set (${hint}).`);
  return value;
}

class VoyageEmbedder implements Embedder {
  private readonly url: string;
  private readonly key: string;
  private readonly model: string;
  private cachedDims: number | null = null;

  constructor() {
    this.key = requireSetting(config.EMBEDDING_API_KEY, "EMBEDDING_API_KEY", "your Voyage AI API key");
    this.model = config.EMBEDDING_MODEL || config.EMBEDDING_MODEL_DEFAULT;
    this.url = "https://api.voyageai.com/v1/embeddings"; // EMBEDDING_BASE_URL is for openai-compatible only
  }

  async dims() {
    if (this.cachedDims) return this.cachedDims;
    const [v] = await this.embed(["dimension probe"], "document");
    this.cachedDims = v!.length;
    return this.cachedDims;
  }

  async embed(texts: string[], kind: EmbedKind) {
    const out: number[][] = [];
    for (let i = 0; i < texts.length; i += BATCH) {
      const batch = texts.slice(i, i + BATCH).map((t) => t.slice(0, 24_000) || " ");
      const data = await this.request({ model: this.model, input: batch, input_type: kind });
      for (const d of [...data].sort((a, b) => a.index - b.index)) out.push(d.embedding);
    }
    return out;
  }

  private async request(body: object): Promise<{ index: number; embedding: number[] }[]> {
    for (let attempt = 0; ; attempt++) {
      const r = await fetch(this.url, {
        method: "POST",
        headers: { Authorization: `Bearer ${this.key}`, "content-type": "application/json" },
        body: JSON.stringify(body),
      });
      if (r.ok) return ((await r.json()) as { data: { index: number; embedding: number[] }[] }).data;
      const retryable = r.status === 429 || r.status >= 500;
      if (r.status === 429 && attempt >= 6) throw new EmbeddingBusyError();
      if (!retryable || attempt >= 6) {
        // The response body describes the request (model, limits), never document text.
        const detail = (await r.text()).slice(0, 300);
        throw new Error(`Voyage embeddings request failed (${r.status}): ${detail}`);
      }
      // Low-tier Voyage accounts allow a few requests per minute, so back off for real:
      // 2s, 4s, 8s, 16s, 20s, 20s (or whatever Retry-After asks for).
      const wait = Number(r.headers.get("retry-after")) * 1000 || Math.min(20_000, 2000 * 2 ** attempt);
      await new Promise((res) => setTimeout(res, wait));
    }
  }
}

class OpenAICompatibleEmbedder implements Embedder {
  private client: OpenAI;
  private model: string;
  private cachedDims: number | null = null;

  constructor() {
    this.client = new OpenAI({
      apiKey: requireSetting(config.EMBEDDING_API_KEY, "EMBEDDING_API_KEY", "the embeddings provider's API key"),
      baseURL: requireSetting(config.EMBEDDING_BASE_URL, "EMBEDDING_BASE_URL", "e.g. https://api.openai.com/v1"),
      maxRetries: 4,
    });
    this.model = requireSetting(config.EMBEDDING_MODEL, "EMBEDDING_MODEL", "an embedding model id, e.g. text-embedding-3-small");
  }

  async dims() {
    if (this.cachedDims) return this.cachedDims;
    const [v] = await this.embed(["dimension probe"], "document");
    this.cachedDims = v!.length;
    return this.cachedDims;
  }

  async embed(texts: string[], _kind: EmbedKind) {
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
  async embed(texts: string[], _kind: EmbedKind) {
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
  if (!embedder) {
    embedder =
      config.EMBEDDING_PROVIDER === "fake"
        ? new FakeEmbedder()
        : config.EMBEDDING_PROVIDER === "openai-compatible"
          ? new OpenAICompatibleEmbedder()
          : new VoyageEmbedder();
  }
  return embedder;
}
