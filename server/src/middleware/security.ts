import type { RequestHandler } from "express";
import { rateLimit } from "express-rate-limit";
import { timingSafeEqual } from "node:crypto";
import type { AppContext } from "../context.js";
import { AppError, forbidden } from "../lib/errors.js";
import { CSRF_HEADER } from "./auth.js";

const SAFE_METHODS = new Set(["GET", "HEAD", "OPTIONS"]);

/**
 * Rejects state-changing requests that a browser sent from another site. Non-browser clients send no
 * Origin and are allowed through (they cannot carry a victim's cookies anyway).
 */
export function originCheck(ctx: AppContext): RequestHandler {
  const allowed = new Set(ctx.config.webOrigins);
  return (req, _res, next) => {
    if (SAFE_METHODS.has(req.method)) return next();
    if (req.get("sec-fetch-site") === "cross-site") return next(forbidden("Cross-site request blocked"));
    const origin = req.get("origin");
    if (origin && !allowed.has(origin)) return next(forbidden("Origin not allowed"));
    next();
  };
}

/**
 * Synchroniser-token CSRF protection: when a request is authenticated by the session cookie, every
 * unsafe method must echo the session's CSRF token in the X-CSRF-Token header.
 */
export const csrfCheck: RequestHandler = (req, _res, next) => {
  if (SAFE_METHODS.has(req.method) || !req.auth) return next();
  // Compare byte lengths: timingSafeEqual throws on a mismatch, and non-ASCII characters take several bytes.
  const sent = Buffer.from(req.get(CSRF_HEADER) ?? "");
  const expected = Buffer.from(req.auth.csrfToken);
  const ok = sent.length === expected.length && timingSafeEqual(sent, expected);
  next(ok ? undefined : new AppError(403, "CSRF_FAILED", "Missing or invalid CSRF token"));
};

/** Simple CORS for the configured web origin(s); credentials are required for cookie sessions. */
export function cors(ctx: AppContext): RequestHandler {
  const allowed = new Set(ctx.config.webOrigins);
  return (req, res, next) => {
    const origin = req.get("origin");
    if (origin && allowed.has(origin)) {
      res.setHeader("Access-Control-Allow-Origin", origin);
      res.setHeader("Access-Control-Allow-Credentials", "true");
      res.setHeader("Vary", "Origin");
      if (req.method === "OPTIONS") {
        res.setHeader("Access-Control-Allow-Methods", "GET,POST,PUT,PATCH,DELETE");
        res.setHeader("Access-Control-Allow-Headers", `Content-Type, ${CSRF_HEADER}, Idempotency-Key`);
        res.setHeader("Access-Control-Max-Age", "600");
        res.status(204).end();
        return;
      }
    }
    next();
  };
}

export function limiter(ctx: AppContext, opts: { windowMs: number; limit: number }): RequestHandler {
  if (!ctx.config.rateLimitEnabled) return (_req, _res, next) => next();
  return rateLimit({
    ...opts,
    standardHeaders: "draft-8",
    legacyHeaders: false,
    handler: (_req, _res, next) => next(new AppError(429, "RATE_LIMITED", "Too many requests, try again later")),
  });
}
