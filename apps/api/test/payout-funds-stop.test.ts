import { env } from "cloudflare:test";
import { emptyActivityInput, PAYOUT_FUNDS_WAIT_MS } from "@hb/contracts";
import { eq } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { getClaimDetail } from "../src/activities/claim-queries";
import { ActivityError } from "../src/activities/errors";
import { payoutSummary } from "../src/activities/payout-summary";
import { getPublicActivity } from "../src/activities/service";
import { passwordAssociatedData } from "../src/activities/storage";
import { merchantStates } from "../src/admin/merchant-stops";
import { createDb } from "../src/db/client";
import {
  activities,
  activityPasswords,
  claims,
  merchantCredentials,
  merchants,
  paymentTasks,
  rewardInventory,
  users,
} from "../src/db/schema";
import type { ApiBindings } from "../src/env";
import type { AdapterResult, PaymentAdapter } from "../src/payments/adapter";
import {
  assertMerchantFunded,
  sweepFundsWaits,
} from "../src/payments/funds-stop";
import { getMerchant } from "../src/payments/merchants";
import { claimPaymentParameterDigest } from "../src/payments/policy";
import { publicationEligibility } from "../src/payments/publication";
import { runMerchantCycle } from "../src/payments/scheduler";
import { encryptString } from "../src/security/crypto";
import { resetMerchantHistory } from "./reset-merchant-history";

// 奖励发放：余额不足终止 (docs/payout-stop-design.md): a merchant whose Credit
// balance ran short waits three days from its first 余额不足; a payment
// through ends the wait; past it, what was never sent stops (failed, funds),
// its open 红包 end, and the sender and each claimant are told.

let now: number;
const realFetch = globalThis.fetch;
beforeEach(async () => {
  await resetMerchantHistory(env.DB);
  vi.restoreAllMocks();
  now = Date.now();
  vi.spyOn(Date, "now").mockImplementation(() => now);
  vi.spyOn(console, "info").mockImplementation(() => {});
  vi.spyOn(globalThis, "fetch").mockImplementation((input, init) => {
    const url = input instanceof Request ? input.url : String(input);
    if (/linux\.do/u.test(url)) throw new Error(`No upstream in tests: ${url}`);
    return realFetch(input, init);
  });
  await env.DB.batch(
    [
      "notifications",
      "payment_outbox",
      "payment_attempts",
      "payment_tasks",
      "claims",
      "activity_passwords",
      "reward_inventory",
      "activities",
      "merchant_credentials",
      "merchants",
      "users",
    ].map((table) => env.DB.prepare(`DELETE FROM ${table}`)),
  );
  await env.DB.prepare(
    "UPDATE platform_controls SET version=version+1,allow_real_send=1,updated_at=? WHERE id='global'",
  )
    // Before anything was claimed: a wait counts from no earlier than this.
    .bind(now - 1_000)
    .run();
});
afterEach(() => vi.restoreAllMocks());

