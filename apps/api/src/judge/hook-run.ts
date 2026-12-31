// A run of a 红包 written with hooks that nobody submitted for (docs/judge-
// hooks-design.md §6): what is due in its 时间表, 加注 and what its backend
// pushed. In the 红包's line (its
// Durable Object) as wake()'s is, never beside a judgment, over the kit's own
// scenario (hook-room.ts). It goes in whole, in one batch: the run's row,
// each one it named, the money moved, the times to come; whoever it settled
// is then paid a page at a time (ledger.ts settleRun), before anything else.
import type { HookName, Json } from "../../../../kit/judge";
import {
  advanceHook,
  aloneInput,
  type HookPerson,
  type HookReading,
  type HookTimer,
  hookAnswerProblem,
  hookPlayer,
  hookSeeds,
  nextTimer,
  readHookAnswer,
} from "../../../../kit/runtime/index.mjs";
import { databaseNow } from "../activities/lifecycle";
import type { ActivityRow } from "../activities/storage";
import type { ApiBindings } from "../env";
import { inUnits, type JudgeUnit } from "../points/judge";
import { decryptString, encryptString } from "../security/crypto";
import { failureKind, SANDBOXES, stateOf } from "./claims";
import {
  finishEventStatement,
  type HongbaoEvent,
  mayRun,
  waitingHongbaoEvent,
} from "./events";
import {
  type HookRoom,
  hongbaoRecord,
  hookRoom,
  minorOf,
  readyFor,
  sameJson,
  seat,
  timerChanges,
  tooLarge,
  writeRecord,
} from "./hook-room";
import {
  ledgerClaimsOf,
  ownData,
  pendingTotal,
  poolLeft,
  settleRun,
  toldBy,
} from "./ledger";
import { judgedParams } from "./params";
import { FAILURES_TO_PAUSE } from "./pause";
import {
  refused,
  told,
  WAKE_RETRIES,
  type WakeOutcome,
  wakeData,
  wakeFetches,
} from "./run-outcome";
import {
  hookInJudge,
  NETWORK_WAIT_MS,
  WAKE_WAIT_MS,
  warmJudge,
} from "./sandbox";
import type { FetchRecord, JudgeHooks } from "./session";
import {
  codeOf,
  type JudgeRow,
  judgeData,
  type OpenedHooks,
  readSeed,
} from "./storage";
import { timerStatements, weigh } from "./timers";
import { usageStatement } from "./usage";

/** The 红包 a hook runs for, as it was just read. */
export type HookedHongbao = {
  activity: ActivityRow;
  row: JudgeRow;
  opened: OpenedHooks;
};

/** The hooks that run by themselves, everyone who takes part given to them. */
type AloneHook = Extract<
  HookName,
  | "onUserTimer"
  | "onHongbaoTimer"
  | "onHongbaoRaise"
  | "onBackendEvent"
  | "onHongbaoEnd"
>;

/** A row of the 时间表 that is due. */
type DueRow = {
  userId: string;
  kind: "hongbao" | "raise" | "user";
  key: string;
  dueAt: number;
  tries: number;
};

/** Where what a run was told besides is sealed, for the records. */
export const givenData = (activityId: string, n: number) =>
  `${judgeData(activityId, "event")}:${wakeFetches(n)}`;

/**
 * What a row may hold: D1 takes 2 MB, a run's state and what it was told
 * 0.2 MB of it. An answer has 1 MB, 1.4 sealed (HOOK_LIMITS.answerBytes).
 */
const ROW_BYTES = 1_750_000;

/** What a run weighs at least (§6), and what each one it writes to adds. */
const RUN_FLOOR = 1024;
const PERSON_FLOOR = 100;

/** One bound list's size at most: D1 takes 2 MB. */
const LIST_BYTES = 1024 * 1024;

/** `items` as JSON lists, none larger than LIST_BYTES (but for one item's). */
function listsOf(items: unknown[]) {
  const lists: string[] = [];
  let list: string[] = [];
  let size = 0;
  for (const item of items) {
    const text = JSON.stringify(item);
    const bytes = weigh(text) + 1;
    if (list.length > 0 && size + bytes > LIST_BYTES) {
      lists.push(`[${list.join(",")}]`);
      list = [];
      size = 0;
    }
    list.push(text);
    size += bytes;
  }
  if (list.length > 0) lists.push(`[${list.join(",")}]`);
  return lists;
}

/**
 * Everyone taking part and not settled, in the order they joined, as at
 * their last submission, seated in the room.
 */
