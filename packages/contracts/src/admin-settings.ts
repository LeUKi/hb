// 网站管理 · 网站设置: how each of its groups stands now, for the list of
// them (redesign/07 §10). Each group reads its own settings in full.
import type { BalanceSettings, PlatformApp } from "./balance";
import type { JudgeSettings } from "./judge";
import type { NoticePace } from "./notices";
import type { AttemptRateLimits } from "./rate-limits";
import type { ShareQuotaSettings } from "./share-quota";

export type AdminSettingsSummary = {
  balance: BalanceSettings;
  /** Its credentials' last check; null while there is no 平台应用. */
  platformApp: PlatformApp["credentialVerification"]["status"] | null;
  attempts: Pick<
    AttemptRateLimits,
    "homeIntervalSeconds" | "activityIntervalSeconds"
  >;
  shareQuota: ShareQuotaSettings;
  noticePace: NoticePace;
  /** 小程序通知's switch, and how many 公告 show now. */
  mini: { noticesOn: boolean; sendOn: boolean; board: number };
  personalTokens: { enabled: boolean };
  /** Set on their own pages, 判定器 and 三方积分. */
  judge: Pick<JudgeSettings, "enabled" | "networkEnabled">;
  points: { enabled: boolean };
};
