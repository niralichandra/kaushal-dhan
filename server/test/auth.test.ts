import { Wallet } from "ethers";
import { beforeEach, describe, expect, it } from "vitest";
import { Client, WEB_ORIGIN, makeApp, tokenFrom, verificationToken, verifiedUser } from "./helpers.js";

let t: ReturnType<typeof makeApp>;
beforeEach(() => {
  t = makeApp();
});

const creds = { email: "Priya@Example.com", password: "correct-horse-battery", displayName: "Priya" };

describe("registration and email verification", () => {
  it("registers, logs in, and does not issue credits before verification", async () => {
    const c = new Client(t);
    const res = c.adopt(await c.post("/api/auth/register", creds));
    expect(res.status).toBe(201);
    expect(res.body.user).toMatchObject({ email: "priya@example.com", emailVerified: false, role: "USER" });
    expect([res.headers["set-cookie"] ?? []].flat().join(";")).toMatch(/kd_session=.*HttpOnly/);
    expect(JSON.stringify(res.body)).not.toMatch(/password/i);

    const bal = await c.get("/api/credits/balance");
    expect(bal.body.balance.available).toBe(0);
  });

  it("rejects duplicate emails (case-insensitive) and weak passwords", async () => {
    await new Client(t).post("/api/auth/register", creds);
    const dup = await new Client(t).post("/api/auth/register", { ...creds, email: "PRIYA@example.com" });
    expect(dup.status).toBe(409);
    expect(dup.body.error.code).toBe("EMAIL_TAKEN");
    const weak = await new Client(t).post("/api/auth/register", { ...creds, email: "x@example.com", password: "short" });
    expect(weak.status).toBe(400);
    expect(weak.body.error.code).toBe("VALIDATION_ERROR");
  });

  it("verifies the email once and issues the starter grant exactly once", async () => {
    const c = new Client(t);
    c.adopt(await c.post("/api/auth/register", creds));
    const token = verificationToken(t, creds.email);
    const ok = await c.post("/api/auth/verify-email", { token });
    expect(ok.status).toBe(200);
    expect(ok.body.user.emailVerified).toBe(true);
    const again = await c.post("/api/auth/verify-email", { token });
    expect(again.status).toBe(400);
    expect((await c.get("/api/credits/balance")).body.balance).toMatchObject({ available: 100, promotional: 100 });
  });

  it("only the newest verification link works after a resend", async () => {
    const c = new Client(t);
    c.adopt(await c.post("/api/auth/register", creds));
    const first = verificationToken(t, creds.email);
    expect((await c.post("/api/auth/resend-verification")).status).toBe(204);
    const second = verificationToken(t, creds.email);
    expect((await c.post("/api/auth/verify-email", { token: first })).status).toBe(400);
    expect((await c.post("/api/auth/verify-email", { token: second })).status).toBe(200);
  });
});

describe("login, sessions and CSRF", () => {
  it("logs in with correct credentials only, with the same error for unknown emails", async () => {
    await new Client(t).post("/api/auth/register", creds);
    const c = new Client(t);
    const wrong = await c.post("/api/auth/login", { email: creds.email, password: "wrong-password-1" });
    const unknown = await c.post("/api/auth/login", { email: "nobody@example.com", password: "wrong-password-1" });
    expect(wrong.status).toBe(401);
    expect(unknown.body).toEqual(wrong.body);
    const ok = c.adopt(await c.post("/api/auth/login", { email: creds.email, password: creds.password }));
    expect(ok.status).toBe(200);
    expect((await c.get("/api/auth/me")).body.user.email).toBe("priya@example.com");
  });

  it("requires the CSRF token on state-changing requests with a session", async () => {
    const c = await verifiedUser(t);
    const token = c.csrf;
    c.csrf = undefined;
    const res = await c.patch("/api/me/profile", { bio: "hi" });
    expect(res.status).toBe(403);
    expect(res.body.error.code).toBe("CSRF_FAILED");
    c.csrf = "x".repeat(token!.length);
    expect((await c.patch("/api/me/profile", { bio: "hi" })).status).toBe(403);
    c.csrf = token;
    expect((await c.patch("/api/me/profile", { bio: "hi" })).status).toBe(200);
  });

  it("blocks cross-origin state-changing requests", async () => {
    const res = await new Client(t).post("/api/auth/login", creds, { Origin: "https://evil.example" });
    expect(res.status).toBe(403);
    const ok = await new Client(t).post("/api/auth/register", creds, { Origin: WEB_ORIGIN });
    expect(ok.status).toBe(201);
    expect(ok.headers["access-control-allow-origin"]).toBe(WEB_ORIGIN);
  });

  it("logs out and the old session no longer works", async () => {
    const c = await verifiedUser(t);
    expect((await c.post("/api/auth/logout")).status).toBe(204);
    expect((await c.get("/api/auth/me")).status).toBe(401);
  });
});

