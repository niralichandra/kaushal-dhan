import { Router } from "express";
import { getAddress, isAddress, verifyMessage } from "ethers";
import { z } from "zod";
import type { AppContext } from "../../context.js";
import { get, isUniqueViolation, newId, now, run, tx, type Db } from "../../db/index.js";
import { getDummyHash, hashPassword, randomToken, sha256, verifyPassword } from "../../lib/crypto.js";
import { AppError, conflict, forbidden, unauthorized } from "../../lib/errors.js";
import * as v from "../../lib/validate.js";
import { authOf, createSession, destroyAllSessions, destroySession, requireAuth } from "../../middleware/auth.js";
import { limiter } from "../../middleware/security.js";
import { createUserAccount, issueStarterGrant } from "../ledger/service.js";

const VERIFY_TTL_MS = 48 * 3_600_000;
const RESET_TTL_MS = 3_600_000;
const CHALLENGE_TTL_MS = 5 * 60_000;

export interface MeView {
  id: string;
  email: string;
  emailVerified: boolean;
  role: "USER" | "ADMIN";
  displayName: string;
  walletAddress: string | null;
}

export function getMe(db: Db, userId: string): MeView {
  const row = get<{ id: string; email: string; email_verified_at: string | null; role: "USER" | "ADMIN"; display_name: string; address: string | null }>(
    db,
    `SELECT u.id, u.email, u.email_verified_at, u.role, p.display_name, w.address
       FROM users u JOIN profiles p ON p.user_id = u.id LEFT JOIN wallets w ON w.user_id = u.id WHERE u.id = ?`,
    [userId],
  );
  if (!row) throw unauthorized();
  return {
    id: row.id, email: row.email, emailVerified: row.email_verified_at !== null, role: row.role,
    displayName: row.display_name, walletAddress: row.address,
  };
}

/** Creates a user with profile and ledger account. Exported for the seed script. */
export async function createUser(db: Db, input: { email: string; password: string; displayName: string; role?: "USER" | "ADMIN"; verified?: boolean }) {
  const passwordHash = await hashPassword(input.password);
  const id = newId();
  const ts = now();
  try {
    tx(db, () => {
      run(db, "INSERT INTO users (id, email, password_hash, email_verified_at, role, created_at) VALUES (?, ?, ?, ?, ?, ?)", [
        id, input.email, passwordHash, input.verified ? ts : null, input.role ?? "USER", ts,
      ]);
      run(db, "INSERT INTO profiles (user_id, display_name, updated_at) VALUES (?, ?, ?)", [id, input.displayName, ts]);
      createUserAccount(db, id);
    });
  } catch (err) {
    if (isUniqueViolation(err)) throw conflict("An account with this email already exists", "EMAIL_TAKEN");
    throw err;
  }
  return id;
}

function createEmailToken(db: Db, userId: string, purpose: "VERIFY" | "RESET", ttlMs: number): string {
  const token = randomToken();
  // Only the newest token of each purpose stays valid.
  run(db, "UPDATE email_tokens SET used_at = ? WHERE user_id = ? AND purpose = ? AND used_at IS NULL", [now(), userId, purpose]);
  run(db, "INSERT INTO email_tokens (token_hash, user_id, purpose, expires_at) VALUES (?, ?, ?, ?)", [
    sha256(token), userId, purpose, new Date(Date.now() + ttlMs).toISOString(),
  ]);
  return token;
}

/** Marks a token used and returns its user, or throws. Must run inside a transaction. */
function consumeEmailToken(db: Db, token: string, purpose: "VERIFY" | "RESET"): string {
  const hash = sha256(token);
  const row = get<{ user_id: string }>(
    db, "SELECT user_id FROM email_tokens WHERE token_hash = ? AND purpose = ? AND used_at IS NULL AND expires_at > ?", [hash, purpose, now()],
  );
  if (!row) throw new AppError(400, "INVALID_TOKEN", "This link is invalid or has expired");
  run(db, "UPDATE email_tokens SET used_at = ? WHERE token_hash = ?", [now(), hash]);
  return row.user_id;
}

async function sendVerification(ctx: AppContext, to: string, token: string) {
  await ctx.mailer.send({
    to,
    subject: "Verify your Kaushal Dhan email",
    text: `Welcome to Kaushal Dhan!\n\nConfirm your email address to receive your starter credits:\n${ctx.config.appUrl}/verify-email?token=${token}\n\nThis link expires in 48 hours.`,
  });
}

/** Sends mail whose failure must not fail the request; the error goes to the server log instead. */
async function sendBestEffort(ctx: AppContext, send: () => Promise<void>): Promise<void> {
  try {
    await send();
  } catch (err) {
    ctx.log(err);
  }
}

