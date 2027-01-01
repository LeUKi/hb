import {
  ADMIN_STUCK_PAYMENT_MS,
  formatAmount,
  type MerchantPayment,
  type MerchantPaymentDetail,
  type MerchantPaymentList,
  type PaymentAttemptView,
  type PaymentResend,
  type PaymentState,
} from "@hb/contracts";
import { ActivityError } from "../activities/errors";
import type { ApiBindings } from "../env";
import { decryptString } from "../security/crypto";
import { listedPaymentSql } from "./current";
import { decodeTimeCursor, encodeTimeCursor } from "./merchants";
import { ordinaryPaymentSql } from "./policy";
import { quotaCloses } from "./quota";
import { sanitizeUpstreamMessage } from "./real-protocol";
import {
  UNKNOWN_REFUSAL_RETRY_MS,
  unknownRefusalRetryAt,
  unknownRefusalSql,
} from "./recovery";
import { endsRefusedSql, heldForRecipientSql } from "./resend-rules";
import { paymentStandings, standingRow } from "./standing";

type PaymentSqlRow = {
  id: string;
  client_id: string;
  source: "claim" | "acceptance";
  claim_id: string | null;
  activity_id: string | null;
  acceptance_id: string | null;
  mode: "simulation" | "real";
  amount_minor: number;
  business_no: string;
  external_order_id: string | null;
  status: PaymentState;
  reason: string | null;
  created_at: number;
  updated_at: number;
  next_run_at: number;
  confirmed_at: number | null;
  recipient_id: string;
  recipient_username: string | null;
  attempt_count: number;
  reconciliation_count: number;
  unknown_outcome: number;
  send_acknowledged_at: number | null;
  next_action: MerchantPaymentDetail["nextAction"];
  next_send_at: number | null;
  next_query_at: number | null;
  send_block_reason: string | null;
  conversion_id: string | null;
  superseded_at: number | null;
  order_observed_at: number | null;
  order_evidence: MerchantPaymentDetail["orderEvidence"];
  recovery_policy: MerchantPaymentDetail["recoveryPolicy"];
  first_send_at: number | null;
  recipient_username_current: string | null;
  recipient_display_name_current: string | null;
  recipient_avatar_url: string | null;
};
type AttemptSqlRow = {
  client_id: string | null;
  identity_correction_version: number;
  no_order_evidence: string | null;
  id: string;
  operation: PaymentAttemptView["operation"];
  purpose: PaymentAttemptView["purpose"];
  diagnostic_ciphertext: string | null;
  recipient_username: string | null;
  outcome: string;
  reason: string | null;
  credential_version: number;
  http_status: number | null;
  started_at: number;
  finished_at: number | null;
};
type RetryGrantSqlRow = {
  policy: "same_order_v1";
  max_additional_sends: number;
  used_additional_sends: number;
  expires_at: number;
  revoked_at: number | null;
};
type DuplicateProbeSqlRow = {
  status: NonNullable<MerchantPaymentDetail["duplicateProbe"]>["status"];
  baseline_external_order_id: string;
  permit_consumed_at: number | null;
  next_run_at: number;
  query_count: number;
  reason: string | null;
  protocol_verified_at: number | null;
  backend_verified_at: number | null;
};
type UsernameCorrectionSqlRow = {
  original_username: string;
  corrected_username: string;
  created_at: number;
};
const iso = (value: number | null) =>
  value === null ? null : new Date(value).toISOString();
function paymentView(row: PaymentSqlRow): MerchantPayment {
  const base = {
    id: row.id,
    mode: row.mode,
    amount: formatAmount(row.amount_minor),
    businessNo: row.business_no,
    externalOrderId: row.external_order_id,
    status: row.status,
    reason: row.reason,
    createdAt: new Date(row.created_at).toISOString(),
    nextRunAt: new Date(row.next_run_at).toISOString(),
    confirmedAt: iso(row.confirmed_at),
  };
  if (row.source === "acceptance" && row.acceptance_id)
    return {
      ...base,
      source: "acceptance",
      claimId: null,
      activityId: null,
      acceptanceId: row.acceptance_id,
    };
  if (row.source === "claim" && row.claim_id && row.activity_id)
    return {
      ...base,
      source: "claim",
      claimId: row.claim_id,
      activityId: row.activity_id,
      acceptanceId: null,
    };
  throw new Error("Inconsistent payment source");
}

