import { ARCHIVE_DELAY_MS } from "@hb/contracts";
import { refundStatement } from "../balance/hongbao";
import type { ApiBindings } from "../env";
import { settleEnded } from "../judge/ledger";
import { SEALED_IN_PLAY, sealedInPlay } from "../judge/sealed";
import { returnStatement } from "../quota/shares";
import { activityObject } from "../runtime/objects";
import { refreshTimedDraw } from "./draw-service";
import { ActivityError, activityConflict, invalidActivity } from "./errors";
import { activityStatus, getManagedActivity } from "./service";
import { activityWriteGuard, ownedActivity } from "./storage";

export const databaseNow =
  "CAST((julianday('now') - 2440587.5) * 86400000 AS INTEGER)";

/** A protocol 5 红包 still settling (结算中) gives nothing back, nor archives. */
const settled = (activity: string) =>
  `NOT EXISTS(SELECT 1 FROM activity_code WHERE activity_id = ${activity} AND protocol >= 5 AND settled_at IS NULL)`;

/** The code of a 代码判定红包 said its end: a judgment's, or a 到点执行's. */
const endedByCodeSql = (activity: string) =>
  `(EXISTS(SELECT 1 FROM code_judgments WHERE activity_id = ${activity} AND ends = 1)
    OR EXISTS(SELECT 1 FROM judge_wakes WHERE activity_id = ${activity} AND ends = 1))`;

/** Whether its code said its end (docs/judge-wake-design.md §2.6). */
export async function endedByCode(env: ApiBindings, activityId: string) {
  return (
    (await env.DB.prepare(`SELECT ${endedByCodeSql("?1")} AS ends`)
      .bind(activityId)
      .first<number>("ends")) === 1
  );
}

/**
 * Rechecks the current deadline; a Cron candidate is never an authority to
 * end. A 代码判定红包 one of whose judgments (or 到点执行) ended it (docs/
 * judge-page-design.md §2 end) ends once no claim is still going in: that
 * judgment's own share is paid first. A protocol 5 one that has ended settles
 * everyone left (docs/multi-prize-design.md §2, 结算中), then gives back.
 * True once there is nothing left to settle.
 */
export async function refreshActivityLifecycle(
  env: ApiBindings,
  activityId: string,
) {
  await refreshTimedDraw(env, activityId);
  await env.DB.batch([
    env.DB.prepare(`UPDATE activities SET ended_at = deadline, end_reason = 'expired', version = version + 1, updated_at = ${databaseNow}
      WHERE id = ? AND reward_type = 'ldc' AND deleted_at IS NULL AND opened_at IS NOT NULL AND ended_at IS NULL AND draw_state IS NULL AND deadline <= ${databaseNow}`).bind(
      activityId,
    ),
    env.DB.prepare(`UPDATE activities SET ended_at = ${databaseNow}, end_reason = 'judge', version = version + 1, updated_at = ${databaseNow}
      WHERE id = ? AND participation_mode = 'code' AND deleted_at IS NULL AND opened_at IS NOT NULL AND ended_at IS NULL
        AND ${endedByCodeSql("activities.id")}
        AND NOT EXISTS(SELECT 1 FROM redemption_submissions WHERE activity_id = activities.id AND purpose = 'claim'
          AND outcome = 'pending')`).bind(activityId),
    // A 🐟额红包 that has ended gives back what nobody took.
    refundStatement(env, activityId),
    // Its unclaimed 份 too (docs/send-quota-design.md §2).
    returnStatement(env, activityId),
    env.DB.prepare(`UPDATE activities SET archived_at = ended_at + ?, version = version + 1, updated_at = ${databaseNow}
      WHERE id = ? AND reward_type = 'ldc' AND deleted_at IS NULL AND ended_at IS NOT NULL AND archived_at IS NULL AND (draw_state IS NULL OR draw_state IN ('completed','empty'))
        AND ${settled("activities.id")} AND ended_at + ? <= ${databaseNow}`).bind(
      ARCHIVE_DELAY_MS,
      activityId,
      ARCHIVE_DELAY_MS,
    ),
  ]);
  return settleEnded(env, activityId);
}

function sealedStays(): never {
  throw new ActivityError(
    409,
    "JUDGE_SEALED",
    "已经有别人提交过，大家的提交在结束前保密，所以不能提前结束。判定器出错、暂停领取以后才可以。",
  );
}

