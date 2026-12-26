import {
  type ActivityFunding,
  ADMIN_DIAGNOSTIC_THRESHOLDS,
  type AdminActivityAnomaly,
  type AdminActivityDetail,
  type AdminActivityList,
  type AdminActivityListItem,
  type AdminActivityPlay,
  type AdminActivitySort,
  type AdminLifecycle,
  adminActivityFrom,
  adminDayOf,
  adminDayStart,
  formatCount,
} from "@hb/contracts";
import { keepPreviousData, useInfiniteQuery } from "@tanstack/react-query";
import type { AdminSearch } from "../router";
import { adminKey, readAdmin, useAdminIdentity } from "./admin";
import { type SentRecord, sentRecordOf } from "./records";
import { amountText, minorOf } from "./units";

// 网站管理 · 红包 (redesign/07 §10): its filters as the address writes them,
// its list, and what a row and a detail say of one.

/** A 红包 as the server's row and as its sender's own lists draw it. */
export type AdminActivityRow = AdminActivityListItem & { record: SentRecord };

export const adminActivityRow = <T extends AdminActivityListItem>(item: T) => ({
  ...item,
  record: sentRecordOf(item.summary, item.author),
});

export const playLabels: Record<AdminActivityPlay, string> = {
  fixed: "固定均分",
  random: "拼手气",
  custom: "自定义金额",
  timed_draw: "限时开奖",
  code: "代码判定",
};
export const fundingLabels: Record<ActivityFunding, string> = {
  merchant: "LDC 商户",
  balance: "🐟额",
  points: "三方积分",
};
export const sortLabels: Record<AdminActivitySort, string> = {
  new: "最新",
  amount: "金额最大",
  claimed: "领的人最多",
};
export const statusLabels: Record<AdminLifecycle, string> = {
  draft: "草稿",
  active: "进行中",
  ended: "已结束",
  archived: "已归档",
};
export const anomalyLabels: Record<AdminActivityAnomaly, string> = {
  draw: "开奖卡住",
  failed: "有发放异常",
};

export type AdminActivityFilters = {
  sort: AdminActivitySort;
  status: AdminLifecycle | null;
  play: AdminActivityPlay | null;
  funding: ActivityFunding | null;
  anomaly: AdminActivityAnomaly | null;
  /** Days as chosen; an order over many starts from its own (`since`). */
  from: string | null;
  to: string | null;
};

export const noFilters: AdminActivityFilters = {
  sort: "new",
  status: null,
  play: null,
  funding: null,
  anomaly: null,
  from: null,
  to: null,
};

const oneOf = <T extends string>(labels: Record<T, string>, value?: string) =>
  value !== undefined && Object.hasOwn(labels, value) ? (value as T) : null;
const dayOf = (value?: string) =>
  value !== undefined && adminDayStart(value) !== null ? value : null;

/** What the address asks for; a value it does not know is left out. */
export function filtersOf(search: AdminSearch): AdminActivityFilters {
  return {
    sort: oneOf(sortLabels, search.sort) ?? "new",
    // Other pages' links say either.
    status: oneOf(statusLabels, search.status ?? search.state),
    play: oneOf(playLabels, search.play),
    funding: oneOf(fundingLabels, search.funding),
    anomaly: oneOf(anomalyLabels, search.anomaly),
    from: dayOf(search.from),
    to: dayOf(search.to),
  };
}

/** As the address writes them: the defaults are left out. */
export function searchOf(filters: AdminActivityFilters): Partial<AdminSearch> {
  return {
    sort: filters.sort === "new" ? undefined : filters.sort,
    status: filters.status ?? undefined,
    state: undefined,
    play: filters.play ?? undefined,
    funding: filters.funding ?? undefined,
    anomaly: filters.anomaly ?? undefined,
    from: filters.from ?? undefined,
    to: filters.to ?? undefined,
  };
}

/** The first day the list starts from: the largest never compares them all. */
export const sinceOf = ({ sort, from, to }: AdminActivityFilters) =>
  adminActivityFrom(sort, from ?? undefined, to ?? undefined) ?? null;

/** How many filters are not the default; two ends of the days are one. */
export const changedCount = (filters: AdminActivityFilters) =>
  [
    filters.sort !== "new",
    filters.status,
    filters.play,
    filters.funding,
    filters.anomaly,
    filters.from ?? filters.to,
  ].filter(Boolean).length;

/** The days a list is most often narrowed to, the last of them today. */
export const dayPresets = [
  { value: "0", label: "今天", back: 0 },
  { value: "6", label: "近 7 天", back: 6 },
  { value: "29", label: "近 30 天", back: 29 },
] as const;

/** Which of them these days are; null for others. */
export const presetOf = (from: string | null, to: string | null) =>
  (from !== null && (to === null || to === adminDayOf(Date.now()))
    ? dayPresets.find(({ back }) => adminDayOf(Date.now(), back) === from)
    : undefined) ?? null;

/** "12月1日", with its year when that is not this one. */
function dayText(day: string) {
  const [year, month, date] = day.split("-").map(Number);
  const now = adminDayOf(Date.now()).slice(0, 4);
  return `${String(year) === now ? "" : `${year}年`}${month}月${date}日`;
}

/**
 * The days chosen, in words; "" for any. With only the last one chosen, an
 * order over many still has its own first day (sinceOf), and says it.
 */
