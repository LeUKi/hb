// 待发放's place in line (docs/payout-line-design.md). A merchant sends one
// payment at a time, by (created_at, id), so a payment's place is how many
// open ones of its merchant come before it. Read when its claimant reads
// their own part of the 红包; pushed, each person their own, whenever a
// payment leaves the line (durable-objects.ts tellLine). Never counted down
// on a page: a payment moves more than once, and one sent again goes back
// to the front.
import { ASIDE_MAX, PAYMENT_LINE_MAX, type PaymentLine } from "@hb/contracts";
import type { ApiBindings } from "../env";
import { asidePayments, asideSql } from "./aside";

/** The open payments of a line, as the partial index has them, word for word. */
const line = (alias: string) =>
  `payment_tasks ${alias} INDEXED BY payment_tasks_merchant_active_order_idx`;
const open = (alias: string) =>
  `${alias}.status IN ('pending','waiting','reconciling','sending')`;

/**
 * Nothing in the line moved for this long: it waits for something (a
 * lookup, Credit, the 站长, sends stopped). Each attempt writes the merchant
 * as it begins and ends.
 */
const STALLED_MS = 30_000;
/** Looked up this often without an answer (about half a minute): no movement. */
const STALLED_LOOKUPS = 4;

/**
 * SQL: merchant `m` waits for the day to turn (quota.ts: smaller ones may
 * still go, out of turn) or for its balance (funds-stop.ts). A place says
 * nothing then: the read says 发放暂停 and why, or nothing.
 */
const held = (now: number) =>
  `(COALESCE(m.quota_until,0)>${Math.floor(now)} OR m.funds_wait_since IS NOT NULL)`;

/**
 * SQL: merchant `m`'s line stands still, so a place comes to no time. Its
 * first payment, those standing aside (aside.ts) left out, waits for the
 * author's key (while it is looked up, too, as `reconciling`), or is looked
 * up over and over, or neither it nor the merchant was touched for
 * STALLED_MS, or the payment it stopped at is the 站长's to look at (that
 * one is in no line any more). One the day's limit refused goes first once
 * the day is over: that line moves.
 */
const stalled = (now: number) => {
  const before = Math.floor(now - STALLED_MS);
  return `(EXISTS(SELECT 1 FROM (SELECT f.status,f.reason,f.send_block_reason,f.query_backoff_count,f.updated_at
        FROM ${line("f")} WHERE f.merchant_id=m.id AND ${open("f")} AND f.set_aside_at IS NULL ORDER BY f.created_at,f.id LIMIT 1) first
      WHERE (first.status='waiting' AND first.reason IS NOT 'quota')
        OR first.send_block_reason='credentials'
        OR (first.status='reconciling' AND first.query_backoff_count>=${STALLED_LOOKUPS})
        OR (first.updated_at<${before} AND m.updated_at<${before}))
    OR EXISTS(SELECT 1 FROM payment_tasks x WHERE x.id=m.active_task_id AND x.status='attention'))`;
};

/**
 * One payment's place (paymentLine). Counted in two ranges, each exact in
 * the index: a draw's payments all have the same moment, and compared as
 * one pair every one of them would be read. The few standing aside
 * (aside.ts) hold nobody up, and are taken off by an index of their own.
 */
const aheadSql = `MIN(${PAYMENT_LINE_MAX},(SELECT COUNT(*) FROM (
        SELECT 1 FROM ${line("q")} WHERE q.merchant_id=p.merchant_id AND ${open("q")}
          AND q.created_at<p.created_at
        UNION ALL
        SELECT 1 FROM ${line("q")} WHERE q.merchant_id=p.merchant_id AND ${open("q")}
          AND q.created_at=p.created_at AND q.id<p.id
        LIMIT ${PAYMENT_LINE_MAX + ASIDE_MAX}))
      -(SELECT COUNT(*) FROM ${asidePayments("s")} WHERE s.merchant_id=p.merchant_id AND ${asideSql("s")}
          AND (s.created_at,s.id)<(p.created_at,p.id)))`;

/** How many of its merchant's open payments go before this one, held or not. */
export async function paymentsAhead(env: ApiBindings, paymentId: string) {
  const row = await env.DB.prepare(
    `SELECT ${aheadSql} AS ahead FROM payment_tasks p WHERE p.id=?`,
  )
    .bind(paymentId)
    .first<{ ahead: number }>();
  return row?.ahead ?? null;
}

export const paymentLineSql = (now: number) =>
  `SELECT ${aheadSql} AS ahead,
      ${stalled(now)} AS stalled
    FROM payment_tasks p JOIN merchants m ON m.id=p.merchant_id
    WHERE p.id=? AND p.status='pending' AND p.set_aside_at IS NULL AND NOT ${held(now)}`;

/** Where this payment stands now; null once it waits for more than its turn. */
export async function paymentLine(
  env: ApiBindings,
  paymentId: string,
  now = Date.now(),
): Promise<PaymentLine | null> {
  const row = await env.DB.prepare(paymentLineSql(now))
    .bind(paymentId)
    .first<{ ahead: number; stalled: number }>();
  if (!row) return null;
  return row.stalled
    ? { ahead: row.ahead, stalled: true }
    : { ahead: row.ahead };
}

export type LinePlaces = {
  /** By user: how many go before their share of this 红包. */
  places: Map<string, number>;
  stalled: boolean;
  /** PAYMENT_LINE_MAX or more wait: whoever is further back is not in it. */
  full: boolean;
};

/**
 * Everyone whose share of this 红包 waits in its merchant's line; none while
 * the line is held.
 */
export async function linePlaces(
  env: ApiBindings,
  activityId: string,
  now = Date.now(),
): Promise<LinePlaces> {
  const merchant = `SELECT m.id FROM activities a JOIN merchants m ON m.id=a.merchant_id
    WHERE a.id=?1 AND NOT ${held(now)}`;
  const [state, waiting] = await env.DB.batch([
    env.DB.prepare(
      `SELECT ${stalled(now)} AS stalled FROM merchants m WHERE m.id=(${merchant})`,
    ).bind(activityId),
    env.DB.prepare(
      `SELECT p.status,c.activity_id AS activityId,c.user_id AS userId
        FROM ${line("p")} LEFT JOIN claims c ON c.id=p.claim_id
        WHERE p.merchant_id=(${merchant}) AND ${open("p")} AND p.set_aside_at IS NULL
        ORDER BY p.created_at,p.id LIMIT ${PAYMENT_LINE_MAX}`,
    ).bind(activityId),
  ]);
  const rows = (waiting?.results ?? []) as {
    status: string;
    activityId: string | null;
    userId: string | null;
  }[];
  const places = new Map<string, number>();
  for (const [ahead, row] of rows.entries())
    if (row.activityId === activityId && row.userId && row.status === "pending")
      places.set(row.userId, ahead);
  return {
    places,
    stalled: Boolean(
      (state?.results[0] as { stalled: number } | undefined)?.stalled,
    ),
    full: rows.length === PAYMENT_LINE_MAX,
  };
}