async function seatEveryone(
  env: ApiBindings,
  room: HookRoom,
  activityId: string,
) {
  const { results } = await env.DB.prepare(`SELECT f.user_id AS userId,
      u.external_id AS externalId, j.username, j.display_name AS name, j.avatar_url AS avatar, j.level,
      p.judged AS attempts, p.pending_minor AS pending, p.own_state_ciphertext AS ownState
    FROM code_judgments f JOIN code_judge_people p ON p.activity_id = f.activity_id AND p.user_id = f.user_id
    JOIN users u ON u.id = f.user_id
    JOIN code_judgments j ON j.activity_id = f.activity_id AND j.user_id = f.user_id AND j.attempt = p.judged - 1
    WHERE f.activity_id = ? AND f.attempt = 0 AND p.settled_at IS NULL ORDER BY f.sequence`)
    .bind(activityId)
    .all<{
      userId: string;
      externalId: string;
      username: string;
      name: string | null;
      avatar: string | null;
      level: number | null;
      attempts: number;
      pending: number;
      ownState: string | null;
    }>();
  const states = await Promise.all(
    results.map(async ({ userId, ownState }) =>
      ownState === null
        ? null
        : (JSON.parse(
            await decryptString(
              ownState,
              env,
              ownData(activityId, userId, "state"),
            ),
          ) as Json),
    ),
  );
  for (const [index, person] of results.entries())
    seat(room, {
      userId: person.userId,
      externalId: person.externalId,
      pending: person.pending,
      settled: false,
      attempts: person.attempts,
      state: states[index] ?? null,
      user: {
        username: person.username,
        name: person.name ?? person.username,
        avatar: person.avatar,
        level: person.level as HookPerson["user"]["level"],
      },
    });
}

/**
 * Those an answer names who are not in the room: seated as settled when they
 * are, so it is told why they may not be written to.
 */
async function seatSettled(
  env: ApiBindings,
  room: HookRoom,
  activityId: string,
  reading: HookReading,
) {
  const missing = reading.others.flatMap(({ id }) =>
    room.scenario.people.has(id) ? [] : [String(id)],
  );
  if (missing.length === 0) return;
  const { results } =
    await env.DB.prepare(`SELECT u.id AS userId, u.external_id AS externalId
      FROM users u JOIN code_judge_people p ON p.activity_id = ? AND p.user_id = u.id
      WHERE u.external_id IN (SELECT value FROM json_each(?)) AND p.settled_at IS NOT NULL`)
      .bind(activityId, JSON.stringify(missing))
      .all<{ userId: string; externalId: string }>();
  for (const person of results)
    seat(room, { ...person, pending: 0, settled: true });
}

/** One run about to be made: the hook, when it was due, and what it is told of. */
export type Alone = {
  hook: AloneHook;
  dueAt: number;
  /** The rows of the 时间表 it is about: gone once it is written. */
  rows: DueRow[];
  /** What its hook is told besides (kit/judge.d.ts). */
  more: Record<string, unknown>;
  /** The same as the records keep it. */
  record: Record<string, unknown>;
  /** 后端推送: the event it is about, over once it is written. */
  event?: HongbaoEvent;
  /**
   * What only it was told, kept with it for a replay: an event goes once it
   * is done, and with it a while after the 红包 ends.
   */
  given?: Record<string, unknown>;
};

/** The event as its hook is given it (kit/judge.d.ts BackendEvent). */
export const eventInput = ({ id, type, arrivedAt, data }: HongbaoEvent) => ({
  id,
  type,
  at: arrivedAt,
  data,
});

/** Every 加注 from the `first` on, as onHongbaoRaise is given them. */
async function raisesFrom(
  env: ApiBindings,
  activityId: string,
  first: number,
  unit: JudgeUnit,
) {
  const { results } =
    await env.DB.prepare(`SELECT u.external_id AS externalId, u.username, r.amount_minor AS amount, r.created_at AS at
      FROM activity_raises r JOIN users u ON u.id = r.user_id WHERE r.activity_id = ? AND r.seq >= ? ORDER BY r.seq`)
      .bind(activityId, first)
      .all<{
        externalId: string;
        username: string;
        amount: number;
        at: number;
      }>();
  return results.map(({ externalId, username, amount, at }) => ({
    id: Number(externalId),
    username,
    amount: inUnits(amount, unit),
    at,
  }));
}

/**
 * What is due at `now`: 加注, people's timers and the 红包's own by the time
 * each waits for, in this order when it is the same (kit/runtime nextTimer):
 * a 加注 came before the minute it is told at. What its backend pushed
 * (`event`) goes after those due by then, before the rest.
 */
