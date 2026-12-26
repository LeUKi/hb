// 打赏 (docs/tip-design.md): 打赏卡 made and kept by their owner, shown to
// anyone, and tips through them — at Credit 站 into the owner's 商户 (an
// order this site makes and checks), or from 🐟额 as a 转账.
import {
  createExecutionContext,
  env,
  waitOnExecutionContext,
} from "cloudflare:test";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { app } from "../src/app";
import { createDb } from "../src/db/client";
import {
  merchantCredentials,
  merchants,
  sessions,
  users,
} from "../src/db/schema";
import type { ApiBindings } from "../src/env";
import { epaySignature } from "../src/payments/real-protocol";
import { encryptString, sha256Hex } from "../src/security/crypto";
import { adminStopCard } from "../src/tips/cards";
import { TIP_PALETTES } from "../src/tips/palettes";
import { recentTipsByCard, sweepTips } from "../src/tips/service";

const origin = "https://hb.example.com";
let CLIENT_ID = "hb_tip_platform_0";
const SECRET = "platform-secret-key";
const MERCHANT_SECRET = "friend-merchant-secret";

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
    770_000 + counter * 13 + Math.floor(Math.random() * 13),
  );
  const username = `${name}${counter}`;
  const token = crypto.randomUUID();
  const csrf = crypto.randomUUID();
  const now = new Date();
  await createDb(env.DB)
    .insert(users)
    .values({
      id,
      externalId,
      username,
      displayName: `${name}昵称`,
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
/** Cap's siteverify as this test wants it (the default stub answers 503). */
let capAnswer: ((token: string) => unknown) | null = null;
const bindings = () =>
  ({
    ...env,
    APP_ORIGIN: origin,
    APP_ENV: "production",
    LDC_NETWORK_MODE: "live",
    ADMIN_LINUX_DO_IDS: admins.join(","),
    ...(capAnswer
      ? {
          CAP: {
            fetch: async (_input: unknown, init?: RequestInit) => {
              const body = JSON.parse(String(init?.body ?? "{}")) as {
                response: string;
              };
              return Response.json(capAnswer?.(body.response));
            },
          } as unknown as Fetcher,
        }
      : {}),
  }) satisfies ApiBindings;

type Called = { status: number; json: never };

async function call(
  method: string,
  path: string,
  who?: Actor,
  body?: unknown,
): Promise<Called> {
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
  return {
    status: response.status,
    json: (await response.json().catch(() => null)) as never,
  };
}

const code = (result: Called) =>
  (result.json as { error: { code: string; message: string } }).error;

/** Credit 站's cashier and its order query, for any app with its secret. */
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
  const secrets = new Map<string, string>([[CLIENT_ID, SECRET]]);
  /** 业务号 asked about, in the order they were asked. */
  const queried: string[] = [];
  /** Set: new orders are turned down with this status. */
  let refusal: number | null = null;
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
      const form = Object.fromEntries(
        new URLSearchParams(String(init?.body ?? "")),
      );
      const { sign, sign_type: _signType, ...params } = form;
      const secret = secrets.get(params.pid ?? "");
      if (!secret || sign !== (await epaySignature(params, secret)))
        return json({ error_msg: "签名验证失败", data: null }, 401);
      if (refusal !== null)
        return json({ error_msg: "订单不能创建", data: null }, refusal);
      const existing = orders.get(params.out_trade_no ?? "");
      const order = existing ?? {
        pid: params.pid ?? "",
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
          Location: `https://credit.linux.do/paying?order_no=sealed-${order.tradeNo}`,
        },
      });
    }
    if (url.pathname === "/epay/api.php") {
      queried.push(url.searchParams.get("out_trade_no") ?? "");
      const pid = url.searchParams.get("pid") ?? "";
      if (!secrets.has(pid) || url.searchParams.get("key") !== secrets.get(pid))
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
    secrets,
    queried,
    refuse(status: number | null) {
      refusal = status;
    },
    pay(businessNo: string) {
      const order = orders.get(businessNo);
      if (!order) throw new Error("No such order");
      order.status = 1;
    },
  };
}

const businessNoOf = async (tipId: string) =>
  (
    await env.DB.prepare("SELECT business_no FROM tips WHERE id=?")
      .bind(tipId)
      .first<{ business_no: string }>()
  )?.business_no ?? "";

const tipRow = (tipId: string) =>
  env.DB.prepare(
    "SELECT status,flag,last_check_result AS lastCheck FROM tips WHERE id=?",
  )
    .bind(tipId)
    .first<{ status: string; flag: string | null; lastCheck: string | null }>();

/** `who`'s current LDC 商户, its credential checked (or not). */
async function merchantFor(
  who: Actor,
  credit: ReturnType<typeof fakeCredit>,
  options: { passed?: boolean } = {},
) {
  const id = crypto.randomUUID();
  const clientId = `friend_app_${id.slice(0, 8)}`;
  const now = Date.now();
  await createDb(env.DB).insert(merchants).values({
    id,
    authorId: who.id,
    clientId,
    mode: "real",
    label: "朋友的商户",
    requestId: crypto.randomUUID(),
    requestDigest: "test",
    createdAt: now,
    updatedAt: now,
  });
  await createDb(env.DB)
    .insert(merchantCredentials)
    .values({
      id: crypto.randomUUID(),
      merchantId: id,
      clientId,
      version: 1,
      ciphertext: await encryptString(
        MERCHANT_SECRET,
        env,
        `merchant:${id}:credential:1`,
      ),
      verificationStatus: options.passed === false ? "unverified" : "passed",
      verificationCheckedAt: now - 1,
      createdAt: now - 1,
    });
  credit.secrets.set(clientId, MERCHANT_SECRET);
  return { id, clientId };
}

