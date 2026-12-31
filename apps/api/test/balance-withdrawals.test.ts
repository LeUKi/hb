// 🐟额, step two: 转出 through the payment queue against a fake Credit,
// and what the database refuses about locks and endings.
import {
  createExecutionContext,
  createMessageBatch,
  type D1Migration,
  env,
  getQueueResult,
  runDurableObjectAlarm,
  runInDurableObject,
  waitOnExecutionContext,
} from "cloudflare:test";
import { WITHDRAWAL_RELEASE_WAIT_MS } from "@hb/contracts";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { app } from "../src/app";
import { settleEndedWithdrawals } from "../src/balance/withdrawal-settlement";
import { createDb } from "../src/db/client";
import { sessions, users } from "../src/db/schema";
import type { ApiBindings } from "../src/env";
import worker from "../src/index";
import {
  runMerchantCycle,
  sweepPayments,
  wakePayment,
} from "../src/payments/scheduler";
import { merchantObject } from "../src/runtime/objects";
import { sha256Hex } from "../src/security/crypto";

const origin = "https://hb.example.com";
// The Client ID registry is permanent: each test's platform app has its own.
let CLIENT_ID = "hb_withdraw_platform_0";
const SECRET = "platform-secret-key";

type Actor = {
  id: string;
  externalId: string;
  username: string;
  cookie: string;
  csrf: string;
};

let counter = 0;
async function actor(name = "fish"): Promise<Actor> {
  const id = crypto.randomUUID();
  counter += 1;
  const externalId = String(
    770_000 + counter * 7 + Math.floor(Math.random() * 7),
  );
  const username = `${name}${counter}`;
  const token = crypto.randomUUID();
  const csrf = crypto.randomUUID();
  const now = new Date();
  await createDb(env.DB).insert(users).values({
    id,
    externalId,
    username,
    displayName: name,
    createdAt: now,
    updatedAt: now,
  });
  await createDb(env.DB)
    .insert(sessions)
    .values({
      tokenHash: await sha256Hex(`hb.session-token.v1:${token}`),
      userId: id,
      csrfToken: csrf,
      createdAt: now,
      lastSeenAt: now,
      expiresAt: new Date(now.getTime() + 600_000),
    });
  return { id, externalId, username, cookie: `hb_session=${token}`, csrf };
}

let admins: string[] = [];
const bindings = () =>
  ({
    ...env,
    APP_ORIGIN: origin,
    APP_ENV: "production",
    LDC_NETWORK_MODE: "live",
    LDC_STOP_SENDS: "false",
    ADMIN_LINUX_DO_IDS: admins.join(","),
  }) satisfies ApiBindings;

async function call(method: string, path: string, who?: Actor, body?: unknown) {
  const ctx = createExecutionContext();
  const response = await app.request(
    `${origin}/api${path}`,
    {
      method,
      headers: {
        ...(who ? { Cookie: who.cookie, "X-CSRF-Token": who.csrf } : {}),
        ...(method === "GET" ? {} : { Origin: origin }),
        ...(body === undefined ? {} : { "Content-Type": "application/json" }),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    },
    bindings(),
    ctx,
  );
  await waitOnExecutionContext(ctx);
  return { status: response.status, json: (await response.json()) as never };
}

/** What Credit says when it turns one down, for good or for the day. */
const refusals = {
  recipient: "收款人不存在",
  self_payment: "不能转账给自己",
  configuration: "支付配置不存在",
  validation: "金额必须大于0",
  quota: "已超过每日限额",
  // Words this site does not know.
  words: "没有见过的说法",
} as const;
type Refusal = keyof typeof refusals;
/**
 * `lost`: the order is made and nobody hears of it. `forbidden`: a 403.
 * `credentials`: the app's key, as `lookup` has it.
 */
type Distribute =
  | "ok"
  | "lost"
  | "timeout"
  | "forbidden"
  | "credentials"
  | Refusal;
type Lookup = "ok" | "timeout" | "throttled" | "credentials";

/** Credit's distribute and order query, the platform app's key checked. */
function fakeCredit() {
  type Order = { outTradeNo: string; money: string; tradeNo: string };
  const orders = new Map<string, Order>();
  const sent: Record<string, unknown>[] = [];
  /** The 业务号 looked up, one for each 查单. */
  const asked: string[] = [];
  let next: Distribute = "ok";
  let answer: Lookup = "ok";
  let held: Promise<void> | null = null;
  const json = (body: unknown, status = 200) =>
    new Response(JSON.stringify(body), {
      status,
      headers: { "Content-Type": "application/json" },
    });
  vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
    const url = new URL(
      typeof input === "string"
        ? input
        : input instanceof URL
          ? input.href
          : input.url,
    );
    if (url.origin !== "https://credit.linux.do")
      throw new Error(`Unexpected request ${url.origin}`);
    if (url.pathname === "/lpay/distribute") {
      const auth = new Headers(init?.headers).get("Authorization") ?? "";
      if (auth !== `Basic ${btoa(`${CLIENT_ID}:${SECRET}`)}`)
        return json({ error_msg: "认证失败", data: null }, 401);
      const body = JSON.parse(String(init?.body)) as Record<string, unknown>;
      sent.push(body);
      if (next === "timeout") throw new Error("timeout");
      if (next === "credentials")
        return json({ error_msg: "认证失败", data: null }, 401);
      if (next === "forbidden")
        return json({ error_msg: refusals.words, data: null }, 403);
      if (next !== "ok" && next !== "lost")
        return json({ error_msg: refusals[next], data: null }, 400);
      // Its own database has one order at most for a 业务号.
      if (orders.has(String(body.out_trade_no)))
        return json(
          {
            error_msg:
              'ERROR: duplicate key value violates unique constraint "idx_orders_client_merchant_order" (SQLSTATE 23505)',
            data: null,
          },
          400,
        );
      const order = {
        outTradeNo: String(body.out_trade_no),
        money: String(body.amount),
        tradeNo: `credit_${orders.size + 1}`,
      };
      orders.set(order.outTradeNo, order);
      if (next === "lost") throw new Error("timeout");
      return json({
        error_msg: "",
        data: { out_trade_no: order.outTradeNo, trade_no: order.tradeNo },
      });
    }
    if (url.pathname === "/epay/api.php") {
      if (
        url.searchParams.get("pid") !== CLIENT_ID ||
        url.searchParams.get("key") !== SECRET
      )
        return json({ code: -1, msg: "商户信息不存在" }, 400);
      asked.push(url.searchParams.get("out_trade_no") ?? "");
      await held;
      if (answer === "credentials")
        return json({ code: -1, msg: "商户信息不存在" }, 400);
      if (answer === "timeout") throw new Error("timeout");
      if (answer === "throttled") return json({ msg: "太快了" }, 429);
      const order = orders.get(url.searchParams.get("out_trade_no") ?? "");
      if (!order) return json({ code: -1, msg: "订单不存在或已完成" }, 404);
      return json({
        code: 1,
        msg: "查询订单号成功！",
        pid: CLIENT_ID,
        out_trade_no: order.outTradeNo,
        trade_no: order.tradeNo,
        money: order.money,
        status: 1,
      });
    }
    throw new Error(`Unexpected path ${url.pathname}`);
  });
  return {
    orders,
    sent,
    asked,
    next(kind: Distribute) {
      next = kind;
    },
    lookup(kind: Lookup) {
      answer = kind;
    },
    /** 查单 waits for this before it answers. */
    hold(until: Promise<void> | null) {
      held = until;
    },
  };
}

/** An admin, the platform app, 转出 open to `tester`, who has 50 🐟. */
async function openWithdrawals(
  options: { withdrawEnabled?: boolean; maxMinor?: number } = {},
) {
  const admin = await actor("admin");
  admins = [admin.externalId];
  const tester = await actor("tester");
  const credit = fakeCredit();
  const saved = await call("PUT", "/admin/balance/platform-app", admin, {
    requestId: crypto.randomUUID(),
    label: "🐟额",
    clientId: CLIENT_ID,
    secret: SECRET,
  });
  expect(saved.status).toBe(200);
  const settings = await call("GET", "/admin/balance/settings", admin);
  const read = settings.json as {
    settings: { version: number };
    platformApp: { id: string };
  };
  const patched = await call("PATCH", "/admin/balance/settings", admin, {
    expectedVersion: read.settings.version,
    topupEnabled: false,
    withdrawEnabled: options.withdrawEnabled ?? true,
    topupFeePercent: 12,
    withdrawFeePercent: 12,
    withdrawMaxMinor: options.maxMinor ?? 100_000,
  });
  expect(patched.status).toBe(200);
  const added = await call(
    "POST",
    `/admin/balance/users/${tester.id}/adjustments`,
    admin,
    {
      requestId: crypto.randomUUID(),
      direction: "add",
      amount: "50.00",
      reason: "测试用",
    },
  );
  expect(added.status).toBe(200);
  return {
    admin,
    tester,
    credit,
    platformId: read.platformApp.id,
    settingsVersion: (patched.json as { settings: { version: number } })
      .settings.version,
  };
}

type WithdrawalJson = {
  withdrawal: {
    id: string;
    businessNo: string;
    status: string;
    debitMinor: number;
    feeMinor: number;
    creditMinor: number;
    recipientUsername: string;
    failure: string | null;
    wait: string | null;
    resumeAt: number | null;
  };
};

async function account(userId: string) {
  return env.DB.prepare(
    "SELECT available_minor AS available,locked_minor AS locked FROM balance_accounts WHERE user_id=?",
  )
    .bind(userId)
    .first<{ available: number; locked: number }>();
}

async function task(withdrawalId: string) {
  return env.DB.prepare(
    "SELECT id,status,reason,send_block_reason,unknown_outcome,merchant_id FROM payment_tasks WHERE withdrawal_id=?",
  )
    .bind(withdrawalId)
    .first<{
      id: string;
      status: string;
      reason: string | null;
      send_block_reason: string | null;
      unknown_outcome: number;
      merchant_id: string;
    }>();
}

/**
 * The platform app's payment cycle, the next step of its line due now.
 * `aside`: that of those standing aside instead, which go first when due.
 */
async function cycle(platformId: string, aside = false) {
  await env.DB.prepare(
    `UPDATE payment_tasks SET next_run_at=0,next_query_at=CASE WHEN next_query_at IS NULL THEN NULL ELSE 0 END,
      next_send_at=CASE WHEN next_send_at IS NULL THEN NULL ELSE 0 END
    WHERE merchant_id=? AND status IN ('pending','sending','reconciling','waiting')
      AND (set_aside_at IS NOT NULL)=?`,
  )
    .bind(platformId, Number(aside))
    .run();
  return runMerchantCycle(bindings(), platformId);
}

beforeEach(async () => {
  CLIENT_ID = `hb_withdraw_platform_${crypto.randomUUID().slice(0, 8)}`;
  vi.spyOn(console, "info").mockImplementation(() => {});
  vi.spyOn(console, "warn").mockImplementation(() => {});
  await env.DB.prepare(
    "UPDATE platform_controls SET version=version+1,allow_real_send=1,updated_at=? WHERE id='global'",
  )
    .bind(Date.now())
    .run();
});

afterEach(async () => {
  vi.restoreAllMocks();
  admins = [];
  await env.DB.prepare(
    "UPDATE merchants SET usage_status='legacy' WHERE kind='platform'",
  ).run();
});

