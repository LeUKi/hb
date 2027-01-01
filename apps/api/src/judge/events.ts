// 后端推送事件 (docs/judge-hooks-design.md §3, §6): what a 红包's own backend
// pushes to it. Kept as it came before it is answered (202), run in the
// 红包's line one event at a time (durable-objects.ts), and asked about by its
// id until 7 days after the 红包 ends. Two kinds: `users`, each item a
// submission for someone who takes part (onBackendUserEvent), judged in the
// batches everyone's are; and one about the whole 红包 (onBackendEvent), a
// run as a timer's is (hook-run.ts).
import { JUDGE_LIMITS, judgeAnswerSchema } from "@hb/contracts";
import type { Json } from "../../../../kit/judge";
import { type Admitted, assertTakesClaims } from "../activities/claim-service";
import { ActivityError, activityNotFound } from "../activities/errors";
import { databaseNow } from "../activities/lifecycle";
import { findActivity } from "../activities/storage";
import type { ApiBindings } from "../env";
import { judgeUnitOf } from "../points/judge";
import { readPlatformControls } from "../runtime/controls";
import { inMaintenanceMode } from "../runtime/maintenance-mode";
import { decryptString, encryptString } from "../security/crypto";
import { keyStands } from "./backend-auth";
import { backendStopped } from "./backend-stops";
import type { BatchOutcome, QueuedJudgment } from "./batch";
import { endWaitsSql } from "./ending";
import { FAILURES_TO_PAUSE } from "./pause";
import { refused } from "./run-outcome";
import { hooksOf, judgeData } from "./storage";
import { PUSHED_BYTES, weigh } from "./timers";

export const EVENT_LIMITS = {
  /** People's items in one, and what they may weigh together. */
  items: 500,
  itemsBytes: 512 * 1024,
  /** What one about the whole 红包 may weigh. */
  dataBytes: 64 * 1024,
  /** Taken in a minute at most, both kinds together. */
  perMinute: 10,
  /** No more once a 红包's 执行记录 are past this (timers have the rest). */
  runBytes: PUSHED_BYTES,
  /** Failures one after another that stop the rest of one. */
  failuresInRow: 5,
  /** Tries of one the database refused to write, before it is left. */
  tries: 3,
  /** The same of one it could not write for a reason of its own: half an hour. */
  waits: 12,
  /** Asked about for so long after the 红包 ends. */
  keptMs: 7 * 24 * 60 * 60_000,
} as const;

const EVENT_ID = /^[A-Za-z0-9._-]{1,64}$/;
export const isEventId = (value: unknown): value is string =>
  typeof value === "string" && EVENT_ID.test(value);

const minute = 60_000;

export type UserItem = { id: number; input: string };
export type EventBody =
  | { id: string; kind: "users"; users: UserItem[] }
  | { id: string; kind: "hongbao"; type: string; data: Json };

/** What becomes of one that was not done, as it is asked about. */
export type EventOutcome =
  | "done"
  | "failed"
  | "ended"
  | "paused"
  | "stopped"
  | "key"
  | "full";

type ItemCode =
  | "done"
  | "not_joined"
  | "settled"
  | "unable"
  | "failed"
  | "skipped";
/** One item's: which, whose (LINUX DO id), what, and the judgment's row. */
type ItemResult = [index: number, id: number, code: ItemCode, rowId?: string];

const invalid = (why: string) => new ActivityError(400, "EVENT_INVALID", why);

