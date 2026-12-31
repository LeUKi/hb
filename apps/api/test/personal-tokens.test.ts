import { env } from "cloudflare:test";
import {
  type ActivityInput,
  type ClaimResult,
  type CreatedPersonalToken,
  emptyActivityInput,
  type JudgeCheck,
  type LdcActivityInput,
  PERSONAL_TOKEN_RATE_LIMITS,
  type PersonalToken,
  type PersonalTokenAdminView,
} from "@hb/contracts";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createActivity, openActivity } from "../src/activities/service";
import { app } from "../src/app";
import type { ApiBindings } from "../src/env";
import { createMerchant } from "../src/payments/merchants";
import { sha256Hex } from "../src/security/crypto";
import {
  type Actor,
  actor,
  bindings,
  give,
  judgeSettings,
  origin,
  plus,
  settings,
  TESTS,
  unique,
} from "./code-fixtures";

// 个人令牌 (docs/personal-token-design.md): one account's token, good for its
// own records, 领取, 口令兑换, 附带网页认人 and 写判定器, and for nothing else.

let owner: Actor;
let alice: Actor;
let merchantId: string;

type Answer = {
  status: number;
  body: Record<string, unknown> & { error?: { code: string } };
};

async function call(
  method: string,
  path: string,
  options: {
    user?: Actor;
    token?: string;
    authorization?: string;
    body?: unknown;
    withOrigin?: boolean;
    env?: ApiBindings;
  } = {},
): Promise<Answer & { headers: Headers }> {
  const headers: Record<string, string> = {};
  if (options.user) {
    headers.Cookie = options.user.cookie;
    headers["X-CSRF-Token"] = options.user.csrf;
  }
  if (options.withOrigin ?? options.user !== undefined) headers.Origin = origin;
  if (options.token) headers.Authorization = `Bearer ${options.token}`;
  if (options.authorization) headers.Authorization = options.authorization;
  if (options.body !== undefined) headers["Content-Type"] = "application/json";
  const response = await app.request(
    `${origin}${path}`,
    {
      method,
      headers,
      ...(options.body === undefined
        ? {}
        : { body: JSON.stringify(options.body) }),
    },
    options.env ?? bindings,
  );
  const text = await response.text();
  return {
    status: response.status,
    headers: response.headers,
    body: text ? (JSON.parse(text) as Answer["body"]) : {},
  };
}

async function newToken(user: Actor, name = "脚本", lifetimeDays = 30) {
  const made = await call("POST", "/api/me/personal-tokens", {
    user,
    body: { name, lifetimeDays },
  });
  expect(made.status).toBe(200);
  return made.body as unknown as CreatedPersonalToken;
}

function ldc(extra: Partial<LdcActivityInput> = {}): LdcActivityInput {
  return {
    ...emptyActivityInput(),
    title: "令牌能领的红包",
    participationMode: "direct",
    passwords: [],
    merchantId,
    money: { mode: "fixed", totalAmount: "2.00", count: 2 },
    ...extra,
  };
}

async function opened(activity: ActivityInput) {
  const draft = await createActivity(bindings, owner.id, {
    requestId: crypto.randomUUID(),
    activity,
  });
  return openActivity(bindings, draft.id, owner.id, draft.version);
}

