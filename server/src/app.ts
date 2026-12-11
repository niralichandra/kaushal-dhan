import cookieParser from "cookie-parser";
import express, { Router } from "express";
import helmet from "helmet";
import type { AppContext } from "./context.js";
import { errorHandler, notFoundHandler } from "./lib/errors.js";
import { loadSession } from "./middleware/auth.js";
import { cors, csrfCheck, limiter, originCheck } from "./middleware/security.js";
import { adminRouter } from "./modules/admin/routes.js";
import { authRouter } from "./modules/auth/routes.js";
import { creditsRouter } from "./modules/ledger/routes.js";
import { listingsRouter } from "./modules/listings/routes.js";
import { notificationsRouter } from "./modules/notifications/routes.js";
import { profilesRouter } from "./modules/profiles/routes.js";
import { tasksRouter } from "./modules/tasks/routes.js";

export function createApp(ctx: AppContext) {
  const app = express();
  app.disable("x-powered-by");
  app.set("trust proxy", ctx.config.env === "production" ? 1 : false);

  // A JSON-only API: lock down everything a browser could render.
  app.use(helmet({ contentSecurityPolicy: { directives: { defaultSrc: ["'none'"], frameAncestors: ["'none'"] } } }));
  app.use(cors(ctx));
  app.use(express.json({ limit: "100kb" }));
  app.use(cookieParser());
  app.use(limiter(ctx, { windowMs: 60_000, limit: 300 }));

  app.get("/api/health", (_req, res) => {
    res.json({ status: "ok" });
  });

  const api = Router();
  api.use(originCheck(ctx));
  api.use(loadSession(ctx));
  api.use(csrfCheck);
  api.use("/auth", authRouter(ctx));
  api.use("/admin", adminRouter(ctx));
  api.use(profilesRouter(ctx));
  api.use(listingsRouter(ctx));
  api.use(creditsRouter(ctx));
  api.use(tasksRouter(ctx));
  api.use(notificationsRouter(ctx));
  app.use("/api", api);

  app.use(notFoundHandler);
  app.use(errorHandler(ctx.log));
  return app;
}
