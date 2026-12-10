import type { ObjectId } from "mongodb";
import { config } from "../config.js";
import type { UserRepo } from "../db/repo.js";
import type { ChunkDoc } from "../db/types.js";
import { getEmbedder } from "../ai/embeddings.js";

export interface Retrieved {
  chunk: ChunkDoc;
  rrf: number;
  vectorScore: number | null;
  textScore: number | null;
}

export interface RetrievalResult {
  reason: "ok" | "no_documents" | "no_match";
  results: Retrieved[];
}

const RRF_K = 60;

/**
 * Hybrid retrieval: dense vectors catch paraphrases, BM25 catches exact terms
 * (clause numbers, product codes, names, figures from tables) that embeddings blur.
 * Fused with Reciprocal Rank Fusion, then re-read authoritatively.
 */
export async function retrieve(repo: UserRepo, query: string, scope: ObjectId[] | null): Promise<RetrievalResult> {
  const versionIds = await repo.activeVersionIds(scope);
  if (versionIds.length === 0) return { reason: "no_documents", results: [] };

  const [queryVector] = await getEmbedder().embed([query], "query");
  const n = config.RETRIEVE_CANDIDATES;
  const [vec, txt] = await Promise.all([
    repo.vectorSearch(queryVector!, versionIds, n),
    repo.textSearch(query, versionIds, n).catch((err) => {
      // Text search is a booster; never fail the whole answer on it.
      console.error("[retrieve] text search failed:", (err as Error).message);
      return [];
    }),
  ]);

  const fused = new Map<string, { id: ObjectId; rrf: number; vectorScore: number | null; textScore: number | null }>();
  vec.forEach((r, rank) => {
    const k = r._id.toHexString();
    const e = fused.get(k) ?? { id: r._id, rrf: 0, vectorScore: null, textScore: null };
    e.rrf += 1 / (RRF_K + rank + 1);
    e.vectorScore = r.score;
    fused.set(k, e);
  });
  txt.forEach((r, rank) => {
    const k = r._id.toHexString();
    const e = fused.get(k) ?? { id: r._id, rrf: 0, vectorScore: null, textScore: null };
    e.rrf += 1 / (RRF_K + rank + 1);
    e.textScore = r.score;
    fused.set(k, e);
  });

  const ranked = [...fused.values()].sort((a, b) => b.rrf - a.rrf).slice(0, config.CONTEXT_CHUNKS + 4);

  // Search indexes are eventually consistent: only chunks that STILL exist for this
  // user in an active version survive this read. Stale hits (deleted docs, replaced
  // versions) are dropped here.
  const chunks = await repo.fetchChunks(ranked.map((r) => r.id), versionIds);
  const byId = new Map(chunks.map((c) => [c._id.toHexString(), c]));
  const results = ranked
    .map((r) => {
      const chunk = byId.get(r.id.toHexString());
      return chunk ? { chunk, rrf: r.rrf, vectorScore: r.vectorScore, textScore: r.textScore } : null;
    })
    .filter((r): r is Retrieved => r !== null)
    .filter((r) => r.textScore !== null || (r.vectorScore ?? 0) >= config.MIN_VECTOR_SCORE)
    .slice(0, config.CONTEXT_CHUNKS);

  return { reason: results.length ? "ok" : "no_match", results };
}
