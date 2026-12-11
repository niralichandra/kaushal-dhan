import type { Request, Response } from "express";
import { beforeEach, describe, expect, it } from "vitest";
import { loadConfig } from "../src/config.js";
import { all, get, run } from "../src/db/index.js";
import { purgeExpired } from "../src/db/maintenance.js";
import { csrfCheck } from "../src/middleware/security.js";
import { createUser } from "../src/modules/auth/routes.js";
import { ledgerSum } from "../src/modules/ledger/service.js";
import { adminClient, Client, createListing, makeApp, verifiedUser } from "./helpers.js";

let t: ReturnType<typeof makeApp>;
beforeEach(() => { t = makeApp(); });

describe("CSRF check", () => {
  it("rejects, rather than crashes on, a token of the right length with non-ASCII characters", () => {
    const check = (sent: string) => {
      const req = { method: "POST", auth: { csrfToken: "a".repeat(43) }, get: () => sent } as unknown as Request;
      let result: unknown;
      csrfCheck(req, {} as Response, (err?: unknown) => { result = err; });
      return result;
    };
    expect(check("é".repeat(43))).toMatchObject({ status: 403, code: "CSRF_FAILED" });
    expect(check("b".repeat(43))).toMatchObject({ status: 403 });
    expect(check("a".repeat(43))).toBeUndefined();
  });
});

describe("validation messages", () => {
  it("are readable, because forms show them next to the field", async () => {
    const c = await verifiedUser(t);
    const res = await c.post("/api/listings", { title: "abc", description: "short", priceKsc: 0, deliveryDays: 1.5 });
    expect(res.status).toBe(400);
    expect(Object.fromEntries(res.body.error.details.map((d: { path: string; message: string }) => [d.path, d.message]))).toEqual({
      title: "Must be at least 5 characters",
      description: "Must be at least 20 characters",
      category: "Required",
      priceKsc: "Must be at least 1",
      deliveryDays: "Must be a whole number",
    });
    const reg = await new Client(t).post("/api/auth/register", { email: "nope", password: "short", displayName: "Ok" });
    expect(reg.body.error.details).toEqual([
      { path: "email", message: "Enter a valid email address" },
      { path: "password", message: "Password must be at least 10 characters" },
    ]);
  });
});

describe("dispute conflict of interest", () => {
  it("does not let an admin resolve a dispute on their own task", async () => {
    const providerAdmin = await verifiedUser(t, "provider");
    const client = await verifiedUser(t, "client");
    run(t.db, "UPDATE users SET role = 'ADMIN' WHERE id = ?", [providerAdmin.userId!]);
    const listing = await createListing(providerAdmin);
    const taskId = (await client.post("/api/tasks", { listingId: listing.id })).body.task.id as string;
    await providerAdmin.post(`/api/tasks/${taskId}/actions`, { action: "accept" });
    await providerAdmin.post(`/api/tasks/${taskId}/actions`, { action: "start" });
    await client.post(`/api/tasks/${taskId}/actions`, { action: "dispute", note: "Nothing was delivered" });

    const own = await providerAdmin.post(`/api/admin/disputes/${taskId}/resolve`, { outcome: "RELEASE", note: "I did great work" });
    expect(own.status).toBe(403);
    expect((await client.get(`/api/tasks/${taskId}`)).body.task).toMatchObject({ status: "DISPUTED", escrowStatus: "HELD" });

    const neutral = await adminClient(t);
    expect((await neutral.post(`/api/admin/disputes/${taskId}/resolve`, { outcome: "REFUND", note: "No delivery" })).status).toBe(200);
    expect(ledgerSum(t.db)).toBe(0);
  });
});

describe("suspended providers", () => {
  it("hides their listings by direct link and from category counts, but not from admins", async () => {
    const provider = await verifiedUser(t, "provider");
    const listing = await createListing(provider);
    const anon = new Client(t);
    const designCount = async () =>
      (await anon.get("/api/categories")).body.categories.find((c: { slug: string }) => c.slug === "design").listingCount;
    expect(await designCount()).toBe(1);
    expect((await anon.get(`/api/listings/${listing.id}`)).status).toBe(200);

    const admin = await adminClient(t);
    await admin.patch(`/api/admin/users/${provider.userId}`, { status: "SUSPENDED" });
    expect((await anon.get(`/api/listings/${listing.id}`)).status).toBe(404);
    expect(await designCount()).toBe(0);
    expect((await admin.get(`/api/listings/${listing.id}`)).status).toBe(200);
  });
});

