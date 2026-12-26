// 🐟额 accounts, their records, an admin's 调整 and the 站长's own. An
// account only moves by its entries (balance_entries; triggers in migration
// 0029 apply them).
import {
  amountToMinor,
  BALANCE_LIMITS,
  type BalanceAdjustmentInput,
  type BalanceCheckout,
  type BalanceTopup,
  type BalanceTransfer,
  type BalanceWithdrawal,
  formatFullAmount,
  type OwnerAdjustmentInput,
} from "@hb/contracts";
import { ActivityError } from "../activities/errors";
import type { ApiBindings } from "../env";
import { sha256Hex } from "../security/crypto";
import { checkoutPage } from "./checkouts";
import { balanceError } from "./errors";
import { readPlatformAppRow } from "./platform-app";
import { type TopupRow, topupView } from "./topups";
import { type TransferRow, transferViews } from "./transfers";
import { type WithdrawalRow, withdrawalViews } from "./withdrawals";

export type BalanceAccountView = {
  availableMinor: number;
  lockedMinor: number;
  /** Of what is locked: 转出中, and 发出未领 (in 🐟额红包 not taken yet). */
  withdrawingMinor: number;
  unclaimedMinor: number;
};

export async function readAccount(
  env: ApiBindings,
  userId: string,
): Promise<BalanceAccountView> {
  const row = await env.DB.prepare(
    `SELECT available_minor AS availableMinor,locked_minor AS lockedMinor,
      COALESCE((SELECT SUM(remaining_minor) FROM balance_locks WHERE user_id=?1 AND status='active' AND purpose='withdrawal'),0) AS withdrawingMinor,
      COALESCE((SELECT SUM(remaining_minor) FROM balance_locks WHERE user_id=?1 AND status='active' AND purpose='activity'),0) AS unclaimedMinor
    FROM balance_accounts WHERE user_id=?1`,
  )
    .bind(userId)
    .first<BalanceAccountView>();
  return (
    row ?? {
      availableMinor: 0,
      lockedMinor: 0,
      withdrawingMinor: 0,
      unclaimedMinor: 0,
    }
  );
}

/**
 * Of 发出未领, what is held for 红包 not open yet (定时开放). A read of its
 * own, for 🐟额's page only: readAccount is on every 转账's and 打赏's way.
 * It goes over the account's 🐟额红包 locks still held, and their 红包.
 */
export async function readScheduledMinor(env: ApiBindings, userId: string) {
  const row = await env.DB.prepare(
    `SELECT COALESCE(SUM(l.remaining_minor),0) AS total
    FROM balance_locks l CROSS JOIN activities a ON a.id=l.activity_id
    WHERE l.user_id=? AND l.status='active' AND l.purpose='activity' AND a.opened_at IS NULL`,
  )
    .bind(userId)
    .first<{ total: number }>();
  return row?.total ?? 0;
}

/**
 * What the 站长 holds in 🐟额 (balance-design §15): the platform app's
 * settings warn of it when its Client ID changes. Null with no platform app.
 */
export async function ownerHolding(env: ApiBindings) {
  const platform = await readPlatformAppRow(env);
  if (!platform) return null;
  const { availableMinor, lockedMinor } = await readAccount(
    env,
    platform.author_id,
  );
  return { availableMinor, lockedMinor };
}

/**
 * A 🐟额红包 in 明细: 发红包 (its total locked), 红包结束退回 (what was left),
 * 取消定时退回 (its 定时开放 taken back or failed, before it opened),
 * 领到红包 (a share), or 奖励转入 (a 商户直发 share put into 🐟额,
 * docs/claim-convert-design.md). 加注 (docs/raise-design.md §3.7) is what
 * its maker added to one; 收到加注 (raiseLocked) is what others or the author
 * added to theirs, in an admin's read only. The amount is signed as 可用
 * moved, 收到加注's as what is locked did.
 */
