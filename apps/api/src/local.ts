import { config } from "./config.js";
import app from "./app.js";
import { ensureIndexes } from "./db/mongo.js";
import { getEmbedder } from "./ai/embeddings.js";
import { kickStaleJobs } from "./ingest/runner.js";

/** Long-running server for local / Docker. Jobs run in-process. */
async function main() {
  const missing = [
    !process.env.ANTHROPIC_API_KEY && config.LLM_PROVIDER !== "fake" ? "ANTHROPIC_API_KEY" : null,
    config.EMBEDDING_PROVIDER !== "fake" && !config.EMBEDDING_API_KEY ? "EMBEDDING_API_KEY" : null,
    config.EMBEDDING_PROVIDER === "openai-compatible" && !config.EMBEDDING_MODEL ? "EMBEDDING_MODEL" : null,
  ].filter(Boolean);
  if (missing.length) {
    console.error(`\n[api] Missing configuration: ${missing.join(", ")}. Copy .env.example to .env and fill it in.\n`);
    process.exit(1);
  }

  // Retry while the database container starts.
  for (let attempt = 1; ; attempt++) {
    try {
      await ensureIndexes(() => getEmbedder().dims());
      break;
    } catch (err) {
      if (attempt >= 30) throw err;
      console.log(`[api] waiting for database / indexes (${(err as Error).message})`);
      await new Promise((r) => setTimeout(r, 2000));
    }
  }

  app.listen(config.API_PORT, () => {
    console.log(`[api] listening on http://localhost:${config.API_PORT}`);
  });
  const resumed = await kickStaleJobs(null, 0);
  if (resumed) console.log(`[api] resumed ${resumed} unfinished ingestion job(s)`);
}

main().catch((err) => {
  console.error("[api] failed to start:", err);
  process.exit(1);
});
