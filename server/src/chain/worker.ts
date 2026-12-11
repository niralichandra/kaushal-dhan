import { get, run, type Db } from "../db/index.js";
import { describeChainError, type ChainAction, type ChainGateway, type Payload, type Receipt } from "./gateway.js";

/**
 * Blockchain anchoring worker (IMPLEMENTATION_PLAN.md §4).
 *
 * Mirrors the authoritative DB ledger to the contracts by draining the `blockchain_transactions` outbox:
 *
 *  - Strict order. Only the oldest unconfirmed row is ever worked on, because later rows depend on earlier
 *    ones (an escrow must exist before it is released; credits must be issued before they are reserved).
 *    A failing row blocks the queue until it succeeds — out-of-order mirroring would be worse.
 *  - Crash safe. The tx hash is stored as SUBMITTED before waiting for the receipt. Any row that has a hash
 *    (after a restart, or after losing the RPC connection) is reconciled from its receipt before anything is
 *    sent again; if the tx was dropped, the row is re-evaluated.
 *  - Exactly once. Before every submission the worker asks the chain whether the effect already happened
 *    (reference used / escrow status). Already-applied rows are confirmed without sending anything, and the
 *    contracts reject reused references as a second line of defence.
 *  - Retries with exponential backoff (2 s doubling, capped at 5 min). Errors are recorded in `last_error`
 *    and shown in the admin console.
 *
 * Run exactly one worker per database (it lives inside the API process).
 */

export type StepResult = "IDLE" | "WAITING" | "CONFIRMED" | "PENDING" | "FAILED";

interface Row {
  id: number;
  action: ChainAction;
  payload: string;
  status: "QUEUED" | "SUBMITTED" | "CONFIRMED" | "FAILED";
  tx_hash: string | null;
  attempts: number;
  next_attempt_at: string | null;
}

export interface WorkerOptions {
  pollMs: number;
  txTimeoutMs: number;
  log?: (level: "info" | "warn" | "error", message: string) => void;
  now?: () => number;
  baseBackoffMs?: number;
  maxBackoffMs?: number;
}

export class ChainWorker {
  private stopped = true;
  private loop?: Promise<void>;
  private wake?: () => void;
  private readonly log: NonNullable<WorkerOptions["log"]>;
  private readonly now: () => number;
  private ready = false;
  private lastLoopError?: string;

  constructor(private readonly db: Db, private readonly gw: ChainGateway, private readonly opts: WorkerOptions) {
    this.log = opts.log ?? (() => {});
    this.now = opts.now ?? Date.now;
  }

  private iso(ms = this.now()) {
    return new Date(ms).toISOString();
  }

  private head(): Row | undefined {
    return get<Row>(
      this.db,
      `SELECT id, action, payload, status, tx_hash, attempts, next_attempt_at
         FROM blockchain_transactions WHERE status <> 'CONFIRMED' ORDER BY id LIMIT 1`,
    );
  }

  private confirm(row: Row, receipt: Receipt | null): StepResult {
    run(
      this.db,
      `UPDATE blockchain_transactions SET status = 'CONFIRMED', tx_hash = COALESCE(?, tx_hash), block_number = ?,
              last_error = NULL, next_attempt_at = NULL, updated_at = ? WHERE id = ?`,
      [receipt?.hash ?? null, receipt?.blockNumber ?? null, this.iso(), row.id],
    );
    this.log("info", `#${row.id} ${row.action} confirmed${receipt ? ` in block ${receipt.blockNumber} (${receipt.hash})` : " (already applied on-chain)"}`);
    return "CONFIRMED";
  }

  private markSubmitted(row: Row, hash: string): void {
    run(
      this.db,
      `UPDATE blockchain_transactions SET status = 'SUBMITTED', tx_hash = ?, attempts = attempts + 1, last_error = NULL,
              next_attempt_at = NULL, updated_at = ? WHERE id = ?`,
      [hash, this.iso(), row.id],
    );
    row.attempts += 1;
    this.log("info", `#${row.id} ${row.action} submitted (${hash})`);
  }

  private fail(row: Row, error: string, countAttempt: boolean): StepResult {
    const attempts = row.attempts + (countAttempt ? 1 : 0);
    const base = this.opts.baseBackoffMs ?? 2000;
    const max = this.opts.maxBackoffMs ?? 5 * 60_000;
    const delay = Math.min(max, base * 2 ** Math.max(0, attempts - 1));
    run(
      this.db,
      `UPDATE blockchain_transactions SET status = 'FAILED', attempts = ?, last_error = ?, next_attempt_at = ?, updated_at = ? WHERE id = ?`,
      [attempts, error, this.iso(this.now() + delay), this.iso(), row.id],
    );
    this.log("warn", `#${row.id} ${row.action} failed (attempt ${attempts}): ${error}; retrying in ${Math.round(delay / 1000)}s`);
    return "FAILED";
  }

