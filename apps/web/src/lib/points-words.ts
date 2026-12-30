// 三方积分 (docs/third-party-points-design.md §5 §9): words with no request
// behind them, kept apart from lib/points.ts so the 社区's mini app (which
// builds its own stand-in for that file) has them too.

import type { PaymentView } from "@hb/contracts";

/** Why a payout of a 三方积分 did not go, in the claimant's words (§5 §9). */
export function pointsFailureWords(
  reason: string | null,
  system: { name: string; host: string; notAllowed?: string },
) {
  switch (reason) {
    case "insufficient":
      return `红包作者在 ${system.host} 的余额不足，红包已结束，本次奖励发放已终止。`;
    case "key_invalid":
    case "key_removed":
      return `红包作者在 ${system.host} 的密钥已失效，红包已结束，本次奖励发放已终止。`;
    case "stopped":
      return "这个红包因无法继续发放已结束，本次奖励发放已终止。";
    case "retired":
      return `「${system.name}」已下架，本次奖励发放已终止。`;
    case "not_allowed":
      return system.notAllowed || `${system.host} 拒绝向你发放本次奖励。`;
    case "bad_request":
    case "conflict":
      return `${system.host} 拒绝了本次发放，站长将进行核对。`;
    case "network":
      return `持续无法连接 ${system.host}，本次奖励发放已终止。`;
    case "recipient":
      return `${system.host} 未找到你的账户，本次奖励发放已终止。`;
    case "admin":
      return "站长核对后确认本次奖励未发放，发放已终止。";
    case "unknown":
      return `尚未确认 ${system.host} 是否已收到本次发放，站长将进行核对。`;
    default:
      return null;
  }
}

/**
 * Why a payout of the sender's own 三方积分红包 is not out, as their 名单
 * says it (docs/redesign/05-hongbao.md §7): the claimant is 对方, and what is
 * short or no longer works is theirs. null: nothing is wrong with it.
 */
export function pointsSenderWords(
  payment: Pick<PaymentView, "status" | "reason" | "resendUntil">,
  system: { name: string; host: string },
) {
  if (payment.status === "reconciling")
    return `${system.host} 刚才没有回复，稍后会查这一笔有没有发出。`;
  if (payment.status !== "attention" && payment.status !== "failed")
    return null;
  switch (payment.reason) {
    case "recipient":
      return payment.resendUntil
        ? `对方在 ${system.host} 还没有账户，注册后可以重新发送一次；逾期没有重新发送，这份奖励将终止发放。`
        : `对方在 ${system.host} 没有账户，这份奖励没有发出，已终止发放。`;
    case "insufficient":
      return `你在 ${system.host} 的余额不足，这份奖励没有发出。`;
    case "key_invalid":
    case "key_removed":
      return `你在 ${system.host} 的密钥已失效，这份奖励没有发出。`;
    case "stopped":
      return "红包提前结束时，这份奖励还没有发出，已终止发放。";
    case "retired":
      return `「${system.name}」已下架，这份奖励没有发出。`;
    case "not_allowed":
    case "bad_request":
    case "conflict":
      return `${system.host} 拒绝了这笔发放，这份奖励没有发出。`;
    case "network":
      return `持续无法连接 ${system.host}，这份奖励没有发出。`;
    case "admin":
      return "站长核对后确认这份奖励没有发出，已终止发放。";
    case "unknown":
      return `尚未确认 ${system.host} 是否已收到这笔发放，站长将进行核对，不会重复发放。`;
    default:
      return null;
  }
}

/** 操作记录 (§17): what happened, in the 站长's words. */
export const POINTS_EVENT_WORDS: Record<string, string> = {
  submit: "提交审核",
  approve: "审核通过，上线",
  return: "审核退回",
  pause: "暂停",
  resume: "恢复",
  retire: "下架",
  endpoint: "改了接口地址或最小单位",
  rate: "改了每秒最多调用",
  profile: "改了名称",
  breaker: "接口连续没有回复，发放暂停",
  breaker_end: "接口又有回复了，恢复发放",
  test_passed: "接口测试通过",
  test_failed: "接口测试没通过",
  payout_requery: "让一笔结果不明的发放再查一次",
  payout_failed: "把一笔结果不明的发放标为发放失败",
};

/** One event in a line: what, and its note. */
export function pointsEventLine(action: string, note: string | null) {
  // A setting's note names it already: "每秒最多调用 10 → 5".
  if (
    note &&
    (action === "endpoint" || action === "rate" || action === "profile")
  )
    return `改了${note}`;
  // This one is a sentence short of its subject: "连续 5 次没有回复，…".
  if (note && action === "breaker") return `接口${note}`;
  const what = POINTS_EVENT_WORDS[action] ?? action;
  return note ? `${what}：${note}` : what;
}
