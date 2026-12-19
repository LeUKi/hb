import {
  type ClaimConvertStats,
  formatAmount,
  quoteConversion,
  type TopupQuote,
} from "@hb/contracts";
import { eq } from "drizzle-orm";
import { ActivityError, activityNotFound } from "../activities/errors";
import { tellPaymentWatchers } from "../activities/live";
import { createDb } from "../db/client";
import {
  activities,
  claims,
  merchants,
  paymentTasks,
  users,
} from "../db/schema";
import type { ApiBindings } from "../env";
import {
  noticeClaimConverted,
  noticeConversionRefused,
} from "../notices/events";
import type { PaymentTaskRow } from "./adapter";
import { conversionBusinessNo } from "./business-no";
import { CONVERSION_REFUSALS_SQL } from "./current";
import { claimPaymentParameterDigest } from "./identity";
import {
  heldForRecipient,
  heldForRecipientSql,
  recipientRejections,
  resendDeadline,
  unsentForRecipient,
} from "./resend-rules";
import { flushPaymentOutbox } from "./scheduler";

// 发放失败转入🐟额 (docs/claim-convert-design.md): when Credit finds no
// account for a claimant, and the 红包 allows it, the refused payment is
// superseded by one from the same merchant to the 站长's Credit account, and
// the claimant's 🐟额 is credited once Credit confirms it. claim_conversions
// keeps each one; a claim is converted at most once.

/** What a conversion needs of the site as it stands, read once for a batch. */
export type ConversionTerms = {
  feePercent: number;
  settingsVersion: number;
  /** The platform app's author, who is paid. */
  owner: { userId: string; externalId: string; username: string };
};

/** Null when none can start: switched off, no platform app, or its author stopped. */
export function readConversionTerms(
  env: ApiBindings,
): Promise<ConversionTerms | null> {
  return env.DB.prepare(
    `SELECT s.claim_convert_fee_percent AS feePercent, s.version AS settingsVersion,
        u.id AS userId, u.external_id AS externalId, u.username
      FROM balance_settings s
      JOIN merchants m ON m.kind='platform' AND m.usage_status='current'
      JOIN users u ON u.id=m.author_id
      WHERE s.id='global' AND s.claim_convert_enabled=1
        AND s.claim_convert_fee_percent BETWEEN 0 AND 50 AND u.active=1`,
  )
    .first<{
      feePercent: number;
      settingsVersion: number;
      userId: string;
      externalId: string;
      username: string;
    }>()
    .then(
      (row) =>
        row && {
          feePercent: row.feePercent,
          settingsVersion: row.settingsVersion,
          owner: {
            userId: row.userId,
            externalId: row.externalId,
            username: row.username,
          },
        },
    );
}

/** What this payment would bring if it were converted now; null when it cannot be. */
export function conversionOffer(
  payment: {
    task: PaymentTaskRow;
    activity: { convertToBalance: boolean; funding: string };
    claimantActive: boolean;
  },
  terms: ConversionTerms | null,
): TopupQuote | null {
  if (
    !terms ||
    !payment.activity.convertToBalance ||
    payment.activity.funding !== "merchant" ||
    !payment.claimantActive ||
    !heldForRecipient(payment.task)
  )
    return null;
  const quote = quoteConversion(terms.feePercent, payment.task.amountMinor);
  return quote.creditMinor > 0 ? quote : null;
}

export type ConversionTrigger = "claimant" | "lapse" | "refused";

type ConversionResult =
  /** `paymentId` is null when the 🐟 was credited with no payment (direct). */
  | { kind: "converted"; paymentId: string | null }
  /** It would bring something else than what the claimant agreed to. */
  | { kind: "changed" }
  /** Not on offer, as everything stands. */
  | { kind: "closed" }
  /** Something moved between reading and writing: nothing was written. */
  | { kind: "raced" };

