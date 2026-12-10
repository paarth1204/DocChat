import type { Request, Response, NextFunction } from "express";
import { collections } from "../db/mongo.js";

/** Fixed-window counter stored in Mongo so it works across serverless instances. */
export async function hit(key: string, limit: number, windowSec: number): Promise<boolean> {
  const c = await collections();
  const window = Math.floor(Date.now() / 1000 / windowSec);
  const id = `${key}:${window}`;
  const r = await c.rateLimits.findOneAndUpdate(
    { _id: id },
    { $inc: { count: 1 }, $setOnInsert: { expiresAt: new Date((window + 1) * windowSec * 1000 + 60_000) } },
    { upsert: true, returnDocument: "after" },
  );
  return (r?.count ?? 1) <= limit;
}

export function clientIp(req: Request): string {
  const fwd = req.headers["x-forwarded-for"];
  const first = Array.isArray(fwd) ? fwd[0] : fwd?.split(",")[0];
  return (first ?? req.socket.remoteAddress ?? "unknown").trim();
}

export function rateLimit(name: string, limit: number, windowSec: number, keyFn: (req: Request) => string) {
  return async (req: Request, res: Response, next: NextFunction) => {
    try {
      if (await hit(`${name}:${keyFn(req)}`, limit, windowSec)) return next();
      res.status(429).json({ error: "Too many requests. Please wait a moment and try again." });
    } catch (err) {
      next(err);
    }
  };
}
