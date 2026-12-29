import type { ActivityPoints } from "@hb/contracts";
import { formatCount } from "@hb/contracts";
import type { SentRecord } from "./record-shapes";
import { clockLabel, fullTime, openingLabel } from "./roster-time";
import { amountText, shownAmount } from "./units";

// What a row of 我发的 says of a 红包 this account sent (redesign 07 §3): its
// status and end are lib/hongbao.ts's; these are the lines beside them.

/** Over for good: 开奖中 is still running, its result to come. */
export const sentOver = ({ activity, view }: SentRecord) =>
  !activity.draft && Boolean(view.endReason) && view.endReason !== "settling";

/** Running, and nobody can claim (or sign up) now. */
export const sentPaused = ({ activity, view, claimsPaused }: SentRecord) =>
  !activity.draft &&
  !view.endReason &&
  Boolean(activity.fundsPaused || claimsPaused);

/**
 * Its rule and its pool, where it is paid from first when that is not the
 * sender's merchant: "🐟额 · 固定均分 · 5.00 LDC / 份 · 含加注 30.00（3 人）".
 * A running 代码判定's pool says who got something too: what is left is the
 * number beside it.
 */
export function sentLine(record: SentRecord) {
  const { activity, view, claimants, raise } = record;
  return [
    activity.fish ? "🐟额" : activity.points?.name,
    activity.rewardSummary,
    // Its sender's own list always has the amount (raise-design §3.6).
    raise &&
      `含加注${raise.amount === undefined ? "" : ` ${shownAmount(raise.amount).text}`}（${formatCount(raise.people)} 人）`,
    !activity.draft &&
      view.quantity.kind === "pool" &&
      claimants !== undefined &&
      !sentOver(record) &&
      `已领 ${formatCount(claimants)} 人`,
  ]
    .filter(Boolean)
    .join(" · ");
}

/**
 * How far along it is: one number, and while it runs what a bar shows of it
 * (`part`). Over, a pool's rest went back to its sender: only who got
 * something is left to say. A draft has none.
 */
export function sentQuantity(
  record: SentRecord,
): { text: string; part?: number } | null {
  const { activity, view, claimants } = record;
  if (activity.draft) return null;
  const { draw, quantity } = view;
  const along = (text: string, part: number) =>
    sentOver(record) || !Number.isFinite(part) ? { text } : { text, part };
  if (draw?.state === "completed")
    return { text: `${formatCount(draw.winners ?? 0)} 人中奖` };
  if (draw)
    return draw.limit
      ? along(
          `${formatCount(draw.registered ?? 0)} / ${formatCount(draw.limit)} 人报名`,
          (draw.registered ?? 0) / draw.limit,
        )
      : { text: `${formatCount(draw.registered ?? 0)} 人报名` };
  if (quantity.kind === "pool")
    return sentOver(record)
      ? { text: `已领 ${formatCount(claimants ?? 0)} 人` }
      : along(
          `还剩 ${amountText(quantity.left, activity.unit)}`,
          Number(quantity.left) / Number(activity.totalAmount),
        );
  if (quantity.kind === "exact")
    return along(
      `已领 ${formatCount(quantity.taken)} / ${formatCount(quantity.total)} 份`,
      quantity.taken / quantity.total,
    );
  return null;
}

export type SentNote = {
  /** Before the rest, in amber: something waits for the sender. */
  lead?: string;
  text: string;
  tone: "quiet" | "warning" | "danger";
  /** The full time, on hover. */
  title?: string;
};

/** Why a 三方积分 one ended by itself, as its own page has it. */
function pointsStopWords({ stop, host, name }: ActivityPoints) {
  if (stop === "insufficient") return `你在 ${host} 的余额不足`;
  if (stop === "key_invalid") return `你在 ${host} 的密钥已失效`;
  if (stop === "key_removed") return "你删除了这个积分的密钥";
  return `${name}已下架`;
}

/**
 * The last line: when it opened and ends, or what matters more than that —
 * why a timing did not open it, why nobody can claim now, why the system
 * ended it (first, so a narrow row cuts nothing of it) — and the payments
 * that are held up.
 */
export function sentNote(record: SentRecord, now = Date.now()): SentNote {
  const { activity, view, scheduleFailure, claimsPaused, openPayments } =
    record;
  if (activity.draft) {
    if (activity.scheduledOpenAt !== undefined)
      return {
        text: `${openingLabel(activity.scheduledOpenAt, now)} 开放`,
        tone: "quiet",
        title: fullTime(activity.scheduledOpenAt),
      };
    return scheduleFailure
      ? { text: scheduleFailure.reason, tone: "danger" }
      : { text: "还没开放，拿到链接的人能看到", tone: "quiet" };
  }
  if (sentPaused(record)) {
    if (activity.fundsPaused)
      return {
        text:
          activity.fundsPaused.stopAt === null
            ? "商户余额不足，补足后会自动恢复"
            : `商户余额不足，${openingLabel(activity.fundsPaused.stopAt, now)} 前补足会自动恢复`,
        tone: "warning",
      };
    return {
      text:
        claimsPaused === "judge"
          ? record.claimsPausedByWake
            ? "判定器定时更新红包时出错，已暂停领取"
            : "判定器连续出错，已暂停领取"
          : `${activity.points?.name ?? "这个积分"}暂时无法发放，恢复后可以继续领取`,
      tone: "warning",
    };
  }
  const opened = `${clockLabel(view.openedAt, now)} 开放`;
  const systemEnd = activity.fundsStopped
    ? "商户余额不足，红包已结束"
    : activity.points?.stop
      ? `${pointsStopWords(activity.points)}，红包已提前结束`
      : null;
  return {
    ...(openPayments
      ? { lead: `${formatCount(openPayments)} 笔付款卡住了` }
      : {}),
    text: view.endReason
      ? [systemEnd, opened].filter(Boolean).join(" · ")
      : `${opened} · ${activity.mode === "timed_draw" ? "开奖" : "截止"} ${clockLabel(view.deadlineAt, now)}`,
    tone: "quiet",
    title: fullTime(view.openedAt),
  };
}
