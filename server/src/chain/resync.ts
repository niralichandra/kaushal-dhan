import "dotenv/config";
import { loadConfig } from "../config.js";
import { openDb, run } from "../db/index.js";

/**
 * Re-queues every anchoring entry so the worker replays the whole ledger onto the chain.
 *
 * Use after restarting the local Hardhat node (it keeps no state) and redeploying. Replaying is safe on any
 * chain: before each submission the worker checks whether the effect is already on-chain and skips it, and
 * the contracts reject reused references.
 *
 *   npm run chain:resync -- --yes
 */
const config = loadConfig();
if (!process.argv.includes("--yes")) {
  console.error(`This re-queues ALL blockchain anchoring entries in ${config.databasePath}.\nRe-run with --yes to continue.`);
  process.exit(1);
}
const db = openDb(config.databasePath);
const { changes } = run(
  db,
  `UPDATE blockchain_transactions SET status = 'QUEUED', tx_hash = NULL, block_number = NULL, attempts = 0,
          last_error = NULL, next_attempt_at = NULL, updated_at = ?`,
  [new Date().toISOString()],
);
db.close();
console.log(`Re-queued ${changes} anchoring entries; the worker will replay them in order.`);
