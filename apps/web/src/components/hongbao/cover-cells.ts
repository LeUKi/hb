import { amountToMinor, formatCount } from "@hb/contracts";
import type { HongbaoActivity } from "../../lib/hongbao";
import { endLabels, fuzzyLabels, type PublicView } from "../../lib/hongbao";
import { clockLabel } from "../../lib/roster-time";
import { amountText, fullAmountText, shownAmount } from "../../lib/units";

/**
 * One cell of 公开数据: a label, a value and one line under it — a note, a
 * bar (share taken, or sign-ups toward the limit), the four fuzzy steps, or
 * (代码判定) how many times its code has judged. The page draws these; the
 * forum image keeps to one line of its own.
 */
export type CoverCell = {
  label: string;
  value: string;
  /**
   * An amount's unit, set smaller after the figure; with it, the figure in
   * full for the hint and screen readers when it was shortened.
   */
  unit?: string;
  full?: string;
  note?: string;
  /** The note in full, where only wide windows have room for it. */
  noteWide?: string;
  bar?: { share: number; label: string };
  steps?: number;
  /** 代码判定: 已判定 N 次, rolling as it moves (05 §4). */
  judged?: number;
  /** A countdown to this moment, ticking on the page. */
  until?: number;
};

/**
 * "平均 3.00 LDC" a share (约 when it does not divide): short enough for the
 * narrowest cell, next to 已领 … 份.
 */
function averageNote(activity: HongbaoActivity) {
  if (!activity.shares || !activity.totalAmount) return undefined;
  const total = amountToMinor(activity.totalAmount);
  const exact = total % activity.shares === 0;
  const each = Math.round(total / activity.shares);
  return `平均${exact ? "" : "约"} ${amountText(each, activity.unit)}`;
}

/** A cell's amount in the 红包's unit: the figure, its unit, and in full. */
function amountCell(activity: HongbaoActivity, value: string) {
  const shown = shownAmount(value, activity.unit);
  return {
    value: shown.text,
    unit: activity.unit.unit,
    ...(shown.short ? { full: fullAmountText(value, activity.unit) } : {}),
  };
}

/**
 * The pool and the line under it. The 玩法 itself is the cover's label
 * (cover-head), so the line says something the label does not.
 */
function poolCell(activity: HongbaoActivity, view: PublicView): CoverCell {
  const fuzzy = view.quantity.kind === "fuzzy";
  // 代码判定: the pool and 每份至少 (05 §4); each share is the code's to say.
  // On protocol 5 there are no shares (multi-prize §4.1).
  if (activity.mode === "code")
    return {
      label: "奖池",
      ...amountCell(activity, activity.totalAmount),
      note:
        activity.minEach && view.quantity.kind !== "pool"
          ? `每份至少 ${amountText(activity.minEach, activity.unit)}`
          : undefined,
    };
  if (activity.mode === "fixed")
    return fuzzy
      ? { label: "每份", ...amountCell(activity, activity.unitAmount ?? "") }
      : {
          label: "总额",
          ...amountCell(activity, activity.totalAmount),
          note: `每份 ${amountText(activity.unitAmount ?? "", activity.unit)}`,
        };
  const note =
    activity.mode === "custom" && activity.custom
      ? activity.custom.allocation === "random"
        ? "随机发放"
        : "按顺序发放"
      : activity.mode === "timed_draw"
        ? fuzzy
          ? undefined
          : `抽 ${formatCount(activity.shares)} 人`
        : fuzzy
          ? undefined
          : averageNote(activity);
  return { label: "奖池", ...amountCell(activity, activity.totalAmount), note };
}

const fuzzySteps = { plenty: 4, limited: 2, low: 1, empty: 0 } as const;

