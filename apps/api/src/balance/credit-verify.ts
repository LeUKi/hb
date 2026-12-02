// 验证 LINUX DO Credit 账户 (docs/ldc-verify-design.md): someone never paid
// here may have 0.01 LDC sent to their own Credit account, to know before a
// 红包 that it can be paid. It is a 转出 from the 站长's 🐟额 (whose 🐟 the
// platform app pays with), to the person's account instead of the 站长's:
// the same payment queue, checks and endings as any 转出 (no new kind of
// payment), its own remark in Credit, and its 🐟 back to the 站长 when
// Credit finds no account. Each try is a row in credit_verifications; its
// result is its 转出's.

import {
  CREDIT_VERIFY,
  type CreditVerifyBlock,
  type CreditVerifyResult,
  type CreditVerifyStats,
  type CreditVerifyView,
  quoteWithdraw,
  type StartCreditVerifyInput,
} from "@hb/contracts";
import type { ContentfulStatusCode } from "hono/utils/http-status";
import { ActivityError } from "../activities/errors";
import type { ApiBindings } from "../env";
import { reachesCredit } from "../runtime/controls";
import { nextBeijingMidnight, startOfBeijingDay } from "../runtime/day";
import { sha256Hex } from "../security/crypto";
import { readAccount } from "./ledger";
import { readPlatformAppRow } from "./platform-app";
import { readBalanceSettings } from "./settings";
import {
  newWithdrawalPlan,
  type WithdrawalRow,
  withdrawalDetail,
  withdrawalStatements,
} from "./withdrawals";

const RETRY_MS = CREDIT_VERIFY.retryMinutes * 60_000;

/**
 * A try that counts against the person: all but one the site could not
 * pay (its 转出 ended for a reason not theirs). One still under way counts.
 */
const COUNTED = `NOT (w.status='failed' AND COALESCE(w.failure_reason,'')!='recipient')`;

type TryRow = {
  id: string;
  created_at: number;
  withdrawal_id: string;
  status: WithdrawalRow["status"];
  failure_reason: WithdrawalRow["failure_reason"];
  sent_at: number | null;
  failed_at: number | null;
};

function resultOf(row: TryRow): CreditVerifyResult {
  if (row.status === "sent") return "passed";
  if (row.status === "failed")
    return row.failure_reason === "recipient" ? "no_account" : "unavailable";
  return "sending";
}

/** Whether Credit has paid this person anything here (real payments). */
async function paidHere(env: ApiBindings, externalId: string) {
  const row = await env.DB.prepare(
    `SELECT 1 AS paid FROM payment_tasks
     WHERE recipient_id=? AND status='confirmed' AND mode='real' LIMIT 1`,
  )
    .bind(externalId)
    .first<{ paid: number }>();
  return Boolean(row);
}

/** Open, and able to pay 0.01 that arrives as 0.01 or more than 0. */
async function opening(env: ApiBindings) {
  const [settings, platform] = await Promise.all([
    readBalanceSettings(env),
    readPlatformAppRow(env),
  ]);
  const quote = quoteWithdraw(settings.withdrawFeePercent, {
    debitMinor: CREDIT_VERIFY.amountMinor,
  });
  const open =
    settings.creditVerifyEnabled &&
    settings.withdrawEnabled &&
    reachesCredit(env) &&
    platform !== null &&
    quote.creditMinor > 0;
  return { open, settings, platform, quote };
}

async function person(env: ApiBindings, userId: string) {
  const row = await env.DB.prepare(
    "SELECT external_id,username FROM users WHERE id=? AND provider='linux_do'",
  )
    .bind(userId)
    .first<{ external_id: string; username: string }>();
  if (!row?.username)
    throw new ActivityError(
      409,
      "CREDIT_VERIFY_NO_PROFILE",
      "读不到你的社区账号。",
    );
  return row;
}

/** This person's tries, newest first (a few a day at most). */
function tries(env: ApiBindings, userId: string) {
  return env.DB.prepare(
    `SELECT v.id,v.created_at,v.withdrawal_id,w.status,w.failure_reason,w.sent_at,w.failed_at
     FROM credit_verifications v JOIN balance_withdrawals w ON w.id=v.withdrawal_id
     WHERE v.user_id=? ORDER BY v.created_at DESC,v.id DESC LIMIT 20`,
  )
    .bind(userId)
    .all<TryRow>()
    .then((result) => result.results);
}

