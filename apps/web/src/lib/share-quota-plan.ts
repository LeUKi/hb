import {
  chargedShares,
  DEADLINE_MAX_MS,
  type LimitedShareQuota,
  nextWeekWithRoom,
  SCHEDULE_MAX_LEAD_MS,
  SHARE_BASE_DAYS,
  SHARE_BASE_MS,
  shareRoom,
  startOfBeijingWeek,
  WEEK_MS,
} from "@hb/contracts";

// 发放份数额度 (docs/send-quota-design.md §5): what a form or a 加注 is short
// of, and how the pages say what is left and when it starts over.

export const shareCount = (value: number) => value.toLocaleString("en-US");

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

const countedAs = ({ shares, unit }: SharesAsked, needed: number) =>
  `${shareCount(shares)} ${unit}按 ${shareCount(needed)} 份算`;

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
    ? `本周还能发 ${shareCount(total)} 份，${resetTime(now).day}重置`
    : `${dayOf(new Date(weekAt))}那周还能发 ${shareCount(total)} 份`;
}

export function shortLine(short: ShortOfShares, now = Date.now()) {
  const line = roomLine(short.quota, short.opensAt, now);
  return short.needed > short.asked.shares
    ? `${countedAs(short.asked, short.needed)}，${line}`
    : line;
}