describe("转出", () => {
  it("locks its 🐟, queues the payment, and takes them once Credit confirms it", async () => {
    const { tester, credit, platformId, settingsVersion } =
      await openWithdrawals();
    const asked = await call("POST", "/me/balance/withdrawals", tester, {
      requestId: crypto.randomUUID(),
      settingsVersion,
      by: "debit",
      amount: "10.00",
    });
    expect(asked.status).toBe(200);
    const { withdrawal } = asked.json as WithdrawalJson;
    expect(withdrawal).toMatchObject({
      status: "sending",
      debitMinor: 1000,
      feeMinor: 120,
      creditMinor: 880,
      recipientUsername: tester.username,
      wait: "queued",
    });
    expect(withdrawal.businessNo).toMatch(/^hb\.lafi\.sh_out_[0-9a-f]{32}$/);
    expect(await account(tester.id)).toEqual({ available: 4000, locked: 1000 });
    expect(await task(withdrawal.id)).toMatchObject({ status: "pending" });

    // Sent: the whole amount, to the person, with its own remark.
    await cycle(platformId);
    expect(credit.sent).toEqual([
      expect.objectContaining({
        amount: "10.00",
        out_trade_no: withdrawal.businessNo,
        username: tester.username,
        remark: "hb.lafi.sh 🐟额转出",
      }),
    ]);
    expect((await task(withdrawal.id))?.status).toBe("reconciling");
    const checking = await call(
      "GET",
      `/me/balance/withdrawals/${withdrawal.id}`,
      tester,
    );
    expect((checking.json as WithdrawalJson).withdrawal).toMatchObject({
      status: "sending",
      wait: "checking",
    });

    // Confirmed at Credit: 已发放, and the locked 🐟 are gone.
    await cycle(platformId);
    expect((await task(withdrawal.id))?.status).toBe("confirmed");
    expect(await account(tester.id)).toEqual({ available: 4000, locked: 0 });
    const done = await call(
      "GET",
      `/me/balance/withdrawals/${withdrawal.id}`,
      tester,
    );
    expect((done.json as WithdrawalJson).withdrawal).toMatchObject({
      status: "sent",
      wait: null,
    });
    const lock = await env.DB.prepare(
      "SELECT status,remaining_minor FROM balance_locks WHERE withdrawal_id=?",
    )
      .bind(withdrawal.id)
      .first();
    expect(lock).toEqual({ status: "spent", remaining_minor: 0 });
    const records = await call("GET", "/me/balance?filter=withdrawal", tester);
    expect(
      (records.json as { items: { type: string }[] }).items.map(
        (item) => item.type,
      ),
    ).toEqual(["withdrawal"]);
  });

  it("is 未发出 when Credit has no such account, and its 🐟 come back", async () => {
    const { tester, credit, platformId, settingsVersion } =
      await openWithdrawals();
    credit.next("recipient");
    const asked = await call("POST", "/me/balance/withdrawals", tester, {
      requestId: crypto.randomUUID(),
      settingsVersion,
      by: "credit",
      amount: "8.80",
    });
    const { withdrawal } = asked.json as WithdrawalJson;
    expect(withdrawal.debitMinor).toBe(1000);
    await cycle(platformId);
    expect(await task(withdrawal.id)).toMatchObject({
      status: "failed",
      send_block_reason: "recipient",
      unknown_outcome: 0,
    });
    expect(await account(tester.id)).toEqual({ available: 5000, locked: 0 });
    const read = await call(
      "GET",
      `/me/balance/withdrawals/${withdrawal.id}`,
      tester,
    );
    expect((read.json as WithdrawalJson).withdrawal).toMatchObject({
      status: "failed",
      failure: "recipient",
      wait: null,
    });
    // Nothing held up behind it.
    const merchant = await env.DB.prepare(
      "SELECT active_task_id FROM merchants WHERE id=?",
    )
      .bind(platformId)
      .first();
    expect(merchant).toEqual({ active_task_id: null });

    // Asked again later (say, after a first visit to Credit): it goes.
    credit.next("ok");
    const again = await call("POST", "/me/balance/withdrawals", tester, {
      requestId: crypto.randomUUID(),
      settingsVersion,
      by: "debit",
      amount: "10.00",
    });
    const second = (again.json as WithdrawalJson).withdrawal;
    await cycle(platformId);
    await cycle(platformId);
    expect((await task(second.id))?.status).toBe("confirmed");
    expect(await account(tester.id)).toEqual({ available: 4000, locked: 0 });
  });

  it("waits out Credit's daily limit 发放中, saying when it goes on", async () => {
    const { tester, credit, platformId, settingsVersion } =
      await openWithdrawals();
    credit.next("quota");
    const asked = await call("POST", "/me/balance/withdrawals", tester, {
      requestId: crypto.randomUUID(),
      settingsVersion,
      by: "debit",
      amount: "10.00",
    });
    const { withdrawal } = asked.json as WithdrawalJson;
    await cycle(platformId);
    expect(await task(withdrawal.id)).toMatchObject({
      status: "waiting",
      reason: "quota",
    });
    const read = await call(
      "GET",
      `/me/balance/withdrawals/${withdrawal.id}`,
      tester,
    );
    const view = (read.json as WithdrawalJson).withdrawal;
    expect(view).toMatchObject({ status: "sending", wait: "quota" });
    expect(view.resumeAt).toBeGreaterThan(Date.now());
    expect(await account(tester.id)).toEqual({ available: 4000, locked: 1000 });
  });

  it("keeps an unclear send 发放中 and never sends it twice", async () => {
    const { tester, credit, platformId, settingsVersion } =
      await openWithdrawals();
    credit.next("timeout");
    const asked = await call("POST", "/me/balance/withdrawals", tester, {
      requestId: crypto.randomUUID(),
      settingsVersion,
      by: "debit",
      amount: "10.00",
    });
    const { withdrawal } = asked.json as WithdrawalJson;
    await cycle(platformId);
    expect(await task(withdrawal.id)).toMatchObject({
      status: "reconciling",
      unknown_outcome: 1,
    });
    // Credit has no order: still not sent again until the query says so.
    credit.next("ok");
    await cycle(platformId);
    expect(credit.sent).toHaveLength(1);
    expect(await account(tester.id)).toEqual({ available: 4000, locked: 1000 });
  });

  it("refuses what it cannot do, and takes the same request once", async () => {
    const { admin, tester, settingsVersion } = await openWithdrawals({
      maxMinor: 2000,
    });
    const ask = (who: Actor, amount: string, extra: object = {}) =>
      call("POST", "/me/balance/withdrawals", who, {
        requestId: crypto.randomUUID(),
        settingsVersion,
        by: "debit",
        amount,
        ...extra,
      });
    const code = (result: { json: never }) =>
      (result.json as { error: { code: string } }).error.code;
    expect(code(await ask(tester, "0.99"))).toBe("BALANCE_WITHDRAW_RANGE");
    expect(code(await ask(tester, "20.01"))).toBe("BALANCE_WITHDRAW_RANGE");
    expect(
      code(
        await ask(tester, "10.00", { settingsVersion: settingsVersion - 1 }),
      ),
    ).toBe("BALANCE_SETTINGS_CHANGED");
    // 可用 covers it, or nothing is made.
    await ask(tester, "20.00");
    await ask(tester, "20.00");
    const short = await ask(tester, "20.00");
    expect(short.status).toBe(409);
    expect(code(short)).toBe("BALANCE_INSUFFICIENT");
    expect(await account(tester.id)).toEqual({ available: 1000, locked: 4000 });
    // The platform app's owner: Credit cannot pay itself.
    expect(code(await ask(admin, "1.00"))).toBe("BALANCE_SELF");
    // Nothing in 🐟额 and not invited: no 🐟额 at all.
    const stranger = await actor("stranger");
    expect(code(await ask(stranger, "1.00"))).toBe("BALANCE_NOT_OPEN");
    // The same request twice is one 转出; with other numbers it is refused.
    const requestId = crypto.randomUUID();
    const once = await ask(tester, "5.00", { requestId });
    const twice = await ask(tester, "5.00", { requestId });
    expect((twice.json as WithdrawalJson).withdrawal.id).toBe(
      (once.json as WithdrawalJson).withdrawal.id,
    );
    expect(code(await ask(tester, "4.00", { requestId }))).toBe(
      "WITHDRAWAL_REQUEST_REUSED",
    );
  });

  it("under 1 🐟 takes all of 可用 at once or nothing, as 可用 is when it is made", async () => {
    // Fewer, larger 转出 (docs/balance-design.md §5, 2026-10-25): a part
    // is at least 1 🐟; what is left under 1 goes all at once.
    const { tester, settingsVersion } = await openWithdrawals();
    const ask = (amount: string) =>
      call("POST", "/me/balance/withdrawals", tester, {
        requestId: crypto.randomUUID(),
        settingsVersion,
        by: "debit",
        amount,
      });
    const error = (result: { json: never }) =>
      (result.json as { error: { code: string; message: string } }).error;
    // 可用 50.00: a part under 1 is refused, as before.
    expect(error(await ask("0.99"))).toEqual({
      code: "BALANCE_WITHDRAW_RANGE",
      message: "一笔转出至少 1.00 🐟。",
    });
    expect((await ask("49.63")).status).toBe(200);
    expect(await account(tester.id)).toEqual({ available: 37, locked: 4963 });
    // 0.37 left: part of it, or more, is refused, saying how much there is.
    for (const amount of ["0.20", "0.50"])
      expect(error(await ask(amount))).toEqual({
        code: "BALANCE_WITHDRAW_RANGE",
        message: "不到 1.00 🐟 时只能全部转出，可用 0.37 🐟。",
      });
    // 可用 moves between the check and the batch (a share comes in): the
    // batch holds it to 可用 as it is then, and nothing is made.
    const prepare = env.DB.prepare.bind(env.DB);
    vi.spyOn(env.DB, "prepare").mockImplementation((sql: string) =>
      sql.startsWith("SELECT available_minor FROM balance_accounts")
        ? prepare("SELECT 20 AS available_minor WHERE ? IS NOT NULL")
        : prepare(sql),
    );
    const moved = await ask("0.20");
    vi.restoreAllMocks();
    expect(moved.status).toBe(409);
    expect(error(moved).code).toBe("BALANCE_WITHDRAW_RANGE");
    expect(await account(tester.id)).toEqual({ available: 37, locked: 4963 });
    // All of it goes.
    const all = await ask("0.37");
    expect(all.status).toBe(200);
    // Credit's 分发费 (12%) comes off it as ever.
    expect((all.json as WithdrawalJson).withdrawal).toMatchObject({
      debitMinor: 37,
      feeMinor: 4,
      creditMinor: 33,
    });
    expect(await account(tester.id)).toEqual({ available: 0, locked: 5000 });
  });

  it("is refused while 转出 is off, and the platform app keeps its Client ID while one is 发放中", async () => {
    const { admin, tester, settingsVersion } = await openWithdrawals({
      withdrawEnabled: false,
    });
    const paused = await call("POST", "/me/balance/withdrawals", tester, {
      requestId: crypto.randomUUID(),
      settingsVersion,
      by: "debit",
      amount: "1.00",
    });
    expect((paused.json as { error: { code: string } }).error.code).toBe(
      "BALANCE_WITHDRAW_PAUSED",
    );
    const read = (await call("GET", "/admin/balance/settings", admin)).json as {
      settings: { version: number };
      platformApp: { version: number };
    };
    const opened = await call("PATCH", "/admin/balance/settings", admin, {
      expectedVersion: read.settings.version,
      topupEnabled: false,
      withdrawEnabled: true,
      topupFeePercent: 12,
      withdrawFeePercent: 12,
      withdrawMaxMinor: 100_000,
    });
    const version = (opened.json as { settings: { version: number } }).settings
      .version;
    expect(
      (
        await call("POST", "/me/balance/withdrawals", tester, {
          requestId: crypto.randomUUID(),
          settingsVersion: version,
          by: "debit",
          amount: "1.00",
        })
      ).status,
    ).toBe(200);
    const moved = await call("PUT", "/admin/balance/platform-app", admin, {
      requestId: crypto.randomUUID(),
      version: read.platformApp.version,
      label: "🐟额",
      clientId: `${CLIENT_ID}_next`,
      secret: SECRET,
    });
    expect(moved.status).toBe(409);
    expect((moved.json as { error: { code: string } }).error.code).toBe(
      "PLATFORM_APP_BUSY",
    );
  });

  it("is ended by the sweep if its payment ended without it", async () => {
    const { tester, platformId, settingsVersion } = await openWithdrawals();
    const asked = await call("POST", "/me/balance/withdrawals", tester, {
      requestId: crypto.randomUUID(),
      settingsVersion,
      by: "debit",
      amount: "10.00",
    });
    const { withdrawal } = asked.json as WithdrawalJson;
    // A payment confirmed some other way than the cycle (never expected).
    await env.DB.prepare(
      "UPDATE payment_tasks SET status='confirmed',confirmed_at=?,first_send_at=? WHERE withdrawal_id=?",
    )
      .bind(Date.now(), Date.now(), withdrawal.id)
      .run();
    expect(await settleEndedWithdrawals(env)).toBe(1);
    expect(await account(tester.id)).toEqual({ available: 4000, locked: 0 });
    expect(await settleEndedWithdrawals(env)).toBe(0);
    expect(platformId).toBeTruthy();
  });
});