/** The 🐟 of a conversion that is done, once; `where` finds the conversion. */
function creditStatement(
  env: ApiBindings,
  where: string,
  ...values: (string | number)[]
) {
  return env.DB.prepare(`INSERT INTO balance_entries
    (id,user_id,kind,available_delta_minor,locked_delta_minor,lock_id,claim_id,created_at)
    SELECT ?,v.user_id,'hongbao',v.credit_minor,0,v.id,v.claim_id,v.credited_at
    FROM claim_conversions v WHERE ${where} AND v.status='done'
      AND NOT EXISTS(SELECT 1 FROM balance_entries e WHERE e.claim_id=v.claim_id AND e.kind='hongbao')`).bind(
    crypto.randomUUID(),
    ...values,
  );
}

/**
 * Turns a payment held for its recipient into a conversion, in one batch
 * whose first statement re-checks everything read here (§6.2); the rest
 * follow from that one's row. On the 站长's own 红包 no payment is needed:
 * the 🐟 are credited at once.
 */
export async function convertHeldPayment(
  env: ApiBindings,
  input: {
    taskId: string;
    triggeredBy: ConversionTrigger;
    terms: ConversionTerms | null;
    /** What the claimant was shown it brings, in cents. */
    expectCredit?: number;
  },
  now = Date.now(),
): Promise<ConversionResult> {
  const row = await createDb(env.DB)
    .select({
      task: paymentTasks,
      claimantActive: users.active,
      activity: {
        authorId: activities.authorId,
        convertToBalance: activities.convertToBalance,
        funding: activities.funding,
      },
      merchant: { clientId: merchants.clientId, version: merchants.version },
    })
    .from(paymentTasks)
    .innerJoin(claims, eq(claims.id, paymentTasks.claimId))
    .innerJoin(users, eq(users.id, claims.userId))
    .innerJoin(activities, eq(activities.id, claims.activityId))
    .innerJoin(merchants, eq(merchants.id, paymentTasks.merchantId))
    .where(eq(paymentTasks.id, input.taskId))
    .get();
  if (!row?.task.claimId || !heldForRecipient(row.task))
    return { kind: "raced" };
  const { task, activity, merchant } = row;
  const { terms } = input;
  const quote = conversionOffer(row, terms);
  if (!terms || !quote) return { kind: "closed" };
  if (
    input.expectCredit !== undefined &&
    input.expectCredit !== quote.creditMinor
  )
    return { kind: "changed" };

  const { owner } = terms;
  const direct = activity.authorId === owner.userId;
  const conversionId = crypto.randomUUID();
  const paymentId = crypto.randomUUID();
  const businessNo = conversionBusinessNo(row.task.claimId);
  const recipientId =
    task.mode === "simulation"
      ? `simulation:${owner.externalId}`
      : owner.externalId;
  const statements = [
    env.DB.prepare(`INSERT INTO claim_conversions
      (id,claim_id,activity_id,user_id,task_id,via,triggered_by,merchant_id,client_id,business_no,
       recipient_user_id,recipient_id,recipient_username,amount_minor,fee_percent,fee_minor,credit_minor,
       settings_version,status,created_at,credited_at,updated_at)
      SELECT ?1,c.id,a.id,c.user_id,p.id,?2,?3,m.id,m.client_id,?4,o.id,?5,o.username,p.amount_minor,
        s.claim_convert_fee_percent,?6,?7,s.version,?8,?9,?10,?9
      FROM payment_tasks p JOIN claims c ON c.id=p.claim_id JOIN activities a ON a.id=c.activity_id
      JOIN merchants m ON m.id=p.merchant_id
      JOIN balance_settings s ON s.id='global'
      JOIN merchants f ON f.kind='platform' AND f.usage_status='current'
      JOIN users o ON o.id=f.author_id
      WHERE p.id=?11 AND p.updated_at=?12 AND ${heldForRecipientSql("p")}
        AND a.convert_to_balance=1 AND s.claim_convert_enabled=1 AND s.claim_convert_fee_percent=?13
        AND o.id=?14 AND o.external_id=?15 AND o.username=?16
        AND m.version=?17 AND m.client_id=?18`).bind(
      conversionId,
      direct ? "direct" : "payment",
      input.triggeredBy,
      businessNo,
      recipientId,
      quote.feeMinor,
      quote.creditMinor,
      direct ? "done" : "sending",
      now,
      direct ? now : null,
      task.id,
      task.updatedAt,
      terms.feePercent,
      owner.userId,
      owner.externalId,
      owner.username,
      merchant.version,
      merchant.clientId,
    ),
    env.DB.prepare(`UPDATE payment_tasks
      SET status='failed',reason='converted',next_action='none',superseded_at=?,updated_at=?
      WHERE id=? AND status='attention' AND EXISTS(SELECT 1 FROM claim_conversions WHERE id=?)`).bind(
      now,
      now,
      task.id,
      conversionId,
    ),
  ];
  if (direct) {
    statements.push(creditStatement(env, "v.id=?", conversionId));
  } else {
    const recoveryPolicy =
      task.mode === "real" ? ("claim_same_order_v1" as const) : null;
    const parameterDigest = recoveryPolicy
      ? await claimPaymentParameterDigest({
          id: paymentId,
          claimId: task.claimId,
          source: "claim",
          acceptanceId: null,
          merchantId: task.merchantId,
          clientId: merchant.clientId,
          businessNo,
          recipientId,
          recipientUsername: owner.username,
          amountMinor: task.amountMinor,
          mode: task.mode,
          recoveryPolicy,
        })
      : null;
    statements.push(
      env.DB.prepare(`INSERT INTO payment_tasks
        (id,claim_id,source,conversion_id,merchant_id,client_id,business_no,recipient_id,recipient_username,
         amount_minor,mode,status,next_run_at,created_at,updated_at,recovery_policy,parameter_digest)
        SELECT ?1,v.claim_id,'claim',v.id,v.merchant_id,v.client_id,v.business_no,v.recipient_id,v.recipient_username,
          v.amount_minor,?2,'pending',?3,?3,?3,?4,?5
        FROM claim_conversions v WHERE v.id=?6 AND v.status='sending'`).bind(
        paymentId,
        task.mode,
        now,
        recoveryPolicy,
        parameterDigest,
        conversionId,
      ),
      env.DB.prepare(
        "INSERT INTO payment_outbox (id,task_id,created_at) SELECT ?,p.id,? FROM payment_tasks p WHERE p.id=?",
      ).bind(crypto.randomUUID(), now, paymentId),
    );
  }
  const written = await env.DB.batch(statements);
  if (!written[0]?.meta.changes) return { kind: "raced" };
  console.info(
    JSON.stringify({
      event: "claim_conversion_started",
      conversionId,
      taskId: task.id,
      triggeredBy: input.triggeredBy,
      via: direct ? "direct" : "payment",
    }),
  );
  // The committed Outbox and the Cron sweep stay responsible if these fail.
  if (!direct)
    await flushPaymentOutbox(env, paymentId).catch(() => {
      console.error("claim_conversion_wake_failed", { taskId: paymentId });
    });
  await tellPaymentWatchers(env, task.id).catch(() => {});
  if (direct) await noticeClaimConverted(env, task.id);
  return { kind: "converted", paymentId: direct ? null : paymentId };
}

