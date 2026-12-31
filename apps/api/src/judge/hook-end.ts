// onHongbaoEnd (docs/judge-hooks-design.md §8): run once a 红包 is over by its
// deadline or its sender, before anyone is settled, in its line as every run
// is. What it answers goes in whole; then, or once it failed or could not be
// run for END_GIVEN_UP_MS, everyone is settled by what they have pending.
import {
  canRetryEnd,
  closeHookScenario,
  readHookAnswer,
} from "../../../../kit/runtime/index.mjs";
import { refreshActivityLifecycle } from "../activities/lifecycle";
import { findActivity } from "../activities/storage";
import type { ApiBindings } from "../env";
import { inMaintenanceMode } from "../runtime/maintenance-mode";
import { SANDBOXES } from "./claims";
import {
  END_GIVEN_UP_MS,
  END_LOST_RUNS,
  type EndReason,
  endWaits,
} from "./ending";
import { endedEventStatements, endedEvents } from "./events";
import {
  type Alone,
  answerProblem,
  callAlone,
  enterRoom,
  eventInput,
  type HookedHongbao,
  type RunFailure,
  runStatements,
  settleAndTell,
  writeRun,
} from "./hook-run";
import { settlingPaused } from "./ledger";
import { settleAll, told, type WakeOutcome } from "./run-outcome";
import type { JudgeHooks } from "./session";
import { usageStatement } from "./usage";

const HOOK = "onHongbaoEnd";

/** A run of it that wrote nothing, as its 判定器's use counts it. */
const usedStatement = (
  env: ApiBindings,
  { activity, row }: HookedHongbao,
  used: Pick<RunFailure, "now" | "fetches" | "networked"> & {
    timeouts?: number;
    switches?: number;
  },
) =>
  usageStatement(env, {
    fingerprint: row.fingerprint,
    fresh: row.sandbox,
    protocol: row.protocol,
    userId: activity.authorId,
    activityId: activity.id,
    tries: 1,
    ...used,
  });

/**
 * It came to nothing: kept for its sender, and not tried again (§8): there is
 * no later time to pause for, and nobody is paid while it is waited for.
 */
async function recordEndFailure(
  env: ApiBindings,
  hongbao: HookedHongbao,
  failure: Omit<RunFailure, "again">,
  hooks: JudgeHooks,
): Promise<WakeOutcome> {
  const { activity } = hongbao;
  const timeout = failure.kind === "timeout";
  const moves = failure.kind === "memory" || (timeout && !failure.hung);
  await env.DB.batch([
    env.DB.prepare(`INSERT INTO judge_run_failures (id, activity_id, hook, kind, detail, paused, created_at)
      VALUES (?, ?, ?, ?, ?, 0, ?)`).bind(
      crypto.randomUUID(),
      activity.id,
      HOOK,
      failure.kind,
      failure.detail.slice(0, 500),
      failure.now,
    ),
    env.DB.prepare(`UPDATE activity_code SET end_ran_at = ?1, updated_at = ?1,
      sandbox = CASE WHEN ?2 THEN (sandbox + 1) % ?3 ELSE sandbox END WHERE activity_id = ?4`).bind(
      failure.now,
      Number(moves),
      SANDBOXES,
      activity.id,
    ),
    ...endedEventStatements(env, activity.id, null),
    usedStatement(env, hongbao, {
      ...failure,
      timeouts: Number(timeout),
      switches: Number(moves && timeout),
    }),
  ]);
  await settleAll(env, activity.id, hooks);
  return { kind: "failed" };
}

/** What it took to be tried is not counted from before it was held up. */
const forgetTries = (env: ApiBindings, activityId: string) =>
  env.DB.prepare(
    "UPDATE activity_code SET end_first_at = NULL, end_next_at = NULL WHERE activity_id = ? AND end_first_at IS NOT NULL",
  )
    .bind(activityId)
    .run();

/** So many of the last runs of it began and never came to an end. */
export type LostRuns = { runs: number; lastAt: number };

/** What came of it before, as the 红包's object keeps it (runDueWake). */
export type BeforeEnding = {
  /** 维护模式 kept its object from running since it was last tried. */
  held?: boolean;
  lost?: LostRuns | undefined;
};