/** Where someone stands: may they start one, and how did the last go. */
export async function creditVerifyView(
  env: ApiBindings,
  userId: string,
  now = Date.now(),
): Promise<CreditVerifyView> {
  const [who, rows, { open, platform }] = await Promise.all([
    person(env, userId),
    tries(env, userId),
    opening(env),
  ]);
  const latestRow = rows[0];
  let latest: CreditVerifyView["latest"] = null;
  if (latestRow) {
    const result = resultOf(latestRow);
    let wait: NonNullable<CreditVerifyView["latest"]>["wait"] = null;
    if (result === "sending") {
      const row = await env.DB.prepare(
        "SELECT * FROM balance_withdrawals WHERE id=?",
      )
        .bind(latestRow.withdrawal_id)
        .first<WithdrawalRow>();
      wait = row ? (await withdrawalDetail(env, row)).wait : "queued";
    }
    latest = {
      id: latestRow.id,
      result,
      wait,
      createdAt: latestRow.created_at,
      endedAt: latestRow.sent_at ?? latestRow.failed_at,
    };
  }
  const passed = rows.find((row) => row.status === "sent");
  const view = (
    block: CreditVerifyBlock | null,
    retryAt: number | null = null,
  ): CreditVerifyView => ({
    block,
    retryAt,
    verifiedAt: passed?.sent_at ?? null,
    latest,
  });
  if (platform?.author_id === userId) return view("owner");
  if (passed) return view("verified");
  if (await paidHere(env, who.external_id)) return view("paid");
  if (latest?.result === "sending") return view("sending");
  if (!open) return view("off");
  const counted = rows.filter(
    (row) => !(row.status === "failed" && row.failure_reason !== "recipient"),
  );
  const today = counted.filter(
    (row) => row.created_at >= startOfBeijingDay(now),
  );
  if (today.length >= CREDIT_VERIFY.triesPerDay)
    return view("daily", nextBeijingMidnight(now));
  const last = counted[0];
  if (last && last.created_at + RETRY_MS > now)
    return view("wait", last.created_at + RETRY_MS);
  return view(null);
}

const BLOCKED: Record<CreditVerifyBlock, [ContentfulStatusCode, string]> = {
  off: [409, "验证 LINUX DO Credit 账户现在没有开放。"],
  owner: [403, "站长不能验证：Credit 不能付款给自己。"],
  paid: [409, "你在本站收到过 LDC，你的 Credit 账户没问题，不用验证。"],
  verified: [409, "你的 Credit 账户已经验证过了。"],
  sending: [409, "上一次验证还没有结果，请稍等。"],
  daily: [429, `每天最多验证 ${CREDIT_VERIFY.triesPerDay} 次，明天再来。`],
  wait: [
    429,
    `两次验证之间要隔 ${CREDIT_VERIFY.retryMinutes} 分钟，请稍后再试。`,
  ],
};

function refuse(block: CreditVerifyBlock): never {
  const [status, message] = BLOCKED[block];
  throw new ActivityError(
    status,
    `CREDIT_VERIFY_${block.toUpperCase()}`,
    message,
  );
}

function unavailable(): never {
  throw new ActivityError(
    503,
    "CREDIT_VERIFY_UNAVAILABLE",
    "红包站这边暂时付不出，请稍后再试。",
  );
}

/**
 * Starts a try: a 0.01 转出 from the 站长's 🐟额 to the person's own Credit
 * account, and its row, in one batch, under a guard that rechecks as it
 * writes what the view said (open, never paid, none under way, the day's
 * 3 and the 10 minutes). Returns the payment to wake. The same request
 * twice is the one try.
 */
