// 退回 (docs/balance-design.md §16, 2026-12-27): whoever received a 转账 in
// their 🐟额 sends it back, all or part, to the one who made it; no 🐟额
// PLUS needed, and nothing else opens to them by it. It is a 转账 naming
// the one it returns (return_of): the insert trigger (0097) holds whose it
// is and that all of one's never pass its amount, the batch the rest.
import {
  BALANCE_LIMITS,
  formatFullAmount,
  type TransferDestination,
} from "@hb/contracts";
import type { ApiBindings } from "../env";
import { noticeTransfer } from "../notices/events";
import { sha256Hex } from "../security/crypto";
import { balanceError } from "./errors";
import { readAccount } from "./ledger";
import { readBalanceSettings } from "./settings";
import {
  findPrevious,
  leftToReturn,
  reused,
  type TransferOrigin,
  type TransferRow,
  transferEntries,
} from "./transfers";

type OriginalRow = {
  id: string;
  from_user_id: string;
  to_user_id: string;
  destination: TransferDestination;
  amount_minor: number;
  return_of: string | null;
  created_at: number;
  /** A 打赏 or a 额度包, by the row that names it, as purposesOf has it. */
  bought: number;
  returned_minor: number;
  returned_count: number;
  /** Whoever sends it back: disabled since the session was read. */
  own_active: number;
  /** Whoever made it, as they are now: active, or the 退回 has nowhere to go. */
  sender_active: number;
  sender_external_id: string;
  sender_username: string;
};

/**
 * Everything a 退回 must pass, in the order its errors are told: read
 * before it is written, and again when the write was refused.
 */
async function checkReturn(
  env: ApiBindings,
  userId: string,
  originalId: string,
  amountMinor: number,
) {
  if (!(await readBalanceSettings(env)).transferEnabled)
    balanceError(403, "TRANSFER_DISABLED", "转账暂时关闭");
  // One row by its id, its 退回 by their index (returnsPerTransfer at most).
  const original = await env.DB.prepare(
    `SELECT t.id,t.from_user_id,t.to_user_id,t.destination,t.amount_minor,t.return_of,t.created_at,
      (EXISTS(SELECT 1 FROM tips WHERE transfer_id=t.id)
        OR EXISTS(SELECT 1 FROM share_quota_packs WHERE transfer_id=t.id)) AS bought,
      (SELECT COALESCE(SUM(r.amount_minor),0) FROM balance_transfers r WHERE r.return_of=t.id) AS returned_minor,
      (SELECT COUNT(*) FROM balance_transfers r WHERE r.return_of=t.id) AS returned_count,
      (SELECT active FROM users WHERE id=?2) AS own_active,
      u.active AS sender_active,u.external_id AS sender_external_id,u.username AS sender_username
    FROM balance_transfers t JOIN users u ON u.id=t.from_user_id
    WHERE t.id=?1 AND (t.from_user_id=?2 OR (t.to_user_id=?2 AND t.destination='balance'))`,
  )
    .bind(originalId, userId)
    .first<OriginalRow>();
  if (!original) balanceError(404, "TRANSFER_NOT_FOUND", "没有找到这笔转账");
  if (original.own_active !== 1)
    balanceError(403, "ACCOUNT_INACTIVE", "这个账号已经停用。");
  if (
    original.to_user_id !== userId ||
    original.destination !== "balance" ||
    original.return_of !== null ||
    original.bought === 1
  )
    balanceError(
      409,
      "TRANSFER_NOT_RETURNABLE",
      "只有别人转到你的🐟额里的转账才能退回，打赏、额度包和退回来的转账不能退。",
    );
  if (original.sender_active !== 1)
    balanceError(409, "RECIPIENT_INACTIVE", "对方的账号已经停用，不能退回。");
  const left = leftToReturn(original.amount_minor, {
    totalMinor: original.returned_minor,
    count: original.returned_count,
  });
  if (left === 0)
    balanceError(
      409,
      "NOTHING_TO_RETURN",
      original.returned_minor < original.amount_minor
        ? `一笔转账最多分 ${BALANCE_LIMITS.returnsPerTransfer} 次退回，这笔不能再退了。`
        : "这笔转账已经全部退回。",
    );
  if (amountMinor > left)
    balanceError(
      409,
      "RETURN_OVER_LEFT",
      `最多还能退 ${formatFullAmount(left)} 🐟。`,
    );
  if ((await readAccount(env, userId)).availableMinor < amountMinor)
    balanceError(409, "BALANCE_INSUFFICIENT", "可用不足");
  return original;
}