describe("网站管理 · 🐟额", () => {
  it("shows a held 转出 under 待处理, in the overview, and in 概览's cards", async () => {
    const { admin, tester, credit, platformId, settingsVersion } =
      await openWithdrawals();
    type Overview = {
      heldMinor: number;
      availableMinor: number;
      hongbaoMinor: number;
      sending: { count: number; minor: number };
      attention: { withdrawals: number };
    };
    const read = async () =>
      (await call("GET", "/admin/balance/overview", admin)).json as Overview;
    const before = await read();
    credit.next("quota");
    const asked = await call("POST", "/me/balance/withdrawals", tester, {
      requestId: crypto.randomUUID(),
      settingsVersion,
      by: "debit",
      amount: "10.00",
    });
    const { withdrawal } = asked.json as WithdrawalJson;
    await cycle(platformId);
    // Still held for everyone: 代存合计 does not move, 转出中 does, and the
    // three parts still add up to it.
    expect(await read()).toEqual({
      ...before,
      availableMinor: before.availableMinor - 1000,
      sending: {
        count: before.sending.count + 1,
        minor: before.sending.minor + 1000,
      },
      attention: {
        ...before.attention,
        withdrawals: before.attention.withdrawals + 1,
      },
    });
    const checked = await call("GET", "/admin/balance/ledger-check", admin);
    expect(checked.json).toMatchObject({ count: 0, parts: [] });
    const attention = await call("GET", "/admin/balance/attention", admin);
    expect(
      (attention.json as { items: { type: string; id: string }[] }).items,
    ).toContainEqual(
      expect.objectContaining({ type: "withdrawal", id: withdrawal.id }),
    );
    const detail = await call(
      "GET",
      `/admin/balance/withdrawals/${withdrawal.id}`,
      admin,
    );
    expect(detail.json).toMatchObject({
      withdrawal: { status: "sending", wait: "quota" },
      user: { id: tester.id },
      payment: { status: "waiting", reason: "quota" },
      recipientId: tester.externalId,
      attempts: [{ operation: "send", outcome: "rejected", reason: "quota" }],
    });
    const site = await call("GET", "/admin/overview", admin);
    expect(
      (site.json as { waiting: { balance: { withdrawals: number } } }).waiting
        .balance.withdrawals,
    ).toBe(before.attention.withdrawals + 1);
    // Members see none of it.
    expect((await call("GET", "/admin/balance/attention", tester)).status).toBe(
      403,
    );
  });
});

describe("what the database refuses", () => {
  it("ends a 转出 only as its payment does, and a lock only winds down", async () => {
    const { tester, settingsVersion } = await openWithdrawals();
    const asked = await call("POST", "/me/balance/withdrawals", tester, {
      requestId: crypto.randomUUID(),
      settingsVersion,
      by: "debit",
      amount: "10.00",
    });
    const { withdrawal } = asked.json as WithdrawalJson;
    const now = Date.now();
    await expect(
      env.DB.prepare(
        "UPDATE balance_withdrawals SET status='sent',sent_at=? WHERE id=?",
      )
        .bind(now, withdrawal.id)
        .run(),
    ).rejects.toThrow(/ends only as its payment does/);
    await expect(
      env.DB.prepare("UPDATE balance_withdrawals SET debit_minor=1 WHERE id=?")
        .bind(withdrawal.id)
        .run(),
    ).rejects.toThrow();
    const lock = await env.DB.prepare(
      "SELECT id FROM balance_locks WHERE withdrawal_id=?",
    )
      .bind(withdrawal.id)
      .first<{ id: string }>();
    // Given back for less than it holds: refused.
    await expect(
      env.DB.prepare(
        "INSERT INTO balance_entries (id,user_id,kind,available_delta_minor,locked_delta_minor,lock_id,created_at) VALUES (?,?,'unlock',1,-1,?,?)",
      )
        .bind(crypto.randomUUID(), tester.id, lock?.id, now)
        .run(),
    ).rejects.toThrow(/lock entry mismatch/);
    await expect(
      env.DB.prepare(
        "UPDATE balance_locks SET remaining_minor=remaining_minor+1 WHERE id=?",
      )
        .bind(lock?.id)
        .run(),
    ).rejects.toThrow();
    // 未发出 only for a refusal with no order: an unclear one is not.
    await expect(
      env.DB.prepare(
        "UPDATE payment_tasks SET status='failed',unknown_outcome=1,send_block_reason='recipient' WHERE withdrawal_id=?",
      )
        .bind(withdrawal.id)
        .run(),
    ).rejects.toThrow(/cannot be cleared/);
    await expect(
      env.DB.prepare("DELETE FROM balance_withdrawals WHERE id=?")
        .bind(withdrawal.id)
        .run(),
    ).rejects.toThrow();
  });
});

describe("migration 0030", () => {
  it("rebuilds payment_tasks with every trigger that reads it still there", async () => {
    const rows = await env.DB.prepare(
      "SELECT name FROM sqlite_master WHERE type='trigger' AND (tbl_name='payment_tasks' OR sql LIKE '%payment_tasks%') ORDER BY name",
    ).all<{ name: string }>();
    expect(rows.results.map((row) => row.name)).toEqual([
      "balance_withdrawal_releases_insert_valid",
      "balance_withdrawals_status_final",
      "claim_conversions_insert_valid",
      "claim_conversions_status_final",
      "payment_claim_policy_immutable",
      "payment_claim_policy_insert",
      "payment_duplicate_probes_insert_guard",
      "payment_identity_corrections_insert_guard",
      "payment_identity_corrections_invalidate",
      "payment_retry_grants_insert_guard",
      "payment_tasks_immutable_identity",
      "payment_tasks_insert_consistency",
      "payment_tasks_no_replace",
      "payment_tasks_real_evidence_sticky",
      "payment_tasks_superseded_guard",
      "payment_username_corrections_insert_guard",
      "payment_username_corrections_resume",
    ]);
    const broken = await env.DB.prepare("PRAGMA foreign_key_check").all();
    expect(broken.results).toEqual([]);
  });
});

describe("migration 0042", () => {
  it("rebuilds balance_withdrawals with every trigger on it or reading it, and no trigger finds a share by id alone", async () => {
    const rows = await env.DB.prepare(
      "SELECT name FROM sqlite_master WHERE type='trigger' AND (tbl_name='balance_withdrawals' OR sql LIKE '%balance_withdrawals%') ORDER BY name",
    ).all<{ name: string }>();
    expect(rows.results.map((row) => row.name)).toEqual([
      "balance_transfers_insert_valid",
      "balance_withdrawal_releases_insert_valid",
      "balance_withdrawals_identity_immutable",
      "balance_withdrawals_insert_valid",
      "balance_withdrawals_permanent",
      "balance_withdrawals_status_final",
      "payment_claim_policy_insert",
      "payment_tasks_insert_consistency",
    ]);
    // reward_inventory is keyed (activity_id, id): by id alone a trigger
    // read every 红包's inventory on each write (06 §12).
    const triggers = await env.DB.prepare(
      "SELECT name,sql FROM sqlite_master WHERE type='trigger' AND sql LIKE '%JOIN reward_inventory%'",
    ).all<{ name: string; sql: string }>();
    const joins = triggers.results.flatMap(({ name, sql }) =>
      [...sql.matchAll(/JOIN reward_inventory (\w+) ON (.*)/g)].map(
        ([, alias, on]) => ({
          name,
          keyed: on?.includes(`${alias}.activity_id`),
        }),
      ),
    );
    expect(joins.length).toBeGreaterThanOrEqual(3);
    expect(joins.filter((join) => !join.keyed)).toEqual([]);
    const broken = await env.DB.prepare("PRAGMA foreign_key_check").all();
    expect(broken.results).toEqual([]);
  });
});

