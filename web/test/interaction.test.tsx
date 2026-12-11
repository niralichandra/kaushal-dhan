import { act, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it } from "vitest";
import { isMyTurn } from "../src/lib/taskActions";
import { BALANCE, LISTING, ME, mockApi, PROVIDER_ME, renderAt, sessionRoutes, task } from "./helpers";

const page = <T,>(items: T[]) => ({ items, page: 1, pageSize: 12, total: items.length, totalPages: 1 });
const CATS = { categories: [{ slug: "design", name: "Design & Creative", listingCount: 1 }] };
const requested = (path: string) =>
  (globalThis.fetch as unknown as { mock: { calls: [string][] } }).mock.calls.map((c) => c[0]).filter((u) => u.startsWith(`/api${path}`));

/** Coming back to the tab triggers the same refresh as the timer, without waiting for it. */
const backToTab = () => act(async () => { document.dispatchEvent(new Event("visibilitychange")); });

describe("instant search", () => {
  it("searches while typing, without losing what is typed and without a request per key", async () => {
    mockApi({ ...sessionRoutes(null), "GET /categories": CATS, "GET /listings": page([LISTING]) });
    const user = userEvent.setup();
    renderAt("/listings?sort=price_asc");
    await screen.findByText("Custom logo design");
    await user.type(screen.getByLabelText("Search"), "logo ");
    await waitFor(() => expect(requested("/listings").at(-1)).toContain("q=logo"));
    expect(requested("/listings").at(-1)).toContain("sort=price_asc");
    expect(requested("/listings").filter((u) => u.includes("q="))).toHaveLength(1);
    expect(screen.getByLabelText("Search")).toHaveValue("logo "); // the trailing space is still there to type on
    expect(screen.getByLabelText("Search")).toHaveFocus();
  });

  it("applies prices while typing, but not an impossible range", async () => {
    mockApi({ ...sessionRoutes(null), "GET /categories": CATS, "GET /listings": page([LISTING]) });
    const user = userEvent.setup();
    renderAt("/listings");
    await user.type(await screen.findByLabelText("Min"), "50");
    await waitFor(() => expect(requested("/listings").at(-1)).toContain("minPrice=50"));
    await user.type(screen.getByLabelText("Max"), "20");
    expect(await screen.findByText("Min is higher than max.")).toBeInTheDocument();
    await new Promise((r) => setTimeout(r, 450));
    expect(requested("/listings").at(-1)).not.toContain("maxPrice");
  });

  it("focuses the search box with / but leaves the key alone inside text fields", async () => {
    mockApi({ ...sessionRoutes(null), "GET /categories": CATS, "GET /listings": page([LISTING]) });
    const user = userEvent.setup();
    renderAt("/listings");
    await screen.findByText("Custom logo design");
    await user.keyboard("/");
    expect(screen.getByLabelText("Search")).toHaveFocus();
    expect(screen.getByLabelText("Search")).toHaveValue("");
    await user.keyboard("a/b");
    expect(screen.getByLabelText("Search")).toHaveValue("a/b");
  });
});

describe("home search suggestions", () => {
  it("suggests categories and services, and opens the one picked with the keyboard", async () => {
    mockApi({ ...sessionRoutes(null), "GET /categories": CATS, "GET /listings": page([LISTING]), "GET /listings/l-1": { listing: LISTING } });
    const user = userEvent.setup();
    renderAt("/");
    const input = await screen.findByRole("combobox", { name: "Search services" });
    await user.type(input, "design");
    const options = await waitFor(() => { const o = screen.getAllByRole("option"); expect(o).toHaveLength(2); return o; });
    expect(options[0]).toHaveTextContent("Design & Creative");
    await user.keyboard("{ArrowDown}{ArrowDown}");
    expect(options[1]).toHaveAttribute("aria-selected", "true");
    expect(input).toHaveAttribute("aria-activedescendant", options[1]!.id);
    await user.keyboard("{Enter}");
    expect(await screen.findByRole("heading", { level: 1, name: "Custom logo design" })).toBeInTheDocument();
  });

  it("keeps the highlighted suggestion when results arrive late", async () => {
    let deliver!: () => void;
    const late = new Promise<void>((r) => { deliver = r; });
    mockApi({ ...sessionRoutes(null), "GET /categories": CATS, "GET /listings": page([LISTING]) });
    const user = userEvent.setup();
    renderAt("/");
    const input = await screen.findByRole("combobox");
    const direct = globalThis.fetch;
    globalThis.fetch = (async (u: string, i?: RequestInit) => { if (u.includes("q=")) await late; return direct(u, i); }) as typeof fetch;
    await user.type(input, "design");
    await screen.findByRole("option", { name: /Design & Creative/ }); // known at once; services are still loading
    await user.keyboard("{ArrowDown}");
    await new Promise((r) => setTimeout(r, 250));
    deliver();
    await waitFor(() => expect(screen.getAllByRole("option")).toHaveLength(2));
    expect(screen.getByRole("option", { selected: true })).toHaveTextContent("Design & Creative");
  });

  it("still does a plain search on Enter, and closes on Escape", async () => {
    mockApi({ ...sessionRoutes(null), "GET /categories": CATS, "GET /listings": page([LISTING]) });
    const user = userEvent.setup();
    renderAt("/");
    await user.type(await screen.findByRole("combobox"), "logo");
    await screen.findByRole("option");
    await user.keyboard("{Escape}");
    expect(screen.queryByRole("option")).not.toBeInTheDocument();
    await user.keyboard("{Enter}");
    expect(await screen.findByRole("button", { name: "Remove filter Search: “logo”" })).toBeInTheDocument();
  });
});

