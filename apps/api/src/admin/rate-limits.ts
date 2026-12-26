import type {
  AttemptRateLimitChange,
  AttemptRateLimits,
  AttemptRateLimitsResponse,
  UpdateAttemptRateLimitsInput,
} from "@hb/contracts";
import { ActivityError } from "../activities/errors";
import { databaseNow } from "../activities/lifecycle";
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

/**
 * 网站设置's 口令间隔, saved against the version the 站长 was looking at. The
 * same numbers again change nothing: no new version, nothing in 操作记录.
 */
export async function updateRateLimits(
  env: ApiBindings,
  actorUserId: string,
  {
    expectedVersion,
    homeIntervalSeconds,
    activityIntervalSeconds,
  }: UpdateAttemptRateLimitsInput,
) {
  const saved = await readConfig(env);
  if (
    saved.config.version === expectedVersion &&
    saved.config.homeIntervalSeconds === homeIntervalSeconds &&
    saved.config.activityIntervalSeconds === activityIntervalSeconds
  )
    return saved;
  try {
    await env.DB.batch([
      env.DB.prepare(`SELECT json(CASE WHEN EXISTS(
        SELECT 1 FROM attempt_rate_limits WHERE id='global' AND version=?
      ) THEN '{}' ELSE '' END)`).bind(expectedVersion),
      env.DB.prepare(`INSERT INTO attempt_rate_limit_changes
        (id,actor_user_id,previous_version,next_version,previous_home_interval_seconds,
        home_interval_seconds,previous_activity_interval_seconds,activity_interval_seconds,created_at)
        SELECT ?,?,version,version+1,home_interval_seconds,?,activity_interval_seconds,?,${databaseNow}
        FROM attempt_rate_limits WHERE id='global'`).bind(
        crypto.randomUUID(),
        actorUserId,
        homeIntervalSeconds,
        activityIntervalSeconds,
      ),
      env.DB.prepare(`UPDATE attempt_rate_limits SET version=version+1,
        home_interval_seconds=?,activity_interval_seconds=?,updated_at=${databaseNow},updated_by_user_id=?
        WHERE id='global' AND version=?`).bind(
        homeIntervalSeconds,
        activityIntervalSeconds,
        actorUserId,
        expectedVersion,
      ),
    ]);
  } catch (error) {
    const current = await readConfig(env);
    if (current.config.version !== expectedVersion)
      throw new ActivityError(
        409,
        "RATE_LIMIT_CONFIG_CONFLICT",
        "保存没有完成：这里刚在别处改过。你的输入还在，确认后再保存一次。",
      );
    throw error;
  }
  return readConfig(env);
}