/** The rows as their sender reads them, with how each stands (standing.ts). */
async function paymentViews(env: ApiBindings, rows: PaymentSqlRow[]) {
  const standings = await paymentStandings(env, rows.map(standingRow));
  return rows.map(
    (row): MerchantPayment => ({
      ...paymentView(row),
      ...standings.get(row.id),
    }),
  );
}

export async function listMerchantPayments(
  env: ApiBindings,
  merchantId: string,
  cursor?: string,
): Promise<MerchantPaymentList> {
  const before = decodeTimeCursor(cursor);
  const rows = await env.DB.prepare(
    `SELECT p.*,c.activity_id FROM payment_tasks p LEFT JOIN claims c ON c.id=p.claim_id WHERE p.merchant_id=? AND ${listedPaymentSql("p")} ${before ? "AND (p.created_at<? OR (p.created_at=? AND p.id<?))" : ""} ORDER BY p.created_at DESC,p.id DESC LIMIT 21`,
  )
    .bind(merchantId, ...(before ? [before.time, before.time, before.id] : []))
    .all<PaymentSqlRow>();
  const items = rows.results.slice(0, 20),
    last = items.at(-1);
  return {
    items: await paymentViews(env, items),
    nextCursor:
      rows.results.length > 20 && last
        ? encodeTimeCursor({ id: last.id, createdAt: last.created_at })
        : null,
  };
}
export async function merchantPaymentDetail(
  env: ApiBindings,
  merchantId: string,
  taskId: string,
  cursor?: string,
): Promise<MerchantPaymentDetail> {
  const row = await env.DB.prepare(
    `SELECT p.*,c.activity_id,
      u.username AS recipient_username_current,
      u.display_name AS recipient_display_name_current,
      u.avatar_url AS recipient_avatar_url
      FROM payment_tasks p
      LEFT JOIN claims c ON c.id=p.claim_id
      LEFT JOIN users u ON u.id=c.user_id
      WHERE p.id=? AND p.merchant_id=?`,
  )
    .bind(taskId, merchantId)
    .first<PaymentSqlRow>();
  if (!row) throw new ActivityError(404, "NOT_FOUND", "未找到付款记录");
  const before = decodeTimeCursor(cursor);
  const [views, resend, rows, grant, probe, correction] = await Promise.all([
    paymentViews(env, [row]),
    row.unknown_outcome ? resendOf(env, taskId) : null,
    env.DB.prepare(
      `SELECT id,operation,purpose,diagnostic_ciphertext,recipient_username,outcome,reason,credential_version,started_at,finished_at,http_status,client_id,identity_correction_version,no_order_evidence FROM payment_attempts WHERE task_id=? ${before ? "AND (started_at<? OR (started_at=? AND id<?))" : ""} ORDER BY started_at DESC,id DESC LIMIT 21`,
    )
      .bind(taskId, ...(before ? [before.time, before.time, before.id] : []))
      .all<AttemptSqlRow>(),
    env.DB.prepare(
      "SELECT policy,max_additional_sends,used_additional_sends,expires_at,revoked_at FROM payment_retry_grants WHERE task_id=?",
    )
      .bind(taskId)
      .first<RetryGrantSqlRow>(),
    env.DB.prepare(
      "SELECT status,baseline_external_order_id,permit_consumed_at,next_run_at,query_count,reason,protocol_verified_at,backend_verified_at FROM payment_duplicate_probes WHERE task_id=?",
    )
      .bind(taskId)
      .first<DuplicateProbeSqlRow>(),
    env.DB.prepare(
      "SELECT original_username,corrected_username,created_at FROM payment_username_corrections WHERE task_id=?",
    )
      .bind(taskId)
      .first<UsernameCorrectionSqlRow>(),
  ]);
  const [view] = views;
  if (!view) throw new Error("No payment view");
  const page = rows.results.slice(0, 20),
    last = page.at(-1);
  const attempts: PaymentAttemptView[] = await Promise.all(
    page.map(async (a) => ({
      id: a.id,
      clientId: a.client_id,
      identityCorrectionVersion: a.identity_correction_version,
      noOrderEvidence: a.no_order_evidence,
      httpStatus: a.http_status,
      operation: a.operation,
      recipientUsername: a.recipient_username,
      purpose: a.purpose,
      diagnosticSummary: await diagnosticSummary(env, taskId, a),
      outcome: a.outcome,
      reason: a.reason,
      credentialVersion: a.credential_version,
      startedAt: new Date(a.started_at).toISOString(),
      finishedAt: iso(a.finished_at),
    })),
  );
  const identities = await env.DB.prepare(
    "SELECT version,original_client_id,corrected_client_id,evidence,created_at FROM payment_identity_corrections WHERE task_id=? ORDER BY version",
  )
    .bind(taskId)
    .all<{
      version: number;
      original_client_id: string;
      corrected_client_id: string;
      evidence: "never_sent" | "rejected_no_order";
      created_at: number;
    }>();
  const identity = identities.results.at(-1);
  const effectiveClientId = identity?.corrected_client_id ?? row.client_id;
  const credential = await env.DB.prepare(
    "SELECT c.version,c.verification_status,c.verification_reason,m.client_id AS current_client_id FROM merchant_credentials c JOIN merchants m ON m.id=c.merchant_id WHERE c.merchant_id=? AND c.client_id=? ORDER BY c.version DESC LIMIT 1",
  )
    .bind(merchantId, effectiveClientId)
    .first<{
      version: number;
      current_client_id: string;
      verification_status: string;
      verification_reason: string | null;
    }>();
  return {
    ...view,
    resend,
    config: {
      originalClientId: row.client_id,
      effectiveClientId,
      credentialVersion: credential?.version ?? 0,
      identityCorrectionVersion: identity?.version ?? 0,
      canRepairCredentials:
        row.mode === "real" &&
        row.status !== "confirmed" &&
        row.superseded_at === null &&
        effectiveClientId !== credential?.current_client_id &&
        credential?.verification_status === "rejected" &&
        credential.verification_reason === "credentials",
    },
    identityCorrections: identities.results.map((i) => ({
      version: i.version,
      originalClientId: i.original_client_id,
      correctedClientId: i.corrected_client_id,
      evidence: i.evidence,
      createdAt: new Date(i.created_at).toISOString(),
    })),
    recipientProfile:
      row.recipient_username_current && row.recipient_display_name_current
        ? {
            username: row.recipient_username_current,
            displayName: row.recipient_display_name_current,
            avatarUrl: row.recipient_avatar_url,
          }
        : null,
    usernameCorrection: correction
      ? {
          originalUsername: correction.original_username,
          correctedUsername: correction.corrected_username,
          createdAt: new Date(correction.created_at).toISOString(),
        }
      : null,
    nextAction:
      row.status === "confirmed" ||
      row.status === "attention" ||
      row.status === "failed"
        ? "none"
        : row.mode === "simulation"
          ? row.status === "pending" || row.status === "waiting"
            ? "send"
            : "query"
          : row.next_action,
    nextSendAt: iso(row.next_send_at),
    nextQueryAt: iso(row.next_query_at),
    sendBlockReason: row.send_block_reason,
    orderObservedAt: iso(row.order_observed_at),
    orderEvidence: row.order_evidence,
    recoveryPolicy: row.recovery_policy,
    // Set failed is its last change: nothing moves a failed payment again.
    endedAt: view.status === "failed" ? iso(row.updated_at) : null,
    firstSendAt: iso(row.first_send_at),
    retryAuthorization:
      row.source === "acceptance" && grant
        ? {
            policy: grant.policy,
            maxAdditionalSends: grant.max_additional_sends,
            usedAdditionalSends: grant.used_additional_sends,
            expiresAt: new Date(grant.expires_at).toISOString(),
            revokedAt: iso(grant.revoked_at),
          }
        : null,
    duplicateProbe:
      row.source === "acceptance" && probe
        ? {
            status: probe.status,
            baselineExternalOrderId: probe.baseline_external_order_id,
            permitConsumedAt: iso(probe.permit_consumed_at),
            nextRunAt: new Date(probe.next_run_at).toISOString(),
            queryCount: probe.query_count,
            reason: probe.reason,
            protocolVerifiedAt: iso(probe.protocol_verified_at),
            backendVerifiedAt: iso(probe.backend_verified_at),
          }
        : null,
    recipientId: row.recipient_id,
    recipientUsername: row.recipient_username,
    attemptCount: row.attempt_count,
    reconciliationCount: row.reconciliation_count,
    unknownOutcome: !!row.unknown_outcome,
    sendAcknowledgedAt: iso(row.send_acknowledged_at),
    attempts,
    nextAttemptsCursor:
      rows.results.length > 20 && last
        ? encodeTimeCursor({ id: last.id, createdAt: last.started_at })
        : null,
  };
}

