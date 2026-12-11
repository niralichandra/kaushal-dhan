import { Router } from "express";
import { z } from "zod";
import type { AppContext } from "../../context.js";
import { all, get, isUniqueViolation, newId, now, run, tx, type Params } from "../../db/index.js";
import { badRequest, conflict, notFound } from "../../lib/errors.js";
import * as v from "../../lib/validate.js";
import { authOf, requireAuth, requireVerified } from "../../middleware/auth.js";
import { notify } from "../notifications/service.js";
import { applyAction, autoReleaseAt, requestTask, type TaskAction, type TaskStatus } from "./service.js";

const ACTIONS = ["accept", "reject", "start", "submit", "complete", "request_revision", "cancel", "dispute"] as const satisfies readonly TaskAction[];
const STATUSES = ["REQUESTED", "ACCEPTED", "IN_PROGRESS", "SUBMITTED", "COMPLETED", "REJECTED", "CANCELLED", "DISPUTED"] as const satisfies readonly TaskStatus[];

const TASK_COLUMNS = `
  t.id, t.listing_id AS listingId, t.title, t.scope, t.requirements, t.price_ksc AS priceKsc, t.status,
  t.created_at AS createdAt, t.updated_at AS updatedAt,
  t.client_id AS clientId, pc.display_name AS clientName, t.provider_id AS providerId, pp.display_name AS providerName,
  e.status AS escrowStatus`;
const TASK_FROM = `
  FROM tasks t
  JOIN profiles pc ON pc.user_id = t.client_id
  JOIN profiles pp ON pp.user_id = t.provider_id
  LEFT JOIN escrows e ON e.task_id = t.id`;

export function tasksRouter(ctx: AppContext): Router {
  const r = Router();
  const { db } = ctx;

  r.post("/tasks", requireVerified, (req, res) => {
    const userId = authOf(req).userId;
    const body = z.object({ listingId: v.uuid, requirements: v.text(5000).default("") }).strict().parse(req.body);
    const key = req.get("idempotency-key");
    if (key !== undefined && !/^[\w-]{8,100}$/.test(key)) throw badRequest("Idempotency-Key must be 8–100 letters, digits, '-' or '_'");
    const { taskId, created } = requestTask(db, userId, { ...body, idempotencyKey: key });
    res.status(created ? 201 : 200).json({ task: taskDetail(taskId, userId, authOf(req).role) });
  });

  r.get("/tasks", requireAuth, (req, res) => {
    const userId = authOf(req).userId;
    const q = v.pagination.extend({ role: z.enum(["client", "provider", "any"]).default("any"), status: z.enum(STATUSES).optional() }).parse(req.query);
    const where = [q.role === "client" ? "t.client_id = $user" : q.role === "provider" ? "t.provider_id = $user" : "(t.client_id = $user OR t.provider_id = $user)"];
    const params: Params = { user: userId };
    if (q.status) { where.push("t.status = $status"); params.status = q.status; }
    const cond = where.join(" AND ");
    const total = get<{ n: number }>(db, `SELECT COUNT(*) AS n FROM tasks t WHERE ${cond}`, params)!.n;
    const items = all(db, `SELECT ${TASK_COLUMNS} ${TASK_FROM} WHERE ${cond} ORDER BY t.updated_at DESC LIMIT $limit OFFSET $offset`, {
      ...params, limit: q.pageSize, offset: (q.page - 1) * q.pageSize,
    });
    res.json(v.paged(items, total, q.page, q.pageSize));
  });

  function taskDetail(taskId: string, userId: string, role: "USER" | "ADMIN") {
    const task = get<{ clientId: string; providerId: string; status: TaskStatus }>(db, `SELECT ${TASK_COLUMNS} ${TASK_FROM} WHERE t.id = ?`, [taskId]);
    if (!task || (task.clientId !== userId && task.providerId !== userId && role !== "ADMIN")) throw notFound("Task");
    const events = all(
      db,
      `SELECT ev.action, ev.from_status AS fromStatus, ev.to_status AS toStatus, ev.note, ev.created_at AS createdAt,
              ev.actor_id AS actorId, p.display_name AS actorName
         FROM task_events ev LEFT JOIN profiles p ON p.user_id = ev.actor_id WHERE ev.task_id = ? ORDER BY ev.id`,
      [taskId],
    );
    const dispute = get(
      db,
      `SELECT opened_by AS openedBy, reason, status, outcome, resolution_note AS resolutionNote, created_at AS createdAt, resolved_at AS resolvedAt
         FROM disputes WHERE task_id = ?`,
      [taskId],
    ) ?? null;
    const reviews = all(
      db, "SELECT reviewer_id AS reviewerId, reviewee_id AS revieweeId, rating, comment, created_at AS createdAt FROM reviews WHERE task_id = ?", [taskId],
    );
    return { ...task, autoReleaseAt: autoReleaseAt(db, taskId), events, dispute, reviews };
  }

  r.get("/tasks/:id", requireAuth, (req, res) => {
    const auth = authOf(req);
    if (!v.uuid.safeParse(req.params.id).success) throw notFound("Task");
    res.json({ task: taskDetail(req.params.id as string, auth.userId, auth.role) });
  });

  r.post("/tasks/:id/actions", requireAuth, (req, res) => {
    const auth = authOf(req);
    if (!v.uuid.safeParse(req.params.id).success) throw notFound("Task");
    const body = z.object({ action: z.enum(ACTIONS), note: v.text(5000).optional() }).strict().parse(req.body);
    applyAction(db, auth.userId, req.params.id as string, body.action, body.note || undefined);
    res.json({ task: taskDetail(req.params.id as string, auth.userId, auth.role) });
  });

  r.post("/tasks/:id/reviews", requireAuth, (req, res) => {
    const auth = authOf(req);
    if (!v.uuid.safeParse(req.params.id).success) throw notFound("Task");
    const body = z.object({ rating: z.number().int().min(1).max(5), comment: v.text(1000).default("") }).strict().parse(req.body);
    const task = get<{ client_id: string; provider_id: string; status: string; title: string }>(
      db, "SELECT client_id, provider_id, status, title FROM tasks WHERE id = ?", [req.params.id as string],
    );
    if (!task || (task.client_id !== auth.userId && task.provider_id !== auth.userId)) throw notFound("Task");
    if (task.status !== "COMPLETED") throw conflict("Only completed tasks can be reviewed", "TASK_NOT_COMPLETED");
    const reviewee = task.client_id === auth.userId ? task.provider_id : task.client_id;
    try {
      tx(db, () => {
        run(db, "INSERT INTO reviews (id, task_id, reviewer_id, reviewee_id, rating, comment, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)", [
          newId(), req.params.id as string, auth.userId, reviewee, body.rating, body.comment, now(),
        ]);
        notify(db, reviewee, "REVIEW_RECEIVED", { taskId: req.params.id, title: task.title, rating: body.rating });
      });
    } catch (err) {
      if (isUniqueViolation(err)) throw conflict("You have already reviewed this task", "ALREADY_REVIEWED");
      throw err;
    }
    res.status(201).json({ task: taskDetail(req.params.id as string, auth.userId, auth.role) });
  });

  return r;
}