describe("转出 while real payments are paused", () => {
  const ask = async (
    { tester, settingsVersion }: Awaited<ReturnType<typeof openWithdrawals>>,
    amount = "10.00",
  ) => {
    const asked = await call("POST", "/me/balance/withdrawals", tester, {
      requestId: crypto.randomUUID(),
      settingsVersion,
      by: "debit",
      amount,
    });
    expect(asked.status).toBe(200);
    return (asked.json as WithdrawalJson).withdrawal;
  };
  const pause = async (admin: Actor) => {
    const paused = await call("POST", "/admin/real-payments/pause", admin, {
      reason: "核对账目",
    });
    expect(paused.status).toBe(200);
    expect(paused.json).toMatchObject({ control: { on: false } });
  };
  /** What the command 概览 shows runs (scripts/platform-controls.ts). */
  const resume = () =>
    env.DB.prepare(
      "UPDATE platform_controls SET allow_real_send=1,version=version+1,updated_at=? WHERE id='global'",
    )
      .bind(Date.now())
      .run();
  const lookups = async (taskId: string) =>
    await env.DB.prepare(
      "SELECT COUNT(*) AS n FROM payment_attempts WHERE task_id=? AND operation='query'",
    )
      .bind(taskId)
      .first<number>("n");

  it("waits in the line with its 🐟 locked, beside new ones, and is sent once after", async () => {
    const opened = await openWithdrawals();
    const { admin, tester, credit, platformId } = opened;
    const first = await ask(opened);
    await pause(admin);
    for (let round = 0; round < 3; round++) await cycle(platformId);
    expect(credit.sent).toEqual([]);
    expect(await task(first.id)).toMatchObject({ status: "pending" });
    const second = await ask(opened, "5.00");
    await cycle(platformId);
    expect(credit.sent).toEqual([]);
    expect(await account(tester.id)).toEqual({ available: 3500, locked: 1500 });

    await resume();
    for (let round = 0; round < 6; round++) await cycle(platformId);
    expect(credit.sent.map((body) => body.out_trade_no)).toEqual([
      first.businessNo,
      second.businessNo,
    ]);
    expect(await account(tester.id)).toEqual({ available: 3500, locked: 0 });
  });

  it("says so, on its own page and in 明细, until it is let out again", async () => {
    const opened = await openWithdrawals();
    const { admin, tester, platformId } = opened;
    const withdrawal = await ask(opened);
    const waits = async () => {
      const own = await call(
        "GET",
        `/me/balance/withdrawals/${withdrawal.id}`,
        tester,
      );
      const list = await call("GET", "/me/balance?filter=withdrawal", tester);
      // And the 站长's own list and page of it.
      const seen = await call(
        "GET",
        `/admin/balance/withdrawals?id=${withdrawal.id}`,
        admin,
      );
      const opened = await call(
        "GET",
        `/admin/balance/withdrawals/${withdrawal.id}`,
        admin,
      );
      return [
        own.json as WithdrawalJson,
        ...(list.json as { items: Partial<WithdrawalJson>[] }).items,
        ...(seen.json as { items: Partial<WithdrawalJson>[] }).items,
        opened.json as WithdrawalJson,
      ].map((item) => item.withdrawal?.wait);
    };
    const all = (wait: string | null) => [wait, wait, wait, wait];
    expect(await waits()).toEqual(all("queued"));
    await pause(admin);
    expect(await waits()).toEqual(all("paused"));
    await resume();
    expect(await waits()).toEqual(all("queued"));
    for (let round = 0; round < 3; round++) await cycle(platformId);
    expect(await waits()).toEqual(all(null));
  });

  it("goes on saying so once one Credit refused for the day is due again", async () => {
    const opened = await openWithdrawals();
    const { admin, tester, credit, platformId } = opened;
    credit.next("quota");
    const withdrawal = await ask(opened);
    const wait = async () => {
      const own = await call(
        "GET",
        `/me/balance/withdrawals/${withdrawal.id}`,
        tester,
      );
      return (own.json as WithdrawalJson).withdrawal.wait;
    };
    await cycle(platformId);
    expect(await wait()).toBe("quota");
    await pause(admin);
    expect(await wait()).toBe("paused");
    // Looked up again, no order there, and not sent: nothing is unknown.
    credit.next("ok");
    await env.DB.prepare("UPDATE merchants SET quota_until=? WHERE id=?")
      .bind(Date.now() - 1000, platformId)
      .run();
    for (let round = 0; round < 3; round++) {
      await cycle(platformId);
      expect(await wait()).toBe("paused");
    }
    expect(await task(withdrawal.id)).toMatchObject({
      status: "reconciling",
      unknown_outcome: 0,
    });
    expect(credit.sent).toHaveLength(1);
  });

  it("says the key is refused for as long as it is, and not that it is being looked up", async () => {
    const opened = await openWithdrawals();
    const { admin, tester, credit, platformId } = opened;
    credit.next("credentials");
    credit.lookup("credentials");
    const withdrawal = await ask(opened);
    const waits = async () => {
      const own = await call(
        "GET",
        `/me/balance/withdrawals/${withdrawal.id}`,
        tester,
      );
      const seen = await call(
        "GET",
        `/admin/balance/withdrawals/${withdrawal.id}`,
        admin,
      );
      return [own, seen].map(
        (answer) => (answer.json as WithdrawalJson).withdrawal.wait,
      );
    };
    for (let round = 0; round < 3; round++) {
      await cycle(platformId);
      expect(await waits()).toEqual(["credentials", "credentials"]);
    }
    expect(await task(withdrawal.id)).toMatchObject({
      status: "reconciling",
      unknown_outcome: 0,
    });
    await pause(admin);
    expect(await waits()).toEqual(["credentials", "credentials"]);
    expect(credit.sent).toHaveLength(1);
  });

  it("keeps its Credit 订单号 on its page once it is sent", async () => {
    const opened = await openWithdrawals();
    const withdrawal = await ask(opened);
    for (let round = 0; round < 3; round++) await cycle(opened.platformId);
    const own = await call(
      "GET",
      `/me/balance/withdrawals/${withdrawal.id}`,
      opened.tester,
    );
    expect(own.json).toMatchObject({
      withdrawal: { status: "sent", externalOrderId: "credit_1" },
    });
  });

  it("goes on looking up one whose result is not known, and sends nothing for it", async () => {
    const opened = await openWithdrawals();
    const { admin, tester, credit, platformId } = opened;
    credit.next("timeout");
    const withdrawal = await ask(opened);
    await cycle(platformId);
    expect(credit.sent).toHaveLength(1);
    credit.next("ok");
    await pause(admin);
    const id = (await task(withdrawal.id))?.id ?? "";
    const before = (await lookups(id)) ?? 0;
    for (let round = 0; round < 3; round++) await cycle(platformId);
    expect(await lookups(id)).toBe(before + 3);
    expect(credit.sent).toHaveLength(1);
    expect(await account(tester.id)).toEqual({ available: 4000, locked: 1000 });

    // No order was ever made: the same 业务号 again, once.
    await resume();
    for (let round = 0; round < 5; round++) await cycle(platformId);
    expect(credit.sent.map((body) => body.out_trade_no)).toEqual([
      withdrawal.businessNo,
      withdrawal.businessNo,
    ]);
    expect(credit.orders.size).toBe(1);
    expect(await account(tester.id)).toEqual({ available: 4000, locked: 0 });
  });
});

type Opened = Awaited<ReturnType<typeof openWithdrawals>>;
const HOUR = 3_600_000;
const NOT_NOW = "这笔转出现在不能结束。";

const ask = async (
  { tester, settingsVersion }: Pick<Opened, "tester" | "settingsVersion">,
  amount = "10.00",
) => {
  const asked = await call("POST", "/me/balance/withdrawals", tester, {
    requestId: crypto.randomUUID(),
    settingsVersion,
    by: "debit",
    amount,
  });
  expect(asked.status).toBe(200);
  return (asked.json as WithdrawalJson).withdrawal;
};
const taskIdOf = async (withdrawalId: string) =>
  (await task(withdrawalId))?.id ?? "";
/** As if its sends and lookups so far had been that much earlier. */
const later = async (withdrawalId: string, ms = HOUR) => {
  await env.DB.prepare(
    "UPDATE payment_attempts SET started_at=started_at-?1,finished_at=finished_at-?1 WHERE task_id=?2",
  )
    .bind(ms, await taskIdOf(withdrawalId))
    .run();
};
/** Sent with no answer, not found, sent again and refused for good. */
const refused = async (
  { credit, platformId }: Pick<Opened, "credit" | "platformId">,
  refusal: Refusal = "recipient",
) => {
  credit.next("timeout");
  await cycle(platformId);
  credit.next(refusal);
  await cycle(platformId);
  await cycle(platformId);
};
const standsAside = async (withdrawalId: string) =>
  (await env.DB.prepare(
    "SELECT set_aside_at FROM payment_tasks WHERE withdrawal_id=?",
  )
    .bind(withdrawalId)
    .first<number>("set_aside_at")) !== null;
/** Refused this many times in words the site does not know. */
const refusedInWords = async (
  { credit, platformId }: Pick<Opened, "credit" | "platformId">,
  withdrawalId: string,
  times: number,
) => {
  credit.next("words");
  await cycle(platformId);
  for (let round = 1; round < times; round++) {
    await later(withdrawalId, 3 * HOUR);
    // Looked up, then sent again, aside or not by then.
    for (let step = 0; step < 2; step++)
      await cycle(platformId, await standsAside(withdrawalId));
  }
};
const release = (
  who: Actor,
  id: string,
  body: unknown = { reason: "后台没有这笔订单", checked: true },
) => call("POST", `/admin/balance/withdrawals/${id}/release`, who, body);
type Failure = { error: { code: string; message: string } };
const messageOf = (result: { json: never }) =>
  (result.json as Failure).error.message;
type Detail = {
  withdrawal: WithdrawalJson["withdrawal"];
  stuck: boolean;
  endable: boolean;
  aside: boolean;
  asideFull: boolean;
  release: { refusal: string; firstSentAt: number; readyAt: number } | null;
  released: { at: number; reason: string; username: string } | null;
};
const detail = async (admin: Actor, id: string) =>
  (await call("GET", `/admin/balance/withdrawals/${id}`, admin)).json as Detail;
/** 结束这笔转出 waits twelve seconds for its turn: here it does not. */
const hurry = () => {
  const wait = globalThis.setTimeout;
  return vi
    .spyOn(globalThis, "setTimeout")
    .mockImplementation(((run: () => void, ms?: number) =>
      wait(run, ms === 500 ? 0 : ms)) as typeof setTimeout);
};
/** Everything ending it would move. */
const books = async (withdrawalId: string) => {
  const [payment, own, lock, entries, releases, merchant] = await env.DB.batch<
    Record<string, unknown>
  >([
    env.DB.prepare(
      "SELECT status,unknown_outcome,send_block_reason,attempt_count FROM payment_tasks WHERE withdrawal_id=?",
    ).bind(withdrawalId),
    env.DB.prepare(
      "SELECT status,failure_reason FROM balance_withdrawals WHERE id=?",
    ).bind(withdrawalId),
    env.DB.prepare(
      "SELECT status,remaining_minor FROM balance_locks WHERE withdrawal_id=?",
    ).bind(withdrawalId),
    env.DB.prepare(
      `SELECT e.user_id,e.kind,e.available_delta_minor AS available,e.locked_delta_minor AS locked FROM balance_entries e
        JOIN balance_locks l ON l.id=e.lock_id WHERE l.withdrawal_id=? ORDER BY e.created_at,e.kind`,
    ).bind(withdrawalId),
    env.DB.prepare(
      "SELECT refusal,reason FROM balance_withdrawal_releases WHERE withdrawal_id=?",
    ).bind(withdrawalId),
    env.DB.prepare(
      "SELECT active_task_id FROM merchants WHERE id=(SELECT merchant_id FROM balance_withdrawals WHERE id=?)",
    ).bind(withdrawalId),
  ]);
  return {
    payment: payment?.results[0],
    withdrawal: own?.results[0],
    lock: lock?.results[0],
    entries: entries?.results,
    releases: releases?.results,
    active: merchant?.results[0]?.active_task_id,
  };
};
const clean = async (admin: Actor) =>
  expect(
    (await call("GET", "/admin/balance/ledger-check", admin)).json,
  ).toMatchObject({ count: 0, parts: [] });

const objects: ReturnType<typeof merchantObject>[] = [];
/** The platform app's own object, sending for real as production does. */
const live = async () => {
  const stub = merchantObject(bindings(), CLIENT_ID);
  objects.push(stub);
  await runInDurableObject(stub, (instance) => {
    (instance as unknown as { env: ApiBindings }).env = bindings();
  });
  return stub;
};
const opened = async () => {
  const all = await openWithdrawals();
  return { ...all, object: await live() };
};

afterEach(async () => {
  for (const stub of objects.splice(0))
    await runInDurableObject(stub, (_instance, state) =>
      state.storage.deleteAlarm(),
    );
});

