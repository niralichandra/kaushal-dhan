import { useEffect, useRef, useState, type FormEvent } from "react";
import { Link, useLocation, useParams, useSearchParams } from "react-router-dom";
import { tasks } from "../api/endpoints";
import type { TaskDetail, TaskStatus } from "../api/types";
import { useAuth } from "../auth/AuthContext";
import { useToast } from "../components/toast";
import { Alert, Avatar, Button, Dialog, Empty, ErrorAlert, ErrorState, Field, Ksc, LoadingBlock, Pagination, StatusBadge, useSubmit } from "../components/ui";
import { formatDateTime, STATUS_LABEL, timeAgo } from "../lib/format";
import { useVisibleInterval } from "../lib/interaction";
import { ACTION_DONE, availableActions, FINAL_STATUSES, isMyTurn, nextStepHint, type ActionSpec } from "../lib/taskActions";
import { useAsync } from "../lib/useAsync";

type RoleTab = "any" | "client" | "provider";
const TABS: { id: RoleTab; label: string }[] = [
  { id: "any", label: "All" },
  { id: "client", label: "I requested" },
  { id: "provider", label: "I'm providing" },
];
const STATUS_FILTERS: (TaskStatus | "")[] = ["", "REQUESTED", "ACCEPTED", "IN_PROGRESS", "SUBMITTED", "DISPUTED", "COMPLETED", "CANCELLED", "REJECTED"];

export function TasksPage() {
  const { me } = useAuth();
  const [params, setParams] = useSearchParams();
  const role = (["client", "provider"].includes(params.get("role") ?? "") ? params.get("role") : "any") as RoleTab;
  const status = (params.get("status") ?? "") as TaskStatus | "";
  const page = Number(params.get("page")) || 1;
  const { data, error, loading, reload } = useAsync(() => tasks.list({ role, status: status || undefined, page }), [role, status, page]);

  const set = (k: string, v: string | number | undefined) => {
    const next = new URLSearchParams(params);
    if (v === undefined || v === "" || v === "any") next.delete(k); else next.set(k, String(v));
    if (k !== "page") next.delete("page");
    setParams(next);
  };

  return (
    <>
      <div className="page-head">
        <div><h1>My tasks</h1><p>Everything you've requested or are working on.</p></div>
        <div className="field" style={{ minWidth: 200 }}>
          <label htmlFor="status-filter" className="visually-hidden">Filter by status</label>
          <select id="status-filter" className="select" value={status} onChange={(e) => set("status", e.target.value)}>
            {STATUS_FILTERS.map((s) => <option key={s} value={s}>{s ? STATUS_LABEL[s] : "Any status"}</option>)}
          </select>
        </div>
      </div>
      <div className="tabs" role="tablist">
        {TABS.map((t) => (
          <button key={t.id} role="tab" className="tab" aria-selected={role === t.id} onClick={() => set("role", t.id)}>{t.label}</button>
        ))}
      </div>
      {loading && !data ? <LoadingBlock /> : error ? <ErrorState error={error} onRetry={reload} /> : data!.items.length === 0 ? (
        <Empty title={status || role !== "any" ? "No tasks match" : "No tasks yet"}
          action={role === "provider" ? <Link to="/listings/new" className="btn btn-primary">Offer a service</Link> : <Link to="/listings" className="btn btn-primary">Explore services</Link>}>
          {role === "provider" ? "When someone requests one of your services, it shows up here." : "Find a service you need and request it — your credits stay in escrow until you accept the work."}
        </Empty>
      ) : (
        <>
          <div className="card" style={{ padding: 0, opacity: loading ? 0.6 : 1 }}>
            {data!.items.map((t) => {
              const iAmClient = t.clientId === me?.id;
              return (
                <div key={t.id} className="task-row">
                  <div style={{ minWidth: 0 }}>
                    <Link to={`/tasks/${t.id}`} className="title">{t.title}</Link>
                    <div className="small muted">
                      {iAmClient ? <>Provider: {t.providerName}</> : <>Client: {t.clientName}</>}
                      <span className="when"> · updated {timeAgo(t.updatedAt)}</span>
                    </div>
                  </div>
                  <span className="row" style={{ gap: 6, justifyContent: "flex-end" }}>
                    {isMyTurn(t.status, iAmClient ? "CLIENT" : "PROVIDER") && <span className="badge badge-turn badge-plain">Your turn</span>}
                    <StatusBadge status={t.status} />
                  </span>
                  <span className={iAmClient ? "" : "muted"}><Ksc amount={t.priceKsc} /></span>
                </div>
              );
            })}
          </div>
          <Pagination page={data!.page} totalPages={data!.totalPages} onPage={(p) => set("page", p)} />
        </>
      )}
    </>
  );
}

