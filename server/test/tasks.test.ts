import { beforeEach, describe, expect, it } from "vitest";
import { all, get, run } from "../src/db/index.js";
import { ledgerSum } from "../src/modules/ledger/service.js";
import { releaseOverdue, remindClients } from "../src/modules/tasks/service.js";
import { adminClient, type Client, createListing, makeApp, verifiedUser } from "./helpers.js";

let t: ReturnType<typeof makeApp>;
let client: Client;
let provider: Client;
let listingId: string;

beforeEach(async () => {
  t = makeApp();
  client = await verifiedUser(t, "client");
  provider = await verifiedUser(t, "provider");
  listingId = (await createListing(provider, { priceKsc: 30 })).id;
});

const balance = async (c: Client) => (await c.get("/api/credits/balance")).body.balance;
const act = (c: Client, taskId: string, action: string, note?: string) => c.post(`/api/tasks/${taskId}/actions`, { action, note });

async function request(c = client) {
  const res = await c.post("/api/tasks", { listingId, requirements: "Blue and gold please" });
  expect(res.status).toBe(201);
  return res.body.task.id as string;
}

describe("task lifecycle with escrow", () => {
  it("runs the full happy path, including a revision, and moves credits exactly once", async () => {
    const taskId = await request();
    expect(await balance(client)).toMatchObject({ available: 70, reserved: 30 });
    expect(await balance(provider)).toMatchObject({ available: 100, pendingIncoming: 30 });

    expect((await act(provider, taskId, "accept")).body.task.status).toBe("ACCEPTED");
    expect((await act(provider, taskId, "start")).body.task.status).toBe("IN_PROGRESS");
    expect((await act(provider, taskId, "submit", "Here is v1")).body.task.status).toBe("SUBMITTED");
    expect((await act(client, taskId, "request_revision", "More gold")).body.task.status).toBe("IN_PROGRESS");
    expect((await act(provider, taskId, "submit", "Here is v2")).body.task.status).toBe("SUBMITTED");
    const done = await act(client, taskId, "complete");
    expect(done.body.task).toMatchObject({ status: "COMPLETED", escrowStatus: "RELEASED" });
    expect(done.body.task.events.map((e: { action: string }) => e.action)).toEqual(
      ["request", "accept", "start", "submit", "request_revision", "submit", "complete"],
    );

    expect(await balance(client)).toMatchObject({ available: 70, reserved: 0, spent: 30 });
    expect(await balance(provider)).toMatchObject({ available: 130, pendingIncoming: 0, earned: 30 });
    expect((await act(client, taskId, "complete")).status).toBe(409);
    expect(ledgerSum(t.db)).toBe(0);

    // every ledger movement was queued for on-chain anchoring
    const outbox = all<{ action: string }>(t.db, "SELECT action FROM blockchain_transactions ORDER BY id");
    expect(outbox.map((o) => o.action)).toEqual(["ISSUE", "ISSUE", "CREATE_ESCROW", "RELEASE"]);

    const notes = await provider.get("/api/notifications");
    expect(notes.body.items.map((n: { type: string }) => n.type)).toContain("TASK_COMPLETED");
  });

  it("enforces who may perform each action", async () => {
    const taskId = await request();
    expect((await act(client, taskId, "accept")).status).toBe(403);
    const stranger = await verifiedUser(t, "stranger");
    expect((await act(stranger, taskId, "accept")).status).toBe(404);
    expect((await stranger.get(`/api/tasks/${taskId}`)).status).toBe(404);
    expect((await act(provider, taskId, "complete")).status).toBe(409);
    expect((await act(provider, taskId, "submit", "too early")).status).toBe(409);
  });

  it("refunds on rejection and on cancellation", async () => {
    const t1 = await request();
    expect((await act(provider, t1, "reject")).body.task).toMatchObject({ status: "REJECTED", escrowStatus: "REFUNDED" });
    const t2 = await request();
    await act(provider, t2, "accept");
    expect((await act(client, t2, "cancel")).body.task.status).toBe("CANCELLED");
    expect(await balance(client)).toMatchObject({ available: 100, reserved: 0, refunded: 60 });
    expect(ledgerSum(t.db)).toBe(0);
  });

  it("refuses requests the client cannot afford, without creating a task", async () => {
    const pricey = await createListing(provider, { priceKsc: 101 });
    const res = await client.post("/api/tasks", { listingId: pricey.id });
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe("INSUFFICIENT_CREDITS");
    expect(get<{ n: number }>(t.db, "SELECT COUNT(*) AS n FROM tasks")!.n).toBe(0);
    expect(await balance(client)).toMatchObject({ available: 100 });
  });

  it("never lets a balance go negative across several requests", async () => {
    for (let i = 0; i < 3; i++) await request();
    const fourth = await client.post("/api/tasks", { listingId });
    expect(fourth.status).toBe(409);
    expect(await balance(client)).toMatchObject({ available: 10, reserved: 90 });
  });

  it("returns the original task for a repeated Idempotency-Key and reserves once", async () => {
    const headers = { "Idempotency-Key": "req-abcdef-123" };
    const a = await client.post("/api/tasks", { listingId }, headers);
    const b = await client.post("/api/tasks", { listingId }, headers);
    expect(a.status).toBe(201);
    expect(b.status).toBe(200);
    expect(b.body.task.id).toBe(a.body.task.id);
    expect(await balance(client)).toMatchObject({ available: 70, reserved: 30 });
  });

  it("does not allow requesting your own listing or a paused one", async () => {
    expect((await provider.post("/api/tasks", { listingId })).status).toBe(400);
    await provider.patch(`/api/listings/${listingId}`, { status: "PAUSED" });
    expect((await client.post("/api/tasks", { listingId })).status).toBe(404);
  });

  it("freezes the provider's FAQ answers into the agreed scope at request time", async () => {
    await provider.patch(`/api/listings/${listingId}`, { faqs: [{ question: "Do you include source files?", answer: "Yes, SVG and AI files." }] });
    const taskId = await request();
    await provider.patch(`/api/listings/${listingId}`, { faqs: [{ question: "Do you include source files?", answer: "No." }] });
    const scope = (await client.get(`/api/tasks/${taskId}`)).body.task.scope as string;
    expect(scope).toContain("— Provider FAQ —\nQ: Do you include source files?\nA: Yes, SVG and AI files.");
    expect(scope).not.toContain("A: No.");
  });

  it("copies the price at request time; later price edits do not change the task", async () => {
    const taskId = await request();
    await provider.patch(`/api/listings/${listingId}`, { priceKsc: 5 });
    expect((await client.get(`/api/tasks/${taskId}`)).body.task.priceKsc).toBe(30);
  });
});

