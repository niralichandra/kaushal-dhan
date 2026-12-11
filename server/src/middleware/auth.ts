import type { Request, RequestHandler, Response } from "express";
import type { AppContext } from "../context.js";
import { get, now, run, type Db } from "../db/index.js";
import { randomToken, sha256 } from "../lib/crypto.js";
import { forbidden, unauthorized } from "../lib/errors.js";

export const SESSION_COOKIE = "kd_session";
export const CSRF_COOKIE = "kd_csrf";
export const CSRF_HEADER = "x-csrf-token";

export interface AuthInfo {
  userId: string;
  role: "USER" | "ADMIN";
  emailVerified: boolean;
  sessionHash: string;
  csrfToken: string;
}

declare global {
  // eslint-disable-next-line @typescript-eslint/no-namespace
  namespace Express {
    interface Request {
      auth?: AuthInfo;
    }
  }
}

interface SessionRow {
  user_id: string;
  csrf_token: string;
  expires_at: string;
  role: "USER" | "ADMIN";
  status: string;
  email_verified_at: string | null;
}

/** Loads the session (if any) from the cookie. Never rejects; use `requireAuth` for that. */
export function loadSession(ctx: AppContext): RequestHandler {
  return (req, res, next) => {
    const token: unknown = req.cookies?.[SESSION_COOKIE];
    if (typeof token !== "string" || token.length < 20 || token.length > 100) return next();
    const hash = sha256(token);
    const row = get<SessionRow>(
      ctx.db,
      `SELECT s.user_id, s.csrf_token, s.expires_at, u.role, u.status, u.email_verified_at
         FROM sessions s JOIN users u ON u.id = s.user_id WHERE s.id_hash = ?`,
      [hash],
    );
    if (!row || row.expires_at <= now() || row.status !== "ACTIVE") {
      if (row) run(ctx.db, "DELETE FROM sessions WHERE id_hash = ?", [hash]);
      clearSessionCookies(ctx, res);
      return next();
    }
    req.auth = {
      userId: row.user_id,
      role: row.role,
      emailVerified: row.email_verified_at !== null,
      sessionHash: hash,
      csrfToken: row.csrf_token,
    };
    next();
  };
}

export function createSession(ctx: AppContext, res: Response, userId: string): { csrfToken: string } {
  const token = randomToken();
  const csrfToken = randomToken();
  const created = new Date();
  const expires = new Date(created.getTime() + ctx.config.sessionTtlMs);
  run(ctx.db, "INSERT INTO sessions (id_hash, user_id, csrf_token, created_at, expires_at) VALUES (?, ?, ?, ?, ?)", [
    sha256(token), userId, csrfToken, created.toISOString(), expires.toISOString(),
  ]);
  // Housekeeping: drop this user's expired sessions.
  run(ctx.db, "DELETE FROM sessions WHERE user_id = ? AND expires_at <= ?", [userId, now()]);

  const base = { secure: ctx.config.cookieSecure, sameSite: "lax" as const, path: "/", expires };
  res.cookie(SESSION_COOKIE, token, { ...base, httpOnly: true });
  res.cookie(CSRF_COOKIE, csrfToken, { ...base, httpOnly: false }); // readable by the SPA
  return { csrfToken };
}

export function destroySession(ctx: AppContext, req: Request, res: Response): void {
  if (req.auth) run(ctx.db, "DELETE FROM sessions WHERE id_hash = ?", [req.auth.sessionHash]);
  clearSessionCookies(ctx, res);
}

export function destroyAllSessions(db: Db, userId: string): void {
  run(db, "DELETE FROM sessions WHERE user_id = ?", [userId]);
}

function clearSessionCookies(ctx: AppContext, res: Response) {
  const opts = { secure: ctx.config.cookieSecure, sameSite: "lax" as const, path: "/" };
  res.clearCookie(SESSION_COOKIE, { ...opts, httpOnly: true });
  res.clearCookie(CSRF_COOKIE, opts);
}

export const requireAuth: RequestHandler = (req, _res, next) => {
  next(req.auth ? undefined : unauthorized());
};

export const requireVerified: RequestHandler = (req, _res, next) => {
  if (!req.auth) return next(unauthorized());
  next(req.auth.emailVerified ? undefined : forbidden("Verify your email address first"));
};

export const requireAdmin: RequestHandler = (req, _res, next) => {
  if (!req.auth) return next(unauthorized());
  next(req.auth.role === "ADMIN" ? undefined : forbidden());
};

/** Narrowing helper for handlers that run after `requireAuth`. */
export function authOf(req: Request): AuthInfo {
  if (!req.auth) throw unauthorized();
  return req.auth;
}
