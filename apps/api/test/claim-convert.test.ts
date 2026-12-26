import { env } from "cloudflare:test";
import {
  emptyActivityInput,
  PAYMENT_RESEND_WINDOW_MS,
  PAYOUT_FUNDS_WAIT_MS,
} from "@hb/contracts";
import { eq } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { getClaimDetail } from "../src/activities/claim-queries";
import { ActivityError } from "../src/activities/errors";
import { passwordAssociatedData } from "../src/activities/storage";
import { app } from "../src/app";
import { balanceAttentionCounts } from "../src/balance/admin";
import { ledgerCheck } from "../src/balance/admin-ledger";
import { createDb } from "../src/db/client";
import {
  activities,
  activityPasswords,
  claims,
  merchantCredentials,
  merchants,
  paymentTasks,
  rewardInventory,
  sessions,
  users,
} from "../src/db/schema";
import type { ApiBindings } from "../src/env";
import type {
  AdapterResult,
  PaymentAdapter,
  PaymentTaskRow,
} from "../src/payments/adapter";
import {
  claimConvertStats,
  convertClaimPayment,
  settleEndedConversions,
} from "../src/payments/convert";
import { sweepFundsWaits } from "../src/payments/funds-stop";
import { claimPaymentParameterDigest } from "../src/payments/policy";
import { sweepQuotaFailures } from "../src/payments/quota";
import { endLapsedResends, resendClaimPayment } from "../src/payments/resend";
import { runMerchantCycle } from "../src/payments/scheduler";
import { encryptString, sha256Hex } from "../src/security/crypto";
import { resetMerchantHistory } from "./reset-merchant-history";

// 发放失败转入🐟额 (docs/claim-convert-design.md §6): a claim's payment Credit
// found no account for goes to the 站长's account instead, and its claimant's
// 🐟额 is credited once Credit confirms it. Real mode, the upstream injected.

const bindings = {
  ...env,
  APP_ENV: "production",
  LDC_NETWORK_MODE: "live",
} as ApiBindings;
const run = (sql: string, ...values: unknown[]) =>
  env.DB.prepare(sql)
    .bind(...values)
    .run();

let now: number;
let owner: Person;
const realFetch = globalThis.fetch;

/** Every row of earlier tests, past the guards that keep them for good. */
async function clear() {
  const guards = await env.DB.prepare(
    `SELECT name,sql FROM sqlite_master WHERE type='trigger'
      AND tbl_name IN ('claim_conversions','balance_entries') AND sql LIKE '%BEFORE DELETE%'`,
  ).all<{ name: string; sql: string }>();
  await env.DB.batch(
    [
      ...guards.results.map(({ name }) => `DROP TRIGGER "${name}"`),
      "DELETE FROM notifications",
      "DELETE FROM payment_outbox",
      "DELETE FROM payment_attempts",
      "DELETE FROM balance_entries",
      "DELETE FROM balance_accounts",
      "DELETE FROM payment_tasks WHERE conversion_id IS NOT NULL",
      "DELETE FROM claim_conversions",
      "DELETE FROM payment_tasks",
      "DELETE FROM claims",
      "DELETE FROM activity_passwords",
      "DELETE FROM reward_inventory",
      "DELETE FROM activities",
      "DELETE FROM merchant_credentials",
      "DELETE FROM merchants",
      "DELETE FROM sessions",
      "DELETE FROM users",
      ...guards.results.map(({ sql }) => sql),
    ].map((sql) => env.DB.prepare(sql)),
  );
}

beforeEach(async () => {
  vi.restoreAllMocks();
  await resetMerchantHistory(env.DB);
  await clear();
  now = Date.now();
  vi.spyOn(Date, "now").mockImplementation(() => now);
  vi.spyOn(console, "info").mockImplementation(() => {});
  // The upstream is faked below: nothing may reach the 社区's hosts.
  vi.spyOn(globalThis, "fetch").mockImplementation((input, init) => {
    const url = input instanceof Request ? input.url : String(input);
    if (/linux\.do/u.test(url)) throw new Error(`No upstream in tests: ${url}`);
    return realFetch(input, init);
  });
  await run(
    "UPDATE platform_controls SET version=version+1,allow_real_send=1,updated_at=? WHERE id='global'",
    now,
  );
  await settings({ enabled: 1, fee: 15 });
  owner = await person();
  await platformApp(owner);
});
afterEach(() => vi.restoreAllMocks());

const settings = ({ enabled = 1, fee = 15 }) =>
  run(
    "UPDATE balance_settings SET claim_convert_enabled=?,claim_convert_fee_percent=?,version=version+1 WHERE id='global'",
    enabled,
    fee,
  );

type Person = { id: string; externalId: string; username: string };
let nextExternalId = 920_000;
async function person(): Promise<Person> {
  const externalId = String(nextExternalId++);
  const who = {
    id: crypto.randomUUID(),
    externalId,
    username: `convert_${externalId}`,
  };
  await createDb(env.DB)
    .insert(users)
    .values({
      ...who,
      displayName: "本地隔离用户",
      createdAt: new Date(now),
      updatedAt: new Date(now),
    });
  return who;
}
async function merchantOf(author: Person, kind: "author" | "platform") {
  const merchant = {
    id: crypto.randomUUID(),
    clientId: `convert_${crypto.randomUUID()}`,
  };
  await createDb(env.DB)
    .insert(merchants)
    .values({
      ...merchant,
      authorId: author.id,
      mode: "real",
      kind,
      label: "转入测试",
      requestId: crypto.randomUUID(),
      requestDigest: "test",
      createdAt: now,
      updatedAt: now,
    });
  await createDb(env.DB)
    .insert(merchantCredentials)
    .values({
      id: crypto.randomUUID(),
      merchantId: merchant.id,
      version: 1,
      ciphertext: await encryptString(
        "isolated-test-secret",
        env,
        `merchant:${merchant.id}:credential:1`,
      ),
      verificationStatus: "passed",
      verificationCheckedAt: now - 1,
      createdAt: now - 1,
    });
  return merchant;
}
const platformApp = (author: Person) => merchantOf(author, "platform");

