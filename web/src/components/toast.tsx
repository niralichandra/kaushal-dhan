import { createContext, useCallback, useContext, useEffect, useRef, useState, type ReactNode } from "react";
import { Link, useLocation } from "react-router-dom";

export interface ToastInput {
  message: string;
  tone?: "success" | "info";
  /** Optional in-app link shown after the message. */
  to?: string;
  linkLabel?: string;
}
interface ToastItem extends ToastInput { id: number }

const MAX_VISIBLE = 3;
const DURATION_MS = 6000;

const ToastContext = createContext<(t: ToastInput) => void>(() => {});

/** Short confirmations of something that already happened. Errors stay next to the form that caused them. */
export function ToastProvider({ children }: { children: ReactNode }) {
  const [items, setItems] = useState<ToastItem[]>([]);
  const nextId = useRef(0);
  const show = useCallback((t: ToastInput) => {
    const id = ++nextId.current;
    setItems((list) => [...list, { ...t, id }].slice(-MAX_VISIBLE));
  }, []);
  const dismiss = useCallback((id: number) => setItems((list) => list.filter((t) => t.id !== id)), []);

  return (
    <ToastContext.Provider value={show}>
      {children}
      {/* Always mounted: screen readers only announce changes inside a live region that already exists. */}
      <div className="toasts" role="log" aria-live="polite" aria-label="Updates">
        {items.map((t) => <Toast key={t.id} toast={t} onDismiss={dismiss} />)}
      </div>
    </ToastContext.Provider>
  );
}

function Toast({ toast, onDismiss }: { toast: ToastItem; onDismiss: (id: number) => void }) {
  const [held, setHeld] = useState(false); // hovering or focusing keeps it open
  const { id } = toast;
  const here = useLocation().pathname;
  useEffect(() => {
    if (held) return;
    const timer = window.setTimeout(() => onDismiss(id), DURATION_MS);
    return () => window.clearTimeout(timer);
  }, [held, id, onDismiss]);
  return (
    <div className={`toast toast-${toast.tone ?? "success"}`}
      onMouseEnter={() => setHeld(true)} onMouseLeave={() => setHeld(false)} onFocus={() => setHeld(true)} onBlur={() => setHeld(false)}>
      <span className="toast-icon" aria-hidden>{toast.tone === "info" ? "i" : "✓"}</span>
      <span className="toast-text">
        {toast.message}
        {toast.to && toast.to !== here && <> <Link to={toast.to} onClick={() => onDismiss(id)}>{toast.linkLabel ?? "View"}</Link></>}
      </span>
      <button type="button" className="toast-close" aria-label="Dismiss" onClick={() => onDismiss(id)}>×</button>
    </div>
  );
}

export const useToast = () => useContext(ToastContext);
