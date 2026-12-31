import { env, runInDurableObject } from "cloudflare:test";
import {
  type ActivityInput,
  type ClaimDetail,
  emptyActivityInput,
  type LdcMoney,
} from "@hb/contracts";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { claimActivity } from "../src/activities/claim-service";
import {
  drawAskAgainAt,
  refreshTimedDraw,
} from "../src/activities/draw-service";
import { refreshActivityLifecycle } from "../src/activities/lifecycle";
import { liveWaiting } from "../src/activities/live";
import { payoutSummary } from "../src/activities/payout-summary";
import { activityProofData } from "../src/activities/random-proof";
import {
  accountHistorySummary,
  listParticipations,
} from "../src/activities/registration-queries";
import { openScheduled, scheduleActivity } from "../src/activities/schedule";
import {
  createActivity,
  getManagedActivity,
  listActivities,
  openActivity,
  updateActivity,
} from "../src/activities/service";
import { app } from "../src/app";
import { cancelMembership } from "../src/balance/invites";
import { createDb } from "../src/db/client";
import { sessions, users } from "../src/db/schema";
import type { ApiBindings } from "../src/env";
import { settleEnded } from "../src/judge/ledger";
import { runWake } from "../src/judge/wake";
import {
  adminOverview,
  failingDay,
  failPayout,
  pointsAttention,
  pointsSystemOfHongbao,
  requeryPayout,
} from "../src/points/admin";
import { listPointsEvents } from "../src/points/events";
import { pointsDrawStop } from "../src/points/funding";
import {
  availableNow,
  committedElsewhere,
  listMyKeys,
  removeKey,
  saveKey,
} from "../src/points/keys";
import {
  type PointsPaymentRow,
  pointsPaymentView,
  resendPointsPayment,
  runPointsPayment,
  sweepPointsPayments,
  wakeActivityPoints,
  wakePointsPayments,
} from "../src/points/payments";
import {
  attentionPayouts,
  listCallRecords,
  listHongbaoPayouts,
  listHongbaoRecords,
  listPayoutRecords,
  listSenders,
  payoutTotals,
  pointsTrend,
  pointsUsage,
  searchPayouts,
  unknownPayouts,
  unsentPayouts,
} from "../src/points/records";
import { runSelfTest } from "../src/points/self-test";
import {
  createSystem,
  listOwnSystems,
  pauseSystem,
  requireSystem,
  retireSystem,
  reviewSystem,
  setRateByAdmin,
  submitSystem,
  updateSystem,
} from "../src/points/systems";
import { activityObject } from "../src/runtime/objects";
import { sha256Hex } from "../src/security/crypto";
import { advanceAttemptCooldown } from "./advance-attempt-cooldown";
import {
  check,
  actor as codeActor,
  coded,
  plus as codePlus,
  judgeRecords,
  judgeSettings,
  seal,
} from "./code-fixtures";
import { forum, miniForum } from "./mini-fixtures";

// 三方积分 (docs/third-party-points-design.md): an issuer's points paid per
// claim through its three endpoints, with no queued waits.

const origin = "https://hb.example.com";
const bindings: ApiBindings = { ...env, APP_ORIGIN: origin };
type Actor = { id: string; externalId: string; username: string };

/** One after another, past code-fixtures.ts's: of so many drawn at random, two
 * come out the same now and then. */
let nextExternalId = 2_000_000;

async function actor(): Promise<Actor> {
  const id = crypto.randomUUID();
  const externalId = String(nextExternalId++);
  const username = `p_${id.slice(0, 8)}`;
  const now = new Date();
  const db = createDb(env.DB);
  await db.insert(users).values({
    id,
    externalId,
    username,
    displayName: username,
    createdAt: now,
    updatedAt: now,
  });
  await db.insert(sessions).values({
    tokenHash: await sha256Hex(`hb.session-token.v1:${crypto.randomUUID()}`),
    userId: id,
    csrfToken: crypto.randomUUID(),
    createdAt: now,
    lastSeenAt: now,
    expiresAt: new Date(Date.now() + 3600000),
  });
  return { id, externalId, username };
}

/** A stand-in issuer keeping to protocol 1 (§3). */
class Issuer {
  step = 100;
  down = false;
  keys = new Map<string, string>();
  accounts = new Map<string, { username: string; available: number }>();
  orders = new Map<
    string,
    { from: string; tradeNo: string; amount: number; to: string }
  >();
  calls: string[] = [];
  /** Done while a call is on its way, before it is answered. */
  meanwhile?: (path: string) => Promise<unknown>;
  /** Its answers to a transfer get lost: made, and nobody is told. */
  lost = false;
  /** Calls it takes in any one second; it answers the rest 429, done nothing. */
  limit = Number.POSITIVE_INFINITY;
  taken: number[] = [];
  refused = 0;
  open(id: string, username: string, available: number, key?: string) {
    this.accounts.set(id, { username, available });
    if (key) this.keys.set(key, id);
  }
  answer(path: string, key: string, body: Record<string, unknown>) {
    const owner = this.keys.get(key);
    if (!owner) return { result: "key_invalid" };
    const account = this.accounts.get(owner);
    if (!account) return { result: "key_invalid" };
    if (path === "balance")
      return {
        result: "ok",
        account: { id: Number(owner), username: account.username },
        available: String(account.available),
      };
    const no = String(body.out_trade_no);
    if (path === "query") {
      // Only what this key's account sent (§3).
      const order = this.orders.get(no);
      return order?.from === owner
        ? {
            result: "ok",
            trade_no: order.tradeNo,
            amount: String(order.amount),
            to: { id: Number(order.to) },
          }
        : { result: "not_found" };
    }
    const amount = Number(body.amount);
    const to = String((body.to as { id: number }).id);
    const existing = this.orders.get(no);
    if (existing)
      return existing.amount === amount && existing.to === to
        ? {
            result: "ok",
            trade_no: existing.tradeNo,
            amount: String(amount),
            to: { id: Number(to) },
          }
        : { result: "conflict" };
    if (!Number.isSafeInteger(amount) || amount % this.step !== 0)
      return { result: "bad_request" };
    const recipient = this.accounts.get(to);
    if (!recipient) return { result: "no_recipient" };
    if (account.available < amount) return { result: "insufficient" };
    account.available -= amount;
    recipient.available += amount;
    const tradeNo = `S${this.orders.size + 1}`;
    this.orders.set(no, { from: owner, tradeNo, amount, to });
    return {
      result: "ok",
      trade_no: tradeNo,
      amount: String(amount),
      to: { id: Number(to) },
    };
  }
  fetch = async (input: RequestInfo | URL, init?: RequestInit) => {
    const request = new Request(input, init);
    const path = new URL(request.url).pathname.split("/").at(-1) ?? "";
    this.calls.push(path);
    if (this.down) throw new TypeError("network down");
    const now = Date.now();
    this.taken = this.taken.filter((at) => at > now - 1000);
    if (this.taken.length >= this.limit) {
      this.refused += 1;
      return new Response("Too Many Requests", { status: 429 });
    }
    this.taken.push(now);
    const key = (request.headers.get("Authorization") ?? "").replace(
      "Bearer ",
      "",
    );
    const body = (await request.json()) as Record<string, unknown>;
    await this.meanwhile?.(path);
    const answer = this.answer(path, key, body);
    if (this.lost && path === "transfer") throw new TypeError("answer lost");
    return Response.json(answer);
  };
}

let issuer: Issuer;
let owner: Actor;
let admin: Actor;
let sender: Actor;
let systemId: string;
/** test/setup.ts's: only the stand-in drand node answers. */
let guardedFetch: typeof fetch;

beforeEach(async () => {
  issuer = new Issuer();
  guardedFetch = globalThis.fetch;
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new Request(input, init).url;
    if (url.startsWith("https://stars.test/")) return issuer.fetch(input, init);
    return guardedFetch(input, init);
  }) as typeof fetch;
  for (const method of ["send", "sendBatch"] as const)
    vi.spyOn(env.PAYMENT_QUEUE, method).mockResolvedValue({
      metadata: { metrics: { backlogCount: 0, backlogBytes: 0 } },
    } as never);
  owner = await actor();
  admin = await actor();
  sender = await actor();
  await env.DB.prepare(
    "INSERT INTO balance_members (user_id,created_at) VALUES (?,?)",
  )
    .bind(owner.id, Date.now())
    .run();
  await env.DB.prepare(
    "UPDATE points_settings SET enabled=1,version=version+1 WHERE id='global'",
  ).run();
  await env.DB.prepare(
    "UPDATE points_systems SET status='retired' WHERE status<>'retired'",
  ).run();
  systemId = await systemNamed("星星");
  issuer.open(owner.externalId, owner.username, 1_000_00, "owner-test-key");
  issuer.open(sender.externalId, sender.username, 100_00, "sender-key");
});

/** One of the owner's, answered by the stand-in; its id. */
async function systemNamed(name: string) {
  const system = await createSystem(bindings, owner.id, {
    name,
    unit: "星星",
    step: 100,
    issuerName: "星星小站",
    baseUrl: "https://stars.test/hb/",
    intro: "",
    keyGuide: "",
    noRecipient: "",
    arrival: "",
    notAllowed: "",
    insufficient: "",
    keyInvalid: "",
    rate: 100,
  });
  return system.id;
}

afterEach(() => {
  globalThis.fetch = guardedFetch;
  vi.restoreAllMocks();
});

async function online() {
  const test = await runSelfTest(bindings, owner.id, systemId, {
    testKey: "owner-test-key",
    testRecipientId: Number(owner.externalId),
  });
  expect(test.passed).toBe(true);
  await submitSystem(bindings, owner.id, systemId);
  await reviewSystem(bindings, admin.id, systemId, {
    approve: true,
    note: "",
  });
  await saveKey(bindings, sender.id, systemId, "sender-key");
}

function points(money: LdcMoney): ActivityInput {
  const { rewardType: _t, ...base } = emptyActivityInput();
  return {
    ...base,
    title: "星星红包",
    rewardType: "ldc",
    funding: "points",
    merchantId: "",
    pointsSystemId: systemId,
    passwords: ["StarPassword"],
    allocation: money.mode === "random" ? "random" : "sequential",
    money,
  } satisfies ActivityInput;
}

async function opened(money: LdcMoney) {
  const saved = await createActivity(bindings, sender.id, {
    requestId: crypto.randomUUID(),
    activity: {
      ...points(money),
      ...(money.mode === "timed_draw" ? { allocation: "random" } : {}),
    },
  });
  return openActivity(bindings, saved.id, sender.id, saved.version);
}

async function claim(activityId: string, user: Actor) {
  const result = await claimActivity(bindings, activityId, user.id, {
    submissionId: crypto.randomUUID(),
    password: "StarPassword",
  });
  await advanceAttemptCooldown(env.DB, user.id);
  return result as { result: string; claim: ClaimDetail };
}

async function payout(claimId: string) {
  return env.DB.prepare("SELECT * FROM points_payments WHERE claim_id=?")
    .bind(claimId)
    .first<{
      id: string;
      status: string;
      reason: string | null;
      misses: number;
      next_run_at: number | null;
    }>();
}

const payoutById = (id: string) =>
  env.DB.prepare("SELECT status,next_run_at FROM points_payments WHERE id=?")
    .bind(id)
    .first<{ status: string; next_run_at: number | null }>();

/** Run a payout as if its time had come. */
async function run(id: string) {
  await env.DB.prepare("UPDATE points_payments SET next_run_at=? WHERE id=?")
    .bind(Date.now() - 1, id)
    .run();
  return runPointsPayment(bindings, id);
}

/** The payouts woken together so far, each with its delay, a call at a time. */
function wakes() {
  return vi.mocked(env.PAYMENT_QUEUE.sendBatch).mock.calls.map(([messages]) =>
    [...messages].map(({ body, delaySeconds }) => ({
      id: (body as { id: string }).id,
      delay: delaySeconds ?? 0,
    })),
  );
}
const woken = () => wakes().flat();

/** What the sender's others of the system may still pay. */
const owed = (from: string = sender.id, except = "") =>
  committedElsewhere(bindings, from, systemId, except);

const setAvailable = (available: number) => {
  const account = issuer.accounts.get(sender.externalId);
  if (account) account.available = available;
};

/** Ends a 红包 as its deadline does, before anything is done about it. */
const over = (activityId: string) =>
  env.DB.prepare(
    "UPDATE activities SET ended_at=?1,end_reason='expired',version=version+1 WHERE id=?2",
  )
    .bind(Date.now(), activityId)
    .run();

const setPayout = (
  id: string,
  change: Record<string, string | number | null>,
) =>
  env.DB.prepare(
    `UPDATE points_payments SET ${Object.keys(change)
      .map((key) => `${key}=?`)
      .join(",")} WHERE id=?`,
  )
    .bind(...Object.values(change), id)
    .run();

/** The statements prepared while it runs. */
async function preparing(work: () => Promise<unknown>) {
  const prepare = env.DB.prepare.bind(env.DB);
  const asked: string[] = [];
  vi.spyOn(env.DB, "prepare").mockImplementation((sql) => {
    asked.push(sql);
    return prepare(sql);
  });
  await work();
  vi.mocked(env.DB.prepare).mockRestore();
  return asked;
}

const planOf = async (sql: string | undefined, ...values: unknown[]) =>
  (
    await env.DB.prepare(`EXPLAIN QUERY PLAN ${sql}`)
      .bind(...values)
      .all<{ detail: string }>()
  ).results.map(({ detail }) => detail);

const TIMED = {
  mode: "timed_draw",
  algorithm: "double_mean_v1",
  totalAmount: "50",
  count: 5,
  participantLimit: null,
  countdownSeconds: 86_400,
  distributeFullPool: true,
} as const;

describe("接入自检 (§4)", () => {
  it("passes an issuer keeping to the protocol, spending one 最小单位", async () => {
    const result = await runSelfTest(bindings, owner.id, systemId, {
      testKey: "owner-test-key",
      testRecipientId: Number(owner.externalId),
    });
    expect(result.steps.map((step) => [step.n, step.ok])).toEqual(
      Array.from({ length: 11 }, (_, index) => [index + 1, true]),
    );
    expect(result.passed).toBe(true);
    // Paid to oneself: the account is as it was.
    expect(issuer.accounts.get(owner.externalId)?.available).toBe(1_000_00);
  });
  it("stops at the first step an issuer gets wrong", async () => {
    const original = issuer.answer.bind(issuer);
    // An issuer that sends twice for the same order number.
    issuer.answer = (path, key, body) =>
      path === "transfer" && body.amount === "100"
        ? {
            result: "ok",
            trade_no: `X${Math.random()}`,
            amount: "100",
            to: body.to as never,
          }
        : original(path, key, body);
    const result = await runSelfTest(bindings, owner.id, systemId, {
      testKey: "owner-test-key",
      testRecipientId: Number(owner.externalId),
    });
    expect(result.passed).toBe(false);
    expect(result.steps.at(-1)?.n).toBe(5);
    await expect(submitSystem(bindings, owner.id, systemId)).rejects.toThrow(
      "先通过接口测试",
    );
  });
});

