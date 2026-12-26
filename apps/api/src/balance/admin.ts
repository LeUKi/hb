// 网站管理 · 🐟额 (docs/balance-design.md §7; redesign/07 §10): what is held
// and for whom, what waits for the 站长, and one person's 🐟额. Its lists are
// in admin-records.ts, the 30 days in admin-flow.ts, 对账 in admin-ledger.ts.
import type { AdminBalanceOverview } from "@hb/contracts";
import type { ApiBindings } from "../env";
import { refusedLatelySql } from "../payments/current";
import { credentialVerificationView } from "../payments/verification";
import { topupNeedsLook, withdrawalNeedsLook } from "./admin-attention";
import { listAdminTopups, listAdminWithdrawals } from "./admin-records";
import { listApiKeys } from "./api-keys";
import { adminMemberOf, plusEndOf } from "./invites";
import { listRecords, ownerHolding, readAccount } from "./ledger";
import { readPlatformAppRow } from "./platform-app";
import { TOPUP_PAYABLE_MS } from "./topups";
import { transferAccess } from "./transfers";

/** Credit keeps a payment this long before its LDC can be sent (§2). */
const SETTLING_MS = 14 * 86_400_000;

/**
 * For 网站管理 · 概览's 要处理的: the 转入 and 转出 to look at, and the
 * rewards Credit refused to pay over for 转入🐟额 lately.
 */
export async function balanceAttentionCounts(env: ApiBindings) {
  const row = await env.DB.prepare(`SELECT
    (SELECT COUNT(*) FROM balance_topups t WHERE ${topupNeedsLook}) AS topups,
    (SELECT COUNT(*) FROM balance_withdrawals w WHERE ${withdrawalNeedsLook()}) AS withdrawals,
    (SELECT COUNT(*) FROM claim_conversions v WHERE ${refusedLatelySql()}) AS conversions`).first<{
    topups: number;
    withdrawals: number;
    conversions: number;
  }>();
  return {
    topups: Number(row?.topups ?? 0),
    withdrawals: Number(row?.withdrawals ?? 0),
    conversions: Number(row?.conversions ?? 0),
  };
}

/**
 * What everyone has. It adds up every account, so it is read with the page,
 * on 刷新 and after something changed, not every 30 s: that is
 * balanceWaiting's, which only counts what is open.
 */
export async function adminBalanceOverview(
  env: ApiBindings,
): Promise<AdminBalanceOverview> {
  const now = Date.now();
  const [[held, recent], waiting, owner, platform] = await Promise.all([
    env.DB.batch<Record<string, number | null>>([
      env.DB.prepare(`SELECT
      COALESCE(SUM(CASE WHEN available_minor>0 THEN available_minor ELSE 0 END),0) AS availableMinor,
      COALESCE(SUM(locked_minor),0) AS lockedMinor,
      COALESCE(SUM(CASE WHEN available_minor<0 THEN 1 ELSE 0 END),0) AS negativeCount,
      COALESCE(SUM(CASE WHEN available_minor<0 THEN available_minor ELSE 0 END),0) AS negativeMinor
      FROM balance_accounts`),
      // By 到账; the index is by when it was made, a month more for it.
      env.DB.prepare(
        `SELECT COALESCE(SUM(credit_minor),0) AS creditMinor FROM balance_topups
        WHERE status='credited' AND created_at>=? AND credited_at>=?`,
      ).bind(now - 3 * SETTLING_MS, now - SETTLING_MS),
    ]),
    balanceWaiting(env),
    ownerHolding(env),
    readPlatformAppRow(env),
  ]);
  const verification = platform
    ? await credentialVerificationView(
        env,
        platform.id,
        platform.credential_version,
      )
    : null;
  const totals = held?.results[0] ?? {};
  const availableMinor = Number(totals.availableMinor ?? 0);
  const lockedMinor = Number(totals.lockedMinor ?? 0);
  return {
    heldMinor: availableMinor + lockedMinor,
    availableMinor,
    // What is locked is either being sent out or in a 🐟额红包 (§4).
    hongbaoMinor: Math.max(0, lockedMinor - waiting.sending.minor),
    sending: waiting.sending,
    ownerMinor: owner
      ? Math.max(0, owner.availableMinor) + owner.lockedMinor
      : null,
    negative: {
      count: Number(totals.negativeCount ?? 0),
      minor: Number(totals.negativeMinor ?? 0),
    },
    paying: waiting.paying,
    recentTopupMinor: Number(recent?.results[0]?.creditMinor ?? 0),
    attention: waiting.attention,
    platformApp: verification ? { status: verification.status } : null,
  };
}

