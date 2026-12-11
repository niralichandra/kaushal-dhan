import { render } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { vi } from "vitest";
import { App } from "../src/App";
import type { Listing, Me, TaskDetail } from "../src/api/types";

type Handler = (body: unknown, url: URL) => { status?: number; body?: unknown } | unknown;

export interface MockApi {
  calls: { method: string; path: string; body: unknown; headers: Record<string, string> }[];
}

/**
 * Stubs fetch for `/api/*`. Routes are "METHOD /path" (query ignored); a handler may return
 * `{ status, body }` or a plain body (status 200). Unknown routes answer 404.
 */
export function mockApi(routes: Record<string, Handler | object>): MockApi {
  const api: MockApi = { calls: [] };
  vi.stubGlobal("fetch", vi.fn(async (input: string, init: RequestInit = {}) => {
    const url = new URL(input, "http://localhost");
    const method = init.method ?? "GET";
    const path = url.pathname.replace(/^\/api/, "");
    const body = init.body ? JSON.parse(String(init.body)) : undefined;
    api.calls.push({ method, path, body, headers: (init.headers ?? {}) as Record<string, string> });
    const route = routes[`${method} ${path}`];
    if (route === undefined) return json(404, { error: { code: "NOT_FOUND", message: `No mock for ${method} ${path}` } });
    const out = typeof route === "function" ? (route as Handler)(body, url) : route;
    if (out && typeof out === "object" && "status" in out && typeof (out as { status: unknown }).status === "number") {
      const o = out as { status: number; body?: unknown };
      return o.status === 204 ? new Response(null, { status: 204 }) : json(o.status, o.body ?? {});
    }
    return json(200, out);
  }));
  return api;
}

const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });

export function renderAt(path: string) {
  return render(
    <MemoryRouter initialEntries={[path]} future={{ v7_startTransition: true, v7_relativeSplatPath: true }}>
      <App />
    </MemoryRouter>,
  );
}

export const ME: Me = { id: "u-client", email: "c@example.com", emailVerified: true, role: "USER", displayName: "Chandra Client", walletAddress: null };
export const PROVIDER_ME: Me = { ...ME, id: "u-provider", email: "p@example.com", displayName: "Priya Provider" };

export const BALANCE = { available: 100, reserved: 0, pendingIncoming: 0, earned: 0, spent: 0, refunded: 0, promotional: 100, purchased: 0 };

/** Routes every authenticated page needs (session, header counters). */
export function sessionRoutes(me: Me | null, balance = BALANCE) {
  return {
    "GET /auth/me": me ? { user: me, csrfToken: "csrf-123" } : { status: 401, body: { error: { code: "UNAUTHORIZED", message: "Authentication required" } } },
    "GET /credits/balance": { balance },
    "GET /notifications": { items: [], page: 1, pageSize: 1, total: 0, totalPages: 1, unreadCount: 2 },
  };
}

export const LISTING: Listing = {
  id: "l-1", providerId: "u-provider", providerName: "Priya Provider", categorySlug: "design", categoryName: "Design & Creative",
  title: "Custom logo design", description: "A clean, original logo with two revisions.", priceKsc: 30, deliveryDays: 5,
  status: "ACTIVE", createdAt: "2026-12-01T10:00:00.000Z", updatedAt: "2026-12-01T10:00:00.000Z", ratingAverage: 4.5, ratingCount: 2,
};

export function task(overrides: Partial<TaskDetail> = {}): TaskDetail {
  return {
    id: "t-1", listingId: "l-1", title: "Custom logo design", scope: "A clean logo", requirements: "Blue please", priceKsc: 30,
    status: "REQUESTED", createdAt: "2026-12-10T10:00:00.000Z", updatedAt: "2026-12-10T10:00:00.000Z",
    clientId: "u-client", clientName: "Chandra Client", providerId: "u-provider", providerName: "Priya Provider", escrowStatus: "HELD",
    events: [{ action: "request", fromStatus: null, toStatus: "REQUESTED", note: "Blue please", createdAt: "2026-12-10T10:00:00.000Z", actorId: "u-client", actorName: "Chandra Client" }],
    dispute: null, reviews: [],
    ...overrides,
  };
}
