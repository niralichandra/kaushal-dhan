import { Router } from "express";
import { z } from "zod";
import type { AppContext } from "../../context.js";
import { all, get, now, run, tx, type Db } from "../../db/index.js";
import { notFound } from "../../lib/errors.js";
import * as v from "../../lib/validate.js";
import { authOf, requireAuth } from "../../middleware/auth.js";

const LEVELS = ["BEGINNER", "INTERMEDIATE", "EXPERT"] as const;
const MAX_SKILLS = 20;

export function ratingOf(db: Db, userId: string): { average: number | null; count: number } {
  const r = get<{ avg: number | null; n: number }>(db, "SELECT AVG(rating) AS avg, COUNT(*) AS n FROM reviews WHERE reviewee_id = ?", [userId])!;
  return { average: r.avg === null ? null : Math.round(r.avg * 10) / 10, count: r.n };
}

function publicProfile(db: Db, userId: string) {
  const p = get<{ id: string; display_name: string; bio: string; location: string; avatar_url: string | null; created_at: string; status: string }>(
    db,
    `SELECT u.id, p.display_name, p.bio, p.location, p.avatar_url, u.created_at, u.status
       FROM users u JOIN profiles p ON p.user_id = u.id WHERE u.id = ?`,
    [userId],
  );
  if (!p || p.status !== "ACTIVE") throw notFound("User");
  const skills = all<{ name: string; level: string }>(
    db, "SELECT s.name, us.level FROM user_skills us JOIN skills s ON s.id = us.skill_id WHERE us.user_id = ? ORDER BY s.name", [userId],
  );
  const completed = get<{ n: number }>(db, "SELECT COUNT(*) AS n FROM tasks WHERE provider_id = ? AND status = 'COMPLETED'", [userId])!.n;
  const reviews = all(
    db,
    `SELECT r.rating, r.comment, r.created_at AS createdAt, p.display_name AS reviewerName
       FROM reviews r JOIN profiles p ON p.user_id = r.reviewer_id WHERE r.reviewee_id = ? ORDER BY r.created_at DESC LIMIT 10`,
    [userId],
  );
  return {
    id: p.id, displayName: p.display_name, bio: p.bio, location: p.location, avatarUrl: p.avatar_url,
    memberSince: p.created_at, skills, completedTasks: completed, rating: ratingOf(db, userId), recentReviews: reviews,
  };
}

export function profilesRouter(ctx: AppContext): Router {
  const r = Router();
  const { db } = ctx;

  r.get("/users/:id", (req, res) => {
    const id = v.uuid.safeParse(req.params.id);
    if (!id.success) throw notFound("User");
    res.json({ profile: publicProfile(db, id.data) });
  });

  r.patch("/me/profile", requireAuth, (req, res) => {
    const userId = authOf(req).userId;
    const body = z
      .object({
        displayName: v.text(60).min(2),
        bio: v.text(2000),
        location: v.text(100),
        avatarUrl: z.string().trim().url().max(500).refine((u) => u.startsWith("https://"), "Avatar URL must use https").nullable(),
      })
      .partial()
      .strict()
      .parse(req.body);
    const sets: string[] = [];
    const params: Record<string, string | null> = { id: userId, ts: now() };
    const columns = { displayName: "display_name", bio: "bio", location: "location", avatarUrl: "avatar_url" } as const;
    for (const [key, col] of Object.entries(columns)) {
      const value = body[key as keyof typeof body];
      if (value !== undefined) {
        sets.push(`${col} = $${key}`);
        params[key] = value;
      }
    }
    if (sets.length) run(db, `UPDATE profiles SET ${sets.join(", ")}, updated_at = $ts WHERE user_id = $id`, params);
    res.json({ profile: publicProfile(db, userId) });
  });

  r.put("/me/skills", requireAuth, (req, res) => {
    const userId = authOf(req).userId;
    const { skills } = z
      .object({
        skills: z.array(z.object({ name: v.text(40).min(1), level: z.enum(LEVELS) })).max(MAX_SKILLS),
      })
      .parse(req.body);
    // De-duplicate case-insensitively: keep the first spelling, take the last level given.
    const unique = new Map<string, { name: string; level: (typeof LEVELS)[number] }>();
    for (const s of skills) {
      const key = s.name.toLowerCase();
      unique.set(key, { name: unique.get(key)?.name ?? s.name, level: s.level });
    }
    tx(db, () => {
      run(db, "DELETE FROM user_skills WHERE user_id = ?", [userId]);
      for (const s of unique.values()) {
        run(db, "INSERT OR IGNORE INTO skills (name) VALUES (?)", [s.name]);
        const skill = get<{ id: number }>(db, "SELECT id FROM skills WHERE name = ?", [s.name])!;
        run(db, "INSERT INTO user_skills (user_id, skill_id, level) VALUES (?, ?, ?)", [userId, skill.id, s.level]);
      }
    });
    res.json({ profile: publicProfile(db, userId) });
  });

  r.get("/skills", (req, res) => {
    const { q } = z.object({ q: v.text(40).default("") }).parse(req.query);
    const skills = all<{ name: string; users: number }>(
      db,
      `SELECT s.name, COUNT(us.user_id) AS users FROM skills s LEFT JOIN user_skills us ON us.skill_id = s.id
        WHERE s.name LIKE ? ESCAPE '\\' GROUP BY s.id ORDER BY users DESC, s.name LIMIT 20`,
      [`${escapeLike(q)}%`],
    );
    res.json({ skills });
  });

  return r;
}

export const escapeLike = (s: string) => s.replace(/[\\%_]/g, (c) => `\\${c}`);
