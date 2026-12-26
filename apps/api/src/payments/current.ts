import {
  CLAIM_REFUSALS,
  CONVERSION_REFUSALS,
  formatAmount,
  type PaymentConversion,
} from "@hb/contracts";
import type { ApiBindings } from "../env";

// Which of a claim's payments counts (docs/claim-convert-design.md §4). A
// claim has one, or two once 转入🐟额 took the first one's place: the one
// Credit refused (superseded), and the one to the 站长 (conversion_id). Each
// read of payment_tasks by claim or by recipient says which it means, with
// one of these.

/** SQL: the payment that counts for its claim now. */
export function currentPaymentSql(p: string) {
  return `${p}.superseded_at IS NULL`;
}

/** SQL: the payment first made, to the claimant themself. */
export function originalPaymentSql(p: string) {
  return `${p}.conversion_id IS NULL`;
}

/**
 * SQL: the payment a list of payments shows for its claim. The 站长's own
 * 红包 convert with no second payment: the refused one stays to stand for it.
 */
export function listedPaymentSql(p: string) {
  return `(${p}.superseded_at IS NULL OR EXISTS(SELECT 1 FROM claim_conversions v WHERE v.task_id=${p}.id AND v.via='direct'))`;
}

/** SQL: a listed payment's state. One superseded yet listed was credited. */
export function listedStateSql(p: string) {
  return `(CASE WHEN ${p}.superseded_at IS NULL THEN ${p}.status ELSE 'confirmed' END)`;
}

/** SQL: CONVERSION_REFUSALS, for IN. */
export const CONVERSION_REFUSALS_SQL = CONVERSION_REFUSALS.map(
  (reason) => `'${reason}'`,
).join(",");

/**
 * Whether Credit's refusal of a claim's payment is for good: nothing it
 * sent can have made an order, and nobody can have it go through as it is.
 * 收款人不存在 of the one to the claimant waits for them before it ends
 * (resend-rules.ts); the others, and any of a conversion's, end at once.
 */
export function endsPayment(
  payment: { source: string },
  reason: string | null,
) {
  return (
    payment.source === "claim" && CONVERSION_REFUSALS.includes(reason ?? "")
  );
}

/** SQL: a conversion's payment is stopped by such a refusal; the payments job ends it. */
export function refusedConversionSql(p: string) {
  return `${p}.conversion_id IS NOT NULL AND ${p}.status='attention' AND ${p}.send_block_reason IN (${CONVERSION_REFUSALS_SQL})`;
}

/** SQL: CLAIM_REFUSALS, for IN. */
export const CLAIM_REFUSALS_SQL = CLAIM_REFUSALS.map(
  (reason) => `'${reason}'`,
).join(",");

/**
 * SQL: the payment to the claimant is stopped by a refusal nobody can put
 * right; the same job ends it (resend-rules.ts endsRefusedSql).
 */
export function refusedClaimSql(p: string) {
  return `${originalPaymentSql(p)} AND ${p}.status='attention' AND ${p}.send_block_reason IN (${CLAIM_REFUSALS_SQL})`;
}

/** How long 网站管理 keeps a refused conversion in 概览. */
const REFUSED_NOTICE_MS = 7 * 86_400_000;

/**
 * SQL: from claim_conversions `v`, those Credit refused lately: 概览's count
 * and the 付款 filter it opens are the same ones.
 */
export function refusedLatelySql(now = Date.now()) {
  return `v.status='failed' AND v.updated_at>=${Math.floor(now - REFUSED_NOTICE_MS)} AND v.failure_reason IN (${CONVERSION_REFUSALS_SQL})`;
}

/** A claim's conversion, with the payment it made (none with via direct). */
export type ClaimConversion = {
  id: string;
  claimId: string;
  /** The payment Credit refused. */
  taskId: string;
  paymentId: string | null;
  via: "payment" | "direct";
  triggeredBy: PaymentConversion["triggeredBy"];
  status: "sending" | "done" | "failed";
  amountMinor: number;
  feePercent: number;
  creditMinor: number;
  creditedAt: number | null;
  createdAt: number;
};

/** The conversions of these claims, by claim. */
export async function conversionsOfClaims(
  env: ApiBindings,
  claimIds: string[],
): Promise<Map<string, ClaimConversion>> {
  const ids = [...new Set(claimIds)];
  if (!ids.length) return new Map();
  const rows = await env.DB.prepare(
    `SELECT v.id, v.claim_id AS claimId, v.task_id AS taskId,
        (SELECT q.id FROM payment_tasks q WHERE q.conversion_id=v.id) AS paymentId,
        v.via, v.triggered_by AS triggeredBy, v.status, v.amount_minor AS amountMinor,
        v.fee_percent AS feePercent, v.credit_minor AS creditMinor,
        v.credited_at AS creditedAt, v.created_at AS createdAt
      FROM claim_conversions v WHERE v.claim_id IN (SELECT value FROM json_each(?))`,
  )
    .bind(JSON.stringify(ids))
    .all<ClaimConversion>();
  return new Map(rows.results.map((row) => [row.claimId, row]));
}

/** The conversion beside one of its two payments, for the sender and the 站长. */
export function paymentConversion(
  conversion: ClaimConversion,
  paymentId: string,
): PaymentConversion {
  const original = conversion.taskId === paymentId;
  return {
    role: original ? "original" : "payment",
    via: conversion.via,
    status: conversion.status,
    credit: formatAmount(conversion.creditMinor),
    feePercent: conversion.feePercent,
    triggeredBy: conversion.triggeredBy,
    creditedAt:
      conversion.creditedAt === null
        ? null
        : new Date(conversion.creditedAt).toISOString(),
    otherId: original ? conversion.paymentId : conversion.taskId,
  };
}

type PaymentState<S> = {
  status: S;
  reason: string | null;
  sendBlockReason: string | null;
  confirmedAt: number | null;
  conversionId: string | null;
};

/**
 * What a payment's state reads as (docs/claim-convert-design.md §9). Pages
 * that know no conversion go by it: 待发放 until the 🐟 is in (a refusal is
 * the job's to end, not the claimant's to send again), 已发放 once it is.
 */
export function shownPayment<S extends string>(
  payment: PaymentState<S>,
  conversion: ClaimConversion | undefined,
): {
  status: S | "pending" | "confirmed";
  reason: string | null;
  confirmedAt: number | null;
} {
  const own = {
    status: payment.status,
    reason: payment.reason,
    confirmedAt: payment.confirmedAt,
  };
  if (!conversion) return own;
  // The refused one: it stands for the claim only with via direct.
  if (payment.conversionId === null && conversion.via !== "direct") return own;
  if (conversion.status === "done")
    return {
      status: "confirmed",
      reason: null,
      confirmedAt: conversion.creditedAt,
    };
  const refused = CONVERSION_REFUSALS.includes(payment.sendBlockReason ?? "");
  if (
    payment.status === "confirmed" ||
    (payment.status === "attention" && refused)
  )
    return { status: "pending", reason: null, confirmedAt: null };
  if (payment.status === "failed" && refused)
    return { ...own, reason: "convert" };
  return own;
}
