import type {
  AttemptRateLimitChange,
  AttemptRateLimits,
  AttemptRateLimitsResponse,
} from "@hb/contracts";
import type { ApiBindings } from "../env";

export function readConfig(
  env: ApiBindings,
): Promise<AttemptRateLimitsResponse> {
  return env.DB.batch([
    env.DB.prepare(`SELECT version, home_interval_seconds AS homeIntervalSeconds,
      activity_interval_seconds AS activityIntervalSeconds, updated_at AS updatedAt,
      updated_by_user_id AS updatedByUserId FROM attempt_rate_limits WHERE id='global'`),
    env.DB.prepare(`SELECT c.id, c.actor_user_id AS actorUserId,
      COALESCE(u.display_name,c.actor_user_id) AS actorDisplayName,
      c.previous_version AS previousVersion, c.next_version AS nextVersion,
      c.previous_home_interval_seconds AS previousHomeIntervalSeconds,
      c.home_interval_seconds AS homeIntervalSeconds,
      c.previous_activity_interval_seconds AS previousActivityIntervalSeconds,
      c.activity_interval_seconds AS activityIntervalSeconds, c.created_at AS createdAt
      FROM attempt_rate_limit_changes c LEFT JOIN users u ON u.id=c.actor_user_id
      ORDER BY c.created_at DESC,c.id DESC LIMIT 20`),
  ]).then(([configResult, changesResult]) => {
    if (!configResult || !changesResult)
      throw new Error("Missing rate configuration response");
    const config = configResult.results[0] as AttemptRateLimits | undefined;
    if (!config) throw new Error("Missing attempt rate configuration");
    return {
      config,
      recentChanges: changesResult.results as AttemptRateLimitChange[],
    };
  });
}