function walletMessage(purpose: "LINK" | "LOGIN", address: string, nonce: string, issuedAt: Date, expiresAt: Date, appUrl: string) {
  const action = purpose === "LINK" ? "link this wallet to your Kaushal Dhan account" : "sign in to Kaushal Dhan with this wallet";
  return [
    `${new URL(appUrl).host} wants you to ${action}.`,
    "",
    `Address: ${address}`,
    `Nonce: ${nonce}`,
    `Issued At: ${issuedAt.toISOString()}`,
    `Expiration Time: ${expiresAt.toISOString()}`,
    "",
    "Signing is free and does not authorise any transaction or transfer.",
  ].join("\n");
}

/** Verifies a signed, single-use wallet challenge and returns the checksummed address. */
function consumeWalletChallenge(db: Db, purpose: "LINK" | "LOGIN", nonce: string, signature: string): string {
  return tx(db, () => {
    const ch = get<{ address: string; message: string }>(
      db, "SELECT address, message FROM wallet_challenges WHERE nonce = ? AND purpose = ? AND used_at IS NULL AND expires_at > ?",
      [nonce, purpose, now()],
    );
    if (!ch) throw new AppError(400, "INVALID_CHALLENGE", "Challenge is invalid, used or expired");
    run(db, "UPDATE wallet_challenges SET used_at = ? WHERE nonce = ?", [now(), nonce]);
    let signer: string;
    try {
      signer = verifyMessage(ch.message, signature);
    } catch {
      throw new AppError(400, "INVALID_SIGNATURE", "Signature could not be verified");
    }
    if (signer !== ch.address) throw new AppError(400, "INVALID_SIGNATURE", "Signature does not match the wallet address");
    return ch.address;
  });
}

