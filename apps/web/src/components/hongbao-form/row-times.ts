import { PARAM_LIMITS } from "../../../../../kit/runtime/params.mjs";

// A table's 时间 column laid out as its rows are filled
// (docs/judge-wake-design.md §7): the gap between two rows' times goes on
// below. Counted between the moments themselves, never in what the clock
// shows, so a 夏令时 change on the way does not bend it.

type Row = Record<string, unknown>;

const MINUTE = 60_000;

/** A time the site takes; null for none, or one half typed (the year 0202). */
export const timeOf = (value: unknown) =>
  typeof value === "number" &&
  value >= PARAM_LIMITS.timeFrom &&
  value < PARAM_LIMITS.timeUntil
    ? value
    : null;

/** From the first row's time to the second's; null unless that goes on. */
function firstGap(rows: readonly Row[], key: string) {
  const first = timeOf(rows[0]?.[key]);
  const second = timeOf(rows[1]?.[key]);
  return first !== null && second !== null && second > first
    ? second - first
    : null;
}

/** Whether the first two rows' times say how the rest go. */
export const timesSet = (rows: readonly Row[], key: string) =>
  firstGap(rows, key) !== null;

/**
 * The rows with the times still empty filled in, each the first two's gap
 * after the row above it. One already there is never moved: they go on from
 * it. One past what the site takes stays empty.
 */
export function withTimes<T extends Row>(rows: readonly T[], key: string) {
  const gap = firstGap(rows, key);
  if (gap === null) return [...rows];
  let last = 0;
  return rows.map((row) => {
    const own = row[key] ?? null;
    if (own !== null) {
      last = timeOf(own) ?? last + gap;
      return row;
    }
    last += gap;
    return timeOf(last) === null ? row : { ...row, [key]: last };
  });
}

/**
 * The time of a row added at the end: on from the last two that have one,
 * leaving their places to rows between still empty; null when they do not
 * say.
 */
export function nextTime(rows: readonly Row[], key: string) {
  const filled = rows.flatMap((row, index) => {
    const at = timeOf(row[key]);
    return at === null ? [] : [{ at, index }];
  });
  const [before, last] = filled.slice(-2);
  if (!before || !last || last.at <= before.at) return null;
  const gap = (last.at - before.at) / (last.index - before.index);
  const more = Math.round((gap * (rows.length - last.index)) / MINUTE);
  return timeOf(last.at + more * MINUTE);
}

/**
 * What a time not later than the row above's says under it, in yellow: it
 * stops no one.
 */
export function earlyWords(rows: readonly Row[], index: number, key: string) {
  const above = timeOf(rows[index - 1]?.[key]);
  const at = timeOf(rows[index]?.[key]);
  if (above === null || at === null || at > above) return null;
  return at < above ? "比上一行早" : "和上一行一样";
}
