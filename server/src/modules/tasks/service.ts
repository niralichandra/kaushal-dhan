import { get, isUniqueViolation, newId, now, run, tx, type Db } from "../../db/index.js";
import { AppError, badRequest, conflict, forbidden, notFound } from "../../lib/errors.js";
import { refundEscrow, releaseEscrow, reserve } from "../ledger/service.js";
import { getListing } from "../listings/routes.js";
import { audit, notify, type NotificationType } from "../notifications/service.js";

/** Task lifecycle (IMPLEMENTATION_PLAN.md §3). */
export type TaskStatus =
  | "REQUESTED" | "ACCEPTED" | "IN_PROGRESS" | "SUBMITTED" | "COMPLETED" | "REJECTED" | "CANCELLED" | "DISPUTED";
export type TaskAction = "accept" | "reject" | "start" | "submit" | "complete" | "request_revision" | "cancel" | "dispute";
type Actor = "CLIENT" | "PROVIDER" | "EITHER";

interface Transition {
  to: TaskStatus;
  actor: Actor;
  settle?: "RELEASE" | "REFUND";
  noteRequired?: boolean;
  event: NotificationType;
}

/** The complete set of allowed transitions; anything not listed is rejected. */
export const TRANSITIONS: Record<string, Transition> = {
  "REQUESTED:accept": { to: "ACCEPTED", actor: "PROVIDER", event: "TASK_ACCEPTED" },
  "REQUESTED:reject": { to: "REJECTED", actor: "PROVIDER", settle: "REFUND", event: "TASK_REJECTED" },
  "REQUESTED:cancel": { to: "CANCELLED", actor: "CLIENT", settle: "REFUND", event: "TASK_CANCELLED" },
  "ACCEPTED:start": { to: "IN_PROGRESS", actor: "PROVIDER", event: "TASK_STARTED" },
  "ACCEPTED:cancel": { to: "CANCELLED", actor: "EITHER", settle: "REFUND", event: "TASK_CANCELLED" },
  "IN_PROGRESS:submit": { to: "SUBMITTED", actor: "PROVIDER", noteRequired: true, event: "TASK_SUBMITTED" },
  "IN_PROGRESS:cancel": { to: "CANCELLED", actor: "PROVIDER", settle: "REFUND", event: "TASK_CANCELLED" },
  "IN_PROGRESS:dispute": { to: "DISPUTED", actor: "EITHER", noteRequired: true, event: "TASK_DISPUTED" },
  "SUBMITTED:complete": { to: "COMPLETED", actor: "CLIENT", settle: "RELEASE", event: "TASK_COMPLETED" },
  "SUBMITTED:request_revision": { to: "IN_PROGRESS", actor: "CLIENT", noteRequired: true, event: "TASK_REVISION_REQUESTED" },
  "SUBMITTED:dispute": { to: "DISPUTED", actor: "CLIENT", noteRequired: true, event: "TASK_DISPUTED" },
};

export interface TaskRow {
  id: string;
  listing_id: string;
  client_id: string;
  provider_id: string;
  title: string;
  price_ksc: number;
  status: TaskStatus;
}

export function loadTask(db: Db, taskId: string): TaskRow {
  const t = get<TaskRow>(db, "SELECT id, listing_id, client_id, provider_id, title, price_ksc, status FROM tasks WHERE id = ?", [taskId]);
  if (!t) throw notFound("Task");
  return t;
}

function event(db: Db, taskId: string, actorId: string, action: string, from: TaskStatus | null, to: TaskStatus, note?: string) {
  run(db, "INSERT INTO task_events (task_id, actor_id, action, from_status, to_status, note, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)", [
    taskId, actorId, action, from, to, note ?? null, now(),
  ]);
}

/**
 * Creates a task from a listing and reserves the price in escrow, atomically. Price, provider and scope
 * are always copied from the listing server-side.
 */
export function requestTask(db: Db, clientId: string, input: { listingId: string; requirements: string; idempotencyKey?: string }): { taskId: string; created: boolean } {
  if (input.idempotencyKey) {
    const existing = get<{ id: string }>(db, "SELECT id FROM tasks WHERE client_id = ? AND idempotency_key = ?", [clientId, input.idempotencyKey]);
    if (existing) return { taskId: existing.id, created: false };
  }
  const listing = getListing(db, input.listingId);
  if (!listing || listing.status !== "ACTIVE") throw notFound("Listing");
  if (listing.providerId === clientId) throw badRequest("You cannot request your own listing");
  const provider = get<{ status: string }>(db, "SELECT status FROM users WHERE id = ?", [listing.providerId]);
  if (provider?.status !== "ACTIVE") throw notFound("Listing");

  const taskId = newId();
  const ts = now();
  try {
    tx(db, () => {
      run(
        db,
        `INSERT INTO tasks (id, listing_id, client_id, provider_id, title, scope, requirements, price_ksc, status, idempotency_key, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'REQUESTED', ?, ?, ?)`,
        [taskId, listing.id, clientId, listing.providerId, listing.title, agreedScope(listing), input.requirements, listing.priceKsc,
          input.idempotencyKey ?? null, ts, ts],
      );
      reserve(db, { taskId, clientId, providerId: listing.providerId, amount: listing.priceKsc });
      event(db, taskId, clientId, "request", null, "REQUESTED", input.requirements || undefined);
      notify(db, listing.providerId, "TASK_REQUESTED", { taskId, title: listing.title, priceKsc: listing.priceKsc });
    });
  } catch (err) {
    // Two concurrent requests with the same Idempotency-Key: the loser returns the winner's task.
    if (input.idempotencyKey && isUniqueViolation(err)) {
      const existing = get<{ id: string }>(db, "SELECT id FROM tasks WHERE client_id = ? AND idempotency_key = ?", [clientId, input.idempotencyKey]);
      if (existing) return { taskId: existing.id, created: false };
    }
    throw err;
  }
  return { taskId, created: true };
}