describe("结束这笔转出", () => {
  it("gives the 🐟 back an hour after the last send, the line having gone on without it", async () => {
    const all = await opened();
    const { admin, tester, credit, platformId } = all;
    const withdrawal = await ask(all);
    const behind = await ask(all, "5.00");
    await refused(all);
    expect(await task(withdrawal.id)).toMatchObject({
      status: "reconciling",
      send_block_reason: "recipient",
      unknown_outcome: 1,
    });
    // Looked up for ever, beside the line (让到一边).
    credit.next("ok");
    for (let round = 0; round < 5; round++) await cycle(platformId);
    expect(credit.sent.map((body) => body.out_trade_no)).toEqual([
      withdrawal.businessNo,
      withdrawal.businessNo,
      behind.businessNo,
    ]);
    expect((await task(behind.id))?.status).toBe("confirmed");
    const before = await detail(admin, withdrawal.id);
    expect(before).toMatchObject({
      withdrawal: { status: "sending", wait: "checking" },
      stuck: true,
      endable: true,
      aside: true,
      release: { refusal: "recipient" },
      released: null,
    });
    expect(before.release?.readyAt).toBeGreaterThan(Date.now() + HOUR - 60_000);
    const listed = await call(
      "GET",
      "/admin/balance/withdrawals?anomaly=attention",
      admin,
    );
    expect(
      (listed.json as { items: Detail[] }).items.find(
        (item) => item.withdrawal.id === withdrawal.id,
      ),
    ).toMatchObject({ stuck: true, endable: true });

    // Too soon: nothing is asked of Credit.
    const asked = credit.asked.length;
    const held = await books(withdrawal.id);
    const early = await release(admin, withdrawal.id);
    expect(early.status).toBe(409);
    expect(messageOf(early)).toMatch(
      /^离上次发送还不到一小时，(明天 )?\d\d:\d\d 以后再来。$/,
    );
    expect(credit.asked).toHaveLength(asked);
    expect(await books(withdrawal.id)).toEqual(held);

    await later(withdrawal.id);
    const ended = await release(admin, withdrawal.id);
    expect(ended.status).toBe(200);
    expect(ended.json).toMatchObject({
      withdrawal: { status: "failed", failure: "recipient", wait: null },
      stuck: false,
      endable: false,
      release: null,
      released: { reason: "后台没有这笔订单", username: admin.username },
      payment: { status: "failed", reason: "recipient" },
    });
    expect(credit.asked.slice(asked)).toEqual([withdrawal.businessNo]);
    expect(await books(withdrawal.id)).toEqual({
      payment: {
        status: "failed",
        unknown_outcome: 0,
        send_block_reason: "recipient",
        attempt_count: 2,
      },
      withdrawal: { status: "failed", failure_reason: "recipient" },
      lock: { status: "released", remaining_minor: 0 },
      entries: [
        { user_id: tester.id, kind: "lock", available: -1000, locked: 1000 },
        { user_id: tester.id, kind: "unlock", available: 1000, locked: -1000 },
      ],
      releases: [{ refusal: "recipient", reason: "后台没有这笔订单" }],
      active: null,
    });
    expect(await account(tester.id)).toEqual({ available: 4500, locked: 0 });
    await clean(admin);
    const read = await call(
      "GET",
      `/me/balance/withdrawals/${withdrawal.id}`,
      tester,
    );
    expect((read.json as WithdrawalJson).withdrawal).toMatchObject({
      status: "failed",
      failure: "recipient",
      wait: null,
    });
    expect(credit.sent).toHaveLength(3);
  });

  it.each(["self_payment", "configuration", "validation"] as const)(
    "ends one refused for good as %s too",
    async (refusal) => {
      const all = await opened();
      const { admin, tester } = all;
      const withdrawal = await ask(all);
      await refused(all, refusal);
      await later(withdrawal.id);
      expect((await release(admin, withdrawal.id)).status).toBe(200);
      expect(await books(withdrawal.id)).toMatchObject({
        withdrawal: { status: "failed", failure_reason: refusal },
        releases: [{ refusal }],
      });
      expect(await account(tester.id)).toEqual({ available: 5000, locked: 0 });
    },
  );

  it("is ended once by two presses at once, and a later one answers with it", async () => {
    const all = await opened();
    const { admin, tester, credit } = all;
    const withdrawal = await ask(all);
    await refused(all);
    await later(withdrawal.id);
    const asked = credit.asked.length;
    let answer = () => {};
    credit.hold(
      new Promise((resolve) => {
        answer = resolve;
      }),
    );
    const first = release(admin, withdrawal.id);
    await vi.waitFor(() => expect(credit.asked).toHaveLength(asked + 1));
    // The second comes while the first one's lookup is still out.
    const second = release(admin, withdrawal.id, {
      reason: "再按一次",
      checked: true,
    });
    await new Promise((resolve) => setTimeout(resolve, 100));
    answer();
    for (const result of await Promise.all([first, second])) {
      expect(result.status).toBe(200);
      expect(result.json).toMatchObject({ withdrawal: { status: "failed" } });
    }
    const after = await books(withdrawal.id);
    expect(after.releases).toHaveLength(1);
    expect(after.entries).toHaveLength(2);
    expect(await account(tester.id)).toEqual({ available: 5000, locked: 0 });

    const third = await release(admin, withdrawal.id);
    expect(third.status).toBe(200);
    expect(third.json).toMatchObject({ withdrawal: { status: "failed" } });
    expect(credit.asked).toHaveLength(asked + 1);
    expect(await books(withdrawal.id)).toEqual(after);
    await clean(admin);
  });

  it("is never sent again: not by a wake, the alarm, the sweep, a queue message or an attempt written down", async () => {
    const all = await opened();
    const { admin, credit, object, platformId } = all;
    const withdrawal = await ask(all);
    await refused(all);
    await later(withdrawal.id);
    credit.next("ok");
    // Its lookup leaves an alarm for the next one behind.
    expect((await release(admin, withdrawal.id)).status).toBe(200);
    const taskId = await taskIdOf(withdrawal.id);
    const after = await books(withdrawal.id);
    const [sent, asked] = [credit.sent.length, credit.asked.length];
    expect(sent).toBe(2);

    await wakePayment(bindings(), taskId);
    expect(await runDurableObjectAlarm(object)).toBe(true);
    await sweepPayments(bindings());
    await runMerchantCycle(bindings(), platformId);
    const batch = createMessageBatch("hb-local-tasks", [
      {
        id: "again",
        timestamp: new Date(),
        attempts: 1,
        body: { type: "payment.wake", taskId },
      },
    ]);
    await worker.queue(batch, bindings());
    expect(
      (await getQueueResult(batch, createExecutionContext())).explicitAcks,
    ).toEqual(["again"]);
    expect([credit.sent.length, credit.asked.length]).toEqual([sent, asked]);
    expect(await books(withdrawal.id)).toEqual(after);

    // Every send writes this row before its request.
    await expect(
      env.DB.prepare(
        "INSERT INTO payment_attempts (id,task_id,token,operation,outcome,credential_version,started_at) VALUES (?,?,'t','send','started',1,?)",
      )
        .bind(crypto.randomUUID(), taskId, Date.now())
        .run(),
    ).rejects.toThrow(/a released withdrawal is never sent/);
    await expect(
      env.DB.prepare("UPDATE payment_tasks SET status='pending' WHERE id=?")
        .bind(taskId)
        .run(),
    ).rejects.toThrow(/cannot be cleared/);
    for (const sql of [
      "UPDATE balance_withdrawal_releases SET reason='改' WHERE task_id=?",
      "DELETE FROM balance_withdrawal_releases WHERE task_id=?",
    ])
      await expect(env.DB.prepare(sql).bind(taskId).run()).rejects.toThrow(
        /releases are kept/,
      );
  });

  it("moves nothing when the lookup finds the order: it is 已发放", async () => {
    const all = await opened();
    const { admin, tester, credit } = all;
    const withdrawal = await ask(all);
    await refused(all);
    await later(withdrawal.id);
    credit.orders.set(withdrawal.businessNo, {
      outTradeNo: withdrawal.businessNo,
      money: "10.00",
      tradeNo: "credit_late",
    });
    const found = await release(admin, withdrawal.id);
    expect(found.status).toBe(409);
    expect(messageOf(found)).toBe("刚查到了这笔订单，不能结束。");
    expect(await books(withdrawal.id)).toMatchObject({
      withdrawal: { status: "sent" },
      releases: [],
    });
    expect(await account(tester.id)).toEqual({ available: 4000, locked: 0 });
    expect(messageOf(await release(admin, withdrawal.id))).toBe(NOT_NOW);
    await clean(admin);
  });

  it("moves nothing when the order it finds does not match", async () => {
    const all = await opened();
    const { admin, tester, credit } = all;
    const withdrawal = await ask(all);
    await refused(all);
    await later(withdrawal.id);
    credit.orders.set(withdrawal.businessNo, {
      outTradeNo: withdrawal.businessNo,
      money: "9.99",
      tradeNo: "credit_other",
    });
    expect(messageOf(await release(admin, withdrawal.id))).toBe(
      "刚查到了这笔订单，不能结束。",
    );
    expect(await task(withdrawal.id)).toMatchObject({ status: "attention" });
    // From now on it is 对不上: not this button's.
    const asked = credit.asked.length;
    expect(messageOf(await release(admin, withdrawal.id))).toBe(NOT_NOW);
    expect(credit.asked).toHaveLength(asked);
    expect(await detail(admin, withdrawal.id)).toMatchObject({
      withdrawal: { wait: "attention" },
      stuck: false,
      endable: false,
    });
    expect((await books(withdrawal.id)).releases).toEqual([]);
    expect(await account(tester.id)).toEqual({ available: 4000, locked: 1000 });
  });

  it("moves nothing when the lookup has no answer, or another payment does not let it have its turn", async () => {
    const all = await opened();
    const { admin, tester, credit, platformId } = all;
    const withdrawal = await ask(all);
    await refused(all);
    await later(withdrawal.id);
    const held = await books(withdrawal.id);
    const same = async () => {
      expect(await books(withdrawal.id)).toEqual(held);
      expect(await account(tester.id)).toEqual({
        available: 4000,
        locked: 1000,
      });
    };

    credit.lookup("timeout");
    const lost = await release(admin, withdrawal.id);
    expect(lost.status).toBe(409);
    expect(messageOf(lost)).toBe(
      "没有连上 Credit 站，这次没查成，🐟还锁着。可以再试一次。",
    );
    await same();

    credit.lookup("ok");
    await env.DB.prepare(
      "UPDATE merchants SET lease_token='other',lease_until=? WHERE id=?",
    )
      .bind(Date.now() + 30_000, platformId)
      .run();
    const asked = credit.asked.length;
    const hurried = hurry();
    const busy = await release(admin, withdrawal.id);
    expect(busy.status).toBe(409);
    expect(messageOf(busy)).toBe(
      "正在发别的转出，还没轮到查这一笔。等一下再试一次。",
    );
    hurried.mockRestore();
    expect(credit.asked).toHaveLength(asked);
    await env.DB.prepare(
      "UPDATE merchants SET lease_token=NULL,lease_until=NULL WHERE id=?",
    )
      .bind(platformId)
      .run();
    await same();
  });

  it("waits as long as Credit asks to, says until when, and leaves its next lookup where it was", async () => {
    const all = await opened();
    const { admin, tester, credit } = all;
    const withdrawal = await ask(all);
    await refused(all);
    await later(withdrawal.id);
    const held = await books(withdrawal.id);
    const asked = credit.asked.length;
    type Due = { until: number; query: number; run: number };
    const due = async () =>
      (await env.DB.prepare(
        "SELECT query_retry_after_at AS until,next_query_at AS query,next_run_at AS run FROM payment_tasks WHERE withdrawal_id=?",
      )
        .bind(withdrawal.id)
        .first<Due>()) as Due;

    credit.lookup("throttled");
    const slow = await release(admin, withdrawal.id);
    expect(slow.status).toBe(409);
    const [, clock] =
      /^Credit 站要求等一等，(?:明天 )?(\d\d:\d\d) 以后再试。$/.exec(
        messageOf(slow),
      ) ?? [];
    const first = await due();
    // The minute it says is not before the wait is over.
    expect(clock).toBe(
      new Date(first.until + 59_999 + 8 * HOUR).toISOString().slice(11, 16),
    );
    expect(credit.asked).toHaveLength(asked + 1);

    // On another day it says which one, and a press moves nothing nearer:
    // the timer would wake this one for nothing until the wait is over.
    credit.lookup("ok");
    const today = Math.floor((Date.now() + 8 * HOUR) / (24 * HOUR));
    for (const days of [1, 3]) {
      const until = (today + days) * 24 * HOUR + 9 * HOUR + 5 * 60_000;
      await env.DB.prepare(
        "UPDATE payment_tasks SET query_retry_after_at=?1,next_query_at=?1,next_run_at=?1 WHERE withdrawal_id=?2",
      )
        .bind(until - 8 * HOUR, withdrawal.id)
        .run();
      const day = new Date(until);
      const said =
        days === 1 ? "明天" : `${day.getUTCMonth() + 1}月${day.getUTCDate()}日`;
      const before = await due();
      const pressed = await release(admin, withdrawal.id);
      expect(pressed.status).toBe(409);
      expect(messageOf(pressed)).toBe(
        `Credit 站要求等一等，${said} 09:05 以后再试。`,
      );
      expect(await due()).toEqual(before);
    }
    expect(credit.asked).toHaveLength(asked + 1);
    expect(await books(withdrawal.id)).toEqual(held);
    expect(await account(tester.id)).toEqual({ available: 4000, locked: 1000 });

    // Over: the same press looks it up and ends it.
    await env.DB.prepare(
      "UPDATE payment_tasks SET query_retry_after_at=? WHERE withdrawal_id=?",
    )
      .bind(Date.now() - 1, withdrawal.id)
      .run();
    expect((await release(admin, withdrawal.id)).status).toBe(200);
    expect(credit.asked).toHaveLength(asked + 2);
  });

  it("says the key is to be changed when Credit refuses it, not to try again", async () => {
    const all = await opened();
    const { admin, tester, credit, object } = all;
    const withdrawal = await ask(all);
    await refused(all);
    await later(withdrawal.id);
    const held = await books(withdrawal.id);
    const asked = credit.asked.length;
    credit.lookup("credentials");
    for (let press = 1; press < 3; press++) {
      const turned = await release(admin, withdrawal.id);
      expect(turned.status).toBe(409);
      expect(messageOf(turned)).toBe(
        "Credit 站不认平台应用的密钥了，这次没查成，🐟还锁着。先去网站设置换一个密钥。",
      );
      expect(credit.asked).toHaveLength(asked + press);
    }

    // A key this site cannot read itself: Credit was not asked, and said
    // nothing of it.
    const withKeys = (keys: string | undefined) =>
      runInDurableObject(object, (instance) => {
        (instance as unknown as { env: ApiBindings }).env = {
          ...bindings(),
          ENCRYPTION_KEYS: keys,
        };
      });
    await withKeys("{}");
    expect(messageOf(await release(admin, withdrawal.id))).toBe(
      "没有连上 Credit 站，这次没查成，🐟还锁着。可以再试一次。",
    );
    expect(credit.asked).toHaveLength(asked + 2);
    expect(await books(withdrawal.id)).toEqual(held);
    expect(await account(tester.id)).toEqual({ available: 4000, locked: 1000 });

    await withKeys(bindings().ENCRYPTION_KEYS);
    credit.lookup("ok");
    expect((await release(admin, withdrawal.id)).status).toBe(200);
    expect(await account(tester.id)).toEqual({ available: 5000, locked: 0 });
  });

  it("goes by a lookup of its own, not by one from a moment before", async () => {
    // The platform app's object reaches no Credit here: nothing is asked.
    const all = await openWithdrawals();
    const { admin, credit, platformId } = all;
    const withdrawal = await ask(all);
    await refused(all);
    await later(withdrawal.id);
    await cycle(platformId);
    const asked = credit.asked.length;
    const held = await books(withdrawal.id);
    const pressed = await release(admin, withdrawal.id);
    expect(pressed.status).toBe(409);
    expect(messageOf(pressed)).toBe(
      "没有连上 Credit 站，这次没查成，🐟还锁着。可以再试一次。",
    );
    expect(credit.asked).toHaveLength(asked);
    expect(await books(withdrawal.id)).toEqual(held);
  });

  it("falls whole when something moved since its lookup, and answers with the ended one when only the answer was lost", async () => {
    const all = await opened();
    const { admin, tester } = all;
    const withdrawal = await ask(all);
    await refused(all);
    await later(withdrawal.id);
    const held = await books(withdrawal.id);
    const batch = env.DB.batch.bind(env.DB);
    /** Around the batch that ends it, not those of the lookup before. */
    const around = (run: (go: () => Promise<unknown>) => Promise<unknown>) => {
      let written = false;
      const prepare = env.DB.prepare.bind(env.DB);
      const spies = [
        vi.spyOn(env.DB, "prepare").mockImplementation((sql: string) => {
          written ||= sql.startsWith("INSERT INTO balance_withdrawal_releases");
          return prepare(sql);
        }),
        vi.spyOn(env.DB, "batch").mockImplementation((statements) => {
          const ends = written;
          written = false;
          return (
            ends ? run(() => batch(statements)) : batch(statements)
          ) as never;
        }),
      ];
      return () => {
        for (const spy of spies) spy.mockRestore();
      };
    };
    // Another press's lookup of it, begun and then answered.
    const taskId = await taskIdOf(withdrawal.id);
    const begin = async () => {
      const id = crypto.randomUUID();
      await env.DB.prepare(
        "INSERT INTO payment_attempts (id,task_id,token,operation,purpose,outcome,credential_version,started_at) VALUES (?,?,'other','query','recovery','started',1,?)",
      )
        .bind(id, taskId, Date.now())
        .run();
      return () =>
        env.DB.prepare(
          "UPDATE payment_attempts SET outcome='unknown',reason='checking_not_found',http_status=404,finished_at=? WHERE id=?",
        )
          .bind(Date.now(), id)
          .run();
    };

    let fell = "";
    let answered: () => Promise<unknown> = async () => undefined;
    const hurried = hurry();
    const taken = around(async (go) => {
      answered = await begin();
      return go().catch((error) => {
        fell = String(error);
        throw error;
      });
    });
    const pressed = await release(admin, withdrawal.id);
    taken();
    hurried.mockRestore();
    expect(fell).toContain("withdrawal cannot be released");
    expect(pressed.status).toBe(409);
    expect(messageOf(pressed)).toBe("正在查这笔订单，等一下再试一次。");
    await answered();
    // The lookup of its own before it let the line go on.
    const still = { ...held, active: null };
    expect(await books(withdrawal.id)).toEqual(still);

    // In its way at that moment only, as another press's lookup is: it can
    // still be ended, and is not told that it cannot.
    fell = "";
    const between = around(async (go) => {
      const over = await begin();
      return go()
        .catch((error) => {
          fell = String(error);
          throw error;
        })
        .finally(over);
    });
    const beaten = await release(admin, withdrawal.id);
    between();
    expect(fell).toContain("withdrawal cannot be released");
    expect(beaten.status).toBe(409);
    expect(messageOf(beaten)).toBe("正在查这笔订单，等一下再试一次。");
    expect(await books(withdrawal.id)).toEqual(still);

    const lost = around(async (go) => {
      await go();
      throw new Error("D1_ERROR: Network connection lost.");
    });
    const again = await release(admin, withdrawal.id);
    lost();
    expect(again.status).toBe(200);
    expect(again.json).toMatchObject({ withdrawal: { status: "failed" } });
    expect((await books(withdrawal.id)).entries).toHaveLength(2);
    expect(await account(tester.id)).toEqual({ available: 5000, locked: 0 });
  });

  it.each([
    ["sent with no answer, not refused since", ["timeout"], false],
    ["held by the day's limit since", ["timeout", "quota"], false],
    ["answered 403", ["forbidden"], true],
    ["refused in unknown words once", ["words"], false],
  ] as const)("cannot end one %s", async (_name, answers, stuck) => {
    const all = await opened();
    const { admin, credit, platformId } = all;
    const withdrawal = await ask(all);
    for (const answer of answers) {
      credit.next(answer);
      await cycle(platformId);
      if (answer !== answers.at(-1)) await cycle(platformId);
    }
    if (answers.length > 1) await cycle(platformId);
    expect(await task(withdrawal.id)).toMatchObject({ unknown_outcome: 1 });
    await later(withdrawal.id, 2 * HOUR);
    expect(await detail(admin, withdrawal.id)).toMatchObject({
      stuck,
      endable: false,
      release: null,
    });
    const asked = credit.asked.length;
    const held = await books(withdrawal.id);
    const turned = await release(admin, withdrawal.id);
    expect(turned.status).toBe(409);
    expect(messageOf(turned)).toBe(NOT_NOW);
    expect(credit.asked).toHaveLength(asked);
    expect(await books(withdrawal.id)).toEqual(held);
  });

  it("cannot end one that is in the line, or done, or not there", async () => {
    const all = await opened();
    const { admin, platformId } = all;
    const withdrawal = await ask(all);
    expect(messageOf(await release(admin, withdrawal.id))).toBe(NOT_NOW);
    await cycle(platformId);
    await cycle(platformId);
    expect((await task(withdrawal.id))?.status).toBe("confirmed");
    expect(messageOf(await release(admin, withdrawal.id))).toBe(NOT_NOW);
    expect((await release(admin, crypto.randomUUID())).status).toBe(404);
  });

  it("asks for the reason and the tick, and is the 站长's alone", async () => {
    const all = await opened();
    const { admin, tester, credit } = all;
    const withdrawal = await ask(all);
    await refused(all);
    await later(withdrawal.id);
    const asked = credit.asked.length;
    for (const body of [
      { reason: "后台没有这笔订单" },
      { reason: "后台没有这笔订单", checked: false },
      { reason: "  ", checked: true },
      { reason: "长".repeat(201), checked: true },
      { checked: true },
    ])
      expect((await release(admin, withdrawal.id, body)).status).toBe(400);
    expect((await release(tester, withdrawal.id)).status).toBe(403);
    expect(credit.asked).toHaveLength(asked);
    expect((await books(withdrawal.id)).releases).toEqual([]);
  });

  it("refused in unknown words: three times is not enough, the fourth can be ended, and no reason is kept", async () => {
    const all = await opened();
    const { admin, tester, credit, platformId } = all;
    const withdrawal = await ask(all);
    await refusedInWords(all, withdrawal.id, 3);
    expect(credit.sent).toHaveLength(3);
    await later(withdrawal.id);
    expect(await detail(admin, withdrawal.id)).toMatchObject({
      stuck: false,
      endable: false,
    });
    const third = await release(admin, withdrawal.id);
    expect(third.status).toBe(409);
    expect(messageOf(third)).toBe(NOT_NOW);

    // The fourth try is its last (UNKNOWN_REFUSAL_RETRY_MS).
    const steps = async (count: number) => {
      for (let round = 0; round < count; round++)
        await cycle(platformId, await standsAside(withdrawal.id));
    };
    await later(withdrawal.id, 3 * HOUR);
    await steps(2);
    await later(withdrawal.id, 3 * HOUR);
    await steps(3);
    expect(credit.sent).toHaveLength(4);
    expect(await detail(admin, withdrawal.id)).toMatchObject({
      stuck: true,
      endable: true,
      release: { refusal: "http" },
    });

    const ended = await release(admin, withdrawal.id);
    expect(ended.status).toBe(200);
    expect(ended.json).toMatchObject({
      withdrawal: { status: "failed", failure: null },
      payment: { status: "failed", reason: "http" },
      released: { username: admin.username },
    });
    expect(await books(withdrawal.id)).toMatchObject({
      payment: { status: "failed", unknown_outcome: 0, attempt_count: 4 },
      withdrawal: { status: "failed", failure_reason: null },
      releases: [{ refusal: "http" }],
      active: null,
    });
    expect(await account(tester.id)).toEqual({ available: 5000, locked: 0 });
    await clean(admin);
    // Everyone who reads it copes with no reason.
    const listed = await call(
      "GET",
      "/admin/balance/withdrawals?state=failed",
      admin,
    );
    expect(
      (listed.json as { items: Detail[] }).items.find(
        (item) => item.withdrawal.id === withdrawal.id,
      ),
    ).toMatchObject({
      withdrawal: { status: "failed", failure: null, wait: null },
      stuck: false,
      endable: false,
    });
    const own = await call(
      "GET",
      `/me/balance/withdrawals/${withdrawal.id}`,
      tester,
    );
    expect((own.json as WithdrawalJson).withdrawal).toMatchObject({
      status: "failed",
      failure: null,
      wait: null,
    });
    const paid = await call(
      "GET",
      `/admin/payments/${await taskIdOf(withdrawal.id)}`,
      admin,
    );
    expect(paid.status).toBe(200);
  });

  it("works while real payments are paused", async () => {
    const all = await opened();
    const { admin, tester, credit } = all;
    const withdrawal = await ask(all);
    await refused(all);
    await later(withdrawal.id);
    const sent = credit.sent.length;
    const paused = await call("POST", "/admin/real-payments/pause", admin, {
      reason: "核对账目",
    });
    expect(paused.status).toBe(200);
    expect((await release(admin, withdrawal.id)).status).toBe(200);
    expect(await account(tester.id)).toEqual({ available: 5000, locked: 0 });
    expect(credit.sent).toHaveLength(sent);
  });

  /** 转账 and 验证 on, beside what openWithdrawals set. */
  const alsoOpen = async (admin: Actor) => {
    const { settings } = (await call("GET", "/admin/balance/settings", admin))
      .json as { settings: Record<string, unknown> };
    const patched = await call("PATCH", "/admin/balance/settings", admin, {
      expectedVersion: settings.version,
      topupEnabled: settings.topupEnabled,
      withdrawEnabled: settings.withdrawEnabled,
      topupFeePercent: settings.topupFeePercent,
      withdrawFeePercent: settings.withdrawFeePercent,
      withdrawMaxMinor: settings.withdrawMaxMinor,
      transferEnabled: true,
      creditVerifyEnabled: true,
    });
    expect(patched.status).toBe(200);
  };

  it.each([
    ["known", "recipient"],
    ["unknown", null],
  ] as const)(
    "a 转账 to Credit refused in %s words goes back to who sent it, as not sent",
    async (_name, failure) => {
      const all = await opened();
      const { admin, tester } = all;
      await alsoOpen(admin);
      await env.DB.prepare(
        "INSERT INTO balance_members (user_id,created_at) VALUES (?,?)",
      )
        .bind(tester.id, Date.now())
        .run();
      const friend = await actor("friend");
      const made = await call("POST", "/me/balance/transfers", tester, {
        requestId: crypto.randomUUID(),
        toUserId: friend.externalId,
        toUsername: friend.username,
        destination: "credit",
        amount: "10.00",
      });
      expect(made.status).toBe(200);
      const { transfer } = made.json as {
        transfer: { id: string; withdrawal: { id: string } };
      };
      const id = transfer.withdrawal.id;
      if (failure) await refused(all);
      else await refusedInWords(all, id, 4);
      await later(id);
      expect((await release(admin, id)).status).toBe(200);
      expect(await account(tester.id)).toEqual({ available: 5000, locked: 0 });
      expect(await account(friend.id)).toBeNull();
      const read = await call(
        "GET",
        `/me/balance/transfers/${transfer.id}`,
        tester,
      );
      expect(read.json).toMatchObject({
        transfer: {
          status: "not_sent",
          withdrawal: { status: "failed", failure },
        },
      });
      const listed = await call("GET", "/admin/balance/transfers", admin);
      expect(
        (listed.json as { items: { id: string }[] }).items.find(
          (item) => item.id === transfer.id,
        ),
      ).toMatchObject({ status: "not_sent" });
      await clean(admin);
    },
  );

  it.each([
    ["known", "no_account"],
    ["unknown", "unavailable"],
  ] as const)(
    "the 站长's 0.01 refused in %s words goes back to them, and the 验证 reads %s",
    async (_name, result) => {
      const all = await opened();
      const { admin, tester } = all;
      await alsoOpen(admin);
      const own = await call("POST", "/me/balance/owner-adjustments", admin, {
        requestId: crypto.randomUUID(),
        direction: "add",
        amount: "1.00",
      });
      expect(own.status).toBe(200);
      const started = await call("POST", "/me/credit-verification", tester, {
        requestId: crypto.randomUUID(),
      });
      expect(started.status).toBe(200);
      const id =
        (await env.DB.prepare(
          "SELECT withdrawal_id FROM credit_verifications WHERE user_id=?",
        )
          .bind(tester.id)
          .first<string>("withdrawal_id")) ?? "";
      if (result === "no_account") await refused(all);
      else await refusedInWords(all, id, 4);
      await later(id);
      expect(await account(admin.id)).toEqual({ available: 99, locked: 1 });
      expect((await release(admin, id)).status).toBe(200);
      expect(await account(admin.id)).toEqual({ available: 100, locked: 0 });
      const view = await call("GET", "/me/credit-verification", tester);
      expect(view.json).toMatchObject({
        verification: { latest: { result, wait: null } },
      });
      await clean(admin);
    },
  );
});