describe("password reset", () => {
  it("resets the password with a single-use link and logs out every session", async () => {
    const c = new Client(t);
    c.adopt(await c.post("/api/auth/register", creds));
    const anon = new Client(t);
    expect((await anon.post("/api/auth/password/forgot", { email: creds.email })).status).toBe(204);
    expect((await anon.post("/api/auth/password/forgot", { email: "nobody@example.com" })).status).toBe(204);
    const token = tokenFrom(t.mailer.last(creds.email)!.text, "reset-password");

    expect((await anon.post("/api/auth/password/reset", { token, password: "a-brand-new-password" })).status).toBe(204);
    expect((await anon.post("/api/auth/password/reset", { token, password: "another-password-1" })).status).toBe(400);
    expect((await c.get("/api/auth/me")).status).toBe(401);
    expect((await anon.post("/api/auth/login", { email: creds.email, password: creds.password })).status).toBe(401);
    expect((await anon.post("/api/auth/login", { email: creds.email, password: "a-brand-new-password" })).status).toBe(200);
  });
});

describe("wallet identity", () => {
  it("links a wallet via a signed challenge, then logs in with it", async () => {
    const wallet = Wallet.createRandom();
    const c = await verifiedUser(t, "walletuser");

    const ch = await c.post("/api/auth/wallet/challenge", { address: wallet.address.toLowerCase(), purpose: "LINK" });
    expect(ch.status).toBe(201);
    expect(ch.body.message).toContain(wallet.address);
    const linked = await c.post("/api/auth/wallet/link", { nonce: ch.body.nonce, signature: await wallet.signMessage(ch.body.message) });
    expect(linked.status).toBe(200);
    expect(linked.body.user.walletAddress).toBe(wallet.address);

    const anon = new Client(t);
    const login = await anon.post("/api/auth/wallet/challenge", { address: wallet.address, purpose: "LOGIN" });
    const sig = await wallet.signMessage(login.body.message);
    const res = anon.adopt(await anon.post("/api/auth/wallet/login", { nonce: login.body.nonce, signature: sig }));
    expect(res.status).toBe(200);
    expect(res.body.user.id).toBe(c.userId);
    // single use
    expect((await new Client(t).post("/api/auth/wallet/login", { nonce: login.body.nonce, signature: sig })).status).toBe(400);
  });

  it("rejects a signature from a different wallet", async () => {
    const wallet = Wallet.createRandom();
    const attacker = Wallet.createRandom();
    const c = await verifiedUser(t);
    const ch = await c.post("/api/auth/wallet/challenge", { address: wallet.address, purpose: "LINK" });
    const res = await c.post("/api/auth/wallet/link", { nonce: ch.body.nonce, signature: await attacker.signMessage(ch.body.message) });
    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe("INVALID_SIGNATURE");
  });

  it("requires a session to request a LINK challenge", async () => {
    const res = await new Client(t).post("/api/auth/wallet/challenge", { address: Wallet.createRandom().address, purpose: "LINK" });
    expect(res.status).toBe(401);
  });
});