/** A merchant's open 红包 with two claims, each a payment waiting to go. */
async function fixture() {
  const db = createDb(env.DB);
  const owner = crypto.randomUUID();
  const people = [crypto.randomUUID(), crypto.randomUUID()];
  await db.insert(users).values(
    [owner, ...people].map((id, index) => ({
      id,
      externalId: String(100 + index),
      username: `funds_${index}`,
      displayName: "本地隔离用户",
      createdAt: new Date(now),
      updatedAt: new Date(now),
    })),
  );
  const merchantId = crypto.randomUUID(),
    clientId = `funds_${crypto.randomUUID()}`;
  await db.insert(merchants).values({
    id: merchantId,
    authorId: owner,
    clientId,
    mode: "real",
    label: "余额不足测试",
    requestId: crypto.randomUUID(),
    requestDigest: "test",
    createdAt: now,
    updatedAt: now,
  });
  await db.insert(merchantCredentials).values({
    id: crypto.randomUUID(),
    merchantId,
    version: 1,
    ciphertext: await encryptString(
      "isolated-test-secret",
      env,
      `merchant:${merchantId}:credential:1`,
    ),
    verificationStatus: "passed",
    verificationCheckedAt: now - 1,
    createdAt: now - 1,
  });
  const activityId = crypto.randomUUID();
  await db.insert(activities).values({
    id: activityId,
    authorId: owner,
    creationRequestId: crypto.randomUUID(),
    creationDigest: "test",
    title: "余额不足测试红包",
    merchantId,
    paymentMode: "real",
    rewardType: "ldc",
    forceDedicated: false,
    allocation: "sequential",
    config: JSON.stringify({
      ...emptyActivityInput(),
      rewardType: "ldc",
      merchantId,
      money: { mode: "fixed", totalAmount: "0.30", count: 3 },
    }),
    totalCount: 3,
    claimedCount: 2,
    createdAt: now - 100,
    updatedAt: now - 1,
    openedAt: now - 50,
    deadline: now + 30 * 86_400_000,
  });
  const passwordId = crypto.randomUUID();
  await db.insert(activityPasswords).values({
    id: passwordId,
    activityId,
    digest: "test",
    ciphertext: await encryptString(
      "测试口令一二",
      env,
      passwordAssociatedData(activityId, passwordId),
    ),
    position: 0,
    createdAt: now,
  });
  const tasks: string[] = [];
  const claimIds: string[] = [];
  for (const [index, person] of people.entries()) {
    const inventoryId = crypto.randomUUID(),
      claimId = crypto.randomUUID();
    await db.insert(rewardInventory).values({
      id: inventoryId,
      activityId,
      position: index,
      kind: "ldc",
      amountMinor: 10,
      createdAt: now,
    });
    await db.insert(claims).values({
      id: claimId,
      activityId,
      userId: person,
      inventoryId,
      passwordId,
      claimedAt: now + index,
    });
    const frozen = {
      id: crypto.randomUUID(),
      source: "claim" as const,
      claimId,
      acceptanceId: null,
      merchantId,
      clientId,
      businessNo: `hb.lafi.sh_${claimId.replaceAll("-", "")}`,
      recipientId: String(100 + index + 1),
      recipientUsername: `funds_${index + 1}`,
      amountMinor: 10,
      mode: "real" as const,
      recoveryPolicy: "claim_same_order_v1" as const,
    };
    await db.insert(paymentTasks).values({
      ...frozen,
      parameterDigest: await claimPaymentParameterDigest(frozen),
      status: "pending",
      nextRunAt: 0,
      createdAt: now - 10 + index,
      updatedAt: now - 1,
    });
    tasks.push(frozen.id);
    claimIds.push(claimId);
  }
  return {
    owner,
    people,
    merchantId,
    activityId,
    tasks,
    claimIds,
    clientId,
    bindings: {
      ...env,
      APP_ENV: "production",
      LDC_NETWORK_MODE: "live",
    } as ApiBindings,
  };
}
type Fixture = Awaited<ReturnType<typeof fixture>>;

/** Credit's answer when the paying account is short. */
const short: AdapterResult = {
  kind: "waiting",
  reason: "funds",
  httpStatus: 400,
  noOrderEvidence: "protocol_rejection_v1",
};

function upstream(send: AdapterResult): PaymentAdapter {
  return {
    mode: "real",
    send: vi.fn(async () => send),
    query: vi.fn(async () => ({ kind: "not_found" }) as AdapterResult),
  };
}
async function task(id: string) {
  const row = await createDb(env.DB)
    .select()
    .from(paymentTasks)
    .where(eq(paymentTasks.id, id))
    .get();
  if (!row) throw new Error("No task");
  return row;
}
async function merchant(f: Fixture) {
  const row = await createDb(env.DB)
    .select()
    .from(merchants)
    .where(eq(merchants.id, f.merchantId))
    .get();
  if (!row) throw new Error("No merchant");
  return row;
}
async function cycle(f: Fixture, adapter: PaymentAdapter) {
  return runMerchantCycle(f.bindings, f.merchantId, {
    adapterFactory: () => adapter,
  });
}
async function notices() {
  return (
    await env.DB.prepare(
      "SELECT user_id AS userId, kind, dedupe_key AS dedupeKey FROM notifications ORDER BY created_at, dedupe_key",
    ).all<{ userId: string; kind: string; dedupeKey: string }>()
  ).results;
}
async function refusal(promise: Promise<unknown>) {
  const error = await promise.then(
    () => null,
    (caught: unknown) => caught,
  );
  if (!(error instanceof ActivityError)) throw new Error("Expected a refusal");
  return { status: error.status, code: error.code, message: error.message };
}