/** An open 商户直发 红包, and the merchant that pays for it. */
async function hongbao(
  { author, convert = true, count = 30 } = {} as {
    author?: Person;
    convert?: boolean;
    count?: number;
  },
) {
  const sender = author ?? (await person());
  const merchant = await merchantOf(sender, "author");
  const activityId = crypto.randomUUID();
  const passwordId = crypto.randomUUID();
  const db = createDb(env.DB);
  await db.insert(activities).values({
    id: activityId,
    authorId: sender.id,
    creationRequestId: crypto.randomUUID(),
    creationDigest: "test",
    title: "转入测试红包",
    merchantId: merchant.id,
    paymentMode: "real",
    rewardType: "ldc",
    funding: "merchant",
    convertToBalance: convert,
    forceDedicated: false,
    allocation: "sequential",
    config: JSON.stringify({
      ...emptyActivityInput(),
      rewardType: "ldc",
      merchantId: merchant.id,
      money: { mode: "fixed", totalAmount: "564.00", count },
    }),
    totalCount: count,
    claimedCount: 0,
    createdAt: now - 100,
    updatedAt: now - 1,
    openedAt: now - 50,
    deadline: now + 30 * 86_400_000,
  });
  await db.insert(activityPasswords).values({
    id: passwordId,
    activityId,
    digest: activityId,
    ciphertext: await encryptString(
      "测试口令一二",
      env,
      passwordAssociatedData(activityId, passwordId),
    ),
    position: 0,
    createdAt: now,
  });
  return { sender, merchant, activityId, passwordId, claimed: 0 };
}
type Hongbao = Awaited<ReturnType<typeof hongbao>>;

/** One claimed, its payment waiting to go. */
async function claim(from: Hongbao, amountMinor = 1880) {
  const claimant = await person();
  const claimId = crypto.randomUUID();
  const inventoryId = crypto.randomUUID();
  const db = createDb(env.DB);
  await db.insert(rewardInventory).values({
    id: inventoryId,
    activityId: from.activityId,
    position: from.claimed++,
    kind: "ldc",
    amountMinor,
    createdAt: now,
  });
  await db.insert(claims).values({
    id: claimId,
    activityId: from.activityId,
    userId: claimant.id,
    inventoryId,
    passwordId: from.passwordId,
    claimedAt: now,
  });
  await run(
    "UPDATE activities SET claimed_count=? WHERE id=?",
    from.claimed,
    from.activityId,
  );
  const frozen = {
    id: crypto.randomUUID(),
    source: "claim" as const,
    claimId,
    acceptanceId: null,
    merchantId: from.merchant.id,
    clientId: from.merchant.clientId,
    businessNo: `hb.lafi.sh_${claimId.replaceAll("-", "")}`,
    recipientId: claimant.externalId,
    recipientUsername: claimant.username,
    amountMinor,
    mode: "real" as const,
    recoveryPolicy: "claim_same_order_v1" as const,
  };
  await db.insert(paymentTasks).values({
    ...frozen,
    parameterDigest: await claimPaymentParameterDigest(frozen),
    status: "pending",
    nextRunAt: 0,
    createdAt: now - 10,
    updatedAt: now - 1,
  });
  return { ...from, claimant, claimId, taskId: frozen.id };
}
type Claimed = Awaited<ReturnType<typeof claim>>;

const refusal = (
  reason: "recipient" | "self_payment" | "validation" | "configuration",
): AdapterResult => ({
  kind: "rejected",
  reason,
  httpStatus: 400,
  noOrderEvidence: "protocol_rejection_v1",
});
const shortOf = (reason: "funds" | "quota" | "credentials"): AdapterResult => ({
  kind: "waiting",
  reason,
  httpStatus: reason === "credentials" ? 401 : 400,
  noOrderEvidence: "protocol_rejection_v1",
});

/** Credit: takes each payment, or answers `send`; what it took, it confirms. */
function credit(send?: AdapterResult) {
  const taken = new Set<string>();
  const adapter = {
    mode: "real" as const,
    send: vi.fn(async (task: PaymentTaskRow): Promise<AdapterResult> => {
      if (send) return send;
      taken.add(task.businessNo);
      return {
        kind: "sent",
        evidence: {
          source: "send",
          businessNo: task.businessNo,
          externalOrderId: `TRADE-${task.id}`,
        },
      };
    }),
    query: vi.fn(async (task: PaymentTaskRow): Promise<AdapterResult> => {
      if (!taken.has(task.businessNo)) return { kind: "not_found" };
      return {
        kind: "confirmed",
        evidence: {
          source: "query",
          businessNo: task.businessNo,
          clientId: task.clientId,
          amountMinor: task.amountMinor,
          externalOrderId: `TRADE-${task.id}`,
          status: 1,
        },
      };
    }),
  };
  return adapter satisfies PaymentAdapter;
}
const cycle = (from: { merchant: { id: string } }, adapter: PaymentAdapter) =>
  runMerchantCycle(bindings, from.merchant.id, {
    adapterFactory: () => adapter,
  });

async function payment(id: string) {
  const row = await createDb(env.DB)
    .select()
    .from(paymentTasks)
    .where(eq(paymentTasks.id, id))
    .get();
  if (!row) throw new Error("No payment");
  return row;
}
/** On to when a payment is next due. */
async function due(id: string) {
  const row = await payment(id);
  now =
    Math.max(
      now,
      row.nextRunAt,
      row.nextSendAt ?? 0,
      row.nextQueryAt ?? 0,
      row.queryRetryAfterAt ?? 0,
    ) + 1;
}
/** Cycles until a payment is confirmed. */
async function pay(f: Claimed, id: string, adapter = credit()) {
  for (let round = 0; round < 6; round++) {
    await cycle(f, adapter);
    if ((await payment(id)).status === "confirmed") return adapter;
    await due(id);
  }
  throw new Error(`Not confirmed: ${JSON.stringify(await payment(id))}`);
}

type Conversion = {
  id: string;
  task_id: string;
  via: string;
  triggered_by: string;
  status: string;
  failure_reason: string | null;
  amount_minor: number;
  fee_percent: number;
  fee_minor: number;
  credit_minor: number;
  settings_version: number;
  credited_at: number | null;
  failed_at: number | null;
  recipient_id: string;
  updated_at: number;
  payment: string | null;
};
const conversions = async (claimId: string) =>
  (
    await env.DB.prepare(
      "SELECT v.*,(SELECT p.id FROM payment_tasks p WHERE p.conversion_id=v.id) AS payment FROM claim_conversions v WHERE v.claim_id=?",
    )
      .bind(claimId)
      .all<Conversion>()
  ).results;
async function conversion(claimId: string) {
  const [row, ...more] = await conversions(claimId);
  if (!row || more.length) throw new Error("Not one conversion");
  return row;
}
async function secondPayment(claimId: string) {
  const { payment: id } = await conversion(claimId);
  if (!id) throw new Error("No payment to the 站长");
  return id;
}
const fish = async (userId: string) =>
  (
    await env.DB.prepare(
      "SELECT kind,available_delta_minor AS minor,lock_id AS lockId,claim_id AS claimId FROM balance_entries WHERE user_id=?",
    )
      .bind(userId)
      .all<{ kind: string; minor: number; lockId: string; claimId: string }>()
  ).results;
