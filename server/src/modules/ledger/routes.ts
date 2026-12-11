import { Router } from "express";
import type { AppContext } from "../../context.js";
import * as v from "../../lib/validate.js";
import { authOf, requireAuth } from "../../middleware/auth.js";
import { getBreakdown, getHistory } from "./service.js";

export function creditsRouter(ctx: AppContext): Router {
  const r = Router();

  r.get("/credits/balance", requireAuth, (req, res) => {
    res.json({ balance: getBreakdown(ctx.db, authOf(req).userId) });
  });

  r.get("/credits/transactions", requireAuth, (req, res) => {
    const q = v.pagination.parse(req.query);
    const { items, total } = getHistory(ctx.db, authOf(req).userId, q.page, q.pageSize);
    res.json(v.paged(items, total, q.page, q.pageSize));
  });

  return r;
}