export type BalanceHongbaoView = {
  id: string;
  kind:
    | "sent"
    | "refund"
    | "untimed"
    | "received"
    | "converted"
    | "raised"
    | "raiseLocked";
  amountMinor: number;
  activityId: string;
  title: string;
  createdAt: number;
};

export type BalanceAdjustmentView = {
  id: string;
  direction: "add" | "deduct";
  amountMinor: number;
  reason: string;
  createdAt: number;
};

/** One line of 明细: a 转入 or 转出 (whatever its state) or an admin's 调整. */
export type BalanceRecord =
  | { type: "topup"; createdAt: number; topup: BalanceTopup }
  | { type: "withdrawal"; createdAt: number; withdrawal: BalanceWithdrawal }
  | {
      type: "adjustment";
      createdAt: number;
      adjustment: BalanceAdjustmentView;
    }
  | { type: "hongbao"; createdAt: number; hongbao: BalanceHongbaoView }
  | { type: "transfer"; createdAt: number; transfer: BalanceTransfer }
  /** Paid at 对方的收银台: a 转账 that never passes 🐟额 (the payer's only). */
  | { type: "checkout"; createdAt: number; checkout: BalanceCheckout };

export type BalanceRecordFilter =
  | "all"
  | "topup"
  | "withdrawal"
  | "adjustment"
  | "hongbao"
  | "transfer";

const PAGE_SIZE = 20;

type Cursor = { time: number; id: string };

export function decodeRecordCursor(value: string | undefined): Cursor | null {
  if (!value) return null;
  try {
    const parsed = JSON.parse(atob(value)) as Cursor;
    if (
      Number.isSafeInteger(parsed.time) &&
      typeof parsed.id === "string" &&
      /^[a-f0-9-]{36}$/i.test(parsed.id)
    )
      return parsed;
  } catch {
    // Falls through to the error below.
  }
  throw new ActivityError(400, "INVALID_CURSOR", "分页标识无效");
}

function encodeRecordCursor(cursor: Cursor) {
  return btoa(JSON.stringify(cursor));
}