/** The 站长 with 打赏 and 免密打赏 on (or not), an `owner` and a `fan`. */
async function open(
  options: { tipEnabled?: boolean; passwordFree?: boolean } = {},
) {
  const admin = await actor("admin");
  admins = [admin.externalId];
  const owner = await actor("owner");
  const fan = await actor("fan");
  const credit = fakeCredit();
  const saved = await call("PUT", "/admin/balance/platform-app", admin, {
    requestId: crypto.randomUUID(),
    label: "🐟额",
    clientId: CLIENT_ID,
    secret: SECRET,
  });
  expect(saved.status).toBe(200);
  const settings = await call("GET", "/admin/balance/settings", admin);
  const read = settings.json as { settings: { version: number } };
  const patched = await call("PATCH", "/admin/balance/settings", admin, {
    expectedVersion: read.settings.version,
    topupEnabled: false,
    withdrawEnabled: true,
    topupFeePercent: 12,
    withdrawFeePercent: 12,
    withdrawMaxMinor: 2000,
    transferEnabled: true,
    tipEnabled: options.tipEnabled ?? true,
    tipPasswordFreeEnabled: options.passwordFree ?? true,
  });
  expect(patched.status).toBe(200);
  return { admin, owner, fan, credit };
}

const cardInput = (patch: Record<string, unknown> = {}) => ({
  name: "个人页",
  style: "standard",
  palette: "lake",
  prompt: "觉得有用的话，请我喝杯咖啡",
  amounts: [
    { amount: "1", label: "" },
    { amount: "5", label: "咖啡" },
    { amount: "10", label: "" },
  ],
  defaultIndex: 1,
  allowOther: true,
  goal: null,
  showRecent: true,
  showTop: true,
  link: { kind: "none" },
  ...patch,
});

type CardJson = {
  card: { code: string; version: number; active: boolean; goal: unknown };
};

async function newCard(who: Actor, patch: Record<string, unknown> = {}) {
  const made = await call("POST", "/me/tips/cards", who, cardInput(patch));
  expect(made.status).toBe(200);
  return (made.json as CardJson).card;
}

type TipJson = {
  tip: { id: string; status: string; method: string; amountMinor: number };
  payUrl: string | null;
};

const tip = (
  card: { code: string; version: number },
  who: Actor | undefined,
  body: Record<string, unknown>,
) =>
  call("POST", `/tip/${card.code}`, who, {
    requestId: crypto.randomUUID(),
    cardVersion: card.version,
    amount: "5",
    method: "checkout",
    ...body,
  });

async function fund(admin: Actor, who: Actor, amount: string) {
  await env.DB.prepare(
    "INSERT INTO balance_members (user_id,created_at) VALUES (?,?)",
  )
    .bind(who.id, Date.now())
    .run();
  const added = await call(
    "POST",
    `/admin/balance/users/${who.id}/adjustments`,
    admin,
    {
      requestId: crypto.randomUUID(),
      direction: "add",
      amount,
      reason: "测试用",
    },
  );
  expect(added.status).toBe(200);
}

const available = async (userId: string) =>
  (
    await env.DB.prepare(
      "SELECT available_minor AS available FROM balance_accounts WHERE user_id=?",
    )
      .bind(userId)
      .first<{ available: number }>()
  )?.available ?? 0;

beforeEach(() => {
  CLIENT_ID = `hb_tip_platform_${crypto.randomUUID().slice(0, 8)}`;
  vi.spyOn(console, "info").mockImplementation(() => {});
  vi.spyOn(console, "warn").mockImplementation(() => {});
});

afterEach(async () => {
  vi.restoreAllMocks();
  admins = [];
  capAnswer = null;
  await env.DB.prepare(
    "UPDATE merchants SET usage_status='legacy' WHERE kind='platform'",
  ).run();
});