function quantityCell(
  activity: HongbaoActivity,
  view: PublicView,
  judged?: number,
): CoverCell {
  const { draw, quantity } = view;
  if (draw) {
    if (draw.registered === null)
      return { label: "名额", value: "不公开", note: "限时开奖" };
    if (draw.state === "completed" && draw.winners !== null)
      return {
        label: "中奖",
        value: `${formatCount(draw.winners)} 人`,
        note: `${formatCount(draw.registered)} 人报名`,
      };
    return draw.limit
      ? {
          label: "报名",
          value: `${formatCount(draw.registered)} / ${formatCount(draw.limit)} 人`,
          bar: { share: draw.registered / draw.limit, label: "报名进度" },
        }
      : {
          label: "报名",
          value: `${formatCount(draw.registered)} 人`,
          note: "不限人数",
        };
  }
  // 代码判定, protocol 5: the pool less what was paid and everyone's
  // pending (multi-prize §4.1), and how often its code judged.
  if (quantity.kind === "pool")
    return {
      label: quantity.share ? `奖池还剩 ${quantity.share}` : "奖池还剩",
      ...amountCell(activity, quantity.left),
      ...(judged !== undefined ? { judged } : {}),
    };
  // 代码判定: how often its code judged says more than a bar (05 §4).
  if (quantity.kind === "fuzzy")
    return {
      label: "余量",
      value: fuzzyLabels[quantity.level],
      ...(judged !== undefined
        ? { judged }
        : { steps: fuzzySteps[quantity.level] }),
    };
  return {
    label: "已领",
    value: `${formatCount(quantity.taken)} / ${formatCount(quantity.total)} 份`,
    ...(judged !== undefined
      ? { judged }
      : { bar: { share: quantity.taken / quantity.total, label: "已领份数" } }),
  };
}

/**
 * "截止 18:47", "开奖 明天 20:00", "截止 10月17日 02:02". A date further
 * than a day away has its clock, and the year when not this one, in wide
 * windows only: a phone's third of the cover fits "截止 10月17日", and the
 * countdown above has the rest.
 */
function momentNote(word: string, at: number) {
  const label = clockLabel(at);
  const day = label.match(/^(?:\d+年)?(\d+月\d+日) \d\d:\d\d$/)?.[1];
  return day
    ? { note: `${word} ${day}`, noteWide: `${word} ${label}` }
    : { note: `${word} ${label}` };
}

function timeCell(view: PublicView): CoverCell {
  const draw = Boolean(view.draw);
  if (view.endReason)
    return {
      label: "状态",
      value: endLabels[view.endReason],
      ...(view.endReason === "expired"
        ? momentNote("截止", view.deadlineAt)
        : view.endReason === "settling"
          ? { note: view.draw?.full ? "报名已满" : "报名已截止" }
          : {}),
    };
  return {
    label: draw ? "距开奖" : "剩余",
    value: "",
    until: view.deadlineAt,
    ...momentNote(draw ? "开奖" : "截止", view.deadlineAt),
  };
}

const unitWords = {
  seconds: "秒",
  minutes: "分钟",
  hours: "小时",
  days: "天",
} as const;

/** A 草稿 has no deadline yet: what was set, counted from opening. */
function draftTimeCell(activity: HongbaoActivity): CoverCell {
  const label = activity.mode === "timed_draw" ? "开奖" : "截止";
  const timing = activity.draftTiming;
  if (timing?.kind === "at")
    return {
      label,
      value: clockLabel(new Date(timing.at).getTime()),
      note: "草稿",
    };
  return {
    label,
    value: timing
      ? `开放后 ${timing.value} ${unitWords[timing.unit]}`
      : "开放后计时",
    note: "从开放时算起",
  };
}

/**
 * 金额 · 数量 · 时间, with fuzzy quantity hidden the way production does.
 * `judged`: a 代码判定红包's count, the latest the page has.
 */
export function coverCells(
  activity: HongbaoActivity,
  view: PublicView,
  judged?: number,
): [CoverCell, CoverCell, CoverCell] {
  return [
    poolCell(activity, view),
    quantityCell(
      activity,
      view,
      activity.judge ? (judged ?? activity.judge.judged) : undefined,
    ),
    activity.draft ? draftTimeCell(activity) : timeCell(view),
  ];
}
