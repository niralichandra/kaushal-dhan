import { now, run, tx, type Db } from "./index.js";

/**
 * Deletes credentials that can no longer be used. Requests already reject expired rows; this only stops the
 * tables growing forever (e.g. sessions of people who never come back). Returns how many rows were removed.
 */
export function purgeExpired(db: Db): number {
  return tx(db, () => {
    const ts = now();
    let removed = 0;
    for (const table of ["sessions", "email_tokens", "wallet_challenges"]) {
      removed += run(db, `DELETE FROM ${table} WHERE expires_at <= ?`, [ts]).changes;
    }
    return removed;
  });
}
