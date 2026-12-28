// STUB, only until the 微通知 part comes in: that part has the real file at
// this path and replaces this one whole (docs/judge-wake-design.md §4).
import type { ApiBindings } from "../env";

/**
 * After a 红包's nth wake() is written: with nobody to notify it is seen to
 * at once; otherwise it is left as it is, for the real one.
 */
export async function sendWakeNotices(
  env: ApiBindings,
  activityId: string,
  n: number,
): Promise<void> {
  await env.DB.prepare(`UPDATE judge_wakes SET notified_at = ?1
    WHERE activity_id = ?2 AND n = ?3 AND ran_at IS NOT NULL AND notified_at IS NULL
      AND NOT EXISTS(SELECT 1 FROM judge_wake_moves WHERE activity_id = ?2 AND n = ?3 AND notify = 1)`)
    .bind(Date.now(), activityId, n)
    .run();
}
