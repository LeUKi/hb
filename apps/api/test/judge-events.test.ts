import { env, runInDurableObject } from "cloudflare:test";
import { afterEach, describe, expect, it, vi } from "vitest";
import { app } from "../src/app";
import type { ApiBindings } from "../src/env";
import { KEYS_PATH } from "../src/judge/backend-auth";
import { judgeBatch } from "../src/judge/batch";
import {
  loadPush,
  mayRun,
  pruneEvents,
  queuedItem,
  readEventBody,
  receiveEvent,
} from "../src/judge/events";
import { base64UrlEncode } from "../src/security/crypto";
import { type Actor, actor, bindings, origin } from "./code-fixtures";
import {
  activityRow,
  alarm,
  alarmAt,
  author,
  clock,
  code,
  draft,
  game,
  hookStage,
  join,
  MINUTE,
  object,
  open,
  opens,
  people,
  post,
  stateOf,
  submit,
  uid,
} from "./hook-fixtures";

// 后端推送事件 (docs/judge-hooks-design.md §3): what a 玩法's own server
// pushes, from its token to what became of it.

hookStage();
afterEach(() => {
  held = false;
});

const utf8 = new TextEncoder();
const encoded = (value: unknown) =>
  base64UrlEncode(utf8.encode(JSON.stringify(value)));
const digest = async (text: string) =>
  base64UrlEncode(
    new Uint8Array(await crypto.subtle.digest("SHA-256", utf8.encode(text))),
  );

type Server = Awaited<ReturnType<typeof server>>;

/** A 玩法's server: a site of its own, with a key it signs with. */
async function server() {
  const at = `https://mine-${crypto.randomUUID().slice(0, 8)}.example.com`;
  const newKey = async (kid: string) => {
    const pair = (await crypto.subtle.generateKey(
      { name: "ECDSA", namedCurve: "P-256" },
      true,
      ["sign", "verify"],
    )) as CryptoKeyPair;
    const { kty, crv, x, y } = (await crypto.subtle.exportKey(
      "jwk",
      pair.publicKey,
    )) as JsonWebKey;
    return { pair, jwk: { kty, crv, x, y, kid, use: "sig" } };
  };
  const first = await newKey("1");
  const site = {
    at,
    key: first,
    newKey,
    asked: 0,
    /** What its keys' address answers. */
    keys: (): Response => Response.json({ keys: [first.jwk] }),
  };
  vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
    const url = input instanceof Request ? input.url : String(input);
    if (url !== `${at}${KEYS_PATH}`) throw new Error(`Unexpected ${url}`);
    site.asked += 1;
    return site.keys();
  });
  return site;
}

async function signed(
  { at, key }: Server,
  id: string,
  eventId: string,
  body: string | null,
  change: Record<string, unknown> = {},
  head: Record<string, unknown> = {},
) {
  const now = Math.floor(Date.now() / 1000);
  const signing = `${encoded({ alg: "ES256", typ: "JWT", kid: key.jwk.kid, ...head })}.${encoded(
    {
      iss: at,
      aud: origin,
      hongbao: id,
      jti: eventId,
      iat: now,
      exp: now + 60,
      ...(body === null ? {} : { body: await digest(body) }),
      ...change,
    },
  )}`;
  const signature = await crypto.subtle.sign(
    { name: "ECDSA", hash: "SHA-256" },
    key.pair.privateKey,
    utf8.encode(signing),
  );
  return `${signing}.${base64UrlEncode(new Uint8Array(signature))}`;
}

type Told = {
  status: number;
  retryAfter: string | null;
  body: Record<string, unknown> & {
    status?: string;
    results?: Record<string, unknown>[];
    error?: { code: string; message: string };
  };
};
const told = async (response: Response): Promise<Told> => ({
  status: response.status,
  retryAfter: response.headers.get("Retry-After"),
  body: await response.json(),
});
const send = async (id: string, token: string | null, body: string) =>
  told(
    await app.request(
      `${origin}/api/hongbao/${id}/events`,
      {
        method: "POST",
        headers: token === null ? {} : { Authorization: `Bearer ${token}` },
        body,
      },
      site_(),
    ),
  );
/** Pushes one, as its server does. */
async function push(
  site: Server,
  id: string,
  event: { id: string } & Record<string, unknown>,
) {
  const body = JSON.stringify(event);
  return send(id, await signed(site, id, event.id, body), body);
}
const ask = async (site: Server, id: string, eventId: string) =>
  told(
    await app.request(
      `${origin}/api/hongbao/${id}/events/${eventId}`,
      {
        headers: {
          Authorization: `Bearer ${await signed(site, id, eventId, null)}`,
        },
      },
      site_(),
    ),
  );