/** 明细, newest first, 20 at a time. */
export async function listRecords(
  env: ApiBindings,
  userId: string,
  filter: BalanceRecordFilter,
  cursor?: string,
  /** An admin's: 收到加注 too, which moves only what is locked. */
  { locked = false }: { locked?: boolean } = {},
) {
  const before = decodeRecordCursor(cursor);
  const wants = (kind: Exclude<BalanceRecordFilter, "all">) =>
    filter === "all" || filter === kind;
  // A 转账 to a Credit account is its sender's 转出 too: it reads as the
  // 转账, once under 全部; 转出 keeps it, since it is locked and paid as one.
  const page = (table: "topups" | "withdrawals" | "adjustments") =>
    env.DB.prepare(
      `SELECT * FROM balance_${table} WHERE user_id=?
        ${table === "withdrawals" && filter === "all" ? "AND NOT EXISTS(SELECT 1 FROM balance_transfers t WHERE t.withdrawal_id=balance_withdrawals.id)" : ""}
        AND (?=0 OR created_at<? OR (created_at=? AND id<?))
      ORDER BY created_at DESC,id DESC LIMIT ?`,
    ).bind(
      userId,
      before ? 1 : 0,
      before?.time ?? 0,
      before?.time ?? 0,
      before?.id ?? "",
      PAGE_SIZE + 1,
    );
  // The two queries below are each a few pages merged by time, every one
  // read newest first off its own index up to a page (sweep 2026-11-21).
  // They take the cursor as a row value so each part seeks to it; with none
  // they start from the top (no line is that late).
  const at = before?.time ?? Number.MAX_SAFE_INTEGER;
  const atId = before?.id ?? "";
  const pageOf = (select: string, where: string, order: string) =>
    `SELECT * FROM (${select} WHERE ${where} ORDER BY ${order} LIMIT ?4)`;
  // 🐟额红包 lines: shares received off their own partial index, 发红包 and
  // its 退回 from the account's own 🐟额红包 locks (both in migration 0075).
  // Read off all of the account's entries, a page walked every 转账, 转出
  // and claim's deduct to find them. A lock's lock and unlock entries are
  // its owner's (balance_entries_lock_guard), so the parts hold the same
  // rows the one query did; CROSS JOIN keeps SQLite starting from the
  // locks, not from the account's entries.
  const hongbaoPart = (from: string, where: string) =>
    pageOf(
      `SELECT e.id,e.kind,e.available_delta_minor,e.created_at,a.id AS activity_id,a.title,
        (e.kind='unlock' AND (a.opened_at IS NULL OR e.created_at<a.opened_at)) AS untimed
      FROM ${from} JOIN activities a ON a.id=l.activity_id`,
      `${where} AND (e.created_at,e.id)<(?2,?3)`,
      "e.created_at DESC,e.id DESC",
    );
  // 奖励转入 (docs/claim-convert-design.md §8.5): its entry's lock_id names
  // the conversion, not a lock, so none of the parts above finds it. Off the
  // conversions' own partial index, credited as its entry was made.
  const convertedPart = pageOf(
    `SELECT v.id,'converted' AS kind,v.credit_minor AS available_delta_minor,v.credited_at AS created_at,
        v.activity_id,a.title,0 AS untimed
      FROM claim_conversions v JOIN activities a ON a.id=v.activity_id`,
    "v.user_id=?1 AND v.status='done' AND (v.credited_at,v.id)<(?2,?3)",
    "v.credited_at DESC,v.id DESC",
  );
  // 转账 out (either way), and in (to 🐟额; a Credit one never passes it),
  // not every 转账 of the account sorted. No 转账 is to oneself
  // (balance_transfers_valid), so no row is in both.
  const transferPart = (where: string) =>
    pageOf(
      "SELECT * FROM balance_transfers",
      `${where} AND (created_at,id)<(?2,?3)`,
      "created_at DESC,id DESC",
    );
  // 加注 (docs/raise-design.md §4.3): one's own off their partial index; what
  // a 红包 of theirs received, from its lock to its 加注 to each one's entry.
  // Their own statement: D1 takes at most five terms in one compound SELECT.
  const raisePart = (from: string, delta: string, where: string) =>
    pageOf(
      `SELECT e.id,e.kind,e.${delta} AS available_delta_minor,e.created_at,a.id AS activity_id,a.title
      FROM ${from}`,
      `${where} AND (e.created_at,e.id)<(?2,?3)`,
      "e.created_at DESC,e.id DESC",
    );
  // Only what the filter shows is read.
  type Part =
    | "topups"
    | "withdrawals"
    | "adjustments"
    | "hongbao"
    | "raises"
    | "transfers";
  const parts: [Part, D1PreparedStatement][] = [];
  if (wants("topup")) parts.push(["topups", page("topups")]);
  if (wants("withdrawal")) parts.push(["withdrawals", page("withdrawals")]);
  if (wants("adjustment")) parts.push(["adjustments", page("adjustments")]);
  if (wants("hongbao"))
    parts.push([
      "hongbao",
      env.DB.prepare(
        `SELECT * FROM (${hongbaoPart(
          "balance_entries e JOIN balance_locks l ON l.id=e.lock_id",
          "e.user_id=?1 AND e.kind='hongbao' AND l.purpose='activity'",
        )}
        UNION ALL ${hongbaoPart(
          "balance_locks l CROSS JOIN balance_entries e",
          "l.user_id=?1 AND l.purpose='activity' AND e.lock_id=l.id AND e.kind='lock' AND e.user_id=?1",
        )}
        UNION ALL ${hongbaoPart(
          "balance_locks l CROSS JOIN balance_entries e",
          "l.user_id=?1 AND l.purpose='activity' AND e.lock_id=l.id AND e.kind='unlock' AND e.user_id=?1",
        )}
        UNION ALL ${convertedPart}
      ) ORDER BY created_at DESC,id DESC LIMIT ?4`,
      ).bind(userId, at, atId, PAGE_SIZE + 1),
    ]);
  if (wants("hongbao"))
    parts.push([
      "raises",
      env.DB.prepare(
        `SELECT * FROM (${raisePart(
          "balance_entries e JOIN balance_locks l ON l.id=e.lock_id JOIN activities a ON a.id=l.activity_id",
          "available_delta_minor",
          "e.user_id=?1 AND e.kind='raise'",
        )}${
          locked
            ? ` UNION ALL ${raisePart(
                `balance_locks l CROSS JOIN activity_raises r ON r.activity_id=l.activity_id
                CROSS JOIN balance_entries e ON e.raise_id=r.id AND e.kind='raise_lock' JOIN activities a ON a.id=l.activity_id`,
                "locked_delta_minor",
                "l.user_id=?1 AND l.purpose='activity'",
              )}`
            : ""
        }) ORDER BY created_at DESC,id DESC LIMIT ?4`,
      ).bind(userId, at, atId, PAGE_SIZE + 1),
    ]);
  if (wants("transfer"))
    parts.push([
      "transfers",
      env.DB.prepare(
        `SELECT * FROM (${transferPart("from_user_id=?1")}
        UNION ALL ${transferPart("to_user_id=?1 AND destination='balance'")}
      ) ORDER BY created_at DESC,id DESC LIMIT ?4`,
      ).bind(userId, at, atId, PAGE_SIZE + 1),
    ]);
  const results = await env.DB.batch<Record<string, unknown>>(
    parts.map(([, statement]) => statement),
  );
  const rowsOf = (part: Part) =>
    results[parts.findIndex(([name]) => name === part)]?.results ?? [];
  const records: BalanceRecord[] = [];
  for (const row of rowsOf("topups") as unknown as TopupRow[])
    records.push({
      type: "topup",
      createdAt: row.created_at,
      topup: topupView(row),
    });
  const withdrawals = rowsOf("withdrawals") as unknown as WithdrawalRow[];
  const sentToOthers =
    filter === "withdrawal"
      ? await transfersOfWithdrawals(env, userId, withdrawals)
      : new Map<string, BalanceTransfer>();
  const ownWithdrawals = await withdrawalViews(
    env,
    withdrawals.filter((row) => !sentToOthers.has(row.id)),
  );
  for (const row of withdrawals) {
    const transfer = sentToOthers.get(row.id);
    if (transfer) {
      records.push({
        type: "transfer",
        createdAt: transfer.createdAt,
        transfer,
      });
      continue;
    }
    const withdrawal = ownWithdrawals.get(row.id);
    if (withdrawal)
      records.push({
        type: "withdrawal",
        createdAt: row.created_at,
        withdrawal,
      });
  }
  for (const row of rowsOf("adjustments"))
    records.push({
      type: "adjustment",
      createdAt: Number(row.created_at),
      adjustment: adjustmentView(row),
    });
  for (const row of rowsOf("hongbao"))
    records.push({
      type: "hongbao",
      createdAt: Number(row.created_at),
      hongbao: {
        id: String(row.id),
        kind:
          row.kind === "lock"
            ? "sent"
            : row.kind === "unlock"
              ? Number(row.untimed) === 1
                ? "untimed"
                : "refund"
              : row.kind === "converted"
                ? "converted"
                : "received",
        amountMinor: Number(row.available_delta_minor),
        activityId: String(row.activity_id),
        title: String(row.title),
        createdAt: Number(row.created_at),
      },
    });
  for (const row of rowsOf("raises"))
    records.push({
      type: "hongbao",
      createdAt: Number(row.created_at),
      hongbao: {
        id: String(row.id),
        kind: row.kind === "raise" ? "raised" : "raiseLocked",
        amountMinor: Number(row.available_delta_minor),
        activityId: String(row.activity_id),
        title: String(row.title),
        createdAt: Number(row.created_at),
      },
    });
  if (wants("transfer")) {
    const rows = rowsOf("transfers") as unknown as TransferRow[];
    for (const transfer of await transferViews(env, rows, userId))
      records.push({
        type: "transfer",
        createdAt: transfer.createdAt,
        transfer,
      });
    for (const checkout of await checkoutPage(
      env,
      userId,
      before,
      PAGE_SIZE + 1,
    ))
      records.push({
        type: "checkout",
        createdAt: checkout.createdAt,
        checkout,
      });
  }
  const id = (record: BalanceRecord) =>
    record.type === "topup"
      ? record.topup.id
      : record.type === "withdrawal"
        ? record.withdrawal.id
        : record.type === "hongbao"
          ? record.hongbao.id
          : record.type === "transfer"
            ? record.transfer.id
            : record.type === "checkout"
              ? record.checkout.id
              : record.adjustment.id;
  // Where a line sits: its own time and id, but under 转出 a 转账 sits
  // where its 转出 was read (the page's cursor seeks there).
  const place = (record: BalanceRecord): Cursor => {
    const withdrawal =
      filter === "withdrawal" && record.type === "transfer"
        ? record.transfer.withdrawal
        : null;
    return withdrawal
      ? { time: withdrawal.createdAt, id: withdrawal.id }
      : { time: record.createdAt, id: id(record) };
  };
  records.sort((left, right) => {
    const [a, b] = [place(left), place(right)];
    return b.time !== a.time ? b.time - a.time : b.id.localeCompare(a.id);
  });
  const items = records.slice(0, PAGE_SIZE);
  const last = items.at(-1);
  return {
    items,
    nextCursor:
      records.length > PAGE_SIZE && last
        ? encodeRecordCursor(place(last))
        : null,
  };
}