/** The body of a push, or a 400 that says what is wrong with it. */
export function readEventBody(text: string): EventBody {
  let body: unknown;
  try {
    body = JSON.parse(text);
  } catch {
    throw invalid("请求内容要是 JSON。");
  }
  if (body === null || typeof body !== "object" || Array.isArray(body))
    throw invalid("请求内容要是一个对象。");
  const { id, users, type, data, ...rest } = body as Record<string, unknown>;
  const [unknown] = Object.keys(rest);
  if (unknown !== undefined)
    throw invalid(`没有 ${unknown.slice(0, 40)} 这一项。`);
  if (!isEventId(id))
    throw invalid("id 要是 1–64 个字母、数字、点、下划线或短横线。");
  if (users === undefined) {
    if (typeof type !== "string" || type.length < 1 || type.length > 64)
      throw invalid(
        "要么写 users（针对玩家），要么写 type，1–64 个字（针对整个红包）。",
      );
    if (weigh(text) > EVENT_LIMITS.dataBytes)
      throw new ActivityError(
        413,
        "EVENT_TOO_LARGE",
        `针对整个红包的事件最大 ${EVENT_LIMITS.dataBytes / 1024} KB。`,
      );
    return { id, kind: "hongbao", type, data: (data ?? null) as Json };
  }
  if (type !== undefined || data !== undefined)
    throw invalid("写了 users 就不能写 type 和 data，分两次推送。");
  if (
    !Array.isArray(users) ||
    users.length < 1 ||
    users.length > EVENT_LIMITS.items
  )
    throw invalid(`users 要是 1–${EVENT_LIMITS.items} 项的数组。`);
  return {
    id,
    kind: "users",
    users: users.map((item, index) => {
      const where = `users 第 ${index + 1} 项`;
      if (item === null || typeof item !== "object" || Array.isArray(item))
        throw invalid(`${where}要写成 { "id": 12345, "input": "50" }。`);
      const { id: who, input, ...others } = item as Record<string, unknown>;
      const [more] = Object.keys(others);
      if (more !== undefined)
        throw invalid(`${where}里没有 ${more.slice(0, 40)} 这一项。`);
      if (typeof who !== "number" || !Number.isSafeInteger(who) || who < 1)
        throw invalid(`${where}的 id 要是玩家在 LINUX DO 的数字编号。`);
      const read = judgeAnswerSchema.safeParse(input);
      if (!read.success)
        throw invalid(
          `${where}的 input 要是 1–${JUDGE_LIMITS.inputCharacters} 个字，只能一行。`,
        );
      return { id: who, input: read.data };
    }),
  };
}

/** What one item is submitted as: the same each time it is tried. */
const submissionIdOf = (activityId: string, eventId: string, index: number) =>
  `event:${activityId}:${eventId}:${index}`;

const eventData = (activityId: string, id: string) =>
  `${judgeData(activityId, "event")}:${id}`;

/** Its body as it is kept: `users` or `data`. */
async function openBody(
  env: ApiBindings,
  activityId: string,
  id: string,
  ciphertext: string,
) {
  return JSON.parse(
    await decryptString(ciphertext, env, eventData(activityId, id)),
  ) as { users?: UserItem[]; data?: Json };
}

const resultsOf = (results: string | null) =>
  results === null ? [] : (JSON.parse(results) as ItemResult[]);

/** Not taken now: one is still under way, or there were too many. */
export class EventBusyError extends ActivityError {
  constructor(
    message: string,
    readonly retryAfter: number,
    readonly waiting: { id: string; done: number; total: number } | null = null,
  ) {
    super(429, "EVENT_BUSY", message);
  }
}

/**
 * Takes one in, its token checked (backend-auth.ts): what came before under
 * its id is left as it is. In the 红包's Durable Object, so what it answers
 * is in order with the submissions there.
 */
