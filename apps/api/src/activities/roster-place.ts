import type { RosterPlace } from "@hb/contracts";
import type { ApiBindings } from "../env";
import { activityNotFound } from "./errors";
import { findActivity } from "./storage";

/**
 * Where the viewer stands in the 名单 (docs/redesign/05-hongbao.md §7), in
 * the order its pages go: how many come before them, by the 红包's own
 * index (claims_activity_time_idx, activity_registrations_activity_time_idx);
 * a drawn 限时开奖's winners are at most its places. Read once, as the 名单
 * opens and their row is not in what it has read.
 */
export async function rosterPlace(
  env: ApiBindings,
  activityId: string,
  userId: string,
): Promise<RosterPlace> {
  const activity = await findActivity(env, activityId);
  if (!activity) activityNotFound();
  const drawn = activity.drawState === "completed";
  const [claims, registrations] = await Promise.all([
    // A draw's claims are nobody's to know until it is drawn.
    activity.drawState && !drawn
      ? null
      : env.DB.prepare(
          drawn
            ? `SELECT (SELECT COUNT(*) FROM claims c JOIN reward_inventory r ON r.activity_id=c.activity_id AND r.id=c.inventory_id
                WHERE c.activity_id=me.activity_id AND (r.amount_minor>mine.amount_minor
                  OR (r.amount_minor=mine.amount_minor AND (c.claimed_at,c.id)<=(me.claimed_at,me.id)))) AS place
              FROM claims me JOIN reward_inventory mine ON mine.activity_id=me.activity_id AND mine.id=me.inventory_id
              WHERE me.activity_id=? AND me.user_id=?`
            : `SELECT (SELECT COUNT(*) FROM claims c WHERE c.activity_id=me.activity_id
                AND (c.claimed_at,c.id)<=(me.claimed_at,me.id)) AS place
              FROM claims me WHERE me.activity_id=? AND me.user_id=?`,
        )
          .bind(activityId, userId)
          .first<number>("place"),
    activity.drawState
      ? env.DB.prepare(
          `SELECT (SELECT COUNT(*) FROM activity_registrations r WHERE r.activity_id=me.activity_id
              AND (r.registered_at,r.id)<=(me.registered_at,me.id)) AS place
            FROM activity_registrations me WHERE me.activity_id=? AND me.user_id=?`,
        )
          .bind(activityId, userId)
          .first<number>("place")
      : null,
  ]);
  return {
    ...(claims ? { claims } : {}),
    ...(registrations ? { registrations } : {}),
  };
}
