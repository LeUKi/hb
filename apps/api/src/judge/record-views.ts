// 判定记录 (docs/judge-records-design.md): a 代码判定红包's judgments for its
// sender only, along a timeline with the failed ones among them, person by
// person (code_judge_people), and one person's whole record, others'
// judgments that moved them too. What each typed is decrypted here as for
// 我的提交 (mine.ts); none of it is public. A 封票红包 not over shows its
// sender none of the others' (sealed.ts).
import {
  formatAmount,
  formatSignedAmount,
  type JudgeNote,
  type JudgeRecordFacts,
  type JudgeRecordFilter,
  type JudgeRecordList,
  type JudgeRecordOther,
  type JudgeRecordPeople,
  type JudgeRecordPeopleRow,
  type JudgeRecordPeopleSort,
  type JudgeRecordRow,
  type JudgeRunHook,
} from "@hb/contracts";
import type { RevealedRows } from "../../../../kit/runtime/index.mjs";
import { attemptAssociatedData } from "../activities/claim-service";
import type { ActivityRow } from "../activities/storage";
import type { ApiBindings } from "../env";
import { decryptString } from "../security/crypto";
import { declarationsFor } from "./params";
import { ownedCode } from "./records";
import { sealedNow, sealedRecord } from "./sealed";
import { findJudgeRow } from "./storage";

export const JUDGE_RECORDS_PAGE = 20;

type JudgedRow = {
  rowId: string;
  sequence: number;
  attempt: number;
  at: number;
  userId: string;
  username: string;
  level: number | null;
  displayName: string;
  avatarUrl: string | null;
  ok: number;
  asked: number | null;
  paid: number | null;
  note: JudgeNote | null;
  message: string | null;
  ends: number;
  announce: string | null;
  ciphertext: string;
  /** With hooks: onUserJoin, onUserSubmit or onBackendUserEvent. */
  hook: string | null;
  /** The backend it opened with (an origin). */
  backend: string | null;
  /** Protocol 5: the one judged's move (code_judgment_moves, position 0). */
  moveBefore: number | null;
  moveAfter: number | null;
  moveSettles: number | null;
  /** Protocol 5: the others it moved or settled (OtherMove[] as JSON). */
  others: string;
};

type OtherMove = {
  name: string;
  before: number;
  after: number;
  settles: number;
};

/** Someone else's judgment that moved the person (position above 0). */
type MovedRow = {
  sequence: number;
  attempt: number;
  at: number;
  userId: string;
  username: string;
  level: number | null;
  displayName: string;
  avatarUrl: string | null;
  message: string | null;
  before: number;
  after: number;
  settles: number;
};

/** A 到点执行 (docs/judge-wake-design.md §3), run or failed. */
type WokeRow = {
  n: number;
  hook: JudgeRunHook | null;
  backend: string | null;
  at: number;
  dueAt: number;
  /** Judgments before it; null for one that failed, the last of all. */
  judgedBefore: number | null;
  people: number;
  notified: number;
  ends: number;
  failure: Extract<JudgeRecordRow, { kind: "failed" }>["failure"] | null;
  detail: string | null;
  /** The first ten it moved (OtherMove[] as JSON); null in one's own record. */
  others: string | null;
  /** The rows it asked to show (先公开几行, §7.1), as JSON. */
  reveal: string | null;
  /** In one person's record: what it did to them, and told them. */
  before: number | null;
  after: number | null;
  /** 新写法: it settled them too. */
  settles: number | null;
  message: string | null;
};

type FailedRow = {
  id: string;
  at: number;
  /** null: a run nobody submitted for (judge_run_failures). */
  userId: string | null;
  username: string;
  displayName: string;
  avatarUrl: string | null;
  hook: string | null;
  backend: string | null;
  paused: number;
  kind: Extract<JudgeRecordRow, { kind: "failed" }>["failure"];
  detail: string;
};

/** A move worth telling: it changed the amount, or settled them. */
const TOLD = (move: string) =>
  `(${move}.after_minor <> ${move}.before_minor OR ${move}.settles = 1)`;

/** The backend a 红包 written with hooks opened with, off its activity_code. */
const BACKEND = (activity: string) =>
  `(SELECT json_extract(b.hooks, '$.backend') FROM activity_code b WHERE b.activity_id = ${activity})`;

