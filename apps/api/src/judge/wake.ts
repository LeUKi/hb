// 到点执行 (docs/judge-wake-design.md §2): when a protocol 5 红包's time
// comes, its code's wake() runs by itself, nobody having submitted. It is
// given everyone judged and not settled, and what it answers goes in as a
// judgment's does: in one batch, the money moved by kit/runtime/ledger.mjs,
// the database's guards checking it. One waits at a time (judge_wakes); its
// Durable Object keeps the time and the line (durable-objects.ts), so
// nothing here runs beside a judgment.

import { type LdcActivityInput, maxEachOf } from "@hb/contracts";
import type {
  Json,
  JudgeRecords,
  Params,
  WakeAnswer,
  WakeInput,
  WakeOther,
} from "../../../../kit/judge";
import {
  LEDGER_PROTOCOL,
  moveMoney,
  type RevealedRows,
  readWake,
  revealRows,
  type WakeReading,
  wakeOthersProblem,
  wakeSeed,
  wakeTime,
} from "../../../../kit/runtime/index.mjs";
import { assertTakesClaims } from "../activities/claim-service";
import { ActivityError } from "../activities/errors";
import { databaseNow, refreshActivityLifecycle } from "../activities/lifecycle";
import { activityStatus } from "../activities/service";
import { type ActivityRow, findActivity } from "../activities/storage";
import type { ApiBindings } from "../env";
import { sendWakeNotices } from "../notices/wake";
import { judgeUnitOf, minorFromJudge, wakeForJudge } from "../points/judge";
import { readPlatformControls } from "../runtime/controls";
import { inMaintenanceMode } from "../runtime/maintenance-mode";
import { decryptString, encryptString } from "../security/crypto";
import { SANDBOXES, stateOf } from "./claims";
import { ledgerHongbao, ownData, pendingTotal, poolLeft } from "./ledger";
import { declarationsFor, judgedParams } from "./params";
import {
  NETWORK_WAIT_MS,
  WAKE_WAIT_MS,
  wakeInJudge,
  warmJudge,
} from "./sandbox";
import type { FetchRecord, JudgeHooks } from "./session";
import {
  codeOf,
  fetchesOf,
  findJudgeRow,
  type JudgeRow,
  judgeData,
  networkOf,
  readSeed,
} from "./storage";
import { usageStatement } from "./usage";

/** Timeouts past this many tries pause it (§2.4): five more are given. */
const WAKE_RETRIES = 5;

/** The time a 红包 waits for: its nth, due at. */
export type WaitingWake = {
  n: number;
  dueAt: number;
  tries: number;
  deadline: number;
};

/**
 * How one attempt came out. `none`: nothing waits here any more (it ran, it
 * failed, the 红包 is over, paused or stopped). `early`: not due before
 * `at`. `wait`: the 红包 takes no claims now (§2.3), looked at again in a
 * minute. `retry`: not the code's fault, or a timeout with tries left
 * (§2.4). `paused`: this failure paused the 红包.
 */
export type WakeOutcome =
  | { kind: "none" }
  | { kind: "early"; at: number }
  | { kind: "wait" }
  | { kind: "retry" }
  | { kind: "paused" }
  | { kind: "ran"; n: number; ended: boolean };

/**
 * What waits in a 红包 that can still run it; null when nothing does: past
 * its deadline too, whether or not its end is written yet.
 */
export function waitingWake(env: ApiBindings, activityId: string) {
  return env.DB.prepare(`SELECT w.n, w.due_at AS dueAt, w.tries, a.deadline FROM judge_wakes w
      JOIN activities a ON a.id = w.activity_id JOIN activity_code c ON c.activity_id = w.activity_id
    WHERE w.activity_id = ? AND w.ran_at IS NULL AND w.failure IS NULL AND a.ended_at IS NULL
      AND a.deadline > ? AND c.paused_at IS NULL AND c.stopped_at IS NULL`)
    .bind(activityId, Date.now())
    .first<WaitingWake>();
}