const available = (userId: string) =>
  env.DB.prepare(
    "SELECT available_minor AS minor FROM balance_accounts WHERE user_id=?",
  )
    .bind(userId)
    .first<number>("minor");
const mail = async (userId: string) =>
  (
    await env.DB.prepare(
      "SELECT kind,subject,body FROM notifications WHERE user_id=? ORDER BY created_at",
    )
      .bind(userId)
      .all<{ kind: string; subject: string; body: string }>()
  ).results;
const shown = async (f: Claimed) =>
  (await getClaimDetail(bindings, f.claimId, f.claimant.id)).payment;

async function refusedWith(promise: Promise<unknown>) {
  const error = await promise.then(
    () => null,
    (caught: unknown) => caught,
  );
  if (!(error instanceof ActivityError)) throw new Error("Expected a refusal");
  return { status: error.status, code: error.code, message: error.message };
}
const NOT_NEEDED = {
  status: 409,
  code: "PAYMENT_CONVERT_NOT_NEEDED",
  message: "这份奖励不需要转入🐟额。",
};
const CLOSED = {
  status: 409,
  code: "PAYMENT_CONVERT_CLOSED",
  message: "这份奖励现在不能转入🐟额。",
};
const CHANGED = {
  status: 409,
  code: "PAYMENT_CONVERT_CHANGED",
  message: "到账的🐟数量变了，请核对新的数量后再确认。",
};

/** Sent, and turned down for want of a Credit account. */
async function turnedDown(from?: Hongbao, amountMinor = 1880) {
  const f = await claim(from ?? (await hongbao()), amountMinor);
  await cycle(f, credit(refusal("recipient")));
  expect(await payment(f.taskId)).toMatchObject({
    status: "attention",
    sendBlockReason: "recipient",
  });
  return f;
}
const press = (f: Claimed, creditMinor = 1598) =>
  convertClaimPayment(bindings, f.claimant.id, f.claimId, creditMinor);
const lapse = () => {
  now += PAYMENT_RESEND_WINDOW_MS;
};
/** Something done by somebody else just before the next batch is written. */
function beforeNextBatch(meanwhile: () => Promise<unknown>) {
  const batch = env.DB.batch.bind(env.DB);
  const spy = vi.spyOn(env.DB, "batch");
  spy.mockImplementationOnce(async (statements) => {
    spy.mockRestore();
    await meanwhile();
    return batch(statements);
  });
}

describe("the claimant puts a refused reward into their 🐟额", () => {
  it("pays the 站长 instead, and credits the 🐟 once Credit confirms it, not before", async () => {
    const f = await turnedDown();
    now += 60_000;
    await press(f);

    const made = await conversion(f.claimId);
    expect(made).toMatchObject({
      task_id: f.taskId,
      via: "payment",
      triggered_by: "claimant",
      status: "sending",
      amount_minor: 1880,
      fee_percent: 15,
      fee_minor: 282,
      credit_minor: 1598,
      credited_at: null,
    });
    expect(await payment(f.taskId)).toMatchObject({
      status: "failed",
      reason: "converted",
      sendBlockReason: "recipient",
      nextAction: "none",
      supersededAt: now,
    });
    const second = await payment(await secondPayment(f.claimId));
    expect(second).toMatchObject({
      status: "pending",
      claimId: f.claimId,
      merchantId: f.merchant.id,
      businessNo: `hb.lafi.sh_cv_${f.claimId.replaceAll("-", "")}`,
      recipientId: owner.externalId,
      recipientUsername: owner.username,
      amountMinor: 1880,
      supersededAt: null,
    });
    expect(second.parameterDigest).toBe(
      await claimPaymentParameterDigest(second),
    );
    expect(await shown(f)).toMatchObject({
      status: "pending",
      conversion: { status: "sending", credit: "15.98", feePercent: 15 },
    });

    const adapter = credit();
    await cycle(f, adapter);
    expect(adapter.send).toHaveBeenCalledOnce();
    expect(adapter.send.mock.calls[0]?.[0]).toMatchObject({
      businessNo: second.businessNo,
      recipientId: owner.externalId,
      recipientUsername: owner.username,
      amountMinor: 1880,
    });
    expect((await payment(second.id)).status).not.toBe("confirmed");
    expect(await fish(f.claimant.id)).toEqual([]);
    expect((await conversion(f.claimId)).status).toBe("sending");

    await pay(f, second.id, adapter);
    expect(adapter.send).toHaveBeenCalledOnce();
    expect(await conversion(f.claimId)).toMatchObject({
      status: "done",
      credited_at: now,
    });
    expect(await fish(f.claimant.id)).toEqual([
      { kind: "hongbao", minor: 1598, lockId: made.id, claimId: f.claimId },
    ]);
    expect(await available(f.claimant.id)).toBe(1598);
    expect(await available(owner.id)).toBeNull();
    expect(await shown(f)).toMatchObject({
      status: "confirmed",
      conversion: {
        status: "done",
        credit: "15.98",
        creditedAt: new Date(now).toISOString(),
      },
    });
    expect((await ledgerCheck(bindings)).count).toBe(0);
    expect(await claimConvertStats(bindings)).toEqual({
      paid: { count: 1, amount: "18.80", credit: "15.98" },
      direct: { count: 0, credit: "0.00" },
      sending: 0,
    });
  });

  it("is made once, however often it is pressed, and by whichever of it and the job is first", async () => {
    const f = await turnedDown();
    await press(f);
    await press(f);
    await Promise.all([press(f), press(f)]);
    lapse();
    expect(await endLapsedResends(bindings)).toBe(0);
    expect(await conversion(f.claimId)).toMatchObject({
      triggered_by: "claimant",
    });
    expect(
      await refusedWith(resendClaimPayment(bindings, f.claimant.id, f.claimId)),
    ).toEqual({
      status: 409,
      code: "PAYMENT_RESEND_NOT_NEEDED",
      message: "这份奖励已改为转入🐟额，不能重新发送。",
    });

    const other = await turnedDown();
    lapse();
    expect(await endLapsedResends(bindings)).toBe(1);
    await press(other);
    expect(await conversion(other.claimId)).toMatchObject({
      triggered_by: "lapse",
    });
  });

  it("pressed twice at the same moment leaves one", async () => {
    const f = await turnedDown();
    await Promise.all([press(f), press(f), press(f)]);
    expect(await conversions(f.claimId)).toHaveLength(1);
    expect(
      await env.DB.prepare(
        "SELECT COUNT(*) AS count FROM payment_tasks WHERE claim_id=?",
      )
        .bind(f.claimId)
        .first<number>("count"),
    ).toBe(2);
  });

  it("is not for one being sent again, nor for anybody else's", async () => {
    const f = await turnedDown();
    expect(
      (
        await refusedWith(
          convertClaimPayment(bindings, f.sender.id, f.claimId, 1598),
        )
      ).status,
    ).toBe(404);
    await resendClaimPayment(bindings, f.claimant.id, f.claimId);
    expect(await refusedWith(press(f))).toEqual(NOT_NEEDED);
    expect(await conversions(f.claimId)).toEqual([]);
  });

  it("brings what the claimant was shown, or asks them again", async () => {
    const f = await turnedDown();
    expect(await refusedWith(press(f, 1600))).toEqual(CHANGED);
    expect(await conversions(f.claimId)).toEqual([]);

    // The rate changed between the reading and the writing.
    beforeNextBatch(() => settings({ fee: 20 }));
    expect(await refusedWith(press(f))).toEqual(CHANGED);
    expect(await conversions(f.claimId)).toEqual([]);
    expect((await payment(f.taskId)).status).toBe("attention");

    // Another setting did: nothing of this one's.
    beforeNextBatch(() =>
      run(
        "UPDATE balance_settings SET topup_fee_percent=3,version=version+1 WHERE id='global'",
      ),
    );
    await press(f, 1504);
    expect(await conversion(f.claimId)).toMatchObject({
      fee_percent: 20,
      credit_minor: 1504,
      settings_version: await env.DB.prepare(
        "SELECT version FROM balance_settings WHERE id='global'",
      ).first<number>("version"),
    });
  });

  it("is only for 找不到收款人", async () => {
    const f = await claim(await hongbao());
    await cycle(f, credit(refusal("self_payment")));
    expect(await refusedWith(press(f))).toEqual(NOT_NEEDED);
    const short = await claim(await hongbao());
    await cycle(short, credit(shortOf("funds")));
    expect(await refusedWith(press(short))).toEqual(NOT_NEEDED);
    const limited = await claim(await hongbao());
    await cycle(limited, credit(shortOf("quota")));
    expect(await refusedWith(press(limited))).toEqual(NOT_NEEDED);
    // Refused for good: it ends, at once, and not in their 🐟额 (§6.4).
    expect(await endLapsedResends(bindings)).toBe(1);
    expect((await payment(f.taskId)).status).toBe("failed");
    lapse();
    expect(await endLapsedResends(bindings)).toBe(0);
    for (const one of [f, short, limited])
      expect(await conversions(one.claimId)).toEqual([]);
  });
});

