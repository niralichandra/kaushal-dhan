import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { ContractFactory, JsonRpcProvider, Wallet, type Contract } from "ethers";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { EthersGateway } from "../src/chain/gateway.js";
import { ChainWorker, retryNow } from "../src/chain/worker.js";
import { all, get, ESCROW_ACCOUNT_ID } from "../src/db/index.js";
import { chainAccountId } from "../src/modules/ledger/service.js";
import { adminClient, createListing, makeApp, verifiedUser, type Client } from "./helpers.js";

/**
 * End-to-end: a real Hardhat node, the real contracts, real app flows through the API, and the worker
 * mirroring them. Afterwards every on-chain balance must equal the DB ledger.
 */

const here = path.dirname(fileURLToPath(import.meta.url));
const contractsDir = path.resolve(here, "../../contracts");
const hardhatCli = createRequire(path.join(contractsDir, "package.json")).resolve("hardhat/internal/cli/cli.js");
const PORT = 20_000 + Math.floor(Math.random() * 10_000);
const RPC = `http://127.0.0.1:${PORT}`;
// Hardhat's well-known development accounts #0 and #1 (public test keys — never use them elsewhere).
const KEY0 = "0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80";
const KEY1 = "0x59c6995e998f97a5a0044966f0945389dc9e86dae88c7a7412f4603b6b78690d";

let node: ChildProcess;
let ledger: Contract;
let escrow: Contract;
let addresses: { ledger: string; escrow: string; chainId: number };

function artifact(name: string) {
  return JSON.parse(readFileSync(path.join(contractsDir, `artifacts/contracts/${name}.sol/${name}.json`), "utf8"));
}

beforeAll(async () => {
  if (!existsSync(path.join(contractsDir, "artifacts/contracts/TaskEscrow.sol/TaskEscrow.json"))) {
    const r = spawnSync(process.execPath, [hardhatCli, "compile"], { cwd: contractsDir, encoding: "utf8" });
    if (r.status !== 0) throw new Error(`hardhat compile failed:\n${r.stderr}`);
  }
  node = spawn(process.execPath, [hardhatCli, "node", "--port", String(PORT)], { cwd: contractsDir, stdio: ["ignore", "pipe", "pipe"] });
  await new Promise<void>((resolve, reject) => {
    let out = "";
    const timer = setTimeout(() => reject(new Error(`hardhat node did not start:\n${out}`)), 60_000);
    const onData = (d: Buffer) => {
      out += d.toString();
      if (out.includes("Started HTTP and WebSocket JSON-RPC server")) { clearTimeout(timer); resolve(); }
    };
    node.stdout!.on("data", onData);
    node.stderr!.on("data", onData);
    node.on("exit", (code) => { clearTimeout(timer); reject(new Error(`hardhat node exited (${code}):\n${out}`)); });
  });

  const admin = new Wallet(KEY0, new JsonRpcProvider(RPC, undefined, { cacheTimeout: -1 }));
  const L = artifact("KaushalCreditLedger");
  const E = artifact("TaskEscrow");
  ledger = (await (await new ContractFactory(L.abi, L.bytecode, admin).deploy(admin.address, 1_000_000)).waitForDeployment()) as Contract;
  escrow = (await (await new ContractFactory(E.abi, E.bytecode, admin).deploy(admin.address, await ledger.getAddress())).waitForDeployment()) as Contract;
  // Same wiring as contracts/scripts/deploy.ts, with account #0 as the backend operator.
  await (await ledger.getFunction("grantRole")(await ledger.getFunction("ISSUER_ROLE")(), admin.address)).wait();
  await (await ledger.getFunction("grantRole")(await ledger.getFunction("OPERATOR_ROLE")(), await escrow.getAddress())).wait();
  await (await escrow.getFunction("grantRole")(await escrow.getFunction("OPERATOR_ROLE")(), admin.address)).wait();
  await (await escrow.getFunction("grantRole")(await escrow.getFunction("ARBITER_ROLE")(), admin.address)).wait();
  addresses = { ledger: await ledger.getAddress(), escrow: await escrow.getAddress(), chainId: 31337 };
}, 120_000);

afterAll(() => {
  node?.kill();
});

function setup(operatorKey = KEY0) {
  const t = makeApp();
  const gateway = new EthersGateway({ ...t.ctx.config.chain, enabled: true, rpcUrl: RPC, operatorKey, pollMs: 100, txTimeoutMs: 30_000 }, addresses);
  const worker = new ChainWorker(t.db, gateway, { pollMs: 100, txTimeoutMs: 30_000 });
  return { t, gateway, worker };
}

const statuses = (t: ReturnType<typeof makeApp>) => all<{ status: string }>(t.db, "SELECT status FROM blockchain_transactions ORDER BY id").map((r) => r.status);
const act = (c: Client, id: string, action: string, note?: string) => c.post(`/api/tasks/${id}/actions`, { action, note });