describe("三方积分红包", () => {
  it("pays each claim through the issuer, in whole 最小单位", async () => {
    await online();
    const hongbao = await opened({
      mode: "fixed",
      totalAmount: "30",
      count: 3,
    });
    expect(hongbao.funding).toBe("points");
    const managed = await getManagedActivity(bindings, hongbao.id, sender.id);
    expect(managed.points).toMatchObject({
      name: "星星",
      unit: "星星",
      step: 100,
      host: "stars.test",
    });
    const first = await actor();
    issuer.open(first.externalId, first.username, 0);
    const claimed = await claim(hongbao.id, first);
    expect(claimed.result).toBe("claimed");
    expect(claimed.claim.payment?.id).toMatch(/^pp_/);
    expect(claimed.claim.activity.points?.unit).toBe("星星");
    expect(await run(claimed.claim.payment?.id ?? "")).toBe("confirmed");
    expect(issuer.accounts.get(first.externalId)?.available).toBe(1000);
    expect(issuer.accounts.get(sender.externalId)?.available).toBe(9000);
    // 自领 pays nothing.
    const own = await claim(hongbao.id, sender);
    expect(own.claim.payment).toBeUndefined();
    // 发放情况 on the sender's page: one paid, one on its way, not theirs.
    const second = await actor();
    issuer.open(second.externalId, second.username, 0);
    const last = await claim(hongbao.id, second);
    expect(await payoutSummary(bindings, hongbao.id, sender.id)).toMatchObject({
      confirmed: { count: 1, amount: "10.00" },
      open: { count: 1, amount: "10.00" },
      failed: { count: 0, amount: "0.00" },
      claimed: 3,
      moving: 1,
    });
    // Over by now: the live channel stays for the two who wait on it.
    const waiting = () => liveWaiting(bindings, hongbao.id, sender.id);
    expect(await waiting()).toEqual(new Set([second.id, sender.id]));
    expect(await run(last.claim.payment?.id ?? "")).toBe("confirmed");
    expect(await waiting()).toEqual(new Set());
    expect((await payoutSummary(bindings, hongbao.id, sender.id)).moving).toBe(
      0,
    );
  });

  it("stays online and pays after its adder's PLUS is cancelled; no new one is added", async () => {
    await online();
    const hongbao = await opened({
      mode: "fixed",
      totalAmount: "20",
      count: 2,
    });
    await cancelMembership(bindings, admin.id, owner.id, "测试");
    const claimer = await actor();
    issuer.open(claimer.externalId, claimer.username, 0);
    const claimed = await claim(hongbao.id, claimer);
    expect(await run(claimed.claim.payment?.id ?? "")).toBe("confirmed");
    expect(issuer.accounts.get(claimer.externalId)?.available).toBe(1000);
    // A sender may still open one with it, and its adder still sees it.
    expect(
      (await opened({ mode: "fixed", totalAmount: "10", count: 1 })).status,
    ).toBe("active");
    expect(await listOwnSystems(bindings, owner.id)).toMatchObject({
      items: [{ id: systemId, status: "online" }],
      plus: false,
      canAdd: false,
    });
    await expect(
      createSystem(bindings, owner.id, {
        name: "月亮",
        unit: "月亮",
        step: 100,
        issuerName: "月亮小站",
        baseUrl: "https://moon.test/hb/",
        intro: "",
        keyGuide: "",
        noRecipient: "",
        arrival: "",
        notAllowed: "",
        insufficient: "",
        keyInvalid: "",
        rate: 100,
      }),
    ).rejects.toThrow("开通🐟额 PLUS 才能添加积分");
  });

  it("is claimed and paid where real LDC claims are off (Stage, or the 站长's pause)", async () => {
    // Outside local, a 三方积分红包 keeps payment_mode 'real'; Credit's
    // switches are not its gate (its own are the site switch and the
    // system's state).
    const staged: ApiBindings = { ...bindings, APP_ENV: "staging" };
    await online();
    const saved = await createActivity(staged, sender.id, {
      requestId: crypto.randomUUID(),
      activity: points({ mode: "fixed", totalAmount: "30", count: 3 }),
    });
    const hongbao = await openActivity(
      staged,
      saved.id,
      sender.id,
      saved.version,
    );
    const mode = await env.DB.prepare(
      "SELECT payment_mode FROM activities WHERE id=?",
    )
      .bind(hongbao.id)
      .first<string>("payment_mode");
    expect(mode).toBe("real");
    const first = await actor();
    issuer.open(first.externalId, first.username, 0);
    const claimed = (await claimActivity(staged, hongbao.id, first.id, {
      submissionId: crypto.randomUUID(),
      password: "StarPassword",
    })) as { result: string; claim: ClaimDetail };
    expect(claimed.result).toBe("claimed");
    expect(await run(claimed.claim.payment?.id ?? "")).toBe("confirmed");
    expect(issuer.accounts.get(first.externalId)?.available).toBe(1000);
  });

  it("keeps to the issuer's calls a second, waiting untouched while over", async () => {
    await online();
    const hongbao = await opened({
      mode: "fixed",
      totalAmount: "30",
      count: 3,
    });
    const a = await actor();
    issuer.open(a.externalId, a.username, 0);
    const claimed = await claim(hongbao.id, a);
    const id = claimed.claim.payment?.id ?? "";
    await env.DB.prepare("UPDATE points_systems SET rate=2 WHERE id=?")
      .bind(systemId)
      .run();
    const calls = (at: number) =>
      env.DB.batch(
        [0, 1].map(() =>
          env.DB.prepare(
            `INSERT INTO points_calls (id,system_id,kind,result,http_status,ms,payment_id,at)
             VALUES (?,?,'balance','ok',200,5,NULL,?)`,
          ).bind(crypto.randomUUID(), systemId, at),
        ),
      );
    await env.DB.prepare("UPDATE points_calls SET at=at-2000 WHERE system_id=?")
      .bind(systemId)
      .run();
    await calls(Date.now());
    const before = issuer.calls.length;
    expect(await run(id)).toBe("later");
    expect(issuer.calls.length).toBe(before);
    expect(await payout(claimed.claim.id)).toMatchObject({
      status: "pending",
    });
    // A second on, under the cap again.
    await env.DB.prepare("UPDATE points_calls SET at=at-2000 WHERE system_id=?")
      .bind(systemId)
      .run();
    expect(await run(id)).toBe("confirmed");
  });

  it("refuses money that is not whole 最小单位, and an opening 额度 cannot cover", async () => {
    await online();
    await expect(
      createActivity(bindings, sender.id, {
        requestId: crypto.randomUUID(),
        activity: points({ mode: "fixed", totalAmount: "3", count: 2 }),
      }),
    ).rejects.toThrow("平分");
    const saved = await createActivity(bindings, sender.id, {
      requestId: crypto.randomUUID(),
      activity: points({ mode: "fixed", totalAmount: "300", count: 3 }),
    });
    await expect(
      openActivity(bindings, saved.id, sender.id, saved.version),
    ).rejects.toThrow("余额不够");
  });

  it("counts an open 自定义金额 one's rows against the next opening's 额度 (sweep 2026-11-21)", async () => {
    await online();
    // 100 星星 of 额度, all of it promised by the first.
    await opened({ mode: "custom", amounts: ["60", "40"] });
    const saved = await createActivity(bindings, sender.id, {
      requestId: crypto.randomUUID(),
      activity: points({ mode: "fixed", totalAmount: "100", count: 1 }),
    });
    await expect(
      openActivity(bindings, saved.id, sender.id, saved.version),
    ).rejects.toThrow(
      "余额不够：可用 100 星星，这个红包要 100 星星，你其他红包还要发 100 星星",
    );
  });

  it("ends the 红包 at once on 额度不够 and stops its other payouts", async () => {
    await online();
    const hongbao = await opened({
      mode: "fixed",
      totalAmount: "60",
      count: 3,
    });
    const [a, b] = [await actor(), await actor()];
    issuer.open(a.externalId, a.username, 0);
    issuer.open(b.externalId, b.username, 0);
    const first = await claim(hongbao.id, a);
    const second = await claim(hongbao.id, b);
    // The sender spent elsewhere meanwhile.
    const account = issuer.accounts.get(sender.externalId);
    if (account) account.available = 500;
    expect(await run(first.claim.payment?.id ?? "")).toBe("failed");
    const row = await env.DB.prepare(
      "SELECT ended_at,end_reason,points_stop_reason FROM activities WHERE id=?",
    )
      .bind(hongbao.id)
      .first<{
        ended_at: number | null;
        end_reason: string;
        points_stop_reason: string;
      }>();
    expect(row?.ended_at).not.toBeNull();
    expect(row).toMatchObject({
      end_reason: "points",
      points_stop_reason: "insufficient",
    });
    const calls = issuer.calls.length;
    expect((await payout(second.claim.id))?.status).toBe("failed");
    expect((await payout(second.claim.id))?.reason).toBe("stopped");
    expect(issuer.calls.length).toBe(calls);
  });

  it("gives 找不到收款人 one resend within fifteen minutes", async () => {
    await online();
    const hongbao = await opened({
      mode: "fixed",
      totalAmount: "30",
      count: 3,
    });
    const stranger = await actor();
    const claimed = await claim(hongbao.id, stranger);
    const id = claimed.claim.payment?.id ?? "";
    expect(await run(id)).toBe("held");
    // Opened an account in time, and sent again.
    issuer.open(stranger.externalId, stranger.username, 0);
    await resendPointsPayment(bindings, stranger.id, claimed.claim.id);
    expect(await runPointsPayment(bindings, id)).toBe("confirmed");
    await expect(
      resendPointsPayment(bindings, stranger.id, claimed.claim.id),
    ).rejects.toThrow();
  });

  it("tries a payout with no answer three times, then settles it by a last query", async () => {
    await online();
    const hongbao = await opened({
      mode: "fixed",
      totalAmount: "30",
      count: 3,
    });
    const a = await actor();
    issuer.open(a.externalId, a.username, 0);
    const claimed = await claim(hongbao.id, a);
    const id = claimed.claim.payment?.id ?? "";
    issuer.down = true;
    expect(await run(id)).toBe("retry");
    expect(await run(id)).toBe("retry");
    expect(await run(id)).toBe("retry");
    expect((await payout(claimed.claim.id))?.misses).toBe(3);
    expect(await run(id)).toBe("final");
    issuer.down = false;
    // Nothing there: 未发出, never paid twice.
    expect(await run(id)).toBe("failed");
    expect((await payout(claimed.claim.id))?.reason).toBe("network");
  });

  it("asks and sends again in runs of their own, a second apart, three times at most", async () => {
    await online();
    const hongbao = await opened({
      mode: "fixed",
      totalAmount: "30",
      count: 3,
    });
    const a = await actor();
    issuer.open(a.externalId, a.username, 0);
    const claimed = await claim(hongbao.id, a);
    const id = claimed.claim.payment?.id ?? "";
    issuer.calls = [];
    // Its queries are answered; no send is.
    issuer.meanwhile = async (path) => {
      if (path === "transfer") throw new TypeError("network down");
    };
    expect(await run(id)).toBe("retry");
    // It may have been paid: not sure until asked.
    expect(await owed()).toEqual({ total: 3000, unsure: 1000 });
    for (const next of ["retry", "retry", "final"]) {
      const before = Date.now();
      vi.mocked(env.PAYMENT_QUEUE.send).mockClear();
      expect(await run(id)).toBe("absent");
      expect(await owed()).toEqual({ total: 3000, unsure: 0 });
      const waiting = await payout(claimed.claim.id);
      expect(waiting).toMatchObject({ status: "pending" });
      expect(waiting?.next_run_at).toBeGreaterThanOrEqual(before + 1000);
      expect(env.PAYMENT_QUEUE.send).toHaveBeenCalledExactlyOnceWith(
        { type: "points.run", id },
        { delaySeconds: 2 },
      );
      expect(await runPointsPayment(bindings, id)).toBe("skipped");
      expect(await run(id)).toBe(next);
    }
    expect(await run(id)).toBe("failed");
    expect(await payout(claimed.claim.id)).toMatchObject({
      reason: "network",
      misses: 3,
    });
    expect(issuer.calls).toEqual([
      "transfer",
      ...["query", "transfer"],
      ...["query", "transfer"],
      ...["query", "transfer"],
      "query",
    ]);
  });

  it("ends a payout whose runs keep dying as 结果不明 after the retries, never sent", async () => {
    // B10 (sweep 2026-11-21): a run that throws (here a key that cannot be
    // read) never reached finish, so its misses never grew and the sweep
    // sent it again every five minutes for ever.
    await online();
    const hongbao = await opened({
      mode: "fixed",
      totalAmount: "30",
      count: 3,
    });
    const a = await actor();
    issuer.open(a.externalId, a.username, 0);
    const claimed = await claim(hongbao.id, a);
    const id = claimed.claim.payment?.id ?? "";
    await env.DB.prepare(
      "UPDATE points_keys SET ciphertext='unreadable' WHERE system_id=? AND author_id=?",
    )
      .bind(systemId, sender.id)
      .run();
    const calls = issuer.calls.length;
    // Its lease outlives the run that died.
    const lapse = () =>
      env.DB.prepare(
        "UPDATE points_payments SET lease_until=? WHERE id=? AND status='sending'",
      )
        .bind(Date.now() - 1, id)
        .run();
    for (let misses = 1; misses <= 3; misses++) {
      await expect(run(id)).rejects.toThrow();
      expect((await payout(claimed.claim.id))?.status).toBe("sending");
      await lapse();
      await sweepPointsPayments(bindings);
      // Each counts as a miss, and the next run asks first.
      expect(await payout(claimed.claim.id)).toMatchObject({
        status: "pending",
        misses,
      });
    }
    await expect(run(id)).rejects.toThrow();
    await lapse();
    await sweepPointsPayments(bindings);
    expect(await payout(claimed.claim.id)).toMatchObject({
      status: "unknown",
      reason: "interrupted",
      misses: 3,
      next_run_at: null,
    });
    // Read as 结果不明, as after an unanswered last query.
    const row = await env.DB.prepare("SELECT * FROM points_payments WHERE id=?")
      .bind(id)
      .first<PointsPaymentRow>();
    expect(row && pointsPaymentView(row)).toMatchObject({
      status: "attention",
      reason: "unknown",
    });
    // Not sent again: no run takes it, the sweep wakes it no more.
    vi.mocked(env.PAYMENT_QUEUE.sendBatch).mockClear();
    await sweepPointsPayments(bindings);
    expect(woken().filter((one) => one.id === id)).toEqual([]);
    expect(await runPointsPayment(bindings, id)).toBe("skipped");
    expect(issuer.calls.length).toBe(calls);
    expect(issuer.accounts.get(a.externalId)?.available).toBe(0);
  });

  it("saves a draft without one's key, or with its system paused since; opening checks them (07 发多少; sweep 2026-11-21)", async () => {
    await online();
    const money = { mode: "fixed", totalAmount: "300", count: 3 } as const;
    // No key yet: the draft saves, and says what opening waits for.
    const keyless = await actor();
    const draft = await createActivity(bindings, keyless.id, {
      requestId: crypto.randomUUID(),
      activity: points(money),
    });
    expect(
      (await getManagedActivity(bindings, draft.id, keyless.id))
        .openingBlockedReason,
    ).toBe("POINTS_KEY_NEEDED");
    await expect(
      openActivity(bindings, draft.id, keyless.id, draft.version),
    ).rejects.toThrow("密钥");
    // Nor is it timed: 保存并定时 refuses what opening would, not only at
    // its time (sweep 2026-11-21). One with its key is timed.
    const inAnHour = () => new Date(Date.now() + 3_600_000).toISOString();
    await expect(
      scheduleActivity(bindings, draft.id, keyless.id, {
        version: draft.version,
        at: inAnHour(),
      }),
    ).rejects.toMatchObject({ code: "POINTS_KEY_NEEDED" });
    const keyed = await createActivity(bindings, sender.id, {
      requestId: crypto.randomUUID(),
      activity: points(money),
    });
    expect(
      (
        await scheduleActivity(bindings, keyed.id, sender.id, {
          version: keyed.version,
          at: inAnHour(),
        })
      ).scheduledOpenAt,
    ).not.toBeNull();
    // Its system paused since: its title still changes, opening waits.
    await pauseSystem(bindings, admin.id, systemId, true);
    const renamed = await updateActivity(bindings, draft.id, keyless.id, {
      version: draft.version,
      activity: { ...points(money), title: "改个标题" },
    });
    expect(renamed).toMatchObject({
      title: "改个标题",
      openingBlockedReason: "POINTS_NOT_ONLINE",
    });
    await expect(
      scheduleActivity(bindings, draft.id, keyless.id, {
        version: renamed.version,
        at: inAnHour(),
      }),
    ).rejects.toMatchObject({ code: "POINTS_NOT_ONLINE" });
    // The step holds on every save; a paused system is not chosen anew.
    await expect(
      updateActivity(bindings, draft.id, keyless.id, {
        version: renamed.version,
        activity: points({ mode: "fixed", totalAmount: "3", count: 2 }),
      }),
    ).rejects.toThrow("平分");
    await expect(
      createActivity(bindings, keyless.id, {
        requestId: crypto.randomUUID(),
        activity: points(money),
      }),
    ).rejects.toMatchObject({ code: "POINTS_NOT_ONLINE" });
  });

  it("stops claims before a share is taken while its system is paused", async () => {
    await online();
    const hongbao = await opened({
      mode: "fixed",
      totalAmount: "30",
      count: 3,
    });
    await pauseSystem(bindings, admin.id, systemId, true);
    const a = await actor();
    await expect(claim(hongbao.id, a)).rejects.toThrow("暂时无法发放");
  });

  it("ends the sender's 红包 when the key is removed", async () => {
    await online();
    const hongbao = await opened({
      mode: "fixed",
      totalAmount: "30",
      count: 3,
    });
    await removeKey(bindings, sender.id, systemId);
    const row = await env.DB.prepare(
      "SELECT end_reason,points_stop_reason FROM activities WHERE id=?",
    )
      .bind(hongbao.id)
      .first();
    expect(row).toMatchObject({
      end_reason: "points",
      points_stop_reason: "key_removed",
    });
  });

  it("gives back the 份 nobody took at once, however 三方积分 ends it (send-quota-design.md §2)", async () => {
    await online();
    await env.DB.prepare(
      "UPDATE share_quota_settings SET enabled=1,version=version+1",
    ).run();
    const ended = async (end: (id: string) => Promise<unknown>) => {
      const hongbao = await opened({
        mode: "fixed",
        totalAmount: "30",
        count: 3,
      });
      const taker = await actor();
      issuer.open(taker.externalId, taker.username, 0);
      const { claim: taken } = await claim(hongbao.id, taker);
      const use = () =>
        env.DB.prepare(
          "SELECT units,returned_units AS returned FROM share_quota_uses WHERE activity_id=?",
        )
          .bind(hongbao.id)
          .first();
      expect(await use()).toEqual({ units: 3, returned: 0 });
      await end(taken.payment?.id ?? "");
      expect(await use()).toEqual({ units: 3, returned: 2 });
    };
    try {
      await ended(async (payment) => {
        issuer.open(sender.externalId, sender.username, 0);
        expect(await run(payment)).toBe("failed");
        issuer.open(sender.externalId, sender.username, 100_00);
      });
      await ended(() => removeKey(bindings, sender.id, systemId));
      await saveKey(bindings, sender.id, systemId, "sender-key");
      // A 限时开奖 not drawn yet closes in its own object, right then: no
      // round waited for, and no draw though the key is back by then.
      for (const end of [
        () => removeKey(bindings, sender.id, systemId),
        () => ended(() => retireSystem(bindings, owner.id, systemId, false)),
      ]) {
        const drawn = await opened({
          mode: "timed_draw",
          algorithm: "double_mean_v1",
          totalAmount: "30",
          count: 3,
          participantLimit: null,
          countdownSeconds: 86_400,
          distributeFullPool: true,
        });
        const entrant = await actor();
        issuer.open(entrant.externalId, entrant.username, 0);
        await claim(drawn.id, entrant);
        await end();
        expect(
          await env.DB.prepare(
            `SELECT a.draw_state AS draw,a.registered_count AS registered,u.returned_units AS returned
              FROM share_quota_uses u JOIN activities a ON a.id=u.activity_id WHERE a.id=?`,
          )
            .bind(drawn.id)
            .first(),
        ).toEqual({ draw: "empty", registered: 1, returned: 3 });
        // Its 🎲 page says so, rather than waiting for a round for good.
        expect(await activityProofData(bindings, drawn.id)).toMatchObject({
          kind: "draw",
          stage: "undrawn",
        });
        if ((await listMyKeys(bindings, sender.id)).length === 0)
          await saveKey(bindings, sender.id, systemId, "sender-key");
      }
    } finally {
      await env.DB.prepare(
        "UPDATE share_quota_settings SET enabled=0,version=version+1",
      ).run();
    }
  });

  it("lists the keys one has pasted for 我的, never the key, gone once removed (§8)", async () => {
    await online();
    const listed = await listMyKeys(bindings, sender.id);
    expect(listed).toHaveLength(1);
    expect(listed[0]).toMatchObject({
      system: { id: systemId, status: "online" },
      key: { status: "ok", accountUsername: sender.username },
    });
    expect(JSON.stringify(listed)).not.toContain("sender-key");
    expect(await listMyKeys(bindings, owner.id)).toEqual([]);
    const anonymous = await app.request("/api/me/points-keys", {}, bindings);
    expect(anonymous.status).toBe(401);
    await removeKey(bindings, sender.id, systemId);
    expect(await listMyKeys(bindings, sender.id)).toEqual([]);
  });

  it("asks the issuer for one's 额度 so many times a minute a person, then not at all (sweep 2026-11-21)", async () => {
    await online();
    const token = crypto.randomUUID();
    await createDb(env.DB)
      .insert(sessions)
      .values({
        tokenHash: await sha256Hex(`hb.session-token.v1:${token}`),
        userId: sender.id,
        csrfToken: crypto.randomUUID(),
        createdAt: new Date(),
        lastSeenAt: new Date(),
        expiresAt: new Date(Date.now() + 3600000),
      });
    // The limiter as wrangler binds it: one try left, then none.
    const keys: string[] = [];
    const limited = {
      ...bindings,
      OUTBOUND_CHECKS: {
        limit: async ({ key }: { key: string }) => {
          keys.push(key);
          return { success: keys.length <= 1 };
        },
      },
    };
    const balance = () =>
      app.request(
        `${origin}/api/me/points/${systemId}/balance`,
        { headers: { Cookie: `hb_session=${token}` } },
        limited,
      );
    const before = issuer.calls.length;
    const first = await balance();
    expect(first.status).toBe(200);
    expect(await first.json()).toMatchObject({ kind: "ok", available: 10000 });
    const refused = await balance();
    expect(refused.status).toBe(429);
    expect(refused.headers.get("Retry-After")).toBe("60");
    expect(await refused.json()).toEqual({
      error: { code: "RATE_LIMITED", message: "尝试过于频繁，请稍后再试。" },
    });
    // The issuer was asked once, and only that call was written down.
    expect(issuer.calls.slice(before)).toEqual(["balance"]);
    expect(keys).toEqual([`balance:${sender.id}`, `balance:${sender.id}`]);
  });

  it("tells the form what one's other open 红包 still need, as opening counts it (sweep 2026-11-21 R3-SEND-5)", async () => {
    await online();
    const token = crypto.randomUUID();
    await createDb(env.DB)
      .insert(sessions)
      .values({
        tokenHash: await sha256Hex(`hb.session-token.v1:${token}`),
        userId: sender.id,
        csrfToken: crypto.randomUUID(),
        createdAt: new Date(),
        lastSeenAt: new Date(),
        expiresAt: new Date(Date.now() + 3600000),
      });
    const balance = async () => {
      const reply = await app.request(
        `${origin}/api/me/points/${systemId}/balance`,
        { headers: { Cookie: `hb_session=${token}` } },
        bindings,
      );
      expect(reply.status).toBe(200);
      return reply.json();
    };
    expect(await balance()).toMatchObject({
      kind: "ok",
      available: 10000,
      committed: 0,
    });
    // An open one counts; an unopened draft (what the form edits) does not.
    const hongbao = await opened({
      mode: "fixed",
      totalAmount: "30",
      count: 3,
    });
    await createActivity(bindings, sender.id, {
      requestId: crypto.randomUUID(),
      activity: points({ mode: "fixed", totalAmount: "50", count: 5 }),
    });
    expect(await balance()).toMatchObject({
      kind: "ok",
      available: 10000,
      committed: 3000,
      unsure: 0,
    });
    // The same sum opening refuses on: 71 星星 more is over 100 by 1.
    const saved = await createActivity(bindings, sender.id, {
      requestId: crypto.randomUUID(),
      activity: points({ mode: "fixed", totalAmount: "71", count: 1 }),
    });
    await expect(
      openActivity(bindings, saved.id, sender.id, saved.version),
    ).rejects.toThrow("你其他红包还要发 30 星星");
    // One sent and not answered may be out of 可用 already.
    const person = await actor();
    issuer.open(person.externalId, person.username, 0);
    const sending = await claim(hongbao.id, person);
    await setPayout(sending.claim.payment?.id ?? "", { status: "sending" });
    expect(await balance()).toMatchObject({ committed: 3000, unsure: 1000 });
    // Without a key there is no 额度, and nothing to weigh it against.
    await removeKey(bindings, sender.id, systemId);
    const keyless = await balance();
    expect(keyless).toMatchObject({ kind: "no_key" });
    expect(keyless).not.toHaveProperty("committed");
  });

  it("splits 拼手气 in whole 最小单位", async () => {
    await online();
    const hongbao = await opened({
      mode: "random",
      algorithm: "double_mean_v1",
      totalAmount: "50",
      count: 5,
    });
    const rows = await env.DB.prepare(
      "SELECT amount_minor FROM reward_inventory WHERE activity_id=?",
    )
      .bind(hongbao.id)
      .all<{ amount_minor: number }>();
    expect(rows.results).toHaveLength(5);
    expect(rows.results.every((row) => row.amount_minor % 100 === 0)).toBe(
      true,
    );
    expect(rows.results.reduce((sum, row) => sum + row.amount_minor, 0)).toBe(
      5000,
    );
  });

  it("sweeps a lapsed 找不到收款人 to 未发出", async () => {
    await online();
    const hongbao = await opened({
      mode: "fixed",
      totalAmount: "30",
      count: 3,
    });
    const stranger = await actor();
    const claimed = await claim(hongbao.id, stranger);
    expect(await run(claimed.claim.payment?.id ?? "")).toBe("held");
    await env.DB.prepare(
      "UPDATE points_payments SET resend_until=? WHERE claim_id=?",
    )
      .bind(Date.now() - 1, claimed.claim.id)
      .run();
    await sweepPointsPayments(bindings);
    expect((await payout(claimed.claim.id))?.status).toBe("failed");
  });

  it("keeps records by 红包: sums, 要处理的, one 红包 a page at a time, search, failed calls (§7)", async () => {
    await online();
    const hongbao = await opened({
      mode: "fixed",
      totalAmount: "50",
      count: 5,
    });
    const other = await opened({ mode: "fixed", totalAmount: "10", count: 1 });
    const paid: string[] = [];
    const people: Actor[] = [];
    for (let i = 0; i < 4; i += 1) {
      const person = await actor();
      people.push(person);
      issuer.open(person.externalId, person.username, 0);
      const claimed = await claim(hongbao.id, person);
      expect(await run(claimed.claim.payment?.id ?? "")).toBe("confirmed");
      paid.push(claimed.claim.payment?.id ?? "");
    }
    const stranger = await actor();
    const held = await claim(hongbao.id, stranger);
    expect(await run(held.claim.payment?.id ?? "")).toBe("held");
    // Three changed in the same millisecond, as a 红包's end settles them.
    await env.DB.prepare(
      "UPDATE points_payments SET updated_at=? WHERE id IN (?,?,?)",
    )
      .bind(Date.now() - 1000, paid[0], paid[1], paid[2])
      .run();

    // One 红包's payouts, two at a time: none skipped or repeated.
    const seen: string[] = [];
    let before: string | undefined;
    for (let page = 0; page < 5; page += 1) {
      const result = await listHongbaoPayouts(
        bindings,
        systemId,
        hongbao.id,
        "all",
        before,
        2,
      );
      seen.push(...result.items.map((item) => item.id));
      if (!result.next) break;
      before = result.next;
    }
    expect(new Set(seen).size).toBe(5);
    expect(seen.length).toBe(5);
    expect(seen[0]).toBe(held.claim.payment?.id);
    // The first page names the 红包 (a link may open it straight away).
    const firstPage = await listHongbaoPayouts(
      bindings,
      systemId,
      hongbao.id,
      "all",
      undefined,
      2,
    );
    expect(firstPage.hongbao).toMatchObject({
      id: hongbao.id,
      confirmed: { count: 4, amountMinor: 4000 },
      waiting: { count: 1, amountMinor: 1000 },
    });
    expect(
      (
        await listHongbaoPayouts(
          bindings,
          systemId,
          hongbao.id,
          "all",
          firstPage.next ?? undefined,
          2,
        )
      ).hongbao,
    ).toBeNull();
    const confirmed = await listHongbaoPayouts(
      bindings,
      systemId,
      hongbao.id,
      "confirmed",
      undefined,
    );
    expect(confirmed.items.map((item) => item.status)).toEqual(
      Array(4).fill("confirmed"),
    );
    expect(confirmed.items.every((item) => item.tradeNo)).toBe(true);
    // Not this system's 红包: as if there were none.
    await expect(
      listHongbaoPayouts(bindings, "another", hongbao.id, "all", undefined),
    ).rejects.toThrow("没有这个红包");

    // The system's 红包, newest first, each with its sums.
    const list = await listHongbaoRecords(bindings, systemId, undefined, 1);
    expect(list.items.map((item) => item.id)).toEqual([other.id]);
    const rest = await listHongbaoRecords(bindings, systemId, list.next ?? "");
    expect(rest.items[0]).toMatchObject({
      id: hongbao.id,
      title: "星星红包",
      authorUsername: sender.username,
      claimedCount: 5,
      confirmed: { count: 4, amountMinor: 4000 },
      waiting: { count: 1, amountMinor: 1000 },
      failed: { count: 0, amountMinor: 0 },
    });

    // 要处理的: the one waiting for an account.
    const attention = await attentionPayouts(bindings, systemId);
    expect(attention.map((item) => item.id)).toEqual([held.claim.payment?.id]);
    expect(attention[0]).toMatchObject({
      recipientUsername: stranger.username,
      recipientId: stranger.externalId,
      status: "held",
      reason: "no_recipient",
    });

    // Its claimant's 还没到账: one to wait for, no LDC of it.
    expect(await accountHistorySummary(bindings, stranger.id)).toMatchObject({
      pendingCount: 1,
      pendingAmount: "0.00",
      receivedAmount: "0.00",
    });
    const waiting = (userId: string) =>
      listParticipations(bindings, userId, undefined, { payout: "waiting" });
    expect((await waiting(stranger.id)).total).toBe(1);
    expect((await waiting((people[1] as Actor).id)).total).toBe(0);

    // 搜一笔: by name (any case, with @), ID, or either order number.
    const person = people[1] as Actor;
    const byName = await searchPayouts(
      bindings,
      systemId,
      `@${person.username.toUpperCase()}`,
    );
    expect(byName.map((item) => item.id)).toEqual([paid[1]]);
    expect(
      (await searchPayouts(bindings, systemId, person.externalId)).map(
        (item) => item.id,
      ),
    ).toEqual([paid[1]]);
    const found = byName[0];
    expect(
      (await searchPayouts(bindings, systemId, found?.outTradeNo ?? "")).map(
        (item) => item.id,
      ),
    ).toEqual([paid[1]]);
    expect(
      (await searchPayouts(bindings, systemId, found?.tradeNo ?? "")).map(
        (item) => item.id,
      ),
    ).toEqual([paid[1]]);
    expect(await searchPayouts(bindings, "another", person.externalId)).toEqual(
      [],
    );

    const all = await listPayoutRecords(
      bindings,
      { systemId },
      "all",
      undefined,
    );
    expect(all.items).toHaveLength(5);
    const totals = await payoutTotals(bindings, systemId);
    expect(totals.week.confirmed).toEqual({ count: 4, amountMinor: 4000 });
    expect(totals.week.waiting).toEqual({ count: 1, amountMinor: 1000 });
    expect(totals.today.confirmed.count).toBeGreaterThan(0);

    const calls = await listCallRecords(bindings, systemId, undefined);
    expect(calls.items.length).toBeGreaterThan(5);
    expect(calls.items[0]).toMatchObject({
      kind: "transfer",
      result: "no_recipient",
    });
    expect(calls.items.some((call) => call.outTradeNo)).toBe(true);
    const failedCalls = await listCallRecords(
      bindings,
      systemId,
      undefined,
      true,
    );
    expect(failedCalls.items.every((call) => call.result !== "ok")).toBe(true);
    expect(failedCalls.items.map((call) => call.result)).toContain(
      "no_recipient",
    );
  });

  it("opens at its time though the system does not answer for a moment", async () => {
    await online();
    const saved = await createActivity(bindings, sender.id, {
      requestId: crypto.randomUUID(),
      activity: points({ mode: "fixed", totalAmount: "30", count: 3 }),
    });
    await scheduleActivity(bindings, saved.id, sender.id, {
      version: saved.version,
      at: new Date(Date.now() + 10 * 60_000).toISOString(),
    });
    const real = Date.now.bind(Date);
    vi.spyOn(Date, "now").mockImplementation(() => real() + 11 * 60_000);
    issuer.down = true;
    expect(await openScheduled(bindings, saved.id)).toMatchObject({
      kind: "retry",
    });
    issuer.down = false;
    expect(await openScheduled(bindings, saved.id)).toEqual({ kind: "opened" });
  });
});