async function dueNow(
  env: ApiBindings,
  { scenario, unit, userOf }: HookRoom,
  activityId: string,
  now: number,
  event: HongbaoEvent | null,
): Promise<Alone | null> {
  const { results } =
    await env.DB.prepare(`SELECT user_id AS userId, kind, key, due_at AS dueAt, tries FROM judge_timers
      WHERE activity_id = ? AND enabled = 1 AND kind <> 'reminder' AND due_at <= ? ORDER BY due_at, key`)
      .bind(activityId, Math.min(now, event?.arrivedAt ?? now))
      .all<DueRow>();
  const theirs = new Map<string, DueRow[]>();
  scenario.timer = null;
  let raised: DueRow | null = null;
  for (const timer of results)
    if (timer.kind === "hongbao") scenario.timer = timer.dueAt;
    else if (timer.kind === "raise") raised = timer;
    else theirs.set(timer.userId, [...(theirs.get(timer.userId) ?? []), timer]);
  for (const [id, userId] of userOf) {
    const person = scenario.people.get(id);
    const due = theirs.get(userId);
    if (person && due)
      person.timers = due.map(({ key, dueAt }) => ({ key, at: dueAt }));
  }
  const next = nextTimer(scenario, now);
  if (raised && raised.dueAt <= (next?.at ?? raised.dueAt)) {
    const raises = await raisesFrom(env, activityId, Number(raised.key), unit);
    return {
      hook: "onHongbaoRaise",
      dueAt: raised.dueAt,
      rows: [raised],
      more: { raises },
      record: {},
      given: { raises },
    };
  }
  if (!next)
    return event
      ? {
          hook: "onBackendEvent",
          dueAt: event.arrivedAt,
          rows: [],
          more: { event: eventInput(event) },
          record: {},
          event,
          given: { event: eventInput(event) },
        }
      : null;
  if (next.hook === "onHongbaoTimer")
    return {
      hook: next.hook,
      dueAt: next.at,
      rows: results.filter(({ kind }) => kind === "hongbao"),
      more: {},
      record: {},
    };
  return {
    hook: next.hook,
    dueAt: next.at,
    rows: next.due.flatMap(
      ({ person }) => theirs.get(userOf.get(person.user.id) ?? "") ?? [],
    ),
    more: {
      timers: next.due.map(({ person, due }) => ({
        player: hookPlayer(person),
        due: due.map((timer: HookTimer) => ({ ...timer })),
      })),
    },
    record: {
      due: next.due.map(({ person, due }) => ({
        id: person.user.id,
        keys: due.map(({ key }) => key),
      })),
    },
  };
}

/** The rows of the 时间表 as one bound list. */
const rowKeys = (rows: DueRow[]) =>
  JSON.stringify(rows.map(({ userId, kind, key }) => [userId, kind, key]));
const IN_ROWS = `(user_id, kind, key) IN (SELECT json_extract(value, '$[0]'), json_extract(value, '$[1]'),
  json_extract(value, '$[2]') FROM json_each(?2))`;

/** What came of a run that failed. */
export type RunFailure = {
  kind: "threw" | "timeout" | "invalid" | "memory";
  detail: string;
  /** A timeout the runtime cut short: its sandbox holds nothing any more. */
  hung: boolean;
  now: number;
  /** Tried again by itself, whatever its kind. */
  again?: boolean;
  /** 联网: the requests it sent out. */
  fetches: number;
  networked: boolean;
};

/**
 * It failed: as wake() does (wake.ts recordWakeFailure). A timeout, one out of
 * memory, and one that had gone online or whose answer the database refused
 * (`again`) are tried again, WAKE_RETRIES times; the last of them, a throw or
 * an answer that is not one pauses the 红包. Each is kept, for its sender.
 */
async function recordRunFailure(
  env: ApiBindings,
  { activity, row }: HookedHongbao,
  run: Alone,
  failure: RunFailure,
): Promise<WakeOutcome> {
  const timeout = failure.kind === "timeout";
  const full = failure.kind === "memory";
  // As recordFailure (claims.ts): one the runtime cut short holds nothing.
  const moves = full || (timeout && !failure.hung);
  const tries = Math.max(0, ...run.rows.map((timer) => timer.tries));
  const pauses = !(timeout || full || failure.again) || tries >= WAKE_RETRIES;
  await env.DB.batch([
    env.DB.prepare(
      `UPDATE judge_timers SET tries = tries + 1 WHERE activity_id = ?1 AND ${IN_ROWS}`,
    ).bind(activity.id, rowKeys(run.rows)),
    env.DB.prepare(`INSERT INTO judge_run_failures (id, activity_id, hook, kind, detail, paused, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?)`).bind(
      crypto.randomUUID(),
      activity.id,
      run.hook,
      failure.kind,
      failure.detail.slice(0, 500),
      Number(pauses),
      failure.now,
    ),
    env.DB.prepare(`UPDATE activity_code SET
      paused_at = CASE WHEN paused_at IS NULL AND ? THEN ${databaseNow} ELSE paused_at END,
      sandbox = CASE WHEN ? THEN (sandbox + 1) % ? ELSE sandbox END, updated_at = ${databaseNow}
      WHERE activity_id = ?`).bind(
      Number(pauses),
      Number(moves),
      SANDBOXES,
      activity.id,
    ),
    usageStatement(env, {
      now: failure.now,
      fingerprint: row.fingerprint,
      fresh: row.sandbox,
      protocol: row.protocol,
      networked: failure.networked,
      userId: activity.authorId,
      activityId: activity.id,
      tries: 1,
      timeouts: Number(timeout),
      switches: Number(moves && timeout),
      fetches: failure.fetches,
    }),
  ]);
  return { kind: pauses ? "paused" : "retry" };
}