/** Asked until it is over, as its server would. */
async function over(site: Server, id: string, eventId: string) {
  for (let tries = 0; tries < 200; tries += 1) {
    const answer = await ask(site, id, eventId);
    if (answer.status !== 202) return answer.body;
    await scheduler.wait(50);
  }
  throw new Error("Still not over");
}
const code_ = (answer: Told) => ({
  status: answer.status,
  code: answer.body.error?.code,
});

const listens = (
  site: { at: string },
  parts: NonNullable<Parameters<typeof game>[0]> = {},
  event = "return {};",
) => ({
  open: "return { state: [] };",
  join: "return { state: [...state, player.id] };",
  ...parts,
  more: `export const backend = ${JSON.stringify(site.at)};
export const onBackendUserEvent = onUserSubmit;
export function onBackendEvent({ now, event, players, state, hongbao }) { ${event} }
${parts.more ?? ""}`,
});
/** One opened that listens to `site`, `count` people taking part in it. */
async function opened(
  site: { at: string },
  count = 1,
  parts?: Parameters<typeof listens>[1],
  event?: string,
) {
  const id = await open(listens(site, parts, event));
  const players: Actor[] = [];
  for (let n = 0; n < count; n += 1) {
    const player = await actor();
    expect((await join(id, player)).status).toBe(200);
    players.push(player);
  }
  return { id, players };
}
/** What the site runs with: `held`, so that no claims are let in for a while. */
let held = false;
const site_ = (): ApiBindings =>
  held ? { ...bindings, APP_ENV: "production" } : bindings;
async function hold(id: string, on: boolean) {
  held = on;
  await runInDurableObject(object(id), (instance) => {
    (instance as unknown as { env: ApiBindings }).env = site_();
  });
}
/** The Durable Object started again right after an event was kept. */
async function restarted(id: string) {
  await runInDurableObject(object(id), async (_instance, state) => {
    await state.storage.put("eventActivityId", id);
    await state.storage.setAlarm(Date.now() + 30_000);
  });
  await alarm(id);
}
const row = (id: string, eventId: string) =>
  env.DB.prepare("SELECT * FROM judge_events WHERE activity_id = ? AND id = ?")
    .bind(id, eventId)
    .first<Record<string, unknown>>() as Promise<Record<string, unknown>>;

describe("签名", () => {
  it("takes only a token its own backend signed for this event and body", async () => {
    const site = await server();
    const { id } = await opened(site, 0);
    const body = JSON.stringify({ id: "a", type: "t" });
    const refused = async (token: string | null, why: string) => {
      const answer = await send(id, token, body);
      expect(code_(answer)).toEqual({
        status: 401,
        code: "BACKEND_UNAUTHORIZED",
      });
      expect(answer.body.error?.message).toContain(why);
    };
    const now = Math.floor(Date.now() / 1000);
    await refused(null, "Authorization");
    await refused("a.b.c", "读不出来");
    for (const [change, why] of [
      [{ iss: "https://other.example.com" }, "iss"],
      [{ aud: "https://other.example.com" }, "aud"],
      [{ aud: [origin] }, "aud"],
      [{ hongbao: crypto.randomUUID() }, "hongbao"],
      [{ jti: "b" }, "jti"],
      [{ body: await digest(`${body} `) }, "SHA-256"],
      [{ body: undefined }, "SHA-256"],
      [{ exp: now + 3600 }, "60 秒"],
      [{ iat: now - 200, exp: now - 140 }, "过期"],
      [{ iat: now + 200, exp: now + 260 }, "将来"],
      [{ exp: undefined }, "秒数"],
    ] as const)
      await refused(await signed(site, id, "a", body, change), why);
    await refused(
      await signed(site, id, "a", body, {}, { alg: "none" }),
      "ES256",
    );
    await refused(
      await signed(site, id, "a", body, {}, { crit: ["b64"] }),
      "ES256",
    );
    // None of these asked its keys: what is wrong with them says so itself.
    expect(site.asked).toBe(0);
    const other = await site.newKey("1");
    await refused(
      await signed({ ...site, key: other }, id, "a", body),
      "对不上",
    );
    await refused(
      await signed({ ...site, key: await site.newKey("2") }, id, "a", body),
      "没有 2 这把公钥",
    );
    expect(await row(id, "a")).toBeNull();
    // A clock a minute off is let through.
    expect(
      (
        await send(
          id,
          await signed(site, id, "a", body, { iat: now - 100, exp: now - 40 }),
          body,
        )
      ).status,
    ).toBe(202);
  });

  it("reads its keys again for one it does not know, a minute apart", async () => {
    const site = await server();
    const { id } = await opened(site, 0);
    const next = await site.newKey("2");
    const ask = async (key: Server["key"]) =>
      told(
        await app.request(
          `${origin}/api/hongbao/${id}/events/none`,
          {
            headers: {
              Authorization: `Bearer ${await signed({ ...site, key }, id, "none", null)}`,
            },
          },
          bindings,
        ),
      );
    // 404: signed right, and never pushed.
    expect(code_(await ask(site.key))).toEqual({
      status: 404,
      code: "EVENT_NOT_FOUND",
    });
    expect((await ask(site.key)).status).toBe(404);
    expect(site.asked).toBe(1);
    site.keys = () => Response.json({ keys: [next.jwk] });
    expect((await ask(next)).status).toBe(401);
    expect(site.asked).toBe(1);
    clock.ahead += 61_000;
    expect((await ask(next)).status).toBe(404);
    expect(site.asked).toBe(2);
    expect((await ask(site.key)).status).toBe(401);
    // All of them others: its own page says when (§5).
    const kept = await env.DB.prepare(
      "SELECT replaced_at AS at FROM judge_backend_keys WHERE origin = ?",
    )
      .bind(site.at)
      .first<{ at: number }>();
    expect(kept?.at).toBeGreaterThan(0);
  });

  it("says why it cannot read them, and asks them in ten seconds again", async () => {
    const site = await server();
    const { id } = await opened(site, 0);
    const refused = async (why: string) => {
      const answer = await ask(site, id, "a");
      expect(code_(answer)).toEqual({
        status: 503,
        code: "BACKEND_KEYS_UNREACHABLE",
      });
      expect(answer.body.error?.message).toContain(why);
    };
    const answers: [() => Response, string][] = [
      [() => new Response("", { status: 404 }), "返回了 404"],
      [() => Response.redirect(`${origin}/x`, 302), "返回了 302"],
      [() => new Response("<html>"), "不是 JSON"],
      [() => Response.json({}), "keys"],
      [
        () => Response.json({ keys: [{ kty: "RSA", n: "x", e: "y" }] }),
        "没有 P-256",
      ],
      [() => new Response("x".repeat(17_000)), "16 KB"],
      [
        () => {
          throw new TypeError("connect");
        },
        "连不上",
      ],
    ];
    for (const [answer, why] of answers) {
      site.keys = answer;
      await refused(why);
      clock.ahead += 11_000;
    }
    const { asked } = site;
    site.keys = () => Response.json({ keys: [site.key.jwk] });
    clock.ahead -= 5_000;
    await refused("连不上");
    expect(site.asked).toBe(asked);
    clock.ahead += 6_000;
    expect((await ask(site, id, "a")).status).toBe(404);
  });
});