/** A claim is converted once: whether this one was. */
export async function conversionExists(env: ApiBindings, claimId: string) {
  return Boolean(
    await env.DB.prepare(
      "SELECT 1 AS found FROM claim_conversions WHERE claim_id=?",
    )
      .bind(claimId)
      .first(),
  );
}

/**
 * The claimant chose 转入🐟额 (§6.3), agreeing to `creditMinor`. Returns once
 * it is on its way, or already was: pressed twice, or beside the job.
 */
export async function convertClaimPayment(
  env: ApiBindings,
  userId: string,
  claimId: string,
  creditMinor: number,
) {
  // A second look only when something moved under the first.
  for (let tries = 0; tries < 2; tries++) {
    const row = await env.DB.prepare(
      `SELECT c.id,(SELECT p.id FROM payment_tasks p WHERE p.claim_id=c.id AND p.source='claim'
          AND p.conversion_id IS NULL) AS taskId
        FROM claims c WHERE c.id=? AND c.user_id=?`,
    )
      .bind(claimId, userId)
      .first<{ id: string; taskId: string | null }>();
    if (!row) activityNotFound();
    if (await conversionExists(env, claimId)) return;
    const task =
      row.taskId === null
        ? undefined
        : await createDb(env.DB)
            .select()
            .from(paymentTasks)
            .where(eq(paymentTasks.id, row.taskId))
            .get();
    if (!task || (!heldForRecipient(task) && !unsentForRecipient(task)))
      throw new ActivityError(
        409,
        "PAYMENT_CONVERT_NOT_NEEDED",
        "这份奖励不需要转入🐟额。",
      );
    const now = Date.now();
    const rejections = (await recipientRejections(env, [task.id])).get(task.id);
    if (resendDeadline(task, rejections, now) === null) conversionClosed();
    const result = await convertHeldPayment(
      env,
      {
        taskId: task.id,
        triggeredBy: "claimant",
        terms: await readConversionTerms(env),
        expectCredit: creditMinor,
      },
      now,
    );
    if (result.kind === "converted") return;
    if (result.kind === "changed")
      throw new ActivityError(
        409,
        "PAYMENT_CONVERT_CHANGED",
        "到账的🐟数量变了，请核对新的数量后再确认。",
      );
    if (result.kind === "closed") conversionClosed();
  }
  conversionClosed();
}