describe("disputes", () => {
  async function disputed() {
    const taskId = await request();
    await act(provider, taskId, "accept");
    await act(provider, taskId, "start");
    await act(provider, taskId, "submit", "done");
    const d = await act(client, taskId, "dispute", "This is not what was agreed");
    expect(d.body.task).toMatchObject({ status: "DISPUTED", escrowStatus: "HELD" });
    return taskId;
  }

  it("requires a reason, and blocks normal actions while disputed", async () => {
    const taskId = await request();
    await act(provider, taskId, "accept");
    await act(provider, taskId, "start");
    expect((await act(client, taskId, "dispute")).status).toBe(400);
    await act(client, taskId, "dispute", "Provider stopped responding");
    expect((await act(provider, taskId, "submit", "late")).status).toBe(409);
  });

  it("lets an admin refund the client, exactly once", async () => {
    const taskId = await disputed();
    const admin = await adminClient(t);
    expect((await client.post(`/api/admin/disputes/${taskId}/resolve`, { outcome: "RELEASE", note: "nope" })).status).toBe(403);
    expect((await admin.get("/api/admin/disputes")).body.items[0].taskId).toBe(taskId);
    const res = await admin.post(`/api/admin/disputes/${taskId}/resolve`, { outcome: "REFUND", note: "Delivery did not match scope" });
    expect(res.status).toBe(200);
    expect((await admin.post(`/api/admin/disputes/${taskId}/resolve`, { outcome: "RELEASE", note: "changed my mind" })).status).toBe(409);

    expect(await balance(client)).toMatchObject({ available: 100, refunded: 30 });
    expect(await balance(provider)).toMatchObject({ available: 100, earned: 0 });
    const task = (await client.get(`/api/tasks/${taskId}`)).body.task;
    expect(task).toMatchObject({ status: "CANCELLED", dispute: { status: "RESOLVED", outcome: "REFUND" } });
    const chain = get<{ action: string }>(t.db, "SELECT action FROM blockchain_transactions ORDER BY id DESC LIMIT 1");
    expect(chain!.action).toBe("RESOLVE_REFUND");
    expect(ledgerSum(t.db)).toBe(0);
  });

  it("lets an admin release to the provider", async () => {
    const taskId = await disputed();
    const admin = await adminClient(t);
    await admin.post(`/api/admin/disputes/${taskId}/resolve`, { outcome: "RELEASE", note: "Work matches the listing" });
    expect(await balance(provider)).toMatchObject({ available: 130, earned: 30 });
    expect((await client.get(`/api/tasks/${taskId}`)).body.task.status).toBe("COMPLETED");
  });
});