export async function receiveEvent(
  env: ApiBindings,
  activityId: string,
  event: EventBody & { origin: string; key: string; digest: string },
  arrivedAt: number,
): Promise<{ known: boolean }> {
  const { id } = event;
  const body = JSON.stringify(
    event.kind === "users" ? { users: event.users } : { data: event.data },
  );
  const items = event.kind === "users" ? event.users.length : 1;
  const ciphertext = await encryptString(body, env, eventData(activityId, id));
  for (let tries = 0; ; tries += 1) {
    const row =
      await env.DB.prepare(`SELECT a.ended_at AS endedAt, a.deadline, c.paused_at AS pausedAt, c.stopped_at AS stoppedAt,
        c.run_bytes AS runBytes, known.digest,
        waiting.id AS waitingId, waiting.items AS waitingItems, waiting.results AS waitingResults,
        (SELECT MIN(arrived_at) FROM (SELECT arrived_at FROM judge_events WHERE activity_id = a.id
          ORDER BY seq DESC LIMIT ${EVENT_LIMITS.perMinute}) HAVING COUNT(*) = ${EVENT_LIMITS.perMinute}) AS tenthAt
      FROM activities a JOIN activity_code c ON c.activity_id = a.id
      LEFT JOIN judge_events known ON known.activity_id = a.id AND known.id = ?2
      LEFT JOIN judge_events waiting ON waiting.activity_id = a.id AND waiting.finished_at IS NULL
      WHERE a.id = ?1`)
        .bind(activityId, id)
        .first<{
          endedAt: number | null;
          deadline: number | null;
          pausedAt: number | null;
          stoppedAt: number | null;
          runBytes: number;
          digest: string | null;
          waitingId: string | null;
          waitingItems: number | null;
          waitingResults: string | null;
          tenthAt: number | null;
        }>();
    if (!row) activityNotFound();
    if (row.digest !== null) {
      if (row.digest === event.digest) return { known: true };
      throw new ActivityError(
        409,
        "EVENT_CHANGED",
        `编号 ${id} 用过了，内容和上次不一样。换一个编号。`,
      );
    }
    if (row.endedAt !== null || arrivedAt >= (row.deadline ?? 0))
      throw new ActivityError(409, "ACTIVITY_ENDED", "红包已经结束了。");
    if (row.pausedAt !== null || row.stoppedAt !== null)
      throw new ActivityError(
        409,
        "CODE_PAUSED",
        "判定器出错，红包暂停领取，不再收后端推送。",
      );
    if (await backendStopped(env, activityId, event.origin))
      throw new ActivityError(
        409,
        "BACKEND_STOPPED",
        `${event.origin} 停用了，不再收它的推送。`,
      );
    if (row.runBytes >= EVENT_LIMITS.runBytes)
      throw new ActivityError(
        409,
        "RUNS_FULL",
        `这个红包的执行记录存满了 ${EVENT_LIMITS.runBytes / 1024 / 1024} MB，不再收后端推送。`,
      );
    if (row.waitingId !== null) {
      const total = row.waitingItems ?? 1;
      const done = resultsOf(row.waitingResults).length;
      throw new EventBusyError(
        `上一次推送 ${row.waitingId} 还没做完，做到 ${done} / ${total}。`,
        Math.min(60, 2 + Math.ceil((total - done) / 20)),
        { id: row.waitingId, done, total },
      );
    }
    if (row.tenthAt !== null && row.tenthAt > arrivedAt - minute) {
      const seconds = Math.max(
        1,
        Math.ceil((row.tenthAt + minute - arrivedAt) / 1000),
      );
      throw new EventBusyError(
        `一个红包每分钟最多推送 ${EVENT_LIMITS.perMinute} 次，${seconds} 秒后再来。`,
        seconds,
      );
    }
    try {
      await env.DB.batch([
        env.DB.prepare(`INSERT INTO judge_events
          (activity_id, id, seq, kind, type, origin, key, digest, body_ciphertext, items, arrived_at)
          VALUES (?1, ?2, (SELECT COALESCE(MAX(seq) + 1, 1) FROM judge_events WHERE activity_id = ?1), ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10)`).bind(
          activityId,
          id,
          event.kind,
          event.kind === "users" ? null : event.type,
          event.origin,
          event.key,
          event.digest,
          ciphertext,
          items,
          arrivedAt,
        ),
        // What is kept of it once it is done: its row, and a line an item.
        env.DB.prepare(
          "UPDATE activity_code SET run_bytes = run_bytes + ? WHERE activity_id = ?",
        ).bind(1024 + (event.kind === "users" ? 64 * items : 0), activityId),
      ]);
      return { known: false };
    } catch (error) {
      // It ended, or another came, just then: read again, and told so.
      if (tries > 0) throw error;
    }
  }
}

/**
 * The one people's items of which are still to be judged, or written down
 * (one its 红包's end cut short, its results not in yet).
 */
export async function waitingPush(
  env: ApiBindings,
  activityId: string,
): Promise<{ id: string; arrivedAt: number } | null> {
  return env.DB.prepare(`SELECT id, arrived_at AS arrivedAt FROM judge_events
    WHERE activity_id = ? AND kind = 'users' AND body_ciphertext IS NOT NULL ORDER BY seq LIMIT 1`)
    .bind(activityId)
    .first<{ id: string; arrivedAt: number }>();
}

/** One item of a push, as the 红包's line takes it. */
export type PushedItem = {
  index: number;
  id: number;
  userId: string;
  input: string;
  /** Tried and left undone, for no fault of its code: refused, or not even. */
  tries: number;
  waits: number;
};

/** A push of people's items under way in its 红包's Durable Object. */
export type Push = {
  activityId: string;
  id: string;
  origin: string;
  key: string;
  digest: string;
  arrivedAt: number;
  total: number;
  /** Over already: only what became of its items is to be written. */
  over: boolean;
  results: ItemResult[];
  todo: PushedItem[];
  /** Failures one after another, up to the last item judged. */
  failedInRow: number;
  /** One of its failures counted for the 红包's five (§6): no more do. */
  counted: { value: boolean };
  /** onBackendUserEvent asks online: judged one at a time. */
  networked: boolean;
  /** Everyone let in by this while it may run (mayRun); null: not now. */
  admission: QueuedJudgment["admission"] | null;
  /** Tries in a row that got nowhere, for no fault of the code. */
  stalls: number;
};

/**
 * Reads what is left of a push: who each is, those that cannot be done
 * said so, and those judged before a restart found by their submissions.
 */
