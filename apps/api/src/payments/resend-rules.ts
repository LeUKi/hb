import { PAYMENT_RESEND_LIMIT, PAYMENT_RESEND_WINDOW_MS } from "@hb/contracts";
import type { ApiBindings } from "../env";
import type { PaymentTaskRow } from "./adapter";

// Who may send a claim's payment again, and until when (resend.ts).

export type Rejections = { first: number; count: number };

/** Each task's 收款人不存在 answers: when the first came, how many. */
export async function recipientRejections(
  env: ApiBindings,
  taskIds: string[],
): Promise<Map<string, Rejections>> {
  if (taskIds.length === 0) return new Map();
  const rows = await env.DB.prepare(
    `SELECT task_id AS taskId, MIN(finished_at) AS first, COUNT(*) AS count
      FROM payment_attempts
      WHERE task_id IN (${taskIds.map(() => "?").join(",")})
        AND operation='send' AND outcome='rejected' AND reason='recipient' AND finished_at IS NOT NULL
        AND (no_order_evidence='protocol_rejection_v1'
          OR EXISTS(SELECT 1 FROM payment_tasks t WHERE t.id=task_id AND t.mode='simulation'))
      GROUP BY task_id`,
  )
    .bind(...taskIds)
    .all<{ taskId: string; first: number; count: number }>();
  return new Map(
    rows.results.map((row) => [
      row.taskId,
      { first: row.first, count: row.count },
    ]),
  );
}

/**
 * A task stopped by 收款人不存在 alone, with no order anywhere. A
 * conversion's payment (docs/claim-convert-design.md) is none: it is the
 * 站长's account that is missing, and the claimant has nothing to send again.
 * A simulated payment keeps no first_send_at, policy or evidence (§10).
 */
export function heldForRecipient(task: PaymentTaskRow) {
  return (
    task.source === "claim" &&
    task.conversionId === null &&
    task.status === "attention" &&
    task.sendBlockReason === "recipient" &&
    !task.unknownOutcome &&
    task.externalOrderId === null &&
    task.orderObservedAt === null &&
    task.sendAcknowledgedAt === null &&
    (task.mode === "simulation" ||
      (task.recoveryPolicy === "claim_same_order_v1" &&
        task.firstSendAt !== null))
  );
}

/** SQL: the same, with nothing in flight either. */
export function heldForRecipientSql(alias: "p" | "payment_tasks") {
  return `${alias}.source='claim' AND ${alias}.conversion_id IS NULL
    AND ${alias}.status='attention' AND ${alias}.send_block_reason='recipient'
    AND ${alias}.unknown_outcome=0 AND ${alias}.external_order_id IS NULL
    AND ${alias}.order_observed_at IS NULL AND ${alias}.send_acknowledged_at IS NULL
    AND (${alias}.mode='simulation'
      OR (${alias}.recovery_policy='claim_same_order_v1' AND ${alias}.first_send_at IS NOT NULL))
    AND NOT EXISTS(SELECT 1 FROM payment_attempts a WHERE a.task_id=${alias}.id AND a.finished_at IS NULL)`;
}

/** A claim's payment that ended 未发出 for want of a Credit account. */
export function unsentForRecipient(task: PaymentTaskRow) {
  return (
    task.source === "claim" &&
    task.conversionId === null &&
    task.supersededAt === null &&
    task.status === "failed" &&
    task.sendBlockReason === "recipient"
  );
}

/** Until when its claimant may send it again (ms), or null. */
export function resendDeadline(
  task: PaymentTaskRow,
  rejections: Rejections | undefined,
  now = Date.now(),
) {
  if (
    !heldForRecipient(task) ||
    !rejections ||
    rejections.count > PAYMENT_RESEND_LIMIT
  )
    return null;
  const until = rejections.first + PAYMENT_RESEND_WINDOW_MS;
  return now < until ? until : null;
}