describe("打赏卡", () => {
  it("are made, changed and stopped by their owner; 3 switched on, 30 with PLUS", async () => {
    const { admin, owner } = await open();
    const first = await newCard(owner);
    expect(first.code).toMatch(/^[2-9a-zA-Z]{6}$/);
    await newCard(owner, { name: "帖子" });
    await newCard(owner, { name: "另一个帖子" });
    const fourth = await call("POST", "/me/tips/cards", owner, cardInput());
    expect(fourth.status).toBe(409);
    expect(code(fourth).code).toBe("TIP_CARDS_FULL");

    const stopped = await call(
      "POST",
      `/me/tips/cards/${first.code}/stop`,
      owner,
    );
    expect((stopped.json as CardJson).card.active).toBe(false);
    await newCard(owner, { name: "补上" });
    const restart = await call(
      "POST",
      `/me/tips/cards/${first.code}/start`,
      owner,
    );
    expect(code(restart).code).toBe("TIP_CARDS_FULL");

    await fund(admin, owner, "1.00");
    expect(
      (await call("POST", `/me/tips/cards/${first.code}/start`, owner)).status,
    ).toBe(200);
    const mine = (await call("GET", "/me/tips", owner)).json as {
      used: number;
      limit: number;
    };
    expect(mine).toMatchObject({ used: 4, limit: 30 });

    const changed = await call("PATCH", `/me/tips/cards/${first.code}`, owner, {
      ...cardInput({
        goal: "300",
        link: { kind: "topic", topicUrl: "https://linux.do/t/topic/3112382/5" },
      }),
      expectedVersion: first.version + 2,
    });
    expect(changed.status).toBe(200);
    const goal = (changed.json as CardJson & { card: { link: unknown } }).card;
    expect(goal.goal).toEqual({ amountMinor: 30000, reachedMinor: 0 });
    expect(goal.link).toEqual({
      kind: "topic",
      topicId: "3112382",
      title: null,
      url: "https://linux.do/t/3112382",
    });
    const stale = await call("PATCH", `/me/tips/cards/${first.code}`, owner, {
      ...cardInput(),
      expectedVersion: first.version,
    });
    expect(code(stale).code).toBe("TIP_CARD_CONFLICT");
    const simpleGoal = await call(
      "POST",
      "/me/tips/cards",
      owner,
      cardInput({ style: "simple", goal: "10" }),
    );
    expect(simpleGoal.status).toBe(400);
  });

  it("all stay on once PLUS is cancelled, and no other is switched on while over 3", async () => {
    const { admin, owner, fan } = await open();
    await fund(admin, owner, "1.00");
    await fund(admin, fan, "20.00");
    const cards = [];
    for (const name of ["一", "二", "三", "四"])
      cards.push(await newCard(owner, { name }));
    const [first, second] = cards;
    if (!first || !second) throw new Error("No cards");
    const viewed = async () =>
      (await call("GET", `/tip/${second.code}`, fan)).json as {
        viewer: { methods: { balance: unknown } };
      };
    expect((await viewed()).viewer.methods.balance).not.toBeNull();
    for (const who of [owner, fan])
      expect(
        (
          await call(
            "POST",
            `/admin/balance/users/${who.id}/cancel-plus`,
            admin,
            { reason: "测试" },
          )
        ).status,
      ).toBe(200);
    expect((await call("GET", "/me/tips", owner)).json).toMatchObject({
      used: 4,
      limit: 3,
      plus: { plus: false, ended: { reason: "测试" } },
    });
    // Stopping one would not be enough: the refusals do not say it is.
    const fifth = await call("POST", "/me/tips/cards", owner, cardInput());
    expect(code(fifth)).toMatchObject({
      code: "TIP_CARDS_FULL",
      message: "最多 3 张打赏卡，在用的少于 3 张才能再建。",
    });
    // One taken down leaves three on: it does not go back up.
    await call("POST", `/me/tips/cards/${first.code}/stop`, owner);
    expect(
      code(await call("POST", `/me/tips/cards/${first.code}/start`, owner)),
    ).toMatchObject({
      code: "TIP_CARDS_FULL",
      message: "最多 3 张打赏卡，在用的少于 3 张才能再启用。",
    });
    // The rest still take tips, but none from 🐟额 of one without PLUS.
    expect((await viewed()).viewer.methods.balance).toBeNull();
    expect(code(await tip(second, fan, { method: "balance" })).code).toBe(
      "TIP_BALANCE_NOT_ALLOWED",
    );
    expect(await available(fan.id)).toBe(2000);
  });

  it("show anyone the card and what this viewer may pay with", async () => {
    const { admin, owner, fan, credit } = await open();
    const card = await newCard(owner);
    const asGuest = (await call("GET", `/tip/${card.code}`)).json as {
      card: { owner: { username: string }; amounts: unknown[] };
      viewer: {
        signedIn: boolean;
        methods: { checkout: { reason: string | null }; balance: unknown };
        capEndpoint: string | null;
      };
    };
    expect(asGuest.card.owner.username).toBe(owner.username);
    expect(asGuest.card.amounts).toHaveLength(3);
    expect(asGuest.viewer.signedIn).toBe(false);
    expect(asGuest.viewer.methods.checkout.reason).toBe("no_merchant");
    expect(asGuest.viewer.capEndpoint).toContain(`/scope/tip:${card.code}/`);

    await merchantFor(owner, credit);
    await fund(admin, fan, "20.00");
    const asFan = (await call("GET", `/tip/${card.code}`, fan)).json as {
      viewer: {
        methods: {
          checkout: { available: boolean };
          balance: unknown;
          merchant: unknown;
        };
        capEndpoint: string | null;
      };
    };
    expect(asFan.viewer.methods.checkout.available).toBe(true);
    expect(asFan.viewer.methods.balance).toEqual({ availableMinor: 2000 });
    expect(asFan.viewer.methods.merchant).toBeNull();
    expect(asFan.viewer.capEndpoint).toBeNull();
    const asOwner = (await call("GET", `/tip/${card.code}`, owner)).json as {
      viewer: { own: boolean; methods: { balance: unknown } };
    };
    expect(asOwner.viewer.own).toBe(true);
  });

  it("rank 总榜 by each person's sum, the earlier first on a tie, flagged and unfinished tips left out", async () => {
    // The sums are made before anyone is looked up, and only the card's
    // rows are (sweep 2026-11-21); the order is as it was.
    const { owner } = await open();
    const card = await newCard(owner);
    const { id: cardId } = (await env.DB.prepare(
      "SELECT id FROM tip_cards WHERE code=?",
    )
      .bind(card.code)
      .first<{ id: string }>()) as { id: string };
    const fans = await Promise.all(
      ["a", "b", "c", "d", "e", "f"].map((name) => actor(`top${name}`)),
    );
    const [a, b, c, d, e, f] = fans as [
      Actor,
      Actor,
      Actor,
      Actor,
      Actor,
      Actor,
    ];
    const add = (
      who: Actor,
      amountMinor: number,
      doneAt: number | null,
      flag: string | null = null,
    ) =>
      env.DB.prepare(
        `INSERT INTO tips (id,card_id,card_version,owner_id,tipper_id,amount_minor,method,status,via,
          request_id,request_digest,flag,created_at,done_at,updated_at)
        VALUES (?,?,?,?,?,?,'merchant',?,'web',?,'test',?,1,?,1)`,
      )
        .bind(
          crypto.randomUUID(),
          cardId,
          card.version,
          owner.id,
          who.id,
          amountMinor,
          doneAt === null ? "sending" : "done",
          crypto.randomUUID(),
          flag,
          doneAt,
        )
        .run();
    await add(a, 500, 10);
    await add(a, 500, 20);
    await add(b, 1000, 5);
    await add(c, 300, 1);
    await add(d, 200, 2);
    await add(d, 5000, 3, "mismatch");
    await add(e, 800, null);
    await add(e, 100, 3);
    await add(f, 600, 4);
    const shown = (await call("GET", `/tip/${card.code}`)).json as {
      card: {
        tipperCount: number;
        top: {
          rank: number;
          person: { username: string };
          amountMinor: number;
        }[];
      };
    };
    expect(shown.card.tipperCount).toBe(6);
    expect(
      shown.card.top.map((row) => [
        row.rank,
        row.person.username,
        row.amountMinor,
      ]),
    ).toEqual([
      [1, b.username, 1000],
      [2, a.username, 1000],
      [3, f.username, 600],
      [4, c.username, 300],
    ]);
  });

  it("are served with their palette's colours; the form gets the palettes and may only pick one", async () => {
    const { owner } = await open();
    const card = await newCard(owner, { palette: "jade" });
    const read = (await call("GET", `/tip/${card.code}`)).json as {
      card: { palette: string; colors: unknown };
    };
    const jade = TIP_PALETTES.find((item) => item.id === "jade");
    expect(read.card.palette).toBe("jade");
    expect(read.card.colors).toEqual(jade?.colors);
    const mine = (await call("GET", "/me/tips", owner)).json as {
      palettes: { id: string }[];
      cards: { colors: unknown }[];
    };
    expect(mine.palettes.map((item) => item.id)).toEqual(
      TIP_PALETTES.map((item) => item.id),
    );
    expect(mine.cards[0]?.colors).toEqual(jade?.colors);
    const unknown = await call(
      "POST",
      "/me/tips/cards",
      owner,
      cardInput({ palette: "black" }),
    );
    expect(unknown.status).toBe(400);
    expect((unknown.json as { error: { code: string } }).error.code).toBe(
      "TIP_PALETTE_INVALID",
    );
    // A palette no longer served: the card shows the default's colours.
    await env.DB.prepare("UPDATE tip_cards SET palette='gone' WHERE code=?")
      .bind(card.code)
      .run();
    const gone = (await call("GET", `/tip/${card.code}`)).json as {
      card: { colors: unknown };
    };
    expect(gone.card.colors).toEqual(TIP_PALETTES[0]?.colors);
  });

  it("tell their owner whether tips can come in at Credit 站", async () => {
    const { owner, credit } = await open();
    await newCard(owner);
    const before = (await call("GET", "/me/tips", owner)).json as {
      receiving: { available: boolean; reason: string | null };
    };
    // No LDC 商户 of their own: only 🐟额 (from PLUS) can come in.
    expect(before.receiving).toEqual({
      available: false,
      reason: "no_merchant",
    });
    await merchantFor(owner, credit);
    const after = (await call("GET", "/me/tips", owner)).json as {
      receiving: { available: boolean };
    };
    expect(after.receiving.available).toBe(true);
  });

  it("are stopped by the 站长 with why: the owner cannot start them again, and 管理记录 says so", async () => {
    const { admin, owner, fan } = await open();
    const card = await newCard(owner, { name: "被停用的卡" });
    await fund(admin, fan, "20.00");
    expect(
      (await tip(card, fan, { method: "balance", amount: "5" })).status,
    ).toBe(200);
    // Without why: refused.
    const bare = await call(
      "POST",
      `/admin/tip-cards/${card.code}/stop`,
      admin,
      { reason: " " },
    );
    expect(bare.status).toBe(400);
    // Not the 站长: refused.
    expect(
      (
        await call("POST", `/admin/tip-cards/${card.code}/stop`, owner, {
          reason: "x",
        })
      ).status,
    ).toBe(403);
    const stopped = await call(
      "POST",
      `/admin/tip-cards/${card.code}/stop`,
      admin,
      { reason: "冒充别人收款" },
    );
    expect(stopped.status).toBe(200);
    // Pressed again on an old page: refused, the first reason kept.
    const twice = await call(
      "POST",
      `/admin/tip-cards/${card.code}/stop`,
      admin,
      { reason: "另一个原因" },
    );
    expect(twice.status).toBe(409);
    const mine = (await call("GET", "/me/tips", owner)).json as {
      cards: { active: boolean; stoppedByAdmin: boolean; stopReason: string }[];
    };
    expect(mine.cards[0]).toMatchObject({
      active: false,
      stoppedByAdmin: true,
      stopReason: "冒充别人收款",
    });
    expect(
      (await call("POST", `/me/tips/cards/${card.code}/start`, owner, {}))
        .status,
    ).not.toBe(200);
    const detail = (await call("GET", `/admin/users/${owner.id}`, admin))
      .json as {
      user: {
        tips: {
          cards: { code: string; active: boolean; tips: number }[];
          received: { count: number; amountMinor: number };
        };
      };
    };
    expect(detail.user.tips.cards).toMatchObject([
      { code: card.code, active: false, tips: 1 },
    ]);
    expect(detail.user.tips.received).toEqual({ count: 1, amountMinor: 500 });
    const audit = (await call("GET", "/admin/audit?type=tip_stop", admin))
      .json as {
      items: { type: string; tipCard: { name: string; reason: string } }[];
    };
    expect(audit.items[0]).toMatchObject({
      type: "tip_stop",
      tipCard: { name: "被停用的卡", reason: "冒充别人收款" },
    });
  });

  it("stay stopped when the 站长 stops one while its owner starts it again", async () => {
    const { admin, owner } = await open();
    const card = await newCard(owner);
    const stop = () => call("POST", `/me/tips/cards/${card.code}/stop`, owner);
    const start = () =>
      call("POST", `/me/tips/cards/${card.code}/start`, owner);
    // Something lands between the start's read and its write.
    const prepare = env.DB.prepare.bind(env.DB);
    const meanwhile = (run: () => Promise<unknown>) =>
      vi.spyOn(env.DB, "prepare").mockImplementation((sql: string) => {
        const statement = prepare(sql);
        if (!sql.startsWith("UPDATE tip_cards SET stopped_at=NULL"))
          return statement;
        return {
          bind: (...values: unknown[]) => ({
            run: async () => {
              await run();
              return statement.bind(...values).run();
            },
          }),
        } as unknown as D1PreparedStatement;
      });
    // A second press got there first: it is on, nothing refused.
    await stop();
    const pressed = meanwhile(() =>
      prepare("UPDATE tip_cards SET stopped_at=NULL WHERE code=?")
        .bind(card.code)
        .run(),
    );
    const twice = await start();
    pressed.mockRestore();
    expect(twice.status).toBe(200);
    expect((twice.json as CardJson).card.active).toBe(true);
    // The 站长's stop: it stays.
    await stop();
    const stopping = meanwhile(() =>
      adminStopCard(bindings(), admin.id, card.code, "冒充别人收款"),
    );
    const started = await start();
    stopping.mockRestore();
    expect(started.status).toBe(403);
    expect(code(started).code).toBe("TIP_CARD_STOPPED_BY_ADMIN");
    const mine = (await call("GET", "/me/tips", owner)).json as {
      cards: { active: boolean; stoppedByAdmin: boolean }[];
    };
    expect(mine.cards[0]).toMatchObject({
      active: false,
      stoppedByAdmin: true,
    });
  });

  it("have palettes that read: words 4.5:1 on the tint, white on buttons 4.5:1, the tint 3:1", () => {
    const rgb = (hex: string) =>
      [1, 3, 5].map((at) => Number.parseInt(hex.slice(at, at + 2), 16));
    const luminance = (color: number[]) => {
      const [r = 0, g = 0, b = 0] = color.map((value) => {
        const s = value / 255;
        return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
      });
      return 0.2126 * r + 0.7152 * g + 0.0722 * b;
    };
    const contrast = (a: number[], b: number[]) => {
      const [high = 0, low = 0] = [luminance(a), luminance(b)].sort(
        (x, y) => y - x,
      );
      return (high + 0.05) / (low + 0.05);
    };
    // styles.css: the card's fill is the tint at 7% on white, at 10% on the
    // 社区's dark (#222222).
    const over = (ground: number[], tint: number[], share: number) =>
      ground.map((value, at) => value * (1 - share) + (tint[at] ?? 0) * share);
    const white = [255, 255, 255];
    const grounds = { light: white, dark: rgb("#222222") };
    const shares = { light: 0.07, dark: 0.1 };
    for (const palette of TIP_PALETTES)
      for (const mode of ["light", "dark"] as const) {
        const colors = palette.colors[mode];
        for (const value of Object.values(colors))
          expect(value, `${palette.id} ${mode}`).toMatch(/^#[0-9a-f]{6}$/);
        const fill = over(grounds[mode], rgb(colors.accent), shares[mode]);
        const label = `${palette.id} ${mode}`;
        expect(contrast(rgb(colors.ink), fill), label).toBeGreaterThanOrEqual(
          4.5,
        );
        expect(
          contrast(white, rgb(colors.button)),
          label,
        ).toBeGreaterThanOrEqual(4.5);
        expect(
          contrast(rgb(colors.accent), grounds[mode]),
          label,
        ).toBeGreaterThanOrEqual(3);
      }
  });
});

describe("打赏 at Credit 站", () => {
  it("orders on the owner's 商户, is checked, and then counts on the card", async () => {
    const { owner, fan, credit } = await open();
    await merchantFor(owner, credit);
    const card = await newCard(owner, { goal: "300" });
    const requestId = crypto.randomUUID();
    const made = await tip(card, fan, { requestId, message: "谢谢分享" });
    expect(made.status).toBe(200);
    const first = made.json as TipJson;
    expect(first.tip).toMatchObject({
      status: "pending",
      method: "checkout",
      amountMinor: 500,
    });
    expect(first.payUrl).toMatch(
      /^https:\/\/credit\.linux\.do\/paying\?order_no=/,
    );
    const order = [...credit.orders.values()][0];
    expect(order?.name).toBe(`打赏 · @${fan.username} · hb.lafi.sh`);
    expect(order?.returnUrl).toBe(
      `${origin}/%E2%98%95/${card.code}/%F0%9F%A7%BE/${first.tip.id}`,
    );

    const again = (await tip(card, fan, { requestId, message: "谢谢分享" }))
      .json as TipJson;
    expect(again.tip.id).toBe(first.tip.id);
    expect(again.payUrl).toBe(first.payUrl);
    const reused = await tip(card, fan, { requestId, amount: "10" });
    expect(code(reused).code).toBe("TIP_REQUEST_REUSED");

    const waiting = (
      await call("POST", `/tip/${card.code}/tips/${first.tip.id}/check`)
    ).json as TipJson;
    expect(waiting.tip.status).toBe("pending");
    credit.pay(order?.outTradeNo ?? "");
    await env.DB.prepare("UPDATE tips SET check_claimed_at=0 WHERE id=?")
      .bind(first.tip.id)
      .run();
    const paid = (
      await call("POST", `/tip/${card.code}/tips/${first.tip.id}/check`)
    ).json as TipJson;
    expect(paid.tip.status).toBe("done");

    const shown = (await call("GET", `/tip/${card.code}`)).json as {
      card: {
        tipperCount: number;
        goal: { reachedMinor: number };
        recent: {
          person: { username: string };
          message: string;
          amountMinor: number;
        }[];
        top: { rank: number; amountMinor: number }[];
      };
    };
    expect(shown.card.tipperCount).toBe(1);
    expect(shown.card.goal.reachedMinor).toBe(500);
    expect(shown.card.recent[0]).toMatchObject({
      person: { username: fan.username },
      message: "谢谢分享",
      amountMinor: 500,
    });
    expect(shown.card.top[0]).toMatchObject({ rank: 1, amountMinor: 500 });

    const received = (await call("GET", "/me/tips/list/in?range=all", owner))
      .json as {
      tips: { direction: string; counterpart: { username: string } }[];
      stats: { count: number; people: number; amountMinor: number };
    };
    expect(received.stats).toEqual({
      count: 1,
      people: 1,
      guests: 0,
      amountMinor: 500,
      balanceMinor: 0,
    });
    expect(received.tips[0]?.counterpart.username).toBe(fan.username);
    const given = (await call("GET", "/me/tips/list/out?range=all", fan))
      .json as {
      tips: { direction: string; card: { name: string | null } }[];
    };
    expect(given.tips[0]).toMatchObject({
      direction: "out",
      card: { name: null },
    });

    const receipt = (
      await call("GET", `/tip/${card.code}/tips/${first.tip.id}`)
    ).json as {
      receipt: { status: string; amountMinor: number };
    };
    expect(receipt.receipt).toMatchObject({ status: "done", amountMinor: 500 });
  });

  it("lets guests pay only at Credit 站, each link after Cap", async () => {
    const { owner, credit } = await open();
    await merchantFor(owner, credit);
    const card = await newCard(owner);
    capAnswer = (token) =>
      token === "good"
        ? { success: true, scope: `tip:${card.code}` }
        : token === "other"
          ? { success: true, scope: "tip:else" }
          : { success: false };
    expect(code(await tip(card, undefined, {})).code).toBe("TIP_HUMAN_CHECK");
    expect(code(await tip(card, undefined, { capToken: "bad" })).code).toBe(
      "TIP_HUMAN_CHECK",
    );
    expect(code(await tip(card, undefined, { capToken: "other" })).code).toBe(
      "TIP_HUMAN_CHECK",
    );
    expect(
      code(await tip(card, undefined, { method: "balance", capToken: "good" }))
        .code,
    ).toBe("TIP_SIGN_IN");
    const made = await tip(card, undefined, {
      capToken: "good",
      message: "路过",
    });
    expect(made.status).toBe(200);
    expect((made.json as TipJson).payUrl).not.toBeNull();
    expect([...credit.orders.values()][0]?.name).toBe("打赏 · hb.lafi.sh");
  });

  // What the card counts on when ‹ goes back from a link (tip-card.tsx
  // make(), sweep 2026-11-21 TIP-REGEN): the same request again is the same
  // tip, refused with other content; once its order expired it only ever
  // answers 没付, and a new request makes a new 业务号 and a new link.
  it("gives a link's request its own tip only: other content is refused, an expired one stays 没付, a new request links anew", async () => {
    const { owner, fan, credit } = await open();
    await merchantFor(owner, credit);
    const card = await newCard(owner);
    const requestId = crypto.randomUUID();
    const first = (await tip(card, fan, { requestId })).json as TipJson;
    expect(first).toMatchObject({ tip: { status: "pending" } });
    expect(first.payUrl).not.toBeNull();
    // Still waiting: the same request gives the same tip and its cashier.
    const same = (await tip(card, fan, { requestId })).json as TipJson;
    expect(same.tip.id).toBe(first.tip.id);
    expect(same.payUrl).toBe(first.payUrl);
    // A 留言 added, or another 付法: not under this request.
    const message = await tip(card, fan, { requestId, message: "加油" });
    expect(message.status).toBe(409);
    expect(code(message).code).toBe("TIP_REQUEST_REUSED");
    const balance = await tip(card, fan, { requestId, method: "balance" });
    expect(code(balance).code).toBe("TIP_REQUEST_REUSED");
    // Expired at Credit 站 (400): 没付, and so it stays.
    credit.refuse(400);
    const expired = (await tip(card, fan, { requestId })).json as TipJson;
    expect(expired).toMatchObject({
      tip: { id: first.tip.id, status: "unpaid" },
      payUrl: null,
    });
    credit.refuse(null);
    const again = (await tip(card, fan, { requestId })).json as TipJson;
    expect(again).toMatchObject({
      tip: { id: first.tip.id, status: "unpaid" },
      payUrl: null,
    });
    // A new request: a new tip, a new 业务号, a new link.
    const renewed = (await tip(card, fan, { requestId: crypto.randomUUID() }))
      .json as TipJson;
    expect(renewed.tip.id).not.toBe(first.tip.id);
    expect(renewed.tip.status).toBe("pending");
    expect(renewed.payUrl).not.toBeNull();
    expect(renewed.payUrl).not.toBe(first.payUrl);
    expect(await businessNoOf(renewed.tip.id)).not.toBe(
      await businessNoOf(first.tip.id),
    );
  });

  // “我打赏的” leads to the tip's own page, which goes back to the cashier
  // (docs/tip-design.md §5): the order already made, for its tipper only.
  it("gives its tipper the same order's cashier again while it waits, and 没付 once that has expired", async () => {
    const { owner, fan, credit } = await open();
    await merchantFor(owner, credit);
    const card = await newCard(owner);
    const made = (await tip(card, fan, {})).json as TipJson;
    const pay = (who?: Actor, id = made.tip.id) =>
      call("POST", `/tip/${card.code}/tips/${id}/pay`, who);
    const again = await pay(fan);
    expect(again.status).toBe(200);
    expect(again.json).toMatchObject({
      tip: { id: made.tip.id, status: "pending" },
      payUrl: made.payUrl,
    });
    // One order at Credit 站, however often it is opened.
    expect(credit.orders.size).toBe(1);
    // Not for anyone else: not its card's owner, not a guest.
    for (const who of [owner, await actor("stranger")])
      expect(code(await pay(who)).code).toBe("TIP_NOT_FOUND");
    expect((await pay()).status).toBe(401);
    const other = await newCard(owner, { name: "帖子" });
    expect(
      code(
        await call("POST", `/tip/${other.code}/tips/${made.tip.id}/pay`, fan),
      ).code,
    ).toBe("TIP_NOT_FOUND");
    // Expired at Credit 站 (400), and never paid.
    credit.refuse(400);
    expect((await pay(fan)).json).toMatchObject({
      tip: { status: "unpaid" },
      payUrl: null,
    });
    credit.refuse(null);
    expect((await pay(fan)).json).toMatchObject({
      tip: { status: "unpaid" },
      payUrl: null,
    });
  });

  it("is checked once more after 15 minutes, and paid later still counts", async () => {
    const { owner, fan, credit } = await open();
    await merchantFor(owner, credit);
    const card = await newCard(owner);
    const made = (await tip(card, fan, {})).json as TipJson;
    const now = Date.now();
    vi.spyOn(Date, "now").mockReturnValue(now + 16 * 60_000);
    // Other tests' links wait too: at least this one is asked about.
    expect((await sweepTips(bindings())).checked).toBeGreaterThanOrEqual(1);
    const status = async () =>
      (
        await env.DB.prepare("SELECT status FROM tips WHERE id=?")
          .bind(made.tip.id)
          .first<{ status: string }>()
      )?.status;
    expect(await status()).toBe("unpaid");
    credit.pay([...credit.orders.values()][0]?.outTradeNo ?? "");
    vi.spyOn(Date, "now").mockReturnValue(now + 17 * 60_000);
    await call("POST", `/tip/${card.code}/tips/${made.tip.id}/check`);
    expect(await status()).toBe("done");
  });

  it("takes turns at 兜底检查 when Credit 站 has no answer, leaves flagged ones out, and closes both after a day", async () => {
    const { owner, fan, credit } = await open();
    const gone = await merchantFor(owner, credit);
    const card = await newCard(owner);
    const other = await actor("owner");
    await merchantFor(other, credit);
    const otherCard = await newCard(other);
    const now = Date.now();
    const at = (minutes: number) =>
      vi.spyOn(Date, "now").mockReturnValue(now + minutes * 60_000);
    const made = async (on: typeof card) =>
      ((await tip(on, fan, {})).json as TipJson).tip.id;
    // Asked about at Credit 站, in the order the 兜底检查 asked.
    const sweep = async () => {
      const from = credit.queried.length;
      await sweepTips(bindings());
      return credit.queried.slice(from);
    };
    at(0);
    // The owner's key is gone at Credit 站: no answer for this one.
    const stuck = await made(card);
    const stuckNo = await businessNoOf(stuck);
    // Credit 站 holds another amount under this one's 业务号: flagged.
    const flagged = await made(otherCard);
    const flaggedNo = await businessNoOf(flagged);
    const order = credit.orders.get(flaggedNo);
    if (order) order.money = "6.00";
    await call("POST", `/tip/${otherCard.code}/tips/${flagged}/check`);
    expect(await tipRow(flagged)).toMatchObject({
      status: "pending",
      flag: "mismatch",
    });
    at(2);
    const later = await made(otherCard);
    const laterNo = await businessNoOf(later);
    credit.secrets.set(gone.clientId, "changed-at-credit");

    at(16);
    const first = await sweep();
    expect(first).toContain(stuckNo);
    expect(first).not.toContain(flaggedNo);
    expect(first).not.toContain(laterNo);
    expect(await tipRow(stuck)).toMatchObject({
      status: "pending",
      lastCheck: "credentials",
    });
    // The one asked about longest ago goes first, not the oldest: a link
    // with no answer cannot hold every round.
    at(21);
    const second = await sweep();
    expect(second).toContain(laterNo);
    expect(second.indexOf(laterNo)).toBeLessThan(second.indexOf(stuckNo));
    expect(second).not.toContain(flaggedNo);
    expect((await tipRow(later))?.status).toBe("unpaid");
    expect((await tipRow(stuck))?.status).toBe("pending");

    // A day on: 没付, the flagged one after its last look, its flag kept.
    at(24 * 60 + 1);
    const last = await sweep();
    expect(last).toContain(flaggedNo);
    expect(await tipRow(stuck)).toMatchObject({
      status: "unpaid",
      lastCheck: "credentials",
    });
    expect(await tipRow(flagged)).toMatchObject({
      status: "unpaid",
      flag: "mismatch",
    });
    // Paid after all: “查一下” still counts it.
    credit.secrets.set(gone.clientId, MERCHANT_SECRET);
    credit.pay(stuckNo);
    at(24 * 60 + 2);
    await call("POST", `/tip/${card.code}/tips/${stuck}/check`);
    expect((await tipRow(stuck))?.status).toBe("done");
  });

  it("is 没付 when Credit 站 turns its order down, and flagged when another order holds its 业务号", async () => {
    const { owner, fan, credit } = await open();
    await merchantFor(owner, credit);
    const card = await newCard(owner);
    // Closed or expired (400): 没付, nothing more.
    credit.refuse(400);
    const closed = (await tip(card, fan, {})).json as TipJson;
    expect(closed).toMatchObject({ tip: { status: "unpaid" }, payUrl: null });
    expect(await tipRow(closed.tip.id)).toMatchObject({
      status: "unpaid",
      flag: null,
    });
    // The same 业务号 with other content (409): 订单信息不符, as a 转入's.
    credit.refuse(409);
    const conflict = (await tip(card, fan, {})).json as TipJson;
    expect(conflict.tip.status).toBe("unpaid");
    expect(await tipRow(conflict.tip.id)).toMatchObject({
      status: "unpaid",
      flag: "mismatch",
    });
  });

  it("refuses a changed card, an amount not on it, one's own card, a stopped card and a closed switch", async () => {
    const { owner, fan, credit, admin } = await open();
    await merchantFor(owner, credit);
    const card = await newCard(owner, { allowOther: false });
    expect(
      code(await tip(card, fan, { cardVersion: card.version + 1 })).code,
    ).toBe("TIP_CARD_CHANGED");
    expect(code(await tip(card, fan, { amount: "7" })).code).toBe(
      "TIP_AMOUNT_INVALID",
    );
    expect(code(await tip(card, owner, {})).code).toBe("TIP_SELF");
    await call("POST", `/me/tips/cards/${card.code}/stop`, owner);
    const stopped = (await call("GET", `/tip/${card.code}`)).json as CardJson;
    expect(code(await tip(stopped.card, fan, {})).code).toBe(
      "TIP_CARD_STOPPED",
    );
    const settings = (await call("GET", "/admin/balance/settings", admin))
      .json as { settings: Record<string, unknown> };
    const {
      version,
      updatedAt: _u,
      ...rest
    } = settings.settings as { version: number; updatedAt: number };
    await call("PATCH", "/admin/balance/settings", admin, {
      ...rest,
      expectedVersion: version,
      tipEnabled: false,
    });
    const paused = (await call("GET", `/tip/${card.code}`, fan)).json as {
      viewer: { paused: boolean };
    };
    expect(paused.viewer.paused).toBe(true);
    expect(
      code(await call("POST", "/me/tips/cards", owner, cardInput())).code,
    ).toBe("TIP_DISABLED");
  });
});

describe("打赏 from 🐟额", () => {
  it("is a 转账 to the owner's 🐟额, written with the tip, for 🐟额 PLUS", async () => {
    const { admin, owner, fan } = await open();
    const card = await newCard(owner);
    await fund(admin, fan, "20.00");
    const made = await tip(card, fan, {
      method: "balance",
      amount: "10",
      message: "支持",
    });
    expect(made.status).toBe(200);
    expect((made.json as TipJson).tip).toMatchObject({
      status: "done",
      method: "balance",
      amountMinor: 1000,
    });
    expect(await available(fan.id)).toBe(1000);
    expect(await available(owner.id)).toBe(1000);
    const transfer = await env.DB.prepare(
      "SELECT t.remark,t.destination FROM balance_transfers t JOIN tips p ON p.transfer_id=t.id WHERE p.id=?",
    )
      .bind((made.json as TipJson).tip.id)
      .first<{ remark: string; destination: string }>();
    expect(transfer).toEqual({ remark: "打赏", destination: "balance" });
    // 🐟额's 明细 knows it for a 打赏 by the tip; a 转账 with that 备注 of
    // its own stays one. Opened, it has the 留言.
    const lines = (await call("GET", "/me/balance?filter=transfer", owner))
      .json as { items: { transfer: { id: string; purpose: string } }[] };
    expect(lines.items.map((item) => item.transfer.purpose)).toEqual(["tip"]);
    const opened = await call(
      "GET",
      `/me/balance/transfers/${lines.items[0]?.transfer.id}`,
      fan,
    );
    expect(opened.json).toMatchObject({
      transfer: {
        direction: "out",
        purpose: "tip",
        tip: { message: "支持", messageHidden: false },
      },
    });
    // It is not one to 退回 (§16), though its owner received it.
    const tipped = `/me/balance/transfers/${lines.items[0]?.transfer.id}`;
    expect((await call("GET", tipped, owner)).json).toMatchObject({
      transfer: { purpose: "tip", returnableMinor: 0 },
    });
    expect(
      code(
        await call("POST", `${tipped}/returns`, owner, {
          requestId: crypto.randomUUID(),
          amount: "1.00",
        }),
      ).code,
    ).toBe("TRANSFER_NOT_RETURNABLE");
    const plan = await env.DB.prepare(
      `EXPLAIN QUERY PLAN SELECT transfer_id,'tip' AS purpose,NULL AS shares FROM tips WHERE transfer_id IN (?1,?2)
      UNION ALL
      SELECT transfer_id,'share_pack',shares FROM share_quota_packs WHERE transfer_id IN (?1,?2)`,
    )
      .bind("a", "b")
      .all<{ detail: string }>();
    expect(
      plan.results
        .map(({ detail }) => detail)
        .filter((detail) => /^(SCAN|SEARCH) (tips|share_quota)/.test(detail)),
    ).toEqual([
      expect.stringMatching(/tips_transfer_unique/),
      expect.stringMatching(/share_quota_packs_transfer_unique/),
    ]);
    // The mini app's card page: this card's own last tips, the newest first.
    const other = await newCard(owner, { name: "帖子" });
    const recent = await recentTipsByCard(env, owner.id, [
      card.code,
      other.code,
    ]);
    expect(recent[card.code]?.map((item) => item.message)).toEqual(["支持"]);
    expect(recent[other.code]).toEqual([]);

    const stranger = await actor("stranger");
    expect(code(await tip(card, stranger, { method: "balance" })).code).toBe(
      "TIP_BALANCE_NOT_ALLOWED",
    );
    expect(
      code(await tip(card, fan, { method: "balance", amount: "20" })).code,
    ).toBe("BALANCE_INSUFFICIENT");
  });

  it("counts what came as 🐟 apart, and a guest's as a tip but not a person", async () => {
    const { admin, owner, fan, credit } = await open();
    await merchantFor(owner, credit);
    const card = await newCard(owner);
    await fund(admin, fan, "20.00");
    capAnswer = () => ({ success: true, scope: `tip:${card.code}` });
    const paid = async (made: Called) => {
      const { id } = (made.json as TipJson).tip;
      credit.pay((await businessNoOf(id)) ?? "");
      await env.DB.prepare("UPDATE tips SET check_claimed_at=0 WHERE id=?")
        .bind(id)
        .run();
      await call("POST", `/tip/${card.code}/tips/${id}/check`);
    };
    await tip(card, fan, { method: "balance", amount: "10" });
    await paid(await tip(card, fan, { amount: "5" }));
    await paid(await tip(card, undefined, { amount: "1", capToken: "good" }));
    const stats = async (query: string) =>
      (
        (await call("GET", `/me/tips/list/in?range=all${query}`, owner))
          .json as { stats: unknown }
      ).stats;
    expect(await stats("")).toEqual({
      count: 3,
      people: 1,
      guests: 1,
      amountMinor: 1600,
      balanceMinor: 1000,
    });
    expect(await stats("&method=balance")).toMatchObject({
      count: 1,
      guests: 0,
      amountMinor: 1000,
      balanceMinor: 1000,
    });
    expect(await stats("&method=checkout")).toMatchObject({
      count: 2,
      amountMinor: 600,
      balanceMinor: 0,
    });
  });

  it("is closed with 免密打赏", async () => {
    const { admin, owner, fan } = await open({ passwordFree: false });
    const card = await newCard(owner);
    await fund(admin, fan, "20.00");
    const view = (await call("GET", `/tip/${card.code}`, fan)).json as {
      viewer: { methods: { balance: unknown } };
    };
    expect(view.viewer.methods.balance).toBeNull();
    expect(code(await tip(card, fan, { method: "balance" })).code).toBe(
      "TIP_PASSWORD_FREE_OFF",
    );
  });

  it("lets the owner hide a 留言, the amount still counting", async () => {
    const { admin, owner, fan } = await open();
    const card = await newCard(owner);
    await fund(admin, fan, "20.00");
    const made = (await tip(card, fan, { method: "balance", message: "广告" }))
      .json as TipJson;
    const hidden = await call(
      "POST",
      `/me/tips/${made.tip.id}/message`,
      owner,
      { hidden: true },
    );
    expect(hidden.status).toBe(200);
    const shown = (await call("GET", `/tip/${card.code}`)).json as {
      card: {
        recent: {
          message: string | null;
          messageHidden: boolean;
          amountMinor: number;
        }[];
      };
    };
    expect(shown.card.recent[0]).toMatchObject({
      message: null,
      messageHidden: true,
      amountMinor: 500,
    });
    // Its two sides read a hidden one in 🐟额 too, told that it is hidden.
    const moved = await env.DB.prepare(
      "SELECT transfer_id FROM tips WHERE id=?",
    )
      .bind(made.tip.id)
      .first<{ transfer_id: string }>();
    for (const who of [owner, fan])
      expect(
        (await call("GET", `/me/balance/transfers/${moved?.transfer_id}`, who))
          .json,
      ).toMatchObject({
        transfer: { tip: { message: "广告", messageHidden: true } },
      });
    // “查一下” needs no sign-in: anyone else with the tip's id is told only
    // that its 留言 is hidden, and not the card's name; its tipper and the
    // card's owner still read it.
    const checkAs = async (who?: Actor) =>
      (
        (await call("POST", `/tip/${card.code}/tips/${made.tip.id}/check`, who))
          .json as {
          tip: {
            message: string | null;
            messageHidden: boolean;
            card: { name: string | null };
          };
        }
      ).tip;
    const hiddenFromOthers = {
      message: null,
      messageHidden: true,
      card: { name: null },
    };
    expect(await checkAs()).toMatchObject(hiddenFromOthers);
    expect(await checkAs(await actor("stranger"))).toMatchObject(
      hiddenFromOthers,
    );
    expect(await checkAs(fan)).toMatchObject({
      message: "广告",
      messageHidden: true,
      card: { name: null },
    });
    expect(await checkAs(owner)).toMatchObject({
      message: "广告",
      messageHidden: true,
      card: { name: "个人页" },
    });
    expect(
      code(
        await call("POST", `/me/tips/${made.tip.id}/message`, fan, {
          hidden: true,
        }),
      ).code,
    ).toBe("TIP_NOT_FOUND");
  });
});
