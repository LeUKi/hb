// What becomes of a run nobody submitted for, however its code is written: a
// wake() (wake.ts) or a hook's (hook-run.ts).
import { assertTakesClaims } from "../activities/claim-service";
import { ActivityError } from "../activities/errors";
import { refreshActivityLifecycle } from "../activities/lifecycle";
import type { ActivityRow } from "../activities/storage";
import type { ApiBindings } from "../env";
import { sendWakeNotices } from "../notices/wake";
import { readPlatformControls } from "../runtime/controls";
import { inMaintenanceMode } from "../runtime/maintenance-mode";
import type { JudgeHooks } from "./session";
import { judgeData } from "./storage";

/** Timeouts past this many tries pause it (§2.4): five more are given. */
export const WAKE_RETRIES = 5;

/**
 * How one attempt came out. `none`: nothing waits here any more (it ran, it
 * failed, the 红包 is over, paused or stopped). `early`: not due before
 * `at`. `wait`: the 红包 takes no claims now (§2.3), looked at again in a
 * minute. `retry`: not the code's fault, or a timeout with tries left
 * (§2.4). `paused`: this failure paused the 红包. `failed`: what a backend
 * pushed came to nothing (docs/judge-hooks-design.md §6), or the run at the
 * end did (§8), and is not tried again; whatever else is due goes on.
 * `later`: onHongbaoEnd asked to run again, at the time it is due now.
 */
export type WakeOutcome =
  | { kind: "none" }
  | { kind: "early"; at: number }
  | { kind: "wait" }
  | { kind: "retry" }
  | { kind: "paused" }
  | { kind: "failed" }
  | { kind: "later" }
  | { kind: "ran"; n: number; ended: boolean };

/** Where a wake's own copy of the shared state is sealed, for the records. */
export const wakeData = (activityId: string, n: number) =>
  `${judgeData(activityId, "state")}:wake:${n}`;

/** A wake's requests are sealed as a judgment's (fetchesOf), by this. */
export const wakeFetches = (n: number) => `wake:${n}`;

/** Whether it takes claims now, whoever makes them (§2.3). */
export async function takesClaims(env: ApiBindings, activity: ActivityRow) {
  if (inMaintenanceMode(env)) return false;
  try {
    await assertTakesClaims(env, activity, await readPlatformControls(env));
    return true;
  } catch (error) {
    if (error instanceof ActivityError) return false;
    throw error;
  }
}

/** The database's own rules refused it: it will again, not a lost link. */
export const refused = (error: unknown) =>
  /SQLITE_CONSTRAINT|SQLITE_TOOBIG|constraint failed|too big/i.test(
    String(error),
  );

/** Whom the nth wake moved or spoke to, as written. */
async function movedBy(env: ApiBindings, activityId: string, n: number) {
  const rows = await env.DB.prepare(
    "SELECT user_id AS userId FROM judge_wake_moves WHERE activity_id = ? AND n = ? ORDER BY position",
  )
    .bind(activityId, n)
    .all<{ userId: string }>();
  return rows.results.map((row) => row.userId);
}

/** It is over, and nothing is left to run: everyone settles (结算中). */
export async function settleAll(
  env: ApiBindings,
  activityId: string,
  hooks: JudgeHooks,
) {
  try {
    await refreshActivityLifecycle(env, activityId);
  } catch {
    // The end is written: the rest of 结算中 is the 5-minute sweep's too.
    console.error("activity_wake_settle_failed", { activityId });
  } finally {
    hooks.ended?.();
  }
}

/** Once written: its end, everyone's pages, then its 微通知 (§2.6, §4). */
export async function told(
  env: ApiBindings,
  activityId: string,
  ran: { n: number; ended: boolean },
  hooks: JudgeHooks,
  /** Whose own times it ran for: they wait no more, moved or not. */
  due: string[] = [],
): Promise<WakeOutcome> {
  if (ran.ended) await settleAll(env, activityId, hooks);
  hooks.woke?.();
  const moved = await movedBy(env, activityId, ran.n).catch(() => []);
  const people = [...new Set([...moved, ...due])];
  if (people.length > 0) hooks.moved?.(people);
  try {
    await sendWakeNotices(env, activityId, ran.n);
  } catch {
    // Left untold (notified_at): the cron's to make good.
    console.error("activity_wake_notices_failed", { activityId, n: ran.n });
  }
  return { kind: "ran", ...ran };
}
