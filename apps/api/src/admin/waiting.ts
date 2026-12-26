import type { AdminWaiting } from "@hb/contracts";
import { ADMIN_DIAGNOSTIC_THRESHOLDS } from "@hb/contracts";
import { balanceAttentionCounts } from "../balance/admin";
import type { ApiBindings } from "../env";
import { paymentWaitsForAdminSql, STUCK_PAYMENT_MS } from "../payments/queries";
import { pointsAttentionCount } from "../points/admin";

/** SQL: a draw past its time and still not done (红包's 开奖卡住). */
export const drawOverdueSql = `a.reward_type='ldc' AND a.deleted_at IS NULL
  AND a.opened_at IS NOT NULL AND a.draw_state IN ('waiting','settling')
  AND COALESCE(a.draw_closed_at,a.deadline,a.created_at)<=?`;

/** drawOverdueSql's bound time. */
export const drawOverdueBefore = (now = Date.now()) =>
  now - ADMIN_DIAGNOSTIC_THRESHOLDS.drawWaitMs - 1;

/**
 * What waits for the 站长, by the 网站管理 page that handles it: one rule
 * for 概览's 要处理的, the numbers on the tabs and each page's own filter
 * (redesign/07 §10). Read with the session (the 站长's only) and every 30 s
 * by 概览, so each part must be an index search over open rows.
 */
export async function adminWaiting(env: ApiBindings): Promise<AdminWaiting> {
  const now = Date.now();
  const [payments, draws, balance, points] = await Promise.all([
    env.DB.prepare(
      `SELECT COUNT(*) AS count,
        COALESCE(SUM(p.unknown_outcome=1 AND p.first_send_at<?),0) AS stuck
      FROM payment_tasks p WHERE ${paymentWaitsForAdminSql("p")}`,
    )
      .bind(now - STUCK_PAYMENT_MS, now - STUCK_PAYMENT_MS)
      .first<{ count: number; stuck: number }>(),
    env.DB.prepare(
      `SELECT COUNT(*) AS count FROM activities a WHERE ${drawOverdueSql}`,
    )
      .bind(drawOverdueBefore(now))
      .first<{ count: number }>(),
    balanceAttentionCounts(env),
    pointsAttentionCount(env),
  ]);
  return {
    activities: { draws: draws?.count ?? 0 },
    payments: {
      stuck: payments?.stuck ?? 0,
      attention: (payments?.count ?? 0) - (payments?.stuck ?? 0),
    },
    balance: { topups: balance.topups, withdrawals: balance.withdrawals },
    points: { count: points },
  };
}
