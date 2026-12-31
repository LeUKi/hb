// 停用后端 (docs/judge-hooks-design.md §3): a site no 红包 listens to or
// asks any more. The 站长 stops one for every 判定器, and may stop every
// 红包 still going that uses it with it; a 判定器's author for their own; the
// author of a 红包 cannot, or could keep it from paying at the last moment.
// Nothing it pushes is taken or run, and code that asks it online is told it
// cannot be reached (gateway.ts); submissions and timers go on.
// Who stops them, and what each sees of them: backend-admin.ts.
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

/** The sites of `addresses` (`network`'s prefixes) and `backend`, each once. */
export const sitesOf = (
  addresses: readonly string[] | null,
  backend: string | null,
) => [
  ...new Set([
    ...(backend === null ? [] : [backend]),
    ...(addresses ?? []).map((address) => new URL(address).origin),
  ]),
];

/** Whether any of the sites a 红包 is about to open with is stopped. */
export async function anyStopped(
  env: ApiBindings,
  judgeId: string | null,
  sites: string[],
) {
  if (sites.length === 0) return false;
  const stop = await env.DB.prepare(`SELECT 1 FROM judge_backend_stops
      WHERE origin IN (SELECT value FROM json_each(?)) AND lifted_at IS NULL AND judge_id IN ('', ?) LIMIT 1`)
    .bind(JSON.stringify(sites), judgeId ?? "")
    .first();
  return stop !== null;
}
