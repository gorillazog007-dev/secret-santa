import { Router, type IRouter } from "express";
import { getPool } from "../lib/database.js";
import { HttpError } from "../lib/errors.js";

const router: IRouter = Router();

router.get("/healthz", (_req, res) => {
  res.json({ status: "ok" });
});

router.get("/healthz/db", async (_req, res) => {
  const result = await getPool().query<{
    participants: boolean;
    sessions: boolean;
    parties: boolean;
    party_members: boolean;
    wishlist_items: boolean;
    assignments: boolean;
    auth_rate_limits: boolean;
  }>(
    `SELECT
       to_regclass('public.participants') IS NOT NULL AS participants,
       to_regclass('public.sessions') IS NOT NULL AS sessions,
       to_regclass('public.parties') IS NOT NULL AS parties,
       to_regclass('public.party_members') IS NOT NULL AS party_members,
       to_regclass('public.wishlist_items') IS NOT NULL AS wishlist_items,
       to_regclass('public.assignments') IS NOT NULL AS assignments,
       to_regclass('public.auth_rate_limits') IS NOT NULL AS auth_rate_limits`,
  );
  if (Object.values(result.rows[0] ?? {}).some((exists) => exists !== true)) {
    throw new HttpError(503, "The database tables are missing. Run database/schema.sql first.");
  }
  res.json({ status: "ok", database: "ok" });
});

export default router;
