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

/** Example FAQs for the demo listings, keyed by listing title. */
const DEMO_FAQS: Record<string, { question: string; answer: string }[]> = {
  "Custom logo with two revisions": [
    { question: "What do I need to send you?", answer: "Your business name, a sentence about what you do, and any colours or styles you like or dislike. Example logos you admire help a lot." },
    { question: "Which file formats do I get?", answer: "SVG (scales to any size), PNG with a transparent background, and a one-page sheet showing the logo in colour and black and white." },
    { question: "What counts as a revision?", answer: "A round of changes to the chosen concept: colours, spacing, font tweaks. Starting over with a completely new idea counts as a new request." },
    { question: "Can I use the logo commercially?", answer: "Yes. Once you accept the delivery, the logo is yours to use anywhere." },
  ],
  "Hand-drawn portrait illustration": [
    { question: "What kind of photo works best?", answer: "A clear, well-lit photo where the face is visible. Phone photos are fine." },
    { question: "Can you include more than one person?", answer: "This listing covers one person. Message me before booking for couples or groups." },
  ],
  "Fix a bug in your React app": [
    { question: "Do I need to give you access to my repository?", answer: "A minimal reproduction (CodeSandbox, StackBlitz or a small repo) is ideal. If that's not possible, read access to the repository works." },
    { question: "What if the bug turns out to be bigger than expected?", answer: "I'll tell you before going further. If it can't be fixed within the listing's scope, you can cancel and your credits are refunded." },
    { question: "Which versions do you support?", answer: "React 16.8 and newer, with or without TypeScript, including Next.js and Vite projects." },
  ],
  "One-hour JavaScript tutoring session": [
    { question: "How do we meet?", answer: "Over a video call with screen sharing. I'll send a link once you book." },
    { question: "I'm a complete beginner. Is that okay?", answer: "Absolutely. Tell me what you'd like to learn in the request and I'll pitch the session to your level." },
  ],
  "Translate up to 1,000 words": [
    { question: "Which language pairs do you cover?", answer: "Any direction between English, Hindi and Malayalam." },
    { question: "Can you translate legal or medical documents?", answer: "I translate them for understanding, but I'm not a certified translator, so I can't provide official certified translations." },
  ],
};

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
        `INSERT INTO listings (id, provider_id, category_id, title, description, price_ksc, delivery_days, faqs, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [newId(), userId, cat.id, l.title, l.description, l.price, l.days, JSON.stringify(DEMO_FAQS[l.title] ?? []), ts, ts],
      );
    }
    console.log(`  demo user ${u.email} (password: ${DEMO_PASSWORD})`);
  }
  // Databases seeded before FAQs existed: add them to demo listings that still have none (never overwrites edits).
  let added = 0;
  for (const [title, faqs] of Object.entries(DEMO_FAQS)) {
    added += run(
      db,
      `UPDATE listings SET faqs = ? WHERE title = ? AND faqs = '[]'
         AND provider_id IN (SELECT id FROM users WHERE email LIKE '%@demo.kaushal.local')`,
      [JSON.stringify(faqs), title],
    ).changes;
  }
  if (added) console.log(`  added FAQs to ${added} existing demo listing(s)`);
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