// Its others come with each row, off the moves' own key (at most ten, and
// only for the rows the page returns).
const JUDGED = `SELECT j.submission_row_id AS rowId, j.sequence, j.attempt, j.judged_at AS at,
    j.user_id AS userId, j.username, j.level, u.display_name AS displayName, u.avatar_url AS avatarUrl,
    j.ok, j.asked_minor AS asked, j.paid_minor AS paid, j.note, j.message, j.ends, j.hook,
    CASE WHEN j.hook = 'onBackendUserEvent' THEN ${BACKEND("j.activity_id")} END AS backend,
    a.text AS announce, e.ciphertext, m.before_minor AS moveBefore, m.after_minor AS moveAfter,
    m.settles AS moveSettles,
    (SELECT json_group_array(json_object('name', COALESCE(NULLIF(ou.display_name, ''), ou.username),
        'before', o.before_minor, 'after', o.after_minor, 'settles', o.settles))
      FROM code_judgment_moves o JOIN users ou ON ou.id = o.user_id
      WHERE o.submission_row_id = j.submission_row_id AND o.position > 0 AND ${TOLD("o")}) AS others
  FROM code_judgments j
  JOIN users u ON u.id = j.user_id
  JOIN attempt_events e ON e.submission_row_id = j.submission_row_id
  LEFT JOIN activity_announcements a ON a.submission_row_id = j.submission_row_id
  LEFT JOIN code_judgment_moves m ON m.submission_row_id = j.submission_row_id AND m.position = 0`;

/** A judgment that paid the one judged: a share, or (protocol 5) settling them with money. */
const PAID = `(j.ok = 1 OR EXISTS(SELECT 1 FROM code_judgment_moves paid WHERE paid.submission_row_id = j.submission_row_id
  AND paid.position = 0 AND paid.settles = 1 AND paid.after_minor > 0))`;

/**
 * What each 筛选 keeps of the judgments. 结算 is one that settled anyone:
 * a table's last hand settles three people, two of them not the one judged.
 */
const KEPT: Record<JudgeRecordFilter, string> = {
  all: "",
  failed: "",
  claimed: ` AND ${PAID}`,
  unclaimed: ` AND NOT ${PAID}`,
  added: " AND m.after_minor > m.before_minor",
  deducted: " AND m.after_minor < m.before_minor",
  settled: ` AND EXISTS(SELECT 1 FROM code_judgment_moves settled
    WHERE settled.submission_row_id = j.submission_row_id AND settled.settles = 1)`,
};

const FAILED = `SELECT f.id, f.created_at AS at, f.user_id AS userId, u.username,
    u.display_name AS displayName, u.avatar_url AS avatarUrl, f.kind, f.detail, f.hook, 0 AS paused,
    CASE WHEN f.hook = 'onBackendUserEvent' THEN ${BACKEND("f.activity_id")} END AS backend
  FROM code_failures f JOIN users u ON u.id = f.user_id`;
/** With hooks, the runs nobody submitted for that failed: in columns as FAILED. */
const RUNS_FAILED = `SELECT f.id, f.created_at AS at, NULL AS userId, '' AS username,
    '' AS displayName, NULL AS avatarUrl, f.kind, f.detail, f.hook, f.paused,
    CASE WHEN f.hook = 'onBackendEvent' THEN ${BACKEND("f.activity_id")} END AS backend
  FROM judge_run_failures f`;
/** A page of either, the newest first: ?1 the 红包, ?2 and ?3 the cursor, ?4 how many. */
const FAILED_PAGE = [FAILED, RUNS_FAILED]
  .map(
    (rows) => `SELECT * FROM (${rows} WHERE f.activity_id = ?1
      AND (?2 IS NULL OR f.created_at < ?2 OR (f.created_at = ?2 AND f.id < ?3))
      ORDER BY f.created_at DESC, f.id DESC LIMIT ?4)`,
  )
  .join(" UNION ALL ");

/** 出错记录's: those of its judgments and of its own runs, the newest first. */
export const latestFailures = (
  env: ApiBindings,
  activityId: string,
  count: number,
) =>
  env.DB.prepare(`${FAILED_PAGE} ORDER BY at DESC, id DESC LIMIT ?4`)
    .bind(activityId, null, null, count)
    .all<FailedRow>()
    .then((found) => found.results);

/**
 * A 到点执行 and its counts: whom it moved, off its own moves, and whom it
 * told by 微通知, by the notice's own key (notices/wake.ts). One that
 * failed paused the 红包, which says when.
 */
const WOKE = `SELECT w.n, COALESCE(w.ran_at, c.paused_at, w.due_at) AS at, w.due_at AS dueAt,
    w.judged_before AS judgedBefore, w.ends, w.hook,
    CASE WHEN w.hook = 'onBackendEvent' THEN json_extract(c.hooks, '$.backend') END AS backend, w.failure, w.failure_detail AS detail,
    (SELECT COUNT(*) FROM judge_wake_moves d WHERE d.activity_id = w.activity_id AND d.n = w.n
      AND (d.after_minor <> d.before_minor OR d.settles = 1)) AS people,
    (SELECT COUNT(*) FROM judge_wake_moves t JOIN notifications o
        ON o.dedupe_key = 'judge:' || t.activity_id || ':' || t.user_id || ':' || t.n
      WHERE t.activity_id = w.activity_id AND t.n = w.n AND t.notify = 1 AND o.status IN ('queued', 'sent')) AS notified`;

