import {
  env,
  runDurableObjectAlarm,
  runInDurableObject,
} from "cloudflare:test";
import {
  emptyActivityInput,
  encodeActivityEmoji,
  forumAvatar,
  type LdcActivityInput,
  MINI_HOP_MAX_CHARACTERS,
  MINI_HOP_TTL_MS,
  type MiniHongbaoResponse,
  type MiniLiveMessage,
  type MiniMagic,
  type PublicActivity,
  type PublicRecipientList,
} from "@hb/contracts";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { liveMiniMessage } from "../src/activities/live";
import { createActivity, openActivity } from "../src/activities/service";
import { app } from "../src/app";
import { findRecipientByUsername } from "../src/balance/transfers";
import { createDb } from "../src/db/client";
import { users } from "../src/db/schema";
import type { ApiBindings } from "../src/env";
import {
  miniAppTrust,
  verifyPlatformRequest,
} from "../src/mini/platform-token";
import { createMerchant } from "../src/payments/merchants";
import { base64UrlEncode } from "../src/security/crypto";
import { advanceAttemptCooldown } from "./advance-attempt-cooldown";
import { actor } from "./code-fixtures";
import { resetMerchantHistory } from "./reset-merchant-history";

// 社区小程序 (docs/mini-app-design.md §7): the forum signs each request its
// mini app makes; 红包站 checks it as the forum's server SDK does, then
// reads, claims and keeps the live channel for whoever it names.

const origin = "https://hb.example.com";
const forum = "https://linux.do";
const appId = "01a19ba5-b9d2-766f-9fb9-b7eddc10e0c7";
let keys: CryptoKeyPair;
let kid: string;
let bindings: ApiBindings;
let ownerId: string;
let merchantId: string;

const encoder = new TextEncoder();
const part = (value: unknown) =>
  base64UrlEncode(encoder.encode(JSON.stringify(value)));

type Claims = Record<string, unknown>;

/** A token as the forum signs one for this endpoint, with any change. */
async function token(
  path: string,
  change: { claims?: Claims; header?: Claims; key?: CryptoKey } = {},
) {
  const now = Math.floor(Date.now() / 1000);
  const head = part({
    alg: "ES256",
    typ: "mini-app-access+jwt",
    kid,
    ...change.header,
  });
  const body = part({
    iss: forum,
    aud: origin,
    sub: "332940",
    app_id: appId,
    version: "0.1.0",
    channel: "sandbox",
    scopes: ["network.request"],
    // As the forum signs them (seen 2026-11-02): 5 s before, 900 s after.
    iat: now,
    nbf: now - 5,
    exp: now + 900,
    jti: crypto.randomUUID().replaceAll("-", ""),
    htm: "GET",
    htu: `${origin}${path}`,
    query_keys: ["id"],
    ...change.claims,
  });
  const signature = await crypto.subtle.sign(
    { name: "ECDSA", hash: "SHA-256" },
    change.key ?? keys.privateKey,
    encoder.encode(`${head}.${body}`),
  );
  return `${head}.${body}.${base64UrlEncode(new Uint8Array(signature))}`;
}

async function person(externalId: string) {
  const id = crypto.randomUUID();
  const now = new Date();
  await createDb(env.DB)
    .insert(users)
    .values({
      id,
      externalId,
      username: `mini_${externalId}`,
      displayName: `Mini ${externalId}`,
      avatarUrl: null,
      createdAt: now,
      updatedAt: now,
    });
  return id;
}

async function running(extra: Partial<LdcActivityInput> = {}) {
  const saved = await createActivity(bindings, ownerId, {
    requestId: crypto.randomUUID(),
    activity: {
      ...emptyActivityInput(),
      title: "社区里领的红包",
      beforeInfo: "说明写在这里",
      merchantId,
      passwords: ["社区里的口令"],
      allocation: "sequential",
      money: { mode: "fixed", totalAmount: "3.00", count: 3 },
      ...extra,
    },
  });
  return openActivity(bindings, saved.id, ownerId, saved.version);
}

function read(
  id: string,
  sub = "332940",
  headers: Record<string, string> = {},
) {
  const path = `/api/mini/hongbao?id=${id}`;
  return token("/api/mini/hongbao", { claims: { sub } }).then((jwt) =>
    app.request(
      `${origin}${path}`,
      {
        headers: { Origin: forum, Authorization: `Bearer ${jwt}`, ...headers },
      },
      bindings,
    ),
  );
}

