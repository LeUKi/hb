// 发放份数额度's settings (docs/send-quota-design.md §3, §4, §6): one
// versioned row, written as 判定器设置 is (judge/settings.ts).
import type {
  ShareQuotaSettingChange,
  ShareQuotaSettings,
  ShareQuotaSettingsInput,
  UpdateShareQuotaSettingsInput,
} from "@hb/contracts";
import { ActivityError } from "../activities/errors";
import { databaseNow } from "../activities/lifecycle";
import type { ApiBindings } from "../env";

export type ShareQuotaSettingsRow = {
  version: number;
  enabled: number;
  weekly_shares: number;
  weekly_shares_plus: number;
  small_shares: number;
  small_minor: number;
  large_shares: number;
  large_minor: number;
  pack_days: number;
  updated_at: number;
};

export const SELECT_SHARE_QUOTA_SETTINGS = `SELECT version,enabled,weekly_shares,weekly_shares_plus,
  small_shares,small_minor,large_shares,large_minor,pack_days,updated_at
  FROM share_quota_settings WHERE id='global'`;

export function shareQuotaSettingsOf(
  row: ShareQuotaSettingsRow | null | undefined,
): ShareQuotaSettings {
  if (!row) throw new Error("Missing share quota settings");
  return {
    version: row.version,
    enabled: row.enabled === 1,
    weeklyShares: row.weekly_shares,
    weeklySharesPlus: row.weekly_shares_plus,
    smallShares: row.small_shares,
    smallMinor: row.small_minor,
    largeShares: row.large_shares,
    largeMinor: row.large_minor,
    packDays: row.pack_days,
    updatedAt: row.updated_at,
  };
}

export async function readShareQuotaSettings(env: ApiBindings) {
  return shareQuotaSettingsOf(
    await env.DB.prepare(
      SELECT_SHARE_QUOTA_SETTINGS,
    ).first<ShareQuotaSettingsRow>(),
  );
}

/** PLUS's 份 a week while 限制发放份数 is on; null while it is not. */
export async function plusWeeklyShares(env: ApiBindings) {
  const settings = await readShareQuotaSettings(env);
  return settings.enabled ? settings.weeklySharesPlus : null;
}

function snapshot(settings: ShareQuotaSettingsInput) {
  return JSON.stringify({
    enabled: settings.enabled,
    weeklyShares: settings.weeklyShares,
    weeklySharesPlus: settings.weeklySharesPlus,
    smallShares: settings.smallShares,
    smallMinor: settings.smallMinor,
    largeShares: settings.largeShares,
    largeMinor: settings.largeMinor,
    packDays: settings.packDays,
  });
}

export async function updateShareQuotaSettings(
  env: ApiBindings,
  actorUserId: string,
  input: UpdateShareQuotaSettingsInput,
) {
  const { expectedVersion, ...next } = input;
  const previous = await readShareQuotaSettings(env);
  // As it was: no new version, nothing in 操作记录. A version since passed
  // still comes back as a conflict below.
  if (
    previous.version === expectedVersion &&
    snapshot(previous) === snapshot(next)
  )
    return previous;
  try {
    await env.DB.batch([
      env.DB.prepare(`SELECT json(CASE WHEN EXISTS(
        SELECT 1 FROM share_quota_settings WHERE id='global' AND version=?
      ) THEN '{}' ELSE '' END)`).bind(expectedVersion),
      env.DB.prepare(`INSERT INTO share_quota_setting_changes
        (id,actor_user_id,previous_version,next_version,previous,next,created_at)
        SELECT ?,?,version,version+1,?,?,${databaseNow}
        FROM share_quota_settings WHERE id='global' AND version=?`).bind(
        crypto.randomUUID(),
        actorUserId,
        snapshot(previous),
        snapshot(next),
        expectedVersion,
      ),
      env.DB.prepare(`UPDATE share_quota_settings SET version=version+1,
        enabled=?,weekly_shares=?,weekly_shares_plus=?,small_shares=?,small_minor=?,
        large_shares=?,large_minor=?,pack_days=?,updated_at=${databaseNow},updated_by_user_id=?
        WHERE id='global' AND version=?`).bind(
        Number(next.enabled),
        next.weeklyShares,
        next.weeklySharesPlus,
        next.smallShares,
        next.smallMinor,
        next.largeShares,
        next.largeMinor,
        next.packDays,
        actorUserId,
        expectedVersion,
      ),
    ]);
  } catch (error) {
    if ((await readShareQuotaSettings(env)).version !== expectedVersion)
      throw new ActivityError(
        409,
        "SHARE_QUOTA_SETTINGS_CONFLICT",
        "保存没有完成：这里刚在别处改过。你的输入还在，确认后再保存一次。",
      );
    throw error;
  }
  return readShareQuotaSettings(env);
}

export async function recentShareQuotaSettingChanges(
  env: ApiBindings,
): Promise<ShareQuotaSettingChange[]> {
  const rows = await env.DB.prepare(
    `SELECT c.id,c.actor_user_id AS actorUserId,COALESCE(u.display_name,c.actor_user_id) AS actorDisplayName,
      c.previous_version AS previousVersion,c.next_version AS nextVersion,c.previous,c.next,c.created_at AS createdAt
    FROM share_quota_setting_changes c LEFT JOIN users u ON u.id=c.actor_user_id
    ORDER BY c.created_at DESC,c.id DESC LIMIT 20`,
  ).all<
    Omit<ShareQuotaSettingChange, "previous" | "next"> & {
      previous: string;
      next: string;
    }
  >();
  return rows.results.map((row) => ({
    ...row,
    previous: JSON.parse(row.previous) as ShareQuotaSettingsInput,
    next: JSON.parse(row.next) as ShareQuotaSettingsInput,
  }));
}
