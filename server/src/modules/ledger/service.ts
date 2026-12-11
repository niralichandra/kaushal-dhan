import { id as keccakId } from "ethers";
import type { Config } from "../../config.js";
import {
  all, ESCROW_ACCOUNT_ID, get, isCheckViolation, ISSUANCE_ACCOUNT_ID, newId, now, run, tx, type Db,
} from "../../db/index.js";
import { AppError, conflict } from "../../lib/errors.js";

/**
 * KSC double-entry ledger (IMPLEMENTATION_PLAN.md §2). Every movement is one `credit_transactions` row,
 * applied together with both balance updates and a blockchain outbox row in one DB transaction.
 */

export type CreditTxType = "ISSUANCE_STARTER" | "ISSUANCE_ADMIN" | "ESCROW_RESERVE" | "ESCROW_RELEASE" | "ESCROW_REFUND";
type ChainAction = "ISSUE" | "CREATE_ESCROW" | "RELEASE" | "REFUND" | "RESOLVE_RELEASE" | "RESOLVE_REFUND";

export const userAccountId = (userId: string) => `user:${userId}`;

/** On-chain identifiers (match contracts/: no personal data, only hashes of random IDs). */
export const chainAccountId = (userId: string) => keccakId(`kaushal:user:${userId}`);
export const chainTaskId = (taskId: string) => keccakId(`kaushal:task:${taskId}`);

export function createUserAccount(db: Db, userId: string): void {
  run(db, "INSERT OR IGNORE INTO ledger_accounts (id, kind, user_id, balance) VALUES (?, 'USER', ?, 0)", [
    userAccountId(userId), userId,
  ]);
}

interface Movement {
  type: CreditTxType;
  from: string;
  to: string;
  amount: number;
  key: string;
  taskId?: string;
  reason?: string;
  createdBy?: string;
  chain: { action: ChainAction; payload: Record<string, unknown> };
}

