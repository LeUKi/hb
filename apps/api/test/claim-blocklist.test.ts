import { env } from "cloudflare:test";
import {
  type ActivityLiveMessage,
  type ClaimBlocked,
  emptyActivityInput,
  type LdcActivityInput,
  type LdcMoney,
} from "@hb/contracts";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { claimActivity } from "../src/activities/claim-service";
import { refreshTimedDraw } from "../src/activities/draw-service";
import { endActivity } from "../src/activities/lifecycle";
import { registerForDraw } from "../src/activities/registration-service";
import { openScheduled, scheduleActivity } from "../src/activities/schedule";
import {
  createActivity,
  getManagedActivity,
  openActivity,
  updateActivity,
} from "../src/activities/service";
import { app } from "../src/app";
import { createDb } from "../src/db/client";
import { sessions, users } from "../src/db/schema";
import type { ApiBindings } from "../src/env";
import { createMerchant } from "../src/payments/merchants";
import { sha256Hex } from "../src/security/crypto";
import { resetMerchantHistory } from "./reset-merchant-history";

// 黑名单 (docs/claim-blocklist-design.md).
const origin = "https://hb.example.com";
const bindings: ApiBindings = {
  ...env,
  APP_ORIGIN: origin,
  LDC_TIMED_DRAW_ENABLED: "true",
};
let ownerId: string;
let merchantId: string;

async function person(
  username: string,
  linuxDoId: string,
  trustLevel: number | null = 2,
) {
  const id = crypto.randomUUID();
  const now = new Date();
  await createDb(env.DB)
    .insert(users)
    .values({
      id,
      externalId: linuxDoId,
      username,
      displayName: `昵称${username}`,
      trustLevel,
      createdAt: now,
      updatedAt: now,
      lastLoginAt: now,
      // Signed in with LINUX DO, so the name is theirs (users/find.ts VOUCHED).
      profileSeenAt: now,
    });
  return id;
}

/** Signed in, for the routes. */
async function signedIn(userId: string) {
  const token = crypto.randomUUID();
  const csrf = crypto.randomUUID();
  const now = new Date();
  await createDb(env.DB)
    .insert(sessions)
    .values({
      tokenHash: await sha256Hex(`hb.session-token.v1:${token}`),
      userId,
      csrfToken: csrf,
      createdAt: now,
      lastSeenAt: now,
      expiresAt: new Date(Date.now() + 3600000),
    });
  return { cookie: `hb_session=${token}`, csrf };
}

const byName = (...names: string[]): ClaimBlocked =>
  names.map((username) => ({ username, linuxDoId: null }));

function input(
  blocked: LdcActivityInput["blocked"],
  extra: Partial<LdcActivityInput> = {},
): LdcActivityInput {
  const { rewardType: _rewardType, ...base } = emptyActivityInput();
  return {
    ...base,
    title: "黑名单",
    passwords: ["blockkey1"],
    rewardType: "ldc",
    merchantId,
    money: { mode: "fixed", totalAmount: "1.00", count: 5 },
    blocked,
    ...extra,
  };
}

const draw: LdcMoney = {
  mode: "timed_draw",
  algorithm: "double_mean_v1",
  totalAmount: "1.00",
  count: 2,
  participantLimit: 2,
  countdownSeconds: 3600,
  distributeFullPool: true,
};

const save = (activity: LdcActivityInput) =>
  createActivity(bindings, ownerId, {
    requestId: crypto.randomUUID(),
    activity,
  });

async function open(activity: LdcActivityInput) {
  const saved = await save(activity);
  return openActivity(bindings, saved.id, ownerId, saved.version);
}

/** What its author reads: the config a form is filled from. */
async function readBack(id: string) {
  const managed = await getManagedActivity(bindings, id, ownerId);
  return {
    version: managed.version,
    config: managed.config as LdcActivityInput,
  };
}

/** Saves what was read with these changes, as the form does. */
async function edit(id: string, change: Partial<LdcActivityInput>) {
  const { version, config } = await readBack(id);
  const { blocked: _blocked, ...rest } = config;
  return updateActivity(bindings, id, ownerId, {
    version,
    activity: { ...rest, ...change },
  });
}

