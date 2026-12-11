import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from "react";
import { ApiError, setCsrfToken } from "../api/client";
import { auth, credits, notifications } from "../api/endpoints";
import type { AuthResponse, CreditBreakdown, Me } from "../api/types";

interface AuthState {
  status: "loading" | "anonymous" | "authenticated";
  me: Me | null;
  balance: CreditBreakdown | null;
  unread: number;
  login: (email: string, password: string) => Promise<Me>;
  register: (email: string, password: string, displayName: string) => Promise<Me>;
  adopt: (res: AuthResponse) => Me;
  logout: () => Promise<void>;
  setMe: (me: Me) => void;
  /** Re-fetches balance and unread count (call after anything that moves credits). */
  refreshCounters: () => void;
}

const AuthContext = createContext<AuthState | null>(null);

const POLL_MS = 30_000;

export function AuthProvider({ children }: { children: ReactNode }) {
  const [status, setStatus] = useState<AuthState["status"]>("loading");
  const [me, setMeState] = useState<Me | null>(null);
  const [balance, setBalance] = useState<CreditBreakdown | null>(null);
  const [unread, setUnread] = useState(0);

  const adopt = useCallback((res: AuthResponse) => {
    setCsrfToken(res.csrfToken);
    setMeState(res.user);
    setStatus("authenticated");
    return res.user;
  }, []);

  const clear = useCallback(() => {
    setCsrfToken(null);
    setMeState(null);
    setBalance(null);
    setUnread(0);
    setStatus("anonymous");
  }, []);

  useEffect(() => {
    auth.me().then(adopt, (e: unknown) => {
      if (e instanceof ApiError && e.status === 401) clear();
      else setStatus("anonymous"); // server unreachable: show the public site, pages surface errors
    });
  }, [adopt, clear]);

  const refreshCounters = useCallback(() => {
    if (status !== "authenticated") return;
    credits.balance().then((r) => setBalance(r.balance), () => {});
    notifications.unreadCount().then((r) => setUnread(r.unreadCount), (e: unknown) => {
      if (e instanceof ApiError && e.status === 401) clear(); // session expired elsewhere
    });
  }, [status, clear]);

  useEffect(() => {
    if (status !== "authenticated") return;
    refreshCounters();
    const id = window.setInterval(() => {
      if (document.visibilityState === "visible") refreshCounters();
    }, POLL_MS);
    return () => window.clearInterval(id);
  }, [status, refreshCounters]);

  const value = useMemo<AuthState>(() => ({
    status, me, balance, unread, adopt, refreshCounters,
    setMe: setMeState,
    login: async (email, password) => adopt(await auth.login({ email, password })),
    register: async (email, password, displayName) => adopt(await auth.register({ email, password, displayName })),
    logout: async () => {
      try { await auth.logout(); } finally { clear(); }
    },
  }), [status, me, balance, unread, adopt, refreshCounters, clear]);

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export function useAuth(): AuthState {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error("useAuth must be used inside <AuthProvider>");
  return ctx;
}
