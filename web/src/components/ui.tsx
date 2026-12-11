import { useEffect, useId, useRef, useState, type ButtonHTMLAttributes, type ReactNode } from "react";
import { Link } from "react-router-dom";
import { ApiError } from "../api/client";
import type { TaskStatus } from "../api/types";
import { initials, STATUS_LABEL } from "../lib/format";

type Tone = "primary" | "secondary" | "danger" | "ghost" | "accent";

export function Button({ tone = "primary", size, loading, block, className = "", children, disabled, ...rest }:
  ButtonHTMLAttributes<HTMLButtonElement> & { tone?: Tone; size?: "sm" | "lg"; loading?: boolean; block?: boolean }) {
  const cls = ["btn", `btn-${tone}`, size && `btn-${size}`, block && "btn-block", className].filter(Boolean).join(" ");
  return (
    <button className={cls} disabled={disabled || loading} aria-busy={loading || undefined} {...rest}>
      {loading && <span className="spinner" aria-hidden />}
      {children}
    </button>
  );
}

export function Field({ label, hint, error, children, id }: { label: string; hint?: ReactNode; error?: string; children: (props: { id: string; "aria-invalid"?: boolean; "aria-describedby"?: string }) => ReactNode; id?: string }) {
  const autoId = useId();
  const fieldId = id ?? autoId;
  const describedBy = [hint && `${fieldId}-hint`, error && `${fieldId}-error`].filter(Boolean).join(" ") || undefined;
  return (
    <div className="field">
      <label htmlFor={fieldId}>{label}</label>
      {children({ id: fieldId, "aria-invalid": error ? true : undefined, "aria-describedby": describedBy })}
      {hint && !error && <span className="hint" id={`${fieldId}-hint`}>{hint}</span>}
      {error && <span className="error" id={`${fieldId}-error`}>{error}</span>}
    </div>
  );
}

export function Alert({ tone = "error", children }: { tone?: "error" | "success" | "info" | "warning"; children: ReactNode }) {
  return <div className={`alert alert-${tone}`} role={tone === "error" ? "alert" : "status"}>{children}</div>;
}

/** Shows an error from the API (or anything thrown) in plain language. */
export function ErrorAlert({ error }: { error: unknown }) {
  if (!error) return null;
  const message = error instanceof Error ? error.message : "Something went wrong";
  return <Alert>{message}</Alert>;
}

export function ErrorState({ error, onRetry }: { error: Error; onRetry?: () => void }) {
  const notFound = error instanceof ApiError && error.status === 404;
  return (
    <div className="empty" role="alert">
      <h3>{notFound ? "Not found" : "Couldn't load this"}</h3>
      <p>{notFound ? "It may have been removed, or you may not have access." : error.message}</p>
      {onRetry && !notFound && <Button tone="secondary" onClick={onRetry}>Try again</Button>}
      {notFound && <Link to="/" className="btn btn-secondary">Go home</Link>}
    </div>
  );
}

export function Empty({ title, children, action }: { title: string; children?: ReactNode; action?: ReactNode }) {
  return (
    <div className="empty">
      <h3>{title}</h3>
      {children && <p>{children}</p>}
      {action}
    </div>
  );
}

export function Skeleton({ height = 16, width = "100%", style }: { height?: number; width?: number | string; style?: React.CSSProperties }) {
  return <div className="skeleton" style={{ height, width, ...style }} aria-hidden />;
}

export function LoadingBlock({ rows = 3 }: { rows?: number }) {
  return (
    <div className="stack" aria-busy="true" aria-label="Loading">
      {Array.from({ length: rows }, (_, i) => <Skeleton key={i} height={72} />)}
    </div>
  );
}

export function Ksc({ amount, className = "" }: { amount: number; className?: string }) {
  return (
    <span className={`ksc ${className}`} aria-label={`${amount} Kaushal Credits`}>
      {amount.toLocaleString()}<span className="unit">KSC</span>
    </span>
  );
}