/** Which of these 转出 are 转账 to someone's Credit account, by the 转出. */
async function transfersOfWithdrawals(
  env: ApiBindings,
  userId: string,
  withdrawals: WithdrawalRow[],
) {
  if (withdrawals.length === 0) return new Map<string, BalanceTransfer>();
  const rows = await env.DB.prepare(
    `SELECT * FROM balance_transfers WHERE withdrawal_id IN (${withdrawals.map(() => "?").join(",")})`,
  )
    .bind(...withdrawals.map((row) => row.id))
    .all<TransferRow>();
  const views = await transferViews(env, rows.results, userId);
  return new Map(
    views.flatMap((view) =>
      view.withdrawal ? [[view.withdrawal.id, view] as const] : [],
    ),
  );
}

function adjustmentView(row: Record<string, unknown>): BalanceAdjustmentView {
  return {
    id: String(row.id),
    direction: row.direction === "deduct" ? "deduct" : "add",
    amountMinor: Number(row.amount_minor),
    reason: String(row.reason),
    createdAt: Number(row.created_at),
  };
}

/**
 * An admin's 补加 or 扣回, reason required and shown to the person. A
 * 扣回 may take 可用 below 0 (a 转入 Credit has since refunded); nothing
 * else can.
 */
export async function adjustBalance(
  env: ApiBindings,
  adminUserId: string,
  userId: string,
  input: BalanceAdjustmentInput,
) {
  if (userId === adminUserId)
    balanceError(403, "BALANCE_SELF_ADMIN", "站长不能调整自己的🐟额");
  return writeAdjustment(env, adminUserId, userId, input, false);
}

