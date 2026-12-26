import {
  ADMIN_JUDGE_MOVES,
  ADMIN_ROADMAP_MOVES,
  ADMIN_SETTING_LABELS,
  type AdminAuditEntry,
  type AdminSettingKind,
} from "@hb/contracts";
import { pointsEventLine } from "./points-words";

// 操作记录 in words (redesign/07 §10): what a change moved from and to, and
// what was done to what. 网站设置's and 判定器's “最近改过什么” say theirs
// with the same lines.

type Value = boolean | number;

/** 🐟 from its hundredths, two decimals as the settings write them. */
const fish = (value: Value) => `${(Number(value) / 100).toFixed(2)} 🐟`;
const unit = (word: string) => (value: Value) => `${value} ${word}`;
const percent = (value: Value) => `${value}%`;

/** How a value reads, by its key; on and off need none. */
const values: Record<string, (value: Value) => string> = {
  homeIntervalSeconds: unit("秒"),
  activityIntervalSeconds: unit("秒"),
  topupFeePercent: percent,
  withdrawFeePercent: percent,
  claimConvertFeePercent: percent,
  withdrawMaxMinor: fish,
  allowlistCount: unit("人"),
  dailyOpenLimit: unit("个"),
  dailyOpenLimitPlus: unit("个"),
  dailyDeployLimit: unit("次"),
  dailyDeployLimitPlus: unit("次"),
  monthlyLimit: unit("份"),
  weeklyShares: unit("份"),
  weeklySharesPlus: unit("份"),
  smallShares: unit("份"),
  smallMinor: fish,
  largeShares: unit("份"),
  largeMinor: fish,
  packDays: unit("天"),
};

const say = (key: string, value: Value) =>
  typeof value === "boolean"
    ? value
      ? "开"
      : "关"
    : (values[key]?.(value) ?? String(value));

/** One setting that moved: “每月判定器上限”, “1000 份”, “2000 份”. */
export type SettingChangeLine = {
  label: string;
  before: string;
  after: string;
};

/**
 * What a settings change moved, a line each, in the settings' own order.
 * Only what both sides have: the allowlist left with invitations, and a
 * setting newer than the change was not in it.
 */
export function settingChangeLines(
  type: AdminSettingKind,
  before: Record<string, Value>,
  after: Record<string, Value>,
): SettingChangeLine[] {
  return Object.entries(ADMIN_SETTING_LABELS[type]).flatMap(([key, label]) => {
    const was = before[key];
    const is = after[key];
    return was === undefined || is === undefined || was === is
      ? []
      : [{ label, before: say(key, was), after: say(key, is) }];
  });
}

/**
 * One line of 操作记录: the settings that moved (`changes`), or a sentence
 * with what was written with it (`note`: a reason, a line of 进展).
 */
export type AuditWords = {
  changes: SettingChangeLine[];
  text: string | null;
  note: string | null;
};

const sentence = (text: string, note?: string | null): AuditWords => ({
  changes: [],
  text,
  note: note || null,
});

export function auditWords(entry: AdminAuditEntry): AuditWords {
  if (entry.type === "code_stop")
    return sentence(`停用代码判定红包「${entry.activity?.title ?? ""}」`);
  if (entry.type === "page_stop")
    return sentence(`停用红包「${entry.activity?.title ?? ""}」的附带网页`);
  if (entry.type === "tip_stop")
    return sentence(
      `停用打赏卡「${entry.tipCard?.name ?? ""}」`,
      entry.tipCard?.reason,
    );
  if (entry.type === "points") {
    const { name = "", action = "", note = null } = entry.points ?? {};
    return sentence(`「${name}」${pointsEventLine(action, note)}`);
  }
  // 判定器广场 (judge-square §15.4): what the 站长 did, to which.
  if (entry.type === "judge_square") {
    const { name = "", action = "feature", reason, n } = entry.judge ?? {};
    const what = ADMIN_JUDGE_MOVES[action];
    if (action === "feature")
      return sentence(`判定器「${name}」${what}，第 ${n ?? ""} 版`);
    if (action === "version")
      return sentence(`判定器「${name}」的精选换成第 ${n ?? ""} 版`);
    // Where to is kept from 2026-12-26 on; older ones only say it moved.
    if (action === "move")
      return sentence(
        n
          ? `判定器「${name}」在精选里移到第 ${n} 位`
          : `判定器「${name}」在精选里换了位置`,
      );
    return action === "unfeature"
      ? sentence(`判定器「${name}」${what}`)
      : sentence(`${what}判定器「${name}」`, reason);
  }
  if (entry.type === "roadmap") {
    const { title = "", action = "edit", reason } = entry.roadmap ?? {};
    return action === "merge"
      ? sentence(`「${title}」标为「${reason ?? ""}」的重复`)
      : sentence(`${ADMIN_ROADMAP_MOVES[action]}「${title}」`, reason);
  }
  const changes = settingChangeLines(entry.type, entry.before, entry.after);
  return {
    changes,
    text: changes.length === 0 ? "保存了一次，没有改动" : null,
    note: null,
  };
}