describe("站长端：操作记录和发放质量 (§17)", () => {
  /** The 站长 signed in, and their requests as the pages send them. */
  async function signedInBoss() {
    const boss = await codeActor();
    const asBoss = { ...bindings, ADMIN_LINUX_DO_IDS: boss.externalId };
    const call = async <T>(method: string, path: string, json?: unknown) => {
      const response = await app.request(
        `${origin}/api${path}`,
        {
          method,
          headers: {
            Cookie: boss.cookie,
            "X-CSRF-Token": boss.csrf,
            Origin: origin,
            ...(json === undefined
              ? {}
              : { "Content-Type": "application/json" }),
          },
          ...(json === undefined ? {} : { body: JSON.stringify(json) }),
        },
        asBoss,
      );
      return { status: response.status, body: (await response.json()) as T };
    };
    return { boss, call };
  }

  it("退回要写原因: refused without one, changing nothing; with one its adder is told it", async () => {
    await runSelfTest(bindings, owner.id, systemId, {
      testKey: "owner-test-key",
      testRecipientId: Number(owner.externalId),
    });
    await submitSystem(bindings, owner.id, systemId);
    const { boss, call } = await signedInBoss();
    const review = (note: string) =>
      call<{ error?: { code: string; message: string } }>(
        "POST",
        `/admin/points/${systemId}/review`,
        { approve: false, note },
      );
    const system = () =>
      env.DB.prepare("SELECT status,review_note FROM points_systems WHERE id=?")
        .bind(systemId)
        .first();
    const returns = async () =>
      (
        await env.DB.prepare(
          "SELECT actor,actor_id,note FROM points_events WHERE system_id=? AND action='return'",
        )
          .bind(systemId)
          .all()
      ).results;
    const notices = async () =>
      (
        await env.DB.prepare(
          "SELECT body FROM notifications WHERE user_id=? AND kind='points_review'",
        )
          .bind(owner.id)
          .all<{ body: string }>()
      ).results;

    // Spaces alone are no reason either.
    for (const note of ["", "   "]) {
      const refused = await review(note);
      expect(refused.status).toBe(400);
      expect(refused.body.error).toMatchObject({
        code: "INVALID_POINTS_REVIEW",
        message: "写一下要改什么",
      });
    }
    expect(await system()).toEqual({ status: "reviewing", review_note: null });
    expect(await returns()).toEqual([]);
    expect(await notices()).toEqual([]);

    expect((await review("说明没写清楚")).status).toBe(200);
    expect(await system()).toEqual({
      status: "draft",
      review_note: "说明没写清楚",
    });
    expect(await returns()).toEqual([
      { actor: "admin", actor_id: boss.id, note: "说明没写清楚" },
    ]);
    const told = await notices();
    expect(told).toHaveLength(1);
    expect(told[0]?.body).toContain("说明没写清楚");
  });

  it("records each step with who did it and why; the 站长's show in the site-wide 操作记录", async () => {
    await online();
    const { boss, call } = await signedInBoss();
    expect(
      (
        await call("POST", `/admin/points/${systemId}/pause`, {
          reason: "接口升级",
        })
      ).status,
    ).toBe(200);
    // Where it shows as paused: by whom, and why.
    expect(
      (
        await call<{ system: { pausedBy?: string; pauseReason?: string } }>(
          "GET",
          `/points/${systemId}`,
        )
      ).body.system,
    ).toMatchObject({ pausedBy: "admin", pauseReason: "接口升级" });
    expect(
      await env.DB.prepare(
        "SELECT COUNT(*) AS n FROM notifications WHERE user_id=? AND kind='points_status' AND replace(body,char(10),'') LIKE '%原因：接口升级%'",
      )
        .bind(owner.id)
        .first(),
    ).toEqual({ n: 1 });
    await call("POST", `/admin/points/${systemId}/resume`);
    expect(
      await env.DB.prepare("SELECT pause_reason FROM points_systems WHERE id=?")
        .bind(systemId)
        .first(),
    ).toEqual({ pause_reason: null });
    // Its adder pauses it themself, with a reason; the 站长 resumes it.
    await pauseSystem(bindings, owner.id, systemId, false, "在升级");
    await call("POST", `/admin/points/${systemId}/resume`);

    const events = (
      await call<{
        items: {
          actor: string;
          action: string;
          note: string | null;
          actorUsername: string | null;
        }[];
      }>("GET", `/admin/points/${systemId}/events`)
    ).body.items;
    expect(
      events.map((event) => [event.actor, event.action, event.note]),
    ).toEqual(
      expect.arrayContaining([
        ["owner", "test_passed", null],
        ["owner", "submit", null],
        ["admin", "approve", null],
        ["admin", "pause", "接口升级"],
        ["admin", "resume", null],
        ["owner", "pause", "在升级"],
        ["admin", "resume", "添加的人暂停的"],
      ]),
    );
    expect(events).toHaveLength(7);
    expect(
      events.find(
        (event) => event.action === "pause" && event.actor === "owner",
      )?.actorUsername,
    ).toBe(owner.username);

    // The 站长's own moves, beside the site's other ones.
    const audit = (
      await call<{
        items: {
          type: string;
          actorUserId: string;
          points?: { name: string; action: string; note: string | null };
        }[];
      }>("GET", "/admin/audit?type=points")
    ).body.items;
    expect(audit.every((entry) => entry.type === "points")).toBe(true);
    expect(audit).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          actorUserId: boss.id,
          points: expect.objectContaining({
            name: "星星",
            action: "pause",
            note: "接口升级",
          }),
        }),
      ]),
    );
    // Its adder's own moves are not the 站长's.
    expect(audit.some((entry) => entry.points?.note === "在升级")).toBe(false);
  });

  it("counts payouts by how they ended, the failures by why", async () => {
    await online();
    const hongbao = await opened({
      mode: "fixed",
      totalAmount: "30",
      count: 3,
    });
    const paid = await actor();
    issuer.open(paid.externalId, paid.username, 0);
    const through = await claim(hongbao.id, paid);
    expect(await run(through.claim.payment?.id ?? "")).toBe("confirmed");
    const stranger = await actor();
    const held = await claim(hongbao.id, stranger);
    expect(await run(held.claim.payment?.id ?? "")).toBe("held");
    await env.DB.prepare(
      "UPDATE points_payments SET resend_until=? WHERE claim_id=?",
    )
      .bind(Date.now() - 1, held.claim.id)
      .run();
    await sweepPointsPayments(bindings);

    const row = (await adminOverview(bindings)).systems.find(
      (system) => system.id === systemId,
    );
    expect(row?.week).toMatchObject({
      confirmed: 1,
      noRecipient: 1,
      notAllowed: 0,
      otherFailed: 0,
    });
    expect(row?.day).toMatchObject({ confirmed: 1, noRecipient: 1 });
    expect(row?.failing).toBe(false);
    expect((await payoutTotals(bindings, systemId)).week.failed).toMatchObject({
      count: 1,
      noRecipient: 1,
      notAllowed: 0,
      other: 0,
    });
  });

  it("gives the 站长 only what they can settle as 要处理的, and the rest that did not go apart (§7)", async () => {
    await online();
    const hongbao = await opened({
      mode: "fixed",
      totalAmount: "50",
      count: 5,
    });
    const claims: string[] = [];
    const people: Actor[] = [];
    for (let i = 0; i < 4; i += 1) {
      const person = await actor();
      people.push(person);
      const claimed = await claim(hongbao.id, person);
      claims.push(claimed.claim.payment?.id ?? "");
    }
    const [unknown, held, refused, old] = claims as [
      string,
      string,
      string,
      string,
    ];
    const now = Date.now();
    await env.DB.batch(
      (
        [
          [unknown, "unknown", "unknown", now],
          [held, "held", "no_recipient", now - 1000],
          [refused, "failed", "not_allowed", now - 2000],
          [old, "failed", "conflict", now - 8 * 86_400_000],
        ] as const
      ).map(([id, status, reason, at]) =>
        env.DB.prepare(
          "UPDATE points_payments SET status=?,reason=?,updated_at=?,next_run_at=NULL WHERE id=?",
        ).bind(status, reason, at, id),
      ),
    );

    const attention = await unknownPayouts(bindings, systemId);
    expect(attention.map((item) => item.id)).toEqual([unknown]);
    expect(attention[0]).toMatchObject({
      recipientUserId: people[0]?.id,
      authorId: sender.id,
      activityDeleted: false,
    });
    const unsent = await unsentPayouts(bindings, systemId, undefined, 1);
    expect(unsent.items.map((item) => item.id)).toEqual([held]);
    const rest = await unsentPayouts(bindings, systemId, unsent.next ?? "");
    expect(rest.items.map((item) => item.id)).toEqual([refused]);
    expect(rest.next).toBeNull();
    // The issuer's own page still lists all of what did not go, and no
    // user ids of this site.
    const theirs = await attentionPayouts(bindings, systemId);
    expect(theirs.map((item) => item.id)).toContain(held);
    expect(theirs[0]).not.toHaveProperty("recipientUserId");

    // The cards of the page add up to the red dot's number.
    const { systems } = await adminOverview(bindings);
    const waiting = await pointsAttention(bindings);
    expect(systems.find((row) => row.id === systemId)?.attention).toBe(1);
    expect(waiting).toMatchObject({
      payouts: systems.reduce((sum, row) => sum + row.attention, 0),
      reviewing: systems.filter((row) => row.status === "reviewing").length,
      changes: systems.reduce((sum, row) => sum + row.unseenChanges, 0),
    });

    // A link that knows only the 红包 finds its records.
    expect(await pointsSystemOfHongbao(bindings, hongbao.id)).toEqual({
      systemId,
    });
    await expect(
      pointsSystemOfHongbao(bindings, "no-such-hongbao"),
    ).rejects.toMatchObject({ status: 404 });
    // A filter there is not, whatever its name, is all of them.
    const boss = await codeActor();
    const strange = await app.request(
      `${origin}/api/admin/points/${systemId}/records?kind=payouts&hongbao=${hongbao.id}&filter=toString`,
      { headers: { Cookie: boss.cookie } },
      { ...bindings, ADMIN_LINUX_DO_IDS: boss.externalId },
    );
    expect(strange.status).toBe(200);
    expect(await strange.json()).toMatchObject({ items: { length: 4 } });
    // 进行中 only.
    const open = await listHongbaoRecords(
      bindings,
      systemId,
      undefined,
      undefined,
      { admin: true, open: true },
    );
    expect(open.items).toEqual([
      expect.objectContaining({ id: hongbao.id, authorId: sender.id }),
    ]);
    await env.DB.prepare("UPDATE activities SET ended_at=? WHERE id=?")
      .bind(now, hongbao.id)
      .run();
    expect(
      (
        await listHongbaoRecords(bindings, systemId, undefined, undefined, {
          open: true,
        })
      ).items,
    ).toEqual([]);
  });

  it("reads the 站长's list by its indexes: not every call, nor every 红包", async () => {
    await online();
    const statements: { sql: string; params: unknown[] }[] = [];
    const prepare = env.DB.prepare.bind(env.DB);
    vi.spyOn(env.DB, "prepare").mockImplementation((sql: string) => {
      const entry = { sql, params: [] as unknown[] };
      statements.push(entry);
      const statement = prepare(sql);
      const bind = statement.bind.bind(statement);
      statement.bind = (...values: unknown[]) => {
        entry.params = values;
        return bind(...values);
      };
      return statement;
    });
    try {
      await adminOverview(bindings);
      await pointsAttention(bindings);
      await unknownPayouts(bindings, systemId);
      await unsentPayouts(bindings, systemId, undefined);
    } finally {
      vi.restoreAllMocks();
    }
    const plans: string[] = [];
    for (const { sql, params } of statements) {
      const plan = await env.DB.prepare(`EXPLAIN QUERY PLAN ${sql}`)
        .bind(...params)
        .all<{ detail: string }>();
      plans.push(...plan.results.map((row) => row.detail));
    }
    expect(
      plans.filter((detail) =>
        /^SCAN (activities|points_calls|points_payments|users)\b/.test(detail),
      ),
    ).toEqual([]);
    expect(plans).toContain(
      "SEARCH points_calls USING INDEX points_calls_time_idx (at>?)",
    );
  });

  it("tells its usage, 14 days of payouts and who sends with it (第二批)", async () => {
    await online();
    const hongbao = await opened({
      mode: "fixed",
      totalAmount: "30",
      count: 3,
    });
    const paid = await actor();
    issuer.open(paid.externalId, paid.username, 0);
    const through = await claim(hongbao.id, paid);
    expect(await run(through.claim.payment?.id ?? "")).toBe("confirmed");

    const usage = await pointsUsage(bindings, systemId);
    expect(usage).toMatchObject({
      keys: 1,
      invalidKeys: 0,
      hongbao: 1,
      senders: 1,
      claimants: 1,
      week: { count: 1 },
      all: { count: 1 },
    });
    expect(usage.all.amountMinor).toBeGreaterThan(0);
    const trend = await pointsTrend(bindings, systemId);
    expect(trend).toHaveLength(14);
    expect(trend.at(-1)).toMatchObject({ confirmed: 1, failed: 0 });
    expect(trend.at(-1)?.averageMs).not.toBeNull();
    expect(trend.slice(0, 13).every((day) => day.confirmed === 0)).toBe(true);
    const senders = await listSenders(bindings, systemId);
    expect(senders).toEqual([
      expect.objectContaining({
        username: sender.username,
        hongbao: 1,
        open: 1,
        key: "ok",
        all: { count: 1, amountMinor: usage.all.amountMinor },
        weekAmountMinor: usage.all.amountMinor,
      }),
    ]);
  });

  it("gives the 14 days of payouts to who added it alone, read from its own indexes", async () => {
    await online();
    const cookies: string[] = [];
    for (const user of [owner, sender]) {
      const token = crypto.randomUUID();
      await createDb(env.DB)
        .insert(sessions)
        .values({
          tokenHash: await sha256Hex(`hb.session-token.v1:${token}`),
          userId: user.id,
          csrfToken: crypto.randomUUID(),
          createdAt: new Date(),
          lastSeenAt: new Date(),
          expiresAt: new Date(Date.now() + 3600000),
        });
      cookies.push(`hb_session=${token}`);
    }
    const trend = (cookie?: string) =>
      app.request(
        `${origin}/api/me/points/${systemId}/trend`,
        cookie ? { headers: { Cookie: cookie } } : {},
        bindings,
      );
    const own = await trend(cookies[0]);
    expect(own.status).toBe(200);
    expect(await own.json()).toEqual({
      trend: await pointsTrend(bindings, systemId),
    });
    expect((await trend(cookies[1])).status).toBe(404);
    expect((await trend()).status).toBe(401);
    // Its own 14 days, never the whole of either table.
    const plan = async (sql: string) =>
      (
        await env.DB.prepare(`EXPLAIN QUERY PLAN ${sql}`).all<{
          detail: string;
        }>()
      ).results
        .map((row) => row.detail)
        .join("\n");
    expect(
      await plan(
        "SELECT CAST(updated_at/86400000 AS INTEGER) AS day, status, COUNT(*) FROM points_payments WHERE system_id='s' AND status IN ('confirmed','failed') AND updated_at>=1 GROUP BY day, status",
      ),
    ).toContain(
      "points_payments_system_idx (system_id=? AND status=? AND updated_at>?)",
    );
    expect(
      await plan(
        "SELECT CAST(at/86400000 AS INTEGER) AS day, AVG(ms) FROM points_calls WHERE system_id='s' AND at>=1 AND kind='transfer' GROUP BY day",
      ),
    ).toContain("points_calls_system_time_idx (system_id=? AND at>?)");
  });

  it("lets the 站长 set its calls a second, logged and told to its adder (第三批)", async () => {
    await online();
    const before = (await requireSystem(bindings, systemId)).rate;
    const system = await setRateByAdmin(bindings, admin.id, systemId, 5);
    expect(system.rate).toBe(5);
    const events = await listPointsEvents(bindings, systemId);
    expect(events.items[0]).toMatchObject({
      actor: "admin",
      action: "rate",
      note: `每秒最多调用 ${before} → 5`,
    });
    expect(
      await env.DB.prepare(
        "SELECT COUNT(*) AS n FROM notifications WHERE user_id=? AND kind='points_status' AND dedupe_key LIKE 'points_rate:%'",
      )
        .bind(owner.id)
        .first(),
    ).toEqual({ n: 1 });
    await expect(
      setRateByAdmin(bindings, admin.id, systemId, 0),
    ).rejects.toThrow("每秒最多调用要在");
  });

  it("tells its sender's list while claims are paused, a draw's sign-ups not being (redesign 07 §3)", async () => {
    await online();
    const fixed = await opened({
      mode: "fixed",
      totalAmount: "30",
      count: 3,
    });
    const draw = await opened({
      mode: "timed_draw",
      algorithm: "double_mean_v1",
      totalAmount: "30",
      count: 3,
      participantLimit: null,
      countdownSeconds: 86_400,
      distributeFullPool: true,
    });
    const paused = async (id: string) =>
      (await listActivities(bindings, sender.id)).items.find(
        (item) => item.id === id,
      )?.claimsPaused;
    expect(await paused(fixed.id)).toBeUndefined();
    await pauseSystem(bindings, owner.id, systemId, false, "在升级");
    expect(await paused(fixed.id)).toBe("points");
    expect(await paused(draw.id)).toBeUndefined();
  });

  it("settles a payout with no known result once: 标为发放失败 is final, never queried or sent again (sweep 2026-11-21 ADM-1)", async () => {
    await online();
    const hongbao = await opened({
      mode: "fixed",
      totalAmount: "30",
      count: 3,
    });
    const a = await actor();
    issuer.open(a.externalId, a.username, 0);
    const claimed = await claim(hongbao.id, a);
    const id = claimed.claim.payment?.id ?? "";
    await env.DB.prepare(
      "UPDATE points_payments SET status='unknown',reason='unknown',next_run_at=NULL WHERE id=?",
    )
      .bind(id)
      .run();
    const calls = issuer.calls.length;
    await failPayout(bindings, id, admin.id);
    expect(await payout(claimed.claim.id)).toMatchObject({
      status: "failed",
      reason: "admin",
      next_run_at: null,
    });
    // Once only: answered again, or 再查一次 after it, it says it moved.
    await expect(failPayout(bindings, id, admin.id)).rejects.toMatchObject({
      status: 409,
      code: "POINTS_PAYOUT_MOVED",
      message: "这笔发放的状态刚刚变了，刷新后再看。",
    });
    await expect(requeryPayout(bindings, id, admin.id)).rejects.toMatchObject({
      status: 409,
      code: "POINTS_PAYOUT_MOVED",
    });
    expect(await payout(claimed.claim.id)).toMatchObject({
      status: "failed",
      reason: "admin",
    });
    // No run takes it; the issuer is not called and nothing is paid.
    expect(await runPointsPayment(bindings, id)).toBe("skipped");
    expect(issuer.calls.length).toBe(calls);
    expect(issuer.accounts.get(a.externalId)?.available).toBe(0);
    const events = await listPointsEvents(bindings, systemId);
    expect(events.items[0]).toMatchObject({
      actor: "admin",
      action: "payout_failed",
    });
  });

  it("flags a day only with enough payouts, most refused for the recipient", () => {
    const day = (
      confirmed: number,
      noRecipient: number,
      notAllowed: number,
    ) => ({
      confirmed,
      noRecipient,
      notAllowed,
      otherFailed: 0,
      waiting: 0,
    });
    expect(failingDay(day(9, 11, 0))).toBe(true);
    expect(failingDay(day(10, 6, 4))).toBe(false);
    expect(failingDay(day(1, 18, 0))).toBe(false);
    expect(failingDay(day(2, 5, 13))).toBe(true);
  });
});