function conversionClosed(): never {
  throw new ActivityError(
    409,
    "PAYMENT_CONVERT_CLOSED",
    "这份奖励现在不能转入🐟额。",
  );
}

/**
 * A conversion's own end, with its payment's: credited once that is
 * confirmed, failed once that is (§6.5). In a batch of its own, after the
 * payment's result is written: were this refused inside that one, the
 * payment would be looked up again and again with the merchant's later ones
 * behind it, its LDC already paid. Repeating it changes nothing.
 */
export async function settleConversion(
  env: ApiBindings,
  taskId: string,
  now = Date.now(),
) {
  await env.DB.batch([
    env.DB.prepare(`UPDATE claim_conversions SET status='done',credited_at=?,updated_at=?
      WHERE id=(SELECT conversion_id FROM payment_tasks WHERE id=? AND status='confirmed') AND status='sending'`).bind(
      now,
      now,
      taskId,
    ),
    creditStatement(
      env,
      "v.id=(SELECT conversion_id FROM payment_tasks WHERE id=?)",
      taskId,
    ),
    env.DB.prepare(`UPDATE claim_conversions SET status='failed',
      failure_reason=(SELECT COALESCE(send_block_reason,reason) FROM payment_tasks WHERE id=?),failed_at=?,updated_at=?
      WHERE id=(SELECT conversion_id FROM payment_tasks WHERE id=? AND status='failed') AND status='sending'`).bind(
      taskId,
      now,
      now,
      taskId,
    ),
  ]);
}

/** settleConversion where a failure must not undo what came before it. */
export async function settleConversionQuietly(
  env: ApiBindings,
  taskId: string,
) {
  try {
    await settleConversion(env, taskId);
    return true;
  } catch (error) {
    console.error("claim_conversion_settle_failed", {
      taskId,
      error: String(error),
    });
    return false;
  }
}

/** At most this many are settled in a run; the rest wait for the next. */
const SETTLE_PAGE = 20;
const NOTICE_PAGE = 50;
const NOTICE_LOOKBACK_MS = 3_600_000;

/**
 * The payment_conversions job, every 5 minutes: settles what the payment
 * cycle did not (its own try failed, or the payment ended elsewhere, as
 * want of funds and the day's limit end one), and writes the 私信 a stopped
 * process left unwritten (§6.5, §6.7): of one converted by itself, and of one
 * Credit refused (the other two ends write their own).
 */
