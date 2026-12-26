import {
  ADMIN_DIAGNOSTIC_THRESHOLDS,
  type AdminCursorList,
  type AdminPaymentAttempt,
  type AdminPaymentDetailResponse,
  type AdminPaymentListItem,
  adminPageSize,
  adminPaymentModeSchema,
  adminPaymentStatusSchema,
  formatAmount,
  normalizeActivityUuid,
} from "@hb/contracts";
import { ActivityError } from "../activities/errors";
import type { ApiBindings } from "../env";
import {
  type ClaimConversion,
  conversionsOfClaims,
  originalPaymentSql,
  paymentConversion,
  refusedLatelySql,
} from "../payments/current";
import { latestSendOf, merchantPaymentDetail } from "../payments/queries";
import { paymentStandings, standingRow } from "../payments/standing";
import {
  appendCursor,
  asInt,
  type BindValue,
  type Cursor,
  nextCursor,
  page,
  parseActivitySearch,
  parseCursor,
  parseFilter,
  rowsWithTotal,
} from "./query";

/** 转入🐟额's records of these payments' claims: read only when there are any. */
function conversionsOf(env: ApiBindings, rows: Record<string, unknown>[]) {
  return conversionsOfClaims(
    env,
    rows
      .filter((row) => row.conversion_id !== null || row.superseded_at !== null)
      .map((row) => String(row.claim_id)),
  );
}

/** Those stopped for want of the claimant's Credit account, as their sender sees them. */
function heldOf(env: ApiBindings, rows: Record<string, unknown>[]) {
  return paymentStandings(
    env,
    (rows as Parameters<typeof standingRow>[0][])
      .filter(
        (row) =>
          row.status === "attention" &&
          row.send_block_reason === "recipient" &&
          row.conversion_id === null,
      )
      .map(standingRow),
  );
}

/**
 * SQL: whose name a payment shows. A conversion's LDC goes to the 站长, but
 * it is its claimant's (claim-convert-design §2.2).
 */
const paidUserJoin = `LEFT JOIN users u ON u.provider='linux_do' AND u.external_id=CASE
  WHEN p.conversion_id IS NOT NULL THEN (
    SELECT cu.external_id FROM claims cc JOIN users cu ON cu.id=cc.user_id WHERE cc.id=p.claim_id)
  WHEN p.mode='simulation' AND p.recipient_id LIKE 'simulation:%'
    THEN substr(p.recipient_id,12) ELSE p.recipient_id END`;

function paymentFrom(
  row: Record<string, unknown>,
  conversions: Map<string, ClaimConversion>,
  held: Awaited<ReturnType<typeof paymentStandings>>,
): AdminPaymentListItem {
  const conversion = conversions.get(String(row.claim_id));
  const { resendUntil, convertsAfter } = held.get(String(row.id)) ?? {};
  return {
    id: String(row.id),
    source: row.source as AdminPaymentListItem["source"],
    mode: row.mode as "simulation" | "real",
    status: row.status as AdminPaymentListItem["status"],
    reason: row.reason === null ? null : String(row.reason),
    unknownOutcome: row.unknown_outcome === 1 || row.unknown_outcome === true,
    amount: formatAmount(asInt(row.amount_minor)),
    businessNo: String(row.business_no),
    externalOrderId:
      row.external_order_id === null ? null : String(row.external_order_id),
    activityId: row.activity_id === null ? null : String(row.activity_id),
    activityTitle:
      row.activity_title === null ? null : String(row.activity_title),
    merchantId: String(row.merchant_id),
    merchantLabel:
      row.merchant_label === null ? null : String(row.merchant_label),
    recipientId: String(row.recipient_id),
    recipientUsername:
      row.recipient_username === null ? null : String(row.recipient_username),
    currentRecipientUsername:
      row.current_recipient_username == null
        ? null
        : String(row.current_recipient_username),
    recipientDisplayName:
      row.current_recipient_display_name == null
        ? null
        : String(row.current_recipient_display_name),
    recipientAvatarUrl:
      row.current_recipient_avatar_url == null
        ? null
        : String(row.current_recipient_avatar_url),
    createdAt: asInt(row.created_at),
    nextRunAt: asInt(row.next_run_at),
    ...(conversion
      ? { conversion: paymentConversion(conversion, String(row.id)) }
      : {}),
    ...(resendUntil ? { resendUntil } : {}),
    ...(convertsAfter ? { convertsAfter } : {}),
  };
}

