// 奖励发放：余额不足终止 (docs/payout-stop-design.md §1, §6, §7). A merchant
// whose Credit balance ran short is retried as before; this keeps when its
// wait began, and three days on stops what it never sent. The payment
// engines are not changed: the maintenance job runs this every five
// minutes, from what the tables say. The wait ends only when nothing is
// left to send.
import { PAYOUT_FUNDS_WAIT_MS } from "@hb/contracts";
import { refreshEnded } from "../activities/ended-object";
import { ActivityError } from "../activities/errors";
import { tellPaymentWatchers } from "../activities/live";
import type { ApiBindings } from "../env";
import { noticePayoutStopped, noticePayoutWaiting } from "../notices/events";
import { activityObject } from "../runtime/objects";
import type { PaymentTaskRow } from "./adapter";

/**
 * When a wait begun at `since` stops (ms), or null once that is past: it
 * then stops at the next run, or, while 暂停付款 holds it (sendingSince), at
 * a time nobody can give yet. Everything that says until when reads it
 * here, so no page gives a deadline that is over; null still waits.
 */
export function fundsStopOf(since: number, now = Date.now()) {
  const stopAt = since + PAYOUT_FUNDS_WAIT_MS;
  return stopAt > now ? stopAt : null;
}

/** The same as pages take it (ISO). */
export const isoStop = (stopAt: number | null) =>
  stopAt === null ? null : new Date(stopAt).toISOString();

/** Its wait, when it is waiting on funds (else null), and when that stops. */
export async function fundsWaitOf(env: ApiBindings, merchantId: string) {
  const waits = await fundsHolds(env, [merchantId]);
  const stopAt = waits.get(merchantId);
  return stopAt === undefined ? null : { stopAt };
}

/**
 * Still to be sent, for certain: waiting its turn, refused, or looked up
 * after a refusal, as each one is before it goes again, and over and over
 * while 暂停付款 keeps it from going. One with an order, or that may have
 * one, is not: its end is what the lookups are to find out.
 */
export function stillToSend(
  task: Pick<
    PaymentTaskRow,
    | "status"
    | "unknownOutcome"
    | "externalOrderId"
    | "orderObservedAt"
    | "sendAcknowledgedAt"
  >,
) {
  return (
    task.status === "pending" ||
    task.status === "waiting" ||
    (task.status === "reconciling" &&
      !task.unknownOutcome &&
      task.externalOrderId === null &&
      task.orderObservedAt === null &&
      task.sendAcknowledgedAt === null)
  );
}

/** SQL: the same. */
export const stillToSendSql = (p: string) =>
  `(${p}.status IN ('pending','waiting') OR (${p}.status='reconciling' AND ${p}.unknown_outcome=0
    AND ${p}.external_order_id IS NULL AND ${p}.order_observed_at IS NULL AND ${p}.send_acknowledged_at IS NULL))`;

/**
 * A 商户直发红包 whose merchant waits on funds takes no new claim or
 * sign-up until its payments go through (docs/payout-stop-design.md §6).
 */
export async function assertMerchantFunded(
  env: ApiBindings,
  activity: { funding: string; merchantId: string | null },
) {
  if (activity.funding !== "merchant" || !activity.merchantId) return;
  if ((await fundsWaitOf(env, activity.merchantId)) === null) return;
  throw new ActivityError(
    409,
    "MERCHANT_FUNDS_PAUSED",
    "红包作者的 LDC 商户余额不足，领取已暂停。未发放的奖励全部发出后，领取将自动恢复。",
  );
}

/** A 红包's page: its claims wait on its merchant's funds, until when. */
export async function fundsPausedOf(
  env: ApiBindings,
  activity: {
    funding: string;
    merchantId: string | null;
    openedAt: number | null;
    endedAt: number | null;
  },
) {
  if (
    activity.funding !== "merchant" ||
    !activity.merchantId ||
    activity.openedAt === null ||
    activity.endedAt !== null
  )
    return {};
  const wait = await fundsWaitOf(env, activity.merchantId);
  return wait ? { fundsPaused: { stopAt: isoStop(wait.stopAt) } } : {};
}

/**
 * The merchants among `merchantIds` waiting on funds, with when they stop
 * (fundsStopOf: null for one whose time is over).
 */
export async function fundsHolds(
  env: ApiBindings,
  merchantIds: string[],
): Promise<Map<string, number | null>> {
  const ids = [...new Set(merchantIds)];
  if (!ids.length) return new Map();
  const rows = await env.DB.prepare(
    `SELECT id, funds_wait_since AS since FROM merchants
      WHERE id IN (SELECT value FROM json_each(?)) AND funds_wait_since IS NOT NULL`,
  )
    .bind(JSON.stringify(ids))
    .all<{ id: string; since: number }>();
  const now = Date.now();
  return new Map(
    rows.results.map((row) => [row.id, fundsStopOf(row.since, now)]),
  );
}

