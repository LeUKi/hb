import {
  ADMIN_DAYS,
  type AdminDay,
  type AdminDays,
  ARCHIVE_DELAY_MS,
  adminDayOf,
  formatAmount,
} from "@hb/contracts";
import {
  claimAmount,
  claimJoins,
  othersOnly,
} from "../activities/registration-queries";
import type { ApiBindings } from "../env";
import { currentPaymentSql } from "../payments/current";
import { BEIJING_OFFSET_MS } from "../runtime/day";

// 概览's 今天 and its 30 days (redesign/07 §10). A day that is over is worked
// out once and kept; only today (and, just after midnight, yesterday) is
// read again, from the 红包 that could have been taken since. What failed is
// taken off later: a share waits up to three days for its sender's balance
// before it ends 发放失败 (payout-stop-design §1), so failures are counted
// again from FAILURE_DAYS before the last reading, however long ago it was.
//
// Kept in rank_snapshots, in a row of its own (board 'site', range 'days'):
// a cache, as the 排行榜's rows are, that is worked out again should it go.

const DAY_MS = 86_400_000;
const SITE_ROW = { board: "site", range: "days" } as const;
/** Today's numbers are read again after this. */
export const DAYS_FRESH_MS = 5 * 60_000;
/** The whole site's, each a count of a whole table. */
const TOTALS_FRESH_MS = 60 * 60_000;
/** Claims of a day's last moments may land after midnight. */
const SETTLED_AFTER_MS = 60 * 60_000;
const FAILURE_DAYS = 7;

/** A Beijing day as a number, as the queries group by it. */
const dayNumber = (at: number) => Math.floor((at + BEIJING_OFFSET_MS) / DAY_MS);
const dayStart = (day: number) => day * DAY_MS - BEIJING_OFFSET_MS;
const daySql = (at: string) =>
  `CAST((${at}+${BEIJING_OFFSET_MS})/${DAY_MS} AS INTEGER)`;

/** day, 红包, shares, people, cents before failures, users, failed, their cents. */
type Row = [number, number, number, number, number, number, number, number];
type Kept = {
  totalsAt: number;
  totals: AdminDays["totals"];
  days: Row[];
};

/**
 * The 红包 taken from since `from`: running, or ended since a day before it
 * (a draw and a 代码判定 pay out a little after the end). For the last two
 * days those are all in the lifecycle sweep's two indexes, a 红包 being
 * archived 72 hours after its end; further back, every 红包 is looked at.
 */
function takenFrom(from: number, now: number) {
  const opened =
    "reward_type='ldc' AND deleted_at IS NULL AND opened_at IS NOT NULL";
  const columns = "id,opened_at";
  const since = from - DAY_MS;
  return since >= now - ARCHIVE_DELAY_MS
    ? `SELECT ${columns} FROM activities INDEXED BY activities_running_idx
        WHERE ${opened} AND ended_at IS NULL
      UNION ALL SELECT ${columns} FROM activities INDEXED BY activities_unarchived_idx
        WHERE ${opened} AND ended_at IS NOT NULL AND archived_at IS NULL AND ended_at>=${since}`
    : `SELECT ${columns} FROM activities
        WHERE ${opened} AND (ended_at IS NULL OR ended_at>=${since})`;
}

/** The statements behind one reading, from `from` on (exported for a test). */
export function daysQueries(from: number, failedFrom: number, now: number) {
  const taken = takenFrom(from, now);
  return {
    opened: `SELECT ${daySql("a.opened_at")} AS day,COUNT(*) AS opened
      FROM (${taken}) a WHERE a.opened_at>=${from} GROUP BY day`,
    claims: `SELECT ${daySql("c.claimed_at")} AS day,COUNT(*) AS claims,COUNT(DISTINCT c.user_id) AS people,
        SUM(CASE WHEN a.funding<>'points' THEN ${claimAmount} ELSE 0 END) AS minor
      ${claimJoins}
      WHERE c.activity_id IN (SELECT id FROM (${taken})) AND c.claimed_at>=${from}
        AND c.user_id!=a.author_id GROUP BY day`,
    users: `SELECT ${daySql("created_at")} AS day,COUNT(*) AS users
      FROM users WHERE created_at>=${from} GROUP BY day`,
    // Counted on the day the share was taken, whenever its payment ended.
    failed: `SELECT ${daySql("c.claimed_at")} AS day,COUNT(*) AS failed,SUM(p.amount_minor) AS minor
      FROM payment_tasks p JOIN claims c ON c.id=p.claim_id JOIN activities a ON a.id=c.activity_id
      WHERE p.status='failed' AND p.created_at>=${failedFrom} AND p.source='claim'
        AND ${currentPaymentSql("p")} AND c.claimed_at>=${failedFrom} AND ${othersOnly}
      GROUP BY day`,
  };
}

