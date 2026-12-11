import type { Config } from "./config.js";
import type { Db } from "./db/index.js";
import type { Mailer } from "./lib/mailer.js";

/** Everything a module needs, passed explicitly (no globals) so tests can build isolated apps. */
export interface AppContext {
  db: Db;
  config: Config;
  mailer: Mailer;
  log: (err: unknown) => void;
}
