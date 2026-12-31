// 网站管理 · 🐟额's four lists (redesign/07 §10): 转入, 转出, 转账 and 调整,
// each searched, narrowed and read 20 at a time, newest first, with one
// row's detail. The first page says how many match.
import type {
  AdminAdjustmentsQuery,
  AdminTopupsQuery,
  AdminTransfersQuery,
  AdminWithdrawalsQuery,
  WithdrawalFailure,
} from "@hb/contracts";
import {
  ASIDE_MAX,
  CREDIT_VERIFY,
  topupTail,
  WITHDRAWAL_RELEASE_WAIT_MS,
} from "@hb/contracts";
import { type BindValue, contains, rowsWithTotal } from "../admin/query";
import type { ApiBindings } from "../env";
import { asidePayments, asideSql } from "../payments/aside";
import { heldByQuota, type QuotaHold, quotaHolds } from "../payments/quota";
import { platformControlsStatement } from "../runtime/controls";
import { topupNeedsLook, withdrawalNeedsLook } from "./admin-attention";
import { adminMemberOf } from "./invites";
import { decodeRecordCursor } from "./ledger";
import { type TopupRow, topupView } from "./topups";
import { adminTransferViews, type TransferRow } from "./transfers";
import { LAST_SENT, STANDSTILL } from "./withdrawal-release";
import {
  sendsPaused,
  type WithdrawalPayment,
  type WithdrawalRow,
  withdrawalView,
} from "./withdrawals";

const PAGE_SIZE = 20;

type UserRef = {
  id: string;
  username: string;
  displayName: string;
  avatarUrl: string | null;
};

function userRef(row: Record<string, unknown>, prefix = "user"): UserRef {
  return {
    id: String(row[`${prefix}_id`]),
    username: String(row[`${prefix}_username`] ?? ""),
    displayName: String(row[`${prefix}_display_name`] ?? ""),
    avatarUrl:
      row[`${prefix}_avatar_url`] == null
        ? null
        : String(row[`${prefix}_avatar_url`]),
  };
}

/** Conditions and what they bind, in order. */
class Where {
  readonly parts: string[] = [];
  readonly values: BindValue[] = [];
  and(sql: string, ...values: BindValue[]) {
    this.parts.push(sql);
    this.values.push(...values);
    return this;
  }
  get sql() {
    return this.parts.length ? `WHERE ${this.parts.join(" AND ")}` : "";
  }
}

