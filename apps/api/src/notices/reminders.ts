// Reminders (docs/judge-hooks-design.md §5): what a 红包's 判定器 offers to
// tell each of its people at a time of its own, without running. Off until
// they turn it on; then told at its time by one 微通知 set aside for the
// 红包, and no other way. Kept with the other times to come (judge_timers):
// the code changes them, and they go as their person is settled or the 红包
// ends.

import {
  type JudgeReminder,
  MINI_PERMIT_MAX,
  type MyReminder,
  type ReminderInput,
  type RemindersView,
} from "@hb/contracts";
import { ActivityError } from "../activities/errors";
import type { ApiBindings } from "../env";
import {
  lastingOf,
  OPENING_ROOM_MS,
  readMiniSettings,
  reservePermits,
  TIME_TO_ASK_MS,
  tooFarForNew,
} from "./mini";
import { enqueue, NOTIFY_CHUNK, noticeStatement } from "./outbox";
import { judgeReminder } from "./templates";

/** Later than this (the site was down, the 红包 paused) it is of no use. */
const LATE_MS = 3_600_000;
/** Left to the 红包's own alarm for this long, before the cron sees to it. */
const MISSED_MS = 60_000;
/** Turned on at once with another of theirs: looked at again. */
const TRIES = 4;

/** A 红包 (`a`, its code `c`) that tells its people something now. */
const TELLING =
  "a.ended_at IS NULL AND a.deleted_at IS NULL AND c.paused_at IS NULL AND c.stopped_at IS NULL";

type Row = Omit<JudgeReminder, "on"> & { on: number };

/** Theirs still to come, soonest first. */
async function comingOf(
  env: ApiBindings,
  activityId: string,
  userId: string,
  now: number,
): Promise<JudgeReminder[]> {
  const { results } = await env.DB.prepare(
    `SELECT t.key, t.due_at AS at, t.title, t.message, t.enabled AS "on" FROM judge_timers t
     JOIN activity_code c ON c.activity_id=t.activity_id AND c.stopped_at IS NULL
     WHERE t.activity_id=? AND t.user_id=? AND t.kind='reminder' AND t.due_at>? ORDER BY t.due_at, t.key`,
  )
    .bind(activityId, userId, now)
    .all<Row>();
  return results.map((row) => ({ ...row, on: row.on === 1 }));
}

/**
 * Where they stand with having `keys` on beside those that are. Each takes a
 * 微通知 that lasts to its time and a while on: so for any time, as many of
 * those set aside have to last past it as there are reminders from then on.
 * `missing` more do, that last as long as the last of them (`until`). One so
 * far off that a 微通知 given today lapses before it is not counted. With too
 * few for all, the first of them may do (`able`).
 */
async function standing(
  env: ApiBindings,
  activityId: string,
  userId: string,
  reminders: JudgeReminder[],
  keys: string[],
  now: number,
) {
  const near = reminders.filter(
    ({ at }) => !tooFarForNew(at + OPENING_ROOM_MS, now),
  );
  const asked = near.filter((one) => !one.on && keys.includes(one.key));
  const { all, kept, free } = await lastingOf(
    env,
    userId,
    `judge:${activityId}`,
    now,
  );
  const lasting = (times: number[], until: number) =>
    times.filter((time) => time > until).length;
  /** With the first `count` of those asked for. */
  const withFirst = (count: number) => {
    const some = new Set(asked.slice(0, count));
    const wanted = near
      .filter((one) => one.on || some.has(one))
      .map(({ at }) => at + OPENING_ROOM_MS);
    const until = Math.max(now, ...wanted);
    return {
      need: wanted.length,
      until,
      missing: Math.max(
        0,
        ...wanted.map(
          (one) =>
            wanted.filter((other) => other >= one).length - lasting(kept, one),
        ),
      ),
      fit: lasting(free, until),
    };
  };
  const { need, until, missing, fit } = withFirst(asked.length);
  // One more takes one more, and has the others last as long: halved down to.
  let able = missing > fit ? 0 : asked.length;
  for (let over = asked.length; over - able > 1 && missing > fit; ) {
    const half = Math.floor((able + over) / 2);
    const some = withFirst(half);
    if (some.missing > some.fit) over = half;
    else able = half;
  }
  return {
    missing,
    until,
    /** All that are to be set aside, for there to be enough. */
    count: all + missing,
    view: {
      need,
      next: { reserved: need - missing, free: free.length, fit, more: fit },
      able,
      now,
    },
  };
}

