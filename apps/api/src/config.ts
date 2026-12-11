import { z } from "zod";

const Env = z.object({
  NODE_ENV: z.string().default("development"),
  API_PORT: z.coerce.number().default(4000),
  WEB_ORIGIN: z.string().default("http://localhost:3000"),

  ANTHROPIC_API_KEY: z.string().optional(),
  ANSWER_MODEL: z.string().default("claude-opus-5-5"),
  LIGHT_MODEL: z.string().default("claude-haiku-5-5"),
  /** "fake" swaps every Claude call for a deterministic stub (tests only). */
  LLM_PROVIDER: z.enum(["anthropic", "fake"]).default("anthropic"),

  EMBEDDING_PROVIDER: z.enum(["voyage", "openai-compatible", "fake"]).default("voyage"),
  EMBEDDING_API_KEY: z.string().optional(),
  EMBEDDING_BASE_URL: z.string().optional(), // default depends on the provider
  EMBEDDING_MODEL_DEFAULT: z.string().default("voyage-4"),
  EMBEDDING_MODEL: z.string().optional(),

  MONGODB_URI: z.string().default("mongodb://localhost:27017/?directConnection=true"),
  MONGODB_DB: z.string().default("docchat"),

  INTERNAL_SECRET: z.string().default("dev-internal-secret-change-me"),
  BLOB_READ_WRITE_TOKEN: z.string().optional(),
  /** Set by connecting a Blob store on Vercel; the SDK authenticates with Vercel OIDC. */
  BLOB_STORE_ID: z.string().optional(),
  LOCAL_DATA_DIR: z.string().default(".data"),
  /** Public base URL of this API, used for self-invoking job steps on serverless. */
  SELF_URL: z.string().optional(),

  MAX_UPLOAD_MB: z.coerce.number().default(50),
  MAX_PAGES: z.coerce.number().default(600),
  /** Max pages per document sent to Claude vision (tables / scans). Cost guard. */
  VISION_PAGE_CAP: z.coerce.number().default(60),
  /** Retrieval: candidates per search arm, and how many chunks go to the model. */
  RETRIEVE_CANDIDATES: z.coerce.number().default(30),
  CONTEXT_CHUNKS: z.coerce.number().default(10),
  /**
   * Relevance gate for chunks found ONLY by vector search (Atlas score is (1+cos)/2).
   * Chunks with a keyword hit always pass. Calibrate per embedding model with the eval.
   */
  MIN_VECTOR_SCORE: z.coerce.number().default(0.6),
  /** Questions per user per minute. */
  ASK_PER_MINUTE: z.coerce.number().default(20),
});

export const config = Env.parse(process.env);
export const isProd = config.NODE_ENV === "production";
export const onVercel = !!process.env.VERCEL;