describe("automatic release", () => {
  const DAY = 86_400_000;
  const fail = (err: unknown) => { throw err; };
  const sweep = (at: number) => releaseOverdue(t.db, fail, at);
  const warn = (at: number) => remindClients(t.ctx, at);

  async function delivered() {
    const taskId = await request();
    await act(provider, taskId, "accept");
    await act(provider, taskId, "start");
    const res = await act(provider, taskId, "submit", "done");
    return { taskId, deliveredAt: Date.parse(res.body.task.updatedAt) };
  }

  it("pays the provider exactly once after seven unanswered days, and not before", async () => {
    const { taskId, deliveredAt } = await delivered();
    expect((await client.get(`/api/tasks/${taskId}`)).body.task.autoReleaseAt).toBe(new Date(deliveredAt + 7 * DAY).toISOString());
    expect(warn(deliveredAt + 5 * DAY)).toBe(1);
    expect(sweep(deliveredAt + 7 * DAY - 1)).toBe(0);
    expect(await balance(provider)).toMatchObject({ available: 100, pendingIncoming: 30 });

    expect(sweep(deliveredAt + 7 * DAY)).toBe(1);
    expect(sweep(deliveredAt + 8 * DAY)).toBe(0);
    expect(await balance(provider)).toMatchObject({ available: 130, pendingIncoming: 0, earned: 30 });
    expect(await balance(client)).toMatchObject({ available: 70, reserved: 0, spent: 30 });
    expect(ledgerSum(t.db)).toBe(0);

    const task = (await client.get(`/api/tasks/${taskId}`)).body.task;
    expect(task).toMatchObject({ status: "COMPLETED", escrowStatus: "RELEASED", autoReleaseAt: null });
    // Recorded as the platform's doing, not as the client accepting.
    expect(task.events.at(-1)).toMatchObject({ action: "auto_complete", actorId: null, actorName: null });
    for (const c of [client, provider]) {
      expect((await c.get("/api/notifications")).body.items[0].type).toBe("TASK_AUTO_COMPLETED");
    }
    expect(get<{ action: string }>(t.db, "SELECT action FROM blockchain_transactions ORDER BY id DESC LIMIT 1")!.action).toBe("RELEASE");
    expect((await client.post(`/api/tasks/${taskId}/reviews`, { rating: 4 })).status).toBe(201);
  });

  it("leaves disputed tasks and tasks sent back for changes alone", async () => {
    const a = await delivered();
    await act(client, a.taskId, "dispute", "Not what was agreed");
    const b = await delivered();
    expect(warn(Date.now() + 5 * DAY)).toBe(1);
    await act(client, b.taskId, "request_revision", "More gold");
    expect(sweep(Date.now() + 30 * DAY)).toBe(0);
    expect(await balance(client)).toMatchObject({ reserved: 60 });
  });

  it("restarts the period when a revision is delivered", async () => {
    const { taskId } = await delivered();
    run(t.db, "UPDATE tasks SET updated_at = ? WHERE id = ?", [new Date(Date.now() - 6 * DAY).toISOString(), taskId]);
    expect(warn(Date.now() - DAY)).toBe(1); // warned about the first delivery
    await act(client, taskId, "request_revision", "More gold");
    await act(provider, taskId, "submit", "v2");
    expect(sweep(Date.now() + 2 * DAY)).toBe(0);
    expect(warn(Date.now() + 5 * DAY)).toBe(1);
    expect(sweep(Date.now() + 7 * DAY)).toBe(1);
  });

  it("holds payment while the provider is suspended", async () => {
    const { taskId, deliveredAt } = await delivered();
    expect(warn(deliveredAt + 5 * DAY)).toBe(1);
    const admin = await adminClient(t);
    await admin.patch(`/api/admin/users/${provider.userId}`, { status: "SUSPENDED" });
    expect((await client.get(`/api/tasks/${taskId}`)).body.task.autoReleaseAt).toBeNull();
    expect(sweep(deliveredAt + 8 * DAY)).toBe(0);
    await admin.patch(`/api/admin/users/${provider.userId}`, { status: "ACTIVE" });
    expect(sweep(deliveredAt + 8 * DAY)).toBe(1);
  });

  describe("after server downtime", () => {
    it.each([
      ["shortly after day 5", 6, 8],
      ["after the original release date", 10, 12],
    ])("warns first and then waits two full days when it comes back %s", async (_when, back, release) => {
      const { taskId, deliveredAt } = await delivered();
      const at = (days: number) => deliveredAt + days * DAY;
      t.mailer.sent.length = 0;

      expect(sweep(at(back))).toBe(0); // never paid without a warning, however overdue
      expect(warn(at(back))).toBe(1);
      const releaseAt = new Date(at(release)).toISOString();
      expect((await client.get(`/api/tasks/${taskId}`)).body.task.autoReleaseAt).toBe(releaseAt);
      expect((await client.get("/api/notifications")).body.items[0]).toMatchObject({ type: "TASK_REVIEW_REMINDER", data: { releaseAt } });
      expect(t.mailer.sent[0]!.text).toContain(releaseAt.slice(0, 16).replace("T", " "));

      expect(warn(at(back + 1))).toBe(0); // one warning, and later runs don't push the date further
      expect(sweep(at(release) - 1)).toBe(0);
      expect(sweep(at(release))).toBe(1);
      expect(await balance(provider)).toMatchObject({ available: 130 });
    });

    it("still lets the client respond during the extra days", async () => {
      const { taskId, deliveredAt } = await delivered();
      warn(deliveredAt + 10 * DAY);
      expect((await act(client, taskId, "dispute", "Not what was agreed")).status).toBe(200);
      expect(sweep(deliveredAt + 30 * DAY)).toBe(0);
    });
  });

  it("pays the provider even if the client is suspended, without emailing them", async () => {
    const { deliveredAt } = await delivered();
    const admin = await adminClient(t);
    await admin.patch(`/api/admin/users/${client.userId}`, { status: "SUSPENDED" });
    t.mailer.sent.length = 0;
    expect(warn(deliveredAt + 5 * DAY)).toBe(1);
    expect(t.mailer.sent).toEqual([]);
    expect(sweep(deliveredAt + 7 * DAY)).toBe(1);
  });

  describe("day 5 reminder", () => {
    const reminders = async (c: Client) =>
      (await c.get("/api/notifications")).body.items.filter((n: { type: string }) => n.type === "TASK_REVIEW_REMINDER");

    it("reminds only the client, once, in the app and by email, without moving the release date", async () => {
      const { taskId, deliveredAt } = await delivered();
      const releaseAt = new Date(deliveredAt + 7 * DAY).toISOString();
      t.mailer.sent.length = 0;
      expect(remindClients(t.ctx, deliveredAt + 5 * DAY - 1)).toBe(0);
      expect(remindClients(t.ctx, deliveredAt + 5 * DAY)).toBe(1);
      expect(remindClients(t.ctx, deliveredAt + 5 * DAY + 3_600_000)).toBe(0);

      expect(await reminders(client)).toMatchObject([{ data: { taskId, releaseAt } }]);
      expect(await reminders(provider)).toEqual([]);
      expect(t.mailer.sent).toHaveLength(1);
      expect(t.mailer.sent[0]!.to).toMatch(/^client-/);
      expect(t.mailer.sent[0]!.text).toContain(`/tasks/${taskId}`);
      expect((await client.get(`/api/tasks/${taskId}`)).body.task.autoReleaseAt).toBe(releaseAt);
      expect(sweep(deliveredAt + 7 * DAY)).toBe(1);
    });

    it("sends a new reminder for a revised delivery", async () => {
      const { taskId, deliveredAt } = await delivered();
      expect(remindClients(t.ctx, deliveredAt + 5 * DAY)).toBe(1);
      await act(client, taskId, "request_revision", "More gold");
      expect(remindClients(t.ctx, deliveredAt + 6 * DAY)).toBe(0);
      await new Promise((r) => setTimeout(r, 5)); // a later delivery has a later timestamp
      const again = Date.parse((await act(provider, taskId, "submit", "v2")).body.task.updatedAt);
      expect(remindClients(t.ctx, again + 5 * DAY)).toBe(1);
    });

    it("stays quiet when no release is coming: disputed, or provider suspended", async () => {
      const a = await delivered();
      await act(client, a.taskId, "dispute", "Not what was agreed");
      await delivered();
      const admin = await adminClient(t);
      await admin.patch(`/api/admin/users/${provider.userId}`, { status: "SUSPENDED" });
      expect(remindClients(t.ctx, Date.now() + 6 * DAY)).toBe(0);
    });

    it("keeps the in-app reminder when the email fails", async () => {
      const { deliveredAt } = await delivered();
      t.mailer.send = async () => { throw new Error("SMTP down"); };
      expect(remindClients(t.ctx, deliveredAt + 5 * DAY)).toBe(1);
      expect(await reminders(client)).toHaveLength(1);
      expect(t.errors).toHaveLength(1);
    });
  });

  it("reports a broken task, rolls it back, and still pays the others", async () => {
    const broken = await delivered();
    const fine = await delivered();
    run(t.db, "UPDATE escrows SET status = 'REFUNDED' WHERE task_id = ?", [broken.taskId]);
    const errors: unknown[] = [];
    expect(warn(Date.now() + 5 * DAY)).toBe(2);
    expect(releaseOverdue(t.db, (e) => errors.push(e), Date.now() + 8 * DAY)).toBe(1);
    expect(errors).toHaveLength(1);
    expect((await client.get(`/api/tasks/${broken.taskId}`)).body.task.status).toBe("SUBMITTED");
    expect((await client.get(`/api/tasks/${fine.taskId}`)).body.task.status).toBe("COMPLETED");
  });
});

describe("reviews", () => {
  it("lets each party review a completed task once and updates the rating", async () => {
    const taskId = await request();
    expect((await client.post(`/api/tasks/${taskId}/reviews`, { rating: 5 })).status).toBe(409);
    await act(provider, taskId, "accept");
    await act(provider, taskId, "start");
    await act(provider, taskId, "submit", "done");
    await act(client, taskId, "complete");

    expect((await client.post(`/api/tasks/${taskId}/reviews`, { rating: 5, comment: "Great work" })).status).toBe(201);
    expect((await client.post(`/api/tasks/${taskId}/reviews`, { rating: 1 })).status).toBe(409);
    expect((await provider.post(`/api/tasks/${taskId}/reviews`, { rating: 4 })).status).toBe(201);
    expect((await client.post(`/api/tasks/${taskId}/reviews`, { rating: 6 })).status).toBe(400);

    const profile = (await client.get(`/api/users/${provider.userId}`)).body.profile;
    expect(profile).toMatchObject({ rating: { average: 5, count: 1 }, completedTasks: 1 });
    expect((await client.get(`/api/listings/${listingId}`)).body.listing.ratingAverage).toBe(5);
  });
});
