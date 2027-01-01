// The 微通知 a 红包 asks a newcomer to set aside, so its 判定器 can tell them
// at its times (docs/judge-wake-design.md §4): asked as they first submit,
// before it waits its turn (judge/claims.ts). Enough of them agreed to and
// there, or they cannot take part; with 微通知 or this kind off, nobody is
// asked and nobody told.

import {
  type JudgeNoticesNeeded,
  type JudgeNoticesView,
  judgeNoticesFit,
  miniPermitForKey,
} from "@hb/contracts";
import { ActivityError } from "../activities/errors";
import { activityStatus } from "../activities/service";
import { findActivity } from "../activities/storage";
import type { ApiBindings } from "../env";
import { findJudgeRow, type JudgeRow } from "../judge/storage";
import { nextSetSql, runsFullSql } from "../judge/timers";
import {
  LAPSING_MS,
  OPENING_ROOM_MS,
  readMiniSettings,
  reservePermits,
  setAside,
  setAsideForNext,
  toldLast,
  tooFarForNew,
} from "./mini";

/**
 * One set aside for this has to be good for as long, its times being to
 * come; to the end of a 红包 that is over sooner.
 */
export const JUDGE_LASTING_MS = 7 * LAPSING_MS;

export class JudgeNoticesError extends ActivityError {
  constructor(readonly judgeNotices: JudgeNoticesNeeded) {
    const { need, missing } = judgeNotices;
    super(
      409,
      "JUDGE_NOTICES",
      `这个红包要先预留 ${need} 条微通知，${missing ? `你还差 ${missing} 条。` : "同意后才能提交。"}`,
    );
    this.name = "JudgeNoticesError";
  }
}

type Asking = Pick<
  JudgeRow,
  "activityId" | "notices" | "pausedAt" | "stoppedAt"
>;

/**
 * What it wants of a newcomer, until when one lasts that its next time can
 * use (`next`), and until when each has to (`until`); 0 once paused or stopped (none can take part again), with no time
 * left to come, or with the next so far off that one given today lapses
 * before it: as it comes nearer, they are offered one for it (`next`).
 * With hooks what is asked does not wait for a time: any run may tell them
 * something until the end (docs/judge-hooks-design.md §7).
 */
export async function noticesWanted(
  env: ApiBindings,
  row: Asking,
  now = Date.now(),
): Promise<{ need: number; next: number | null; until: number }> {
  const none = { need: 0, next: null, until: now + JUDGE_LASTING_MS };
  if (!row.notices || row.pausedAt !== null || row.stoppedAt !== null)
    return none;
  const wakes = await env.DB.prepare(
    `SELECT ${nextSetSql("?1")} AS due,
      EXISTS(SELECT 1 FROM judge_wakes WHERE activity_id=?1) AS had,
      (SELECT hooks IS NOT NULL FROM activity_code WHERE activity_id=?1) AS hooks,
      (SELECT deadline FROM activities WHERE id=?1) AS deadline`,
  )
    .bind(row.activityId)
    .first<{
      due: number | null;
      had: number;
      hooks: number | null;
      deadline: number | null;
    }>();
  const next = wakes?.due ? wakes.due + OPENING_ROOM_MS : null;
  const far = next !== null && tooFarForNew(next, now);
  if (!wakes?.hooks && (far || (next === null && wakes?.had))) return none;
  return {
    need: row.notices,
    next: far ? null : next,
    until: Math.min(
      none.until,
      (wakes?.deadline ?? Number.POSITIVE_INFINITY) + OPENING_ROOM_MS,
    ),
  };
}

/** The same, or null: nothing asked for, 微通知 or this kind being off too. */
async function wantedNow(env: ApiBindings, row: Asking) {
  if (row.notices === 0) return null;
  const { noticesOn, kinds } = await readMiniSettings(env);
  if (!noticesOn || !kinds.judge) return null;
  const wanted = await noticesWanted(env, row);
  return wanted.need ? wanted : null;
}