/** GET: theirs, and with `keys` where they stand with turning those on. */
export async function remindersOf(
  env: ApiBindings,
  activityId: string,
  userId: string | null,
  keys: string[] = [],
  now = Date.now(),
): Promise<RemindersView> {
  if (!userId) return { reminders: [] };
  const reminders = await comingOf(env, activityId, userId, now);
  if (!reminders.some((one) => keys.includes(one.key) && !one.on))
    return { reminders };
  const { view } = await standing(
    env,
    activityId,
    userId,
    reminders,
    keys,
    now,
  );
  return { reminders, ...view };
}

/**
 * PUT: one or some of theirs on or off, together. On only with enough 微通知
 * set aside for them and those that are on: too few, nothing changes and the
 * answer says where they stand; with `reserve` the missing are set aside
 * first, all or none. Of several, those gone or too far off yet are left out.
 */
export async function turnReminders(
  env: ApiBindings,
  activityId: string,
  userId: string,
  { keys, on, reserve = false }: ReminderInput,
  now = Date.now(),
): Promise<RemindersView> {
  const read = () => comingOf(env, activityId, userId, now);
  if (!on) {
    await env.DB.prepare(
      `UPDATE judge_timers SET enabled=0
       WHERE activity_id=? AND user_id=? AND kind='reminder' AND enabled=1
         AND key IN (SELECT value FROM json_each(?))`,
    )
      .bind(activityId, userId, JSON.stringify(keys))
      .run();
    return { reminders: await read() };
  }
  const { noticesOn, kinds } = await readMiniSettings(env);
  let setAside = false;
  for (let left = TRIES; ; left -= 1) {
    const reminders = await read();
    const asked = reminders.filter((one) => keys.includes(one.key));
    if (!asked.length)
      throw new ActivityError(
        404,
        "REMINDER_NOT_FOUND",
        "这条提醒已经没有了，可能过了时间。",
      );
    const off = asked.filter((one) => !one.on);
    if (!off.length) return { reminders };
    if (!noticesOn || !kinds.judge)
      throw new ActivityError(
        409,
        "REMINDER_UNAVAILABLE",
        "微通知暂时关闭，不能打开提醒。",
      );
    const turning = off.filter(
      ({ at }) => !tooFarForNew(at + OPENING_ROOM_MS, now),
    );
    if (!turning.length)
      throw new ActivityError(
        409,
        "REMINDER_UNAVAILABLE",
        "离这条提醒还有 30 天以上，微通知最多保留 30 天，近一些再打开。",
      );
    const { missing, until, count, view } = await standing(
      env,
      activityId,
      userId,
      reminders,
      turning.map(({ key }) => key),
      now,
    );
    if (missing > 0) {
      if (!reserve || setAside || view.next.fit < missing)
        return { reminders, ...view };
      await reservePermits(
        env,
        userId,
        `judge:${activityId}`,
        count,
        until,
        now,
      ).run();
      setAside = true;
      continue;
    }
    // As many on as were counted: another turned on meanwhile takes its own.
    // (+ has SQLite go by their own rows, not by everyone's still to come.)
    const turned = await env.DB.prepare(
      `UPDATE judge_timers SET enabled=1
       WHERE activity_id=?1 AND user_id=?2 AND kind='reminder' AND enabled=0
         AND (key, due_at) IN (SELECT value->>0, value->>1 FROM json_each(?3))
         AND (SELECT COUNT(*) FROM judge_timers o WHERE o.activity_id=?1 AND o.user_id=?2
           AND o.kind='reminder' AND +o.enabled=1 AND o.due_at>?4)=?5`,
    )
      .bind(
        activityId,
        userId,
        JSON.stringify(turning.map(({ key, at }) => [key, at])),
        now,
        reminders.filter((one) => one.on).length,
      )
      .run();
    if (turned.meta.changes > 0) return { reminders: await read() };
    if (left <= 1)
      throw new ActivityError(503, "REMINDER_BUSY", "没有打开，请再试一次。");
  }
}

/**
 * All of theirs turned on and still to come, for /notifications. Read from
 * the 红包 they are playing (claimed=0 is code_judge_people_user_idx's), not
 * from everyone's still to come.
 */
export async function myReminders(
  env: ApiBindings,
  userId: string,
  now = Date.now(),
): Promise<MyReminder[]> {
  const { results } = await env.DB.prepare(
    `SELECT t.activity_id AS activityId, a.title AS hongbao, t.key, t.due_at AS at, t.title
     FROM code_judge_people p JOIN judge_timers t ON t.activity_id=p.activity_id AND t.user_id=p.user_id
     JOIN activities a ON a.id=t.activity_id JOIN activity_code c ON c.activity_id=t.activity_id
     WHERE p.user_id=?1 AND p.claimed=0 AND p.settled_at IS NULL
       AND t.kind='reminder' AND +t.enabled=1 AND t.due_at>?2
       AND ${TELLING}
     ORDER BY t.due_at, t.activity_id, t.key LIMIT ${MINI_PERMIT_MAX}`,
  )
    .bind(userId, now)
    .all<MyReminder>();
  return results;
}