describe("结束了、还没发完的也占着额度 (§5, 2026-12-30)", () => {
  /** A 红包 of three 20 星星, two claimed and not sent, then over. */
  async function endedWithTwo() {
    const hongbao = await opened({
      mode: "fixed",
      totalAmount: "60",
      count: 3,
    });
    const ids: string[] = [];
    for (let i = 0; i < 2; i += 1) {
      const person = await actor();
      issuer.open(person.externalId, person.username, 0);
      ids.push((await claim(hongbao.id, person)).claim.payment?.id ?? "");
    }
    expect(await owed()).toEqual({ total: 6000, unsure: 0 });
    await over(hongbao.id);
    return { hongbao, ids: ids as [string, string] };
  }
  const draft = (totalAmount: string) =>
    createActivity(bindings, sender.id, {
      requestId: crypto.randomUUID(),
      activity: points({ mode: "fixed", totalAmount, count: 1 }),
    });
  /** A draft whose 定时开放 is due now. */
  async function due(totalAmount: string) {
    const next = await draft(totalAmount);
    const timed = await scheduleActivity(bindings, next.id, sender.id, {
      version: next.version,
      at: new Date(Date.now() + 3_600_000).toISOString(),
    });
    expect(timed.scheduledOpenAt).not.toBeNull();
    await env.DB.prepare("UPDATE activities SET scheduled_open_at=? WHERE id=?")
      .bind(Date.now() - 1, next.id)
      .run();
    return next;
  }

  const failure = (activityId: string) =>
    env.DB.prepare("SELECT schedule_failure FROM activities WHERE id=?")
      .bind(activityId)
      .first("schedule_failure");

  it("keeps it for the claims of an ended one, so the next cannot open on it and leave them unpaid", async () => {
    await online();
    const { ids } = await endedWithTwo();
    // What nobody claimed is free again; the two claims are not.
    expect(await owed()).toEqual({ total: 4000, unsure: 0 });
    const next = await draft("61");
    await expect(
      openActivity(bindings, next.id, sender.id, next.version),
    ).rejects.toMatchObject({
      code: "POINTS_OPENING_REFUSED",
      message:
        "余额不够：可用 100 星星，这个红包要 61 星星，你其他红包还要发 40 星星。",
    });
    // Paid, they are out of 额度 and out of the count, both.
    for (const id of ids) expect(await run(id)).toBe("confirmed");
    expect(await owed()).toEqual({ total: 0, unsure: 0 });
    const fits = await draft("60");
    expect(
      (await openActivity(bindings, fits.id, sender.id, fits.version)).status,
    ).toBe("active");
  });

  it("counts only payouts that may still take 额度, those that may not or have already as unsure", async () => {
    await online();
    const { hongbao, ids } = await endedWithTwo();
    const [first, second] = ids;
    const total = async (change: Record<string, string | number | null>) => {
      await setPayout(first, {
        status: "pending",
        reason: null,
        query_first: 0,
        resend_until: null,
        ...change,
      });
      const { total, unsure } = await owed();
      // The second waits throughout, for sure.
      return [total - 2000, unsure];
    };
    expect(await total({})).toEqual([2000, 0]);
    expect(await total({ status: "sending" })).toEqual([2000, 2000]);
    // No answer yet: it may have gone through.
    expect(await total({ query_first: 1, misses: 1 })).toEqual([2000, 2000]);
    // Asked about only, or not known for good: never sent again.
    expect(await total({ query_first: 1, reason: "final_query" })).toEqual([
      0, 0,
    ]);
    expect(await total({ status: "unknown", reason: "network" })).toEqual([
      0, 0,
    ]);
    // 重新发送 while it may still be asked for, which it may never be.
    const held = { status: "held", reason: "no_recipient" };
    expect(await total({ ...held, resend_until: Date.now() + 60_000 })).toEqual(
      [2000, 2000],
    );
    expect(await total({ ...held, resend_until: Date.now() - 1 })).toEqual([
      0, 0,
    ]);
    // Stopped for good: nothing of it is sent any more but what already is.
    await total({ status: "sending" });
    await env.DB.prepare(
      "UPDATE activities SET points_stop_reason='insufficient' WHERE id=?",
    )
      .bind(hongbao.id)
      .run();
    expect(await owed()).toEqual({ total: 2000, unsure: 2000 });
    await setPayout(first, { status: "confirmed", trade_no: "T-first" });
    expect(await owed()).toEqual({ total: 0, unsure: 0 });
    expect((await payoutById(second))?.status).toBe("pending");
  });

  it("does the same for an open one: its 结果不明 no longer holds any", async () => {
    await online();
    const hongbao = await opened({
      mode: "fixed",
      totalAmount: "60",
      count: 3,
    });
    const person = await actor();
    issuer.open(person.externalId, person.username, 0);
    const id = (await claim(hongbao.id, person)).claim.payment?.id ?? "";
    await setPayout(id, { status: "sending" });
    expect(await owed()).toEqual({ total: 6000, unsure: 2000 });
    await setPayout(id, { status: "unknown", reason: "network" });
    expect(await owed()).toEqual({ total: 4000, unsure: 0 });
  });

  it("asks a 定时开放 again while only what is being sent makes it short, and opens once that is known", async () => {
    await online();
    const { ids } = await endedWithTwo();
    const next = await due("60");
    // Both are gone from 额度, their answers not in yet: 60 left for 60.
    for (const id of ids) await setPayout(id, { status: "sending" });
    setAvailable(6000);
    expect(await openScheduled(bindings, next.id)).toMatchObject({
      kind: "retry",
    });
    // Whoever opens one by hand is told to wait, not to top up.
    const byHand = await draft("60");
    await expect(
      openActivity(bindings, byHand.id, sender.id, byHand.version),
    ).rejects.toMatchObject({
      code: "POINTS_UNREACHABLE",
      message:
        "你有红包还没发完，请稍后再试。余额不够：可用 60 星星，这个红包要 60 星星，你其他红包还要发 40 星星。",
    });
    // Ten minutes of that, and it is a draft again: read long after, its
    // reason does not say to try again soon.
    const late = await due("60");
    vi.spyOn(Date, "now").mockReturnValue(Date.now() + 11 * 60_000);
    expect(await openScheduled(bindings, late.id)).toEqual({ kind: "failed" });
    vi.mocked(Date.now).mockRestore();
    expect(await failure(late.id)).toBe(
      "余额不够：可用 60 星星，这个红包要 60 星星，你其他红包还要发 40 星星",
    );
    for (const id of ids)
      await setPayout(id, {
        status: "confirmed",
        trade_no: `T-${id}`,
        next_run_at: null,
      });
    expect(await openScheduled(bindings, next.id)).toEqual({ kind: "opened" });
  });

  it("asks a 定时开放 again when a payout is done while 额度 is asked: it is in both numbers", async () => {
    await online();
    const { ids } = await endedWithTwo();
    const [first] = ids;
    const next = await due("60");
    issuer.meanwhile = async (path) => {
      if (path !== "balance") return;
      issuer.meanwhile = undefined;
      expect(await run(first)).toBe("confirmed");
    };
    // 80 left, 60 to open with and 20 to pay still, 40 when it was counted.
    expect(await openScheduled(bindings, next.id)).toMatchObject({
      kind: "retry",
    });
    expect(await openScheduled(bindings, next.id)).toEqual({ kind: "opened" });
  });

  /** Past its deadline, its end not written down: nobody looked at it. */
  const overdue = (activityId: string) =>
    env.DB.prepare(
      "UPDATE activities SET deadline=?1,version=version+1 WHERE id=?2",
    )
      .bind(Date.now() - 1, activityId)
      .run();

  it("is not sure of what nobody claimed past the deadline until the end is written down", async () => {
    await online();
    const hongbao = await opened({
      mode: "fixed",
      totalAmount: "60",
      count: 3,
    });
    const person = await actor();
    issuer.open(person.externalId, person.username, 0);
    await claim(hongbao.id, person);
    expect(await owed()).toEqual({ total: 6000, unsure: 0 });
    const next = await due("80");
    await overdue(hongbao.id);
    // The one claimed is sure. The rest most likely goes to nobody.
    expect(await owed()).toEqual({ total: 6000, unsure: 4000 });
    expect(await openScheduled(bindings, next.id)).toMatchObject({
      kind: "retry",
    });
    // Its page, or the 5-minute sweep.
    await refreshActivityLifecycle(bindings, hongbao.id);
    expect(await owed()).toEqual({ total: 2000, unsure: 0 });
    expect(await openScheduled(bindings, next.id)).toEqual({ kind: "opened" });
  });

  it("takes a 定时开放 back to a draft when payouts waiting make it short for sure", async () => {
    await online();
    await endedWithTwo();
    const next = await due("61");
    expect(await openScheduled(bindings, next.id)).toEqual({ kind: "failed" });
    expect(await failure(next.id)).toBe(
      "余额不够：可用 100 星星，这个红包要 61 星星，你其他红包还要发 40 星星",
    );
  });

  it("counts a 限时开奖 closed and not drawn: to open another, not to stop another's draw", async () => {
    await online();
    const draw = await opened(TIMED);
    const entrant = await actor();
    issuer.open(entrant.externalId, entrant.username, 0);
    await claim(draw.id, entrant);
    expect(await owed()).toEqual({ total: 5000, unsure: 0 });
    // Its time passed, not closed yet.
    vi.spyOn(Date, "now").mockReturnValue(Date.now() + 2 * 86_400_000);
    expect(await owed()).toEqual({ total: 5000, unsure: 5000 });
    vi.mocked(Date.now).mockRestore();
    await env.DB.prepare(
      "UPDATE activities SET ended_at=?1,end_reason='expired',draw_state='settling',version=version+1 WHERE id=?2",
    )
      .bind(Date.now(), draw.id)
      .run();
    expect(await owed()).toEqual({ total: 5000, unsure: 5000 });
    const next = await draft("51");
    await expect(
      openActivity(bindings, next.id, sender.id, next.version),
    ).rejects.toThrow("你其他红包还要发 50 星星");
    // Another draw of the same sender's, due at the same moment.
    const other = {
      id: "another",
      authorId: sender.id,
      pointsSystemId: systemId,
    };
    expect(await pointsDrawStop(bindings, other, 10_000)).toBeNull();
    expect(await pointsDrawStop(bindings, other, 10_001)).toBe("insufficient");
    // Stopped, it draws nothing.
    const stop = (reason: string | null) =>
      env.DB.prepare("UPDATE activities SET points_stop_reason=? WHERE id=?")
        .bind(reason, draw.id)
        .run();
    await stop("key_removed");
    expect(await owed()).toEqual({ total: 0, unsure: 0 });
    await stop(null);
    // Nobody signed up: nothing to draw, nothing to pay.
    await env.DB.prepare("UPDATE activities SET registered_count=0 WHERE id=?")
      .bind(draw.id)
      .run();
    expect(await owed()).toEqual({ total: 0, unsure: 0 });
  });

  it("stops a draw only when it is sure to be short: not by what is being sent", async () => {
    await online();
    const { ids } = await endedWithTwo();
    const draw = {
      id: "a-draw",
      authorId: sender.id,
      pointsSystemId: systemId,
    };
    expect(await pointsDrawStop(bindings, draw, 6000)).toBeNull();
    // Two of 20 wait: 60 is all it may promise.
    expect(await pointsDrawStop(bindings, draw, 6100)).toBe("insufficient");
    // Both gone from 额度, the answers not in: still 60, not 20.
    for (const id of ids) await setPayout(id, { status: "sending" });
    setAvailable(6000);
    expect(await pointsDrawStop(bindings, draw, 6000)).toBeNull();
    // Nor by those with no account there, who may never have it sent again.
    for (const id of ids)
      await setPayout(id, {
        status: "held",
        reason: "no_recipient",
        resend_until: Date.now() + 60_000,
      });
    expect(await pointsDrawStop(bindings, draw, 6000)).toBeNull();
    expect(await pointsDrawStop(bindings, draw, 6100)).toBe("insufficient");
    issuer.down = true;
    expect(await pointsDrawStop(bindings, draw, 6100)).toBeNull();
  });

  it("reads one's own 红包 by index, not every payout", async () => {
    await online();
    await endedWithTwo();
    const [sql, ...others] = await preparing(() => owed());
    expect(others).toEqual([]);
    const plan = await planOf(sql, sender.id, systemId, "", Date.now());
    // The names of a 红包's own hooks are a list within its row.
    expect(
      plan.filter(
        (step) => step.startsWith("SCAN") && !step.includes("json_each"),
      ),
    ).toEqual([]);
  });
});