export async function loadPush(
  env: ApiBindings,
  activityId: string,
): Promise<Push | null> {
  const row =
    await env.DB.prepare(`SELECT e.id, e.origin, e.key, e.digest, e.arrived_at AS arrivedAt, e.items,
      e.body_ciphertext AS body, e.results, e.outcome, e.finished_at AS finishedAt, c.hooks
    FROM judge_events e JOIN activity_code c ON c.activity_id = e.activity_id
    WHERE e.activity_id = ? AND e.kind = 'users' AND e.body_ciphertext IS NOT NULL ORDER BY e.seq LIMIT 1`)
      .bind(activityId)
      .first<{
        id: string;
        origin: string;
        key: string;
        digest: string;
        arrivedAt: number;
        items: number;
        body: string;
        results: string | null;
        outcome: string | null;
        finishedAt: number | null;
        hooks: string | null;
      }>();
  if (!row) return null;
  const { users = [] } = await openBody(env, activityId, row.id, row.body);
  const people =
    await env.DB.prepare(`SELECT u.id AS userId, u.external_id AS externalId, u.active,
        p.settled_at < COALESCE((SELECT finished_at FROM judge_events WHERE activity_id = ?1 AND id = ?3), 9e15) AS settled
      FROM code_judge_people p JOIN users u ON u.id = p.user_id
      WHERE p.activity_id = ?1 AND u.external_id IN (SELECT CAST(value AS TEXT) FROM json_each(?2))`)
      .bind(
        activityId,
        JSON.stringify([...new Set(users.map(({ id }) => id))]),
        row.id,
      )
      .all<{
        userId: string;
        externalId: string;
        active: number;
        // Whom only the 红包's end settled is one it came before, not one who
        // had been settled as their turn came. Both are read at one moment.
        settled: number | null;
      }>();
  const personOf = new Map(
    people.results.map((person) => [Number(person.externalId), person]),
  );
  const results = resultsOf(row.results);
  const known = new Set(results.map(([index]) => index));
  const left = users.flatMap(({ id, input }, index) =>
    known.has(index) ? [] : [{ index, id, input, person: personOf.get(id) }],
  );
  const judged =
    await env.DB.prepare(`SELECT json_extract(item.value, '$[0]') AS i, s.id FROM json_each(?) item
      JOIN redemption_submissions s ON s.user_id = json_extract(item.value, '$[1]') AND s.submission_id = json_extract(item.value, '$[2]')`)
      .bind(
        JSON.stringify(
          left.flatMap(({ index, person }) =>
            person
              ? [
                  [
                    index,
                    person.userId,
                    submissionIdOf(activityId, row.id, index),
                  ],
                ]
              : [],
          ),
        ),
      )
      .all<{ i: number; id: string }>();
  const rowOf = new Map(judged.results.map(({ i, id }) => [Number(i), id]));
  const todo: PushedItem[] = [];
  for (const { index, id, input, person } of left) {
    const rowId = rowOf.get(index);
    if (rowId !== undefined) results.push([index, id, "done", rowId]);
    else if (!person) results.push([index, id, "not_joined"]);
    else if (person.settled === 1) results.push([index, id, "settled"]);
    else if (person.active !== 1) results.push([index, id, "unable"]);
    else
      todo.push({
        index,
        id,
        userId: person.userId,
        input,
        tries: 0,
        waits: 0,
      });
  }
  const opened = row.hooks === null ? null : hooksOf({ hooks: row.hooks });
  return {
    activityId,
    id: row.id,
    origin: row.origin,
    key: row.key,
    digest: row.digest,
    arrivedAt: row.arrivedAt,
    total: row.items,
    over: row.outcome !== null,
    results,
    todo,
    failedInRow: 0,
    counted: { value: results.some(([, , code]) => code === "failed") },
    networked: (opened?.network?.onBackendUserEvent ?? null) !== null,
    admission: null,
    stalls: 0,
  };
}

/** An item as the 红包's batches take it (batch.ts). */
export const queuedItem = (
  push: Push,
  item: PushedItem,
  admission: QueuedJudgment["admission"],
): QueuedJudgment => ({
  userId: item.userId,
  input: {
    participationMode: "code",
    submissionId: submissionIdOf(push.activityId, push.id, item.index),
    input: item.input,
  },
  fingerprint: push.digest,
  admission,
  humanVerified: true,
  arrivedAt: push.arrivedAt,
  source: "backend",
  event: { id: push.id, counted: push.counted },
});

const noted = (
  push: Push,
  item: PushedItem,
  code: ItemCode,
  rowId?: string,
) => {
  push.stalls = 0;
  push.results.push([
    item.index,
    item.id,
    code,
    ...(rowId === undefined ? ([] as const) : ([rowId] as const)),
  ]);
};

/**
 * An item that was written though its answer was lost: noted, and never
 * judged once more. Throws when the database cannot say.
 */