async function claim(
  id: string,
  body: unknown,
  sub = "332940",
  claims: Claims = {},
) {
  const jwt = await token("/api/mini/claim", {
    claims: { sub, htm: "POST", ...claims },
  });
  return app.request(
    `${origin}/api/mini/claim?id=${id}`,
    {
      method: "POST",
      headers: {
        Origin: forum,
        Authorization: `Bearer ${jwt}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify(body),
    },
    bindings,
  );
}

function roster(id: string, kind: string, cursor?: string) {
  return token("/api/mini/roster", {
    claims: { query_keys: ["id", "kind", "cursor"] },
  }).then((jwt) =>
    app.request(
      `${origin}/api/mini/roster?${new URLSearchParams({ id, kind, ...(cursor ? { cursor } : {}) })}`,
      { headers: { Origin: forum, Authorization: `Bearer ${jwt}` } },
      bindings,
    ),
  );
}

async function upgrade(
  id: string,
  change: { claims?: Claims; origin?: string } = {},
) {
  const jwt = await token("/api/mini/live", {
    claims: { scopes: ["network.websocket"], ...change.claims },
  });
  return app.request(
    `${origin}/api/mini/live?id=${id}&mini_app_token=${jwt}`,
    { headers: { Upgrade: "websocket", Origin: change.origin ?? forum } },
    bindings,
  );
}

async function connect(id: string, claims: Claims = {}) {
  const response = await upgrade(id, { claims });
  expect(response.status).toBe(101);
  const socket = response.webSocket;
  if (!socket) throw new Error("no WebSocket");
  const heard: MiniLiveMessage[] = [];
  const closed: number[] = [];
  socket.addEventListener("message", (event) =>
    heard.push(JSON.parse(String(event.data))),
  );
  socket.addEventListener("close", (event) => closed.push(event.code));
  socket.accept();
  return { heard, closed, socket };
}

/** A 红包's object: its alarm, and its own time apart from sockets'. */
function objectOf(id: string) {
  return env.ACTIVITY_DO.get(env.ACTIVITY_DO.idFromName(id));
}

function alarmOf(id: string) {
  return runInDurableObject(objectOf(id), async (_instance, state) => ({
    alarm: await state.storage.getAlarm(),
    own: await state.storage.get<number>("activityAlarm"),
  }));
}

/** The object's alarm run now, its 红包's own part watched. */
function wake(id: string, own?: () => Promise<void>) {
  return runInDurableObject(objectOf(id), async (instance) => {
    const object = instance as unknown as {
      alarm(): Promise<void>;
      activityAlarm(): Promise<void>;
    };
    const ran = vi.spyOn(object, "activityAlarm");
    if (own) ran.mockImplementation(own);
    try {
      await object.alarm();
      return ran.mock.calls.length;
    } finally {
      ran.mockRestore();
    }
  });
}

beforeAll(async () => {
  keys = (await crypto.subtle.generateKey(
    { name: "ECDSA", namedCurve: "P-256" },
    true,
    ["sign", "verify"],
  )) as CryptoKeyPair;
  const spki = (await crypto.subtle.exportKey(
    "spki",
    keys.publicKey,
  )) as ArrayBuffer;
  kid = [...new Uint8Array(await crypto.subtle.digest("SHA-256", spki))]
    .map((byte) => byte.toString(16).padStart(2, "0"))
    .join("");
  bindings = {
    ...env,
    APP_ORIGIN: origin,
    MINI_APP_ID: appId,
    MINI_APP_CHANNEL: "sandbox",
    MINI_APP_PUBLIC_KEY: JSON.stringify({
      keys: [
        {
          ...(await crypto.subtle.exportKey("jwk", keys.publicKey)),
          use: "sig",
          alg: "ES256",
          kid,
        },
      ],
    }),
  };
});

beforeEach(async () => {
  await resetMerchantHistory(env.DB);
  await env.DB.batch(
    [
      "payment_outbox",
      "payment_attempts",
      "payment_tasks",
      "simulation_orders",
      "simulation_controls",
      "merchant_credentials",
      "attempt_events",
      "redemption_submissions",
      "claims",
      "reward_inventory",
      "activity_registrations",
      "activity_passwords",
      "activities",
      "merchants",
      "mini_hops",
      "sessions",
      "users",
    ].map((table) => env.DB.prepare(`DELETE FROM ${table}`)),
  );
  ownerId = await person("1");
  merchantId = (
    await createMerchant(bindings, ownerId, {
      requestId: crypto.randomUUID(),
      clientId: `mini_${crypto.randomUUID()}`,
      label: "Local fixture",
      secret: "fake-only",
    })
  ).id;
});

describe("the forum's token", () => {
  const url = `${origin}/api/mini/hongbao?id=abc`;
  async function check(jwt: string, at = url, method = "GET") {
    const trust = await miniAppTrust(bindings);
    if (!trust) throw new Error("not set up");
    return verifyPlatformRequest(trust, {
      authorization: `Bearer ${jwt}`,
      scope: "network.request",
      method,
      url: at,
    });
  }

  it("takes the forum's JWKS as it serves it, each key by its kid", async () => {
    const forumKeys = JSON.stringify({
      keys: [
        {
          kty: "EC",
          crv: "P-256",
          use: "sig",
          alg: "ES256",
          kid: "217dfe8a1dd6eaa1047673483e345d6808c171af4f66a6da98c580f36c003a88",
          x: "pbVvvJPTHPqaWFO_BfVQU9ZsJ1cR-MNQfVQyGFgwyOI",
          y: "T2EVZVbVR4xjnxZUxCFAYkj1yTQI5LruEs8umXxrwf4",
        },
      ],
    });
    const trust = await miniAppTrust({
      ...bindings,
      MINI_APP_PUBLIC_KEY: forumKeys,
    });
    expect([...(trust?.keys.keys() ?? [])]).toEqual([
      "217dfe8a1dd6eaa1047673483e345d6808c171af4f66a6da98c580f36c003a88",
    ]);
  });

  it("names the LINUX DO id when everything matches", async () => {
    const identity = await check(await token("/api/mini/hongbao"));
    expect(identity.sub).toBe("332940");
    expect(identity.query_keys).toEqual(["id"]);
  });

  it("is refused for anything off: key, site, app, channel, time, method, address", async () => {
    const other = (await crypto.subtle.generateKey(
      { name: "ECDSA", namedCurve: "P-256" },
      true,
      ["sign", "verify"],
    )) as CryptoKeyPair;
    const now = Math.floor(Date.now() / 1000);
    const offs = [
      await token("/api/mini/hongbao", { key: other.privateKey }),
      await token("/api/mini/hongbao", { header: { kid: "0".repeat(64) } }),
      await token("/api/mini/hongbao", { header: { alg: "HS256" } }),
      await token("/api/mini/hongbao", {
        claims: { aud: "https://evil.example" },
      }),
      await token("/api/mini/hongbao", {
        claims: { iss: "https://evil.example" },
      }),
      await token("/api/mini/hongbao", { claims: { app_id: "other" } }),
      await token("/api/mini/hongbao", { claims: { channel: "production" } }),
      await token("/api/mini/hongbao", { claims: { exp: now - 1 } }),
      await token("/api/mini/hongbao", { claims: { exp: now + 901 } }),
      await token("/api/mini/hongbao", { claims: { sub: "lafish" } }),
      await token("/api/mini/hongbao", {
        claims: { scopes: ["network.websocket"] },
      }),
      await token("/api/mini/hongbao", { claims: { htm: "POST" } }),
      await token("/api/mini/claim"),
      await token("/api/mini/hongbao", { claims: { query_keys: [] } }),
    ];
    for (const jwt of offs) await expect(check(jwt)).rejects.toThrow();
    const good = await token("/api/mini/hongbao");
    // A key it was not signed for, a repeated one, and a long value.
    for (const at of [
      `${url}&x=1`,
      `${url}&id=2`,
      `${origin}/api/mini/hongbao?id=${"a".repeat(201)}`,
    ])
      await expect(check(good, at)).rejects.toThrow();
  });
});

describe("社区小程序's routes", () => {
  it("are off until the forum's key is set, and answer the forum's CORS", async () => {
    const off = await app.request(
      `${origin}/api/mini/hongbao?id=${crypto.randomUUID()}`,
      { headers: { Origin: forum } },
      { ...bindings, MINI_APP_PUBLIC_KEY: undefined },
    );
    expect(off.status).toBe(503);
    expect(off.headers.get("Access-Control-Allow-Origin")).toBe(forum);
    const preflight = await app.request(
      `${origin}/api/mini/claim?id=x`,
      {
        method: "OPTIONS",
        headers: {
          Origin: forum,
          "Access-Control-Request-Method": "POST",
          "Access-Control-Request-Headers": "authorization,content-type",
        },
      },
      bindings,
    );
    expect(preflight.status).toBe(204);
    expect(preflight.headers.get("Access-Control-Allow-Headers")).toMatch(
      /Authorization/i,
    );
    const elsewhere = await app.request(
      `${origin}/api/mini/hongbao?id=x`,
      { headers: { Origin: "https://evil.example" } },
      bindings,
    );
    expect(elsewhere.headers.get("Access-Control-Allow-Origin")).toBeNull();
    const unsigned = await app.request(
      `${origin}/api/mini/hongbao?id=${crypto.randomUUID()}`,
      { headers: { Origin: forum } },
      bindings,
    );
    expect(unsigned.status).toBe(401);
  });

  it("reads a 红包 for anyone the forum names, without its code or page", async () => {
    const activity = await running();
    const response = await read(activity.id);
    expect(response.status).toBe(200);
    const body = (await response.json()) as MiniHongbaoResponse;
    expect(body.activity.title).toBe("社区里领的红包");
    expect(body.activity.beforeInfo).toBe("说明写在这里");
    expect(body.known).toBe(false);
    expect(body.participation).toEqual({ claim: null, registration: null });
  });

  it("makes an account for a first-timer from the forum's name, and records the claim as the mini app's", async () => {
    const activity = await running();
    const nameless = await claim(activity.id, {
      submissionId: crypto.randomUUID(),
      password: "社区里的口令",
    });
    expect(nameless.status).toBe(403);
    expect(
      ((await nameless.json()) as { error: { code: string } }).error.code,
    ).toBe("SIGN_IN_FIRST");

    const wrong = await claim(activity.id, {
      submissionId: crypto.randomUUID(),
      password: "这个口令不对",
      forumUser: { username: "forum_first", name: "社区新人" },
    });
    expect(((await wrong.json()) as { result: string }).result).toBe(
      "incorrect",
    );
    const account = await env.DB.prepare(
      "SELECT id, username, display_name, trust_level, profile_seen_at FROM users WHERE external_id='332940'",
    ).first<{
      id: string;
      username: string;
      display_name: string;
      trust_level: number | null;
      profile_seen_at: number | null;
    }>();
    expect(account).toMatchObject({
      username: "forum_first",
      display_name: "社区新人",
      trust_level: null,
      profile_seen_at: null,
    });
    await advanceAttemptCooldown(env.DB, account?.id ?? "");

    const right = await claim(activity.id, {
      submissionId: crypto.randomUUID(),
      password: "社区里的口令",
      forumUser: { username: "forum_first", name: "社区新人" },
    });
    const result = (await right.json()) as {
      result: string;
      claim: { id: string };
    };
    expect(result.result).toBe("claimed");
    expect(
      await env.DB.prepare("SELECT via FROM claims WHERE id=?")
        .bind(result.claim.id)
        .first("via"),
    ).toBe("mini");
  });

  // Until 2026-12-31 it was written, and then every answer was an error: the
  // mark was made after, and a sign-up never changes once written.
  it("signs someone up for a 限时开奖, as the mini app's, and answers so again when sent again", async () => {
    const activity = await running({
      allocation: "random",
      money: {
        mode: "timed_draw",
        algorithm: "double_mean_v1",
        totalAmount: "3.00",
        count: 3,
        participantLimit: null,
        countdownSeconds: 600,
        distributeFullPool: true,
      },
    });
    const entry = {
      submissionId: crypto.randomUUID(),
      password: "社区里的口令",
      forumUser: { username: "forum_first", name: "社区新人" },
    };
    const answers = [];
    for (let sent = 0; sent < 2; sent += 1) {
      const response = await claim(activity.id, entry);
      expect(response.status).toBe(200);
      answers.push(
        (await response.json()) as {
          result: string;
          registration: { id: string };
        },
      );
    }
    expect(answers.map(({ result }) => result)).toEqual([
      "registered",
      "registered",
    ]);
    const again = await claim(activity.id, {
      ...entry,
      submissionId: crypto.randomUUID(),
    });
    expect(again.status).toBe(200);
    expect(((await again.json()) as { result: string }).result).toBe(
      "already_registered",
    );
    expect(
      (
        await env.DB.prepare(
          "SELECT id, via FROM activity_registrations WHERE activity_id=?",
        )
          .bind(activity.id)
          .all()
      ).results,
    ).toEqual([{ id: answers[0]?.registration.id, via: "mini" }]);
  });

  it("does not make an account under a name another account here has", async () => {
    const activity = await running();
    await person("77");
    const taken = await claim(activity.id, {
      submissionId: crypto.randomUUID(),
      password: "社区里的口令",
      forumUser: { username: "MINI_77", name: "冒名" },
    });
    expect(taken.status).toBe(403);
    expect(
      ((await taken.json()) as { error: { code: string } }).error.code,
    ).toBe("SIGN_IN_FIRST");
    expect(
      await env.DB.prepare(
        "SELECT COUNT(*) AS n FROM users WHERE external_id='332940'",
      ).first("n"),
    ).toBe(0);
  });

  it("knows a first-timer by id alone in a 领取范围 until LINUX DO vouches for the name", async () => {
    const activity = await running({
      scope: { users: [{ username: "named_one", linuxDoId: null }] },
    });
    const body = () => ({
      submissionId: crypto.randomUUID(),
      password: "社区里的口令",
      forumUser: { username: "named_one", name: "被指定的人" },
    });
    const refused = await claim(activity.id, body());
    expect(refused.status).toBe(403);
    expect(
      ((await refused.json()) as { error: { code: string } }).error.code,
    ).toBe("SIGN_IN_FIRST");
    // Signed in with LINUX DO since: the name is theirs.
    await env.DB.prepare(
      "UPDATE users SET profile_seen_at=?, trust_level=1 WHERE external_id='332940'",
    )
      .bind(Date.now())
      .run();
    const allowed = await claim(activity.id, body());
    expect(((await allowed.json()) as { result: string }).result).toBe(
      "claimed",
    );
  });

  // docs/claim-blocklist-design.md §2: here the name they told counts.
  it("keeps out a first-timer whose name is in the 黑名单, and shows no one the list", async () => {
    const activity = await running({
      blocked: [{ username: "Named_One", linuxDoId: null }],
      scope: { users: [{ username: "named_one", linuxDoId: null }] },
    });
    const refused = await claim(activity.id, {
      submissionId: crypto.randomUUID(),
      password: "社区里的口令",
      forumUser: { username: "named_one", name: "黑名单里的人" },
    });
    expect(refused.status).toBe(403);
    expect(await refused.json()).toMatchObject({
      error: {
        code: "CLAIM_BLOCKED",
        message: "你在这个红包的黑名单里，不能领取。",
      },
    });
    const plain = await running({
      blocked: [{ username: "Named_One", linuxDoId: null }],
    });
    const shown = await (await read(plain.id)).text();
    expect(shown).not.toContain("blocked");
    expect(shown.toLowerCase()).not.toContain("named_one");
  });

  it("lets no one find a first-timer by the name the mini app told until LINUX DO vouches for it", async () => {
    // The name comes in the request body, unsigned: anyone could take one
    // not yet here (sweep 2026-11-21).
    const first = await claim((await running()).id, {
      submissionId: crypto.randomUUID(),
      password: "社区里的口令",
      forumUser: { username: "named_one", name: "被指定的人" },
    });
    expect(((await first.json()) as { result: string }).result).toBe("claimed");
    // The account it made has no sign-in at all: neither mark users/find.ts
    // VOUCHED reads.
    expect(
      await env.DB.prepare(
        "SELECT last_login_at, profile_seen_at FROM users WHERE external_id='332940'",
      ).first(),
    ).toEqual({ last_login_at: null, profile_seen_at: null });
    const asker = await actor();
    const ask = async (path: string) =>
      (
        await app.request(
          `${origin}${path}`,
          { headers: { Cookie: asker.cookie } },
          bindings,
        )
      ).json();
    const scopeOf = async (scope: LdcActivityInput["scope"]) => {
      const { id } = await running({ scope });
      const row = await env.DB.prepare(
        "SELECT config FROM activities WHERE id=?",
      )
        .bind(id)
        .first<{ config: string }>();
      return (JSON.parse(row?.config ?? "{}") as LdcActivityInput).scope;
    };
    // 指定的人's form, 批量添加 and 转账 find no one by that name (转账's
    // own route: balance-transfers.test.ts).
    expect(await ask("/api/people?username=named_one")).toEqual({
      person: null,
    });
    expect(await ask("/api/people/batch?username=named_one")).toEqual({
      people: [],
    });
    expect(await findRecipientByUsername(bindings, "named_one")).toBeNull();
    // A 指定的人 by that name, saved and opened, stays a name.
    expect(
      await scopeOf({ users: [{ username: "named_one", linuxDoId: null }] }),
    ).toEqual({ users: [{ username: "named_one", linuxDoId: null }] });
    // Even beside that account noted by id (as a scope saved before was).
    expect(
      await scopeOf({
        users: [
          { username: "named_one", linuxDoId: null },
          { username: "earlier_name", linuxDoId: "332940" },
        ],
      }),
    ).toEqual({
      users: [
        { username: "named_one", linuxDoId: null },
        { username: "earlier_name", linuxDoId: "332940" },
      ],
    });
    // Someone else with that name signs in with LINUX DO: a scope already
    // noted by the first-timer's id goes to them, not the unvouched account.
    const now = Date.now();
    await env.DB.prepare(
      `INSERT INTO users (id, provider, external_id, username, display_name, active, created_at, updated_at, last_login_at, profile_seen_at)
        VALUES (?, 'linux_do', '4242', 'Named_One', '真的那位', 1, ?, ?, ?, ?)`,
    )
      .bind(crypto.randomUUID(), now, now, now, now)
      .run();
    expect(
      await scopeOf({
        users: [{ username: "named_one", linuxDoId: "332940" }],
      }),
    ).toEqual({ users: [{ username: "Named_One", linuxDoId: "4242" }] });
    expect(await ask("/api/people?username=named_one")).toMatchObject({
      person: { linuxDoId: "4242" },
    });
    // Once LINUX DO vouches for the first-timer's own name, they are found.
    await env.DB.prepare(
      "UPDATE users SET username='first_one', profile_seen_at=? WHERE external_id='332940'",
    )
      .bind(now)
      .run();
    expect(await ask("/api/people?username=first_one")).toMatchObject({
      person: { linuxDoId: "332940" },
    });
    // Someone whose last LINUX DO sign-in came before profile_seen_at
    // existed (2026-10-22): last_login_at alone vouches for the name
    // (sweep 2026-11-21).
    await env.DB.prepare(
      `INSERT INTO users (id, provider, external_id, username, display_name, active, created_at, updated_at, last_login_at)
        VALUES (?, 'linux_do', '5151', 'Signed_Before', '老朋友', 1, ?, ?, ?)`,
    )
      .bind(crypto.randomUUID(), now, now, now)
      .run();
    expect(await ask("/api/people?username=signed_before")).toMatchObject({
      person: { linuxDoId: "5151" },
    });
    expect(await ask("/api/people/batch?username=signed_before")).toMatchObject(
      { people: [{ linuxDoId: "5151" }] },
    );
    expect(
      await findRecipientByUsername(bindings, "signed_before"),
    ).toMatchObject({ external_id: "5151" });
    expect(
      await scopeOf({
        users: [{ username: "signed_before", linuxDoId: null }],
      }),
    ).toEqual({ users: [{ username: "Signed_Before", linuxDoId: "5151" }] });
  });

  it("keeps the 信任等级 the 社区 signs: a first-timer's account has it, and a 领取范围 by level knows them", async () => {
    const activity = await running({ scope: { levels: [2, 3, 4] } });
    const body = () => ({
      submissionId: crypto.randomUUID(),
      password: "社区里的口令",
      forumUser: { username: "level_one", name: "一级" },
    });
    // Signed at Lv1: outside, said plainly (no sign-in would change it).
    const outside = await claim(activity.id, body(), "332940", {
      trust_level: 1,
    });
    expect(outside.status).toBe(403);
    expect(
      ((await outside.json()) as { error: { code: string } }).error.code,
    ).toBe("NOT_IN_SCOPE");
    const level = () =>
      env.DB.prepare("SELECT trust_level FROM users WHERE external_id='332940'")
        .first<{ trust_level: number | null }>()
        .then((row) => row?.trust_level);
    expect(await level()).toBe(1);
    // Lv2 since, by a newer token: in.
    await advanceAttemptCooldown(
      env.DB,
      (
        await env.DB.prepare(
          "SELECT id FROM users WHERE external_id='332940'",
        ).first<{ id: string }>()
      )?.id ?? "",
    );
    const inside = await claim(activity.id, body(), "332940", {
      trust_level: 2,
    });
    expect(((await inside.json()) as { result: string }).result).toBe(
      "claimed",
    );
    expect(await level()).toBe(2);
  });

  it("refuses a 信任等级 outside 0–4 as any token off", async () => {
    const activity = await running();
    const response = await claim(
      activity.id,
      { submissionId: crypto.randomUUID(), password: "社区里的口令" },
      "332940",
      { trust_level: 5 },
    );
    expect(response.status).toBe(401);
  });

  it("claims, and the read has their claim after", async () => {
    const activity = await running();
    await person("332940");
    const response = await claim(activity.id, {
      submissionId: crypto.randomUUID(),
      password: "社区里的口令",
    });
    expect(response.status).toBe(200);
    const result = (await response.json()) as {
      result: string;
      claim: { amount: string };
    };
    expect(result.result).toBe("claimed");
    expect(result.claim.amount).toBe("1.00");
    const body = (await (
      await read(activity.id)
    ).json()) as MiniHongbaoResponse;
    expect(body.known).toBe(true);
    expect(body.author).toBe(false);
    expect(body.participation.claim?.amount).toBe("1.00");
  });

  it("says when the 红包 is the reader's own, and reads its 名单 as 红包站 shows everyone", async () => {
    const activity = await running();
    const own = (await (
      await read(activity.id, "1")
    ).json()) as MiniHongbaoResponse;
    expect(own.author).toBe(true);
    await person("332940");
    await claim(activity.id, {
      submissionId: crypto.randomUUID(),
      password: "社区里的口令",
    });
    const response = await roster(activity.id, "claims");
    expect(response.status).toBe(200);
    const page = (await response.json()) as PublicRecipientList;
    expect(page.items.map((item) => item.username)).toEqual(["mini_332940"]);
    // Not the sender's view: no 口令, no payment.
    expect(page.items[0]).not.toHaveProperty("password");
    expect(page.items[0]).not.toHaveProperty("payment");
    expect(page.nextCursor).toBeNull();
    const signups = await roster(activity.id, "registrations");
    expect(((await signups.json()) as { items: unknown[] }).items).toEqual([]);
    expect((await roster(activity.id, "everyone")).status).toBe(400);
  });

  it("names each person's picture by their 社区 id, for the 社区 to lend", async () => {
    const activity = await running();
    await person("332940");
    await claim(activity.id, {
      submissionId: crypto.randomUUID(),
      password: "社区里的口令",
    });
    const body = (await (
      await read(activity.id)
    ).json()) as MiniHongbaoResponse;
    // The sender is LINUX DO's 1 (ownerId); the claimer has no picture here.
    expect(body.activity.author.avatarUrl).toBe(forumAvatar("1"));
    const page = (await (
      await roster(activity.id, "claims")
    ).json()) as PublicRecipientList;
    expect(page.items[0]?.avatarUrl).toBe(forumAvatar("332940"));
    // A name two accounts share: no picture rather than someone else's.
    await createDb(env.DB).insert(users).values({
      id: crypto.randomUUID(),
      externalId: "332941",
      username: "mini_332940",
      displayName: "Another",
      avatarUrl: null,
      createdAt: new Date(),
      updatedAt: new Date(),
    });
    const shared = (await (
      await roster(activity.id, "claims")
    ).json()) as PublicRecipientList;
    expect(shared.items[0]?.avatarUrl).toBeNull();
  });

  it("pages the 名单 with a mark the 社区 can send (at most 200 bytes)", async () => {
    const activity = await running({
      participationMode: "direct",
      passwords: [],
      money: { mode: "fixed", totalAmount: "22.00", count: 22 },
    });
    for (let n = 1; n <= 22; n += 1) {
      await person(`${1000 + n}`);
      await claim(
        activity.id,
        { submissionId: crypto.randomUUID() },
        `${1000 + n}`,
      );
    }
    const first = (await (
      await roster(activity.id, "claims")
    ).json()) as PublicRecipientList;
    expect(first.items).toHaveLength(20);
    const mark = first.nextCursor ?? "";
    expect(new TextEncoder().encode(mark).length).toBeLessThanOrEqual(200);
    const second = (await (
      await roster(activity.id, "claims", mark)
    ).json()) as PublicRecipientList;
    expect(second.items.map((item) => item.username)).toEqual([
      "mini_1021",
      "mini_1022",
    ]);
    expect(second.nextCursor).toBeNull();
    expect((await roster(activity.id, "claims", "not-a-mark")).status).toBe(
      400,
    );
  });

  it("claims a 红包 without a 口令, and sends a human check's to 红包站", async () => {
    await person("332940");
    const direct = await running({
      participationMode: "direct",
      passwords: [],
    });
    const response = await claim(direct.id, {
      submissionId: crypto.randomUUID(),
    });
    expect(((await response.json()) as { result: string }).result).toBe(
      "claimed",
    );
    const checked = await running({
      participationMode: "direct",
      passwords: [],
      humanCheck: true,
    });
    const elsewhere = await claim(checked.id, {
      submissionId: crypto.randomUUID(),
    });
    expect(elsewhere.status).toBe(409);
  });

  it("on the production site, shows a sandbox build the 红包 and lets it claim nothing", async () => {
    const activity = await running();
    const production = { ...bindings, MINI_APP_CHANNEL: "production" };
    const ask = async (
      path: string,
      channel: string,
      init: RequestInit = {},
      method = "GET",
    ) => {
      const jwt = await token(path.split("?")[0] ?? path, {
        claims: {
          channel,
          htm: method,
          query_keys: ["id", "kind", "cursor"],
        },
      });
      return app.request(
        `${origin}${path}`,
        {
          ...init,
          method,
          headers: {
            Origin: forum,
            Authorization: `Bearer ${jwt}`,
            "Content-Type": "application/json",
          },
        },
        production,
      );
    };
    const sandbox = await ask(`/api/mini/hongbao?id=${activity.id}`, "sandbox");
    expect(sandbox.status).toBe(200);
    const read = (await sandbox.json()) as MiniHongbaoResponse;
    expect(read.activity.title).toBe("社区里领的红包");
    expect(read.lookOnly).toBe(true);
    expect(
      (await ask(`/api/mini/roster?id=${activity.id}&kind=claims`, "sandbox"))
        .status,
    ).toBe(200);
    const refused = await ask(
      `/api/mini/claim?id=${activity.id}`,
      "sandbox",
      {
        body: JSON.stringify({
          submissionId: crypto.randomUUID(),
          password: "社区里的口令",
          forumUser: { username: "sandbox_one", name: "沙箱里的人" },
        }),
      },
      "POST",
    );
    expect(refused.status).toBe(403);
    expect(
      ((await refused.json()) as { error: { code: string } }).error.code,
    ).toBe("LOOK_ONLY");
    // Nothing written: no account made, no claim.
    expect(
      await env.DB.prepare(
        "SELECT COUNT(*) AS n FROM users WHERE external_id='332940'",
      ).first("n"),
    ).toBe(0);
    expect(
      await env.DB.prepare("SELECT COUNT(*) AS n FROM claims").first("n"),
    ).toBe(0);
    // The published version claims as before.
    const published = (await (
      await ask(`/api/mini/hongbao?id=${activity.id}`, "production")
    ).json()) as MiniHongbaoResponse;
    expect(published.lookOnly).toBe(false);
  });
});

describe("社区小程序's live channel", () => {
  it("needs the forum's own handshake", async () => {
    const activity = await running();
    expect(
      (await upgrade(activity.id, { origin: "https://evil.example" })).status,
    ).toBe(401);
    expect(
      (await upgrade(activity.id, { claims: { scopes: ["network.request"] } }))
        .status,
    ).toBe(401);
  });

  it("pushes the lighter read and who is watching, and counts the forum's viewers", async () => {
    const activity = await running();
    const { heard } = await connect(activity.id);
    await vi.waitFor(() =>
      expect(heard.some((message) => message.type === "viewers")).toBe(true),
    );
    const first = heard.find((message) => message.type === "activity");
    if (first?.type !== "activity") throw new Error("no read");
    expect(first.activity.title).toBe("社区里领的红包");
    expect(first.activity).not.toHaveProperty("beforeInfo");
    expect(first.activity).not.toHaveProperty("rosterPreview");
    await person("40");
    await claim(
      activity.id,
      { submissionId: crypto.randomUUID(), password: "社区里的口令" },
      "40",
    );
    await vi.waitFor(
      () => {
        const last = heard
          .filter((message) => message.type === "activity")
          .at(-1);
        expect(
          last?.type === "activity" && last.activity.quantity.mode === "exact"
            ? last.activity.quantity.claimed
            : null,
        ).toBe(1);
      },
      { timeout: 3000 },
    );
  });

  it("says a payment's place in line from 0.3.0 on; an older one would take it for a 红包", async () => {
    const activity = await running();
    await person("41");
    const newer = await connect(activity.id, { sub: "41", version: "0.3.0" });
    const older = await connect(activity.id, { sub: "41", version: "0.2.5" });
    await claim(
      activity.id,
      { submissionId: crypto.randomUUID(), password: "社区里的口令" },
      "41",
    );
    const place = { type: "place", ahead: 0 };
    await vi.waitFor(
      () => expect(newer.heard).toContainEqual(expect.objectContaining(place)),
      { timeout: 4000 },
    );
    expect(older.heard).not.toContainEqual(expect.objectContaining(place));
    const lineOf = async (version: string) => {
      const jwt = await token("/api/mini/hongbao", {
        claims: { sub: "41", version },
      });
      const response = await app.request(
        `${origin}/api/mini/hongbao?id=${activity.id}`,
        { headers: { Origin: forum, Authorization: `Bearer ${jwt}` } },
        bindings,
      );
      const read = (await response.json()) as MiniHongbaoResponse;
      return read.participation.claim?.payment?.line;
    };
    expect(await lineOf("0.3.0")).toMatchObject({ ahead: 0 });
    expect(await lineOf("0.2.5")).toBeUndefined();
  });

  it("pushes the whole lighter read, however long (no 4 KiB cap since 2026-11-08)", () => {
    const long = "长".repeat(3000);
    const message = JSON.parse(
      liveMiniMessage(
        {
          title: long,
          beforeInfo: "说明",
          author: { id: "a" },
        } as unknown as PublicActivity,
        7,
      ),
    ) as MiniLiveMessage;
    expect(message.type).toBe("activity");
    if (message.type !== "activity") return;
    expect(message.seq).toBe(7);
    expect(message.activity.title).toBe(long);
    expect(message.activity).not.toHaveProperty("beforeInfo");
    expect(message.activity).not.toHaveProperty("author");
  });

  it("keeps its sockets, which send no pings, when the object lets silent pages go (06 §13)", async () => {
    const activity = await running();
    const first = await connect(activity.id);
    // Three minutes on: a page's socket this quiet would go; the 社区's stays.
    const clock = vi
      .spyOn(Date, "now")
      .mockReturnValue(Date.now() + 3 * 60_000 + 1_000);
    try {
      const second = await connect(activity.id);
      expect(second.closed).toEqual([]);
      await new Promise((resolve) => setTimeout(resolve, 500));
      expect(first.closed).toEqual([]);
      expect(first.socket.readyState).toBe(WebSocket.OPEN);
    } finally {
      clock.mockRestore();
    }
  });

  it("keeps a socket past its token's end: the alarm waits for the 红包's own time alone", async () => {
    const activity = await running();
    const now = Math.floor(Date.now() / 1000);
    const ending = { iat: now - 1, nbf: now - 1, exp: now + 1 };
    const first = await connect(activity.id, ending);
    const { alarm, own } = await alarmOf(activity.id);
    expect(own).toBeGreaterThan(Date.now() + 60_000);
    expect(alarm).toBe(own);
    // The 社区 sets no time on a connection (2026-11-08): still open.
    await new Promise((resolve) => setTimeout(resolve, 1_500));
    expect(first.closed).toEqual([]);
    expect(first.socket.readyState).toBe(WebSocket.OPEN);
  });

  it("wakes for a socket's time left from before as for any, and goes back to the 红包's own", async () => {
    const activity = await running();
    await connect(activity.id);
    const set = await alarmOf(activity.id);
    expect(set.alarm).toBe(set.own);
    // An alarm set for a socket's closing time before 2026-11-08: the
    // 红包's own runs and finds its deadline still ahead.
    await runInDurableObject(objectOf(activity.id), (_instance, state) =>
      state.storage.setAlarm(Date.now() + 1_000),
    );
    expect(await wake(activity.id)).toBe(1);
    expect(await alarmOf(activity.id)).toEqual(set);
    // None of its own: nothing runs, and no alarm is left.
    await runInDurableObject(objectOf(activity.id), (_instance, state) =>
      state.storage.put("activityAlarm", 0),
    );
    expect(await wake(activity.id)).toBe(0);
  });

  it("runs an alarm set before the 红包's own time was kept, a socket there or not", async () => {
    const activity = await running();
    const viewer = await connect(activity.id);
    const earlier = Date.now() + 60_000;
    await runInDurableObject(
      objectOf(activity.id),
      async (_instance, state) => {
        await state.storage.delete("activityAlarm");
        await state.storage.setAlarm(earlier);
      },
    );
    await connect(activity.id, { sub: "40" });
    expect(await alarmOf(activity.id)).toEqual({
      alarm: earlier,
      own: undefined,
    });
    await env.DB.prepare("UPDATE activities SET deadline=? WHERE id=?")
      .bind(Date.now() - 1000, activity.id)
      .run();
    expect(await runDurableObjectAlarm(objectOf(activity.id))).toBe(true);
    expect(
      (
        await env.DB.prepare(
          "SELECT end_reason AS reason FROM activities WHERE id=?",
        )
          .bind(activity.id)
          .first<{ reason: string | null }>()
      )?.reason,
    ).toBe("expired");
    await vi.waitFor(() => expect(viewer.closed).toEqual([1000]));
  });

  it("keeps the 红包's own time due when it fails, for the runtime to try again", async () => {
    const activity = await running();
    await runInDurableObject(objectOf(activity.id), (_instance, state) =>
      state.storage.put("activityAlarm", Date.now() - 1),
    );
    await expect(
      wake(activity.id, () => Promise.reject(new Error("D1 unavailable"))),
    ).rejects.toThrow("D1 unavailable");
    const { own } = await alarmOf(activity.id);
    expect(own).toBeGreaterThan(0);
    expect(own).toBeLessThanOrEqual(Date.now());
  });
});

// Last in the file: a 打赏卡 is never deleted, so its owner cannot be
// cleared away before another test.
// Before 打赏: its cards stay (TIP_CARD_PERMANENT), so their people too.
describe("中转 (docs/mini-app-design.md §8)", () => {
  async function hop(sub: string, to: unknown) {
    const jwt = await token("/api/mini/hop", {
      claims: { sub, htm: "POST", query_keys: [] },
    });
    return app.request(
      `${origin}/api/mini/hop`,
      {
        method: "POST",
        headers: {
          Origin: forum,
          Authorization: `Bearer ${jwt}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ to }),
      },
      bindings,
    );
  }
  const go = (cookie?: string) =>
    app.request(
      `${origin}/api/mini/magic`,
      { headers: cookie ? { Cookie: cookie } : {} },
      bindings,
    );

  it("takes a path here or Credit 站, nothing else", async () => {
    for (const to of [
      "/%F0%9F%A7%A7/abc",
      "/points/1",
      "https://credit.linux.do/paying/online?order_no=1",
    ])
      expect((await hop("332940", to)).status).toBe(200);
    for (const to of [
      "//evil.example/x",
      "https://evil.example/",
      "https://user:pass@credit.linux.do/",
      "/a%2fb",
      "",
      42,
    ])
      expect((await hop("332940", to)).status).toBe(400);
  });

  it("takes a 发红包 link with a 说明 in it, up to its limit", async () => {
    const start = "/new?mode=fixed#beforeInfo=";
    const most = start + "a".repeat(MINI_HOP_MAX_CHARACTERS - start.length);
    expect((await hop("332940", most)).status).toBe(200);
    expect((await hop("332940", `${most}a`)).status).toBe(400);
    expect((await hop("332940", most.repeat(2))).status).toBe(413);
  });

  it("knows 发红包, whatever is filled in, and gives its address back as it was", async () => {
    const someone = await actor();
    const after = new URLSearchParams({
      password: "周末口令2026",
      beforeInfo: "第一行 & 100% #1 + 1\n第二行 😀",
    });
    for (const [to, kind] of [
      [`/new?mode=timed_draw&title=a%2Bb+%26#${after}`, "send"],
      ["/new", "send"],
      ["/new#x", "send"],
      ["/news?mode=code", "page"],
    ]) {
      expect((await hop(someone.externalId, to)).status).toBe(200);
      const { hop: shown } = (await (
        await go(someone.cookie)
      ).json()) as MiniMagic;
      expect(shown).toMatchObject({ to, kind, title: null });
    }
  });

  it("tells whoever is signed in what their 社区 self asked for last, and what it is", async () => {
    const read = async (cookie?: string) => {
      const response = await go(cookie);
      return {
        status: response.status,
        body:
          response.status === 200
            ? ((await response.json()) as MiniMagic)
            : null,
      };
    };
    expect((await read()).status).toBe(401);

    const someone = await actor();
    expect((await read(someone.cookie)).body).toEqual({ hop: null });
    const activity = await running();
    const path = `/${encodeURIComponent("🧧")}/${encodeURIComponent(encodeActivityEmoji(activity.id))}`;
    await hop(someone.externalId, "/tips");
    await hop(someone.externalId, path);
    const shown = (await read(someone.cookie)).body?.hop;
    expect(shown).toMatchObject({
      to: path,
      fresh: true,
      kind: "hongbao",
      title: "社区里领的红包",
    });

    await hop(someone.externalId, "https://credit.linux.do/paying/online?x=1");
    expect((await read(someone.cookie)).body?.hop).toMatchObject({
      kind: "credit",
      title: null,
    });

    // Another person's ask is not theirs.
    const other = await actor();
    expect((await read(other.cookie)).body).toEqual({ hop: null });

    // Too long ago: still told, no longer fresh (the page asks first).
    await env.DB.prepare(
      "UPDATE mini_hops SET created_at=? WHERE linux_do_id=?",
    )
      .bind(Date.now() - MINI_HOP_TTL_MS - 1, someone.externalId)
      .run();
    expect((await read(someone.cookie)).body?.hop?.fresh).toBe(false);
  });
});

