import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { api, ApiError, setCsrfToken, withQuery } from "../src/api/client";
import type { TaskStatus } from "../src/api/types";
import { safeNext } from "../src/components/guards";
import { timeAgo } from "../src/lib/format";
import { availableActions } from "../src/lib/taskActions";
import { mockApi } from "./helpers";

describe("api client", () => {
  it("sends the CSRF token on writes but not on reads", async () => {
    const m = mockApi({ "GET /x": {}, "POST /x": {} });
    setCsrfToken("tok-1");
    await api("GET", "/x");
    await api("POST", "/x", { a: 1 });
    expect(m.calls[0]!.headers["X-CSRF-Token"]).toBeUndefined();
    expect(m.calls[1]!.headers["X-CSRF-Token"]).toBe("tok-1");
    expect(m.calls[1]!.body).toEqual({ a: 1 });
    setCsrfToken(null);
  });

  it("falls back to the kd_csrf cookie after a page reload", async () => {
    const m = mockApi({ "POST /x": {} });
    document.cookie = "kd_csrf=from-cookie; path=/";
    await api("POST", "/x", {});
    expect(m.calls[0]!.headers["X-CSRF-Token"]).toBe("from-cookie");
  });

  it("turns API errors into ApiError with field errors", async () => {
    mockApi({
      "POST /x": { status: 400, body: { error: { code: "VALIDATION_ERROR", message: "Request validation failed", details: [{ path: "email", message: "Invalid email" }] } } },
    });
    const err = await api("POST", "/x", {}).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ApiError);
    expect((err as ApiError).status).toBe(400);
    expect((err as ApiError).fieldErrors()).toEqual({ email: "Invalid email" });
  });

  it("reports network failures in plain language", async () => {
    const { vi } = await import("vitest");
    vi.stubGlobal("fetch", () => Promise.reject(new TypeError("Failed to fetch")));
    await expect(api("GET", "/x")).rejects.toMatchObject({ code: "NETWORK" });
  });

  it("builds query strings without empty values", () => {
    expect(withQuery("/l", { q: "a b", page: 2, category: undefined, skill: "" })).toBe("/l?q=a+b&page=2");
    expect(withQuery("/l", {})).toBe("/l");
  });
});

describe("task actions", () => {
  it("offers role-appropriate actions", () => {
    const names = (s: TaskStatus, r: "CLIENT" | "PROVIDER") => availableActions(s, r).map((a) => a.action);
    expect(names("REQUESTED", "PROVIDER")).toEqual(["accept", "reject"]);
    expect(names("REQUESTED", "CLIENT")).toEqual(["cancel"]);
    expect(names("SUBMITTED", "CLIENT")).toEqual(["complete", "request_revision", "dispute"]);
    expect(names("SUBMITTED", "PROVIDER")).toEqual([]);
    expect(names("COMPLETED", "CLIENT")).toEqual([]);
    expect(availableActions("REQUESTED", null)).toEqual([]);
  });

  it("matches the server's transition table exactly", () => {
    // Guards against the UI drifting from server/src/modules/tasks/service.ts.
    const src = readFileSync(path.resolve(__dirname, "../../server/src/modules/tasks/service.ts"), "utf8");
    const server = [...src.matchAll(/"(\w+):(\w+)": \{ to: "\w+", actor: "(\w+)"/g)].map((m) => `${m[1]}:${m[2]}:${m[3]}`).sort();
    expect(server.length).toBeGreaterThan(5);
    const statuses: TaskStatus[] = ["REQUESTED", "ACCEPTED", "IN_PROGRESS", "SUBMITTED", "COMPLETED", "REJECTED", "CANCELLED", "DISPUTED"];
    const web = new Set<string>();
    for (const s of statuses) {
      for (const role of ["CLIENT", "PROVIDER"] as const) {
        for (const a of availableActions(s, role)) web.add(`${s}:${a.action}:${a.actor}`);
      }
    }
    expect([...web].sort()).toEqual(server);
  });
});

describe("helpers", () => {
  it("only allows same-site relative redirects", () => {
    expect(safeNext("/tasks/1")).toBe("/tasks/1");
    expect(safeNext("//evil.example")).toBe("/tasks");
    expect(safeNext("/\\evil.example")).toBe("/tasks");
    expect(safeNext("https://evil.example")).toBe("/tasks");
    expect(safeNext(null)).toBe("/tasks");
  });

  it("formats relative times", () => {
    const now = Date.parse("2026-12-11T12:00:00Z");
    expect(timeAgo("2026-12-11T11:00:00Z", now)).toMatch(/hour/);
    expect(timeAgo("2026-12-09T12:00:00Z", now)).toMatch(/2 days|day/);
  });
});