export async function settleEndedConversions(
  env: ApiBindings,
  now = Date.now(),
) {
  const ended = await env.DB.prepare(
    `SELECT v.id,p.id AS taskId,p.status FROM claim_conversions v
      CROSS JOIN payment_tasks p ON p.conversion_id=v.id
      WHERE v.status='sending' AND p.status IN ('confirmed','failed')
      ORDER BY v.updated_at LIMIT ?`,
  )
    .bind(SETTLE_PAGE)
    .all<{ id: string; taskId: string; status: "confirmed" | "failed" }>();
  let failures = 0;
  for (const row of ended.results) {
    if (!(await settleConversionQuietly(env, row.taskId))) {
      failures++;
      // Behind the others, so a few that keep failing hold none back.
      await env.DB.prepare(
        "UPDATE claim_conversions SET updated_at=? WHERE id=? AND status='sending'",
      )
        .bind(now, row.id)
        .run();
      continue;
    }
    if (row.status === "confirmed")
      console.info(
        JSON.stringify({
          event: "claim_conversion_settled_late",
          conversionId: row.id,
          taskId: row.taskId,
        }),
      );
    await tellPaymentWatchers(env, row.taskId).catch(() => {});
  }
  const [untold, unheard] = await env.DB.batch<{ taskId: string }>([
    env.DB.prepare(
      `SELECT v.task_id AS taskId FROM claim_conversions v
        WHERE v.status='done' AND v.updated_at>=? AND v.triggered_by IN ('lapse','refused')
          AND NOT EXISTS(SELECT 1 FROM notifications n WHERE n.dedupe_key='claim_converted:' || v.claim_id)
        ORDER BY v.updated_at LIMIT ?`,
    ).bind(now - NOTICE_LOOKBACK_MS, NOTICE_PAGE),
    env.DB.prepare(
      `SELECT (SELECT p.id FROM payment_tasks p WHERE p.conversion_id=v.id) AS taskId FROM claim_conversions v
        WHERE v.status='failed' AND v.updated_at>=? AND v.failure_reason IN (${CONVERSION_REFUSALS_SQL})
          AND NOT EXISTS(SELECT 1 FROM notifications n
            WHERE n.dedupe_key='payout_failed:' || v.activity_id || ':' || v.user_id)
        ORDER BY v.updated_at LIMIT ?`,
    ).bind(now - NOTICE_LOOKBACK_MS, NOTICE_PAGE),
  ]);
  for (const { taskId } of untold?.results ?? [])
    await noticeClaimConverted(env, taskId);
  for (const { taskId } of unheard?.results ?? [])
    await noticeConversionRefused(env, taskId);
  if (failures > 0) throw new Error("CLAIM_CONVERSION_SETTLE_FAILED");
  return ended.results.length;
}

/** 网站管理 · 设置: what 发放失败转入🐟额 came to so far (§7). */
export async function claimConvertStats(
  env: ApiBindings,
): Promise<ClaimConvertStats> {
  const rows = await env.DB.prepare(
    `SELECT via,status,COUNT(*) AS count,SUM(amount_minor) AS amount,SUM(credit_minor) AS credit
      FROM claim_conversions WHERE status IN ('sending','done') GROUP BY status,via`,
  ).all<{
    via: "payment" | "direct";
    status: "sending" | "done";
    count: number;
    amount: number;
    credit: number;
  }>();
  const of = (via: string, status: string) =>
    rows.results.find((row) => row.via === via && row.status === status);
  const paid = of("payment", "done");
  const direct = of("direct", "done");
  return {
    paid: {
      count: paid?.count ?? 0,
      amount: formatAmount(paid?.amount ?? 0),
      credit: formatAmount(paid?.credit ?? 0),
    },
    direct: {
      count: direct?.count ?? 0,
      credit: formatAmount(direct?.credit ?? 0),
    },
    sending: of("payment", "sending")?.count ?? 0,
  };
}