describe("同一刻开放的两个 (§5, 2026-12-31)", () => {
  const draft = (totalAmount: string) =>
    createActivity(bindings, sender.id, {
      requestId: crypto.randomUUID(),
      activity: points({ mode: "fixed", totalAmount, count: 1 }),
    });
  type Draft = Awaited<ReturnType<typeof draft>>;
  const open = ({ id, version }: Draft) =>
    openActivity(bindings, id, sender.id, version);
  const running = async (...drafts: Draft[]) =>
    (
      await env.DB.prepare(
        `SELECT COUNT(*) AS n FROM activities WHERE opened_at IS NOT NULL
          AND id IN (SELECT value FROM json_each(?))`,
      )
        .bind(JSON.stringify(drafts.map(({ id }) => id)))
        .first<{ n: number }>()
    )?.n;
  /** 额度 is answered only once this many ask: each has seen no other open. */
  function together(count: number) {
    let asking = 0;
    let all = () => {};
    const met = new Promise<void>((resolve) => {
      all = resolve;
    });
    issuer.calls = [];
    issuer.meanwhile = async (path) => {
      if (path !== "balance") return;
      asking += 1;
      if (asking >= count) all();
      await met;
    };
  }
  const asked = () => issuer.calls.filter((path) => path === "balance").length;

  it("opens only one of two that 额度 covers one of", async () => {
    await online();
    const drafts = [await draft("60"), await draft("60")] as const;
    together(2);
    const answers = await Promise.allSettled(drafts.map(open));
    expect(await running(...drafts)).toBe(1);
    expect(answers.filter(({ status }) => status === "fulfilled").length).toBe(
      1,
    );
    expect(answers.find(({ status }) => status === "rejected")).toMatchObject({
      reason: {
        code: "POINTS_OPENING_REFUSED",
        message:
          "余额不够：可用 100 星星，这个红包要 60 星星，你其他红包还要发 60 星星。",
      },
    });
    expect(asked()).toBe(3);
  });

  it("opens both when it covers both, 额度 asked again for the later one", async () => {
    await online();
    const drafts = [await draft("60"), await draft("40")] as const;
    together(2);
    await Promise.all(drafts.map(open));
    expect(await running(...drafts)).toBe(2);
    expect(asked()).toBe(3);
    expect(await owed()).toEqual({ total: 10_000, unsure: 0 });
  });

  it("does so for two 定时开放 of the same minute: the other is a draft again, told why", async () => {
    await online();
    const drafts = [await draft("60"), await draft("70")] as const;
    for (const { id, version } of drafts)
      await scheduleActivity(bindings, id, sender.id, {
        version,
        at: new Date(Date.now() + 3_600_000).toISOString(),
      });
    await env.DB.prepare(
      "UPDATE activities SET scheduled_open_at=? WHERE id IN (?,?)",
    )
      .bind(Date.now() - 1, ...drafts.map(({ id }) => id))
      .run();
    together(2);
    const outcomes = await Promise.all(
      drafts.map(({ id }) => openScheduled(bindings, id)),
    );
    expect(outcomes.map(({ kind }) => kind).sort()).toEqual([
      "failed",
      "opened",
    ]);
    const lost = drafts[outcomes.findIndex(({ kind }) => kind === "failed")];
    expect(
      await env.DB.prepare("SELECT schedule_failure FROM activities WHERE id=?")
        .bind(lost?.id)
        .first("schedule_failure"),
    ).toMatch(/^余额不够：可用 100 星星，.+你其他红包还要发 [67]0 星星$/);
  });

  it("does not begin again without end while others keep opening; a 定时开放 comes back in a second", async () => {
    await online();
    const others = await Promise.all(
      Array.from({ length: 10 }, () => draft("1")),
    );
    const last = await draft("10");
    const each = async (path: string) => {
      const next = path === "balance" && others.shift();
      if (!next) return;
      issuer.meanwhile = undefined;
      await open(next);
      issuer.meanwhile = each;
    };
    issuer.meanwhile = each;
    await expect(open(last)).rejects.toMatchObject({
      status: 409,
      code: "POINTS_OPENING_BUSY",
      message: "你有别的红包正在同时开放。草稿已保存，可以再试一次。",
    });
    expect(others).toHaveLength(5);
    await env.DB.prepare("UPDATE activities SET scheduled_open_at=? WHERE id=?")
      .bind(Date.now() - 1, last.id)
      .run();
    const again = await openScheduled(bindings, last.id);
    expect(again).toEqual({ kind: "retry", at: expect.any(Number) });
    expect("at" in again && again.at - Date.now()).toBeLessThanOrEqual(1000);
    expect(others).toEqual([]);
    expect(await openScheduled(bindings, last.id)).toEqual({ kind: "opened" });
  });

  it("is not held up by another person's, nor by one's own of another 积分", async () => {
    await online();
    const mine = await draft("60");
    const stars = systemId;
    systemId = await systemNamed("金币");
    await online();
    const coins = await draft("60");
    systemId = stars;
    const other = await actor();
    issuer.open(other.externalId, other.username, 100_00, "other-key");
    await saveKey(bindings, other.id, systemId, "other-key");
    const theirs = await createActivity(bindings, other.id, {
      requestId: crypto.randomUUID(),
      activity: points({ mode: "fixed", totalAmount: "60", count: 1 }),
    });
    issuer.calls = [];
    issuer.meanwhile = async (path) => {
      if (path !== "balance") return;
      issuer.meanwhile = undefined;
      await open(coins);
      await openActivity(bindings, theirs.id, other.id, theirs.version);
    };
    await open(mine);
    expect(asked()).toBe(3);
  });
});

describe("没拿到回复的一笔 (§5 §8, 2026-12-31)", () => {
  /** A 红包 of 80, claimed by so many, 20 each, not all; none sent. */
  async function claimed(count = 2) {
    const hongbao = await opened({
      mode: "fixed",
      totalAmount: "80",
      count: 4,
    });
    const people: { id: string; user: Actor }[] = [];
    for (let i = 0; i < count; i += 1) {
      const user = await actor();
      issuer.open(user.externalId, user.username, 0);
      const { claim: made } = await claim(hongbao.id, user);
      people.push({ id: made.payment?.id ?? "", user });
    }
    const [first, second] = people as [
      (typeof people)[number],
      (typeof people)[number],
    ];
    return { hongbao, first, second };
  }
  const has = (user: Actor) => issuer.accounts.get(user.externalId)?.available;
  const rowOf = (id: string) =>
    env.DB.prepare("SELECT * FROM points_payments WHERE id=?")
      .bind(id)
      .first<PointsPaymentRow>();
  const stopOf = (id: string) =>
    env.DB.prepare("SELECT points_stop_reason FROM activities WHERE id=?")
      .bind(id)
      .first<string>("points_stop_reason");
  /** Sent, and the answer lost: `paid` if the issuer made it all the same. */
  async function unanswered(id: string, paid: boolean) {
    if (paid) issuer.lost = true;
    else issuer.down = true;
    expect(await run(id)).toBe("retry");
    issuer.lost = false;
    issuer.down = false;
    issuer.calls = [];
  }

  it.each([
    { paid: true, status: "confirmed", reason: null, got: 2000 },
    { paid: false, status: "failed", reason: "stopped", got: 0 },
  ])(
    "asks before it settles one whose 红包 额度 stopped since (paid: $paid)",
    async ({ paid, status, reason, got }) => {
      await online();
      const { hongbao, first, second } = await claimed(3);
      await unanswered(first.id, paid);
      const waiting = await rowOf(first.id);
      setAvailable(500);
      expect(await run(second.id)).toBe("failed");
      expect(await stopOf(hongbao.id)).toBe("insufficient");
      // As it was, for its own time; the third is not sent, without a call.
      expect(await rowOf(first.id)).toEqual(waiting);
      expect(
        (
          await env.DB.prepare(
            "SELECT status,reason FROM points_payments WHERE activity_id=? AND id NOT IN (?,?)",
          )
            .bind(hongbao.id, first.id, second.id)
            .all()
        ).results,
      ).toEqual([{ status: "failed", reason: "stopped" }]);
      issuer.calls = [];
      // There is 额度 again: still not sent a second time.
      setAvailable(10_000);
      expect(await run(first.id)).toBe(status);
      expect(await rowOf(first.id)).toMatchObject({ status, reason });
      expect(issuer.calls).toEqual(["query"]);
      expect(has(first.user)).toBe(got);
    },
  );

  it("asks a stopped one as often as any, then leaves it 结果不明", async () => {
    await online();
    const { first, second } = await claimed();
    await unanswered(first.id, true);
    setAvailable(500);
    expect(await run(second.id)).toBe("failed");
    issuer.down = true;
    issuer.calls = [];
    for (const next of ["retry", "retry", "final", "unknown"])
      expect(await run(first.id)).toBe(next);
    expect(await rowOf(first.id)).toMatchObject({
      status: "unknown",
      reason: "network",
      done_at: null,
    });
    expect(issuer.calls).toEqual(["query", "query", "query", "query"]);
    // 再查一次 asks, stopped or not.
    issuer.down = false;
    await requeryPayout(bindings, first.id, admin.id);
    expect(await run(first.id)).toBe("confirmed");
    expect(has(first.user)).toBe(2000);
  });

  it("sends one again that is not there where its 红包 had ended before the 额度 ran short", async () => {
    await online();
    const { hongbao, first, second } = await claimed();
    await unanswered(first.id, false);
    await over(hongbao.id);
    setAvailable(500);
    expect(await run(second.id)).toBe("failed");
    setAvailable(10_000);
    expect(await run(first.id)).toBe("absent");
    expect(await run(first.id)).toBe("confirmed");
    expect(has(first.user)).toBe(2000);
  });

  it("leaves one 结果不明 when its key is gone, and asks once the same account has one again", async () => {
    await online();
    const { hongbao, first, second } = await claimed();
    await unanswered(first.id, true);
    await removeKey(bindings, sender.id, systemId);
    expect(await stopOf(hongbao.id)).toBe("key_removed");
    expect(await run(first.id)).toBe("unknown");
    expect(await run(second.id)).toBe("failed");
    expect(await rowOf(first.id)).toMatchObject({
      status: "unknown",
      reason: "key_removed",
      next_run_at: null,
    });
    expect(issuer.calls).toEqual([]);
    await requeryPayout(bindings, first.id, admin.id);
    expect(await run(first.id)).toBe("unknown");
    // Another account's is no use to it (§8).
    issuer.open("77", "other", 10_000, "other-key");
    await expect(
      saveKey(bindings, sender.id, systemId, "other-key"),
    ).rejects.toMatchObject({ code: "POINTS_KEY_ACCOUNT" });
    issuer.keys.set("sender-key-2", sender.externalId);
    await saveKey(bindings, sender.id, systemId, "sender-key-2");
    await requeryPayout(bindings, first.id, admin.id);
    expect(await run(first.id)).toBe("confirmed");
    expect(has(first.user)).toBe(2000);
    expect(issuer.calls.filter((path) => path === "transfer")).toEqual([]);
    // Nothing is waited for now.
    await saveKey(bindings, sender.id, systemId, "other-key");
  });

  it("leaves one 结果不明 when its key is turned down, and ends the 红包", async () => {
    await online();
    const { hongbao, first, second } = await claimed();
    await unanswered(first.id, true);
    issuer.keys.delete("sender-key");
    expect(await run(first.id)).toBe("unknown");
    expect(await rowOf(first.id)).toMatchObject({
      status: "unknown",
      reason: "key_invalid",
      done_at: null,
    });
    expect(await stopOf(hongbao.id)).toBe("key_invalid");
    expect(await rowOf(second.id)).toMatchObject({
      status: "failed",
      reason: "stopped",
    });
    expect(issuer.calls).toEqual(["query"]);
    // Its sender is told, once.
    const told = await env.DB.prepare(
      "SELECT COUNT(*) AS n FROM notifications WHERE user_id=? AND kind='points_hongbao_ended'",
    )
      .bind(sender.id)
      .first<number>("n");
    expect(told).toBe(1);
  });

  it("asks where the system is 下架, with nothing said of a pause", async () => {
    await online();
    const { first, second } = await claimed(3);
    await unanswered(first.id, true);
    await unanswered(second.id, false);
    await retireSystem(bindings, admin.id, systemId, true);
    issuer.down = true;
    await env.DB.prepare("UPDATE points_systems SET missed_in_row=4 WHERE id=?")
      .bind(systemId)
      .run();
    expect(await run(first.id)).toBe("retry");
    expect((await requireSystem(bindings, systemId)).breaker_until).toBeNull();
    // Nor that it is over, of one it had before.
    await env.DB.prepare(
      "UPDATE points_systems SET breaker_noticed_at=1 WHERE id=?",
    )
      .bind(systemId)
      .run();
    issuer.down = false;
    issuer.calls = [];
    expect(await run(first.id)).toBe("confirmed");
    expect(
      (await listPointsEvents(bindings, systemId)).items.map(
        ({ action }) => action,
      ),
    ).not.toContain("breaker_end");
    expect(await run(second.id)).toBe("failed");
    expect(await rowOf(second.id)).toMatchObject({ reason: "stopped" });
    expect(issuer.calls).toEqual(["query", "query"]);
  });

  it("asks nothing at an address changed and not reviewed before 下架", async () => {
    await online();
    const { first, second } = await claimed();
    await unanswered(first.id, true);
    await pauseSystem(bindings, owner.id, systemId, false);
    const moved = await requireSystem(bindings, systemId);
    await updateSystem(
      bindings,
      owner.id,
      systemId,
      {
        name: moved.name,
        unit: moved.unit,
        step: moved.step,
        issuerName: moved.issuer_name,
        baseUrl: "https://stars.test/moved/",
        intro: "",
        keyGuide: "",
        noRecipient: "",
        arrival: "",
        notAllowed: "",
        insufficient: "",
        keyInvalid: "",
        rate: moved.rate,
      },
      moved.version,
    );
    expect(await run(first.id)).toBe("later");
    // Tried by its owner, reviewed by nobody.
    await env.DB.prepare(
      "UPDATE points_systems SET passed_endpoint_version=endpoint_version WHERE id=?",
    )
      .bind(systemId)
      .run();
    await retireSystem(bindings, owner.id, systemId, false);
    expect(await run(first.id)).toBe("unknown");
    expect(await rowOf(first.id)).toMatchObject({ reason: "retired" });
    expect(await run(second.id)).toBe("failed");
    // Nor by 再查一次.
    await requeryPayout(bindings, first.id, admin.id);
    expect(await run(first.id)).toBe("unknown");
    expect(issuer.calls).toEqual([]);
  });

  it("does not wait for a paused system to say one with no key cannot be asked about", async () => {
    await online();
    const { first } = await claimed();
    await unanswered(first.id, true);
    await removeKey(bindings, sender.id, systemId);
    await pauseSystem(bindings, admin.id, systemId, true);
    expect(await run(first.id)).toBe("unknown");
    expect(issuer.calls).toEqual([]);
  });

  /** Another account at the issuer, with a key of its own. */
  const another = () => issuer.open("77", "other", 10_000, "other-key");
  const account = async () =>
    (await listMyKeys(bindings, sender.id))[0]?.key.accountUsername;

  it.each([
    [{ status: "sending" }, true],
    [{ query_first: 1, misses: 1 }, true],
    [{ query_first: 1, reason: "final_query" }, true],
    [{ status: "unknown", reason: "network" }, true],
    // Never sent, not sent, or known: whose account it was is all the same.
    [{}, false],
    [{ status: "held", reason: "no_recipient" }, false],
    [{ status: "failed", reason: "not_allowed" }, false],
    [{ status: "confirmed", trade_no: "S0" }, false],
  ] as const)("keeps the key to its account: %o, %s", async (change, kept) => {
    await online();
    another();
    const { first } = await claimed(1);
    if (Object.keys(change).length) await setPayout(first.id, change);
    const until =
      "status" in change && change.status === "unknown"
        ? "等站长核对完，才能换成别的账户的密钥。"
        : "等有了结果，才能换成别的账户的密钥。";
    const which = `你有 1 笔发放还不确定 stars.test 有没有收到，只有原来的账户 @${sender.username} 查得到`;
    const swap = () => saveKey(bindings, sender.id, systemId, "other-key");
    if (kept) {
      await expect(swap()).rejects.toMatchObject({
        status: 409,
        code: "POINTS_KEY_ACCOUNT",
        message: `${which}。${until}`,
      });
      expect(await account()).toBe(sender.username);
      // Nor by way of taking it away first.
      await removeKey(bindings, sender.id, systemId);
      await expect(swap()).rejects.toMatchObject({
        message: until.startsWith("等站长")
          ? `${which}，而它的密钥已经删掉。等站长核对完，才能换成别的账户的密钥；填回 @${sender.username} 的密钥，站长就能再查一次。`
          : `${which}，而它的密钥已经删掉。请先填一把 @${sender.username} 的密钥，${until}`,
      });
      expect(await account()).toBeUndefined();
      // The same account's goes on, new or in place of the last.
      for (const key of ["sender-key-2", "sender-key-3"]) {
        issuer.keys.set(key, sender.externalId);
        await saveKey(bindings, sender.id, systemId, key);
      }
      expect(await account()).toBe(sender.username);
    } else {
      await swap();
      expect(await account()).toBe("other");
    }
  });

  it("goes by the last account, not one before it", async () => {
    await online();
    another();
    await removeKey(bindings, sender.id, systemId);
    await saveKey(bindings, sender.id, systemId, "other-key");
    // Both filled in at the same moment: still the later one.
    await env.DB.prepare(
      "UPDATE points_keys SET created_at=1 WHERE system_id=?",
    )
      .bind(systemId)
      .run();
    const { first } = await claimed(1);
    await setPayout(first.id, { query_first: 1, misses: 1 });
    await removeKey(bindings, sender.id, systemId);
    await expect(
      saveKey(bindings, sender.id, systemId, "sender-key"),
    ).rejects.toMatchObject({ code: "POINTS_KEY_ACCOUNT" });
    await saveKey(bindings, sender.id, systemId, "other-key");
  });

  it("says how many wait, and how many of them for the 站长", async () => {
    await online();
    another();
    const { first, second } = await claimed(3);
    await setPayout(first.id, { status: "unknown", reason: "network" });
    await setPayout(second.id, { query_first: 1, misses: 1 });
    await env.DB.prepare(
      "UPDATE points_keys SET status='invalid' WHERE system_id=? AND author_id=?",
    )
      .bind(systemId, sender.id)
      .run();
    await expect(
      saveKey(bindings, sender.id, systemId, "other-key"),
    ).rejects.toMatchObject({
      message: `你有 2 笔发放还不确定 stars.test 有没有收到，只有原来的账户 @${sender.username} 查得到，而它的密钥已经失效。请先填一把 @${sender.username} 的密钥，等都有了结果（其中 1 笔要站长核对），才能换成别的账户的密钥。`,
    });
  });

  it("is not another sender's, nor another system's, to wait for", async () => {
    await online();
    another();
    const { first } = await claimed(1);
    await setPayout(first.id, { query_first: 1 });
    const someone = await actor();
    issuer.open(someone.externalId, someone.username, 0, "someone-key");
    await saveKey(bindings, someone.id, systemId, "someone-key");
    await saveKey(bindings, someone.id, systemId, "other-key");
    systemId = await systemNamed("金币");
    await online();
    await saveKey(bindings, sender.id, systemId, "other-key");
  });

  it.each(["changed", "filled in again"])(
    "asks in the write itself: a payout let through just before a key is %s",
    async (how) => {
      await online();
      another();
      const { hongbao, first } = await claimed(1);
      await over(hongbao.id);
      if (how !== "changed") await removeKey(bindings, sender.id, systemId);
      const write =
        how === "changed"
          ? "UPDATE points_keys SET version"
          : "INSERT INTO points_keys";
      let runs = 0;
      const DB = {
        batch: (statements: D1PreparedStatement[]) => env.DB.batch(statements),
        prepare: (sql: string) => {
          const statement = env.DB.prepare(sql);
          if (!sql.startsWith(write)) return statement;
          return {
            bind: (...values: unknown[]) => ({
              run: async () => {
                runs += 1;
                await setPayout(first.id, { status: "sending" });
                return statement.bind(...values).run();
              },
            }),
          };
        },
      } as unknown as D1Database;
      await expect(
        saveKey({ ...bindings, DB }, sender.id, systemId, "other-key"),
      ).rejects.toMatchObject({ code: "POINTS_KEY_ACCOUNT" });
      expect(runs).toBe(1);
      expect(await account()).toBe(
        how === "changed" ? sender.username : undefined,
      );
    },
  );
});

