import {
  chargedShares,
  DEADLINE_MAX_MS,
  formatCount,
  type LimitedShareQuota,
  nextWeekWithRoom,
  SCHEDULE_MAX_LEAD_MS,
  SHARE_BASE_DAYS,
  SHARE_BASE_MS,
  type SharePackChoice,
  sharePackChoices,
  shareRoom,
  startOfBeijingWeek,
  WEEK_MS,
} from "@hb/contracts";

// 发放份数额度 (docs/send-quota-design.md §5): what a form or a 加注 is short
// of, and how the pages say what is left and when it starts over.

const DAY_MS = 86_400_000;

/** Its name in 网站管理, which is still to call formatCount itself. */
export const shareCount = formatCount;

const pad = (value: number) => String(value).padStart(2, "0");
const clock = (at: Date) => `${pad(at.getHours())}:${pad(at.getMinutes())}`;
const dayOf = (at: Date) => `${at.getMonth() + 1} 月 ${at.getDate()} 日`;

/** Monday 0:00 in Beijing, on this device's clock: 周一, 0:00. */
export function resetTime(at: number) {
  const next = new Date(startOfBeijingWeek(at) + WEEK_MS);
  const day = `周${"日一二三四五六"[next.getDay()]}`;
  return {
    day,
    time: clock(next).replace(/^0/, ""),
    date: dayOf(next),
  };
}

/** 1 月 5 日 18:30, as an 额度包 expires. */
export function expiryLabel(at: string) {
  const time = new Date(at);
  return `${dayOf(time)} ${clock(time)}`;
}

/** How near its end an 额度包 is said outside its window, in days. */
const PACK_ENDING_DAYS = 3;

/**
 * The 份 in 额度包 about to be lost: what ends on the first day any does,
 * within 3 days, and that day (今天 21:24, or 12 月 28 日). `whole`: they
 * are all that is left. Null while none ends so soon.
 */
export function packsEnding(quota: LimitedShareQuota, now = Date.now()) {
  const kept = quota.packs
    .map((pack) => ({ left: pack.left, at: new Date(pack.expiresAt) }))
    .filter((pack) => pack.at.getTime() > now && pack.left > 0)
    .sort((a, b) => a.at.getTime() - b.at.getTime());
  const first = kept[0]?.at;
  if (!first || first.getTime() - now > PACK_ENDING_DAYS * DAY_MS) return null;
  const sameDay = kept.filter(
    (pack) => pack.at.toDateString() === first.toDateString(),
  );
  return {
    shares: sameDay.reduce((sum, pack) => sum + pack.left, 0),
    whole: sameDay.length === kept.length,
    when:
      first.toDateString() === new Date(now).toDateString()
        ? `今天 ${clock(first)} `
        : dayOf(first),
  };
}

/** What is about to take 份: a form's, or a 加注's. */
export type SharesAsked = {
  shares: number;
  /** 份, or a 限时开奖's 个名额. */
  unit: "份" | "个名额";
  /** How long it stays open, opened then; a 加注's 份 count once (§7). */
  openMs?: (at: number) => number;
};

/** What it counts for, opened then; NaN when it cannot open then. */
function countsFor({ shares, openMs }: SharesAsked, at: number) {
  if (!openMs) return shares;
  const ms = openMs(at);
  return ms > 0 && ms <= DEADLINE_MAX_MS
    ? chargedShares(shares, ms)
    : Number.NaN;
}

/** More 份 than are left when it opens. */
export type ShortOfShares = {
  quota: LimitedShareQuota;
  asked: SharesAsked;
  opensAt: number;
  needed: number;
  missing: number;
};

/** Null while there is enough, or nothing to count yet. */
export function shortOfShares(
  quota: LimitedShareQuota | undefined,
  asked: SharesAsked | null,
  opensAt: number,
): ShortOfShares | null {
  if (!quota || !asked || asked.shares < 1) return null;
  const needed = countsFor(asked, opensAt);
  const missing = needed - shareRoom(quota, opensAt).total;
  return missing > 0 ? { quota, asked, opensAt, needed, missing } : null;
}

/** The first later week with room for it; null: none 定时开放 reaches. */
export function laterWeek({ quota, asked, opensAt }: ShortOfShares) {
  return nextWeekWithRoom(
    quota,
    (at) => countsFor(asked, at),
    opensAt,
    Date.now() + SCHEDULE_MAX_LEAD_MS,
  );
}

/** 下周一再开放, or its date: another weekday west of Beijing, or later. */
export function laterTitle(weekAt: number, now = Date.now()) {
  const { day, date } = resetTime(weekAt - 1);
  return weekAt === startOfBeijingWeek(now) + WEEK_MS && day === "周一"
    ? "下周一再开放"
    : `${date}再开放`;
}

/** The 额度包 that make up for it: none, once they expire before it opens. */
export function packsFor(
  { quota, missing, opensAt }: ShortOfShares,
  now = Date.now(),
): SharePackChoice[] {
  const { offers, availableMinor } = quota;
  return offers &&
    availableMinor !== null &&
    now + offers.days * DAY_MS > opensAt
    ? sharePackChoices(offers, missing)
    : [];
}

/** With no later week and no 额度包 to offer: what would make it fit. */
export function fitHint(short: ShortOfShares, raising: boolean) {
  const { quota, asked, opensAt, needed } = short;
  const less = asked.unit === "份" ? "把份数改小" : "把名额改少";
  // Its 份 count for more over a long time: shorter helps as well.
  const smaller =
    needed > asked.shares ? `${less}，或者把截止时间改短，` : less;
  if (shareRoom(quota, opensAt).total > 0)
    return `${smaller}就能${raising ? "加" : "发"}。`;
  const { day, time } = resetTime(opensAt);
  if (raising) return `本周的份数用完了，${day} ${time} 重置以后再加。`;
  // A set 截止时间 before then: no later week can take it, however few.
  return Number.isNaN(countsFor(asked, startOfBeijingWeek(opensAt) + WEEK_MS))
    ? `这一周的份数用完了。把截止时间改到${day}以后，就能定到下一周再开放。`
    : `这一周的份数用完了。${smaller}就能定到下一周再开放。`;
}

const countedAs = ({ shares, unit }: SharesAsked, needed: number) =>
  `${formatCount(shares)} ${unit}按 ${formatCount(needed)} 份算`;

/** Under the deadline: 超过 3 天，100 份按 1,000 份算。 */
export function longDeadlineHint(asked: SharesAsked, opensAt: number) {
  const ms = asked.openMs?.(opensAt) ?? 0;
  return ms > SHARE_BASE_MS && ms <= DEADLINE_MAX_MS
    ? `超过 ${SHARE_BASE_DAYS} 天，${countedAs(asked, chargedShares(asked.shares, ms))}。`
    : undefined;
}

/** 本周还能发 400 份，周一重置; a later week by its Monday. */
export function roomLine(
  quota: LimitedShareQuota,
  opensAt: number,
  now = Date.now(),
) {
  const { weekAt, total } = shareRoom(quota, opensAt);
  return weekAt === startOfBeijingWeek(now)
    ? `本周还能发 ${formatCount(total)} 份，${resetTime(now).day}重置`
    : `${dayOf(new Date(weekAt))}那周还能发 ${formatCount(total)} 份`;
}

export function shortLine(short: ShortOfShares, now = Date.now()) {
  const line = roomLine(short.quota, short.opensAt, now);
  return short.needed > short.asked.shares
    ? `${countedAs(short.asked, short.needed)}，${line}`
    : line;
}
