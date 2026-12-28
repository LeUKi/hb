// 封票 (docs/judge-wake-design.md §5): until a 封票红包 is over its sender
// sees who submitted, when and what it moved, never what others submitted
// or what the code answered them, nor why it failed (a thrown message may
// quote either). Theirs they do see; once over, everything as ever.
import type { JudgeDeclarations, JudgeRecordRow } from "@hb/contracts";
import type { ActivityRow } from "../activities/storage";
import type { ApiBindings } from "../env";
import { isOver } from "./public";
import { findJudgeRow } from "./storage";

/** In place of a failure's own words while it is closed. */
export const SEALED_DETAIL = "封票，红包结束后才能看到具体原因。";

/**
 * Closed to its sender now. Over is what reveals the code and the seed
 * (public.ts): nothing can be submitted from there on.
 */
export async function sealedNow(env: ApiBindings, activity: ActivityRow) {
  if (activity.participationMode !== "code" || isOver(activity)) return false;
  return (await findJudgeRow(env, activity.id))?.sealed === true;
}

/** A 判定记录 row as its sender may read it while it is closed. */
export function sealedRecord(
  row: JudgeRecordRow,
  authorId: string,
  /** Whose record it is in, when it is one person's. */
  personId?: string,
): JudgeRecordRow {
  // What it said to them is theirs to read in their own record only.
  const theirs = personId === authorId;
  switch (row.kind) {
    case "failed":
      return { ...row, detail: SEALED_DETAIL };
    case "judged": {
      if (row.user.id === authorId) return row;
      const { input: _input, message: _message, ...kept } = row;
      return kept;
    }
    case "moved": {
      if (theirs) return row;
      const { message: _message, ...kept } = row;
      return kept;
    }
    case "wake": {
      const { message, detail, ...kept } = row;
      return {
        ...kept,
        ...(theirs && message !== undefined ? { message } : {}),
        ...(detail !== undefined ? { detail: SEALED_DETAIL } : {}),
      };
    }
  }
}

/**
 * Someone but its sender judged (`activities` in the query around it, which
 * holds its author_id): from there on the sender may not stop it.
 */
export const OTHERS_JUDGED = `EXISTS(SELECT 1 FROM code_judge_people others
  WHERE others.activity_id = activities.id AND others.user_id <> activities.author_id)`;

/**
 * A 封票红包 its sender may not stop: others are in and its code runs.
 * Paused by its code's failures, or stopped by the 站长, it may.
 */
export const SEALED_IN_PLAY = `EXISTS(SELECT 1 FROM activity_code closed
  WHERE closed.activity_id = activities.id AND closed.sealed = 1
    AND closed.paused_at IS NULL AND closed.stopped_at IS NULL) AND ${OTHERS_JUDGED}`;

export async function sealedInPlay(env: ApiBindings, activityId: string) {
  return (
    (await env.DB.prepare(
      `SELECT 1 FROM activities WHERE id = ? AND ${SEALED_IN_PLAY}`,
    )
      .bind(activityId)
      .first()) !== null
  );
}

/**
 * Judged before in a 封票红包: a 黑名单 or a level changed since keeps no
 * one out halfway. Asked only of someone about to be turned away.
 */
export async function judgedInSealed(
  env: ApiBindings,
  activity: ActivityRow,
  userId: string,
) {
  if (activity.participationMode !== "code") return false;
  return (
    (await env.DB.prepare(
      `SELECT 1 FROM activity_code c JOIN code_judge_people p ON p.activity_id = c.activity_id
        WHERE c.activity_id = ? AND c.sealed = 1 AND p.user_id = ?`,
    )
      .bind(activity.id, userId)
      .first()) !== null
  );
}

/**
 * What a 封票 判定器 may not declare: its code going online, or a page
 * its sender picks, tells what was submitted. The kit's own check says the
 * page's; here for a deploy or an opening whatever checked it before.
 */
export function sealedProblems(
  declarations: JudgeDeclarations | null,
  networked: boolean,
) {
  const meta = declarations?.meta;
  if (!meta?.sealed) return [];
  return [
    ...(networked
      ? ["meta.sealed：封票的判定器不能联网，不能同时导出 network"]
      : []),
    ...(meta.page !== undefined && typeof meta.page !== "string"
      ? ["meta.sealed：封票的判定器，meta.page 要写死一个网址"]
      : []),
  ];
}