/** The nth is to run at `dueAt` (kit/runtime wakeTime): the row that waits. */
export function wakeStatement(
  env: ApiBindings,
  activityId: string,
  wake: { n: number; dueAt: number; now: number },
) {
  return env.DB.prepare(
    "INSERT INTO judge_wakes (activity_id, n, due_at, created_at) VALUES (?, ?, ?, ?)",
  ).bind(activityId, wake.n, wake.dueAt, wake.now);
}

/** Where a wake's own copy of the shared state is sealed, for the records. */
export const wakeData = (activityId: string, n: number) =>
  `${judgeData(activityId, "state")}:wake:${n}`;

/** A wake's requests are sealed as a judgment's (fetchesOf), by this. */
const wakeFetches = (n: number) => `wake:${n}`;

type Player = {
  userId: string;
  id: number;
  username: string;
  pending: number;
  state: Json;
};

/**
 * Everyone judged here and not settled, first judged first (§1), named as
 * at their last judgment, each with the state the code keeps for them.
 */
async function playersOf(
  env: ApiBindings,
  activityId: string,
): Promise<Player[]> {
  const rows = await env.DB.prepare(`SELECT f.user_id AS userId,
      u.external_id AS externalId, j.username, p.pending_minor AS pending, p.own_state_ciphertext AS ownState
    FROM code_judgments f JOIN code_judge_people p ON p.activity_id = f.activity_id AND p.user_id = f.user_id
    JOIN users u ON u.id = f.user_id
    JOIN code_judgments j ON j.activity_id = f.activity_id AND j.user_id = f.user_id AND j.attempt = p.judged - 1
    WHERE f.activity_id = ? AND f.attempt = 0 AND p.settled_at IS NULL ORDER BY f.sequence`)
    .bind(activityId)
    .all<{
      userId: string;
      externalId: string;
      username: string;
      pending: number;
      ownState: string | null;
    }>();
  return Promise.all(
    rows.results.map(async (row) => ({
      userId: row.userId,
      id: Number(row.externalId),
      username: row.username,
      pending: row.pending,
      state:
        row.ownState === null
          ? null
          : (JSON.parse(
              await decryptString(
                row.ownState,
                env,
                ownData(activityId, row.userId, "state"),
              ),
            ) as Json),
    })),
  );
}

/**
 * Every 到点执行 that ran, in order, each answer as the code wrote it, for
 * 下载 and a replay (§3); `inSteps`: 分 in the unit the code counts in.
 */