/**
 * The 站长's 补加 or 扣回 of their own 🐟 (balance-design §15): only the
 * account that set up the platform app, whose LDC stands behind it; at most
 * 2000 🐟 at a time, and a 扣回 never past 可用.
 */
export async function adjustOwnBalance(
  env: ApiBindings,
  userId: string,
  input: OwnerAdjustmentInput,
) {
  const platform = await readPlatformAppRow(env);
  if (platform?.author_id !== userId)
    balanceError(403, "BALANCE_NOT_OWNER", "只有站长能给自己补加或扣回🐟。");
  if (amountToMinor(input.amount) > BALANCE_LIMITS.ownerAdjustMaxMinor)
    balanceError(
      400,
      "OWNER_ADJUSTMENT_TOO_LARGE",
      `一次最多 ${formatFullAmount(BALANCE_LIMITS.ownerAdjustMaxMinor)} 🐟。`,
    );
  return writeAdjustment(
    env,
    userId,
    userId,
    {
      ...input,
      reason: input.direction === "add" ? "给自己补加" : "给自己扣回",
    },
    true,
  );
}

/**
 * One adjustment and its 明细 line, once per request. `withinAvailable`
 * makes a 扣回 stop at 可用 (checked in the same batch as it is written).
 */
async function writeAdjustment(
  env: ApiBindings,
  actorUserId: string,
  userId: string,
  input: BalanceAdjustmentInput,
  withinAvailable: boolean,
) {
  const digest = await sha256Hex(
    `balance-adjustment:${JSON.stringify({ userId, direction: input.direction, amount: input.amount, reason: input.reason })}`,
  );
  const previous = await env.DB.prepare(
    "SELECT * FROM balance_adjustments WHERE request_id=?",
  )
    .bind(input.requestId)
    .first<Record<string, unknown>>();
  if (previous) {
    if (previous.request_digest !== digest)
      balanceError(
        409,
        "ADJUSTMENT_REQUEST_REUSED",
        "同一次调整不能换内容，请重新填写。",
      );
    return adjustmentView(previous);
  }
  const user = await env.DB.prepare("SELECT id FROM users WHERE id=?")
    .bind(userId)
    .first();
  if (!user) balanceError(404, "USER_NOT_FOUND", "没有找到这个用户");
  const amountMinor = amountToMinor(input.amount);
  const limited = withinAvailable && input.direction === "deduct";
  const id = crypto.randomUUID();
  const now = Date.now();
  try {
    await env.DB.batch([
      env.DB.prepare(
        `INSERT INTO balance_adjustments (id,user_id,direction,amount_minor,reason,actor_user_id,request_id,request_digest,created_at)
        SELECT ?,?,?,?,?,?,?,?,?
        WHERE ?=0 OR COALESCE((SELECT available_minor FROM balance_accounts WHERE user_id=?),0) >= ?`,
      ).bind(
        id,
        userId,
        input.direction,
        amountMinor,
        input.reason,
        actorUserId,
        input.requestId,
        digest,
        now,
        limited ? 1 : 0,
        userId,
        amountMinor,
      ),
      env.DB.prepare(
        `INSERT INTO balance_entries (id,user_id,kind,available_delta_minor,locked_delta_minor,adjustment_id,created_at)
        SELECT ?,?,'adjustment',?,0,?,? WHERE EXISTS(SELECT 1 FROM balance_adjustments WHERE id=?)`,
      ).bind(
        crypto.randomUUID(),
        userId,
        input.direction === "add" ? amountMinor : -amountMinor,
        id,
        now,
        id,
      ),
    ]);
  } catch (error) {
    const winner = await env.DB.prepare(
      "SELECT * FROM balance_adjustments WHERE request_id=?",
    )
      .bind(input.requestId)
      .first<Record<string, unknown>>();
    if (winner?.request_digest === digest) return adjustmentView(winner);
    throw error;
  }
  if (limited) {
    const written = await env.DB.prepare(
      "SELECT 1 FROM balance_adjustments WHERE id=?",
    )
      .bind(id)
      .first();
    if (!written) {
      const { availableMinor } = await readAccount(env, userId);
      balanceError(
        409,
        "BALANCE_INSUFFICIENT",
        `可用只有 ${formatFullAmount(Math.max(0, availableMinor))} 🐟，最多扣回这么多。`,
      );
    }
  }
  console.info(
    JSON.stringify({
      event: "balance_adjusted",
      adjustmentId: id,
      direction: input.direction,
      self: actorUserId === userId,
    }),
  );
  return adjustmentView({
    id,
    direction: input.direction,
    amount_minor: amountMinor,
    reason: input.reason,
    created_at: now,
  });
}
