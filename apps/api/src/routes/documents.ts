import { Router, type Request } from "express";
import multer from "multer";
import { z } from "zod";
import { issueSignedToken } from "@vercel/blob";
import { handleUploadPresigned, type HandleUploadPresignedBody } from "@vercel/blob/client";
import { config } from "../config.js";
import { requireAuth, resolveUser, type AuthedRequest } from "../auth/sessions.js";
import { toId, type UserRepo } from "../db/repo.js";
import { h, HttpError } from "../lib/http.js";
import { rateLimit } from "../lib/rateLimit.js";
import { deleteFilesQuietly, fileStore, keyBelongsTo, newFileKey, userPrefix } from "../storage/fileStore.js";
import { kindFor } from "../ingest/pipeline.js";
import { kickJob, kickStaleJobs } from "../ingest/runner.js";
import * as S from "./serialize.js";

export const documentsRouter = Router();

const ACCEPT = [".pdf", ".docx", ".txt", ".md"];
const uploadLimit = rateLimit("upload", 60, 3600, (req) => (req as AuthedRequest).user.id.toHexString());

documentsRouter.get(
  "/config",
  h(async (_req, res) => {
    res.json({ uploadMode: fileStore().mode, maxUploadMb: config.MAX_UPLOAD_MB, accept: ACCEPT, maxPages: config.MAX_PAGES });
  }),
);

documentsRouter.get(
  "/documents",
  requireAuth,
  h<AuthedRequest>(async (req, res) => {
    // Self-healing: anything stuck (lost serverless hand-off, restart) gets re-kicked.
    await kickStaleJobs(req.user.id);
    const projectId = toId(z.string().min(1).parse(req.query.projectId ?? ""));
    await req.repo.getProject(projectId);
    const list = await req.repo.listDocuments(projectId);
    res.json({ documents: list.map((d) => S.document(d.doc, d.current, d.pending)) });
  }),
);

documentsRouter.get(
  "/documents/:id",
  requireAuth,
  h<AuthedRequest>(async (req, res) => {
    const { doc, versions } = await req.repo.getDocument(toId(String(req.params.id)));
    const current = versions.find((v) => doc.currentVersionId && v._id.equals(doc.currentVersionId)) ?? null;
    res.json({
      document: S.document(doc, current, versions.find((v) => v !== current && v.status !== "ready" && v.status !== "superseded") ?? null),
      versions: versions.map(S.version),
    });
  }),
);

/**
 * Checks, before any file is written, that the upload has a valid target: a project of this
 * user for a new document, or a document of this user for a new version.
 */
async function checkTarget(repo: UserRepo, t: { projectId?: string; documentId?: string }) {
  if (t.documentId) await repo.getDocument(toId(t.documentId));
  else if (t.projectId) await repo.getProject(toId(t.projectId));
  else throw new HttpError(400, "Choose a project to upload to.");
}

async function register(
  repo: UserRepo,
  f: { fileKey: string; filename: string; mime: string; size: number; documentId?: string; projectId?: string },
) {
  const kind = kindFor(f.mime, f.filename);
  if (!kind) throw new HttpError(415, "Unsupported file type. Upload PDF, DOCX, TXT or Markdown.");
  if (f.size > config.MAX_UPLOAD_MB * 1024 * 1024) throw new HttpError(413, `Files can be up to ${config.MAX_UPLOAD_MB} MB.`);
  if (f.size === 0) throw new HttpError(400, "This file is empty.");
  const mime =
    kind === "pdf"
      ? "application/pdf"
      : kind === "docx"
        ? "application/vnd.openxmlformats-officedocument.wordprocessingml.document"
        : "text/plain";
  const file = { fileKey: f.fileKey, filename: f.filename.slice(0, 200), mime, size: f.size };
  const r = f.documentId
    ? await repo.addVersion(toId(f.documentId), file)
    : await repo.createDocument(toId(f.projectId!), titleFrom(f.filename), file);
  await repo.touchProject(r.doc.projectId);
  kickJob(r.job._id);
  return { documentId: r.doc._id.toHexString(), versionId: r.version._id.toHexString(), versionN: r.version.n };
}

function titleFrom(filename: string) {
  return filename.replace(/\.(pdf|docx|txt|md|markdown)$/i, "").replace(/[_]+/g, " ").trim().slice(0, 200) || "Untitled";
}

// --- Local mode: multipart straight to the API (files land on local disk).
const memoryUpload = multer({ storage: multer.memoryStorage(), limits: { fileSize: config.MAX_UPLOAD_MB * 1024 * 1024, files: 1 } });

documentsRouter.post(
  "/uploads/direct",
  requireAuth,
  uploadLimit,
  memoryUpload.single("file"),
  h<AuthedRequest>(async (req, res) => {
    if (fileStore().mode !== "local") throw new HttpError(400, "Direct upload is disabled; use blob upload.");
    const f = (req as Request & { file?: Express.Multer.File }).file;
    if (!f) throw new HttpError(400, "No file received.");
    const filename = Buffer.from(f.originalname, "latin1").toString("utf8");
    const field = (k: string) => (typeof req.body?.[k] === "string" && req.body[k] ? (req.body[k] as string) : undefined);
    const documentId = field("documentId");
    const projectId = field("projectId");
    if (!kindFor(f.mimetype, filename)) throw new HttpError(415, "Unsupported file type. Upload PDF, DOCX, TXT or Markdown.");
    await checkTarget(req.repo, { projectId, documentId }); // ownership check before writing anything
    const key = newFileKey(req.user.id.toHexString(), filename);
    await fileStore().put(key, f.buffer, f.mimetype);
    try {
      res.status(201).json(await register(req.repo, { fileKey: key, filename, mime: f.mimetype, size: f.size, documentId, projectId }));
    } catch (err) {
      await deleteFilesQuietly([key]);
      throw err;
    }
  }),
);