export async function wakesOf(
  env: ApiBindings,
  activityId: string,
  inSteps: (minor: number) => number,
): Promise<NonNullable<JudgeRecords["wakes"]>> {
  const [ran, moves] = await Promise.all([
    env.DB.prepare(`SELECT n, due_at AS dueAt, ran_at AS at, judged_before AS after, title,
        state_ciphertext AS stateCiphertext, view, wake_at AS wakeAt, notices, reveal, ends,
        fetches_ciphertext AS fetchesCiphertext
      FROM judge_wakes WHERE activity_id = ? AND ran_at IS NOT NULL ORDER BY n`)
      .bind(activityId)
      .all<{
        n: number;
        dueAt: number;
        at: number;
        after: number;
        title: string;
        stateCiphertext: string | null;
        view: string | null;
        wakeAt: number | null;
        notices: number | null;
        reveal: string | null;
        ends: number;
        fetchesCiphertext: string | null;
      }>(),
    env.DB.prepare(`SELECT m.n, u.external_id AS externalId, m.add_minor AS added, m.message, m.notify, m.last
      FROM judge_wake_moves m JOIN users u ON u.id = m.user_id WHERE m.activity_id = ? ORDER BY m.n, m.position`)
      .bind(activityId)
      .all<{
        n: number;
        externalId: string;
        added: number;
        message: string | null;
        notify: number;
        last: number;
      }>(),
  ]);
  const others = new Map<number, WakeOther[]>();
  for (const move of moves.results)
    others.set(move.n, [
      ...(others.get(move.n) ?? []),
      {
        id: Number(move.externalId),
        ...(move.added !== 0 ? { add: inSteps(move.added) } : {}),
        ...(move.message !== null ? { message: move.message } : {}),
        ...(move.notify === 1 ? { notify: true } : {}),
        ...(move.last === 1 ? { last: true } : {}),
      },
    ]);
  return Promise.all(
    ran.results.map(async (wake) => {
      const theirs = others.get(wake.n);
      const fetches = await fetchesOf(
        env,
        activityId,
        wakeFetches(wake.n),
        wake.fetchesCiphertext,
      );
      return {
        n: wake.n,
        dueAt: wake.dueAt,
        at: wake.at,
        after: wake.after,
        title: wake.title,
        answer: {
          ...(wake.stateCiphertext !== null
            ? {
                state: JSON.parse(
                  await decryptString(
                    wake.stateCiphertext,
                    env,
                    wakeData(activityId, wake.n),
                  ),
                ) as Json,
              }
            : {}),
          ...(wake.view !== null
            ? { view: JSON.parse(wake.view) as WakeAnswer["view"] }
            : {}),
          ...(theirs ? { others: theirs } : {}),
          ...(wake.wakeAt !== null ? { wakeAt: wake.wakeAt } : {}),
          ...(wake.notices !== null ? { notices: wake.notices } : {}),
          ...(wake.reveal !== null
            ? { reveal: JSON.parse(wake.reveal) as WakeAnswer["reveal"] }
            : {}),
          ...(wake.ends === 1 ? { end: true } : {}),
        },
        ...(fetches.length > 0 ? { fetches } : {}),
      };
    }),
  );
}

/** Whether it takes claims now, whoever makes them (§2.3). */
async function takesClaims(env: ApiBindings, activity: ActivityRow) {
  if (inMaintenanceMode(env)) return false;
  try {
    await assertTakesClaims(env, activity, await readPlatformControls(env));
    return true;
  } catch (error) {
    if (error instanceof ActivityError) return false;
    throw error;
  }
}

/**
 * 先公开几行 (§7.1): the rows shown from this wake on, never fewer than
 * before; undefined when it said nothing of them.
 */
async function shownBy(
  env: ApiBindings,
  activity: ActivityRow,
  row: JudgeRow,
  params: Params,
  asked: WakeReading["reveal"],
): Promise<{ shown?: RevealedRows | null } | { invalid: string }> {
  if (asked === null) return {};
  const declarations = await declarationsFor(env, activity.authorId, row);
  const revealed = revealRows(
    declarations?.params ?? [],
    params,
    row.paramsShown === null
      ? null
      : (JSON.parse(row.paramsShown) as RevealedRows),
    asked,
  );
  return "error" in revealed
    ? { invalid: `wake 的 ${revealed.error}` }
    : revealed;
}

/** wake()'s answer read and in 分, or what is wrong with it. */
function answered(
  raw: unknown,
  players: Player[],
  unit: ReturnType<typeof judgeUnitOf>,
): { reading: WakeReading } | { invalid: string } {
  const read = readWake(raw);
  if ("error" in read) return { invalid: read.error.detail };
  const problem = wakeOthersProblem(read.others, players);
  if (problem) return { invalid: problem };
  const others: WakeReading["others"] = [];
  for (const [index, other] of read.others.entries()) {
    const add = minorFromJudge(other.add, unit);
    if (add === null)
      return {
        invalid: `wake 的 others 第 ${index + 1} 项（${other.id}）的 add 太大`,
      };
    others.push({ ...other, add });
  }
  return { reading: { ...read, others } };
}

/** The database's own rules refused it: it will again, not a lost link. */
const refused = (error: unknown) =>
  /SQLITE_CONSTRAINT|SQLITE_TOOBIG|constraint failed|too big/i.test(
    String(error),
  );

