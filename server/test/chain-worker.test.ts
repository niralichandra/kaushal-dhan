import { beforeEach, describe, expect, it } from "vitest";
import type { AppliedState, ChainAction, ChainGateway, Payload, Receipt } from "../src/chain/gateway.js";
import { ChainWorker, retryNow } from "../src/chain/worker.js";
import { all, get, run } from "../src/db/index.js";
import { createUser } from "../src/modules/auth/routes.js";
import { issueStarterGrant } from "../src/modules/ledger/service.js";
import { makeApp } from "./helpers.js";

/** In-memory chain: tracks which outbox effects were applied and which transactions exist. */
class FakeChain implements ChainGateway {
  applied = new Set<string>();
  conflicts = new Set<string>();
  txs = new Map<string, { key: string; mined: boolean; ok: boolean }>();
  submits: string[] = [];
  submitError?: Error;
  revertNext = false;
  mineOnWait = true;
  preflightError?: Error;
  private n = 0;
  private block = 100;

  key = (action: ChainAction, p: Payload) => `${action}:${JSON.stringify(p)}`;

  async preflight() { if (this.preflightError) throw this.preflightError; }

  async checkApplied(action: ChainAction, p: Payload): Promise<AppliedState> {
    const k = this.key(action, p);
    if (this.conflicts.has(k)) return { state: "CONFLICT", reason: "escrow is Refunded on-chain" };
    return this.applied.has(k) ? { state: "APPLIED" } : { state: "NOT_APPLIED" };
  }

  async submit(action: ChainAction, p: Payload): Promise<string> {
    if (this.submitError) throw this.submitError;
    const hash = `0xtx${++this.n}`;
    this.txs.set(hash, { key: this.key(action, p), mined: false, ok: !this.revertNext });
    this.revertNext = false;
    this.submits.push(hash);
    return hash;
  }

  mine(hash: string): Receipt {
    const t = this.txs.get(hash)!;
    t.mined = true;
    if (t.ok) this.applied.add(t.key);
    return { hash, ok: t.ok, blockNumber: ++this.block };
  }

  async getReceipt(hash: string) {
    const t = this.txs.get(hash);
    return t?.mined ? { hash, ok: t.ok, blockNumber: this.block } : null;
  }
  async isKnown(hash: string) { return this.txs.has(hash); }
  async waitForReceipt(hash: string) { return this.mineOnWait ? this.mine(hash) : null; }
}

let t: ReturnType<typeof makeApp>;
let chain: FakeChain;
let clock: number;
let worker: ChainWorker;

type OutRow = { id: number; action: string; status: string; tx_hash: string | null; block_number: number | null; attempts: number; last_error: string | null; next_attempt_at: string | null };
async function until(cond: () => boolean, timeoutMs = 5000) {
  const end = Date.now() + timeoutMs;
  while (!cond()) {
    if (Date.now() > end) throw new Error("condition not met in time");
    await new Promise((r) => setTimeout(r, 5));
  }
}

const rows = () => all<OutRow>(t.db, "SELECT * FROM blockchain_transactions ORDER BY id");

beforeEach(async () => {
  t = makeApp();
  chain = new FakeChain();
  clock = Date.parse("2026-12-11T12:00:00Z");
  worker = new ChainWorker(t.db, chain, { pollMs: 5, txTimeoutMs: 1000, now: () => clock });
  // Three ledger operations -> three outbox rows (ISSUE ×3).
  for (const name of ["a", "b", "c"]) {
    const id = await createUser(t.db, { email: `${name}@example.com`, password: "correct-horse-battery", displayName: name, verified: true });
    issueStarterGrant(t.db, t.ctx.config, id);
  }
});

