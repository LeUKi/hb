import {
  PAYMENT_RESEND_LIMIT,
  PAYMENT_RESEND_MINUTES,
  PAYMENT_RESEND_WINDOW_MS,
} from "@hb/contracts";
import { and, eq, isNull } from "drizzle-orm";
import { ActivityError, activityNotFound } from "../activities/errors";
import { tellPaymentWatchers } from "../activities/live";
import { createDb } from "../db/client";
import { activities, claims, paymentTasks, users } from "../db/schema";
import type { ApiBindings } from "../env";
import {
  noticeConversionRefused,
  noticePaymentsRefused,
  REFUSAL_NEWS_MS,
} from "../notices/events";
import { resendPointsPayment } from "../points/payments";
import { reachesCredit, simulatesPayments } from "../runtime/controls";
import type { PaymentTaskRow } from "./adapter";
import {
  conversionExists,
  conversionOffer,
  convertHeldPayment,
  readConversionTerms,
  settleConversionQuietly,
} from "./convert";
import {
  CLAIM_REFUSALS_SQL,
  currentPaymentSql,
  originalPaymentSql,
  refusedConversionSql,
} from "./current";
import { effectiveClaimPaymentTask } from "./identity";
import { realQueryDecision } from "./policy";
import {
  endsRefusedSql,
  heldForRecipient,
  heldForRecipientSql,
  recipientRejections,
  resendDeadline,
  unsentForRecipient,
} from "./resend-rules";
import { flushPaymentOutbox } from "./scheduler";

// When the upstream answers a claim's payment with 收款人不存在 (the
// recipient has no LINUX DO Credit account; the answer proves no order was
// made), the payment stops in attention. Its claimant may send it again
// after opening an account: within PAYMENT_RESEND_WINDOW_MS of the first
// such answer, once (PAYMENT_RESEND_LIMIT). A resend is the recovery the
// pipeline already does for an order it cannot vouch for: look the order up
// (there is none), then send it under the same 业务号. Nothing retries it by
// itself, and past the window it is not paid (user's rule): the payments
// job then ends it 未发出, or puts it into the claimant's 🐟额 where its 红包
// says so (endLapsedResends).

/**
 * The claimant asks for their payment again. Returns once it is on its
 * way; the merchant cycle does the rest and the page hears of it live.
 */
