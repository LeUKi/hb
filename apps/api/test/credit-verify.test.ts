// 验证 LINUX DO Credit 账户 (docs/ldc-verify-design.md): 0.01 LDC from the
// 站长's 🐟额 to someone's own Credit account, through the payment queue as
// a 转出 goes, against a fake Credit; who may, how often, and what each
// ending reads as.
import {
  createExecutionContext,
  env,
  waitOnExecutionContext,
} from "cloudflare:test";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { app } from "../src/app";
import { createDb } from "../src/db/client";
import { sessions, users } from "../src/db/schema";
import type { ApiBindings } from "../src/env";
import { runMerchantCycle } from "../src/payments/scheduler";
import { startOfBeijingDay } from "../src/runtime/day";
import { sha256Hex } from "../src/security/crypto";

const origin = "https://hb.example.com";
// The Client ID registry is permanent: each test's platform app has its own.
let CLIENT_ID = "hb_verify_platform_0";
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

type Distribute = "ok" | "recipient" | "quota" | "timeout";

/** Credit's distribute and order query, the platform app's key checked. */
function fakeCredit() {
  type Order = { outTradeNo: string; money: string; tradeNo: string };
  const orders = new Map<string, Order>();
  const sent: Record<string, unknown>[] = [];
  let next: Distribute = "ok";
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
      if (next === "recipient")
        return json({ error_msg: "收款人不存在", data: null }, 400);
      if (next === "quota")
        return json({ error_msg: "已超过每日限额", data: null }, 400);
      const order = {
        outTradeNo: String(body.out_trade_no),
        money: String(body.amount),
        tradeNo: `credit_${orders.size + 1}`,
      };
      orders.set(order.outTradeNo, order);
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
    next(kind: Distribute) {
      next = kind;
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

async function account(userId: string) {
  return env.DB.prepare(
    "SELECT available_minor AS available,locked_minor AS locked FROM balance_accounts WHERE user_id=?",
  )
    .bind(userId)
    .first<{ available: number; locked: number }>();
}

/** The platform app's payment cycle, its next step due now. */
async function cycle(platformId: string) {
  await env.DB.prepare(
    `UPDATE payment_tasks SET next_run_at=0,next_query_at=CASE WHEN next_query_at IS NULL THEN NULL ELSE 0 END,
      next_send_at=CASE WHEN next_send_at IS NULL THEN NULL ELSE 0 END
    WHERE merchant_id=? AND status IN ('pending','sending','reconciling','waiting')`,
  )
    .bind(platformId)
    .run();
  return runMerchantCycle(bindings(), platformId);
}

beforeEach(async () => {
  CLIENT_ID = `hb_verify_platform_${crypto.randomUUID().slice(0, 8)}`;
  vi.spyOn(console, "info").mockImplementation(() => {});
  vi.spyOn(console, "warn").mockImplementation(() => {});
  await env.DB.prepare(
    "UPDATE platform_controls SET version=version+1,allow_real_send=1,updated_at=? WHERE id='global'",
  )
    .bind(Date.now())
    .run();
});

afterEach(async () => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  admins = [];
  await env.DB.prepare(
    "UPDATE merchants SET usage_status='legacy' WHERE kind='platform'",
  ).run();
});

type View = {
  block: string | null;
  retryAt: number | null;
  verifiedAt: number | null;
  latest: {
    id: string;
    result: string;
    wait: string | null;
    createdAt: number;
    endedAt: number | null;
  } | null;
};

/** 转出 open, 验证 on, the 站长 (who set up the platform app) with 🐟. */
async function openVerify(
  options: { enabled?: boolean; ownerAmount?: string } = {},
) {
  const { admin, tester, credit, platformId } = await openWithdrawals();
  const read = await call("GET", "/admin/balance/settings", admin);
  const settings = (read.json as { settings: Record<string, unknown> })
    .settings;
  const patched = await call("PATCH", "/admin/balance/settings", admin, {
    expectedVersion: settings.version,
    topupEnabled: settings.topupEnabled,
    withdrawEnabled: settings.withdrawEnabled,
    topupFeePercent: settings.topupFeePercent,
    withdrawFeePercent: settings.withdrawFeePercent,
    withdrawMaxMinor: settings.withdrawMaxMinor,
    creditVerifyEnabled: options.enabled ?? true,
  });
  expect(patched.status).toBe(200);
  if (options.ownerAmount !== "0") {
    const own = await call("POST", "/me/balance/owner-adjustments", admin, {
      requestId: crypto.randomUUID(),
      direction: "add",
      amount: options.ownerAmount ?? "1.00",
    });
    expect(own.status).toBe(200);
  }
  // As saved: left on by the test before, saving it again moves no version.
  const { version: settingsVersion } = (
    patched.json as { settings: { version: number } }
  ).settings;
  return { admin, tester, credit, platformId, settingsVersion };
}

const view = async (who: Actor) =>
  (
    (await call("GET", "/me/credit-verification", who)).json as {
      verification: View;
    }
  ).verification;

const start = (who: Actor, requestId: string = crypto.randomUUID()) =>
  call("POST", "/me/credit-verification", who, { requestId });

async function withdrawalOf(verificationId: string) {
  return env.DB.prepare(
    `SELECT w.id,w.user_id,w.recipient_id,w.recipient_username,w.debit_minor,w.credit_minor,w.status
     FROM credit_verifications v JOIN balance_withdrawals w ON w.id=v.withdrawal_id WHERE v.id=?`,
  )
    .bind(verificationId)
    .first<{
      id: string;
      user_id: string;
      recipient_id: string;
      recipient_username: string;
      debit_minor: number;
      credit_minor: number;
      status: string;
    }>();
}

/** Moves this person's tries back in time, as if made `minutes` ago. */
async function age(userId: string, minutes: number) {
  await env.DB.prepare(
    "UPDATE credit_verifications SET created_at=created_at-? WHERE user_id=?",
  )
    .bind(minutes * 60_000, userId)
    .run();
}

describe("验证 LINUX DO Credit 账户", () => {
  it("is shut until switched on, and never for the 站长", async () => {
    const { admin, tester } = await openVerify({ enabled: false });
    expect(await view(tester)).toMatchObject({ block: "off", latest: null });
    expect((await start(tester)).status).toBe(409);
    expect((await view(admin)).block).toBe("owner");
  });

  it("sends 0.01 from the 站长's 🐟额 to the person's own account, with its own remark; passed, never again", async () => {
    const { admin, tester, credit, platformId } = await openVerify();
    expect(await view(tester)).toMatchObject({ block: null, latest: null });
    const requestId = crypto.randomUUID();
    const started = await start(tester, requestId);
    expect(started.status).toBe(200);
    const first = (started.json as { verification: View }).verification;
    expect(first).toMatchObject({
      block: "sending",
      latest: { result: "sending", wait: "queued" },
    });
    // The same request again is the same try.
    const again = await start(tester, requestId);
    expect((again.json as { verification: View }).verification.latest?.id).toBe(
      first.latest?.id,
    );
    const withdrawal = await withdrawalOf(first.latest?.id ?? "");
    expect(withdrawal).toMatchObject({
      user_id: admin.id,
      recipient_id: tester.externalId,
      recipient_username: tester.username,
      debit_minor: 1,
      credit_minor: 1,
      status: "sending",
    });
    expect(await account(admin.id)).toEqual({ available: 99, locked: 1 });

    await cycle(platformId);
    expect(credit.sent).toEqual([
      expect.objectContaining({
        amount: "0.01",
        username: tester.username,
        remark: "hb.lafi.sh 账户验证",
      }),
    ]);
    await cycle(platformId);
    const passed = await view(tester);
    expect(passed).toMatchObject({
      block: "verified",
      latest: { result: "passed" },
    });
    expect(passed.verifiedAt).toEqual(expect.any(Number));
    expect(await account(admin.id)).toEqual({ available: 99, locked: 0 });
    expect((await start(tester)).status).toBe(409);

    // The 站长's records say what it was, not a 转出 to their own account.
    const records = await call("GET", "/me/balance?filter=withdrawal", admin);
    expect(
      (
        records.json as {
          items: { type: string; withdrawal?: { verification?: boolean } }[];
        }
      ).items,
    ).toEqual([
      expect.objectContaining({
        type: "withdrawal",
        withdrawal: expect.objectContaining({ verification: true }),
      }),
    ]);
    // 网站管理's numbers.
    const stats = await call("GET", "/admin/credit-verification", admin);
    expect((stats.json as { stats: unknown }).stats).toMatchObject({
      enabled: true,
      passed: 1,
      passedToday: 1,
      noAccount: 0,
      sending: 0,
      spentMinor: 1,
      ownerAvailableMinor: 99,
    });
    expect(
      (await call("GET", "/admin/credit-verification", tester)).status,
    ).toBe(403);
  });

  it("says when Credit finds no account, gives the 0.01 back, and lets one try again 10 minutes on, 3 a day", async () => {
    // Noon in Beijing: the tries below are aged by up to 33 minutes, which
    // just after midnight would put them on the day before.
    vi.useFakeTimers({
      now: startOfBeijingDay() + 12 * 3_600_000,
      toFake: ["Date"],
    });
    const { admin, tester, credit, platformId } = await openVerify();
    credit.next("recipient");
    const first = await start(tester);
    expect(first.status).toBe(200);
    await cycle(platformId);
    const refused = await view(tester);
    expect(refused).toMatchObject({
      block: "wait",
      latest: { result: "no_account" },
    });
    expect(refused.retryAt).toBe(
      (refused.latest?.createdAt ?? 0) + 10 * 60_000,
    );
    expect(await account(admin.id)).toEqual({ available: 100, locked: 0 });
    expect((await start(tester)).status).toBe(429);

    // Ten minutes on, again; a third; then the day is used up.
    for (const _ of [2, 3]) {
      await age(tester.id, 11);
      expect((await start(tester)).status).toBe(200);
      await cycle(platformId);
    }
    await age(tester.id, 11);
    const done = await view(tester);
    expect(done.block).toBe("daily");
    expect(done.retryAt).toBeGreaterThan(Date.now());
    expect((await start(tester)).status).toBe(429);
  });

  it("starts one try when two are asked at once", async () => {
    const { admin, tester } = await openVerify();
    const both = await Promise.all([start(tester), start(tester)]);
    expect(both.map((each) => each.status).sort()).toEqual([200, 409]);
    const count = await env.DB.prepare(
      "SELECT COUNT(*) AS n FROM credit_verifications WHERE user_id=?",
    )
      .bind(tester.id)
      .first<{ n: number }>();
    expect(count?.n).toBe(1);
    expect(await account(admin.id)).toEqual({ available: 99, locked: 1 });
  });

  it("is not for someone paid here before", async () => {
    const { tester, platformId, settingsVersion } = await openVerify();
    const out = await call("POST", "/me/balance/withdrawals", tester, {
      requestId: crypto.randomUUID(),
      settingsVersion,
      by: "debit",
      amount: "10.00",
    });
    expect(out.status).toBe(200);
    await cycle(platformId);
    await cycle(platformId);
    expect((await view(tester)).block).toBe("paid");
    expect((await start(tester)).status).toBe(409);
  });

  it("cannot start without 🐟 in the 站长's 🐟额, and counts no try then", async () => {
    const { tester } = await openVerify({ ownerAmount: "0" });
    const refused = await start(tester);
    expect(refused.status).toBe(503);
    expect(refused.json).toMatchObject({
      error: { code: "CREDIT_VERIFY_UNAVAILABLE" },
    });
    expect(await view(tester)).toMatchObject({ block: null, latest: null });
  });
});
