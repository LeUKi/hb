// 停用后端 (docs/judge-hooks-design.md §3): a backend no 红包 listens to or
// asks any more. The 站长 stops one for every 判定器, a 判定器's author for
// their own; the author of a 红包 cannot. Nothing it pushes is taken or run,
// and code that asks it online is told it cannot be reached (gateway.ts).
import type { ApiBindings } from "../env";

/** Whether a 红包's backend at `origin` is stopped, for it or for all. */
export async function backendStopped(
  env: ApiBindings,
  activityId: string,
  origin: string,
) {
  const stop =
    await env.DB.prepare(`SELECT 1 FROM judge_backend_stops s WHERE s.origin = ?2 AND s.lifted_at IS NULL
      AND (s.judge_id = '' OR s.judge_id = (SELECT judge_id FROM activity_code WHERE activity_id = ?1)) LIMIT 1`)
      .bind(activityId, origin)
      .first();
  return stop !== null;
}