describe("a refused reward nobody chose for", () => {
  it("goes into the claimant's 🐟额 once the fifteen minutes are over", async () => {
    const f = await turnedDown();
    now += PAYMENT_RESEND_WINDOW_MS - 1;
    expect(await endLapsedResends(bindings)).toBe(0);
    now += 1;
    expect(await refusedWith(press(f))).toEqual(CLOSED);
    expect(await endLapsedResends(bindings)).toBe(1);
    expect(await conversion(f.claimId)).toMatchObject({
      triggered_by: "lapse",
      status: "sending",
    });
    expect(await endLapsedResends(bindings)).toBe(0);
  });

  it("goes at once when it was sent again and refused again", async () => {
    const f = await turnedDown();
    await resendClaimPayment(bindings, f.claimant.id, f.claimId);
    const again = credit(refusal("recipient"));
    await cycle(f, again);
    await due(f.taskId);
    await cycle(f, again);
    expect((await payment(f.taskId)).status).toBe("attention");
    expect(await endLapsedResends(bindings)).toBe(1);
    expect(await conversion(f.claimId)).toMatchObject({
      triggered_by: "refused",
    });
  });

  it("is not called lost by 重新发送 pressed before the job came", async () => {
    const pressed = (f: Claimed) =>
      refusedWith(resendClaimPayment(bindings, f.claimant.id, f.claimId));
    const closed = (message: string) => ({
      status: 409,
      code: "PAYMENT_RESEND_CLOSED",
      message,
    });
    const late = await turnedDown();
    const again = await turnedDown();
    await resendClaimPayment(bindings, again.claimant.id, again.claimId);
    await stops(again, again.taskId, credit(refusal("recipient")));
    expect(await pressed(again)).toEqual(
      closed("已重新发送过一次，系统将在几分钟内把这份奖励转入你的🐟额。"),
    );
    lapse();
    expect(await pressed(late)).toEqual(
      closed(
        "重新发送期限已过（被拒后 15 分钟内有效），系统将在几分钟内把这份奖励转入你的🐟额。",
      ),
    );
    // With the switch off it does end there.
    await settings({ enabled: 0 });
    expect(await pressed(late)).toEqual(
      closed("重新发送期限已过（被拒后 15 分钟内有效），本次发放已终止。"),
    );
  });

  it("ends 发放失败 as before where it cannot be put there", async () => {
    const off = await turnedDown(await hongbao({ convert: false }));
    const stopped = await turnedDown();
    await run("UPDATE users SET active=0 WHERE id=?", stopped.claimant.id);
    lapse();
    expect(await endLapsedResends(bindings)).toBe(2);

    // Half of 0.01 is less than one: no 🐟 to credit.
    await settings({ fee: 50 });
    const nothing = await turnedDown(undefined, 1);
    lapse();
    expect(await endLapsedResends(bindings)).toBe(1);

    await settings({ enabled: 0 });
    const closed = await turnedDown();
    expect(await refusedWith(press(closed))).toEqual(CLOSED);
    expect((await shown(closed))?.convert).toBeUndefined();
    lapse();
    expect(await endLapsedResends(bindings)).toBe(1);

    for (const f of [off, stopped, nothing, closed]) {
      expect(await payment(f.taskId)).toMatchObject({
        status: "failed",
        reason: "recipient",
        supersededAt: null,
      });
      expect(await conversions(f.claimId)).toEqual([]);
    }
    // Ended: turning it on afterwards brings none back.
    await settings({ enabled: 1 });
    await run(
      "UPDATE activities SET convert_to_balance=1 WHERE id=?",
      off.activityId,
    );
    expect(await endLapsedResends(bindings)).toBe(0);
    expect(await refusedWith(press(off))).toEqual(CLOSED);
  });

  it("stays for the next run when something moved meanwhile, behind the others", async () => {
    const f = await turnedDown();
    lapse();
    const later = now + 1;
    beforeNextBatch(() =>
      run(
        "UPDATE payment_tasks SET updated_at=? WHERE id=?",
        now - 5,
        f.taskId,
      ),
    );
    now = later;
    expect(await endLapsedResends(bindings)).toBe(0);
    expect(await payment(f.taskId)).toMatchObject({
      status: "attention",
      updatedAt: later,
    });
    expect(await conversions(f.claimId)).toEqual([]);
    expect(await endLapsedResends(bindings)).toBe(1);
    expect(await conversions(f.claimId)).toHaveLength(1);
  });

  it("is not held back by twenty that keep failing, nor are 红包 that do not convert", async () => {
    const failing = vi.spyOn(console, "error").mockImplementation(() => {});
    await env.DB.prepare(
      "CREATE TRIGGER test_refuse BEFORE INSERT ON claim_conversions WHEN NEW.amount_minor=777 BEGIN SELECT RAISE(ABORT,'refused by the test'); END",
    ).run();
    try {
      const from = await hongbao();
      const stuck: Claimed[] = [];
      for (let index = 0; index < 20; index++)
        stuck.push(await held(from, 777));
      now += 1;
      const last = await held(from, 1880);
      const plain = await held(await hongbao({ convert: false }), 1880);
      lapse();
      expect(await endLapsedResends(bindings)).toBe(1);
      expect((await payment(plain.taskId)).status).toBe("failed");
      expect(await conversions(last.claimId)).toEqual([]);
      now += 300_000;
      expect(await endLapsedResends(bindings)).toBe(1);
      expect(await conversions(last.claimId)).toHaveLength(1);
      for (const f of stuck)
        expect((await payment(f.taskId)).status).toBe("attention");
      expect(
        failing.mock.calls.some(
          ([event]) => event === "claim_conversion_stuck",
        ),
      ).toBe(false);
      now += 30 * 60_000;
      await endLapsedResends(bindings);
      expect(
        failing.mock.calls.some(
          ([event]) => event === "claim_conversion_stuck",
        ),
      ).toBe(true);
    } finally {
      await env.DB.prepare("DROP TRIGGER test_refuse").run();
    }
  }, 30_000);
});

