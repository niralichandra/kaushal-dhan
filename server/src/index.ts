import "dotenv/config";
import { createApp } from "./app.js";
import { EthersGateway, resolveAddresses } from "./chain/gateway.js";
import { ChainWorker } from "./chain/worker.js";
import { loadConfig } from "./config.js";
import { openDb } from "./db/index.js";
import { ConsoleMailer } from "./lib/mailer.js";

const config = loadConfig();
const db = openDb(config.databasePath);
const app = createApp({ db, config, mailer: new ConsoleMailer(), log: (err) => console.error(err) });

let worker: ChainWorker | undefined;
if (config.chain.enabled) {
  // Misconfiguration (no key, no deployment file) is fatal at startup; chain/node problems are retried by the worker.
  const gateway = new EthersGateway(config.chain, resolveAddresses(config.chain));
  worker = new ChainWorker(db, gateway, {
    pollMs: config.chain.pollMs,
    txTimeoutMs: config.chain.txTimeoutMs,
    log: (level, msg) => console[level](`[chain] ${msg}`),
  });
  console.log(`[chain] anchoring to ${config.chain.rpcUrl} as operator ${gateway.operatorAddress}`);
  worker.start();
}

const server = app.listen(config.port, () => {
  console.log(`Kaushal Dhan API listening on http://localhost:${config.port} (${config.env})`);
  if (!config.chain.enabled) console.log("[chain] anchoring disabled (CHAIN_ENABLED=false); ledger operations stay QUEUED");
});

function shutdown(signal: string) {
  console.log(`${signal} received, shutting down`);
  setTimeout(() => process.exit(1), 10_000).unref();
  server.close(async () => {
    await worker?.stop(); // lets an in-flight step finish recording its tx hash
    db.close();
    process.exit(0);
  });
}
process.on("SIGINT", () => shutdown("SIGINT"));
process.on("SIGTERM", () => shutdown("SIGTERM"));