describe("收件", () => {
  it("answers once it is kept, the same again with what became of it", async () => {
    const site = await server();
    const { id, players } = await opened(site);
    const event = {
      id: "hb-1",
      users: [{ id: uid(players[0] as Actor), input: "add 10" }],
    };
    const first = await push(site, id, event);
    expect([200, 202]).toContain(first.status);
    expect(first.body).toMatchObject({ id: "hb-1", total: 1 });
    const done = await over(site, id, "hb-1");
    expect(done).toEqual({
      id: "hb-1",
      status: "done",
      receivedAt: expect.any(String),
      finishedAt: expect.any(String),
      done: 1,
      total: 1,
      results: [
        {
          index: 0,
          id: uid(players[0] as Actor),
          result: "done",
          added: 10,
          pending: 10,
          message: "加了",
        },
      ],
      hongbao: {
        status: "active",
        paused: false,
        failuresInRow: 0,
        failuresToPause: 5,
        runBytesLeft: expect.any(Number),
      },
    });
    // Again: nothing more done, its result.
    expect(await push(site, id, event)).toMatchObject({
      status: 200,
      body: done,
    });
    expect(await people(id)).toMatchObject([{ judged: 2, pending: 10 }]);
    const changed = await push(site, id, {
      ...event,
      users: [{ id: uid(players[0] as Actor), input: "add 11" }],
    });
    expect(code_(changed)).toEqual({ status: 409, code: "EVENT_CHANGED" });
    // What it said is kept no longer than it waits.
    expect(await row(id, "hb-1")).toMatchObject({
      body_ciphertext: null,
      outcome: "done",
      seq: 1,
    });
  });

  it("takes one at a time, ten a minute", async () => {
    const site = await server();
    const { id } = await opened(site, 0);
    await hold(id, true);
    const first = await push(site, id, { id: "0", type: "t" });
    expect(first).toMatchObject({
      status: 202,
      body: {
        status: "waiting",
        message: expect.stringContaining("恢复后 1 分钟内自动执行"),
        finishedAt: null,
      },
    });
    const second = await push(site, id, { id: "1", type: "t" });
    expect(second).toMatchObject({
      status: 429,
      retryAfter: "3",
      body: {
        error: { code: "EVENT_BUSY" },
        waiting: { id: "0", done: 0, total: 1 },
      },
    });
    await hold(id, false);
    clock.ahead += MINUTE;
    await alarm(id);
    expect(await over(site, id, "0")).toMatchObject({ status: "done" });
    for (let n = 1; n <= 10; n += 1) {
      expect((await push(site, id, { id: `${n}`, type: "t" })).status).toBe(
        202,
      );
      await over(site, id, `${n}`);
    }
    const eleventh = await push(site, id, { id: "11", type: "t" });
    expect(code_(eleventh)).toEqual({ status: 429, code: "EVENT_BUSY" });
    expect(eleventh.body.error?.message).toContain("每分钟最多推送 10 次");
    const wait = Number(eleventh.retryAfter);
    expect(wait).toBeGreaterThan(30);
    expect(wait).toBeLessThanOrEqual(60);
    clock.ahead += wait * 1000;
    expect((await push(site, id, { id: "11", type: "t" })).status).toBe(202);
    await over(site, id, "11");
  });

  it("takes none for a 红包 that does not listen, is over, or is full", async () => {
    const site = await server();
    const deaf = await open();
    expect(code_(await push(site, deaf, { id: "a", type: "t" }))).toEqual({
      status: 400,
      code: "BACKEND_UNDECLARED",
    });
    expect(
      code_(await push(site, crypto.randomUUID(), { id: "a", type: "t" })),
    ).toEqual({ status: 404, code: "ACTIVITY_NOT_FOUND" });
    const unopened = await draft(listens(site));
    expect((await push(site, unopened.id, { id: "a", type: "t" })).status).toBe(
      404,
    );
    // Only the one of the two it has.
    const half = await open({
      more: `export const backend = ${JSON.stringify(site.at)};\nexport const onBackendUserEvent = onUserSubmit;`,
    });
    const other = await push(site, half, { id: "a", type: "t" });
    expect(code_(other)).toEqual({ status: 400, code: "BACKEND_UNDECLARED" });
    expect(other.body.error?.message).toContain("onBackendEvent");

    const { id } = await opened(site, 0);
    await env.DB.prepare(
      "UPDATE activity_code SET run_bytes = ? WHERE activity_id = ?",
    )
      .bind(24 * 1024 * 1024, id)
      .run();
    expect(code_(await push(site, id, { id: "a", type: "t" }))).toEqual({
      status: 409,
      code: "RUNS_FULL",
    });
    await env.DB.prepare(
      "UPDATE activity_code SET run_bytes = 0, paused_at = ? WHERE activity_id = ?",
    )
      .bind(Date.now(), id)
      .run()
      .catch(() => {});
    const { deadline } = await activityRow(id);
    clock.ahead += deadline - Date.now() + 1;
    expect((await push(site, id, { id: "a", type: "t" })).status).toBe(409);
    expect(await row(id, "a")).toBeNull();
  });

  it("says what is wrong with a body", () => {
    const wrong = (body: unknown, why: string) =>
      expect(() =>
        readEventBody(typeof body === "string" ? body : JSON.stringify(body)),
      ).toThrow(why);
    wrong("{", "JSON");
    wrong([], "一个对象");
    wrong({ id: "a", type: "t", more: 1 }, "没有 more 这一项");
    wrong({ id: "", type: "t" }, "id 要是");
    wrong({ id: "a/b", type: "t" }, "id 要是");
    wrong({ id: "a" }, "要么写 users");
    wrong({ id: "a", type: "" }, "要么写 users");
    wrong({ id: "a", type: "x".repeat(65) }, "要么写 users");
    wrong({ id: "a", type: "t", data: "x".repeat(65_537) }, "64 KB");
    wrong({ id: "a", users: [] }, "1–500 项");
    wrong(
      { id: "a", users: Array.from({ length: 501 }, () => ({})) },
      "1–500 项",
    );
    wrong({ id: "a", users: [{ id: 1, input: "a" }], type: "t" }, "分两次推送");
    wrong({ id: "a", users: ["x"] }, "users 第 1 项");
    wrong(
      {
        id: "a",
        users: [
          { id: 1, input: "a" },
          { id: "2", input: "a" },
        ],
      },
      "users 第 2 项的 id",
    );
    wrong({ id: "a", users: [{ id: 1, input: "" }] }, "input 要是 1–200 个字");
    wrong({ id: "a", users: [{ id: 1, input: "a\nb" }] }, "只能一行");
    wrong({ id: "a", users: [{ id: 1, input: "a", add: 1 }] }, "没有 add");
    expect(readEventBody('{"id":"a","type":"t"}')).toEqual({
      id: "a",
      kind: "hongbao",
      type: "t",
      data: null,
    });
  });
});

