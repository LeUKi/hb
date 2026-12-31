// 让到一边 (docs/payout-line-design.md §6). A merchant sends one payment at a
// time, so one whose result nobody knows held up everything behind it for as
// long as that lasted: for five hours on 2026-12-31, over one small 转出.
// One Credit itself says it has no order of, and which goes out again late
// or never, now stands aside: it is looked up, sent again and ended as
// before, but the line goes on without it. With Credit silent nothing stands
// aside, and the line stops at the first send with no answer, as it did.

import { ASIDE_MAX } from "@hb/contracts";
import type { ApiBindings } from "../env";

/** One that goes out again within this is waited for: it is soon over. */
export const ASIDE_RESEND_MS = 2 * 60_000;

/**
 * What its last send was refused for that the next in line would be refused
 * for as well: 余额不足, the key. Not “too fast”: Credit has answered since.
 */
const HOLDS_THE_LINE = new Set(["funds", "credentials"]);

/**
 * Whether a payment Credit has just said it has no order of may stand
 * aside, its result unknown and no sign of an order kept anywhere.
 * `resendAt`: when it goes out again by itself; null for never.
 */
export function mayStandAside(
  sendBlock: string | null,
  resendAt: number | null,
  now: number,
) {
  return (
    !(sendBlock !== null && HOLDS_THE_LINE.has(sendBlock)) &&
    (resendAt === null || resendAt - now > ASIDE_RESEND_MS)
  );
}

/** SQL: payment `p` stands aside, word for word as its partial index has it. */
export const asideSql = (p: string) =>
  `${p}.set_aside_at IS NOT NULL AND ${p}.status IN ('pending','waiting','reconciling','sending')`;

/** SQL: from the payments standing aside alone; nearly always there are none. */
export const asidePayments = (p: string) =>
  `payment_tasks ${p} INDEXED BY payment_tasks_merchant_aside_idx`;

/** Whether one more of a merchant's payments may stand aside. */
export async function roomAside(env: ApiBindings, merchantId: string) {
  const row = await env.DB.prepare(
    `SELECT COUNT(*) AS aside FROM ${asidePayments("p")} WHERE p.merchant_id=? AND ${asideSql("p")}`,
  )
    .bind(merchantId)
    .first<{ aside: number }>();
  return (row?.aside ?? 0) < ASIDE_MAX;
}

/**
 * SQL: `set_aside_at` as a payment's attempt ends. Bound: 1 when it may
 * stand aside, then now. One that does stays so; another joins it while
 * there is room, counted in the same write.
 */
export const setAsideSql = `CASE WHEN ?=0 THEN NULL WHEN set_aside_at IS NOT NULL THEN set_aside_at
  WHEN (SELECT COUNT(*) FROM ${asidePayments("x")} WHERE x.merchant_id=payment_tasks.merchant_id AND ${asideSql("x")})<${ASIDE_MAX} THEN ? END`;

/** SQL: payment `id` (bound) stands aside; asked in the batch that set it. */
export const standsAsideSql =
  "EXISTS(SELECT 1 FROM payment_tasks s WHERE s.id=? AND s.set_aside_at IS NOT NULL)";
