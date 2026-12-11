import { beforeEach, describe, expect, it } from "vitest";
import { all, get } from "../src/db/index.js";
import {
  issueAdminGrant, issueStarterGrant, ledgerSum, refundEscrow, releaseEscrow, reserve, totalIssued,
} from "../src/modules/ledger/service.js";
import { createUser } from "../src/modules/auth/routes.js";
import { adminClient, makeApp, verifiedUser } from "./helpers.js";

describe("ledger service", () => {
  let t: ReturnType<typeof makeApp>;
  let alice: string;
  let bob: string;

  beforeEach(async () => {
    t = makeApp({ issuanceCap: 250, adminGrantMax: 100 });
    alice = await createUser(t.db, { email: "alice@example.com", password: "correct-horse-battery", displayName: "Alice", verified: true });
    bob = await createUser(t.db, { email: "bob@example.com", password: "correct-horse-battery", displayName: "Bob", verified: true });
  });

  it("issues the starter grant idempotently", () => {
    const a = issueStarterGrant(t.db, t.ctx.config, alice);
    const b = issueStarterGrant(t.db, t.ctx.config, alice);
    expect(b).toEqual({ id: a.id, duplicate: true });
    expect(totalIssued(t.db)).toBe(100);
  });

  it("enforces the per-grant maximum and the global issuance cap", () => {
    expect(() => issueAdminGrant(t.db, t.ctx.config, bob, alice, 101, "too much")).toThrow(/may not exceed/);
    issueStarterGrant(t.db, t.ctx.config, alice);
    issueStarterGrant(t.db, t.ctx.config, bob);
    expect(() => issueAdminGrant(t.db, t.ctx.config, bob, alice, 51, "over cap")).toThrow(/cap reached/);
    issueAdminGrant(t.db, t.ctx.config, bob, alice, 50, "exactly at cap");
    expect(totalIssued(t.db)).toBe(250);
    expect(ledgerSum(t.db)).toBe(0);
  });

  it("settles an escrow exactly once and rolls back failed operations completely", () => {
    issueStarterGrant(t.db, t.ctx.config, alice);
    // a task row is needed for the escrow foreign key
    t.db.exec(`INSERT INTO listings (id, provider_id, category_id, title, description, price_ksc, delivery_days, created_at, updated_at)
               VALUES ('l1', '${bob}', 1, 'x', 'x', 10, 1, '', '')`);
    t.db.exec(`INSERT INTO tasks (id, listing_id, client_id, provider_id, title, scope, price_ksc, status, created_at, updated_at)
               VALUES ('t1', 'l1', '${alice}', '${bob}', 'x', 'x', 40, 'REQUESTED', '', '')`);
    reserve(t.db, { taskId: "t1", clientId: alice, providerId: bob, amount: 40 });
    releaseEscrow(t.db, "t1", alice);
    expect(() => refundEscrow(t.db, "t1", alice)).toThrow(/already been settled/);
    expect(() => releaseEscrow(t.db, "t1", alice)).toThrow(/already been settled/);

    const types = all<{ type: string }>(t.db, "SELECT type FROM credit_transactions ORDER BY rowid").map((r) => r.type);
    expect(types).toEqual(["ISSUANCE_STARTER", "ESCROW_RESERVE", "ESCROW_RELEASE"]);
    expect(get<{ n: number }>(t.db, "SELECT COUNT(*) AS n FROM blockchain_transactions")!.n).toBe(3);
    expect(ledgerSum(t.db)).toBe(0);
  });

  it("rejects overdrafts at the database level", () => {
    expect(() => t.db.exec(`UPDATE ledger_accounts SET balance = -1 WHERE user_id = '${alice}'`)).toThrow(/CHECK constraint/);
  });
});

describe("admin API", () => {
  let t: ReturnType<typeof makeApp>;
  beforeEach(() => {
    t = makeApp();
  });

  it("is forbidden to non-admins", async () => {
    const u = await verifiedUser(t);
    expect((await u.get("/api/admin/stats")).status).toBe(403);
  });

  it("grants credits with a reason and records them in the audit log", async () => {
    const admin = await adminClient(t);
    const u = await verifiedUser(t);
    expect((await admin.post("/api/admin/grants", { userId: u.userId, amount: 50 })).status).toBe(400);
    expect((await admin.post("/api/admin/grants", { userId: u.userId, amount: 5000, reason: "Too generous" })).status).toBe(400);
    expect((await admin.post("/api/admin/grants", { userId: u.userId, amount: 50, reason: "Community event prize" })).status).toBe(201);
    expect((await u.get("/api/credits/balance")).body.balance).toMatchObject({ available: 150, promotional: 150 });

    const audit = await admin.get("/api/admin/audit");
    expect(audit.body.items[0]).toMatchObject({ action: "CREDITS_GRANTED", target: u.userId, data: { amount: 50 } });
    const stats = await admin.get("/api/admin/stats");
    expect(stats.body.credits).toMatchObject({ totalIssued: 150, ledgerBalanced: true });
  });

  it("does not let admins grant credits to themselves", async () => {
    const admin = await adminClient(t);
    const res = await admin.post("/api/admin/grants", { userId: admin.userId, amount: 50, reason: "Treating myself" });
    expect(res.status).toBe(403);
    expect((await admin.get("/api/credits/balance")).body.balance.available).toBe(0);
  });

  it("suspends users, ending their sessions and blocking login", async () => {
    const admin = await adminClient(t);
    const u = await verifiedUser(t, "suspendme");
    expect((await admin.patch(`/api/admin/users/${u.userId}`, { status: "SUSPENDED" })).status).toBe(200);
    expect((await u.get("/api/auth/me")).status).toBe(401);
    expect((await admin.patch(`/api/admin/users/${admin.userId}`, { role: "USER" })).status).toBe(400);
    const list = await admin.get("/api/admin/users?q=suspendme");
    expect(list.body.items[0]).toMatchObject({ status: "SUSPENDED", emailVerified: true, availableKsc: 100 });
  });
});