describe("一次叫醒很多笔 (§12, 2026-12-30)", () => {
  /** A 红包 claimed by so many, none sent. */
  async function claimed(count: number) {
    const hongbao = await opened({
      mode: "fixed",
      totalAmount: String(count),
      count,
    });
    const ids: string[] = [];
    for (let i = 0; i < count; i += 1) {
      const person = await actor();
      issuer.open(person.externalId, person.username, 0);
      ids.push((await claim(hongbao.id, person)).claim.payment?.id ?? "");
    }
    return { hongbao, ids };
  }
  const setRate = (rate: number) =>
    env.DB.prepare("UPDATE points_systems SET rate=? WHERE id=?")
      .bind(rate, systemId)
      .run();
  const forgetCalls = () =>
    env.DB.prepare("UPDATE points_calls SET at=at-2000 WHERE system_id=?")
      .bind(systemId)
      .run();
  const transfers = () =>
    issuer.calls.filter((path) => path === "transfer").length;

  it("spaces them at the issuer's calls a second, and the sweep leaves them alone until their time", async () => {
    await online();
    await setRate(3);
    const { hongbao, ids } = await claimed(8);
    const before = Date.now();
    await wakeActivityPoints(bindings, hongbao.id);
    expect(woken().map((one) => one.delay)).toEqual([0, 0, 0, 1, 1, 1, 2, 2]);
    expect(new Set(woken().map((one) => one.id))).toEqual(new Set(ids));
    for (const { id, delay } of woken())
      expect((await payoutById(id))?.next_run_at ?? 0).toBeGreaterThanOrEqual(
        before + delay * 1000,
      );
    // Not before its time, by a message of an earlier wake.
    const late = woken().at(-1)?.id ?? "";
    expect(await runPointsPayment(bindings, late)).toBe("skipped");
    // The three whose time is now were sent for: the sweep may again, not
    // the other five.
    const swept = async () => {
      vi.mocked(env.PAYMENT_QUEUE.sendBatch).mockClear();
      await sweepPointsPayments(bindings);
      return woken().filter((one) => ids.includes(one.id)).length;
    };
    expect(await swept()).toBe(3);
    // Their messages lost, it sends them once their time has passed.
    await env.DB.prepare(
      "UPDATE points_payments SET next_run_at=next_run_at-5000 WHERE activity_id=?",
    )
      .bind(hongbao.id)
      .run();
    expect(await swept()).toBe(8);
  });

  it("wakes only what waits now: not one done, being sent, or waiting for a later try", async () => {
    await online();
    const { ids } = await claimed(5);
    const [done, sending, later, held, now] = ids as [
      string,
      string,
      string,
      string,
      string,
    ];
    expect(await run(done)).toBe("confirmed");
    await setPayout(sending, { status: "sending" });
    const at = Date.now() + 60_000;
    await setPayout(later, { next_run_at: at, misses: 1, query_first: 1 });
    await setPayout(held, { status: "held", next_run_at: null });
    await wakePointsPayments(bindings, [...ids, "pp_nobody"]);
    expect(woken()).toEqual([{ id: now, delay: 0 }]);
    expect((await payoutById(later))?.next_run_at).toBe(at);
    vi.mocked(env.PAYMENT_QUEUE.sendBatch).mockClear();
    await wakePointsPayments(bindings, []);
    expect(wakes()).toEqual([]);
  });

  it("spaces each system's by its own", async () => {
    await online();
    await setRate(1);
    const stars = await claimed(2);
    systemId = await systemNamed("金币");
    await online();
    await setRate(1);
    const coins = await claimed(2);
    vi.mocked(env.PAYMENT_QUEUE.sendBatch).mockClear();
    await wakePointsPayments(bindings, [...stars.ids, ...coins.ids]);
    for (const { ids } of [stars, coins])
      expect(
        woken()
          .filter((one) => ids.includes(one.id))
          .map((one) => one.delay),
      ).toEqual([0, 1]);
  });

  it("looks each up by its id, not among all that wait on the site", async () => {
    await online();
    const { ids } = await claimed(2);
    const [sql] = await preparing(() => wakePointsPayments(bindings, ids));
    const plan = await planOf(sql, Date.now(), JSON.stringify(ids));
    expect(plan.filter((step) => /^SEARCH p /.test(step))).toEqual([
      expect.stringContaining("(id=?)"),
    ]);
    expect(
      plan.filter((step) => /^SCAN (p|points_payments)\b/.test(step)),
    ).toEqual([]);
  });

  it("lets only its calls a second through when many run at one moment", async () => {
    await online();
    await setRate(3);
    const { ids } = await claimed(10);
    await forgetCalls();
    const sent = transfers();
    const answers = await Promise.all(
      ids.map((id) => runPointsPayment(bindings, id)),
    );
    expect(answers.filter((answer) => answer === "confirmed")).toHaveLength(3);
    expect(answers.filter((answer) => answer === "later")).toHaveLength(7);
    expect(transfers() - sent).toBe(3);
    // The seven wait as they were.
    const rows = await env.DB.prepare(
      `SELECT status,attempts,COUNT(*) AS n FROM points_payments
        WHERE id IN (SELECT value FROM json_each(?)) GROUP BY status,attempts`,
    )
      .bind(JSON.stringify(ids))
      .all();
    expect(rows.results).toEqual([
      { status: "confirmed", attempts: 1, n: 3 },
      { status: "pending", attempts: 0, n: 7 },
    ]);
  });

  it.each([
    { rate: 1, count: 4 },
    { rate: 3, count: 12 },
  ])(
    "pays all tried again together at an issuer that refuses what is over its $rate a second",
    async ({ rate, count }) => {
      await online();
      await setRate(rate);
      const { ids } = await claimed(count);
      // The queue and the clock, kept here: a message runs at its time.
      let now = Date.now() + 60_000;
      vi.spyOn(Date, "now").mockImplementation(() => now);
      const queue = ids.map((id) => ({ id, at: now }));
      vi.mocked(env.PAYMENT_QUEUE.send).mockImplementation(
        async (body, options) => {
          queue.push({
            id: (body as { id: string }).id,
            at: now + 1000 * (options?.delaySeconds ?? 0),
          });
          return {
            metadata: { metrics: { backlogCount: 0, backlogBytes: 0 } },
          };
        },
      );
      // No first send was answered.
      for (const id of ids)
        await setPayout(id, { misses: 1, query_first: 1, next_run_at: now });
      issuer.limit = rate;
      while (queue.length > 0) {
        queue.sort((a, b) => a.at - b.at);
        const next = queue.shift();
        if (!next) break;
        now = Math.max(now, next.at);
        await runPointsPayment(bindings, next.id);
      }
      vi.mocked(Date.now).mockRestore();
      expect(issuer.refused).toBe(0);
      const rows = await env.DB.prepare(
        `SELECT status,misses,COUNT(*) AS n FROM points_payments
        WHERE id IN (SELECT value FROM json_each(?)) GROUP BY status,misses`,
      )
        .bind(JSON.stringify(ids))
        .all();
      expect(rows.results).toEqual([
        { status: "confirmed", misses: 1, n: count },
      ]);
    },
  );

  const pause = (ms: number) =>
    new Promise<void>((resolve) => setTimeout(resolve, ms));
  const between = (from: number, to: number) =>
    from + (to - from) * Math.random();

  /**
   * The database as far off as Stage's was found: 100 to 400 ms a trip, its
   * answers held up now and then: of every three seconds, the first half.
   */
  function farOff(db: D1Database): D1Database {
    const from = Date.now();
    const heldUp = () => Math.max(0, 1500 - ((Date.now() - from) % 3000));
    const trip = async <T>(work: () => Promise<T>) => {
      await pause(between(50, 200));
      const answer = await work();
      await pause(heldUp() + between(50, 200));
      return answer;
    };
    const near = new WeakMap<object, D1PreparedStatement>();
    const far = (statement: D1PreparedStatement): D1PreparedStatement => {
      const answered = {
        bind: (...values: unknown[]) => far(statement.bind(...values)),
        run: () => trip(() => statement.run()),
        all: () => trip(() => statement.all()),
        first: (column?: string) =>
          trip(() =>
            column === undefined ? statement.first() : statement.first(column),
          ),
      } as D1PreparedStatement;
      near.set(answered, statement);
      return answered;
    };
    return {
      prepare: (sql: string) => far(db.prepare(sql)),
      batch: (statements: D1PreparedStatement[]) =>
        trip(() => db.batch(statements.map((one) => near.get(one) ?? one))),
    } as D1Database;
  }

  it("never has more than its calls a second reach the issuer, slow as the database and the issuer are", async () => {
    await online();
    const { ids } = await claimed(24);
    await setRate(5);
    await forgetCalls();
    // Every fourth was sent before and not answered: asked for first.
    const asked = ids.filter((_, index) => index % 4 === 0);
    for (const id of asked) await setPayout(id, { misses: 1, query_first: 1 });
    const system = await requireSystem(bindings, systemId);
    const slow: ApiBindings = { ...bindings, DB: farOff(env.DB) };
    const runs: Promise<unknown>[] = [];
    const deliver = (id: string, delaySeconds = 0) =>
      runs.push(
        pause(delaySeconds * 1000 + between(0, 100)).then(() =>
          runPointsPayment(slow, id),
        ),
      );
    vi.mocked(env.PAYMENT_QUEUE.send).mockImplementation(
      async (body, options) => {
        const delaySeconds = options?.delaySeconds ?? 0;
        // One refused waits a minute: told below, not waited for.
        if (delaySeconds < 60)
          deliver((body as { id: string }).id, delaySeconds);
        return { metadata: { metrics: { backlogCount: 0, backlogBytes: 0 } } };
      },
    );
    issuer.calls = [];
    issuer.taken = [];
    issuer.limit = 5;
    issuer.meanwhile = () => pause(between(80, 400));
    for (const id of ids) deliver(id);
    // Its sender looks at 额度 now and then.
    const looks: Promise<{ kind: string }>[] = [];
    for (let done = 0; done < runs.length; ) {
      looks.push(availableNow(slow, sender.id, system));
      const seen = runs.length;
      await Promise.all([...runs.slice(done, seen), pause(1000)]);
      done = seen;
    }
    for (const look of await Promise.all(looks)) expect(look.kind).toBe("ok");
    expect(issuer.refused).toBe(0);
    expect([...issuer.calls].sort()).toEqual([
      ...looks.map(() => "balance"),
      ...asked.map(() => "query"),
      ...ids.map(() => "transfer"),
    ]);
    const rows = await env.DB.prepare(
      `SELECT status,misses,COUNT(*) AS n FROM points_payments
        WHERE id IN (SELECT value FROM json_each(?)) GROUP BY status,misses`,
    )
      .bind(JSON.stringify(ids))
      .all();
    expect(rows.results).toEqual([
      { status: "confirmed", misses: 0, n: 18 },
      { status: "confirmed", misses: 1, n: 6 },
    ]);
  }, 90_000);

  it("counts a payout until its answer, and for a second after it", async () => {
    await online();
    await setRate(2);
    const { ids } = await claimed(3);
    const third = ids.pop() ?? "";
    await forgetCalls();
    let answer = () => {};
    const answered = new Promise<void>((resolve) => {
      answer = resolve;
    });
    issuer.calls = [];
    issuer.meanwhile = () => answered;
    const both = ids.map((id) => runPointsPayment(bindings, id));
    await vi.waitFor(() => expect(issuer.calls).toHaveLength(2));
    await pause(1200);
    expect(await runPointsPayment(bindings, third)).toBe("later");
    answer();
    expect(await Promise.all(both)).toEqual(["confirmed", "confirmed"]);
    expect(await runPointsPayment(bindings, third)).toBe("later");
    expect(issuer.calls).toHaveLength(2);
    await pause(1200);
    expect(await runPointsPayment(bindings, third)).toBe("confirmed");
  });

  it("has any other call wait for its place too, which it keeps until its answer", async () => {
    await online();
    await setRate(2);
    const { ids } = await claimed(1);
    const id = ids[0] ?? "";
    await forgetCalls();
    const system = await requireSystem(bindings, systemId);
    const look = () => availableNow(bindings, sender.id, system);
    // Two asked and not answered yet, for longer than a second.
    let answer = () => {};
    const answered = new Promise<void>((resolve) => {
      answer = resolve;
    });
    issuer.calls = [];
    issuer.meanwhile = () => answered;
    const both = [look(), look()];
    await vi.waitFor(() => expect(issuer.calls).toHaveLength(2));
    await pause(1200);
    const third = look();
    expect(await runPointsPayment(bindings, id)).toBe("later");
    // Nobody reads them as calls yet.
    const listed = async () =>
      (await listCallRecords(bindings, systemId, undefined)).items.length;
    const before = await listed();
    expect(issuer.calls).toHaveLength(2);
    answer();
    await Promise.all(both);
    expect(await listed()).toBe(before + 2);
    // A second after their answers, no sooner.
    expect(await runPointsPayment(bindings, id)).toBe("later");
    const at = Date.now();
    expect((await third).kind).toBe("ok");
    expect(Date.now() - at).toBeGreaterThanOrEqual(900);
    expect(issuer.calls).toHaveLength(3);
    expect(await listed()).toBe(before + 3);
  });

  it("gives such a call the next place, before the payouts that ask for it", async () => {
    await online();
    await setRate(1);
    const { ids } = await claimed(2);
    const [first = "", second = ""] = ids;
    await forgetCalls();
    const system = await requireSystem(bindings, systemId);
    issuer.calls = [];
    issuer.meanwhile = () => pause(300);
    const sent = runPointsPayment(bindings, first);
    await vi.waitFor(() => expect(issuer.calls).toHaveLength(1));
    const looks = [1, 2].map(() => availableNow(bindings, sender.id, system));
    await pause(100);
    // It asks far more often than they do.
    while ((await runPointsPayment(bindings, second)) === "later")
      await pause(20);
    expect(await sent).toBe("confirmed");
    for (const look of await Promise.all(looks)) expect(look.kind).toBe("ok");
    expect(issuer.calls).toEqual([
      "transfer",
      "balance",
      "balance",
      "transfer",
    ]);
  }, 30_000);

  it("keeps a payout's place until its call is written down, in the one write", async () => {
    await online();
    await setRate(1);
    const { ids } = await claimed(2);
    const [first = "", second = ""] = ids;
    await forgetCalls();
    issuer.calls = [];
    await env.DB.prepare(
      `CREATE TRIGGER no_payout_calls BEFORE INSERT ON points_calls
        WHEN NEW.payment_id IS NOT NULL BEGIN SELECT RAISE(ABORT,'lost'); END`,
    ).run();
    try {
      await expect(runPointsPayment(bindings, first)).rejects.toThrow("lost");
    } finally {
      await env.DB.prepare("DROP TRIGGER no_payout_calls").run();
    }
    expect(await payoutById(first)).toMatchObject({ status: "sending" });
    expect(await runPointsPayment(bindings, second)).toBe("later");
    expect(issuer.calls).toEqual(["transfer"]);
    // As the sweep does when its lease ends: asked first, it was paid.
    await setPayout(first, { lease_until: Date.now() - 1 });
    await sweepPointsPayments(bindings);
    expect(await run(first)).toBe("confirmed");
    expect(issuer.calls).toEqual(["transfer", "query"]);
  });

  it("gives its place back when the key cannot be read, no call made", async () => {
    await online();
    await setRate(1);
    const { ids } = await claimed(1);
    await forgetCalls();
    await env.DB.prepare(
      "UPDATE points_keys SET ciphertext='unreadable' WHERE system_id=? AND author_id=?",
    )
      .bind(systemId, sender.id)
      .run();
    issuer.calls = [];
    await expect(runPointsPayment(bindings, ids[0] ?? "")).rejects.toThrow();
    // Another sender's call goes at once.
    const other = await actor();
    issuer.open(other.externalId, other.username, 100_00, "other-key");
    const at = Date.now();
    await saveKey(bindings, other.id, systemId, "other-key");
    expect(Date.now() - at).toBeLessThan(1000);
    expect(issuer.calls).toEqual(["balance"]);
  });

  it("opens on 额度 that covers all, though a payout was on its way when it began", async () => {
    await online();
    await setRate(1);
    // 100 in all: 10 of the first still to be sent, 90 for the second.
    const { ids } = await claimed(1);
    const pays = await env.DB.prepare(
      "SELECT amount_minor FROM points_payments WHERE id=?",
    )
      .bind(ids[0])
      .first<number>("amount_minor");
    const { total } = await owed();
    const next = await createActivity(bindings, sender.id, {
      requestId: crypto.randomUUID(),
      activity: points({ mode: "fixed", totalAmount: "20", count: 1 }),
    });
    setAvailable(total + 2000);
    await forgetCalls();
    issuer.calls = [];
    issuer.meanwhile = async (path) => {
      if (path === "transfer") await pause(1000);
    };
    const sent = runPointsPayment(bindings, ids[0] ?? "");
    await vi.waitFor(() => expect(issuer.calls).toEqual(["transfer"]));
    expect(pays).toBeGreaterThan(0);
    await openActivity(bindings, next.id, sender.id, next.version);
    expect(await sent).toBe("confirmed");
    expect(issuer.calls).toEqual(["transfer", "balance"]);
  });

  /** A clock ten times as fast, for what waits in seconds; and moved on. */
  function fastClock() {
    const real = Date.now.bind(Date);
    const from = real();
    let ahead = 0;
    vi.spyOn(Date, "now").mockImplementation(
      () => from + 10 * (real() - from) + ahead,
    );
    return (ms: number) => {
      ahead += ms;
    };
  }

  /** The database, `answered` run after each batch is done, by its number. */
  function answering(answered: (n: number) => void): D1Database {
    let n = 0;
    return {
      prepare: (sql: string) => env.DB.prepare(sql),
      batch: async (statements: D1PreparedStatement[]) => {
        const answers = await env.DB.batch(statements);
        n += 1;
        answered(n);
        return answers;
      },
    } as D1Database;
  }
  const noAnswer = () => {
    throw new Error("D1_ERROR: Network connection lost.");
  };

  it.each([
    { late: 40_000, comes: "confirmed", calls: ["transfer"] },
    // Its minute may end before the call does.
    { late: 50_000, comes: "later", calls: [] },
  ])(
    "let through and told so $late ms late, a payout is $comes",
    async ({ late, comes, calls }) => {
      await online();
      await setRate(1);
      const { ids } = await claimed(1);
      const id = ids[0] ?? "";
      await forgetCalls();
      issuer.calls = [];
      const real = Date.now.bind(Date);
      let ahead = 0;
      vi.spyOn(Date, "now").mockImplementation(() => real() + ahead);
      const DB = answering((n) => {
        if (n === 1) ahead = late;
      });
      expect(await runPointsPayment({ ...bindings, DB }, id)).toBe(comes);
      expect(issuer.calls).toEqual(calls);
      // Not a try, and its place given back.
      if (comes === "later")
        expect(
          await env.DB.prepare(
            "SELECT status,misses,query_first,lease_until FROM points_payments WHERE id=?",
          )
            .bind(id)
            .first(),
        ).toEqual({
          status: "pending",
          misses: 0,
          query_first: 0,
          lease_until: null,
        });
    },
  );

  it("takes no answer for a call not made yet, whatever its word", async () => {
    await online();
    const { ids } = await claimed(1);
    const id = ids[0] ?? "";
    issuer.answer = () => ({ result: "asking" });
    expect(await runPointsPayment(bindings, id)).toBe("retry");
    const { items } = await listCallRecords(bindings, systemId, undefined);
    expect(items[0]).toMatchObject({ kind: "transfer", result: "asking?" });
  });

  it("asks for its place again when the database does not answer, its turn kept", async () => {
    await online();
    const system = await requireSystem(bindings, systemId);
    await forgetCalls();
    issuer.calls = [];
    const written = () =>
      env.DB.prepare("SELECT COUNT(*) AS n FROM points_calls WHERE system_id=?")
        .bind(systemId)
        .first<number>("n");
    const before = (await written()) ?? 0;
    // It was written down, and nobody said so; then a read is lost.
    const DB = answering((n) => {
      if (n <= 2) noAnswer();
    });
    expect(
      (await availableNow({ ...bindings, DB }, sender.id, system)).kind,
    ).toBe("ok");
    expect(issuer.calls).toEqual(["balance"]);
    expect(await written()).toBe(before + 1);
  });

  it("ends a self-test that breaks off, with the steps it came to", async () => {
    const on = fastClock();
    const DB = answering((n) => {
      // Its start, two for each of its first four calls; then none is heard
      // of for as long as a call waits for its place.
      if (n === 10) {
        on(13_000);
        noAnswer();
      }
    });
    const result = await runSelfTest({ ...bindings, DB }, owner.id, systemId, {
      testKey: "owner-test-key",
      testRecipientId: Number(owner.externalId),
    });
    expect(result.passed).toBe(false);
    expect(result.steps.map(({ n, ok }) => [n, ok])).toEqual([
      [1, true],
      [2, true],
      [3, true],
      [4, true],
    ]);
    expect(
      await env.DB.prepare("SELECT status FROM points_self_tests WHERE id=?")
        .bind(result.id)
        .first("status"),
    ).toBe("failed");
    expect((await listPointsEvents(bindings, systemId)).items[0]).toMatchObject(
      { action: "test_failed", note: "没有跑完" },
    );
  });

  it("rests a system no payout is answered by, its owner told once", async () => {
    await online();
    const { ids } = await claimed(6);
    const last = ids.pop() ?? "";
    issuer.down = true;
    for (const id of ids)
      expect(await runPointsPayment(bindings, id)).toBe("retry");
    expect(await runPointsPayment(bindings, last)).toBe("later");
    const system = await requireSystem(bindings, systemId);
    expect(system.breaker_until).toBeGreaterThan(Date.now());
    const told = await env.DB.prepare(
      "SELECT COUNT(*) AS n FROM notifications WHERE user_id=? AND kind='points_breaker'",
    )
      .bind(owner.id)
      .first("n");
    expect(told).toBe(1);
  });

  it("makes no call no place came for: a draw is not made on it, a 定时开放 tries again", async () => {
    await online();
    const system = await requireSystem(bindings, systemId);
    // Two draws, one closed long ago and drawn only now; 额度 covers neither.
    const draws = await Promise.all(
      [0, 11 * 60_000].map(async (ago) => {
        const { id } = await opened({ ...TIMED, participantLimit: 1 });
        const person = await actor();
        issuer.open(person.externalId, person.username, 0);
        await claim(id, person);
        await env.DB.prepare(
          "UPDATE activities SET draw_closed_at=draw_closed_at-? WHERE id=?",
        )
          .bind(ago, id)
          .run();
        return id;
      }),
    );
    const [now = "", longAgo = ""] = draws;
    const state = (id: string) =>
      env.DB.prepare(
        "SELECT draw_state,points_stop_reason AS stop FROM activities WHERE id=?",
      )
        .bind(id)
        .first();
    const settling = { draw_state: "settling", stop: null };
    const timed = await createActivity(bindings, sender.id, {
      requestId: crypto.randomUUID(),
      activity: points({ mode: "fixed", totalAmount: "1", count: 1 }),
    });
    await env.DB.prepare("UPDATE activities SET scheduled_open_at=? WHERE id=?")
      .bind(Date.now() - 1, timed.id)
      .run();
    setAvailable(0);
    await setRate(1);
    const blocked = crypto.randomUUID();
    await env.DB.prepare(
      "INSERT INTO points_calls (id,system_id,kind,result,ms,at) VALUES (?,?,'query','ok',1,?)",
    )
      .bind(blocked, systemId, Date.now() + 3_600_000)
      .run();
    issuer.calls = [];
    const warned = vi.spyOn(console, "warn").mockImplementation(() => {});
    const gaveUp = () =>
      warned.mock.calls.filter(([line]) =>
        String(line).includes("points_call_no_place"),
      ).length;
    const object = activityObject(bindings, now);
    const visit = () =>
      object.fetch(
        `https://activity.internal/internal/activities/${now}/refresh`,
        { method: "POST" },
      );
    const on = fastClock();
    const from = Date.now();
    const [look, again] = await Promise.all([
      availableNow(bindings, sender.id, system),
      openScheduled(bindings, timed.id),
      refreshTimedDraw(bindings, longAgo),
      visit(),
      visit(),
      visit(),
    ]);
    expect(issuer.calls).toEqual([]);
    expect(look).toEqual({ kind: "unreachable", asked: false });
    expect(again).toEqual({ kind: "retry", at: expect.any(Number) });
    // From when it gave up, not from when it began.
    expect("at" in again && again.at - from).toBeGreaterThanOrEqual(27_000);
    expect(await state(now)).toEqual(settling);
    // Its ten minutes are from its random number, not from its end.
    expect(await state(longAgo)).toEqual(settling);
    // One try for all who opened it: the next is its alarm's, a while on.
    expect(gaveUp()).toBe(4);
    const next = drawAskAgainAt(now);
    expect((next ?? 0) - from).toBeGreaterThanOrEqual(27_000);
    expect(
      await runInDurableObject(object, (_, { storage }) => storage.getAlarm()),
    ).toBe(next);
    expect(
      await env.DB.prepare(
        "SELECT COUNT(*) AS n FROM points_calls WHERE system_id=? AND result='asking'",
      )
        .bind(systemId)
        .first("n"),
    ).toBe(0);
    // As with an issuer that does not answer: nobody waits for ever.
    on(10 * 60_000);
    await refreshTimedDraw(bindings, longAgo);
    expect(issuer.calls).toEqual([]);
    expect(await state(longAgo)).toEqual({
      draw_state: "completed",
      stop: null,
    });
    // A place again: asked, and short.
    await env.DB.prepare("DELETE FROM points_calls WHERE id=?")
      .bind(blocked)
      .run();
    await refreshTimedDraw(bindings, now);
    expect(issuer.calls).toEqual(["balance"]);
    expect(await state(now)).toEqual({
      draw_state: "empty",
      stop: "insufficient",
    });
    expect(drawAskAgainAt(now)).toBeNull();
  }, 60_000);

  it("tries a 定时开放 again a while after one that broke off, not after it began", async () => {
    await online();
    const timed = await createActivity(bindings, sender.id, {
      requestId: crypto.randomUUID(),
      activity: points({ mode: "fixed", totalAmount: "1", count: 1 }),
    });
    await env.DB.prepare("UPDATE activities SET scheduled_open_at=? WHERE id=?")
      .bind(Date.now() - 1, timed.id)
      .run();
    const on = fastClock();
    const from = Date.now();
    issuer.meanwhile = async () => on(9_000);
    await env.DB.prepare(
      `CREATE TRIGGER no_opening BEFORE UPDATE OF opened_at ON activities
        BEGIN SELECT RAISE(ABORT,'lost'); END`,
    ).run();
    let again: Awaited<ReturnType<typeof openScheduled>>;
    try {
      again = await openScheduled(bindings, timed.id);
    } finally {
      await env.DB.prepare("DROP TRIGGER no_opening").run();
    }
    expect(again).toEqual({ kind: "retry", at: expect.any(Number) });
    expect("at" in again && again.at - from).toBeGreaterThanOrEqual(24_000);
  });

  it("spreads those over the cap by how many wait, 20 seconds at most", async () => {
    await online();
    await setRate(1);
    const { ids } = await claimed(30);
    const send = vi.mocked(env.PAYMENT_QUEUE.send);
    const delays = async (random: number) => {
      vi.spyOn(Math, "random").mockReturnValue(random);
      send.mockClear();
      expect(await runPointsPayment(bindings, ids[0] ?? "")).toBe("later");
      vi.mocked(Math.random).mockRestore();
      return send.mock.calls.map(([, options]) => options?.delaySeconds);
    };
    // The self-test's and the key's calls, this second.
    await env.DB.prepare("UPDATE points_calls SET at=?1 WHERE system_id=?2")
      .bind(Date.now() + 5000, systemId)
      .run();
    expect(await delays(0)).toEqual([1]);
    expect(await delays(0.999)).toEqual([20]);
    // Few waiting: a second or two, as ever.
    await env.DB.prepare(
      "UPDATE points_payments SET status='unknown' WHERE system_id=?1 AND id<>?2",
    )
      .bind(systemId, ids[0])
      .run();
    expect(await delays(0.999)).toEqual([2]);
  }, 60_000);

  it("wakes a draw's winners together", async () => {
    await online();
    await setRate(2);
    // Full, it closes by itself.
    const draw = await opened({ ...TIMED, participantLimit: 5 });
    for (let i = 0; i < 5; i += 1) {
      const person = await actor();
      issuer.open(person.externalId, person.username, 0);
      await claim(draw.id, person);
    }
    expect(await owed()).toEqual({ total: 5000, unsure: 5000 });
    vi.mocked(env.PAYMENT_QUEUE.sendBatch).mockClear();
    await refreshTimedDraw(bindings, draw.id);
    expect(await owed()).toEqual({ total: 5000, unsure: 0 });
    expect(
      await env.DB.prepare("SELECT draw_state FROM activities WHERE id=?")
        .bind(draw.id)
        .first("draw_state"),
    ).toBe("completed");
    expect(woken().map((one) => one.delay)).toEqual([0, 0, 1, 1, 2]);
  });
});