export async function foundItem(
  env: ApiBindings,
  push: Push,
  item: PushedItem,
) {
  const written = await env.DB.prepare(
    "SELECT id FROM redemption_submissions WHERE user_id = ? AND submission_id = ?",
  )
    .bind(item.userId, submissionIdOf(push.activityId, push.id, item.index))
    .first<{ id: string }>();
  if (written) noted(push, item, "done", written.id);
  return written !== null;
}

/**
 * Notes what became of an item judged in a batch: whether it was done, which
 * its own answer cannot tell of one written before. One that got nowhere for
 * no fault of its code has its turn again, in its old place.
 */
export async function noteItem(
  env: ApiBindings,
  push: Push,
  item: PushedItem,
  outcome: BatchOutcome,
): Promise<boolean> {
  const note = (code: ItemCode, rowId?: string) => {
    noted(push, item, code, rowId);
    return code === "done";
  };
  const again = () => {
    push.todo.push(item);
    push.todo.sort((one, other) => one.index - other.index);
    return false;
  };
  if ("result" in outcome) {
    push.failedInRow = 0;
    return note("done", outcome.rowId);
  }
  if (await foundItem(env, push, item)) return true;
  const error = "error" in outcome ? outcome.error : null;
  const code = error instanceof ActivityError ? error.code : null;
  switch (code) {
    case "JUDGE_FAILED":
      push.failedInRow += 1;
      return note("failed");
    case "NOT_JOINED":
      return note("not_joined");
    case "CODE_SETTLED":
      return note("settled");
    // What is left of the push is told by how it ended (mayRun).
    case "CODE_PAUSED":
    case "ACTIVITY_ENDED":
      return again();
    case "JUDGE_UNAVAILABLE":
      push.stalls += 1;
      return again();
    case null:
      break;
    default:
      return note("unable");
  }
  // Out of the database's reach for a while is no refusal of this one.
  if (error === null || refused(error)) item.tries += 1;
  else item.waits += 1;
  if (item.tries >= EVENT_LIMITS.tries || item.waits >= EVENT_LIMITS.waits) {
    console.error("judge_event_item_unable", {
      activityId: push.activityId,
      index: item.index,
      error: String(error ?? "alone").slice(0, 200),
    });
    return note("unable");
  }
  push.stalls += 1;
  return again();
}

export type Going =
  /** It may go on, everyone let in by this. */
  | {
      go: "on";
      admission: Pick<Admitted, "testPermission" | "realActivityPermitted">;
    }
  /** The 红包 takes no claims now: looked at again in a minute. */
  | { go: "wait" }
  /** No more of it runs. */
  | { go: "over"; outcome: EventOutcome };

/**
 * Whether an event may run now: its 红包 going on, its backend not stopped
 * nor its key taken away since, room for what it writes.
 */
export async function mayRun(
  env: ApiBindings,
  event: { activityId: string; origin: string; key: string },
): Promise<Going> {
  if (inMaintenanceMode(env)) return { go: "wait" };
  const { activityId, origin, key } = event;
  const [activity, code, stopped, stands, controls] = await Promise.all([
    findActivity(env, activityId),
    env.DB.prepare(
      "SELECT paused_at AS pausedAt, run_bytes AS runBytes FROM activity_code WHERE activity_id = ?",
    )
      .bind(activityId)
      .first<{ pausedAt: number | null; runBytes: number }>(),
    backendStopped(env, activityId, origin),
    keyStands(env, origin, key),
    readPlatformControls(env),
  ]);
  if (
    !activity ||
    !code ||
    activity.endedAt !== null ||
    Date.now() >= (activity.deadline ?? 0)
  )
    return { go: "over", outcome: "ended" };
  if (code.pausedAt !== null) return { go: "over", outcome: "paused" };
  if (stopped) return { go: "over", outcome: "stopped" };
  if (!stands) return { go: "over", outcome: "key" };
  if (code.runBytes >= EVENT_LIMITS.runBytes)
    return { go: "over", outcome: "full" };
  try {
    const admission = await assertTakesClaims(env, activity, controls);
    return { go: "on", admission };
  } catch (error) {
    if (error instanceof ActivityError) return { go: "wait" };
    throw error;
  }
}

/** Writes down what became of the items so far. */
export async function savePush(env: ApiBindings, push: Push) {
  await env.DB.prepare(
    "UPDATE judge_events SET results = ? WHERE activity_id = ? AND id = ?",
  )
    .bind(JSON.stringify(push.results), push.activityId, push.id)
    .run();
}

/**
 * The push is over: `outcome`, unless its 红包's end or pause was written
 * as it went on, which stands but for one all of whose items were done.
 */