/**
 * What a backend pushed failed: rolled back, told to it, and not tried again
 * by itself. It counts with the failures of submissions, the fifth in a row
 * pausing the 红包 (claims.ts recordFailure).
 */
async function recordEventFailure(
  env: ApiBindings,
  { activity, row }: HookedHongbao,
  { hook }: Alone,
  event: HongbaoEvent,
  failure: RunFailure,
): Promise<WakeOutcome> {
  const timeout = failure.kind === "timeout";
  const moves = failure.kind === "memory" || (timeout && !failure.hung);
  const pauses = row.failuresInRow + 1 >= FAILURES_TO_PAUSE;
  await env.DB.batch([
    // Told as failed, before the pause ends whatever waits.
    finishEventStatement(env, activity.id, event.id, {
      outcome: "failed",
      detail: failure.detail,
    }),
    env.DB.prepare(`INSERT INTO judge_run_failures (id, activity_id, hook, event_id, kind, detail, paused, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)`).bind(
      crypto.randomUUID(),
      activity.id,
      hook,
      event.id,
      failure.kind,
      failure.detail.slice(0, 500),
      Number(pauses),
      failure.now,
    ),
    env.DB.prepare(`UPDATE activity_code SET failures_in_row = MIN(failures_in_row + 1, ?1),
      paused_at = CASE WHEN paused_at IS NULL AND failures_in_row + 1 >= ?1 THEN ${databaseNow} ELSE paused_at END,
      sandbox = CASE WHEN ?2 THEN (sandbox + 1) % ?3 ELSE sandbox END, updated_at = ${databaseNow}
      WHERE activity_id = ?4`).bind(
      FAILURES_TO_PAUSE,
      Number(moves),
      SANDBOXES,
      activity.id,
    ),
    usageStatement(env, {
      now: failure.now,
      fingerprint: row.fingerprint,
      fresh: row.sandbox,
      protocol: row.protocol,
      networked: failure.networked,
      userId: activity.authorId,
      activityId: activity.id,
      tries: 1,
      timeouts: Number(timeout),
      switches: Number(moves && timeout),
      fetches: failure.fetches,
    }),
  ]);
  return { kind: pauses ? "paused" : "failed" };
}

/**
 * What a run writes, in the order the guards ask for, once advanceHook moved
 * the room on by its answer. People go in as lists: 500 of them are as many
 * statements as one. Whom it settles is noted (settling_run), and paid after.
 */