export async function endActivity(
  env: ApiBindings,
  activityId: string,
  authorId: string,
  version: number,
) {
  const row = await ownedActivity(env, activityId, authorId);
  if (row.openedAt === null) invalidActivity("草稿尚未开放，不能提前结束");
  if (activityStatus(row) !== "active") {
    await refreshActivityLifecycle(env, activityId);
    return getManagedActivity(env, activityId, authorId);
  }
  if (row.version !== version) activityConflict();
  // A 代码判定红包 its code paused may end with claims in (docs/
  // programmable-hongbao-design.md §3); the rest gives back. From protocol
  // 5 someone with pending counts as having won (docs/multi-prize-
  // design.md §4.2): everyone is settled as it ends.
  const code =
    row.participationMode === "code"
      ? await env.DB.prepare(
          "SELECT paused_at AS pausedAt, pending_minor AS pending FROM activity_code WHERE activity_id = ?",
        )
          .bind(activityId)
          .first<{ pausedAt: number | null; pending: number }>()
      : null;
  const paused = (code?.pausedAt ?? null) !== null;
  if (!paused && (row.claimedCount !== 0 || row.registeredCount !== 0))
    invalidActivity("已有人领取或报名，不能提前结束");
  if (!paused && (code?.pending ?? 0) !== 0)
    invalidActivity("已经有人有待结算的奖励，不能提前结束。");
  // 封票 (docs/judge-wake-design.md §5): its sender plays too, so once
  // anyone else is in, it is not theirs to stop, pending or not.
  if (await sealedInPlay(env, activityId)) sealedStays();
  try {
    await env.DB.batch([
      activityWriteGuard(env.DB, activityId, authorId, version),
      env.DB.prepare(`UPDATE activities SET
      version = CASE WHEN author_id = ? AND version = ? AND reward_type = 'ldc' AND deleted_at IS NULL
        AND ((claimed_count = 0 AND registered_count = 0
            AND NOT EXISTS(SELECT 1 FROM activity_code WHERE activity_id = activities.id AND pending_minor != 0))
          OR EXISTS(SELECT 1 FROM activity_code WHERE activity_id = activities.id AND paused_at IS NOT NULL))
        AND NOT (${SEALED_IN_PLAY})
        AND opened_at IS NOT NULL AND ended_at IS NULL AND deadline > ${databaseNow}
        THEN version + 1 ELSE NULL END,
      ended_at = ${databaseNow}, end_reason = 'manual', updated_at = ${databaseNow}
      WHERE id = ?`).bind(authorId, version, activityId),
    ]);
  } catch (error) {
    const current = await ownedActivity(env, activityId, authorId);
    if (activityStatus(current) !== "active") {
      await refreshActivityLifecycle(env, activityId);
      return getManagedActivity(env, activityId, authorId);
    }
    if (
      !paused &&
      (current.claimedCount !== 0 || current.registeredCount !== 0)
    )
      invalidActivity("已有人领取或报名，不能提前结束");
    if (await sealedInPlay(env, activityId)) sealedStays();
    if (current.version !== version) activityConflict();
    throw error;
  }
  await refreshActivityLifecycle(env, activityId);
  return getManagedActivity(env, activityId, authorId);
}

/**
 * What waited to run in a 红包 that has ended leaves nothing behind
 * (docs/judge-wake-design.md §2.7); one that failed stays, for the records.
 */
async function dropEndedWakes(env: ApiBindings) {
  await env.DB.prepare(`DELETE FROM judge_wakes INDEXED BY judge_wakes_due_idx WHERE ran_at IS NULL AND failure IS NULL
      AND EXISTS(SELECT 1 FROM activities WHERE id = judge_wakes.activity_id AND ended_at IS NOT NULL)`).run();
}

/** A 定时开放 this far past its time lost its alarm: opened by the sweep. */
const SCHEDULE_LOST_MS = 60_000;

/** Each 红包's own Durable Object brings it up to date; how many did. */
async function refreshAll(env: ApiBindings, ids: string[]) {
  let processed = 0;
  // Bounded fan-out avoids turning an overdue batch into an unbounded subrequest burst.
  for (let start = 0; start < ids.length; start += 5)
    await Promise.all(
      ids.slice(start, start + 5).map(async (id) => {
        try {
          const object = activityObject(env, id);
          const response = await object.fetch(
            `https://activity.internal/internal/activities/${id}/refresh`,
            { method: "POST" },
          );
          await response.arrayBuffer();
          if (!response.ok)
            throw new Error("Activity lifecycle refresh failed");
          processed++;
        } catch {
          console.error("activity_lifecycle_refresh_failed", {
            activityId: id,
          });
        }
      }),
    );
  return processed;
}

/** Timed drafts whose time went by (docs/scheduled-opening-design.md §4). */
async function lostOpenings(env: ApiBindings) {
  const { results } =
    await env.DB.prepare(`SELECT id FROM activities INDEXED BY activities_scheduled_idx
      WHERE scheduled_open_at IS NOT NULL AND scheduled_open_at <= ? AND opened_at IS NULL AND deleted_at IS NULL
      ORDER BY scheduled_open_at LIMIT 50`)
      .bind(Date.now() - SCHEDULE_LOST_MS)
      .all<{ id: string }>();
  return results.map(({ id }) => id);
}