export async function finishPush(
  env: ApiBindings,
  push: Push,
  outcome: EventOutcome,
) {
  const whole = push.results.length >= push.total;
  await env.DB.prepare(`UPDATE judge_events SET results = ?1, body_ciphertext = NULL,
      outcome = CASE WHEN outcome IS NULL THEN ?2 WHEN ?3 AND outcome IN ('ended','paused') THEN 'done' ELSE outcome END,
      finished_at = COALESCE(finished_at, ${databaseNow})
    WHERE activity_id = ?4 AND id = ?5`)
    .bind(
      JSON.stringify(push.results),
      outcome,
      Number(whole),
      push.activityId,
      push.id,
    )
    .run();
}

/** An event about the whole 红包 that waits, with what it says. */
export type HongbaoEvent = {
  id: string;
  type: string;
  origin: string;
  key: string;
  arrivedAt: number;
  data: Json;
};

export async function waitingHongbaoEvent(
  env: ApiBindings,
  activityId: string,
): Promise<HongbaoEvent | null> {
  const row =
    await env.DB.prepare(`SELECT id, type, origin, key, arrived_at AS arrivedAt, body_ciphertext AS body
      FROM judge_events WHERE activity_id = ? AND kind = 'hongbao' AND finished_at IS NULL`)
      .bind(activityId)
      .first<Omit<HongbaoEvent, "data"> & { body: string }>();
  if (!row) return null;
  const { body, ...event } = row;
  const { data = null } = await openBody(env, activityId, row.id, body);
  return { ...event, data };
}

/**
 * Those about the whole 红包 its end came before (onHongbaoEnd is told of
 * them, docs/judge-hooks-design.md §8), in the order they came; none of a
 * backend stopped or a key taken away since.
 */
export async function endedEvents(env: ApiBindings, activityId: string) {
  const { results } =
    await env.DB.prepare(`SELECT id, type, origin, key, arrived_at AS arrivedAt, body_ciphertext AS body
      FROM judge_events WHERE activity_id = ? AND kind = 'hongbao' AND outcome = 'ended' AND body_ciphertext IS NOT NULL
      ORDER BY seq`)
      .bind(activityId)
      .all<Omit<HongbaoEvent, "data"> & { body: string }>();
  const events = await Promise.all(
    results.map(async ({ body, ...event }): Promise<HongbaoEvent | null> => {
      const [stopped, stands] = await Promise.all([
        backendStopped(env, activityId, event.origin),
        keyStands(env, event.origin, event.key),
      ]);
      if (stopped || !stands) return null;
      const { data = null } = await openBody(env, activityId, event.id, body);
      return { ...event, data };
    }),
  );
  return events.filter((event) => event !== null);
}

/** They were told to the nth run, the end's; or, without one, to nobody. */
export const endedEventStatements = (
  env: ApiBindings,
  activityId: string,
  told: { n: number; events: HongbaoEvent[] } | null,
) => [
  ...(told && told.events.length > 0
    ? [
        env.DB.prepare(`UPDATE judge_events SET outcome = 'done', run_n = ?, body_ciphertext = NULL
          WHERE activity_id = ? AND outcome = 'ended' AND id IN (SELECT value FROM json_each(?))`).bind(
          told.n,
          activityId,
          JSON.stringify(told.events.map(({ id }) => id)),
        ),
      ]
    : []),
  env.DB.prepare(`UPDATE judge_events SET body_ciphertext = NULL
    WHERE activity_id = ? AND kind = 'hongbao' AND outcome = 'ended' AND body_ciphertext IS NOT NULL`).bind(
    activityId,
  ),
];

/** The end of one about the whole 红包, in its run's batch or without one. */
export const finishEventStatement = (
  env: ApiBindings,
  activityId: string,
  id: string,
  {
    outcome,
    detail = null,
    runN = null,
  }: { outcome: EventOutcome; detail?: string | null; runN?: number | null },
) =>
  env.DB.prepare(`UPDATE judge_events SET outcome = ?, detail = ?, run_n = ?, body_ciphertext = NULL, finished_at = ${databaseNow}
    WHERE activity_id = ? AND id = ? AND finished_at IS NULL`).bind(
    outcome,
    detail?.slice(0, 500) ?? null,
    runN,
    activityId,
    id,
  );

/** When one about the whole 红包 came and waits to run; null for none. */
export const waitingEventSql = (id: string) =>
  `(SELECT arrived_at FROM judge_events WHERE activity_id = ${id} AND kind = 'hongbao' AND finished_at IS NULL)`;

