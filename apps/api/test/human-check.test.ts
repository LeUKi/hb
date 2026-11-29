import { env } from "cloudflare:test";
import {
  type ActivityError,
  type ActivityInput,
  type ClaimResult,
  emptyActivityInput,
  type LdcActivityInput,
} from "@hb/contracts";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { passesHumanCheck } from "../src/activities/human-check";
import {
  createActivity,
  getPublicActivity,
  openActivity,
  updateActivity,
} from "../src/activities/service";
import { app } from "../src/app";
import { createDb } from "../src/db/client";
import { sessions, users } from "../src/db/schema";
import type { ApiBindings } from "../src/env";
import { createMerchant } from "../src/payments/merchants";
import { sha256Hex } from "../src/security/crypto";
import { advanceAttemptCooldown } from "./advance-attempt-cooldown";

const origin = "https://hb.example.com";
const siteverify = "https://challenges.cloudflare.com/turnstile/v0/siteverify";
/** The test key the Workers runtime runs with (vitest.config.ts). */
const testSiteKey = "1x00000000000000000000AA";
const bindings: ApiBindings = {
  ...env,
  APP_ORIGIN: origin,
  LDC_TIMED_DRAW_ENABLED: "true",
};
type Actor = { id: string; cookie: string; csrf: string };
let owner: Actor;
let alice: Actor;
let merchantId: string;
let actorNumber = 70_000;

async function actor(): Promise<Actor> {
  const id = crypto.randomUUID();
  const token = crypto.randomUUID();
  const csrf = crypto.randomUUID();
  const number = ++actorNumber;
  const now = new Date();
  const db = createDb(env.DB);
  await db.insert(users).values({
    id,
    externalId: String(number),
    username: `Human${number}`,
    displayName: `参与者 ${number}`,
    createdAt: now,
    updatedAt: now,
  });
  await db.insert(sessions).values({
    tokenHash: await sha256Hex(`hb.session-token.v1:${token}`),
    userId: id,
    csrfToken: csrf,
    createdAt: now,
    lastSeenAt: now,
    expiresAt: new Date(now.getTime() + 3_600_000),
  });
  return { id, cookie: `hb_session=${token}`, csrf };
}

function post(path: string, user: Actor, body: unknown) {
  return app.request(
    `${origin}${path}`,
    {
      method: "POST",
      headers: {
        Cookie: user.cookie,
        Origin: origin,
        "Content-Type": "application/json",
        "X-CSRF-Token": user.csrf,
      },
      body: JSON.stringify(body),
    },
    bindings,
  );
}

const claim = (id: string, body: Record<string, unknown>) =>
  post(`/api/activities/${id}/claim`, alice, body);

function input(extra: Partial<LdcActivityInput> = {}): LdcActivityInput {
  return {
    ...emptyActivityInput(),
    title: "要人机验证的红包",
    participationMode: "direct",
    passwords: [],
    merchantId,
    money: { mode: "fixed", totalAmount: "2.00", count: 2 },
    humanCheck: true,
    ...extra,
  };
}

async function save(activity: ActivityInput, environment = bindings) {
  const draft = await createActivity(environment, owner.id, {
    requestId: crypto.randomUUID(),
    activity,
  });
  return openActivity(bindings, draft.id, owner.id, draft.version);
}

/** Siteverify answers with `outcome`; what it was asked is kept. */
function answer(...outcomes: unknown[]) {
  const asked: FormData[] = [];
  const spy = vi
    .spyOn(globalThis, "fetch")
    .mockImplementation(async (url, init) => {
      if (String(url) !== siteverify) throw new Error(`Unexpected ${url}`);
      asked.push(init?.body as FormData);
      const outcome = outcomes[Math.min(asked.length, outcomes.length) - 1];
      if (outcome instanceof Error) throw outcome;
      return Response.json(outcome);
    });
  return { asked, spy };
}

