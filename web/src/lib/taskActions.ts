import type { TaskAction, TaskStatus } from "../api/types";

/**
 * Mirror of the server's TRANSITIONS table (server/src/modules/tasks/service.ts), used only to decide
 * which buttons to show. The server remains the authority and re-checks every action.
 */
type Actor = "CLIENT" | "PROVIDER" | "EITHER";

export interface ActionSpec {
  action: TaskAction;
  actor: Actor;
  label: string;
  tone: "primary" | "secondary" | "danger";
  /** When set, the user must write a note; the string is the prompt shown. */
  notePrompt?: string;
  confirm?: string;
}

const SPECS: Record<TaskStatus, ActionSpec[]> = {
  REQUESTED: [
    { action: "accept", actor: "PROVIDER", label: "Accept request", tone: "primary" },
    { action: "reject", actor: "PROVIDER", label: "Decline", tone: "secondary", confirm: "Decline this request? The client's credits will be refunded." },
    { action: "cancel", actor: "CLIENT", label: "Cancel request", tone: "secondary", confirm: "Cancel this request? Your reserved credits will be refunded." },
  ],
  ACCEPTED: [
    { action: "start", actor: "PROVIDER", label: "Start work", tone: "primary" },
    { action: "cancel", actor: "EITHER", label: "Cancel task", tone: "secondary", confirm: "Cancel this task? The client's credits will be refunded." },
  ],
  IN_PROGRESS: [
    { action: "submit", actor: "PROVIDER", label: "Deliver work", tone: "primary", notePrompt: "Describe what you're delivering (links, files, notes)" },
    { action: "cancel", actor: "PROVIDER", label: "Cancel task", tone: "secondary", confirm: "Cancel this task? The client's credits will be refunded." },
    { action: "dispute", actor: "EITHER", label: "Open dispute", tone: "danger", notePrompt: "Explain the problem — an admin will review both sides" },
  ],
  SUBMITTED: [
    { action: "complete", actor: "CLIENT", label: "Accept delivery & pay", tone: "primary", confirm: "Accept the delivery? The reserved credits will be released to the provider. This can't be undone." },
    { action: "request_revision", actor: "CLIENT", label: "Request changes", tone: "secondary", notePrompt: "What should be changed?" },
    { action: "dispute", actor: "CLIENT", label: "Open dispute", tone: "danger", notePrompt: "Explain the problem — an admin will review both sides" },
  ],
  COMPLETED: [],
  REJECTED: [],
  CANCELLED: [],
  DISPUTED: [],
};

export function availableActions(status: TaskStatus, role: "CLIENT" | "PROVIDER" | null): ActionSpec[] {
  if (!role) return [];
  return SPECS[status].filter((s) => s.actor === "EITHER" || s.actor === role);
}

/** Whether the task is waiting for this person to do something (not just possible, but the expected next step). */
export function isMyTurn(status: TaskStatus, role: "CLIENT" | "PROVIDER" | null): boolean {
  if (status === "SUBMITTED") return role === "CLIENT";
  return role === "PROVIDER" && (status === "REQUESTED" || status === "ACCEPTED" || status === "IN_PROGRESS");
}

/** Confirmation shown after an action succeeded. */
export const ACTION_DONE: Record<TaskAction, string> = {
  accept: "Request accepted",
  reject: "Request declined, credits refunded",
  start: "Work started, the client has been notified",
  submit: "Delivery sent, the client will review it",
  complete: "Delivery accepted, thank you!",
  request_revision: "Change request sent",
  cancel: "Task cancelled, credits refunded",
  dispute: "Dispute opened, an admin will review it",
};

export const FINAL_STATUSES: TaskStatus[] = ["COMPLETED", "REJECTED", "CANCELLED"];

/** Plain-language "what happens next" for each status, from the viewer's side. */
export function nextStepHint(status: TaskStatus, role: "CLIENT" | "PROVIDER" | null): string {
  const client = role === "CLIENT";
  switch (status) {
    case "REQUESTED": return client ? "Waiting for the provider to accept. Your credits are held safely in escrow." : "Review the request and accept or decline it.";
    case "ACCEPTED": return client ? "The provider accepted and will start soon." : "Start work when you're ready.";
    case "IN_PROGRESS": return client ? "The provider is working on it." : "Deliver your work when it's ready.";
    case "SUBMITTED": return client ? "Review the delivery: accept to release payment, or request changes." : "Waiting for the client to review your delivery.";
    case "COMPLETED": return client ? "Done — payment was released to the provider." : "Done — the payment is in your available balance.";
    case "REJECTED": return "The request was declined and the credits were refunded.";
    case "CANCELLED": return "This task was cancelled and the credits were refunded.";
    case "DISPUTED": return "An admin is reviewing this dispute. Credits stay in escrow until it's resolved.";
  }
}
