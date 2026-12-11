import { run, type Db } from "./index.js";

export const CATEGORIES: [slug: string, name: string][] = [
  ["design", "Design & Creative"],
  ["development", "Software Development"],
  ["writing", "Writing & Translation"],
  ["tutoring", "Tutoring & Teaching"],
  ["music", "Music & Audio"],
  ["video", "Video & Animation"],
  ["business", "Business & Admin"],
  ["home", "Home & Repairs"],
  ["wellness", "Health & Wellness"],
  ["other", "Other"],
];

export function seedCategories(db: Db): void {
  for (const [slug, name] of CATEGORIES) {
    run(db, "INSERT INTO categories (slug, name) VALUES (?, ?) ON CONFLICT(slug) DO UPDATE SET name = excluded.name", [slug, name]);
  }
}