/**
 * Every five minutes: a wait begins once a payment is held by 余额不足,
 * counted from the merchant's oldest payment still unsent (one or two paid
 * through now and then, as a balance that trickles in allows, do not restart
 * it), but in production never from before the switch last changed: while
 * 暂停付款 was on nothing was tried and nobody was told, and with that time
 * counted a first refusal after a long pause would end it all within the
 * hour, unsaid (review 2026-12-27). A wait that had begun keeps its start.
 * Its sender is told once; a wait with nothing left to send is dropped (one
 * standing aside waits for no funds: aside.ts);
 * pages open on its 红包 hear each wait begin and end; and a wait three
 * days old stops, but not while payments are held (sendingSince), nor
 * where Credit has paid since they went on and not said 余额不足 again: a
 * long queue topped up meanwhile is still being paid out, and what is
 * left of it would never be. Returns how many payments stopped.
 */
export async function sweepFundsWaits(env: ApiBindings, now = Date.now()) {
  const began = await env.DB.prepare(
    `UPDATE merchants SET funds_wait_since=COALESCE((
        SELECT MAX(MIN(t.created_at),COALESCE((
          SELECT c.updated_at FROM platform_controls c WHERE c.id='global' AND ?2=1),0))
        FROM payment_tasks t
        WHERE t.merchant_id=merchants.id AND t.source='claim'
          AND t.status IN ('pending','sending','reconciling','waiting') AND t.set_aside_at IS NULL),?1)
      WHERE id IN (SELECT DISTINCT merchant_id FROM payment_tasks
          WHERE status='waiting' AND reason='funds' AND source='claim')
        AND kind='author' AND funds_wait_since IS NULL
      RETURNING id`,
  )
    .bind(now, Number(env.APP_ENV === "production"))
    .all<{ id: string }>();
  // Its sender hears of each wait once, with until when (payout-stop §4);
  // one already past its three days (a wait from before this rule) only
  // hears that it stopped.
  const told = await env.DB.prepare(
    `UPDATE merchants SET funds_noticed_at=funds_wait_since
      WHERE funds_wait_since IS NOT NULL AND funds_noticed_at IS NOT funds_wait_since
      RETURNING id, funds_wait_since AS since`,
  ).all<{ id: string; since: number }>();
  for (const merchant of told.results)
    if (fundsStopOf(merchant.since, now) !== null)
      await noticePayoutWaiting(env, merchant.id, merchant.since);
  const over = await env.DB.prepare(
    `UPDATE merchants SET funds_wait_since=NULL
      WHERE funds_wait_since IS NOT NULL AND NOT EXISTS(SELECT 1 FROM payment_tasks t
        WHERE t.merchant_id=merchants.id AND t.source='claim'
          AND t.status IN ('pending','sending','reconciling','waiting') AND t.set_aside_at IS NULL)
      RETURNING id`,
  ).all<{ id: string }>();
  await announceFundsChange(env, [
    ...began.results.map((row) => row.id),
    ...over.results.map((row) => row.id),
  ]);
  const onSince = await sendingSince(env);
  if (onSince === null || now - onSince < AFTER_PAUSE_MS) return 0;
  const answered = (how: string) => `EXISTS(SELECT 1 FROM payment_tasks t
        JOIN payment_attempts a ON a.task_id=t.id AND a.started_at>=?2
        WHERE t.merchant_id=m.id AND ${how})`;
  const due = await env.DB.prepare(
    `SELECT m.id, m.funds_wait_since AS since FROM merchants m
      WHERE m.funds_wait_since IS NOT NULL AND m.funds_wait_since<=?1 AND m.lease_token IS NULL
        AND NOT (${answered("a.outcome='succeeded'")}
          AND NOT ${answered("a.operation='send' AND a.reason='funds'")})
      ORDER BY m.funds_wait_since LIMIT 5`,
  )
    .bind(now - PAYOUT_FUNDS_WAIT_MS, onSince)
    .all<{ id: string; since: number }>();
  let stopped = 0;
  for (const merchant of due.results)
    stopped += await stopMerchant(env, merchant.id, merchant.since, now);
  return stopped;
}

/** A payment held through 暂停付款 is tried again within this. */
const AFTER_PAUSE_MS = 3_600_000;

/**
 * Since when real payments may go out, or null while they are held, by
 * 暂停付款 (admin/payment-pause.ts) or by a deployment that stops sends: a
 * balance topped up meanwhile has not been tried, so no wait stops yet. It
 * is the switch's last change; the deployment's has no time of its own.
 * The hour after it is there as the jobs of one run go side by side: this
 * one could stop what another is about to send.
 */
async function sendingSince(env: ApiBindings) {
  if (env.LDC_STOP_SENDS === "true") return null;
  if (env.APP_ENV !== "production") return 0;
  const control = await env.DB.prepare(
    "SELECT allow_real_send AS send,updated_at AS changedAt FROM platform_controls WHERE id='global'",
  ).first<{ send: number; changedAt: number }>();
  return control?.send === 1 ? control.changedAt : null;
}