export async function runStatements(
  env: ApiBindings,
  { activity, row }: HookedHongbao,
  room: HookRoom,
  run: Alone,
  input: {
    n: number;
    reading: HookReading;
    now: number;
    judgedBefore: number;
    fetches: FetchRecord[];
    networked: boolean;
  },
) {
  const ending = run.hook === "onHongbaoEnd";
  const { scenario, unit, userOf } = room;
  const { n, reading, now, fetches } = input;
  const activityId = activity.id;
  const written = reading.others;
  // As the code was given them, before its answer moves on.
  const states = written.map(
    ({ id }) => scenario.people.get(id)?.state ?? null,
  );
  const state = scenario.state;
  const { moves, ended } = advanceHook(scenario, run.hook, reading, {
    at: now,
  });
  const same = !reading.state.keep && sameJson(reading.state.value, state);
  const stateText =
    reading.state.keep || same ? null : JSON.stringify(reading.state.value);
  const view = reading.view.keep ? null : reading.view;
  const viewText = view ? JSON.stringify(view.value) : null;
  const key = String(n);
  const people = await Promise.all(
    written.map(async (write, index) => {
      const move = moves[index];
      const userId = userOf.get(write.id);
      if (!move || !userId) throw new Error("A named one has no part");
      // The database counts a text up to its first NUL: none is kept.
      const message = write.message?.replaceAll("\0", "") || null;
      const seal = (value: unknown, part: "state" | "view") =>
        encryptString(
          JSON.stringify(value),
          env,
          ownData(activityId, userId, part),
        );
      const [notice, toldLast] = toldBy(
        { notify: write.notify && message !== null, last: write.last },
        key,
      );
      // Everyone is settled after the end's: nobody by it.
      const settle = write.settle && !ending;
      return {
        userId,
        settle,
        notify: write.notify && message !== null,
        move: [
          index,
          userId,
          minorOf(write.add, unit),
          minorOf(move.before, unit),
          minorOf(move.after, unit),
          Number(settle),
          message,
          Number(write.notify && message !== null),
          Number(write.last),
        ],
        // Only what it wrote is in it: the rest stays as it was.
        own: {
          user: userId,
          ...(write.state.keep ||
          sameJson(write.state.value, states[index] ?? null)
            ? {}
            : { state: await seal(write.state.value, "state") }),
          ...(write.view.keep
            ? {}
            : {
                view:
                  write.view.value === null
                    ? null
                    : await seal(write.view.value, "view"),
              }),
          ...(write.param.keep ? {} : { link: write.param.value }),
          ...(notice === null ? {} : { notice }),
          ...(toldLast === null ? {} : { last: toldLast }),
        },
        record: {
          id: write.id,
          ...writeRecord(write, unit, states[index] ?? null, move),
        },
        announce: write.announce,
      };
    }),
  );
  const sealFetches = (records: FetchRecord[]) =>
    encryptString(
      JSON.stringify(records),
      env,
      `${judgeData(activityId, "fetches")}:${wakeFetches(n)}`,
    );
  const [
    stateCiphertext,
    runState,
    allFetches,
    ledgerCiphertext,
    givenCiphertext,
  ] = await Promise.all([
    stateText === null
      ? null
      : encryptString(stateText, env, judgeData(activityId, "state")),
    stateText === null
      ? null
      : encryptString(stateText, env, wakeData(activityId, n)),
    fetches.length === 0 ? null : sealFetches(fetches),
    encryptString(
      JSON.stringify({
        ...run.record,
        players: people.map(({ record }) => record),
        ...hongbaoRecord(reading),
        ...(same ? { sameState: true } : {}),
      }),
      env,
      `${judgeData(activityId, "ledger")}:${wakeFetches(n)}`,
    ),
    run.given === undefined
      ? null
      : encryptString(JSON.stringify(run.given), env, givenData(activityId, n)),
  ]);
  // Answers so long that the row has no room for them beside what the run
  // wrote for thousands: kept without their text, not the run refused.
  const fetchesCiphertext =
    allFetches !== null &&
    weigh(allFetches) + weigh(ledgerCiphertext) > ROW_BYTES
      ? await sealFetches(
          fetches.map(({ response: _response, ...fetched }) => fetched),
        )
      : allFetches;
  const moveLists = listsOf(people.map(({ move }) => move));
  const ownLists = listsOf(
    people.flatMap(({ own }) => (Object.keys(own).length > 1 ? [own] : [])),
  );
  const bytes =
    Math.max(
      RUN_FLOOR,
      [
        runState,
        viewText,
        fetchesCiphertext,
        ledgerCiphertext,
        givenCiphertext,
      ].reduce((sum, text) => sum + weigh(text), 0),
    ) +
    Math.max(
      PERSON_FLOOR * people.length,
      moveLists.reduce((sum, list) => sum + weigh(list), 0),
    );
  const over = ended === "judge" || ended === "empty";
  const settles = !over && people.some(({ settle }) => settle);
  const changes = timerChanges(room, reading);
  const movePeople = (way: "<" | ">") =>
    env.DB.prepare(`UPDATE code_judge_people SET pending_minor = m.after_minor FROM judge_wake_moves m
      WHERE m.activity_id = ?1 AND m.n = ?2 AND m.after_minor ${way} m.before_minor
        AND code_judge_people.activity_id = ?1 AND code_judge_people.user_id = m.user_id`).bind(
      activityId,
      n,
    );
  const statements = [
    // Ran already (a run whose answer was lost): the guard refuses it all.
    env.DB.prepare(`INSERT INTO judge_wakes (activity_id, n, hook, due_at, created_at, ran_at, judged_before, title,
        state_ciphertext, view, notices, reveal, ends, fetches_ciphertext, ledger_ciphertext, bytes, notified_at,
        event_id, given_ciphertext)
      VALUES (?1, ?2, ?3, ?4, ?5, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15, ?16, ?17, ?18)`).bind(
      activityId,
      n,
      run.hook,
      run.dueAt,
      now,
      input.judgedBefore,
      activity.title,
      runState,
      viewText,
      reading.notices,
      reading.reveal === null ? null : JSON.stringify(reading.reveal),
      Number(reading.end),
      fetchesCiphertext,
      ledgerCiphertext,
      bytes,
      people.some(({ notify }) => notify) ? null : now,
      run.event?.id ?? null,
      givenCiphertext,
    ),
    ...moveLists.map((list) =>
      env.DB.prepare(`INSERT INTO judge_wake_moves
        (activity_id, n, position, user_id, add_minor, before_minor, after_minor, settles, message, notify, last, created_at)
        SELECT ?1, ?2, json_extract(value, '$[0]'), json_extract(value, '$[1]'), json_extract(value, '$[2]'),
          json_extract(value, '$[3]'), json_extract(value, '$[4]'), json_extract(value, '$[5]'), json_extract(value, '$[6]'),
          json_extract(value, '$[7]'), json_extract(value, '$[8]'), ?3 FROM json_each(?4)`).bind(
        activityId,
        n,
        now,
        list,
      ),
    ),
    // What is taken off first, so a pool with nothing left can still be
    // shared out anew.
    ...(moveLists.length > 0 ? [movePeople("<"), movePeople(">")] : []),
    ...ownLists.map((list) =>
      env.DB.prepare(`UPDATE code_judge_people SET
        own_state_ciphertext = CASE WHEN json_type(own.value, '$.state') IS NULL THEN own_state_ciphertext ELSE json_extract(own.value, '$.state') END,
        own_view_ciphertext = CASE WHEN json_type(own.value, '$.view') IS NULL THEN own_view_ciphertext ELSE json_extract(own.value, '$.view') END,
        link = CASE WHEN json_type(own.value, '$.link') IS NULL THEN link ELSE json_extract(own.value, '$.link') END,
        notice = COALESCE(json_extract(own.value, '$.notice'), notice),
        told_last = COALESCE(json_extract(own.value, '$.last'), told_last)
      FROM json_each(?2) own
      WHERE code_judge_people.activity_id = ?1 AND code_judge_people.user_id = json_extract(own.value, '$.user')`).bind(
        activityId,
        list,
      ),
    ),
    env.DB.prepare(`UPDATE activity_code SET
      state_ciphertext = CASE WHEN ?1 THEN state_ciphertext ELSE ?2 END,
      view_summary = CASE WHEN ?3 THEN view_summary ELSE ?4 END,
      view_data = CASE WHEN ?3 THEN view_data ELSE ?5 END,
      view_at = CASE WHEN ?3 THEN view_at ELSE ?6 END,
      notices = COALESCE(?7, notices), params_shown = COALESCE(?9, params_shown), run_bytes = run_bytes + ?10,
      ${settles ? `settling_run = ${n}, ` : ""}${run.event ? "failures_in_row = 0, " : ""}${ending ? "end_ran_at = ?6, " : ""}updated_at = ${databaseNow}
      WHERE activity_id = ?8`).bind(
      Number(stateText === null),
      stateCiphertext,
      Number(view === null),
      view?.value?.summary ?? null,
      view?.value?.data === undefined ? null : JSON.stringify(view.value.data),
      now,
      reading.notices,
      activityId,
      reading.reveal === null ? null : JSON.stringify(scenario.shown),
      bytes,
    ),
    // 动态: the last line plus one, as its guard reads it.
    ...people.flatMap(({ userId, announce }) =>
      announce === undefined
        ? []
        : [
            env.DB.prepare(`INSERT INTO activity_announcements
              (activity_id, n, user_id, run_n, text, created_at)
              VALUES (?1, (SELECT COALESCE(MAX(n) + 1, 0) FROM activity_announcements WHERE activity_id = ?1), ?2, ?3, ?4, ?5)`).bind(
              activityId,
              userId,
              n,
              announce,
              now,
            ),
          ],
    ),
    usageStatement(env, {
      now,
      fingerprint: row.fingerprint,
      fresh: row.sandbox,
      protocol: row.protocol,
      networked: input.networked,
      userId: activity.authorId,
      activityId,
      tries: 1,
      fetches: fetches.length,
    }),
    // What it was told of is due no more; then what it set.
    ...(run.rows.length > 0
      ? [
          env.DB.prepare(
            `DELETE FROM judge_timers WHERE activity_id = ?1 AND ${IN_ROWS}`,
          ).bind(activityId, rowKeys(run.rows)),
        ]
      : []),
    ...(run.event
      ? [
          finishEventStatement(env, activityId, run.event.id, {
            outcome: "done",
            runN: n,
          }),
        ]
      : []),
    ...(changes ? timerStatements(env, activityId, changes, now) : []),
    // It ended the 红包: the end, last; everyone settles as 结算中.
    ...(over
      ? [
          env.DB.prepare(`UPDATE activities SET ended_at = ${databaseNow}, end_reason = ?, version = version + 1,
            updated_at = ${databaseNow} WHERE id = ? AND ended_at IS NULL`).bind(
            ended === "judge" ? "judge" : "exhausted",
            activityId,
          ),
        ]
      : []),
  ];
  return { statements, ended: over, settles };
}