async function counts(id: string) {
  return env.DB.prepare(`SELECT
    (SELECT COUNT(*) FROM claims WHERE activity_id=?) AS claims,
    (SELECT COUNT(*) FROM activity_registrations WHERE activity_id=?) AS registrations,
    (SELECT COUNT(*) FROM redemption_submissions WHERE activity_id=?) AS submissions`)
    .bind(id, id, id)
    .first();
}

beforeEach(async () => {
  [owner, alice] = await Promise.all([actor(), actor()]);
  const merchant = await createMerchant(bindings, owner.id, {
    requestId: crypto.randomUUID(),
    clientId: `human_${owner.id.replaceAll("-", "")}`,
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

describe("领取前人机验证", () => {
  it("asks before a claim would go ahead, writing nothing, then claims with a passing token", async () => {
    const activity = await save(input());
    expect(await getPublicActivity(bindings, activity.id)).toMatchObject({
      humanCheck: true,
    });
    const submissionId = crypto.randomUUID();
    const asked = await claim(activity.id, {
      submissionId,
      participationMode: "direct",
    });
    expect(asked.status).toBe(403);
    expect((await asked.json()) as ActivityError).toMatchObject({
      error: { code: "HUMAN_CHECK_REQUIRED" },
      humanCheck: { siteKey: testSiteKey, action: "claim", cData: activity.id },
    });
    expect(await counts(activity.id)).toMatchObject({
      claims: 0,
      submissions: 0,
    });

    const { asked: verified } = answer({ success: true });
    const claimed = await claim(activity.id, {
      submissionId,
      participationMode: "direct",
      humanToken: "XXXX.DUMMY.TOKEN.XXXX",
    });
    // No cooldown was started by the request that only asked.
    expect(claimed.status).toBe(200);
    expect(((await claimed.json()) as ClaimResult).result).toBe("claimed");
    expect(verified).toHaveLength(1);
    expect(verified[0]?.get("response")).toBe("XXXX.DUMMY.TOKEN.XXXX");
    expect(verified[0]?.get("secret")).toBe(
      "1x0000000000000000000000000000000AA",
    );
  });

  it("asks again for a failing token, and a spent one still replays its submission", async () => {
    const activity = await save(input());
    const submissionId = crypto.randomUUID();
    const body = {
      submissionId,
      participationMode: "direct",
      humanToken: "token",
    };
    answer(
      { success: false, "error-codes": ["invalid-input-response"] },
      { success: true },
      { success: false, "error-codes": ["timeout-or-duplicate"] },
    );
    const refused = await claim(activity.id, body);
    expect(refused.status).toBe(403);
    expect(((await refused.json()) as ActivityError).error.code).toBe(
      "HUMAN_CHECK_REQUIRED",
    );
    // The claim itself, without the cooldown's clock.
    const claimOf = async (response: Response) => {
      const { attemptCooldown: _clock, ...result } =
        (await response.json()) as ClaimResult & { attemptCooldown?: unknown };
      return result;
    };
    const first = await claimOf(await claim(activity.id, body));
    expect(first.result).toBe("claimed");
    // The answer was lost: 重试原提交 sends it again, token and all.
    const replay = await claim(activity.id, body);
    expect(replay.status).toBe(200);
    expect(await claimOf(replay)).toEqual(first);
    const { humanToken: _spent, ...withoutToken } = body;
    expect(await claimOf(await claim(activity.id, withoutToken))).toEqual(
      first,
    );
    expect(await counts(activity.id)).toMatchObject({ claims: 1 });
  });

  it("asks for a 口令 红包 only once the 口令 is right", async () => {
    const activity = await save(
      input({ participationMode: "password", passwords: ["Secret123"] }),
    );
    const wrong = await claim(activity.id, {
      submissionId: crypto.randomUUID(),
      password: "Wrong1234",
    });
    expect(wrong.status).toBe(200);
    expect(((await wrong.json()) as ClaimResult).result).toBe("incorrect");
    await advanceAttemptCooldown(env.DB, alice.id);
    const submissionId = crypto.randomUUID();
    const right = await claim(activity.id, {
      submissionId,
      password: "Secret123",
    });
    expect(right.status).toBe(403);
    expect(((await right.json()) as ActivityError).humanCheck).toEqual({
      siteKey: testSiteKey,
      action: "claim",
      cData: activity.id,
    });
    answer({ success: true });
    const claimed = await claim(activity.id, {
      submissionId,
      password: "Secret123",
      humanToken: "token",
    });
    expect(((await claimed.json()) as ClaimResult).result).toBe("claimed");
  });

  it("asks a timed draw's sign-up as 报名", async () => {
    const activity = await save(
      input({
        allocation: "random",
        money: {
          mode: "timed_draw",
          algorithm: "double_mean_v1",
          totalAmount: "1.00",
          count: 1,
          participantLimit: null,
          countdownSeconds: 86400,
          distributeFullPool: true,
        },
      }),
    );
    const submissionId = crypto.randomUUID();
    const asked = await claim(activity.id, {
      submissionId,
      participationMode: "direct",
    });
    expect(asked.status).toBe(403);
    expect((await asked.json()) as ActivityError).toMatchObject({
      error: { message: "报名这个红包需要先通过人机验证。" },
      humanCheck: { action: "register", cData: activity.id },
    });
    answer({ success: true });
    const registered = await claim(activity.id, {
      submissionId,
      participationMode: "direct",
      humanToken: "token",
    });
    expect(((await registered.json()) as ClaimResult).result).toBe(
      "registered",
    );
    expect(await counts(activity.id)).toMatchObject({ registrations: 1 });
  });

  it("lets the claim through when Siteverify cannot answer, and logs it", async () => {
    const activity = await save(input());
    const logged = vi.spyOn(console, "error").mockImplementation(() => {});
    answer(new TypeError("network down"));
    const claimed = await claim(activity.id, {
      submissionId: crypto.randomUUID(),
      participationMode: "direct",
      humanToken: "token",
    });
    expect(((await claimed.json()) as ClaimResult).result).toBe("claimed");
    expect(logged).toHaveBeenCalledWith("human_check_unavailable", {
      activityId: activity.id,
      reason: "network",
    });
  });

  it("never calls Siteverify for a 红包 without the check", async () => {
    const activity = await save(input({ humanCheck: undefined }));
    expect(await getPublicActivity(bindings, activity.id)).not.toHaveProperty(
      "humanCheck",
    );
    const { spy } = answer({ success: true });
    const claimed = await claim(activity.id, {
      submissionId: crypto.randomUUID(),
      participationMode: "direct",
      humanToken: "token",
    });
    expect(((await claimed.json()) as ClaimResult).result).toBe("claimed");
    expect(spy).not.toHaveBeenCalled();
  });

  it("does not let the server-side single-match redemption skip the check", async () => {
    const activity = await save(
      input({ participationMode: "password", passwords: ["Shared9876"] }),
    );
    const response = await post("/api/redemptions", alice, {
      submissionId: crypto.randomUUID(),
      password: "Shared9876",
    });
    expect(response.status).toBe(403);
    expect(((await response.json()) as ActivityError).error.code).toBe(
      "HUMAN_CHECK_REQUIRED",
    );
    expect(await counts(activity.id)).toMatchObject({ claims: 0 });
  });

  it("checks a real key's token against this site, the action and the 红包", async () => {
    const real: ApiBindings = {
      ...bindings,
      TURNSTILE_SITE_KEY: "0x4AAAAAAATestOnlyKey",
      TURNSTILE_SECRET_KEY: "test-only-secret",
    };
    const challenge = {
      siteKey: "0x4AAAAAAATestOnlyKey",
      action: "claim" as const,
      cData: "activity-1",
    };
    const passing = {
      success: true,
      hostname: "hb.example.com",
      action: "claim",
      cdata: "activity-1",
    };
    const { asked } = answer(
      passing,
      { ...passing, cdata: "activity-2" },
      { ...passing, hostname: "evil.example.com" },
      { ...passing, action: "register" },
      { success: false, "error-codes": ["invalid-input-secret"] },
    );
    vi.spyOn(console, "error").mockImplementation(() => {});
    const results = [];
    for (let index = 0; index < 5; index++)
      results.push(await passesHumanCheck(real, challenge, "token", "1.2.3.4"));
    expect(results).toEqual([true, false, false, false, true]);
    expect(asked[0]?.get("secret")).toBe("test-only-secret");
    expect(asked[0]?.get("remoteip")).toBe("1.2.3.4");
  });

  it("turns on only where Turnstile has keys, and stays editable after opening", async () => {
    const bare: ApiBindings = { ...bindings, TURNSTILE_SITE_KEY: "" };
    await expect(save(input(), bare)).rejects.toMatchObject({
      code: "HUMAN_CHECK_UNAVAILABLE",
    });
    const plain = await save(input({ humanCheck: undefined }));
    const on = await updateActivity(bindings, plain.id, owner.id, {
      version: plain.version,
      activity: { ...plain.config, passwords: [], humanCheck: true },
    });
    expect(on.config.humanCheck).toBe(true);
    const off = await updateActivity(bindings, on.id, owner.id, {
      version: on.version,
      activity: { ...on.config, passwords: [], humanCheck: false },
    });
    expect(off.config.humanCheck).toBe(false);
    expect(await getPublicActivity(bindings, off.id)).not.toHaveProperty(
      "humanCheck",
    );
  });
});

/** A stand-in Cap service: siteverify answers with `outcomes` in turn. */
function capService(...outcomes: unknown[]) {
  const asked: { url: string; body: string | null }[] = [];
  const service = {
    async fetch(url: string | URL | Request, init?: RequestInit) {
      asked.push({ url: String(url), body: (init?.body as string) ?? null });
      const outcome = outcomes[Math.min(asked.length, outcomes.length) - 1];
      if (outcome instanceof Error) throw outcome;
      if (outcome instanceof Response) return outcome;
      return Response.json(outcome);
    },
  } as unknown as Fetcher;
  return { asked, bindings: { ...bindings, CAP: service } as ApiBindings };
}

function postWith(
  environment: ApiBindings,
  path: string,
  body: unknown,
  headers: Record<string, string> = {},
) {
  return app.request(
    `${origin}${path}`,
    {
      method: "POST",
      headers: {
        Cookie: alice.cookie,
        Origin: origin,
        "Content-Type": "application/json",
        "X-CSRF-Token": alice.csrf,
        ...headers,
      },
      body: typeof body === "string" ? body : JSON.stringify(body),
    },
    environment,
  );
}

describe("领取前人机验证：Cap", () => {
  it("asks for Cap at its own origin, and claims with a token for this 红包", async () => {
    const activity = await save(input({ humanCheckMethod: "cap" }));
    expect(await getPublicActivity(bindings, activity.id)).toMatchObject({
      humanCheck: true,
      humanCheckMethod: "cap",
    });
    const submissionId = crypto.randomUUID();
    const asked = await claim(activity.id, {
      submissionId,
      participationMode: "direct",
    });
    expect(asked.status).toBe(403);
    expect(((await asked.json()) as ActivityError).humanCheck).toEqual({
      method: "cap",
      siteKey: "hb-test",
      action: "claim",
      cData: activity.id,
      endpoint: `https://cap.test/hb-test/scope/claim:${activity.id}/`,
    });

    const cap = capService(
      { success: true, scope: `claim:${crypto.randomUUID()}` },
      { success: false, error: "invalid_token" },
      { success: true, scope: `claim:${activity.id}` },
    );
    const body = {
      submissionId,
      participationMode: "direct",
      humanToken: "id:part",
    };
    for (const _ of [1, 2]) {
      const refused = await postWith(
        cap.bindings,
        `/api/activities/${activity.id}/claim`,
        body,
      );
      expect(((await refused.json()) as ActivityError).error.code).toBe(
        "HUMAN_CHECK_REQUIRED",
      );
    }
    const claimed = await postWith(
      cap.bindings,
      `/api/activities/${activity.id}/claim`,
      body,
    );
    expect(((await claimed.json()) as ClaimResult).result).toBe("claimed");
    expect(cap.asked[2]?.url).toBe("https://cap.internal/hb-test/siteverify");
    expect(JSON.parse(cap.asked[2]?.body ?? "{}")).toEqual({
      secret: "test-cap-secret",
      response: "id:part",
    });
  });

  it("lets the claim through when Cap itself cannot answer, and logs it", async () => {
    const activity = await save(input({ humanCheckMethod: "cap" }));
    const logged = vi.spyOn(console, "error").mockImplementation(() => {});
    const cap = capService(
      new TypeError("unreachable"),
      new Response("bad secret", { status: 403 }),
    );
    for (const reason of ["network", "http_403"]) {
      const claimed = await postWith(
        cap.bindings,
        `/api/activities/${activity.id}/claim`,
        {
          submissionId: crypto.randomUUID(),
          participationMode: "direct",
          humanToken: "id:part",
        },
      );
      const result = (await claimed.json()) as ClaimResult;
      expect(["claimed", "already_claimed"]).toContain(result.result);
      expect(logged).toHaveBeenCalledWith("human_check_unavailable", {
        activityId: activity.id,
        method: "cap",
        reason,
      });
      await advanceAttemptCooldown(env.DB, alice.id);
    }
  });

  it("keeps Turnstile for a check turned on before there was a choice", async () => {
    const activity = await save(input());
    expect(await getPublicActivity(bindings, activity.id)).toMatchObject({
      humanCheckMethod: "turnstile",
    });
    await env.DB.prepare(
      "UPDATE activities SET config=json_remove(config,'$.humanCheckMethod') WHERE id=?",
    )
      .bind(activity.id)
      .run();
    const asked = await claim(activity.id, {
      submissionId: crypto.randomUUID(),
      participationMode: "direct",
    });
    expect(((await asked.json()) as ActivityError).humanCheck).toEqual({
      siteKey: testSiteKey,
      action: "claim",
      cData: activity.id,
    });
  });

  it("turns Cap on only where Cap is bound, and switches either way after opening", async () => {
    const bare: ApiBindings = { ...bindings, CAP_SECRET_KEY: "" };
    for (const missing of [bare, { ...bindings, CAP_ORIGIN: "" }])
      await expect(
        save(input({ humanCheckMethod: "cap" }), missing),
      ).rejects.toMatchObject({ code: "HUMAN_CHECK_UNAVAILABLE" });
    const turnstile = await save(input());
    await expect(
      updateActivity(bare, turnstile.id, owner.id, {
        version: turnstile.version,
        activity: {
          ...turnstile.config,
          passwords: [],
          humanCheckMethod: "cap",
        },
      }),
    ).rejects.toMatchObject({ code: "HUMAN_CHECK_UNAVAILABLE" });
    const cap = await updateActivity(bindings, turnstile.id, owner.id, {
      version: turnstile.version,
      activity: { ...turnstile.config, passwords: [], humanCheckMethod: "cap" },
    });
    expect(cap.config.humanCheckMethod).toBe("cap");
    // Off keeps no method; on again without one is Turnstile.
    const off = await updateActivity(bindings, cap.id, owner.id, {
      version: cap.version,
      activity: { ...cap.config, passwords: [], humanCheck: false },
    });
    expect(off.config.humanCheckMethod).toBeUndefined();
  });
});

describe("人机验证测试", () => {
  it("gives each kind's public keys, bound to no 红包, and null where one is missing", async () => {
    const keys = async (environment: ApiBindings) =>
      (await app.request("/api/site/human-check", {}, environment)).json();
    expect(await keys(bindings)).toEqual({
      turnstile: { siteKey: testSiteKey, action: "test" },
      cap: { endpoint: "https://cap.test/hb-test/scope/test/" },
    });
    expect(
      await keys({ ...bindings, CAP_ORIGIN: "", TURNSTILE_SITE_KEY: "" }),
    ).toEqual({ turnstile: null, cap: null });
  });
});