/** How many it asks a newcomer for now. */
export const noticesAsked = async (env: ApiBindings, row: Asking) =>
  (await wantedNow(env, row))?.need ?? 0;

/** Judged here before: asked of newcomers alone. */
export const judgedHere = async (
  env: ApiBindings,
  activityId: string,
  userId: string,
) =>
  (await env.DB.prepare(
    "SELECT 1 FROM code_judge_people WHERE activity_id=? AND user_id=?",
  )
    .bind(activityId, userId)
    .first()) !== null;

/** A reminder still to come that `?2` could have (reminders.ts). */
const OFFERED = `EXISTS(SELECT 1 FROM judge_timers r
  WHERE r.activity_id=?1 AND r.user_id=?2 AND r.kind='reminder')`;

/**
 * Until when a 微通知 has to last to tell someone judged here of its next
 * time (`until`), and when they want more than one, each of them, for times
 * not known yet (`lasting`: JUDGE_LASTING_MS, or to the end of a 红包 that is
 * over sooner). Null when it will tell them nothing more: settled, no time to
 * come (paused or stopped, none will), or its 判定器 tells nobody, or not them
 * any more (toldLast), and offers them no reminder. What a newcomer is asked
 * for may be 0 by now, so having been told before counts too. With hooks it may tell them something with no
 * time to come at all: then, or with the next too far off, both are the same.
 * (`+enabled`: by their own few rows, not past everyone else's reminders.)
 */
export async function nextTold(
  env: ApiBindings,
  activityId: string,
  userId: string,
  now = Date.now(),
) {
  const next = await env.DB.prepare(
    `SELECT COALESCE((SELECT due_at FROM judge_wakes WHERE activity_id=?1 AND ran_at IS NULL AND failure IS NULL),
         (SELECT MIN(due_at) FROM judge_timers WHERE activity_id=?1 AND +enabled=1 AND user_id IN ('',?2) AND kind<>'raise'
           AND (kind='reminder' OR ${runsFullSql("?1")}=0))) AS at,
       a.deadline, c.hooks IS NOT NULL AS hooks
     FROM code_judge_people p JOIN activity_code c ON c.activity_id=p.activity_id JOIN activities a ON a.id=p.activity_id
     WHERE p.activity_id=?1 AND p.user_id=?2 AND p.settled_at IS NULL AND a.ended_at IS NULL
       AND c.paused_at IS NULL AND c.stopped_at IS NULL
       AND (c.notices>0 OR p.notice IS NOT NULL
         OR EXISTS(SELECT 1 FROM judge_wake_moves m WHERE m.activity_id=?1 AND m.user_id=?2 AND m.notify=1)
         OR ${OFFERED})
       AND (NOT ${toldLast("?1", "?2")} OR ${OFFERED})`,
  )
    .bind(activityId, userId)
    .first<{ at: number | null; deadline: number | null; hooks: number }>();
  if (!next || (next.at === null && !next.hooks)) return null;
  const end = (next.deadline ?? Number.POSITIVE_INFINITY) + OPENING_ROOM_MS;
  const lasting = Math.min(now + JUDGE_LASTING_MS, end);
  const until =
    next.at === null || (next.hooks && tooFarForNew(next.at, now))
      ? lasting
      : next.at + OPENING_ROOM_MS;
  return { until, lasting: Math.max(until, lasting) };
}

/**
 * Where someone stands with `need`: those set aside for this 红包 already
 * count whenever they lapse, 可用 only those that last until then.
 */
async function standing(
  env: ApiBindings,
  activityId: string,
  userId: string,
  { need, until }: { need: number; until: number },
  now: number,
) {
  const { reserved, free, fit } = await setAside(
    env,
    userId,
    miniPermitForKey({ kind: "judge", id: activityId }),
    until,
    now,
  );
  const usable = reserved + fit;
  return {
    asked: { need, usable, missing: Math.max(0, need - usable) },
    reserved,
    free,
    fit,
  };
}