export async function resendClaimPayment(
  env: ApiBindings,
  userId: string,
  claimId: string,
) {
  const row = await createDb(env.DB)
    .select({
      task: paymentTasks,
      claimantActive: users.active,
      activity: {
        convertToBalance: activities.convertToBalance,
        funding: activities.funding,
      },
    })
    .from(paymentTasks)
    .innerJoin(claims, eq(claims.id, paymentTasks.claimId))
    .innerJoin(users, eq(users.id, claims.userId))
    .innerJoin(activities, eq(activities.id, claims.activityId))
    .where(
      and(
        eq(claims.id, claimId),
        eq(claims.userId, userId),
        eq(paymentTasks.source, "claim"),
        isNull(paymentTasks.conversionId),
      ),
    )
    .get();
  // 三方积分's payouts are their own (points/payments.ts).
  if (!row) {
    const points = await env.DB.prepare(
      "SELECT 1 AS found FROM points_payments WHERE claim_id=? AND recipient_user_id=?",
    )
      .bind(claimId, userId)
      .first<{ found: number }>();
    if (points) return resendPointsPayment(env, userId, claimId);
    activityNotFound();
  }
  const { task } = row;
  // A button left on another tab would read that the time is up instead.
  if (await conversionExists(env, claimId))
    throw new ActivityError(
      409,
      "PAYMENT_RESEND_NOT_NEEDED",
      "这份奖励已改为转入🐟额，不能重新发送。",
    );
  const now = Date.now();
  const rejections = (await recipientRejections(env, [task.id])).get(task.id);
  if (resendDeadline(task, rejections, now) === null) {
    if (!heldForRecipient(task) && !unsentForRecipient(task))
      throw new ActivityError(
        409,
        "PAYMENT_RESEND_NOT_NEEDED",
        "这笔付款不需要重新发送。",
      );
    // The payments job has yet to convert it: it is not lost.
    const converts =
      row.activity.convertToBalance &&
      conversionOffer(row, await readConversionTerms(env)) !== null;
    const then = converts
      ? "系统将在几分钟内把这份奖励转入你的🐟额。"
      : "本次发放已终止。";
    throw new ActivityError(
      409,
      "PAYMENT_RESEND_CLOSED",
      rejections && rejections.count > PAYMENT_RESEND_LIMIT
        ? `已重新发送过一次，${then}`
        : `重新发送期限已过（被拒后 ${PAYMENT_RESEND_MINUTES} 分钟内有效），${then}`,
    );
  }
  if (task.mode === "simulation") {
    await resendSimulated(env, task, now);
    return;
  }
  // It goes out only as it first went: under the same merchant application.
  const effective = await effectiveClaimPaymentTask(env, task);
  const merchant = await env.DB.prepare(
    "SELECT client_id FROM merchants WHERE id=?",
  )
    .bind(task.merchantId)
    .first<{ client_id: string }>();
  if (merchant?.client_id !== effective.clientId)
    throw new ActivityError(
      409,
      "PAYMENT_RESEND_CLOSED",
      "红包作者换了 LDC 商户，这笔不能重新发送。",
    );
  // 暂停付款 (admin/payment-pause.ts) turns nobody away: their time to ask
  // runs on through it, and one who asked is no longer held (LAPSED). It
  // waits in the line, as every send asks for the switch itself.
  if (
    !reachesCredit(env) ||
    env.LDC_STOP_SENDS === "true" ||
    !(await realQueryDecision(env, task)).allowed
  )
    throw new ActivityError(
      503,
      "PAYMENT_RESEND_UNAVAILABLE",
      "暂时不能发送付款，请稍后再试。",
    );
  const due = Math.max(now, task.queryRetryAfterAt ?? 0);
  const changed = await env.DB.batch([
    // Looked up first; a user's own request starts the send waits over.
    env.DB.prepare(
      `UPDATE payment_tasks SET status='reconciling',reason='resend',send_block_reason=NULL,
        next_action='query',next_query_at=?,next_run_at=?,send_backoff_count=0,updated_at=?
        WHERE id=? AND updated_at=? AND status='attention' AND send_block_reason='recipient'
          AND unknown_outcome=0 AND external_order_id IS NULL AND order_observed_at IS NULL
          AND send_acknowledged_at IS NULL`,
    ).bind(due, due, now, task.id, task.updatedAt),
    // A task keeps one wake in the Outbox: the claim's, made due again.
    env.DB.prepare(
      `INSERT INTO payment_outbox (id,task_id,created_at) SELECT ?,?,?
        WHERE EXISTS(SELECT 1 FROM payment_tasks WHERE id=? AND status='reconciling' AND reason='resend' AND updated_at=?)
        ON CONFLICT(task_id) DO UPDATE SET created_at=excluded.created_at,delivered_at=NULL`,
    ).bind(crypto.randomUUID(), task.id, now, task.id, now),
  ]);
  await resent(env, task.id, changed[0]);
}

/** A simulated payment has no order to look up: simply sent again (§10). */
async function resendSimulated(
  env: ApiBindings,
  task: PaymentTaskRow,
  now: number,
) {
  if (!simulatesPayments(env))
    throw new ActivityError(
      503,
      "PAYMENT_RESEND_UNAVAILABLE",
      "暂时不能发送付款，请稍后再试。",
    );
  const changed = await env.DB.batch([
    env.DB.prepare(
      `UPDATE payment_tasks SET status='pending',reason='resend',send_block_reason=NULL,next_run_at=?,updated_at=?
        WHERE id=? AND updated_at=? AND ${heldForRecipientSql("payment_tasks")}`,
    ).bind(now, now, task.id, task.updatedAt),
    env.DB.prepare(
      `INSERT INTO payment_outbox (id,task_id,created_at) SELECT ?,?,?
        WHERE EXISTS(SELECT 1 FROM payment_tasks WHERE id=? AND status='pending' AND reason='resend' AND updated_at=?)
        ON CONFLICT(task_id) DO UPDATE SET created_at=excluded.created_at,delivered_at=NULL`,
    ).bind(crypto.randomUUID(), task.id, now, task.id, now),
  ]);
  await resent(env, task.id, changed[0]);
}

async function resent(
  env: ApiBindings,
  taskId: string,
  written: D1Result | undefined,
) {
  // Pressed twice, or it moved meanwhile: the first one stands.
  if (!written?.meta.changes)
    throw new ActivityError(
      409,
      "PAYMENT_RESEND_NOT_NEEDED",
      "这笔付款不需要重新发送。",
    );
  console.info(
    JSON.stringify({ event: "ldc_payment_resend_requested", taskId }),
  );
  // The committed Outbox and the Cron sweep stay responsible if these fail.
  await flushPaymentOutbox(env, taskId).catch(() => {
    console.error("payment_resend_wake_failed", { taskId });
  });
  await tellPaymentWatchers(env, taskId).catch(() => {});
}

