import { env } from "cloudflare:test";
import type { RankPage, RankVisibility } from "@hb/contracts";
import { beforeEach, describe, expect, it } from "vitest";
import { accountHistorySummary } from "../src/activities/registration-queries";
import { app } from "../src/app";
import { createDb } from "../src/db/client";
import { sessions, users } from "../src/db/schema";
import type { ApiBindings } from "../src/env";
import { rankPage } from "../src/rank/service";
import { sha256Hex } from "../src/security/crypto";
import { actor, give } from "./code-fixtures";
import * as raises from "./raise-fixtures";
import { resetMerchantHistory } from "./reset-merchant-history";

const origin = "https://hb.example.com";
const day = 24 * 60 * 60 * 1000;
type Actor = { id: string; cookie: string; csrf: string };

async function person(username: string): Promise<Actor> {
  const id = crypto.randomUUID();
  const token = crypto.randomUUID();
  const csrf = crypto.randomUUID();
  const now = new Date();
  await createDb(env.DB)
    .insert(users)
    .values({
      id,
      externalId: BigInt(`0x${id.replaceAll("-", "").slice(0, 12)}`).toString(),
      username,
      displayName: `${username} 昵称`,
      avatarUrl: `https://example.com/${username}.png`,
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
      expiresAt: new Date(now.getTime() + 60_000),
    });
  return { id, cookie: `hb_session=${token}`, csrf };
}

function request(
  path: string,
  actor?: Actor,
  init: { method?: string; body?: unknown; csrf?: string } = {},
) {
  return app.request(
    `${origin}${path}`,
    {
      method: init.method ?? "GET",
      headers: {
        ...(actor ? { Cookie: actor.cookie } : {}),
        ...(init.method && init.method !== "GET"
          ? {
              Origin: origin,
              "Content-Type": "application/json",
              "X-CSRF-Token": init.csrf ?? actor?.csrf ?? "",
            }
          : {}),
      },
      body: init.body === undefined ? undefined : JSON.stringify(init.body),
    },
    { ...env, APP_ORIGIN: origin } satisfies ApiBindings,
  );
}

async function page(path: string, actor?: Actor) {
  const response = await request(path, actor);
  expect(response.status, path).toBe(200);
  return (await response.json()) as RankPage;
}

/**
 * A 口令红包 by `author`, each claim worth its cents, taken at its time; a
 * `failed` one has a payment that failed.
 */
async function hongbao(
  author: Actor,
  claims: { by: Actor; minor: number; at: number; failed?: boolean }[],
) {
  const id = crypto.randomUUID();
  const passwordId = crypto.randomUUID();
  // One 商户 per 红包作者: a payment names it.
  const merchantId = `merchant-${author.id}`;
  const clientId = `client-${author.id}`;
  const now = Date.now();
  await env.DB.batch([
    env.DB.prepare(
      "INSERT OR IGNORE INTO merchants(id,author_id,request_id,request_digest,client_id,label,mode,version,credential_version,created_at,updated_at) VALUES (?,?,?,'digest',?,'商户','simulation',1,1,?,?)",
    ).bind(merchantId, author.id, `rank-${author.id}`, clientId, now, now),
    env.DB.prepare(`INSERT INTO activities
      (id,author_id,merchant_id,creation_request_id,creation_digest,title,force_dedicated,
       participation_mode,join_square,deleted_at,allocation,config,total_count,
       claimed_count,registered_count,reward_type,payment_mode,created_at,updated_at)
      VALUES (?,?,?,?,'digest','排行榜红包',0,'password',0,NULL,'sequential','{}',?,?,0,'ldc','simulation',?,?)`).bind(
      id,
      author.id,
      merchantId,
      `rank-${id}`,
      claims.length,
      claims.length,
      now - 30 * day,
      now - 30 * day,
    ),
    env.DB.prepare(
      "INSERT INTO activity_passwords(id,activity_id,digest,ciphertext,position,created_at) VALUES(?,?,?,'CIPHERTEXT',0,?)",
    ).bind(passwordId, id, `digest-${id}`, now - 30 * day),
    ...claims.flatMap((claim, position) => {
      const inventoryId = crypto.randomUUID();
      const claimId = crypto.randomUUID();
      return [
        env.DB.prepare(
          "INSERT INTO reward_inventory(id,activity_id,position,kind,amount_minor,created_at) VALUES (?,?,?,'ldc',?,?)",
        ).bind(inventoryId, id, position, claim.minor, now - 30 * day),
        env.DB.prepare(
          "INSERT INTO claims(id,activity_id,user_id,inventory_id,password_id,claimed_at) VALUES (?,?,?,?,?,?)",
        ).bind(claimId, id, claim.by.id, inventoryId, passwordId, claim.at),
        ...(claim.failed
          ? [
              env.DB.prepare(
                "INSERT INTO payment_tasks(id,claim_id,source,merchant_id,client_id,business_no,recipient_id,recipient_username,amount_minor,mode,status,next_run_at,created_at,updated_at) VALUES (?,?,'claim',?,?,?,'simulation:1','taker',?,'simulation','failed',?,?,?)",
              ).bind(
                crypto.randomUUID(),
                claimId,
                merchantId,
                clientId,
                `business-${claimId}`,
                claim.minor,
                now,
                now,
                now,
              ),
            ]
          : []),
      ];
    }),
  ]);
}