describe("chain anchoring worker", () => {
  it("confirms every queued entry in order and records hash and block", async () => {
    const r = await worker.drain();
    expect(r).toEqual({ confirmed: 3, last: "IDLE" });
    expect(rows().map((x) => [x.status, x.tx_hash, x.attempts])).toEqual([
      ["CONFIRMED", "0xtx1", 1], ["CONFIRMED", "0xtx2", 1], ["CONFIRMED", "0xtx3", 1],
    ]);
    expect(rows().every((x) => x.block_number !== null)).toBe(true);
    expect(await worker.drain()).toEqual({ confirmed: 0, last: "IDLE" });
  });

  it("blocks the queue behind a failing entry, backs off, then recovers", async () => {
    chain.submitError = Object.assign(new Error("execution reverted"), { revert: { name: "EnforcedPause", args: [] } });
    expect(await worker.step()).toBe("FAILED");
    const [first, second] = rows();
    expect(first).toMatchObject({ status: "FAILED", attempts: 1, last_error: "Reverted: EnforcedPause()" });
    expect(second!.status).toBe("QUEUED"); // nothing behind the head was attempted

    expect(await worker.step()).toBe("WAITING"); // backoff (2 s) not over
    clock += 2_000;
    expect(await worker.step()).toBe("FAILED");
    expect(rows()[0]).toMatchObject({ attempts: 2 });
    expect(Date.parse(rows()[0]!.next_attempt_at!) - clock).toBe(4_000); // doubled

    chain.submitError = undefined; // e.g. admin unpaused the contract
    expect(retryNow(t.db, rows()[0]!.id)).toBe(true); // skip the remaining backoff
    expect(await worker.drain()).toEqual({ confirmed: 3, last: "IDLE" });
    expect(rows()[0]).toMatchObject({ status: "CONFIRMED", last_error: null, next_attempt_at: null });
  });

  it("caps the backoff at five minutes", async () => {
    chain.submitError = new Error("boom");
    for (let i = 0; i < 12; i++) {
      await worker.step();
      clock = Date.parse(rows()[0]!.next_attempt_at!);
    }
    const before = clock;
    await worker.step();
    expect(Date.parse(rows()[0]!.next_attempt_at!) - before).toBe(5 * 60_000);
  });

  it("confirms without resending when the effect is already on-chain (crash after send, before saving the hash)", async () => {
    const first = rows()[0]!;
    const payload = JSON.parse(get<{ payload: string }>(t.db, "SELECT payload FROM blockchain_transactions WHERE id = ?", [first.id])!.payload);
    chain.applied.add(chain.key("ISSUE", payload));
    expect(await worker.step()).toBe("CONFIRMED");
    expect(chain.submits).toEqual([]);
    expect(rows()[0]).toMatchObject({ status: "CONFIRMED", tx_hash: null });
  });

  it("reconciles a SUBMITTED entry from its receipt after a restart", async () => {
    chain.mineOnWait = false;
    expect(await worker.step()).toBe("PENDING"); // sent, receipt not yet available
    expect(rows()[0]).toMatchObject({ status: "SUBMITTED", tx_hash: "0xtx1" });

    // "Restart": a new worker instance; meanwhile the transaction was mined.
    chain.mine("0xtx1");
    const restarted = new ChainWorker(t.db, chain, { pollMs: 5, txTimeoutMs: 1000, now: () => clock });
    expect(await restarted.step()).toBe("CONFIRMED");
    expect(chain.submits).toEqual(["0xtx1"]); // not resent
    expect(rows()[0]).toMatchObject({ status: "CONFIRMED", tx_hash: "0xtx1", attempts: 1 });
  });

  it("resubmits once when a SUBMITTED transaction was dropped by the node", async () => {
    chain.mineOnWait = false;
    await worker.step();
    chain.txs.delete("0xtx1"); // dropped from the mempool
    chain.mineOnWait = true;
    expect(await worker.step()).toBe("CONFIRMED");
    expect(chain.submits).toEqual(["0xtx1", "0xtx2"]);
    expect(rows()[0]).toMatchObject({ status: "CONFIRMED", tx_hash: "0xtx2", attempts: 2 });
  });

  it("records a reverted transaction as FAILED, counting the attempt once", async () => {
    chain.revertNext = true;
    expect(await worker.step()).toBe("FAILED");
    expect(rows()[0]).toMatchObject({ status: "FAILED", attempts: 1, last_error: "Transaction 0xtx1 reverted" });
    clock += 2_000;
    expect(await worker.step()).toBe("CONFIRMED");
    expect(rows()[0]).toMatchObject({ status: "CONFIRMED", tx_hash: "0xtx2", attempts: 2 });
  });

  it("does not send a second transaction when the RPC connection drops while the first is still pending", async () => {
    const wait = chain.waitForReceipt.bind(chain);
    chain.waitForReceipt = async () => { throw new Error("fetch failed"); };
    expect(await worker.step()).toBe("FAILED");
    expect(rows()[0]).toMatchObject({ status: "FAILED", tx_hash: "0xtx1", attempts: 1 });

    chain.waitForReceipt = wait; // the node is back and still has the transaction in its mempool
    clock += 2_000;
    expect(await worker.step()).toBe("CONFIRMED");
    expect(chain.submits).toEqual(["0xtx1"]);
    expect(rows()[0]).toMatchObject({ status: "CONFIRMED", tx_hash: "0xtx1", attempts: 1 });
  });

  it("stops after the entry in flight instead of draining the whole backlog on shutdown", async () => {
    const w = new ChainWorker(t.db, chain, { pollMs: 1000, txTimeoutMs: 1000 });
    const submit = chain.submit.bind(chain);
    let stopping: Promise<void> | undefined;
    chain.submit = async (a, p) => { stopping ??= w.stop(); return submit(a, p); };
    w.start();
    await until(() => stopping !== undefined);
    await stopping;
    expect(rows().map((r) => r.status)).toEqual(["CONFIRMED", "QUEUED", "QUEUED"]);
  });

  it("refuses to submit when on-chain state contradicts the ledger", async () => {
    const payload = JSON.parse(get<{ payload: string }>(t.db, "SELECT payload FROM blockchain_transactions ORDER BY id LIMIT 1")!.payload);
    chain.conflicts.add(chain.key("ISSUE", payload));
    expect(await worker.step()).toBe("FAILED");
    expect(rows()[0]!.last_error).toMatch(/conflicts with the ledger/);
    expect(chain.submits).toEqual([]);
  });

  it("keeps running when preflight fails and starts anchoring once it passes", async () => {
    const logs: string[] = [];
    chain.preflightError = new Error("No KaushalCreditLedger contract at 0x123");
    const w = new ChainWorker(t.db, chain, { pollMs: 5, txTimeoutMs: 1000, log: (_l, m) => logs.push(m) });
    w.start();
    let calls = 0;
    const original = chain.preflight.bind(chain);
    chain.preflight = async () => { calls++; return original(); };
    await until(() => calls >= 3); // keeps retrying...
    expect(logs.filter((l) => l.includes("No KaushalCreditLedger contract"))).toHaveLength(1); // ...but logs it once
    expect(rows().every((r) => r.status === "QUEUED")).toBe(true);
    chain.preflightError = undefined;
    await until(() => rows().every((r) => r.status === "CONFIRMED"));
    await w.stop();
    expect(logs).toContain("chain reachable again; anchoring resumed");
    expect(rows().every((r) => r.status === "CONFIRMED")).toBe(true);
  });

  it("exposes the queue head and a retry endpoint to admins", async () => {
    chain.submitError = new Error("RPC down");
    await worker.step();
    const { adminClient } = await import("./helpers.js");
    const admin = await adminClient(t);
    const stats = await admin.get("/api/admin/stats");
    expect(stats.body.chain.head).toMatchObject({ status: "FAILED", lastError: "RPC down", attempts: 1 });
    const id = stats.body.chain.head.id as number;
    expect((await admin.post(`/api/admin/chain/${id}/retry`)).status).toBe(204);
    expect(rows()[0]!.next_attempt_at).toBeNull();
    run(t.db, "UPDATE blockchain_transactions SET status = 'CONFIRMED' WHERE id = ?", [id]);
    expect((await admin.post(`/api/admin/chain/${id}/retry`)).status).toBe(404);
  });
});