async function readTotals(env: ApiBindings): Promise<AdminDays["totals"]> {
  const row = await env.DB.prepare(`SELECT
    (SELECT COUNT(*) FROM users) AS users,
    (SELECT COUNT(*) FROM payment_tasks) AS payments,
    COUNT(*) AS activities,COALESCE(SUM(opened_at IS NULL),0) AS drafts
    FROM activities WHERE reward_type='ldc' AND deleted_at IS NULL`).first<{
    users: number;
    payments: number;
    activities: number;
    drafts: number;
  }>();
  const drafts = row?.drafts ?? 0;
  return {
    users: row?.users ?? 0,
    opened: (row?.activities ?? 0) - drafts,
    drafts,
    payments: row?.payments ?? 0,
  };
}

async function readDays(
  env: ApiBindings,
  kept: { computedAt: number; value: Kept } | null,
  now: number,
): Promise<Row[]> {
  const today = dayNumber(now);
  const first = today - ADMIN_DAYS + 1;
  const over = new Map(
    kept?.value.days
      .filter(
        ([day]) =>
          day >= first &&
          kept.computedAt >= dayStart(day + 1) + SETTLED_AFTER_MS,
      )
      .map((row) => [row[0], row]),
  );
  // Everything from the first day that is missing: after a while away, a few.
  let from = first;
  while (over.has(from)) from += 1;
  const failedFrom = kept
    ? Math.max(
        first,
        Math.min(from, dayNumber(kept.computedAt) - FAILURE_DAYS + 1),
      )
    : first;
  const queries = daysQueries(dayStart(from), dayStart(failedFrom), now);
  type Counted = { day: number } & Record<string, number | null>;
  const [opened, claims, users, failed] = (
    await env.DB.batch<Counted>([
      env.DB.prepare(queries.opened),
      env.DB.prepare(queries.claims),
      env.DB.prepare(queries.users),
      env.DB.prepare(queries.failed),
    ])
  ).map((result) => new Map(result.results.map((row) => [row.day, row])));
  return Array.from({ length: ADMIN_DAYS }, (_, index): Row => {
    const day = first + index;
    const before = day < from ? over.get(day) : undefined;
    const lost = failed?.get(day);
    return [
      day,
      ...(before
        ? ([before[1], before[2], before[3], before[4], before[5]] as const)
        : ([
            opened?.get(day)?.opened ?? 0,
            claims?.get(day)?.claims ?? 0,
            claims?.get(day)?.people ?? 0,
            claims?.get(day)?.minor ?? 0,
            users?.get(day)?.users ?? 0,
          ] as const)),
      ...(day < failedFrom && before
        ? ([before[6], before[7]] as const)
        : ([lost?.failed ?? 0, lost?.minor ?? 0] as const)),
    ];
  });
}

function viewOf(row: Row): AdminDay {
  const [day, opened, claims, people, minor, users, failed, lost] = row;
  return {
    day: adminDayOf(dayStart(day)),
    opened,
    claims,
    people,
    amount: formatAmount(Math.max(0, minor - lost)),
    failed,
    users,
  };
}

export async function adminDays(
  env: ApiBindings,
  now = Date.now(),
): Promise<AdminDays> {
  const row = await env.DB.prepare(
    "SELECT computed_at,entries FROM rank_snapshots WHERE board=? AND range=?",
  )
    .bind(SITE_ROW.board, SITE_ROW.range)
    .first<{ computed_at: number; entries: string }>();
  const kept = row
    ? {
        computedAt: row.computed_at,
        value: JSON.parse(row.entries) as Kept,
      }
    : null;
  if (
    kept &&
    now - kept.computedAt < DAYS_FRESH_MS &&
    kept.value.days.at(-1)?.[0] === dayNumber(now)
  )
    return {
      readAt: kept.computedAt,
      days: kept.value.days.map(viewOf),
      totals: kept.value.totals,
    };
  const again = !kept || now - kept.value.totalsAt >= TOTALS_FRESH_MS;
  const [days, totals] = await Promise.all([
    readDays(env, kept, now),
    again ? readTotals(env) : kept.value.totals,
  ]);
  const value: Kept = {
    totalsAt: again ? now : kept.value.totalsAt,
    totals,
    days,
  };
  // No lease as the 排行榜's boards have: one person reads this.
  await env.DB.prepare(
    `INSERT INTO rank_snapshots (board,range,computed_at,entries) VALUES (?,?,?,?)
    ON CONFLICT(board,range) DO UPDATE SET computed_at=excluded.computed_at,entries=excluded.entries
    WHERE excluded.computed_at>rank_snapshots.computed_at`,
  )
    .bind(SITE_ROW.board, SITE_ROW.range, now, JSON.stringify(value))
    .run();
  return { readAt: now, days: days.map(viewOf), totals };
}
