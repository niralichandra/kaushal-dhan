import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it } from "vitest";
import { BALANCE, LISTING, ME, PROVIDER_ME, mockApi, renderAt, sessionRoutes, task } from "./helpers";

const page = <T,>(items: T[]) => ({ items, page: 1, pageSize: 12, total: items.length, totalPages: 1 });

describe("login", () => {
  it("shows the server's error, then logs in and goes to ?next", async () => {
    let attempts = 0;
    mockApi({
      ...sessionRoutes(null),
      "POST /auth/login": () => (++attempts === 1
        ? { status: 401, body: { error: { code: "INVALID_CREDENTIALS", message: "Email or password is incorrect" } } }
        : { user: ME, csrfToken: "csrf-1" }),
      "GET /tasks": page([]),
      "GET /credits/balance": { balance: BALANCE },
      "GET /notifications": { ...page([]), unreadCount: 0 },
    });
    const user = userEvent.setup();
    renderAt("/login?next=/tasks");
    await user.type(await screen.findByLabelText("Email"), "c@example.com");
    await user.type(screen.getByLabelText("Password"), "wrong-password");
    await user.click(screen.getByRole("button", { name: "Log in" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("Email or password is incorrect");

    await user.click(screen.getByRole("button", { name: "Log in" }));
    expect(await screen.findByRole("heading", { name: "My tasks" })).toBeInTheDocument();
  });

  it("redirects anonymous users from protected pages to login", async () => {
    mockApi(sessionRoutes(null));
    renderAt("/credits");
    expect(await screen.findByRole("heading", { name: "Welcome back" })).toBeInTheDocument();
  });
});

describe("header", () => {
  it("shows balance and unread count for a signed-in user", async () => {
    mockApi({ ...sessionRoutes(ME), "GET /categories": { categories: [] }, "GET /listings": page([]) });
    renderAt("/");
    expect(await screen.findByRole("link", { name: /Balance\s*100 KSC/ })).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Notifications, 2 unread" })).toBeInTheDocument();
  });
});

describe("browse", () => {
  it("renders results and puts filters in the URL query", async () => {
    const m = mockApi({
      ...sessionRoutes(null),
      "GET /categories": { categories: [{ slug: "design", name: "Design & Creative", listingCount: 1 }] },
      "GET /listings": page([LISTING]),
    });
    const user = userEvent.setup();
    renderAt("/listings");
    expect(await screen.findByText("Custom logo design")).toBeInTheDocument();
    await user.click(await screen.findByRole("button", { name: "Design & Creative" }));
    await waitFor(() => expect(m.calls.some((c) => c.path === "/listings" && c.method === "GET")).toBe(true));
    const last = (globalThis.fetch as unknown as { mock: { calls: [string][] } }).mock.calls.map((c) => c[0]).filter((u) => u.startsWith("/api/listings")).pop();
    expect(last).toContain("category=design");
  });
});

describe("listing detail", () => {
  it("disables the request button when the balance is too low", async () => {
    mockApi({ ...sessionRoutes(ME, { ...BALANCE, available: 10 }), "GET /listings/l-1": { listing: LISTING }, "GET /listings": page([]) });
    renderAt("/listings/l-1");
    expect(await screen.findByText(/You need 20 more KSC/)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /Request for 30 KSC/ })).toBeDisabled();
  });

  it("requests with an Idempotency-Key and opens the new task", async () => {
    const m = mockApi({
      ...sessionRoutes(ME),
      "GET /listings/l-1": { listing: LISTING },
      "GET /listings": page([]),
      "POST /tasks": { status: 201, body: { task: task() } },
      "GET /tasks/t-1": { task: task() },
    });
    const user = userEvent.setup();
    renderAt("/listings/l-1");
    await user.type(await screen.findByLabelText(/What do you need/), "Blue please");
    await waitFor(() => expect(screen.getByRole("button", { name: /Request for 30 KSC/ })).toBeEnabled());
    await user.click(screen.getByRole("button", { name: /Request for 30 KSC/ }));
    expect(await screen.findByText(/Request sent!/)).toBeInTheDocument();
    const call = m.calls.find((c) => c.method === "POST" && c.path === "/tasks")!;
    expect(call.body).toEqual({ listingId: "l-1", requirements: "Blue please" });
    expect(call.headers["Idempotency-Key"]).toMatch(/.{8,}/);
  });

  it("shows the owner an edit link instead of a request form", async () => {
    mockApi({ ...sessionRoutes(PROVIDER_ME), "GET /listings/l-1": { listing: LISTING }, "GET /listings": page([]) });
    renderAt("/listings/l-1");
    expect(await screen.findByRole("link", { name: "Edit listing" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /Request for/ })).not.toBeInTheDocument();
  });
});

describe("task detail", () => {
  it("lets the client accept a delivery after confirming", async () => {
    const m = mockApi({
      ...sessionRoutes(ME),
      "GET /tasks/t-1": { task: task({ status: "SUBMITTED" }) },
      "POST /tasks/t-1/actions": { task: task({ status: "COMPLETED", escrowStatus: "RELEASED" }) },
    });
    const user = userEvent.setup();
    renderAt("/tasks/t-1");
    await user.click(await screen.findByRole("button", { name: "Accept delivery & pay" }));
    expect(screen.queryByRole("button", { name: "Deliver work" })).not.toBeInTheDocument();
    const dialog = screen.getByRole("dialog");
    expect(within(dialog).getByText(/can't be undone/)).toBeInTheDocument();
    await user.click(within(dialog).getByRole("button", { name: "Accept delivery & pay" }));
    expect(await screen.findByText(/payment was released/)).toBeInTheDocument();
    expect(m.calls.find((c) => c.method === "POST")!.body).toEqual({ action: "complete" });
    expect(await screen.findByRole("heading", { name: "Leave a review" })).toBeInTheDocument();
  });

  it("tells the client when an unanswered delivery is paid out, and credits the platform when it was", async () => {
    mockApi({ ...sessionRoutes(ME), "GET /tasks/t-1": { task: task({ status: "SUBMITTED", autoReleaseAt: "2026-12-18T10:00:00.000Z" }) } });
    const { unmount } = renderAt("/tasks/t-1");
    expect(await screen.findByText(/If you don't respond, payment is released automatically after/)).toBeInTheDocument();
    unmount();

    const event = { action: "auto_complete", fromStatus: "SUBMITTED" as const, toStatus: "COMPLETED" as const, note: null, createdAt: "2026-12-18T10:00:00.000Z", actorId: null, actorName: null };
    mockApi({ ...sessionRoutes(ME), "GET /tasks/t-1": { task: task({ status: "COMPLETED", escrowStatus: "RELEASED", events: [event] }) } });
    renderAt("/tasks/t-1");
    expect((await screen.findByText(/released the payment automatically/)).textContent).toMatch(/^Kaushal Dhan /);
  });

  it("shows the actual release date in the reminder notification", async () => {
    const reminder = { id: 1, type: "TASK_REVIEW_REMINDER", data: { taskId: "t-1", title: "Custom logo design", releaseAt: "2026-12-20T10:00:00.000Z" }, readAt: null, createdAt: "2026-12-18T10:00:00.000Z" };
    mockApi({ ...sessionRoutes(ME), "GET /notifications": { items: [reminder], page: 1, pageSize: 20, total: 1, totalPages: 1, unreadCount: 1 } });
    renderAt("/notifications");
    expect((await screen.findByText(/before payment is released automatically/)).textContent).toMatch(/automatically on .*20/);
  });

  it("requires a note before the provider can deliver", async () => {
    const m = mockApi({
      ...sessionRoutes(PROVIDER_ME),
      "GET /tasks/t-1": { task: task({ status: "IN_PROGRESS" }) },
      "POST /tasks/t-1/actions": { task: task({ status: "SUBMITTED" }) },
    });
    const user = userEvent.setup();
    renderAt("/tasks/t-1");
    await user.click(await screen.findByRole("button", { name: "Deliver work" }));
    const dialog = screen.getByRole("dialog");
    const submit = within(dialog).getByRole("button", { name: "Deliver work" });
    expect(submit).toBeDisabled();
    await user.type(within(dialog).getByRole("textbox"), "Here is the logo: https://example.com/logo.svg");
    await user.click(submit);
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
    expect(m.calls.find((c) => c.method === "POST")!.body).toEqual({ action: "submit", note: "Here is the logo: https://example.com/logo.svg" });
  });

  it("surfaces a conflicting update from the server", async () => {
    mockApi({
      ...sessionRoutes(PROVIDER_ME),
      "GET /tasks/t-1": { task: task() },
      "POST /tasks/t-1/actions": { status: 409, body: { error: { code: "STALE_TASK", message: "The task was updated by someone else; reload and try again" } } },
    });
    const user = userEvent.setup();
    renderAt("/tasks/t-1");
    await user.click(await screen.findByRole("button", { name: "Accept request" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("updated by someone else");
  });
});

describe("admin chain status", () => {
  it("shows the blocking entry and retries it on request", async () => {
    const ADMIN = { ...ME, id: "u-admin", role: "ADMIN" as const, displayName: "Ada Admin" };
    let retried = false;
    const stats = () => ({
      users: { total: 3, verified: 3 }, listings: { active: 1 }, tasks: [], openDisputes: 0,
      credits: { totalIssued: 300, issuanceCap: 1_000_000, issuanceByType: [], heldInEscrow: 0, ledgerBalanced: true },
      chain: {
        enabled: true,
        outbox: retried ? [{ status: "CONFIRMED", count: 4 }] : [{ status: "CONFIRMED", count: 3 }, { status: "FAILED", count: 1 }],
        head: retried ? null : { id: 4, action: "ISSUE", status: "FAILED", attempts: 2, lastError: "Reverted: EnforcedPause()", nextAttemptAt: "2099-01-01T00:00:00.000Z", createdAt: "2026-12-11T10:00:00.000Z" },
      },
    });
    const m = mockApi({ ...sessionRoutes(ADMIN), "GET /admin/stats": () => stats(), "POST /admin/chain/4/retry": () => { retried = true; return { status: 204 }; } });
    const user = userEvent.setup();
    renderAt("/admin");
    expect(await screen.findByText("Reverted: EnforcedPause()")).toBeInTheDocument();
    expect(screen.getByText("Blocked")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Retry now" }));
    expect(await screen.findByText("In sync")).toBeInTheDocument();
    expect(m.calls.some((c) => c.method === "POST" && c.path === "/admin/chain/4/retry")).toBe(true);
  });
});

describe("active filters", () => {
  const CATS = { categories: [{ slug: "design", name: "Design & Creative", listingCount: 1 }] };
  const lastListingsUrl = () =>
    (globalThis.fetch as unknown as { mock: { calls: [string][] } }).mock.calls.map((c) => c[0]).filter((u) => u.startsWith("/api/listings")).pop()!;

  it("shows each active filter as a chip that can be removed on its own", async () => {
    mockApi({ ...sessionRoutes(null), "GET /categories": CATS, "GET /listings": page([LISTING]) });
    const user = userEvent.setup();
    renderAt("/listings?q=logo&category=design&minPrice=10&maxPrice=50&sort=price_asc");
    const bar = await screen.findByRole("region", { name: "Active filters" });
    expect(within(bar).getByRole("button", { name: "Remove filter Search: “logo”" })).toBeInTheDocument();
    expect(await within(bar).findByRole("button", { name: "Remove filter Design & Creative" })).toBeInTheDocument();
    expect(within(bar).getByRole("button", { name: "Reset all (3)" })).toBeInTheDocument();

    await user.click(within(bar).getByRole("button", { name: "Remove filter Price: 10–50 KSC" }));
    await waitFor(() => expect(lastListingsUrl()).not.toContain("minPrice"));
    expect(lastListingsUrl()).toContain("category=design");
    expect(lastListingsUrl()).toContain("q=logo");
    // the sidebar price boxes follow the URL instead of keeping stale values
    expect(screen.getByLabelText("Min")).toHaveValue("");
    expect(screen.getByLabelText("Max")).toHaveValue("");
  });

  it("resets every filter but keeps the chosen sort order", async () => {
    mockApi({ ...sessionRoutes(null), "GET /categories": CATS, "GET /listings": page([LISTING]) });
    const user = userEvent.setup();
    renderAt("/listings?q=logo&skill=Illustration&minPrice=10&sort=price_asc&page=2");
    await user.click(await screen.findByRole("button", { name: "Reset all (3)" }));
    await waitFor(() => expect(screen.queryByRole("region", { name: "Active filters" })).not.toBeInTheDocument());
    const url = lastListingsUrl();
    expect(url).toContain("sort=price_asc");
    for (const gone of ["q=", "skill=", "minPrice=", "page=2"]) expect(url).not.toContain(gone);
    expect(screen.getByLabelText("Sort by")).toHaveValue("price_asc");
    expect(screen.getByLabelText("Search")).toHaveValue("");
    expect(screen.getByLabelText("Search")).toHaveFocus();
  });

  it("offers a reset button when filters leave no results, and no filter bar without filters", async () => {
    mockApi({ ...sessionRoutes(null), "GET /categories": CATS, "GET /listings": (_b: unknown, url: URL) => page(url.searchParams.has("q") ? [] : [LISTING]) });
    const user = userEvent.setup();
    renderAt("/listings?q=zzz");
    await user.click(await screen.findByRole("button", { name: "Reset filters" }));
    expect(await screen.findByText("Custom logo design")).toBeInTheDocument();
    expect(screen.queryByRole("region", { name: "Active filters" })).not.toBeInTheDocument();
  });
});

describe("service page FAQ", () => {
  const FAQS = [
    { question: "Which file formats do I get?", answer: "SVG and PNG." },
    { question: "How many revisions?", answer: "Two rounds." },
  ];

  it("shows the provider's FAQ and the booking FAQ as collapsible questions", async () => {
    mockApi({ ...sessionRoutes(null), "GET /listings/l-1": { listing: { ...LISTING, faqs: FAQS } }, "GET /listings": page([]) });
    const user = userEvent.setup();
    renderAt("/listings/l-1");
    const qa = await screen.findByRole("region", { name: "Questions & answers" });
    expect(within(qa).getAllByRole("group")).toHaveLength(2); // <details> elements
    const answer = within(qa).getByText("SVG and PNG.");
    expect(answer).not.toBeVisible();
    await user.click(within(qa).getByText("Which file formats do I get?"));
    expect(answer).toBeVisible();

    const booking = screen.getByRole("region", { name: "Booking on Kaushal Dhan" });
    expect(within(booking).getByText("When does Priya Provider get paid?")).toBeInTheDocument();
    expect(within(booking).getByText(/estimates 5 days/)).toBeInTheDocument();
  });

  it("hides the provider section when the listing has no FAQs", async () => {
    mockApi({ ...sessionRoutes(null), "GET /listings/l-1": { listing: { ...LISTING, faqs: [] } }, "GET /listings": page([]) });
    renderAt("/listings/l-1");
    expect(await screen.findByRole("region", { name: "Booking on Kaushal Dhan" })).toBeInTheDocument();
    expect(screen.queryByRole("region", { name: "Questions & answers" })).not.toBeInTheDocument();
  });

  it("lets the provider add, reorder and remove FAQs, dropping blank rows on save", async () => {
    const m = mockApi({
      ...sessionRoutes(PROVIDER_ME),
      "GET /listings/l-1": { listing: { ...LISTING, faqs: [FAQS[0]] } },
      "GET /categories": { categories: [{ slug: "design", name: "Design & Creative", listingCount: 1 }] },
      "PATCH /listings/l-1": (body: unknown) => ({ listing: { ...LISTING, ...(body as object) } }),
      "GET /listings": page([]),
    });
    const user = userEvent.setup();
    renderAt("/listings/l-1/edit");
    expect(await screen.findByDisplayValue("Which file formats do I get?")).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "How many revisions are included?" })); // suggestion chip
    expect(screen.getByLabelText("Question 2")).toHaveFocus();
    await user.type(screen.getByLabelText("Answer 2"), "Two rounds.");
    await user.click(screen.getByRole("button", { name: "+ Add a question" })); // left blank -> dropped
    await user.click(screen.getByRole("button", { name: "Move question 2 up" }));
    await user.click(screen.getByRole("button", { name: "Save changes" }));

    await waitFor(() => expect(m.calls.some((c) => c.method === "PATCH")).toBe(true));
    expect((m.calls.find((c) => c.method === "PATCH")!.body as { faqs: unknown }).faqs).toEqual([
      { question: "How many revisions are included?", answer: "Two rounds." },
      { question: "Which file formats do I get?", answer: "SVG and PNG." },
    ]);
  });

  it("shows server validation errors next to the right question", async () => {
    mockApi({
      ...sessionRoutes(PROVIDER_ME),
      "GET /listings/l-1": { listing: { ...LISTING, faqs: [] } },
      "GET /categories": { categories: [{ slug: "design", name: "Design & Creative", listingCount: 1 }] },
      "PATCH /listings/l-1": { status: 400, body: { error: { code: "VALIDATION_ERROR", message: "Request validation failed", details: [{ path: "faqs.0.answer", message: "Add an answer" }] } } },
      "GET /listings": page([]),
    });
    const user = userEvent.setup();
    renderAt("/listings/l-1/edit");
    await user.click(await screen.findByRole("button", { name: "+ Add a question" })); // blank, dropped on save
    await user.click(screen.getByRole("button", { name: "+ Add a question" }));
    await user.type(screen.getByLabelText("Question 2"), "Is it quick?");
    await user.click(screen.getByRole("button", { name: "Save changes" }));
    // submitted index 0 is the second row on screen, because the blank first row was dropped
    expect(await screen.findByText("Add an answer")).toBeInTheDocument();
    expect(screen.getByLabelText("Answer 2")).toHaveAttribute("aria-invalid", "true");
    expect(screen.getByLabelText("Answer 1")).not.toHaveAttribute("aria-invalid");
  });
});
