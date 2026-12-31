// Why a merchant's payments stand still, and with them each payment behind
// (redesign/07 §10, 付款). One rule for the rows, a payment's detail and
// 商户: a merchant sends one payment at a time (payments/line.ts), so what
// holds its front one holds all the rest.
import type { AdminMerchantStop, AdminPaymentHold } from "@hb/contracts";
import { QUOTA_MORE_TRIES } from "@hb/contracts";
import type { ApiBindings } from "../env";
import { asidePayments, asideSql } from "../payments/aside";
import { fundsStopOf } from "../payments/funds-stop";
import { heldByQuota, type QuotaHold } from "../payments/quota";
import {
  allowsRealSending,
  readPlatformControls,
  simulatesPayments,
} from "../runtime/controls";

/**
 * A send not known to have gone through holds its merchant from the first
 * second, and is told apart from a stop only by time: with Credit well, it
 * is over in seconds. line.ts's own limit (30 s, for whether to give a
 * claimant a time) would flash here whenever Credit is slow.
 */
export const MERCHANT_STILL_MS = 10 * 60_000;

/** The open payments that wait in line, as the partial index has them. */
export const LINE_STATES_SQL = "('pending','waiting','reconciling','sending')";

type StateRow = {
  id: string;
  mode: "simulation" | "real";
  updatedAt: number;
  fundsWaitSince: number | null;
  quotaUntil: number | null;
  quotaBelow: number | null;
  quotaRefusals: number;
  keyStatus: string | null;
  frontId: string | null;
  frontStatus: string | null;
  frontReason: string | null;
  frontBlock: string | null;
  frontUnknown: number | null;
  frontSentAt: number | null;
  frontUpdatedAt: number | null;
  frontDueAt: number | null;
  aside: number;
  asideByKey: number;
};

export type MerchantState = {
  stop: AdminMerchantStop | null;
  /** The payment that goes, or is held, first. */
  frontId: string | null;
  /** How many stand aside, their results unknown (payments/aside.ts). */
  aside: number;
  quota: QuotaHold | undefined;
  /** Its payments go out at all (the site's switches). */
  sending: boolean;
};

function stopOf(row: StateRow, sending: boolean, now: number) {
  const front = row.frontId;
  const stop = (
    by: AdminMerchantStop["by"],
    rest: Partial<AdminMerchantStop> = {},
  ): AdminMerchantStop => ({
    by,
    paymentId: front,
    since: null,
    until: null,
    ...rest,
  });
  // The author's key: what the front one stopped at, or its own check.
  // Without it those standing aside cannot be looked up either, but for one
  // made for an app the merchant no longer has: that one's own key is kept.
  if (
    row.frontBlock === "credentials" ||
    (row.frontStatus === "waiting" &&
      row.frontReason?.startsWith("credential")) ||
    (row.keyStatus === "rejected" && (front || row.asideByKey))
  )
    return stop("credentials");
  // Only such ones are left, which wait for nothing below.
  if (!front && row.aside) return null;
  if (
    row.frontUnknown === 1 &&
    (row.frontStatus === "attention" ||
      (row.frontSentAt ?? row.frontUpdatedAt ?? now) < now - MERCHANT_STILL_MS)
  )
    return stop("unknown", { since: row.frontSentAt });
  // Its wait ends only once nothing is left to send (funds-stop.ts); a
  // platform app has none. Before the daily limit, as 概览 counts them.
  if (
    row.fundsWaitSince !== null ||
    (row.frontStatus === "waiting" && row.frontReason === "funds")
  )
    return stop("funds", {
      since: row.fundsWaitSince,
      until:
        row.fundsWaitSince === null
          ? null
          : fundsStopOf(row.fundsWaitSince, now),
    });
  if (row.quotaUntil !== null && row.quotaUntil > now)
    return stop("quota", { paymentId: null, until: row.quotaUntil });
  // Due, nothing in its way, and yet nothing moved. Not while sends are
  // switched off: then every merchant would read so.
  const before = now - MERCHANT_STILL_MS;
  if (
    sending &&
    front &&
    row.frontStatus !== "attention" &&
    row.updatedAt < before &&
    (row.frontUpdatedAt ?? now) < before &&
    (row.frontDueAt ?? now) < before
  )
    return stop("idle");
  return null;
}

/**
 * How these merchants stand now: two or three rows each, by key. The front
 * payment is the one the merchant is at, else the first in its line, as the
 * sender picks them (payments/recovery.ts selectTask); one standing aside
 * is neither.
 */