/**
 * The scope the client agrees to: the description plus the provider's FAQ answers, copied at request time so
 * later listing edits can't change what was promised (it is what an admin reads when resolving a dispute).
 */
export function agreedScope(listing: { description: string; faqs: { question: string; answer: string }[] }): string {
  if (listing.faqs.length === 0) return listing.description;
  const faq = listing.faqs.map((f) => `Q: ${f.question}\nA: ${f.answer}`).join("\n\n");
  return `${listing.description}\n\n— Provider FAQ —\n${faq}`;
}

/** Applies one lifecycle action for a party to the task. */
export function applyAction(db: Db, userId: string, taskId: string, action: TaskAction, note?: string): void {
  tx(db, () => {
    const task = loadTask(db, taskId);
    const role = task.client_id === userId ? "CLIENT" : task.provider_id === userId ? "PROVIDER" : null;
    if (!role) throw notFound("Task");

    const t = TRANSITIONS[`${task.status}:${action}`];
    if (!t) throw conflict(`Cannot ${action.replace("_", " ")} a task that is ${task.status.toLowerCase().replace("_", " ")}`, "INVALID_TRANSITION");
    if (t.actor !== "EITHER" && t.actor !== role) throw forbidden(`Only the ${t.actor.toLowerCase()} can ${action.replace("_", " ")} this task`);
    if (t.noteRequired && !note) throw badRequest(`A note is required to ${action.replace("_", " ")}`);

    // Optimistic concurrency: the update only succeeds if nobody changed the status first.
    const changed = run(db, "UPDATE tasks SET status = ?, updated_at = ? WHERE id = ? AND status = ?", [t.to, now(), taskId, task.status]);
    if (changed.changes !== 1) throw conflict("The task was updated by someone else; reload and try again", "STALE_TASK");

    if (t.settle === "RELEASE") releaseEscrow(db, taskId, userId);
    if (t.settle === "REFUND") refundEscrow(db, taskId, userId);
    if (t.to === "DISPUTED") {
      run(db, "INSERT INTO disputes (task_id, opened_by, reason, created_at) VALUES (?, ?, ?, ?)", [taskId, userId, note!, now()]);
    }
    event(db, taskId, userId, action, task.status, t.to, note);
    const other = role === "CLIENT" ? task.provider_id : task.client_id;
    notify(db, other, t.event, { taskId, title: task.title, status: t.to });
  });
}

/** Admin-mediated dispute resolution: the full amount goes to one side. */
export function resolveDispute(db: Db, adminId: string, taskId: string, outcome: "RELEASE" | "REFUND", note: string): void {
  tx(db, () => {
    const task = loadTask(db, taskId);
    // Admins can also trade on the platform; nobody may decide where the credits of their own task go.
    if (task.client_id === adminId || task.provider_id === adminId) {
      throw forbidden("You are a party to this task; another admin must resolve the dispute");
    }
    const to: TaskStatus = outcome === "RELEASE" ? "COMPLETED" : "CANCELLED";
    const changed = run(db, "UPDATE tasks SET status = ?, updated_at = ? WHERE id = ? AND status = 'DISPUTED'", [to, now(), taskId]);
    if (changed.changes !== 1) throw conflict("This task is not in dispute", "NOT_DISPUTED");
    const d = run(
      db,
      "UPDATE disputes SET status = 'RESOLVED', outcome = ?, resolved_by = ?, resolution_note = ?, resolved_at = ? WHERE task_id = ? AND status = 'OPEN'",
      [outcome, adminId, note, now(), taskId],
    );
    if (d.changes !== 1) throw new AppError(500, "INTERNAL", "Dispute record missing");

    if (outcome === "RELEASE") releaseEscrow(db, taskId, adminId, true);
    else refundEscrow(db, taskId, adminId, true);

    event(db, taskId, adminId, `resolve_${outcome.toLowerCase()}`, "DISPUTED", to, note);
    audit(db, adminId, "DISPUTE_RESOLVED", taskId, { outcome, note });
    for (const uid of [task.client_id, task.provider_id]) {
      notify(db, uid, "DISPUTE_RESOLVED", { taskId, title: task.title, outcome });
    }
  });
}
