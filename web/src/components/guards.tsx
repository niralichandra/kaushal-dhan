import type { ReactNode } from "react";
import { Link, Navigate, useLocation } from "react-router-dom";
import { useAuth } from "../auth/AuthContext";
import { Empty, LoadingBlock } from "./ui";

/** Sends anonymous users to /login, remembering where they wanted to go. */
export function RequireAuth({ children }: { children: ReactNode }) {
  const { status } = useAuth();
  const location = useLocation();
  if (status === "loading") return <LoadingBlock />;
  if (status === "anonymous") return <Navigate to={`/login?next=${encodeURIComponent(location.pathname + location.search)}`} replace />;
  return <>{children}</>;
}

export function RequireVerified({ children }: { children: ReactNode }) {
  const { me } = useAuth();
  return (
    <RequireAuth>
      {me && !me.emailVerified ? (
        <Empty title="Verify your email first">
          Check your inbox for the verification link — it also unlocks your welcome credits.
        </Empty>
      ) : children}
    </RequireAuth>
  );
}

export function RequireAdmin({ children }: { children: ReactNode }) {
  const { me } = useAuth();
  return (
    <RequireAuth>
      {me && me.role !== "ADMIN" ? <Empty title="Admins only" action={<Link to="/" className="btn btn-secondary">Go home</Link>} /> : children}
    </RequireAuth>
  );
}

/** Keeps logged-in users away from login/register pages. */
export function AnonymousOnly({ children }: { children: ReactNode }) {
  const { status } = useAuth();
  const next = new URLSearchParams(useLocation().search).get("next");
  if (status === "loading") return <LoadingBlock rows={1} />;
  if (status === "authenticated") return <Navigate to={safeNext(next)} replace />;
  return <>{children}</>;
}

/** Only allow same-site relative redirects (prevents open redirects via ?next=). */
export function safeNext(next: string | null | undefined): string {
  return next && next.startsWith("/") && !next.startsWith("//") && !next.startsWith("/\\") ? next : "/tasks";
}
