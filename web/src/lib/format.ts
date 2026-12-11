import type { CreditTxType, Notification, TaskStatus } from "../api/types";

const dateFmt = new Intl.DateTimeFormat(undefined, { day: "numeric", month: "short", year: "numeric" });
const dateTimeFmt = new Intl.DateTimeFormat(undefined, { day: "numeric", month: "short", hour: "numeric", minute: "2-digit" });
const rtf = new Intl.RelativeTimeFormat(undefined, { numeric: "auto" });

export const formatDate = (iso: string) => dateFmt.format(new Date(iso));
export const formatDateTime = (iso: string) => dateTimeFmt.format(new Date(iso));

export function timeAgo(iso: string, now = Date.now()): string {
  const s = Math.round((new Date(iso).getTime() - now) / 1000);
  const abs = Math.abs(s);
  if (abs < 60) return rtf.format(s, "second");
  if (abs < 3600) return rtf.format(Math.round(s / 60), "minute");
  if (abs < 86_400) return rtf.format(Math.round(s / 3600), "hour");
  if (abs < 30 * 86_400) return rtf.format(Math.round(s / 86_400), "day");
  return formatDate(iso);
}

export const formatKsc = (n: number) => `${n.toLocaleString()} KSC`;

export const STATUS_LABEL: Record<TaskStatus, string> = {
  REQUESTED: "Requested",
  ACCEPTED: "Accepted",
  IN_PROGRESS: "In progress",
  SUBMITTED: "Delivered",
  COMPLETED: "Completed",
  REJECTED: "Declined",
  CANCELLED: "Cancelled",
  DISPUTED: "In dispute",
};

export const TX_LABEL: Record<CreditTxType, string> = {
  ISSUANCE_STARTER: "Welcome credits",
  ISSUANCE_ADMIN: "Credit grant",
  ESCROW_RESERVE: "Reserved for task",
  ESCROW_RELEASE: "Payment released",
  ESCROW_REFUND: "Refund",
};

export const NOTIFICATION_TEXT: Record<string, (title: string) => string> = {
  TASK_REQUESTED: (t) => `New request for “${t}”`,
  TASK_ACCEPTED: (t) => `Your request “${t}” was accepted`,
  TASK_REJECTED: (t) => `Your request “${t}” was declined — credits refunded`,
  TASK_STARTED: (t) => `Work started on “${t}”`,
  TASK_SUBMITTED: (t) => `“${t}” was delivered — review it`,
  TASK_COMPLETED: (t) => `“${t}” was accepted — payment released`,
  TASK_REVIEW_REMINDER: (t) => `Reminder: review “${t}” before payment is released automatically`,
  TASK_AUTO_COMPLETED: (t) => `“${t}” was completed automatically without a response — payment released`,
  TASK_REVISION_REQUESTED: (t) => `A revision was requested on “${t}”`,
  TASK_CANCELLED: (t) => `“${t}” was cancelled`,
  TASK_DISPUTED: (t) => `A dispute was opened on “${t}”`,
  DISPUTE_RESOLVED: (t) => `The dispute on “${t}” was resolved`,
  REVIEW_RECEIVED: (t) => `You received a review for “${t}”`,
  CREDITS_GRANTED: () => "You received a credit grant",
};

export const notificationText = (n: Pick<Notification, "type" | "data">) =>
  (NOTIFICATION_TEXT[n.type] ?? (() => n.type))(String(n.data.title ?? "your task"));

export function initials(name: string): string {
  return name.split(/\s+/).filter(Boolean).slice(0, 2).map((p) => p[0]!.toUpperCase()).join("") || "?";
}

export const pluralize = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