export async function listPayments(
  env: ApiBindings,
  query: Record<string, string | undefined>,
): Promise<AdminCursorList<AdminPaymentListItem>> {
  const mode = parseFilter(adminPaymentModeSchema, query.mode ?? "all", "mode");
  const status = parseFilter(
    adminPaymentStatusSchema,
    query.status ?? "all",
    "status",
  );
  const exception = query.exception === "1";
  const cursor = parseCursor(query.cursor);
  const values: BindValue[] = [];
  const where: string[] = [];
  // The count joins only the tables its filters read: unlike the list (a
  // page of 21 rows), it would probe every join for every payment.
  const reads = new Set<"merchant" | "activity" | "user">();
  const q = (query.q ?? "").trim();
  if (q) {
    reads.add("activity");
    reads.add("user");
    const search = parseActivitySearch(q, env.APP_ORIGIN);
    // A raw UUID can identify a payment, merchant, user or activity. Only an
    // activity link/Emoji code unambiguously narrows the search to an activity.
    const uuid = normalizeActivityUuid(q);
    if (search.kind === "activity" && !uuid) {
      where.push("a.id=?");
      values.push(search.id);
    } else {
      where.push(
        "(p.id=? OR p.business_no=? OR p.external_order_id=? OR p.merchant_id=? OR a.id=? OR u.id=? OR p.recipient_id=?)",
      );
      const identifier = uuid ?? q;
      values.push(
        identifier,
        identifier,
        identifier,
        identifier,
        identifier,
        identifier,
        identifier,
      );
    }
  }
  const authorId = (query.authorId ?? "").trim();
  if (authorId) {
    reads.add("merchant");
    where.push("m.author_id=?");
    values.push(authorId);
  }
  const activityId = (query.activityId ?? "").trim();
  if (activityId) {
    reads.add("activity");
    where.push("a.id=?");
    values.push(activityId);
  }
  const merchantId = (query.merchantId ?? "").trim();
  if (merchantId) {
    where.push("p.merchant_id=?");
    values.push(merchantId);
  }
  const recipientId = (query.recipientId ?? "").trim();
  if (recipientId) {
    where.push("p.recipient_id IN (?,?)");
    values.push(
      recipientId,
      recipientId.startsWith("simulation:")
        ? recipientId
        : `simulation:${recipientId}`,
    );
  }
  const recipientUserId = (query.recipientUserId ?? "").trim();
  if (recipientUserId) {
    // The account's LINUX DO ID, as a real or a simulated payment holds it;
    // as userDetail counts them, without the conversions the 站长 is paid for.
    where.push(`p.recipient_id IN (
      SELECT external_id FROM users WHERE id=? AND provider='linux_do'
      UNION ALL SELECT 'simulation:' || external_id FROM users WHERE id=? AND provider='linux_do')
      AND ${originalPaymentSql("p")}`);
    values.push(recipientUserId, recipientUserId);
  }
  if (mode !== "all") {
    where.push("p.mode=?");
    values.push(mode);
  }
  if (status !== "all") {
    where.push("p.status=?");
    values.push(status);
  }
  if (exception) where.push("(p.unknown_outcome=1 OR p.status='attention')");
  if (query.anomaly === "unknown") where.push("p.unknown_outcome=1");
  if (query.anomaly === "attention") where.push("p.status='attention'");
  if (query.anomaly === "overdue") {
    where.push("p.status NOT IN ('confirmed','failed') AND p.created_at<=?");
    values.push(Date.now() - ADMIN_DIAGNOSTIC_THRESHOLDS.paymentWaitMs - 1);
  }
  if (query.anomaly === "undelivered")
    where.push(
      "EXISTS(SELECT 1 FROM payment_outbox o WHERE o.task_id=p.id AND o.delivered_at IS NULL AND o.created_at<=?)",
    );
  if (query.anomaly === "undelivered")
    values.push(Date.now() - ADMIN_DIAGNOSTIC_THRESHOLDS.outboxWaitMs - 1);
  // 转入🐟额 (claim-convert-design §11): found from its records, few beside
  // the payments. `p.conversion_id IS NOT NULL` would walk every payment.
  if (query.anomaly === "conversion")
    where.push(`p.id IN (
      SELECT q.id FROM claim_conversions v JOIN payment_tasks q ON q.conversion_id=v.id
      UNION ALL SELECT v.task_id FROM claim_conversions v WHERE v.via='direct')`);
  if (query.anomaly === "conversion_refused")
    where.push(
      `p.conversion_id IN (SELECT v.id FROM claim_conversions v WHERE ${refusedLatelySql()})`,
    );
  const joins = {
    merchant: "LEFT JOIN merchants m ON m.id=p.merchant_id",
    activity: `LEFT JOIN claims c ON c.id=p.claim_id
    LEFT JOIN activities a ON a.id=c.activity_id AND a.reward_type='ldc' AND a.deleted_at IS NULL`,
    user: paidUserJoin,
  };
  const count = cursor
    ? null
    : env.DB.prepare(`SELECT COUNT(*) AS count FROM payment_tasks p
      ${[...reads].map((table) => joins[table]).join("\n")}
      ${where.length ? `WHERE ${where.join(" AND ")}` : ""}`).bind(...values);
  appendCursor(where, values, cursor, "p");
  const { rows, total } = await rowsWithTotal(
    env,
    env.DB.prepare(`SELECT p.id,p.source,p.mode,p.status,p.reason,p.unknown_outcome,
    p.amount_minor,p.business_no,p.external_order_id,p.merchant_id,m.label AS merchant_label,
    p.recipient_id,p.recipient_username,u.username AS current_recipient_username,
    u.display_name AS current_recipient_display_name,u.avatar_url AS current_recipient_avatar_url,
    p.created_at,p.next_run_at,p.claim_id,p.conversion_id,p.superseded_at,
    p.send_block_reason,p.confirmed_at,
    a.id AS activity_id,a.title AS activity_title
    FROM payment_tasks p
    ${Object.values(joins).join("\n")}
    ${where.length ? `WHERE ${where.join(" AND ")}` : ""}
    ORDER BY p.created_at DESC,p.id DESC LIMIT ${adminPageSize + 1}`).bind(
      ...values,
    ),
    count,
  );
  const [conversions, held] = await Promise.all([
    conversionsOf(env, rows),
    heldOf(env, rows),
  ]);
  const items = rows.map((row) => paymentFrom(row, conversions, held));
  return {
    items: page(items),
    nextCursor: nextCursor(items),
    readAt: Date.now(),
    ...(total === undefined ? {} : { total }),
  };
}