export function daysText(filters: AdminActivityFilters) {
  const { to } = filters;
  if (filters.from === null && to === null) return "";
  const from = sinceOf(filters);
  const preset = presetOf(from, to);
  if (preset) return `${preset.label}创建`;
  if (from === null) return `${dayText(to ?? "")}以前创建`;
  if (to === null) return `${dayText(from)}起创建`;
  return from === to
    ? `${dayText(from)}创建`
    : `${dayText(from)}到${dayText(to)}创建`;
}

/** 红包, 20 at a time; a new filter keeps the rows until its own are in. */
export function useAdminActivities(
  filters: AdminActivityFilters,
  { q, authorId }: { q: string; authorId: string | null },
) {
  const identity = useAdminIdentity();
  const params = {
    q: q || undefined,
    authorId: authorId ?? undefined,
    status: filters.status ?? undefined,
    play: filters.play ?? undefined,
    funding: filters.funding ?? undefined,
    anomaly: filters.anomaly ?? undefined,
    sort: filters.sort === "new" ? undefined : filters.sort,
    from: sinceOf(filters) ?? undefined,
    to: filters.to ?? undefined,
  };
  return useInfiniteQuery({
    // Under the page's key: 停用 reads the lists again (lib/admin.ts).
    queryKey: adminKey(identity, "activities", params),
    initialPageParam: null as string | null,
    queryFn: ({ pageParam, signal }) =>
      readAdmin<AdminActivityList>(
        "activities",
        { ...params, cursor: pageParam ?? undefined },
        signal,
      ),
    getNextPageParam: (last) => last.nextCursor,
    placeholderData: keepPreviousData,
    retry: false,
  });
}

/**
 * How far it has gone: the part of its bar (null: nothing to measure
 * against) and the words beside it. Shares claimed; people signed up for a
 * draw, of its 报名上限; or (protocol 5, no shares) what the pool has paid.
 */
export function takenOf(row: AdminActivityRow): {
  part: number | null;
  text: string;
  /** What the pool still holds. */
  left?: string;
} {
  const { activity, view } = row.record;
  const { quantity } = view;
  if (activity.mode === "timed_draw") {
    const limit = view.draw?.limit ?? null;
    if (activity.draft)
      return { part: null, text: `抽 ${formatCount(activity.shares)} 人` };
    return limit
      ? {
          part: row.registeredCount / limit,
          text: `报名 ${formatCount(row.registeredCount)} / ${formatCount(limit)} 人`,
        }
      : { part: null, text: `报名 ${formatCount(row.registeredCount)} 人` };
  }
  if (quantity.kind === "pool") {
    if (activity.draft) return { part: null, text: "" };
    const whole = minorOf(activity.totalAmount) ?? 0;
    const left = minorOf(quantity.left) ?? 0;
    return {
      part: whole > 0 ? (whole - left) / whole : null,
      text: `${formatCount(row.claimedCount)} 人领到`,
      left: amountText(quantity.left, activity.unit),
    };
  }
  return activity.draft
    ? { part: null, text: `${formatCount(row.totalCount)} 份` }
    : {
        part: row.totalCount > 0 ? row.claimedCount / row.totalCount : null,
        text: `${formatCount(row.claimedCount)} / ${formatCount(row.totalCount)} 份`,
      };
}

/**
 * When a draw is due: its 开奖时间, or sooner, as it closed (报名满了, or
 * its sender drew early).
 */
export function drawDue({ summary, createdAt }: AdminActivityListItem) {
  const due = summary.draw?.closedAt ?? summary.deadlineAt;
  return due ? Date.parse(due) : createdAt;
}

/**
 * Since when a draw has been due and still has no result, by the rule 概览
 * and the tab's number count it (ten minutes past it); null otherwise.
 */
export function drawStuckSince(detail: AdminActivityDetail, now = Date.now()) {
  if (
    detail.openedAt === null ||
    (detail.drawState !== "waiting" && detail.drawState !== "settling")
  )
    return null;
  const due = drawDue(detail);
  return now - due > ADMIN_DIAGNOSTIC_THRESHOLDS.drawWaitMs ? due : null;
}

/** A 三方积分红包 ends by itself when its sender's key stops working. */
const pointsStops: Record<string, string> = {
  insufficient: "作者的积分余额不足",
  key_invalid: "作者的积分密钥失效了",
  key_removed: "作者删除了积分的密钥",
  retired: "这种积分下架了",
};

/** Whether it is over, its result perhaps still to come (开奖中). */
export const isOver = (row: AdminActivityListItem) =>
  row.endedAt !== null ||
  row.lifecycle === "ended" ||
  row.lifecycle === "archived";

/** Why it ended, in words; null while it runs (or was never opened). */
export function endWords(detail: AdminActivityDetail): string | null {
  const draw = detail.summary.draw !== undefined;
  switch (detail.endReason) {
    case "exhausted":
      return draw
        ? "报名满了"
        : detail.participationMode === "code"
          ? "奖池发完了"
          : "领完了";
    case "expired":
      return draw ? "到了开奖时间" : "到了截止时间";
    case "manual":
      return draw ? "作者提前开奖" : "作者自己结束";
    case "stopped":
      return "站长停用";
    case "judge":
      return "判定器结束";
    case "funds":
      return "作者的商户余额不足，三天没有补上";
    case "points":
      return pointsStops[detail.summary.points?.stop ?? ""] ?? "积分发不出去";
    default:
      // Over, but the sweep has not written it down yet.
      if (detail.lifecycle === "active" || detail.lifecycle === "draft")
        return null;
      if (draw) return "到了开奖时间";
      return detail.participationMode !== "code" &&
        detail.claimedCount >= detail.totalCount
        ? "领完了"
        : "到了截止时间";
  }
}