/**
 * What a submission has to set aside first: null for nothing (not asked,
 * judged here already, or set aside before), else what does it, all or none.
 * `agreed`: as many as they said yes to. Too few of those, or of 微通知:
 * JudgeNoticesError.
 */
export async function noticesToSetAside(
  env: ApiBindings,
  row: Asking,
  userId: string,
  agreed = 0,
): Promise<(() => Promise<void>) | null> {
  const wanted = await wantedNow(env, row);
  const { activityId } = row;
  if (!wanted || (await judgedHere(env, activityId, userId))) return null;
  const { need } = wanted;
  const check = async () => {
    const { asked, reserved } = await standing(
      env,
      activityId,
      userId,
      wanted,
      Date.now(),
    );
    return { asked, done: reserved >= need };
  };
  const before = await check();
  if (before.done) return null;
  if (agreed < need || before.asked.missing)
    throw new JudgeNoticesError(before.asked);
  return async () => {
    const now = Date.now();
    const { next, until } = await noticesWanted(env, row, now);
    await reservePermits(
      env,
      userId,
      miniPermitForKey({ kind: "judge", id: activityId }),
      need,
      until,
      now,
      { rather: next ?? 0 },
    ).run();
    // Used or lapsed since they were counted: none was set aside.
    const { asked, done } = await check();
    if (!done) throw new JudgeNoticesError(asked);
  };
}

/**
 * Those turned away as they joined (docs/judge-hooks-design.md §2): what they
 * had set aside for it is good for anything again. Not of one who is in it.
 */
export const returnNotices = (
  env: ApiBindings,
  activityId: string,
  userIds: string[],
) =>
  env.DB.prepare(
    `UPDATE mini_permits SET reserved_for='any',notice_id=NULL,updated_at=?3
     WHERE user_id IN (SELECT value FROM json_each(?2)) AND reserved_for='judge:'||?1 AND state='ready'
       AND NOT EXISTS(SELECT 1 FROM code_judge_people p WHERE p.activity_id=?1 AND p.user_id=mini_permits.user_id)`,
  )
    .bind(activityId, JSON.stringify(userIds), Date.now())
    .run();

/**
 * The same as a page asks before they submit, or counts again as they add
 * some; and once judged here, where they stand with its next time. `set`:
 * that many are set aside in all first, all that are missing or none.
 */
export async function judgeNoticesOf(
  env: ApiBindings,
  activityId: string,
  userId: string | null,
  set = 0,
  now = Date.now(),
): Promise<JudgeNoticesView> {
  const none = { judgeNotices: null };
  const [activity, row, { noticesOn, kinds }] = await Promise.all([
    findActivity(env, activityId),
    findJudgeRow(env, activityId),
    readMiniSettings(env),
  ]);
  if (
    !userId ||
    !row ||
    !activity ||
    !noticesOn ||
    !kinds.judge ||
    activityStatus(activity, now) !== "active"
  )
    return none;
  if (!(await judgedHere(env, activityId, userId))) {
    const wanted = await noticesWanted(env, row, now);
    if (!wanted.need) return none;
    const { asked, free, fit } = await standing(
      env,
      activityId,
      userId,
      wanted,
      now,
    );
    return { judgeNotices: { ...asked, free, fit } };
  }
  const told = await nextTold(env, activityId, userId, now);
  if (!told) return none;
  const label = miniPermitForKey({ kind: "judge", id: activityId });
  if (set)
    await reservePermits(
      env,
      userId,
      label,
      set,
      set > 1 ? told.lasting : told.until,
      now,
      { next: true, rather: told.until },
    ).run();
  const next = await setAsideForNext(env, userId, label, told, now);
  // One given today lapses before it: nothing to ask them for yet.
  if (!next.reserved && !next.fit && tooFarForNew(told.until, now)) return none;
  const missing = set - next.reserved;
  return {
    ...none,
    next,
    ...(missing > 0
      ? { short: Math.max(1, missing - judgeNoticesFit(next, set)) }
      : {}),
  };
}