describe("anchoring against a real chain", () => {
  it("mirrors issuance, escrow, release, refund and dispute resolution exactly", async () => {
    const { t, gateway, worker } = setup();
    await gateway.preflight();

    const client = await verifiedUser(t, "client");
    const provider = await verifiedUser(t, "provider");
    const listingId = (await createListing(provider, { priceKsc: 30 })).id;
    const request = async () => (await client.post("/api/tasks", { listingId })).body.task.id as string;

    const done = await request(); // completed -> RELEASE
    await act(provider, done, "accept"); await act(provider, done, "start"); await act(provider, done, "submit", "v1"); await act(client, done, "complete");
    const rejected = await request(); // -> REFUND
    await act(provider, rejected, "reject");
    const disputed = await request(); // -> RESOLVE_REFUND
    await act(provider, disputed, "accept"); await act(provider, disputed, "start"); await act(client, disputed, "dispute", "No progress");
    const admin = await adminClient(t);
    await admin.post(`/api/admin/disputes/${disputed}/resolve`, { outcome: "REFUND", note: "Provider stopped responding" });
    const held = await request(); // still in escrow

    const actions = all<{ action: string }>(t.db, "SELECT action FROM blockchain_transactions ORDER BY id").map((r) => r.action);
    expect(actions).toEqual(["ISSUE", "ISSUE", "CREATE_ESCROW", "RELEASE", "CREATE_ESCROW", "REFUND", "CREATE_ESCROW", "RESOLVE_REFUND", "CREATE_ESCROW"]);

    const r = await worker.drain();
    expect(r).toEqual({ confirmed: 9, last: "IDLE" });
    expect(statuses(t).every((s) => s === "CONFIRMED")).toBe(true);
    expect(all<{ tx_hash: string | null }>(t.db, "SELECT tx_hash FROM blockchain_transactions").every((x) => /^0x[0-9a-f]{64}$/.test(x.tx_hash ?? ""))).toBe(true);

    // On-chain balances equal the DB ledger.
    const dbBalance = (userId: string) => get<{ balance: number }>(t.db, "SELECT balance FROM ledger_accounts WHERE user_id = ?", [userId])!.balance;
    const L = ledger.getFunction("balanceOf");
    expect(Number(await L(chainAccountId(client.userId!)))).toBe(dbBalance(client.userId!)); // 100 - 30 - 30 held = 40
    expect(Number(await L(chainAccountId(provider.userId!)))).toBe(dbBalance(provider.userId!)); // 130
    const escrowDb = get<{ balance: number }>(t.db, "SELECT balance FROM ledger_accounts WHERE id = ?", [ESCROW_ACCOUNT_ID])!.balance;
    expect(Number(await L(await escrow.getFunction("ESCROW_ACCOUNT")()))).toBe(escrowDb); // 30
    expect(dbBalance(client.userId!)).toBe(40);
    void held;

    // The credits page shows the on-chain status.
    const history = await client.get("/api/credits/transactions");
    expect(history.body.items.every((i: { chainStatus: string }) => i.chainStatus === "CONFIRMED")).toBe(true);
  }, 120_000);

  it("does not double-apply after a crash between sending and recording the hash", async () => {
    const { t, gateway, worker } = setup();
    const u = await verifiedUser(t, "crashy"); // queues one ISSUE
    const row = get<{ action: "ISSUE"; payload: string }>(t.db, "SELECT action, payload FROM blockchain_transactions ORDER BY id DESC LIMIT 1")!;
    // Simulate: the transaction went out, then the process died before the hash was saved.
    const hash = await gateway.submit(row.action, JSON.parse(row.payload));
    await gateway.waitForReceipt(hash, 30_000);

    expect(await worker.drain()).toEqual({ confirmed: 1, last: "IDLE" });
    expect(Number(await ledger.getFunction("balanceOf")(chainAccountId(u.userId!)))).toBe(100); // not 200
  }, 60_000);

  it("fails while the ledger is paused and recovers after unpausing", async () => {
    const { t, worker } = setup();
    const owner = new Wallet(KEY0, new JsonRpcProvider(RPC, undefined, { cacheTimeout: -1 }));
    const pausable = ledger.connect(owner) as Contract;
    await (await pausable.getFunction("pause")()).wait();
    try {
      await verifiedUser(t, "paused");
      expect((await worker.drain()).last).toBe("FAILED");
      const head = get<{ status: string; last_error: string; attempts: number; id: number }>(t.db, "SELECT * FROM blockchain_transactions ORDER BY id LIMIT 1")!;
      expect(head).toMatchObject({ status: "FAILED", attempts: 1 });
      expect(head.last_error).toMatch(/EnforcedPause/);
      await (await pausable.getFunction("unpause")()).wait();
      retryNow(t.db, head.id);
      expect(await worker.drain()).toEqual({ confirmed: 1, last: "IDLE" });
    } finally {
      if (await ledger.getFunction("paused")()) await (await pausable.getFunction("unpause")()).wait();
    }
  }, 60_000);

  it("refuses to run with an operator that lacks the contract roles", async () => {
    const { gateway } = setup(KEY1);
    await expect(gateway.preflight()).rejects.toThrow(/missing: ledger ISSUER_ROLE, escrow OPERATOR_ROLE, escrow ARBITER_ROLE/);
  }, 30_000);
});
