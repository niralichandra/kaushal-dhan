import { readFileSync } from "node:fs";
import path from "node:path";
import { Contract, Interface, JsonRpcProvider, Wallet, getAddress, isError } from "ethers";
import type { ChainConfig } from "../config.js";

/**
 * Everything the anchoring worker needs from the chain. The worker only talks to this interface, so its
 * ordering/retry/recovery logic is testable without a node (see test/chain-worker.test.ts).
 */

export type ChainAction = "ISSUE" | "CREATE_ESCROW" | "RELEASE" | "REFUND" | "RESOLVE_RELEASE" | "RESOLVE_REFUND";

export interface IssuePayload { account: string; amount: number; kind: number; ref: string }
export interface CreateEscrowPayload { taskId: string; client: string; provider: string; amount: number }
export interface SettlePayload { taskId: string; releaseToProvider?: boolean }
export type Payload = IssuePayload | CreateEscrowPayload | SettlePayload;

export type AppliedState = { state: "APPLIED" } | { state: "NOT_APPLIED" } | { state: "CONFLICT"; reason: string };

export interface Receipt {
  hash: string;
  ok: boolean;
  blockNumber: number;
}

export interface ChainGateway {
  /** Verifies the deployment and roles; throws a descriptive error if the worker can't operate. */
  preflight(): Promise<void>;
  /** Has this outbox entry's effect already happened on-chain? (Makes retries and crash recovery safe.) */
  checkApplied(action: ChainAction, payload: Payload): Promise<AppliedState>;
  /** Sends the transaction and returns its hash without waiting for it to be mined. */
  submit(action: ChainAction, payload: Payload): Promise<string>;
  getReceipt(hash: string): Promise<Receipt | null>;
  /** True if the node still knows the transaction (pending or mined); false if it was dropped. */
  isKnown(hash: string): Promise<boolean>;
  /** Resolves with the receipt once mined (with the configured confirmations), or null on timeout. */
  waitForReceipt(hash: string, timeoutMs: number): Promise<Receipt | null>;
}

// Minimal human-readable ABIs, including custom errors so reverts decode to readable names.
const COMMON_ERRORS = [
  "error AccessControlUnauthorizedAccount(address account, bytes32 neededRole)",
  "error EnforcedPause()",
];
export const LEDGER_ABI = [
  "function ISSUER_ROLE() view returns (bytes32)",
  "function OPERATOR_ROLE() view returns (bytes32)",
  "function hasRole(bytes32 role, address account) view returns (bool)",
  "function referenceUsed(bytes32 ref) view returns (bool)",
  "function balanceOf(bytes32 account) view returns (uint256)",
  "function totalIssued() view returns (uint256)",
  "function issue(bytes32 account, uint256 amount, uint8 kind, bytes32 ref)",
  "error ZeroAccount()", "error ZeroAmount()", "error SameAccount()", "error ReferenceAlreadyUsed(bytes32 ref)",
  "error IssuanceCapExceeded(uint256 requested, uint256 remaining)",
  "error InsufficientBalance(bytes32 account, uint256 balance, uint256 required)", "error InvalidKind(uint8 kind)",
  ...COMMON_ERRORS,
];
export const ESCROW_ABI = [
  "function OPERATOR_ROLE() view returns (bytes32)",
  "function ARBITER_ROLE() view returns (bytes32)",
  "function ESCROW_ACCOUNT() view returns (bytes32)",
  "function hasRole(bytes32 role, address account) view returns (bool)",
  "function getEscrow(bytes32 taskId) view returns (tuple(bytes32 client, bytes32 provider, uint256 amount, uint8 status))",
  "function createEscrow(bytes32 taskId, bytes32 client, bytes32 provider, uint256 amount)",
  "function release(bytes32 taskId)",
  "function refund(bytes32 taskId)",
  "function resolveDispute(bytes32 taskId, bool releaseToProvider)",
  "error EscrowExists(bytes32 taskId)", "error EscrowNotHeld(bytes32 taskId, uint8 status)", "error InvalidParties()", "error ZeroAmount()",
  // The ledger's errors bubble up through escrow calls.
  "error InsufficientBalance(bytes32 account, uint256 balance, uint256 required)", "error ReferenceAlreadyUsed(bytes32 ref)",
  ...COMMON_ERRORS,
];

const ESCROW_STATUS = ["None", "Held", "Released", "Refunded"] as const;

type Call<A extends unknown[], R> = (...args: A) => Promise<R>;
type Send<A extends unknown[]> = (...args: A) => Promise<{ hash: string }>;