/** How often the sweep runs (wrangler.jsonc crons). */
const SWEEP_MS = 5 * 60_000;

export async function sweepActivityLifecycle(env: ApiBindings) {
  await dropEndedWakes(env);
  let cursor = "";
  let processed = await refreshAll(env, await lostOpenings(env));
  for (;;) {
    // The candidates come first, each from its own index (migration 0074),
    // so a run reads the 红包 running now and those waiting to archive, not
    // every 红包 ever sent (sweep 2026-11-21, B8). They only narrow where to
    // look: the conditions after them are the ones used before and still
    // decide, and every row those conditions pass is a candidate (the 红包
    // running now cover the open cases: past the deadline, ended by its
    // code, a 到点执行 or a timer whose time comes before the next sweep, its
    // alarm lost (docs/judge-wake-design.md §2.5), whom a run settled not
    // all paid, and what a backend pushed (docs/judge-hooks-design.md §3)). The settling set repeats
    // activities_unfinished_draw_idx's own terms so that index serves it. D1
    // takes at most five terms in one compound SELECT, so the sets from
    // other tables sit in one subquery. A judgment or 到点执行 that ended a
    // 红包 is looked up for that 红包 alone (EXISTS: the same truth as IN
    // here, as neither id is ever null), not read from every such one ever
    // made.
    const page = await env.DB.prepare(`SELECT id FROM activities WHERE id IN (
        SELECT id FROM activities WHERE reward_type = 'ldc' AND deleted_at IS NULL AND opened_at IS NOT NULL AND ended_at IS NULL
        UNION SELECT id FROM activities WHERE reward_type = 'ldc' AND deleted_at IS NULL AND opened_at IS NOT NULL
          AND ended_at IS NOT NULL AND archived_at IS NULL AND ended_at <= ${databaseNow} - ?2
        UNION SELECT id FROM activities WHERE draw_state = 'settling' AND deleted_at IS NULL AND opened_at IS NOT NULL
          AND draw_state IN ('waiting','settling')
        UNION SELECT activity_id FROM (
          SELECT activity_id FROM redemption_submissions WHERE outcome = 'pending' AND purpose = 'claim'
          UNION SELECT activity_id FROM balance_locks WHERE purpose = 'activity' AND status = 'active'
          UNION SELECT activity_id FROM activity_code WHERE protocol >= 5 AND settled_at IS NULL
          UNION SELECT activity_id FROM judge_events WHERE kind = 'users' AND body_ciphertext IS NOT NULL))
      AND id > ?1 AND reward_type = 'ldc' AND deleted_at IS NULL AND opened_at IS NOT NULL AND
      ((ended_at IS NULL AND deadline <= ${databaseNow}) OR (ended_at IS NOT NULL AND archived_at IS NULL AND ended_at + ?2 <= ${databaseNow})
        OR draw_state='settling'
        OR id IN (SELECT activity_id FROM redemption_submissions WHERE outcome = 'pending' AND purpose = 'claim')
        OR (ended_at IS NULL AND ${endedByCodeSql("activities.id")})
        OR (ended_at IS NULL AND id IN (SELECT w.activity_id FROM judge_wakes w JOIN activity_code c ON c.activity_id = w.activity_id
          WHERE w.ran_at IS NULL AND w.failure IS NULL AND w.due_at <= ${databaseNow} + ?3 AND c.paused_at IS NULL AND c.stopped_at IS NULL))
        OR (ended_at IS NULL AND id IN (SELECT t.activity_id FROM judge_timers t JOIN activity_code c ON c.activity_id = t.activity_id
          WHERE t.enabled = 1 AND t.kind <> 'reminder' AND t.due_at <= ${databaseNow} + ?3 AND c.paused_at IS NULL AND c.stopped_at IS NULL))
        OR (ended_at IS NULL AND id IN (SELECT activity_id FROM activity_code WHERE settling_run IS NOT NULL))
        OR id IN (SELECT activity_id FROM judge_events WHERE kind = 'users' AND body_ciphertext IS NOT NULL)
        OR (ended_at IS NULL AND id IN (SELECT activity_id FROM judge_events WHERE finished_at IS NULL))
        OR (ended_at IS NOT NULL AND id IN (SELECT activity_id FROM balance_locks WHERE purpose = 'activity' AND status = 'active'))
        OR (ended_at IS NOT NULL AND id IN (SELECT activity_id FROM activity_code WHERE protocol >= 5 AND settled_at IS NULL)))
      ORDER BY id LIMIT 50`)
      .bind(cursor, ARCHIVE_DELAY_MS, SWEEP_MS)
      .all<{ id: string }>();
    if (!page.results.length) break;
    processed += await refreshAll(
      env,
      page.results.map(({ id }) => id),
    );
    cursor = page.results.at(-1)?.id ?? cursor;
  }
  return processed;
}