// --- Blob mode: the browser uploads directly to private Vercel Blob storage (no 4.5 MB
// function body limit). This route only hands out a presigned URL that can write one file,
// at a path under the signed-in user's prefix, for 15 minutes. The signing token comes from
// the store over Vercel OIDC (BLOB_STORE_ID), or from BLOB_READ_WRITE_TOKEN on older stores.
const BLOB_UPLOAD_LIMITS = {
  allowedContentTypes: [
    "application/pdf",
    "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
    "text/plain",
    "text/markdown",
  ],
  maximumSizeInBytes: config.MAX_UPLOAD_MB * 1024 * 1024,
};

documentsRouter.post(
  "/uploads/blob",
  h(async (req, res) => {
    const body = req.body as HandleUploadPresignedBody;
    const user = body.type === "blob.generate-presigned-url" ? await resolveUser(req) : null;
    const json = await handleUploadPresigned({
      body,
      request: req as unknown as globalThis.Request,
      getSignedToken: async (pathname) => {
        if (!user) throw new HttpError(401, "Please sign in.");
        if (!keyBelongsTo(pathname, user.id.toHexString())) throw new HttpError(403, "Invalid upload path.");
        const validUntil = Date.now() + 15 * 60 * 1000;
        const token = await issueSignedToken({ pathname, operations: ["put"], validUntil, ...BLOB_UPLOAD_LIMITS });
        return {
          token,
          urlOptions: { validUntil, ...BLOB_UPLOAD_LIMITS, addRandomSuffix: false, allowOverwrite: false },
        };
      },
    });
    res.json(json);
  }),
);

documentsRouter.get(
  "/uploads/prefix",
  requireAuth,
  h<AuthedRequest>(async (req, res) => {
    res.json({ prefix: userPrefix(req.user.id.toHexString()) });
  }),
);

documentsRouter.post(
  "/documents",
  requireAuth,
  uploadLimit,
  h<AuthedRequest>(async (req, res) => {
    const body = z
      .object({
        fileKey: z.string().min(1),
        filename: z.string().min(1).max(300),
        documentId: z.string().optional(),
        projectId: z.string().optional(),
      })
      .parse(req.body);
    if (!keyBelongsTo(body.fileKey, req.user.id.toHexString())) throw new HttpError(403, "Invalid file.");
    const st = await fileStore().stat(body.fileKey);
    if (!st) throw new HttpError(400, "Upload not found. Please try again.");
    await checkTarget(req.repo, body);
    res.status(201).json(await register(req.repo, { ...body, mime: st.mime, size: st.size }));
  }),
);

documentsRouter.patch(
  "/documents/:id",
  requireAuth,
  h<AuthedRequest>(async (req, res) => {
    const { title } = z.object({ title: z.string().trim().min(1).max(200) }).parse(req.body);
    await req.repo.renameDocument(toId(String(req.params.id)), title);
    res.json({ ok: true });
  }),
);

/** Moves a file to another project. Responds with the project it came from (for undo). */
documentsRouter.post(
  "/documents/:id/move",
  requireAuth,
  h<AuthedRequest>(async (req, res) => {
    const { projectId } = z.object({ projectId: z.string().min(1, "Choose a project.") }).parse(req.body ?? {});
    const { from } = await req.repo.moveDocument(toId(String(req.params.id)), toId(projectId));
    res.json({ ok: true, fromProjectId: from.toHexString() });
  }),
);

documentsRouter.delete(
  "/documents/:id",
  requireAuth,
  h<AuthedRequest>(async (req, res) => {
    const keys = await req.repo.deleteDocument(toId(String(req.params.id)));
    await deleteFilesQuietly(keys);
    res.json({ ok: true });
  }),
);

/** The passage behind a citation, plus where it sits. 404 once deleted/replaced. */
documentsRouter.get(
  "/chunks/:id",
  requireAuth,
  h<AuthedRequest>(async (req, res) => {
    const ch = await req.repo.getChunk(toId(String(req.params.id)));
    const v = await req.repo.getVersion(ch.versionId);
    res.json({
      chunk: {
        id: ch._id.toHexString(),
        documentId: ch.documentId.toHexString(),
        versionId: ch.versionId.toHexString(),
        versionN: v.n,
        filename: v.filename,
        mime: v.mime,
        kind: ch.kind,
        heading: ch.heading,
        pageStart: ch.pageStart,
        pageEnd: ch.pageEnd,
        paginated: ch.paginated,
        text: ch.text,
        superseded: v.status === "superseded",
      },
    });
  }),
);

/** Original file, for "open at page". Only the owner, only while the version exists. */
documentsRouter.get(
  "/versions/:id/file",
  requireAuth,
  h<AuthedRequest>(async (req, res) => {
    const v = await req.repo.getVersion(toId(String(req.params.id)));
    if (!v.fileKey || !keyBelongsTo(v.fileKey, req.user.id.toHexString())) throw new HttpError(404, "File not available.");
    const bytes = await fileStore().get(v.fileKey);
    res.setHeader("Content-Type", v.mime);
    res.setHeader("Content-Disposition", `inline; filename*=UTF-8''${encodeURIComponent(v.filename)}`);
    res.setHeader("Cache-Control", "private, no-store");
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.send(bytes);
  }),
);
