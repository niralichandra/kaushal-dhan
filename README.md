# Kaushal Dhan

A skill-based social network and credit economy. Members offer services, and other members pay for them in
**Kaushal Credits (KSC)**, a platform utility credit with no monetary value. Payment is held in escrow
until the work is accepted. An SQLite double-entry ledger is the source of truth, and it is mirrored to
EVM smart contracts as a tamper-evident public record.

- Design and economics: [`IMPLEMENTATION_PLAN.md`](IMPLEMENTATION_PLAN.md)
- Initial audit, risks and security requirements: [`PROJECT_AUDIT.md`](PROJECT_AUDIT.md)

## Current status

| Workspace | State |
|---|---|
| `contracts/` | **Implemented and tested.** `KaushalCreditLedger` and `TaskEscrow`, with a local deploy script. |
| `server/` | **Implemented and tested** (plan modules 3–10): auth, profiles, marketplace, credit ledger, tasks/escrow/disputes/reviews, notifications, admin, and the blockchain anchoring worker. |
| `web/` | **Implemented and tested** (plan module 11): browse/search, listings, booking with escrow, task workflow, disputes, reviews, credits, profiles & skills, settings, wallet linking, notifications, admin console. Light and dark themes, responsive down to phone width. |

All root scripts (`npm test`, `npm run typecheck`, `npm run build`) cover every workspace.

## Requirements

- Node.js ≥ 22.13 (developed on Node 24; Hardhat 2 prints an "unsupported Node version" warning there, which is harmless)
- npm ≥ 10 (workspaces)

## Getting started

```bash
npm install                 # installs all workspaces into one shared node_modules
npm run test:contracts      # compile + run the contract test suite
npm run test:server         # API tests (in-memory SQLite) + chain end-to-end tests on a throwaway Hardhat node
npm run test:web            # UI tests (Vitest + Testing Library, API mocked)
```

### Run the API

```bash
cp server/.env.example server/.env   # optional; every setting has a local default
npm run db:seed:demo        # schema, categories, admin (ADMIN_EMAIL/ADMIN_PASSWORD) + 3 demo users
npm run dev:server          # http://localhost:4000 — emails are printed to the console until SMTP is set up
npm run dev:web             # http://localhost:5173 — proxies /api to the server, so cookies are same-origin
```