/** Applies a movement exactly once. A repeated idempotency key returns the original transaction. */
function move(db: Db, m: Movement): { id: string; duplicate: boolean } {
  if (!Number.isSafeInteger(m.amount) || m.amount <= 0) throw new AppError(400, "BAD_AMOUNT", "Amount must be a positive integer");
  return tx(db, () => {
    const existing = get<{ id: string }>(db, "SELECT id FROM credit_transactions WHERE idempotency_key = ?", [m.key]);
    if (existing) return { id: existing.id, duplicate: true };

    const id = newId();
    const ts = now();
    try {
      run(db, "UPDATE ledger_accounts SET balance = balance - ? WHERE id = ?", [m.amount, m.from]);
    } catch (err) {
      if (isCheckViolation(err)) throw conflict("Not enough credits available", "INSUFFICIENT_CREDITS");
      throw err;
    }
    const credited = run(db, "UPDATE ledger_accounts SET balance = balance + ? WHERE id = ?", [m.amount, m.to]);
    if (credited.changes !== 1) throw new Error(`Ledger account ${m.to} does not exist`);
    run(
      db,
      `INSERT INTO credit_transactions (id, type, from_account, to_account, amount, task_id, idempotency_key, reason, created_by, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [id, m.type, m.from, m.to, m.amount, m.taskId ?? null, m.key, m.reason ?? null, m.createdBy ?? null, ts],
    );
    run(
      db,
      `INSERT INTO blockchain_transactions (credit_tx_id, action, payload, created_at, updated_at) VALUES (?, ?, ?, ?, ?)`,
      [id, m.chain.action, JSON.stringify(m.chain.payload), ts, ts],
    );
    return { id, duplicate: false };
  });
}

// ── Issuance ────────────────────────────────────────────────────────────────────────────────────────

export function totalIssued(db: Db): number {
  return -get<{ balance: number }>(db, "SELECT balance FROM ledger_accounts WHERE id = ?", [ISSUANCE_ACCOUNT_ID])!.balance;
}

function issue(db: Db, config: Config, userId: string, amount: number, type: "ISSUANCE_STARTER" | "ISSUANCE_ADMIN",
  key: string, extra: { reason?: string; createdBy?: string } = {}) {
  return tx(db, () => {
    const existing = get<{ id: string }>(db, "SELECT id FROM credit_transactions WHERE idempotency_key = ?", [key]);
    if (existing) return { id: existing.id, duplicate: true };
    const remaining = config.issuanceCap - totalIssued(db);
    if (amount > remaining) {
      throw conflict(`Issuance cap reached (${remaining} KSC remaining)`, "ISSUANCE_CAP_REACHED");
    }
    return move(db, {
      type, from: ISSUANCE_ACCOUNT_ID, to: userAccountId(userId), amount, key, ...extra,
      chain: {
        action: "ISSUE",
        payload: { account: chainAccountId(userId), amount, kind: type === "ISSUANCE_STARTER" ? 1 : 2, ref: keccakId(key) },
      },
    });
  });
}

/** One-time starter grant, issued when the user verifies their email. */
export function issueStarterGrant(db: Db, config: Config, userId: string) {
  return issue(db, config, userId, config.starterGrant, "ISSUANCE_STARTER", `starter:${userId}`);
}

export function issueAdminGrant(db: Db, config: Config, adminId: string, userId: string, amount: number, reason: string) {
  if (amount > config.adminGrantMax) {
    throw new AppError(400, "GRANT_TOO_LARGE", `A single grant may not exceed ${config.adminGrantMax} KSC`);
  }
  return issue(db, config, userId, amount, "ISSUANCE_ADMIN", `grant:${newId()}`, { reason, createdBy: adminId });
}

// ── Escrow ──────────────────────────────────────────────────────────────────────────────────────────

export interface EscrowParties {
  taskId: string;
  clientId: string;
  providerId: string;
  amount: number;
}

export function reserve(db: Db, t: EscrowParties): void {
  tx(db, () => {
    move(db, {
      type: "ESCROW_RESERVE", from: userAccountId(t.clientId), to: ESCROW_ACCOUNT_ID, amount: t.amount,
      key: `reserve:${t.taskId}`, taskId: t.taskId, createdBy: t.clientId,
      chain: {
        action: "CREATE_ESCROW",
        payload: { taskId: chainTaskId(t.taskId), client: chainAccountId(t.clientId), provider: chainAccountId(t.providerId), amount: t.amount },
      },
    });
    run(db, "INSERT INTO escrows (task_id, client_id, provider_id, amount, status, created_at) VALUES (?, ?, ?, ?, 'HELD', ?)", [
      t.taskId, t.clientId, t.providerId, t.amount, now(),
    ]);
  });
}

function settle(db: Db, taskId: string, outcome: "RELEASE" | "REFUND", viaDispute: boolean, actorId: string | null): void {
  tx(db, () => {
    const escrow = get<{ client_id: string; provider_id: string; amount: number }>(
      db, "SELECT client_id, provider_id, amount FROM escrows WHERE task_id = ?", [taskId],
    );
    if (!escrow) throw new Error(`No escrow for task ${taskId}`);
    const status = outcome === "RELEASE" ? "RELEASED" : "REFUNDED";
    // Optimistic state change: exactly one settlement can ever win.
    const changed = run(db, "UPDATE escrows SET status = ?, settled_at = ? WHERE task_id = ? AND status = 'HELD'", [status, now(), taskId]);
    if (changed.changes !== 1) throw conflict("Escrow has already been settled", "ESCROW_SETTLED");

    const release = outcome === "RELEASE";
    move(db, {
      type: release ? "ESCROW_RELEASE" : "ESCROW_REFUND",
      from: ESCROW_ACCOUNT_ID,
      to: userAccountId(release ? escrow.provider_id : escrow.client_id),
      amount: escrow.amount,
      key: `${release ? "release" : "refund"}:${taskId}`,
      taskId,
      createdBy: actorId ?? undefined,
      chain: {
        action: viaDispute ? (release ? "RESOLVE_RELEASE" : "RESOLVE_REFUND") : release ? "RELEASE" : "REFUND",
        payload: { taskId: chainTaskId(taskId), ...(viaDispute ? { releaseToProvider: release } : {}) },
      },
    });
  });
}

/** `actorId` is null when the platform releases automatically. */
export const releaseEscrow = (db: Db, taskId: string, actorId: string | null, viaDispute = false) => settle(db, taskId, "RELEASE", viaDispute, actorId);
export const refundEscrow = (db: Db, taskId: string, actorId: string, viaDispute = false) => settle(db, taskId, "REFUND", viaDispute, actorId);

// ── Read models ─────────────────────────────────────────────────────────────────────────────────────

export interface CreditBreakdown {
  available: number;
  reserved: number;
  pendingIncoming: number;
  earned: number;
  spent: number;
  refunded: number;
  promotional: number;
  purchased: 0;
}

export function getBreakdown(db: Db, userId: string): CreditBreakdown {
  const acct = userAccountId(userId);
  const r = get<Omit<CreditBreakdown, "purchased">>(
    db,
    `SELECT
       (SELECT balance FROM ledger_accounts WHERE id = $acct) AS available,
       (SELECT COALESCE(SUM(amount), 0) FROM escrows WHERE client_id = $user AND status = 'HELD') AS reserved,
       (SELECT COALESCE(SUM(amount), 0) FROM escrows WHERE provider_id = $user AND status = 'HELD') AS pendingIncoming,
       (SELECT COALESCE(SUM(amount), 0) FROM credit_transactions WHERE type = 'ESCROW_RELEASE' AND to_account = $acct) AS earned,
       (SELECT COALESCE(SUM(e.amount), 0) FROM escrows e WHERE e.client_id = $user AND e.status = 'RELEASED') AS spent,
       (SELECT COALESCE(SUM(amount), 0) FROM credit_transactions WHERE type = 'ESCROW_REFUND' AND to_account = $acct) AS refunded,
       (SELECT COALESCE(SUM(amount), 0) FROM credit_transactions WHERE type IN ('ISSUANCE_STARTER', 'ISSUANCE_ADMIN') AND to_account = $acct) AS promotional`,
    { acct, user: userId },
  );
  // A scalar-subquery SELECT always returns one row; `available` is NULL only if the account is missing.
  return { ...r!, available: r!.available ?? 0, purchased: 0 };
}

export interface HistoryItem {
  id: string;
  type: CreditTxType;
  direction: "IN" | "OUT";
  amount: number;
  taskId: string | null;
  reason: string | null;
  createdAt: string;
  chainStatus: string | null;
  chainTxHash: string | null;
}

export function getHistory(db: Db, userId: string, page: number, pageSize: number): { items: HistoryItem[]; total: number } {
  const acct = userAccountId(userId);
  const total = get<{ n: number }>(db, "SELECT COUNT(*) AS n FROM credit_transactions WHERE from_account = ? OR to_account = ?", [acct, acct])!.n;
  const items = all<HistoryItem>(
    db,
    `SELECT c.id, c.type, CASE WHEN c.to_account = $acct THEN 'IN' ELSE 'OUT' END AS direction, c.amount,
            c.task_id AS taskId, c.reason, c.created_at AS createdAt, b.status AS chainStatus, b.tx_hash AS chainTxHash
       FROM credit_transactions c LEFT JOIN blockchain_transactions b ON b.credit_tx_id = c.id
      WHERE c.from_account = $acct OR c.to_account = $acct
      ORDER BY c.created_at DESC, c.rowid DESC LIMIT $limit OFFSET $offset`,
    { acct, limit: pageSize, offset: (page - 1) * pageSize },
  );
  return { items, total };
}

/** Sum of every account balance. The double-entry invariant says this is always 0. */
export function ledgerSum(db: Db): number {
  return get<{ s: number }>(db, "SELECT COALESCE(SUM(balance), 0) AS s FROM ledger_accounts")!.s;
}