/** SQL: the result of payment `p` is unknown, too long after its first send. */
export const paymentStuckSql = (p: "p", now: number) =>
  `${p}.unknown_outcome=1 AND ${p}.first_send_at<${Math.floor(now) - ADMIN_STUCK_PAYMENT_MS}`;

/**
 * However it goes on, the 站长 is told of a payment whose result is unknown
 * this long after the first send that left it so (one refused for the day's
 * limit or for funds before that was known not to be paid). The limit keeps
 * one back for a day and half an hour at most (quota.ts), and the sends
 * after that take less than three hours more (UNKNOWN_REFUSAL_RETRY_MS).
 */
const RESENDS_OVER_MS = 30 * 3_600_000;

/**
 * SQL: payment `p`, its result unknown, is still to be sent again by the
 * site itself (recovery.ts), so there is nothing for the 站长 to do yet.
 * On 2027-01-02 two refused in unknown words waited a day for the daily
 * limit to let them go, and stood in 要处理 all that time.
 *
 * - No sign of an order, and the merchant's app and key are the ones a send
 *   of it needs: without them it never goes.
 * - Sent no more often with no clear answer than the site sends one refused
 *   in unknown words. One that Credit never answers is sent again for ever,
 *   and after as many tries somebody should know.
 * - Its next send has a time, and that is not long past: real payments are
 *   switched off, or Credit answers no lookup.
 *
 * One short of funds is too, but only once its sender has added them
 * (shortOfFundsSql), so it is in 要处理 all the same.
 */
