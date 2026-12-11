import express, { type NextFunction, type Request, type Response } from "express";
import cookieParser from "cookie-parser";
import helmetImport, { type HelmetOptions } from "helmet";
import { timingSafeEqual } from "node:crypto";
import { ObjectId } from "mongodb";
import { config } from "./config.js";
import { ensureIndexes } from "./db/mongo.js";
import { getEmbedder } from "./ai/embeddings.js";
import { authRouter } from "./auth/routes.js";
import { documentsRouter } from "./routes/documents.js";
import { chatsRouter } from "./routes/chats.js";
import { projectsRouter } from "./routes/projects.js";
import { errorHandler, h, requireAppHeader } from "./lib/http.js";
import { kickJob } from "./ingest/runner.js";

// helmet's CommonJS types say `export { helmet as default }`. When a build resolves those
// (Vercel's does), the default import is the module object rather than the function.
const helmet = ((helmetImport as unknown as { default?: unknown }).default ?? helmetImport) as (
  options?: HelmetOptions,
) => express.RequestHandler;

export function createApp() {
  const app = express();
  app.disable("x-powered-by");
  app.set("trust proxy", 1);
  app.use(helmet({ contentSecurityPolicy: false, crossOriginResourcePolicy: { policy: "same-origin" } }));
  app.use(express.json({ limit: "1mb" }));
  app.use(cookieParser());

  app.get("/api/health", (_req, res) => {
    res.json({ ok: true });
  });

  // Indexes (including Atlas Search/Vector) are created lazily and idempotently.
  app.use("/api", (_req: Request, _res: Response, next: NextFunction) => {
    ensureIndexes(() => getEmbedder().dims()).then(() => next(), next);
  });
  app.use(requireAppHeader);

  app.use("/api/auth", authRouter);
  app.use("/api", documentsRouter);
  app.use("/api/chats", chatsRouter);
  app.use("/api/projects", projectsRouter);

  // Serverless continuation of a long ingestion job (see ingest/runner.ts).
  app.post(
    "/api/internal/jobs/:id/drive",
    h(async (req, res) => {
      const given = Buffer.from(String(req.get("x-internal-secret") ?? ""));
      const expected = Buffer.from(config.INTERNAL_SECRET);
      if (given.length !== expected.length || !timingSafeEqual(given, expected)) {
        res.status(404).end();
        return;
      }
      const id = String(req.params.id);
      if (ObjectId.isValid(id)) kickJob(new ObjectId(id));
      res.status(202).json({ ok: true });
    }),
  );

  app.use("/api", (_req, res) => {
    res.status(404).json({ error: "Not found" });
  });
  app.use(errorHandler);
  return app;
}

// Vercel's Express support picks up the default export.
const app = createApp();
export default app;
