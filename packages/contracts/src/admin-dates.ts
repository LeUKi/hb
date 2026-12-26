// 网站管理's days (redesign/07 §10): the addresses write one as
// "2026-12-01", and it is Beijing's, as 概览's columns and every daily limit
// count them — a column pressed there opens a list of as many.
import { z } from "zod";

const BEIJING_OFFSET_MS = 8 * 3_600_000;
const DAY_MS = 86_400_000;

/** The day's first moment ("2026-12-01"); null when there is no such day. */
export function adminDayStart(day: string | undefined): number | null {
  if (!day || !/^\d{4}-\d{2}-\d{2}$/u.test(day)) return null;
  const at = Date.parse(`${day}T00:00:00Z`);
  // 2026-02-30 reads as 2 March in some engines: not the day asked for.
  return Number.isNaN(at) || new Date(at).toISOString().slice(0, 10) !== day
    ? null
    : at - BEIJING_OFFSET_MS;
}

/** The day a moment falls on, `back` days earlier. */
export function adminDayOf(at: number, back = 0) {
  return new Date(at + BEIJING_OFFSET_MS - back * DAY_MS)
    .toISOString()
    .slice(0, 10);
}

/**
 * From a list's from and to (both included) to moments: `from` at or after,
 * `before` earlier than; null for an end left open.
 */
export function adminDayRange(from?: string, to?: string) {
  const last = adminDayStart(to);
  return {
    from: adminDayStart(from),
    before: last === null ? null : last + DAY_MS,
  };
}

export const adminDaySchema = z
  .string()
  .refine((day) => adminDayStart(day) !== null, "日期筛选无效");