/** As turnedDown, written straight in: for many at once. */
async function held(from: Hongbao, amountMinor: number) {
  const f = await claim(from, amountMinor);
  await run(
    `INSERT INTO payment_attempts (id,task_id,token,operation,outcome,reason,no_order_evidence,http_status,credential_version,started_at,finished_at)
      VALUES (?,?,?,'send','rejected','recipient','protocol_rejection_v1',400,1,?,?)`,
    crypto.randomUUID(),
    f.taskId,
    crypto.randomUUID(),
    now,
    now,
  );
  await run(
    "UPDATE payment_tasks SET status='attention',reason='recipient',send_block_reason='recipient',first_send_at=?1,updated_at=?1 WHERE id=?2",
    now,
    f.taskId,
  );
  return f;
}

/** One whose next send times out (no order made of it); later ones go to `then`. */
function timedOut(then: PaymentAdapter) {
  let first = true;
  return {
    ...then,
    send: vi.fn(
      async (
        ...args: Parameters<PaymentAdapter["send"]>
      ): Promise<AdapterResult> => {
        if (!first) return then.send(...args);
        first = false;
        return { kind: "unknown", reason: "timeout" };
      },
    ),
  } satisfies PaymentAdapter;
}
/** Cycles until a payment stops in 发放异常, its earlier send unclear until then. */
async function stops(f: Claimed, id: string, adapter: PaymentAdapter) {
  for (let round = 0; round < 8; round++) {
    await cycle(f, adapter);
    const row = await payment(id);
    if (row.status === "attention") return row;
    await due(id);
  }
  throw new Error(`Not stopped: ${JSON.stringify(await payment(id))}`);
}
const heldBy = (f: Claimed) =>
  env.DB.prepare("SELECT active_task_id AS task FROM merchants WHERE id=?")
    .bind(f.merchant.id)
    .first<string | null>("task");

