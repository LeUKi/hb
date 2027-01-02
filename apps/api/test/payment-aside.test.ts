import { env } from "cloudflare:test";
import { ASIDE_MAX, emptyActivityInput } from "@hb/contracts";
import { eq } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { passwordAssociatedData } from "../src/activities/storage";
import { merchantStates, paymentHold } from "../src/admin/merchant-stops";
import { merchantDetail } from "../src/admin/merchants";
import { OVERVIEW_QUERIES } from "../src/admin/overview";
import { listPayments, paymentDetail } from "../src/admin/payments";
import { adminWaiting } from "../src/admin/waiting";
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
import { noticePayoutStuck, noticePayoutWaiting } from "../src/notices/events";
import type { AdapterResult, PaymentAdapter } from "../src/payments/adapter";
import { mayStandAside } from "../src/payments/aside";
import { sweepFundsWaits } from "../src/payments/funds-stop";
import { linePlaces, paymentLine } from "../src/payments/line";
import { claimPaymentParameterDigest } from "../src/payments/policy";
import { merchantPaymentDetail } from "../src/payments/queries";
import { realMerchantNextDue } from "../src/payments/recovery";
import { runMerchantCycle, sweepPayments } from "../src/payments/scheduler";
import { encryptString } from "../src/security/crypto";
import { resetMerchantHistory } from "./reset-merchant-history";

// 让到一边 (docs/payout-line-design.md §6): a payment whose result stays
// unknown, and of which Credit says it has no order, holds up nobody behind
// it. Here a merchant's own payments; 转出 are in balance-withdrawals.test.ts.

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
let now: number;
beforeEach(async () => {
  await resetMerchantHistory(env.DB);
  vi.restoreAllMocks();
  // The next 09:00 in Shanghai. Credit's day is over at midnight there, and in
  // the evening its limit would hold a payment for fewer hours than these count.
  const real = Date.now();
  now = real + ((25 * HOUR - (real % (24 * HOUR))) % (24 * HOUR));
  idle = 0;
  vi.spyOn(Date, "now").mockImplementation(() => now);
  vi.spyOn(console, "info").mockImplementation(() => {});
  vi.spyOn(console, "warn").mockImplementation(() => {});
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
    .bind(now - 10_000)
    .run();
});
afterEach(() => vi.restoreAllMocks());

/**
 * A merchant's open 红包 with these claims, each a payment waiting to go;
 * `last`: how much the last of them is, in hundredths.
 */
