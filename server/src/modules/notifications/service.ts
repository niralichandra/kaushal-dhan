import { now, run, type Db } from "../../db/index.js";

export type NotificationType =
  | "TASK_REQUESTED" | "TASK_ACCEPTED" | "TASK_REJECTED" | "TASK_STARTED" | "TASK_SUBMITTED"
  | "TASK_COMPLETED" | "TASK_AUTO_COMPLETED" | "TASK_REVIEW_REMINDER" | "TASK_REVISION_REQUESTED" | "TASK_CANCELLED" | "TASK_DISPUTED" | "DISPUTE_RESOLVED"
  | "REVIEW_RECEIVED" | "CREDITS_GRANTED";

export function notify(db: Db, userId: string, type: NotificationType, data: Record<string, unknown>): void {
  run(db, "INSERT INTO notifications (user_id, type, data, created_at) VALUES (?, ?, ?, ?)", [userId, type, JSON.stringify(data), now()]);
}

export function audit(db: Db, actorId: string | null, action: string, target: string | null, data?: Record<string, unknown>): void {
  run(db, "INSERT INTO audit_log (actor_id, action, target, data, created_at) VALUES (?, ?, ?, ?, ?)", [
    actorId, action, target, data ? JSON.stringify(data) : null, now(),
  ]);
}
