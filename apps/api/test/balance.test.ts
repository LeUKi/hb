// 🐟额, step one: settings, the platform app, 转入 against a fake
// Credit, 调整, and what the database itself refuses.
import {
  createExecutionContext,
  env,
  waitOnExecutionContext,
} from "cloudflare:test";
import { type AdminAuditEntry, refundedReason } from "@hb/contracts";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { app } from "../src/app";
import { createDb } from "../src/db/client";
import { sessions, users } from "../src/db/schema";
import type { ApiBindings } from "../src/env";
import { epaySignature } from "../src/payments/real-protocol";
import { sha256Hex } from "../src/security/crypto";

const origin = "https://hb.example.com";
// The Client ID registry is permanent: each test's platform app has its own.
let CLIENT_ID = "hb_balance_platform_0";
const SECRET = "platform-secret-key";

type Actor = {
  id: string;
  externalId: string;
  username: string;
  cookie: string;
  csrf: string;
};

let counter = 0;
async function actor(username = "fish"): Promise<Actor> {
  const id = crypto.randomUUID();
  counter += 1;
  const externalId = String(
    880_000 + counter * 7 + Math.floor(Math.random() * 7),
  );
  const token = crypto.randomUUID();
  const csrf = crypto.randomUUID();
  const now = new Date();
  await createDb(env.DB)
    .insert(users)
    .values({
      id,
      externalId,
      username: `${username}${counter}`,
      displayName: username,
      createdAt: now,
      updatedAt: now,
      // Signed in with LINUX DO, so the name is theirs (users/find.ts VOUCHED).
      profileSeenAt: now,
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
  return {
    id,
    externalId,
    username: `${username}${counter}`,
    cookie: `hb_session=${token}`,
    csrf,
  };
}

let admins: string[] = [];
const bindings = () =>
  ({
    ...env,
    APP_ORIGIN: origin,
    APP_ENV: "production",
    LDC_NETWORK_MODE: "live",
    ADMIN_LINUX_DO_IDS: admins.join(","),
  }) satisfies ApiBindings;

async function call(
  method: string,
  path: string,
  who?: Actor,
  body?: unknown,
  ctx = createExecutionContext(),
) {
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

/** A small Credit: EPay orders by 业务号, its cashier, and the order query. */
function fakeCredit() {
  type Order = {
    pid: string;
    outTradeNo: string;
    money: string;
    name: string;
    returnUrl: string;
    status: 0 | 1;
    tradeNo: string;
  };
  const orders = new Map<string, Order>();
  const calls = { submits: 0, queries: 0 };
  let submitOverride: (() => Response) | null = null;
  /** The key Credit takes now. */
  let key = SECRET;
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
    if (url.pathname === "/epay/pay/submit.php") {
      calls.submits += 1;
      if (submitOverride) return submitOverride();
      const form = Object.fromEntries(
        new URLSearchParams(String(init?.body ?? "")),
      );
      const { sign, sign_type: _signType, ...params } = form;
      if (
        !params.pid?.startsWith("hb_balance_platform_") ||
        sign !== (await epaySignature(params, key))
      )
        return json({ error_msg: "签名验证失败", data: null }, 401);
      const existing = orders.get(params.out_trade_no ?? "");
      if (existing && existing.money !== params.money)
        return json(
          { error_msg: "同一业务订单号的订单信息不一致", data: null },
          409,
        );
      if (existing?.status === 1)
        return json({ error_msg: "订单状态不允许支付", data: null }, 400);
      const order = existing ?? {
        pid: params.pid,
        outTradeNo: params.out_trade_no ?? "",
        money: params.money ?? "",
        name: params.name ?? "",
        returnUrl: params.return_url ?? "",
        status: 0 as const,
        tradeNo: `credit_${orders.size + 1}`,
      };
      orders.set(order.outTradeNo, order);
      return new Response(null, {
        status: 302,
        headers: {
          Location: `https://credit.linux.do/paying?order_no=${encodeURIComponent(`sealed-${order.tradeNo}`)}`,
        },
      });
    }
    if (url.pathname === "/epay/api.php") {
      calls.queries += 1;
      if (
        !url.searchParams.get("pid")?.startsWith("hb_balance_platform_") ||
        url.searchParams.get("key") !== key
      )
        return json({ code: -1, msg: "商户信息不存在" }, 400);
      const order = orders.get(url.searchParams.get("out_trade_no") ?? "");
      if (!order) return json({ code: -1, msg: "订单不存在或已完成" }, 404);
      return json({
        code: 1,
        msg: "查询订单号成功！",
        pid: order.pid,
        out_trade_no: order.outTradeNo,
        trade_no: order.tradeNo,
        money: order.money,
        status: order.status,
      });
    }
    throw new Error(`Unexpected path ${url.pathname}`);
  });
  return {
    orders,
    calls,
    pay(businessNo: string) {
      const order = orders.get(businessNo);
      if (!order) throw new Error("No such order");
      order.status = 1;
    },
    dispute(businessNo: string) {
      const order = orders.get(businessNo);
      if (order) order.status = 0;
    },
    refuseSubmit(response: () => Response) {
      submitOverride = response;
    },
    /** A new key made at Credit: the one before stops working. */
    rekey(next: string) {
      key = next;
    },
  };
}

/** `inviter` invites `invitee`, who accepts: 转入 and inviting for them. */
async function inviteAndAccept(inviter: Actor, invitee: Actor) {
  const made = await call("POST", "/me/balance/invites", inviter, {
    username: invitee.username,
  });
  expect(made.status).toBe(200);
  const token = (made.json as { url: string }).url.split("/invite/")[1] ?? "";
  const accepted = await call("POST", `/invites/${token}/accept`, invitee);
  expect(accepted.status).toBe(200);
  return token;
}

/** An admin, the platform app (key checked), and `tester` invited to 转入. */
async function openForTester(
  options: { feePercent?: number; credit?: ReturnType<typeof fakeCredit> } = {},
) {
  const admin = await actor("admin");
  admins = [admin.externalId];
  const tester = await actor("tester");
  const credit = options.credit ?? fakeCredit();
  const saved = await call("PUT", "/admin/balance/platform-app", admin, {
    requestId: crypto.randomUUID(),
    label: "🐟额",
    clientId: CLIENT_ID,
    secret: SECRET,
  });
  expect(saved.status).toBe(200);
  const settings = await call("GET", "/admin/balance/settings", admin);
  const version = (settings.json as { settings: { version: number } }).settings
    .version;
  const patched = await call("PATCH", "/admin/balance/settings", admin, {
    expectedVersion: version,
    topupEnabled: true,
    withdrawEnabled: false,
    topupFeePercent: options.feePercent ?? 12,
    withdrawFeePercent: 12,
    withdrawMaxMinor: 100_000,
  });
  expect(patched.status).toBe(200);
  await inviteAndAccept(admin, tester);
  return {
    admin,
    tester,
    credit,
    settingsVersion: (patched.json as { settings: { version: number } })
      .settings.version,
  };
}

type TopupJson = {
  topup: {
    id: string;
    businessNo: string;
    status: string;
    flag: string | null;
    debitMinor: number;
    feeMinor: number;
    creditMinor: number;
  };
  cashierUrl: string | null;
};

beforeEach(() => {
  CLIENT_ID = `hb_balance_platform_${crypto.randomUUID().slice(0, 8)}`;
});

afterEach(async () => {
  vi.restoreAllMocks();
  admins = [];
  // One platform app at a time: retire this test's before the next.
  await env.DB.prepare(
    "UPDATE merchants SET usage_status='legacy' WHERE kind='platform'",
  ).run();
});

describe("EPay signature", () => {
  it("signs the non-empty fields in name order, the key appended, as MD5", async () => {
    expect(
      await epaySignature(
        {
          pid: "1001",
          type: "epay",
          out_trade_no: "hb.lafi.sh_in_0123456789abcdef0123456789abcdef",
          return_url: "https://hb.example.com/balance/x",
          name: "站内🐟额转入 · hb.lafi.sh",
          money: "1.00",
          notify_url: "",
        },
        "secret-key",
      ),
    ).toBe("bedf9471f5d6968417b0b9fb9d7b5c1f");
  });
});

describe("🐟额 settings and the platform app", () => {
  it("starts closed, changes by version, and only an admin changes it", async () => {
    const admin = await actor("admin");
    admins = [admin.externalId];
    const member = await actor("member");
    const read = await call("GET", "/admin/balance/settings", admin);
    expect(read.status).toBe(200);
    const { settings } = read.json as {
      settings: {
        version: number;
        topupEnabled: boolean;
      };
    };
    expect(settings).toMatchObject({ topupEnabled: false });
    expect(settings).not.toHaveProperty("allowlist");
    expect((await call("GET", "/admin/balance/settings", member)).status).toBe(
      403,
    );
    const next = {
      expectedVersion: settings.version,
      topupEnabled: true,
      withdrawEnabled: false,
      topupFeePercent: 10,
      withdrawFeePercent: 12,
      withdrawMaxMinor: 100_000,
    };
    expect(
      (await call("PATCH", "/admin/balance/settings", member, next)).status,
    ).toBe(403);
    const saved = await call("PATCH", "/admin/balance/settings", admin, next);
    expect(saved.status).toBe(200);
    // Someone else changed it in between: the old version is turned down.
    const stale = await call("PATCH", "/admin/balance/settings", admin, next);
    expect(stale.status).toBe(409);
    expect((stale.json as { error: { code: string } }).error.code).toBe(
      "BALANCE_SETTINGS_CONFLICT",
    );
    const changes = await call("GET", "/admin/balance/settings", admin);
    expect(
      (changes.json as { recentChanges: { nextVersion: number }[] })
        .recentChanges[0]?.nextVersion,
    ).toBe(settings.version + 1);
    // 操作记录 lists it among the site's changes.
    const audit = await call(
      "GET",
      "/admin/audit?type=balance_settings",
      admin,
    );
    expect(audit.status).toBe(200);
    const [entry] = (
      audit.json as {
        items: {
          type: string;
          before: Record<string, unknown>;
          after: Record<string, unknown>;
        }[];
      }
    ).items;
    expect(entry).toMatchObject({
      type: "balance_settings",
      after: { topupEnabled: true, topupFeePercent: 10 },
    });
    expect(entry?.after).not.toHaveProperty("allowlistCount");
  });

  it("keeps 发放失败转入🐟额 off at 15% until an admin sets it, on the record, and offers it only while on", async () => {
    type Settings = {
      version: number;
      claimConvertEnabled: boolean;
      claimConvertFeePercent: number;
    };
    const { admin, tester, settingsVersion } = await openForTester();
    const read = async () =>
      (
        (await call("GET", "/admin/balance/settings", admin)).json as {
          settings: Settings;
        }
      ).settings;
    const offered = async () =>
      (
        (await call("GET", "/me/balance/hongbao", tester)).json as {
          convert?: { feePercent: number };
        }
      ).convert;
    expect(await read()).toMatchObject({
      version: settingsVersion,
      claimConvertEnabled: false,
      claimConvertFeePercent: 15,
    });
    expect(await offered()).toBeUndefined();

    const rest = {
      topupEnabled: true,
      withdrawEnabled: false,
      topupFeePercent: 12,
      withdrawFeePercent: 12,
      withdrawMaxMinor: 100_000,
    };
    const save = (expectedVersion: number, change: object) =>
      call("PATCH", "/admin/balance/settings", admin, {
        ...rest,
        expectedVersion,
        ...change,
      });
    try {
      expect(
        (await save(settingsVersion, { claimConvertFeePercent: 51 })).status,
      ).toBe(400);
      const on = await save(settingsVersion, {
        claimConvertEnabled: true,
        claimConvertFeePercent: 20,
      });
      expect(on.json).toMatchObject({
        settings: { claimConvertEnabled: true, claimConvertFeePercent: 20 },
      });
      expect(await offered()).toEqual({ feePercent: 20 });
      expect(
        (
          (await call("GET", "/me/balance", tester)).json as {
            settings: Settings;
          }
        ).settings,
      ).toMatchObject({
        claimConvertEnabled: true,
        claimConvertFeePercent: 20,
      });
      const [change] = (
        (await call("GET", "/admin/balance/settings", admin)).json as {
          recentChanges: { previous: object; next: object }[];
        }
      ).recentChanges;
      expect(change).toMatchObject({
        previous: { claimConvertEnabled: false, claimConvertFeePercent: 15 },
        next: { claimConvertEnabled: true, claimConvertFeePercent: 20 },
      });
      const [entry] = (
        (await call("GET", "/admin/audit?type=balance_settings", admin))
          .json as { items: { before: object; after: object }[] }
      ).items;
      expect(entry).toMatchObject({
        before: { claimConvertEnabled: false, claimConvertFeePercent: 15 },
        after: { claimConvertEnabled: true, claimConvertFeePercent: 20 },
      });
      // Left out, as by a page from before it: as it was, and so is the
      // version.
      expect((await save(settingsVersion + 1, {})).json).toMatchObject({
        settings: {
          version: settingsVersion + 1,
          claimConvertEnabled: true,
          claimConvertFeePercent: 20,
        },
      });
      // So far, for the 站长's page alone.
      expect(
        (await call("GET", "/admin/claim-conversions", tester)).status,
      ).toBe(403);
      expect(
        (await call("GET", "/admin/claim-conversions", admin)).json,
      ).toEqual({
        stats: {
          paid: { count: 0, amount: "0.00", credit: "0.00" },
          direct: { count: 0, credit: "0.00" },
          sending: 0,
        },
      });
      // On, with no platform app to take the LDC: not offered.
      await env.DB.prepare(
        "UPDATE merchants SET usage_status='legacy' WHERE kind='platform'",
      ).run();
      expect(await offered()).toBeUndefined();
    } finally {
      // The settings row outlives a test.
      await env.DB.prepare(
        "UPDATE balance_settings SET claim_convert_enabled=0,claim_convert_fee_percent=15 WHERE id='global'",
      ).run();
    }
  });

  it("keeps the platform app out of the admin's own merchants, and checks its key", async () => {
    const admin = await actor("admin");
    admins = [admin.externalId];
    fakeCredit();
    // 操作记录's, this admin's alone: the table is kept from test to test.
    const kept = async () =>
      (
        await env.DB.prepare(
          `SELECT previous_version AS was,next_version AS version,previous,next FROM setting_changes
          WHERE kind='platform_app' AND actor_user_id=? ORDER BY next_version`,
        )
          .bind(admin.id)
          .all<{
            was: number;
            version: number;
            previous: string;
            next: string;
          }>()
      ).results.map((row) => ({
        ...row,
        previous: JSON.parse(row.previous) as unknown,
        next: JSON.parse(row.next) as unknown,
      }));
    const first = {
      requestId: crypto.randomUUID(),
      label: "🐟额",
      clientId: CLIENT_ID,
      secret: SECRET,
    };
    const created = await call(
      "PUT",
      "/admin/balance/platform-app",
      admin,
      first,
    );
    expect(created.status).toBe(200);
    const made = {
      was: 0,
      version: 1,
      previous: {},
      next: { label: "🐟额", clientId: CLIENT_ID, credentialVersion: 1 },
    };
    expect(await kept()).toEqual([made]);
    // The same request again is the same one, written down once.
    expect(
      (await call("PUT", "/admin/balance/platform-app", admin, first)).status,
    ).toBe(200);
    expect(await kept()).toEqual([made]);
    const read = await call("GET", "/admin/balance/settings", admin);
    expect(
      (
        read.json as {
          platformApp: { credentialVerification: { status: string } };
        }
      ).platformApp.credentialVerification.status,
    ).toBe("passed");
    const own = await call("GET", "/me/merchants", admin);
    expect(own.json as { items: unknown[]; canCreate: boolean }).toMatchObject({
      items: [],
      canCreate: true,
    });
    // A new key is a new credential version; a new Client ID needs its key.
    const app1 = (created.json as { platformApp: { version: number } })
      .platformApp;
    const second = {
      requestId: crypto.randomUUID(),
      version: app1.version,
      label: "🐟额 平台",
      clientId: CLIENT_ID,
      secret: `${SECRET}-2`,
    };
    for (let sent = 0; sent < 2; sent += 1)
      expect(
        (await call("PUT", "/admin/balance/platform-app", admin, second)).json,
      ).toMatchObject({
        platformApp: {
          label: "🐟额 平台",
          credentialVersion: 2,
          version: app1.version + 1,
        },
      });
    const changes = [
      made,
      {
        was: app1.version,
        version: app1.version + 1,
        previous: made.next,
        next: {
          label: "🐟额 平台",
          clientId: CLIENT_ID,
          credentialVersion: 2,
        },
      },
    ];
    expect(await kept()).toEqual(changes);
    // Saved as it is: no new version, nothing written down.
    const same = await call("PUT", "/admin/balance/platform-app", admin, {
      requestId: crypto.randomUUID(),
      version: app1.version + 1,
      label: "🐟额 平台",
      clientId: CLIENT_ID,
    });
    expect(same.status).toBe(200);
    expect(same.json).toMatchObject({
      platformApp: { version: app1.version + 1 },
    });
    expect(
      (
        await call("PUT", "/admin/balance/platform-app", admin, {
          requestId: crypto.randomUUID(),
          version: app1.version + 1,
          label: "🐟额 平台",
          clientId: `${CLIENT_ID}_next`,
        })
      ).status,
    ).toBe(400);
    expect(
      (
        await call("PUT", "/admin/balance/platform-app", admin, {
          requestId: crypto.randomUUID(),
          version: app1.version,
          label: "stale",
          clientId: CLIENT_ID,
        })
      ).status,
    ).toBe(409);
    // A second one cannot be made beside it.
    const beside = await call("PUT", "/admin/balance/platform-app", admin, {
      requestId: crypto.randomUUID(),
      label: "again",
      clientId: "another_platform",
      secret: SECRET,
    });
    expect(beside.status).toBe(409);
    // None of those refused is in 操作记录, and the key's content is nowhere.
    expect(await kept()).toEqual(changes);
    const { results } = await env.DB.prepare(
      "SELECT * FROM setting_changes",
    ).all();
    expect(results.length).toBeGreaterThan(1);
    expect(JSON.stringify(results)).not.toContain(SECRET);
  });
});

describe("转入", () => {
  it("is for invited people: others see no 🐟额 at all", async () => {
    const { admin, tester } = await openForTester();
    const outsider = await actor("outsider");
    const closed = await call("GET", "/me/balance", outsider);
    expect(closed.status).toBe(404);
    expect((closed.json as { error: { message: string } }).error.message).toBe(
      "本功能仅对受邀用户开放。",
    );
    const session = await call("GET", "/session", outsider);
    expect((session.json as { user: { balance: boolean } }).user.balance).toBe(
      false,
    );
    // Admins see it (to invite); the invited one may 转入 and invite.
    expect((await call("GET", "/session", admin)).json).toMatchObject({
      user: { balance: true },
    });
    expect((await call("GET", "/me/balance", tester)).json).toMatchObject({
      access: { topup: true, invite: true },
    });
    expect((await call("GET", "/me/balance", admin)).json).toMatchObject({
      access: { topup: false, invite: true },
    });
  });

  it("goes to Credit's cashier, and arrives once when Credit says paid", async () => {
    const { tester, credit, settingsVersion } = await openForTester();
    expect((await call("GET", "/session", tester)).json).toMatchObject({
      user: { balance: true },
    });
    const started = await call("POST", "/me/balance/topups", tester, {
      requestId: crypto.randomUUID(),
      settingsVersion,
      by: "credit",
      amount: "100",
    });
    expect(started.status).toBe(200);
    const { topup, cashierUrl } = started.json as TopupJson;
    expect(topup).toMatchObject({
      status: "pending",
      debitMinor: 11_364,
      feeMinor: 1364,
      creditMinor: 10_000,
    });
    expect(topup.businessNo).toMatch(/^hb\.lafi\.sh_in_[0-9a-f]{32}$/);
    expect(cashierUrl).toMatch(
      /^https:\/\/credit\.linux\.do\/paying\?order_no=/,
    );
    const order = credit.orders.get(topup.businessNo);
    expect(order).toMatchObject({
      money: "113.64",
      name: "🐟额转入 · hb.lafi.sh",
      returnUrl: `${origin}/balance/${topup.id}`,
    });

    // Not paid yet: still waiting, nothing in 🐟额.
    expect(
      (
        (await call("POST", `/me/balance/topups/${topup.id}/check`, tester))
          .json as TopupJson
      ).topup.status,
    ).toBe("pending");
    credit.pay(topup.businessNo);
    // Within 3 s of the last check, Credit is not asked again.
    const soon = await call(
      "POST",
      `/me/balance/topups/${topup.id}/check`,
      tester,
    );
    expect((soon.json as TopupJson).topup.status).toBe("pending");
    await env.DB.prepare(
      "UPDATE balance_topups SET check_claimed_at=0 WHERE id=?",
    )
      .bind(topup.id)
      .run();
    const checked = await call(
      "POST",
      `/me/balance/topups/${topup.id}/check`,
      tester,
    );
    expect((checked.json as TopupJson).topup.status).toBe("credited");
    // The page's own check, and the admin's, add nothing more.
    await env.DB.prepare(
      "UPDATE balance_topups SET check_claimed_at=0 WHERE id=?",
    )
      .bind(topup.id)
      .run();
    await call("POST", "/me/balance/topups/check-open", tester);
    const page = await call("GET", "/me/balance", tester);
    expect(page.json).toMatchObject({
      account: { availableMinor: 10_000, lockedMinor: 0 },
      openTopups: 0,
      items: [{ type: "topup", topup: { id: topup.id, status: "credited" } }],
    });
    expect(
      await env.DB.prepare(
        "SELECT COUNT(*) AS count FROM balance_entries WHERE topup_id=?",
      )
        .bind(topup.id)
        .first("count"),
    ).toBe(1);
  });

  it("tells of a 转入 not arrived only while Credit can still be paid", async () => {
    const { tester, settingsVersion } = await openForTester();
    const started = await call("POST", "/me/balance/topups", tester, {
      requestId: crypto.randomUUID(),
      settingsVersion,
      by: "credit",
      amount: "100",
    });
    const { topup } = started.json as TopupJson;
    // Counted from this person's own 转入: a plan on status alone read every
    // 转入 left pending on the whole site (sweep 2026-11-21).
    const seen: { sql: string; params: unknown[] }[] = [];
    const prepare = env.DB.prepare.bind(env.DB);
    const spy = vi
      .spyOn(env.DB, "prepare")
      .mockImplementation((sql: string) => {
        const entry = { sql, params: [] as unknown[] };
        seen.push(entry);
        const statement = prepare(sql);
        const bind = statement.bind.bind(statement);
        statement.bind = (...values: unknown[]) => {
          entry.params = values;
          return bind(...values);
        };
        return statement;
      });
    const page = await call("GET", "/me/balance", tester).finally(() =>
      spy.mockRestore(),
    );
    expect(page.json).toMatchObject({ openTopups: 1 });
    const wide: string[] = [];
    for (const { sql, params } of seen) {
      if (!/^\s*select/i.test(sql) || !/\bbalance_topups\b/.test(sql)) continue;
      const plan = await env.DB.prepare(`EXPLAIN QUERY PLAN ${sql}`)
        .bind(...params)
        .all<{ detail: string }>();
      for (const { detail } of plan.results)
        if (
          /^SCAN balance_topups\b/.test(detail) ||
          /^SEARCH balance_topups .*\(status=\?\)$/.test(detail)
        )
          wide.push(`${detail} in ${sql.replace(/\s+/g, " ").slice(0, 90)}`);
    }
    expect(seen.some(({ sql }) => /\bbalance_topups\b/.test(sql))).toBe(true);
    expect(wide).toEqual([]);
    // 发出未领's 定时开放 part: only this person's 🐟额红包 locks still held,
    // then each one's 红包 by its id.
    const scheduled = seen.find(({ sql }) =>
      /FROM balance_locks l[\s\S]+ a\.opened_at IS NULL$/.test(sql),
    );
    if (!scheduled) throw new Error("定时开放's part was not read");
    const held = await env.DB.prepare(`EXPLAIN QUERY PLAN ${scheduled.sql}`)
      .bind(...scheduled.params)
      .all<{ detail: string }>();
    expect(held.results.map(({ detail }) => detail)).toEqual([
      expect.stringMatching(/^SEARCH l .*\(user_id=\? AND status=\?\)$/),
      expect.stringMatching(/^SEARCH a .*\(id=\?\)$/),
    ]);
    // Ten minutes from its order, 去 Credit 站确认 is gone: no more note,
    // and it is still in 明细 as it was.
    const later = Date.now() + 10 * 60_000;
    vi.spyOn(Date, "now").mockReturnValue(later);
    try {
      expect((await call("GET", "/me/balance", tester)).json).toMatchObject({
        openTopups: 0,
        items: [{ type: "topup", topup: { id: topup.id, status: "pending" } }],
      });
    } finally {
      vi.restoreAllMocks();
    }
  });

  it("answers the same request with the same 转入, and goes back to the same order", async () => {
    const { tester, credit, settingsVersion } = await openForTester();
    const body = {
      requestId: crypto.randomUUID(),
      settingsVersion,
      by: "debit",
      amount: "100",
    };
    const first = (await call("POST", "/me/balance/topups", tester, body))
      .json as TopupJson;
    const again = (await call("POST", "/me/balance/topups", tester, body))
      .json as TopupJson;
    expect(again.topup.id).toBe(first.topup.id);
    expect(first.topup).toMatchObject({
      debitMinor: 10_000,
      creditMinor: 8800,
    });
    const paid = await call(
      "POST",
      `/me/balance/topups/${first.topup.id}/pay`,
      tester,
    );
    expect((paid.json as TopupJson).cashierUrl).toBe(first.cashierUrl);
    expect(credit.orders.size).toBe(1);
    expect(
      (
        await call("POST", "/me/balance/topups", tester, {
          ...body,
          amount: "101",
        })
      ).status,
    ).toBe(409);
  });

  it("refuses what it should: paused, a changed rate, out of range, the owner, too often", async () => {
    const { admin, tester, settingsVersion } = await openForTester();
    const start = (who: Actor, amount = "10", version = settingsVersion) =>
      call("POST", "/me/balance/topups", who, {
        requestId: crypto.randomUUID(),
        settingsVersion: version,
        by: "debit",
        amount,
      });
    expect((await start(tester, "10", settingsVersion - 1)).status).toBe(409);
    expect((await start(tester, "0.99")).status).toBe(400);
    expect((await start(tester, "2000.01")).status).toBe(400);
    // Not invited: no 转入.
    const outsider = await actor("outsider");
    const uninvited = await start(outsider);
    expect(uninvited.status).toBe(403);
    expect((uninvited.json as { error: { code: string } }).error.code).toBe(
      "BALANCE_NOT_INVITED",
    );
    // The platform app's owner, even if let in: Credit will not let them
    // pay themselves.
    await env.DB.prepare(
      "INSERT INTO balance_members (user_id,created_at) VALUES (?,?)",
    )
      .bind(admin.id, Date.now())
      .run();
    const owner = await start(admin);
    expect(owner.status).toBe(403);
    expect((owner.json as { error: { code: string } }).error.code).toBe(
      "BALANCE_SELF",
    );
    await env.DB.prepare(
      `INSERT INTO balance_topups (id,user_id,merchant_id,client_id,credential_version,business_no,debit_minor,fee_minor,credit_minor,fee_percent,settings_version,order_name,return_url,status,request_id,request_digest,created_at,updated_at)
      SELECT lower(hex(randomblob(4))||'-'||hex(randomblob(2))||'-'||hex(randomblob(2))||'-'||hex(randomblob(2))||'-'||hex(randomblob(6))),?,id,client_id,1,'hb.lafi.sh_in_'||lower(hex(randomblob(16))),100,12,88,12,1,'x','x','unpaid',lower(hex(randomblob(16))),'d',?,?
      FROM merchants, (WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i+1 FROM n WHERE i<30) SELECT i FROM n)
      WHERE kind='platform' AND usage_status='current'`,
    )
      .bind(tester.id, Date.now(), Date.now())
      .run();
    expect((await start(tester)).status).toBe(429);
    await env.DB.prepare(
      "UPDATE balance_settings SET topup_enabled=0 WHERE id='global'",
    ).run();
    const paused = await start(tester);
    expect((paused.json as { error: { message: string } }).error.message).toBe(
      "转入暂停",
    );
  });

  it("checks Credit before calling a turned-down order 未完成", async () => {
    const { tester, credit, settingsVersion } = await openForTester();
    credit.refuseSubmit(
      () =>
        new Response(JSON.stringify({ error_msg: "订单已过期", data: null }), {
          status: 400,
        }),
    );
    const refused = (
      await call("POST", "/me/balance/topups", tester, {
        requestId: crypto.randomUUID(),
        settingsVersion,
        by: "debit",
        amount: "5",
      })
    ).json as TopupJson;
    expect(refused.cashierUrl).toBeNull();
    expect(refused.topup.status).toBe("unpaid");
    expect(credit.calls.queries).toBeGreaterThan(0);

    credit.refuseSubmit(
      () =>
        new Response(
          JSON.stringify({
            error_msg: "同一业务订单号的订单信息不一致",
            data: null,
          }),
          { status: 409 },
        ),
    );
    const conflicted = (
      await call("POST", "/me/balance/topups", tester, {
        requestId: crypto.randomUUID(),
        settingsVersion,
        by: "debit",
        amount: "6",
      })
    ).json as TopupJson;
    expect(conflicted.topup).toMatchObject({
      status: "unpaid",
      flag: "mismatch",
    });
  });

  it("turns 未完成 after its ten minutes, and still arrives if Credit later says paid", async () => {
    const { tester, credit, settingsVersion } = await openForTester();
    const { topup } = (
      await call("POST", "/me/balance/topups", tester, {
        requestId: crypto.randomUUID(),
        settingsVersion,
        by: "debit",
        amount: "20",
      })
    ).json as TopupJson;
    const past = Date.now() - 11 * 60_000;
    await env.DB.prepare(
      "UPDATE balance_topups SET submitted_at=?,check_claimed_at=0 WHERE id=?",
    )
      .bind(past, topup.id)
      .run();
    const late = await call(
      "POST",
      `/me/balance/topups/${topup.id}/check`,
      tester,
    );
    expect((late.json as TopupJson).topup.status).toBe("unpaid");
    expect(
      (await call("POST", `/me/balance/topups/${topup.id}/pay`, tester)).status,
    ).toBe(409);
    credit.pay(topup.businessNo);
    // 重新查询 on a 未完成 one waits 30 s between real checks.
    await env.DB.prepare(
      "UPDATE balance_topups SET check_claimed_at=? WHERE id=?",
    )
      .bind(Date.now() - 31_000, topup.id)
      .run();
    const found = await call(
      "POST",
      `/me/balance/topups/${topup.id}/check`,
      tester,
    );
    expect((found.json as TopupJson).topup.status).toBe("credited");
  });
});

describe("网站管理 · 🐟额", () => {
  it("flags a credited one Credit no longer calls paid, clears it when paid again, and confirms by hand once", async () => {
    const { admin, tester, credit, settingsVersion } = await openForTester();
    const { topup } = (
      await call("POST", "/me/balance/topups", tester, {
        requestId: crypto.randomUUID(),
        settingsVersion,
        by: "debit",
        amount: "30",
      })
    ).json as TopupJson;
    credit.pay(topup.businessNo);
    await env.DB.prepare(
      "UPDATE balance_topups SET check_claimed_at=0 WHERE id=?",
    )
      .bind(topup.id)
      .run();
    await call("POST", `/admin/balance/topups/${topup.id}/check`, admin);
    credit.dispute(topup.businessNo);
    await env.DB.prepare(
      "UPDATE balance_topups SET check_claimed_at=0 WHERE id=?",
    )
      .bind(topup.id)
      .run();
    const disputed = await call(
      "POST",
      `/admin/balance/topups/${topup.id}/check`,
      admin,
    );
    expect((disputed.json as TopupJson).topup).toMatchObject({
      status: "credited",
      flag: "reversed",
    });
    // Never taken back for it: only a flag.
    expect(
      (await call("GET", `/admin/balance/users/${tester.id}`, admin)).json,
    ).toMatchObject({
      account: { availableMinor: 2640 },
    });
    const attention = await call(
      "GET",
      "/admin/balance/topups?anomaly=attention",
      admin,
    );
    expect(
      (attention.json as { items: { topup: { id: string } }[] }).items.map(
        (i) => i.topup.id,
      ),
    ).toContain(topup.id);
    credit.pay(topup.businessNo);
    await env.DB.prepare(
      "UPDATE balance_topups SET check_claimed_at=0 WHERE id=?",
    )
      .bind(topup.id)
      .run();
    const settled = await call(
      "POST",
      `/admin/balance/topups/${topup.id}/check`,
      admin,
    );
    expect((settled.json as TopupJson).topup.flag).toBeNull();

    // A 转入 Credit never calls paid (a dispute refused at once): by hand.
    credit.refuseSubmit(
      () =>
        new Response(JSON.stringify({ error_msg: "订单已过期", data: null }), {
          status: 400,
        }),
    );
    const { topup: stuck } = (
      await call("POST", "/me/balance/topups", tester, {
        requestId: crypto.randomUUID(),
        settingsVersion,
        by: "debit",
        amount: "10",
      })
    ).json as TopupJson;
    expect(
      (
        await call("POST", `/admin/balance/topups/${stuck.id}/confirm`, admin, {
          reason: "",
        })
      ).status,
    ).toBe(400);
    const confirmed = await call(
      "POST",
      `/admin/balance/topups/${stuck.id}/confirm`,
      admin,
      {
        reason: "Credit 后台核对过",
      },
    );
    expect((confirmed.json as TopupJson).topup.status).toBe("credited");
    expect(
      (
        await call("POST", `/admin/balance/topups/${stuck.id}/confirm`, admin, {
          reason: "again",
        })
      ).status,
    ).toBe(409);
    // In 操作记录 once: what arrived of 10 LDC, after the 12%.
    const { items } = (
      await call("GET", "/admin/audit?type=topup_confirm", admin)
    ).json as { items: AdminAuditEntry[] };
    expect(items.filter((entry) => entry.id === stuck.id)).toMatchObject([
      {
        actorUserId: admin.id,
        balance: {
          userId: tester.id,
          action: "confirm",
          amountMinor: 880,
          reason: "Credit 后台核对过",
        },
      },
    ]);
    const detail = await call(
      "GET",
      `/admin/balance/topups/${stuck.id}`,
      admin,
    );
    expect(detail.json).toMatchObject({
      creditedByAdmin: { reason: "Credit 后台核对过" },
    });
    expect(
      (await call("GET", `/admin/balance/users/${tester.id}`, admin)).json,
    ).toMatchObject({
      account: { availableMinor: 2640 + 880 },
    });
  });

  /** Makes one 转入 of `amount` LDC. */
  async function topup(who: Actor, settingsVersion: number, amount: string) {
    const made = await call("POST", "/me/balance/topups", who, {
      requestId: crypto.randomUUID(),
      settingsVersion,
      by: "debit",
      amount,
    });
    expect(made.status).toBe(200);
    return (made.json as TopupJson).topup;
  }
  /** The 站长's 重新查询, not held back by the check before it. */
  async function recheck(admin: Actor, id: string) {
    await env.DB.prepare(
      "UPDATE balance_topups SET check_claimed_at=0 WHERE id=?",
    )
      .bind(id)
      .run();
    const checked = await call(
      "POST",
      `/admin/balance/topups/${id}/check`,
      admin,
    );
    return (checked.json as TopupJson).topup;
  }
  const attentionIds = async (admin: Actor) => {
    const list = (
      await call("GET", "/admin/balance/topups?anomaly=attention", admin)
    ).json as { items: { topup: { id: string } }[]; total: number };
    const { attention } = (await call("GET", "/admin/balance/waiting", admin))
      .json as { attention: { topups: number } };
    // The tab's number is what the list has.
    expect(list.total).toBe(attention.topups);
    return list.items.map((item) => item.topup.id);
  };

  it("takes a flagged one out of 待处理 with 处理好了, only for what the 站长 saw, and marks it again if Credit says so again", async () => {
    const { admin, tester, credit, settingsVersion } = await openForTester();
    const made = await topup(tester, settingsVersion, "30");
    credit.pay(made.businessNo);
    await recheck(admin, made.id);
    credit.dispute(made.businessNo);
    expect((await recheck(admin, made.id)).flag).toBe("reversed");
    expect(await attentionIds(admin)).toContain(made.id);

    const settle = (who: Actor, trouble: string) =>
      call("POST", `/admin/balance/topups/${made.id}/settle`, who, { trouble });
    expect((await settle(tester, "reversed")).status).toBe(403);
    expect((await settle({ ...admin, csrf: "wrong" }, "reversed")).status).toBe(
      403,
    );
    expect((await settle(admin, "whatever")).status).toBe(400);
    // Another trouble than the one it has: look again first.
    expect((await settle(admin, "mismatch")).status).toBe(409);
    expect(await attentionIds(admin)).toContain(made.id);

    const settled = await settle(admin, "reversed");
    expect(settled.status).toBe(200);
    // The mark alone: it stays 已到账 with the 🐟 it gave.
    expect((settled.json as TopupJson).topup).toMatchObject({
      status: "credited",
      flag: null,
      creditMinor: 2640,
    });
    expect((await settle(admin, "reversed")).status).toBe(200);
    expect(await attentionIds(admin)).not.toContain(made.id);
    const { checks } = (
      await call("GET", `/admin/balance/topups/${made.id}`, admin)
    ).json as { checks: { trigger: string; result: string }[] };
    expect(checks.filter((check) => check.result === "settled")).toMatchObject([
      { trigger: "admin" },
    ]);
    expect((await recheck(admin, made.id)).flag).toBe("reversed");
  });

  it("tells a 转入 taken back by its 扣回, so it is not taken back twice", async () => {
    const { admin, tester, credit, settingsVersion } = await openForTester();
    const made = await topup(tester, settingsVersion, "10");
    credit.pay(made.businessNo);
    await recheck(admin, made.id);
    const read = async () =>
      (
        (await call("GET", `/admin/balance/topups/${made.id}`, admin)).json as {
          deducted: { amountMinor: number } | null;
        }
      ).deducted;
    expect(await read()).toBeNull();
    await call("POST", `/admin/balance/users/${tester.id}/adjustments`, admin, {
      requestId: crypto.randomUUID(),
      direction: "deduct",
      amount: "8.80",
      reason: refundedReason(made.businessNo),
    });
    expect(await read()).toMatchObject({ amountMinor: 880 });
  });

  it("asks Credit with the platform app's key of now when the order's own is refused, and credits what was paid", async () => {
    const { admin, tester, credit, settingsVersion } = await openForTester();
    const made = await topup(tester, settingsVersion, "20");
    credit.pay(made.businessNo);
    credit.rekey("platform-secret-key-2");
    // Neither key works yet: it waits for the 站长, not for good.
    await recheck(admin, made.id);
    expect(await attentionIds(admin)).toContain(made.id);
    const { platformApp } = (
      await call("GET", "/admin/balance/settings", admin)
    ).json as { platformApp: { version: number } };
    const saved = await call("PUT", "/admin/balance/platform-app", admin, {
      requestId: crypto.randomUUID(),
      version: platformApp.version,
      label: "🐟额",
      clientId: CLIENT_ID,
      secret: "platform-secret-key-2",
    });
    expect(saved.status).toBe(200);
    expect((await recheck(admin, made.id)).status).toBe("credited");
    expect(await attentionIds(admin)).not.toContain(made.id);
  });

  it("clears the mark of one that arrives, by itself or by hand", async () => {
    const { admin, tester, credit, settingsVersion } = await openForTester();
    const marked = async (amount: string) => {
      const made = await topup(tester, settingsVersion, amount);
      await env.DB.prepare(
        "UPDATE balance_topups SET flag='mismatch' WHERE id=?",
      )
        .bind(made.id)
        .run();
      return made;
    };
    const paid = await marked("10");
    credit.pay(paid.businessNo);
    expect(await recheck(admin, paid.id)).toMatchObject({
      status: "credited",
      flag: null,
    });
    const byHand = await marked("12");
    const confirmed = await call(
      "POST",
      `/admin/balance/topups/${byHand.id}/confirm`,
      admin,
      { reason: "Credit 后台核对过" },
    );
    expect((confirmed.json as TopupJson).topup).toMatchObject({
      status: "credited",
      flag: null,
    });
    const ids = await attentionIds(admin);
    expect(ids).not.toContain(paid.id);
    expect(ids).not.toContain(byHand.id);
  });

  it("searches, narrows and opens 转入, 转出, 转账 and 调整, and counts what it finds", async () => {
    const { admin, tester, credit, settingsVersion } = await openForTester();
    const first = await topup(tester, settingsVersion, "10");
    const second = await topup(tester, settingsVersion, "11");
    credit.pay(first.businessNo);
    await recheck(admin, first.id);
    type Rows = {
      items: { topup: { id: string; createdAt: number } }[];
      nextCursor: string | null;
      total?: number;
    };
    const list = async (query: string) =>
      (await call("GET", `/admin/balance/topups?${query}`, admin)).json as Rows;
    const ids = (rows: Rows) => rows.items.map((item) => item.topup.id);
    const byName = await list(`q=${tester.username.toUpperCase()}`);
    expect(ids(byName).sort()).toEqual([first.id, second.id].sort());
    expect(byName.total).toBe(2);
    expect(ids(await list(`q=@${tester.username}&state=credited`))).toEqual([
      first.id,
    ]);
    expect(ids(await list(`q=${tester.externalId}&state=pending`))).toEqual([
      second.id,
    ]);
    expect(ids(await list(`q=${second.businessNo}`))).toEqual([second.id]);
    // A full id, in capitals as some tools copy it.
    expect(ids(await list(`q=${second.id.toUpperCase()}`))).toEqual([
      second.id,
    ]);
    // The order number Credit's own page shows.
    const order = await env.DB.prepare(
      "SELECT external_order_id FROM balance_topups WHERE id=?",
    )
      .bind(first.id)
      .first<string>("external_order_id");
    expect(ids(await list(`q=${order}&state=credited`))).toContain(first.id);
    expect(ids(await list(`id=${first.id}&state=pending`))).toEqual([first.id]);
    expect(
      (await call("GET", "/admin/balance/topups?state=lost", admin)).status,
    ).toBe(400);

    // All of them, newest first across the three statuses, each once.
    const all: Rows["items"] = [];
    let cursor: string | null = null;
    let total: number | undefined;
    do {
      const page: Rows = await list(
        cursor ? `cursor=${encodeURIComponent(cursor)}` : "",
      );
      total ??= page.total;
      all.push(...page.items);
      cursor = page.nextCursor;
    } while (cursor);
    expect(total).toBe(all.length);
    expect(new Set(all.map((item) => item.topup.id)).size).toBe(all.length);
    const times = all.map((item) => item.topup.createdAt);
    expect(times).toEqual([...times].sort((a, b) => b - a));

    const reason = `补上 ${crypto.randomUUID().slice(0, 8)}`;
    const adjusted = await call(
      "POST",
      `/admin/balance/users/${tester.id}/adjustments`,
      admin,
      {
        requestId: crypto.randomUUID(),
        direction: "add",
        amount: "1.00",
        reason,
      },
    );
    // What they have now, for the rows that say it.
    expect(adjusted.json).toMatchObject({
      account: { availableMinor: 880 + 100, lockedMinor: 0 },
    });
    // 全部明细, by kind.
    const records = async (filter: string) =>
      (
        (
          await call(
            "GET",
            `/admin/balance/users/${tester.id}/records?filter=${filter}`,
            admin,
          )
        ).json as { items: { type: string }[] }
      ).items.map((item) => item.type);
    expect(await records("topup")).toEqual(["topup", "topup"]);
    expect(await records("adjustment")).toEqual(["adjustment"]);
    expect(await records("all")).toHaveLength(3);
    const adjustments = async (query: string) =>
      (await call("GET", `/admin/balance/adjustments?${query}`, admin))
        .json as { items: { reason: string }[]; total: number };
    expect(await adjustments(`q=${encodeURIComponent(reason)}`)).toMatchObject({
      items: [{ reason }],
      total: 1,
    });
    expect(
      await adjustments(`q=${tester.username}&state=deduct`),
    ).toMatchObject({ items: [], total: 0 });
    // Longer than the 50 bytes D1 takes in a LIKE: none, not a 500.
    const long = encodeURIComponent("很长的一段原因或者昵称".repeat(4));
    for (const list of ["topups", "withdrawals", "transfers", "adjustments"])
      expect(
        (await call("GET", `/admin/balance/${list}?q=${long}`, admin)).json,
        list,
      ).toMatchObject({ items: [], total: 0 });
    for (const path of [
      `transfers?q=${tester.username}&state=balance&type=key`,
      `withdrawals?q=${tester.username}&state=sending&type=verify`,
      `withdrawals?anomaly=attention&type=own`,
    ])
      expect(
        (await call("GET", `/admin/balance/${path}`, admin)).json,
      ).toMatchObject({ items: [], nextCursor: null, total: 0 });
  });

  it("splits what is held into 可用, 在红包里 and 转出中, and counts a day of it coming in", async () => {
    const { admin, tester, credit, settingsVersion } = await openForTester();
    type Overview = {
      heldMinor: number;
      availableMinor: number;
      hongbaoMinor: number;
      sending: { minor: number };
      paying: { count: number };
      recentTopupMinor: number;
    };
    const read = async () =>
      (await call("GET", "/admin/balance/overview", admin)).json as Overview;
    const today = async () =>
      (
        (await call("GET", "/admin/balance/flow", admin)).json as {
          days: { topups: { count: number; minor: number }; day: number }[];
        }
      ).days;
    const [before, daysBefore] = [await read(), await today()];
    expect(daysBefore).toHaveLength(30);
    const made = await topup(tester, settingsVersion, "10");
    expect((await read()).paying.count).toBe(before.paying.count + 1);
    credit.pay(made.businessNo);
    await recheck(admin, made.id);
    const after = await read();
    expect(after).toMatchObject({
      heldMinor: before.heldMinor + 880,
      availableMinor: before.availableMinor + 880,
      hongbaoMinor: before.hongbaoMinor,
      recentTopupMinor: before.recentTopupMinor + 880,
      paying: { count: before.paying.count },
    });
    expect(
      after.availableMinor + after.hongbaoMinor + after.sending.minor,
    ).toBe(after.heldMinor);
    const was = daysBefore.at(-1)?.topups;
    expect((await today()).at(-1)?.topups).toEqual({
      count: (was?.count ?? 0) + 1,
      minor: (was?.minor ?? 0) + 880,
    });
  });

  it("adjusts with a reason the person sees, below zero only by 扣回, once per request", async () => {
    const admin = await actor("admin");
    admins = [admin.externalId];
    const member = await actor("member");
    const deduct = {
      requestId: crypto.randomUUID(),
      direction: "deduct",
      amount: "3.50",
      reason: "Credit 退款后扣回",
    };
    const first = await call(
      "POST",
      `/admin/balance/users/${member.id}/adjustments`,
      admin,
      deduct,
    );
    expect(first.status).toBe(200);
    expect(
      (
        await call(
          "POST",
          `/admin/balance/users/${member.id}/adjustments`,
          admin,
          deduct,
        )
      ).status,
    ).toBe(200);
    expect(
      (
        await call(
          "POST",
          `/admin/balance/users/${member.id}/adjustments`,
          admin,
          {
            ...deduct,
            amount: "4",
          },
        )
      ).status,
    ).toBe(409);
    expect(
      (
        await call(
          "POST",
          `/admin/balance/users/${admin.id}/adjustments`,
          admin,
          {
            ...deduct,
            requestId: crypto.randomUUID(),
          },
        )
      ).status,
    ).toBe(403);
    const balance = await call(
      "GET",
      `/admin/balance/users/${member.id}`,
      admin,
    );
    expect(balance.json).toMatchObject({
      account: { availableMinor: -350, lockedMinor: 0 },
      items: [
        {
          type: "adjustment",
          adjustment: {
            direction: "deduct",
            amountMinor: 350,
            reason: "Credit 退款后扣回",
          },
        },
      ],
    });
    const overview = await call("GET", "/admin/balance/overview", admin);
    expect(overview.json).toMatchObject({
      negative: { count: expect.any(Number) },
    });
    expect(
      (overview.json as { negative: { count: number } }).negative.count,
    ).toBeGreaterThan(0);
  });

  it("lets the 站长 alone 补加 and 扣回 their own 🐟: at most 2000, 扣回 within 可用, once per request", async () => {
    const { admin, tester } = await openForTester();
    const other = await actor("other-admin");
    admins = [admin.externalId, other.externalId];
    const own = (who: Actor, input: Record<string, unknown>) =>
      call("POST", "/me/balance/owner-adjustments", who, {
        requestId: crypto.randomUUID(),
        ...input,
      });
    // Only the account that set up the platform app is the 站长.
    expect((await call("GET", "/me/balance", admin)).json).toMatchObject({
      access: { owner: true },
    });
    expect((await call("GET", "/me/balance", tester)).json).toMatchObject({
      access: { owner: false },
    });
    expect((await own(other, { direction: "add", amount: "100" })).status).toBe(
      403,
    );
    expect(
      (await own(tester, { direction: "add", amount: "100" })).status,
    ).toBe(403);

    const add = {
      requestId: crypto.randomUUID(),
      direction: "add",
      amount: "100",
    };
    const first = await own(admin, add);
    expect(first.status).toBe(200);
    expect(first.json).toMatchObject({
      adjustment: {
        direction: "add",
        amountMinor: 10_000,
        reason: "给自己补加",
      },
    });
    // The same request again is the same 补加, not a second one.
    expect((await own(admin, add)).status).toBe(200);
    expect(
      (await own(admin, { direction: "add", amount: "2000.01" })).status,
    ).toBe(400);

    // A 扣回 stops at 可用.
    const over = await own(admin, { direction: "deduct", amount: "100.01" });
    expect(over.status).toBe(409);
    expect((over.json as { error: { code: string } }).error.code).toBe(
      "BALANCE_INSUFFICIENT",
    );
    expect(
      (await own(admin, { direction: "deduct", amount: "40" })).status,
    ).toBe(200);
    expect((await call("GET", "/me/balance", admin)).json).toMatchObject({
      account: { availableMinor: 6_000 },
      items: [
        {
          type: "adjustment",
          adjustment: { direction: "deduct", reason: "给自己扣回" },
        },
        { type: "adjustment", adjustment: { direction: "add" } },
      ],
    });
    // The platform app's settings know what the 站长 holds (the reminder).
    expect(
      (await call("GET", "/admin/balance/settings", admin)).json,
    ).toMatchObject({ owner: { availableMinor: 6_000, lockedMinor: 0 } });
    // Still no adjusting oneself the admin way.
    expect(
      (
        await call(
          "POST",
          `/admin/balance/users/${admin.id}/adjustments`,
          admin,
          {
            requestId: crypto.randomUUID(),
            direction: "add",
            amount: "1",
            reason: "自己加",
          },
        )
      ).status,
    ).toBe(403);
  });

  it("keeps entries and 转入 as the database says: append-only, final, never below 0 but by 扣回", async () => {
    const member = await actor("member");
    const now = Date.now();
    await env.DB.prepare(
      "INSERT INTO balance_adjustments (id,user_id,direction,amount_minor,reason,actor_user_id,request_id,request_digest,created_at) VALUES (?,?,?,?,?,?,?,?,?)",
    )
      .bind(
        "adj-db-1",
        member.id,
        "add",
        100,
        "seed",
        "admin",
        crypto.randomUUID(),
        "d",
        now,
      )
      .run();
    await env.DB.prepare(
      "INSERT INTO balance_entries (id,user_id,kind,available_delta_minor,locked_delta_minor,adjustment_id,created_at) VALUES ('entry-db-1',?,'adjustment',100,0,'adj-db-1',?)",
    )
      .bind(member.id, now)
      .run();
    await expect(
      env.DB.prepare(
        "UPDATE balance_entries SET available_delta_minor=1 WHERE id='entry-db-1'",
      ).run(),
    ).rejects.toThrow(/append-only/);
    await expect(
      env.DB.prepare("DELETE FROM balance_entries WHERE id='entry-db-1'").run(),
    ).rejects.toThrow(/append-only/);
    // A 红包's lock needs its open 🐟额红包 (0033); one larger than 可用
    // is refused when a 红包 opens (see 🐟额红包 below).
    await expect(
      env.DB.prepare(
        "INSERT INTO balance_locks (id,user_id,purpose,activity_id,amount_minor,remaining_minor,status,created_at,updated_at) VALUES ('lock-x',?,'activity','activity-x',200,200,'active',?,?)",
      )
        .bind(member.id, now, now)
        .run(),
    ).rejects.toThrow(/open balance hongbao/);
    expect(
      await env.DB.prepare(
        "SELECT available_minor FROM balance_accounts WHERE user_id=?",
      )
        .bind(member.id)
        .first("available_minor"),
    ).toBe(100);
  });
});

describe("邀请", () => {
  type InviteRead = {
    invite: { username: string; status: string; inviter: { username: string } };
    topupFeePercent: number;
    viewer: { matches: boolean; member: boolean; isInviter: boolean } | null;
  };
  const make = (who: Actor, username: string) =>
    call("POST", "/me/balance/invites", who, { username });
  const code = (result: { json: never }) =>
    (result.json as { error: { code: string; message: string } }).error;

  it("is a link for one username, read by anyone, accepted only by that account", async () => {
    const { tester } = await openForTester();
    const friend = await actor("friend");
    const stranger = await actor("stranger");
    // Typed with an @ and other cases: the same person.
    const made = await make(tester, `@${friend.username.toUpperCase()}`);
    expect(made.status).toBe(200);
    const { url, invite } = made.json as {
      url: string;
      invite: { username: string; status: string; expiresAt: number };
    };
    expect(url).toMatch(
      /^https:\/\/hb\.example\.com\/invite\/[A-Za-z0-9_-]{43}$/,
    );
    expect(invite).toMatchObject({
      username: friend.username.toLowerCase(),
      status: "pending",
    });
    expect(invite.expiresAt - Date.now()).toBeGreaterThan(86_000_000);
    const token = url.split("/invite/")[1] ?? "";

    // Anyone with the link sees who sent it; only the named account matches.
    const guest = await call("GET", `/invites/${token}`);
    expect(guest.json).toMatchObject({
      invite: { status: "pending", inviter: { username: tester.username } },
      topupFeePercent: 12,
      hongbaoEnabled: false,
      viewer: null,
    });
    expect(
      ((await call("GET", `/invites/${token}`, stranger)).json as InviteRead)
        .viewer,
    ).toMatchObject({ matches: false, member: false });
    const wrong = await call("POST", `/invites/${token}/accept`, stranger);
    expect(wrong.status).toBe(403);
    expect(code(wrong).message).toContain(
      `你现在登录的是 @${stranger.username}`,
    );
    const own = await call("POST", `/invites/${token}/accept`, tester);
    expect(code(own).code).toBe("INVITE_OWN");

    expect((await call("GET", "/me/balance", friend)).status).toBe(404);
    expect(
      (await call("POST", `/invites/${token}/accept`, friend)).status,
    ).toBe(200);
    // Twice is still once.
    expect(
      (await call("POST", `/invites/${token}/accept`, friend)).status,
    ).toBe(200);
    expect((await call("GET", "/me/balance", friend)).json).toMatchObject({
      access: { topup: true, invite: true },
    });
    const mine = await call("GET", "/me/balance/invites", tester);
    expect((mine.json as { items: unknown[] }).items[0]).toMatchObject({
      status: "accepted",
      acceptedBy: { username: friend.username },
    });
    // The admin sees who brought whom.
    const { admin } = { admin: await adminActor() };
    const detail = await call(
      "GET",
      `/admin/balance/users/${friend.id}`,
      admin,
    );
    expect(detail.json).toMatchObject({
      member: { invitedBy: { username: tester.username } },
    });
    // 受邀的人: everyone who may 转入, with who brought them in.
    const members = await call("GET", "/admin/balance/members", admin);
    const memberItems = (
      members.json as {
        items: {
          id: string;
          invitedBy: { username: string } | null;
          invitedCount: number;
        }[];
        total: number;
      }
    ).items;
    expect(memberItems).toContainEqual(
      expect.objectContaining({
        id: friend.id,
        invitedBy: expect.objectContaining({ username: tester.username }),
        invitedCount: 0,
      }),
    );
    expect(
      memberItems.find((item) => item.id === tester.id)?.invitedCount,
    ).toBe(1);
    expect((await call("GET", "/admin/balance/members", tester)).status).toBe(
      403,
    );
    // Found by name, or by who brought them in.
    const found = async (query: string) =>
      (await call("GET", `/admin/balance/members?${query}`, admin)).json as {
        items: { id: string }[];
        total: number;
      };
    expect(await found(`q=@${friend.username}`)).toMatchObject({
      items: [{ id: friend.id }],
      total: 1,
    });
    expect(await found(`inviter=${tester.id}`)).toMatchObject({
      items: [{ id: friend.id }],
      total: 1,
    });
    expect(await found("q=nobody-of-that-name")).toMatchObject({
      items: [],
      total: 0,
    });
    expect(
      await found(`q=${encodeURIComponent("很长的一个昵称".repeat(5))}`),
    ).toMatchObject({ items: [], total: 0 });
    const list = await call("GET", "/admin/balance/invites", admin);
    expect((list.json as { items: unknown[] }).items).toContainEqual(
      expect.objectContaining({
        status: "accepted",
        inviter: expect.objectContaining({ username: tester.username }),
        inviterId: tester.id,
        acceptedUserId: friend.id,
      }),
    );
  });

  it("makes no link for oneself or someone already invited, and lets only the invited invite", async () => {
    const { admin, tester } = await openForTester();
    const outsider = await actor("outsider");
    const self = await make(tester, tester.username);
    expect(code(self)).toMatchObject({
      code: "INVITE_SELF",
      message: "不能邀请自己",
    });
    const already = await make(admin, tester.username);
    expect(code(already)).toMatchObject({
      code: "INVITE_ALREADY_MEMBER",
      message: `@${tester.username} 已经开通`,
    });
    expect((await make(outsider, "someone")).status).toBe(403);
    expect((await make(tester, "bad name!")).status).toBe(400);
    // The dialog's preview: who that is here, and why not.
    const preview = (username: string) =>
      call(
        "GET",
        `/me/balance/invites/preview?username=${encodeURIComponent(username)}`,
        tester,
      );
    expect((await preview("nobody-here")).json).toEqual({
      user: null,
      self: false,
      member: false,
    });
    expect((await preview(`@${admin.username}`)).json).toMatchObject({
      user: { username: admin.username },
      self: false,
      member: false,
    });
    expect((await preview(tester.username)).json).toMatchObject({
      self: true,
      member: true,
    });
  });

  it("expires after a day", async () => {
    const { tester } = await openForTester();
    const friend = await actor("friend");
    const made = await make(tester, friend.username);
    const token = (made.json as { url: string }).url.split("/invite/")[1] ?? "";
    const later = Date.now() + 86_400_001;
    vi.spyOn(Date, "now").mockReturnValue(later);
    const expired = await call("POST", `/invites/${token}/accept`, friend);
    expect(expired.status).toBe(410);
    expect(
      ((await call("GET", `/invites/${token}`, friend)).json as InviteRead)
        .invite.status,
    ).toBe("expired");
  });

  it("leaves 转出 to anyone with 🐟, invited or not", async () => {
    const { admin } = await openForTester();
    const kept = await actor("kept");
    await call("POST", `/admin/balance/users/${kept.id}/adjustments`, admin, {
      requestId: crypto.randomUUID(),
      direction: "add",
      amount: "5.00",
      reason: "测试",
    });
    expect((await call("GET", "/me/balance", kept)).json).toMatchObject({
      access: { topup: false, invite: false },
      account: { availableMinor: 500 },
    });
    expect((await call("GET", "/session", kept)).json).toMatchObject({
      user: { balance: true },
    });
  });

  it("keeps 资格 for good, from an accepted invitation only", async () => {
    const { tester } = await openForTester();
    const friend = await actor("friend");
    const made = await make(tester, friend.username);
    const inviteId = (made.json as { invite: { id: string } }).invite.id;
    await expect(
      env.DB.prepare(
        "INSERT INTO balance_members (user_id,invited_by_user_id,invite_id,created_at) VALUES (?,?,?,?)",
      )
        .bind(friend.id, tester.id, inviteId, Date.now())
        .run(),
    ).rejects.toThrow(/accepted/);
    await expect(
      env.DB.prepare(
        "UPDATE balance_invites SET accepted_at=?,accepted_user_id=? WHERE id=?",
      )
        .bind(Date.now(), tester.id, inviteId)
        .run(),
    ).rejects.toThrow(/own account/);
    await expect(
      env.DB.prepare("DELETE FROM balance_members WHERE user_id=?")
        .bind(tester.id)
        .run(),
    ).rejects.toThrow(/for good/);
  });

  type LinkJson = {
    url: string;
    link: {
      id: string;
      status: string;
      maxUses: number;
      useCount: number;
      expiresAt: number;
      stoppedBy: { username: string } | null;
    };
  };
  const makeLink = (who: Actor, maxUses: unknown, days: unknown) =>
    call("POST", "/admin/balance/invite-links", who, { maxUses, days });
  const tokenOf = (result: { json: never }) =>
    (result.json as LinkJson).url.split("/invite/")[1] ?? "";

  it("lets admins make 通用链接 for whoever has them, up to a number of people", async () => {
    const { admin, tester } = await openForTester();
    expect((await makeLink(tester, 5, 1)).status).toBe(403);
    for (const [maxUses, days] of [
      [0, 1],
      [1001, 1],
      [1.5, 1],
      [5, 3],
      ["5", 1],
    ])
      expect((await makeLink(admin, maxUses, days)).status).toBe(400);
    const made = await makeLink(admin, 2, 7);
    expect(made.status).toBe(200);
    const { url, link } = made.json as LinkJson;
    expect(url).toMatch(
      /^https:\/\/hb\.example\.com\/invite\/[A-Za-z0-9_-]{43}$/,
    );
    expect(link).toMatchObject({ status: "active", maxUses: 2, useCount: 0 });
    expect(link.expiresAt - Date.now()).toBeGreaterThan(
      7 * 86_400_000 - 60_000,
    );
    const token = tokenOf(made);

    // It names no one: a guest sees who made it; anyone may accept.
    expect((await call("GET", `/invites/${token}`)).json).toMatchObject({
      invite: {
        username: null,
        status: "pending",
        inviter: { username: admin.username },
      },
      viewer: null,
    });
    expect(
      code(await call("POST", `/invites/${token}/accept`, admin)).code,
    ).toBe("INVITE_OWN");
    expect(
      code(await call("POST", `/invites/${token}/accept`, tester)).code,
    ).toBe("INVITE_ALREADY_MEMBER");
    const first = await actor("first");
    const second = await actor("second");
    const third = await actor("third");
    expect(
      ((await call("GET", `/invites/${token}`, first)).json as InviteRead)
        .viewer,
    ).toMatchObject({ matches: true, member: false });
    expect((await call("POST", `/invites/${token}/accept`, first)).status).toBe(
      200,
    );
    // Twice is still one use.
    expect((await call("POST", `/invites/${token}/accept`, first)).status).toBe(
      200,
    );
    expect(
      (await call("POST", `/invites/${token}/accept`, second)).status,
    ).toBe(200);
    const full = await call("POST", `/invites/${token}/accept`, third);
    expect(code(full)).toMatchObject({
      code: "INVITE_USED_UP",
      message: "这条邀请链接的名额已经用完了。",
    });
    expect(
      ((await call("GET", `/invites/${token}`, third)).json as InviteRead)
        .invite.status,
    ).toBe("used_up");
    expect(
      (
        (await call("GET", `/invites/${token}`, first)).json as {
          viewer: { acceptedThis: boolean };
        }
      ).viewer.acceptedThis,
    ).toBe(true);
    expect((await call("GET", "/me/balance", second)).json).toMatchObject({
      access: { topup: true, invite: true },
    });

    // Admins see it with its uses, and whom it brought in.
    const links = await call("GET", "/admin/balance/invite-links", admin);
    expect((links.json as { items: unknown[] }).items[0]).toMatchObject({
      id: link.id,
      status: "used_up",
      useCount: 2,
      inviter: { username: admin.username },
      note: null,
    });
    expect(
      (await call("GET", "/admin/balance/invite-links", tester)).status,
    ).toBe(403);
    const members = (
      (await call("GET", "/admin/balance/members", admin)).json as {
        items: { id: string; viaLink: boolean; invitedBy: unknown }[];
      }
    ).items;
    expect(members.find((item) => item.id === first.id)).toMatchObject({
      viaLink: true,
      invitedBy: { username: admin.username },
    });
    expect(members.find((item) => item.id === tester.id)?.viaLink).toBe(false);
    expect(
      (await call("GET", `/admin/balance/users/${second.id}`, admin)).json,
    ).toMatchObject({ member: { viaLink: true } });
    // Not among the links for a username, the admin's own or anyone's.
    for (const path of ["/me/balance/invites", "/admin/balance/invites"])
      expect(
        (
          (await call("GET", path, admin)).json as { items: { id: string }[] }
        ).items.map((item) => item.id),
      ).not.toContain(link.id);
    // Used up: nothing to stop.
    expect(
      code(
        await call(
          "POST",
          `/admin/balance/invite-links/${link.id}/stop`,
          admin,
        ),
      ).code,
    ).toBe("INVITE_LINK_ENDED");
  });

  it("stops a 通用链接 (who is in stays in), and lets it expire", async () => {
    const { admin, tester } = await openForTester();
    const made = await makeLink(admin, 10, 1);
    const { link } = made.json as LinkJson;
    const token = tokenOf(made);
    const early = await actor("early");
    const late = await actor("late");
    expect((await call("POST", `/invites/${token}/accept`, early)).status).toBe(
      200,
    );
    const stopPath = `/admin/balance/invite-links/${link.id}/stop`;
    expect((await call("POST", stopPath, tester)).status).toBe(403);
    const stopped = await call("POST", stopPath, admin);
    expect(stopped.status).toBe(200);
    expect((stopped.json as LinkJson).link).toMatchObject({
      status: "stopped",
      useCount: 1,
      stoppedBy: { username: admin.username },
    });
    expect((await call("POST", stopPath, admin)).status).toBe(200);
    expect(
      code(await call("POST", `/invites/${token}/accept`, late)),
    ).toMatchObject({
      code: "INVITE_STOPPED",
      message: "这条邀请链接已经停用。",
    });
    expect(
      ((await call("GET", `/invites/${token}`, late)).json as InviteRead).invite
        .status,
    ).toBe("stopped");
    expect((await call("GET", "/me/balance", early)).json).toMatchObject({
      access: { topup: true },
    });

    const next = await makeLink(admin, 10, 1);
    const nextId = (next.json as LinkJson).link.id;
    vi.spyOn(Date, "now").mockReturnValue(Date.now() + 86_400_001);
    expect(
      (await call("POST", `/invites/${tokenOf(next)}/accept`, late)).status,
    ).toBe(410);
    expect(
      (
        (await call("GET", `/invites/${tokenOf(next)}`, late))
          .json as InviteRead
      ).invite.status,
    ).toBe("expired");
    expect(
      code(
        await call("POST", `/admin/balance/invite-links/${nextId}/stop`, admin),
      ).code,
    ).toBe("INVITE_LINK_ENDED");
  });

  it("makes a 通用链接 for good, for anyone, in another's name, with a 附言", async () => {
    const { admin } = await openForTester();
    const partner = await actor("partner");
    const make = (input: Record<string, unknown>) =>
      call("POST", "/admin/balance/invite-links", admin, {
        maxUses: null,
        days: null,
        ...input,
      });
    expect(code(await make({ inviterUsername: "nobody-here" }))).toMatchObject({
      code: "INVITER_NOT_FOUND",
      message: "@nobody-here 还没来过本站",
    });
    for (const note of ["字".repeat(101), "响\u0007铃"])
      expect((await make({ note })).status).toBe(400);
    expect(
      (
        await call("POST", "/admin/balance/invite-links", admin, {
          maxUses: null,
        })
      ).status,
    ).toBe(400);
    const made = await make({
      inviterUsername: `@${partner.username.toUpperCase()}`,
      note: "  example.com 的用户\r\n在这里开通  ",
    });
    expect(made.status).toBe(200);
    const { link } = made.json as LinkJson;
    expect(link).toMatchObject({
      status: "active",
      maxUses: null,
      expiresAt: null,
      inviter: { username: partner.username },
      note: "example.com 的用户\n在这里开通",
    });
    const token = tokenOf(made);
    expect((await call("GET", `/invites/${token}`)).json).toMatchObject({
      invite: {
        username: null,
        status: "pending",
        expiresAt: null,
        inviter: { username: partner.username },
        note: "example.com 的用户\n在这里开通",
      },
    });
    // In the partner's name: theirs to hand out, not to take.
    expect(
      code(await call("POST", `/invites/${token}/accept`, partner)),
    ).toMatchObject({
      code: "INVITE_OWN",
      message: "这是以你的名义生成的通用链接，发给要邀请的人就好。",
    });
    for (const name of ["one", "two", "three"])
      expect(
        (await call("POST", `/invites/${token}/accept`, await actor(name)))
          .status,
      ).toBe(200);
    // A year on, it still takes anyone.
    vi.spyOn(Date, "now").mockReturnValue(Date.now() + 400 * 86_400_000);
    const later = await actor("later");
    expect((await call("POST", `/invites/${token}/accept`, later)).status).toBe(
      200,
    );
    const listed = (
      (await call("GET", "/admin/balance/invite-links", admin)).json as {
        items: { id: string; status: string; useCount: number }[];
      }
    ).items.find((item) => item.id === link.id);
    expect(listed).toMatchObject({ status: "active", useCount: 4 });
    expect(
      (
        (await call("GET", "/admin/balance/members", admin)).json as {
          items: { id: string; viaLink: boolean; invitedBy: unknown }[];
        }
      ).items.find((item) => item.id === later.id),
    ).toMatchObject({
      viaLink: true,
      invitedBy: { username: partner.username },
    });
    // Not in the partner's own invite dialog: the link is the admin's.
    expect(
      (
        (await call("GET", "/me/balance/invites", partner)).json as {
          items: unknown[];
        }
      ).items,
    ).toHaveLength(0);
    // Only a 通用链接 is for good or has a 附言.
    await expect(
      env.DB.prepare(
        "INSERT INTO balance_invites (id,token_hash,inviter_user_id,invitee_username,created_at,expires_at) VALUES (?,?,?,?,?,NULL)",
      )
        .bind(crypto.randomUUID(), "a".repeat(64), admin.id, "someone", 1)
        .run(),
    ).rejects.toThrow();
    await expect(
      env.DB.prepare("UPDATE balance_invites SET note='改' WHERE id=?")
        .bind(link.id)
        .run(),
    ).rejects.toThrow(/fixed/);
  });

  it("holds a 通用链接 to its uses and its cap in the database too", async () => {
    const { admin } = await openForTester();
    const made = await makeLink(admin, 1, 1);
    const linkId = (made.json as LinkJson).link.id;
    const someone = await actor("someone");
    const join = (userId: string) =>
      env.DB.prepare(
        "INSERT INTO balance_members (user_id,invited_by_user_id,invite_id,created_at) VALUES (?,?,?,?)",
      )
        .bind(userId, admin.id, linkId, Date.now())
        .run();
    // A member for each use counted, and no more uses than it allows.
    await expect(join(someone.id)).rejects.toThrow(/accepted/);
    await expect(
      env.DB.prepare("UPDATE balance_invites SET use_count=2 WHERE id=?")
        .bind(linkId)
        .run(),
    ).rejects.toThrow();
    await env.DB.prepare(
      "UPDATE balance_invites SET use_count=use_count+1 WHERE id=?",
    )
      .bind(linkId)
      .run();
    await join(someone.id);
    await expect(join((await actor("extra")).id)).rejects.toThrow(/accepted/);
    await expect(
      env.DB.prepare("UPDATE balance_invites SET max_uses=5 WHERE id=?")
        .bind(linkId)
        .run(),
    ).rejects.toThrow(/fixed/);
    await env.DB.prepare(
      "UPDATE balance_invites SET stopped_at=?,stopped_by_user_id=? WHERE id=?",
    )
      .bind(Date.now(), admin.id, linkId)
      .run();
    await expect(
      env.DB.prepare(
        "UPDATE balance_invites SET stopped_at=NULL,stopped_by_user_id=NULL WHERE id=?",
      )
        .bind(linkId)
        .run(),
    ).rejects.toThrow(/stopped once/);
  });

  type EndedRead = {
    invite: { status: string };
    viewer: { acceptedThis: boolean; ended: boolean; member: boolean };
  };
  type EndJson = { member: null; ended: { at: number; reason: string } };
  const ENDED =
    "你的🐟额 PLUS 已经取消，要站长按你的用户名重新邀请才能再开通。";
  const cancel = (who: Actor, userId: string, reason: unknown) =>
    call("POST", `/admin/balance/users/${userId}/cancel-plus`, who, { reason });
  const accept = (token: string, who: Actor) =>
    call("POST", `/invites/${token}/accept`, who);
  const readAs = async (token: string, who: Actor) =>
    (await call("GET", `/invites/${token}`, who)).json as EndedRead;

  it("cancels someone's PLUS for a reason they read, and only a new invitation of the 站长's gives it back", async () => {
    const { admin, tester, settingsVersion } = await openForTester();
    const friend = await actor("friend");
    const guest = await actor("guest");
    const old = tokenOf(await make(admin, friend.username));
    const unused = tokenOf(await make(admin, friend.username));
    expect((await accept(old, friend)).status).toBe(200);
    const theirs = tokenOf(await make(friend, guest.username));

    expect((await cancel(tester, friend.id, "转账太多")).status).toBe(403);
    for (const reason of ["  ", "字".repeat(201), undefined])
      expect((await cancel(admin, friend.id, reason)).status).toBe(400);
    expect((await call("GET", "/me/balance", friend)).json).toMatchObject({
      plus: { plus: true, ended: null },
    });
    const made = await cancel(admin, friend.id, " 转账太多 ");
    expect(made.status).toBe(200);
    expect(made.json).toEqual({
      member: null,
      ended: {
        at: expect.any(Number),
        reason: "转账太多",
        by: expect.objectContaining({ username: admin.username }),
      },
    });
    const { ended } = made.json as EndJson;
    // Pressed twice, or in another tab: the end there is, as it was written.
    expect((await cancel(admin, friend.id, "别的原因")).json).toEqual(
      made.json,
    );

    // Theirs to read, though 🐟额 never had a record of them; no one else's.
    expect((await call("GET", "/session", friend)).json).toMatchObject({
      user: { balance: true, balancePlus: false },
    });
    expect((await call("GET", "/me/balance", friend)).json).toMatchObject({
      access: { topup: false, invite: false, transfer: false },
      plus: {
        plus: false,
        since: null,
        features: null,
        ended: { at: ended.at, reason: "转账太多" },
      },
    });
    expect(
      (
        await call(
          "GET",
          `/me/balance/invites/preview?username=${friend.username}`,
          tester,
        )
      ).json,
    ).toEqual({
      user: expect.objectContaining({ username: friend.username }),
      self: false,
      member: false,
    });
    expect(
      (await call("GET", `/admin/balance/users/${friend.id}`, admin)).json,
    ).toMatchObject({
      member: null,
      plusEnd: { at: ended.at, reason: "转账太多" },
      plusOwner: false,
    });
    expect(
      (
        (await call("GET", "/admin/balance/members", admin)).json as {
          items: { id: string }[];
        }
      ).items.map((item) => item.id),
    ).not.toContain(friend.id);

    // No 转入 while it is not open to all, and no inviting; what they had
    // sent is stopped, in both lists.
    expect(
      code(
        await call("POST", "/me/balance/topups", friend, {
          requestId: crypto.randomUUID(),
          settingsVersion,
          by: "debit",
          amount: "10.00",
        }),
      ).code,
    ).toBe("BALANCE_NOT_INVITED");
    expect(code(await make(friend, guest.username)).code).toBe(
      "BALANCE_NOT_INVITED",
    );
    expect((await readAs(theirs, guest)).invite.status).toBe("stopped");
    expect(code(await accept(theirs, guest))).toMatchObject({
      code: "INVITE_STOPPED",
      message: "这条邀请链接已经停用。",
    });
    const listed = async (path: string, who: Actor) =>
      (
        (await call("GET", path, who)).json as {
          items: { username: string; status: string }[];
        }
      ).items.find((item) => item.username === guest.username)?.status;
    expect(await listed("/admin/balance/invites", admin)).toBe("stopped");
    expect(await listed("/me/balance/invites", friend)).toBe("stopped");

    // The one they came by, another old one, a friend's and a 通用链接.
    expect((await readAs(old, friend)).viewer).toMatchObject({
      acceptedThis: false,
      ended: true,
      member: false,
    });
    expect(code(await accept(old, friend)).code).toBe("INVITE_USED");
    const fromTester = tokenOf(await make(tester, friend.username));
    const open = await makeLink(admin, 5, 1);
    for (const token of [unused, fromTester, tokenOf(open)]) {
      expect((await readAs(token, friend)).viewer.ended).toBe(true);
      const refused = await accept(token, friend);
      expect(refused.status).toBe(403);
      expect(code(refused)).toMatchObject({
        code: "PLUS_ENDED",
        message: ENDED,
      });
    }
    // Nothing was taken by it, and the 通用链接 still takes others.
    const uses = () =>
      env.DB.prepare("SELECT use_count FROM balance_invites WHERE id=?")
        .bind((open.json as LinkJson).link.id)
        .first("use_count");
    expect(await uses()).toBe(0);
    expect((await readAs(tokenOf(open), guest)).viewer.ended).toBe(false);
    expect((await accept(tokenOf(open), guest)).status).toBe(200);
    expect(await uses()).toBe(1);
    // One for someone else is not theirs to be told about.
    const other = tokenOf(await make(tester, (await actor("other")).username));
    expect((await readAs(other, friend)).viewer.ended).toBe(false);
    expect(code(await accept(other, friend)).code).toBe("INVITE_WRONG_ACCOUNT");

    // The 站长 invites them again: all of it is back, but the old links.
    const again = tokenOf(await make(admin, friend.username));
    expect((await readAs(again, friend)).viewer.ended).toBe(false);
    expect((await accept(again, friend)).status).toBe(200);
    expect((await accept(again, friend)).status).toBe(200);
    expect((await readAs(again, friend)).viewer).toMatchObject({
      acceptedThis: true,
      ended: false,
    });
    expect((await call("GET", "/me/balance", friend)).json).toMatchObject({
      access: { topup: true, invite: true },
      plus: { plus: true, ended: null },
    });
    expect(code(await accept(theirs, guest)).code).toBe("INVITE_STOPPED");
    const fresh = tokenOf(
      await make(friend, (await actor("newcomer")).username),
    );
    expect((await call("GET", `/invites/${fresh}`)).json).toMatchObject({
      invite: { status: "pending" },
    });
    // And cancelled once more, it is a new end.
    expect((await cancel(admin, friend.id, "又来")).json).toMatchObject({
      ended: { reason: "又来" },
    });
  });

  it("keeps 已过期 for a link that was over before its sender's PLUS was cancelled", async () => {
    const { admin, tester } = await openForTester();
    const friend = await actor("friend");
    const token = tokenOf(await make(tester, friend.username));
    vi.spyOn(Date, "now").mockReturnValue(Date.now() + 86_400_001);
    expect((await cancel(admin, tester.id, "测试")).status).toBe(200);
    expect((await readAs(token, friend)).invite.status).toBe("expired");
    expect(code(await accept(token, friend)).code).toBe("INVITE_EXPIRED");
  });

  it("leaves a cancelled person's place in a 通用链接 taken", async () => {
    const { admin } = await openForTester();
    const made = await makeLink(admin, 2, 7);
    const token = tokenOf(made);
    const [first, second, third] = [
      await actor("first"),
      await actor("second"),
      await actor("third"),
    ];
    expect((await accept(token, first)).status).toBe(200);
    expect((await cancel(admin, first.id, "测试")).status).toBe(200);
    expect(code(await accept(token, first)).code).toBe("PLUS_ENDED");
    // One place is left, and two press for it at once.
    const pressed = await Promise.all([
      accept(token, second),
      accept(token, third),
    ]);
    expect(pressed.map((result) => result.status).sort()).toEqual([200, 409]);
    const late = pressed.find((result) => result.status === 409);
    expect(late && code(late).code).toBe("INVITE_USED_UP");
    expect(
      (
        (await call("GET", "/admin/balance/invite-links", admin)).json as {
          items: { status: string; useCount: number }[];
        }
      ).items[0],
    ).toMatchObject({ status: "used_up", useCount: 2 });
  });

  it("does not cancel what the 站长 has anyway, nor what was never opened", async () => {
    const { admin } = await openForTester();
    expect(code(await cancel(admin, admin.id, "测试"))).toMatchObject({
      code: "PLUS_OWNER",
      message: "站长一直有🐟额 PLUS，不能取消。",
    });
    expect(
      (await call("GET", `/admin/balance/users/${admin.id}`, admin)).json,
    ).toMatchObject({ plusOwner: true, plusEnd: null });
    const stranger = await actor("stranger");
    const never = await cancel(admin, stranger.id, "测试");
    expect(never.status).toBe(404);
    expect(code(never)).toMatchObject({
      code: "PLUS_NOT_MEMBER",
      message: "这个人没有开通🐟额 PLUS。",
    });
    // The database says so too: an end is of a membership there is, kept.
    await expect(
      env.DB.prepare(
        "INSERT INTO balance_member_ends (id,user_id,since,actor_user_id,reason,created_at) VALUES (?,?,1,?,'测试',2)",
      )
        .bind(crypto.randomUUID(), stranger.id, admin.id)
        .run(),
    ).rejects.toThrow(/only a membership/);
  });
});

// docs/topup-open-design.md: one switch, off until an admin turns it on.
describe("转入对所有人开放", () => {
  type Settings = {
    version: number;
    topupEnabled: boolean;
    withdrawEnabled: boolean;
    topupFeePercent: number;
    withdrawFeePercent: number;
    withdrawMaxMinor: number;
    topupOpenEnabled: boolean;
  };
  type Feature = { name: string; text: string };
  type Plus = {
    plus: boolean;
    owner: boolean;
    topupOpen: boolean;
    features: Feature[] | null;
    featureCount: number;
  };
  const PLUS_WITHOUT_TOPUP = [
    "转账",
    "开放接口",
    "三方积分",
    "代码判定红包",
    "打赏卡",
    "🐟额打赏",
    "邀请",
  ];

  const readSettings = async (admin: Actor) =>
    (
      (await call("GET", "/admin/balance/settings", admin)).json as {
        settings: Settings;
      }
    ).settings;
  /** The admin saves the 🐟额 settings as they are, but for `change`. */
  async function save(
    admin: Actor,
    change: Partial<Omit<Settings, "version">>,
  ) {
    const now = await readSettings(admin);
    const saved = await call("PATCH", "/admin/balance/settings", admin, {
      expectedVersion: now.version,
      topupEnabled: now.topupEnabled,
      withdrawEnabled: now.withdrawEnabled,
      topupFeePercent: now.topupFeePercent,
      withdrawFeePercent: now.withdrawFeePercent,
      withdrawMaxMinor: now.withdrawMaxMinor,
      ...change,
    });
    expect(saved.status).toBe(200);
    return (saved.json as { settings: Settings }).settings;
  }
  const start = (
    who: Actor,
    settingsVersion: number,
    amount = "10",
    requestId = crypto.randomUUID(),
  ) =>
    call("POST", "/me/balance/topups", who, {
      requestId,
      settingsVersion,
      by: "debit",
      amount,
    });
  const error = (result: { json: never }) =>
    (result.json as { error: { code: string; message: string } }).error;
  const user = async (who: Actor) =>
    (
      (await call("GET", "/session", who)).json as {
        user: {
          balance: boolean;
          balancePlus: boolean;
          balanceTopupOpen: boolean;
        };
      }
    ).user;
  const plusOn = async (path: string, who: Actor) =>
    ((await call("GET", path, who)).json as { plus: Plus }).plus;
  const names = (features: Feature[] | null) =>
    features?.map((feature) => feature.name);

  afterEach(async () => {
    // The settings row outlives a test: the next one starts with it off.
    await env.DB.prepare(
      "UPDATE balance_settings SET topup_open_enabled=0 WHERE id='global'",
    ).run();
  });

  it("starts off, and only an admin turns it on, by version and on the record", async () => {
    const { admin, settingsVersion } = await openForTester();
    const outsider = await actor("outsider");
    expect(await readSettings(admin)).toMatchObject({
      version: settingsVersion,
      topupOpenEnabled: false,
    });
    expect(await user(outsider)).toMatchObject({
      balance: false,
      balanceTopupOpen: false,
    });
    expect((await call("GET", "/me/balance", outsider)).status).toBe(404);
    const refused = await start(outsider, settingsVersion);
    expect(refused.status).toBe(403);
    expect(error(refused)).toEqual({
      code: "BALANCE_NOT_INVITED",
      message: "开通🐟额 PLUS 才能转入。",
    });

    const next = {
      expectedVersion: settingsVersion,
      topupEnabled: true,
      withdrawEnabled: false,
      topupFeePercent: 12,
      withdrawFeePercent: 12,
      withdrawMaxMinor: 100_000,
      topupOpenEnabled: true,
    };
    expect(
      (await call("PATCH", "/admin/balance/settings", outsider, next)).status,
    ).toBe(403);
    expect(await readSettings(admin)).toMatchObject({
      version: settingsVersion,
      topupOpenEnabled: false,
    });
    const saved = await call("PATCH", "/admin/balance/settings", admin, next);
    expect(saved.json).toMatchObject({
      settings: { version: settingsVersion + 1, topupOpenEnabled: true },
    });
    const read = await call("GET", "/admin/balance/settings", admin);
    expect(
      (
        read.json as {
          recentChanges: {
            nextVersion: number;
            previous: Record<string, unknown>;
            next: Record<string, unknown>;
          }[];
        }
      ).recentChanges[0],
    ).toMatchObject({
      nextVersion: settingsVersion + 1,
      previous: { topupOpenEnabled: false },
      next: { topupOpenEnabled: true },
    });
    // 操作记录 tells the two sides of it, and of the switch 0078 added.
    const audit = await call(
      "GET",
      "/admin/audit?type=balance_settings",
      admin,
    );
    expect(
      (
        audit.json as {
          items: {
            before: Record<string, unknown>;
            after: Record<string, unknown>;
          }[];
        }
      ).items[0],
    ).toMatchObject({
      before: { topupOpenEnabled: false, creditVerifyEnabled: false },
      after: { topupOpenEnabled: true, creditVerifyEnabled: false },
    });
    // Saved without it (a page from before the switch): left as it is, and
    // nothing changed is no new version.
    const { topupOpenEnabled: _left, ...older } = next;
    const kept = await call("PATCH", "/admin/balance/settings", admin, {
      ...older,
      expectedVersion: settingsVersion + 1,
    });
    expect(kept.json).toMatchObject({
      settings: { version: settingsVersion + 1, topupOpenEnabled: true },
    });
  });

  it("gives 🐟额 and 转入 to anyone signed in while on, without opening PLUS for them", async () => {
    const { admin, credit } = await openForTester();
    const { version } = await save(admin, { topupOpenEnabled: true });
    const outsider = await actor("outsider");
    expect(await user(outsider)).toMatchObject({
      balance: true,
      balancePlus: false,
      balanceTopupOpen: true,
    });
    const page = await call("GET", "/me/balance", outsider);
    expect(page.status).toBe(200);
    expect(page.json).toMatchObject({
      account: { availableMinor: 0, lockedMinor: 0 },
      access: { topup: true, invite: false, owner: false, transfer: false },
      plus: { plus: false, topupOpen: true, features: null, featureCount: 7 },
      items: [],
    });
    // 我的打赏's bubble reads the same switch.
    expect(await plusOn("/me/tips", outsider)).toMatchObject({
      plus: false,
      topupOpen: true,
      features: null,
      featureCount: 7,
    });

    const started = await start(outsider, version, "100");
    expect(started.status).toBe(200);
    const { topup, cashierUrl } = started.json as TopupJson;
    expect(topup).toMatchObject({
      status: "pending",
      debitMinor: 10_000,
      creditMinor: 8800,
    });
    expect(cashierUrl).toMatch(
      /^https:\/\/credit\.linux\.do\/paying\?order_no=/,
    );
    credit.pay(topup.businessNo);
    const checked = await call(
      "POST",
      `/me/balance/topups/${topup.id}/check`,
      outsider,
    );
    expect((checked.json as TopupJson).topup.status).toBe("credited");
    expect((await call("GET", "/me/balance", outsider)).json).toMatchObject({
      account: { availableMinor: 8800, lockedMinor: 0 },
      items: [{ type: "topup", topup: { id: topup.id, status: "credited" } }],
    });
    // Nothing written about PLUS: the admin sees a 转入 with no one behind it.
    expect(
      await env.DB.prepare(
        "SELECT COUNT(*) AS count FROM balance_members WHERE user_id=?",
      )
        .bind(outsider.id)
        .first("count"),
    ).toBe(0);
    const detail = await call(
      "GET",
      `/admin/balance/topups/${topup.id}`,
      admin,
    );
    expect(detail.status).toBe(200);
    expect((detail.json as { member: unknown }).member).toBeNull();
    // Inviting stays PLUS's.
    const invite = await call("POST", "/me/balance/invites", outsider, {
      username: "someone",
    });
    expect(invite.status).toBe(403);
    expect(error(invite).code).toBe("BALANCE_NOT_INVITED");
  });

  it("keeps every other limit on 转入 while on: the range, 30 an hour, the 站长, 转入 paused", async () => {
    const { admin } = await openForTester();
    const { version } = await save(admin, { topupOpenEnabled: true });
    const outsider = await actor("outsider");
    for (const amount of ["0.99", "2000.01"]) {
      const out = await start(outsider, version, amount);
      expect(out.status).toBe(400);
      expect(error(out).code).toBe("BALANCE_TOPUP_RANGE");
    }
    // Let in like everyone, and still turned away: Credit will not let the
    // platform app's owner pay themselves.
    expect((await call("GET", "/me/balance", admin)).json).toMatchObject({
      access: { topup: true, owner: true },
    });
    const owner = await start(admin, version);
    expect(owner.status).toBe(403);
    expect(error(owner).code).toBe("BALANCE_SELF");
    await env.DB.prepare(
      `INSERT INTO balance_topups (id,user_id,merchant_id,client_id,credential_version,business_no,debit_minor,fee_minor,credit_minor,fee_percent,settings_version,order_name,return_url,status,request_id,request_digest,created_at,updated_at)
      SELECT lower(hex(randomblob(4))||'-'||hex(randomblob(2))||'-'||hex(randomblob(2))||'-'||hex(randomblob(2))||'-'||hex(randomblob(6))),?,id,client_id,1,'hb.lafi.sh_in_'||lower(hex(randomblob(16))),100,12,88,12,1,'x','x','unpaid',lower(hex(randomblob(16))),'d',?,?
      FROM merchants, (WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i+1 FROM n WHERE i<30) SELECT i FROM n)
      WHERE kind='platform' AND usage_status='current'`,
    )
      .bind(outsider.id, Date.now(), Date.now())
      .run();
    const often = await start(outsider, version);
    expect(often.status).toBe(429);
    expect(error(often).code).toBe("BALANCE_TOPUP_TOO_FREQUENT");
    // The 转入 switch still stops everyone.
    const paused = await save(admin, { topupEnabled: false });
    const stopped = await start(await actor("late"), paused.version);
    expect(stopped.status).toBe(409);
    expect(error(stopped)).toEqual({
      code: "BALANCE_TOPUP_PAUSED",
      message: "转入暂停",
    });
  });

  it("takes 转入 out of what PLUS adds while on, in the bubble and on the invitation's page", async () => {
    const { admin, tester } = await openForTester();
    const friend = await actor("friend");
    const made = await call("POST", "/me/balance/invites", tester, {
      username: friend.username,
    });
    const token = (made.json as { url: string }).url.split("/invite/")[1] ?? "";
    const invitation = async () =>
      names(
        (
          (await call("GET", `/invites/${token}`)).json as {
            features: Feature[];
          }
        ).features,
      );
    // Off: 转入 is the first of PLUS's eight.
    expect(await invitation()).toEqual(["转入", ...PLUS_WITHOUT_TOPUP]);
    expect(await plusOn("/me/balance", tester)).toMatchObject({
      topupOpen: false,
      featureCount: 8,
    });

    await save(admin, { topupOpenEnabled: true });
    expect(await invitation()).toEqual(PLUS_WITHOUT_TOPUP);
    for (const path of ["/me/balance", "/me/tips"]) {
      const member = await plusOn(path, tester);
      expect(member).toMatchObject({
        plus: true,
        owner: false,
        topupOpen: true,
        featureCount: 7,
      });
      expect(names(member.features)).toEqual(PLUS_WITHOUT_TOPUP);
    }
    // The 站长 cannot 转入 either way: their own first line stays.
    const owner = await plusOn("/me/balance", admin);
    expect(owner).toMatchObject({ plus: true, owner: true, topupOpen: true });
    expect(names(owner.features)).toEqual([
      "补加和扣回",
      ...PLUS_WITHOUT_TOPUP,
    ]);
    expect(owner.features?.[0]).toEqual({
      name: "补加和扣回",
      text: "给自己记🐟",
    });
  });

  it("turned off again: no new 转入 without PLUS, and what was made goes on as it was", async () => {
    const { admin, credit } = await openForTester();
    const on = await save(admin, {
      topupOpenEnabled: true,
      withdrawEnabled: true,
    });
    const outsider = await actor("outsider");
    const requestId = crypto.randomUUID();
    const first = await start(outsider, on.version, "100", requestId);
    expect(first.status).toBe(200);
    const made = first.json as TopupJson;
    expect(made.cashierUrl).not.toBeNull();

    const off = await save(admin, { topupOpenEnabled: false });
    const refused = await start(outsider, off.version, "100");
    expect(refused.status).toBe(403);
    expect(error(refused)).toEqual({
      code: "BALANCE_NOT_INVITED",
      message: "开通🐟额 PLUS 才能转入。",
    });
    // The same request again (its answer was lost): the 转入 already made.
    const again = await start(outsider, on.version, "100", requestId);
    expect(again.status).toBe(200);
    expect(again.json as TopupJson).toMatchObject({
      topup: { id: made.topup.id, status: "pending" },
      cashierUrl: made.cashierUrl,
    });
    expect(credit.orders.size).toBe(1);
    const changed = await start(outsider, on.version, "101", requestId);
    expect(changed.status).toBe(409);
    expect(error(changed).code).toBe("TOPUP_REQUEST_REUSED");
    // Only their own: someone else with that request id gets nothing of it.
    const other = await actor("other");
    const borrowed = await start(other, on.version, "100", requestId);
    expect(borrowed.status).toBe(403);
    expect(error(borrowed).code).toBe("BALANCE_NOT_INVITED");
    expect(JSON.stringify(borrowed.json)).not.toContain(made.topup.id);

    // A 转入 made, even unpaid, keeps 🐟额 there; with nothing at all it is gone.
    expect(await user(outsider)).toMatchObject({
      balance: true,
      balanceTopupOpen: false,
    });
    expect(await user(other)).toMatchObject({
      balance: false,
      balanceTopupOpen: false,
    });
    expect((await call("GET", "/me/balance", other)).status).toBe(404);

    // 去 Credit 站确认 and the arrival never ask who may 转入.
    const paid = await call(
      "POST",
      `/me/balance/topups/${made.topup.id}/pay`,
      outsider,
    );
    expect(paid.status).toBe(200);
    expect((paid.json as TopupJson).cashierUrl).toBe(made.cashierUrl);
    credit.pay(made.topup.businessNo);
    const checked = await call(
      "POST",
      `/me/balance/topups/${made.topup.id}/check`,
      outsider,
    );
    expect((checked.json as TopupJson).topup.status).toBe("credited");
    const page = await call("GET", "/me/balance", outsider);
    expect(page.status).toBe(200);
    expect(page.json).toMatchObject({
      account: { availableMinor: 8800, lockedMinor: 0 },
      access: { topup: false, invite: false, transfer: false },
      plus: { plus: false, topupOpen: false, features: null, featureCount: 8 },
    });
    // 转出 as before.
    const out = await call("POST", "/me/balance/withdrawals", outsider, {
      requestId: crypto.randomUUID(),
      settingsVersion: off.version,
      by: "debit",
      amount: "10.00",
    });
    expect(out.status).toBe(200);
    expect(out.json).toMatchObject({
      withdrawal: { status: "sending", debitMinor: 1000 },
    });
    expect((await call("GET", "/me/balance", outsider)).json).toMatchObject({
      account: { availableMinor: 7800, lockedMinor: 1000 },
    });
  });

  it("reads the switch with who may enter, in one statement and by primary key", async () => {
    const { admin } = await openForTester();
    await save(admin, { topupOpenEnabled: true });
    const outsider = await actor("outsider");
    let seen: { sql: string; params: unknown[] }[] = [];
    const prepare = env.DB.prepare.bind(env.DB);
    const spy = vi
      .spyOn(env.DB, "prepare")
      .mockImplementation((sql: string) => {
        const entry = { sql, params: [] as unknown[] };
        seen.push(entry);
        const statement = prepare(sql);
        const bind = statement.bind.bind(statement);
        statement.bind = (...values: unknown[]) => {
          entry.params = values;
          return bind(...values);
        };
        return statement;
      });
    /** The statements on the settings row while this is read. */
    const readsOf = async (path: string) => {
      seen = [];
      const { json } = await call("GET", path, outsider);
      return {
        json,
        reads: seen.filter(({ sql }) => /\bbalance_settings\b/.test(sql)),
      };
    };
    const session = await readsOf("/session");
    const tips = await readsOf("/me/tips");
    spy.mockRestore();
    expect(session.json).toMatchObject({
      user: { balance: true, balanceTopupOpen: true },
    });
    // /session reads the switch nowhere else.
    expect(session.reads).toHaveLength(1);
    // 我的打赏 reads the settings anyway: its bubble goes by the same row.
    expect(tips.json).toMatchObject({ plus: { topupOpen: true } });
    expect(tips.reads).toHaveLength(1);
    const [access] = session.reads;
    if (!access) throw new Error("No statement read the switch");
    expect(access.sql).toMatch(/\bbalance_members\b/);
    const plan = await env.DB.prepare(`EXPLAIN QUERY PLAN ${access.sql}`)
      .bind(...access.params)
      .all<{ detail: string }>();
    const details = plan.results.map(({ detail }) => detail);
    // No table read whole (the statement has no FROM of its own).
    expect(
      details.filter((detail) => /^SCAN (?!CONSTANT ROW$)/.test(detail)),
    ).toEqual([]);
    expect(details).toContainEqual(
      expect.stringMatching(/^SEARCH balance_settings USING .*\(id=\?\)$/),
    );
  });
});

/** Another admin for reading, alongside the current ones. */
async function adminActor() {
  const admin = await actor("reader");
  admins = [...admins, admin.externalId];
  return admin;
}