/** SQL: the people a search names, as 用户 finds them (admin/users.ts). */
const PEOPLE = `(SELECT id FROM users WHERE external_id=? OR ${contains("username")} OR ${contains("display_name")})`;
/** PEOPLE's three values; a name may be pasted with its @. */
const named = (q: string): [string, string, string] => {
  const name = q.replace(/^@/, "");
  return [name, name, name];
};
/** The full id a search is, as it is kept, or null. */
const idIn = (q: string | undefined) =>
  q && /^[a-f0-9]{8}(-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(q)
    ? q.toLowerCase()
    : null;

type Before = ReturnType<typeof decodeRecordCursor>;
/** The cursor as a row value, which an index on the time seeks to. */
const at = (before: Before): [number, string] => [
  before?.time ?? Number.MAX_SAFE_INTEGER,
  before?.id ?? "",
];

/** The rows of one page, and the cursor of the next. */
function pageOf<T extends { id: string; created_at: number }>(rows: T[]) {
  const items = rows.slice(0, PAGE_SIZE);
  const last = items.at(-1);
  return {
    items,
    nextCursor:
      rows.length > PAGE_SIZE && last
        ? btoa(JSON.stringify({ time: last.created_at, id: last.id }))
        : null,
  };
}

const USER = `u.id AS user_id,u.username AS user_username,u.display_name AS user_display_name,u.avatar_url AS user_avatar_url`;

export async function listAdminTopups(
  env: ApiBindings,
  query: Omit<AdminTopupsQuery, "cursor">,
  cursor?: string,
) {
  const before = decodeRecordCursor(cursor);
  const where = new Where();
  const { q, id, state } = query;
  if (id) where.and("t.id=?", id);
  else {
    if (query.anomaly) where.and(topupNeedsLook);
    if (state) where.and("t.status=?", state);
    const full = idIn(q);
    if (full) where.and("(t.id=? OR t.user_id=?)", full, full);
    else if (q?.startsWith("hb.lafi.sh_in_")) where.and("t.business_no=?", q);
    // A Credit 订单号 has no index: one pass over 转入 for each search.
    else if (q)
      where.and(
        `(t.external_order_id=? OR t.user_id IN ${PEOPLE})`,
        q,
        ...named(q),
      );
  }
  const count = before
    ? null
    : env.DB.prepare(
        `SELECT COUNT(*) AS count FROM balance_topups t ${where.sql}`,
      ).bind(...where.values);
  // All of them, by time: there is an index by status and time only, so a
  // page of each status, merged, in place of sorting every 转入.
  const all = where.parts.length === 0;
  const one = `SELECT * FROM (SELECT * FROM balance_topups WHERE status=? AND (created_at,id)<(?,?)
    ORDER BY created_at DESC,id DESC LIMIT ${PAGE_SIZE + 1})`;
  const list = all
    ? env.DB.prepare(
        `SELECT t.*,${USER} FROM (${[one, one, one].join(" UNION ALL ")}) t JOIN users u ON u.id=t.user_id
        ORDER BY t.created_at DESC,t.id DESC LIMIT ${PAGE_SIZE + 1}`,
      ).bind(
        ...["pending", "unpaid", "credited"].flatMap((status) => [
          status,
          ...at(before),
        ]),
      )
    : env.DB.prepare(
        `SELECT t.*,${USER} FROM balance_topups t JOIN users u ON u.id=t.user_id
        ${where.and("(t.created_at,t.id)<(?,?)", ...at(before)).sql}
        ORDER BY t.created_at DESC,t.id DESC LIMIT ${PAGE_SIZE + 1}`,
      ).bind(...where.values);
  const { rows, total } = await rowsWithTotal(env, list, count);
  const { items, nextCursor } = pageOf(
    rows as (TopupRow & Record<string, unknown>)[],
  );
  return {
    items: items.map((row) => ({
      topup: topupView(row),
      user: userRef(row),
      lastCheckResult: row.last_check_result,
    })),
    nextCursor,
    ...(total === undefined ? {} : { total }),
  };
}

export async function adminTopupDetail(env: ApiBindings, id: string) {
  const row = await env.DB.prepare(
    `SELECT t.*,${USER} FROM balance_topups t JOIN users u ON u.id=t.user_id WHERE t.id=?`,
  )
    .bind(id)
    .first<TopupRow & Record<string, unknown>>();
  if (!row) return null;
  const [checks, creditor, taken] = await env.DB.batch<Record<string, unknown>>(
    [
      env.DB.prepare(
        `SELECT trigger,result,http_status AS httpStatus,created_at AS createdAt
      FROM balance_topup_checks WHERE topup_id=? ORDER BY created_at DESC,id DESC LIMIT 50`,
      ).bind(id),
      env.DB.prepare(
        "SELECT display_name AS displayName FROM users WHERE id=?",
      ).bind(row.credited_by_user_id ?? ""),
      // Taken back already for this 转入 (its 业务号's tail is in the reason
      // the page fills in): it must not be offered a second time.
      env.DB.prepare(
        `SELECT amount_minor AS amountMinor,created_at AS createdAt FROM balance_adjustments
        WHERE user_id=? AND created_at>=? AND direction='deduct' AND instr(reason,?)>0
        ORDER BY created_at DESC LIMIT 1`,
      ).bind(
        row.user_id,
        row.credited_at ?? Number.MAX_SAFE_INTEGER,
        topupTail(row.business_no),
      ),
    ],
  );
  const deducted = taken?.results[0];
  return {
    topup: topupView(row),
    user: userRef(row),
    /** Who invited the person (第 13 节), or null. */
    member: await adminMemberOf(env, String(row.user_id)),
    clientId: row.client_id,
    credentialVersion: row.credential_version,
    lastCheckResult: row.last_check_result,
    deducted: deducted
      ? {
          amountMinor: Number(deducted.amountMinor),
          createdAt: Number(deducted.createdAt),
        }
      : null,
    creditedByAdmin:
      row.credited_by === "admin"
        ? {
            displayName: String(
              creditor?.results[0]?.displayName ?? row.credited_by_user_id,
            ),
            reason: row.credit_reason ?? "",
          }
        : null,
    checks: (checks?.results ?? []) as {
      trigger: string;
      result: string;
      httpStatus: number | null;
      createdAt: number;
    }[],
  };
}

const WITHDRAWAL_WITH_USER = `SELECT w.*,${USER},
    p.id AS task_id,p.status AS task_status,p.reason AS task_reason,p.unknown_outcome AS task_unknown,
    p.external_order_id AS task_order,p.next_send_at AS task_next_send,p.next_run_at AS task_next_run,
    p.merchant_id AS task_merchant,p.amount_minor AS task_amount,p.set_aside_at AS task_aside,${STANDSTILL} AS task_standstill,
    b.id AS transfer_id,COALESCE(v.user_id,b.to_user_id,w.user_id) AS recipient_user_id,
    r.id AS verified_id,r.username AS verified_username,r.display_name AS verified_display_name,r.avatar_url AS verified_avatar_url
  FROM balance_withdrawals w JOIN users u ON u.id=w.user_id
  LEFT JOIN payment_tasks p ON p.withdrawal_id=w.id
  LEFT JOIN balance_transfers b ON b.withdrawal_id=w.id
  LEFT JOIN credit_verifications v ON v.withdrawal_id=w.id
  LEFT JOIN users r ON r.id=v.user_id`;

type WithdrawalWithUser = WithdrawalRow & Record<string, unknown>;

function paymentOf(row: WithdrawalWithUser): WithdrawalPayment | null {
  if (row.task_id == null) return null;
  return {
    id: String(row.task_id),
    status: String(row.task_status),
    reason: row.task_reason == null ? null : String(row.task_reason),
    unknownOutcome: Number(row.task_unknown) === 1,
    externalOrderId: row.task_order == null ? null : String(row.task_order),
    nextSendAt: row.task_next_send == null ? null : Number(row.task_next_send),
    nextRunAt: Number(row.task_next_run),
  };
}

type Holds = { quotas: Map<string, QuotaHold>; paused: boolean };

/**
 * What may hold these rows' open payments: the day's limit on the merchants
 * they wait at, and 暂停付款.
 */
async function holdsOf(
  env: ApiBindings,
  rows: WithdrawalWithUser[],
): Promise<Holds> {
  const merchants = rows.flatMap((row) =>
    row.status === "sending" && row.task_merchant != null
      ? [String(row.task_merchant)]
      : [],
  );
  if (!merchants.length) return { quotas: new Map(), paused: false };
  const [quotas, control] = await Promise.all([
    quotaHolds(env, merchants),
    platformControlsStatement(env).first(),
  ]);
  return { quotas, paused: sendsPaused(env, control) };
}

function adminWithdrawalItem(
  row: WithdrawalWithUser,
  { quotas, paused }: Holds,
) {
  const payment = paymentOf(row);
  // Behind one the day's limit refused, it waits for the limit too: what
  // its owner's page says (withdrawals.ts withdrawalViews).
  const quota = quotas.get(String(row.task_merchant));
  const hold =
    payment &&
    heldByQuota({ ...payment, amountMinor: Number(row.task_amount) }, quota)
      ? quota?.resumeAt
      : undefined;
  return {
    withdrawal: withdrawalView(row, payment, hold, paused),
    user: userRef(row),
    /** A 转账 to someone's Credit account: “转账给 @xxx”. */
    transferId: row.transfer_id == null ? null : String(row.transfer_id),
    /** 验证 Credit 账户: whose account the 站长's 0.01 went to. */
    verified: row.verified_id == null ? null : userRef(row, "verified"),
    /** Who it went to, here. */
    recipientUserId: String(row.recipient_user_id),
    payment: payment
      ? { id: payment.id, status: payment.status, reason: payment.reason }
      : null,
    /** The site will not send it again by itself (withdrawal-release.ts). */
    stuck: row.task_standstill != null,
    /** And 结束这笔转出 can end it. */
    endable: row.task_standstill === "end",
    /** Its result unknown, the 转出 behind it go on all the same. */
    aside: row.task_aside != null,
  };
}

const VERIFIES = `substr(w.request_id,1,${CREDIT_VERIFY.requestPrefix.length})='${CREDIT_VERIFY.requestPrefix}'`;
const TRANSFERS = `EXISTS(SELECT 1 FROM balance_transfers b WHERE b.withdrawal_id=w.id)`;

export async function listAdminWithdrawals(
  env: ApiBindings,
  query: Omit<AdminWithdrawalsQuery, "cursor">,
  cursor?: string,
) {
  const before = decodeRecordCursor(cursor);
  const where = new Where();
  const { q, id, state, type } = query;
  if (id) where.and("w.id=?", id);
  else {
    if (query.anomaly) where.and(withdrawalNeedsLook());
    if (state) where.and("w.status=?", state);
    if (type === "verify") where.and(VERIFIES);
    if (type === "transfer") where.and(TRANSFERS);
    if (type === "own") where.and(`NOT ${VERIFIES} AND NOT ${TRANSFERS}`);
    const full = idIn(q);
    if (full)
      where.and(
        "(w.id=? OR w.user_id=? OR w.id=(SELECT withdrawal_id FROM payment_tasks WHERE id=?))",
        full,
        full,
        full,
      );
    else if (q?.startsWith("hb.lafi.sh_out_")) where.and("w.business_no=?", q);
    // The Credit 订单号 is on the payment: asked of each 转出's own, not of
    // every payment there is.
    else if (q)
      where.and(
        `(w.user_id IN ${PEOPLE} OR ${contains("w.recipient_username")}
          OR EXISTS(SELECT 1 FROM payment_tasks p WHERE p.withdrawal_id=w.id AND p.external_order_id=?))`,
        ...named(q),
        named(q)[1],
        q,
      );
  }
  const count = before
    ? null
    : env.DB.prepare(
        `SELECT COUNT(*) AS count FROM balance_withdrawals w ${where.sql}`,
      ).bind(...where.values);
  const { rows, total } = await rowsWithTotal(
    env,
    env.DB.prepare(
      `${WITHDRAWAL_WITH_USER}
      ${where.and("(w.created_at,w.id)<(?,?)", ...at(before)).sql}
      ORDER BY w.created_at DESC,w.id DESC LIMIT ${PAGE_SIZE + 1}`,
    ).bind(...where.values),
    count,
  );
  const { items, nextCursor } = pageOf(rows as WithdrawalWithUser[]);
  const holds = await holdsOf(env, items);
  return {
    items: items.map((row) => adminWithdrawalItem(row, holds)),
    nextCursor,
    ...(total === undefined ? {} : { total }),
  };
}

/** One 转出, with its payment's tries, and how it was or may be ended. */
export async function adminWithdrawalDetail(env: ApiBindings, id: string) {
  const row = await env.DB.prepare(`${WITHDRAWAL_WITH_USER} WHERE w.id=?`)
    .bind(id)
    .first<WithdrawalWithUser>();
  if (!row) return null;
  const taskId = row.task_id ?? "";
  const [attempts, sent, ended] = await env.DB.batch<Record<string, unknown>>([
    env.DB.prepare(
      `SELECT operation,outcome,reason,http_status AS httpStatus,started_at AS startedAt
      FROM payment_attempts WHERE task_id=? ORDER BY started_at DESC,id DESC LIMIT 20`,
    ).bind(taskId),
    env.DB.prepare(
      `SELECT p.send_block_reason AS refusal,p.first_send_at AS firstAt,${LAST_SENT} AS at,
        (SELECT COUNT(*) FROM ${asidePayments("x")} WHERE x.merchant_id=p.merchant_id AND ${asideSql("x")}) AS aside
      FROM payment_tasks p WHERE p.id=?`,
    ).bind(taskId),
    env.DB.prepare(
      `SELECT r.created_at AS at,r.reason,u.username FROM balance_withdrawal_releases r
      JOIN users u ON u.id=r.actor_user_id WHERE r.withdrawal_id=?`,
    ).bind(id),
  ]);
  const item = adminWithdrawalItem(row, await holdsOf(env, [row]));
  const last = sent?.results[0];
  const release = ended?.results[0];
  const answered = attempts?.results.find((one) => one.outcome !== "started");
  return {
    ...item,
    recipientId: row.recipient_id,
    clientId: row.client_id,
    /** It would stand aside, but as many as may do already: the rest wait. */
    asideFull:
      item.stuck &&
      !item.aside &&
      answered?.operation === "query" &&
      answered.reason === "checking_not_found" &&
      Number(last?.aside) >= ASIDE_MAX,
    /**
     * 结束这笔转出: what Credit refused it for, when it was first sent, to
     * look for it there, and from when it can.
     */
    release:
      item.endable && last
        ? {
            refusal: String(last.refusal) as WithdrawalFailure | "http",
            firstSentAt: Number(last.firstAt),
            readyAt: Number(last.at) + WITHDRAWAL_RELEASE_WAIT_MS,
          }
        : null,
    /** Ended by the 站长 (withdrawal-release.ts). */
    released: release
      ? {
          at: Number(release.at),
          reason: String(release.reason),
          username: String(release.username),
        }
      : null,
    attempts: (attempts?.results ?? []) as {
      operation: string;
      outcome: string;
      reason: string | null;
      httpStatus: number | null;
      startedAt: number;
    }[],
  };
}

/**
 * 转账 for admins (balance-design §16): newest first, 20 at a time, with
 * who sent it to whom, where to, its status and the key it came through.
 */
export async function listAdminTransfers(
  env: ApiBindings,
  query: Omit<AdminTransfersQuery, "cursor">,
  cursor?: string,
) {
  const before = decodeRecordCursor(cursor);
  const where = new Where();
  const { q, id, state, type } = query;
  if (id) where.and("t.id=?", id);
  else {
    if (state) where.and("t.destination=?", state);
    if (type)
      where.and(
        type === "key" ? "t.api_key_id IS NOT NULL" : "t.api_key_id IS NULL",
      );
    const full = idIn(q);
    if (full)
      where.and(
        "(t.id=? OR t.from_user_id=? OR t.to_user_id=? OR t.api_key_id=?)",
        full,
        full,
        full,
        full,
      );
    // Its 转账单号 is unique to a key only: one pass for each search.
    else if (q)
      where.and(
        `(t.out_transfer_no=? OR t.from_user_id IN ${PEOPLE} OR t.to_user_id IN ${PEOPLE}
          OR t.recipient_external_id=?)`,
        q,
        ...named(q),
        ...named(q),
        q,
      );
  }
  const count = before
    ? null
    : env.DB.prepare(
        `SELECT COUNT(*) AS count FROM balance_transfers t ${where.sql}`,
      ).bind(...where.values);
  const { rows, total } = await rowsWithTotal(
    env,
    env.DB.prepare(
      `SELECT t.* FROM balance_transfers t ${where.and("(t.created_at,t.id)<(?,?)", ...at(before)).sql}
      ORDER BY t.created_at DESC,t.id DESC LIMIT ${PAGE_SIZE + 1}`,
    ).bind(...where.values),
    count,
  );
  const { items, nextCursor } = pageOf(rows as unknown as TransferRow[]);
  return {
    items: await adminTransferViews(env, items),
    nextCursor,
    ...(total === undefined ? {} : { total }),
  };
}

export async function listAdminAdjustments(
  env: ApiBindings,
  query: Omit<AdminAdjustmentsQuery, "cursor">,
  cursor?: string,
) {
  const before = decodeRecordCursor(cursor);
  const where = new Where();
  const { q, id, state } = query;
  if (id) where.and("a.id=?", id);
  else {
    if (state) where.and("a.direction=?", state);
    const full = idIn(q);
    if (full) where.and("(a.id=? OR a.user_id=?)", full, full);
    else if (q)
      where.and(
        `(a.user_id IN ${PEOPLE} OR ${contains("a.reason")})`,
        ...named(q),
        q,
      );
  }
  const count = before
    ? null
    : env.DB.prepare(
        `SELECT COUNT(*) AS count FROM balance_adjustments a ${where.sql}`,
      ).bind(...where.values);
  const { rows, total } = await rowsWithTotal(
    env,
    env.DB.prepare(
      `SELECT a.*,${USER},COALESCE(actor.display_name,a.actor_user_id) AS actor_display_name
      FROM balance_adjustments a JOIN users u ON u.id=a.user_id LEFT JOIN users actor ON actor.id=a.actor_user_id
      ${where.and("(a.created_at,a.id)<(?,?)", ...at(before)).sql}
      ORDER BY a.created_at DESC,a.id DESC LIMIT ${PAGE_SIZE + 1}`,
    ).bind(...where.values),
    count,
  );
  const { items, nextCursor } = pageOf(
    rows as (Record<string, unknown> & { id: string; created_at: number })[],
  );
  return {
    items: items.map((row) => ({
      id: row.id,
      direction:
        row.direction === "deduct" ? ("deduct" as const) : ("add" as const),
      amountMinor: Number(row.amount_minor),
      reason: String(row.reason),
      createdAt: row.created_at,
      user: userRef(row),
      actorDisplayName: String(row.actor_display_name),
    })),
    nextCursor,
    ...(total === undefined ? {} : { total }),
  };
}