/** 取消预留 of a 红包's: with none kept for it, its reminders are off too. */
export const reminderOffStatement = (
  env: ApiBindings,
  activityId: string,
  userId: string,
) =>
  env.DB.prepare(
    "UPDATE judge_timers SET enabled=0 WHERE activity_id=? AND user_id=? AND kind='reminder' AND enabled=1",
  ).bind(activityId, userId);

/** When a 红包 next has one to send; null for none, or while it tells nobody. */
export const nextReminder = (env: ApiBindings, activityId: string) =>
  env.DB.prepare(
    `SELECT MIN(t.due_at) AS at FROM judge_timers t
     JOIN activities a ON a.id=t.activity_id JOIN activity_code c ON c.activity_id=t.activity_id
     WHERE t.activity_id=? AND t.enabled=1 AND t.kind='reminder' AND ${TELLING}`,
  )
    .bind(activityId)
    .first<number>("at");

/**
 * Tells everyone in a 红包 whose reminder is due, each once: it is written
 * and taken off in one. Whoever has no 微通知 set aside for the 红包 by then
 * is not told, nor anyone once it is LATE_MS past.
 */
export async function sendReminders(
  env: ApiBindings,
  activityId: string,
  now = Date.now(),
): Promise<void> {
  const { noticesOn, kinds } = await readMiniSettings(env);
  for (;;) {
    const { results } = await env.DB.prepare(
      `SELECT t.user_id AS userId, t.key, t.due_at AS at, t.title AS about, t.message, a.title, u.username AS author,
         EXISTS(SELECT 1 FROM mini_permits p WHERE p.user_id=t.user_id AND p.state='ready'
           AND p.reserved_for='judge:'||t.activity_id AND p.expires_at>?3) AS kept
       FROM judge_timers t JOIN activities a ON a.id=t.activity_id
       JOIN activity_code c ON c.activity_id=t.activity_id JOIN users u ON u.id=a.author_id
       WHERE t.activity_id=?1 AND t.enabled=1 AND t.kind='reminder' AND t.due_at<=?2 AND ${TELLING}
       ORDER BY t.due_at, t.user_id, t.key LIMIT ${NOTIFY_CHUNK}`,
    )
      .bind(activityId, now, now + TIME_TO_ASK_MS)
      .all<{
        userId: string;
        key: string;
        at: number;
        about: string;
        message: string;
        title: string;
        author: string;
        kept: number;
      }>();
    if (results.length === 0) return;
    const told = results.filter(
      ({ at, kept }) => kept && noticesOn && kinds.judge && at > now - LATE_MS,
    );
    const [written] = await env.DB.batch<{ id: string }>([
      noticeStatement(
        env,
        told.map(({ userId, key, at, ...reminder }) => ({
          userId,
          kind: "judge_reminder" as const,
          key: `remind:${activityId}:${userId}:${key}:${at}`,
          ...judgeReminder(env, { activityId, ...reminder }),
        })),
        now,
      ),
      env.DB.prepare(
        `DELETE FROM judge_timers WHERE activity_id=?1 AND kind='reminder'
           AND (user_id, key, due_at) IN (SELECT json_extract(value,'$[0]'), json_extract(value,'$[1]'), json_extract(value,'$[2]')
             FROM json_each(?2))`,
      ).bind(
        activityId,
        JSON.stringify(results.map(({ userId, key, at }) => [userId, key, at])),
      ),
    ]);
    // One not put on now is on its way with the cron (sweepNotices).
    await enqueue(
      env,
      (written?.results ?? []).map(({ id }) => id),
    ).catch((error) =>
      console.error("notice.reminder_enqueue_failed", {
        activityId,
        error: String(error),
      }),
    );
    if (results.length < NOTIFY_CHUNK) return;
  }
}

/** Cron: those a 红包's own alarm did not send, and those too late to send. */
export async function sendMissedReminders(env: ApiBindings, now = Date.now()) {
  await env.DB.prepare(
    "DELETE FROM judge_timers WHERE enabled=1 AND due_at<=? AND kind='reminder'",
  )
    .bind(now - LATE_MS)
    .run();
  const { results } = await env.DB.prepare(
    `SELECT DISTINCT t.activity_id AS id FROM judge_timers t
     JOIN activities a ON a.id=t.activity_id JOIN activity_code c ON c.activity_id=t.activity_id
     WHERE t.enabled=1 AND t.due_at<=? AND t.kind='reminder' AND ${TELLING} LIMIT 50`,
  )
    .bind(now - MISSED_MS)
    .all<{ id: string }>();
  for (const { id } of results) await sendReminders(env, id, now);
}