beforeEach(async () => {
  [owner, alice] = await Promise.all([actor(), actor()]);
  const merchant = await createMerchant(bindings, owner.id, {
    requestId: crypto.randomUUID(),
    clientId: `token_${owner.id.replaceAll("-", "")}`,
    label: "本地模拟商户",
    secret: "LOCAL-ONLY",
  });
  merchantId = merchant.id;
  await env.DB.prepare(`UPDATE attempt_rate_limits SET home_interval_seconds=5,
    activity_interval_seconds=2 WHERE id='global'`).run();
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe("个人令牌的管理", () => {
  it("is made by anyone signed in, shown once, and only its digest is kept", async () => {
    const { token, personalToken } = await newToken(alice);
    expect(token).toMatch(/^hbp_[A-Za-z0-9_-]{32}$/);
    expect(personalToken).toMatchObject({
      name: "脚本",
      lastFour: token.slice(-4),
      status: "active",
      useCount: 0,
      lastUsedAt: null,
    });
    expect(personalToken.expiresAt - personalToken.createdAt).toBe(
      30 * 86_400_000,
    );
    const row = await env.DB.prepare(
      "SELECT token_hash FROM personal_tokens WHERE id=?",
    )
      .bind(personalToken.id)
      .first<{ token_hash: string }>();
    expect(row?.token_hash).toBe(await sha256Hex(`personal-token:${token}`));
    const listed = await call("GET", "/api/me/personal-tokens", {
      user: alice,
    });
    expect(JSON.stringify(listed.body)).not.toContain(token);
    expect(listed.body).toMatchObject({
      items: [{ id: personalToken.id }],
      max: 10,
    });
  });

  it("takes only the lifetimes on offer and a short name", async () => {
    for (const body of [
      { name: "x", lifetimeDays: 7 },
      { name: "x", lifetimeDays: 366 },
      { name: "", lifetimeDays: 30 },
      { name: "一".repeat(21), lifetimeDays: 30 },
    ]) {
      const refused = await call("POST", "/api/me/personal-tokens", {
        user: alice,
        body,
      });
      expect(refused.status).toBe(400);
      expect(refused.body.error?.code).toBe("INVALID_PERSONAL_TOKEN_INPUT");
    }
  });

  it("keeps ten in use at most, and a stop is final", async () => {
    const made: CreatedPersonalToken[] = [];
    for (let i = 0; i < 10; i++) made.push(await newToken(alice, `t${i}`));
    const eleventh = await call("POST", "/api/me/personal-tokens", {
      user: alice,
      body: { name: "多一个", lifetimeDays: 30 },
    });
    expect(eleventh.status).toBe(409);
    expect(eleventh.body.error?.code).toBe("PERSONAL_TOKEN_LIMIT");

    const first = made[0] as CreatedPersonalToken;
    const stopped = await call(
      "POST",
      `/api/me/personal-tokens/${first.personalToken.id}/revoke`,
      { user: alice },
    );
    expect((stopped.body.personalToken as PersonalToken).status).toBe(
      "revoked",
    );
    expect(
      (await call("GET", "/api/session", { token: first.token })).status,
    ).toBe(401);
    // A stop is final, in the database too.
    await expect(
      env.DB.prepare("UPDATE personal_tokens SET revoked_at=NULL WHERE id=?")
        .bind(first.personalToken.id)
        .run(),
    ).rejects.toThrow(/winds down/);
    await expect(
      env.DB.prepare("DELETE FROM personal_tokens WHERE id=?")
        .bind(first.personalToken.id)
        .run(),
    ).rejects.toThrow(/permanent/);
    // Stopping one makes room for another.
    expect((await newToken(alice, "补上")).token).toMatch(/^hbp_/);
  });

  it("is someone else's to stop only by an admin, with the reason they will read", async () => {
    const { token, personalToken } = await newToken(alice);
    const notMine = await call(
      "POST",
      `/api/me/personal-tokens/${personalToken.id}/revoke`,
      { user: owner },
    );
    expect(notMine.status).toBe(404);
    const notAdmin = await call(
      "POST",
      `/api/admin/personal-tokens/${personalToken.id}/revoke`,
      { user: owner, body: { reason: "滥用" } },
    );
    expect(notAdmin.status).toBe(403);
    const asAdmin = { ...bindings, ADMIN_LINUX_DO_IDS: owner.externalId };
    const stopped = await call(
      "POST",
      `/api/admin/personal-tokens/${personalToken.id}/revoke`,
      { user: owner, body: { reason: "滥用" }, env: asAdmin },
    );
    expect(stopped.status).toBe(200);
    expect(stopped.body.personalToken).toMatchObject({
      status: "admin_revoked",
      revokeReason: "滥用",
    });
    // Where it was used from is its owner's to see.
    expect(stopped.body.personalToken).not.toHaveProperty("lastUsedIp");
    // And it is in 操作记录, by who stopped it and why.
    const audit = await call("GET", "/api/admin/audit?type=token_stop", {
      user: owner,
      env: asAdmin,
    });
    expect(audit.body.items).toMatchObject([
      {
        id: personalToken.id,
        actorUserId: owner.id,
        token: { ownerId: alice.id, reason: "滥用" },
      },
    ]);
    expect((await call("GET", "/api/session", { token })).status).toBe(401);
  });

  it("can never manage tokens itself", async () => {
    const { token, personalToken } = await newToken(alice);
    for (const [method, path, body] of [
      ["GET", "/api/me/personal-tokens", undefined],
      ["POST", "/api/me/personal-tokens", { name: "再来", lifetimeDays: 365 }],
      ["POST", `/api/me/personal-tokens/${personalToken.id}/revoke`, undefined],
    ] as const) {
      const refused = await call(method, path, { token, body });
      expect(refused.status).toBe(403);
      expect(refused.body.error?.code).toBe("PERSONAL_TOKEN_NOT_ALLOWED");
    }
  });
});

describe("个人令牌能做的事", () => {
  it("finds people by username, one or many, as 指定的人 does", async () => {
    const { token } = await newToken(alice);
    // Only someone who has signed in is found by name (users/find.ts).
    const { username } = (await env.DB.prepare(
      "UPDATE users SET last_login_at=1 WHERE id=? RETURNING username",
    )
      .bind(owner.id)
      .first<{ username: string }>()) ?? { username: "" };
    const name = encodeURIComponent(username);
    const person = { linuxDoId: owner.externalId, username };

    const one = await call("GET", `/api/people?username=${name}`, { token });
    expect(one.status).toBe(200);
    expect(one.body).toMatchObject({ person });
    expect(one.headers.get("Cache-Control")).toBe("no-store");
    const nobody = await call("GET", "/api/people?username=nobody_here", {
      token,
    });
    expect(nobody.body).toEqual({ person: null });
    const many = await call(
      "GET",
      `/api/people/batch?username=${name}&username=nobody_here`,
      { token },
    );
    expect(many.status).toBe(200);
    expect(many.body).toMatchObject({ people: [person] });

    for (const path of ["/api/people", "/api/people/batch"]) {
      const at = `${path}?username=${name}`;
      expect((await call("GET", at)).status).toBe(401);
      // A bad token never falls back to the cookie sent with it.
      const bad = await call("GET", at, { user: alice, token: "hbp_wrong" });
      expect(bad.status).toBe(401);
      expect(bad.body.error?.code).toBe("INVALID_PERSONAL_TOKEN");
    }
  });

  it("reads who it stands for, with no CSRF token and no cookie set", async () => {
    const { token } = await newToken(alice);
    const session = await call("GET", "/api/session", { token });
    expect(session.status).toBe(200);
    expect(session.body).toMatchObject({
      user: { id: alice.id },
      csrfToken: null,
    });
    expect(session.headers.get("Set-Cookie")).toBeNull();
    const claims = await call("GET", "/api/me/claims", { token });
    expect(claims.status).toBe(200);
    const activity = await opened(ldc());
    for (const path of [
      "/api/me/activities",
      "/api/me/history-summary",
      `/api/activities/${activity.id}/registration`,
      `/api/activities/${activity.id}/participation`,
    ])
      expect((await call("GET", path, { token })).status).toBe(200);
    // What a 红包's sender alone reads of it stays the page's.
    const sender = await newToken(owner);
    expect(
      (
        await call("GET", `/api/me/activities/${activity.id}`, {
          token: sender.token,
        })
      ).status,
    ).toBe(401);
    // Its last use, at most once a minute.
    await call("GET", "/api/me/claims", { token });
    const row = await env.DB.prepare(
      "SELECT use_count,last_used_at FROM personal_tokens WHERE user_id=?",
    )
      .bind(alice.id)
      .first<{ use_count: number; last_used_at: number | null }>();
    expect(row?.use_count).toBe(1);
    expect(row?.last_used_at).toEqual(expect.any(Number));
  });

  it("is a 401 when wrong, run out, or its account is stopped, and never falls back to the cookie", async () => {
    for (const authorization of [
      "Bearer hbp_aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
      "Bearer hbk_aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
      "Bearer nonsense",
    ]) {
      // alice's cookie rides along: still refused.
      const refused = await call("GET", "/api/me/claims", {
        user: alice,
        authorization,
      });
      expect(refused.status).toBe(401);
      expect(refused.body.error?.code).toBe("INVALID_PERSONAL_TOKEN");
    }
    // Run out: made long ago, its time past.
    const old = `hbp_${"b".repeat(32)}`;
    await env.DB.prepare(
      `INSERT INTO personal_tokens (id,user_id,name,token_hash,last_four,created_at,expires_at)
      VALUES (?,?,?,?,?,?,?)`,
    )
      .bind(
        crypto.randomUUID(),
        alice.id,
        "旧的",
        await sha256Hex(`personal-token:${old}`),
        old.slice(-4),
        Date.now() - 40 * 86_400_000,
        Date.now() - 10 * 86_400_000,
      )
      .run();
    expect((await call("GET", "/api/session", { token: old })).status).toBe(
      401,
    );
    const listed = await call("GET", "/api/me/personal-tokens", {
      user: alice,
    });
    expect(listed.body.items).toEqual([
      expect.objectContaining({ status: "expired" }),
    ]);
    // A stopped account's tokens stop with it.
    const { token } = await newToken(alice);
    await env.DB.prepare("UPDATE users SET active=0 WHERE id=?")
      .bind(alice.id)
      .run();
    expect((await call("GET", "/api/session", { token })).status).toBe(401);
  });

  it("领取 without Origin or CSRF, while the cookie still needs both", async () => {
    const activity = await opened(ldc());
    const { token } = await newToken(alice);
    // The cookie without its Origin: refused as before.
    const cookieOnly = await call(
      "POST",
      `/api/activities/${activity.id}/claim`,
      {
        user: alice,
        withOrigin: false,
        body: {
          submissionId: crypto.randomUUID(),
          participationMode: "direct",
        },
      },
    );
    expect(cookieOnly.status).toBe(403);
    const claimed = await call("POST", `/api/activities/${activity.id}/claim`, {
      token,
      body: { submissionId: crypto.randomUUID(), participationMode: "direct" },
    });
    expect(claimed.status).toBe(200);
    expect((claimed.body as unknown as ClaimResult).result).toBe("claimed");
    // Its claim is the account's own, seen with the cookie too.
    const mine = await call("GET", `/api/activities/${activity.id}/claim`, {
      user: alice,
    });
    expect(mine.body.claim).not.toBeNull();
    // The same account's cooldown: another claim at once waits.
    const other = await opened(ldc({ title: "第二个" }));
    const tooSoon = await call("POST", `/api/activities/${other.id}/claim`, {
      token,
      body: { submissionId: crypto.randomUUID(), participationMode: "direct" },
    });
    expect(tooSoon.status).toBe(429);
  });

  // Until 2026-12-31 both were written and then answered with an error: the
  // mark was made after, and a sign-up never changes once written.
  it("signs up for a 限时开奖, on its page or by its 口令, and the sign-up says so", async () => {
    const money: LdcActivityInput["money"] = {
      mode: "timed_draw",
      algorithm: "double_mean_v1",
      totalAmount: "2.00",
      count: 2,
      participantLimit: null,
      countdownSeconds: 600,
      distributeFullPool: true,
    };
    const { token } = await newToken(alice);
    const direct = await opened(ldc({ allocation: "random", money }));
    const signed = await call("POST", `/api/activities/${direct.id}/claim`, {
      token,
      body: { submissionId: crypto.randomUUID(), participationMode: "direct" },
    });
    expect(signed.status).toBe(200);
    expect((signed.body as unknown as ClaimResult).result).toBe("registered");

    const { token: owners } = await newToken(owner);
    const password = `开奖口令${crypto.randomUUID().slice(0, 8)}`;
    const secret = await opened(
      ldc({
        allocation: "random",
        money,
        participationMode: "password",
        passwords: [password],
      }),
    );
    const redeemed = await call("POST", "/api/redemptions", {
      token: owners,
      body: { submissionId: crypto.randomUUID(), password },
    });
    expect(redeemed.status).toBe(200);
    expect(redeemed.body.claimResult).toMatchObject({ result: "registered" });

    // With the cookie, no mark.
    await call("POST", `/api/activities/${direct.id}/claim`, {
      user: owner,
      body: { submissionId: crypto.randomUUID(), participationMode: "direct" },
    });
    const { results } = await env.DB.prepare(
      "SELECT activity_id AS id, user_id AS userId, via FROM activity_registrations WHERE activity_id IN (?,?)",
    )
      .bind(direct.id, secret.id)
      .all();
    expect(results).toHaveLength(2);
    expect(results).toEqual(
      expect.arrayContaining([
        { id: direct.id, userId: alice.id, via: "token" },
        { id: secret.id, userId: owner.id, via: "token" },
      ]),
    );
  });

  it("does not skip a human check", async () => {
    const activity = await opened(ldc({ humanCheck: true }));
    const { token } = await newToken(alice);
    const asked = await call("POST", `/api/activities/${activity.id}/claim`, {
      token,
      body: { submissionId: crypto.randomUUID(), participationMode: "direct" },
    });
    expect(asked.status).toBe(403);
    expect(asked.body.error?.code).toBe("HUMAN_CHECK_REQUIRED");
  });

  it("reaches 口令兑换, and no write that is the page's alone", async () => {
    const { token } = await newToken(alice);
    const discover = await call("POST", "/api/redemptions/discover", {
      token,
      body: { submissionId: crypto.randomUUID(), password: "没有这个口令123" },
    });
    // Past the door: what it finds is the service's answer, not a refusal of the token.
    expect([401, 403]).not.toContain(discover.status);
    // Making a 红包 is the page's: a token alone is refused.
    const create = await call("POST", "/api/activities", {
      token,
      body: { requestId: crypto.randomUUID(), activity: ldc() },
    });
    expect([401, 403]).toContain(create.status);
    // So is 🐟额's own list of transfers, which tokens do not read.
    const transfers = await call("GET", "/api/me/balance/api-keys", { token });
    expect(transfers.status).toBe(401);
  });
});

describe("个人令牌与附带网页", () => {
  it("asks for the page's signed identity, as the account", async () => {
    const admin = await actor();
    await settings({ hongbao_enabled: 1, page_enabled: 1 });
    await plus(owner);
    await give(admin, owner, "5.00");
    const { rewardType: _type, ...base } = emptyActivityInput();
    const activity = await opened({
      ...base,
      title: "带网页的红包",
      rewardType: "ldc",
      funding: "balance",
      merchantId: "",
      participationMode: "direct",
      passwords: [],
      money: { mode: "fixed", totalAmount: "1.00", count: 2 },
      pageUrl: "https://game.example.com/play",
    } as ActivityInput);
    const { token } = await newToken(alice);
    const signed = await call(
      "POST",
      `/api/activities/${activity.id}/page-identity`,
      {
        token,
        body: { nonce: "abc12345-xyz" },
      },
    );
    expect(signed.status).toBe(200);
    expect(signed.body.user).toMatchObject({ id: alice.externalId });
    expect(signed.body.token).toEqual(expect.any(String));

    // Where its sender turned 允许用令牌领 off, the page is the web's only.
    const closed = await opened({
      ...base,
      title: "只在网页上玩",
      rewardType: "ldc",
      funding: "balance",
      merchantId: "",
      participationMode: "direct",
      passwords: [],
      money: { mode: "fixed", totalAmount: "1.00", count: 2 },
      pageUrl: "https://game.example.com/play",
      allowTokens: false,
    } as ActivityInput);
    const refused = await call(
      "POST",
      `/api/activities/${closed.id}/page-identity`,
      { token, body: { nonce: "abc12345-xyz" } },
    );
    expect(refused.status).toBe(403);
    expect(refused.body.error?.code).toBe("TOKEN_CLAIMS_OFF");
  });
});

describe("个人令牌与判定器", () => {
  beforeEach(async () => {
    await judgeSettings({
      enabled: 1,
      daily_deploy_limit: 20,
      daily_open_limit: 20,
    });
    await plus(alice);
  });

  const deploy = (token: string, judge: unknown) =>
    call("POST", "/api/judge/check", {
      token,
      body: { code: unique(), tests: TESTS, judge },
    });

  it("deploys, reads, tries and withdraws one's own, with no Origin or CSRF", async () => {
    const { token } = await newToken(alice);
    const made = await deploy(token, { name: "命令行写的" });
    expect(made.status).toBe(200);
    const check = made.body.check as JudgeCheck;
    expect(check).toMatchObject({ passed: true, judge: { version: 1 } });
    const id = check.judge?.id ?? "";

    // It is the account's own, private to it, and counted with the page's.
    const onThePage = await call("GET", `/api/me/judges/${id}`, {
      user: alice,
    });
    expect(onThePage.body.judge).toMatchObject({
      name: "命令行写的",
      listed: false,
      codePublic: "ended",
    });
    const again = await call("POST", "/api/judge/check", {
      user: alice,
      body: { code: unique(), tests: TESTS, judge: { id } },
    });
    expect((again.body.check as JudgeCheck).deploysLeft).toBe(
      check.deploysLeft - 1,
    );

    const list = await call("GET", "/api/me/judges", { token });
    expect(list.body.items).toEqual([expect.objectContaining({ id })]);
    const version = await call("GET", `/api/me/judges/${id}/versions/1`, {
      token,
    });
    expect(version.body).toMatchObject({ tests: TESTS });
    // Out of the 广场: its author's page with the token, nobody's without.
    expect((await call("GET", `/api/judges/${id}`, { token })).status).toBe(
      200,
    );
    expect((await call("GET", `/api/judges/${id}`)).status).toBe(404);

    const tried = await call("POST", `/api/me/judges/${id}/versions/2/try`, {
      token,
      body: {
        params: {},
        hongbao: { title: "试", total: 100, count: 3, minEach: 1 },
        input: "flag{ok}",
      },
    });
    expect(tried.status).toBe(200);
    expect(tried.body).not.toHaveProperty("failure");
    const withdrawn = await call(
      "POST",
      `/api/me/judges/${id}/versions/2/withdraw`,
      { token },
    );
    expect(withdrawn.status).toBe(200);

    // The cookie still wants its Origin.
    const cookieOnly = await call("POST", "/api/judge/check", {
      user: alice,
      withOrigin: false,
      body: { code: unique(), tests: TESTS },
    });
    expect(cookieOnly.status).toBe(403);
  });

  it("never reaches another's, and the 站长's token reads as anyone's", async () => {
    const mine = await newToken(alice);
    const made = await deploy(mine.token, { name: "别人的" });
    const id = (made.body.check as JudgeCheck).judge?.id ?? "";
    const asAdmin = { ...bindings, ADMIN_LINUX_DO_IDS: owner.externalId };
    const { token } = await newToken(owner);
    for (const path of [
      `/api/judges/${id}`,
      `/api/judges/${id}/versions/1`,
      `/api/me/judges/${id}`,
      `/api/me/judges/${id}/versions/1`,
    ])
      expect((await call("GET", path, { token, env: asAdmin })).status).toBe(
        404,
      );
    expect(
      (await call("GET", `/api/judges/${id}`, { user: owner, env: asAdmin }))
        .status,
    ).toBe(200);
  });

  it("does not make code public, nor change what others see", async () => {
    const { token } = await newToken(alice);
    for (const extra of [
      { codePublic: "always" },
      { listing: { listed: true, featurable: true } },
    ]) {
      const refused = await deploy(token, { name: "要公开", ...extra });
      expect(refused.status).toBe(403);
      expect(refused.body.error?.code).toBe("PERSONAL_TOKEN_NOT_ALLOWED");
    }
    // Refused before the run: nothing made, nothing counted.
    expect((await call("GET", "/api/me/judges", { token })).body.items).toEqual(
      [],
    );
    const made = await deploy(token, {
      name: "不公开",
      codePublic: "ended",
      listing: { listed: false, featurable: true },
    });
    const check = made.body.check as JudgeCheck;
    const full = await newToken(alice, "对照");
    const next = await deploy(full.token, { id: check.judge?.id });
    expect(next.status).toBe(200);
    const runs = await env.DB.prepare(
      "SELECT COUNT(*) AS n FROM judge_versions v JOIN judges j ON j.id=v.judge_id WHERE j.author_id=?",
    )
      .bind(alice.id)
      .first<number>("n");
    expect(runs).toBe(2);
    expect((next.body.check as JudgeCheck).deploysLeft).toBe(
      check.deploysLeft - 1,
    );
    const id = check.judge?.id ?? "";
    for (const [path, body] of [
      [`/api/me/judges/${id}/listing`, { listed: true, featurable: true }],
      [`/api/me/judges/${id}/notice`, { notice: "公告", outdated: false }],
      [
        `/api/me/judges/${id}`,
        { name: "改名", description: "", codePublic: "always" },
      ],
    ] as const) {
      const refused = await call("PUT", path, { token, body });
      expect([401, 403]).toContain(refused.status);
    }
    const after = await call("GET", `/api/me/judges/${id}`, { token });
    expect(after.body.judge).toMatchObject({
      name: "不公开",
      listed: false,
      codePublic: "ended",
    });
  });

  it("stops with the 站长's switch, never falls back to the cookie, and is limited and counted as 写判定器", async () => {
    const { token } = await newToken(alice);
    const wrong = await call("GET", "/api/me/judges", {
      user: alice,
      authorization: `Bearer hbp_${"a".repeat(32)}`,
    });
    expect(wrong.status).toBe(401);
    const written: { blobs?: unknown[] }[] = [];
    const counted = {
      ...bindings,
      TOKEN_EVENTS: {
        writeDataPoint: (point: { blobs?: unknown[] }) =>
          void written.push(point),
      },
    } as unknown as ApiBindings;
    const missing = `/api/me/judges/${crypto.randomUUID()}/versions/1/withdraw`;
    const limit = PERSONAL_TOKEN_RATE_LIMITS.judge;
    for (let index = 0; index < limit; index++)
      expect(
        (await call("POST", missing, { token, env: counted })).status,
      ).toBe(404);
    expect((await call("POST", missing, { token, env: counted })).status).toBe(
      429,
    );
    expect(
      (await call("GET", "/api/me/judges", { token, env: counted })).status,
    ).toBe(200);
    expect(written[0]?.blobs?.slice(0, 2)).toEqual(["judge", "ok"]);
    expect(written[limit]?.blobs?.slice(0, 2)).toEqual(["judge", "limited"]);
    expect(written.at(-1)?.blobs?.slice(0, 2)).toEqual(["read", "ok"]);

    const setSwitch = (enabled: number) =>
      env.DB.prepare(
        "UPDATE personal_token_settings SET enabled=? WHERE id='global'",
      )
        .bind(enabled)
        .run();
    await setSwitch(0);
    try {
      const paused = await call("GET", "/api/me/judges", { token });
      expect(paused.body.error?.code).toBe("PERSONAL_TOKENS_PAUSED");
    } finally {
      await setSwitch(1);
    }
  });
});

describe("个人令牌的限制和统计", () => {
  it("is turned away while the 站长's switch is off, and the 站长 alone turns it", async () => {
    const { token } = await newToken(alice);
    const asAdmin = { ...bindings, ADMIN_LINUX_DO_IDS: owner.externalId };
    const read = await call("GET", "/api/admin/personal-tokens", {
      user: owner,
      env: asAdmin,
    });
    expect(read.status).toBe(200);
    const view = read.body as unknown as PersonalTokenAdminView;
    expect(view.settings.enabled).toBe(true);
    expect(view.limits).toEqual(PERSONAL_TOKEN_RATE_LIMITS);
    expect(view.usage.available).toBe(false);
    expect(
      (await call("GET", "/api/admin/personal-tokens", { user: alice })).status,
    ).toBe(403);

    const off = await call("PATCH", "/api/admin/personal-tokens/settings", {
      user: owner,
      env: asAdmin,
      body: { expectedVersion: view.settings.version, enabled: false },
    });
    expect(off.status).toBe(200);
    const paused = await call("GET", "/api/session", { token });
    expect(paused.status).toBe(403);
    expect(paused.body.error?.code).toBe("PERSONAL_TOKENS_PAUSED");
    // The page itself goes on as before.
    expect((await call("GET", "/api/session", { user: alice })).status).toBe(
      200,
    );
    // An old version is refused.
    expect(
      (
        await call("PATCH", "/api/admin/personal-tokens/settings", {
          user: owner,
          env: asAdmin,
          body: { expectedVersion: view.settings.version, enabled: true },
        })
      ).status,
    ).toBe(409);
    await call("PATCH", "/api/admin/personal-tokens/settings", {
      user: owner,
      env: asAdmin,
      body: { expectedVersion: view.settings.version + 1, enabled: true },
    });
    expect((await call("GET", "/api/session", { token })).status).toBe(200);
  });

  it("limits an account's minute, all its tokens together, and counts each request", async () => {
    const [first, second] = [
      await newToken(alice),
      await newToken(alice, "第二个"),
    ];
    const written: { indexes?: unknown[]; blobs?: unknown[] }[] = [];
    const counted = {
      ...bindings,
      TOKEN_EVENTS: {
        writeDataPoint: (point: { indexes?: unknown[]; blobs?: unknown[] }) =>
          void written.push(point),
      },
    } as unknown as ApiBindings;
    const limit = PERSONAL_TOKEN_RATE_LIMITS.square;
    const statuses: number[] = [];
    for (let index = 0; index <= limit; index++)
      statuses.push(
        (
          await call("GET", "/api/discovery/activities", {
            token: (index % 2 ? second : first).token,
            env: counted,
          })
        ).status,
      );
    expect(statuses.slice(0, limit).every((status) => status === 200)).toBe(
      true,
    );
    expect(statuses.at(-1)).toBe(429);
    // Other kinds have their own share.
    expect(
      (await call("GET", "/api/session", { token: first.token, env: counted }))
        .status,
    ).toBe(200);
    expect(written).toHaveLength(limit + 2);
    expect(written[0]).toEqual({
      indexes: [alice.id],
      blobs: ["square", "ok", first.personalToken.id],
      doubles: [1],
    });
    expect(written[limit]?.blobs?.slice(0, 2)).toEqual(["square", "limited"]);
    expect(written.at(-1)?.blobs?.slice(0, 2)).toEqual(["read", "ok"]);
  });

  it("shows someone their own usage only on the page, as unavailable until it can be read", async () => {
    const { token } = await newToken(alice);
    const mine = await call("GET", "/api/me/personal-tokens/usage", {
      user: alice,
    });
    expect(mine.status).toBe(200);
    expect(mine.body).toMatchObject({
      usage: { available: false, tokens: [] },
      limits: PERSONAL_TOKEN_RATE_LIMITS,
    });
    expect(
      (await call("GET", "/api/me/personal-tokens/usage", { token })).status,
    ).toBe(403);
  });
});

describe("允许用令牌领", () => {
  it("is the sender's to turn off and on, opened or not; off, a token neither claims nor lands a 口令 there", async () => {
    const input = ldc({ allowTokens: false });
    const activity = await opened(input);
    const { token } = await newToken(alice);
    const refused = await call("POST", `/api/activities/${activity.id}/claim`, {
      token,
      body: {
        submissionId: crypto.randomUUID(),
        participationMode: "direct",
      },
    });
    expect(refused.status).toBe(403);
    expect(refused.body.error?.code).toBe("TOKEN_CLAIMS_OFF");

    // Turned on after opening, with the 红包's own edit (the deadline as
    // it was kept, as the page sends it).
    const kept = await env.DB.prepare(
      "SELECT config FROM activities WHERE id=?",
    )
      .bind(activity.id)
      .first<{ config: string }>();
    const { deadline } = JSON.parse(kept?.config ?? "{}") as {
      deadline: LdcActivityInput["deadline"];
    };
    const edited = await call("PATCH", `/api/me/activities/${activity.id}`, {
      user: owner,
      body: {
        version: activity.version,
        activity: { ...input, deadline, allowTokens: true },
      },
    });
    expect(edited.status).toBe(200);
    const claimed = await call("POST", `/api/activities/${activity.id}/claim`, {
      token,
      body: { submissionId: crypto.randomUUID(), participationMode: "direct" },
    });
    expect((claimed.body as unknown as ClaimResult).result).toBe("claimed");

    // The 名单 marks it, the sender's list too.
    const roster = await call(
      "GET",
      `/api/activities/${activity.id}/recipients`,
      {},
    );
    expect(roster.body.items).toEqual([
      expect.objectContaining({ token: true }),
    ]);
    const theirs = await call(
      "GET",
      `/api/me/activities/${activity.id}/claims`,
      {
        user: owner,
      },
    );
    expect((theirs.body.items as { token?: true }[])[0]).toMatchObject({
      token: true,
    });
  });

  it("keeps a 口令 found with a token from 红包 that turned it off", async () => {
    const password = `令牌口令${crypto.randomUUID().slice(0, 8)}`;
    await opened(
      ldc({
        participationMode: "password",
        passwords: [password],
        allowTokens: false,
      }),
    );
    const { token } = await newToken(alice);
    const withToken = await call("POST", "/api/redemptions/discover", {
      token,
      body: { submissionId: crypto.randomUUID(), password },
    });
    expect(withToken.status).toBe(200);
    expect(withToken.body.result).toBe("none");
    // Another account (one account's 口令 attempts wait for each other).
    const bob = await actor();
    const onThePage = await call("POST", "/api/redemptions/discover", {
      user: bob,
      body: { submissionId: crypto.randomUUID(), password },
    });
    expect(onThePage.body.result).toBe("single");
  });
});