  /** Works on the head of the queue once. */
  async step(): Promise<StepResult> {
    const row = this.head();
    if (!row) return "IDLE";
    if (row.next_attempt_at && row.next_attempt_at > this.iso()) return "WAITING";
    const payload = JSON.parse(row.payload) as Payload;
    let submittedThisStep = false;

    try {
      // 1. Reconcile a transaction sent earlier (before a crash, restart or RPC outage). This includes FAILED
      //    rows: if only the connection failed, the transaction may still be pending and must not be sent twice.
      if (row.tx_hash) {
        const receipt = await this.gw.getReceipt(row.tx_hash);
        if (receipt?.ok) return this.confirm(row, receipt);
        if (!receipt && (await this.gw.isKnown(row.tx_hash))) {
          const mined = await this.gw.waitForReceipt(row.tx_hash, this.opts.txTimeoutMs);
          if (!mined) return "PENDING";
          if (mined.ok) return this.confirm(row, mined);
        }
        // Reverted or dropped: forget that hash (it is not the record of this entry) and decide from on-chain state.
        run(this.db, "UPDATE blockchain_transactions SET tx_hash = NULL, updated_at = ? WHERE id = ?", [this.iso(), row.id]);
        row.tx_hash = null;
      }

      // 2. Has the effect already happened? (Covers dropped/reverted retries and crashes after sending.)
      const applied = await this.gw.checkApplied(row.action, payload);
      if (applied.state === "APPLIED") return this.confirm(row, null);
      if (applied.state === "CONFLICT") return this.fail(row, `On-chain state conflicts with the ledger: ${applied.reason}`, true);

      // 3. Send it, persist the hash, then wait.
      const hash = await this.gw.submit(row.action, payload);
      this.markSubmitted(row, hash);
      submittedThisStep = true;
      const receipt = await this.gw.waitForReceipt(hash, this.opts.txTimeoutMs);
      if (!receipt) return "PENDING";
      if (receipt.ok) return this.confirm(row, receipt);
      return this.fail(row, `Transaction ${hash} reverted`, false);
    } catch (err) {
      return this.fail(row, describeChainError(err), !submittedThisStep);
    }
  }

  /** Processes rows until the queue is empty or blocked (or `cancelled`). Returns how many were confirmed. */
  async drain(maxSteps = 1000, cancelled: () => boolean = () => false): Promise<{ confirmed: number; last: StepResult }> {
    let confirmed = 0;
    let last: StepResult = "IDLE";
    for (let i = 0; i < maxSteps && !cancelled(); i++) {
      last = await this.step();
      if (last !== "CONFIRMED") break;
      confirmed++;
    }
    return { confirmed, last };
  }

  start(): void {
    if (!this.stopped) return;
    this.stopped = false;
    this.loop = this.run();
  }

  /** Nudges an idle worker (e.g. right after the ledger queued something). */
  poke(): void {
    this.wake?.();
  }

  async stop(): Promise<void> {
    this.stopped = true;
    this.wake?.();
    await this.loop;
  }

  private async run(): Promise<void> {
    while (!this.stopped) {
      try {
        if (!this.ready) {
          await this.gw.preflight();
          this.ready = true;
          if (this.lastLoopError) this.log("info", "chain reachable again; anchoring resumed");
          else this.log("info", "chain preflight passed; anchoring worker running");
          this.lastLoopError = undefined;
        }
        const { last } = await this.drain(undefined, () => this.stopped);
        // After a failure, re-validate the deployment before the next attempt: if the node was restarted and the
        // contracts are gone, preflight reports that clearly instead of an opaque decode error per entry.
        if (last === "FAILED") this.ready = false;
      } catch (err) {
        // Preflight failures and unexpected errors: retry on the next tick, but log each distinct error once
        // (an unreachable node would otherwise log on every poll).
        const message = err instanceof Error ? err.message : String(err);
        if (message !== this.lastLoopError) this.log("error", `anchoring worker: ${message} (will keep retrying)`);
        this.lastLoopError = message;
      }
      if (this.stopped) break;
      await new Promise<void>((resolve) => {
        const t = setTimeout(resolve, this.opts.pollMs);
        this.wake = () => { clearTimeout(t); resolve(); };
      });
      this.wake = undefined;
    }
  }
}

/** Admin action: retry a FAILED row immediately instead of waiting for its backoff. */
export function retryNow(db: Db, id: number): boolean {
  return run(db, "UPDATE blockchain_transactions SET next_attempt_at = NULL WHERE id = ? AND status = 'FAILED'", [id]).changes === 1;
}
