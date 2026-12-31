import {
  ADMIN_BACKEND_MOVES,
  ADMIN_BALANCE_MOVES,
  ADMIN_JUDGE_MOVES,
  ADMIN_ROADMAP_MOVES,
  ADMIN_SETTING_LABELS,
  type AdminAuditEntry,
  type AdminAuditValue,
  type AdminSettingKind,
  formatCount,
  JUDGE_HOOKS_LEVELS,
} from "@hb/contracts";
import { pointsEventLine } from "./points-words";
import { fullAmount } from "./units";

// 操作记录 in words (redesign/07 §10): what a change moved from and to, and
// what was done to what. 网站设置's and 判定器's “最近改过什么” say theirs
// with the same lines.

type Value = AdminAuditValue;

/** 🐟 from its hundredths, two decimals as the settings write them. */
const fish = (value: Value) => `${fullAmount(Number(value))} 🐟`;
const unit = (word: string) => (value: Value) =>
  `${formatCount(Number(value))} ${word}`;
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
  hooksLevel: (value) => JUDGE_HOOKS_LEVELS[Number(value)] ?? String(value),
  weeklyShares: unit("份"),
  weeklySharesPlus: unit("份"),
  smallShares: unit("份"),
  smallMinor: fish,
  largeShares: unit("份"),
  largeMinor: fish,
  packDays: unit("天"),
  anyGapSeconds: unit("秒"),
  samePersonGapSeconds: unit("秒"),
  linuxDoDailyCap: unit("封"),
  cloudflareMonthlyCap: unit("封"),
  credentialVersion: (value) => `第 ${value} 版`,
};

/** Words (a name, a 公告) are said as they are. */
const say = (key: string, value: Value) =>
  typeof value === "boolean"
    ? value
      ? "开"
      : "关"
    : typeof value === "string"
      ? value
      : (values[key]?.(value) ?? String(value));

/** One setting that moved: “每月判定器上限”, “1,000 份”, “2,000 份”. */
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

/** 🐟额 (docs/balance-design.md §7): what the 站长 did to whose, how much. */
function balanceWords({ balance, actorUserId }: AdminAuditEntry) {
  if (!balance) return sentence("");
  const { action, name, reason } = balance;
  const amount = fish(balance.amountMinor ?? 0);
  if (action === "confirm")
    return sentence(`确认 ${name} 的转入到账，${amount}`, reason);
  if (action === "release")
    return sentence(`结束 ${name} 的转出 ${amount}`, reason);
  if (action === "cancel_plus")
    return sentence(`取消 ${name} 的🐟额 PLUS`, reason);
  const move = ADMIN_BALANCE_MOVES[action];
  // Their own (§15) has no reason but these same words.
  if (balance.userId === actorUserId)
    return sentence(`给自己${move} ${amount}`);
  return sentence(
    `${action === "add" ? "给" : "从"} ${name} ${move} ${amount}`,
    reason,
  );
}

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
  if (entry.type === "token_stop") {
    const { ownerName = "", name = "", reason } = entry.token ?? {};
    return sentence(`停用 ${ownerName} 的个人令牌「${name}」`, reason);
  }
  if (entry.type === "payment_pause")
    return sentence("暂停真实付款", entry.pause?.reason);
  if (
    entry.type === "balance_adjustment" ||
    entry.type === "topup_confirm" ||
    entry.type === "withdrawal_release" ||
    entry.type === "plus_cancel"
  )
    return balanceWords(entry);
  if (entry.type === "points") {
    const { name = "", action = "", note = null } = entry.points ?? {};
    return sentence(`「${name}」${pointsEventLine(action, note)}`);
  }
  // 判定器广场 (judge-square §15.4): what the 站长 did, to which.
  if (entry.type === "judge_square") {
    const { name = "", action = "feature", reason, n } = entry.judge ?? {};
    const what = ADMIN_JUDGE_MOVES[action];
    if (action === "feature")
      return sentence(
        `判定器「${name}」${what}，${n ? `第 ${n} 版` : "自动用最新版"}`,
      );
    // Until 2026-12-30 each 版 was moved on to by hand.
    if (action === "version")
      return sentence(`判定器「${name}」的精选换成第 ${n ?? ""} 版`);
    if (action === "pin")
      return sentence(`判定器「${name}」的精选固定在第 ${n ?? ""} 版`);
    if (action === "follow")
      return sentence(`判定器「${name}」的精选改成自动用最新版`);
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
  // 停用后端 (docs/judge-hooks-design.md §3).
  if (entry.type === "backend_stop") {
    const { origin = "", action = "stop", reason = null } = entry.backend ?? {};
    return sentence(`${ADMIN_BACKEND_MOVES[action]}：${origin}`, reason);
  }
  if (entry.type === "roadmap") {
    const { title = "", action = "edit", reason } = entry.roadmap ?? {};
    return action === "merge"
      ? sentence(`「${title}」标为「${reason ?? ""}」的重复`)
      : sentence(`${ADMIN_ROADMAP_MOVES[action]}「${title}」`, reason);
  }
  // Its first save has nothing before it to have moved from.
  if (entry.type === "platform_app" && entry.previousVersion === 0)
    return sentence(
      `新建平台应用「${entry.after.label ?? ""}」`,
      `Client ID 是 ${entry.after.clientId ?? ""}`,
    );
  const changes = settingChangeLines(entry.type, entry.before, entry.after);
  return {
    changes,
    text: changes.length === 0 ? "保存了一次，没有改动" : null,
    note: null,
  };
}