/** The 到点执行 on a page of 时间线, the newest first; `failed`: those only. */
const wokenRows = (
  env: ApiBindings,
  activityId: string,
  before: number | null,
  failed: boolean,
) =>
  env.DB.prepare(
    `${WOKE}, (SELECT json_group_array(json_object('name', name, 'before', before_minor, 'after', after_minor, 'settles', settles))
        FROM (SELECT COALESCE(NULLIF(u.display_name, ''), u.username) AS name, m.before_minor, m.after_minor, m.settles
          FROM judge_wake_moves m JOIN users u ON u.id = m.user_id
          WHERE m.activity_id = w.activity_id AND m.n = w.n AND (m.after_minor <> m.before_minor OR m.settles = 1)
          ORDER BY m.position LIMIT 10)) AS others, w.reveal,
        NULL AS before, NULL AS after, NULL AS settles, NULL AS message
      FROM judge_wakes w JOIN activity_code c ON c.activity_id = w.activity_id
      WHERE w.activity_id = ?1 AND w.n < ?2 AND ${failed ? "" : "(w.ran_at IS NOT NULL OR "}w.failure IS NOT NULL${failed ? "" : ")"}
      ORDER BY w.n DESC LIMIT ?3`,
  )
    .bind(activityId, before ?? Number.MAX_SAFE_INTEGER, JUDGE_RECORDS_PAGE + 1)
    .all<WokeRow>()
    .then((found) => found.results);

/** Those that moved or spoke to one person, the oldest first. */
const wokenFor = (
  env: ApiBindings,
  activityId: string,
  userId: string,
  after: number | null,
) =>
  env.DB.prepare(
    `${WOKE}, NULL AS others, NULL AS reveal, m.before_minor AS before, m.after_minor AS after, m.settles, m.message
      FROM judge_wake_moves m JOIN judge_wakes w ON w.activity_id = m.activity_id AND w.n = m.n
      JOIN activity_code c ON c.activity_id = w.activity_id
      WHERE m.activity_id = ?1 AND m.user_id = ?2 AND m.n > ?3
        AND (m.after_minor <> m.before_minor OR m.message IS NOT NULL OR m.settles = 1)
      ORDER BY m.n LIMIT ?4`,
  )
    .bind(activityId, userId, after ?? 0, JUDGE_RECORDS_PAGE + 1)
    .all<WokeRow>()
    .then((found) => found.results);

/** What a move did, as the rows say it: signed, and settled with how much. */
const movedOf = (before: number, after: number, settles: boolean) => ({
  moved: {
    // Signed: protocol 5 takes off too (formatAmount refuses it).
    added: formatSignedAmount(after - before),
    pending: formatAmount(after),
    settled: settles,
  },
  ...(settles && after > 0 ? { amount: formatAmount(after) } : {}),
});

export const hostOf = (origin: string | null) =>
  origin === null ? {} : { host: new URL(origin).host };

async function judgedRow(
  env: ApiBindings,
  activityId: string,
  row: JudgedRow,
): Promise<JudgeRecordRow> {
  const pulled = row.ok === 1 && row.note !== null;
  // Protocol 5: what it moved, and settled with, when it did.
  const moved =
    row.moveAfter === null || row.moveBefore === null
      ? null
      : movedOf(row.moveBefore, row.moveAfter, row.moveSettles === 1);
  const amount = row.paid === null ? moved?.amount : formatAmount(row.paid);
  const others = (JSON.parse(row.others) as OtherMove[]).map(
    (other): JudgeRecordOther => ({
      name: other.name,
      ...movedOf(other.before, other.after, other.settles === 1),
    }),
  );
  return {
    kind: "judged",
    at: new Date(row.at).toISOString(),
    user: {
      id: row.userId,
      username: row.username,
      displayName: row.displayName,
      avatarUrl: row.avatarUrl,
      level: row.level,
    },
    attempt: row.attempt + 1,
    ...(row.hook === "onUserJoin" ? { join: true as const } : {}),
    ...hostOf(row.backend),
    input: await decryptString(
      row.ciphertext,
      env,
      attemptAssociatedData(activityId, row.rowId),
    ),
    claimed: amount !== undefined,
    ...(amount !== undefined ? { amount } : {}),
    ...(pulled && row.asked !== null ? { asked: formatAmount(row.asked) } : {}),
    ...(pulled && row.note ? { note: row.note } : {}),
    ...(moved ? { moved: moved.moved } : {}),
    ...(others.length > 0 ? { others } : {}),
    ...(row.message ? { message: row.message } : {}),
    ...(row.announce ? { announce: row.announce } : {}),
    ...(row.ends === 1 ? { ends: true as const } : {}),
  };
}