describe("live updates", () => {
  const note = (id: number) => ({ id, type: "TASK_ACCEPTED", data: { taskId: "t-1", title: "Custom logo design" }, readAt: null, createdAt: "2026-12-11T10:00:00.000Z" });

  it("announces a new notification once, but not the ones that were already waiting", async () => {
    let items = [note(5)];
    mockApi({
      ...sessionRoutes(ME), "GET /categories": CATS, "GET /listings": page([]),
      "GET /notifications": () => ({ ...page(items), unreadCount: items.length }),
    });
    renderAt("/");
    await screen.findByRole("link", { name: "Notifications, 1 unread" });
    const updates = screen.getByRole("log", { name: "Updates" });
    expect(updates).toBeEmptyDOMElement();

    items = [note(6), note(5)];
    await backToTab();
    expect(await within(updates).findByText(/Your request “Custom logo design” was accepted/)).toBeInTheDocument();
    expect(within(updates).getByRole("link", { name: "View" })).toHaveAttribute("href", "/tasks/t-1");
    await backToTab();
    expect(within(updates).getAllByText(/was accepted/)).toHaveLength(1);
    await userEvent.click(within(updates).getByRole("button", { name: "Dismiss" }));
    expect(updates).toBeEmptyDOMElement();
  });

  it("updates an open task when the other person acts, and ignores older answers", async () => {
    const before = task({ status: "REQUESTED" });
    const accepted = task({ status: "ACCEPTED", events: [...before.events, { ...before.events[0]!, action: "accept", actorId: "u-provider", actorName: "Priya Provider" }] });
    let answer = before;
    mockApi({ ...sessionRoutes(ME), "GET /tasks/t-1": () => ({ task: answer }) });
    renderAt("/tasks/t-1");
    expect(await screen.findByText(/Waiting for the provider to accept/)).toBeInTheDocument();
    answer = accepted;
    await backToTab();
    expect(await screen.findByText("accepted the request")).toBeInTheDocument();
    answer = before;
    await backToTab();
    expect(screen.getByText("accepted the request")).toBeInTheDocument();
  });

  it("marks the tasks that are waiting for me", async () => {
    mockApi({ ...sessionRoutes(ME), "GET /tasks": page([task({ id: "a", title: "To review", status: "SUBMITTED" }), task({ id: "b", title: "Waiting", status: "REQUESTED" })]) });
    renderAt("/tasks");
    await screen.findByText("To review");
    expect(screen.getAllByText("Your turn")).toHaveLength(1);
    expect(isMyTurn("REQUESTED", "PROVIDER")).toBe(true);
    expect(isMyTurn("COMPLETED", "CLIENT")).toBe(false);
  });
});

describe("feedback", () => {
  it("previews the balance after booking", async () => {
    mockApi({ ...sessionRoutes(ME), "GET /listings/l-1": { listing: LISTING }, "GET /listings": page([]) });
    renderAt("/listings/l-1");
    expect((await screen.findByText("Left after this request")).parentElement).toHaveTextContent("70KSC");
  });

  it("confirms archiving in the page, with the safe choice focused", async () => {
    const m = mockApi({
      ...sessionRoutes(PROVIDER_ME), "GET /categories": CATS, "GET /listings/l-1": { listing: LISTING },
      "PATCH /listings/l-1": { listing: { ...LISTING, status: "ARCHIVED" } }, "GET /me/listings": { items: [] },
    });
    const user = userEvent.setup();
    renderAt("/listings/l-1/edit");
    await user.click(await screen.findByRole("button", { name: "Archive" }));
    const dialog = screen.getByRole("dialog", { name: "Archive this listing?" });
    expect(within(dialog).getByRole("button", { name: "Cancel" })).toHaveFocus();
    expect(m.calls.some((c) => c.method === "PATCH")).toBe(false);
    // Tab stays inside the dialog
    await user.tab();
    await user.tab();
    expect(within(dialog).getByRole("button", { name: "Cancel" })).toHaveFocus();
    await user.click(within(dialog).getByRole("button", { name: "Archive" }));
    expect(await screen.findByText("Listing archived")).toBeInTheDocument();
    expect(m.calls.find((c) => c.method === "PATCH")!.body).toEqual({ status: "ARCHIVED" });
  });

  it("keeps the cursor where it is when the header refreshes behind a dialog", async () => {
    const admin = { ...ME, role: "ADMIN" as const };
    const other = { id: "u-9", email: "o@example.com", displayName: "Omar", role: "USER", status: "ACTIVE", emailVerified: true, availableKsc: 5, createdAt: "2026-12-01T10:00:00.000Z" };
    let available = 100;
    mockApi({ ...sessionRoutes(admin), "GET /credits/balance": () => ({ balance: { ...BALANCE, available } }), "GET /admin/users": page([other]) });
    const user = userEvent.setup();
    renderAt("/admin/users");
    await user.click(await screen.findByRole("button", { name: "Grant" }));
    await user.type(screen.getByLabelText("Reason"), "Comm");
    available = 130;
    await backToTab();
    expect(await screen.findByRole("link", { name: /Balance\s*130 KSC/ })).toBeInTheDocument();
    expect(screen.getByLabelText("Reason")).toHaveFocus();
  });
});