export function Stars({ value, count }: { value: number | null; count?: number }) {
  if (value === null) return <span className="muted small">No reviews yet</span>;
  const full = Math.round(value);
  return (
    <span className="row" style={{ gap: 6 }} aria-label={`Rated ${value} out of 5${count !== undefined ? ` from ${count} reviews` : ""}`}>
      <span className="stars" aria-hidden>{"★".repeat(full)}<span className="off">{"★".repeat(5 - full)}</span></span>
      <span className="small muted nums">{value.toFixed(1)}{count !== undefined && ` (${count})`}</span>
    </span>
  );
}

export function Avatar({ name, url, size = 36 }: { name: string; url?: string | null; size?: number }) {
  return (
    <span className="avatar" style={{ width: size, height: size, fontSize: size * 0.38 }} aria-hidden>
      {url ? <img src={url} alt="" referrerPolicy="no-referrer" /> : initials(name)}
    </span>
  );
}

const STATUS_TONE: Record<TaskStatus, string> = {
  REQUESTED: "info", ACCEPTED: "info", IN_PROGRESS: "warning", SUBMITTED: "warning",
  COMPLETED: "success", REJECTED: "neutral", CANCELLED: "neutral", DISPUTED: "danger",
};

export function StatusBadge({ status }: { status: TaskStatus }) {
  return <span className={`badge badge-${STATUS_TONE[status]}`}>{STATUS_LABEL[status]}</span>;
}

export function Pagination({ page, totalPages, onPage }: { page: number; totalPages: number; onPage: (p: number) => void }) {
  if (totalPages <= 1) return null;
  return (
    <nav className="pagination" aria-label="Pagination">
      <Button tone="secondary" size="sm" disabled={page <= 1} onClick={() => onPage(page - 1)}>← Previous</Button>
      <span className="small muted nums">Page {page} of {totalPages}</span>
      <Button tone="secondary" size="sm" disabled={page >= totalPages} onClick={() => onPage(page + 1)}>Next →</Button>
    </nav>
  );
}

/** Modal dialog with focus handling and Escape to close. */
export function Dialog({ title, children, onClose }: { title: string; children: ReactNode; onClose: () => void }) {
  const ref = useRef<HTMLDivElement>(null);
  const titleId = useId();
  useEffect(() => {
    const previous = document.activeElement as HTMLElement | null;
    const first = ref.current?.querySelector<HTMLElement>("textarea, input, select, button");
    first?.focus();
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") onClose(); };
    document.addEventListener("keydown", onKey);
    return () => { document.removeEventListener("keydown", onKey); previous?.focus(); };
  }, [onClose]);
  return (
    <div className="dialog-backdrop" onMouseDown={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <div className="dialog" role="dialog" aria-modal="true" aria-labelledby={titleId} ref={ref}>
        <h2 id={titleId}>{title}</h2>
        {children}
      </div>
    </div>
  );
}

export type SubmitResult<R> = { ok: true; value: R } | { ok: false; error: unknown };

/**
 * Wraps an async submit: tracks pending state and the last error. `run` resolves to an explicit result,
 * because the `error` state is not updated yet in the same tick a caller awaits `run`.
 */
export function useSubmit<A extends unknown[], R>(fn: (...args: A) => Promise<R>) {
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const run = async (...args: A): Promise<SubmitResult<R>> => {
    setPending(true);
    setError(null);
    try {
      return { ok: true, value: await fn(...args) };
    } catch (e) {
      setError(e);
      return { ok: false, error: e };
    } finally {
      setPending(false);
    }
  };
  const fieldErrors = error instanceof ApiError ? error.fieldErrors() : {};
  return { run, pending, error, setError, fieldErrors };
}

export function BrandMark({ className = "brand-mark" }: { className?: string }) {
  return (
    <svg className={className} viewBox="0 0 32 32" aria-hidden>
      <rect width="32" height="32" rx="8" fill="#1f3a34" />
      <circle cx="16" cy="16" r="8.5" fill="none" stroke="#e8a33d" strokeWidth="3" />
      <circle cx="16" cy="16" r="2.5" fill="#e8a33d" />
    </svg>
  );
}