const failedRow = (
  row: FailedRow,
  levels: (userId: string) => number | null,
): JudgeRecordRow => {
  const at = new Date(row.at).toISOString();
  const why = { failure: row.kind, detail: row.detail };
  if (row.userId === null)
    return {
      kind: "wake",
      at,
      n: 0,
      id: row.id,
      dueAt: at,
      hook: row.hook as JudgeRunHook,
      ...hostOf(row.backend),
      people: 0,
      notified: 0,
      ...why,
      ...(row.paused === 0 ? { paused: false as const } : {}),
    };
  return {
    kind: "failed",
    at,
    user: {
      id: row.userId,
      username: row.username,
      displayName: row.displayName,
      avatarUrl: row.avatarUrl,
      level: levels(row.userId),
    },
    ...hostOf(row.backend),
    ...why,
  };
};

const movedRow = (row: MovedRow): JudgeRecordRow => ({
  kind: "moved",
  at: new Date(row.at).toISOString(),
  user: {
    id: row.userId,
    username: row.username,
    displayName: row.displayName,
    avatarUrl: row.avatarUrl,
    level: row.level,
  },
  attempt: row.attempt + 1,
  ...movedOf(row.before, row.after, row.settles === 1),
  ...(row.message ? { message: row.message } : {}),
});

type WakeRecord = Extract<JudgeRecordRow, { kind: "wake" }>;

/**
 * 先公开几行 (docs/judge-wake-design.md §7.1): up to which row each 到点执行
 * here showed, by the param's label. More rows than there are is all of
 * them, and those show by now. Nothing read when none of them showed any.
 */
async function revealsOf(
  env: ApiBindings,
  activity: ActivityRow,
  rows: WokeRow[],
): Promise<(row: WokeRow) => WakeRecord["reveal"]> {
  if (rows.every((row) => row.reveal === null)) return () => undefined;
  const judge = await findJudgeRow(env, activity.id);
  const declared = judge
    ? await declarationsFor(env, activity.authorId, judge)
    : null;
  const shown = JSON.parse(judge?.paramsShown ?? "{}") as RevealedRows;
  return (row) => {
    const asked = JSON.parse(row.reveal ?? "{}") as Record<string, number>;
    const found = (declared?.params ?? []).flatMap(({ key, label }) => {
      const upTo = Math.min(asked[key] ?? 0, shown[key]?.length ?? 0);
      return upTo > 0 ? [{ label, rows: upTo }] : [];
    });
    return found.length > 0 ? found : undefined;
  };
}

const wokeRow = (
  row: WokeRow,
  reveal?: WakeRecord["reveal"],
): JudgeRecordRow => {
  const others = (JSON.parse(row.others ?? "[]") as OtherMove[]).map(
    (other): JudgeRecordOther => ({
      name: other.name,
      ...movedOf(other.before, other.after, other.settles === 1),
    }),
  );
  return {
    kind: "wake",
    at: new Date(row.at).toISOString(),
    n: row.n,
    dueAt: new Date(row.dueAt).toISOString(),
    ...(row.hook ? { hook: row.hook } : {}),
    ...hostOf(row.backend),
    people: row.people,
    notified: row.notified,
    ...(others.length > 0 ? { others } : {}),
    ...(row.before !== null &&
    row.after !== null &&
    (row.before !== row.after || row.settles === 1)
      ? movedOf(row.before, row.after, row.settles === 1)
      : {}),
    ...(row.message ? { message: row.message } : {}),
    ...(reveal ? { reveal } : {}),
    ...(row.ends === 1 ? { ends: true as const } : {}),
    ...(row.failure !== null
      ? { failure: row.failure, detail: row.detail ?? "" }
      : {}),
  };
};

/**
 * Where a page ended, each side its own: judgments by sequence (or, for
 * one person, by 第 N 次), failures by time and id, others' moves on one
 * person by time and sequence. null: not begun; "done": nothing left.
 * Written j<n|*|->.f<at:id|*|->.o<at:sequence|*|->; one from before the
 * others were read has no o, and none are read after it. 到点执行 go by
 * their number: .w<n|*> after it, and nothing once none are left.
 */
