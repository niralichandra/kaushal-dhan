import type { AppContext } from "../../context.js";
import { all, get, isUniqueViolation, newId, now, run, tx, type Db } from "../../db/index.js";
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

/** `actorId` null means the platform itself. */
function event(db: Db, taskId: string, actorId: string | null, action: string, from: TaskStatus | null, to: TaskStatus, note?: string) {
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

/** A delivery the client neither accepts, sends back nor disputes for this long is accepted automatically. */
export const AUTO_RELEASE_DAYS = 7;
const AUTO_RELEASE_MS = AUTO_RELEASE_DAYS * 86_400_000;
/** The client is reminded once per delivery after this many unanswered days. */
export const REMINDER_DAYS = 5;
const REMINDER_MS = REMINDER_DAYS * 86_400_000;
/** Nothing is released until this long after the reminder, however late the reminder was (e.g. server downtime). */
const NOTICE_MS = AUTO_RELEASE_MS - REMINDER_MS;

/**
 * The release date if the client is reminded at `remindedMs`. `deliveredAt` is the task's `updated_at`: it only
 * changes with the status, so for a SUBMITTED task it is the latest delivery, and a revision restarts the period.
 */
const releaseDate = (deliveredAt: string, remindedMs: number) =>
  new Date(Math.max(Date.parse(deliveredAt) + AUTO_RELEASE_MS, remindedMs + NOTICE_MS)).toISOString();

/** When a delivered task will be released automatically, or null if it won't be. An estimate until the reminder is sent. */
export function autoReleaseAt(db: Db, taskId: string, nowMs = Date.now()): string | null {
  const t = get<{ deliveredAt: string; fixed: string | null }>(
    db,
    `SELECT t.updated_at AS deliveredAt, CASE WHEN t.reminded_delivery_at = t.updated_at THEN t.auto_release_at END AS fixed
       FROM tasks t JOIN users p ON p.id = t.provider_id WHERE t.id = ? AND t.status = 'SUBMITTED' AND p.status = 'ACTIVE'`,
    [taskId],
  );
  return t ? t.fixed ?? releaseDate(t.deliveredAt, nowMs) : null;
}

/**
 * Pays providers whose delivery has gone unanswered for AUTO_RELEASE_DAYS, but only once the client has been warned
 * about that delivery by `remindClients` and the notice period is over. Suspended providers are skipped (a payout
 * can't be undone, a hold can); they are picked up if reinstated. Returns how many tasks were completed.
 */
export function releaseOverdue(db: Db, onError: (err: unknown) => void, nowMs = Date.now()): number {
  const due = all<{ id: string }>(
    db,
    `SELECT t.id FROM tasks t JOIN users u ON u.id = t.provider_id
      WHERE t.status = 'SUBMITTED' AND t.reminded_delivery_at = t.updated_at AND t.auto_release_at <= ? AND u.status = 'ACTIVE'
      ORDER BY t.auto_release_at`,
    [new Date(nowMs).toISOString()],
  );
  let released = 0;
  for (const { id } of due) {
    try {
      tx(db, () => {
        const task = loadTask(db, id);
        const changed = run(db, "UPDATE tasks SET status = 'COMPLETED', updated_at = ? WHERE id = ? AND status = 'SUBMITTED'", [now(), id]);
        if (changed.changes !== 1) return; // the client acted in the meantime
        releaseEscrow(db, id, null);
        event(db, id, null, "auto_complete", "SUBMITTED", "COMPLETED");
        audit(db, null, "TASK_AUTO_COMPLETED", id, { amount: task.price_ksc });
        for (const uid of [task.client_id, task.provider_id]) {
          notify(db, uid, "TASK_AUTO_COMPLETED", { taskId: id, title: task.title, status: "COMPLETED" });
        }
        released++;
      });
    } catch (err) {
      onError(err); // one broken task must not hold up everyone else's payment
    }
  }
  return released;
}

/**
 * Reminds clients, in the app and by email, of deliveries that will soon be released automatically, and fixes the
 * release date. A reminder missed on day 5 is sent as soon as the server is back, which moves the release so the
 * client still gets full notice. Returns how many were sent.
 */
export function remindClients(ctx: Pick<AppContext, "db" | "mailer" | "config" | "log">, nowMs = Date.now()): number {
  const { db } = ctx;
  const due = all<{ id: string; title: string; price: number; deliveredAt: string; clientId: string; clientStatus: string; email: string; providerName: string }>(
    db,
    `SELECT t.id, t.title, t.price_ksc AS price, t.updated_at AS deliveredAt, t.client_id AS clientId,
            c.status AS clientStatus, c.email, pp.display_name AS providerName
       FROM tasks t JOIN users c ON c.id = t.client_id JOIN users p ON p.id = t.provider_id JOIN profiles pp ON pp.user_id = t.provider_id
      WHERE t.status = 'SUBMITTED' AND t.updated_at <= ? AND t.reminded_delivery_at IS NOT t.updated_at
        AND p.status = 'ACTIVE' ORDER BY t.updated_at`,
    [new Date(nowMs - REMINDER_MS).toISOString()],
  );
  let sent = 0;
  for (const t of due) {
    const releaseAt = releaseDate(t.deliveredAt, nowMs);
    try {
      tx(db, () => {
        // Must not touch `updated_at`: that is the delivery time the release date is counted from.
        run(db, "UPDATE tasks SET reminded_delivery_at = ?, auto_release_at = ? WHERE id = ?", [t.deliveredAt, releaseAt, t.id]);
        notify(db, t.clientId, "TASK_REVIEW_REMINDER", { taskId: t.id, title: t.title, releaseAt });
      });
    } catch (err) {
      ctx.log(err); // retried on the next run; the task can't be released before that
      continue;
    }
    sent++;
    // A suspended client can't log in to respond, so no email, but the provider's payment must not wait forever.
    if (t.clientStatus !== "ACTIVE") continue;
    // The in-app reminder is already saved, so a mail failure is only logged. User text stays out of the subject header.
    ctx.mailer.send({
      to: t.email,
      subject: "A delivery is waiting for your review",
      text: `${t.providerName} delivered "${t.title}" and is waiting for your response.\n\nAccept it, ask for changes or open a dispute before ${releaseAt.slice(0, 16).replace("T", " ")} UTC. After that, the ${t.price} KSC held in escrow are released to the provider automatically.\n\n${ctx.config.appUrl}/tasks/${t.id}`,
    }).catch(ctx.log);
  }
  return sent;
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