describe("让到一边", () => {
  /** One step of the line at its own times, nothing made due by hand. */
  const step = (platformId: string) => runMerchantCycle(bindings(), platformId);
  const statusOf = (id: string) =>
    env.DB.prepare("SELECT status FROM balance_withdrawals WHERE id=?")
      .bind(id)
      .first<string>("status");

  /** Runs this after the lookup of 结束这笔转出, right before it ends it. */
  const asItEnds = (run: () => Promise<unknown>) => {
    const batch = env.DB.batch.bind(env.DB);
    const prepare = env.DB.prepare.bind(env.DB);
    let ends = false;
    const reads = vi
      .spyOn(env.DB, "prepare")
      .mockImplementation((sql: string) => {
        ends ||= sql.startsWith("INSERT INTO balance_withdrawal_releases");
        return prepare(sql);
      });
    const writes = vi.spyOn(env.DB, "batch").mockImplementation((async (
      statements: D1PreparedStatement[],
    ) => {
      if (ends) {
        ends = false;
        await run();
      }
      return batch(statements);
    }) as never);
    return () => {
      reads.mockRestore();
      writes.mockRestore();
    };
  };

  // 2026-12-31 13:05: one 转出 stood for five hours before fifteen others.
  it("lets the ones behind go on past one with no answer that Credit then refused", async () => {
    const all = await openWithdrawals();
    const { credit, platformId } = all;
    const first = await ask(all);
    const behind = [await ask(all, "5.00"), await ask(all, "6.00")];
    credit.next("timeout");
    await cycle(platformId);
    await cycle(platformId);
    credit.next("recipient");
    await cycle(platformId);
    expect(credit.sent.map((body) => body.out_trade_no)).toEqual([
      first.businessNo,
      first.businessNo,
    ]);
    expect(await task(first.id)).toMatchObject({
      status: "reconciling",
      send_block_reason: "recipient",
      unknown_outcome: 1,
    });

    // Looked up once more, and Credit has no such order.
    credit.next("ok");
    await cycle(platformId);
    expect(credit.sent).toHaveLength(2);
    await step(platformId);
    expect(credit.sent.at(2)).toMatchObject({
      out_trade_no: behind[0]?.businessNo,
    });
    for (let round = 0; round < 8; round++) await cycle(platformId);
    for (const { id } of behind) expect(await statusOf(id)).toBe("sent");
    // It is itself neither sent again nor over.
    expect(credit.sent).toHaveLength(4);
    expect(await statusOf(first.id)).toBe("sending");
  });

  it("is 已发放 when its order turns up after all, its 🐟 taken once", async () => {
    const all = await openWithdrawals();
    const { admin, tester, credit, platformId } = all;
    const first = await ask(all);
    await refused(all);
    await cycle(platformId);
    expect((await detail(admin, first.id)).aside).toBe(true);
    credit.next("ok");
    credit.orders.set(first.businessNo, {
      outTradeNo: first.businessNo,
      money: "10.00",
      tradeNo: "credit_late",
    });
    await cycle(platformId, true);
    expect(await statusOf(first.id)).toBe("sent");
    expect(credit.sent).toHaveLength(2);
    expect(await account(tester.id)).toEqual({ available: 4000, locked: 0 });
    expect(await books(first.id)).toMatchObject({
      lock: { status: "spent", remaining_minor: 0 },
      active: null,
    });
    await clean(admin);
  });

  it("can be ended while the next one is on its way: that one is paid, this one's 🐟 go back once", async () => {
    const all = await opened();
    const { admin, tester, credit, platformId } = all;
    const first = await ask(all);
    const behind = await ask(all, "5.00");
    await refused(all);
    await cycle(platformId);
    credit.next("ok");
    await later(first.id);
    await env.DB.prepare(
      "UPDATE payment_tasks SET next_query_at=?1,next_run_at=?1 WHERE withdrawal_id=?2",
    )
      .bind(Date.now() + HOUR, first.id)
      .run();
    // The one behind: sent, and its own lookup is out when 结束 is pressed.
    let answer = () => {};
    credit.hold(
      new Promise((resolve) => {
        answer = resolve;
      }),
    );
    expect((await step(platformId)).processed).toBe(true);
    await env.DB.prepare(
      "UPDATE payment_tasks SET next_query_at=0,next_run_at=0 WHERE withdrawal_id=?",
    )
      .bind(behind.id)
      .run();
    const asked = credit.asked.length;
    const going = step(platformId);
    await vi.waitFor(() => expect(credit.asked).toHaveLength(asked + 1));
    expect(credit.asked.at(-1)).toBe(behind.businessNo);
    const presses = [release(admin, first.id), release(admin, first.id)];
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(await statusOf(first.id)).toBe("sending");
    answer();
    await going;
    for (const pressed of await Promise.all(presses)) {
      expect(pressed.status).toBe(200);
      expect(pressed.json).toMatchObject({ withdrawal: { status: "failed" } });
    }
    expect(await statusOf(behind.id)).toBe("sent");
    const after = await books(first.id);
    expect(after).toMatchObject({
      payment: { status: "failed", attempt_count: 2 },
      lock: { status: "released", remaining_minor: 0 },
      releases: [{ refusal: "recipient" }],
      active: null,
    });
    expect(after.entries).toHaveLength(2);
    expect(await standsAside(first.id)).toBe(false);
    expect(await account(tester.id)).toEqual({ available: 4500, locked: 0 });
    await clean(admin);
    for (let round = 0; round < 4; round++) await cycle(platformId);
    expect(credit.sent).toHaveLength(3);
    expect(await books(first.id)).toEqual(after);
  });

  it("is ended beside another payment's lease, which it leaves as it was", async () => {
    const all = await opened();
    const { admin, tester, platformId } = all;
    const first = await ask(all);
    const behind = await ask(all, "5.00");
    await refused(all);
    await cycle(platformId);
    await later(first.id);
    // The one behind took its turn between the lookup and the end.
    const until = Date.now() + 30_000;
    const behindId = await taskIdOf(behind.id);
    const over = asItEnds(() =>
      env.DB.prepare(
        "UPDATE merchants SET lease_token='behind',lease_until=?,active_task_id=? WHERE id=?",
      )
        .bind(until, behindId, platformId)
        .run(),
    );
    const pressed = await release(admin, first.id);
    over();
    expect(pressed.status).toBe(200);
    expect(await account(tester.id)).toEqual({ available: 4500, locked: 500 });
    expect(
      await env.DB.prepare(
        "SELECT lease_token,lease_until,active_task_id FROM merchants WHERE id=?",
      )
        .bind(platformId)
        .first(),
    ).toEqual({
      lease_token: "behind",
      lease_until: until,
      active_task_id: await taskIdOf(behind.id),
    });
  });

  it("goes on after another payment's step, for twelve seconds at most, and says whose turn it was", async () => {
    const all = await opened();
    const { admin, tester, credit, platformId } = all;
    const first = await ask(all);
    await refused(all);
    await later(first.id);
    const held = await books(first.id);
    const get = env.MERCHANT_DO.get.bind(env.MERCHANT_DO);
    type Stub = ReturnType<typeof get>;
    const clock = Date.now.bind(Date);
    let skew = 0;
    const time = vi.spyOn(Date, "now").mockImplementation(() => clock() + skew);
    // Each wake is a step of another payment's, and takes seven seconds.
    const another = () =>
      ({
        fetch: async () => {
          skew += 7_000;
          return Response.json({ processed: true, nextRunAt: null });
        },
      }) as unknown as Stub;
    const spy = vi.spyOn(env.MERCHANT_DO, "get").mockImplementation(another);
    const asked = credit.asked.length;
    const busy = await release(admin, first.id);
    expect(busy.status).toBe(409);
    expect(messageOf(busy)).toBe(
      "正在发别的转出，还没轮到查这一笔。等一下再试一次。",
    );
    expect(spy).toHaveBeenCalledTimes(2);
    expect(credit.asked).toHaveLength(asked);
    expect(await books(first.id)).toEqual(held);
    expect(await account(tester.id)).toEqual({ available: 4000, locked: 1000 });

    // One such step, and the next is its own.
    spy.mockReset();
    spy.mockImplementation((id) => get(id)).mockImplementationOnce(another);
    const done = await release(admin, first.id);
    expect(done.status).toBe(200);
    expect(credit.asked.length).toBeGreaterThan(asked);
    expect(await account(tester.id)).toEqual({ available: 5000, locked: 0 });
    spy.mockRestore();
    time.mockRestore();
    expect(platformId).toBeTruthy();
  });

  it("asks again when another payment's turn is over by the time it looks, and says so when Credit does not answer", async () => {
    const all = await opened();
    const { admin, credit, platformId } = all;
    const first = await ask(all);
    await ask(all, "5.00");
    await refused(all);
    await cycle(platformId);
    await later(first.id);
    const get = env.MERCHANT_DO.get.bind(env.MERCHANT_DO);
    type Stub = ReturnType<typeof get>;
    // Its own lookup has no answer, and the next payment has the turn at once.
    credit.lookup("timeout");
    const spy = vi.spyOn(env.MERCHANT_DO, "get");
    spy.mockImplementationOnce(
      (id) =>
        ({
          fetch: async (url: string, init: RequestInit) => {
            const response = await get(id).fetch(url, init);
            await env.DB.prepare(
              "UPDATE merchants SET lease_token='behind',lease_until=? WHERE id=?",
            )
              .bind(Date.now() + 30_000, platformId)
              .run();
            return response;
          },
        }) as unknown as Stub,
    );
    const lost = await release(admin, first.id);
    expect(lost.status).toBe(409);
    expect(messageOf(lost)).toBe(
      "没有连上 Credit 站，这次没查成，🐟还锁着。可以再试一次。",
    );
    await env.DB.prepare(
      "UPDATE merchants SET lease_token=NULL,lease_until=NULL WHERE id=?",
    )
      .bind(platformId)
      .run();
    // Turned away by a turn that ended just then: one more try is its own.
    credit.lookup("ok");
    spy.mockImplementationOnce(
      () =>
        ({
          fetch: async () =>
            Response.json({ processed: false, nextRunAt: null }),
        }) as unknown as Stub,
    );
    expect((await release(admin, first.id)).status).toBe(200);
    spy.mockRestore();
  });

  it("holds the line from the fourth on, and goes on once that one is ended, or one before it", async () => {
    const all = await opened();
    const { admin, tester, credit, platformId } = all;
    const held = [];
    for (let index = 0; index < 5; index++)
      held.push(await ask(all, `${index + 2}.00`));
    const last = await ask(all, "9.00");
    credit.next("forbidden");
    for (let round = 0; round < 16; round++) await cycle(platformId);
    expect(credit.sent).toHaveLength(4);
    for (const [index, { id }] of held.slice(0, 4).entries())
      expect(await detail(admin, id)).toMatchObject({
        stuck: true,
        endable: false,
        aside: index < 3,
        asideFull: index === 3,
      });
    const active = async () =>
      env.DB.prepare("SELECT active_task_id FROM merchants WHERE id=?")
        .bind(platformId)
        .first<string>("active_task_id");
    const [first, , , fourth, fifth] = held;
    expect(await active()).toBe(await taskIdOf(fourth?.id ?? ""));
    // With no answer since, it waits for that, room or not.
    const newest = async (reason: string) =>
      env.DB.prepare(
        `UPDATE payment_attempts SET reason=?1 WHERE id=(SELECT id FROM payment_attempts
          WHERE task_id=?2 ORDER BY started_at DESC,id DESC LIMIT 1)`,
      )
        .bind(reason, await taskIdOf(fourth?.id ?? ""))
        .run();
    const full = async () => (await detail(admin, fourth?.id ?? "")).asideFull;
    await newest("timeout");
    expect(await full()).toBe(false);
    await newest("checking_not_found");
    expect(await full()).toBe(true);

    // As 站长 can end them: refused in unknown words, four times each.
    const refuseFourTimes = async (id: string) => {
      const taskId = await taskIdOf(id);
      await env.DB.prepare(
        "UPDATE payment_attempts SET http_status=400 WHERE task_id=? AND operation='send'",
      )
        .bind(taskId)
        .run();
      for (let index = 0; index < 3; index++)
        await env.DB.prepare(
          "INSERT INTO payment_attempts (id,task_id,token,operation,purpose,outcome,reason,http_status,credential_version,started_at,finished_at) VALUES (?,?,?,'send','recovery','unknown','http',400,1,1,1)",
        )
          .bind(crypto.randomUUID(), taskId, crypto.randomUUID())
          .run();
      await later(id, 24 * HOUR);
    };
    // One standing aside, beside the fourth: the line is still the fourth's
    // until its own next lookup, which now has room.
    await refuseFourTimes(first?.id ?? "");
    expect((await release(admin, first?.id ?? "")).status).toBe(200);
    expect(await active()).toBe(await taskIdOf(fourth?.id ?? ""));
    expect(await full()).toBe(false);
    for (let round = 0; round < 4; round++) await cycle(platformId);
    expect((await detail(admin, fourth?.id ?? "")).aside).toBe(true);
    // The fifth holds it now: ended itself, the last one goes.
    expect(await active()).toBe(await taskIdOf(fifth?.id ?? ""));
    credit.next("ok");
    await refuseFourTimes(fifth?.id ?? "");
    // Also while one standing aside is looked up beside it at that moment.
    const over = asItEnds(() =>
      env.DB.prepare(
        "UPDATE merchants SET lease_token='beside',lease_until=? WHERE id=?",
      )
        .bind(Date.now() + 30_000, platformId)
        .run(),
    );
    expect((await release(admin, fifth?.id ?? "")).status).toBe(200);
    over();
    expect(await active()).toBeNull();
    expect(
      (
        await env.DB.prepare(
          "UPDATE merchants SET lease_token=NULL,lease_until=NULL WHERE id=? AND lease_token='beside'",
        )
          .bind(platformId)
          .run()
      ).meta.changes,
    ).toBe(1);
    for (let round = 0; round < 8; round++) await cycle(platformId);
    expect(await statusOf(last.id)).toBe("sent");
    expect(credit.sent).toHaveLength(6);
    // 3 + 4 + 5 still locked, 9 gone, 2 and 6 back.
    expect(await account(tester.id)).toEqual({ available: 2900, locked: 1200 });
    await clean(admin);
  });

  // Whatever Credit answers, and whenever 结束 is pressed.
  it.each([1, 2, 3])(
    "takes the 🐟 of each once when it was paid, and gives them back once when it was not (%i)",
    async (seed) => {
      let state = seed * 1_103_515_245;
      const random = () => {
        // mulberry32
        state = (state + 0x6d2b79f5) | 0;
        let t = Math.imul(state ^ (state >>> 15), 1 | state);
        t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
        return ((t ^ (t >>> 14)) >>> 0) / 4_294_967_296;
      };
      const pick = <T>(from: readonly T[]) =>
        from[Math.floor(random() * from.length)] as T;
      const all = await opened();
      const { admin, tester, credit, platformId } = all;
      const asked: WithdrawalJson["withdrawal"][] = [];
      for (let index = 0; index < 12; index++)
        asked.push(await ask(all, `${(index % 4) + 1}.00`));
      const hurried = hurry();
      /** What it is at was sent before. */
      const waitsForAnswer = async (id: string) =>
        (await env.DB.prepare("SELECT active_task_id FROM merchants WHERE id=?")
          .bind(id)
          .first("active_task_id")) !== null;
      let ended = 0;
      const checked = async () => {
        let locked = 0;
        let gone = 0;
        for (const withdrawal of asked) {
          const own = await books(withdrawal.id);
          const paid = credit.orders.has(withdrawal.businessNo);
          const minor = withdrawal.debitMinor;
          const status = (own.withdrawal as { status: string }).status;
          if (status === "sent") {
            expect(paid).toBe(true);
            gone += minor;
          } else if (status === "sending") locked += minor;
          else
            expect({ status, paid }).toEqual({ status: "failed", paid: false });
          expect(own.entries).toHaveLength(status === "sending" ? 1 : 2);
        }
        expect(await account(tester.id)).toEqual({
          available: 5000 - locked - gone,
          locked,
        });
      };
      for (let round = 0; round < 150; round++) {
        const open = [];
        for (const { id } of asked)
          if ((await statusOf(id)) === "sending") open.push(id);
        if (!open.length) break;
        // Not one refused at its first send, which is 未发出 at once: that
        // leaves nothing unknown.
        credit.next(
          pick(["ok", "lost", "timeout", "timeout", "words", "forbidden"]),
        );
        if (await waitsForAnswer(platformId))
          credit.next(pick(["recipient", "recipient", "timeout", "ok"]));
        credit.lookup(pick(["ok", "ok", "ok", "timeout"]));
        await cycle(platformId, random() < 0.3);
        const id = pick(open);
        await later(id, 3 * HOUR);
        if (random() < 0.4) {
          const pressed = await Promise.all([
            release(admin, id),
            ...(random() < 0.5 ? [cycle(platformId, random() < 0.5)] : []),
          ]);
          if (pressed[0].status === 200) ended++;
          else expect(pressed[0].status).toBe(409);
        }
        if (round % 10 === 0) await checked();
      }
      await checked();
      hurried.mockRestore();
      expect(ended).toBeGreaterThan(0);
      await clean(admin);
    },
    60_000,
  );
});