/**
 * wake() failed: a timeout moves to the next sandbox and is tried again,
 * WAKE_RETRIES times, as does one out of memory, which every 红包 of this
 * code in that sandbox shares, and as is one whose answer the database refused
 * or that had gone online (`again`): what it asked may answer next time. The
 * last of them, a throw or an answer that is not one pauses the 红包 at once
 * (§2.4), the reason kept with the wake.
 */
async function recordWakeFailure(
  env: ApiBindings,
  activity: ActivityRow,
  row: JudgeRow,
  wake: WaitingWake,
  failure: {
    kind: "threw" | "timeout" | "invalid" | "memory";
    detail: string;
    hung: boolean;
    now: number;
    again?: boolean;
    /** 联网: the requests it sent out. */
    fetches: number;
  },
): Promise<WakeOutcome> {
  const timeout = failure.kind === "timeout";
  const full = failure.kind === "memory";
  // As recordFailure (claims.ts): one the runtime cut short holds nothing.
  const moves = full || (timeout && !failure.hung);
  const pauses =
    !(timeout || full || failure.again) || wake.tries >= WAKE_RETRIES;
  await env.DB.batch([
    env.DB.prepare(`UPDATE judge_wakes SET tries = tries + 1, failure = ?, failure_detail = ?
      WHERE activity_id = ? AND n = ? AND ran_at IS NULL AND failure IS NULL`).bind(
      pauses ? failure.kind : null,
      pauses ? failure.detail.slice(0, 500) : null,
      activity.id,
      wake.n,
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
      networked: row.network !== null,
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
 * What a wake writes (§2.6), in the order the guards ask for: its row, each
 * one it named, their pending — what is taken off first, so a pool with
 * nothing left can still be shared out anew — the shared state, view, rows
 * shown and 微通知, then the next one to wait for or the end. The people go
 * in as one JSON list and are moved by one statement each way: 500 of them
 * are as many statements as one.
 */
async function wakeStatements(
  env: ApiBindings,
  input: {
    activity: ActivityRow;
    row: JudgeRow;
    wake: WaitingWake;
    reading: WakeReading;
    /** The rows shown from here on (shownBy); as before when absent. */
    shown?: RevealedRows | null;
    players: Player[];
    unclaimed: number;
    judgedBefore: number;
    now: number;
    /** 联网: its requests, as the gateway kept them. */
    fetches: FetchRecord[];
  },
) {
  const { activity, row, wake, reading, now, fetches } = input;
  const activityId = activity.id;
  const byId = new Map(input.players.map((player) => [player.id, player]));
  const named = reading.others.map((other) => {
    const player = byId.get(other.id);
    if (!player) throw new Error("A named other has no part");
    return { other, player };
  });
  // 每人上限 (docs/payout-cap-design.md §1): no one's pending past it.
  const maxEach = maxEachOf(
    (JSON.parse(activity.config) as LdcActivityInput).money,
  );
  const moved = moveMoney(
    input.unclaimed,
    named.map(({ other, player }) => ({
      id: other.id,
      pending: player.pending,
      add: other.add,
    })),
    maxEach ?? undefined,
  );
  const moves = named.map(({ other, player }, index) => {
    // The database counts a text up to its first NUL: none is kept.
    const message = other.message?.replaceAll("\0", "") || null;
    return [
      player.userId,
      other.add,
      moved.moves[index]?.before ?? 0,
      moved.moves[index]?.after ?? 0,
      message,
      Number(other.notify && message !== null),
      Number(other.last),
    ];
  });
  const ended = reading.end ? "judge" : moved.unclaimed === 0 ? "empty" : null;
  const next = ended
    ? null
    : wakeTime(reading.wakeAt, {
        now,
        endsAt: activity.deadline ?? 0,
        n: wake.n + 1,
      });
  const stateText = reading.state.keep
    ? null
    : JSON.stringify(reading.state.value);
  const view = reading.view.keep ? null : reading.view;
  const seal = (text: string | null, data: string) =>
    text === null ? null : encryptString(text, env, data);
  const [stateCiphertext, wakeState, fetchesCiphertext] = await Promise.all([
    seal(stateText, judgeData(activityId, "state")),
    seal(stateText, wakeData(activityId, wake.n)),
    seal(
      fetches.length === 0 ? null : JSON.stringify(fetches),
      `${judgeData(activityId, "fetches")}:${wakeFetches(wake.n)}`,
    ),
  ]);
  const movePeople = (way: "<" | ">") =>
    env.DB.prepare(`UPDATE code_judge_people SET pending_minor = m.after_minor FROM judge_wake_moves m
      WHERE m.activity_id = ?1 AND m.n = ?2 AND m.after_minor ${way} m.before_minor
        AND code_judge_people.activity_id = ?1 AND code_judge_people.user_id = m.user_id`).bind(
      activityId,
      wake.n,
    );
  const statements = [
    // Ran already (a run whose answer was lost): the guard refuses it all.
    env.DB.prepare(`UPDATE judge_wakes SET ran_at = ?, judged_before = ?, title = ?, state_ciphertext = ?,
      view = ?, wake_at = ?, notices = ?, reveal = ?, ends = ?, fetches_ciphertext = ?
      WHERE activity_id = ? AND n = ?`).bind(
      now,
      input.judgedBefore,
      activity.title,
      wakeState,
      view ? JSON.stringify(view.value) : null,
      reading.wakeAt,
      reading.notices,
      reading.reveal === null ? null : JSON.stringify(reading.reveal),
      Number(reading.end),
      fetchesCiphertext,
      activityId,
      wake.n,
    ),
    ...(moves.length > 0
      ? [
          env.DB.prepare(`INSERT INTO judge_wake_moves
            (activity_id, n, position, user_id, add_minor, before_minor, after_minor, message, notify, last, created_at)
            SELECT ?1, ?2, key, json_extract(value, '$[0]'), json_extract(value, '$[1]'), json_extract(value, '$[2]'),
              json_extract(value, '$[3]'), json_extract(value, '$[4]'), json_extract(value, '$[5]'), json_extract(value, '$[6]'), ?3
            FROM json_each(?4)`).bind(
            activityId,
            wake.n,
            now,
            JSON.stringify(moves),
          ),
          movePeople("<"),
          movePeople(">"),
        ]
      : []),
    env.DB.prepare(`UPDATE activity_code SET
      state_ciphertext = CASE WHEN ?1 THEN state_ciphertext ELSE ?2 END,
      view_summary = CASE WHEN ?3 THEN view_summary ELSE ?4 END,
      view_data = CASE WHEN ?3 THEN view_data ELSE ?5 END,
      view_at = CASE WHEN ?3 THEN view_at ELSE ?6 END,
      notices = COALESCE(?7, notices), params_shown = COALESCE(?9, params_shown), updated_at = ${databaseNow}
      WHERE activity_id = ?8`).bind(
      Number(stateText === null),
      stateCiphertext,
      Number(view === null),
      view?.value?.summary ?? null,
      view?.value?.data === undefined ? null : JSON.stringify(view.value.data),
      now,
      reading.notices,
      activityId,
      input.shown ? JSON.stringify(input.shown) : null,
    ),
    usageStatement(env, {
      now,
      fingerprint: row.fingerprint,
      fresh: row.sandbox,
      protocol: row.protocol,
      networked: row.network !== null,
      userId: activity.authorId,
      activityId,
      tries: 1,
      fetches: fetches.length,
    }),
    ...(next === null
      ? []
      : [wakeStatement(env, activityId, { n: wake.n + 1, dueAt: next, now })]),
    // It ended the 红包: the end, last; everyone settles as 结算中.
    ...(ended
      ? [
          env.DB.prepare(`UPDATE activities SET ended_at = ${databaseNow}, end_reason = ?, version = version + 1,
            updated_at = ${databaseNow} WHERE id = ? AND ended_at IS NULL`).bind(
            ended === "judge" ? "judge" : "exhausted",
            activityId,
          ),
        ]
      : []),
  ];
  return { statements, ended: ended !== null };
}

/** Whom the nth wake moved or spoke to, as written. */
async function movedBy(env: ApiBindings, activityId: string, n: number) {
  const rows = await env.DB.prepare(
    "SELECT user_id AS userId FROM judge_wake_moves WHERE activity_id = ? AND n = ? ORDER BY position",
  )
    .bind(activityId, n)
    .all<{ userId: string }>();
  return rows.results.map((row) => row.userId);
}

/** Once written: its end, everyone's pages, then its 微通知 (§2.6, §4). */
async function told(
  env: ApiBindings,
  activityId: string,
  ran: { n: number; ended: boolean },
  hooks: JudgeHooks,
): Promise<WakeOutcome> {
  if (ran.ended)
    try {
      await refreshActivityLifecycle(env, activityId);
    } catch {
      // The end is written: the rest of 结算中 is the 5-minute sweep's too.
      console.error("activity_wake_settle_failed", { activityId });
    } finally {
      hooks.ended?.();
    }
  hooks.woke?.();
  const moved = await movedBy(env, activityId, ran.n).catch(() => []);
  if (moved.length > 0) hooks.moved?.(moved);
  try {
    await sendWakeNotices(env, activityId, ran.n);
  } catch {
    // Left untold (notified_at): the cron's to make good.
    console.error("activity_wake_notices_failed", { activityId, n: ran.n });
  }
  return { kind: "ran", ...ran };
}

/**
 * Runs the wake this 红包 waits for, if it is due and may run now, and
 * writes what it answered. In the 红包's line (its Durable Object), never
 * beside a judgment or a 加注: `now` is no earlier than the last of either
 * (§2.2). A 联网 红包's goes out as its judgments do (claims.ts), its
 * requests kept with it. Throws only when it could not even be looked at.
 */
export async function runWake(
  env: ApiBindings,
  activityId: string,
  hooks: JudgeHooks = {},
): Promise<WakeOutcome> {
  const [activity, row, wake] = await Promise.all([
    findActivity(env, activityId),
    findJudgeRow(env, activityId),
    waitingWake(env, activityId),
  ]);
  if (
    !activity ||
    !wake ||
    !row?.seedCiphertext ||
    row.protocol < LEDGER_PROTOCOL ||
    activityStatus(activity) !== "active"
  )
    return { kind: "none" };
  if (Date.now() < wake.dueAt) return { kind: "early", at: wake.dueAt };
  if (!(await takesClaims(env, activity))) return { kind: "wait" };
  const network = networkOf(row);
  const online = network ? hooks.network : undefined;
  if (network && !online) return { kind: "retry" };

  const [facts, remaining, pending, players, state, code, secret, params] =
    await Promise.all([
      env.DB.prepare(`SELECT
        (SELECT created_at FROM activity_raises WHERE activity_id = ?1 ORDER BY seq DESC LIMIT 1) AS raisedAt,
        (SELECT judged_at FROM code_judgments WHERE activity_id = ?1 ORDER BY sequence DESC LIMIT 1) AS judgedAt,
        (SELECT COALESCE(MAX(sequence) + 1, 0) FROM code_judgments WHERE activity_id = ?1) AS judged`)
        .bind(activityId)
        .first<{
          raisedAt: number | null;
          judgedAt: number | null;
          judged: number;
        }>(),
      poolLeft(env, activity),
      pendingTotal(env, activityId),
      playersOf(env, activityId),
      stateOf(env, row),
      codeOf(env, row),
      readSeed(env, row),
      judgedParams(env, row),
    ]);
  if (!facts || remaining === null)
    throw new Error("A 到点执行 is missing its parts");
  const now = Math.max(
    Date.now(),
    wake.dueAt,
    facts.raisedAt ?? 0,
    facts.judgedAt ?? 0,
  );
  if (now >= (activity.deadline ?? 0)) return { kind: "none" };

  const unit = judgeUnitOf(activity);
  const { hongbao } = ledgerHongbao(
    activity,
    remaining,
    pending,
    activity.claimedCount,
  );
  const run = {
    code,
    fingerprint: row.fingerprint,
    fresh: row.sandbox,
    protocol: row.protocol,
    ...(network && online
      ? {
          network: {
            mode: "live" as const,
            list: network,
            activityId,
            outbound: online.outbound(activityId, network),
          },
        }
      : {}),
  };
  const input = {
    state,
    params,
    now,
    hongbao,
    players: players.map(({ id, username, pending: theirs, state: own }) => ({
      id,
      username,
      pending: theirs,
      state: own,
    })),
  } as WakeInput;
  await warmJudge(env, run);
  const session = online?.start();
  let fetches: FetchRecord[] = [];
  let outcome: Awaited<ReturnType<typeof wakeInJudge>>;
  try {
    outcome = await wakeInJudge(
      env,
      {
        ...run,
        ...(session
          ? { timer: session.deadline(WAKE_WAIT_MS, NETWORK_WAIT_MS) }
          : {}),
      },
      {
        input: wakeForJudge(input, unit),
        // Paid so far: as many as have a share (settlementStatements).
        settled: activity.claimedCount,
        seed: wakeSeed(activityId, secret, wake.n),
      },
    );
    if (session) fetches = await session.close();
  } finally {
    online?.end();
  }
  // The gateway failed on one of its requests: it counts for nothing.
  if (session?.broken) return { kind: "retry" };
  if (
    "failure" in outcome &&
    (outcome.failure === "unavailable" || outcome.failure === "load")
  )
    return { kind: "retry" };
  const heard =
    "failure" in outcome ? null : answered(outcome.answer, players, unit);
  const rows =
    heard && "reading" in heard
      ? await shownBy(env, activity, row, params, heard.reading.reveal)
      : {};
  const read = "invalid" in rows ? rows : heard;
  if (!read || "invalid" in read) {
    const failed = await recordWakeFailure(env, activity, row, wake, {
      ...("failure" in outcome
        ? {
            kind:
              outcome.failure === "no-judge"
                ? "invalid"
                : (outcome.failure as "threw" | "timeout" | "invalid"),
            detail: outcome.detail,
            hung: outcome.hung === true,
          }
        : {
            kind: "invalid",
            detail: read && "invalid" in read ? read.invalid : "",
            hung: false,
          }),
      now,
      again: fetches.length > 0,
      fetches: fetches.length,
    });
    if (failed.kind === "paused") hooks.paused?.();
    return failed;
  }
  const { statements, ended } = await wakeStatements(env, {
    activity,
    row,
    wake,
    reading: read.reading,
    ...("shown" in rows ? { shown: rows.shown } : {}),
    players,
    unclaimed: remaining - pending,
    judgedBefore: facts.judged,
    now,
    fetches,
  });
  try {
    await env.DB.batch(statements);
  } catch (error) {
    // Written, its answer lost: gone on with as it was written.
    const written =
      await env.DB.prepare(`SELECT w.ran_at IS NOT NULL AS ran, a.ended_at IS NOT NULL AS ended
      FROM judge_wakes w JOIN activities a ON a.id = w.activity_id WHERE w.activity_id = ? AND w.n = ?`)
        .bind(activityId, wake.n)
        .first<{ ran: number; ended: number }>()
        .catch(() => null);
    if (written?.ran === 1)
      return told(
        env,
        activityId,
        { n: wake.n, ended: written.ended === 1 },
        hooks,
      );
    console.error("activity_wake_write_failed", {
      activityId,
      n: wake.n,
      errorName: error instanceof Error ? error.name : typeof error,
      refused: refused(error),
    });
    if (written?.ran !== 0 || !refused(error)) return { kind: "retry" };
    const failed = await recordWakeFailure(env, activity, row, wake, {
      kind: "invalid",
      detail: `网站没能写下 wake 的结果：${String(error)}`,
      hung: false,
      now,
      again: true,
      fetches: fetches.length,
    });
    if (failed.kind === "paused") hooks.paused?.();
    return failed;
  }
  return told(env, activityId, { n: wake.n, ended }, hooks);
}
