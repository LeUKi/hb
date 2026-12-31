// 我的记录 (docs/redesign/05-hongbao.md §3; multi-prize §4.1): a claimant's
// own judged submissions on a 代码判定红包, what they typed and what the code
// said, to look back on, and once it is over what its requests got back
// (联网, §9.4); on protocol 5 also others' judgments that moved them, whose
// and what it told them, and the 到点执行 that did (docs/judge-wake-design.md
// §3). Never what anyone else typed.
import {
  formatSignedAmount,
  type JudgeNote,
  type JudgeRunHook,
  type MyJudgment,
  type MyJudgmentList,
} from "@hb/contracts";
import { attemptAssociatedData } from "../activities/claim-service";
import { activityNotFound } from "../activities/errors";
import { findActivity } from "../activities/storage";
import type { ApiBindings } from "../env";
import { decryptString } from "../security/crypto";
import { isOver } from "./public";
import { hostOf } from "./record-views";
import { fetchesOf } from "./storage";

export const MY_JUDGMENTS_PAGE = 20;

/** A 到点执行's place: after a judgment written at the same time. */
const WAKE_POSITION = 99;

/** Where a page ended: its time, place in the judgment and the row. */
export type MyJudgmentCursor = { at: number; position: number; rowId: string };

export function myJudgmentCursor(cursor: string): MyJudgmentCursor | null {
  const found = /^(\d{1,15})-(\d{1,2})-([\w-]{1,64})$/.exec(cursor);
  return found
    ? {
        at: Number(found[1]),
        position: Number(found[2]),
        rowId: found[3] ?? "",
      }
    : null;
}

