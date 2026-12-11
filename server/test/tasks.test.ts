import { beforeEach, describe, expect, it } from "vitest";
import { all, get } from "../src/db/index.js";
import { ledgerSum } from "../src/modules/ledger/service.js";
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