type Cursor = {
  judged: number | null | "done";
  failed: { at: number; id: string } | null | "done";
  moved: { at: number; sequence: number } | null | "done";
  woke: number | null | "done";
};

function readCursor(value: string | null): Cursor | null {
  if (value === null)
    return { judged: null, failed: null, moved: null, woke: null };
  const match =
    /^j(\d{1,9}|\*|-)\.f(?:(\d{1,15}):([0-9a-f-]{36})|(\*|-))(?:\.o(?:(\d{1,15}):(\d{1,9})|(\*|-)))?(?:\.w(\d{1,9}|\*))?$/.exec(
      value,
    );
  if (!match) return null;
  return {
    judged:
      match[1] === "-" ? "done" : match[1] === "*" ? null : Number(match[1]),
    failed:
      match[2] && match[3]
        ? { at: Number(match[2]), id: match[3] }
        : match[4] === "-"
          ? "done"
          : null,
    moved:
      match[5] && match[6]
        ? { at: Number(match[5]), sequence: Number(match[6]) }
        : match[7] === "*"
          ? null
          : "done",
    woke: !match[8] ? "done" : match[8] === "*" ? null : Number(match[8]),
  };
}

function writeCursor(cursor: Cursor): string | null {
  if (
    cursor.judged === "done" &&
    cursor.failed === "done" &&
    cursor.moved === "done" &&
    cursor.woke === "done"
  )
    return null;
  const judged =
    cursor.judged === "done"
      ? "-"
      : cursor.judged === null
        ? "*"
        : String(cursor.judged);
  const failed =
    cursor.failed === "done"
      ? "-"
      : cursor.failed === null
        ? "*"
        : `${cursor.failed.at}:${cursor.failed.id}`;
  const moved =
    cursor.moved === "done"
      ? "-"
      : cursor.moved === null
        ? "*"
        : `${cursor.moved.at}:${cursor.moved.sequence}`;
  const woke = cursor.woke === "done" ? "" : `.w${cursor.woke ?? "*"}`;
  return `j${judged}.f${failed}.o${moved}${woke}`;
}

/** Where a side stands: done once it gave all it had and all was taken. */
function sideAfter<Row, At>(
  before: At | null | "done",
  rows: Row[] | null,
  taken: Row[],
  placeOf: (row: Row) => At,
) {
  if (
    rows === null ||
    (rows.length <= JUDGE_RECORDS_PAGE && taken.length === rows.length)
  )
    return "done" as const;
  const last = taken.at(-1);
  return last ? placeOf(last) : before;
}

/**
 * The sides (null: not asked for) merged by time into one page, and where
 * each now stands. Judged in the same millisecond (a batch), they follow
 * their sequence, so one's 待结算 still reads on from row to row; a
 * 到点执行 comes between the judgments it ran between.
 */
function mergePage(
  cursor: Cursor,
  rows: {
    judged: JudgedRow[] | null;
    failed: FailedRow[] | null;
    moved: MovedRow[] | null;
    woke: WokeRow[] | null;
  },
  order: "newest" | "oldest",
  judgedKey: (row: JudgedRow) => number,
) {
  const way = order === "newest" ? -1 : 1;
  const merged = [
    ...(rows.judged ?? []).map((row) => ({
      at: row.at,
      sequence: row.sequence,
      judged: row,
    })),
    ...(rows.failed ?? []).map((row) => ({
      at: row.at,
      sequence: -1,
      failed: row,
    })),
    ...(rows.moved ?? []).map((row) => ({
      at: row.at,
      sequence: row.sequence,
      moved: row,
    })),
    ...(rows.woke ?? []).map((row) => ({
      at: row.at,
      sequence:
        row.judgedBefore === null
          ? Number.MAX_SAFE_INTEGER
          : row.judgedBefore - 0.5,
      woke: row,
    })),
  ]
    .sort((a, b) => way * (a.at - b.at || a.sequence - b.sequence))
    .slice(0, JUDGE_RECORDS_PAGE);
  const next: Cursor = {
    judged: sideAfter(
      cursor.judged,
      rows.judged,
      merged.flatMap((item) => ("judged" in item ? [item.judged] : [])),
      judgedKey,
    ),
    failed: sideAfter(
      cursor.failed,
      rows.failed,
      merged.flatMap((item) => ("failed" in item ? [item.failed] : [])),
      ({ at, id }) => ({ at, id }),
    ),
    moved: sideAfter(
      cursor.moved,
      rows.moved,
      merged.flatMap((item) => ("moved" in item ? [item.moved] : [])),
      ({ at, sequence }) => ({ at, sequence }),
    ),
    woke: sideAfter(
      cursor.woke,
      rows.woke,
      merged.flatMap((item) => ("woke" in item ? [item.woke] : [])),
      ({ n }) => n,
    ),
  };
  return { merged, next };
}

