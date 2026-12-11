import { Router } from "express";
import { z } from "zod";
import type { AppContext } from "../../context.js";
import { all, get, run, tx, type Params } from "../../db/index.js";
import { badRequest, forbidden, notFound } from "../../lib/errors.js";
import * as v from "../../lib/validate.js";
import { authOf, destroyAllSessions, requireAdmin } from "../../middleware/auth.js";
import { issueAdminGrant, ledgerSum, totalIssued } from "../ledger/service.js";
import { audit, notify } from "../notifications/service.js";
import { escapeLike } from "../profiles/routes.js";
import { resolveDispute } from "../tasks/service.js";
import { retryNow } from "../../chain/worker.js";

export function adminRouter(ctx: AppContext): Router {
  const r = Router();
  const { db, config } = ctx;
  r.use(requireAdmin);

  r.get("/stats", (_req, res) => {
    const count = (sql: string) => get<{ n: number }>(db, sql)!.n;
    const issuanceByType = all<{ type: string; total: number; count: number }>(
      db,
      `SELECT type, SUM(amount) AS total, COUNT(*) AS count FROM credit_transactions
        WHERE type IN ('ISSUANCE_STARTER', 'ISSUANCE_ADMIN') GROUP BY type`,
    );
    res.json({
      users: { total: count("SELECT COUNT(*) AS n FROM users"), verified: count("SELECT COUNT(*) AS n FROM users WHERE email_verified_at IS NOT NULL") },
      listings: { active: count("SELECT COUNT(*) AS n FROM listings WHERE status = 'ACTIVE'") },
      tasks: all(db, "SELECT status, COUNT(*) AS count FROM tasks GROUP BY status"),
      openDisputes: count("SELECT COUNT(*) AS n FROM disputes WHERE status = 'OPEN'"),
      credits: {
        totalIssued: totalIssued(db),
        issuanceCap: config.issuanceCap,
        issuanceByType,
        heldInEscrow: get<{ balance: number }>(db, "SELECT balance FROM ledger_accounts WHERE kind = 'ESCROW'")!.balance,
        ledgerBalanced: ledgerSum(db) === 0,
      },
      chain: {
        enabled: config.chain.enabled,
        outbox: all(db, "SELECT status, COUNT(*) AS count FROM blockchain_transactions GROUP BY status"),
        // The worker processes strictly in order, so the oldest unconfirmed entry is what everything waits on.
        head: get(
          db,
          `SELECT id, action, status, attempts, last_error AS lastError, next_attempt_at AS nextAttemptAt, created_at AS createdAt
             FROM blockchain_transactions WHERE status <> 'CONFIRMED' ORDER BY id LIMIT 1`,
        ) ?? null,
      },
    });
  });

  r.get("/users", (req, res) => {
    const q = v.pagination.extend({ q: v.text(100).optional() }).parse(req.query);
    const params: Params = {};
    let cond = "1 = 1";
    if (q.q) { cond = "(u.email LIKE $q ESCAPE '\\' OR p.display_name LIKE $q ESCAPE '\\')"; params.q = `%${escapeLike(q.q)}%`; }
    const from = `FROM users u JOIN profiles p ON p.user_id = u.id JOIN ledger_accounts a ON a.user_id = u.id WHERE ${cond}`;
    const total = get<{ n: number }>(db, `SELECT COUNT(*) AS n ${from}`, params)!.n;
    const items = all<{ emailVerified: number }>(
      db,
      `SELECT u.id, u.email, p.display_name AS displayName, u.role, u.status, u.email_verified_at IS NOT NULL AS emailVerified,
              a.balance AS availableKsc, u.created_at AS createdAt
         ${from} ORDER BY u.created_at DESC LIMIT $limit OFFSET $offset`,
      { ...params, limit: q.pageSize, offset: (q.page - 1) * q.pageSize },
    ).map((u) => ({ ...u, emailVerified: Boolean(u.emailVerified) }));
    res.json(v.paged(items, total, q.page, q.pageSize));
  });

  r.patch("/users/:id", (req, res) => {
    const adminId = authOf(req).userId;
    const userId = v.uuid.parse(req.params.id);
    const body = z.object({ status: z.enum(["ACTIVE", "SUSPENDED"]), role: z.enum(["USER", "ADMIN"]) }).partial().strict().parse(req.body);
    if (userId === adminId) throw badRequest("You cannot change your own role or status");
    tx(db, () => {
      if (!get(db, "SELECT 1 FROM users WHERE id = ?", [userId])) throw notFound("User");
      if (body.status) run(db, "UPDATE users SET status = ? WHERE id = ?", [body.status, userId]);
      if (body.role) run(db, "UPDATE users SET role = ? WHERE id = ?", [body.role, userId]);
      if (body.status === "SUSPENDED") destroyAllSessions(db, userId);
      audit(db, adminId, "USER_UPDATED", userId, body);
    });
    res.json({ user: get(db, "SELECT id, email, role, status FROM users WHERE id = ?", [userId]) });
  });

  r.post("/grants", (req, res) => {
    const adminId = authOf(req).userId;
    const body = z.object({ userId: v.uuid, amount: z.number().int().positive(), reason: v.text(500).min(5) }).strict().parse(req.body);
    if (body.userId === adminId) throw forbidden("You cannot grant credits to yourself");
    const user = get<{ status: string }>(db, "SELECT status FROM users WHERE id = ?", [body.userId]);
    if (!user) throw notFound("User");
    const result = tx(db, () => {
      const g = issueAdminGrant(db, config, adminId, body.userId, body.amount, body.reason);
      audit(db, adminId, "CREDITS_GRANTED", body.userId, { amount: body.amount, reason: body.reason, creditTxId: g.id });
      notify(db, body.userId, "CREDITS_GRANTED", { amount: body.amount, reason: body.reason });
      return g;
    });
    res.status(201).json({ creditTransactionId: result.id });
  });

  r.get("/disputes", (req, res) => {
    const q = v.pagination.extend({ status: z.enum(["OPEN", "RESOLVED"]).default("OPEN") }).parse(req.query);
    const total = get<{ n: number }>(db, "SELECT COUNT(*) AS n FROM disputes WHERE status = ?", [q.status])!.n;
    const items = all(
      db,
      `SELECT d.task_id AS taskId, t.title, t.price_ksc AS priceKsc, d.reason, d.status, d.outcome, d.created_at AS createdAt,
              d.opened_by AS openedBy, t.client_id AS clientId, pc.display_name AS clientName,
              t.provider_id AS providerId, pp.display_name AS providerName
         FROM disputes d JOIN tasks t ON t.id = d.task_id
         JOIN profiles pc ON pc.user_id = t.client_id JOIN profiles pp ON pp.user_id = t.provider_id
        WHERE d.status = $status ORDER BY d.created_at LIMIT $limit OFFSET $offset`,
      { status: q.status, limit: q.pageSize, offset: (q.page - 1) * q.pageSize },
    );
    res.json(v.paged(items, total, q.page, q.pageSize));
  });

  r.post("/disputes/:taskId/resolve", (req, res) => {
    const taskId = v.uuid.parse(req.params.taskId);
    const body = z.object({ outcome: z.enum(["RELEASE", "REFUND"]), note: v.text(2000).min(5) }).strict().parse(req.body);
    resolveDispute(db, authOf(req).userId, taskId, body.outcome, body.note);
    res.json({ taskId, outcome: body.outcome });
  });

  r.get("/audit", (req, res) => {
    const q = v.pagination.parse(req.query);
    const total = get<{ n: number }>(db, "SELECT COUNT(*) AS n FROM audit_log")!.n;
    const items = all<{ data: string | null }>(
      db,
      `SELECT id, actor_id AS actorId, action, target, data, created_at AS createdAt FROM audit_log ORDER BY id DESC LIMIT ? OFFSET ?`,
      [q.pageSize, (q.page - 1) * q.pageSize],
    ).map((a) => ({ ...a, data: v.parseJson(a.data) }));
    res.json(v.paged(items, total, q.page, q.pageSize));
  });

  r.get("/chain", (req, res) => {
    const q = v.pagination.extend({ status: z.enum(["QUEUED", "SUBMITTED", "CONFIRMED", "FAILED"]).optional() }).parse(req.query);
    const cond = q.status ? "status = $status" : "1 = 1";
    const params: Params = q.status ? { status: q.status } : {};
    const total = get<{ n: number }>(db, `SELECT COUNT(*) AS n FROM blockchain_transactions WHERE ${cond}`, params)!.n;
    const items = all<{ payload: string }>(
      db,
      `SELECT id, credit_tx_id AS creditTxId, action, payload, status, tx_hash AS txHash, block_number AS blockNumber,
              attempts, last_error AS lastError, next_attempt_at AS nextAttemptAt, created_at AS createdAt
         FROM blockchain_transactions WHERE ${cond} ORDER BY id DESC LIMIT $limit OFFSET $offset`,
      { ...params, limit: q.pageSize, offset: (q.page - 1) * q.pageSize },
    ).map((b) => ({ ...b, payload: v.parseJson(b.payload) }));
    res.json(v.paged(items, total, q.page, q.pageSize));
  });

  // Skip the backoff of a FAILED anchoring entry (e.g. after unpausing the contract or fixing the RPC node).
  r.post("/chain/:id/retry", (req, res) => {
    const id = z.coerce.number().int().positive().parse(req.params.id);
    if (!retryNow(db, id)) throw notFound("Failed chain entry");
    audit(db, authOf(req).userId, "CHAIN_RETRY", String(id));
    res.status(204).end();
  });

  return r;
}