async function fixture(count = 2, last = 10) {
  const db = createDb(env.DB);
  const owner = crypto.randomUUID();
  const people = Array.from({ length: count }, () => crypto.randomUUID());
  await db.insert(users).values(
    [owner, ...people].map((id, index) => ({
      id,
      externalId: String(100 + index),
      username: `aside_${index}`,
      displayName: "本地隔离用户",
      createdAt: new Date(now),
      updatedAt: new Date(now),
    })),
  );
  const merchantId = crypto.randomUUID(),
    clientId = `aside_${crypto.randomUUID()}`;
  await db.insert(merchants).values({
    id: merchantId,
    authorId: owner,
    clientId,
    mode: "real",
    label: "让到一边测试",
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
    title: "让到一边测试红包",
    merchantId,
    paymentMode: "real",
    rewardType: "ldc",
    forceDedicated: false,
    allocation: "sequential",
    config: JSON.stringify({
      ...emptyActivityInput(),
      rewardType: "ldc",
      merchantId,
      money: {
        mode: "fixed",
        totalAmount: `0.${count + 1}0`,
        count: count + 1,
      },
    }),
    totalCount: count + 1,
    claimedCount: count,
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
  const numbers: string[] = [];
  for (const [index, person] of people.entries()) {
    const amountMinor = index === count - 1 ? last : 10;
    const inventoryId = crypto.randomUUID(),
      claimId = crypto.randomUUID();
    await db.insert(rewardInventory).values({
      id: inventoryId,
      activityId,
      position: index,
      kind: "ldc",
      amountMinor,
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
      recipientUsername: `aside_${index + 1}`,
      amountMinor,
      mode: "real" as const,
      recoveryPolicy: "claim_same_order_v1" as const,
    };
    await db.insert(paymentTasks).values({
      ...frozen,
      parameterDigest: await claimPaymentParameterDigest(frozen),
      status: "pending",
      nextRunAt: 0,
      createdAt: now - 1_000 + index,
      updatedAt: now - 1,
    });
    tasks.push(frozen.id);
    numbers.push(frozen.businessNo);
  }
  return {
    owner,
    people,
    merchantId,
    activityId,
    tasks,
    numbers,
    clientId,
    bindings: {
      ...env,
      APP_ENV: "production",
      LDC_NETWORK_MODE: "live",
    } as ApiBindings,
  };
}
type Fixture = Awaited<ReturnType<typeof fixture>>;

/** `lost`: the order is made and the answer never comes; `timeout`: neither. */
type Send =
  | "ok"
  | "lost"
  | "timeout"
  | "down"
  | "recipient"
  | "funds"
  | "quota"
  | "credentials"
  | "throttled"
  | "conflict"
  | "words"
  | "forbidden";
type Query = "truth" | "timeout" | "throttled" | "down";

const refused = {
  httpStatus: 400,
  noOrderEvidence: "protocol_rejection_v1",
} as const;
const answers: Record<Exclude<Send, "ok" | "lost">, AdapterResult> = {
  timeout: { kind: "unknown", reason: "timeout" },
  down: { kind: "unknown", reason: "http", httpStatus: 502 },
  recipient: { kind: "rejected", reason: "recipient", ...refused },
  funds: { kind: "waiting", reason: "funds", ...refused },
  quota: { kind: "waiting", reason: "quota", ...refused },
  credentials: { kind: "waiting", reason: "credentials", httpStatus: 401 },
  throttled: { kind: "throttled", reason: "throttled", httpStatus: 429 },
  conflict: { kind: "conflict" },
  words: { kind: "unknown", reason: "http", httpStatus: 400 },
  forbidden: { kind: "unknown", reason: "http", httpStatus: 403 },
};

/**
 * Credit: one order at most for a 业务号, as its own database has it, and
 * the truth to every lookup it answers. `paid` has the orders made.
 */
function fakeCredit() {
  const paid: string[] = [];
  const log: {
    at: number;
    operation: "send" | "query";
    no: string;
    found?: boolean;
  }[] = [];
  let nextSend: (no: string) => Send = () => "ok";
  let nextQuery: (no: string) => Query = () => "truth";
  /** Set, the next request is answered only once this is over. */
  let held: Promise<void> | null = null;
  const reply = async (result: AdapterResult) => {
    const until = held;
    held = null;
    await until;
    return result;
  };
  const adapter: PaymentAdapter = {
    mode: "real",
    async send(row) {
      const no = row.businessNo;
      const kind = nextSend(no);
      log.push({ at: now, operation: "send", no });
      if (paid.includes(no))
        return reply({ kind: "duplicate", reason: "duplicate_order" });
      if (kind === "ok" || kind === "lost") paid.push(no);
      return reply(
        kind === "ok"
          ? {
              kind: "sent",
              evidence: {
                source: "send",
                businessNo: no,
                externalOrderId: `TRADE-${no}`,
              },
            }
          : answers[kind === "lost" ? "timeout" : kind],
      );
    },
    async query(row) {
      const no = row.businessNo;
      const kind = nextQuery(no);
      const found = paid.includes(no);
      log.push({
        at: now,
        operation: "query",
        no,
        // Nobody hears an answer that comes once the process is lost.
        ...(kind === "truth" && !held ? { found } : {}),
      });
      return reply(
        kind !== "truth"
          ? answers[kind]
          : found
            ? {
                kind: "confirmed",
                evidence: {
                  source: "query",
                  businessNo: no,
                  clientId: row.clientId,
                  amountMinor: row.amountMinor,
                  externalOrderId: `TRADE-${no}`,
                  status: 1,
                },
              }
            : {
                kind: "not_found",
                reason: "checking_not_found",
                httpStatus: 404,
              },
      );
    },
  };
  return {
    adapter,
    paid,
    log,
    sends: () =>
      log.filter((one) => one.operation === "send").map((one) => one.no),
    asked: (no: string) =>
      log.filter((one) => one.operation === "query" && one.no === no).length,
    send(kind: Send | ((no: string) => Send)) {
      nextSend = typeof kind === "function" ? kind : () => kind;
    },
    query(kind: Query | ((no: string) => Query)) {
      nextQuery = typeof kind === "function" ? kind : () => kind;
    },
    /** The next request goes unanswered until the returned one is called. */
    hang() {
      let answer = () => {};
      held = new Promise((resolve) => {
        answer = resolve;
      });
      return answer;
    },
  };
}
type Credit = ReturnType<typeof fakeCredit>;

async function row(id: string | undefined) {
  const found = await createDb(env.DB)
    .select()
    .from(paymentTasks)
    .where(eq(paymentTasks.id, id ?? ""))
    .get();
  if (!found) throw new Error("No task");
  return found;
}
async function merchant(f: Fixture) {
  const found = await createDb(env.DB)
    .select()
    .from(merchants)
    .where(eq(merchants.id, f.merchantId))
    .get();
  if (!found) throw new Error("No merchant");
  return found;
}
const cycle = (f: Fixture, credit: Credit) =>
  runMerchantCycle(f.bindings, f.merchantId, {
    adapterFactory: () => credit.adapter,
  });
/**
 * On to the merchant's own next step, however far off, and that step. One
 * that is due and does nothing, time after time, is an alarm for nothing.
 */
let idle = 0;
async function step(f: Fixture, credit: Credit) {
  const due = await realMerchantNextDue(f.bindings, f.merchantId);
  if (due === null) return false;
  now = Math.max(now + 1, due);
  const { processed } = await cycle(f, credit);
  idle = processed ? 0 : idle + 1;
  expect(idle).toBeLessThan(5);
  return true;
}
/** Steps until this is so, which is before `limit` of them. */
async function until(
  f: Fixture,
  credit: Credit,
  so: () => boolean | Promise<boolean>,
  limit = 40,
) {
  for (let round = 0; round < limit; round++) {
    if (await so()) return;
    await step(f, credit);
  }
  expect(await so()).toBe(true);
}
const standsAside = async (id: string | undefined) =>
  (await row(id)).setAsideAt !== null;
/** Requests to Credit that nobody waits for any more, and nobody closed. */
const leftOpen = async () =>
  (
    await env.DB.prepare(
      "SELECT COUNT(*) AS open FROM payment_attempts WHERE finished_at IS NULL",
    ).first<{ open: number }>()
  )?.open;
/**
 * A cycle that has read all it needs, and gets no further until `go`.
 * `fell`: what happens as its first write is refused, before it goes on.
 */
async function slowly(
  f: Fixture,
  credit: Credit,
  fell?: () => Promise<unknown>,
) {
  let go = () => {};
  let arrive = () => {};
  const gate = new Promise<void>((resolve) => {
    go = resolve;
  });
  const arrived = new Promise<void>((resolve) => {
    arrive = resolve;
  });
  let first = true;
  const DB = new Proxy(env.DB, {
    get(target, key) {
      const value = Reflect.get(target, key);
      if (key === "batch")
        return async (statements: D1PreparedStatement[]) => {
          if (first) {
            first = false;
            arrive();
            await gate;
            return target.batch(statements).catch(async (error) => {
              await fell?.();
              throw error;
            });
          }
          return target.batch(statements);
        };
      return typeof value === "function" ? value.bind(target) : value;
    },
  });
  const over = cycle({ ...f, bindings: { ...f.bindings, DB } }, credit);
  // Or over, when it finds nothing to do.
  await Promise.race([arrived, over]);
  return { go, over };
}
const dueNow = (id: string | undefined) =>
  env.DB.prepare(
    "UPDATE payment_tasks SET next_query_at=?1,next_run_at=?1 WHERE id=?2",
  )
    .bind(now, id ?? "")
    .run();
/** The first `count` payments answered 403: never sent again, never found. */
async function stuck(f: Fixture, credit: Credit, count = 1) {
  credit.send((no) =>
    f.numbers.slice(0, count).includes(no) ? "forbidden" : "ok",
  );
  for (const id of f.tasks.slice(0, Math.min(count, ASIDE_MAX)))
    await until(f, credit, () => standsAside(id));
}

/** What 付款's 要处理 lists, and its tab and 概览 count, by the same rule. */
async function forAdmin(f: Fixture) {
  const { items } = await listPayments(f.bindings, { anomaly: "waiting" });
  const { stuck, attention } = (await adminWaiting(f.bindings)).payments;
  expect(stuck + attention).toBe(items.length);
  return items.map((item) => item.id);
}

/** What the payment's detail says of its going again. */
const resendOf = async (f: Fixture, id: string | undefined) =>
  (await merchantPaymentDetail(f.bindings, f.merchantId, id ?? "")).resend;
const refusedUntil = (at: number) => ({
  after: "refused",
  needsFunds: false,
  at: new Date(at).toISOString(),
});
/**
 * Steps until this is so, and when 要处理 first had the payment: looked at
 * after each step, and again just before the next.
 */
async function toldBefore(
  f: Fixture,
  credit: Credit,
  id: string | undefined,
  so: () => boolean | Promise<boolean>,
) {
  const look = async () => (await forAdmin(f)).includes(id ?? "");
  for (let round = 0; round < 400; round++) {
    if (await look()) return now;
    if (await so()) return null;
    const due = await realMerchantNextDue(f.bindings, f.merchantId);
    if (due === null) break;
    now = Math.max(now, due - 1);
    if (await look()) return now;
    await step(f, credit);
  }
  throw new Error("Neither told nor over");
}

describe("让到一边", () => {
  it("goes on with the next one as soon as Credit says it has no order of one it cannot send again", async () => {
    const f = await fixture(3);
    const credit = fakeCredit();
    const [first, second, third] = f.numbers;
    credit.send("timeout");
    credit.query("timeout");
    // Credit is away for an hour: nothing else goes out.
    await cycle(f, credit);
    const from = now;
    while (now < from + HOUR) await step(f, credit);
    expect(new Set(credit.sends())).toEqual(new Set([first]));
    credit.send((no) => (no === first ? "forbidden" : "ok"));
    const before = credit.sends().length;
    await until(f, credit, () => credit.sends().length > before);
    // Not on that answer alone: Credit is asked first.
    expect(await standsAside(f.tasks[0])).toBe(false);
    await step(f, credit);
    expect(await standsAside(f.tasks[0])).toBe(false);
    credit.query("truth");
    await step(f, credit);
    expect(await row(f.tasks[0])).toMatchObject({
      status: "reconciling",
      unknownOutcome: true,
      sendBlockReason: "http",
      setAsideAt: now,
    });
    expect((await merchant(f)).activeTaskId).toBeNull();
    const freed = now;
    await step(f, credit);
    expect(credit.sends().at(-1)).toBe(second);
    expect(now - freed).toBeLessThan(1_000);
    await until(
      f,
      credit,
      async () => (await row(f.tasks[2])).status === "confirmed",
    );
    // The rest of the day it is only looked up.
    while (now < from + 24 * HOUR) await step(f, credit);
    expect(credit.sends().slice(before + 1)).toEqual([second, third]);
    expect(await row(f.tasks[0])).toMatchObject({ status: "reconciling" });
  });

  it("goes on past one it cannot send again, and one it sends again only in half an hour", async () => {
    const f = await fixture(3);
    const credit = fakeCredit();
    const [first, second, third] = f.numbers;
    credit.send((no) =>
      no === first ? "forbidden" : no === second ? "words" : "ok",
    );
    await until(f, credit, () => credit.paid.includes(third ?? ""));
    expect(await standsAside(f.tasks[0])).toBe(true);
    expect(await standsAside(f.tasks[1])).toBe(true);
    // Its own times are kept: 5 min, 30 min and 2 h after the one before.
    const sent = () =>
      credit.log.filter((one) => one.operation === "send" && one.no === second);
    await until(f, credit, () => sent().length === 4, 400);
    const at = sent().map((one) => one.at);
    const gaps = at.slice(1).map((time, index) => time - (at[index] ?? 0));
    for (const [index, wait] of [5 * MINUTE, 30 * MINUTE, 2 * HOUR].entries()) {
      expect(gaps[index]).toBeGreaterThanOrEqual(wait);
      expect(gaps[index]).toBeLessThan(wait + 10 * MINUTE);
    }
    expect(credit.sends().filter((no) => no === first)).toHaveLength(1);
  });

  it("holds the line again once it is sent again, until Credit says there is no order", async () => {
    const f = await fixture(2);
    const credit = fakeCredit();
    const [first, second] = f.numbers;
    credit.send("words");
    await until(f, credit, () => standsAside(f.tasks[0]));
    credit.send((no) => (no === first ? "timeout" : "ok"));
    // The one behind comes only after: made so far off for that.
    await env.DB.prepare("UPDATE payment_tasks SET next_run_at=? WHERE id=?")
      .bind(now + 2 * HOUR, f.tasks[1])
      .run();
    credit.query((no) =>
      credit.sends().length < 2 || no !== first ? "truth" : "timeout",
    );
    await until(f, credit, () => credit.sends().length === 2);
    expect(credit.sends()).toEqual([first, first]);
    expect(await standsAside(f.tasks[0])).toBe(false);
    expect((await merchant(f)).activeTaskId).toBe(f.tasks[0]);
    await env.DB.prepare("UPDATE payment_tasks SET next_run_at=0 WHERE id=?")
      .bind(f.tasks[1])
      .run();
    for (let round = 0; round < 10; round++) await step(f, credit);
    expect(credit.sends()).not.toContain(second);
  });

  it.each(["timeout", "down", "throttled"] as const)(
    "stops the line while Credit answers no lookup (%s)",
    async (answer) => {
      const f = await fixture(2);
      const credit = fakeCredit();
      credit.send("timeout");
      credit.query(answer);
      await cycle(f, credit);
      const from = now;
      while (now < from + 5 * HOUR) await step(f, credit);
      // The first alone, over and over: Credit makes one order of a 业务号.
      expect(new Set(credit.sends())).toEqual(new Set([f.numbers[0]]));
      expect(await standsAside(f.tasks[0])).toBe(false);
      expect((await merchant(f)).activeTaskId).toBe(f.tasks[0]);
    },
  );

  it("does not step aside for a send that is seconds away", async () => {
    const f = await fixture(2);
    const credit = fakeCredit();
    credit.send("timeout");
    await cycle(f, credit);
    await step(f, credit);
    // Not found, and sent again in some ten seconds: it is waited for.
    expect(await row(f.tasks[0])).toMatchObject({ nextAction: "send" });
    expect(await standsAside(f.tasks[0])).toBe(false);
    credit.send("ok");
    await step(f, credit);
    expect(credit.sends()).toEqual([f.numbers[0], f.numbers[0]]);
  });

  it("lets three stand aside, and the fourth holds the line until one of them is over", async () => {
    const f = await fixture(5);
    const credit = fakeCredit();
    await stuck(f, credit, 4);
    const from = now;
    while (now < from + 5 * HOUR) await step(f, credit);
    expect((await merchant(f)).activeTaskId).toBe(f.tasks[3]);
    expect(await standsAside(f.tasks[3])).toBe(false);
    expect(credit.sends()).not.toContain(f.numbers[4]);
    // All three were looked up all the same, beside it.
    for (const no of f.numbers.slice(0, 3))
      expect(
        credit.log.filter((one) => one.no === no && one.at > from).length,
      ).toBeGreaterThan(5);

    credit.paid.push(f.numbers[0] ?? "");
    await until(f, credit, () => credit.paid.includes(f.numbers[4] ?? ""));
    expect((await row(f.tasks[0])).status).toBe("confirmed");
    expect(await standsAside(f.tasks[3])).toBe(true);
  });

  it("has the fourth change places with one due to go out again, as it never may itself", async () => {
    const f = await fixture(6);
    const credit = fakeCredit();
    const [fourth, ...behind] = f.numbers.slice(3);
    let well = false;
    credit.send((no) =>
      no === fourth
        ? "forbidden"
        : well || behind.includes(no)
          ? "ok"
          : "words",
    );
    await until(f, credit, () => credit.sends().includes(fourth ?? ""));
    for (const id of f.tasks.slice(0, 3))
      expect(await standsAside(id)).toBe(true);
    // From here on all but the fourth would go through.
    well = true;
    const from = now;
    const unknown = async () =>
      (await Promise.all(f.tasks.map(row))).filter(
        (task) => task.status === "reconciling" && task.setAsideAt === null,
      ).length;
    await until(
      f,
      credit,
      async () => {
        expect(
          (await Promise.all(f.tasks.map(standsAside))).filter(Boolean).length,
        ).toBeLessThanOrEqual(ASIDE_MAX);
        expect(await unknown()).toBeLessThanOrEqual(1);
        return credit.paid.length === 5;
      },
      200,
    );
    expect(now - from).toBeLessThan(HOUR);
    expect(credit.paid).not.toContain(fourth);
    expect(await standsAside(f.tasks[3])).toBe(true);
    // Nothing holds the line once the last of them is through.
    await until(
      f,
      credit,
      async () => (await merchant(f)).activeTaskId === null,
    );
  });

  it.each(["timeout", "down"] as const)(
    "has the fourth change places with one due to go out again, as each send of it comes to nothing (%s)",
    async (kind) => {
      const f = await fixture(6);
      const credit = fakeCredit();
      const [fourth, ...behind] = f.numbers.slice(3);
      let well = false;
      credit.send((no) =>
        no === fourth ? kind : well || behind.includes(no) ? "ok" : "words",
      );
      await until(f, credit, () => credit.sends().includes(fourth ?? ""));
      for (const id of f.tasks.slice(0, 3))
        expect(await standsAside(id)).toBe(true);
      // From here on all but the fourth would go through.
      well = true;
      const from = now;
      await until(f, credit, () => credit.paid.length === 5, 200);
      expect(now - from).toBeLessThan(HOUR);
      expect(credit.paid).not.toContain(fourth);
      // Still sent again at its times, and it holds up nobody.
      const sent = credit.sends().filter((no) => no === fourth).length;
      await until(
        f,
        credit,
        () => credit.sends().filter((no) => no === fourth).length > sent,
        200,
      );
      await until(f, credit, () => standsAside(f.tasks[3]));
      expect((await merchant(f)).activeTaskId).toBeNull();
    },
  );

  it("lets the fourth stand aside within minutes of there being room, though it goes again only in half an hour", async () => {
    const f = await fixture(5);
    const credit = fakeCredit();
    const [first, , , fourth, fifth] = f.numbers;
    await stuck(f, credit, 3);
    credit.send((no) => (no === fourth ? "timeout" : "ok"));
    const sent = () => credit.sends().filter((no) => no === fourth).length;
    await until(f, credit, () => sent() === 1);
    await sentOften(f.tasks[3]);
    await until(f, credit, () => sent() === 2);
    const from = now;
    while (now < from + 8 * MINUTE) await step(f, credit);
    expect(await standsAside(f.tasks[3])).toBe(false);
    expect((await merchant(f)).activeTaskId).toBe(f.tasks[3]);
    expect((await row(f.tasks[3])).nextSendAt).toBeGreaterThan(
      now + 10 * MINUTE,
    );
    credit.paid.push(first ?? "");
    await until(
      f,
      credit,
      async () => (await row(f.tasks[0])).status === "confirmed",
    );
    const room = now;
    await until(f, credit, () => credit.paid.includes(fifth ?? ""));
    expect(now - room).toBeLessThan(7 * MINUTE);
    expect(sent()).toBe(2);
    expect(await standsAside(f.tasks[3])).toBe(true);
  });

  it("waits for one that goes out again within two minutes, or was refused for what the next would be too", () => {
    expect(mayStandAside(null, now + 2 * MINUTE, now)).toBe(false);
    expect(mayStandAside(null, now + 2 * MINUTE + 1, now)).toBe(true);
    expect(mayStandAside("http", null, now)).toBe(true);
    for (const block of ["funds", "credentials"])
      expect(mayStandAside(block, null, now)).toBe(false);
  });

  it("holds the line for one whose order does not match, with nothing more to ask", async () => {
    const f = await fixture(2);
    const credit = fakeCredit();
    credit.send("conflict");
    await cycle(f, credit);
    expect(await step(f, credit)).toBe(false);
    expect(await row(f.tasks[0])).toMatchObject({
      status: "attention",
      setAsideAt: null,
    });
    expect((await merchant(f)).activeTaskId).toBe(f.tasks[0]);
    expect(credit.sends()).toEqual([f.numbers[0]]);
  });

  it("holds the line for one Credit took, though it then finds no order", async () => {
    const f = await fixture(2);
    const credit = fakeCredit();
    credit.send("ok");
    await cycle(f, credit);
    credit.paid.length = 0;
    for (let round = 0; round < 12; round++) await step(f, credit);
    expect(credit.asked(f.numbers[0] ?? "")).toBeGreaterThan(10);
    expect(await row(f.tasks[0])).toMatchObject({
      status: "reconciling",
      setAsideAt: null,
    });
    expect((await merchant(f)).activeTaskId).toBe(f.tasks[0]);
    expect(credit.sends()).toEqual([f.numbers[0]]);
  });

  it("holds the line for one that waits for the key to be checked, as the next would", async () => {
    const f = await fixture(2);
    const credit = fakeCredit();
    credit.send("timeout");
    await cycle(f, credit);
    await env.DB.prepare(
      "UPDATE merchant_credentials SET verification_status='pending' WHERE merchant_id=?",
    )
      .bind(f.merchantId)
      .run();
    for (let round = 0; round < 6; round++) await step(f, credit);
    expect(credit.asked(f.numbers[0] ?? "")).toBe(6);
    expect(await standsAside(f.tasks[0])).toBe(false);
    expect((await merchant(f)).activeTaskId).toBe(f.tasks[0]);
  });

  it.each(["funds", "credentials"] as const)(
    "holds the line for one whose last send was answered %s",
    async (answer) => {
      const f = await fixture(2);
      const credit = fakeCredit();
      credit.send("timeout");
      await cycle(f, credit);
      credit.send(answer);
      // Sent so often that the time after this one is far off.
      await env.DB.prepare(
        "UPDATE payment_tasks SET send_backoff_count=5 WHERE id=?",
      )
        .bind(f.tasks[0] ?? "")
        .run();
      await until(f, credit, () => credit.sends().length === 2);
      const asked = credit.log.length;
      credit.query((no) => {
        // Not past its next send, which would be the one after this answer.
        expect(no).toBe(f.numbers[0]);
        return "truth";
      });
      for (let round = 0; round < 3; round++) {
        await step(f, credit);
        expect(await standsAside(f.tasks[0])).toBe(false);
        expect((await merchant(f)).activeTaskId).toBe(f.tasks[0]);
      }
      expect(credit.log.length).toBeGreaterThan(asked);
      expect((await row(f.tasks[0])).nextSendAt ?? Infinity).toBeGreaterThan(
        now + 2 * MINUTE,
      );
      expect(credit.sends()).not.toContain(f.numbers[1]);
    },
  );

  /** Sent so often by now that the time after its next send is far off. */
  const sentOften = (id: string | undefined) =>
    env.DB.prepare("UPDATE payment_tasks SET send_backoff_count=5 WHERE id=?")
      .bind(id ?? "")
      .run();

  it("holds the line only as long as Credit asks to for one sent too fast", async () => {
    const f = await fixture(2);
    const credit = fakeCredit();
    const [first, second] = f.numbers;
    credit.send("timeout");
    await cycle(f, credit);
    await sentOften(f.tasks[0]);
    credit.send("throttled");
    await until(f, credit, () => credit.sends().length === 2);
    const sent = now;
    const asked = credit.asked(first ?? "");
    credit.send("ok");
    await until(f, credit, () => credit.sends().length === 3);
    expect(credit.sends().at(-1)).toBe(second);
    // Asked once after the half minute, and that was answered.
    expect(now - sent).toBeGreaterThanOrEqual(30_000);
    expect(now - sent).toBeLessThan(40_000);
    expect(credit.asked(first ?? "")).toBe(asked + 1);
    expect(await standsAside(f.tasks[0])).toBe(true);
    // Its own time is kept.
    await until(f, credit, () => credit.sends().length === 4);
    expect(credit.sends().at(-1)).toBe(first);
    expect(now - sent).toBeGreaterThan(20 * MINUTE);
  });

  it("asks on while Credit does not answer, and lets the line go within seconds of its answer", async () => {
    const f = await fixture(2);
    const credit = fakeCredit();
    const [first, second] = f.numbers;
    credit.send("timeout");
    await cycle(f, credit);
    await sentOften(f.tasks[0]);
    await until(f, credit, () => credit.sends().length === 2);
    const sent = now;
    credit.query("down");
    const asked = credit.asked(first ?? "");
    for (let round = 0; round < 3; round++) {
      await step(f, credit);
      expect(await row(f.tasks[0])).toMatchObject({
        nextAction: "query",
        setAsideAt: null,
      });
    }
    expect(credit.asked(first ?? "")).toBe(asked + 3);
    expect(now - sent).toBeLessThan(15_000);
    credit.query("truth");
    credit.send("ok");
    await until(f, credit, () => credit.sends().includes(second ?? ""));
    expect(now - sent).toBeLessThan(MINUTE);
    expect(await standsAside(f.tasks[0])).toBe(true);
  });

  it("is sent again at its time though Credit answers no lookup until then", async () => {
    const f = await fixture(1);
    const credit = fakeCredit();
    credit.send("timeout");
    await cycle(f, credit);
    await sentOften(f.tasks[0]);
    await until(f, credit, () => credit.sends().length === 2);
    expect((await row(f.tasks[0])).nextSendAt).toBeGreaterThan(
      now + 20 * MINUTE,
    );
    credit.query("down");
    // Looked up so often that the lookup after the next is minutes off, and
    // its send a little less.
    const due = now + 130_000;
    await env.DB.prepare(
      "UPDATE payment_tasks SET next_send_at=?1,query_backoff_count=6,next_query_at=?2,next_run_at=?2 WHERE id=?3",
    )
      .bind(due, now, f.tasks[0] ?? "")
      .run();
    await step(f, credit);
    expect(await row(f.tasks[0])).toMatchObject({
      nextAction: "query",
      nextQueryAt: due,
    });
    await until(f, credit, () => credit.sends().length === 3);
    expect(now).toBeGreaterThanOrEqual(due);
    expect(now).toBeLessThan(due + 1_000);
  });

  it("steps back when another payment has the turn, though that is over by the time it looks", async () => {
    const f = await fixture(2);
    const credit = fakeCredit();
    await stuck(f, credit);
    let beside: Promise<unknown> | undefined;
    let answer = () => {};
    const line = await slowly(f, credit, async () => {
      answer();
      await beside;
      expect((await merchant(f)).leaseToken).toBeNull();
    });
    now += 1;
    await dueNow(f.tasks[0]);
    const before = credit.log.length;
    answer = credit.hang();
    beside = cycle(f, credit);
    await vi.waitFor(() => expect(credit.log).toHaveLength(before + 1));
    line.go();
    expect(await line.over).toMatchObject({ processed: false });
    expect(credit.sends()).not.toContain(f.numbers[1]);
    await until(f, credit, () => credit.paid.includes(f.numbers[1] ?? ""));
  });

  it("takes its turn after the one the line is at, and before the next in line", async () => {
    const f = await fixture(3);
    const credit = fakeCredit();
    const [first, second, third] = f.numbers;
    await stuck(f, credit);
    credit.send((no) => (no === second ? "forbidden" : "ok"));
    credit.query((no) => (no === second ? "timeout" : "truth"));
    await until(f, credit, () => credit.sends().includes(second ?? ""));
    // All three may go now.
    now += HOUR;
    const from = credit.log.length;
    await cycle(f, credit);
    await cycle(f, credit);
    expect(credit.log.slice(from).map((one) => one.no)).toEqual([
      second,
      first,
    ]);
    credit.paid.push(second ?? "");
    credit.query("truth");
    await until(
      f,
      credit,
      async () => (await row(f.tasks[1])).status === "confirmed",
    );
    await dueNow(f.tasks[0]);
    now += 1;
    const then = credit.log.length;
    await cycle(f, credit);
    await cycle(f, credit);
    expect(credit.log.slice(then).map((one) => one.no)).toEqual([first, third]);
  });

  it("is looked up on while another holds the line and its own next send waits for that", async () => {
    const f = await fixture(3);
    const credit = fakeCredit();
    const [first, second] = f.numbers;
    credit.send((no) => (no === first ? "words" : "conflict"));
    await until(f, credit, () => credit.sends().includes(second ?? ""));
    expect((await row(f.tasks[1])).status).toBe("attention");
    const from = now;
    while (now < from + 5 * HOUR) await step(f, credit);
    expect(credit.sends()).toEqual([first, second]);
    const late = credit.log.filter((one) => one.at > from + HOUR);
    expect(late.length).toBeGreaterThan(5);
    // Every one of them at its own time, not one after another.
    expect(late.length).toBeLessThan(70);
    // An order that turns up after all is seen at once.
    credit.paid.push(first ?? "");
    await until(
      f,
      credit,
      async () => (await row(f.tasks[0])).status === "confirmed",
    );
    expect((await merchant(f)).activeTaskId).toBe(f.tasks[1]);
  });

  it("is looked up until its order is done, whatever the line is at, and leaves the line alone", async () => {
    const f = await fixture(3);
    const credit = fakeCredit();
    await stuck(f, credit);
    credit.send("funds");
    await until(f, credit, () => credit.sends().includes(f.numbers[1] ?? ""));
    vi.spyOn(credit.adapter, "query").mockImplementationOnce(async (task) => ({
      kind: "unconfirmed",
      reason: "upstream_pending",
      evidence: {
        source: "query",
        businessNo: task.businessNo,
        clientId: task.clientId,
        amountMinor: task.amountMinor,
        externalOrderId: `TRADE-${task.businessNo}`,
        status: 0,
      },
    }));
    await dueNow(f.tasks[0]);
    now += 1;
    await cycle(f, credit);
    const seen = await row(f.tasks[0]);
    expect(seen).toMatchObject({
      status: "reconciling",
      sendBlockReason: "order_observed",
    });
    expect(seen.setAsideAt).not.toBeNull();
    expect((await merchant(f)).activeTaskId).toBe(f.tasks[1]);
    credit.paid.push(f.numbers[0] ?? "");
    await until(
      f,
      credit,
      async () => (await row(f.tasks[0])).status === "confirmed",
    );
    expect(credit.sends().filter((no) => no === f.numbers[0])).toHaveLength(1);
  });

  it("holds the line when its order does not match and the line is at nothing", async () => {
    const f = await fixture(2);
    const credit = fakeCredit();
    await stuck(f, credit);
    vi.spyOn(credit.adapter, "query").mockResolvedValueOnce({
      kind: "conflict",
    });
    await dueNow(f.tasks[0]);
    now += 1;
    await cycle(f, credit);
    expect(await row(f.tasks[0])).toMatchObject({
      status: "attention",
      setAsideAt: null,
    });
    expect(await merchant(f)).toMatchObject({
      activeTaskId: f.tasks[0],
      pausedReason: "conflict",
    });
    credit.send("ok");
    expect(await step(f, credit)).toBe(false);
    expect(credit.sends()).toHaveLength(1);
  });

  // The hold after a send is short, however long it has been looked up.
  it("is asked about within seconds of being sent again, a day later too", async () => {
    const f = await fixture(1);
    const credit = fakeCredit();
    credit.send("words");
    await until(f, credit, () => standsAside(f.tasks[0]));
    await env.DB.prepare(
      "UPDATE payment_tasks SET query_backoff_count=40 WHERE id=?",
    )
      .bind(f.tasks[0] ?? "")
      .run();
    now += 25 * HOUR;
    await until(f, credit, () => credit.sends().length === 2);
    const sent = now;
    expect((await merchant(f)).activeTaskId).toBe(f.tasks[0]);
    await step(f, credit);
    expect(now - sent).toBeLessThan(5_000);
    expect(await standsAside(f.tasks[0])).toBe(true);
    expect((await merchant(f)).activeTaskId).toBeNull();
  });

  it("is asked about again within seconds when its order is not there yet, a day later too", async () => {
    const f = await fixture(1);
    const credit = fakeCredit();
    const [no] = f.numbers;
    credit.send("words");
    await until(f, credit, () => standsAside(f.tasks[0]));
    await env.DB.prepare(
      "UPDATE payment_tasks SET query_backoff_count=40 WHERE id=?",
    )
      .bind(f.tasks[0] ?? "")
      .run();
    now += 25 * HOUR;
    credit.send("ok");
    await until(f, credit, () => credit.sends().length === 2);
    const sent = now;
    // Taken, and Credit reads from a copy that does not have it yet.
    credit.paid.length = 0;
    for (let round = 0; round < 4; round++) await step(f, credit);
    expect(now - sent).toBeLessThan(MINUTE);
    expect((await merchant(f)).activeTaskId).toBe(f.tasks[0]);
    credit.paid.push(no ?? "");
    await step(f, credit);
    expect((await row(f.tasks[0])).status).toBe("confirmed");
    expect(now - sent).toBeLessThan(2 * MINUTE);
  });

  it("is asked about as soon as its turn is over when the process is lost as it is sent again", async () => {
    const f = await fixture(1);
    const credit = fakeCredit();
    credit.send("words");
    await until(f, credit, () => standsAside(f.tasks[0]));
    await env.DB.prepare(
      "UPDATE payment_tasks SET query_backoff_count=40 WHERE id=?",
    )
      .bind(f.tasks[0] ?? "")
      .run();
    await sentOften(f.tasks[0]);
    now += 25 * HOUR;
    const lost = new Promise<AdapterResult>(() => {});
    const sent = vi
      .spyOn(credit.adapter, "send")
      .mockImplementationOnce(() => lost);
    // Looked up first, then sent.
    await cycle(f, credit);
    now += 40 * MINUTE;
    void cycle(f, credit);
    await vi.waitFor(() => expect(sent).toHaveBeenCalledTimes(1));
    now += 30_001;
    credit.query("down");
    const asked = credit.asked(f.numbers[0] ?? "");
    await cycle(f, credit);
    expect(credit.asked(f.numbers[0] ?? "")).toBe(asked + 1);
    expect(await row(f.tasks[0])).toMatchObject({ unknownOutcome: true });
    // Not answered, it is asked again as soon.
    const from = now;
    await step(f, credit);
    expect(credit.asked(f.numbers[0] ?? "")).toBe(asked + 2);
    expect(now - from).toBeLessThan(10_000);
  });

  it("wakes the merchant for one standing aside when nothing else is left", async () => {
    const f = await fixture(1);
    const credit = fakeCredit();
    await stuck(f, credit);
    const due = (await row(f.tasks[0])).nextRunAt;
    expect(due).toBeGreaterThan(now);
    // Before its time, as another wake may come.
    expect(await cycle(f, credit)).toEqual({
      processed: false,
      nextRunAt: due,
    });
  });

  it("has its whole turn from when it takes it, however long the reads before that took", async () => {
    const f = await fixture(1);
    const credit = fakeCredit();
    const from = now;
    // Every read takes three seconds, so that all of them outlast a turn.
    const prepare = env.DB.prepare.bind(env.DB);
    const reads = vi
      .spyOn(env.DB, "prepare")
      .mockImplementation((sql: string) => {
        if (/^\s*select/iu.test(sql)) now += 3_000;
        return prepare(sql);
      });
    let leased = 0;
    vi.spyOn(credit.adapter, "send").mockImplementationOnce(async () => {
      reads.mockRestore();
      const at = now;
      leased = (await merchant(f)).leaseUntil ?? 0;
      expect(leased).toBe(at + 30_000);
      // Another of its steps comes meanwhile, and leaves it alone.
      now += 9_000;
      expect(await cycle(f, credit)).toEqual({
        processed: false,
        nextRunAt: leased,
      });
      return answers.recipient;
    });
    await cycle(f, credit);
    expect(leased).toBeGreaterThan(from + 60_000);
    expect(credit.asked(f.numbers[0] ?? "")).toBe(0);
    // Refused, and known to be: nothing of it is in doubt.
    expect(await row(f.tasks[0])).toMatchObject({
      status: "attention",
      reason: "recipient",
      unknownOutcome: false,
    });
  });

  it("is judged anew when the API before this one sent it again", async () => {
    const f = await fixture(2);
    const credit = fakeCredit();
    await stuck(f, credit);
    // That one takes it back into the line and knows no set_aside_at.
    await env.DB.batch([
      env.DB.prepare("UPDATE merchants SET active_task_id=? WHERE id=?").bind(
        f.tasks[0] ?? "",
        f.merchantId,
      ),
      env.DB.prepare(
        "UPDATE payment_tasks SET next_query_at=?1,next_run_at=?1 WHERE id=?2",
      ).bind(now, f.tasks[0] ?? ""),
    ]);
    expect(await standsAside(f.tasks[0])).toBe(true);
    credit.query("timeout");
    now += 1;
    await cycle(f, credit);
    expect(await standsAside(f.tasks[0])).toBe(false);
    expect((await merchant(f)).activeTaskId).toBe(f.tasks[0]);
    expect(credit.sends()).toHaveLength(1);
    credit.query("truth");
    await until(f, credit, () => standsAside(f.tasks[0]));
    credit.send("ok");
    await until(f, credit, () => credit.paid.includes(f.numbers[1] ?? ""));
  });

  it("does not wait at a payment that has ended", async () => {
    const f = await fixture(2);
    const credit = fakeCredit();
    await env.DB.batch([
      env.DB.prepare(
        "UPDATE payment_tasks SET status='failed',reason='funds',send_block_reason='funds',next_action='none' WHERE id=?",
      ).bind(f.tasks[0] ?? ""),
      env.DB.prepare(
        "UPDATE merchants SET active_task_id=?,paused_reason='unknown' WHERE id=?",
      ).bind(f.tasks[0] ?? "", f.merchantId),
    ]);
    const first = await cycle(f, credit);
    expect(first.processed).toBe(false);
    expect(first.nextRunAt).toBeLessThanOrEqual(now);
    expect(await merchant(f)).toMatchObject({
      activeTaskId: null,
      pausedReason: null,
    });
    await until(f, credit, () => credit.paid.includes(f.numbers[1] ?? ""));
  });

  it("is 已发放 when its order is found after all, and is never sent again", async () => {
    const f = await fixture(2);
    const credit = fakeCredit();
    await stuck(f, credit);
    await until(f, credit, () => credit.paid.includes(f.numbers[1] ?? ""));
    credit.paid.push(f.numbers[0] ?? "");
    credit.send("ok");
    await until(
      f,
      credit,
      async () => (await row(f.tasks[0])).status === "confirmed",
    );
    expect(await row(f.tasks[0])).toMatchObject({
      unknownOutcome: false,
      setAsideAt: null,
    });
    const from = now;
    while (now < from + 24 * HOUR && (await step(f, credit)));
    expect(credit.sends()).toEqual(f.numbers);
    expect(await merchant(f)).toMatchObject({
      activeTaskId: null,
      leaseToken: null,
    });
  });

  it("is looked up beside one that waits for funds, which stays where it was", async () => {
    const f = await fixture(2);
    const credit = fakeCredit();
    await stuck(f, credit);
    credit.send("funds");
    await until(f, credit, () => credit.sends().includes(f.numbers[1] ?? ""));
    const held = await merchant(f);
    expect(held).toMatchObject({
      activeTaskId: f.tasks[1],
      pausedReason: "funds",
    });
    const [no] = f.numbers;
    const asked = credit.asked(no ?? "");
    const sends = credit.sends().length;
    await env.DB.prepare(
      "UPDATE payment_tasks SET next_query_at=?1,next_run_at=?1 WHERE id=?2",
    )
      .bind(now, f.tasks[0])
      .run();
    now += 1;
    await cycle(f, credit);
    expect(credit.asked(no ?? "")).toBe(asked + 1);
    expect(credit.sends()).toHaveLength(sends);
    expect(await merchant(f)).toMatchObject({
      activeTaskId: f.tasks[1],
      pausedReason: "funds",
      updatedAt: held.updatedAt,
      leaseToken: null,
      leaseUntil: null,
    });
    // An order that does not match is the 站长's to see, and takes nothing over.
    vi.spyOn(credit.adapter, "query").mockResolvedValueOnce({
      kind: "conflict",
    });
    await env.DB.prepare(
      "UPDATE payment_tasks SET next_query_at=?1,next_run_at=?1 WHERE id=?2",
    )
      .bind(now, f.tasks[0])
      .run();
    now += 1;
    await cycle(f, credit);
    expect(await row(f.tasks[0])).toMatchObject({
      status: "attention",
      setAsideAt: null,
    });
    expect((await merchant(f)).activeTaskId).toBe(f.tasks[1]);
    credit.send("ok");
    await until(
      f,
      credit,
      async () => (await row(f.tasks[1])).status === "confirmed",
    );
  });

  it("is not sent again while another's result is unknown", async () => {
    const f = await fixture(3);
    const credit = fakeCredit();
    const [first, second, third] = f.numbers;
    credit.send((no) => (no === first ? "words" : "timeout"));
    credit.query((no) => (no === first ? "truth" : "timeout"));
    await until(f, credit, () => credit.sends().includes(second ?? ""));
    const from = now;
    while (now < from + 5 * HOUR) await step(f, credit);
    // Its five minutes are long over: it waits until the other's is known.
    expect(credit.sends().filter((no) => no === first)).toHaveLength(1);
    expect((await merchant(f)).activeTaskId).toBe(f.tasks[1]);
    credit.query("truth");
    credit.send("ok");
    await until(f, credit, () => credit.paid.length === 3);
    expect([...credit.paid].sort()).toEqual([first, second, third].sort());
  });

  it("looks first, and sends nothing, when the process is lost over it", async () => {
    const f = await fixture(3);
    const credit = fakeCredit();
    const [first] = f.numbers;
    credit.send((no) => (no === first ? "words" : "ok"));
    credit.query("truth");
    await until(f, credit, () => standsAside(f.tasks[0]));
    await env.DB.prepare(
      "UPDATE payment_tasks SET next_run_at=? WHERE id IN (?,?)",
    )
      .bind(now + 24 * HOUR, f.tasks[1] ?? "", f.tasks[2] ?? "")
      .run();
    // Lost over a lookup of it.
    const lost = async (operation: "send" | "query") => {
      await until(f, credit, async () => {
        const due = await realMerchantNextDue(f.bindings, f.merchantId);
        const next = await row(f.tasks[0]);
        if (next.nextAction !== operation) return false;
        now = Math.max(now + 1, due ?? now);
        return true;
      });
      const answer = credit.hang();
      const before = credit.log.length;
      const left = cycle(f, credit);
      await vi.waitFor(() => expect(credit.log.length).toBe(before + 1));
      expect(credit.log.at(-1)).toMatchObject({ operation, no: first });
      // Its lease is not over: nobody else asks anything.
      now += 10_000;
      expect((await cycle(f, credit)).processed).toBe(false);
      expect(credit.log).toHaveLength(before + 1);
      now += 21_000;
      credit.send("ok");
      credit.query("throttled");
      await until(f, credit, () => credit.log.length > before + 1);
      expect(credit.log.at(-1)).toMatchObject({
        operation: "query",
        no: first,
      });
      const kept = await row(f.tasks[0]);
      // The answer that comes after all changes nothing.
      answer();
      await left;
      expect(await row(f.tasks[0])).toEqual(kept);
      expect(
        (
          await env.DB.prepare(
            "SELECT COUNT(*) AS open FROM payment_attempts WHERE task_id=? AND finished_at IS NULL",
          )
            .bind(f.tasks[0])
            .first<{ open: number }>()
        )?.open,
      ).toBe(0);
      return kept;
    };
    const sends = credit.sends().length;
    expect((await lost("query")).setAsideAt).not.toBeNull();
    expect((await merchant(f)).activeTaskId).toBeNull();
    expect(credit.sends()).toHaveLength(sends);
    // Lost over the send that follows: it holds the line, and is looked up.
    credit.send("words");
    credit.query("truth");
    expect(await lost("send")).toMatchObject({
      setAsideAt: null,
      unknownOutcome: true,
    });
    expect((await merchant(f)).activeTaskId).toBe(f.tasks[0]);
    expect(credit.sends()).toHaveLength(sends + 1);
  });

  // Two of the merchant's steps at once, each slower than a lease lasts.
  it("leaves the turn of another payment's lost send alone, so that its result stays unknown", async () => {
    const f = await fixture(2);
    const credit = fakeCredit();
    const [, second] = f.numbers;
    await stuck(f, credit);
    const send = await slowly(f, credit);
    now += 31_000;
    await dueNow(f.tasks[0]);
    const beside = await slowly(f, credit);
    // Paid, and nobody hears of it.
    credit.send("lost");
    const before = credit.log.length;
    const answer = credit.hang();
    send.go();
    await vi.waitFor(() => expect(credit.log).toHaveLength(before + 1));
    expect(credit.log.at(-1)).toMatchObject({ operation: "send", no: second });
    beside.go();
    await beside.over;
    answer();
    await send.over;
    expect(await row(f.tasks[1])).toMatchObject({ unknownOutcome: true });
    expect(await leftOpen()).toBe(0);
    credit.send("recipient");
    await until(
      f,
      credit,
      async () => (await row(f.tasks[1])).status === "confirmed",
    );
    expect(credit.paid).toEqual([second]);
  });

  it("keeps its own turn from the line, so that no lookup of it stays open", async () => {
    const f = await fixture(2);
    const credit = fakeCredit();
    await stuck(f, credit);
    credit.send("timeout");
    credit.query("timeout");
    await until(f, credit, () => credit.sends().includes(f.numbers[1] ?? ""));
    now += 1;
    await dueNow(f.tasks[0]);
    await env.DB.prepare(
      "UPDATE payment_tasks SET next_query_at=?1,next_run_at=?1 WHERE id=?2",
    )
      .bind(now + 20_000, f.tasks[1] ?? "")
      .run();
    const beside = await slowly(f, credit);
    now += 31_000;
    const line = await slowly(f, credit);
    const before = credit.log.length;
    const answer = credit.hang();
    beside.go();
    await vi.waitFor(() => expect(credit.log).toHaveLength(before + 1));
    expect(credit.log.at(-1)?.no).toBe(f.numbers[0]);
    line.go();
    await line.over;
    answer();
    await beside.over;
    expect(await leftOpen()).toBe(0);
    expect((await merchant(f)).activeTaskId).toBe(f.tasks[1]);
  });

  it("goes on past a turn that belongs to no payment here, and closes a lookup of its own left open", async () => {
    const f = await fixture(2);
    const credit = fakeCredit();
    await stuck(f, credit);
    // As the code before this one leaves them, taken back in the middle of it.
    await env.DB.batch([
      env.DB.prepare(
        "UPDATE merchants SET lease_token='gone',lease_until=? WHERE id=?",
      ).bind(now - 1, f.merchantId),
      env.DB.prepare(
        "INSERT INTO payment_attempts(id,task_id,token,operation,purpose,outcome,credential_version,started_at) VALUES('left',?,'left','query','recovery','started',1,?)",
      ).bind(f.tasks[0] ?? "", now - MINUTE),
    ]);
    credit.send("ok");
    await until(
      f,
      credit,
      async () => (await row(f.tasks[1])).status === "confirmed",
    );
    await dueNow(f.tasks[0]);
    now += 1;
    await cycle(f, credit);
    expect(await leftOpen()).toBe(0);
    expect(await merchant(f)).toMatchObject({
      leaseToken: null,
      activeTaskId: null,
    });
  });

  it("steps aside for good when it was made for a Client ID the merchant no longer has", async () => {
    const f = await fixture(2);
    const credit = fakeCredit();
    credit.send("timeout");
    await cycle(f, credit);
    // As payments/configuration.ts leaves it: the old one stays its own.
    const next = `aside_${crypto.randomUUID()}`;
    await env.DB.batch([
      env.DB.prepare(
        "INSERT INTO merchant_client_ids(client_id,merchant_id,created_at) VALUES(?,?,?)",
      ).bind(next, f.merchantId, now),
      env.DB.prepare(
        "UPDATE merchants SET client_id=?,credential_version=2,version=version+1 WHERE id=?",
      ).bind(next, f.merchantId),
      env.DB.prepare(
        "INSERT INTO merchant_credentials(id,merchant_id,version,ciphertext,verification_status,verification_checked_at,created_at,client_id) SELECT ?,merchant_id,2,?,'passed',?,?,? FROM merchant_credentials WHERE merchant_id=?",
      ).bind(
        crypto.randomUUID(),
        await encryptString(
          "isolated-test-secret",
          env,
          `merchant:${f.merchantId}:credential:2`,
        ),
        now,
        now,
        next,
        f.merchantId,
      ),
    ]);
    credit.send("ok");
    await until(f, credit, () => standsAside(f.tasks[0]));
    await until(f, credit, () => credit.paid.includes(f.numbers[1] ?? ""));
    expect(credit.sends()).toEqual(f.numbers);
    await until(
      f,
      credit,
      async () => (await row(f.tasks[1])).status === "confirmed",
    );
    // Looked up with the old one's key: the new one's is not what it waits for.
    await env.DB.prepare(
      "UPDATE merchant_credentials SET verification_status='rejected' WHERE merchant_id=? AND version=2",
    )
      .bind(f.merchantId)
      .run();
    expect(
      (await merchantStates(f.bindings, [f.merchantId], now)).get(f.merchantId),
    ).toMatchObject({ stop: null, frontId: null, aside: 1 });
    expect(
      paymentHold(
        {
          id: f.tasks[0] ?? "",
          status: "reconciling",
          reason: null,
          unknownOutcome: true,
          aside: true,
          otherApp: true,
          amountMinor: 10,
        },
        {
          stop: {
            by: "credentials",
            paymentId: null,
            since: null,
            until: null,
          },
          frontId: null,
          aside: 1,
          quota: undefined,
          sending: true,
        },
      ),
    ).toBeUndefined();
    const asked = credit.asked(f.numbers[0] ?? "");
    await step(f, credit);
    expect(credit.asked(f.numbers[0] ?? "")).toBe(asked + 1);
  });

  it("is in nobody's place, front payment or funds wait", async () => {
    const f = await fixture(4);
    const credit = fakeCredit();
    await stuck(f, credit);
    const [aside, second, third] = f.tasks;
    expect((await paymentLine(f.bindings, second ?? "", now))?.ahead).toBe(0);
    expect((await paymentLine(f.bindings, third ?? "", now))?.ahead).toBe(1);
    // Looked up over and over by then, which is not the line standing still.
    await env.DB.prepare(
      "UPDATE payment_tasks SET query_backoff_count=40 WHERE id=?",
    )
      .bind(aside ?? "")
      .run();
    const { places, stalled } = await linePlaces(f.bindings, f.activityId, now);
    expect([...places.values()].sort()).toEqual([0, 1, 2]);
    expect(stalled).toBe(false);

    const state = (await merchantStates(f.bindings, [f.merchantId], now)).get(
      f.merchantId,
    );
    expect(state).toMatchObject({ stop: null, frontId: second, aside: 1 });
    expect(
      (await merchantDetail(f.bindings, f.merchantId)).merchant,
    ).toMatchObject({
      aside: 1,
      open: 4,
      stop: null,
    });
    expect(
      (await paymentDetail(f.bindings, second ?? "", undefined)).payment.hold,
    ).toBeUndefined();
    expect(
      (await paymentDetail(f.bindings, aside ?? "", undefined)).payment.hold,
    ).toBeUndefined();
    // Nor is it held by another that does hold the line.
    const held = (id: string | undefined, aside: boolean) =>
      paymentHold(
        {
          id: id ?? "",
          status: aside ? "reconciling" : "pending",
          reason: null,
          unknownOutcome: aside,
          aside,
          otherApp: false,
          amountMinor: 10,
        },
        state && {
          ...state,
          stop: {
            by: "unknown",
            paymentId: second ?? "",
            since: now,
            until: null,
          },
        },
      );
    expect(held(aside, true)).toBeUndefined();
    expect(held(third, false)).toMatchObject({
      by: "unknown",
      paymentId: second,
    });

    // 余额不足 from the second on: the wait counts from it, and is over with
    // the last one that waits for funds.
    credit.send("funds");
    await until(f, credit, () => credit.sends().includes(f.numbers[1] ?? ""));
    await sweepFundsWaits(f.bindings, now);
    // Three wait for that, 0.10 each; the one aside does not.
    expect(
      await env.DB.prepare(OVERVIEW_QUERIES.line)
        .bind(now, now)
        .first<Record<string, number>>(),
    ).toMatchObject({ payments: 4, fundsMerchants: 1, fundsPayments: 3 });
    await env.DB.prepare("DELETE FROM notifications").run();
    await noticePayoutWaiting(f.bindings, f.merchantId, 1);
    const told = JSON.stringify(
      (await env.DB.prepare("SELECT * FROM notifications").all()).results,
    );
    expect(told).toContain("0.30");
    expect(told).toContain("3 笔");
    expect((await merchant(f)).fundsWaitSince).toBe(
      (await row(second)).createdAt,
    );
    await env.DB.prepare(
      "UPDATE payment_tasks SET status='failed',reason='funds',send_block_reason='funds',next_action='none' WHERE id IN (?,?,?)",
    )
      .bind(...f.tasks.slice(1))
      .run();
    await sweepFundsWaits(f.bindings, now);
    expect((await merchant(f)).fundsWaitSince).toBeNull();
  });

  it("is looked up on a day whose limit holds everything else", async () => {
    const f = await fixture(2);
    const credit = fakeCredit();
    await stuck(f, credit);
    await env.DB.prepare(
      "UPDATE merchants SET quota_until=?,quota_below=1,quota_refusals=9 WHERE id=?",
    )
      .bind(now + 5 * HOUR, f.merchantId)
      .run();
    const asked = credit.asked(f.numbers[0] ?? "");
    const sends = credit.sends().length;
    const from = now;
    while (now < from + 4 * HOUR) await step(f, credit);
    expect(credit.asked(f.numbers[0] ?? "")).toBeGreaterThan(asked + 3);
    expect(credit.sends()).toHaveLength(sends);
    // The sweep finds it too, should the merchant's own alarm be lost.
    now = (await row(f.tasks[0])).nextRunAt + 1;
    vi.spyOn(env.PAYMENT_QUEUE, "send").mockResolvedValue({
      metadata: { metrics: { backlogCount: 0, backlogBytes: 0 } },
    });
    expect(await sweepPayments(f.bindings)).toBe(1);
    now = from + 5 * HOUR;
    await until(f, credit, () => credit.paid.includes(f.numbers[1] ?? ""));
  });

  it("is looked up on such a day though it is to be sent next", async () => {
    const f = await fixture(1);
    const credit = fakeCredit();
    const [no] = f.numbers;
    credit.send("timeout");
    await cycle(f, credit);
    await sentOften(f.tasks[0]);
    await until(f, credit, () => standsAside(f.tasks[0]));
    expect(await row(f.tasks[0])).toMatchObject({ nextAction: "send" });
    await env.DB.prepare(
      "UPDATE merchants SET quota_until=?,quota_below=1,quota_refusals=9 WHERE id=?",
    )
      .bind(now + 12 * HOUR, f.merchantId)
      .run();
    const from = now;
    const asked = credit.asked(no ?? "");
    const sends = credit.sends().length;
    while (now < from + 2 * HOUR) await step(f, credit);
    expect(credit.asked(no ?? "")).toBeGreaterThan(asked + 10);
    expect(credit.sends()).toHaveLength(sends);
    // The sweep finds it too, should the merchant's own alarm be lost.
    vi.spyOn(env.PAYMENT_QUEUE, "send").mockResolvedValue({
      metadata: { metrics: { backlogCount: 0, backlogBytes: 0 } },
    });
    now += HOUR;
    expect(await sweepPayments(f.bindings)).toBe(1);
    // Paid after all by the send that was never answered.
    credit.paid.push(no ?? "");
    await until(
      f,
      credit,
      async () => (await row(f.tasks[0])).status === "confirmed",
    );
    expect(now).toBeLessThan(from + 4 * HOUR);
  });

  it("lets a smaller one go when it was refused for the day's limit, its result unknown", async () => {
    const f = await fixture(2, 5);
    const credit = fakeCredit();
    const [first, second] = f.numbers;
    credit.send("timeout");
    await cycle(f, credit);
    credit.send((no) => (no === first ? "quota" : "ok"));
    await until(f, credit, () => credit.paid.includes(second ?? ""));
    expect(await row(f.tasks[0])).toMatchObject({
      status: "reconciling",
      sendBlockReason: "quota",
      unknownOutcome: true,
    });
    expect(await standsAside(f.tasks[0])).toBe(true);
    await until(
      f,
      credit,
      async () => (await row(f.tasks[1])).status === "confirmed",
    );
    // Only that one is left: nothing waits for the day to turn.
    expect((await merchant(f)).quotaUntil).toBeGreaterThan(now);
    expect(
      (await merchantStates(f.bindings, [f.merchantId], now)).get(f.merchantId),
    ).toMatchObject({ stop: null, frontId: null, aside: 1 });
    expect(
      await env.DB.prepare(OVERVIEW_QUERIES.line).bind(now, now).first(),
    ).toMatchObject({ payments: 1, quotaMerchants: 0, quotaPayments: 0 });
  });

  it("is not counted in 奖励发放暂停 for the day's limit", async () => {
    const f = await fixture(3);
    const credit = fakeCredit();
    await stuck(f, credit);
    credit.send("quota");
    await until(f, credit, () => credit.sends().includes(f.numbers[1] ?? ""));
    await noticePayoutStuck(f.bindings, f.tasks[1] ?? "");
    const told = JSON.stringify(
      (await env.DB.prepare("SELECT * FROM notifications").all()).results,
    );
    expect(told).toContain("已有 2 人领取");
  });

  it("leaves a merchant with nothing else waiting for no funds", async () => {
    const f = await fixture(1);
    const credit = fakeCredit();
    await stuck(f, credit);
    // Its wait ends with the next sweep (funds-stop.ts): until then too.
    await env.DB.prepare("UPDATE merchants SET funds_wait_since=? WHERE id=?")
      .bind(now - HOUR, f.merchantId)
      .run();
    expect(
      await env.DB.prepare(OVERVIEW_QUERIES.line).bind(now, now).first(),
    ).toMatchObject({
      payments: 1,
      fundsMerchants: 0,
      fundsPayments: 0,
      fundsSince: null,
    });
    expect(
      (await merchantStates(f.bindings, [f.merchantId], now)).get(f.merchantId),
    ).toMatchObject({ stop: null, aside: 1 });
  });

  it("waits for the merchant's key like every other, also with nothing else left", async () => {
    const f = await fixture(2);
    const credit = fakeCredit();
    await stuck(f, credit);
    const states = async () =>
      (await merchantStates(f.bindings, [f.merchantId], now)).get(f.merchantId);
    const hold = async (id: string | undefined) =>
      (await paymentDetail(f.bindings, id ?? "", undefined)).payment.hold;
    await env.DB.prepare(
      "UPDATE merchant_credentials SET verification_status='rejected' WHERE merchant_id=?",
    )
      .bind(f.merchantId)
      .run();
    expect(await states()).toMatchObject({
      stop: { by: "credentials", paymentId: f.tasks[1] },
      aside: 1,
    });
    for (const id of f.tasks)
      expect(await hold(id)).toMatchObject({ by: "credentials" });
    await env.DB.prepare(
      "UPDATE payment_tasks SET status='failed',reason='funds',send_block_reason='funds',next_action='none' WHERE id=?",
    )
      .bind(f.tasks[1] ?? "")
      .run();
    expect(await states()).toMatchObject({
      stop: { by: "credentials", paymentId: null },
      frontId: null,
    });
    expect(await hold(f.tasks[0])).toMatchObject({
      by: "credentials",
      paymentId: null,
    });
  });

  it("goes out again only as the day's limit lets it", async () => {
    const f = await fixture(1);
    const credit = fakeCredit();
    credit.send("words");
    await until(f, credit, () => standsAside(f.tasks[0]));
    const until5 = now + 5 * HOUR;
    await env.DB.prepare(
      "UPDATE merchants SET quota_until=?,quota_below=1,quota_refusals=9 WHERE id=?",
    )
      .bind(until5, f.merchantId)
      .run();
    credit.send("ok");
    await until(f, credit, () => credit.paid.length === 1, 200);
    expect(now).toBeGreaterThanOrEqual(until5);
    expect(now).toBeLessThan(until5 + MINUTE);
  });

  it("is not in 要处理 while the day's limit keeps back a send the site makes by itself", async () => {
    const f = await fixture(2);
    const credit = fakeCredit();
    const [id, next] = f.tasks;
    credit.send((no) => (no === f.numbers[0] ? "words" : "quota"));
    await until(f, credit, async () => (await row(next)).reason === "quota");
    const first = (await row(id)).firstSendAt ?? 0;
    const resumes = (await merchant(f)).quotaUntil ?? 0;
    expect(resumes).toBeGreaterThan(now);
    const passes = (so: () => boolean | Promise<boolean>) =>
      toldBefore(f, credit, id, so);
    expect(await passes(() => now > first + 3 * HOUR)).toBeNull();
    // Unknown for over three hours all the same, and found as that.
    const stuck = await listPayments(f.bindings, { anomaly: "stuck" });
    expect(stuck.items.map((item) => item.id)).toEqual([id]);
    expect(await passes(() => now > resumes - HOUR)).toBeNull();
    expect(credit.sends().filter((no) => no === f.numbers[0])).toHaveLength(1);
    // Nor while a request about it is on its way, whichever it is.
    for (const operation of ["query", "send"]) {
      for (let round = 0; round < 20; round++) {
        now = Math.max(
          now + 1,
          (await realMerchantNextDue(f.bindings, f.merchantId)) ?? now,
        );
        const asked = credit.log.length;
        const release = credit.hang();
        const over = cycle(f, credit);
        await vi.waitFor(() => expect(credit.log.length).toBe(asked + 1));
        expect(await forAdmin(f)).toEqual([]);
        release();
        await over;
        const last = credit.log.at(-1);
        if (last?.no === f.numbers[0] && last?.operation === operation) break;
        expect(round).toBeLessThan(19);
      }
    }
    credit.send("ok");
    expect(
      await passes(async () => (await row(id)).status === "confirmed"),
    ).toBeNull();
    expect(credit.paid).toContain(f.numbers[0]);
  }, 60_000);

  it("says how it goes again, and when, as the site then does it", async () => {
    const f = await fixture(2);
    const credit = fakeCredit();
    const [id, next] = f.tasks;
    const sent = () => credit.sends().filter((no) => no === f.numbers[0]);
    const resend = () => resendOf(f, id);
    expect(await resend()).toBeNull();
    credit.send("words");
    await cycle(f, credit);
    // Five minutes after it was refused, before and after the first lookup.
    const due = now + 5 * MINUTE;
    expect(await resend()).toEqual(refusedUntil(due));
    await until(f, credit, () => standsAside(id));
    expect(await resend()).toEqual(refusedUntil(due));
    // The day's limit is reached meanwhile: not before the next day then.
    credit.send("quota");
    await until(f, credit, async () => (await row(next)).reason === "quota");
    const resumes = (await merchant(f)).quotaUntil ?? 0;
    expect(resumes).toBeGreaterThan(due);
    for (; now < resumes - HOUR; await step(f, credit))
      expect(await resend()).toEqual(refusedUntil(resumes));
    expect(sent()).toHaveLength(1);
    // Then it goes, and while that is on its way nobody knows.
    credit.send("words");
    for (let round = 0; sent().length < 2; round++) {
      now = Math.max(
        now + 1,
        (await realMerchantNextDue(f.bindings, f.merchantId)) ?? now,
      );
      const asked = credit.log.length;
      const release = credit.hang();
      const over = cycle(f, credit);
      await vi.waitFor(() => expect(credit.log.length).toBe(asked + 1));
      if (sent().length === 2)
        expect(await resend()).toMatchObject({ after: "unknown" });
      release();
      await over;
      expect(round).toBeLessThan(200);
    }
    expect(now).toBeGreaterThanOrEqual(resumes);
    expect(now).toBeLessThan(resumes + 10 * MINUTE);
    expect(await resend()).toEqual(refusedUntil(now + 30 * MINUTE));
    credit.send("ok");
    await until(
      f,
      credit,
      async () => (await row(id)).orderObservedAt !== null,
      200,
    );
    // Taken, if not confirmed yet: it is never sent again.
    expect(await resend()).toBeNull();
    await until(f, credit, async () => (await row(id)).status === "confirmed");
    expect(await resend()).toBeNull();
  });

  it.each([
    ["timeout", { after: "unknown" }],
    ["down", { after: "unknown" }],
    ["forbidden", null],
  ] as const)(
    "says of a send answered so whether it goes again (%s)",
    async (answer, expected) => {
      const f = await fixture(1);
      const credit = fakeCredit();
      credit.send(answer);
      await cycle(f, credit);
      const resend = await resendOf(f, f.tasks[0]);
      if (expected) expect(resend).toMatchObject(expected);
      else expect(resend).toBeNull();
    },
  );

  it("is not said to be refused while a send before that may have been taken", async () => {
    const f = await fixture(1);
    const credit = fakeCredit();
    const [id] = f.tasks;
    credit.send("timeout");
    credit.query("timeout");
    await cycle(f, credit);
    credit.send("words");
    await until(f, credit, () => credit.sends().length === 2);
    const due = now + 5 * MINUTE;
    expect(await resendOf(f, id)).toMatchObject({ after: "unknown" });
    await step(f, credit);
    expect(await resendOf(f, id)).toMatchObject({ after: "unknown" });
    // Credit answers a lookup at last: there is no order of either.
    credit.query("truth");
    await until(f, credit, () => credit.log.at(-1)?.found === false);
    expect(await resendOf(f, id)).toEqual(refusedUntil(due));
    // It asks for no more lookups for a while, and each send needs one.
    const later = now + HOUR;
    await env.DB.prepare(
      "UPDATE payment_tasks SET query_retry_after_at=? WHERE id=?",
    )
      .bind(later, id)
      .run();
    expect(await resendOf(f, id)).toEqual(refusedUntil(later));
  });

  it("is in 要处理 in three hours when it goes only once its sender adds funds, its result unknown", async () => {
    const f = await fixture(1);
    const credit = fakeCredit();
    const [id] = f.tasks;
    credit.send("timeout");
    await cycle(f, credit);
    credit.send("funds");
    await until(f, credit, () => credit.sends().length === 2);
    const first = (await row(id)).firstSendAt ?? 0;
    const funds = { after: "refused", needsFunds: true, at: null };
    expect(await resendOf(f, id)).toEqual(funds);
    const told = await toldBefore(f, credit, id, () => false);
    expect(told).toBeGreaterThan(first + 3 * HOUR);
    expect(told).toBeLessThan(first + 4 * HOUR);
    // And stays there, sent again and again meanwhile.
    for (
      const sends = credit.sends().length;
      credit.sends().length < sends + 3;
    ) {
      await step(f, credit);
      expect(await forAdmin(f)).toEqual([id]);
      expect(await resendOf(f, id)).toEqual(funds);
    }
  });

  it("says it waits for funds while the payment the merchant is at does", async () => {
    const f = await fixture(2);
    const credit = fakeCredit();
    const [id, next] = f.tasks;
    credit.send("words");
    await until(f, credit, () => standsAside(id));
    expect(await resendOf(f, id)).toMatchObject({ needsFunds: false });
    credit.send("funds");
    await until(f, credit, () => credit.sends().includes(f.numbers[1] ?? ""));
    const from = now;
    const sends = () => credit.sends().filter((no) => no === f.numbers[0]);
    const sent = sends().length;
    while (now < from + 5 * HOUR) {
      expect(await resendOf(f, id)).toEqual({
        after: "refused",
        needsFunds: true,
        at: null,
      });
      // The author is told of the other one: nothing here for the 站长.
      expect(await forAdmin(f)).toEqual([]);
      await step(f, credit);
    }
    expect(sends()).toHaveLength(sent);
    credit.send("ok");
    await until(
      f,
      credit,
      async () => (await row(next)).status === "confirmed",
    );
    expect(await resendOf(f, id)).toMatchObject({ needsFunds: false });
  });

  it("is not in 要处理 for the hours before its result was unknown", async () => {
    const f = await fixture(2);
    const credit = fakeCredit();
    const [id] = f.tasks;
    // Refused for the day's limit, so known not to be paid; the next day in
    // unknown words, and the limit is reached again.
    credit.send("quota");
    await until(f, credit, () => credit.sends().length > 0);
    const first = (await row(id)).firstSendAt ?? 0;
    expect((await row(id)).unknownOutcome).toBe(false);
    credit.send((no) => (no === f.numbers[0] ? "words" : "quota"));
    await until(f, credit, async () => (await row(id)).unknownOutcome, 200);
    await until(
      f,
      credit,
      async () => ((await merchant(f)).quotaUntil ?? 0) > now,
      200,
    );
    const resumes = (await merchant(f)).quotaUntil ?? 0;
    expect(resumes).toBeGreaterThan(first + 30 * HOUR);
    credit.send("ok");
    expect(
      await toldBefore(
        f,
        credit,
        id,
        async () => (await row(id)).status === "confirmed",
      ),
    ).toBeNull();
    expect(now).toBeGreaterThan(first + 30 * HOUR);
  });

  it("is in 要处理 once the site has sent it as often as it does, the day's limit or not", async () => {
    const f = await fixture(2);
    const credit = fakeCredit();
    const sent = () => credit.sends().filter((no) => no === f.numbers[0]);
    credit.send((no) => (no === f.numbers[0] ? "words" : "quota"));
    await until(
      f,
      credit,
      async () => (await row(f.tasks[1])).reason === "quota",
    );
    expect(sent()).toHaveLength(1);
    credit.send((no) => (no === f.numbers[0] ? "words" : "ok"));
    expect(await toldBefore(f, credit, f.tasks[0], () => false)).toBe(now);
    expect(sent()).toHaveLength(4);
    expect((await row(f.tasks[0])).sendBlockReason).toBe("http");
  }, 60_000);

  it.each([
    ["forbidden", "truth"],
    ["timeout", "truth"],
    // Never looked up, so never sent again either.
    ["timeout", "throttled"],
  ] as const)(
    "is in 要处理 three hours on when the site never sends it again, or Credit never answers (%s, %s)",
    async (answer, lookup) => {
      const f = await fixture(1);
      const credit = fakeCredit();
      credit.send(answer);
      credit.query(lookup);
      await cycle(f, credit);
      const first = (await row(f.tasks[0])).firstSendAt ?? 0;
      const told = await toldBefore(f, credit, f.tasks[0], () => false);
      expect(told).toBeGreaterThan(first + 3 * HOUR);
      expect(told).toBeLessThan(first + 4 * HOUR);
    },
  );

  it("is in 要处理 when its next send cannot be made, or waits for too long", async () => {
    const f = await fixture(1);
    const credit = fakeCredit();
    const [id] = f.tasks;
    credit.send("words");
    await until(f, credit, () => standsAside(id));
    await env.DB.prepare(
      "UPDATE merchants SET quota_until=?,quota_below=1,quota_refusals=9 WHERE id=?",
    )
      .bind(now + 90 * HOUR, f.merchantId)
      .run();
    const first = (await row(id)).firstSendAt ?? 0;
    const passes = (so: () => boolean) => toldBefore(f, credit, id, so);
    expect(await passes(() => now > first + 5 * HOUR)).toBeNull();
    // Its merchant's key is refused.
    const key = (status: string) =>
      env.DB.prepare(
        "UPDATE merchant_credentials SET verification_status=? WHERE merchant_id=?",
      )
        .bind(status, f.merchantId)
        .run();
    await key("rejected");
    expect(await forAdmin(f)).toEqual([id]);
    await key("passed");
    expect(await forAdmin(f)).toEqual([]);
    // Real payments are switched off: three hours after it was to go.
    const real = (on: number) =>
      env.DB.prepare(
        "UPDATE platform_controls SET version=version+1,allow_real_send=?,updated_at=? WHERE id='global'",
      )
        .bind(on, now)
        .run();
    await real(0);
    const off = now;
    const told = await passes(() => now > off + 5 * HOUR);
    expect(told).toBeGreaterThan(off + 2 * HOUR);
    await real(1);
    await step(f, credit);
    await step(f, credit);
    expect(await forAdmin(f)).toEqual([]);
    // And a day and six hours after its first send, whatever it waits for.
    expect(await passes(() => false)).toBeGreaterThan(first + 30 * HOUR - 1);
    expect(now).toBeLessThan(first + 31 * HOUR);
    expect(credit.sends()).toHaveLength(1);
  }, 60_000);

  // Whatever Credit answers, whenever the process is lost, and however slow
  // another step beside this one is.
  it.each([1, 2, 3, 4])(
    "pays each 业务号 at most once, a lookup before every other send (%i)",
    async (seed) => {
      let state = seed * 2_654_435_761;
      const random = () => {
        // mulberry32
        state = (state + 0x6d2b79f5) | 0;
        let t = Math.imul(state ^ (state >>> 15), 1 | state);
        t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
        return ((t ^ (t >>> 14)) >>> 0) / 4_294_967_296;
      };
      const pick = <T>(from: readonly T[]) =>
        from[Math.floor(random() * from.length)] as T;
      const f = await fixture(6);
      const credit = fakeCredit();
      credit.send(() =>
        pick([
          "ok",
          "ok",
          "lost",
          "timeout",
          "timeout",
          "down",
          "recipient",
          "words",
          "forbidden",
          "throttled",
          "quota",
          "funds",
        ]),
      );
      credit.query(() =>
        pick(["truth", "truth", "truth", "timeout", "throttled", "down"]),
      );
      const checked = async () => {
        expect(new Set(credit.paid).size).toBe(credit.paid.length);
        for (const no of f.numbers) {
          let lookedUp = true;
          let found = false;
          for (const one of credit.log.filter((entry) => entry.no === no))
            if (one.operation === "query") {
              lookedUp = true;
              found ||= one.found === true;
            } else {
              expect({ lookedUp, found }).toEqual({
                lookedUp: true,
                found: false,
              });
              lookedUp = false;
            }
        }
        const rows = await Promise.all(f.tasks.map(row));
        const aside = rows.filter((one) => one.setAsideAt !== null);
        expect(aside.length).toBeLessThanOrEqual(ASIDE_MAX);
        const { activeTaskId } = await merchant(f);
        for (const one of aside) {
          expect(one).toMatchObject({
            status: "reconciling",
            unknownOutcome: true,
          });
          expect(one.id).not.toBe(activeTaskId);
        }
        // Not one more with its result unknown than those and the one it is at.
        for (const one of rows)
          if (one.unknownOutcome && one.setAsideAt === null)
            expect(one.id).toBe(activeTaskId);
        for (const one of rows)
          if (one.status === "confirmed")
            expect(credit.paid).toContain(one.businessNo);
      };
      const late: Promise<unknown>[] = [];
      const answer: (() => void)[] = [];
      const slow: Awaited<ReturnType<typeof slowly>>[] = [];
      for (let round = 0; round < 120; round++) {
        if (random() < 0.1) slow.push(await slowly(f, credit));
        if (slow.length && random() < 0.2) {
          const one = slow.splice(Math.floor(random() * slow.length), 1)[0];
          one?.go();
          await one?.over;
        }
        if (random() < 0.12) {
          // Lost over this one; its answer comes some time later, or never.
          const due = await realMerchantNextDue(f.bindings, f.merchantId);
          if (due === null) break;
          now = Math.max(now + 1, due);
          const asked = credit.log.length;
          const release = credit.hang();
          const left = cycle(f, credit).then(release);
          await Promise.race([
            left,
            vi.waitFor(() => expect(credit.log.length).toBe(asked + 1)),
          ]);
          late.push(left);
          answer.push(release);
          now += 31_000;
        } else if (!(await step(f, credit))) break;
        if (answer.length && random() < 0.3) {
          answer.pop()?.();
          await late.pop();
        }
        if (round % 8 === 0) await checked();
      }
      for (const one of slow) {
        one.go();
        await one.over;
      }
      await checked();
      // Credit is well again: whatever may still go out does, once.
      credit.send("ok");
      credit.query("truth");
      const from = now;
      while (now < from + 72 * HOUR && (await step(f, credit)));
      await checked();
      for (const release of answer) release();
      await Promise.all(late);
      expect(await leftOpen()).toBe(0);
      for (const id of f.tasks) {
        const one = await row(id);
        if (one.status === "confirmed") continue;
        // Refused for good, or in words it does not send again for.
        expect(["recipient", "http", null]).toContain(one.sendBlockReason);
        expect(credit.paid).not.toContain(one.businessNo);
      }
    },
    60_000,
  );
});