describe("打赏 in the 社区", () => {
  it("reads a card for whoever the forum names, and a first tip makes their account", async () => {
    await env.DB.prepare(
      "UPDATE balance_settings SET tip_enabled=1 WHERE id='global'",
    ).run();
    const { createCard } = await import("../src/tips/cards");
    const owner = await person("880001");
    const card = await createCard(bindings, owner, {
      name: "个人页",
      style: "simple",
      palette: "lake",
      prompt: "",
      amounts: [{ amount: "5", label: "" }],
      defaultIndex: 0,
      allowOther: false,
      goal: null,
      showRecent: false,
      showTop: false,
      link: { kind: "profile" },
    });
    const get = async (path: string, sub: string, keys = ["id"]) =>
      app.request(
        `${origin}${path}`,
        {
          headers: {
            Origin: forum,
            Authorization: `Bearer ${await token(path.split("?")[0] ?? path, { claims: { sub, query_keys: keys } })}`,
          },
        },
        bindings,
      );
    const read = await get(`/api/mini/tip?id=${card.code}`, "880002");
    expect(read.status).toBe(200);
    const view = (await read.json()) as {
      card: { owner: { avatarUrl: string | null }; amounts: unknown[] };
      viewer: {
        signedIn: boolean;
        capEndpoint: string | null;
        methods: { checkout: { reason: string } };
      };
      lookOnly: boolean;
    };
    expect(view.viewer).toMatchObject({ signedIn: true, capEndpoint: null });
    expect(view.viewer.methods.checkout.reason).toBe("offline");
    expect(view.card.owner.avatarUrl).toBe(forumAvatar("880001"));

    const jwt = await token("/api/mini/tip-create", {
      claims: { sub: "880002", htm: "POST", channel: "sandbox" },
    });
    const tipped = await app.request(
      `${origin}/api/mini/tip-create?id=${card.code}`,
      {
        method: "POST",
        headers: {
          Origin: forum,
          Authorization: `Bearer ${jwt}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          requestId: crypto.randomUUID(),
          cardVersion: card.version,
          amount: "5",
          method: "checkout",
          forumUser: { username: "first_fan", name: "第一位" },
        }),
      },
      bindings,
    );
    // This environment does not reach Credit 站; the account is made first.
    expect(
      ((await tipped.json()) as { error: { code: string } }).error.code,
    ).toBe("TIP_OFFLINE");
    const made = await env.DB.prepare(
      "SELECT username FROM users WHERE external_id='880002'",
    ).first<{ username: string }>();
    expect(made?.username).toBe("first_fan");

    const home = await get("/api/mini/tips-home", "880001", []);
    const mine = (await home.json()) as {
      known: boolean;
      cards: { code: string }[];
      recent: Record<string, unknown[]>;
    };
    expect(mine.known).toBe(true);
    expect(mine.cards.map((item) => item.code)).toEqual([card.code]);
    // Each card's own last tips, for its page: none done here yet.
    expect(mine.recent).toEqual({ [card.code]: [] });
  });
});