/**
 * Makes a 退回, or answers the one this request already made. One batch, so
 * a refusal of any kind leaves no 转账 and no entry.
 */
export async function returnTransfer(
  env: ApiBindings,
  userId: string,
  originalId: string,
  input: {
    requestId: string;
    amountMinor: number;
    remark?: string | undefined;
  },
): Promise<TransferRow> {
  const origin: TransferOrigin = { kind: "page", requestId: input.requestId };
  const digest = await sha256Hex(
    `balance-return:${JSON.stringify({
      returnOf: originalId,
      amountMinor: input.amountMinor,
      remark: input.remark ?? null,
    })}`,
  );
  const made = async () => {
    const previous = await findPrevious(env, userId, origin);
    if (previous && previous.request_digest !== digest) reused(origin);
    return previous;
  };
  const previous = await made();
  if (previous) return previous;
  const original = await checkReturn(
    env,
    userId,
    originalId,
    input.amountMinor,
  );
  const id = crypto.randomUUID();
  const now = Date.now();
  try {
    await env.DB.batch([
      // What can have changed and the trigger does not hold: the switch, the
      // account, in how many parts it came back. (A 打赏 or 额度包 is written
      // together with its 转账: it never becomes one later.)
      env.DB.prepare(
        `SELECT json(CASE WHEN EXISTS(SELECT 1 FROM balance_settings WHERE id='global' AND transfer_enabled=1)
          AND EXISTS(SELECT 1 FROM users WHERE id=?1 AND active=1)
          AND (SELECT COUNT(*) FROM balance_transfers WHERE return_of=?2) < ?3
        THEN '{}' ELSE '' END) AS return_guard`,
      ).bind(userId, original.id, BALANCE_LIMITS.returnsPerTransfer),
      env.DB.prepare(
        `INSERT INTO balance_transfers (id,from_user_id,to_user_id,destination,amount_minor,request_id,
          request_digest,remark,recipient_external_id,recipient_username,created_at,return_of)
        VALUES (?,?,?,'balance',?,?,?,?,?,?,?,?)`,
      ).bind(
        id,
        userId,
        original.from_user_id,
        input.amountMinor,
        input.requestId,
        digest,
        input.remark ?? null,
        original.sender_external_id,
        original.sender_username,
        now,
        original.id,
      ),
      ...transferEntries(env, {
        id,
        fromUserId: userId,
        toUserId: original.from_user_id,
        amountMinor: input.amountMinor,
        createdAt: now,
      }),
    ]);
  } catch (error) {
    // The same request, sent twice at once: the one that got in.
    const winner = await made();
    if (winner) {
      await noticeTransfer(env, {
        id: winner.id,
        senderId: userId,
        recipientId: original.from_user_id,
        amountMinor: input.amountMinor,
        remark: input.remark ?? null,
        returnOf: {
          amountMinor: original.amount_minor,
          at: original.created_at,
        },
      });
      return winner;
    }
    if (String(error).includes("BALANCE_INSUFFICIENT"))
      balanceError(409, "BALANCE_INSUFFICIENT", "可用不足");
    // Something changed between the check and the write: say what.
    await checkReturn(env, userId, originalId, input.amountMinor);
    throw error;
  }
  console.info(
    JSON.stringify({
      event: "balance_transfer_returned",
      transferId: id,
      returnOf: original.id,
    }),
  );
  const row = await env.DB.prepare("SELECT * FROM balance_transfers WHERE id=?")
    .bind(id)
    .first<TransferRow>();
  if (!row) throw new Error("Return missing after creation");
  await noticeTransfer(env, {
    id,
    senderId: userId,
    recipientId: original.from_user_id,
    amountMinor: input.amountMinor,
    remark: input.remark ?? null,
    returnOf: { amountMinor: original.amount_minor, at: original.created_at },
  });
  return row;
}
