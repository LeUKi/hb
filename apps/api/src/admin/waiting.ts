import type { AdminWaiting } from "@hb/contracts";
import { ADMIN_DIAGNOSTIC_THRESHOLDS } from "@hb/contracts";
import { balanceAttentionCounts } from "../balance/admin";
import {
  topupNeedsLook,
  withdrawalNeedsLook,
} from "../balance/admin-attention";
import type { ApiBindings } from "../env";
import { paymentWaitsForAdminSql, STUCK_PAYMENT_MS } from "../payments/queries";
import { pointsAttention } from "../points/admin";
import { MAINTENANCE_SEEN_SQL, maintenanceStoppedSince } from "./diagnostics";

/** SQL: a draw past its time and still not done (红包's 开奖卡住). */
export const drawOverdueSql = `a.reward_type='ldc' AND a.deleted_at IS NULL
  AND a.opened_at IS NOT NULL AND a.draw_state IN ('waiting','settling')
  AND COALESCE(a.draw_closed_at,a.deadline,a.created_at)<=?`;

/** drawOverdueSql's bound time. */
export const drawOverdueBefore = (now = Date.now()) =>
  now - ADMIN_DIAGNOSTIC_THRESHOLDS.drawWaitMs - 1;

/**
 * SQL: a payment in line (LINE_STATES) made too long ago. One whose result
 * is not known is left out: 结果不明 has its own filter, and past three
 * hours it is in 要处理的, so no payment is counted twice.
 */
export const paymentOverdueSql = (before = "?") =>
  `p.created_at<=${before} AND p.unknown_outcome=0`;

/** paymentOverdueSql's bound time. */
export const paymentOverdueBefore = (now = Date.now()) =>
  now - ADMIN_DIAGNOSTIC_THRESHOLDS.paymentWaitMs - 1;

/** The earliest of these times; null when there is none. */
export const oldestOf = (...times: (number | null | undefined)[]) =>
  times.reduce<number | null>(
    (oldest, at) =>
      typeof at === "number" && (oldest === null || at < oldest) ? at : oldest,
    null,
  );

/**
 * What waits for the 站长, by the 网站管理 page that handles it: one rule
 * for 概览's 要处理的, the numbers on the tabs and each page's own filter
 * (redesign/07 §10). Read with the session (the 站长's only) and every 30 s
 * by 概览, so each part must be an index search over open rows.
 */
export async function adminWaiting(env: ApiBindings): Promise<AdminWaiting> {
  return (await adminWaitingRead(env)).waiting;
}

/** Since when the oldest 转入 or 转出 to look at was made. */
async function balanceSince(env: ApiBindings) {
  const row = await env.DB.prepare(`SELECT
    (SELECT MIN(t.created_at) FROM balance_topups t WHERE ${topupNeedsLook}) AS topups,
    (SELECT MIN(w.created_at) FROM balance_withdrawals w WHERE ${withdrawalNeedsLook()}) AS withdrawals`).first<{
    topups: number | null;
    withdrawals: number | null;
  }>();
  return oldestOf(row?.topups, row?.withdrawals);
}

/** The same, with what 概览 also says from those rows. */
export async function adminWaitingRead(
  env: ApiBindings,
  now = Date.now(),
): Promise<{ waiting: AdminWaiting; conversionsRefused: number }> {
  const [payments, draws, balance, points, jobs] = await Promise.all([
    env.DB.prepare(
      `SELECT COUNT(*) AS count,
        COALESCE(SUM(p.unknown_outcome=1 AND p.first_send_at<?),0) AS stuck,
        MIN(COALESCE(p.first_send_at,p.created_at)) AS since
      FROM payment_tasks p WHERE ${paymentWaitsForAdminSql("p")}`,
    )
      .bind(now - STUCK_PAYMENT_MS, now - STUCK_PAYMENT_MS)
      .first<{ count: number; stuck: number; since: number | null }>(),
    env.DB.prepare(
      `SELECT COUNT(*) AS count,
        MIN(COALESCE(a.draw_closed_at,a.deadline,a.created_at)) AS since
      FROM activities a WHERE ${drawOverdueSql}`,
    )
      .bind(drawOverdueBefore(now))
      .first<{ count: number; since: number | null }>(),
    balanceAttentionCounts(env),
    pointsAttention(env),
    // One row a job, and no more ever.
    env.DB.prepare(MAINTENANCE_SEEN_SQL).first<{ seen: number | null }>(),
  ]);
  return {
    waiting: {
      activities: { draws: draws?.count ?? 0, since: draws?.since ?? null },
      payments: {
        stuck: payments?.stuck ?? 0,
        attention: (payments?.count ?? 0) - (payments?.stuck ?? 0),
        since: payments?.since ?? null,
      },
      balance: {
        topups: balance.topups,
        withdrawals: balance.withdrawals,
        // Only asked when there is one: normally there is none.
        since:
          balance.topups + balance.withdrawals ? await balanceSince(env) : null,
      },
      points: {
        count: points.reviewing + points.changes + points.payouts,
        ...points,
      },
      maintenance: { stoppedSince: maintenanceStoppedSince(jobs?.seen, now) },
    },
    conversionsRefused: balance.conversions,
  };
}
