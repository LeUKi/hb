import { Hono } from "hono";
import { validator } from "hono/validator";
import { requireActor } from "../auth/personal-token";
import type { ApiContext } from "../env";
import { activityObject } from "../runtime/objects";
import { drawBehind } from "./draw-storage";
import { ActivityError, activityNotFound } from "./errors";
import {
  getCurrentParticipation,
  getCurrentParticipationForActivity,
} from "./registration-queries";
import { findActivity } from "./storage";

const participationQuery = validator("query", (value): { refresh: boolean } => {
  if (
    value.refresh !== undefined &&
    value.refresh !== "0" &&
    value.refresh !== "1"
  )
    throw new ActivityError(400, "INVALID_REFRESH", "刷新参数无效");
  return { refresh: value.refresh !== "0" };
});

/**
 * The viewer's own part of a 红包: their claim or sign-up, and where their
 * payment stands in its merchant's line (docs/payout-line-design.md).
 * Mounted outside the typed chain (app.ts, TS2589); the web reads it with
 * plain fetch.
 */
export const participationRoutes = new Hono<ApiContext>().get(
  "/activities/:id/participation",
  participationQuery,
  async (c) => {
    c.header("Cache-Control", "no-store");
    const session = await requireActor(c);
    const id = c.req.param("id");
    const activity = await findActivity(c.env, id);
    // A draft too (05 §5): nobody has taken part in it yet.
    if (!activity) activityNotFound();

    if (drawBehind(activity) && c.req.valid("query").refresh) {
      const response = await activityObject(c.env, id).fetch(
        `https://activity.internal/internal/activities/${encodeURIComponent(id)}/refresh`,
        { method: "POST" },
      );
      if (!response.ok) return response;
      return c.json(
        await getCurrentParticipation(c.env, id, session.user.id, {
          line: true,
        }),
      );
    }

    return c.json(
      await getCurrentParticipationForActivity(
        c.env,
        activity,
        session.user.id,
        { line: true },
      ),
    );
  },
);
