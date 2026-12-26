import { Hono } from "hono";
import { requireAuth } from "../auth/session";
import type { ApiContext } from "../env";
import { payoutSummary } from "./payout-summary";
import { rosterPlace } from "./roster-place";

/**
 * Two reads of a 红包's page (docs/redesign/05-hongbao.md §3, §7): 发放情况
 * for its sender, and the viewer's own place in the 名单. Mounted outside
 * the typed chain (app.ts, TS2589); the web reads them with plain fetch.
 */
export const pageRoutes = new Hono<ApiContext>()
  .get("/me/activities/:id/payout-summary", async (c) => {
    const session = await requireAuth(c);
    return c.json(
      await payoutSummary(c.env, c.req.param("id"), session.user.id),
    );
  })
  .get("/activities/:id/place", async (c) => {
    const session = await requireAuth(c);
    return c.json(await rosterPlace(c.env, c.req.param("id"), session.user.id));
  });
