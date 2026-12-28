// 参与名单 for the 附带网页, hb.people() (docs/judge-wake-design.md §6):
// everyone a 代码判定红包's code has judged, by when they first were, as the
// code itself is told of them (submission.user). Public as 挑战 is
// (challengers.ts), and nothing of what they typed or were told.
import { JUDGE_PEOPLE_PAGE, type JudgePeoplePage } from "@hb/contracts";
import { givenName } from "../../../../kit/runtime/index.mjs";
import { activityNotFound } from "../activities/errors";
import { findActivity } from "../activities/storage";
import type { ApiBindings } from "../env";

/** Before the first of them: their sequences run from 0. */
const START = -1;

/** ?after=, a page's `cursor` given back; null when it is not one. */
export function readPeopleCursor(value: string | undefined): number | null {
  if (value === undefined) return START;
  return /^(-1|0|[1-9]\d{0,8})$/.test(value) ? Number(value) : null;
}

/**
 * The next of them after `after`, a first judgment's sequence. Judgments
 * are never taken back nor moved, so what a page said stays so, and only
 * newcomers follow it. The index holds first judgments alone and in this
 * order: a page reads its own rows, however many there are of the rest.
 */
export async function judgedPeople(
  env: ApiBindings,
  activityId: string,
  after: number,
  /** A page's people; fewer in a test. */
  size = JUDGE_PEOPLE_PAGE,
): Promise<JudgePeoplePage> {
  const activity = await findActivity(env, activityId);
  if (
    !activity ||
    activity.openedAt === null ||
    activity.participationMode !== "code"
  )
    activityNotFound();
  const { results } = await env.DB.prepare(
    `SELECT j.sequence, u.external_id AS externalId,
        COALESCE(NULLIF(u.display_name, ''), u.username) AS name, u.avatar_url AS avatar,
        j.user_id = ? AS sender
      FROM code_judgments j INDEXED BY code_judgments_first_idx JOIN users u ON u.id = j.user_id
      WHERE j.activity_id = ? AND j.attempt = 0 AND j.sequence > ?
      ORDER BY j.sequence LIMIT ?`,
  )
    .bind(activity.authorId, activityId, after, size + 1)
    .all<{
      sequence: number;
      externalId: string;
      name: string;
      avatar: string | null;
      sender: number;
    }>();
  const rows = results.slice(0, size);
  return {
    items: rows.map((row) => ({
      id: Number(row.externalId),
      name: givenName(row.name),
      avatar: row.avatar,
      ...(row.sender === 1 ? { sender: true as const } : {}),
    })),
    cursor: rows.at(-1)?.sequence ?? after,
    more: results.length > rows.length,
  };
}
