// The 微通知 a 红包 asks a newcomer to set aside, so its 判定器 can tell them
// at its times (docs/judge-wake-design.md §4): asked as they first submit,
// before it waits its turn (judge/claims.ts). Enough of them agreed to and
// there, or they cannot take part; with 微通知 or this kind off, nobody is
// asked and nobody told.

import { type JudgeNoticesNeeded, miniPermitForKey } from "@hb/contracts";
import { ActivityError } from "../activities/errors";
import { activityStatus } from "../activities/service";
import { findActivity } from "../activities/storage";
import type { ApiBindings } from "../env";
import { findJudgeRow, type JudgeRow } from "../judge/storage";
import { LAPSING_MS, readMiniSettings, reservePermits, setAside } from "./mini";

/** One set aside for this has to be good for as long: its times are to come. */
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

/** How many it asks a newcomer for now; 0 while 微通知 or this kind is off. */
export async function noticesAsked(
  env: ApiBindings,
  row: Pick<JudgeRow, "notices">,
) {
  if (row.notices === 0) return 0;
  const { noticesOn, kinds } = await readMiniSettings(env);
  return noticesOn && kinds.judge ? row.notices : 0;
}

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

/**
 * Where someone stands with `need`: those set aside for this 红包 already
 * count whenever they lapse, 可用 only those that last.
 */
async function standing(
  env: ApiBindings,
  activityId: string,
  userId: string,
  need: number,
  now: number,
) {
  const { reserved, free, fit } = await setAside(
    env,
    userId,
    miniPermitForKey({ kind: "judge", id: activityId }),
    now + JUDGE_LASTING_MS,
    now,
  );
  const usable = reserved + fit;
  return {
    asked: { need, usable, missing: Math.max(0, need - usable) },
    reserved,
    free,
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
  row: Pick<JudgeRow, "activityId" | "notices">,
  userId: string,
  agreed = 0,
): Promise<(() => Promise<void>) | null> {
  const need = await noticesAsked(env, row);
  const { activityId } = row;
  if (!need || (await judgedHere(env, activityId, userId))) return null;
  const check = async () => {
    const { asked, reserved } = await standing(
      env,
      activityId,
      userId,
      need,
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
    await reservePermits(
      env,
      userId,
      miniPermitForKey({ kind: "judge", id: activityId }),
      need,
      now + JUDGE_LASTING_MS,
      now,
    ).run();
    // Used or lapsed since they were counted: none was set aside.
    const { asked, done } = await check();
    if (!done) throw new JudgeNoticesError(asked);
  };
}

/**
 * The same as a page asks before they submit, or counts again as they add
 * some: null when it asks none of them.
 */
export async function judgeNoticesOf(
  env: ApiBindings,
  activityId: string,
  userId: string | null,
  now = Date.now(),
) {
  const [activity, row] = await Promise.all([
    findActivity(env, activityId),
    findJudgeRow(env, activityId),
  ]);
  if (
    !userId ||
    !row ||
    !activity ||
    activityStatus(activity, now) !== "active"
  )
    return null;
  const need = await noticesAsked(env, row);
  if (!need || (await judgedHere(env, activityId, userId))) return null;
  return standing(env, activityId, userId, need, now);
}