/** Gone, a while after their 红包 ended (the maintenance task). */
export async function pruneEvents(env: ApiBindings, now = Date.now()) {
  await env.DB.prepare(`DELETE FROM judge_events WHERE rowid IN (SELECT e.rowid FROM judge_events e
      JOIN activities a ON a.id = e.activity_id
      WHERE e.finished_at <= ?1 AND a.ended_at <= ?1 LIMIT 1000)`)
    .bind(now - EVENT_LIMITS.keptMs)
    .run();
}

const OUTCOME_WORDS: Record<EventOutcome, string | null> = {
  done: null,
  failed: "判定器报错，已回滚。改好数据再推送，用新的编号。",
  ended: "红包结束了，没做完的不再执行。",
  paused: "判定器出错，红包暂停领取，没做完的不再执行。",
  stopped: "这个后端停用了，没做完的不再执行。",
  key: "签它的那把公钥撤下了，没做完的不再执行。",
  full: "这个红包的执行记录存满了，没做完的不再执行。",
};
/** People's items stopped by failures in a row: those before them stand. */
const STOPPED_AT_FAILURES = `判定器连着 ${EVENT_LIMITS.failuresInRow} 条报错，后面的没有执行。前面做完的已经算数，不要整批重发：改好数据，只把 results 里 failed、unable 和 skipped 的换一个编号推送。`;
const ITEM_WORDS: Partial<Record<ItemCode, string>> = {
  not_joined: "还没参加这个红包",
  settled: "已经结算了",
  unable: "这次不能处理",
  failed: "判定器报错，已回滚",
  skipped: "没有执行",
};

const iso = (at: number) => new Date(at).toISOString();

/**
 * What became of an event, as its backend is told: amounts as its code
 * counts them (whole steps of the 红包's unit). Null for one never taken.
 */
export async function eventStatus(
  env: ApiBindings,
  activityId: string,
  eventId: string,
) {
  const [activity, row] = await Promise.all([
    findActivity(env, activityId),
    env.DB.prepare(`SELECT e.kind, e.type, e.items, e.results, e.run_n AS runN, e.outcome, e.detail,
        e.arrived_at AS arrivedAt, e.finished_at AS finishedAt, c.paused_at AS pausedAt, c.stopped_at AS stoppedAt,
        c.failures_in_row AS failuresInRow, c.run_bytes AS runBytes,
        (e.outcome = 'ended' AND e.kind = 'hongbao' AND e.body_ciphertext IS NOT NULL
          AND ${endWaitsSql("a", "c", databaseNow)}) AS atEnd,
        (e.outcome IS NOT NULL AND e.kind = 'users' AND e.body_ciphertext IS NOT NULL) AS closing
      FROM judge_events e JOIN activity_code c ON c.activity_id = e.activity_id JOIN activities a ON a.id = e.activity_id
      WHERE e.activity_id = ? AND e.id = ?`)
      .bind(activityId, eventId)
      .first<{
        kind: "users" | "hongbao";
        type: string | null;
        items: number;
        results: string | null;
        runN: number | null;
        outcome: EventOutcome | null;
        detail: string | null;
        arrivedAt: number;
        finishedAt: number | null;
        pausedAt: number | null;
        stoppedAt: number | null;
        failuresInRow: number;
        runBytes: number;
        /** The end came first: onHongbaoEnd is still to be told of it. */
        atEnd: number | null;
        /** Cut short, and which of its items were done is not all in yet. */
        closing: number;
      }>(),
  ]);
  if (!activity || !row) return null;
  if (row.atEnd === 1 || row.closing === 1)
    Object.assign(row, { outcome: null, finishedAt: null });
  const { step } = judgeUnitOf(activity);
  const units = (minor: number) => minor / step;
  const results = resultsOf(row.results);
  let status: "queued" | "running" | "waiting" | "done" | "failed" | "stopped";
  let message = row.outcome ? OUTCOME_WORDS[row.outcome] : null;
  if (row.outcome === "failed" && row.kind === "users")
    message = STOPPED_AT_FAILURES;
  if (row.atEnd === 1) {
    status = "queued";
    message = "红包结束了，会交给 onHongbaoEnd 一起处理。";
  } else if (row.closing === 1) {
    // None of them is said not to have run before that is known.
    status = "running";
    message = "停下了，正在核对做到了哪里。";
  } else if (row.outcome === null) {
    status = row.kind === "users" && results.length > 0 ? "running" : "queued";
    try {
      await assertTakesClaims(env, activity, await readPlatformControls(env));
    } catch (error) {
      if (!(error instanceof ActivityError)) throw error;
      status = "waiting";
      message = `在等红包恢复领取，恢复后 1 分钟内自动执行：${error.message}`;
    }
  } else
    status =
      row.outcome === "done"
        ? "done"
        : row.outcome === "failed"
          ? "failed"
          : "stopped";
  return {
    id: eventId,
    status,
    ...(row.outcome !== null && row.outcome !== "done"
      ? { reason: row.outcome }
      : {}),
    ...(message === null ? {} : { message }),
    ...(row.detail === null ? {} : { error: row.detail }),
    receivedAt: iso(row.arrivedAt),
    finishedAt: row.finishedAt === null ? null : iso(row.finishedAt),
    ...(row.kind === "users"
      ? {
          done: results.length,
          total: row.items,
          results: await itemResults(env, activityId, results, row, units),
        }
      : await runResult(env, activityId, row.runN, units)),
    hongbao: {
      status: activity.endedAt === null ? "active" : "ended",
      paused: row.pausedAt !== null || row.stoppedAt !== null,
      failuresInRow: row.failuresInRow,
      failuresToPause: FAILURES_TO_PAUSE,
      runBytesLeft: Math.max(0, EVENT_LIMITS.runBytes - row.runBytes),
    },
  };
}