/**
 * Its bindings, noting what each 红包 object is asked and answers: the
 * sweep tells pages open on them a wait began or ended (F1).
 */
function watched(f: Fixture) {
  const asked: string[] = [];
  const namespace = f.bindings.ACTIVITY_DO;
  const bindings = {
    ...f.bindings,
    ACTIVITY_DO: {
      idFromName: (name: string) => namespace.idFromName(name),
      get: (...args: Parameters<typeof namespace.get>) => {
        const stub = namespace.get(...args);
        return {
          fetch: async (input: string, init?: RequestInit) => {
            const response = await stub.fetch(input, init);
            asked.push(`${new URL(input).pathname} ${response.status}`);
            return response;
          },
        };
      },
    } as unknown as ApiBindings["ACTIVITY_DO"],
  } as ApiBindings;
  return { asked, bindings };
}

/** The switch, as 暂停付款 and then the command that undoes it write it. */
const sending = (on: boolean) =>
  env.DB.prepare(
    "UPDATE platform_controls SET version=version+1,allow_real_send=?,updated_at=? WHERE id='global'",
  )
    .bind(Number(on), now)
    .run();

/** How the claimant of the first payment, or the second, reads it. */
const shown = async (f: Fixture, index = 0) =>
  (
    await getClaimDetail(
      f.bindings,
      f.claimIds[index] ?? "",
      f.people[index] ?? "",
    )
  ).payment;

/** The first payment sent and turned down: 余额不足. */
async function shortOfFunds() {
  const f = await fixture();
  await cycle(f, upstream(short));
  const [head] = f.tasks;
  const held = await task(head ?? "");
  expect(held).toMatchObject({ status: "waiting", reason: "funds" });
  // The wait counts from its oldest payment still unsent.
  return { f, since: held.createdAt };
}

/** Credit with balance enough: it pays, and says so when asked. */
const paying = (f: Fixture, businessNo: string): PaymentAdapter => ({
  mode: "real",
  send: vi.fn(
    async (): Promise<AdapterResult> => ({
      kind: "sent",
      evidence: {
        source: "send",
        businessNo,
        externalOrderId: `TRADE-${businessNo}`,
      },
    }),
  ),
  query: vi.fn(
    async (): Promise<AdapterResult> => ({
      kind: "confirmed",
      evidence: {
        source: "query",
        businessNo,
        clientId: f.clientId,
        amountMinor: 10,
        externalOrderId: `TRADE-${businessNo}`,
        status: 1,
      },
    }),
  ),
});
/** Runs the merchant until this payment is through. */
async function through(f: Fixture, id: string) {
  const { businessNo } = await task(id);
  for (let round = 0; round < 8; round++) {
    const current = await task(id);
    if (current.status === "confirmed") return;
    now =
      Math.max(
        now,
        current.nextRunAt,
        current.nextSendAt ?? 0,
        current.nextQueryAt ?? 0,
        current.queryRetryAfterAt ?? 0,
      ) + 1;
    await cycle(f, paying(f, businessNo));
  }
  expect((await task(id)).status).toBe("confirmed");
}