describe("代码判定的三方积分红包 (§10)", () => {
  const GAME = `export const meta = { name: "星星游戏", points: true };
export function judge(s, tools) {
  const [verb, arg] = s.input.split(" ");
  if (verb === "add") return { add: Number(arg) };
  if (verb === "cash") return { settle: true };
  if (verb === "both") return { settle: true, others: [{ id: Number(arg), settle: true }] };
  if (verb === "some") return { add: 1, others: arg.split(",").map((id, index) => (index % 2 ? { id: Number(id), settle: true } : { id: Number(id), add: 1 })) };
  if (verb === "show")
    return { message: [s.hongbao.total, s.hongbao.unclaimed, s.hongbao.step, s.hongbao.unit, s.player.pending, tools.money.format(s.player.pending)].join("/") };
  return {};
}`;
  const TESTS = JSON.stringify({
    tests: [{ name: "加", input: "add 3", expect: { pending: 3 } }],
  });

  async function codedSender() {
    const sender = await codeActor();
    await codePlus(sender);
    await judgeSettings({ enabled: 1 });
    issuer.open(sender.externalId, "coder", 100_00, "coder-key");
    await saveKey(bindings, sender.id, systemId, "coder-key");
    return sender;
  }

  function input(code: string, judgeId: string, tests = TESTS): ActivityInput {
    return {
      ...coded({ totalAmount: "10" }, { code, tests, judgeId }),
      funding: "points",
      merchantId: "",
      pointsSystemId: systemId,
    };
  }

  /** One of theirs opened, for `totalAmount`. */
  async function openedGame(
    from: { id: string },
    totalAmount: string,
    code = GAME,
    tests = TESTS,
  ) {
    const deployed = (
      await check(from as never, code, tests, {
        name: `游戏${crypto.randomUUID().slice(0, 6)}`,
      })
    ).body.check;
    const activity = input(code, deployed.judge?.id ?? "", tests);
    if (activity.rewardType !== "ldc" || activity.money.mode !== "code")
      throw new Error("Not a 代码判定红包");
    const saved = await createActivity(bindings, from.id, {
      requestId: crypto.randomUUID(),
      activity: { ...activity, money: { ...activity.money, totalAmount } },
    });
    return openActivity(bindings, saved.id, from.id, saved.version);
  }

  /** So many people judged there, 1 星星 pending each; their user ids. */
  async function crowd(activityId: string, count: number) {
    const now = Date.now();
    const first = 30_000_000 + Math.floor(Math.random() * 1_000_000_000);
    const people = Array.from({ length: count }, (_, index) => ({
      id: crypto.randomUUID(),
      externalId: String(first + index),
    }));
    const list = JSON.stringify(people);
    await env.DB.batch([
      env.DB.prepare(`INSERT INTO users (id,external_id,username,display_name,trust_level,created_at,updated_at)
        SELECT json_extract(value,'$.id'),json_extract(value,'$.externalId'),'c_'||json_extract(value,'$.externalId'),'P',2,?1,?1
        FROM json_each(?2)`).bind(now, list),
      env.DB.prepare(`INSERT INTO code_judge_people (activity_id,user_id,judged,claimed,first_at,last_at,pending_minor)
        SELECT ?3,json_extract(value,'$.id'),1,0,?1+key,?1+key,100 FROM json_each(?2)`).bind(
        now - 600_000,
        list,
        activityId,
      ),
    ]);
    for (const { externalId } of people) issuer.open(externalId, "c", 0);
    return people;
  }
  const payouts = async (activityId: string) =>
    (
      await env.DB.prepare(
        `SELECT p.id AS id,p.status AS status FROM points_payments p WHERE p.activity_id=? ORDER BY p.next_run_at,p.id`,
      )
        .bind(activityId)
        .all<{ id: string; status: string }>()
    ).results;

  it("holds 额度 for whoever it has not settled or paid once it is over, and pays them all, woken together (§5 §12)", async () => {
    await online();
    const sender = await codedSender();
    const game = await openedGame(sender, "61");
    await crowd(game.id, 60);
    // The sender's own pending pays nothing (自领).
    await env.DB.prepare(
      `INSERT INTO code_judge_people (activity_id,user_id,judged,claimed,first_at,last_at,pending_minor)
        VALUES (?1,?2,1,0,?3,?3,100)`,
    )
      .bind(game.id, sender.id, Date.now())
      .run();
    await env.DB.prepare("UPDATE points_systems SET rate=25 WHERE id=?")
      .bind(systemId)
      .run();
    expect(await owed(sender.id)).toEqual({ total: 6100, unsure: 0 });
    // Past its deadline and not ended yet, a 到点执行 still at work may give
    // the rest away: held, but not for sure.
    await env.DB.prepare(
      "UPDATE activities SET deadline=?1,version=version+1 WHERE id=?2",
    )
      .bind(Date.now() - 1, game.id)
      .run();
    expect(await owed(sender.id)).toEqual({ total: 6100, unsure: 100 });
    await over(game.id);
    // Over, nobody settled yet; then settled, nobody paid yet.
    expect(await owed(sender.id)).toEqual({ total: 6000, unsure: 0 });
    const stop = (reason: string | null) =>
      env.DB.prepare("UPDATE activities SET points_stop_reason=? WHERE id=?")
        .bind(reason, game.id)
        .run();
    await stop("key_removed");
    expect(await owed(sender.id)).toEqual({ total: 0, unsure: 0 });
    await stop(null);
    const next = await createActivity(bindings, sender.id, {
      requestId: crypto.randomUUID(),
      activity: points({ mode: "fixed", totalAmount: "100", count: 2 }),
    });
    const open = () => openActivity(bindings, next.id, sender.id, next.version);
    const refusal =
      "余额不够：可用 100 星星，这个红包要 100 星星，你其他红包还要发 60 星星";
    await expect(open()).rejects.toThrow(refusal);
    vi.mocked(env.PAYMENT_QUEUE.sendBatch).mockClear();
    expect(await settleEnded(bindings, game.id)).toBe(true);
    expect(await owed(sender.id)).toEqual({ total: 6000, unsure: 0 });
    await expect(open()).rejects.toThrow(refusal);
    // Woken once, all of them, 25 a second.
    expect(wakes()).toHaveLength(1);
    expect(woken().map((one) => one.delay)).toEqual(
      Array.from({ length: 60 }, (_, index) => Math.floor(index / 25)),
    );
    const written = await payouts(game.id);
    expect(new Set(woken().map((one) => one.id))).toEqual(
      new Set(written.map((one) => one.id)),
    );
    // Nothing is left to settle, so nothing is woken again.
    expect(await settleEnded(bindings, game.id)).toBe(true);
    expect(wakes()).toHaveLength(1);
    await env.DB.prepare("UPDATE points_systems SET rate=100 WHERE id=?")
      .bind(systemId)
      .run();
    for (const { id } of written) expect(await run(id)).toBe("confirmed");
    expect(await owed(sender.id)).toEqual({ total: 0, unsure: 0 });
    // Out of 额度 by now: 40 left.
    await expect(open()).rejects.toThrow(
      "余额不够：可用 40 星星，这个红包要 100 星星",
    );
  }, 60_000);

  it("holds what onHongbaoEnd may still give until it has run", async () => {
    await online();
    const sender = await codedSender();
    await judgeSettings({ enabled: 1, hooks_level: 3 });
    const game = await openedGame(
      sender,
      "60",
      `export const meta = { name: "星星大奖", points: true };
export function onUserSubmit({ player }) { return { players: [{ id: player.id, add: 1 }] }; }
export function onHongbaoEnd({ players }) {
  return { players: players.map(({ id }) => ({ id, add: 24 })) };
}`,
      JSON.stringify({
        tests: [
          {
            name: "结束",
            hook: "onHongbaoEnd",
            players: { 小明: {} },
            expect: {},
          },
        ],
      }),
    );
    const winners = [await actor(), await actor()];
    for (const { id, externalId, username } of winners) {
      issuer.open(externalId, username, 0);
      await claimActivity(bindings, game.id, id, {
        submissionId: crypto.randomUUID(),
        participationMode: "code",
        input: "来了",
      });
    }
    expect(await owed(sender.id)).toEqual({ total: 6000, unsure: 0 });
    await over(game.id);
    // Sure of what they have, not of what it will give.
    expect(await owed(sender.id)).toEqual({ total: 6000, unsure: 5800 });
    const next = await createActivity(bindings, sender.id, {
      requestId: crypto.randomUUID(),
      activity: points({ mode: "fixed", totalAmount: "100", count: 2 }),
    });
    await expect(
      openActivity(bindings, next.id, sender.id, next.version),
    ).rejects.toThrow("余额不够");
    // It has run: what it gave each, beside the 1 they had, is what is owed.
    await vi.waitFor(async () => {
      await runWake(bindings, game.id);
      expect(await owed(sender.id)).toEqual({ total: 5000, unsure: 0 });
    });
    for (const { id } of await payouts(game.id))
      expect(await run(id)).toBe("confirmed");
    expect(
      winners.map(
        ({ externalId }) => issuer.accounts.get(externalId)?.available,
      ),
    ).toEqual([2500, 2500]);
    expect(await owed(sender.id)).toEqual({ total: 0, unsure: 0 });
  });

  it("wakes them once the last is settled, however many calls that takes, a hundred a message", async () => {
    await online();
    const sender = await codedSender();
    issuer.open(sender.externalId, "coder", 300_00, "coder-key");
    const game = await openedGame(sender, "230");
    await crowd(game.id, 230);
    await over(game.id);
    vi.mocked(env.PAYMENT_QUEUE.sendBatch).mockClear();
    expect(await settleEnded(bindings, game.id)).toBe(false);
    // Those settled and those not are one sum.
    expect(await owed(sender.id)).toEqual({ total: 23_000, unsure: 0 });
    expect(wakes()).toEqual([]);
    expect(await settleEnded(bindings, game.id)).toBe(true);
    expect(wakes().map((batch) => batch.length)).toEqual([100, 100, 30]);
    expect(new Set(woken().map((one) => one.id)).size).toBe(230);
    expect(woken().map((one) => one.delay)).toEqual(
      Array.from({ length: 230 }, (_, index) => Math.floor(index / 100)),
    );
  }, 60_000);

  it("settles all the same when the queue or the wake fails, and the sweep wakes those it left", async () => {
    await online();
    const sender = await codedSender();
    issuer.open(sender.externalId, "coder", 300_00, "coder-key");
    const game = await openedGame(sender, "120");
    await crowd(game.id, 120);
    await over(game.id);
    const send = vi.mocked(env.PAYMENT_QUEUE.sendBatch);
    send.mockClear();
    send.mockRejectedValueOnce(new Error("queue"));
    expect(await settleEnded(bindings, game.id)).toBe(true);
    // The second hundred is asked for though the first was refused.
    expect(wakes().map((batch) => batch.length)).toEqual([100, 20]);
    await env.DB.prepare(
      "UPDATE points_payments SET next_run_at=next_run_at-60000 WHERE activity_id=?",
    )
      .bind(game.id)
      .run();
    send.mockClear();
    await sweepPointsPayments(bindings);
    const written = new Set((await payouts(game.id)).map((one) => one.id));
    expect(woken().filter((one) => written.has(one.id))).toHaveLength(120);

    const other = await openedGame(sender, "5");
    await crowd(other.id, 5);
    await over(other.id);
    const prepare = env.DB.prepare.bind(env.DB);
    vi.spyOn(env.DB, "prepare").mockImplementation((sql) => {
      if (sql.startsWith("UPDATE points_payments SET next_run_at"))
        throw new Error("D1 busy");
      return prepare(sql);
    });
    expect(await settleEnded(bindings, other.id)).toBe(true);
    vi.mocked(env.DB.prepare).mockRestore();
    expect(await payouts(other.id)).toHaveLength(5);
  }, 60_000);

  /** Plays there, keeping what `paid` is told of. */
  const player = (activityId: string, paid: string[][]) =>
    async function play(user: { id: string }, text: string) {
      const result = await claimActivity(
        bindings,
        activityId,
        user.id,
        {
          submissionId: crypto.randomUUID(),
          participationMode: "code",
          input: text,
        },
        undefined,
        false,
        { paid: (ids) => paid.push(ids) },
      );
      await advanceAttemptCooldown(env.DB, user.id);
      return result as { settled?: { claim: ClaimDetail } };
    };

  it("has those of a judgment's others it settled paid, the one judged and the rest not settled", async () => {
    await online();
    const sender = await codedSender();
    const game = await openedGame(sender, "50");
    const paid: string[][] = [];
    const play = player(game.id, paid);
    const judged = await codeActor();
    const others = [];
    for (let i = 0; i < 4; i += 1) others.push(await codeActor());
    for (const one of [judged, ...others]) await play(one, "add 2");
    await play(judged, `some ${others.map((one) => one.externalId).join(",")}`);
    const settled = await env.DB.prepare(
      `SELECT p.id AS id,p.recipient_user_id AS user FROM points_payments p WHERE p.activity_id=?`,
    )
      .bind(game.id)
      .all<{ id: string; user: string }>();
    expect(new Set(settled.results.map((one) => one.user))).toEqual(
      new Set([others[1]?.id, others[3]?.id]),
    );
    expect(paid.map((ids) => new Set(ids))).toEqual([
      new Set(settled.results.map((one) => one.id)),
    ]);
  });

  it("wakes both by way of the 红包's own object: the one judged and the one settled with them", async () => {
    await online();
    const sender = await codedSender();
    const game = await openedGame(sender, "10");
    const [first, second] = [await codeActor(), await codeActor()];
    const say = async (who: typeof first, text: string) => {
      const reply = await app.request(
        `${origin}/api/activities/${game.id}/claim`,
        {
          method: "POST",
          headers: {
            Cookie: who.cookie,
            Origin: origin,
            "Content-Type": "application/json",
            "X-CSRF-Token": who.csrf,
          },
          body: JSON.stringify({
            submissionId: crypto.randomUUID(),
            participationMode: "code",
            input: text,
          }),
        },
        bindings,
      );
      expect(reply.status).toBe(200);
      await advanceAttemptCooldown(env.DB, who.id);
    };
    await say(first, "add 3");
    await say(second, "add 2");
    const { send, sendBatch } = env.PAYMENT_QUEUE;
    vi.mocked(send).mockClear();
    vi.mocked(sendBatch).mockClear();
    await say(second, `both ${first.externalId}`);
    const written = (await payouts(game.id)).map((one) => one.id);
    expect(written).toHaveLength(2);
    // After the answer, on the object's own time.
    await vi.waitFor(() =>
      expect(
        new Set([
          ...vi
            .mocked(send)
            .mock.calls.map(([body]) => (body as { id: string }).id),
          ...woken().map((one) => one.id),
        ]),
      ).toEqual(new Set(written)),
    );
  });

  it("has a judgment's others it settled paid too, not only the one judged", async () => {
    await online();
    const sender = await codedSender();
    const game = await openedGame(sender, "10");
    const [first, second] = [await codeActor(), await codeActor()];
    const paid: string[][] = [];
    const play = player(game.id, paid);
    await play(first, "add 3");
    await play(second, "add 2");
    expect(paid).toEqual([]);
    // Their own alone: told with the answer, not here.
    const own = await play(second, `both ${first.externalId}`);
    const mine = own.settled?.claim.payment?.id;
    expect(mine).toMatch(/^pp_/);
    const others = (await payouts(game.id))
      .map((one) => one.id)
      .filter((id) => id !== mine);
    expect(others).toHaveLength(1);
    expect(paid).toEqual([others]);
  });

  it("counts in 最小单位 for a judge that declares meta.points, and pays in 分", async () => {
    await online();
    const sender = await codedSender();
    const deployed = (await check(sender, GAME, TESTS, { name: "星星游戏" }))
      .body.check;
    expect(deployed).toMatchObject({ passed: true });
    const saved = await createActivity(bindings, sender.id, {
      requestId: crypto.randomUUID(),
      activity: input(GAME, deployed.judge?.id ?? ""),
    });
    expect(
      (await getManagedActivity(bindings, saved.id, sender.id))
        .openingBlockedReason,
    ).toBeUndefined();
    const hongbao = await openActivity(
      bindings,
      saved.id,
      sender.id,
      saved.version,
    );
    const player = await codeActor();
    issuer.open(player.externalId, "player", 0);
    const play = async (text: string) => {
      const result = await claimActivity(bindings, hongbao.id, player.id, {
        submissionId: crypto.randomUUID(),
        participationMode: "code",
        input: text,
      });
      await advanceAttemptCooldown(env.DB, player.id);
      return result as Record<string, unknown>;
    };
    // 3 steps of 1 星星 = 300 分.
    expect(await play("add 3")).toMatchObject({
      moved: { added: "3.00", pending: "3.00" },
    });
    expect((await play("show")).message).toBe("10/7/1/星星/3/3");
    const cashed = (await play("cash")) as {
      settled: { claim: ClaimDetail };
    };
    const id = cashed.settled.claim.payment?.id ?? "";
    expect(id).toMatch(/^pp_/);
    expect(await run(id)).toBe("confirmed");
    expect(issuer.accounts.get(player.externalId)?.available).toBe(300);
    // The sender's records give what the code saw and wrote, in 最小单位
    // with its unit, so npm run replay agrees (sweep 2026-11-21).
    const records = await judgeRecords(bindings, hongbao.id, sender.id);
    expect(records.hongbao).toMatchObject({
      total: 10,
      unit: "星星",
      step: "1",
      points: { name: expect.any(String), unit: "星星" },
    });
    expect(records.judgments[0]?.verdict).toMatchObject({ add: 3 });
  });

  it("keeps a 封票红包's sender from ending it by taking the key away once others are in (judge-wake §5)", async () => {
    await online();
    const sender = await codedSender();
    const deployed = (await check(sender, GAME, TESTS, { name: "封票游戏" }))
      .body.check;
    const saved = await createActivity(bindings, sender.id, {
      requestId: crypto.randomUUID(),
      activity: input(GAME, deployed.judge?.id ?? ""),
    });
    await seal(saved.id, { points: true });
    const hongbao = await openActivity(
      bindings,
      saved.id,
      sender.id,
      saved.version,
    );
    const player = await codeActor();
    await claimActivity(bindings, hongbao.id, player.id, {
      submissionId: crypto.randomUUID(),
      participationMode: "code",
      input: "add 3",
    });
    await expect(
      removeKey(bindings, sender.id, systemId),
    ).rejects.toMatchObject({ code: "JUDGE_SEALED" });
    // Nor by another account's, which may be empty; its own again is fine.
    const friend = await codeActor();
    issuer.open(friend.externalId, "friend", 0, "empty-key");
    await expect(
      saveKey(bindings, sender.id, systemId, "empty-key"),
    ).rejects.toMatchObject({ code: "JUDGE_SEALED" });
    await saveKey(bindings, sender.id, systemId, "coder-key");
    expect(
      (await getManagedActivity(bindings, hongbao.id, sender.id)).status,
    ).toBe("active");
    // Paused by its code, it is theirs to end again.
    await env.DB.prepare(
      "UPDATE activity_code SET paused_at = ? WHERE activity_id = ?",
    )
      .bind(Date.now(), hongbao.id)
      .run();
    expect(await removeKey(bindings, sender.id, systemId)).toEqual({
      removed: true,
    });
  });

  it("refuses a judge that does not declare meta.points", async () => {
    await online();
    const sender = await codedSender();
    const plain = GAME.replace(", points: true", "");
    const deployed = (await check(sender, plain, TESTS, { name: "普通游戏" }))
      .body.check;
    expect(deployed).toMatchObject({ passed: true });
    const saved = await createActivity(bindings, sender.id, {
      requestId: crypto.randomUUID(),
      activity: input(plain, deployed.judge?.id ?? ""),
    });
    // The draft's own view says it before opening (sweep 2026-11-21).
    expect(
      (await getManagedActivity(bindings, saved.id, sender.id))
        .openingBlockedReason,
    ).toBe("JUDGE_NOT_FOR_POINTS");
    // 保存并定时 refuses it on the spot, not at its time (sweep 2026-11-21).
    await expect(
      scheduleActivity(bindings, saved.id, sender.id, {
        version: saved.version,
        at: new Date(Date.now() + 3_600_000).toISOString(),
      }),
    ).rejects.toMatchObject({ code: "JUDGE_NOT_FOR_POINTS" });
    await expect(
      openActivity(bindings, saved.id, sender.id, saved.version),
    ).rejects.toMatchObject({ code: "JUDGE_NOT_FOR_POINTS" });
  });
});

