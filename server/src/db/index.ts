import { DatabaseSync, type SQLInputValue } from "node:sqlite";
import { mkdirSync } from "node:fs";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { migrations } from "./schema.js";

/**
 * The only module that touches `node:sqlite` directly, so swapping to better-sqlite3 or PostgreSQL
 * stays local (PROJECT_AUDIT.md §5).
 */
export type Db = DatabaseSync;
export type Params = Record<string, SQLInputValue>;

export const ESCROW_ACCOUNT_ID = "system:escrow";
export const ISSUANCE_ACCOUNT_ID = "system:issuance";

export function openDb(file: string): Db {
  if (file !== ":memory:") mkdirSync(path.dirname(path.resolve(file)), { recursive: true });
  const db = new DatabaseSync(file);
  db.exec("PRAGMA foreign_keys = ON;");
  if (file !== ":memory:") {
    db.exec("PRAGMA journal_mode = WAL; PRAGMA busy_timeout = 5000; PRAGMA synchronous = NORMAL;");
  }
  migrate(db);
  return db;
}

export function migrate(db: Db): void {
  const current = (db.prepare("PRAGMA user_version").get() as { user_version: number }).user_version;
  for (let v = current; v < migrations.length; v++) {
    tx(db, () => {
      db.exec(migrations[v]!);
      db.exec(`PRAGMA user_version = ${v + 1}`);
    });
  }
  // System ledger accounts always exist.
  db.prepare("INSERT OR IGNORE INTO ledger_accounts (id, kind, balance) VALUES (?, 'ESCROW', 0)").run(ESCROW_ACCOUNT_ID);
  db.prepare("INSERT OR IGNORE INTO ledger_accounts (id, kind, balance) VALUES (?, 'ISSUANCE', 0)").run(ISSUANCE_ACCOUNT_ID);
}

/**
 * Runs `fn` inside `BEGIN IMMEDIATE` (takes the write lock up front, so concurrent writers serialise
 * instead of failing mid-transaction). Nested calls join the outer transaction.
 */
const openTx = new WeakSet<Db>();

export function tx<T>(db: Db, fn: () => T): T {
  if (openTx.has(db)) return fn();
  db.exec("BEGIN IMMEDIATE");
  openTx.add(db);
  try {
    const result = fn();
    if (result instanceof Promise) throw new Error("tx() callbacks must be synchronous");
    db.exec("COMMIT");
    return result;
  } catch (err) {
    db.exec("ROLLBACK");
    throw err;
  } finally {
    openTx.delete(db);
  }
}

export function get<T>(db: Db, sql: string, params: Params | SQLInputValue[] = []): T | undefined {
  const stmt = db.prepare(sql);
  return (Array.isArray(params) ? stmt.get(...params) : stmt.get(params)) as T | undefined;
}

export function all<T>(db: Db, sql: string, params: Params | SQLInputValue[] = []): T[] {
  const stmt = db.prepare(sql);
  return (Array.isArray(params) ? stmt.all(...params) : stmt.all(params)) as T[];
}

export function run(db: Db, sql: string, params: Params | SQLInputValue[] = []): { changes: number } {
  const stmt = db.prepare(sql);
  const r = Array.isArray(params) ? stmt.run(...params) : stmt.run(params);
  return { changes: Number(r.changes) };
}

export const now = (): string => new Date().toISOString();
export const newId = (): string => randomUUID();

export function isUniqueViolation(err: unknown): boolean {
  return err instanceof Error && /UNIQUE constraint failed/.test(err.message);
}
export function isCheckViolation(err: unknown): boolean {
  return err instanceof Error && /CHECK constraint failed/.test(err.message);
}
