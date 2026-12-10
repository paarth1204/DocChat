import { Router } from "express";
import { z } from "zod";
import { MongoServerError, ObjectId } from "mongodb";
import { collections } from "../db/mongo.js";
import { h, HttpError } from "../lib/http.js";
import { clientIp, rateLimit } from "../lib/rateLimit.js";
import {
  createSession,
  destroySession,
  hashPassword,
  requireAuth,
  resolveUser,
  verifyDummy,
  verifyPassword,
  type AuthedRequest,
} from "./sessions.js";
import { deleteFilesQuietly } from "../storage/fileStore.js";

const Credentials = z.object({
  email: z
    .string()
    .trim()
    .toLowerCase()
    .pipe(z.email({ message: "Enter a valid email address." }))
    .refine((e) => e.length <= 254, "Email is too long."),
  password: z
    .string()
    .min(10, "Password must be at least 10 characters.")
    .max(200, "Password is too long."),
});

export const authRouter = Router();

authRouter.post(
  "/signup",
  rateLimit("signup", 10, 3600, (req) => clientIp(req)),
  h(async (req, res) => {
    const { email, password } = Credentials.parse(req.body);
    const c = await collections();
    try {
      const r = await c.users.insertOne({
        _id: new ObjectId(),
        email,
        passwordHash: await hashPassword(password),
        createdAt: new Date(),
      });
      await createSession(req, res, r.insertedId);
      res.status(201).json({ user: { id: r.insertedId.toHexString(), email } });
    } catch (err) {
      if (err instanceof MongoServerError && err.code === 11000) {
        throw new HttpError(409, "An account with this email already exists. Try signing in.");
      }
      throw err;
    }
  }),
);

authRouter.post(
  "/login",
  rateLimit("login-ip", 30, 900, (req) => clientIp(req)),
  rateLimit("login-email", 10, 900, (req) => String(req.body?.email ?? "").toLowerCase()),
  h(async (req, res) => {
    const body = z.object({ email: z.string().trim().toLowerCase(), password: z.string().max(200) }).parse(req.body);
    const c = await collections();
    const user = await c.users.findOne({ email: body.email });
    const ok = user ? await verifyPassword(body.password, user.passwordHash) : await verifyDummy(body.password);
    if (!user || !ok) throw new HttpError(401, "Email or password is incorrect.");
    await createSession(req, res, user._id);
    res.json({ user: { id: user._id.toHexString(), email: user.email } });
  }),
);

authRouter.post(
  "/logout",
  h(async (req, res) => {
    await destroySession(req, res);
    res.json({ ok: true });
  }),
);

authRouter.get(
  "/me",
  h(async (req, res) => {
    const user = await resolveUser(req);
    if (!user) {
      res.status(401).json({ error: "Not signed in" });
      return;
    }
    res.json({ user: { id: user.id.toHexString(), email: user.email } });
  }),
);

authRouter.delete(
  "/account",
  requireAuth,
  h<AuthedRequest>(async (req, res) => {
    const body = z.object({ password: z.string() }).parse(req.body);
    const c = await collections();
    const u = await c.users.findOne({ _id: req.user.id });
    if (!u || !(await verifyPassword(body.password, u.passwordHash))) {
      throw new HttpError(401, "Password is incorrect.");
    }
    const keys = await req.repo.deleteAccount();
    await deleteFilesQuietly(keys);
    await destroySession(req, res);
    res.json({ ok: true });
  }),
);
