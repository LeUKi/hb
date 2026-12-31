// 时间表 (docs/judge-hooks-design.md §5): what a 红包 written with hooks still
// has to run or say, each at a whole minute: its own next run
// (onHongbaoTimer), people's (onUserTimer) and their reminders. One row
// each; taken off as it runs, as its person is settled and as the 红包 ends.
import type { ApiBindings } from "../env";

/** onHongbaoTimer runs at `dueAt` (kit/runtime timerTime), whatever it was. */
export const hongbaoTimerStatement = (
  env: ApiBindings,
  activityId: string,
  dueAt: number,
  now: number,
) =>
  env.DB.prepare(`INSERT INTO judge_timers (activity_id, user_id, kind, key, due_at, created_at)
    VALUES (?, '', 'hongbao', '', ?, ?)
    ON CONFLICT (activity_id, user_id, kind, key) DO UPDATE SET due_at = excluded.due_at,
      created_at = excluded.created_at, tries = 0`).bind(
    activityId,
    dueAt,
    now,
  );
