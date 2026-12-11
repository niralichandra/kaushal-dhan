import { useEffect, useRef, useState } from "react";

export const prefersReducedMotion = () =>
  typeof window.matchMedia === "function" && window.matchMedia("(prefers-reduced-motion: reduce)").matches;

/** Counts from the previous value to the new one. The first value is shown immediately. */
export function useCountUp(value: number, durationMs = 700): { shown: number; moving: "up" | "down" | null } {
  const [shown, setShown] = useState(value);
  const [moving, setMoving] = useState<"up" | "down" | null>(null);
  const current = useRef(value);
  useEffect(() => {
    const from = current.current;
    if (from === value) { setMoving(null); return; } // also when a change is undone halfway
    if (prefersReducedMotion()) { current.current = value; setShown(value); return; }
    setMoving(value > from ? "up" : "down");
    let start: number | undefined; // the first frame's own timestamp: no other clock is guaranteed to match it
    let frame = requestAnimationFrame(function tick(now: number) {
      start ??= now;
      const t = Math.min(1, (now - start) / durationMs);
      current.current = t === 1 ? value : Math.round(from + (value - from) * (1 - (1 - t) ** 3));
      setShown(current.current);
      if (t < 1) frame = requestAnimationFrame(tick);
      else setMoving(null);
    });
    return () => cancelAnimationFrame(frame);
  }, [value, durationMs]);
  return { shown, moving };
}

/** Pressing "/" anywhere outside a text field jumps to the page's search box. */
export function useSlashToFocus(inputId: string) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "/" || e.ctrlKey || e.metaKey || e.altKey || e.defaultPrevented) return;
      const el = e.target as HTMLElement | null;
      if (el?.closest?.("input, textarea, select, [contenteditable='true'], [role='dialog']")) return;
      const input = document.getElementById(inputId) as HTMLInputElement | null;
      if (!input) return;
      e.preventDefault();
      input.focus();
      input.select();
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [inputId]);
}

/** Runs `fn` every `ms` while the tab is visible, and right away when the user comes back to it. */
export function useVisibleInterval(fn: () => void, ms: number, enabled: boolean) {
  const latest = useRef(fn);
  useEffect(() => { latest.current = fn; });
  useEffect(() => {
    if (!enabled) return;
    const tick = () => { if (document.visibilityState === "visible") latest.current(); };
    const timer = window.setInterval(tick, ms);
    document.addEventListener("visibilitychange", tick);
    return () => { window.clearInterval(timer); document.removeEventListener("visibilitychange", tick); };
  }, [ms, enabled]);
}