describe("migration 0089", () => {
  const { TEST_MIGRATIONS } = env as typeof env & {
    TEST_MIGRATIONS: D1Migration[];
  };
  const written = (migration: string, trigger: string) =>
    TEST_MIGRATIONS.find(({ name }) => name.startsWith(migration))
      ?.queries.map((sql) => sql.slice(sql.indexOf("CREATE TRIGGER")))
      .find((sql) => sql.startsWith(`CREATE TRIGGER ${trigger} `)) ?? "";

  it("asks for the hour the page says", () => {
    const [, wait] =
      /a\.operation='send'\)<=NEW\.created_at-(\d+)/.exec(
        written("0104", "balance_withdrawal_releases_insert_valid"),
      ) ?? [];
    expect(Number(wait)).toBe(WITHDRAWAL_RELEASE_WAIT_MS);
  });

  it("ends one by the same rules since 0104, but for a lease that may be another payment's", () => {
    const name = "balance_withdrawal_releases_insert_valid";
    const [before, after] = [written("0089", name), written("0104", name)];
    expect(before).toContain("AND m.lease_token IS NULL");
    expect(after).toBe(
      before
        .replace("    AND m.lease_token IS NULL\n", "")
        .replace("  JOIN merchants m ON m.id=p.merchant_id\n", ""),
    );
  });

  it("guards real payments as 0081 did, but for a 转出 the 站长 ended", () => {
    const name = "payment_tasks_real_evidence_sticky";
    const [before, after] = [written("0081", name), written("0089", name)];
    expect(before).not.toBe("");
    const unknown =
      /\n {3}AND NOT \(NEW\.source='withdrawal' AND NEW\.status='failed'[^;]*?r\.refusal IS NEW\.send_block_reason\)\)\)/;
    const words =
      /\n {5}OR \(NEW\.source='withdrawal' AND NEW\.send_block_reason IS 'http'\n.*r\.refusal='http'\)\)/;
    expect(after).toMatch(unknown);
    expect(after).toMatch(words);
    expect(after.replace(unknown, ")").replace(words, "").trim()).toBe(
      before.trim(),
    );
  });

  it("still refuses to end one unanswered with no release written down", async () => {
    const { tester, credit, platformId, settingsVersion } =
      await openWithdrawals();
    credit.next("timeout");
    const asked = await call("POST", "/me/balance/withdrawals", tester, {
      requestId: crypto.randomUUID(),
      settingsVersion,
      by: "debit",
      amount: "10.00",
    });
    const { withdrawal } = asked.json as WithdrawalJson;
    await cycle(platformId);
    credit.next("recipient");
    await cycle(platformId);
    await cycle(platformId);
    const own = await task(withdrawal.id);
    expect(own).toMatchObject({
      unknown_outcome: 1,
      send_block_reason: "recipient",
    });
    await expect(
      env.DB.prepare(
        "UPDATE payment_tasks SET status='failed',unknown_outcome=0 WHERE id=?",
      )
        .bind(own?.id)
        .run(),
    ).rejects.toThrow(/cannot be cleared/);
    // Nor a release made up beside a payment that does not call for one.
    await expect(
      env.DB.prepare(
        `INSERT INTO balance_withdrawal_releases (withdrawal_id,task_id,lookup_attempt_id,refusal,actor_user_id,reason,created_at)
        SELECT withdrawal_id,id,(SELECT id FROM payment_attempts a WHERE a.task_id=payment_tasks.id ORDER BY started_at DESC LIMIT 1),
          'recipient',?,'测试用',? FROM payment_tasks WHERE id=?`,
      )
        .bind(tester.id, Date.now(), own?.id)
        .run(),
    ).rejects.toThrow(/withdrawal cannot be released/);
  });
});