/**
 * Pays whom the nth run settled, then tells of it all. Not all of them paid
 * yet: gone on with first of all as it is looked at again (waitingWake), at
 * once when it is only that there are many.
 */
export async function settleAndTell(
  env: ApiBindings,
  activity: ActivityRow,
  { n, ended, settles }: { n: number; ended: boolean; settles: boolean },
  hooks: JudgeHooks,
  due: DueRow[] = [],
): Promise<WakeOutcome> {
  if (settles)
    try {
      const { left, pointsIds } = await settleRun(env, activity, n);
      if (pointsIds.length > 0) hooks.paid?.(pointsIds);
      if (left === "waits") return { kind: "wait" };
      if (left === "some") return { kind: "ran", n, ended };
    } catch (error) {
      console.error("activity_run_settle_failed", {
        activityId: activity.id,
        n,
        errorName: error instanceof Error ? error.name : typeof error,
      });
      return { kind: "retry" };
    }
  return told(
    env,
    activity.id,
    { n, ended },
    hooks,
    due.flatMap(({ userId }) => (userId ? [userId] : [])),
  );
}

/**
 * What a run without a submission starts from, read in its turn in the line:
 * the room with everyone seated, `now`, no earlier than anything before it,
 * and which run it is to be.
 */
export async function enterRoom(env: ApiBindings, hongbao: HookedHongbao) {
  const { activity, row } = hongbao;
  const activityId = activity.id;
  const [last, left, pending, state, code, secret, params, claims] =
    await Promise.all([
      env.DB.prepare(`SELECT
        COALESCE((SELECT created_at FROM activity_raises WHERE activity_id = ?1 ORDER BY seq DESC LIMIT 1), 0) AS raisedAt,
        COALESCE((SELECT judged_at FROM code_judgments WHERE activity_id = ?1 ORDER BY sequence DESC LIMIT 1), 0) AS judgedAt,
        COALESCE((SELECT ran_at FROM judge_wakes WHERE activity_id = ?1 ORDER BY n DESC LIMIT 1), 0) AS ranAt,
        COALESCE((SELECT MAX(n) FROM judge_wakes WHERE activity_id = ?1), 0) AS runs,
        COALESCE((SELECT MAX(sequence) + 1 FROM code_judgments WHERE activity_id = ?1), 0) AS judged`)
        .bind(activityId)
        .first<{
          raisedAt: number;
          judgedAt: number;
          ranAt: number;
          runs: number;
          judged: number;
        }>(),
      poolLeft(env, activity),
      pendingTotal(env, activityId),
      stateOf(env, row),
      codeOf(env, row),
      readSeed(env, row),
      judgedParams(env, row),
      ledgerClaimsOf(env, activityId),
    ]);
  if (!last || left === null) throw new Error("A 红包's run misses its parts");
  const room = hookRoom({
    ...hongbao,
    secret,
    params,
    state: state as Json,
    left,
    pending,
    claims,
    runs: last.runs,
  });
  await seatEveryone(env, room, activityId);
  return {
    room,
    code,
    n: last.runs + 1,
    judgedBefore: last.judged,
    now: Math.max(
      Date.now(),
      last.raisedAt,
      last.judgedAt,
      last.ranAt,
      activity.endedAt ?? 0,
    ),
  };
}
export type Entered = Awaited<ReturnType<typeof enterRoom>>;