export async function myJudgments(
  env: ApiBindings,
  activityId: string,
  userId: string,
  /** Older than this one (the cursor). */
  before: MyJudgmentCursor | null,
): Promise<MyJudgmentList> {
  const activity = await findActivity(env, activityId);
  if (
    !activity ||
    activity.openedAt === null ||
    activity.participationMode !== "code"
  )
    activityNotFound();
  // Their own judgments and others' moves on them (protocol 5), by time.
  // Each half takes its own page off its own index (migration 0075) and
  // the two are merged, so a page reads about 2 × 21 rows, not all the
  // player's judgments and moves sorted; it is read again after every
  // judgment (sweep 2026-11-21). The halves never share a row (position 0,
  // or above it); `judged_at <= ?3` only repeats what the cursor implies,
  // so the index can seek to it. A third is the 到点执行 that moved or
  // spoke to them, off their own index too.
  const [found, total] = await Promise.all([
    env.DB.prepare(`SELECT * FROM (
        SELECT * FROM (SELECT j.submission_row_id AS rowId, 0 AS position, j.judged_at AS at, j.attempt,
          NULL AS wake, NULL AS byName, j.paid_minor AS paid, j.note, j.message, e.ciphertext,
          j.fetches_ciphertext AS fetchesCiphertext,
          m.before_minor AS moveBefore, m.after_minor AS moveAfter, m.settles AS moveSettles, j.hook
        FROM code_judgments j JOIN attempt_events e ON e.submission_row_id = j.submission_row_id
        LEFT JOIN code_judgment_moves m ON m.submission_row_id = j.submission_row_id AND m.position = 0
        WHERE j.activity_id = ?1 AND j.user_id = ?2
          AND j.judged_at <= ?3 AND (j.judged_at, 0, j.submission_row_id) < (?3, ?4, ?5)
        ORDER BY j.judged_at DESC, j.submission_row_id DESC LIMIT ?6)
        UNION ALL
        SELECT * FROM (SELECT m.submission_row_id, m.position, m.created_at, j.attempt,
          NULL, COALESCE(NULLIF(u.display_name, ''), j.username), NULL, NULL, m.message, NULL, NULL,
          m.before_minor, m.after_minor, m.settles, NULL
        FROM code_judgment_moves m JOIN code_judgments j ON j.submission_row_id = m.submission_row_id
        LEFT JOIN users u ON u.id = j.user_id
        WHERE m.activity_id = ?1 AND m.user_id = ?2 AND m.position > 0
          AND (m.created_at, m.position, m.submission_row_id) < (?3, ?4, ?5)
        ORDER BY m.created_at DESC, m.position DESC, m.submission_row_id DESC LIMIT ?6)
        UNION ALL
        SELECT * FROM (SELECT 'wake-' || m.n, ${WAKE_POSITION}, m.created_at, NULL,
          m.n, NULL, NULL, NULL, m.message, NULL, NULL,
          m.before_minor, m.after_minor, m.settles,
          (SELECT w.hook FROM judge_wakes w WHERE w.activity_id = m.activity_id AND w.n = m.n)
        FROM judge_wake_moves m
        WHERE m.activity_id = ?1 AND m.user_id = ?2 AND (m.after_minor <> m.before_minor OR m.message IS NOT NULL OR m.settles = 1)
          AND (m.created_at, ${WAKE_POSITION}, 'wake-' || m.n) < (?3, ?4, ?5)
        ORDER BY m.n DESC LIMIT ?6)
      ) WHERE (at, position, rowId) < (?3, ?4, ?5)
      ORDER BY at DESC, position DESC, rowId DESC LIMIT ?6`)
      .bind(
        activityId,
        userId,
        before?.at ?? Number.MAX_SAFE_INTEGER,
        before?.position ?? 0,
        before?.rowId ?? "",
        MY_JUDGMENTS_PAGE + 1,
      )
      .all<{
        rowId: string;
        position: number;
        at: number;
        attempt: number | null;
        /** Which 到点执行; null for a judgment. */
        wake: number | null;
        byName: string | null;
        paid: number | null;
        note: JudgeNote | null;
        message: string | null;
        ciphertext: string | null;
        fetchesCiphertext: string | null;
        moveBefore: number | null;
        moveAfter: number | null;
        moveSettles: number | null;
        /** Written with hooks: which it ran. */
        hook: string | null;
      }>(),
    // Attempts run 0, 1, 2… with none removed (code_judgments_insert_guard,
    // code_judgments_no_delete), so the last one plus one is their count:
    // one index entry read, not one per judgment. Others' moves are counted
    // off their own partial index (migration 0075).
    env.DB.prepare(
      `SELECT (SELECT COALESCE(MAX(attempt) + 1, 0) FROM code_judgments WHERE activity_id = ?1 AND user_id = ?2) AS attempts,
        (SELECT json_extract(hooks, '$.backend') FROM activity_code WHERE activity_id = ?1) AS backend,
        (SELECT COUNT(*) FROM code_judgment_moves WHERE activity_id = ?1 AND user_id = ?2 AND position > 0)
          + (SELECT COUNT(*) FROM judge_wake_moves WHERE activity_id = ?1 AND user_id = ?2
            AND (after_minor <> before_minor OR message IS NOT NULL OR settles = 1)) AS moves`,
    )
      .bind(activityId, userId)
      .first<{ attempts: number; moves: number; backend: string | null }>(),
  ]);
  const rows = found.results.slice(0, MY_JUDGMENTS_PAGE);
  // What came back, not what was asked (it may hold the sender's token).
  const over = isOver(activity);
  const answersOf = async (row: (typeof rows)[number]) =>
    (await fetchesOf(env, activityId, row.rowId, row.fetchesCiphertext)).map(
      (fetched) => ({
        host: new URL(fetched.url).hostname,
        ...(fetched.status !== undefined ? { status: fetched.status } : {}),
        ...(fetched.response !== undefined
          ? { response: fetched.response }
          : {}),
        ...(fetched.error ? { error: fetched.error } : {}),
      }),
    );
  // Protocol 5: what it moved, and how much when it settled them with money.
  const movedOf = (before: number, after: number, settles: boolean) => ({
    moved: {
      added: formatSignedAmount(after - before),
      pending: formatSignedAmount(after),
      settled: settles,
    },
    ...(settles && after > 0 ? { amount: formatSignedAmount(after) } : {}),
  });
  // A backend's doing says whose (the 红包 opened with one at most).
  const by = (hook: string | null) =>
    hook === "onBackendUserEvent" || hook === "onBackendEvent"
      ? hostOf(total?.backend ?? null)
      : {};
  const items = await Promise.all(
    rows.map(async (row): Promise<MyJudgment> => {
      const at = new Date(row.at).toISOString();
      const moved =
        row.moveBefore !== null && row.moveAfter !== null
          ? movedOf(row.moveBefore, row.moveAfter, row.moveSettles === 1)
          : null;
      if (row.wake !== null)
        return {
          attempt: row.wake,
          at,
          wake: true,
          ...(row.hook ? { hook: row.hook as JudgeRunHook } : {}),
          ...by(row.hook),
          ...(row.message ? { message: row.message } : {}),
          ...(row.moveBefore !== row.moveAfter || row.moveSettles === 1
            ? moved
            : {}),
        };
      const attempt = (row.attempt ?? 0) + 1;
      if (row.byName !== null && moved)
        return {
          attempt,
          at,
          by: { name: row.byName },
          ...(row.message ? { message: row.message } : {}),
          ...moved,
        };
      return {
        attempt,
        at,
        ...by(row.hook),
        input: await decryptString(
          row.ciphertext ?? "",
          env,
          attemptAssociatedData(activityId, row.rowId),
        ),
        ...(row.message ? { message: row.message } : {}),
        ...(row.paid !== null ? { amount: formatSignedAmount(row.paid) } : {}),
        ...(row.note ? { note: row.note } : {}),
        ...moved,
        ...(over && row.fetchesCiphertext !== null
          ? { fetches: await answersOf(row) }
          : {}),
      };
    }),
  );
  const last = rows.at(-1);
  return {
    items,
    total: (total?.attempts ?? 0) + (total?.moves ?? 0),
    attempts: total?.attempts ?? 0,
    nextCursor:
      found.results.length > MY_JUDGMENTS_PAGE && last
        ? `${last.at}-${last.position}-${last.rowId}`
        : null,
  };
}
