import { z } from "zod";

export const email = z.string().trim().toLowerCase().email().max(254);
// Length-based policy (NIST 800-63B): at least 10 chars, capped so scrypt input stays bounded.
export const password = z.string().min(10, "Password must be at least 10 characters").max(200);
export const uuid = z.string().uuid();
export const text = (max: number) => z.string().trim().max(max);

export const pagination = z.object({
  page: z.coerce.number().int().min(1).max(10_000).default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(20),
});

export function paged<T>(items: T[], total: number, page: number, pageSize: number) {
  return { items, page, pageSize, total, totalPages: Math.max(1, Math.ceil(total / pageSize)) };
}

/** Parses a JSON column. */
export const parseJson = <T = unknown>(value: string | null): T | null => (value === null ? null : (JSON.parse(value) as T));