/** The list as the row holds it, its names not looked up again. */
async function stored(id: string) {
  const config = await env.DB.prepare(
    "SELECT config FROM activities WHERE id = ?",
  )
    .bind(id)
    .first<string>("config");
  return JSON.parse(config ?? "{}") as LdcActivityInput;
}

const claim = (id: string, userId: string, password = "blockkey1") =>
  claimActivity(bindings, id, userId, {
    submissionId: crypto.randomUUID(),
    password,
  });

const register = (id: string, userId: string) =>
  registerForDraw(bindings, id, userId, {
    submissionId: crypto.randomUUID(),
    password: "blockkey1",
  });

const refused = (action: Promise<unknown>) =>
  expect(action).rejects.toMatchObject({
    status: 403,
    code: "CLAIM_BLOCKED",
    message: "你在这个红包的黑名单里，不能领取。",
  });

async function traces(userId: string) {
  return env.DB.prepare(`SELECT
    (SELECT COUNT(*) FROM redemption_submissions WHERE user_id=?) AS submissions,
    (SELECT COUNT(*) FROM attempt_events WHERE user_id=?) AS attempts,
    (SELECT COUNT(*) FROM account_attempt_cooldowns WHERE user_id=?) AS cooldowns`)
    .bind(userId, userId, userId)
    .first();
}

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
      "global_redemptions",
      "attempt_events",
      "redemption_submissions",
      "account_attempt_cooldowns",
      "activity_draw_plans",
      "activity_registrations",
      "claims",
      "reward_inventory",
      "activity_passwords",
      "activities",
      "merchants",
      "sessions",
      "oauth_attempts",
      "users",
    ].map((table) => env.DB.prepare(`DELETE FROM ${table}`)),
  );
  ownerId = await person("owner", "900", 3);
  merchantId = (
    await createMerchant(bindings, ownerId, {
      requestId: crypto.randomUUID(),
      clientId: "blocked_app",
      label: "虚拟商户",
      secret: "fake-only",
    })
  ).id;
});

