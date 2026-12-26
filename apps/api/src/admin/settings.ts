import type { AdminSettingsSummary } from "@hb/contracts";
import { tokenSettingsOf } from "../auth/personal-token-routes";
import { readPlatformApp } from "../balance/platform-app";
import { readBalanceSettings } from "../balance/settings";
import type { ApiBindings } from "../env";
import { readJudgeSettings } from "../judge/settings";
import { readMiniSettings } from "../notices/mini";
import { readNoticePace } from "../notices/outbox";
import { readPointsSettings } from "../points/systems";
import { readShareQuotaSettings } from "../quota/settings";

/**
 * How each of 网站设置's groups stands now (redesign/07 §10): the list of
 * them says it beside each name, so a switch left off is seen without
 * opening its group. Nine reads by primary key or unique index, one row
 * each: on opening the page, when its window comes back, and after a save.
 */
export async function settingsSummary(
  env: ApiBindings,
): Promise<AdminSettingsSummary> {
  const [
    balance,
    app,
    attempts,
    shareQuota,
    noticePace,
    mini,
    tokens,
    judge,
    points,
  ] = await Promise.all([
    readBalanceSettings(env),
    readPlatformApp(env),
    env.DB.prepare(
      `SELECT home_interval_seconds AS homeIntervalSeconds,
          activity_interval_seconds AS activityIntervalSeconds
        FROM attempt_rate_limits WHERE id='global'`,
    ).first<AdminSettingsSummary["attempts"]>(),
    readShareQuotaSettings(env),
    readNoticePace(env),
    readMiniSettings(env),
    tokenSettingsOf(env),
    readJudgeSettings(env),
    readPointsSettings(env),
  ]);
  if (!attempts) throw new Error("Missing attempt rate configuration");
  return {
    balance,
    platformApp: app?.credentialVerification.status ?? null,
    attempts,
    shareQuota,
    noticePace,
    mini: {
      noticesOn: mini.noticesOn,
      sendOn: mini.sendOn,
      board: mini.board.filter(({ on }) => on).length,
    },
    personalTokens: { enabled: tokens.enabled },
    judge: { enabled: judge.enabled, networkEnabled: judge.networkEnabled },
    points: { enabled: points.enabled },
  };
}
