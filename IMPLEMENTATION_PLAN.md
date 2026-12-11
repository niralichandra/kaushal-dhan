# Kaushal Dhan — Implementation Plan

## 1. Stack decisions

| Layer | Choice | Why |
|---|---|---|
| Repo layout | npm workspaces: `contracts/`, `server/`, `web/` | One install, shared `node_modules` (disk is tight) |
| Smart contracts | Solidity 0.8.24, Hardhat 2, OpenZeppelin 5 | Mature local EVM tooling and audited libraries |
| Backend | Node 24, Express 5, TypeScript (run with `tsx`) | Small, well-understood, easy to test with supertest |
| Database | SQLite via built-in `node:sqlite` | No DB server/Docker available locally; real ACID transactions; portable SQL |
| Validation | `zod` | Single schema per endpoint, typed results |
| Frontend | React 18 + Vite + TypeScript + React Router | Fast local dev, no framework lock-in |
| Styling | Hand-written CSS design tokens (no UI kit) | Consistent, light, avoids "generic dashboard" look |
| Tests | Hardhat/Mocha (contracts), Vitest + supertest (server), Vitest + Testing Library (web) | Standard per layer |

Alternatives considered: PostgreSQL + Prisma (rejected: no server available locally; can be adopted later
because the schema uses plain SQL); Next.js (rejected: unnecessary SSR complexity for an authenticated app);
Hardhat 3 (rejected for now: ecosystem plugins still moving; Hardhat 2 toolbox is stable).

## 2. Credit (KSC) economic design

KSC is a **platform utility credit with no monetary value**. It cannot be bought, sold, withdrawn or
transferred between users except through task escrow. No purchase, exchange or trading features.

### Ledger model

Double-entry: every movement is one `credit_transactions` row with a `from_account` and `to_account`.

| Account kind | Owner | Notes |
|---|---|---|
| `USER` | one per user | Available balance. DB `CHECK (balance >= 0)` makes overdraft impossible |
| `ESCROW` | system (single) | Holds reserved credits for all open tasks |
| `ISSUANCE` | system (single) | Source of newly issued credits; goes negative. `-balance` = total issued |

Invariant (tested): the sum of all account balances is always 0.

### Transaction types

| Type | From → To | Trigger |
|---|---|---|
| `ISSUANCE_STARTER` | ISSUANCE → USER | Once per user, on email verification |
| `ISSUANCE_ADMIN` | ISSUANCE → USER | Admin grant, with mandatory reason, per-grant cap, audited; never to oneself |
| `ESCROW_RESERVE` | USER(client) → ESCROW | Client requests a service |
| `ESCROW_RELEASE` | ESCROW → USER(provider) | Client accepts delivery or leaves it unanswered for 7 days, or admin resolves dispute for provider |
| `ESCROW_REFUND` | ESCROW → USER(client) | Rejection, cancellation, or admin resolves dispute for client |

### Issuance policy (controlled supply)

- No credits are created on registration.
- `STARTER_GRANT_KSC` (default 100) once per user after email verification; idempotency key `starter:<userId>`.
- Admin grants: max `ADMIN_GRANT_MAX_KSC` (default 1000) per grant, reason required, audit-logged.
- Global cap `ISSUANCE_CAP_KSC` (default 1,000,000), enforced in the DB and in the smart contract.
- Known limitation: the starter grant is sybil-able with many email addresses; documented, mitigated by cap
  and rate limits. The admin panel shows total issuance per type.

### Per-user breakdown shown in UI

available (USER balance), reserved (HELD escrows as client), pending incoming (HELD escrows as provider),
earned (releases received), spent (releases paid), refunded, promotional (issuance received). Purchased = not supported.

### Double-spend / duplicate-payment protection

- All balance changes run in `BEGIN IMMEDIATE` transactions (SQLite serialises writers).
- `balance >= 0` constraint on user accounts.
- `credit_transactions.idempotency_key` is UNIQUE (`reserve:<task>`, `release:<task>`, `refund:<task>`).
- Escrow row state `HELD → RELEASED | REFUNDED` changes only with `WHERE status = 'HELD'`.
- Task creation accepts an `Idempotency-Key` header; a repeated key returns the original task.

