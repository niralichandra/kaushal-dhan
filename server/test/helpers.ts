import request from "supertest";
import { createApp } from "../src/app.js";
import { loadConfig, type Config } from "../src/config.js";
import { seedCategories } from "../src/db/categories.js";
import { openDb } from "../src/db/index.js";
import { MemoryMailer } from "../src/lib/mailer.js";
import type { AppContext } from "../src/context.js";
import { createUser } from "../src/modules/auth/routes.js";

export const WEB_ORIGIN = "http://localhost:5173";

export function makeApp(overrides: Partial<Config> = {}) {
  const config = { ...loadConfig({ NODE_ENV: "test", WEB_ORIGIN, APP_URL: WEB_ORIGIN }), ...overrides };
  const db = openDb(":memory:");
  seedCategories(db);
  const mailer = new MemoryMailer();
  const errors: unknown[] = [];
  const ctx: AppContext = { db, config, mailer, log: (e) => errors.push(e) };
  const app = createApp(ctx);
  return { app, ctx, db, mailer, errors };
}

type TestApp = ReturnType<typeof makeApp>;

/** A cookie-keeping browser stand-in that sends the CSRF header automatically. */
export class Client {
  readonly agent: ReturnType<typeof request.agent>;
  csrf?: string;
  userId?: string;

  constructor(readonly t: TestApp) {
    this.agent = request.agent(t.app);
  }

  get(path: string) {
    return this.agent.get(path);
  }

  private withCsrf<T extends { set(k: string, v: string): T }>(req: T, headers: Record<string, string>) {
    if (this.csrf) req = req.set("X-CSRF-Token", this.csrf);
    for (const [k, v] of Object.entries(headers)) req = req.set(k, v);
    return req;
  }

  post(path: string, body: object = {}, headers: Record<string, string> = {}) {
    return this.withCsrf(this.agent.post(path), headers).send(body);
  }
  patch(path: string, body: object = {}) {
    return this.withCsrf(this.agent.patch(path), {}).send(body);
  }
  put(path: string, body: object = {}) {
    return this.withCsrf(this.agent.put(path), {}).send(body);
  }
  delete(path: string) {
    return this.withCsrf(this.agent.delete(path), {});
  }

  /** Stores the session's CSRF token and user ID from an auth response. */
  adopt(res: request.Response) {
    this.csrf = res.body.csrfToken;
    this.userId = res.body.user?.id;
    return res;
  }
}

let counter = 0;

/** Registers a user, follows the emailed verification link, and returns a logged-in client. */
export async function verifiedUser(t: TestApp, name = "user"): Promise<Client> {
  const c = new Client(t);
  const email = `${name}-${++counter}@example.com`;
  const res = await c.post("/api/auth/register", { email, password: "correct-horse-battery", displayName: name });
  if (res.status !== 201) throw new Error(`register failed: ${res.status} ${JSON.stringify(res.body)}`);
  c.adopt(res);
  const token = verificationToken(t, email);
  const v = await c.post("/api/auth/verify-email", { token });
  if (v.status !== 200) throw new Error(`verify failed: ${v.status} ${JSON.stringify(v.body)}`);
  return c;
}

export async function adminClient(t: TestApp): Promise<Client> {
  const email = `admin-${++counter}@example.com`;
  await createUser(t.db, { email, password: "admin-password-123", displayName: "Admin", role: "ADMIN", verified: true });
  const c = new Client(t);
  c.adopt(await c.post("/api/auth/login", { email, password: "admin-password-123" }));
  return c;
}

export function verificationToken(t: TestApp, email: string): string {
  return tokenFrom(t.mailer.last(email)?.text, "verify-email");
}

export function tokenFrom(text: string | undefined, path: string): string {
  const m = text?.match(new RegExp(`/${path}\\?token=([\\w-]+)`));
  if (!m?.[1]) throw new Error(`no ${path} token in mail`);
  return m[1];
}

export async function createListing(c: Client, overrides: Record<string, unknown> = {}) {
  const res = await c.post("/api/listings", {
    title: "Logo design for your brand",
    description: "A clean, original logo with two rounds of revisions included.",
    category: "design",
    priceKsc: 30,
    deliveryDays: 5,
    ...overrides,
  });
  if (res.status !== 201) throw new Error(`listing failed: ${res.status} ${JSON.stringify(res.body)}`);
  return res.body.listing as { id: string; priceKsc: number };
}
