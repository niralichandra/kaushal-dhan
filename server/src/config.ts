import { z } from "zod";

const bool = z
  .enum(["true", "false", "1", "0"])
  .transform((v) => v === "true" || v === "1");

const positiveInt = z.coerce.number().int().positive();

// Values published in .env.example: fine locally, never acceptable in production.
const EXAMPLE_OPERATOR_KEY = "0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80"; // Hardhat account #0
const EXAMPLE_ADMIN_PASSWORD = "change-me-please-123";

const schema = z.object({
  NODE_ENV: z.enum(["development", "test", "production"]).default("development"),
  PORT: z.coerce.number().int().min(1).max(65535).default(4000),
  DATABASE_PATH: z.string().min(1).default("./data/kaushal.db"),
  // Vite dev server (5173) and `vite preview` of the production build (4173).
  WEB_ORIGIN: z.string().default("http://localhost:5173,http://localhost:4173"),
  APP_URL: z.string().url().default("http://localhost:5173"),
  COOKIE_SECURE: bool.optional(), // defaults to true in production
  SESSION_TTL_HOURS: positiveInt.default(168),
  STARTER_GRANT_KSC: positiveInt.default(100),
  ADMIN_GRANT_MAX_KSC: positiveInt.default(1000),
  ISSUANCE_CAP_KSC: positiveInt.default(1_000_000),
  ADMIN_EMAIL: z.string().email().optional(),
  ADMIN_PASSWORD: z.string().min(12).optional(),
  RATE_LIMIT_ENABLED: bool.optional(),

  // Outgoing email. Without SMTP_HOST, messages are printed to the console.
  SMTP_HOST: z.string().optional(),
  SMTP_PORT: z.coerce.number().int().min(1).max(65535).default(587),
  SMTP_USER: z.string().optional(),
  SMTP_PASS: z.string().optional(),
  MAIL_FROM: z.string().regex(/^[^\r\n]*[^\s@<]+@[^\s@>]+>?$/, "must be an address such as: Kaushal Dhan <no-reply@example.com>").optional(),

  // Blockchain anchoring worker (IMPLEMENTATION_PLAN.md §4).
  CHAIN_ENABLED: bool.default(false),
  CHAIN_RPC_URL: z.string().url().default("http://127.0.0.1:8545"),
  // Never logged or echoed back; the regex message deliberately does not include the value.
  CHAIN_OPERATOR_KEY: z.string().regex(/^0x[0-9a-fA-F]{64}$/, "must be a 0x-prefixed 32-byte hex private key").optional(),
  CHAIN_DEPLOYMENT_FILE: z.string().default("../contracts/deployments/localhost.json"),
  CHAIN_LEDGER_ADDRESS: z.string().regex(/^0x[0-9a-fA-F]{40}$/).optional(),
  CHAIN_ESCROW_ADDRESS: z.string().regex(/^0x[0-9a-fA-F]{40}$/).optional(),
  CHAIN_POLL_MS: positiveInt.default(3000),
  CHAIN_CONFIRMATIONS: positiveInt.default(1),
  CHAIN_TX_TIMEOUT_MS: positiveInt.default(120_000),
}).superRefine((c, ctx) => {
  const missing = (key: string, message: string) => ctx.addIssue({ code: "custom", path: [key], message });
  if (c.SMTP_HOST && !c.MAIL_FROM) missing("MAIL_FROM", "is required when SMTP_HOST is set");
  if (!c.SMTP_HOST && (c.SMTP_USER || c.SMTP_PASS)) missing("SMTP_HOST", "is required when SMTP_USER or SMTP_PASS is set");
  if (c.SMTP_USER && !c.SMTP_PASS) missing("SMTP_PASS", "is required when SMTP_USER is set");
  if (c.SMTP_PASS && !c.SMTP_USER) missing("SMTP_USER", "is required when SMTP_PASS is set");
  if (c.NODE_ENV !== "production") return;
  if (c.CHAIN_ENABLED && c.CHAIN_OPERATOR_KEY?.toLowerCase() === EXAMPLE_OPERATOR_KEY) {
    ctx.addIssue({ code: "custom", path: ["CHAIN_OPERATOR_KEY"], message: "is the publicly known Hardhat test key; use a private key in production" });
  }
  if (c.ADMIN_PASSWORD === EXAMPLE_ADMIN_PASSWORD) {
    ctx.addIssue({ code: "custom", path: ["ADMIN_PASSWORD"], message: "is the example password from .env.example; choose another in production" });
  }
});

export interface ChainConfig {
  enabled: boolean;
  rpcUrl: string;
  operatorKey?: string;
  deploymentFile: string;
  ledgerAddress?: string;
  escrowAddress?: string;
  pollMs: number;
  confirmations: number;
  txTimeoutMs: number;
}

export interface MailConfig {
  host: string;
  port: number;
  user?: string;
  pass?: string;
  from: string;
}

export interface Config {
  env: "development" | "test" | "production";
  port: number;
  databasePath: string;
  webOrigins: string[];
  appUrl: string;
  cookieSecure: boolean;
  sessionTtlMs: number;
  starterGrant: number;
  adminGrantMax: number;
  issuanceCap: number;
  adminEmail?: string;
  adminPassword?: string;
  rateLimitEnabled: boolean;
  /** Undefined: emails are printed to the console. */
  mail?: MailConfig;
  chain: ChainConfig;
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  // Treat empty strings as "unset" so `FOO=` in a .env file falls back to the default.
  const cleaned = Object.fromEntries(Object.entries(env).filter(([, v]) => v !== undefined && v !== ""));
  const parsed = schema.safeParse(cleaned);
  if (!parsed.success) {
    const issues = parsed.error.issues.map((i) => `  ${i.path.join(".")}: ${i.message}`).join("\n");
    throw new Error(`Invalid server configuration:\n${issues}`);
  }
  const c = parsed.data;
  return {
    env: c.NODE_ENV,
    port: c.PORT,
    databasePath: c.DATABASE_PATH,
    webOrigins: c.WEB_ORIGIN.split(",").map((o) => o.trim()).filter(Boolean),
    appUrl: c.APP_URL.replace(/\/$/, ""),
    cookieSecure: c.COOKIE_SECURE ?? c.NODE_ENV === "production",
    sessionTtlMs: c.SESSION_TTL_HOURS * 3_600_000,
    starterGrant: c.STARTER_GRANT_KSC,
    adminGrantMax: c.ADMIN_GRANT_MAX_KSC,
    issuanceCap: c.ISSUANCE_CAP_KSC,
    adminEmail: c.ADMIN_EMAIL,
    adminPassword: c.ADMIN_PASSWORD,
    rateLimitEnabled: c.RATE_LIMIT_ENABLED ?? c.NODE_ENV !== "test",
    mail: c.SMTP_HOST && c.MAIL_FROM
      ? { host: c.SMTP_HOST, port: c.SMTP_PORT, user: c.SMTP_USER, pass: c.SMTP_PASS, from: c.MAIL_FROM }
      : undefined,
    chain: {
      enabled: c.CHAIN_ENABLED,
      rpcUrl: c.CHAIN_RPC_URL,
      operatorKey: c.CHAIN_OPERATOR_KEY,
      deploymentFile: c.CHAIN_DEPLOYMENT_FILE,
      ledgerAddress: c.CHAIN_LEDGER_ADDRESS,
      escrowAddress: c.CHAIN_ESCROW_ADDRESS,
      pollMs: c.CHAIN_POLL_MS,
      confirmations: c.CHAIN_CONFIRMATIONS,
      txTimeoutMs: c.CHAIN_TX_TIMEOUT_MS,
    },
  };
}