/**
 * 时间线 (§1.1): judgments and failures together, the newest first, twenty
 * at a time; `filter` keeps some of the judgments (KEPT) or failures only.
 * 到点执行 are nobody's: under 全部 all of them, under 出错 the one that failed.
 */
export async function judgeTimeline(
  env: ApiBindings,
  activityId: string,
  authorId: string,
  filter: JudgeRecordFilter,
  cursorText: string | null,
): Promise<JudgeRecordList | null> {
  const activity = await ownedCode(env, activityId, authorId);
  const cursor = readCursor(cursorText);
  if (!cursor) return null;
  const page = JUDGE_RECORDS_PAGE;
  const wantJudged = filter !== "failed" && cursor.judged !== "done";
  const wantFailed =
    (filter === "all" || filter === "failed") && cursor.failed !== "done";
  const before =
    cursor.failed && cursor.failed !== "done" ? cursor.failed : null;
  const [closed, judged, failed] = await Promise.all([
    sealedNow(env, activity),
    wantJudged
      ? env.DB.prepare(
          `${JUDGED} WHERE j.activity_id = ?1 AND j.sequence < ?2${KEPT[filter]}
            ORDER BY j.sequence DESC LIMIT ?3`,
        )
          .bind(
            activityId,
            typeof cursor.judged === "number"
              ? cursor.judged
              : Number.MAX_SAFE_INTEGER,
            page + 1,
          )
          .all<JudgedRow>()
      : null,
    wantFailed
      ? env.DB.prepare(`${FAILED_PAGE} ORDER BY at DESC, id DESC LIMIT ?4`)
          .bind(activityId, before?.at ?? null, before?.id ?? null, page + 1)
          .all<FailedRow>()
      : null,
  ]);
  const woke =
    (filter === "all" || filter === "failed") && cursor.woke !== "done"
      ? await wokenRows(env, activityId, cursor.woke, filter === "failed")
      : null;
  const { merged, next } = mergePage(
    cursor,
    {
      judged: judged?.results ?? null,
      failed: failed?.results ?? null,
      moved: null,
      woke,
    },
    "newest",
    (row) => row.sequence,
  );
  const reveals = await revealsOf(
    env,
    activity,
    merged.flatMap((item) => ("woke" in item ? [item.woke] : [])),
  );
  // A person's 等级 for a failure: as a judgment of theirs here saw it.
  const levels = new Map(
    (judged?.results ?? []).map((row) => [row.userId, row.level]),
  );
  const items = await Promise.all(
    merged.map((item) =>
      "judged" in item
        ? judgedRow(env, activityId, item.judged)
        : "moved" in item
          ? movedRow(item.moved)
          : "woke" in item
            ? wokeRow(item.woke, reveals(item.woke))
            : failedRow(item.failed, (user) => levels.get(user) ?? null),
    ),
  );
  return {
    items: closed ? items.map((row) => sealedRecord(row, authorId)) : items,
    nextCursor: writeCursor(next),
  };
}

type PersonCursor = { value: number; at: number; userId: string };

const personCursor = (value: string | null): PersonCursor | null | "bad" => {
  if (value === null) return null;
  const match = /^(\d{1,15}):(\d{1,15}):([0-9a-f-]{36})$/.exec(value);
  return match?.[1] && match[2] && match[3]
    ? { value: Number(match[1]), at: Number(match[2]), userId: match[3] }
    : "bad";
};

type PeopleRow = {
  userId: string;
  judged: number;
  claimed: number;
  paid: number | null;
  lastAt: number;
  pending: number;
  settledAt: number | null;
  username: string;
  level: number | null;
  displayName: string;
  avatarUrl: string | null;
};

const PEOPLE = `SELECT p.user_id AS userId, p.judged, p.claimed, p.paid_minor AS paid, p.last_at AS lastAt,
    p.pending_minor AS pending, p.settled_at AS settledAt,
    u.username, u.trust_level AS level, u.display_name AS displayName, u.avatar_url AS avatarUrl
  FROM code_judge_people p JOIN users u ON u.id = p.user_id`;

const peopleRow = (row: PeopleRow): JudgeRecordPeopleRow => ({
  user: {
    id: row.userId,
    username: row.username,
    displayName: row.displayName,
    avatarUrl: row.avatarUrl,
    level: row.level,
  },
  judged: row.judged,
  ...(row.paid !== null ? { amount: formatAmount(row.paid) } : {}),
  ...(row.settledAt === null && row.pending > 0
    ? { pending: formatAmount(row.pending) }
    : {}),
  ...(row.settledAt !== null ? { settled: true as const } : {}),
  lastAt: new Date(row.lastAt).toISOString(),
});

