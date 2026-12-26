import {
  ADMIN_DIAGNOSTIC_THRESHOLDS,
  ADMIN_OPEN_PAYMENTS,
  type AdminPaymentAttempt,
  type AdminPaymentDetailResponse,
  type AdminPaymentList,
  type AdminPaymentListItem,
  adminDayRange,
  adminPageSize,
  adminPaymentModeSchema,
  adminPaymentStatusSchema,
  formatAmount,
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
import { paymentsAhead } from "../payments/line";
import {
  latestSendOf,
  merchantPaymentDetail,
  paymentWaitsForAdminSql,
  STUCK_PAYMENT_MS,
} from "../payments/queries";
import { paymentStandings, standingRow } from "../payments/standing";
import { simulatesPayments } from "../runtime/controls";
import { merchantStates, paymentHold } from "./merchant-stops";
import {
  byActivity,
  byIds,
  type PaymentLead,
  searchPayments,
} from "./payment-search";
import {
  asInt,
  type BindValue,
  type Cursor,
  nextCursor,
  page,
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

/** How the merchants of the unfinished ones stand (merchant-stops.ts). */
function statesOf(
  env: ApiBindings,
  rows: Record<string, unknown>[],
  now: number,
) {
  return merchantStates(
    env,
    rows
      .filter((row) => (LINE_STATES as string[]).includes(String(row.status)))
      .map((row) => String(row.merchant_id)),
    now,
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
  states: Awaited<ReturnType<typeof merchantStates>>,
): AdminPaymentListItem {
  const conversion = conversions.get(String(row.claim_id));
  const { resendUntil, convertsAfter } = held.get(String(row.id)) ?? {};
  const hold = paymentHold(
    {
      id: String(row.id),
      status: String(row.status),
      reason: row.reason === null ? null : String(row.reason),
      mode: String(row.mode),
      amountMinor: asInt(row.amount_minor),
    },
    states.get(String(row.merchant_id)),
  );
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
    recipientUserId:
      row.recipient_user_id == null ? null : String(row.recipient_user_id),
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
    ...(hold ? { hold } : {}),
  };
}

/** The states a filter keeps; undefined for all of them. */
type States = readonly AdminPaymentListItem["status"][];
const LINE_STATES = ADMIN_OPEN_PAYMENTS.filter(
  (status) => status !== "attention",
);
/** Where paymentWaitsForAdminSql looks: never at one that was not sent. */
const LOOKED_AT_STATES: States = ["sending", "reconciling", "attention"];

/**
 * The checks of 付款's 筛选. Those about unfinished payments name the open
 * states, so they go by the status index: `unknown_outcome=1` alone reads
 * every payment there ever was.
 */
function anomalyFilter(
  anomaly: string | undefined,
  now: number,
): { states?: States; sql?: string; values?: BindValue[]; lead?: PaymentLead } {
  switch (anomaly) {
    case "waiting":
      return {
        states: LOOKED_AT_STATES,
        sql: paymentWaitsForAdminSql("p"),
        values: [now - STUCK_PAYMENT_MS],
      };
    case "stuck":
      return {
        states: LOOKED_AT_STATES,
        sql: "p.unknown_outcome=1 AND p.first_send_at<?",
        values: [now - STUCK_PAYMENT_MS],
      };
    case "unknown":
      return { states: ADMIN_OPEN_PAYMENTS, sql: "p.unknown_outcome=1" };
    case "attention":
      return { states: ["attention"] };
    // Still in line: one that is 发放异常 waits for the 站长, not for time.
    case "overdue":
      return {
        states: LINE_STATES,
        sql: "p.created_at<=?",
        values: [now - ADMIN_DIAGNOSTIC_THRESHOLDS.paymentWaitMs - 1],
      };
    case "undelivered":
      return {
        lead: byIds(
          "SELECT o.task_id FROM payment_outbox o WHERE o.delivered_at IS NULL AND o.created_at<=?",
          [now - ADMIN_DIAGNOSTIC_THRESHOLDS.outboxWaitMs - 1],
        ),
      };
    case "conversion":
      return { lead: conversionPayments };
    case "conversion_refused":
      return {
        lead: byIds(
          `SELECT q.id FROM claim_conversions v JOIN payment_tasks q ON q.conversion_id=v.id
            WHERE ${refusedLatelySql(now)}`,
          [],
        ),
      };
    default:
      return {};
  }
}

/**
 * 转入🐟额 (claim-convert-design §11): found from its records, few beside
 * the payments. `p.conversion_id IS NOT NULL` would walk every payment.
 */
const conversionPayments = byIds(
  `SELECT q.id FROM claim_conversions v JOIN payment_tasks q ON q.conversion_id=v.id
    UNION ALL SELECT v.task_id FROM claim_conversions v WHERE v.via='direct'`,
  [],
);

/** Counted no further than this (`totalOver`): the whole list is every payment. */
const COUNT_UP_TO = 2_000;

/**
 * 付款's list. Every filter is on payment_tasks alone, and the narrowest one
 * leads by its own index (INDEXED BY: left to choose, SQLite walks the
 * payments by time and looks for 21 that match, all of them when there are
 * fewer). The joins are for the 21 rows' names only.
 */
export async function listPayments(
  env: ApiBindings,
  query: Record<string, string | undefined>,
): Promise<AdminPaymentList> {
  const now = Date.now();
  const mode = parseFilter(adminPaymentModeSchema, query.mode ?? "all", "mode");
  const status = parseFilter(
    adminPaymentStatusSchema,
    query.status ?? "all",
    "status",
  );
  const oldest = query.sort === "oldest";
  const cursor = parseCursor(query.cursor);
  const answer = (rest: Partial<AdminPaymentList>): AdminPaymentList => ({
    items: [],
    nextCursor: null,
    readAt: now,
    ...(cursor ? {} : { simulates: simulatesPayments(env) }),
    ...rest,
  });

  const leads: PaymentLead[] = [];
  const where: string[] = [];
  const values: BindValue[] = [];
  const q = (query.q ?? "").trim();
  if (q) {
    const found = await searchPayments(env, q);
    if (!found) return answer(cursor ? {} : { total: 0 });
    leads.push(found);
  }
  const recipientUserId = (query.recipientUserId ?? "").trim();
  if (recipientUserId)
    // The account's LINUX DO ID, as a real or a simulated payment holds it;
    // as userDetail counts them, without the conversions the 站长 is paid for.
    leads.push({
      index: "payment_tasks_recipient_status_idx",
      sql: (lead) => `${lead ? "" : "+"}p.recipient_id IN (
        SELECT external_id FROM users WHERE id=? AND provider='linux_do'
        UNION ALL SELECT 'simulation:' || external_id FROM users WHERE id=? AND provider='linux_do')
        AND ${originalPaymentSql("p")}`,
      values: [recipientUserId, recipientUserId],
    });
  const recipientId = (query.recipientId ?? "").trim();
  if (recipientId)
    leads.push({
      index: "payment_tasks_recipient_status_idx",
      sql: (lead) => `${lead ? "" : "+"}p.recipient_id IN (?,?)`,
      values: [
        recipientId,
        recipientId.startsWith("simulation:")
          ? recipientId
          : `simulation:${recipientId}`,
      ],
    });
  const activityId = (query.activityId ?? "").trim();
  if (activityId) leads.push(byActivity(activityId));
  const anomaly = anomalyFilter(query.anomaly, now);
  if (anomaly.lead) leads.push(anomaly.lead);
  if (anomaly.sql) {
    where.push(anomaly.sql);
    values.push(...(anomaly.values ?? []));
  }
  if (query.exception === "1")
    where.push("(p.unknown_outcome=1 OR p.status='attention')");
  if (query.type === "conversion") leads.push(conversionPayments);
  if (query.type === "withdrawal")
    leads.push({
      index: "payment_tasks_withdrawal_unique",
      sql: (lead) => (lead ? "p.withdrawal_id>''" : "p.source='withdrawal'"),
      values: [],
    });
  if (query.type === "claim")
    where.push(`p.source='claim' AND ${originalPaymentSql("p")}`);

  // The states every filter leaves; none at all is an empty list.
  const kept = (
    [
      status === "all"
        ? undefined
        : status === "open"
          ? ADMIN_OPEN_PAYMENTS
          : [status],
      anomaly.states,
      query.exception === "1" ? ADMIN_OPEN_PAYMENTS : undefined,
    ] satisfies (States | undefined)[]
  ).reduce<States | undefined>(
    (states, next) =>
      !next ? states : states ? next.filter((s) => states.includes(s)) : next,
    undefined,
  );
  if (kept?.length === 0) return answer(cursor ? {} : { total: 0 });
  const open = kept?.every((state) =>
    (ADMIN_OPEN_PAYMENTS as States).includes(state),
  );

  // A merchant's (or an author's) unfinished ones are few beside all it paid.
  const merchantIndex = open
    ? "payment_tasks_merchant_open_client_idx"
    : "payment_tasks_merchant_time_idx";
  const unfinished = open ? " AND p.status NOT IN ('confirmed','failed')" : "";
  const merchantId = (query.merchantId ?? "").trim();
  if (merchantId)
    leads.push({
      index: merchantIndex,
      sql: (lead) => `${lead ? "" : "+"}p.merchant_id=?${unfinished}`,
      values: [merchantId],
    });
  const authorId = (query.authorId ?? "").trim();
  if (authorId)
    leads.push({
      index: merchantIndex,
      sql: (lead) =>
        `${lead ? "" : "+"}p.merchant_id IN (SELECT id FROM merchants WHERE author_id=?)${unfinished}`,
      values: [authorId],
    });

  const led = leads.length > 0;
  if (kept)
    where.push(
      `${led ? "+" : ""}p.status IN (${kept.map((state) => `'${state}'`).join(",")})`,
    );
  if (mode !== "all") {
    where.push("+p.mode=?");
    values.push(mode);
  }
  const days = adminDayRange(query.from, query.to);
  if (days.from !== null) {
    where.push("p.created_at>=?");
    values.push(days.from);
  }
  if (days.before !== null) {
    where.push("p.created_at<?");
    values.push(days.before);
  }
  const index =
    leads[0]?.index ??
    (kept
      ? "payment_tasks_admin_status_time_idx"
      : "payment_tasks_admin_time_idx");
  const table = `payment_tasks p INDEXED BY ${index}`;
  const filters = [...leads.map((lead, at) => lead.sql(at === 0)), ...where];
  const bound = [...leads.flatMap((lead) => lead.values), ...values];
  const whereSql = (conditions: string[]) =>
    conditions.length ? `WHERE ${conditions.join(" AND ")}` : "";
  const count = cursor
    ? null
    : env.DB.prepare(
        `SELECT COUNT(*) AS count FROM (SELECT 1 FROM ${table} ${whereSql(filters)} LIMIT ${COUNT_UP_TO})`,
      ).bind(...bound);
  if (cursor) {
    // The first half is a range of the index: a later page starts there.
    filters.push(
      oldest
        ? "p.created_at>=? AND (p.created_at>? OR p.id>?)"
        : "p.created_at<=? AND (p.created_at<? OR p.id<?)",
    );
    bound.push(cursor.createdAt, cursor.createdAt, cursor.id);
  }
  const order = oldest ? "p.created_at,p.id" : "p.created_at DESC,p.id DESC";
  const { rows, total } = await rowsWithTotal(
    env,
    env.DB.prepare(
      `${itemSql(
        `(SELECT p.id FROM ${table} ${whereSql(filters)} ORDER BY ${order} LIMIT ${adminPageSize + 1})`,
      )} ORDER BY ${order}`,
    ).bind(...bound),
    count,
  );
  const items = await itemsFrom(env, rows, now);
  return answer({
    items: page(items),
    nextCursor: nextCursor(items),
    ...(total === undefined
      ? {}
      : total < COUNT_UP_TO
        ? { total }
        : { totalOver: COUNT_UP_TO }),
  });
}

/** The rows of the payments whose ids `found` reads: their names joined on. */
const itemSql = (
  found: string,
) => `SELECT p.id,p.source,p.mode,p.status,p.reason,p.unknown_outcome,
    p.amount_minor,p.business_no,p.external_order_id,p.merchant_id,m.label AS merchant_label,
    p.recipient_id,p.recipient_username,u.id AS recipient_user_id,u.username AS current_recipient_username,
    u.display_name AS current_recipient_display_name,u.avatar_url AS current_recipient_avatar_url,
    p.created_at,p.next_run_at,p.claim_id,p.conversion_id,p.superseded_at,
    p.send_block_reason,p.confirmed_at,
    a.id AS activity_id,a.title AS activity_title
    FROM ${found} page CROSS JOIN payment_tasks p ON p.id=page.id
    LEFT JOIN merchants m ON m.id=p.merchant_id
    LEFT JOIN claims c ON c.id=p.claim_id
    LEFT JOIN activities a ON a.id=c.activity_id AND a.reward_type='ldc' AND a.deleted_at IS NULL
    ${paidUserJoin}`;

async function itemsFrom(
  env: ApiBindings,
  rows: Record<string, unknown>[],
  now: number,
) {
  const [conversions, held, states] = await Promise.all([
    conversionsOf(env, rows),
    heldOf(env, rows),
    statesOf(env, rows, now),
  ]);
  return rows.map((row) => paymentFrom(row, conversions, held, states));
}

/** These payments as the list has them, in no order of their own. */
export async function paymentItems(env: ApiBindings, ids: string[]) {
  if (!ids.length) return [];
  const { results } = await env.DB.prepare(
    itemSql("(SELECT value AS id FROM json_each(?))"),
  )
    .bind(JSON.stringify(ids))
    .all<Record<string, unknown>>();
  return itemsFrom(env, results, Date.now());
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
      p.recipient_id,p.recipient_username,u.id AS recipient_user_id,u.username AS current_recipient_username,
      m.author_id,o.username AS author_username,o.display_name AS author_display_name,
      u.display_name AS current_recipient_display_name,u.avatar_url AS current_recipient_avatar_url,
      p.created_at,p.next_run_at,
      p.attempt_count,p.reconciliation_count,p.next_action,p.next_send_at,p.next_query_at,p.send_block_reason,
      p.order_observed_at,p.order_evidence,p.send_acknowledged_at,p.confirmed_at,
      p.conversion_id,p.superseded_at,
      a.id AS activity_id,a.title AS activity_title,
      json_extract(a.config,'$.money.mode') AS money_mode
      FROM payment_tasks p
      LEFT JOIN merchants m ON m.id=p.merchant_id
      LEFT JOIN users o ON o.id=m.author_id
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
  const now = Date.now();
  const [conversions, held, states] = await Promise.all([
    conversionsOf(env, [row]),
    heldOf(env, [row]),
    statesOf(env, [row], now),
  ]);
  const base = paymentFrom(row, conversions, held, states);
  // What the 红包's sender sees of it (付款详情): its state in words, its
  // steps and the latest 20 requests, read the same way. A row that view
  // cannot read (an inconsistent source, say) still shows its own fields.
  // A 🐟额 转出 has no sender's view: its own record is in 🐟额.
  const [lastSend, ahead, view] = await Promise.all([
    latestSendOf(env, base.id),
    base.hold ? paymentsAhead(env, base.id) : null,
    base.source === "withdrawal"
      ? null
      : merchantPaymentDetail(env, base.merchantId, base.id).catch(
          (error: unknown) => {
            console.log("admin.payment_view_failed", {
              taskId: base.id,
              reason: error instanceof Error ? error.message : "unknown",
            });
            return null;
          },
        ),
  ]);
  return {
    draw: row.money_mode === "timed_draw",
    view,
    payment: {
      ...base,
      merchantClientId:
        row.merchant_client_id == null ? null : String(row.merchant_client_id),
      author:
        row.author_id == null
          ? null
          : {
              id: String(row.author_id),
              username: String(row.author_username ?? ""),
              displayName: String(row.author_display_name ?? ""),
            },
      ahead,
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