/** SQL: its resend was refused too, or its time to choose is over. */
const LAPSED = `EXISTS(SELECT 1 FROM payment_attempts a WHERE a.task_id=p.id
    AND a.operation='send' AND a.outcome='rejected' AND a.reason='recipient' AND a.finished_at IS NOT NULL
    AND (p.mode='simulation' OR a.no_order_evidence='protocol_rejection_v1')
    GROUP BY a.task_id HAVING COUNT(*)>? OR MIN(a.finished_at)<=?)`;

/**
 * What the 5-minute job does with a payment held for its recipient whose
 * time to be sent again is over (resendDeadline: past the window, or sent
 * again and refused again); nothing else would ever move it. It ends
 * 未发出, as a refused 转出 does, so it no longer reads as one to see to
 * (docs/redesign/05-hongbao.md §3), or goes into its claimant's 🐟额 where
 * its 红包 says so (docs/claim-convert-design.md §6.4). One refused for
 * good, to its claimant or as a conversion's, ends with no such time. Each
 * part stands by itself: one that fails holds no other back. Returns how
 * many moved.
 */
export async function endLapsedResends(env: ApiBindings, now = Date.now()) {
  const parts = await Promise.allSettled([
    endUnconverted(env, now),
    endRefusedClaims(env, now),
    endRefusedConversions(env, now),
    convertLapsed(env, now),
  ]);
  const failed = parts.find((part) => part.status === "rejected");
  if (failed) throw failed.reason;
  return parts.reduce(
    (sum, part) => sum + (part.status === "fulfilled" ? part.value : 0),
    0,
  );
}

/** Of 红包 that do not convert: ended. */
async function endUnconverted(env: ApiBindings, now: number) {
  const ended = await env.DB.prepare(
    `UPDATE payment_tasks SET status='failed',next_action='none',updated_at=?
      WHERE id IN (SELECT p.id FROM payment_tasks p
        JOIN claims c ON c.id=p.claim_id JOIN activities a ON a.id=c.activity_id
        WHERE ${heldForRecipientSql("p")} AND a.convert_to_balance=0 AND ${LAPSED}
        ORDER BY p.updated_at LIMIT 50)
        AND status='attention'
      RETURNING id`,
  )
    .bind(now, PAYMENT_RESEND_LIMIT, now - PAYMENT_RESEND_WINDOW_MS)
    .all<{ id: string }>();
  for (const { id } of ended.results) await tellLapsed(env, id);
  return ended.results.length;
}

async function tellLapsed(env: ApiBindings, taskId: string) {
  console.info(JSON.stringify({ event: "ldc_payment_resend_lapsed", taskId }));
  await tellPaymentWatchers(env, taskId).catch(() => {});
}

/**
 * Payments to their claimants that Credit refused for good, with no order
 * made (endsRefusedSql): the merchant is the claimant's own Credit account,
 * or the order was not taken. 重新发送 and 转入🐟额 are for one with no
 * Credit account; before 2026-12-27 these stayed 发放异常, 未完成 for ever.
 * Their claimants are told, and so are those of the last hour a failed read
 * or a stopped process left untold (as settleEndedConversions).
 */
async function endRefusedClaims(env: ApiBindings, now: number) {
  const ended = await env.DB.prepare(REFUSED_CLAIMS_SQL)
    .bind(now)
    .all<{ id: string }>();
  const ids = ended.results.map(({ id }) => id);
  // The open pages first: only a 私信 is made up for by the next run.
  for (const id of ids) {
    console.info(
      JSON.stringify({ event: "ldc_payment_refused_ended", taskId: id }),
    );
    await tellPaymentWatchers(env, id).catch(() => {});
  }
  const untold = await env.DB.prepare(UNTOLD_REFUSALS_SQL)
    .bind(now - UNTOLD_CLAIMED_MS, now - UNTOLD_MS, now - REFUSAL_NEWS_MS)
    .all<{ id: string }>();
  await noticePaymentsRefused(
    env,
    [...new Set([...ids, ...untold.results.map(({ id }) => id)])],
    now,
  );
  return ids.length;
}

/**
 * Bound: now. By the status index: it reads the payments in attention, a
 * handful, and each one's attempts. The state is asked again as it is
 * written; both are one statement, so no send comes between them.
 */
export const REFUSED_CLAIMS_SQL = `UPDATE payment_tasks SET status='failed',reason=send_block_reason,next_action='none',updated_at=?
  WHERE id IN (SELECT p.id FROM payment_tasks p WHERE ${endsRefusedSql("p")} ORDER BY p.updated_at LIMIT 50)
    AND status='attention'
  RETURNING id`;

