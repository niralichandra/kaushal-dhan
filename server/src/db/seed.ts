import "dotenv/config";
import { loadConfig } from "../config.js";
import { createUser } from "../modules/auth/routes.js";
import { issueStarterGrant } from "../modules/ledger/service.js";
import { CATEGORIES, seedCategories } from "./categories.js";
import { get, newId, now, openDb, run, type Db } from "./index.js";

/**
 * Idempotent seed: categories + admin account (from ADMIN_EMAIL / ADMIN_PASSWORD).
 * With --demo, also creates demo users with listings. Safe to run repeatedly.
 */

const DEMO_PASSWORD = "demo-password-123";
const DEMO_USERS = [
  {
    email: "asha@demo.kaushal.local", name: "Asha Verma", bio: "Illustrator and brand designer.",
    skills: [["Illustration", "EXPERT"], ["Logo design", "EXPERT"]],
    listings: [
      { category: "design", title: "Custom logo with two revisions", price: 40, days: 5, description: "A clean, original logo for your project or small business, delivered as SVG and PNG." },
      { category: "design", title: "Hand-drawn portrait illustration", price: 25, days: 3, description: "A digital portrait illustration from your photo, in a warm hand-drawn style." },
    ],
  },
  {
    email: "ravi@demo.kaushal.local", name: "Ravi Iyer", bio: "Full-stack developer, patient teacher.",
    skills: [["TypeScript", "EXPERT"], ["React", "EXPERT"], ["Mentoring", "INTERMEDIATE"]],
    listings: [
      { category: "development", title: "Fix a bug in your React app", price: 30, days: 2, description: "Send me a reproducible bug in a React/TypeScript project and I will find and fix it." },
      { category: "tutoring", title: "One-hour JavaScript tutoring session", price: 15, days: 7, description: "A live, one-on-one session covering whatever JavaScript topic you are stuck on." },
    ],
  },
  {
    email: "meera@demo.kaushal.local", name: "Meera Nair", bio: "Translator (English / Hindi / Malayalam).",
    skills: [["Translation", "EXPERT"], ["Proofreading", "INTERMEDIATE"]],
    listings: [
      { category: "writing", title: "Translate up to 1,000 words", price: 20, days: 3, description: "Accurate, natural translation between English, Hindi and Malayalam, proofread before delivery." },
    ],
  },
] as const;

async function seedDemo(db: Db, config: ReturnType<typeof loadConfig>) {
  for (const u of DEMO_USERS) {
    if (get(db, "SELECT 1 FROM users WHERE email = ?", [u.email])) continue;
    const userId = await createUser(db, { email: u.email, password: DEMO_PASSWORD, displayName: u.name, verified: true });
    issueStarterGrant(db, config, userId);
    run(db, "UPDATE profiles SET bio = ? WHERE user_id = ?", [u.bio, userId]);
    for (const [name, level] of u.skills) {
      run(db, "INSERT OR IGNORE INTO skills (name) VALUES (?)", [name]);
      const skill = get<{ id: number }>(db, "SELECT id FROM skills WHERE name = ?", [name])!;
      run(db, "INSERT INTO user_skills (user_id, skill_id, level) VALUES (?, ?, ?)", [userId, skill.id, level]);
    }
    for (const l of u.listings) {
      const cat = get<{ id: number }>(db, "SELECT id FROM categories WHERE slug = ?", [l.category])!;
      const ts = now();
      run(
        db,
        `INSERT INTO listings (id, provider_id, category_id, title, description, price_ksc, delivery_days, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [newId(), userId, cat.id, l.title, l.description, l.price, l.days, ts, ts],
      );
    }
    console.log(`  demo user ${u.email} (password: ${DEMO_PASSWORD})`);
  }
}

async function main() {
  const config = loadConfig();
  const db = openDb(config.databasePath);
  seedCategories(db);
  console.log(`Seeded ${CATEGORIES.length} categories into ${config.databasePath}`);

  if (config.adminEmail && config.adminPassword) {
    if (get(db, "SELECT 1 FROM users WHERE email = ?", [config.adminEmail])) {
      console.log(`Admin ${config.adminEmail} already exists`);
    } else {
      await createUser(db, { email: config.adminEmail, password: config.adminPassword, displayName: "Administrator", role: "ADMIN", verified: true });
      console.log(`Created admin ${config.adminEmail}`);
    }
  } else {
    console.log("ADMIN_EMAIL / ADMIN_PASSWORD not set: no admin account created");
  }

  if (process.argv.includes("--demo")) {
    console.log("Seeding demo data:");
    await seedDemo(db, config);
  }
  db.close();
}

main().catch((err) => {
  console.error(err);
  process.exitCode = 1;
});