export function authRouter(ctx: AppContext): Router {
  const r = Router();
  const { db } = ctx;
  const strict = limiter(ctx, { windowMs: 15 * 60_000, limit: 20 });

  r.post("/register", strict, async (req, res) => {
    const body = z.object({ email: v.email, password: v.password, displayName: v.text(60).min(2) }).parse(req.body);
    const userId = await createUser(db, body);
    const token = createEmailToken(db, userId, "VERIFY", VERIFY_TTL_MS);
    // The account already exists at this point: failing here would leave the user with a 500 and then EMAIL_TAKEN.
    await sendBestEffort(ctx, () => sendVerification(ctx, body.email, token));
    const { csrfToken } = createSession(ctx, res, userId);
    res.status(201).json({ user: getMe(db, userId), csrfToken });
  });

  r.post("/verify-email", strict, (req, res) => {
    const { token } = z.object({ token: z.string().min(10).max(100) }).parse(req.body);
    const userId = tx(db, () => {
      const id = consumeEmailToken(db, token, "VERIFY");
      run(db, "UPDATE users SET email_verified_at = COALESCE(email_verified_at, ?) WHERE id = ?", [now(), id]);
      try {
        issueStarterGrant(db, ctx.config, id);
      } catch (err) {
        // Verification must still succeed when the global cap is exhausted; the user just gets no grant.
        if (!(err instanceof AppError && err.code === "ISSUANCE_CAP_REACHED")) throw err;
      }
      return id;
    });
    res.json({ user: getMe(db, userId) });
  });

  r.post("/resend-verification", requireAuth, strict, async (req, res) => {
    const me = getMe(db, authOf(req).userId);
    if (me.emailVerified) throw conflict("Email is already verified", "ALREADY_VERIFIED");
    const token = createEmailToken(db, me.id, "VERIFY", VERIFY_TTL_MS);
    try {
      await sendVerification(ctx, me.email, token);
    } catch (err) {
      ctx.log(err);
      throw new AppError(503, "MAIL_UNAVAILABLE", "We couldn't send the email right now. Please try again in a few minutes");
    }
    res.status(204).end();
  });

  r.post("/login", strict, async (req, res) => {
    const body = z.object({ email: v.email, password: z.string().max(200) }).parse(req.body);
    const user = get<{ id: string; password_hash: string; status: string }>(
      db, "SELECT id, password_hash, status FROM users WHERE email = ?", [body.email],
    );
    // Same work whether or not the account exists, to avoid leaking which emails are registered.
    const ok = await verifyPassword(body.password, user?.password_hash ?? (await getDummyHash()));
    if (!user || !ok) throw new AppError(401, "INVALID_CREDENTIALS", "Email or password is incorrect");
    if (user.status !== "ACTIVE") throw forbidden("This account is suspended");
    const { csrfToken } = createSession(ctx, res, user.id);
    res.json({ user: getMe(db, user.id), csrfToken });
  });

  r.post("/logout", (req, res) => {
    destroySession(ctx, req, res);
    res.status(204).end();
  });

  r.get("/me", requireAuth, (req, res) => {
    const auth = authOf(req);
    res.json({ user: getMe(db, auth.userId), csrfToken: auth.csrfToken });
  });

  r.post("/password/forgot", strict, async (req, res) => {
    const { email } = z.object({ email: v.email }).parse(req.body);
    const user = get<{ id: string }>(db, "SELECT id FROM users WHERE email = ? AND status = 'ACTIVE'", [email]);
    if (user) {
      const token = createEmailToken(db, user.id, "RESET", RESET_TTL_MS);
      // Not awaited: a slow or failing mail server would otherwise reveal that the account exists.
      void sendBestEffort(ctx, () => ctx.mailer.send({
        to: email,
        subject: "Reset your Kaushal Dhan password",
        text: `Someone asked to reset your password. If it was you, open:\n${ctx.config.appUrl}/reset-password?token=${token}\n\nThis link expires in 1 hour. If it wasn't you, ignore this email.`,
      }));
    }
    res.status(204).end(); // identical response either way
  });

  r.post("/password/reset", strict, async (req, res) => {
    const body = z.object({ token: z.string().min(10).max(100), password: v.password }).parse(req.body);
    const hash = await hashPassword(body.password);
    tx(db, () => {
      const userId = consumeEmailToken(db, body.token, "RESET");
      run(db, "UPDATE users SET password_hash = ? WHERE id = ?", [hash, userId]);
      destroyAllSessions(db, userId); // log out everywhere
    });
    res.status(204).end();
  });

  r.post("/password/change", requireAuth, strict, async (req, res) => {
    const auth = authOf(req);
    const body = z.object({ currentPassword: z.string().max(200), newPassword: v.password }).parse(req.body);
    const row = get<{ password_hash: string }>(db, "SELECT password_hash FROM users WHERE id = ?", [auth.userId])!;
    if (!(await verifyPassword(body.currentPassword, row.password_hash))) {
      throw new AppError(400, "INVALID_CREDENTIALS", "Current password is incorrect");
    }
    const hash = await hashPassword(body.newPassword);
    tx(db, () => {
      run(db, "UPDATE users SET password_hash = ? WHERE id = ?", [hash, auth.userId]);
      run(db, "DELETE FROM sessions WHERE user_id = ? AND id_hash <> ?", [auth.userId, auth.sessionHash]);
    });
    res.status(204).end();
  });

  // ── Wallet identity (signature over a server-issued, single-use, expiring challenge) ──

  r.post("/wallet/challenge", strict, (req, res) => {
    const body = z.object({ address: z.string().refine((a) => isAddress(a), "Invalid EVM address"), purpose: z.enum(["LINK", "LOGIN"]) }).parse(req.body);
    if (body.purpose === "LINK" && !req.auth) throw unauthorized();
    const address = getAddress(body.address);
    const nonce = randomToken(16);
    const issued = new Date();
    const expires = new Date(issued.getTime() + CHALLENGE_TTL_MS);
    const message = walletMessage(body.purpose, address, nonce, issued, expires, ctx.config.appUrl);
    run(db, "INSERT INTO wallet_challenges (nonce, address, purpose, message, expires_at) VALUES (?, ?, ?, ?, ?)", [
      nonce, address, body.purpose, message, expires.toISOString(),
    ]);
    run(db, "DELETE FROM wallet_challenges WHERE expires_at <= ?", [now()]);
    res.status(201).json({ nonce, message, expiresAt: expires.toISOString() });
  });

  const signed = z.object({ nonce: z.string().min(10).max(64), signature: z.string().regex(/^0x[0-9a-fA-F]{130}$/, "Invalid signature") });

  r.post("/wallet/link", requireAuth, (req, res) => {
    const auth = authOf(req);
    const body = signed.parse(req.body);
    const address = consumeWalletChallenge(db, "LINK", body.nonce, body.signature);
    try {
      run(db, "INSERT INTO wallets (address, user_id, linked_at) VALUES (?, ?, ?)", [address, auth.userId, now()]);
    } catch (err) {
      if (isUniqueViolation(err)) throw conflict("This wallet, or another wallet, is already linked", "WALLET_TAKEN");
      throw err;
    }
    res.json({ user: getMe(db, auth.userId) });
  });

  r.delete("/wallet", requireAuth, (req, res) => {
    const auth = authOf(req);
    run(db, "DELETE FROM wallets WHERE user_id = ?", [auth.userId]);
    res.json({ user: getMe(db, auth.userId) });
  });

  r.post("/wallet/login", strict, (req, res) => {
    const body = signed.parse(req.body);
    const address = consumeWalletChallenge(db, "LOGIN", body.nonce, body.signature);
    const user = get<{ id: string; status: string }>(
      db, "SELECT u.id, u.status FROM wallets w JOIN users u ON u.id = w.user_id WHERE w.address = ?", [address],
    );
    if (!user) throw new AppError(401, "WALLET_NOT_LINKED", "No account is linked to this wallet");
    if (user.status !== "ACTIVE") throw forbidden("This account is suspended");
    const { csrfToken } = createSession(ctx, res, user.id);
    res.json({ user: getMe(db, user.id), csrfToken });
  });

  return r;
}