type Moved = {
  added: number;
  pending: number;
  settled?: number;
  message?: string;
};

const movedOf = (
  move: { before: number; after: number; settles: number },
  message: string | null,
  units: (minor: number) => number,
): Moved => ({
  added: units(move.after - move.before),
  pending: move.settles ? 0 : units(move.after),
  ...(move.settles ? { settled: units(move.after) } : {}),
  ...(message === null ? {} : { message }),
});

/** Each item's: what it moved, or why it was not judged. */
async function itemResults(
  env: ApiBindings,
  activityId: string,
  results: ItemResult[],
  event: { items: number; outcome: EventOutcome | null },
  units: (minor: number) => number,
) {
  const { results: judged } =
    await env.DB.prepare(`SELECT j.submission_row_id AS rowId, j.message, m.before_minor AS before, m.after_minor AS after, m.settles
      FROM code_judgments j JOIN code_judgment_moves m ON m.submission_row_id = j.submission_row_id AND m.position = 0
      WHERE j.submission_row_id IN (SELECT value FROM json_each(?)) AND j.activity_id = ?`)
      .bind(
        JSON.stringify(results.flatMap(([, , , rowId]) => rowId ?? [])),
        activityId,
      )
      .all<{
        rowId: string;
        message: string | null;
        before: number;
        after: number;
        settles: number;
      }>();
  const moveOf = new Map(judged.map((move) => [move.rowId, move]));
  const told: ({
    index: number;
    id?: number;
    result: ItemCode;
  } & Partial<Moved>)[] = results.map(([index, id, code, rowId]) => {
    const move = rowId === undefined ? undefined : moveOf.get(rowId);
    const words = ITEM_WORDS[code];
    return {
      index,
      id,
      result: code,
      ...(move ? movedOf(move, move.message, units) : {}),
      ...(words === undefined ? {} : { message: words }),
    };
  });
  // Over before these had their turn.
  if (event.outcome !== null) {
    const known = new Set(results.map(([index]) => index));
    for (let index = 0; index < event.items; index += 1)
      if (!known.has(index))
        told.push({
          index,
          result: "skipped",
          ...(ITEM_WORDS.skipped ? { message: ITEM_WORDS.skipped } : {}),
        });
  }
  return told.sort((one, other) => one.index - other.index);
}

/** What the run of one about the whole 红包 did. */
async function runResult(
  env: ApiBindings,
  activityId: string,
  runN: number | null,
  units: (minor: number) => number,
) {
  if (runN === null) return {};
  const [run, moves] = await Promise.all([
    env.DB.prepare(
      `SELECT ends, state_ciphertext IS NOT NULL OR view IS NOT NULL OR notices IS NOT NULL OR reveal IS NOT NULL AS wrote
        FROM judge_wakes WHERE activity_id = ? AND n = ?`,
    )
      .bind(activityId, runN)
      .first<{ ends: number; wrote: number }>(),
    env.DB.prepare(`SELECT u.external_id AS id, m.before_minor AS before, m.after_minor AS after, m.settles, m.message
      FROM judge_wake_moves m JOIN users u ON u.id = m.user_id WHERE m.activity_id = ? AND m.n = ? ORDER BY m.position`)
      .bind(activityId, runN)
      .all<{
        id: string;
        before: number;
        after: number;
        settles: number;
        message: string | null;
      }>(),
  ]);
  const changed =
    moves.results.length > 0 || run?.ends === 1 || run?.wrote === 1;
  return {
    changed,
    ends: run?.ends === 1,
    ...(changed ? {} : { message: "没有改动" }),
    results: moves.results.map((move) => ({
      id: Number(move.id),
      ...movedOf(move, move.message, units),
    })),
  };
}
