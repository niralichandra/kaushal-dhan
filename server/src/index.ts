import "dotenv/config";
import { createApp } from "./app.js";
import { EthersGateway, resolveAddresses } from "./chain/gateway.js";
import { ChainWorker } from "./chain/worker.js";
import { loadConfig } from "./config.js";
import type { AppContext } from "./context.js";
import { openDb } from "./db/index.js";
import { purgeExpired } from "./db/maintenance.js";
import { createMailer, SmtpMailer } from "./lib/mailer.js";
import { releaseOverdue, remindClients } from "./modules/tasks/service.js";

const config = loadConfig();
const db = openDb(config.databasePath);
const mailer = createMailer(config);
const ctx: AppContext = { db, config, mailer, log: (err) => console.error(err) };
const app = createApp(ctx);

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
}

function reportMailStatus() {
  if (mailer instanceof SmtpMailer) {
    // Not fatal: the mail server may only be down for a moment, and the rest of the site works without it.
    mailer.verify().then(
      () => console.log(`[mail] connected to ${config.mail!.host}; sending as ${config.mail!.from}`),
      (err: Error) => console.error(`[mail] SMTP check failed, emails will not be delivered: ${err.message}`),
    );
  } else if (config.env === "production") {
    console.warn("[mail] WARNING: SMTP is not configured. Users receive no emails, and password reset links are written to this log.");
  } else {
    console.log("[mail] SMTP not configured; emails are printed here");
  }
}

function housekeeping() {
  const onError = (err: unknown) => console.error("housekeeping failed (will retry in an hour):", err);
  for (const job of [() => purgeExpired(db), () => releaseOverdue(db, onError), () => remindClients(ctx)]) {
    try { job(); } catch (err) { onError(err); }
  }
}

const server = app.listen(config.port, (err?: Error) => {
  // Express 5 reports bind errors (e.g. EADDRINUSE) through this same callback.
  if (err) {
    console.error(`Could not listen on port ${config.port}: ${err.message}`);
    db.close();
    process.exit(1);
  }
  // Only once the port is ours: a second instance started by mistake must not run a second worker.
  worker?.start();
  reportMailStatus();
  housekeeping();
  setInterval(housekeeping, 3_600_000).unref();
  console.log(`Kaushal Dhan API listening on http://localhost:${config.port} (${config.env})`);
  if (!config.chain.enabled) console.log("[chain] anchoring disabled (CHAIN_ENABLED=false); ledger operations stay QUEUED");
});

let shuttingDown = false;
function shutdown(signal: string) {
  if (shuttingDown) return;
  shuttingDown = true;
  console.log(`${signal} received, shutting down`);
  setTimeout(() => process.exit(1), 10_000).unref();
  const workerStopped = worker?.stop(); // lets an in-flight step finish recording its tx hash
  server.close(async () => {
    await workerStopped;
    db.close();
    process.exit(0);
  });
}
process.on("SIGINT", () => shutdown("SIGINT"));
process.on("SIGTERM", () => shutdown("SIGTERM"));