describe("refused after a send that timed out", () => {
  it("stops for its claimant like any other, and lets its merchant go on", async () => {
    const f = await claim(await hongbao());
    const adapter = timedOut(credit(refusal("recipient")));
    await cycle(f, adapter);
    expect((await payment(f.taskId)).unknownOutcome).toBe(true);
    expect(await stops(f, f.taskId, adapter)).toMatchObject({
      reason: "recipient",
      sendBlockReason: "recipient",
      unknownOutcome: false,
    });
    expect(adapter.send).toHaveBeenCalledTimes(2);
    expect(await heldBy(f)).toBeNull();
    expect(await shown(f)).toMatchObject({
      status: "attention",
      resendUntil: expect.any(String),
      convert: { credit: "15.98" },
    });
    const next = await claim(f, 500);
    await pay(next, next.taskId);
    await press(f);
    await pay(f, await secondPayment(f.claimId));
    expect(await available(f.claimant.id)).toBe(1598);
  });

  it("goes into 🐟额 by itself when that was its resend", async () => {
    const f = await turnedDown();
    await resendClaimPayment(bindings, f.claimant.id, f.claimId);
    await stops(f, f.taskId, timedOut(credit(refusal("recipient"))));
    expect(await endLapsedResends(bindings)).toBe(1);
    expect(await conversion(f.claimId)).toMatchObject({
      triggered_by: "refused",
    });
  });

  it.each(["recipient", "self_payment", "validation"] as const)(
    "ends 发放失败 as the payment to the 站长 (%s)",
    async (reason) => {
      const f = await turnedDown();
      await press(f);
      const second = await secondPayment(f.claimId);
      await stops(f, second, timedOut(credit(refusal(reason))));
      expect(await heldBy(f)).toBeNull();
      expect(await endLapsedResends(bindings)).toBe(1);
      expect(await conversion(f.claimId)).toMatchObject({
        status: "failed",
        failure_reason: reason,
      });
    },
  );

  it.each(["self_payment", "validation"] as const)(
    "ends 发放失败 as the payment to its claimant, once the lookup finds no order (%s)",
    async (reason) => {
      const f = await claim(await hongbao());
      const adapter = timedOut(credit(refusal(reason)));
      await cycle(f, adapter);
      await due(f.taskId);
      // Looked up, sent again and refused: what the first came to is not
      // known until it is looked up once more.
      while ((await payment(f.taskId)).sendBlockReason !== reason) {
        await cycle(f, adapter);
        expect(await endLapsedResends(bindings)).toBe(0);
        expect((await payment(f.taskId)).unknownOutcome).toBe(true);
        await due(f.taskId);
      }
      expect(await heldBy(f)).toBe(f.taskId);
      await stops(f, f.taskId, adapter);
      expect(await heldBy(f)).toBeNull();
      expect(adapter.send).toHaveBeenCalledTimes(2);
      expect(await endLapsedResends(bindings)).toBe(1);
      expect(await payment(f.taskId)).toMatchObject({
        status: "failed",
        reason,
        unknownOutcome: false,
      });
      expect(await conversions(f.claimId)).toEqual([]);
      const next = await claim(f, 500);
      await pay(next, next.taskId);
    },
  );

  it("is paid, not ended, when that lookup finds the order after all", async () => {
    const f = await claim(await hongbao());
    const upstream = credit();
    let sends = 0;
    // The first did reach Credit; its lookup does not show the order yet,
    // and the second is refused.
    const adapter: PaymentAdapter = {
      ...upstream,
      send: async () => {
        sends += 1;
        if (sends > 1) return refusal("self_payment");
        return { kind: "unknown", reason: "timeout" };
      },
    };
    while (sends < 2) {
      await cycle(f, adapter);
      await due(f.taskId);
    }
    expect(await payment(f.taskId)).toMatchObject({
      sendBlockReason: "self_payment",
      unknownOutcome: true,
    });
    expect(await endLapsedResends(bindings)).toBe(0);
    await upstream.send(await payment(f.taskId));
    await cycle(f, adapter);
    expect(await endLapsedResends(bindings)).toBe(0);
    await pay(f, f.taskId, upstream);
    expect(await mail(f.claimant.id)).toEqual([]);
  });

  it("stays unclear while the lookup finds the order, or for a refusal its author can act on", async () => {
    // The one that timed out did reach Credit: confirmed, not stopped.
    const paid = await claim(await hongbao());
    const upstream = credit();
    await cycle(paid, {
      ...upstream,
      send: async (task) => {
        await upstream.send(task);
        return { kind: "unknown", reason: "timeout" };
      },
    });
    await pay(paid, paid.taskId, upstream);
    expect(upstream.send).toHaveBeenCalledOnce();

    // 支付配置不存在: a new 集市应用 has it go on.
    const f = await claim(await hongbao());
    const adapter = timedOut(credit(refusal("configuration")));
    for (let round = 0; round < 6; round++) {
      await cycle(f, adapter);
      await due(f.taskId);
    }
    expect(adapter.send).toHaveBeenCalledTimes(2);
    expect(await payment(f.taskId)).toMatchObject({
      status: "reconciling",
      unknownOutcome: true,
    });
  });
});

describe("the payment to the 站长", () => {
  async function started() {
    const f = await turnedDown();
    await press(f);
    return { ...f, second: await secondPayment(f.claimId) };
  }

  it("waits for its merchant's funds, and ends three days on with nothing credited", async () => {
    const f = await started();
    await cycle(f, credit(shortOf("funds")));
    expect(await payment(f.second)).toMatchObject({
      status: "waiting",
      reason: "funds",
    });
    expect(await sweepFundsWaits(bindings, now)).toBe(0);
    expect(await shown(f)).toMatchObject({
      status: "waiting",
      reason: "funds",
    });
    now += PAYOUT_FUNDS_WAIT_MS + 1;
    expect(await sweepFundsWaits(bindings, now)).toBe(1);
    expect((await payment(f.second)).status).toBe("failed");
    expect(await settleEndedConversions(bindings)).toBe(1);
    expect(await conversion(f.claimId)).toMatchObject({
      status: "failed",
      failure_reason: "funds",
      failed_at: now,
    });
    expect(await fish(f.claimant.id)).toEqual([]);
    expect(await shown(f)).toMatchObject({
      status: "failed",
      reason: "funds",
      conversion: { status: "failed" },
    });
    // One letter, from the stop itself.
    expect((await mail(f.claimant.id)).map(({ kind }) => kind)).toEqual([
      "payout_failed",
    ]);
  });

  it("waits for the next day when the daily limit refuses it", async () => {
    const f = await started();
    await cycle(f, credit(shortOf("quota")));
    expect(await payment(f.second)).toMatchObject({
      status: "waiting",
      reason: "quota",
    });
    const refusedAt = now;
    await pay(f, f.second);
    expect(now - refusedAt).toBeGreaterThan(5 * 60_000);
    expect(await available(f.claimant.id)).toBe(1598);
  });

  it("waits for a key that stopped working, and goes on once it is replaced", async () => {
    const f = await started();
    const refusing = credit(shortOf("credentials"));
    await cycle(f, refusing);
    await due(f.second);
    await cycle(f, refusing);
    expect((await payment(f.second)).status).not.toBe("confirmed");
    expect((await conversion(f.claimId)).status).toBe("sending");
    await replaceKey(f);
    await pay(f, f.second);
    expect(await conversion(f.claimId)).toMatchObject({ status: "done" });
    expect(await available(f.claimant.id)).toBe(1598);
  });

  it.each(["recipient", "self_payment", "validation"] as const)(
    "refused by Credit (%s), ends 发放失败 on the job's next run",
    async (reason) => {
      const f = await started();
      await cycle(f, credit(refusal(reason)));
      expect((await payment(f.second)).status).toBe("attention");
      // The claimant has nothing to do about it: it reads as on its way.
      expect((await shown(f))?.status).toBe("pending");
      expect(await endLapsedResends(bindings)).toBe(1);
      expect(await payment(f.second)).toMatchObject({
        status: "failed",
        reason,
        sendBlockReason: reason,
      });
      expect(await conversion(f.claimId)).toMatchObject({
        status: "failed",
        failure_reason: reason,
      });
      expect(await shown(f)).toMatchObject({
        status: "failed",
        reason: "convert",
      });
      expect(await fish(f.claimant.id)).toEqual([]);
      expect((await mail(f.claimant.id)).map(({ kind }) => kind)).toEqual([
        "payout_failed",
      ]);
      expect((await balanceAttentionCounts(bindings)).conversions).toBe(1);
      expect(await endLapsedResends(bindings)).toBe(0);
      expect(await settleEndedConversions(bindings)).toBe(0);
    },
  );

  it("stays in 发放异常 for a 配置 refusal, and goes on with another application", async () => {
    const f = await started();
    await cycle(f, credit(refusal("configuration")));
    expect(await payment(f.second)).toMatchObject({
      status: "attention",
      sendBlockReason: "configuration",
    });
    lapse();
    expect(await endLapsedResends(bindings)).toBe(0);
    expect((await conversion(f.claimId)).status).toBe("sending");
    const clientId = `convert_${crypto.randomUUID()}`;
    await replaceKey(f, clientId);
    const adapter = await pay(f, f.second);
    expect(adapter.send.mock.calls[0]?.[0]).toMatchObject({
      clientId,
      recipientId: owner.externalId,
    });
    expect(await available(f.claimant.id)).toBe(1598);
  });

  it("goes out as it was made after the platform app changed hands", async () => {
    const f = await started();
    await run(
      "UPDATE merchants SET usage_status='legacy' WHERE kind='platform'",
    );
    await platformApp(await person());
    const adapter = await pay(f, f.second);
    expect(adapter.send.mock.calls[0]?.[0]).toMatchObject({
      recipientId: owner.externalId,
      recipientUsername: owner.username,
    });
    expect(await available(f.claimant.id)).toBe(1598);
  });

  it("is credited though the switch was turned off meanwhile; new ones are not offered", async () => {
    const f = await started();
    const other = await turnedDown();
    expect((await shown(other))?.convert).toEqual({
      credit: "15.98",
      fee: "2.82",
      feePercent: 15,
    });
    await settings({ enabled: 0 });
    await pay(f, f.second);
    expect(await available(f.claimant.id)).toBe(1598);
    expect((await shown(other))?.convert).toBeUndefined();
    lapse();
    await endLapsedResends(bindings);
    expect((await payment(other.taskId)).status).toBe("failed");
    expect(await conversions(other.claimId)).toEqual([]);
  });

  it("is credited later when that failed, its merchant going on meanwhile", async () => {
    const failing = vi.spyOn(console, "error").mockImplementation(() => {});
    const f = await started();
    await env.DB.prepare(
      "CREATE TRIGGER test_refuse BEFORE INSERT ON balance_entries WHEN NEW.kind='hongbao' BEGIN SELECT RAISE(ABORT,'refused by the test'); END",
    ).run();
    try {
      const adapter = await pay(f, f.second);
      expect(failing).toHaveBeenCalledWith(
        "claim_conversion_settle_failed",
        expect.objectContaining({ taskId: f.second }),
      );
      expect((await conversion(f.claimId)).status).toBe("sending");
      expect(
        await env.DB.prepare(
          "SELECT active_task_id AS task,lease_token AS lease,paused_reason AS paused FROM merchants WHERE id=?",
        )
          .bind(f.merchant.id)
          .first(),
      ).toEqual({ task: null, lease: null, paused: null });
      const next = await claim(f, 500);
      await pay(next, next.taskId, adapter);
      expect((await payment(next.taskId)).status).toBe("confirmed");
      // Its 🐟 not in: said as on its way, not as paid.
      expect(await shown(f)).toMatchObject({
        status: "pending",
        conversion: { status: "sending" },
      });
      expect((await ledgerCheck(bindings)).count).toBe(0);
      // Ten minutes on (by the database's own clock) it is a 对账 mismatch,
      // and the job fails loudly.
      await run(
        "UPDATE payment_tasks SET updated_at=updated_at-660000 WHERE id=?",
        f.second,
      );
      expect((await ledgerCheck(bindings)).count).toBe(1);
      await expect(settleEndedConversions(bindings)).rejects.toThrow(
        "CLAIM_CONVERSION_SETTLE_FAILED",
      );
    } finally {
      await env.DB.prepare("DROP TRIGGER test_refuse").run();
    }
    expect(await settleEndedConversions(bindings)).toBe(1);
    expect(await settleEndedConversions(bindings)).toBe(0);
    expect(await conversion(f.claimId)).toMatchObject({ status: "done" });
    expect(await fish(f.claimant.id)).toHaveLength(1);
    expect(await available(f.claimant.id)).toBe(1598);
    expect((await ledgerCheck(bindings)).count).toBe(0);
  });
});