beforeEach(async () => {
  await resetMerchantHistory(env.DB);
  await env.DB.batch(
    [
      "rank_snapshots",
      "payment_tasks",
      "claims",
      "activity_passwords",
      "reward_inventory",
      "activities",
      "merchants",
      "sessions",
      "users",
    ].map((table) => env.DB.prepare(`DELETE FROM ${table}`)),
  );
});

describe("排行榜", () => {
  it("scores what was taken, ranks ties alike, and shows only those who chose to be", async () => {
    const now = Date.now();
    const [aqing, laozhou, xiaoman, nanfeng, viewer] = await Promise.all(
      ["aqing", "laozhou", "xiaoman", "nanfeng", "viewer"].map(person),
    );
    if (!aqing || !laozhou || !xiaoman || !nanfeng || !viewer)
      throw new Error("people");
    // 阿青 sent 3 claims this week and one 10 days ago; 老周 one this week.
    await hongbao(aqing, [
      { by: xiaoman, minor: 300, at: now - day },
      { by: nanfeng, minor: 300, at: now - 2 * day },
      { by: viewer, minor: 50, at: now - 3 * day },
    ]);
    await hongbao(aqing, [{ by: xiaoman, minor: 1000, at: now - 10 * day }]);
    await hongbao(laozhou, [{ by: viewer, minor: 400, at: now - day }]);
    // 老周 would rather not be named; 小满 would like to be.
    await env.DB.batch([
      env.DB.prepare("UPDATE users SET rank_sent_visible=0 WHERE id=?").bind(
        laozhou.id,
      ),
      env.DB.prepare(
        "UPDATE users SET rank_received_visible=1 WHERE id=?",
      ).bind(xiaoman.id),
    ]);

    const sentAll = await page("/api/rank?board=sent&range=all", viewer);
    expect(sentAll.total).toBe(2);
    expect(sentAll.items).toEqual([
      {
        position: 0,
        rank: 1,
        person: {
          username: "aqing",
          displayName: "aqing 昵称",
          avatarUrl: "https://example.com/aqing.png",
        },
        me: false,
        // √(16.50 × 3 people) ≈ 7.0
        score: "7.0",
        amount: "16.50",
        people: 3,
        activities: 2,
        claims: 4,
      },
      {
        position: 1,
        rank: 2,
        person: null,
        me: false,
        score: "2.0",
        amount: "4.00",
        people: 1,
        activities: 1,
        claims: 1,
      },
    ]);
    // 匿名 says nothing of who it is.
    expect(JSON.stringify(sentAll)).not.toContain(laozhou.id);
    expect(JSON.stringify(sentAll)).not.toContain("laozhou");
    expect(sentAll.me).toMatchObject({ rank: null, visible: true });

    // 近 7 天 leaves out what was taken 10 days ago.
    const sentWeek = await page("/api/rank?board=sent&range=week");
    expect(sentWeek.items.map((item) => item.amount)).toEqual(["6.50", "4.00"]);
    expect(sentWeek.me).toBeNull();

    // 领到: 小满 13.00 from one 红包作者 (3.6), the one reading 4.50 from
    // two (3.0), 南风 3.00 from one (1.7).
    const receivedAll = await page(
      "/api/rank?board=received&range=all",
      viewer,
    );
    expect(
      receivedAll.items.map((item) => [
        item.rank,
        item.person?.username ?? null,
        item.me,
        item.score,
      ]),
    ).toEqual([
      [1, "xiaoman", false, "3.6"],
      // The one reading is 匿名 by default, and told it is them.
      [2, null, true, "3.0"],
      [3, null, false, "1.7"],
    ]);
    expect(receivedAll.me).toEqual({
      rank: 2,
      position: 1,
      score: "3.0",
      amount: "4.50",
      people: 2,
      activities: 2,
      claims: 2,
      visible: false,
    });
    // This week 小满 and 南风 took 3.00 each: the same rank.
    const receivedWeek = await page("/api/rank?board=received&range=week");
    expect(
      receivedWeek.items.map((item) => [item.rank, item.score, item.amount]),
    ).toEqual([
      [1, "3.0", "4.50"],
      [2, "1.7", "3.00"],
      [2, "1.7", "3.00"],
    ]);
  });

  it("weighs money and people alike, and leaves failed payments out", async () => {
    const now = Date.now();
    const [whale, friend, spreader, ...many] = await Promise.all(
      [
        "whale",
        "friend",
        "spreader",
        ...Array.from({ length: 10 }, (_, index) => `many-${index}`),
      ].map(person),
    );
    if (!whale || !friend || !spreader) throw new Error("people");
    // 30.00 to one friend in two 红包: √(30 × 1) ≈ 5.5.
    await hongbao(whale, [{ by: friend, minor: 1500, at: now - day }]);
    await hongbao(whale, [{ by: friend, minor: 1500, at: now - day }]);
    // 1.00 each to ten: √(10 × 10) = 10.
    await hongbao(
      spreader,
      many.map((by) => ({ by, minor: 100, at: now - day })),
    );
    // 50.00 to the friend that never reached them.
    await hongbao(spreader, [
      { by: friend, minor: 5000, at: now - day, failed: true },
    ]);

    const sent = await page("/api/rank?board=sent&range=week", whale);
    expect(
      sent.items.map((item) => [
        item.rank,
        item.person?.username,
        item.score,
        item.amount,
        item.people,
        item.activities,
      ]),
    ).toEqual([
      [1, "spreader", "10", "10.00", 10, 1],
      [2, "whale", "5.5", "30.00", 1, 2],
    ]);
    expect(sent.me).toMatchObject({ rank: 2, score: "5.5", people: 1 });

    // 领到: the friend's 30.00 from one 红包作者, then ten alike at 1.0.
    const received = await page("/api/rank?board=received&range=week");
    expect(received.total).toBe(11);
    expect(received.items[0]).toMatchObject({
      rank: 1,
      score: "5.5",
      amount: "30.00",
      people: 1,
    });
    expect(
      new Set(
        received.items.slice(1).map((item) => `${item.rank} ${item.score}`),
      ),
    ).toEqual(new Set(["2 1.0"]));

    // 我的 sums leave the failed one out as well.
    expect(await accountHistorySummary(env, spreader.id)).toMatchObject({
      sentAmount: "10.00",
    });
    expect(await accountHistorySummary(env, friend.id)).toMatchObject({
      receivedAmount: "30.00",
    });
  });

  it("keeps a snapshot for 5 minutes, but a changed switch counts at once", async () => {
    const now = Date.now();
    const [author, taker] = await Promise.all(["author", "taker"].map(person));
    if (!author || !taker) throw new Error("people");
    await hongbao(author, [{ by: taker, minor: 100, at: now - day }]);
    const query = { board: "received", range: "all" } as const;
    const first = await rankPage(env, query, null, now);
    expect(first.items.map((item) => item.amount)).toEqual(["1.00"]);
    expect(first.items[0]?.person).toBeNull();

    await hongbao(author, [{ by: taker, minor: 200, at: now - day }]);
    const patched = await request("/api/me/rank-visibility", taker, {
      method: "PATCH",
      body: { board: "received", visible: true },
    });
    expect(patched.status).toBe(200);
    expect((await patched.json()) as RankVisibility).toEqual({
      sent: true,
      received: true,
    });
    // Within 5 minutes: the same order, but shown by name now.
    const soon = await rankPage(env, query, null, now + 4 * 60 * 1000);
    expect(soon.computedAt).toBe(now);
    expect(soon.items.map((item) => item.amount)).toEqual(["1.00"]);
    expect(soon.items[0]?.person?.username).toBe("taker");
    // Older than that: worked out again.
    const later = await rankPage(env, query, null, now + 5 * 60 * 1000);
    expect(later.computedAt).toBe(now + 5 * 60 * 1000);
    expect(later.items.map((item) => item.amount)).toEqual(["3.00"]);
  });

  it("works a stale board out once for readers at once, and again after a failed try (sweep 2026-11-21)", async () => {
    const now = Date.now();
    const [author, taker] = await Promise.all(["author", "taker"].map(person));
    if (!author || !taker) throw new Error("people");
    await hongbao(author, [{ by: taker, minor: 100, at: now - day }]);
    const query = { board: "received", range: "all" } as const;
    await rankPage(env, query, null, now);
    await hongbao(author, [{ by: taker, minor: 200, at: now - day }]);
    // The pass over the claims is the one statement that groups them.
    let passes = 0;
    const counting = (fail: boolean) =>
      ({
        ...env,
        DB: {
          prepare: (sql: string) => {
            if (sql.includes("GROUP BY")) {
              passes += 1;
              if (fail) throw new Error("D1 busy");
            }
            return env.DB.prepare(sql);
          },
        },
      }) as unknown as ApiBindings;

    // Five readers once it is stale: one works it out, four keep the kept
    // board with its true time.
    const stale = now + 5 * 60 * 1000;
    const pages = await Promise.all(
      Array.from({ length: 5 }, () =>
        rankPage(counting(false), query, null, stale),
      ),
    );
    expect(passes).toBe(1);
    expect(
      pages.map((page) => [
        page.computedAt,
        page.items.map((item) => item.amount),
      ]),
    ).toEqual(
      expect.arrayContaining([
        [stale, ["3.00"]],
        [now, ["1.00"]],
      ]),
    );
    expect(pages.filter((page) => page.computedAt === now)).toHaveLength(4);

    // A try that fails holds the board 30 s; the reader after that tries.
    const again = stale + 5 * 60 * 1000;
    await expect(rankPage(counting(true), query, null, again)).rejects.toThrow(
      "D1 busy",
    );
    passes = 0;
    const held = await rankPage(counting(false), query, null, again + 10_000);
    expect(passes).toBe(0);
    expect(held.items.map((item) => item.amount)).toEqual(["3.00"]);
    const retried = await rankPage(
      counting(false),
      query,
      null,
      again + 30_000,
    );
    expect(passes).toBe(1);
    expect(retried.computedAt).toBe(again + 30_000);
  });

  it("lists everyone 20 at a time, each once", async () => {
    const now = Date.now();
    const author = await person("author");
    const takers = await Promise.all(
      Array.from({ length: 25 }, (_, index) => person(`taker-${index}`)),
    );
    await hongbao(
      author,
      takers.map((by, index) => ({ by, minor: 100 + index, at: now - day })),
    );
    const first = await page("/api/rank?board=received&range=all");
    expect(first.total).toBe(25);
    expect(first.items).toHaveLength(20);
    expect(first.nextCursor).toBe("20");
    const second = await page(
      `/api/rank?board=received&range=all&cursor=${first.nextCursor}`,
    );
    expect(second.items.map((item) => item.position)).toEqual([
      20, 21, 22, 23, 24,
    ]);
    expect(second.nextCursor).toBeNull();
    expect(
      [...first.items, ...second.items].map((item) => item.amount),
    ).toEqual(takers.map((_, index) => (1.24 - index / 100).toFixed(2)));
  });

  it("lists the first 100; the rest still have their rank", async () => {
    const now = Date.now();
    const author = await person("author");
    const takers = await Promise.all(
      Array.from({ length: 105 }, (_, index) => person(`many-${index}`)),
    );
    // Scores 105, 104, … 1: no two alike.
    await hongbao(
      author,
      takers.map((by, index) => ({
        by,
        minor: (105 - index) ** 2 * 100,
        at: now - day,
      })),
    );
    const last = takers.at(-1);
    if (!last) throw new Error("people");
    let cursor: string | null = null;
    const positions: number[] = [];
    let me: RankPage["me"] = null;
    for (let read = 0; read < 10; read++) {
      const batch = await page(
        `/api/rank?board=received&range=all${cursor ? `&cursor=${cursor}` : ""}`,
        last,
      );
      expect(batch.total).toBe(105);
      positions.push(...batch.items.map((item) => item.position));
      me = batch.me;
      cursor = batch.nextCursor;
      if (!cursor) break;
    }
    expect(positions).toEqual(Array.from({ length: 100 }, (_, index) => index));
    // Past the list: nothing more, but one's own place is known.
    expect(
      (await page("/api/rank?board=received&range=all&cursor=100")).items,
    ).toEqual([]);
    expect(me).toMatchObject({
      rank: 105,
      position: 104,
      score: "1.0",
      amount: "1.00",
    });
  });

  it("reads and changes one's own switches only, with the CSRF token", async () => {
    const someone = await person("someone");
    expect((await request("/api/me/rank-visibility")).status).toBe(401);
    expect(
      await (await request("/api/me/rank-visibility", someone)).json(),
    ).toEqual({ sent: true, received: false });
    expect(
      (
        await request("/api/me/rank-visibility", someone, {
          method: "PATCH",
          body: { board: "sent", visible: false },
          csrf: "wrong",
        })
      ).status,
    ).toBe(403);
    expect(
      (
        await request("/api/me/rank-visibility", someone, {
          method: "PATCH",
          body: { board: "sent", visible: "no" },
        })
      ).status,
    ).toBe(400);
    expect(
      await (
        await request("/api/me/rank-visibility", someone, {
          method: "PATCH",
          body: { board: "sent", visible: false },
        })
      ).json(),
    ).toEqual({ sent: false, received: false });
    for (const bad of [
      "board=gifts",
      "range=month",
      "cursor=-1",
      "cursor=abc",
      "extra=1",
    ])
      expect((await request(`/api/rank?${bad}`)).status, bad).toBe(400);
  });

  // Last: what it leaves in the ledger cannot be deleted before another.
  it("has a 加注 in its 红包作者's 发出 once claimed, and in its maker's not at all (raise-design §4.6)", async () => {
    await raises.switches();
    const [admin, author, helper, taker] = await Promise.all([
      actor(),
      actor(),
      actor(),
      actor(),
    ]);
    await give(admin, author, "10.00");
    await give(admin, helper, "10.00");
    const { id } = await raises.opened(author, raises.MONEY.fixed("2.00", 2));
    await raises.raise(helper, id, {
      kind: "amount",
      perShare: "1.50",
      maxAmount: "3.00",
    });
    expect(await raises.take(id, taker)).toBe("2.50");
    const board = await rankPage(
      raises.bindings,
      { board: "sent", range: "all" },
      author.id,
    );
    expect(board.items).toMatchObject([{ me: true, amount: "2.50" }]);
    expect(board.total).toBe(1);
    const history = (user: { id: string }) =>
      accountHistorySummary(raises.bindings, user.id);
    expect(await history(author)).toMatchObject({ raisedCount: 0 });
    expect(await history(helper)).toMatchObject({
      raisedCount: 1,
      receivedAmount: "0.00",
    });
  });
});