To try the production build instead of the dev server: `npm run build -w web && npm run preview -w web`
(http://localhost:4173, also proxied to the API).

Demo users: `asha@`, `ravi@`, `meera@demo.kaushal.local`, password `demo-password-123`, 100 KSC each.

### Send real email

Set `SMTP_HOST`, `SMTP_PORT`, `SMTP_USER`, `SMTP_PASS` and `MAIL_FROM` in `server/.env` (provider examples are in
`server/.env.example`), then check them with `npm run mail:test -- you@example.com` and restart the API. Set
`APP_URL` to the site's public address when you deploy: the links in emails are built from it.

### API overview

All routes are under `/api`. State-changing requests with a session must send the `X-CSRF-Token` header
(returned by login/register/`GET /auth/me`, and also set in the readable `kd_csrf` cookie).

| Area | Endpoints |
|---|---|
| Auth | `POST /auth/register`, `/auth/login`, `/auth/logout`, `/auth/verify-email`, `/auth/resend-verification`, `/auth/password/forgot`, `/auth/password/reset`, `/auth/password/change`, `GET /auth/me` |
| Wallet | `POST /auth/wallet/challenge`, `/auth/wallet/link`, `/auth/wallet/login`, `DELETE /auth/wallet` |
| Profiles | `GET /users/:id`, `PATCH /me/profile`, `PUT /me/skills`, `GET /skills?q=` |
| Marketplace | `GET /categories`, `GET /listings?q=&category=&skill=&minPrice=&maxPrice=&sort=`, `GET/PATCH /listings/:id`, `POST /listings` |
| Credits | `GET /credits/balance`, `GET /credits/transactions` |
| Tasks | `POST /tasks` (optional `Idempotency-Key` header), `GET /tasks`, `GET /tasks/:id`, `POST /tasks/:id/actions` (`accept`, `reject`, `start`, `submit`, `complete`, `request_revision`, `cancel`, `dispute`), `POST /tasks/:id/reviews` |
| Notifications | `GET /notifications`, `POST /notifications/:id/read`, `POST /notifications/read-all` |
| Admin | `GET /admin/stats`, `GET/PATCH /admin/users[/:id]`, `POST /admin/grants`, `GET /admin/disputes`, `POST /admin/disputes/:taskId/resolve`, `GET /admin/audit`, `GET /admin/chain`, `POST /admin/chain/:id/retry` |

### Anchor the ledger on a local chain

The SQLite ledger is authoritative; every credit movement is also queued in `blockchain_transactions`
and, when anchoring is enabled, mirrored to the contracts by a worker inside the API process.

```bash
npm run chain               # terminal 1: local Hardhat node on http://127.0.0.1:8545
npm run chain:deploy        # deploy + wire roles, writes contracts/deployments/localhost.json
# server/.env: CHAIN_ENABLED=true (the .env.example operator key is Hardhat's public test account #0)
npm run dev:server          # logs "[chain] #1 ISSUE confirmed in block …"
```

How the worker behaves:

- **In order.** Only the oldest unconfirmed entry is processed; a failing entry blocks the ones behind it
  (an escrow must exist before it can be released). Failures retry with exponential backoff (2 s → 5 min).
- **Exactly once.** Before each submission it checks on-chain state (reference used / escrow status) and
  confirms without sending if the effect is already there. The tx hash is saved before waiting, so a
  crash or restart is reconciled from the receipt; the contracts also reject reused references.
- **Preflight.** On start (and after failures) it checks the chain ID, that both contracts exist, and that
  the operator holds `ISSUER_ROLE`, `OPERATOR_ROLE` and `ARBITER_ROLE`, and says exactly what is missing.
- **Visible.** The Credits page shows each entry as Queued / On-chain / Retrying; the admin console shows
  the entry the queue is waiting on, its decoded error (e.g. `EnforcedPause()`) and a *Retry now* button.
- **Local node restarted?** Hardhat keeps no state. Redeploy, then `npm run chain:resync -- --yes` to
  replay the whole ledger onto the fresh chain (safe on any chain thanks to the on-chain checks).
- Run one worker per database.

The deploy script refuses any network other than `localhost`/`hardhat`. It reads these optional
environment variables. They are not loaded from a `.env` file, so set them in your shell:

| Variable | Default | Meaning |
|---|---|---|
| `OPERATOR_ADDRESS` | deployer account | Backend operator: gets `ISSUER_ROLE` on the ledger and `OPERATOR_ROLE` + `ARBITER_ROLE` on the escrow |
| `ISSUANCE_CAP_KSC` | `1000000` | Global cap on credits ever issued (positive integer) |
| `CHAIN_RPC_URL` | `http://127.0.0.1:8545` | RPC URL for the `localhost` network |

Worker settings (`server/.env`): `CHAIN_ENABLED`, `CHAIN_RPC_URL`, `CHAIN_OPERATOR_KEY`,
`CHAIN_DEPLOYMENT_FILE` or `CHAIN_LEDGER_ADDRESS` + `CHAIN_ESCROW_ADDRESS`, `CHAIN_POLL_MS`,
`CHAIN_CONFIRMATIONS`, `CHAIN_TX_TIMEOUT_MS` — documented in `server/.env.example`.

## Contracts at a glance

**`KaushalCreditLedger`**: a restricted ledger, deliberately *not* ERC-20. It has no user-callable transfer.

- Accounts are opaque `bytes32` IDs, `keccak256("kaushal:user:" + userId)`, so no personal data is stored on-chain.
- `issue` (`ISSUER_ROLE`): starter or admin grants, bounded by `issuanceCap`.
- `move` (`OPERATOR_ROLE`, granted only to `TaskEscrow`): the only way credits change hands.
- Every operation carries a unique reference ID, and a reused one reverts. This makes off-chain retries safe.
- The admin can pause it, which also freezes all escrow settlement.

**`TaskEscrow`**: a per-task escrow, `None → Held → Released | Refunded`, settled exactly once.

- `createEscrow`, `release` and `refund` are called by the backend (`OPERATOR_ROLE`).
- `resolveDispute` is called by a human arbiter (`ARBITER_ROLE`). The contract never judges work quality.
- It rejects self-dealing, zero amounts, duplicate task IDs, and the escrow pool account as a party.

## Repository layout

```
contracts/   Solidity 0.8.24 + Hardhat 2 + OpenZeppelin 5
  contracts/   KaushalCreditLedger.sol, TaskEscrow.sol
  scripts/     deploy.ts (local networks only)
  test/        KaushalCredit.test.ts
server/      Express 5 + node:sqlite API
  src/db/      schema migrations, transaction helper, seed
  src/modules/ auth, profiles, listings, ledger, tasks, notifications, admin
  src/chain/   anchoring worker, ethers gateway, resync script
  test/        Vitest + supertest suites
web/         React 18 + Vite + React Router, hand-written CSS design tokens
  src/api/     typed fetch client (CSRF, errors) and endpoint functions
  src/pages/   one file per area (auth, browse, listings, tasks, account, admin)
  test/        Vitest + Testing Library
```