/**
 * A wait began or ended: the open 红包 of these merchants show claims
 * paused (fundsPaused) or going on again, and their pages hear it pushed.
 * The change is on the merchant, not on any 红包's row, so nothing else
 * would push it, and a page on the live channel does not poll: claims
 * stayed paused there after the wait ended (sweep 2026-11-21, F1). As
 * fundsPausedOf picks them; the merchant is the sender's own, as a claim
 * on it needs (claim-service.ts), so the author index finds them.
 */
async function announceFundsChange(env: ApiBindings, merchantIds: string[]) {
  if (!merchantIds.length) return;
  const open = await env.DB.prepare(
    `SELECT a.id FROM merchants m
      JOIN activities a ON a.author_id=m.author_id AND a.merchant_id=m.id
      WHERE m.id IN (SELECT value FROM json_each(?)) AND a.funding='merchant'
        AND a.deleted_at IS NULL AND a.opened_at IS NOT NULL AND a.ended_at IS NULL`,
  )
    .bind(JSON.stringify(merchantIds))
    .all<{ id: string }>();
  for (const { id } of open.results) {
    try {
      await (
        await activityObject(env, id).fetch(
          `https://activity.internal/internal/activities/${encodeURIComponent(id)}/live/announce`,
          { method: "POST" },
        )
      ).arrayBuffer();
    } catch {
      // Its pages catch up as they read it again (a reload, a guest's poll).
    }
  }
}

/**
 * Three days short: every payment of it never sent, or held by 余额不足
 * with nothing in flight, ends failed (reason funds); one with an order or
 * an unknown end is left to its checks. Its open 红包 end. One batch, so a
 * lease taken meanwhile (a send starting) leaves it all for the next run.
 */
async function stopMerchant(
  env: ApiBindings,
  merchantId: string,
  since: number,
  now: number,
) {
  const held = `EXISTS(SELECT 1 FROM merchants m WHERE m.id=?2 AND m.lease_token IS NULL AND m.funds_wait_since=?3)`;
  const [tasks, ended] = await env.DB.batch([
    env.DB.prepare(
      `UPDATE payment_tasks SET status='failed',reason='funds',send_block_reason='funds',
          next_action='none',updated_at=?1
        WHERE merchant_id=?2 AND source='claim' AND unknown_outcome=0
          AND external_order_id IS NULL AND order_observed_at IS NULL AND send_acknowledged_at IS NULL
          AND ((status='pending' AND first_send_at IS NULL
              AND NOT EXISTS(SELECT 1 FROM payment_attempts a WHERE a.task_id=payment_tasks.id))
            OR (status='waiting' AND reason='funds'
              AND NOT EXISTS(SELECT 1 FROM payment_attempts a WHERE a.task_id=payment_tasks.id AND a.finished_at IS NULL)))
          AND ${held}
        RETURNING id`,
    ).bind(now, merchantId, since),
    env.DB.prepare(
      `UPDATE activities SET ended_at=?1,end_reason='funds',version=version+1,updated_at=?1
        WHERE merchant_id=?2 AND funding='merchant' AND reward_type='ldc' AND deleted_at IS NULL
          AND opened_at IS NOT NULL AND ended_at IS NULL AND ${held}
        RETURNING id`,
    ).bind(now, merchantId, since),
    env.DB.prepare(
      `UPDATE merchants SET funds_wait_since=NULL,
          active_task_id=CASE WHEN EXISTS(SELECT 1 FROM payment_tasks t WHERE t.id=merchants.active_task_id AND t.status='failed') THEN NULL ELSE active_task_id END,
          paused_reason=CASE WHEN active_task_id IS NULL OR EXISTS(SELECT 1 FROM payment_tasks t WHERE t.id=merchants.active_task_id AND t.status='failed') THEN NULL ELSE paused_reason END
        WHERE id=?1 AND lease_token IS NULL AND funds_wait_since=?2`,
    ).bind(merchantId, since),
  ]);
  const taskIds = (tasks?.results ?? []) as { id: string }[];
  const activityIds = ((ended?.results ?? []) as { id: string }[]).map(
    (row) => row.id,
  );
  if (!taskIds.length && !activityIds.length) return 0;
  console.info(
    JSON.stringify({
      event: "ldc_payout_funds_stopped",
      merchantId,
      payments: taskIds.length,
      activities: activityIds.length,
    }),
  );
  // Pages open on them hear it; a timed draw closes with no draw.
  for (const id of activityIds) await refreshEnded(env, id);
  for (const { id } of taskIds)
    await tellPaymentWatchers(env, id).catch(() => {});
  await noticePayoutStopped(
    env,
    merchantId,
    since,
    taskIds.map((row) => row.id),
  );
  return taskIds.length;
}