export async function merchantStates(
  env: ApiBindings,
  merchantIds: string[],
  now = Date.now(),
): Promise<Map<string, MerchantState>> {
  const ids = [...new Set(merchantIds)];
  if (!ids.length) return new Map();
  const [rows, controls] = await Promise.all([
    env.DB.prepare(
      `SELECT m.id,m.mode,m.updated_at AS updatedAt,m.funds_wait_since AS fundsWaitSince,
        m.quota_until AS quotaUntil,m.quota_below AS quotaBelow,m.quota_refusals AS quotaRefusals,
        k.verification_status AS keyStatus,
        f.id AS frontId,f.status AS frontStatus,f.reason AS frontReason,f.send_block_reason AS frontBlock,
        f.unknown_outcome AS frontUnknown,f.first_send_at AS frontSentAt,
        f.updated_at AS frontUpdatedAt,f.next_run_at AS frontDueAt,
        (SELECT COUNT(*) FROM ${asidePayments("s")} WHERE s.merchant_id=m.id AND ${asideSql("s")}) AS aside,
        (SELECT COUNT(*) FROM ${asidePayments("s")} WHERE s.merchant_id=m.id AND ${asideSql("s")} AND s.client_id=m.client_id) AS asideByKey
      FROM merchants m
      LEFT JOIN merchant_credentials k ON k.merchant_id=m.id AND k.version=m.credential_version
      LEFT JOIN payment_tasks f ON f.id=COALESCE(
        (SELECT x.id FROM payment_tasks x WHERE x.id=m.active_task_id AND x.status NOT IN ('confirmed','failed')),
        (SELECT q.id FROM payment_tasks q INDEXED BY payment_tasks_merchant_active_order_idx
          WHERE q.merchant_id=m.id AND q.status IN ${LINE_STATES_SQL} AND q.set_aside_at IS NULL
          ORDER BY q.created_at,q.id LIMIT 1))
      WHERE m.id IN (SELECT value FROM json_each(?))`,
    )
      .bind(JSON.stringify(ids))
      .all<StateRow>(),
    readPlatformControls(env),
  ]);
  const real = allowsRealSending(env, controls);
  const simulated = simulatesPayments(env);
  return new Map(
    rows.results.map((row) => {
      const sending = row.mode === "real" ? real : simulated;
      return [
        row.id,
        {
          stop: stopOf(row, sending, now),
          frontId: row.frontId,
          aside: row.aside,
          quota:
            row.quotaUntil !== null && row.quotaUntil > now
              ? {
                  resumeAt: row.quotaUntil,
                  below: row.quotaBelow ?? 0,
                  exhausted: row.quotaRefusals > QUOTA_MORE_TRIES,
                }
              : undefined,
          sending,
        },
      ];
    }),
  );
}

type HeldPayment = {
  id: string;
  status: string;
  reason: string | null;
  unknownOutcome: boolean;
  aside: boolean;
  /** Made for an app its merchant no longer has. */
  otherApp: boolean;
  amountMinor: number;
};

/**
 * What an unfinished payment waits for; undefined when it is simply on its
 * way, or over, or for the 站长 to look at (its own reason says why), or
 * stands aside: of its merchant's only the key keeps that one. The balance
 * and the day's limit keep back what is still to be sent: neither one going
 * out now, nor one that may have gone out already, which is looked up all
 * the same and never ended for want of funds (funds-stop.ts).
 */
export function paymentHold(
  payment: HeldPayment,
  state: MerchantState | undefined,
): AdminPaymentHold | undefined {
  if (
    !state ||
    (payment.aside && (state.stop?.by !== "credentials" || payment.otherApp)) ||
    payment.status === "confirmed" ||
    payment.status === "failed" ||
    payment.status === "attention"
  )
    return undefined;
  const { stop, frontId } = state;
  const front = frontId === payment.id ? null : frontId;
  const toSend = payment.status !== "sending" && !payment.unknownOutcome;
  const held =
    stop?.by === "quota"
      ? // Only the ones the limit keeps back: a smaller one may still go today.
        toSend && heldByQuota(payment, state.quota)
      : stop?.by === "funds"
        ? toSend
        : stop !== null;
  if (stop && held)
    return {
      by: stop.by,
      paymentId: stop.paymentId === payment.id ? null : stop.paymentId,
      until: stop.until,
    };
  // One already begun says for itself what it waits for.
  if (payment.status !== "pending") return undefined;
  if (!state.sending) return { by: "off", paymentId: null, until: null };
  // The smaller one goes out of turn: its place says nothing (line.ts).
  if (stop?.by === "quota") return undefined;
  return front ? { by: "line", paymentId: front, until: null } : undefined;
}
