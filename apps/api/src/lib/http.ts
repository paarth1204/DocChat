import type { Request, Response, NextFunction, RequestHandler } from "express";
import { ZodError } from "zod";

export class HttpError extends Error {
  constructor(
    public status: number,
    message: string,
  ) {
    super(message);
  }
}

/** Express 5 forwards rejected promises, but this keeps handler types tidy. */
export const h =
  <R extends Request = Request>(fn: (req: R, res: Response) => Promise<unknown>): RequestHandler =>
  (req, res, next) => {
    fn(req as R, res).catch(next);
  };

export function errorHandler(err: unknown, _req: Request, res: Response, _next: NextFunction) {
  if (err instanceof ZodError) {
    res.status(400).json({ error: err.issues[0]?.message ?? "Invalid request" });
    return;
  }
  const status = (err as { status?: number }).status;
  if (status && status >= 400 && status < 500) {
    res.status(status).json({ error: (err as Error).message });
    return;
  }
  // Never log request bodies or document content — only the error itself.
  console.error("[api] unhandled error:", (err as Error)?.stack ?? err);
  res.status(500).json({ error: "Something went wrong on our side. Please try again." });
}

/**
 * CSRF guard: state-changing requests must carry a custom header. Browsers can't send
 * custom headers cross-site without a CORS preflight, and we never enable CORS.
 */
export function requireAppHeader(req: Request, res: Response, next: NextFunction) {
  if (["GET", "HEAD", "OPTIONS"].includes(req.method)) return next();
  if (req.path.startsWith("/api/internal/") || req.path === "/api/uploads/blob") return next();
  if (req.get("x-docchat") !== "1") {
    res.status(403).json({ error: "Missing app header" });
    return;
  }
  next();
}
