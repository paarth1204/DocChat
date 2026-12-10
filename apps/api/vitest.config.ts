import { defineConfig } from "vitest/config";
import { tmpdir } from "node:os";
import path from "node:path";

const run = Date.now().toString(36);

export default defineConfig({
  test: {
    // Integration tests need Atlas Local: `docker compose up -d mongo`.
    env: {
      LLM_PROVIDER: "fake",
      EMBEDDING_PROVIDER: "fake",
      MONGODB_URI: process.env.MONGODB_URI ?? "mongodb://localhost:27017/?directConnection=true",
      MONGODB_DB: `docchat_test_${run}`,
      LOCAL_DATA_DIR: path.join(tmpdir(), `docchat-test-${run}`),
      MIN_VECTOR_SCORE: "0.55",
      ASK_PER_MINUTE: "10000",
    },
    testTimeout: 120_000,
    hookTimeout: 180_000,
    fileParallelism: false,
    globalSetup: ["./test/globalSetup.ts"],
  },
});
