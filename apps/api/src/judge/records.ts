// A 代码判定红包's 出错记录, for its sender only (docs/programmable-hongbao-
// design.md §6, redesign/07 §6): the judgments the code failed. The full
// records are record-file.ts's; what each claim typed and both amounts are
// in the roster (claim-queries.ts).
import type { CodeFailureList, JudgeRunHook } from "@hb/contracts";
import { ActivityError } from "../activities/errors";
import { ownedActivity } from "../activities/storage";
import type { ApiBindings } from "../env";
import { FAILURES_TO_PAUSE } from "./pause";
import { hostOf, latestFailures } from "./record-views";
import { SEALED_DETAIL, sealedNow } from "./sealed";
import { findJudgeRow } from "./storage";

export async function ownedCode(
  env: ApiBindings,
  activityId: string,
  authorId: string,
) {
  const activity = await ownedActivity(env, activityId, authorId);
  if (activity.participationMode !== "code")
    throw new ActivityError(
      404,
      "NOT_CODE_HONGBAO",
      "这个红包不是代码判定红包。",
    );
  return activity;
}

/** 出错记录: the latest fifty, and where the count to a pause stands. */
export async function listFailures(
  env: ApiBindings,
  activityId: string,
  authorId: string,
): Promise<CodeFailureList> {
  const activity = await ownedCode(env, activityId, authorId);
  const [failures, judge, closed] = await Promise.all([
    latestFailures(env, activityId, 50),
    findJudgeRow(env, activityId),
    sealedNow(env, activity),
  ]);
  return {
    items: failures.map((row) => ({
      at: new Date(row.at).toISOString(),
      kind: row.kind,
      // 封票 (docs/judge-wake-design.md §5): it may quote what was typed.
      detail: closed ? SEALED_DETAIL : row.detail,
      user:
        row.userId === null
          ? null
          : {
              username: row.username,
              displayName: row.displayName,
              avatarUrl: row.avatarUrl,
            },
      ...(row.userId === null ? { hook: row.hook as JudgeRunHook } : {}),
      ...hostOf(row.backend),
    })),
    failuresInRow: judge?.failuresInRow ?? 0,
    failuresToPause: FAILURES_TO_PAUSE,
    pausedAt:
      judge?.pausedAt == null ? null : new Date(judge.pausedAt).toISOString(),
  };
}