describe("黑名单", () => {
  it("notes who has been here by LINUX DO ID, the rest by name, one person once", async () => {
    await person("Known", "901");
    const saved = await save(
      input([
        { username: "known", linuxDoId: null },
        { username: "newcomer", linuxDoId: null },
        // The same person again, by ID under an earlier name.
        { username: "known_before", linuxDoId: "901" },
      ]),
    );
    const expected = [
      { username: "Known", linuxDoId: "901" },
      { username: "newcomer", linuxDoId: null },
    ];
    expect((await stored(saved.id)).blocked).toEqual(expected);
    expect((await readBack(saved.id)).config.blocked).toEqual(expected);
    // No one on it: no key at all.
    const none = await save(input([]));
    expect(await stored(none.id)).not.toHaveProperty("blocked");
  });

  it("turns them away before the 口令, its attempt or cooldown; the others claim", async () => {
    const barred = await person("barred", "902");
    // In by name only: they came after it was saved.
    const activity = await open(input(byName("Barred", "later")));
    const later = await person("later", "903");
    const other = await person("other", "904");
    for (const userId of [barred, later]) {
      await refused(claim(activity.id, userId));
      // A wrong 口令 says nothing more.
      await refused(claim(activity.id, userId, "wrongkey9"));
      expect(await traces(userId)).toEqual({
        submissions: 0,
        attempts: 0,
        cooldowns: 0,
      });
    }
    expect(await claim(activity.id, other)).toMatchObject({
      result: "claimed",
    });
  });

  it("comes before the 领取范围: a 指定的人 on it cannot claim, nor its author", async () => {
    const named = await person("named", "905");
    const outside = await person("outside", "906", 0);
    const activity = await open(
      input(byName("named", "outside", "owner"), {
        scope: { levels: [2, 3, 4], users: byName("named") },
      }),
    );
    await refused(claim(activity.id, named));
    // Outside the range as well: told of the 黑名单.
    await refused(claim(activity.id, outside));
    await refused(claim(activity.id, ownerId));
  });

  it("counts from each save while it runs: added, refused; taken off, let in; a claim made stays", async () => {
    const first = await person("first", "907");
    const second = await person("second", "908");
    const activity = await open(input(undefined));
    expect(await claim(activity.id, first)).toMatchObject({
      result: "claimed",
    });
    await edit(activity.id, { blocked: byName("first", "second") });
    await refused(claim(activity.id, second));
    expect(await claim(activity.id, first)).toMatchObject({
      result: "already_claimed",
    });
    expect(
      await env.DB.prepare(
        "SELECT COUNT(*) AS n FROM claims WHERE activity_id = ? AND user_id = ?",
      )
        .bind(activity.id, first)
        .first("n"),
    ).toBe(1);
    await edit(activity.id, { blocked: byName("first") });
    expect(await claim(activity.id, second)).toMatchObject({
      result: "claimed",
    });
  });

  it("keeps meaning the same person after a rename, whoever has the name now", async () => {
    const renamed = await person("oldname", "909");
    const activity = await open(input(byName("oldname")));
    await env.DB.prepare("UPDATE users SET username = 'newname' WHERE id = ?")
      .bind(renamed)
      .run();
    const taker = await person("oldname", "910");
    const now = [{ username: "newname", linuxDoId: "909" }];
    expect((await readBack(activity.id)).config.blocked).toEqual(now);
    // A form that still holds the earlier name, with the ID.
    await edit(activity.id, {
      blocked: [{ username: "oldname", linuxDoId: "909" }],
    });
    expect((await stored(activity.id)).blocked).toEqual(now);
    await refused(claim(activity.id, renamed));
    expect(await claim(activity.id, taker)).toMatchObject({
      result: "claimed",
    });
    // 再发一个同样的: the list as its author read it.
    const another = await open(
      input((await readBack(activity.id)).config.blocked),
    );
    await refused(claim(another.id, renamed));
    // Their first claim's interval, and this is another 红包.
    await env.DB.prepare("DELETE FROM account_attempt_cooldowns").run();
    expect(await claim(another.id, taker)).toMatchObject({
      result: "claimed",
    });
  });

  it("takes a name added now for whoever has it now, not for who was noted under it", async () => {
    const renamed = await person("oldname", "923");
    const both = await open(input(byName("oldname")));
    const swapped = await open(
      input(byName("oldname"), { passwords: ["blockkey2"] }),
    );
    await env.DB.prepare("UPDATE users SET username = 'newname' WHERE id = ?")
      .bind(renamed)
      .run();
    // The name's new holder has not been here when the author adds them.
    const added = [
      { username: "newname", linuxDoId: "923" },
      { username: "oldname", linuxDoId: null },
    ];
    await edit(both.id, { blocked: added });
    expect((await stored(both.id)).blocked).toEqual(added);
    await edit(swapped.id, { blocked: byName("oldname") });
    expect((await stored(swapped.id)).blocked).toEqual(byName("oldname"));
    const taker = await person("oldname", "924");
    await refused(claim(both.id, taker));
    await refused(claim(both.id, renamed));
    await refused(claim(swapped.id, taker, "blockkey2"));
    // Taken off: let in at once.
    expect(await claim(swapped.id, renamed, "blockkey2")).toMatchObject({
      result: "claimed",
    });
  });

  it("stays readable when someone on it takes a name the list does not hold", async () => {
    const renamed = await person("plain", "925");
    const saved = await save(input(byName("plain")));
    await env.DB.prepare("UPDATE users SET username = '张三' WHERE id = ?")
      .bind(renamed)
      .run();
    const noted = [{ username: "plain", linuxDoId: "925" }];
    expect((await readBack(saved.id)).config.blocked).toEqual(noted);
    const activity = await openActivity(
      bindings,
      saved.id,
      ownerId,
      saved.version,
    );
    expect(activity.status).toBe("active");
    await refused(claim(activity.id, renamed));
    await edit(activity.id, { title: "改个标题" });
    expect((await stored(activity.id)).blocked).toEqual(noted);
  });

  it("is kept by a save without it, and cleared by an empty one", async () => {
    const barred = await person("barred", "911");
    const activity = await open(input(byName("barred")));
    const kept = await edit(activity.id, { title: "改个标题" });
    expect((kept.config as LdcActivityInput).blocked).toEqual([
      { username: "barred", linuxDoId: "911" },
    ]);
    await refused(claim(activity.id, barred));
    await edit(activity.id, { blocked: [] });
    expect(await stored(activity.id)).not.toHaveProperty("blocked");
    expect(await claim(activity.id, barred)).toMatchObject({
      result: "claimed",
    });
  });

  it("does not change once the 红包 is over; other edits still save", async () => {
    const activity = await open(
      input([
        { username: "comes_later", linuxDoId: null },
        // Not here yet, but known by ID: kept as it came.
        { username: "earlier_name", linuxDoId: "912" },
      ]),
    );
    await endActivity(bindings, activity.id, ownerId, activity.version);
    const before = (await stored(activity.id)).blocked;
    expect(before).toHaveLength(2);
    for (const blocked of [[], byName("comes_later", "someone_else")])
      await expect(edit(activity.id, { blocked })).rejects.toMatchObject({
        status: 400,
        message: "红包已经结束，不能再修改黑名单",
      });
    await edit(activity.id, { title: "不带名单" });
    await edit(activity.id, { title: "名单不变", blocked: before });
    // The two turn out to be one: what its author reads now has them once.
    await person("comes_later", "912");
    const { blocked } = (await readBack(activity.id)).config;
    expect(blocked).toEqual([{ username: "comes_later", linuxDoId: "912" }]);
    const edited = await edit(activity.id, { title: "认出来了", blocked });
    expect(edited.title).toBe("认出来了");
    expect((await stored(activity.id)).blocked).toEqual(before);
  });

  it("changes while it is timed to open, and notes by ID as it opens", async () => {
    const saved = await save(input(byName("taken_off")));
    await scheduleActivity(bindings, saved.id, ownerId, {
      version: saved.version,
      at: new Date(Date.now() + 3_600_000).toISOString(),
    });
    await edit(saved.id, { blocked: byName("taken_off", "on_time") });
    await edit(saved.id, { blocked: byName("on_time") });
    expect((await stored(saved.id)).blocked).toEqual(byName("on_time"));
    const barred = await person("On_Time", "913");
    const free = await person("taken_off", "914");
    await env.DB.prepare(
      "UPDATE activities SET scheduled_open_at = ? WHERE id = ?",
    )
      .bind(Date.now() - 1_000, saved.id)
      .run();
    expect(await openScheduled(bindings, saved.id)).toEqual({ kind: "opened" });
    expect((await stored(saved.id)).blocked).toEqual([
      { username: "On_Time", linuxDoId: "913" },
    ]);
    await refused(claim(saved.id, barred));
    expect(await claim(saved.id, free)).toMatchObject({ result: "claimed" });
  });

  it("keeps someone from signing up for a 限时开奖; one signed up before stays in the draw", async () => {
    const barred = await person("draw_barred", "915");
    const early = await person("draw_early", "916");
    const other = await person("draw_other", "917");
    const activity = await open(
      input(byName("draw_barred"), {
        allocation: "random",
        money: draw,
        forceDedicated: true,
        joinSquare: true,
      }),
    );
    await expect(register(activity.id, barred)).rejects.toMatchObject({
      status: 403,
      code: "CLAIM_BLOCKED",
      message: "你在这个红包的黑名单里，不能报名。",
    });
    expect(await register(activity.id, early)).toMatchObject({
      result: "registered",
    });
    await edit(activity.id, { blocked: byName("draw_barred", "draw_early") });
    expect(
      await env.DB.prepare(
        "SELECT user_id FROM activity_registrations WHERE activity_id = ?",
      )
        .bind(activity.id)
        .first("user_id"),
    ).toBe(early);
    // Full with the next one: drawn, both among them.
    await register(activity.id, other);
    await refreshTimedDraw(bindings, activity.id);
    const won = await env.DB.prepare(
      "SELECT user_id FROM claims WHERE activity_id = ?",
    )
      .bind(activity.id)
      .all<{ user_id: string }>();
    expect(won.results.map((row) => row.user_id).sort()).toEqual(
      [early, other].sort(),
    );
  });

  it("is its author's alone to read: no public read, card, 红包信息 or live message has it", async () => {
    const owner = await signedIn(ownerId);
    const viewer = await signedIn(await person("viewer", "918"));
    await person("SecretName", "919");
    const activity = await open(
      input(byName("secretname", "secret_stranger"), { joinSquare: true }),
    );
    const ask = async (path: string, cookie: string) => {
      const response = await app.request(
        `${origin}${path}`,
        { headers: { Cookie: cookie } },
        bindings,
      );
      expect(response.status).toBe(200);
      return response.text();
    };
    const response = await app.request(
      `${origin}/api/activities/${activity.id}/live`,
      {
        headers: {
          Upgrade: "websocket",
          Origin: origin,
          Cookie: viewer.cookie,
        },
      },
      bindings,
    );
    const socket = response.webSocket;
    if (!socket) throw new Error("no WebSocket");
    const heard: string[] = [];
    socket.addEventListener("message", (event) =>
      heard.push(String(event.data)),
    );
    socket.accept();
    await vi.waitFor(() =>
      expect(
        heard.some(
          (data) =>
            (JSON.parse(data) as ActivityLiveMessage).type === "activity",
        ),
      ).toBe(true),
    );
    socket.close();
    const square = await ask("/api/discovery/activities", viewer.cookie);
    expect(square).toContain(activity.id);
    for (const said of [
      square,
      await ask(`/api/activities/${activity.id}`, viewer.cookie),
      await ask(`/api/activities/${activity.id}`, owner.cookie),
      await ask(`/api/hongbao/${activity.id}`, viewer.cookie),
      ...heard,
    ]) {
      expect(said).not.toContain("blocked");
      expect(said.toLowerCase()).not.toContain("secret");
    }
    expect(
      JSON.parse(
        await ask(`/api/me/activities/${activity.id}`, owner.cookie),
      ) as object,
    ).toMatchObject({
      activity: {
        config: {
          blocked: [
            { username: "SecretName", linuxDoId: "919" },
            { username: "secret_stranger", linuxDoId: null },
          ],
        },
      },
    });
  });

  it("tells each viewer whether they are on it, with their participation", async () => {
    const barred = await signedIn(await person("barred", "920"));
    const other = await signedIn(await person("other", "921"));
    const activity = await open(input(byName("barred")));
    const ask = async (cookie: string) =>
      (
        await app.request(
          `${origin}/api/activities/${activity.id}/participation`,
          { headers: { Cookie: cookie } },
          bindings,
        )
      ).json();
    expect(await ask(barred.cookie)).toEqual({
      claim: null,
      registration: null,
      blocked: true,
    });
    expect(await ask(other.cookie)).toEqual({
      claim: null,
      registration: null,
    });
  });

  it("refuses the 口令 typed on the start page, once it lands on this 红包", async () => {
    const barredId = await person("barred", "922");
    const barred = await signedIn(barredId);
    const activity = await open(input(byName("barred")));
    const response = await app.request(
      `${origin}/api/redemptions`,
      {
        method: "POST",
        headers: {
          Origin: origin,
          Cookie: barred.cookie,
          "X-CSRF-Token": barred.csrf,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          submissionId: crypto.randomUUID(),
          password: "blockkey1",
        }),
      },
      bindings,
    );
    expect(response.status).toBe(403);
    expect(await response.json()).toMatchObject({
      error: {
        code: "CLAIM_BLOCKED",
        message: "你在这个红包的黑名单里，不能领取。",
      },
    });
    expect(
      await env.DB.prepare(
        "SELECT COUNT(*) AS n FROM claims WHERE activity_id = ?",
      )
        .bind(activity.id)
        .first("n"),
    ).toBe(0);
  });
});
