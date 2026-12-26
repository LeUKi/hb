import { Hono } from "hono";
import { requireAuth } from "../auth/session";
import type { ApiContext } from "../env";
import { rosterPlace } from "./roster-place";

/**
 * The viewer's own place in the 名单 (docs/redesign/05-hongbao.md §7).
 * Mounted outside the typed chain (app.ts, TS2589); the web reads it with
 * plain fetch.
 */
export const pageRoutes = new Hono<ApiContext>().get(
  "/activities/:id/place",
  async (c) => {
    const session = await requireAuth(c);
    return c.json(await rosterPlace(c.env, c.req.param("id"), session.user.id));
  },
);
