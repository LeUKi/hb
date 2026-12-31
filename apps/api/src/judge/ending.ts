// The end of a 红包 written with onHongbaoEnd (docs/judge-hooks-design.md §8):
// once its deadline passed or its sender ended it early, the hook runs before
// anyone is settled. Between the two the 红包 is over (nothing is taken any
// more) and waits: nobody is settled, its seed and code stay closed, its
// 密钥 and the 微通知 set aside for it are kept. Here is what waiting means and
// what gives it up; the run itself is hook-run.ts's, in the 红包's line.
import type { ActivityRow } from "../activities/storage";
import type { ApiBindings } from "../env";
import { hooksOf, type JudgeRow } from "./storage";

/**
 * No run of it came off for so long after the first was tried, for no fault
 * of its code: everyone is settled by what they have pending.
 */
export const END_GIVEN_UP_MS = 10 * 60_000;

/**
 * So many runs in a row that never came to an end are enough, the last of
 * them begun past that.
 */
export const END_LOST_RUNS = 3;

/** Its deadline and its sender's own end; whatever else ends one runs nothing. */
const REASONS = { expired: "deadline", manual: "sender" } as const;
export type EndReason = (typeof REASONS)[keyof typeof REASONS];

/**
 * Whether a 红包 (`a`, its activity_code `c`) waits for onHongbaoEnd, from its
 * deadline on, written down as over or not. Paused by its code's failures or
 * stopped by the 站长 it does not: what is pending is settled as it is.
 */
export const endWaitsSql = (a: string, c: string, now: string) =>
  `(${c}.hooks IS NOT NULL AND ${c}.end_ran_at IS NULL AND ${c}.settled_at IS NULL AND ${c}.paused_at IS NULL AND ${c}.stopped_at IS NULL
    AND ${a}.opened_at IS NOT NULL AND (${a}.end_reason IN ('expired','manual') OR (${a}.ended_at IS NULL AND ${a}.deadline <= ${now}))
    AND ${hasEndSql(c)})`;

export const hasEndSql = (c: string) =>
  `EXISTS(SELECT 1 FROM json_each(${c}.hooks, '$.names') WHERE value = 'onHongbaoEnd')`;

/** The same of rows read already: why it ended, or null when it does not wait. */
export function endWaits(
  activity: Pick<
    ActivityRow,
    "openedAt" | "endedAt" | "endReason" | "deadline"
  >,
  row: Pick<
    JudgeRow,
    "hooks" | "endRanAt" | "settledAt" | "pausedAt" | "stoppedAt"
  >,
): EndReason | null {
  if (
    activity.openedAt === null ||
    row.endRanAt !== null ||
    row.settledAt !== null ||
    row.pausedAt !== null ||
    row.stoppedAt !== null ||
    !hooksOf(row)?.names.includes("onHongbaoEnd")
  )
    return null;
  if (activity.endedAt === null)
    return (activity.deadline ?? Number.POSITIVE_INFINITY) <= Date.now()
      ? "deadline"
      : null;
  return activity.endReason === "expired" || activity.endReason === "manual"
    ? REASONS[activity.endReason]
    : null;
}

/** Whether nobody of it may be settled yet, as it is right now. */
export async function waitsForEnd(env: ApiBindings, activityId: string) {
  return (
    (await env.DB.prepare(
      `SELECT 1 FROM activities a JOIN activity_code c ON c.activity_id = a.id
        WHERE a.id = ?1 AND ${endWaitsSql("a", "c", "?2")}`,
    )
      .bind(activityId, Date.now())
      .first()) !== null
  );
}
