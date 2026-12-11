# Kaushal Dhan — Project Audit

Audit date: 2026-10-23

## 0. Summary

**There is no existing project.** The local working directory `E:\kaushaldhan` was empty, and the
reference repository `https://github.com/niralichandra/project-5` is an **empty repository**
(no commits, no branches with content). It was cloned into the working directory purely to obtain
the git remote configuration; nothing was committed, pushed or changed on the remote.

Consequently every audit category below is "not present", and the project must be built from scratch.
The rule "do not create a new project from scratch if a usable project already exists" does not apply,
because no usable project exists.

## 1. Existing architecture

| Area | Finding |
|---|---|
| Frontend framework / entry points | None |
| Backend framework / API routes | None |
| Database technology / schemas | None |
| Authentication / authorization | None |
| Blockchain integration | None |
| Smart contracts | None |
| Wallet connection | None |
| Profiles / skills | None |
| Marketplace / transactions | None |
| Styling system / UI components | None |
| Environment variables / config | None (no `.env` files exist, so none can be overwritten) |
| Tests / build scripts | None |
| Git status | Branch `main`, no commits yet, remote `origin` → `niralichandra/project-5` |

### Local environment (relevant to stack choice)

| Tool | Status |
|---|---|
| Node.js | v24.14.0 |
| npm / pnpm | 11.9.0 / 10.33.0 |
| Python | 3.13 |
| git | 2.55 |
| Docker | **not installed** |
| PostgreSQL / MongoDB | **not installed** |
| Free disk on `E:` | **~6 GB (97% used)** — dependency footprint must stay modest |

## 2. Implemented features

None.

## 3. Partially implemented features

None.

## 4. Missing features

Everything in the product specification: authentication (email + wallet signature), roles, profiles,
skill marketplace and search, task lifecycle, KSC credit ledger with escrow, smart contracts,
wallet UI, notifications, disputes, reviews, administration, tests and documentation.

## 5. Bugs and technical risks

| Risk | Impact | Mitigation |
|---|---|---|
| No database server or Docker available | Cannot run PostgreSQL/MongoDB locally | Use embedded SQLite via Node 24's built-in `node:sqlite` (no native build, no server). Schema kept portable to PostgreSQL. |
| `node:sqlite` is flagged "release candidate" in Node 24 | Prints an experimental warning; API could shift in future Node majors | Wrap all DB access in one small module (`server/src/db`) so a swap to `better-sqlite3`/PostgreSQL is localised. |
| Low disk space (~6 GB) | `npm install` for Hardhat toolbox + Vite may fail if space drops | Use one npm workspace (shared `node_modules`), avoid heavy optional tooling. |
| Hardhat 2 on Node 24 | Hardhat 2 prints an "unsupported Node version" warning | Verified by running the contract test suite; documented. |
| Empty remote repo | User pushes manually; first push creates history | No git history was created by the agent. |

## 6. Security issues

No existing code, so no existing vulnerabilities. Security requirements to be designed in from the start:

- Passwords hashed with `scrypt` (Node built-in), never stored in plaintext.
- Opaque, hashed, server-side sessions in `httpOnly` cookies; CSRF token on all state-changing requests; Origin check.
- Wallet login only via signature over a server-issued, single-use, expiring challenge.
- All prices, balances, user IDs and task statuses derived server-side; frontend values are never trusted.
- Financial operations inside DB transactions, with idempotency keys and a non-negative balance constraint.
- Smart contracts: role-based access control, no public minting, duplicate-reference protection, reentrancy guard.
- No private keys in source; operator key read from a git-ignored `.env`.
- No PII on-chain: users are represented on-chain by a salted hash of their random user ID.

## 7. Recommended implementation sequence

1. Workspace scaffolding, `.gitignore`, `.env.example` files.
2. Smart contracts + contract tests (ledger and escrow rules must be fixed first, because the
   off-chain ledger mirrors them).
3. Backend foundation: config, DB + migrations, error handling, validation, security middleware.
4. Authentication (email/password, verification, reset, sessions, roles, wallet challenge).
5. Profiles and skills.
6. Categories, listings, search.
7. Credit ledger (issuance policy, balances, history).
8. Tasks + escrow lifecycle, disputes, reviews, notifications.
9. Blockchain anchoring (outbox worker → contracts).
10. Admin API.
11. Frontend screens.
12. Tests across all layers, then documentation and final verification.

## 8. Files that need modification

None exist. All files are new; see `IMPLEMENTATION_PLAN.md` for the planned layout.

## 9. Dependencies that need installation

Installed via a single `npm install` at the repository root (npm workspaces):

- **contracts**: `hardhat`, `@nomicfoundation/hardhat-toolbox`, `@openzeppelin/contracts`
- **server**: `express`, `helmet`, `express-rate-limit`, `cookie-parser`, `zod`, `ethers`, `dotenv`;
  dev: `typescript`, `tsx`, `vitest`, `supertest`, type packages
- **web**: `react`, `react-dom`, `react-router-dom`, `ethers`; dev: `vite`, `@vitejs/plugin-react`,
  `typescript`, `vitest`, `@testing-library/react`, `jsdom`

No global installs, Docker images or database servers are required.

## 10. Commands required to run locally

Current, verified commands are in `README.md` (only the contract commands work today, because `server/` and
`web/` are not yet implemented). Target outline once all modules exist:

```bash
npm install
npm run db:seed          # create schema, categories, admin + demo data
npm run dev:server       # API on http://localhost:4000
npm run dev:web          # UI on http://localhost:5173
# optional on-chain anchoring:
npm run chain            # local Hardhat node
npm run chain:deploy     # deploy contracts to it
```
