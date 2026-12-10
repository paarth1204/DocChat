/**
 * Job driver. System-level code: claims jobs by id across users (the job carries its
 * userId) and then does all content work through `forUser(job.userId)`.
 */
import type { ObjectId } from "mongodb";
import { waitUntil } from "@vercel/functions";
import { collections } from "../db/mongo.js";
import { forUser } from "../db/repo.js";
import { config, onVercel } from "../config.js";
import { executeStep, IngestError } from "./pipeline.js";

const LOCK_MS = 150_000;
const MAX_ATTEMPTS = 3;

type StepOutcome = "continue" | "done" | "busy";

export async function runJobStep(jobId: ObjectId): Promise<StepOutcome> {
  const c = await collections();
  const now = new Date();
  const job = await c.jobs.findOneAndUpdate(
    { _id: jobId, stage: { $nin: ["done", "failed"] }, lockedUntil: { $lt: now } },
    { $set: { lockedUntil: new Date(now.getTime() + LOCK_MS), updatedAt: now } },
    { returnDocument: "after" },
  );
  if (!job) {
    const exists = await c.jobs.findOne({ _id: jobId }, { projection: { stage: 1 } });
    return !exists || exists.stage === "done" || exists.stage === "failed" ? "done" : "busy";
  }

  const repo = forUser(job.userId);
  const version = await repo.findVersion(job.versionId);
  if (!version) {
    // Document deleted while processing.
    await c.jobs.deleteOne({ _id: job._id });
    return "done";
  }

  try {
    const next = await executeStep(job, version, repo);
    await c.jobs.updateOne(
      { _id: job._id },
      { $set: { stage: next.stage, cursor: next.cursor, attempts: 0, lockedUntil: new Date(0), updatedAt: new Date(), error: null } },
    );
    return next.stage === "done" ? "done" : "continue";
  } catch (err) {
    const userFacing = err instanceof IngestError;
    const attempts = job.attempts + 1;
    const giveUp = userFacing || attempts >= MAX_ATTEMPTS;
    console.error(`[ingest] job ${job._id.toHexString()} stage=${job.stage} attempt=${attempts}:`, (err as Error).message);
    if (giveUp) {
      const message = userFacing ? (err as Error).message : "We couldn't process this file. Please try uploading it again.";
      await c.jobs.updateOne({ _id: job._id }, { $set: { stage: "failed", error: message, lockedUntil: new Date(0), updatedAt: new Date() } });
      await repo.updateVersion(version._id, { status: "failed", error: message });
      return "done";
    }
    // Back off before retrying a transient failure (rate limits, network).
    await c.jobs.updateOne(
      { _id: job._id },
      { $set: { attempts, lockedUntil: new Date(Date.now() + 5_000 * attempts), updatedAt: new Date() } },
    );
    return "busy";
  }
}

/** Runs steps until the job finishes or the time budget is spent. */
export async function driveJob(jobId: ObjectId, budgetMs: number): Promise<boolean> {
  const deadline = Date.now() + budgetMs;
  let busyStreak = 0;
  while (Date.now() < deadline) {
    const r = await runJobStep(jobId);
    if (r === "done") return true;
    if (r === "busy") {
      // Another worker holds it, or we're backing off.
      if (++busyStreak > 12) return false;
      await new Promise((res) => setTimeout(res, 2_500));
    } else busyStreak = 0;
  }
  return false;
}

function selfUrl(): string | null {
  if (config.SELF_URL) return config.SELF_URL.replace(/\/$/, "");
  const host =
    process.env.VERCEL_ENV === "production" ? process.env.VERCEL_PROJECT_PRODUCTION_URL : process.env.VERCEL_URL;
  return host ? `https://${host}` : null;
}

/** Start (or continue) processing in the background. */
export function kickJob(jobId: ObjectId) {
  if (!onVercel) {
    void driveJob(jobId, Number.POSITIVE_INFINITY).catch((e) => console.error("[ingest] drive failed:", e));
    return;
  }
  // Serverless: work inside this invocation's remaining lifetime, then hand off to a
  // fresh invocation. If the hand-off is lost, status polling re-kicks stale jobs.
  waitUntil(
    driveJob(jobId, 240_000)
      .then(async (finished) => {
        const base = selfUrl();
        if (!finished && base) {
          await fetch(`${base}/api/internal/jobs/${jobId.toHexString()}/drive`, {
            method: "POST",
            headers: { "x-internal-secret": config.INTERNAL_SECRET },
          }).catch(() => undefined);
        }
      })
      .catch((e) => console.error("[ingest] drive failed:", e)),
  );
}

/** Re-kick a user's jobs that are unlocked but haven't moved recently (lost hand-off, crash). */
export async function kickStaleJobs(userId: ObjectId | null, idleMs = 20_000) {
  const c = await collections();
  const filter = {
    ...(userId ? { userId } : {}),
    stage: { $nin: ["done", "failed"] as ("done" | "failed")[] },
    lockedUntil: { $lt: new Date() },
    updatedAt: { $lt: new Date(Date.now() - idleMs) },
  };
  const stale = await c.jobs.find(filter, { projection: { _id: 1 } }).limit(20).toArray();
  for (const j of stale) kickJob(j._id);
  return stale.length;
}
