import { z } from "zod";

/**
 * Plain-language defaults for validation errors: the web app shows them next to form fields, and zod's own read like
 * "Too small: expected string to have >=20 characters". Messages given in a schema still win.
 */
z.config({
  customError: (issue) => {
    if (issue.input === undefined && (issue.code === "invalid_type" || issue.code === "invalid_value")) return "Required";
    switch (issue.code) {
      case "invalid_type":
        if (issue.expected === "int") return "Must be a whole number";
        return issue.expected === "number" ? "Must be a number" : undefined;
      case "too_small":
        if (issue.origin === "string") return `Must be at least ${issue.minimum} characters`;
        if (issue.origin === "number") return issue.inclusive === false ? `Must be more than ${issue.minimum}` : `Must be at least ${issue.minimum}`;
        return undefined;
      case "too_big":
        if (issue.origin === "string") return `Must be at most ${issue.maximum} characters`;
        if (issue.origin === "array") return `At most ${issue.maximum} items`;
        return issue.origin === "number" ? `Must be at most ${issue.maximum}` : undefined;
      case "invalid_format":
        if (issue.format === "email") return "Enter a valid email address";
        return issue.format === "url" ? "Enter a valid URL" : undefined;
      default:
        return undefined;
    }
  },
});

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