function goesAgainByItselfSql(p: "p", now: number) {
  const late = Math.floor(now) - ADMIN_STUCK_PAYMENT_MS;
  return `${p}.status IN ('sending','reconciling') AND ${ordinaryPaymentSql(p)}
    AND ${p}.external_order_id IS NULL AND ${p}.order_observed_at IS NULL
    AND ${p}.order_evidence IS NULL AND ${p}.send_acknowledged_at IS NULL
    AND COALESCE((SELECT MIN(a.started_at) FROM payment_attempts a WHERE a.task_id=${p}.id
      AND a.operation='send' AND a.outcome IN ('unknown','started')),${p}.first_send_at)>${Math.floor(now) - RESENDS_OVER_MS}
    AND CASE
      WHEN ${p}.send_block_reason IS NULL OR ${p}.send_block_reason IN ('quota','funds','throttled')
        THEN ${p}.next_send_at>${late}
      WHEN ${p}.send_block_reason='http' THEN EXISTS(SELECT 1 FROM payment_attempts a WHERE a.id=(
          SELECT l.id FROM payment_attempts l WHERE l.task_id=${p}.id AND l.operation='send'
          ORDER BY l.started_at DESC,l.id DESC LIMIT 1)
        AND ${unknownRefusalSql("a")} AND a.finished_at>${late})
      END
    AND (SELECT COUNT(*) FROM payment_attempts a WHERE a.task_id=${p}.id
      AND a.operation='send' AND a.outcome='unknown')<=${UNKNOWN_REFUSAL_RETRY_MS.length}
    AND EXISTS(SELECT 1 FROM merchants m JOIN merchant_credentials c
        ON c.merchant_id=m.id AND c.version=m.credential_version AND c.client_id=m.client_id
      WHERE m.id=${p}.merchant_id AND c.verification_status='passed'
        AND m.client_id=COALESCE((SELECT i.corrected_client_id FROM payment_identity_corrections i
          WHERE i.task_id=${p}.id ORDER BY i.version DESC LIMIT 1),${p}.client_id))`;
}

