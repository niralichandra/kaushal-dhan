import { beforeEach, describe, expect, it } from "vitest";
import { Client, createListing, makeApp, verifiedUser } from "./helpers.js";

let t: ReturnType<typeof makeApp>;
beforeEach(() => {
  t = makeApp();
});

describe("profiles and skills", () => {
  it("updates the profile and skill set, de-duplicating skill names", async () => {
    const c = await verifiedUser(t, "asha");
    const p = await c.patch("/api/me/profile", { bio: "Illustrator", location: "Pune" });
    expect(p.body.profile).toMatchObject({ bio: "Illustrator", location: "Pune" });

    const s = await c.put("/api/me/skills", {
      skills: [{ name: "Illustration", level: "EXPERT" }, { name: "illustration", level: "BEGINNER" }, { name: "Logo design", level: "INTERMEDIATE" }],
    });
    expect(s.status).toBe(200);
    expect(s.body.profile.skills).toEqual([
      { name: "Illustration", level: "BEGINNER" },
      { name: "Logo design", level: "INTERMEDIATE" },
    ]);
    const pub = await new Client(t).get(`/api/users/${c.userId}`);
    expect(pub.body.profile).not.toHaveProperty("email");
    expect((await new Client(t).get("/api/skills?q=ill")).body.skills[0]).toEqual({ name: "Illustration", users: 1 });
  });

  it("rejects unknown fields and non-https avatars", async () => {
    const c = await verifiedUser(t);
    expect((await c.patch("/api/me/profile", { role: "ADMIN" })).status).toBe(400);
    expect((await c.patch("/api/me/profile", { avatarUrl: "javascript:alert(1)" })).status).toBe(400);
  });
});

describe("listings and search", () => {
  it("requires a verified email to create a listing", async () => {
    const c = new Client(t);
    c.adopt(await c.post("/api/auth/register", { email: "u@example.com", password: "correct-horse-battery", displayName: "Unverified" }));
    const res = await c.post("/api/listings", { title: "Something", description: "x".repeat(30), category: "design", priceKsc: 10, deliveryDays: 1 });
    expect(res.status).toBe(403);
  });

  it("searches by text, category, price and skill, and sorts", async () => {
    const asha = await verifiedUser(t, "asha");
    await asha.put("/api/me/skills", { skills: [{ name: "Illustration", level: "EXPERT" }] });
    const ravi = await verifiedUser(t, "ravi");
    await createListing(asha, { title: "Custom logo design", priceKsc: 40 });
    await createListing(asha, { title: "Portrait illustration", priceKsc: 25 });
    await createListing(ravi, { title: "React bug fixing", category: "development", priceKsc: 30, description: "I will find and fix the bug in your React app." });

    const anon = new Client(t);
    const byText = await anon.get("/api/listings?q=custom");
    expect(byText.body.items.map((l: { title: string }) => l.title)).toEqual(["Custom logo design"]);
    expect((await anon.get("/api/listings?category=development")).body.total).toBe(1);
    expect((await anon.get("/api/listings?minPrice=26&maxPrice=35")).body.items[0].title).toBe("React bug fixing");
    expect((await anon.get("/api/listings?skill=illustration")).body.total).toBe(2);
    const sorted = await anon.get("/api/listings?sort=price_asc");
    expect(sorted.body.items.map((l: { priceKsc: number }) => l.priceKsc)).toEqual([25, 30, 40]);
    // LIKE wildcards in the query are treated literally
    expect((await anon.get("/api/listings?q=%25")).body.total).toBe(0);
  });

  it("only lets the provider edit, and hides paused listings from others", async () => {
    const owner = await verifiedUser(t);
    const other = await verifiedUser(t);
    const l = await createListing(owner);
    expect((await other.patch(`/api/listings/${l.id}`, { priceKsc: 1 })).status).toBe(403);
    expect((await owner.patch(`/api/listings/${l.id}`, { status: "PAUSED" })).status).toBe(200);
    expect((await other.get(`/api/listings/${l.id}`)).status).toBe(404);
    expect((await owner.get(`/api/listings/${l.id}`)).status).toBe(200);
    expect((await new Client(t).get("/api/listings")).body.total).toBe(0);
    // ...but the provider still sees it in their own list
    const mine = await owner.get("/api/me/listings");
    expect(mine.body.items).toMatchObject([{ id: l.id, status: "PAUSED" }]);
    expect((await other.get("/api/me/listings")).body.items).toEqual([]);
  });

  it("validates category and price", async () => {
    const c = await verifiedUser(t);
    const bad = await c.post("/api/listings", { title: "Valid title", description: "x".repeat(30), category: "nope", priceKsc: 10, deliveryDays: 1 });
    expect(bad.status).toBe(400);
    const zero = await c.post("/api/listings", { title: "Valid title", description: "x".repeat(30), category: "design", priceKsc: 0, deliveryDays: 1 });
    expect(zero.status).toBe(400);
    const cats = await new Client(t).get("/api/categories");
    expect(cats.body.categories.length).toBeGreaterThan(5);
  });
});

describe("listing FAQs", () => {
  const FAQS = [
    { question: "Do you include source files?", answer: "Yes, the SVG and the original design file." },
    { question: "How many revisions?", answer: "Two rounds are included." },
  ];

  it("stores FAQs with the listing and returns them on the detail, not in search results", async () => {
    const c = await verifiedUser(t);
    const l = await createListing(c, { faqs: FAQS });
    const detail = await new Client(t).get(`/api/listings/${l.id}`);
    expect(detail.body.listing.faqs).toEqual(FAQS);
    const search = await new Client(t).get("/api/listings");
    expect(search.body.items[0]).not.toHaveProperty("faqs");
    // listings created without FAQs get an empty list
    const plain = await createListing(c);
    expect((await c.get(`/api/listings/${plain.id}`)).body.listing.faqs).toEqual([]);
  });

  it("validates count, length and duplicate questions", async () => {
    const c = await verifiedUser(t);
    const base = { title: "Valid title", description: "x".repeat(30), category: "design", priceKsc: 10, deliveryDays: 1 };
    const tooMany = Array.from({ length: 11 }, (_, i) => ({ question: `Question number ${i}?`, answer: "Yes" }));
    const res = await c.post("/api/listings", { ...base, faqs: tooMany });
    expect(res.status).toBe(400);
    const short = await c.post("/api/listings", { ...base, faqs: [{ question: "Why", answer: "Because" }] });
    expect(short.body.error.details[0]).toMatchObject({ path: "faqs.0.question" });
    const dup = await c.post("/api/listings", { ...base, faqs: [{ question: "Is it fast?", answer: "Yes" }, { question: "is it FAST?", answer: "Very" }] });
    expect(dup.status).toBe(400);
    expect((await c.post("/api/listings", { ...base, faqs: [{ question: "Is it fast?", answer: "Yes", extra: 1 }] })).status).toBe(400);
  });

  it("only changes FAQs on edit when they are sent", async () => {
    const c = await verifiedUser(t);
    const l = await createListing(c, { faqs: FAQS });
    await c.patch(`/api/listings/${l.id}`, { priceKsc: 45 });
    expect((await c.get(`/api/listings/${l.id}`)).body.listing).toMatchObject({ priceKsc: 45, faqs: FAQS });
    const updated = await c.patch(`/api/listings/${l.id}`, { faqs: [FAQS[1]] });
    expect(updated.body.listing.faqs).toEqual([FAQS[1]]);
    expect((await c.patch(`/api/listings/${l.id}`, { faqs: [] })).body.listing.faqs).toEqual([]);
  });
});