/** How far back one ended is still looked for whose claimant was not told. */
const UNTOLD_MS = 3_600_000;
/** And how long ago it was claimed: what the index is read by. */
const UNTOLD_CLAIMED_MS = 30 * 86_400_000;
/** Bound: claimed since, ended since, refused since. */
export const UNTOLD_REFUSALS_SQL = `SELECT p.id FROM payment_tasks p JOIN claims c ON c.id=p.claim_id
  WHERE p.status='failed' AND p.created_at>=? AND p.updated_at>=?
    AND p.source='claim' AND ${originalPaymentSql("p")} AND ${currentPaymentSql("p")}
    AND p.send_block_reason IN (${CLAIM_REFUSALS_SQL})
    AND (SELECT MAX(a.finished_at) FROM payment_attempts a WHERE a.task_id=p.id AND a.operation='send')>=?
    AND NOT EXISTS(SELECT 1 FROM notifications n
      WHERE n.dedupe_key='payout_failed:'||c.activity_id||':'||c.user_id)
  LIMIT 50`;

/**
 * 转入🐟额's own payments, refused by Credit with no order made: the 站长's
 * account has a problem, or is the sender's own. There is nobody to wait
 * for, so they end at once.
 */
async function endRefusedConversions(env: ApiBindings, now: number) {
  const ended = await env.DB.prepare(
    `UPDATE payment_tasks SET status='failed',next_action='none',updated_at=?
      WHERE id IN (SELECT p.id FROM payment_tasks p
        WHERE ${refusedConversionSql("p")} AND p.source='claim'
          AND p.unknown_outcome=0 AND p.external_order_id IS NULL
          AND p.order_observed_at IS NULL AND p.send_acknowledged_at IS NULL
          AND NOT EXISTS(SELECT 1 FROM payment_attempts a WHERE a.task_id=p.id AND a.finished_at IS NULL)
          AND EXISTS(SELECT 1 FROM payment_attempts a WHERE a.task_id=p.id
            AND a.operation='send' AND a.outcome='rejected' AND a.reason=p.send_block_reason
            AND (p.mode='simulation' OR a.no_order_evidence='protocol_rejection_v1'))
        ORDER BY p.updated_at LIMIT 50)
        AND status='attention'
      RETURNING id`,
  )
    .bind(now)
    .all<{ id: string }>();
  for (const { id } of ended.results) {
    await settleConversionQuietly(env, id);
    await noticeConversionRefused(env, id);
    await tellLapsed(env, id);
  }
  return ended.results.length;
}

/** At most this many conversions are started in a run. */
const CONVERT_PAGE = 20;
/** Not converted this long after it should have been: worth a look. */
const STUCK_MS = 30 * 60_000;

/** Of 红包 that convert: into the claimant's 🐟额, or ended when it cannot. */
async function convertLapsed(env: ApiBindings, now: number) {
  const lapsed = await env.DB.prepare(
    `SELECT p.id FROM payment_tasks p
      JOIN claims c ON c.id=p.claim_id JOIN activities a ON a.id=c.activity_id
      WHERE ${heldForRecipientSql("p")} AND a.convert_to_balance=1 AND ${LAPSED}
      ORDER BY p.updated_at LIMIT ?`,
  )
    .bind(PAYMENT_RESEND_LIMIT, now - PAYMENT_RESEND_WINDOW_MS, CONVERT_PAGE)
    .all<{ id: string }>();
  if (!lapsed.results.length) return 0;
  const ids = lapsed.results.map((row) => row.id);
  const [terms, rejections] = await Promise.all([
    readConversionTerms(env),
    recipientRejections(env, ids),
  ]);
  let moved = 0;
  for (const id of ids) {
    const refused = rejections.get(id);
    const result = await convertHeldPayment(
      env,
      {
        taskId: id,
        triggeredBy:
          refused && refused.count > PAYMENT_RESEND_LIMIT ? "refused" : "lapse",
        terms,
      },
      now,
    ).catch((error) => {
      console.error("claim_conversion_failed", {
        taskId: id,
        error: String(error),
      });
      return { kind: "raced" as const };
    });
    if (result.kind === "converted") {
      moved++;
      continue;
    }
    if (result.kind === "closed") {
      const ended = await env.DB.prepare(
        `UPDATE payment_tasks SET status='failed',next_action='none',updated_at=?
          WHERE id=? AND ${heldForRecipientSql("payment_tasks")}`,
      )
        .bind(now, id)
        .run();
      if (ended.meta.changes) {
        moved++;
        await tellLapsed(env, id);
      }
      continue;
    }
    // Something moved between reading and writing, or it failed: it is kept,
    // behind the others, for the next run to look at again.
    await env.DB.prepare(
      "UPDATE payment_tasks SET updated_at=? WHERE id=? AND status='attention'",
    )
      .bind(now, id)
      .run();
    if (refused && now - refused.first >= PAYMENT_RESEND_WINDOW_MS + STUCK_MS)
      console.error("claim_conversion_stuck", { taskId: id });
  }
  return moved;
}