/**
 * Its code run once, 联网 as that hook may be; null when it counts for
 * nothing: the sandbox or the gateway was not there, no fault of the code.
 */
export async function callAlone(
  env: ApiBindings,
  { activity, row, opened }: HookedHongbao,
  { room: { scenario }, code, now }: Entered,
  { hook, more }: Pick<Alone, "hook" | "more">,
  hooks: JudgeHooks,
) {
  const network = opened.network?.[hook] ?? null;
  const online = network ? hooks.network : undefined;
  if (network && !online) return null;
  const sandbox = {
    code,
    fingerprint: row.fingerprint,
    fresh: row.sandbox,
    protocol: row.protocol,
    ...(network && online
      ? {
          network: {
            mode: "live" as const,
            list: network,
            activityId: activity.id,
            outbound: online.outbound(activity.id, network),
          },
        }
      : opened.network
        ? { network: { mode: "none" as const, elsewhere: true as const } }
        : {}),
  };
  const seeds = hookSeeds(scenario, hook);
  const asked = aloneInput(scenario, hook, { now, ...more });
  await warmJudge(env, { ...sandbox, hooks: true });
  const session = online?.start();
  let fetches: FetchRecord[] = [];
  let outcome: Awaited<ReturnType<typeof hookInJudge>>;
  try {
    outcome = await hookInJudge(
      env,
      {
        ...sandbox,
        ...(session
          ? {
              timer: session.deadline(WAKE_WAIT_MS, NETWORK_WAIT_MS, {
                hooks: true,
              }),
            }
          : {}),
      },
      { name: hook, input: asked, seeds },
    );
    if (session) fetches = await session.close();
  } finally {
    online?.end();
  }
  if (session?.broken) return null;
  if ("failure" in outcome) {
    const { failure, detail } = outcome;
    if (failure === "unavailable" || failure === "load") return null;
    return {
      failure: {
        kind: failureKind(failure as Parameters<typeof failureKind>[0]),
        detail,
        hung: outcome.hung === true,
      },
      fetches,
      networked: network !== null,
    };
  }
  return { answer: outcome.answer, fetches, networked: network !== null };
}

/** Why an answer read may not be taken after all, in words, or null. */
export async function answerProblem(
  env: ApiBindings,
  hongbao: HookedHongbao,
  { room, now }: Entered,
  { hook, rows }: Pick<Alone, "hook" | "rows">,
  reading: HookReading,
) {
  const { scenario, unit, userOf } = room;
  await seatSettled(env, room, hongbao.activity.id, reading);
  await readyFor(env, room, hongbao, reading, new Set());
  // Those it was told of are due no more, whatever its answer sets anew.
  const ran = new Set(rows.map(({ userId, key }) => `${userId}:${key}`));
  if (hook === "onUserTimer")
    for (const [id, userId] of userOf) {
      const person = scenario.people.get(id);
      if (person && person.timers.length > 0)
        person.timers = person.timers.filter(
          ({ key }) => !ran.has(`${userId}:${key}`),
        );
    }
  const large = tooLarge(reading, unit);
  return large
    ? `${hook} 的返回：${large}`
    : hookAnswerProblem(scenario, hook, reading, { now });
}