const FLOW: TaskStatus[] = ["REQUESTED", "ACCEPTED", "IN_PROGRESS", "SUBMITTED", "COMPLETED"];

function Progress({ status }: { status: TaskStatus }) {
  const idx = FLOW.indexOf(status);
  if (idx < 0) return null;
  return (
    <div className="progress" role="img" aria-label={`Step ${idx + 1} of ${FLOW.length}: ${STATUS_LABEL[status]}`}>
      {FLOW.map((s, i) => <span key={s} className={i < idx || status === "COMPLETED" ? "done" : i === idx ? "current" : ""}>{STATUS_LABEL[s]}</span>)}
    </div>
  );
}

const EVENT_TEXT: Record<string, string> = {
  request: "requested the service",
  accept: "accepted the request",
  reject: "declined the request",
  start: "started work",
  submit: "delivered the work",
  complete: "accepted the delivery — payment released",
  auto_complete: "released the payment automatically — the delivery went unanswered for at least 7 days",
  request_revision: "asked for changes",
  cancel: "cancelled the task",
  dispute: "opened a dispute",
  resolve_release: "resolved the dispute in the provider's favour",
  resolve_refund: "resolved the dispute in the client's favour",
};

function ActionBar({ task, role, onDone }: { task: TaskDetail; role: "CLIENT" | "PROVIDER"; onDone: (t: TaskDetail) => void }) {
  const [active, setActive] = useState<ActionSpec | null>(null);
  const [note, setNote] = useState("");
  const toast = useToast();
  const act = useSubmit((spec: ActionSpec, n?: string) => tasks.act(task.id, spec.action, n));
  const actions = availableActions(task.status, role);
  if (actions.length === 0) return null;

  async function perform(spec: ActionSpec, n?: string) {
    const r = await act.run(spec, n);
    if (r.ok) { setActive(null); setNote(""); toast({ message: ACTION_DONE[spec.action] }); onDone(r.value.task); }
  }

  function start(spec: ActionSpec) {
    act.setError(null);
    if (spec.notePrompt || spec.confirm) setActive(spec);
    else void perform(spec);
  }

  return (
    <>
      <ErrorAlert error={!active ? act.error : null} />
      <div className="row">
        {actions.map((a) => (
          <Button key={a.action} tone={a.tone} loading={act.pending && !active} disabled={act.pending} onClick={() => start(a)}>{a.label}</Button>
        ))}
      </div>
      {active && (
        <Dialog title={active.label} onClose={() => { if (!act.pending) setActive(null); }}>
          <form onSubmit={(e: FormEvent) => { e.preventDefault(); void perform(active, active.notePrompt ? note.trim() : undefined); }} className="stack">
            {active.confirm && <p style={{ margin: 0 }}>{active.confirm}</p>}
            {active.notePrompt && (
              <Field label={active.notePrompt}>
                {(p) => <textarea {...p} className="textarea" required maxLength={5000} value={note} onChange={(e) => setNote(e.target.value)} />}
              </Field>
            )}
            <ErrorAlert error={act.error} />
            <div className="actions">
              <Button type="button" tone="ghost" onClick={() => setActive(null)} disabled={act.pending}>Back</Button>
              <Button type="submit" tone={active.tone === "danger" ? "danger" : "primary"} loading={act.pending} disabled={Boolean(active.notePrompt) && !note.trim()}>
                {active.label}
              </Button>
            </div>
          </form>
        </Dialog>
      )}
    </>
  );
}