/** A new key for the merchant, checked: what its settings page saves. */
async function replaceKey(f: Claimed, clientId = f.merchant.clientId) {
  if (clientId !== f.merchant.clientId)
    await run(
      "INSERT INTO merchant_client_ids(client_id,merchant_id,created_at) VALUES(?,?,?)",
      clientId,
      f.merchant.id,
      now,
    );
  await createDb(env.DB)
    .insert(merchantCredentials)
    .values({
      id: crypto.randomUUID(),
      merchantId: f.merchant.id,
      version: 2,
      clientId,
      ciphertext: await encryptString(
        "isolated-test-secret-2",
        env,
        `merchant:${f.merchant.id}:credential:2`,
      ),
      verificationStatus: "passed",
      verificationCheckedAt: now,
      createdAt: now,
    });
  await run(
    "UPDATE merchants SET version=version+1,client_id=?,credential_version=2,updated_at=? WHERE id=?",
    clientId,
    now,
    f.merchant.id,
  );
}

describe("of the 站长's own 红包", () => {
  it("is credited at once, with no payment to themself", async () => {
    const f = await turnedDown(await hongbao({ author: owner }));
    await press(f);
    const made = await conversion(f.claimId);
    expect(made).toMatchObject({
      via: "direct",
      status: "done",
      payment: null,
      credited_at: now,
      credit_minor: 1598,
    });
    expect(await fish(f.claimant.id)).toEqual([
      { kind: "hongbao", minor: 1598, lockId: made.id, claimId: f.claimId },
    ]);
    expect(await payment(f.taskId)).toMatchObject({
      status: "failed",
      reason: "converted",
      supersededAt: now,
    });
    expect(await shown(f)).toMatchObject({
      id: f.taskId,
      status: "confirmed",
      conversion: { status: "done", credit: "15.98" },
    });
    expect((await ledgerCheck(bindings)).count).toBe(0);
    expect(await claimConvertStats(bindings)).toEqual({
      paid: { count: 0, amount: "0.00", credit: "0.00" },
      direct: { count: 1, credit: "15.98" },
      sending: 0,
    });
  });
});

