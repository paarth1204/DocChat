import { createHash, randomBytes } from "node:crypto";
import bcrypt from "bcryptjs";
import type { Request, Response, NextFunction } from "express";
import { ObjectId } from "mongodb";
import { collections } from "../db/mongo.js";
import { forUser, type UserRepo } from "../db/repo.js";

export const SESSION_COOKIE = "dc_session";
const SESSION_DAYS = 30;

export const hashPassword = (pw: string) => bcrypt.hash(pw, 12);
export const verifyPassword = (pw: string, hash: string) => bcrypt.compare(pw, hash);

// A real hash so login timing doesn't reveal whether an email exists.
const DUMMY_HASH = bcrypt.hashSync("dummy-password-for-timing", 12);
export const verifyDummy = (pw: string) => bcrypt.compare(pw, DUMMY_HASH);

const sha256 = (s: string) => createHash("sha256").update(s).digest("hex");

export async function createSession(req: Request, res: Response, userId: ObjectId) {
  const token = randomBytes(32).toString("base64url");
  const c = await collections();
  const expiresAt = new Date(Date.now() + SESSION_DAYS * 86400_000);
  await c.sessions.insertOne({ _id: sha256(token), userId, createdAt: new Date(), expiresAt });
  res.cookie(SESSION_COOKIE, token, {
    httpOnly: true,
    secure: req.secure,
    sameSite: "lax",
    path: "/",
    expires: expiresAt,
  });
}

export async function destroySession(req: Request, res: Response) {
  const token = req.cookies?.[SESSION_COOKIE] as string | undefined;
  if (token) {
    const c = await collections();
    await c.sessions.deleteOne({ _id: sha256(token) });
  }
  res.clearCookie(SESSION_COOKIE, { path: "/" });
}

export interface AuthedRequest extends Request {
  user: { id: ObjectId; email: string };
  repo: UserRepo;
}

async function resolveUser(req: Request) {
  const token = req.cookies?.[SESSION_COOKIE] as string | undefined;
  if (!token) return null;
  const c = await collections();
  const s = await c.sessions.findOne({ _id: sha256(token), expiresAt: { $gt: new Date() } });
  if (!s) return null;
  const u = await c.users.findOne({ _id: s.userId }, { projection: { email: 1 } });
  if (!u) return null;
  return { id: u._id, email: u.email };
}

/** Attaches req.user and the user-scoped repository, or responds 401. */
export async function requireAuth(req: Request, res: Response, next: NextFunction) {
  try {
    const user = await resolveUser(req);
    if (!user) {
      res.status(401).json({ error: "Please sign in." });
      return;
    }
    const r = req as AuthedRequest;
    r.user = user;
    r.repo = forUser(user.id);
    next();
  } catch (err) {
    next(err);
  }
}

export { resolveUser };