describe("a merchant short of funds", () => {
  it("waits from its first 余额不足: claims pause, opening is refused, the sender hears once", async () => {
    const { f, since } = await shortOfFunds();
    now += 60_000;
    expect(await sweepFundsWaits(f.bindings)).toBe(0);
    const row = await merchant(f);
    expect(row.fundsWaitSince).toBe(since);
    expect(row.fundsNoticedAt).toBe(since);
    expect(await notices()).toEqual([
      {
        userId: f.owner,
        kind: "payout_stuck",
        dedupeKey: `payout_waiting:${f.merchantId}:${since}`,
      },
    ]);
    await sweepFundsWaits(f.bindings);
    expect(await notices()).toHaveLength(1);

    // Both claimants: 发放暂停 with its time, the queued one too.
    for (const [index, claimId] of f.claimIds.entries()) {
      expect(
        (await getClaimDetail(f.bindings, claimId, f.people[index] ?? ""))
          .payment,
      ).toMatchObject({
        status: "waiting",
        reason: "funds",
        fundsStopAt: new Date(since + PAYOUT_FUNDS_WAIT_MS).toISOString(),
      });
    }
    // The 红包: claims wait, its page says until when.
    expect(
      await refusal(
        assertMerchantFunded(f.bindings, {
          funding: "merchant",
          merchantId: f.merchantId,
        }),
      ),
    ).toMatchObject({ status: 409, code: "MERCHANT_FUNDS_PAUSED" });
    expect(
      (await getPublicActivity(f.bindings, f.activityId)).fundsPaused,
    ).toEqual({
      stopAt: new Date(since + PAYOUT_FUNDS_WAIT_MS).toISOString(),
    });
    // Its sender's page: how many wait on it and how much, the queued one
    // too; the same once the 红包 is over, when fundsPaused says nothing.
    const held = {
      count: 2,
      amount: "0.20",
      stopAt: new Date(since + PAYOUT_FUNDS_WAIT_MS).toISOString(),
    };
    expect(
      await payoutSummary(f.bindings, f.activityId, f.owner),
    ).toMatchObject({ open: { count: 2, amount: "0.20" }, moving: 2, held });
    await env.DB.prepare(
      "UPDATE activities SET ended_at=?,end_reason='exhausted' WHERE id=?",
    )
      .bind(now, f.activityId)
      .run();
    expect(
      (await getPublicActivity(f.bindings, f.activityId)).fundsPaused,
    ).toBeUndefined();
    expect(
      (await payoutSummary(f.bindings, f.activityId, f.owner)).held,
    ).toEqual(held);
    // No new 红包 on it.
    expect(
      (await publicationEligibility(f.bindings, await merchant(f))).reason,
    ).toBe("MERCHANT_FUNDS_PAUSED");
  });

  it("keeps counting while a payment or two trickles through, and ends the wait once nothing is left", async () => {
    const { f, since } = await shortOfFunds();
    // Pages open on the 红包 hear the wait begin and end, and only then.
    const sweep = watched(f);
    const announced = `/internal/activities/${f.activityId}/live/announce 204`;
    await sweepFundsWaits(sweep.bindings);
    expect((await merchant(f)).fundsWaitSince).toBe(since);
    expect(sweep.asked).toEqual([announced]);
    await sweepFundsWaits(sweep.bindings);
    expect(sweep.asked).toEqual([announced]);
    const [head, queued] = f.tasks;
    await through(f, head ?? "");
    // One through: the other still waits, and so does the count.
    await sweepFundsWaits(sweep.bindings);
    expect((await merchant(f)).fundsWaitSince).toBe(since);
    expect(sweep.asked).toEqual([announced]);
    await expect(
      refusal(
        assertMerchantFunded(f.bindings, {
          funding: "merchant",
          merchantId: f.merchantId,
        }),
      ),
    ).resolves.toMatchObject({ code: "MERCHANT_FUNDS_PAUSED" });
    await through(f, queued ?? "");
    // Nothing left: the wait is over, claims go on, and its page hears it.
    await sweepFundsWaits(sweep.bindings);
    expect((await merchant(f)).fundsWaitSince).toBeNull();
    expect(sweep.asked).toEqual([announced, announced]);
    expect(
      (await getPublicActivity(f.bindings, f.activityId)).fundsPaused,
    ).toBeUndefined();
    await expect(
      assertMerchantFunded(f.bindings, {
        funding: "merchant",
        merchantId: f.merchantId,
      }),
    ).resolves.toBeUndefined();
  });

  it("three days on: what was never sent stops, the 红包 ends, the sender and each claimant are told", async () => {
    const { f, since } = await shortOfFunds();
    await sweepFundsWaits(f.bindings);
    now = since + PAYOUT_FUNDS_WAIT_MS - 1;
    expect(await sweepFundsWaits(f.bindings)).toBe(0);
    now = since + PAYOUT_FUNDS_WAIT_MS;
    expect(await sweepFundsWaits(f.bindings)).toBe(2);
    for (const id of f.tasks)
      expect(await task(id)).toMatchObject({
        status: "failed",
        reason: "funds",
        sendBlockReason: "funds",
        nextAction: "none",
      });
    expect(await merchant(f)).toMatchObject({
      fundsWaitSince: null,
      activeTaskId: null,
      pausedReason: null,
    });
    const activity = await createDb(env.DB)
      .select()
      .from(activities)
      .where(eq(activities.id, f.activityId))
      .get();
    expect(activity).toMatchObject({ endedAt: now, endReason: "funds" });
    expect(
      (await getPublicActivity(f.bindings, f.activityId)).fundsStopped,
    ).toBe(true);
    expect(
      (await getClaimDetail(f.bindings, f.claimIds[1] ?? "", f.people[1] ?? ""))
        .payment,
    ).toMatchObject({ status: "failed", reason: "funds" });
    expect(await payoutSummary(f.bindings, f.activityId, f.owner)).toEqual({
      confirmed: { count: 0, amount: "0.00" },
      open: { count: 0, amount: "0.00" },
      failed: { count: 2, amount: "0.20" },
      moving: 0,
      stopped: { count: 2, amount: "0.20" },
      claimed: 2,
      registered: null,
    });
    const told = await notices();
    expect(told.map((row) => [row.userId, row.kind])).toEqual(
      expect.arrayContaining([
        [f.owner, "payout_stuck"],
        [f.owner, "payout_stopped"],
        [f.people[0], "payout_failed"],
        [f.people[1], "payout_failed"],
      ]),
    );
    expect(told).toHaveLength(4);
    // Nothing moves it again, nor tells anyone twice.
    expect(await sweepFundsWaits(f.bindings)).toBe(0);
    expect(await notices()).toHaveLength(4);
  });

  it("stops a wait already past three days at its first run, telling the sender only that it stopped", async () => {
    // Short since before this rule: nothing looked at it until now.
    const { f, since } = await shortOfFunds();
    now = since + PAYOUT_FUNDS_WAIT_MS + 3_600_000;
    expect(await sweepFundsWaits(f.bindings)).toBe(2);
    for (const id of f.tasks) expect((await task(id)).status).toBe("failed");
    const told = await notices();
    expect(told.map((row) => row.kind).sort()).toEqual([
      "payout_failed",
      "payout_failed",
      "payout_stopped",
    ]);
    expect(told.find((row) => row.kind === "payout_stopped")?.dedupeKey).toBe(
      `payout_stopped:${f.merchantId}:${since}`,
    );
  });

  it("stops nothing while real payments are paused, nor for an hour after they go on", async () => {
    const { f, since } = await shortOfFunds();
    await sweepFundsWaits(f.bindings);
    const held = async () => {
      expect(await sweepFundsWaits(f.bindings)).toBe(0);
      expect((await merchant(f)).fundsWaitSince).toBe(since);
      for (const id of f.tasks)
        expect((await task(id)).status).not.toBe("failed");
    };
    // Paused before its three days are up, and well past them.
    now = since + PAYOUT_FUNDS_WAIT_MS - 3_600_000;
    await sending(false);
    now = since + PAYOUT_FUNDS_WAIT_MS + 5 * 3_600_000;
    await held();
    // Going again: its balance is tried first.
    await sending(true);
    await held();
    now += 3_600_000 - 1;
    await held();
    now += 1;
    expect(await sweepFundsWaits(f.bindings)).toBe(2);
    for (const id of f.tasks) expect((await task(id)).status).toBe("failed");
  });

  it("goes on paying what a pause held back, past that hour, until Credit says 余额不足 again", async () => {
    const { f, since } = await shortOfFunds();
    await sweepFundsWaits(f.bindings);
    now = since + PAYOUT_FUNDS_WAIT_MS - 3_600_000;
    await sending(false);
    // Topped up meanwhile, and its three days end before payments go on.
    now = since + PAYOUT_FUNDS_WAIT_MS + 3_600_000;
    await sending(true);
    const [head, queued] = f.tasks;
    await through(f, head ?? "");
    // The line is longer than the hour: what is left is not given up.
    now += 3 * 3_600_000;
    expect(await sweepFundsWaits(f.bindings)).toBe(0);
    expect((await merchant(f)).fundsWaitSince).toBe(since);
    expect((await task(queued ?? "")).status).toBe("pending");
    // It was not enough for all of them: three days are long over.
    await cycle(f, upstream(short));
    expect(await task(queued ?? "")).toMatchObject({
      status: "waiting",
      reason: "funds",
    });
    expect(await sweepFundsWaits(f.bindings)).toBe(1);
    expect((await task(head ?? "")).status).toBe("confirmed");
    expect((await task(queued ?? "")).status).toBe("failed");
  });

  it("stops nothing while a deployment stops sends (LDC_STOP_SENDS)", async () => {
    const { f, since } = await shortOfFunds();
    await sweepFundsWaits(f.bindings);
    now = since + PAYOUT_FUNDS_WAIT_MS + 1;
    expect(
      await sweepFundsWaits({ ...f.bindings, LDC_STOP_SENDS: "true" }),
    ).toBe(0);
    for (const id of f.tasks)
      expect((await task(id)).status).not.toBe("failed");
    expect(await sweepFundsWaits(f.bindings)).toBe(2);
  });

  it("first short after a long pause: has its three days from there, and its sender is told", async () => {
    const f = await fixture();
    await sending(false);
    for (let hours = 0; hours < 80; hours += 20) {
      now += 20 * 3_600_000;
      await cycle(f, upstream(short));
      expect(await sweepFundsWaits(f.bindings)).toBe(0);
    }
    expect((await merchant(f)).fundsWaitSince).toBeNull();
    expect(await notices()).toEqual([]);
    await sending(true);
    const resumedAt = now;
    now += 5 * 60_000;
    await cycle(f, upstream(short));
    expect(await sweepFundsWaits(f.bindings)).toBe(0);
    expect((await merchant(f)).fundsWaitSince).toBe(resumedAt);
    expect(await notices()).toEqual([
      {
        userId: f.owner,
        kind: "payout_stuck",
        dedupeKey: `payout_waiting:${f.merchantId}:${resumedAt}`,
      },
    ]);
    expect(await shown(f)).toMatchObject({
      status: "waiting",
      reason: "funds",
      fundsStopAt: new Date(resumedAt + PAYOUT_FUNDS_WAIT_MS).toISOString(),
    });
    // Neither with the hour after the pause, nor before its three days.
    for (const after of [3_600_000, PAYOUT_FUNDS_WAIT_MS - 1]) {
      now = resumedAt + after;
      expect(await sweepFundsWaits(f.bindings)).toBe(0);
    }
    now = resumedAt + PAYOUT_FUNDS_WAIT_MS;
    expect(await sweepFundsWaits(f.bindings)).toBe(2);
    expect((await notices()).map((row) => row.kind).sort()).toEqual([
      "payout_failed",
      "payout_failed",
      "payout_stopped",
      "payout_stuck",
    ]);
  });

  it("counts from its oldest payment where the switch last changed long ago, and anywhere but in production", async () => {
    const { f, since } = await shortOfFunds();
    const begun = async (bindings: ApiBindings) => {
      await env.DB.prepare(
        "UPDATE merchants SET funds_wait_since=NULL WHERE id=?",
      )
        .bind(f.merchantId)
        .run();
      await sweepFundsWaits(bindings);
      return (await merchant(f)).fundsWaitSince;
    };
    const changedAt = (at: number) =>
      env.DB.prepare(
        "UPDATE platform_controls SET version=version+1,updated_at=?",
      )
        .bind(at)
        .run();
    await changedAt(since - 90 * 86_400_000);
    expect(await begun(f.bindings)).toBe(since);
    now += 60_000;
    await changedAt(now);
    expect(await begun({ ...f.bindings, APP_ENV: "staging" })).toBe(since);
    expect(await begun(f.bindings)).toBe(now);
  });

  it("gives no time once that is over and it still waits, and says that it waits all the same", async () => {
    const { f, since } = await shortOfFunds();
    await sweepFundsWaits(f.bindings);
    const says = async () => ({
      claimant: (await shown(f, 1))?.fundsStopAt,
      page: (await getPublicActivity(f.bindings, f.activityId)).fundsPaused,
      sender: (await payoutSummary(f.bindings, f.activityId, f.owner)).held,
      merchant: (await getMerchant(f.bindings, f.merchantId, f.owner))
        .fundsStopAt,
      admin: (await merchantStates(f.bindings, [f.merchantId])).get(
        f.merchantId,
      )?.stop,
    });
    const stopAt = since + PAYOUT_FUNDS_WAIT_MS;
    now = stopAt - 1;
    await sending(false);
    const at = new Date(stopAt).toISOString();
    expect(await says()).toMatchObject({
      claimant: at,
      page: { stopAt: at },
      sender: { count: 2, stopAt: at },
      merchant: at,
      admin: { by: "funds", since, until: stopAt },
    });
    now = stopAt;
    expect(await sweepFundsWaits(f.bindings)).toBe(0);
    expect(await says()).toMatchObject({
      claimant: undefined,
      page: { stopAt: null },
      sender: { count: 2, stopAt: null },
      merchant: null,
      admin: { by: "funds", since, until: null },
    });
    for (const index of [0, 1])
      expect(await shown(f, index)).toMatchObject({
        status: "waiting",
        reason: "funds",
      });
    await expect(
      refusal(
        assertMerchantFunded(f.bindings, {
          funding: "merchant",
          merchantId: f.merchantId,
        }),
      ),
    ).resolves.toMatchObject({ code: "MERCHANT_FUNDS_PAUSED" });
  });

  it("says that a payment turned down is not out through a pause that only looks it up, not that its result is unclear", async () => {
    const { f, since } = await shortOfFunds();
    await sweepFundsWaits(f.bindings);
    const waits = {
      status: "waiting",
      reason: "funds",
      fundsStopAt: new Date(since + PAYOUT_FUNDS_WAIT_MS).toISOString(),
    };
    const held = async () =>
      (await payoutSummary(f.bindings, f.activityId, f.owner)).held;
    expect(await shown(f)).toMatchObject(waits);
    expect(await held()).toMatchObject({ count: 2, amount: "0.20" });
    await sending(false);
    const [head = ""] = f.tasks;
    for (let hours = 0; hours < 5; hours++) {
      now += 3_600_000;
      await cycle(f, upstream(short));
      expect(await task(head)).toMatchObject({
        status: "reconciling",
        reason: "unknown",
        unknownOutcome: false,
      });
      expect(await shown(f)).toMatchObject(waits);
      expect(await held()).toMatchObject({ count: 2, amount: "0.20" });
    }
    // With no wait of its merchant's to name: only that it is not out yet.
    const column = (name: string, value: number | string | null) =>
      env.DB.prepare(`UPDATE payment_tasks SET ${name}=? WHERE id=?`)
        .bind(value, head)
        .run();
    await env.DB.prepare("UPDATE merchants SET funds_wait_since=NULL").run();
    expect(await shown(f)).toMatchObject({ status: "waiting", reason: null });
    // One its 密钥 stops says so.
    await column("send_block_reason", "credentials");
    expect(await shown(f)).toMatchObject({
      status: "waiting",
      reason: "credentials",
    });
    await column("send_block_reason", null);
    // About to be sent, or perhaps sent already: looked up, as before.
    await column("next_action", "send");
    expect((await shown(f))?.status).toBe("reconciling");
    await column("next_action", "query");
    await column("unknown_outcome", 1);
    expect((await shown(f))?.status).toBe("reconciling");
    await env.DB.prepare("UPDATE merchants SET funds_wait_since=?")
      .bind(since)
      .run();
    expect((await shown(f))?.status).toBe("reconciling");
    expect(await held()).toMatchObject({ count: 1, amount: "0.10" });
  });

  it("never stops a payment whose result is unknown", async () => {
    const { f, since } = await shortOfFunds();
    await sweepFundsWaits(f.bindings);
    const [head, queued] = f.tasks;
    await env.DB.prepare(
      "UPDATE payment_tasks SET status='reconciling',reason='unknown',unknown_outcome=1 WHERE id=?",
    )
      .bind(head)
      .run();
    now = since + PAYOUT_FUNDS_WAIT_MS;
    expect(await sweepFundsWaits(f.bindings)).toBe(1);
    expect((await task(head ?? "")).status).toBe("reconciling");
    expect((await task(queued ?? "")).status).toBe("failed");
  });
});