const RATING_WORDS = ["", "Poor", "Fair", "Good", "Very good", "Excellent"];

function ReviewForm({ task, onDone }: { task: TaskDetail; onDone: (t: TaskDetail) => void }) {
  const [rating, setRating] = useState(0);
  const [hovered, setHovered] = useState(0);
  const toast = useToast();
  const shown = hovered || rating;
  const [comment, setComment] = useState("");
  const submit = useSubmit(() => tasks.review(task.id, rating, comment.trim()));
  return (
    <form className="card-flat stack" onSubmit={async (e) => { e.preventDefault(); const r = await submit.run(); if (r.ok) { toast({ message: "Review published" }); onDone(r.value.task); } }}>
      <h2 style={{ fontSize: "1.1rem", margin: 0 }}>Leave a review</h2>
      <fieldset style={{ border: 0, padding: 0, margin: 0 }}>
        <legend className="label">Rating</legend>
        <div className="rating-input" onMouseLeave={() => setHovered(0)}>
          {[1, 2, 3, 4, 5].map((n) => (
            <button type="button" key={n} className={n <= shown ? "on" : ""} aria-label={`${n} star${n > 1 ? "s" : ""}`} aria-pressed={n === rating} onMouseEnter={() => setHovered(n)} onClick={() => setRating(n)}>★</button>
          ))}
          <span className="small muted" aria-hidden>{RATING_WORDS[shown]}</span>
        </div>
      </fieldset>
      <Field label="Comment (optional)">{(p) => <textarea {...p} className="textarea" maxLength={1000} value={comment} onChange={(e) => setComment(e.target.value)} />}</Field>
      <ErrorAlert error={submit.error} />
      <div><Button type="submit" disabled={rating === 0} loading={submit.pending}>Submit review</Button></div>
    </form>
  );
}

const LIVE_MS = 10_000;

/** The server only ever appends to these, so fewer of them means an older answer that arrived late. */
const version = (t: TaskDetail) => t.events.length + t.reviews.length;