/**
 * SQL: Credit's last answer to a send of payment `p` was 余额不足. Read from
 * the send: the lookup before each resend clears `send_block_reason`.
 */
const shortOfFundsSql = (p: "p" | "held") =>
  `EXISTS(SELECT 1 FROM payment_attempts f WHERE f.reason='funds' AND f.id=(
    SELECT l.id FROM payment_attempts l WHERE l.task_id=${p}.id AND l.operation='send' AND l.outcome<>'started'
    ORDER BY l.started_at DESC,l.id DESC LIMIT 1))`;

/**
 * SQL: a send of payment `p` got no answer that says it made no order, and
 * no lookup since found none. A later send refused says nothing about it.
 */
const unansweredSendSql = (p: "p") =>
  `EXISTS(SELECT 1 FROM payment_attempts u WHERE u.task_id=${p}.id AND u.operation='send'
    AND u.outcome='unknown' AND NOT COALESCE((${unknownRefusalSql("u")}),0)
    AND NOT EXISTS(SELECT 1 FROM payment_attempts q WHERE q.task_id=${p}.id AND q.operation='query'
      AND q.reason='checking_not_found' AND q.started_at>=COALESCE(u.finished_at,u.started_at)))`;

/** How the site sends a payment again by itself; null when it does not. */
async function resendOf(
  env: ApiBindings,
  taskId: string,
): Promise<PaymentResend | null> {
  const now = Date.now();
  const row = await env.DB.prepare(
    `SELECT p.amount_minor AS amountMinor,p.send_block_reason AS block,p.next_send_at AS nextSendAt,
      p.query_retry_after_at AS queryRetryAfterAt,
      p.set_aside_at IS NOT NULL AND m.active_task_id IS NOT p.id AS aside,
      ${shortOfFundsSql("p")} OR EXISTS(SELECT 1 FROM payment_tasks held
        WHERE held.id=m.active_task_id AND ${shortOfFundsSql("held")}) AS needsFunds,
      m.quota_until AS quotaUntil,m.quota_below AS quotaBelow,m.quota_refusals AS quotaRefusals,
      CASE WHEN ((s.outcome='rejected' AND s.no_order_evidence='protocol_rejection_v1')
          OR (${unknownRefusalSql("s")})) AND NOT ${unansweredSendSql("p")}
        THEN 'refused' ELSE 'unknown' END AS after
    FROM payment_tasks p JOIN merchants m ON m.id=p.merchant_id
    JOIN payment_attempts s ON s.id=(SELECT l.id FROM payment_attempts l
      WHERE l.task_id=p.id AND l.operation='send' ORDER BY l.started_at DESC,l.id DESC LIMIT 1)
    WHERE p.id=? AND p.unknown_outcome=1 AND ${goesAgainByItselfSql("p", now)}`,
  )
    .bind(taskId)
    .first<{
      amountMinor: number;
      block: string | null;
      nextSendAt: number | null;
      queryRetryAfterAt: number | null;
      aside: number;
      needsFunds: number;
      quotaUntil: number | null;
      quotaBelow: number | null;
      quotaRefusals: number;
      after: PaymentResend["after"];
    }>();
  if (!row) return null;
  // Nobody can say when the funds are there.
  if (row.needsFunds) return { after: row.after, needsFunds: true, at: null };
  // As the sender has it (recovery.ts): its own time, after a lookup that
  // Credit answers, and standing aside not before the day's limit lets it go.
  const due =
    row.block === "http"
      ? Math.max(
          (await unknownRefusalRetryAt(env, taskId)) ?? 0,
          row.queryRetryAfterAt ?? 0,
        )
      : (row.nextSendAt ?? 0);
  const at = Math.max(
    due,
    row.aside ? quotaCloses(row, row.amountMinor, now) : 0,
  );
  return {
    after: row.after,
    needsFunds: false,
    at: at > now ? iso(at) : null,
  };
}

