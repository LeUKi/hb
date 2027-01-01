// 时间表 (docs/judge-hooks-design.md §5): what a 红包 written with hooks still
// has to run or say, each at a whole minute: its own next run
// (onHongbaoTimer), people's (onUserTimer), the one for the 加注 of this
// minute (onHongbaoRaise) and people's reminders. One row each; taken off as
// it runs, as its person is settled and as the 红包 ends.
import type { HookReminder } from "../../../../kit/runtime/index.mjs";
import type { ApiBindings } from "../env";

/**
 * What the runs besides submissions may add up to in one 红包 (§6), as
 * stored: past it no timer runs any more, once it had RUNS_ALWAYS of them or
 * its last was past RUN_SMALL.
 */
export const RUN_BYTES = 32 * 1024 * 1024;
/** 后端推送 stops earlier, leaving the rest to its timers and 加注. */
export const PUSHED_BYTES = 24 * 1024 * 1024;
/** What each item of a push counts for at least. */
export const PUSHED_ITEM_BYTES = 3 * 1024;
const RUNS_ALWAYS = 500;
const RUN_SMALL = 64 * 1024;

/** Someone's times to come, in the order they come. */
export const soonestFirst = <T extends { key: string; at: number }>(
  timers: readonly T[],
) =>
  [...timers].sort(
    (a, b) => a.at - b.at || (a.key < b.key ? -1 : a.key > b.key ? 1 : 0),
  );

const encoder = new TextEncoder();
/** What a text is stored as, in bytes. */
export const weigh = (text: string | null) =>
  text === null ? 0 : encoder.encode(text).length;

/** Whether the 执行记录 of `id`'s 红包 are full: its timers wait for nothing. */
export const runsFullSql = (id: string) =>
  `COALESCE((SELECT 1 FROM activity_code full_code WHERE full_code.activity_id = ${id} AND full_code.run_bytes >= ${RUN_BYTES}
    AND EXISTS(SELECT 1 FROM (SELECT n, bytes FROM judge_wakes WHERE activity_id = ${id} ORDER BY n DESC LIMIT 1) last_run
      WHERE last_run.n >= ${RUNS_ALWAYS} OR last_run.bytes > ${RUN_SMALL})), 0)`;

/** `kind <> 'reminder'`: by judge_timers_run_idx, which has no others. */
const firstOfSql = (id: string, kinds: string) =>
  `(SELECT MIN(due_at) FROM judge_timers WHERE activity_id = ${id} AND kind <> 'reminder' AND kind IN (${kinds}) AND ${runsFullSql(id)} = 0)`;

/** The first of its 时间表 a hook runs at, no reminder; null for none. */
export const firstTimerSql = (id: string) =>
  firstOfSql(id, "'hongbao', 'raise', 'user'");

const nextSql = (id: string, first: string) =>
  `COALESCE((SELECT due_at FROM judge_wakes WHERE activity_id = ${id} AND ran_at IS NULL AND failure IS NULL),
    ${first})`;

/**
 * When a 红包 next runs by itself, in either style: the 到点执行 its wake()
 * waits for, or its 时间表's first.
 */
export const nextDueSql = (id: string) => nextSql(id, firstTimerSql(id));

/** The same, of the times its code set: no 加注's. */
export const nextSetSql = (id: string) =>
  nextSql(id, firstOfSql(id, "'hongbao', 'user'"));

/** When onHongbaoTimer next runs, for everyone to see; null for no time. */
export async function nextHongbaoTimer(env: ApiBindings, activityId: string) {
  return env.DB.prepare(`SELECT due_at FROM judge_timers
      WHERE activity_id = ?1 AND user_id = '' AND kind = 'hongbao' AND ${runsFullSql("?1")} = 0`)
    .bind(activityId)
    .first<number>("due_at");
}

/** onHongbaoTimer runs at `dueAt` (kit/runtime timerTime), whatever it was. */
export const hongbaoTimerStatement = (
  env: ApiBindings,
  activityId: string,
  dueAt: number,
  now: number,
) => timerStatement(env, activityId, { userId: "", key: "", dueAt }, now);

const timerStatement = (
  env: ApiBindings,
  activityId: string,
  timer: { userId: string; key: string; dueAt: number },
  now: number,
) =>
  env.DB.prepare(`INSERT INTO judge_timers (activity_id, user_id, kind, key, due_at, created_at)
    VALUES (?, ?, ?, ?, ?, ?)
    ON CONFLICT (activity_id, user_id, kind, key) DO UPDATE SET due_at = excluded.due_at,
      created_at = excluded.created_at, tries = 0`).bind(
    activityId,
    timer.userId,
    timer.userId === "" ? "hongbao" : "user",
    timer.key,
    timer.dueAt,
    now,
  );

const MINUTE_MS = 60_000;

/**
 * A 加注 goes in at `at`, its 红包's nth: onHongbaoRaise is told of it at the
 * next whole minute, with whoever else adds by then. Nothing is written when
 * one is waited for already, the code has no such hook, or the 红包 is over by
 * then: the pool has it anyway.
 */