/** Runs it, if it is due and may (runWake, which looked at the time). */
export async function runEnding(
  env: ApiBindings,
  found: HookedHongbao,
  hooks: JudgeHooks,
  { held = false, lost }: BeforeEnding = {},
): Promise<WakeOutcome> {
  if (inMaintenanceMode(env)) return { kind: "wait" };
  let { activity } = found;
  const activityId = activity.id;
  if (activity.endedAt === null) {
    // Its deadline: written now, and everyone's pages say 结算中.
    await refreshActivityLifecycle(env, activityId);
    const ended = await findActivity(env, activityId);
    if (!ended || ended.endedAt === null) return { kind: "retry" };
    activity = ended;
    hooks.woke?.();
  }
  const hongbao = { ...found, activity };
  const { row } = hongbao;
  const reason = endWaits(activity, row);
  if (reason === null) return { kind: "none" };
  // Nobody is settled while the 站长 has claims paused: nor is it run, and
  // its time starts over after.
  if (await settlingPaused(env, activity)) {
    await forgetTries(env, activityId);
    return { kind: "wait" };
  }
  // Whom the run before the end settled are paid first.
  if (row.settlingRun !== null)
    return settleAndTell(
      env,
      activity,
      { n: row.settlingRun, ended: false, settles: true },
      hooks,
    );
  const firstAt = (held ? null : row.endFirstAt) ?? Date.now();
  if (firstAt !== row.endFirstAt)
    await env.DB.prepare(
      "UPDATE activity_code SET end_first_at = ?, end_next_at = NULL WHERE activity_id = ?",
    )
      .bind(firstAt, activityId)
      .run();
  // Run after run took the object down with it, as thousands of people's data
  // may take more memory than one has, the last of them past its time: the
  // next would too. Nothing read here or in what follows is as large. Lost
  // before that, it may have been to anything, and is tried in earnest again.
  if (
    lost &&
    lost.runs >= END_LOST_RUNS &&
    lost.lastAt - firstAt >= END_GIVEN_UP_MS
  )
    return recordEndFailure(
      env,
      hongbao,
      {
        kind: "memory",
        detail: `${HOOK} 连着 ${lost.runs} 次都没能跑完，多半是参加的人多、每个人的数据又大，内存不够。按已有的待结算金额结算。`,
        hung: false,
        now: Date.now(),
        fetches: 0,
        networked: false,
      },
      hooks,
    );
  // Tried once more however long it was away; then it is given up.
  const outcome = await tryEnding(env, hongbao, reason, firstAt, hooks).catch(
    (error): WakeOutcome => {
      console.error("activity_end_run_failed", {
        activityId,
        errorName: error instanceof Error ? error.name : typeof error,
      });
      return { kind: "retry" };
    },
  );
  const now = Date.now();
  if (outcome.kind !== "retry" || now - firstAt < END_GIVEN_UP_MS)
    return outcome;
  return recordEndFailure(
    env,
    hongbao,
    {
      kind: "timeout",
      detail: `红包站这边出了故障，${END_GIVEN_UP_MS / 60_000} 分钟里都没能执行 ${HOOK}，按已有的待结算金额结算。`,
      hung: true,
      now,
      fetches: 0,
      networked: false,
    },
    hooks,
  );
}

/** One run of it; `retry` when it came to nothing for no fault of its code. */
async function tryEnding(
  env: ApiBindings,
  hongbao: HookedHongbao,
  reason: EndReason,
  firstAt: number,
  hooks: JudgeHooks,
): Promise<WakeOutcome> {
  const { activity } = hongbao;
  const activityId = activity.id;
  const [entered, events] = await Promise.all([
    enterRoom(env, hongbao),
    endedEvents(env, activityId),
  ]);
  const { room, n, now, judgedBefore } = entered;
  const { scenario } = room;
  closeHookScenario(scenario, reason, activity.endedAt ?? now);
  if (scenario.ending) scenario.ending.firstRunAt = firstAt;
  const canRetry = canRetryEnd(scenario, now);
  const given = { reason, events: events.map(eventInput), canRetry };
  const run: Alone = {
    hook: HOOK,
    dueAt: activity.endedAt ?? now,
    rows: [],
    more: given,
    record: {},
    given,
  };
  const ran = await callAlone(env, hongbao, entered, run, hooks);
  if (!ran) return { kind: "retry" };
  const used = {
    now,
    fetches: ran.fetches.length,
    networked: ran.networked,
  };
  const failing = (failure: Pick<RunFailure, "kind" | "detail" | "hung">) =>
    recordEndFailure(env, hongbao, { ...failure, ...used }, hooks);
  const invalid = (detail: string) =>
    failing({ kind: "invalid", detail, hung: false });
  if (ran.failure) {
    const { kind, hung } = ran.failure;
    const givenUp = Date.now() - firstAt >= END_GIVEN_UP_MS;
    // Out of memory, or of time without being cut short for going round in
    // circles: another sandbox may well do it, as onHongbaoTimer is given one.
    if (givenUp || !(kind === "memory" || (kind === "timeout" && !hung)))
      return failing(ran.failure);
    const timeout = Number(kind === "timeout");
    await env.DB.batch([
      env.DB.prepare(
        "UPDATE activity_code SET sandbox = (sandbox + 1) % ? WHERE activity_id = ?",
      ).bind(SANDBOXES, activityId),
      usedStatement(env, hongbao, {
        ...used,
        timeouts: timeout,
        switches: timeout,
      }),
    ]);
    return { kind: "retry" };
  }
  const reading = readHookAnswer(ran.answer, HOOK, { canRetry });
  if ("error" in reading) return invalid(reading.error.detail);
  if (reading.retryAfter !== null) {
    await env.DB.batch([
      env.DB.prepare(
        "UPDATE activity_code SET end_next_at = ? WHERE activity_id = ?",
      ).bind(Date.now() + reading.retryAfter * 1000, activityId),
      usedStatement(env, hongbao, used),
    ]);
    return { kind: "later" };
  }
  const problem = await answerProblem(env, hongbao, entered, run, reading);
  if (problem) return invalid(problem);

  const { statements } = await runStatements(env, hongbao, room, run, {
    n,
    reading,
    now,
    judgedBefore,
    fetches: ran.fetches,
    networked: ran.networked,
  });
  const wrote = await writeRun(env, activityId, n, [
    ...statements,
    ...endedEventStatements(env, activityId, { n, events }),
  ]);
  if (!wrote) return { kind: "retry" };
  if ("refused" in wrote)
    return invalid(`网站没能写下 ${HOOK} 的结果：${wrote.refused}`);
  return told(env, activityId, { n, ended: true }, hooks);
}