/**
 * 按人 (§1.2): a page of people from code_judge_people, the latest judged
 * first, or the most judged, or those with a share first; `q`: those with
 * it in their 昵称 or 用户名. No index has a part of a name, so a search
 * reads this 红包's people in order until the page is full: at most all of
 * them, a row here and one in users each.
 */
export async function judgePeople(
  env: ApiBindings,
  activityId: string,
  authorId: string,
  sort: JudgeRecordPeopleSort,
  cursorText: string | null,
  q = "",
): Promise<JudgeRecordPeople | null> {
  await ownedCode(env, activityId, authorId);
  const cursor = personCursor(cursorText);
  if (cursor === "bad") return null;
  // What orders them before the latest: 次数, or 领到 (1 before 0).
  const key =
    sort === "most" ? "p.judged" : sort === "claimed" ? "p.claimed" : null;
  const after = cursor
    ? key
      ? ` AND (${key} < ?2 OR (${key} = ?2 AND (p.last_at < ?3 OR (p.last_at = ?3 AND p.user_id < ?4))))`
      : " AND (p.last_at < ?3 OR (p.last_at = ?3 AND p.user_id < ?4))"
    : "";
  // instr, not LIKE: D1 takes a LIKE pattern of 50 bytes at most.
  const named = q
    ? ` AND (instr(lower(u.display_name), lower(?6)) > 0 OR instr(lower(u.username), lower(?6)) > 0)`
    : "";
  const found = await env.DB.prepare(
    `${PEOPLE}
      WHERE p.activity_id = ?1${after}${named}
      ORDER BY ${key ? `${key} DESC, ` : ""}p.last_at DESC, p.user_id DESC LIMIT ?5`,
  )
    .bind(
      activityId,
      cursor?.value ?? null,
      cursor?.at ?? null,
      cursor?.userId ?? null,
      JUDGE_RECORDS_PAGE + 1,
      ...(q ? [q] : []),
    )
    .all<PeopleRow>();
  const rows = found.results.slice(0, JUDGE_RECORDS_PAGE);
  const last = rows.at(-1);
  return {
    items: rows.map(peopleRow),
    nextCursor:
      found.results.length > JUDGE_RECORDS_PAGE && last
        ? `${sort === "most" ? last.judged : sort === "claimed" ? last.claimed : 0}:${last.lastAt}:${last.userId}`
        : null,
  };
}

/**
 * One person's whole record (§1.2), the oldest first — how they got where
 * they did — failures in their place, and from protocol 5 others'
 * judgments that moved their amount or settled them, and the 到点执行 that
 * moved or spoke to them, twenty at a time;
 * the first page says how they stand. The others' come off their own
 * partial index (code_judgment_moves_others_idx), so a page reads at most
 * 21 rows of each side with what they join, not the whole 红包's moves.
 */