/** Typed views of the contract methods the worker uses (ethers' Contract is untyped). */
export interface LedgerContract {
  ISSUER_ROLE: Call<[], string>;
  OPERATOR_ROLE: Call<[], string>;
  hasRole: Call<[string, string], boolean>;
  referenceUsed: Call<[string], boolean>;
  balanceOf: Call<[string], bigint>;
  totalIssued: Call<[], bigint>;
  issue: Send<[string, number, number, string]>;
}
export interface EscrowContract {
  OPERATOR_ROLE: Call<[], string>;
  ARBITER_ROLE: Call<[], string>;
  ESCROW_ACCOUNT: Call<[], string>;
  hasRole: Call<[string, string], boolean>;
  getEscrow: Call<[string], { client: string; provider: string; amount: bigint; status: bigint }>;
  createEscrow: Send<[string, string, string, number]>;
  release: Send<[string]>;
  refund: Send<[string]>;
  resolveDispute: Send<[string, boolean]>;
}

export interface ChainAddresses { ledger: string; escrow: string; chainId?: number }

/** Contract addresses: explicit env overrides win, otherwise the file written by `npm run chain:deploy`. */
export function resolveAddresses(cfg: ChainConfig, cwd = process.cwd()): ChainAddresses {
  if (cfg.ledgerAddress && cfg.escrowAddress) return { ledger: getAddress(cfg.ledgerAddress), escrow: getAddress(cfg.escrowAddress) };
  const file = path.resolve(cwd, cfg.deploymentFile);
  let json: { chainId?: number; contracts?: { KaushalCreditLedger?: string; TaskEscrow?: string } };
  try {
    json = JSON.parse(readFileSync(file, "utf8"));
  } catch {
    throw new Error(`No contract deployment found at ${file}. Run \`npm run chain\` and \`npm run chain:deploy\`, or set CHAIN_LEDGER_ADDRESS and CHAIN_ESCROW_ADDRESS.`);
  }
  const ledger = cfg.ledgerAddress ?? json.contracts?.KaushalCreditLedger;
  const escrow = cfg.escrowAddress ?? json.contracts?.TaskEscrow;
  if (!ledger || !escrow) throw new Error(`Deployment file ${file} is missing contract addresses.`);
  return { ledger: getAddress(ledger), escrow: getAddress(escrow), chainId: json.chainId };
}

// Every custom error either contract can raise, for decoding raw revert data.
const ERRORS = new Interface([...new Set([...LEDGER_ABI, ...ESCROW_ABI].filter((f) => f.startsWith("error ")))]);

/** Turns ethers/contract errors into one readable line (decoded custom error when possible). */
export function describeChainError(err: unknown): string {
  const e = err as { revert?: { name: string; args: unknown[] } | null; data?: unknown; shortMessage?: string; code?: string; message?: string };
  if (e?.revert?.name) return `Reverted: ${e.revert.name}(${e.revert.args.map(String).join(", ")})`;
  // ethers v6 leaves `revert` null when the revert happens during gas estimation; decode the raw data ourselves.
  if (typeof e?.data === "string" && /^0x[0-9a-fA-F]{8}/.test(e.data)) {
    try {
      const parsed = ERRORS.parseError(e.data);
      if (parsed) return `Reverted: ${parsed.name}(${parsed.args.map(String).join(", ")})`;
    } catch { /* unknown selector: fall through */ }
  }
  if (isError(err, "CALL_EXCEPTION")) return `Reverted: ${e.shortMessage ?? "call exception"}`;
  if (e?.code === "ECONNREFUSED" || isError(err, "NETWORK_ERROR") || /ECONNREFUSED|fetch failed/i.test(e?.message ?? "")) {
    return "RPC node unreachable";
  }
  return (e?.shortMessage ?? e?.message ?? String(err)).slice(0, 500);
}

export class EthersGateway implements ChainGateway {
  readonly provider: JsonRpcProvider;
  readonly wallet: Wallet;
  readonly ledger: LedgerContract;
  readonly escrow: EscrowContract;

  constructor(private readonly cfg: ChainConfig, readonly addresses: ChainAddresses) {
    if (!cfg.operatorKey) throw new Error("CHAIN_OPERATOR_KEY is required when CHAIN_ENABLED=true.");
    // cacheTimeout -1: ethers otherwise caches identical RPC results for 250 ms, which hands back-to-back
    // transactions the same (stale) nonce.
    this.provider = new JsonRpcProvider(cfg.rpcUrl, undefined, { cacheTimeout: -1 });
    this.provider.pollingInterval = Math.min(1000, cfg.pollMs);
    this.wallet = new Wallet(cfg.operatorKey, this.provider);
    this.ledger = new Contract(addresses.ledger, LEDGER_ABI, this.wallet) as unknown as LedgerContract;
    this.escrow = new Contract(addresses.escrow, ESCROW_ABI, this.wallet) as unknown as EscrowContract;
  }