describe("针对玩家的事件", () => {
  it("judges each as a submission of theirs, one that is no attempt of theirs", async () => {
    const site = await server();
    const { id, players } = await opened(site, 2);
    const [one, two] = players as [Actor, Actor];
    const stranger = await actor();
    expect((await submit(id, two, "cash")).status).toBe(200);
    const cooldown = () =>
      env.DB.prepare(
        "SELECT revision, attempt_id FROM account_attempt_cooldowns WHERE user_id = ?",
      )
        .bind(one.id)
        .first();
    const before = await cooldown();
    await push(site, id, {
      id: "round.1",
      users: [
        { id: uid(one), input: "add 5" },
        { id: uid(stranger), input: "add 5" },
        { id: uid(two), input: "add 5" },
        { id: uid(one), input: "look" },
        { id: uid(one), input: "add 2" },
        { id: uid(one), input: "cash" },
        { id: uid(one), input: "add 1" },
      ],
    });
    const { results, ...done } = await over(site, id, "round.1");
    expect(done).toMatchObject({ status: "done", done: 7, total: 7 });
    expect(results).toEqual([
      {
        index: 0,
        id: uid(one),
        result: "done",
        added: 5,
        pending: 5,
        message: "加了",
      },
      {
        index: 1,
        id: uid(stranger),
        result: "not_joined",
        message: "还没参加这个红包",
      },
      { index: 2, id: uid(two), result: "settled", message: "已经结算了" },
      { index: 3, id: uid(one), result: "done", added: 0, pending: 5 },
      {
        index: 4,
        id: uid(one),
        result: "done",
        added: 2,
        pending: 7,
        message: "加了",
      },
      {
        index: 5,
        id: uid(one),
        result: "done",
        added: 0,
        pending: 0,
        settled: 7,
        message: "拿走了",
      },
      { index: 6, id: uid(one), result: "settled", message: "已经结算了" },
    ]);
    // Their own next submission has no interval to wait for from these.
    expect(await cooldown()).toEqual(before);
    const kept =
      await env.DB.prepare(`SELECT j.hook, s.submission_id AS submission FROM code_judgments j
      JOIN redemption_submissions s ON s.id = j.submission_row_id WHERE j.activity_id = ? AND j.user_id = ? ORDER BY j.attempt`)
        .bind(id, one.id)
        .all();
    expect(kept.results).toEqual([
      { hook: "onUserJoin", submission: expect.any(String) },
      ...[0, 3, 4, 5].map((index) => ({
        hook: "onBackendUserEvent",
        submission: `event:${id}:round.1:${index}`,
      })),
    ]);
    // Paid as anyone's: 7 分 of its 1.00.
    const paid = await env.DB.prepare(
      "SELECT i.amount_minor AS amount FROM claims c JOIN reward_inventory i ON i.id = c.inventory_id WHERE c.activity_id = ? AND c.user_id = ?",
    )
      .bind(id, one.id)
      .first();
    expect(paid).toEqual({ amount: 7 });
  });

  it("tells its hook who and from where", async () => {
    const site = await server();
    const { id, players } = await opened(site, 1, {
      does: ["mine({ state: { player, input, param, source } })"],
    });
    const [one] = players as [Actor];
    await push(site, id, { id: "a", users: [{ id: uid(one), input: "do 0" }] });
    await over(site, id, "a");
    const { body } = await submit(id, one, "look");
    expect(body.view).toMatchObject({
      data: {
        source: "viewer",
        player: {
          attempts: 2,
          state: {
            input: "do 0",
            param: null,
            source: "backend",
            player: {
              id: uid(one),
              attempts: 1,
            },
          },
        },
      },
    });
  });

  it("stops after five failures in a row, which count once for its 红包", async () => {
    const site = await server();
    const { id, players } = await opened(site, 8);
    const ids = players.map(uid);
    await push(site, id, {
      id: "a",
      users: [...ids, ...ids].map((who, n) => ({
        id: who,
        input: n === 0 ? "look" : "boom",
      })),
    });
    const { results, ...done } = await over(site, id, "a");
    expect(done).toMatchObject({
      status: "failed",
      reason: "failed",
      hongbao: { failuresInRow: 1, paused: false },
    });
    // One batch had each of them once: the next was not begun.
    expect(results?.map(({ result }) => result)).toEqual([
      "done",
      ...Array.from({ length: 7 }, () => "failed"),
      ...Array.from({ length: 8 }, () => "skipped"),
    ]);
    const failures = await env.DB.prepare(
      "SELECT hook, event_id AS eventId FROM code_failures WHERE activity_id = ?",
    )
      .bind(id)
      .all();
    expect(new Set(failures.results.map((one) => JSON.stringify(one)))).toEqual(
      new Set([JSON.stringify({ hook: "onBackendUserEvent", eventId: "a" })]),
    );
    // Five such pushes in a row, and it takes no more claims.
    for (const name of ["b", "c", "d", "e"]) {
      await push(site, id, {
        id: name,
        users: ids.slice(0, 2).map((who) => ({ id: who, input: "boom" })),
      });
      await over(site, id, name);
    }
    expect((await code(id)).paused_at).not.toBeNull();
    expect(code_(await push(site, id, { id: "f", type: "t" }))).toEqual({
      status: 409,
      code: "CODE_PAUSED",
    });
  });

  it("goes on after a restart where it was, nothing done twice", async () => {
    const site = await server();
    const { id, players } = await opened(site, 3);
    const users = players.map((player) => ({
      id: uid(player),
      input: "add 3",
    }));
    await receiveEvent(
      bindings,
      id,
      {
        id: "a",
        kind: "users",
        users: [...users, ...users],
        origin: site.at,
        key: await thumbprint(site),
        digest: "d",
      },
      Date.now(),
    );
    // Two were judged, and it was not written down yet.
    const under = await loadPush(bindings, id);
    if (!under) throw new Error("Not there");
    const going = await mayRun(bindings, under);
    if (going.go !== "on") throw new Error(going.go);
    await judgeBatch(
      bindings,
      id,
      under.todo
        .slice(0, 2)
        .map((item) => queuedItem(under, item, going.admission)),
    );
    expect((await loadPush(bindings, id))?.results.map(([n]) => n)).toEqual([
      0, 1,
    ]);
    await restarted(id);
    const { results } = await over(site, id, "a");
    expect(results).toMatchObject(
      [3, 3, 3, 6, 6, 6].map((pending, index) => ({
        index,
        result: "done",
        added: 3,
        pending,
      })),
    );
    expect(
      await runInDurableObject(object(id), (_instance, state) =>
        state.storage.get("eventActivityId"),
      ),
    ).toBeUndefined();
  });

  it("tells what its 红包's end cut short", async () => {
    const site = await server();
    const { id, players } = await opened(site, 3);
    await push(site, id, {
      id: "a",
      users: [
        { id: uid(players[0] as Actor), input: "add 3" },
        { id: uid(players[1] as Actor), input: "end" },
        // Theirs would be the next batch.
        { id: uid(players[0] as Actor), input: "add 3" },
      ],
    });
    const { results, ...done } = await over(site, id, "a");
    expect(done).toMatchObject({
      status: "stopped",
      reason: "ended",
      message: "红包结束了，没做完的不再执行。",
      done: 2,
      hongbao: { status: "ended" },
    });
    expect(results).toMatchObject([
      { index: 0, result: "done", added: 3 },
      { index: 1, result: "done" },
      { index: 2, result: "skipped", message: "没有执行" },
    ]);
    await vi.waitFor(async () =>
      expect((await row(id, "a")).body_ciphertext).toBeNull(),
    );
  });
});