export async function judgePerson(
  env: ApiBindings,
  activityId: string,
  authorId: string,
  userId: string,
  cursorText: string | null,
): Promise<JudgeRecordList | null> {
  const activity = await ownedCode(env, activityId, authorId);
  const cursor = readCursor(cursorText);
  if (!cursor) return null;
  const page = JUDGE_RECORDS_PAGE;
  const after =
    cursor.failed && cursor.failed !== "done" ? cursor.failed : null;
  const [closed, judged, failed, moved, person] = await Promise.all([
    sealedNow(env, activity),
    cursor.judged === "done"
      ? null
      : env.DB.prepare(
          `${JUDGED} WHERE j.activity_id = ?1 AND j.user_id = ?2 AND j.attempt > ?3
            ORDER BY j.attempt LIMIT ?4`,
        )
          .bind(activityId, userId, cursor.judged ?? -1, page + 1)
          .all<JudgedRow>(),
    cursor.failed === "done"
      ? null
      : env.DB.prepare(
          `${FAILED} WHERE f.activity_id = ?1 AND f.user_id = ?2
            AND (?3 IS NULL OR f.created_at > ?3 OR (f.created_at = ?3 AND f.id > ?4))
            ORDER BY f.created_at, f.id LIMIT ?5`,
        )
          .bind(
            activityId,
            userId,
            after?.at ?? null,
            after?.id ?? null,
            page + 1,
          )
          .all<FailedRow>(),
    cursor.moved === "done"
      ? null
      : env.DB.prepare(
          // `created_at >= ?3` only repeats what the cursor implies, so the
          // index can seek to it; named, as the planner would take the one
          // that has the person's own judgments too.
          `SELECT j.sequence, j.attempt, m.created_at AS at, j.user_id AS userId, j.username, j.level,
              u.display_name AS displayName, u.avatar_url AS avatarUrl, m.message,
              m.before_minor AS before, m.after_minor AS after, m.settles
            FROM code_judgment_moves m INDEXED BY code_judgment_moves_others_idx
            JOIN code_judgments j ON j.submission_row_id = m.submission_row_id JOIN users u ON u.id = j.user_id
            WHERE m.activity_id = ?1 AND m.user_id = ?2 AND m.position > 0 AND ${TOLD("m")}
              AND m.created_at >= ?3 AND (m.created_at, j.sequence) > (?3, ?4)
            ORDER BY m.created_at, j.sequence LIMIT ?5`,
        )
          .bind(
            activityId,
            userId,
            cursor.moved?.at ?? 0,
            cursor.moved?.sequence ?? -1,
            page + 1,
          )
          .all<MovedRow>(),
    cursorText === null
      ? env.DB.prepare(`${PEOPLE} WHERE p.activity_id = ? AND p.user_id = ?`)
          .bind(activityId, userId)
          .first<PeopleRow>()
      : null,
  ]);
  const woke =
    cursor.woke === "done"
      ? null
      : await wokenFor(env, activityId, userId, cursor.woke);
  const { merged, next } = mergePage(
    cursor,
    {
      judged: judged?.results ?? null,
      failed: failed?.results ?? null,
      moved: moved?.results ?? null,
      woke,
    },
    "oldest",
    (row) => row.attempt,
  );
  const level = judged?.results.at(-1)?.level ?? null;
  const items = await Promise.all(
    merged.map((item) =>
      "judged" in item
        ? judgedRow(env, activityId, item.judged)
        : "moved" in item
          ? movedRow(item.moved)
          : "woke" in item
            ? wokeRow(item.woke)
            : failedRow(item.failed, () => level),
    ),
  );
  return {
    items: closed
      ? items.map((row) => sealedRecord(row, authorId, userId))
      : items,
    nextCursor: writeCursor(next),
    ...(person ? { person: peopleRow(person) } : {}),
  };
}

/**
 * The numbers over it all (§1), from code_judge_people and its failures.
 * 发出 is without the sender's own share, which never left them
 * (docs/self-claim-design.md), as 发放情况 on the 红包 page has it.
 */
export async function judgeRecordFacts(
  env: ApiBindings,
  activityId: string,
  authorId: string,
): Promise<JudgeRecordFacts> {
  await ownedCode(env, activityId, authorId);
  const [people, runs, pending] = await Promise.all([
    env.DB.prepare(
      `SELECT COUNT(*) AS people, COALESCE(SUM(judged), 0) AS judged,
        COALESCE(SUM(claimed), 0) AS claimedPeople,
        COALESCE(SUM(CASE WHEN user_id <> ?2 THEN paid_minor END), 0) AS paid,
        COALESCE(SUM(CASE WHEN user_id = ?2 THEN claimed END), 0) AS self
      FROM code_judge_people WHERE activity_id = ?1`,
    )
      .bind(activityId, authorId)
      .first<{
        people: number;
        judged: number;
        claimedPeople: number;
        paid: number;
        self: number;
      }>(),
    env.DB.prepare(
      // And the 到点执行 that failed, if one did: a row under 出错 too.
      `SELECT (SELECT COUNT(*) FROM code_failures WHERE activity_id = ?1)
        + (SELECT COUNT(*) FROM judge_run_failures WHERE activity_id = ?1)
        + (SELECT COUNT(*) FROM judge_wakes WHERE activity_id = ?1 AND failure IS NOT NULL) AS failed,
        (SELECT COUNT(*) FROM judge_wakes WHERE activity_id = ?1 AND ran_at IS NOT NULL) AS wakes`,
    )
      .bind(activityId)
      .first<{ failed: number; wakes: number }>(),
    // Protocol 5: everyone's pending together.
    env.DB.prepare(
      "SELECT pending_minor FROM activity_code WHERE activity_id = ? AND protocol >= 5",
    )
      .bind(activityId)
      .first<number>("pending_minor"),
  ]);
  return {
    judged: people?.judged ?? 0,
    people: people?.people ?? 0,
    claimedPeople: people?.claimedPeople ?? 0,
    paid: formatAmount(people?.paid ?? 0),
    ...(people?.self ? { selfClaimed: true as const } : {}),
    ...(pending !== null ? { pending: formatAmount(pending) } : {}),
    failed: runs?.failed ?? 0,
    wakes: runs?.wakes ?? 0,
  };
}