  get operatorAddress(): string {
    return this.wallet.address;
  }

  async preflight(): Promise<void> {
    const network = await this.provider.getNetwork();
    if (this.addresses.chainId !== undefined && Number(network.chainId) !== this.addresses.chainId) {
      throw new Error(`Connected to chain ${network.chainId}, but the deployment file is for chain ${this.addresses.chainId}.`);
    }
    for (const [name, addr] of [["KaushalCreditLedger", this.addresses.ledger], ["TaskEscrow", this.addresses.escrow]] as const) {
      if ((await this.provider.getCode(addr)) === "0x") {
        throw new Error(`No ${name} contract at ${addr} on chain ${network.chainId} (was the local node restarted? redeploy with \`npm run chain:deploy\`).`);
      }
    }
    const op = this.wallet.address;
    const missing: string[] = [];
    if (!(await this.ledger.hasRole(await this.ledger.ISSUER_ROLE(), op))) missing.push("ledger ISSUER_ROLE");
    if (!(await this.escrow.hasRole(await this.escrow.OPERATOR_ROLE(), op))) missing.push("escrow OPERATOR_ROLE");
    if (!(await this.escrow.hasRole(await this.escrow.ARBITER_ROLE(), op))) missing.push("escrow ARBITER_ROLE");
    if (!(await this.ledger.hasRole(await this.ledger.OPERATOR_ROLE(), this.addresses.escrow))) missing.push("ledger OPERATOR_ROLE for the escrow contract");
    if (missing.length) throw new Error(`Operator ${op} is missing: ${missing.join(", ")}. Redeploy with OPERATOR_ADDRESS=${op}.`);
  }

  async checkApplied(action: ChainAction, payload: Payload): Promise<AppliedState> {
    if (action === "ISSUE") {
      return (await this.ledger.referenceUsed((payload as IssuePayload).ref)) ? { state: "APPLIED" } : { state: "NOT_APPLIED" };
    }
    const p = payload as CreateEscrowPayload & SettlePayload;
    const e = await this.escrow.getEscrow(p.taskId);
    const status = ESCROW_STATUS[Number(e.status)] ?? "None";
    if (action === "CREATE_ESCROW") {
      if (status === "None") return { state: "NOT_APPLIED" };
      const same = e.client === p.client && e.provider === p.provider && BigInt(e.amount) === BigInt(p.amount);
      return same ? { state: "APPLIED" } : { state: "CONFLICT", reason: "an escrow with different parties or amount already exists for this task" };
    }
    const wantReleased = action === "RELEASE" || action === "RESOLVE_RELEASE";
    if (status === "Held") return { state: "NOT_APPLIED" };
    if (status === (wantReleased ? "Released" : "Refunded")) return { state: "APPLIED" };
    return { state: "CONFLICT", reason: `escrow is ${status} on-chain but the ledger says it was ${wantReleased ? "released" : "refunded"}` };
  }

  async submit(action: ChainAction, payload: Payload): Promise<string> {
    let tx: { hash: string };
    switch (action) {
      case "ISSUE": {
        const p = payload as IssuePayload;
        tx = await this.ledger.issue(p.account, p.amount, p.kind, p.ref);
        break;
      }
      case "CREATE_ESCROW": {
        const p = payload as CreateEscrowPayload;
        tx = await this.escrow.createEscrow(p.taskId, p.client, p.provider, p.amount);
        break;
      }
      case "RELEASE": tx = await this.escrow.release((payload as SettlePayload).taskId); break;
      case "REFUND": tx = await this.escrow.refund((payload as SettlePayload).taskId); break;
      case "RESOLVE_RELEASE": tx = await this.escrow.resolveDispute((payload as SettlePayload).taskId, true); break;
      case "RESOLVE_REFUND": tx = await this.escrow.resolveDispute((payload as SettlePayload).taskId, false); break;
    }
    return tx.hash;
  }

  async getReceipt(hash: string): Promise<Receipt | null> {
    const r = await this.provider.getTransactionReceipt(hash);
    if (!r) return null;
    if ((await r.confirmations()) < this.cfg.confirmations) return null;
    return { hash, ok: r.status === 1, blockNumber: r.blockNumber };
  }

  async isKnown(hash: string): Promise<boolean> {
    return (await this.provider.getTransaction(hash)) !== null;
  }

  async waitForReceipt(hash: string, timeoutMs: number): Promise<Receipt | null> {
    try {
      const r = await this.provider.waitForTransaction(hash, this.cfg.confirmations, timeoutMs);
      return r ? { hash, ok: r.status === 1, blockNumber: r.blockNumber } : null;
    } catch (err) {
      if (isError(err, "TIMEOUT")) return null;
      throw err;
    }
  }
}