describe("the 私信", () => {
  it("is none for one converted, by itself or chosen (2026-12-26)", async () => {
    const chosen = await turnedDown();
    await press(chosen);
    await pay(chosen, await secondPayment(chosen.claimId));
    const f = await turnedDown();
    lapse();
    await endLapsedResends(bindings);
    await pay(f, await secondPayment(f.claimId));
    await settleEndedConversions(bindings);
    expect(await conversion(f.claimId)).toMatchObject({ status: "done" });
    expect(await mail(chosen.claimant.id)).toEqual([]);
    expect(await mail(f.claimant.id)).toEqual([]);
  });

  it("names who claimed it, not the 站长, to the sender of one over the daily limit", async () => {
    const f = await turnedDown(undefined, 90_000);
    await press(f, 76_500);
    const second = await secondPayment(f.claimId);
    const limited = credit(shortOf("quota"));
    // Refused on two days; the second may look the first one up beforehand.
    for (let round = 0; limited.send.mock.calls.length < 2; round++) {
      if (round === 6) throw new Error("Not sent a second time");
      await due(second);
      await cycle(f, limited);
    }
    await sweepQuotaFailures(bindings, now);
    expect((await payment(second)).status).toBe("failed");
    expect(await settleEndedConversions(bindings)).toBe(1);
    expect(await conversion(f.claimId)).toMatchObject({
      status: "failed",
      failure_reason: "quota",
    });
    const letters = (await mail(f.sender.id)).map(({ body }) =>
      body.replace(/\s+/gu, ""),
    );
    const over = letters.filter((body) => body.includes("每天能发出的额度"));
    expect(over).toHaveLength(1);
    expect(over[0]).toContain(f.claimant.username);
    expect(over[0]).not.toContain(owner.username);
  });
});

describe("the 私信 of one Credit refused", () => {
  it("is written by the job when its own process stopped before it, once", async () => {
    const f = await turnedDown();
    await press(f);
    const second = await secondPayment(f.claimId);
    await cycle(f, credit(refusal("self_payment")));
    // What endRefusedConversions commits first, and no more.
    await run(
      "UPDATE payment_tasks SET status='failed',next_action='none',updated_at=? WHERE id=?",
      now,
      second,
    );
    expect(await endLapsedResends(bindings)).toBe(0);
    expect(await mail(f.claimant.id)).toEqual([]);
    expect(await settleEndedConversions(bindings)).toBe(1);
    expect((await conversion(f.claimId)).status).toBe("failed");
    now += 300_000;
    expect(await settleEndedConversions(bindings)).toBe(0);
    const letters = await mail(f.claimant.id);
    expect(letters.map(({ kind }) => kind)).toEqual(["payout_failed"]);
    expect(letters[0]?.body).toContain("未能把你在");
  });
});

describe("POST /me/claims/:id/convert", () => {
  const origin = "https://hb.example.com";
  async function signedIn(who: Person) {
    const token = crypto.randomUUID();
    const csrfToken = crypto.randomUUID();
    await createDb(env.DB)
      .insert(sessions)
      .values({
        tokenHash: await sha256Hex(`hb.session-token.v1:${token}`),
        userId: who.id,
        csrfToken,
        createdAt: new Date(now),
        lastSeenAt: new Date(now),
        expiresAt: new Date(now + 3_600_000),
      });
    return { Cookie: `hb_session=${token}`, "X-CSRF-Token": csrfToken };
  }
  const post = (
    claimId: string,
    body: unknown,
    headers: Record<string, string>,
  ) =>
    app.request(
      `${origin}/api/me/claims/${claimId}/convert`,
      {
        method: "POST",
        headers: {
          Origin: origin,
          "Content-Type": "application/json",
          ...headers,
        },
        body: JSON.stringify(body),
      },
      { ...bindings, APP_ORIGIN: origin },
    );

  it("takes what the claimant saw, and answers with the claim as it is now", async () => {
    const f = await turnedDown();
    const claimant = await signedIn(f.claimant);
    expect((await post(f.claimId, { credit: "15.98" }, {})).status).toBe(401);
    expect(
      (await post(f.claimId, { credit: "15.98" }, { Cookie: claimant.Cookie }))
        .status,
    ).toBe(403);
    for (const body of [{}, { credit: 15.98 }, { credit: "15.981" }, null]) {
      const bad = await post(f.claimId, body, claimant);
      expect(bad.status).toBe(400);
      expect(await bad.json()).toMatchObject({
        error: { code: "INVALID_CONVERSION" },
      });
    }
    const changed = await post(f.claimId, { credit: "16.00" }, claimant);
    expect(changed.status).toBe(409);
    expect(await changed.json()).toMatchObject({
      error: { code: CHANGED.code, message: CHANGED.message },
    });
    expect(
      (
        await post(
          f.claimId,
          { credit: "15.98" },
          await signedIn(await person()),
        )
      ).status,
    ).toBe(404);
    expect(await conversions(f.claimId)).toEqual([]);

    const done = await post(f.claimId, { credit: "15.98" }, claimant);
    expect(done.status).toBe(200);
    expect(await done.json()).toMatchObject({
      claim: {
        id: f.claimId,
        payment: {
          status: "pending",
          conversion: { status: "sending", credit: "15.98" },
        },
      },
    });
  });
});

describe("what the job and the button ask of the database", () => {
  it("is found by index, never by going through a whole table", async () => {
    const asked = new Map<string, unknown[]>();
    const recording = {
      ...bindings,
      DB: new Proxy(env.DB, {
        get(target, property) {
          if (property === "prepare")
            return (sql: string) => {
              const statement = target.prepare(sql);
              const bind = statement.bind.bind(statement);
              asked.set(sql, []);
              statement.bind = (...values: unknown[]) => {
                asked.set(sql, values);
                return bind(...values);
              };
              return statement;
            };
          const value = Reflect.get(target, property, target);
          return typeof value === "function" ? value.bind(target) : value;
        },
      }),
    } as ApiBindings;
    const chosen = await turnedDown();
    const lapsed = await turnedDown();
    await convertClaimPayment(
      recording,
      chosen.claimant.id,
      chosen.claimId,
      1598,
    );
    await cycle(chosen, credit(refusal("recipient")));
    lapse();
    expect(await endLapsedResends(recording)).toBe(2);
    await pay(lapsed, await secondPayment(lapsed.claimId));
    await settleEndedConversions(recording);
    await claimConvertStats(recording);
    const read = [...asked].filter(([sql]) =>
      /payment_tasks|claim_conversions/.test(sql),
    );
    expect(read.length).toBeGreaterThan(12);
    // Any new payment names the rows that point at payments (a foreign key
    // SQLite looks at only when one is already broken): not a read.
    const aside = /^SCAN (json_each|CONSTANT|merchant_config_changes$)/;
    for (const [sql, values] of read) {
      const plan = await env.DB.prepare(`EXPLAIN QUERY PLAN ${sql}`)
        .bind(...values)
        .all<{ detail: string }>();
      expect(
        plan.results
          .map(({ detail }) => detail)
          .filter((detail) => /^SCAN/.test(detail) && !aside.test(detail)),
        sql,
      ).toEqual([]);
    }
  });
});