export async function startCreditVerify(
  env: ApiBindings,
  userId: string,
  input: StartCreditVerifyInput,
): Promise<{ view: CreditVerifyView; taskId: string | null }> {
  const byRequest = () =>
    env.DB.prepare(
      "SELECT id FROM credit_verifications WHERE user_id=? AND request_id=?",
    )
      .bind(userId, input.requestId)
      .first<{ id: string }>();
  if (await byRequest())
    return { view: await creditVerifyView(env, userId), taskId: null };
  const before = await creditVerifyView(env, userId);
  if (before.block) refuse(before.block);
  const { settings, platform, quote } = await opening(env);
  if (!platform) return refuse("off");
  const recipient = await person(env, userId);
  const id = crypto.randomUUID();
  const now = Date.now();
  const plan = newWithdrawalPlan({
    // The 站长's 🐟额 pays, to the person's account.
    userId: platform.author_id,
    recipient,
    platform,
    quote,
    settings,
    requestId: `${CREDIT_VERIFY.requestPrefix}${id}`,
    digest: await sha256Hex(`credit-verify:${userId}:${input.requestId}`),
    minimumMinor: CREDIT_VERIFY.amountMinor,
  });
  const { head, tail } = await withdrawalStatements(env, plan);
  const guard = env.DB.prepare(
    `SELECT json(CASE WHEN EXISTS(SELECT 1 FROM balance_settings WHERE id='global' AND credit_verify_enabled=1)
      AND NOT EXISTS(SELECT 1 FROM payment_tasks WHERE recipient_id=?1 AND status='confirmed' AND mode='real')
      AND NOT EXISTS(SELECT 1 FROM credit_verifications v JOIN balance_withdrawals w ON w.id=v.withdrawal_id
        WHERE v.user_id=?2 AND (w.status IN ('sending','sent') OR (${COUNTED} AND v.created_at>?3)))
      AND (SELECT COUNT(*) FROM credit_verifications v JOIN balance_withdrawals w ON w.id=v.withdrawal_id
        WHERE v.user_id=?2 AND ${COUNTED} AND v.created_at>=?4) < ?5
    THEN '{}' ELSE '' END) AS credit_verify_guard`,
  ).bind(
    recipient.external_id,
    userId,
    now - RETRY_MS,
    startOfBeijingDay(now),
    CREDIT_VERIFY.triesPerDay,
  );
  const insert = env.DB.prepare(
    `INSERT INTO credit_verifications (id,user_id,withdrawal_id,request_id,created_at)
     VALUES (?,?,?,?,?)`,
  ).bind(id, userId, plan.id, input.requestId, now);
  try {
    await env.DB.batch([guard, ...head, insert, ...tail]);
  } catch (error) {
    // The same request, sent twice at once: the one that got in.
    if (await byRequest())
      return { view: await creditVerifyView(env, userId), taskId: null };
    // The 站长's 🐟额 cannot cover it, or 转出 closed meanwhile.
    if (String(error).includes("BALANCE_INSUFFICIENT")) unavailable();
    const after = await creditVerifyView(env, userId);
    if (after.block) refuse(after.block);
    if ((await readAccount(env, platform.author_id)).availableMinor < 1)
      unavailable();
    throw error;
  }
  console.info(
    JSON.stringify({
      event: "credit_verify_started",
      verificationId: id,
      withdrawalId: plan.id,
    }),
  );
  return { view: await creditVerifyView(env, userId), taskId: plan.taskId };
}

/** 网站管理's numbers, and the 站长's 🐟额 left to pay them with. */
export async function creditVerifyStats(
  env: ApiBindings,
  now = Date.now(),
): Promise<CreditVerifyStats> {
  const [counts, settings, platform] = await Promise.all([
    env.DB.prepare(
      `SELECT
        COALESCE(SUM(w.status='sent'),0) AS passed,
        COALESCE(SUM(w.status='sent' AND w.sent_at>=?1),0) AS passed_today,
        COALESCE(SUM(w.status='failed' AND w.failure_reason='recipient'),0) AS no_account,
        COALESCE(SUM(w.status='sending'),0) AS sending,
        COALESCE(SUM(CASE WHEN w.status='sent' THEN w.debit_minor ELSE 0 END),0) AS spent
      FROM credit_verifications v JOIN balance_withdrawals w ON w.id=v.withdrawal_id`,
    )
      .bind(startOfBeijingDay(now))
      .first<{
        passed: number;
        passed_today: number;
        no_account: number;
        sending: number;
        spent: number;
      }>(),
    readBalanceSettings(env),
    readPlatformAppRow(env),
  ]);
  return {
    enabled: settings.creditVerifyEnabled,
    passedToday: counts?.passed_today ?? 0,
    passed: counts?.passed ?? 0,
    noAccount: counts?.no_account ?? 0,
    sending: counts?.sending ?? 0,
    spentMinor: counts?.spent ?? 0,
    ownerAvailableMinor: platform
      ? (await readAccount(env, platform.author_id)).availableMinor
      : 0,
  };
}