## 3. Task lifecycle

```
REQUESTED ──provider accept──▶ ACCEPTED ──provider start──▶ IN_PROGRESS ──provider submit──▶ SUBMITTED ──client accept──▶ COMPLETED
    │                              │                            │   ▲                           │
    ├─provider reject─▶ REJECTED   ├─either cancel─▶ CANCELLED  │   └──client request revision──┤
    └─client cancel──▶ CANCELLED   │                            ├─provider cancel─▶ CANCELLED   │
                                   │                            └─either dispute─▶ DISPUTED ◀───┘ client dispute
                                                                                     │
                                         admin resolves ─▶ COMPLETED (release) or CANCELLED (refund)
```

- Credits are reserved when the task is requested (client has agreed to the listing's terms and price).
- REJECTED / CANCELLED → refund. COMPLETED → release. Exactly once.
- Price, provider and scope are copied from the listing server-side; the client cannot set the price.
- Every transition is checked against (current status, actor role on this task) and applied with
  `UPDATE … WHERE status = <expected>` (optimistic concurrency). Every transition writes a `task_events` row.
- Providers cannot complete their own tasks; clients cannot request their own listings.
- A delivery the client leaves unanswered for 7 days is completed automatically and the provider is paid (hourly
  job; a revision restarts the period; held while the provider is suspended). The client is reminded once per
  delivery after 5 days, in the app and by email. Nothing is released without that reminder: if it is late (server
  downtime), it is sent on the next run and the release moves to at least 2 days after it.
- Disputes are **admin-mediated**: an admin reads both sides and chooses release or refund (full amount).
  No contract attempts to judge subjective work quality. An admin who is a party to the task cannot resolve it.
- Milestones: out of scope for v1 (single deliverable per task); documented.

## 4. Blockchain design

The **database ledger is authoritative for the application**; the chain is an **append-only, tamper-evident
public mirror** written through an outbox:

1. A ledger operation commits in the DB and, in the same transaction, inserts a `blockchain_transactions`
   row with status `QUEUED`.
2. A background worker (enabled with `CHAIN_ENABLED=true`) submits queued rows in order, records the
   tx hash (`SUBMITTED`), waits for the receipt and marks `CONFIRMED` (block number) or `FAILED` (error, retry).
3. Contracts reject reused reference IDs, so retries cannot double-apply.

Contracts:

- **KaushalCreditLedger**: balances keyed by `bytes32` account ID = `keccak256("kaushal:user:" + userId)`
  (random UUID; no PII on-chain). Restricted design, **not ERC-20**: credits cannot be transferred freely,
  because KSC is not meant to leave the platform. `ISSUER_ROLE` issues within a global cap; `OPERATOR_ROLE`
  (granted only to the escrow contract) moves balances. Pausable by admin.
- **TaskEscrow**: per-task escrow `None → Held → Released | Refunded`. Backend `OPERATOR_ROLE` creates,
  releases and refunds; `ARBITER_ROLE` resolves disputes. Reentrancy-guarded, emits events.
- **Reputation**: evaluated and **kept off-chain** (reviews contain free text and personal opinions; on-chain
  storage adds cost and privacy risk without meaningful verification benefit at prototype scale).

Wallets: users may link an EVM wallet (signature over a single-use challenge) and later log in with it.
Wallets are an identity method; balances are custodial. No seed phrases or private keys are ever requested.

## 5. Module order

| # | Module | Verification |
|---|---|---|
| 1 | Scaffolding, env examples | `npm install` succeeds |
| 2 | Contracts + tests | `npm run test:contracts` |
| 3 | Server foundation (DB, errors, security) | unit tests |
| 4 | Auth (A) | auth tests |
| 5 | Profiles (B) | profile tests |
| 6 | Marketplace (C) | listing/search tests |
| 7 | Ledger (Phase 3) | ledger invariant tests |
| 8 | Tasks/escrow/disputes/reviews (D) | lifecycle + full workflow tests |
| 9 | Chain anchoring (Phase 4) | local-chain end-to-end check |
| 10 | Admin | admin tests |
| 11 | Frontend | web tests + production build |
| 12 | Docs + final audit | all suites + build |
