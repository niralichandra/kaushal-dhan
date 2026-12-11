import { Router } from "express";
import { z } from "zod";
import type { AppContext } from "../../context.js";
import { all, get, now, run } from "../../db/index.js";
import { notFound } from "../../lib/errors.js";
import * as v from "../../lib/validate.js";
import { authOf, requireAuth } from "../../middleware/auth.js";

export function notificationsRouter(ctx: AppContext): Router {
  const r = Router();
  const { db } = ctx;

  r.get("/notifications", requireAuth, (req, res) => {
    const userId = authOf(req).userId;
    const q = v.pagination.extend({ unread: z.enum(["true", "false"]).optional() }).parse(req.query);
    const cond = q.unread === "true" ? "user_id = $user AND read_at IS NULL" : "user_id = $user";
    const total = get<{ n: number }>(db, `SELECT COUNT(*) AS n FROM notifications WHERE ${cond}`, { user: userId })!.n;
    const unreadCount = get<{ n: number }>(db, "SELECT COUNT(*) AS n FROM notifications WHERE user_id = ? AND read_at IS NULL", [userId])!.n;
    const items = all<{ id: number; type: string; data: string; readAt: string | null; createdAt: string }>(
      db,
      `SELECT id, type, data, read_at AS readAt, created_at AS createdAt FROM notifications WHERE ${cond}
        ORDER BY id DESC LIMIT $limit OFFSET $offset`,
      { user: userId, limit: q.pageSize, offset: (q.page - 1) * q.pageSize },
    ).map((n) => ({ ...n, data: v.parseJson(n.data) }));
    res.json({ ...v.paged(items, total, q.page, q.pageSize), unreadCount });
  });

  r.post("/notifications/:id/read", requireAuth, (req, res) => {
    const id = z.coerce.number().int().positive().safeParse(req.params.id);
    if (!id.success) throw notFound("Notification");
    const changed = run(db, "UPDATE notifications SET read_at = COALESCE(read_at, ?) WHERE id = ? AND user_id = ?", [now(), id.data, authOf(req).userId]);
    if (changed.changes !== 1) throw notFound("Notification");
    res.status(204).end();
  });

  r.post("/notifications/read-all", requireAuth, (req, res) => {
    run(db, "UPDATE notifications SET read_at = ? WHERE user_id = ? AND read_at IS NULL", [now(), authOf(req).userId]);
    res.status(204).end();
  });

  return r;
}