const thumbprint = async (site: Server) =>
  digest(
    JSON.stringify({
      crv: "P-256",
      kty: "EC",
      x: site.key.jwk.x,
      y: site.key.jwk.y,
    }),
  );

describe("针对整个红包的事件", () => {
  const PAYS = `if (event.type === "boom") throw new Error("炸了");
    if (event.type === "nothing") return {};
    if (event.type === "keep") return { state: { event, now, players: players.map(({ id }) => id), unclaimed: hongbao.unclaimed } };
    return { players: event.data.mined.map(([id, add]) => ({ id, add, settle: true, message: "挖到了" })), end: true };`;

  it("runs its hook once, everyone in it, and tells what it did", async () => {
    const site = await server();
    const { id, players } = await opened(site, 3, {}, PAYS);
    const ids = players.map(uid);
    await push(site, id, { id: "k", type: "keep", data: { a: 1 } });
    expect(await over(site, id, "k")).toMatchObject({
      status: "done",
      changed: true,
      ends: false,
      results: [],
    });
    const arrived = Number((await row(id, "k")).arrived_at);
    const kept = await stateOf(id);
    expect(kept.now).toBeGreaterThanOrEqual(arrived);
    expect(kept).toEqual({
      event: { id: "k", type: "keep", at: arrived, data: { a: 1 } },
      now: kept.now,
      players: ids,
      unclaimed: 100,
    });
    await push(site, id, { id: "n", type: "nothing" });
    expect(await over(site, id, "n")).toMatchObject({
      status: "done",
      changed: false,
      message: "没有改动",
    });
    await push(site, id, {
      id: "mine",
      type: "mined",
      data: { mined: ids.slice(0, 2).map((who, n) => [who, 20 + n]) },
    });
    expect(await over(site, id, "mine")).toMatchObject({
      status: "done",
      changed: true,
      ends: true,
      results: [
        { id: ids[0], added: 20, pending: 0, settled: 20, message: "挖到了" },
        { id: ids[1], added: 21, pending: 0, settled: 21, message: "挖到了" },
      ],
      hongbao: { status: "ended" },
    });
    expect((await activityRow(id)).endReason).not.toBeNull();
    expect(await row(id, "mine")).toMatchObject({
      outcome: "done",
      body_ciphertext: null,
      run_n: 3,
    });
  });

  it("rolls one back that fails, never tried again, five pausing the 红包", async () => {
    const site = await server();
    const { id } = await opened(site, 1, {}, PAYS);
    for (let n = 1; n <= 5; n += 1) {
      await push(site, id, { id: `${n}`, type: "boom" });
      expect(await over(site, id, `${n}`)).toMatchObject({
        status: "failed",
        reason: "failed",
        message: "判定器报错，已回滚。改好数据再推送，用新的编号。",
        error: expect.stringContaining("炸了"),
        hongbao: { failuresInRow: n, paused: n === 5 },
      });
    }
    const failures = await env.DB.prepare(
      "SELECT hook, event_id AS eventId, kind, paused FROM judge_run_failures WHERE activity_id = ? ORDER BY created_at, event_id",
    )
      .bind(id)
      .all();
    expect(failures.results).toEqual(
      [1, 2, 3, 4, 5].map((n) => ({
        hook: "onBackendEvent",
        eventId: `${n}`,
        kind: "threw",
        paused: Number(n === 5),
      })),
    );
  });

  it("comes after what was due and submitted before it, and before the rest", async () => {
    const site = await server();
    const { id, players } = await opened(
      site,
      1,
      {
        open: `return { state: [], timer: hongbao.openedAt + 90000 };`,
        join: "return { state: [...state, 'join'] };",
        timer: "return { state: [...state, 'timer'], timer: now + 600000 };",
        more: "",
      },
      "return { state: [...state, event.type] };",
    );
    const [one] = players as [Actor];
    const due = Number(await alarmAt(id));
    clock.ahead += due - Date.now() + 5_000;
    // The timer is due already, its alarm not gone off yet.
    await push(site, id, { id: "a", type: "event" });
    expect((await submit(id, one, "look")).status).toBe(200);
    expect(await over(site, id, "a")).toMatchObject({ status: "done" });
    expect(await stateOf(id)).toEqual(["join", "timer", "event"]);
    const order = await env.DB.prepare(
      "SELECT hook, judged_before AS judgedBefore FROM judge_wakes WHERE activity_id = ? AND ran_at IS NOT NULL ORDER BY n",
    )
      .bind(id)
      .all();
    expect(order.results).toEqual([
      { hook: "onHongbaoTimer", judgedBefore: 1 },
      { hook: "onBackendEvent", judgedBefore: 1 },
    ]);
  });

  it("goes on after a restart", async () => {
    const site = await server();
    const { id } = await opened(site, 1, {}, PAYS);
    await receiveEvent(
      bindings,
      id,
      {
        id: "a",
        kind: "hongbao",
        type: "keep",
        data: 1,
        origin: site.at,
        key: await thumbprint(site),
        digest: "d",
      },
      Date.now(),
    );
    await restarted(id);
    expect(await over(site, id, "a")).toMatchObject({ status: "done" });
  });

  it("runs none whose key was taken away, or whose 红包 is over", async () => {
    const site = await server();
    const { id } = await opened(site, 1, {}, PAYS);
    await hold(id, true);
    await push(site, id, { id: "a", type: "keep" });
    const next = await site.newKey("2");
    site.keys = () => Response.json({ keys: [next.jwk] });
    clock.ahead += 6 * MINUTE;
    await hold(id, false);
    await alarm(id);
    site.key = next;
    expect(await over(site, id, "a")).toMatchObject({
      status: "stopped",
      reason: "key",
      message: "签它的那把公钥撤下了，没做完的不再执行。",
    });
    expect(await stateOf(id)).toHaveLength(1);

    await hold(id, true);
    await push(site, id, { id: "b", type: "keep" });
    const { version } = (await env.DB.prepare(
      "SELECT version FROM activities WHERE id = ?",
    )
      .bind(id)
      .first<{ version: number }>()) as { version: number };
    const ended = await post(author, `/api/me/activities/${id}/end`, {
      version,
    });
    expect(ended.status).toBe(200);
    expect(await ask(site, id, "b")).toMatchObject({
      status: 200,
      body: { status: "stopped", reason: "ended" },
    });
  });
});

