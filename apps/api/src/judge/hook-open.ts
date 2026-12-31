// onHongbaoOpen (docs/judge-hooks-design.md §2): the first run of a 红包
// written with hooks, once as it opens, nobody there yet and nothing online.
import {
  type JudgeDeclarations,
  type JudgeParams,
  type LdcActivityInput,
  ldcTotalMinor,
} from "@hb/contracts";
import type { Json } from "../../../../kit/judge";
import { runHook, startHookScenario } from "../../../../kit/runtime/index.mjs";
import { ActivityError } from "../activities/errors";
import { databaseNow } from "../activities/lifecycle";
import type { ActivityRow } from "../activities/storage";
import type { ApiBindings } from "../env";
import { inUnits, judgeUnitOf, unitsOf } from "../points/judge";
import { encryptString } from "../security/crypto";
import { type AskOutcome, askedTwice, hookInJudge, mayPass } from "./sandbox";
import {
  type JudgeRow,
  judgeData,
  type OpenedHooks,
  readCode,
} from "./storage";
import { hongbaoTimerStatement } from "./timers";
import { usageStatement } from "./usage";

/**
 * Opening refused for what its code did as it opened (docs/judge-page-
 * design.md §2), or, as JUDGE_UNAVAILABLE, for want of its answer: a
 * 定时开放 tries again.
 */
export function setupFailedError(
  detail: string,
  code: "JUDGE_SETUP_FAILED" | "JUDGE_UNAVAILABLE" = "JUDGE_SETUP_FAILED",
) {
  return new ActivityError(
    409,
    code,
    `判定器开放时出错：${detail}，草稿已保存。`,
  );
}

/**
 * Runs it and returns what goes in after the opening's UPDATE: the shared
 * state and view, how many 微通知 a newcomer sets aside, the rows shown
 * already of what is 结束后公开, when onHongbaoTimer first runs, and for the
 * records what it answered. Nothing when the code does not export it.
 */
export async function openingHook(
  env: ApiBindings,
  activity: ActivityRow,
  judge: JudgeRow,
  input: {
    protocol: number;
    hooks: OpenedHooks;
    declarations: JudgeDeclarations | null;
    params: JudgeParams;
    config: LdcActivityInput;
    secret: string;
    commitment: string;
    now: number;
    deadline: number;
  },
): Promise<D1PreparedStatement[]> {
  const { hooks, now, protocol } = input;
  if (!hooks.names.includes("onHongbaoOpen")) return [];
  const code = await readCode(env, activity.id);
  await usageStatement(env, {
    now,
    fingerprint: judge.fingerprint,
    fresh: 0,
    protocol,
    userId: activity.authorId,
    tries: 1,
  }).run();
  const unit = judgeUnitOf(activity);
  const scenario = startHookScenario({
    hooks: hooks.names,
    hongbao: {
      title: activity.title,
      total: inUnits(ldcTotalMinor(input.config), unit),
      openedAt: now,
      endsAt: input.deadline,
      units: unitsOf(unit),
    },
    params: input.params,
    hongbaoId: activity.id,
    secret: input.secret,
    declared: input.declarations?.params ?? [],
  });
  const ran = await runHook<AskOutcome>(
    scenario,
    "onHongbaoOpen",
    { at: now },
    (name, asked, seeds) =>
      askedTwice(() =>
        hookInJudge(
          env,
          {
            code,
            fingerprint: judge.fingerprint,
            fresh: 0,
            protocol,
            // 联网 is for the runs after: said so, should it try.
            ...(hooks.network === null
              ? {}
              : { network: { mode: "none", elsewhere: true } as const }),
          },
          { name, input: asked, seeds },
        ),
      ),
  );
  if ("refused" in ran) throw new Error("An opening 红包 is over");
  if ("failure" in ran.answer)
    throw setupFailedError(
      ran.answer.detail,
      mayPass(ran.answer) ? "JUDGE_UNAVAILABLE" : undefined,
    );
  const { reading } = ran;
  if (!reading) throw new Error("onHongbaoOpen answered nothing to read");
  if ("error" in reading) throw setupFailedError(reading.error.detail);
  const view = reading.view.keep ? undefined : reading.view.value;
  const record = {
    at: now,
    title: activity.title,
    hook: "onHongbaoOpen",
    ...(reading.state.keep ? {} : { state: reading.state.value }),
    ...(reading.view.keep ? {} : { view: reading.view.value }),
    // As written, for a replay to compare: when it runs is its row's.
    ...(reading.timer.keep ? {} : { timer: reading.timer.value }),
    ...(reading.notices === null ? {} : { notices: reading.notices }),
    ...(reading.reveal === null ? {} : { reveal: reading.reveal }),
  };
  const seal = (value: Json, part: "state" | "setup") =>
    encryptString(JSON.stringify(value), env, judgeData(activity.id, part));
  const opened =
    env.DB.prepare(`UPDATE activity_code SET state_ciphertext = ?1, view_summary = ?2, view_data = ?3,
      view_at = ?4, setup_ciphertext = ?5, notices = COALESCE(?8, notices), params_shown = ?9, updated_at = ${databaseNow}
    WHERE activity_id = ?6 AND seed_commitment = ?7`).bind(
      reading.state.keep ? null : await seal(reading.state.value, "state"),
      view?.summary ?? null,
      view?.data === undefined ? null : JSON.stringify(view.data),
      view === undefined ? null : now,
      await seal(record as Json, "setup"),
      activity.id,
      input.commitment,
      reading.notices,
      scenario.shown === null ? null : JSON.stringify(scenario.shown),
    );
  return scenario.timer === null
    ? [opened]
    : [opened, hongbaoTimerStatement(env, activity.id, scenario.timer, now)];
}