/**
 * The nth run's batch. `written`: it is in, also when only its answer was
 * lost; `refused`: the database's rules would not have it, in its words;
 * else nothing is known, and it is tried again.
 */
export async function writeRun(
  env: ApiBindings,
  activityId: string,
  n: number,
  statements: D1PreparedStatement[],
): Promise<
  | { written: { ended: boolean; settles: boolean } | true }
  | { refused: string }
  | null
> {
  try {
    await env.DB.batch(statements);
    return { written: true };
  } catch (error) {
    const written =
      await env.DB.prepare(`SELECT EXISTS(SELECT 1 FROM judge_wakes WHERE activity_id = a.id AND n = ?2) AS ran,
          a.ended_at IS NOT NULL AS ended, c.settling_run IS NOT NULL AS settles
        FROM activities a JOIN activity_code c ON c.activity_id = a.id WHERE a.id = ?1`)
        .bind(activityId, n)
        .first<{ ran: number; ended: number; settles: number }>()
        .catch(() => null);
    if (written?.ran === 1)
      return {
        written: {
          ended: written.ended === 1,
          settles: written.settles === 1,
        },
      };
    console.error("activity_wake_write_failed", {
      activityId,
      n,
      errorName: error instanceof Error ? error.name : typeof error,
      refused: refused(error),
    });
    return written?.ran === 0 && refused(error)
      ? { refused: String(error) }
      : null;
  }
}

/**
 * Runs what is due in a 红包's 时间表, or what its backend pushed (runWake,
 * which looked whether it may run now), one hook once: what is still due
 * after it runs next, at once.
 * Throws only when it could not even be looked at.
 */
export async function runDueHook(
  env: ApiBindings,
  hongbao: HookedHongbao,
  hooks: JudgeHooks,
): Promise<WakeOutcome> {
  const { activity, row, opened } = hongbao;
  const activityId = activity.id;
  if (row.settlingRun !== null)
    return settleAndTell(
      env,
      activity,
      { n: row.settlingRun, ended: false, settles: true },
      hooks,
    );
  const [entered, event] = await Promise.all([
    enterRoom(env, hongbao),
    opened.names.includes("onBackendEvent")
      ? waitingHongbaoEvent(env, activityId)
      : null,
  ]);
  const { room, n, now, judgedBefore } = entered;
  // Past its deadline while it was read: what is left is its end's, at once.
  const deadline = activity.deadline ?? 0;
  if (now >= deadline) return { kind: "early", at: deadline };
  const run = await dueNow(env, room, activityId, now, event);
  if (!run) return { kind: "none" };
  if (run.event) {
    const going = await mayRun(env, { activityId, ...run.event });
    if (going.go === "wait") return { kind: "wait" };
    // The event waits as it is, for its end to be told of (endedEvents).
    if (going.go === "over" && going.outcome === "ended")
      return { kind: "early", at: deadline };
    if (going.go === "over") {
      await finishEventStatement(env, activityId, run.event.id, {
        outcome: going.outcome,
      }).run();
      return { kind: "failed" };
    }
  }
  const ran = await callAlone(env, hongbao, entered, run, hooks);
  if (!ran) return { kind: "retry" };
  const { fetches, networked } = ran;
  const failing = async (
    failure: Pick<RunFailure, "kind" | "detail"> &
      Partial<Pick<RunFailure, "hung" | "again">>,
  ) => {
    const noted = {
      hung: false,
      again: fetches.length > 0,
      ...failure,
      now,
      fetches: fetches.length,
      networked,
    };
    const failed = run.event
      ? await recordEventFailure(env, hongbao, run, run.event, noted)
      : await recordRunFailure(env, hongbao, run, noted);
    if (failed.kind === "paused") hooks.paused?.();
    return failed;
  };
  if (ran.failure) return failing(ran.failure);
  const reading = readHookAnswer(ran.answer, run.hook);
  if ("error" in reading)
    return failing({ kind: "invalid", detail: reading.error.detail });
  const problem = await answerProblem(env, hongbao, entered, run, reading);
  if (problem) return failing({ kind: "invalid", detail: problem });

  const { statements, ended, settles } = await runStatements(
    env,
    hongbao,
    room,
    run,
    { n, reading, now, judgedBefore, fetches, networked },
  );
  const wrote = await writeRun(env, activityId, n, statements);
  if (!wrote) return { kind: "retry" };
  if ("refused" in wrote)
    return failing({
      kind: "invalid",
      detail: `网站没能写下 ${run.hook} 的结果：${wrote.refused}`,
      again: true,
    });
  // Its answer lost: gone on with as it was written.
  const came = wrote.written === true ? { ended, settles } : wrote.written;
  return settleAndTell(env, activity, { n, ...came }, hooks, run.rows);
}