export function TaskDetailPage() {
  const { id = "" } = useParams();
  const location = useLocation();
  const { me, refreshCounters } = useAuth();
  const { data, error, loading, reload, setData } = useAsync(() => tasks.get(id), [id]);
  const current = useRef(data?.task);
  useEffect(() => { current.current = data?.task; });

  // Show what the other person does without a reload. Failures are ignored: the next check simply tries again.
  useVisibleInterval(() => {
    tasks.get(id).then(({ task }) => {
      const shown = current.current;
      if (!shown || shown.id !== task.id) return;
      if (version(task) > version(shown)) { setData({ task }); refreshCounters(); }
      else if (version(task) === version(shown) && task.autoReleaseAt !== shown.autoReleaseAt) setData({ task });
    }, () => {});
  }, LIVE_MS, !!data && !FINAL_STATUSES.includes(data.task.status));

  if (loading && !data) return <LoadingBlock />;
  if (error || !data) return <ErrorState error={error ?? new Error("Not found")} onRetry={reload} />;
  const t = data.task;
  const role = t.clientId === me?.id ? "CLIENT" : t.providerId === me?.id ? "PROVIDER" : null;
  const other = role === "CLIENT" ? { id: t.providerId, name: t.providerName, label: "Provider" } : { id: t.clientId, name: t.clientName, label: "Client" };
  const myReview = t.reviews.find((r) => r.reviewerId === me?.id);
  const theirReview = t.reviews.find((r) => r.reviewerId !== me?.id);

  const onDone = (updated: TaskDetail) => { setData({ task: updated }); refreshCounters(); };

  return (
    <>
      <nav className="small muted" aria-label="Breadcrumb" style={{ marginBottom: 12 }}><Link to="/tasks">My tasks</Link> / Task</nav>
      {(location.state as { justRequested?: boolean } | null)?.justRequested && t.status === "REQUESTED" && (
        <div style={{ marginBottom: 16 }}><Alert tone="success">Request sent! {t.priceKsc} KSC is now held in escrow.</Alert></div>
      )}
      <div className="split">
        <div className="stack">
          <div>
            <div className="row" style={{ marginBottom: 8 }}><StatusBadge status={t.status} /></div>
            <h1>{t.title}</h1>
            <Progress status={t.status} />
            <p className="muted" style={{ margin: 0 }}>{nextStepHint(t.status, role)}</p>
            {t.autoReleaseAt && (
              <p className="muted" style={{ margin: "4px 0 0" }}>
                {role === "CLIENT" ? "If you don't respond" : "If the client doesn't respond"}, payment is released automatically after{" "}
                <time dateTime={t.autoReleaseAt}>{formatDateTime(t.autoReleaseAt)}</time>.
              </p>
            )}
          </div>

          {role && <ActionBar task={t} role={role} onDone={onDone} />}

          {t.dispute && (
            <Alert tone={t.dispute.status === "OPEN" ? "warning" : "info"}>
              <strong>{t.dispute.status === "OPEN" ? "Dispute open" : `Dispute resolved — ${t.dispute.outcome === "RELEASE" ? "paid to the provider" : "refunded to the client"}`}</strong>
              <div style={{ marginTop: 4 }}>Reason: {t.dispute.reason}</div>
              {t.dispute.resolutionNote && <div style={{ marginTop: 4 }}>Admin note: {t.dispute.resolutionNote}</div>}
            </Alert>
          )}

          {t.requirements && (
            <div className="card-flat">
              <h2 style={{ fontSize: "1.05rem" }}>Client's requirements</h2>
              <p style={{ whiteSpace: "pre-wrap", margin: 0, overflowWrap: "anywhere" }}>{t.requirements}</p>
            </div>
          )}

          <div className="card-flat">
            <h2 style={{ fontSize: "1.05rem" }}>Timeline</h2>
            <ol className="timeline">
              {t.events.map((e, i) => (
                <li key={i} className="timeline-item">
                  <span className="dot" aria-hidden />
                  <div><strong>{e.actorId === me?.id ? "You" : e.actorName ?? "Kaushal Dhan"}</strong> {EVENT_TEXT[e.action] ?? e.action}</div>
                  <time className="small muted" dateTime={e.createdAt}>{formatDateTime(e.createdAt)}</time>
                  {e.note && <div className="note">{e.note}</div>}
                </li>
              ))}
            </ol>
          </div>

          {t.status === "COMPLETED" && role && !myReview && <ReviewForm task={t} onDone={onDone} />}
          {(myReview || theirReview) && (
            <div className="card-flat stack-sm">
              <h2 style={{ fontSize: "1.05rem", margin: 0 }}>Reviews</h2>
              {myReview && <p style={{ margin: 0 }}><strong>You</strong> rated {other.name} {"★".repeat(myReview.rating)}{myReview.comment && ` — “${myReview.comment}”`}</p>}
              {theirReview && <p style={{ margin: 0 }}><strong>{other.name}</strong> rated you {"★".repeat(theirReview.rating)}{theirReview.comment && ` — “${theirReview.comment}”`}</p>}
            </div>
          )}
        </div>

        <aside className="card stack sticky">
          <div className="row-between">
            <span className="muted">Price</span>
            <Ksc amount={t.priceKsc} />
          </div>
          <div className="row-between small">
            <span className="muted">Escrow</span>
            <span>{t.escrowStatus === "HELD" ? "Held safely" : t.escrowStatus === "RELEASED" ? "Released to provider" : t.escrowStatus === "REFUNDED" ? "Refunded to client" : "—"}</span>
          </div>
          <hr style={{ margin: "4px 0" }} />
          <Link to={`/users/${other.id}`} className="row" style={{ gap: 12, textDecoration: "none", color: "inherit" }}>
            <Avatar name={other.name} size={40} />
            <div><div className="small muted">{other.label}</div><strong>{other.name}</strong></div>
          </Link>
          <Link to={`/listings/${t.listingId}`} className="small">View original listing →</Link>
          <details>
            <summary className="small muted" style={{ cursor: "pointer" }}>Agreed scope</summary>
            <p className="small" style={{ whiteSpace: "pre-wrap", marginTop: 8 }}>{t.scope}</p>
          </details>
        </aside>
      </div>
    </>
  );
}