/**
 * SQL: payments nothing automatic will finish, for the 站长 to look at:
 * unknown for over ADMIN_STUCK_PAYMENT_MS and not to be sent again by the
 * site itself (two such sat nine hours unseen, 2026-11-05), nor only just
 * found to have its order, or 发放异常 that is not only waiting for its
 * claimant to send it again, nor for the payments job to end it in minutes.
 * One sent again only once its sender adds funds is counted: with its result
 * unknown it starts no wait for them (funds-stop.ts), so nobody else is told.
 * One still `pending` or `waiting` was never sent, or its answer is known:
 * left out by name, so a long line costs this read nothing.
 * COALESCE: one stopped with no reason kept, or with a part of either rule
 * missing, is counted, not lost to a NULL.
 */
export function paymentWaitsForAdminSql(p: "p", now: number) {
  // Sent again and taken by Credit, it is looked up within seconds.
  const found = `${p}.status<>'attention' AND ${p}.order_observed_at>${Math.floor(now) - ADMIN_STUCK_PAYMENT_MS}`;
  const goes = `${goesAgainByItselfSql(p, now)} AND NOT ${shortOfFundsSql(p)}`;
  return `${p}.status IN ('sending','reconciling','attention')
    AND ((${paymentStuckSql(p, now)} AND NOT COALESCE((${found}) OR (${goes}),0))
      OR (${p}.status='attention' AND NOT COALESCE((${heldForRecipientSql(p)}) OR (${endsRefusedSql(p)}),0)))`;
}

/**
 * A payment's latest send and what the upstream said to it, for 网站管理:
 * its 处理记录 shows only the latest 20, mostly queries, and a send refused
 * in unknown words would drop out of sight while its queries go on.
 */
export async function latestSendOf(env: ApiBindings, taskId: string) {
  const attempt = await env.DB.prepare(
    `SELECT id,operation,purpose,diagnostic_ciphertext,recipient_username,outcome,reason,credential_version,started_at,finished_at,http_status,client_id,identity_correction_version,no_order_evidence
    FROM payment_attempts WHERE task_id=? AND operation='send' ORDER BY started_at DESC,id DESC LIMIT 1`,
  )
    .bind(taskId)
    .first<AttemptSqlRow>();
  if (!attempt) return null;
  return {
    at: attempt.started_at,
    outcome: attempt.outcome,
    reason: attempt.reason,
    httpStatus: attempt.http_status,
    message: await diagnosticSummary(env, taskId, attempt),
  };
}

async function diagnosticSummary(
  env: ApiBindings,
  taskId: string,
  attempt: AttemptSqlRow,
): Promise<string | null> {
  if (!attempt.diagnostic_ciphertext) return null;
  try {
    const value = await decryptString(
      attempt.diagnostic_ciphertext,
      env,
      `payment-diagnostic:${taskId}:${attempt.id}`,
    );
    return sanitizeUpstreamMessage(value) || null;
  } catch {
    return null;
  }
}
