import { Router } from "express";
import { z } from "zod";
import type { AppContext } from "../../context.js";
import { all, get, newId, now, run, type Db, type Params } from "../../db/index.js";
import { badRequest, forbidden, notFound } from "../../lib/errors.js";
import * as v from "../../lib/validate.js";
import { authOf, requireAuth, requireVerified } from "../../middleware/auth.js";
import { escapeLike } from "../profiles/routes.js";

const MAX_PRICE = 100_000;

interface ListingRow {
  id: string;
  providerId: string;
  providerName: string;
  categorySlug: string;
  categoryName: string;
  title: string;
  description: string;
  priceKsc: number;
  deliveryDays: number;
  status: "ACTIVE" | "PAUSED" | "ARCHIVED";
  createdAt: string;
  updatedAt: string;
  ratingAverage: number | null;
  ratingCount: number;
}

const SELECT_LISTING = `
  SELECT l.id, l.provider_id AS providerId, p.display_name AS providerName, c.slug AS categorySlug, c.name AS categoryName,
         l.title, l.description, l.price_ksc AS priceKsc, l.delivery_days AS deliveryDays, l.status,
         l.created_at AS createdAt, l.updated_at AS updatedAt,
         ROUND(rv.avg, 1) AS ratingAverage, COALESCE(rv.n, 0) AS ratingCount
    FROM listings l
    JOIN profiles p ON p.user_id = l.provider_id
    JOIN users u ON u.id = l.provider_id
    JOIN categories c ON c.id = l.category_id
    LEFT JOIN (SELECT reviewee_id, AVG(rating) AS avg, COUNT(*) AS n FROM reviews GROUP BY reviewee_id) rv
           ON rv.reviewee_id = l.provider_id`;

export interface Faq {
  question: string;
  answer: string;
}

export const MAX_FAQS = 10;

/** Listing detail, including its FAQs (search results leave FAQs out to stay small). */
export function getListing(db: Db, id: string): (ListingRow & { faqs: Faq[] }) | undefined {
  const row = get<ListingRow & { faqsJson: string }>(db, `${SELECT_LISTING.replace("l.updated_at AS updatedAt,", "l.updated_at AS updatedAt, l.faqs AS faqsJson,")} WHERE l.id = ?`, [id]);
  if (!row) return undefined;
  const { faqsJson, ...listing } = row;
  return { ...listing, faqs: JSON.parse(faqsJson) as Faq[] };
}

function categoryId(db: Db, slug: string): number {
  const c = get<{ id: number }>(db, "SELECT id FROM categories WHERE slug = ?", [slug]);
  if (!c) throw badRequest(`Unknown category "${slug}"`);
  return c.id;
}

const SORTS = {
  newest: "l.created_at DESC",
  price_asc: "l.price_ksc ASC, l.created_at DESC",
  price_desc: "l.price_ksc DESC, l.created_at DESC",
  rating: "ratingAverage DESC NULLS LAST, ratingCount DESC, l.created_at DESC",
} as const;