/**
 * What moves by itself while the page is open, read every 30 s: only rows
 * still open, and the 转入 with a mark by an index that holds no others
 * (balanceAttentionCounts).
 */
export async function balanceWaiting(
  env: ApiBindings,
): Promise<Pick<AdminBalanceOverview, "attention" | "sending" | "paying">> {
  const now = Date.now();
  const [attention, [sending, paying]] = await Promise.all([
    balanceAttentionCounts(env),
    env.DB.batch<{ count: number; minor: number }>([
      env.DB.prepare(
        "SELECT COUNT(*) AS count,COALESCE(SUM(debit_minor),0) AS minor FROM balance_withdrawals WHERE status='sending'",
      ),
      // As its owner's page has it: 10 minutes from the first order, which
      // is at most 10 minutes after the 转入 was made. One left unpaid is
      // over by then, and is not waited for.
      env.DB.prepare(
        `SELECT COUNT(*) AS count,COALESCE(SUM(credit_minor),0) AS minor FROM balance_topups
        WHERE status='pending' AND created_at>? AND COALESCE(submitted_at,created_at)>?`,
      ).bind(now - 2 * TOPUP_PAYABLE_MS, now - TOPUP_PAYABLE_MS),
    ]),
  ]);
  const moves = (row: { count: number; minor: number } | undefined) => ({
    count: Number(row?.count ?? 0),
    minor: Number(row?.minor ?? 0),
  });
  return {
    attention: {
      topups: attention.topups,
      withdrawals: attention.withdrawals,
    },
    sending: moves(sending?.results[0]),
    paying: moves(paying?.results[0]),
  };
}

/**
 * 要处理: the 转入 and 转出 that need a look, newest first, 20 at a time
 * (one cursor over both).
 */
export async function listAdminAttention(env: ApiBindings, cursor?: string) {
  const [topups, withdrawals] = await Promise.all([
    listAdminTopups(env, { anomaly: "attention" }, cursor),
    listAdminWithdrawals(env, { anomaly: "attention" }, cursor),
  ]);
  const items = [
    ...topups.items.map((item) => ({
      type: "topup" as const,
      createdAt: item.topup.createdAt,
      id: item.topup.id,
      ...item,
    })),
    ...withdrawals.items.map((item) => ({
      type: "withdrawal" as const,
      createdAt: item.withdrawal.createdAt,
      id: item.withdrawal.id,
      ...item,
    })),
  ].sort((left, right) =>
    right.createdAt !== left.createdAt
      ? right.createdAt - left.createdAt
      : right.id > left.id
        ? 1
        : -1,
  );
  const page = items.slice(0, 20);
  const last = page.at(-1);
  const more =
    items.length > 20 ||
    topups.nextCursor !== null ||
    withdrawals.nextCursor !== null;
  return {
    items: page,
    nextCursor:
      more && last
        ? btoa(JSON.stringify({ time: last.createdAt, id: last.id }))
        : null,
    ...(topups.total === undefined || withdrawals.total === undefined
      ? {}
      : { total: topups.total + withdrawals.total }),
  };
}

export async function adminUserBalance(
  env: ApiBindings,
  userId: string,
  cursor?: string,
) {
  const [account, records, member, plusEnd, access, apiKeys, invited] =
    await Promise.all([
      readAccount(env, userId),
      listRecords(env, userId, "all", cursor, { locked: true }),
      adminMemberOf(env, userId),
      plusEndOf(env, userId),
      transferAccess(env, userId),
      listApiKeys(env, userId),
      // 邀请开通: the people this one invited who accepted.
      env.DB.prepare(
        "SELECT COUNT(*) AS count FROM balance_members WHERE invited_by_user_id=?",
      )
        .bind(userId)
        .first<{ count: number }>(),
    ]);
  return {
    account,
    member,
    /** When and why 🐟额 PLUS was last cancelled: read when not a member. */
    plusEnd,
    /** The platform app's author has it anyway: nothing to cancel. */
    plusOwner: access.owner,
    apiKeys,
    invitedCount: invited?.count ?? 0,
    ...records,
  };
}