export async function paymentDetail(
  env: ApiBindings,
  id: string,
  attemptsCursor: string | undefined,
): Promise<AdminPaymentDetailResponse> {
  const cursor = parseCursor(attemptsCursor);
  const [payment, attempts] = await env.DB.batch([
    env.DB.prepare(`SELECT p.id,p.source,p.claim_id,p.acceptance_id,p.withdrawal_id,p.mode,p.status,p.reason,p.unknown_outcome,
      p.amount_minor,p.business_no,p.external_order_id,p.merchant_id,m.label AS merchant_label,
      m.client_id AS merchant_client_id,
      p.recipient_id,p.recipient_username,u.username AS current_recipient_username,
      u.display_name AS current_recipient_display_name,u.avatar_url AS current_recipient_avatar_url,
      p.created_at,p.next_run_at,
      p.attempt_count,p.reconciliation_count,p.next_action,p.next_send_at,p.next_query_at,p.send_block_reason,
      p.order_observed_at,p.order_evidence,p.send_acknowledged_at,p.confirmed_at,
      p.conversion_id,p.superseded_at,
      a.id AS activity_id,a.title AS activity_title,
      json_extract(a.config,'$.money.mode') AS money_mode
      FROM payment_tasks p
      LEFT JOIN merchants m ON m.id=p.merchant_id
      LEFT JOIN claims c ON c.id=p.claim_id
      LEFT JOIN activities a ON a.id=c.activity_id AND a.reward_type='ldc' AND a.deleted_at IS NULL
      ${paidUserJoin}
      WHERE p.id=?`).bind(id),
    env.DB.prepare(`SELECT id,operation,outcome,reason,http_status,purpose,credential_version,started_at,finished_at
      FROM payment_attempts WHERE task_id=?
      ${cursor ? "AND (started_at < ? OR (started_at = ? AND id < ?))" : ""}
      ORDER BY started_at DESC,id DESC LIMIT ${adminPageSize + 1}`).bind(
      id,
      ...(cursor ? [cursor.createdAt, cursor.createdAt, cursor.id] : []),
    ),
  ]);
  const row = payment?.results[0] as Record<string, unknown> | undefined;
  if (!row)
    throw new ActivityError(404, "ADMIN_PAYMENT_NOT_FOUND", "未找到付款。");
  const attemptItems = (
    (attempts?.results ?? []) as Array<Record<string, unknown>>
  ).map((attempt): AdminPaymentAttempt & Cursor => ({
    id: String(attempt.id),
    operation: attempt.operation as "send" | "query",
    outcome: attempt.outcome as AdminPaymentAttempt["outcome"],
    reason: attempt.reason === null ? null : String(attempt.reason),
    httpStatus:
      attempt.http_status === null ? null : asInt(attempt.http_status),
    purpose: attempt.purpose as "recovery" | "probe",
    credentialVersion: asInt(attempt.credential_version),
    startedAt: asInt(attempt.started_at),
    createdAt: asInt(attempt.started_at),
    finishedAt:
      attempt.finished_at === null ? null : asInt(attempt.finished_at),
  }));
  const base = paymentFrom(
    row,
    await conversionsOf(env, [row]),
    await heldOf(env, [row]),
  );
  // What the 红包's sender sees of it (付款详情): its state in words, its
  // steps and the latest 20 requests, read the same way. A row that view
  // cannot read (an inconsistent source, say) still shows its own fields.
  // A 🐟额 转出 has no sender's view: its own record is in 🐟额.
  const lastSend = await latestSendOf(env, base.id);
  const view =
    base.source === "withdrawal"
      ? null
      : await merchantPaymentDetail(env, base.merchantId, base.id).catch(
          (error: unknown) => {
            console.log("admin.payment_view_failed", {
              taskId: base.id,
              reason: error instanceof Error ? error.message : "unknown",
            });
            return null;
          },
        );
  return {
    draw: row.money_mode === "timed_draw",
    view,
    payment: {
      ...base,
      merchantClientId:
        row.merchant_client_id == null ? null : String(row.merchant_client_id),
      claimId: row.claim_id === null ? null : String(row.claim_id),
      acceptanceId:
        row.acceptance_id === null ? null : String(row.acceptance_id),
      withdrawalId:
        row.withdrawal_id == null ? null : String(row.withdrawal_id),
      attemptCount: asInt(row.attempt_count),
      reconciliationCount: asInt(row.reconciliation_count),
      nextAction: row.next_action as "query" | "send" | "none",
      nextSendAt: row.next_send_at === null ? null : asInt(row.next_send_at),
      nextQueryAt: row.next_query_at === null ? null : asInt(row.next_query_at),
      sendBlockReason:
        row.send_block_reason === null ? null : String(row.send_block_reason),
      orderObservedAt:
        row.order_observed_at === null ? null : asInt(row.order_observed_at),
      orderEvidence: row.order_evidence as
        | "receipt"
        | "query"
        | "duplicate"
        | null,
      sendAcknowledgedAt:
        row.send_acknowledged_at === null
          ? null
          : asInt(row.send_acknowledged_at),
      confirmedAt: row.confirmed_at === null ? null : asInt(row.confirmed_at),
      attempts: page(attemptItems),
      nextAttemptsCursor: nextCursor(attemptItems),
      lastSend,
    },
  };
}