export function listingsRouter(ctx: AppContext): Router {
  const r = Router();
  const { db } = ctx;

  r.get("/categories", (_req, res) => {
    res.json({
      categories: all(
        db,
        `SELECT c.slug, c.name, COUNT(l.id) AS listingCount FROM categories c
           LEFT JOIN listings l ON l.category_id = c.id AND l.status = 'ACTIVE'
                AND l.provider_id IN (SELECT id FROM users WHERE status = 'ACTIVE')
          GROUP BY c.id ORDER BY c.name`,
      ),
    });
  });

  r.get("/listings", (req, res) => {
    const q = v.pagination
      .extend({
        q: v.text(100).optional(),
        category: z.string().max(60).optional(),
        provider: v.uuid.optional(),
        skill: v.text(40).optional(),
        minPrice: z.coerce.number().int().min(0).optional(),
        maxPrice: z.coerce.number().int().min(0).optional(),
        sort: z.enum(Object.keys(SORTS) as [keyof typeof SORTS]).default("newest"),
      })
      .parse(req.query);

    const where = ["l.status = 'ACTIVE'", "u.status = 'ACTIVE'"];
    const params: Params = {};
    if (q.q) {
      where.push("(l.title LIKE $q ESCAPE '\\' OR l.description LIKE $q ESCAPE '\\')");
      params.q = `%${escapeLike(q.q)}%`;
    }
    if (q.category) { where.push("c.slug = $category"); params.category = q.category; }
    if (q.provider) { where.push("l.provider_id = $provider"); params.provider = q.provider; }
    if (q.minPrice !== undefined) { where.push("l.price_ksc >= $minPrice"); params.minPrice = q.minPrice; }
    if (q.maxPrice !== undefined) { where.push("l.price_ksc <= $maxPrice"); params.maxPrice = q.maxPrice; }
    if (q.skill) {
      where.push(`EXISTS (SELECT 1 FROM user_skills us JOIN skills s ON s.id = us.skill_id
                           WHERE us.user_id = l.provider_id AND s.name = $skill)`);
      params.skill = q.skill;
    }

    const sql = `${SELECT_LISTING} WHERE ${where.join(" AND ")}`;
    const total = get<{ n: number }>(db, `SELECT COUNT(*) AS n FROM (${sql})`, params)!.n;
    const items = all<ListingRow>(db, `${sql} ORDER BY ${SORTS[q.sort]} LIMIT $limit OFFSET $offset`, {
      ...params, limit: q.pageSize, offset: (q.page - 1) * q.pageSize,
    });
    res.json(v.paged(items, total, q.page, q.pageSize));
  });

  // The provider's own listings in every status except archived (search only shows ACTIVE ones).
  r.get("/me/listings", requireAuth, (req, res) => {
    const items = all<ListingRow>(db, `${SELECT_LISTING} WHERE l.provider_id = ? AND l.status <> 'ARCHIVED' ORDER BY l.created_at DESC`, [
      authOf(req).userId,
    ]);
    res.json({ items });
  });

  r.get("/listings/:id", (req, res) => {
    const listing = v.uuid.safeParse(req.params.id).success ? getListing(db, req.params.id) : undefined;
    const isOwnerOrAdmin = listing && (req.auth?.userId === listing.providerId || req.auth?.role === "ADMIN");
    // Same visibility as search: active listings of active (not suspended) providers.
    const isPublic = listing?.status === "ACTIVE" && !!get(db, "SELECT 1 FROM users WHERE id = ? AND status = 'ACTIVE'", [listing.providerId]);
    if (!listing || (!isPublic && !isOwnerOrAdmin)) throw notFound("Listing");
    res.json({ listing });
  });

  const listingBody = z.object({
    title: v.text(120).min(5),
    description: v.text(5000).min(20),
    category: z.string().max(60),
    priceKsc: z.number().int().min(1).max(MAX_PRICE),
    deliveryDays: z.number().int().min(1).max(365),
    faqs: z
      .array(z.object({ question: v.text(200).min(5, "Question must be at least 5 characters"), answer: v.text(1000).min(2, "Add an answer") }).strict())
      .max(MAX_FAQS, `At most ${MAX_FAQS} questions`)
      .refine((faqs) => new Set(faqs.map((f) => f.question.toLowerCase())).size === faqs.length, "Each question can only be asked once")
      .default([]),
  });

  r.post("/listings", requireVerified, (req, res) => {
    const userId = authOf(req).userId;
    const body = listingBody.strict().parse(req.body);
    const id = newId();
    const ts = now();
    run(
      db,
      `INSERT INTO listings (id, provider_id, category_id, title, description, price_ksc, delivery_days, faqs, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [id, userId, categoryId(db, body.category), body.title, body.description, body.priceKsc, body.deliveryDays, JSON.stringify(body.faqs), ts, ts],
    );
    res.status(201).json({ listing: getListing(db, id) });
  });

  r.patch("/listings/:id", requireVerified, (req, res) => {
    const userId = authOf(req).userId;
    const listing = v.uuid.safeParse(req.params.id).success ? getListing(db, req.params.id) : undefined;
    if (!listing || listing.status === "ARCHIVED") throw notFound("Listing");
    if (listing.providerId !== userId) throw forbidden("Only the provider can edit this listing");

    const body = listingBody.extend({ status: z.enum(["ACTIVE", "PAUSED", "ARCHIVED"]) }).partial().strict().parse(req.body);
    const columns = { title: "title", description: "description", priceKsc: "price_ksc", deliveryDays: "delivery_days", status: "status" } as const;
    const sets: string[] = [];
    const params: Params = { id: listing.id, ts: now() };
    for (const [key, col] of Object.entries(columns)) {
      const value = body[key as keyof typeof columns];
      if (value !== undefined) { sets.push(`${col} = $${key}`); params[key] = value; }
    }
    if (body.category !== undefined) { sets.push("category_id = $categoryId"); params.categoryId = categoryId(db, body.category); }
    // `.partial()` keeps the array default, so only touch FAQs when the client actually sent them.
    if ("faqs" in (req.body ?? {})) { sets.push("faqs = $faqs"); params.faqs = JSON.stringify(body.faqs ?? []); }
    // Price changes never affect existing tasks: tasks copy the price when they are requested.
    if (sets.length) run(db, `UPDATE listings SET ${sets.join(", ")}, updated_at = $ts WHERE id = $id`, params);
    res.json({ listing: getListing(db, listing.id) });
  });

  return r;
}