export const raiseTimerStatement = (
  env: ApiBindings,
  activityId: string,
  { n, at }: { n: number; at: number },
) =>
  env.DB.prepare(`INSERT INTO judge_timers (activity_id, user_id, kind, key, due_at, created_at)
    SELECT a.id, '', 'raise', ?2, ?3, ?4 FROM activities a JOIN activity_code c ON c.activity_id = a.id
    WHERE a.id = ?1 AND ?3 < a.deadline AND EXISTS(SELECT 1 FROM json_each(c.hooks, '$.names') WHERE value = 'onHongbaoRaise')
      AND NOT EXISTS(SELECT 1 FROM judge_timers WHERE activity_id = ?1 AND kind = 'raise')`).bind(
    activityId,
    String(n),
    Math.ceil(at / MINUTE_MS) * MINUTE_MS,
    at,
  );

/** What one run wrote of the times to come, worked out (advanceHook). */
export type TimerChanges = {
  /** onHongbaoTimer's, null taking it back; undefined: as before. */
  hongbao?: number | null;
  people: {
    userId: string;
    /** Each it named: when it is due, null when it no longer waits. */
    timers: { key: string; dueAt: number | null }[];
    /** All of theirs from now on; null: as before. */
    reminders: HookReminder[] | null;
  }[];
};

/**
 * The 时间表 after a run. The people's go in as one list each way: as many
 * statements for 500 of them as for one. A reminder someone turned on stays
 * on whatever is written over it; a new one is theirs to turn on. One due
 * and not sent yet is still sent, though the code names it no more.
 */
export function timerStatements(
  env: ApiBindings,
  activityId: string,
  { hongbao, people }: TimerChanges,
  now: number,
): D1PreparedStatement[] {
  const timers = people.flatMap(({ userId, timers }) =>
    timers.map(({ key, dueAt }) => [userId, key, dueAt] as const),
  );
  const set = timers.filter(([, , dueAt]) => dueAt !== null);
  const taken = timers.filter(([, , dueAt]) => dueAt === null);
  const reminded = people.filter(({ reminders }) => reminders !== null);
  const reminders = reminded.flatMap(({ userId, reminders }) =>
    (reminders ?? []).map(({ key, at, title, message }) => [
      userId,
      key,
      at,
      title,
      message,
    ]),
  );
  return [
    ...(hongbao === undefined
      ? []
      : hongbao === null
        ? [
            env.DB.prepare(
              "DELETE FROM judge_timers WHERE activity_id = ? AND user_id = '' AND kind = 'hongbao'",
            ).bind(activityId),
          ]
        : [hongbaoTimerStatement(env, activityId, hongbao, now)]),
    ...(taken.length > 0
      ? [
          env.DB.prepare(`DELETE FROM judge_timers WHERE activity_id = ?1 AND kind = 'user'
            AND (user_id, key) IN (SELECT json_extract(value, '$[0]'), json_extract(value, '$[1]') FROM json_each(?2))`).bind(
            activityId,
            JSON.stringify(taken),
          ),
        ]
      : []),
    ...(set.length > 0
      ? [
          env.DB.prepare(`INSERT INTO judge_timers (activity_id, user_id, kind, key, due_at, created_at)
            SELECT ?1, json_extract(value, '$[0]'), 'user', json_extract(value, '$[1]'), json_extract(value, '$[2]'), ?2
            FROM json_each(?3) WHERE 1
            ON CONFLICT (activity_id, user_id, kind, key) DO UPDATE SET due_at = excluded.due_at,
              created_at = excluded.created_at, tries = 0`).bind(
            activityId,
            now,
            JSON.stringify(set),
          ),
        ]
      : []),
    // As one value: of two, SQLite reads the whole list for each it has not.
    ...(reminded.length > 0
      ? [
          env.DB.prepare(`DELETE FROM judge_timers WHERE activity_id = ?1 AND kind = 'reminder'
            AND user_id IN (SELECT value FROM json_each(?2))
            AND json_array(user_id, key) NOT IN (SELECT json_array(json_extract(value, '$[0]'), json_extract(value, '$[1]')) FROM json_each(?3))
            AND NOT (enabled = 1 AND due_at <= ?4)`).bind(
            activityId,
            JSON.stringify(reminded.map(({ userId }) => userId)),
            JSON.stringify(reminders),
            now,
          ),
        ]
      : []),
    ...(reminders.length > 0
      ? [
          env.DB.prepare(`INSERT INTO judge_timers (activity_id, user_id, kind, key, due_at, created_at, title, message, enabled)
            SELECT ?1, json_extract(value, '$[0]'), 'reminder', json_extract(value, '$[1]'), json_extract(value, '$[2]'), ?2,
              json_extract(value, '$[3]'), json_extract(value, '$[4]'), 0
            FROM json_each(?3) WHERE 1
            ON CONFLICT (activity_id, user_id, kind, key) DO UPDATE SET due_at = excluded.due_at,
              title = excluded.title, message = excluded.message, tries = 0`).bind(
            activityId,
            now,
            JSON.stringify(reminders),
          ),
        ]
      : []),
  ];
}

/** The onUserTimer times waiting of these people, in the order they are due. */
export async function userTimersOf(
  env: ApiBindings,
  activityId: string,
  userIds: readonly string[],
) {
  const { results } =
    await env.DB.prepare(`SELECT user_id AS userId, key, due_at AS at FROM judge_timers
      WHERE activity_id = ? AND kind = 'user' AND user_id IN (SELECT value FROM json_each(?)) ORDER BY due_at, key`)
      .bind(activityId, JSON.stringify(userIds))
      .all<{ userId: string; key: string; at: number }>();
  const timers = new Map<string, { key: string; at: number }[]>();
  for (const { userId, key, at } of results)
    timers.set(userId, [...(timers.get(userId) ?? []), { key, at }]);
  return timers;
}