describe("三方积分红包 in the 社区's mini app (docs/mini-app-design.md §9)", () => {
  it("shows one to 0.2.5 with the issuer's words and claims it; older versions are sent to 红包站", async () => {
    await online();
    await env.DB.prepare(
      "UPDATE points_systems SET no_recipient=?, arrival=? WHERE id=?",
    )
      .bind("先到星星小站开户。", "到账后在我的星星里看。", systemId)
      .run();
    const activity = await opened({
      mode: "fixed",
      totalAmount: "30.00",
      count: 3,
    });
    const claimer = await actor();
    issuer.open(claimer.externalId, claimer.username, 0);
    const site = await miniForum(bindings, origin);
    const read = async (version: string) => {
      const jwt = await site.token("/api/mini/hongbao", {
        sub: claimer.externalId,
        version,
        query_keys: ["id"],
      });
      return app.request(
        `${origin}/api/mini/hongbao?id=${activity.id}`,
        { headers: { Origin: forum, Authorization: `Bearer ${jwt}` } },
        site.bindings,
      );
    };

    const old = await read("0.2.4");
    expect(old.status).toBe(409);
    expect(((await old.json()) as { error: { code: string } }).error.code).toBe(
      "POINTS_NOT_IN_MINI",
    );

    const shown = await read("0.2.5");
    expect(shown.status).toBe(200);
    const body = (await shown.json()) as {
      activity: { points?: { id: string; unit: string } };
      pointsCopy?: { noRecipient: string; arrival: string };
    };
    expect(body.activity.points).toMatchObject({ id: systemId, unit: "星星" });
    expect(body.pointsCopy).toMatchObject({
      noRecipient: "先到星星小站开户。",
      arrival: "到账后在我的星星里看。",
    });

    const jwt = await site.token("/api/mini/claim", {
      sub: claimer.externalId,
      htm: "POST",
      query_keys: ["id"],
    });
    const claimed = await app.request(
      `${origin}/api/mini/claim?id=${activity.id}`,
      {
        method: "POST",
        headers: {
          Origin: forum,
          Authorization: `Bearer ${jwt}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          submissionId: crypto.randomUUID(),
          password: "StarPassword",
        }),
      },
      site.bindings,
    );
    expect(claimed.status).toBe(200);
    expect(((await claimed.json()) as { result: string }).result).toBe(
      "claimed",
    );
  });
});