describe("和大家排在一起", () => {
  /** Holds the 红包's line until what comes meanwhile is let go. */
  async function heldUp<T>(id: string, meanwhile: () => Promise<T>) {
    let free: () => void = () => {};
    const until = new Promise<void>((resolve) => {
      free = resolve;
    });
    let begun: () => void = () => {};
    const holding = new Promise<void>((resolve) => {
      begun = resolve;
    });
    const line = runInDurableObject(object(id), (instance) =>
      (
        instance as unknown as {
          serialize: (action: () => Promise<void>) => Promise<void>;
        }
      ).serialize(async () => {
        begun();
        await until;
      }),
    );
    await holding;
    try {
      return await meanwhile();
    } finally {
      free();
      await line;
    }
  }
  const order = async (id: string) =>
    (
      await env.DB.prepare(
        "SELECT user_id AS userId, hook FROM code_judgments WHERE activity_id = ? AND hook <> 'onUserJoin' ORDER BY sequence",
      )
        .bind(id)
        .all<{ userId: string; hook: string }>()
    ).results;

  it("leaves a push two places of ten, however many submit", async () => {
    const site = await server();
    const { id, players } = await opened(site, 15);
    const theirs = players.slice(0, 12);
    const pushed = players.slice(12);
    const answers = await heldUp(id, async () => {
      expect(
        (
          await push(site, id, {
            id: "a",
            users: pushed.map((player) => ({ id: uid(player), input: "look" })),
          })
        ).body.status,
      ).toBe("queued");
      const sent = theirs.map((player) => submit(id, player, "look"));
      // All twelve are in the queue.
      await vi.waitFor(
        async () =>
          expect(
            await runInDurableObject(
              object(id),
              (instance) =>
                (instance as unknown as { codeQueue: unknown[] }).codeQueue
                  .length,
            ),
          ).toBe(12),
        { timeout: 5_000 },
      );
      return sent;
    });
    expect((await Promise.all(answers)).map(({ status }) => status)).toEqual(
      theirs.map(() => 200),
    );
    await over(site, id, "a");
    const hooks = (await order(id)).map(({ hook }) => hook);
    expect(hooks.slice(0, 10)).toEqual([
      ...Array.from({ length: 8 }, () => "onUserSubmit"),
      "onBackendUserEvent",
      "onBackendUserEvent",
    ]);
    expect(hooks).toHaveLength(15);
  });

  it("is done before a time that came after it", async () => {
    const site = await server();
    const { id, players } = await opened(site, 2, {
      open: "return { state: [], timer: hongbao.openedAt + 90000 };",
      join: "return {};",
      timer: "return { state: [players.map((one) => one.pending)] };",
    });
    const due = Number(await alarmAt(id));
    clock.ahead += due - Date.now() - 5_000;
    const [one, two] = players as [Actor, Actor];
    const [late] = await heldUp(id, async () => {
      await push(site, id, {
        id: "a",
        users: [
          { id: uid(one), input: "add 1" },
          { id: uid(two), input: "add 2" },
          { id: uid(one), input: "add 3" },
        ],
      });
      clock.ahead += 6_000;
      // Its time has come, and someone submits after it.
      const sent = submit(id, two, "add 50");
      await scheduler.wait(100);
      // In a list, or it would be waited for here.
      return [sent] as const;
    });
    expect((await late).status).toBe(200);
    expect(await stateOf(id)).toEqual([[4, 2]]);
    expect(await order(id)).toEqual([
      { userId: one.id, hook: "onBackendUserEvent" },
      { userId: two.id, hook: "onBackendUserEvent" },
      { userId: one.id, hook: "onBackendUserEvent" },
      { userId: two.id, hook: "onUserSubmit" },
    ]);
  });

  it("has a submission after one about the whole 红包 wait for it", async () => {
    const site = await server();
    const { id, players } = await opened(
      site,
      2,
      { join: "return {};", more: "" },
      "return { state: players.map((one) => one.pending) };",
    );
    const [one, two] = players as [Actor, Actor];
    const [before, after] = await heldUp(id, async () => {
      const before = submit(id, one, "add 7");
      await scheduler.wait(100);
      await push(site, id, { id: "a", type: "score" });
      const after = submit(id, two, "add 9");
      await scheduler.wait(100);
      return [before, after] as const;
    });
    expect([(await before).status, (await after).status]).toEqual([200, 200]);
    expect(await over(site, id, "a")).toMatchObject({ status: "done" });
    expect(await stateOf(id)).toEqual([7, 0]);
  });
});

describe("收拾", () => {
  it("forgets them a week after their 红包 ended", async () => {
    const site = await server();
    const { id, players } = await opened(site);
    await push(site, id, {
      id: "a",
      users: [{ id: uid(players[0] as Actor), input: "end" }],
    });
    await over(site, id, "a");
    await pruneEvents(bindings, Date.now() + 6 * 24 * 60 * MINUTE);
    expect(await row(id, "a")).not.toBeNull();
    await pruneEvents(bindings, Date.now() + 8 * 24 * 60 * MINUTE);
    expect(await row(id, "a")).toBeNull();
    expect(code_(await ask(site, id, "a"))).toEqual({
      status: 404,
      code: "EVENT_NOT_FOUND",
    });
  });
});

it("opens only one that says which backend, and never in sealed code", async () => {
  const site = await server();
  const saved = await draft(listens(site));
  expect((await opens(saved)).status).toBe(200);
  expect(JSON.parse(String((await code(saved.id)).hooks))).toMatchObject({
    backend: site.at,
  });
  expect(game({})).not.toContain("backend");
});