describe("mail outages", () => {
  beforeEach(() => { t.mailer.send = async () => { throw new Error("SMTP down"); }; });

  it("still completes registration, so the user can log in and resend the link", async () => {
    const c = new Client(t);
    const res = c.adopt(await c.post("/api/auth/register", { email: "new@example.com", password: "correct-horse-battery", displayName: "New" }));
    expect(res.status).toBe(201);
    expect((await c.get("/api/auth/me")).status).toBe(200);
    expect(t.errors).toHaveLength(1); // logged for the operator
    // An explicit resend must not pretend it worked.
    expect((await c.post("/api/auth/resend-verification")).body.error.code).toBe("MAIL_UNAVAILABLE");
  });

  it("does not reveal through 'forgot password' which emails are registered", async () => {
    await createUser(t.db, { email: "known@example.com", password: "correct-horse-battery", displayName: "Known" });
    const c = new Client(t);
    const known = await c.post("/api/auth/password/forgot", { email: "known@example.com" });
    const unknown = await c.post("/api/auth/password/forgot", { email: "unknown@example.com" });
    expect([known.status, unknown.status]).toEqual([204, 204]);
  });
});

describe("production configuration", () => {
  // Hardhat's publicly known test account #0, as shipped in .env.example.
  const HARDHAT_KEY = "0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80";

  it("uses Secure cookies by default in production only", () => {
    expect(loadConfig({ NODE_ENV: "production" }).cookieSecure).toBe(true);
    expect(loadConfig({ NODE_ENV: "production", COOKIE_SECURE: "false" }).cookieSecure).toBe(false);
    expect(loadConfig({ NODE_ENV: "development" }).cookieSecure).toBe(false);
  });

  it("refuses publicly known example secrets in production", () => {
    expect(() => loadConfig({ NODE_ENV: "production", CHAIN_ENABLED: "true", CHAIN_OPERATOR_KEY: HARDHAT_KEY })).toThrow(/CHAIN_OPERATOR_KEY/);
    expect(() => loadConfig({ NODE_ENV: "production", ADMIN_PASSWORD: "change-me-please-123" })).toThrow(/ADMIN_PASSWORD/);
    expect(loadConfig({ NODE_ENV: "development", CHAIN_ENABLED: "true", CHAIN_OPERATOR_KEY: HARDHAT_KEY }).chain.enabled).toBe(true);
  });
});

describe("housekeeping", () => {
  it("purges expired sessions, email tokens and wallet challenges, keeping live ones", async () => {
    const c = await verifiedUser(t);
    const past = "2020-01-01T00:00:00.000Z";
    const future = "2999-01-01T00:00:00.000Z";
    run(t.db, "DELETE FROM email_tokens");
    for (const [id, exp] of [["old", past], ["live", future]] as const) {
      run(t.db, "INSERT INTO sessions (id_hash, user_id, csrf_token, created_at, expires_at) VALUES (?, ?, 'x', ?, ?)", [id, c.userId!, past, exp]);
      run(t.db, "INSERT INTO email_tokens (token_hash, user_id, purpose, expires_at) VALUES (?, ?, 'RESET', ?)", [id, c.userId!, exp]);
      run(t.db, "INSERT INTO wallet_challenges (nonce, address, purpose, message, expires_at) VALUES (?, '0x', 'LOGIN', '', ?)", [id, exp]);
    }
    expect(purgeExpired(t.db)).toBe(3);
    expect(get(t.db, "SELECT 1 FROM sessions WHERE id_hash = 'old'")).toBeUndefined();
    expect(all<{ h: string }>(t.db, "SELECT token_hash AS h FROM email_tokens").map((r) => r.h)).toEqual(["live"]);
    expect(all<{ n: string }>(t.db, "SELECT nonce AS n FROM wallet_challenges").map((r) => r.n)).toEqual(["live"]);
    expect((await c.get("/api/auth/me")).status).toBe(200);
  });
});
