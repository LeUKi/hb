// 微通知, 公告 and the mini app's home (docs/mini-app-design.md §11,
// §12): the permits people give in the 社区, how the outbox spends them
// before any mail, 测试页, and what 红包站 tells the app beside its page.
import { env } from "cloudflare:test";
import {
  emptyActivityInput,
  type LdcActivityInput,
  MINI_PERMIT_MAX,
  MINI_SQUARE_MAX,
  type MiniExtras,
  type MiniHome,
  type MiniTestView,
} from "@hb/contracts";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { createActivity, openActivity } from "../src/activities/service";
import { app } from "../src/app";
import { emailAssociatedData } from "../src/auth/oauth";
import type { ApiBindings } from "../src/env";
import {
  type MiniText,
  permitCount,
  poolOf,
  releasePermits,
  reservePermits,
  spendSquare,
  sweepPermits,
  wideBrackets,
} from "../src/notices/mini";
import { handleNoticeBatch, notify, sweepNotices } from "../src/notices/outbox";
import type { Mail } from "../src/notices/smtp";
import { createMerchant } from "../src/payments/merchants";
import { encryptString } from "../src/security/crypto";
import { type MiniForum, miniForum } from "./mini-fixtures";

const origin = "https://hb.example.com";
const forum = "https://linux.do";
const deliveryUrl = `${forum}/mini-app-api/notification-deliveries`;
const owner = "700001";
let mini: MiniForum;
let bindings: ApiBindings;
let authorId: string;
let merchantId: string;
let count = 0;

beforeAll(async () => {
  mini = await miniForum(
    {
      ...env,
      ADMIN_LINUX_DO_IDS: owner,
      NOTICE_QUEUE: undefined,
      NOTICE_SMTP_USER: "site@linux.do",
      NOTICE_SMTP_TOKEN: "token",
    } as ApiBindings,
    origin,
  );
  bindings = mini.bindings;
  authorId = (await person()).id;
  merchantId = (
    await createMerchant(bindings, authorId, {
      requestId: crypto.randomUUID(),
      clientId: `mini_notices_${crypto.randomUUID()}`,
      label: "Local fixture",
      secret: "fake-only",
    })
  ).id;
});

const settings = (
  on: boolean,
  more: { off?: string[]; board?: unknown } = {},
) =>
  env.DB.prepare(
    "UPDATE mini_settings SET notices_on=?,kinds_off=?,board=? WHERE id='global'",
  )
    .bind(
      on ? 1 : 0,
      JSON.stringify(more.off ?? []),
      JSON.stringify(more.board ?? []),
    )
    .run();

afterEach(async () => {
  vi.restoreAllMocks();
  await settings(false);
});

async function person(externalId = String(800_000 + ++count)) {
  const id = crypto.randomUUID();
  await env.DB.prepare(
    `INSERT INTO users (id,provider,external_id,username,display_name,active,created_at,updated_at)
     VALUES (?,'linux_do',?,?,?,1,?,?)`,
  )
    .bind(
      id,
      externalId,
      `mn_${externalId}`,
      `MN ${externalId}`,
      Date.now(),
      Date.now(),
    )
    .run();
  return { id, externalId };
}

async function call<T>(
  path: string,
  sub: string,
  options: { json?: unknown; version?: string; channel?: string } = {},
) {
  const url = new URL(path, origin);
  const method = options.json === undefined ? "GET" : "POST";
  const token = await mini.token(url.pathname, {
    sub,
    htm: method,
    version: options.version ?? "0.3.0",
    channel: options.channel ?? "sandbox",
    query_keys: [...url.searchParams.keys()],
  });
  const response = await app.request(
    url.href,
    {
      method,
      headers: {
        Origin: forum,
        Authorization: `Bearer ${token}`,
        ...(options.json === undefined
          ? {}
          : { "Content-Type": "application/json" }),
      },
      body:
        options.json === undefined ? undefined : JSON.stringify(options.json),
    },
    bindings,
  );
  return { status: response.status, body: (await response.json()) as T };
}

const permit = (more: Record<string, unknown> = {}) => ({
  template: "message",
  token: `token-${crypto.randomUUID()}`,
  deliveryUrl,
  expiresAt: Date.now() + 30 * 86_400_000,
  for: { kind: "any" },
  ...more,
});

/** That many 微通知 at once, as kept for `label`. */
const fill = (userId: string, label: string, count: number) =>
  env.DB.prepare(
    `WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i+1 FROM n WHERE i<?3)
     INSERT INTO mini_permits (id,user_id,token_hash,token_ciphertext,delivery_url,template,reserved_for,state,created_at,expires_at,updated_at)
     SELECT 'mp_'||lower(hex(randomblob(16))),?1,lower(hex(randomblob(32))),'none','https://linux.do/mini-app-api/none','message',?2,'ready',?4,?4+2592000000,?4 FROM n`,
  )
    .bind(userId, label, count, Date.now())
    .run();

async function hongbao(extra: Partial<LdcActivityInput> = {}, open = true) {
  const saved = await createActivity(bindings, authorId, {
    requestId: crypto.randomUUID(),
    activity: {
      ...emptyActivityInput(),
      title: "小程序里的红包",
      merchantId,
      passwords: [`测试口令${crypto.randomUUID().slice(0, 8)}`],
      allocation: "sequential",
      money: { mode: "fixed", totalAmount: "3.00", count: 3 },
      ...extra,
    },
  });
  if (open) await openActivity(bindings, saved.id, authorId, saved.version);
  return saved.id;
}

const said = (
  kind: "opening" | "square" | "draw",
  id: string,
): { subject: string; body: string; mini: MiniText } => ({
  subject: "红包站：你等的红包开放了",
  body: "开放了。\n",
  mini: {
    kind,
    reservedFor: `${kind}:${id}`,
    title: "你等的红包开放了",
    text: "开放了。",
    query: { hb: id },
  },
});

/** One queued notice for `userId`, and a run of the queue over it. */
async function queued(
  userId: string,
  activityId: string = crypto.randomUUID(),
) {
  const key = `opening_watch:${activityId}:${userId}`;
  await notify(bindings, {
    userId,
    kind: "opening_watch",
    key,
    ...said("opening", activityId),
  });
  const row = () =>
    env.DB.prepare(
      "SELECT id,status,reason,channel,attempts FROM notifications WHERE dedupe_key=?",
    )
      .bind(key)
      .first<{
        id: string;
        status: string;
        reason: string | null;
        channel: string | null;
        attempts: number;
      }>();
  const id = (await row())?.id ?? "";
  const run = async (answers: Answer[]) => ({
    ...(await runOf(id)(answers)),
    row: await row(),
  });
  return { id, run, activityId };
}

/** What the 社区 says to one post, or what happens first while it is out. */
type Answer = Response | Error | (() => Promise<Response | Error>);

/** A run of the queue over one notice. */
function runOf(id: string) {
  return async (answers: Answer[]) => {
    const posts: { url: string; auth: string | null; body: string }[] = [];
    const mails: Mail[] = [];
    // Its message comes as its next try is due.
    await env.DB.prepare(
      "UPDATE notifications SET updated_at=MIN(updated_at,?) WHERE id=?",
    )
      .bind(Date.now(), id)
      .run();
    await handleNoticeBatch(
      {
        queue: "notices",
        messages: [
          {
            id,
            timestamp: new Date(),
            body: { type: "notice.send", id },
            attempts: 1,
            ack: () => {},
            retry: () => {},
          },
        ],
        ackAll: () => {},
        retryAll: () => {},
      } as unknown as Parameters<typeof handleNoticeBatch>[0],
      bindings,
      async (_account, batch) => {
        mails.push(...batch);
        return batch.map((mail) => ({
          id: mail.id,
          ok: true as const,
          at: Date.now(),
          via: "linux_do" as const,
        }));
      },
      undefined,
      (async (url: string, init: RequestInit) => {
        posts.push({
          url,
          auth: new Headers(init.headers).get("Authorization"),
          body: String(init.body),
        });
        const next = answers.shift() ?? new Error("nothing more to say");
        const answer = typeof next === "function" ? await next() : next;
        if (answer instanceof Error) throw answer;
        return answer;
      }) as typeof fetch,
    );
    return { posts, mails };
  };
}

const refusal = (status: number, code: string) =>
  Response.json({ code, message: code }, { status });
const taken = () => new Response(null, { status: 202 });
const statesOf = async (userId: string) =>
  (
    await env.DB.prepare(
      "SELECT state,last_code FROM mini_permits WHERE user_id=? ORDER BY expires_at",
    )
      .bind(userId)
      .all<{ state: string; last_code: string | null }>()
  ).results;

describe("a permit", () => {
  it("is taken only while 微通知 is on, and never for an address off the 社区", async () => {
    const { externalId } = await person();
    const path = "/api/mini/permit?place=home";
    expect(await call(path, externalId, { json: permit() })).toMatchObject({
      status: 409,
      body: { error: { code: "MINI_NOTICES_OFF" } },
    });
    await settings(true);
    for (const url of [
      "https://evil.example/mini-app-api/notification-deliveries",
      "http://linux.do/mini-app-api/notification-deliveries",
      "https://linux.do.evil.example/x",
      "https://user:pass@linux.do/x",
      "https://linux.do:8443/x",
      "https://linux.do/posts",
    ])
      expect(
        await call(path, externalId, { json: permit({ deliveryUrl: url }) }),
      ).toMatchObject({ status: 400 });
    for (const more of [{ expiresAt: 1 }, { template: "transfer" }])
      expect(
        await call(path, externalId, { json: permit(more) }),
      ).toMatchObject({ status: 400 });
  });

  it("is kept sealed and once, sets the reminder, and is counted for its giver, who can add more", async () => {
    await settings(true);
    const { id, externalId } = await person();
    const before = await call<MiniExtras>(
      "/api/mini/extras?place=home",
      externalId,
    );
    expect(before.body).toMatchObject({
      notices: {
        ready: 0,
        soonest: null,
        asks: [{ on: false }, { for: { kind: "any" } }],
      },
      board: [],
      tester: false,
    });
    const given = permit({ for: { kind: "square" } });
    const path = "/api/mini/permit?place=home";
    const kept = await call<MiniExtras>(path, externalId, { json: given });
    expect(kept).toMatchObject({
      status: 200,
      body: {
        notices: {
          ready: 1,
          free: 0,
          soonest: given.expiresAt,
          asks: [
            { on: false, title: "红包广场有新红包时通知你（已预留 1 条）" },
            { title: "可用的微通知（0 条）" },
          ],
        },
      },
    });
    await call(path, externalId, { json: given });
    expect(await permitCount(bindings, id)).toMatchObject({ ready: 1 });
    const row = await env.DB.prepare(
      "SELECT * FROM mini_permits WHERE user_id=?",
    )
      .bind(id)
      .first();
    expect(JSON.stringify(row)).not.toContain(given.token);
    expect(
      await env.DB.prepare("SELECT 1 FROM square_watchers WHERE user_id=?")
        .bind(id)
        .first(),
    ).not.toBeNull();
  });

  it("makes an account for a first-timer, and offers a timed 红包's opening", async () => {
    await settings(true);
    const id = await hongbao({}, false);
    await env.DB.prepare("UPDATE activities SET scheduled_open_at=? WHERE id=?")
      .bind(Date.now() + 3_600_000, id)
      .run();
    const newcomer = String(810_000 + ++count);
    const place = `place=hongbao&id=${id}`;
    const shown = await call<MiniExtras>(`/api/mini/extras?${place}`, newcomer);
    expect(shown.body.notices?.asks).toMatchObject([
      { for: { kind: "opening", id }, on: false },
    ]);
    const kept = await call<MiniExtras>(`/api/mini/permit?${place}`, newcomer, {
      json: permit({
        for: { kind: "opening", id },
        forumUser: { username: `new_${newcomer}`, name: "" },
      }),
    });
    expect(kept.body.notices).toMatchObject({ ready: 1, asks: [{ on: true }] });
    // The kind turned off: no longer offered.
    await settings(true, { off: ["opening"] });
    const off = await call<MiniExtras>(`/api/mini/extras?${place}`, newcomer);
    expect(off.body.notices?.asks).toEqual([]);
  });

  it("goes back to being good for anything once its reminder is gone", async () => {
    await settings(true);
    const { id, externalId } = await person();
    await call("/api/mini/permit?place=home", externalId, {
      json: permit({ for: { kind: "square" } }),
    });
    await env.DB.prepare("DELETE FROM square_watchers WHERE user_id=?")
      .bind(id)
      .run();
    const now = Math.ceil((Date.now() + 120_000) / 900_000) * 900_000;
    await sweepPermits(bindings, now);
    expect(
      await env.DB.prepare(
        "SELECT reserved_for FROM mini_permits WHERE user_id=?",
      )
        .bind(id)
        .first("reserved_for"),
    ).toBe("any");
  });
});

describe("the page that adds 微通知", () => {
  const page = async (
    query: string,
    who: string,
    json?: Record<string, unknown>,
  ) => {
    const answer = await call<MiniExtras>(
      `/api/mini/${json ? "permit" : "extras"}?place=notice&${query}`,
      who,
      { json },
    );
    return { ...answer, add: answer.body.add };
  };
  const timed = async (hours: number) => {
    const id = await hongbao({}, false);
    await env.DB.prepare("UPDATE activities SET scheduled_open_at=? WHERE id=?")
      .bind(Date.now() + hours * 3_600_000, id)
      .run();
    return id;
  };

  it("says how many it still takes, counts what is set aside and 可用, and is told once there are enough", async () => {
    const { externalId } = await person();
    expect((await page("for=square", externalId)).add).toBeNull();
    await settings(true);
    const first = await page("for=square", externalId);
    expect(first.body).toMatchObject({ notices: { asks: [] }, board: [] });
    expect(first.add).toMatchObject({
      status: "还差 1 条",
      missing: 1,
      enough: null,
      ask: {
        for: { kind: "square" },
        template: "message",
        button: "增加 1 条",
      },
    });
    const ask = first.add?.ask;
    const added = await page(
      "for=square",
      externalId,
      permit({ for: ask?.for }),
    );
    expect(added.add).toMatchObject({
      status: "已预留 1 条",
      missing: 0,
      enough: "预留好了，可以关掉这一页了。",
      ask: { button: "再加 1 条" },
    });
    // One more than they have: 1 more, though one is set aside already.
    expect((await page("for=square&n=2", externalId)).add).toMatchObject({
      status: "已预留 1 条，还差 1 条",
      missing: 1,
    });
    await page("for=any", externalId, permit());
    expect((await page("for=square&n=2", externalId)).add).toMatchObject({
      status: "已预留 1 条，可用 1 条",
      missing: 0,
      enough: "够了，回红包站就能预留。",
    });
    expect((await page("for=square&n=3", externalId)).add?.missing).toBe(1);
    expect((await page("for=any&n=3", externalId)).add).toMatchObject({
      status: "可用 1 条，还差 2 条",
      missing: 2,
    });
    // Whatever the address says: 1 to 20.
    for (const [n, missing] of [
      ["0", 0],
      ["-4", 0],
      ["x", 0],
      ["999", 18],
      ["99999999", 0],
    ] as const)
      expect((await page(`for=square&n=${n}`, externalId)).add?.missing).toBe(
        missing,
      );
  });

  it("sets one aside for a timed 红包's opening, and says why it cannot", async () => {
    await settings(true);
    const { externalId } = await person();
    const id = await timed(3);
    const query = `for=opening&id=${id}`;
    const shown = await page(`${query}&n=5`, externalId);
    expect(shown.add).toMatchObject({
      lines: [
        "“小程序里的红包”开放时，社区会私信你，用 1 条。",
        expect.any(String),
        expect.any(String),
      ],
      missing: 1,
      ask: { for: { kind: "opening", id } },
    });
    // One that lapses before it opens is no use for it.
    const short = await page(
      "for=any",
      externalId,
      permit({ expiresAt: Date.now() + 25 * 3_600_000 }),
    );
    expect(short.add?.missing).toBe(0);
    const later = await timed(48);
    expect(
      (await page(`for=opening&id=${later}`, externalId)).add,
    ).toMatchObject({
      missing: 1,
      lines: expect.arrayContaining([
        "你可用的 1 条在红包开放前就会过期，这次用不上。",
      ]),
    });
    const kept = await page(
      query,
      externalId,
      permit({ for: shown.add?.ask?.for }),
    );
    expect(kept.add).toMatchObject({
      status: "已预留 1 条",
      missing: 0,
      enough: "预留好了，可以关掉这一页了。",
      ask: null,
    });

    const opened = await hongbao();
    const drafted = await hongbao({}, false);
    const author = (
      await env.DB.prepare("SELECT external_id FROM users WHERE id=?")
        .bind(authorId)
        .first<{ external_id: string }>()
    )?.external_id;
    for (const [where, who, status] of [
      [`for=opening&id=${opened}`, externalId, /已经开放了/],
      // Its sender's alone: not named to anyone else.
      [`for=opening&id=${drafted}`, externalId, /^没有找到这个红包/],
      [
        `for=opening&id=${crypto.randomUUID()}`,
        externalId,
        /^没有找到这个红包/,
      ],
      ["for=opening&id=nothing", externalId, /^没有找到这个红包/],
      ["for=opening", externalId, /^没有找到这个红包/],
      [`for=opening&id=${await timed(3)}`, author ?? "", /你自己发的/],
      [`for=opening&id=${await timed(31 * 24)}`, externalId, /等不到那时候/],
      [`for=draw&id=${opened}`, externalId, /不是限时开奖/],
      [`for=game&id=${opened}`, externalId, /^没有找到要通知的事/],
      ["for=", externalId, /^没有找到要通知的事/],
    ] as const) {
      const { status: code, add } = await page(where, who);
      expect(code).toBe(200);
      expect(add).toMatchObject({
        status: expect.stringMatching(status),
        missing: 0,
        enough: null,
        ask: null,
      });
    }
    await settings(true, { off: ["opening", "square"] });
    for (const where of ["for=square", `for=opening&id=${later}`])
      expect((await page(where, externalId)).add).toMatchObject({
        status: expect.stringMatching(/现在没有开放/),
        ask: null,
      });
  });

  it("waits for a draw they signed up for, and any 可用 will do for its result", async () => {
    await settings(true);
    const { id: userId, externalId } = await person();
    const drawIn = (days: number, participantLimit: number | null = null) =>
      hongbao({
        allocation: "random",
        money: {
          mode: "timed_draw",
          algorithm: "double_mean_v1",
          totalAmount: "3.00",
          count: 3,
          participantLimit,
          countdownSeconds: days * 86_400,
          distributeFullPool: true,
        },
      });
    const signUp = (id: string) =>
      env.DB.prepare(
        `INSERT INTO activity_registrations (id,activity_id,user_id,password_id,ordinal,recipient_id,registered_at)
         SELECT ?1,?2,?3,p.id,1,'simulation:'||?4,?5 FROM activity_passwords p WHERE p.activity_id=?2`,
      )
        .bind(crypto.randomUUID(), id, userId, externalId, Date.now())
        .run();
    const soon = await drawIn(1);
    expect((await page(`for=draw&id=${soon}`, externalId)).add).toMatchObject({
      status: "你还没有报名这个红包，先报名再来。",
      ask: null,
    });
    await signUp(soon);
    expect((await page(`for=draw&id=${soon}`, externalId)).add).toMatchObject({
      status: "还差 1 条",
      ask: { for: { kind: "draw", id: soon } },
    });
    await page(
      "for=any",
      externalId,
      permit({ expiresAt: Date.now() + 3 * 86_400_000 }),
    );
    expect((await page(`for=draw&id=${soon}`, externalId)).add).toMatchObject({
      status: "可用 1 条",
      enough: "中奖了会私信你，可以关掉这一页了。",
      ask: null,
    });
    // It lapses before this one is drawn: one more, which does not.
    const id = await drawIn(5);
    await signUp(id);
    const query = `for=draw&id=${id}`;
    const shown = await page(query, externalId);
    expect(shown.add).toMatchObject({
      status: "还差 1 条",
      lines: expect.arrayContaining([
        "你已有的 1 条等不到最晚开奖时间就会过期，要再加 1 条。",
      ]),
      missing: 1,
      ask: { for: { kind: "draw", id } },
    });
    expect(
      (await page(query, externalId, permit({ for: shown.add?.ask?.for }))).add,
    ).toMatchObject({
      status: "已预留 1 条",
      enough: "中奖了会私信你，可以关掉这一页了。",
      ask: null,
    });
    // One got today lapses before the latest time of these: the mini app
    // offers none, unless filling up may bring the draw sooner.
    const far = await drawIn(31);
    await signUp(far);
    const offered = async (id: string) =>
      (
        await call<MiniExtras>(
          `/api/mini/extras?place=hongbao&id=${id}`,
          externalId,
        )
      ).body.notices?.asks;
    expect((await page(`for=draw&id=${far}`, externalId)).add).toMatchObject({
      status: expect.stringMatching(/^离开奖还有 30 天以上/),
      ask: null,
    });
    expect(await offered(far)).toEqual([]);
    const fills = await drawIn(31, 50);
    await signUp(fills);
    expect((await page(`for=draw&id=${fills}`, externalId)).add).toMatchObject({
      status: "可用 1 条",
      ask: null,
    });
    expect(await offered(fills)).toMatchObject([{ on: true }]);
    await env.DB.prepare("DELETE FROM mini_permits WHERE user_id=?")
      .bind(userId)
      .run();
    expect((await page(`for=draw&id=${fills}`, externalId)).add).toMatchObject({
      status: "还差 1 条",
      ask: { for: { kind: "draw", id: fills } },
    });
    expect(await offered(fills)).toMatchObject([{ on: false }]);
  });

  it("offers no more to one who has the most, for 红包广场 or in all", async () => {
    await settings(true);
    const { id: userId, externalId } = await person();
    await fill(userId, "any", 45);
    // 可用 has no limit of its own: one more than now is asked for.
    expect((await page("for=any&n=46", externalId)).add).toMatchObject({
      status: "可用 45 条，还差 1 条",
      missing: 1,
      ask: { button: "增加 1 条" },
    });
    await fill(userId, "square", MINI_SQUARE_MAX);
    // Why there is no button.
    expect((await page("for=square&n=99", externalId)).add).toMatchObject({
      status: "已预留 20 条，可用 45 条",
      missing: 0,
      lines: [
        expect.any(String),
        expect.any(String),
        "红包广场最多预留 20 条，用掉一些后才能再加。",
      ],
      ask: null,
    });
    await fill(userId, "any", MINI_PERMIT_MAX - MINI_SQUARE_MAX - 45);
    const most =
      "每人最多 500 条微通知，已经加满了，收到通知用掉一些后才能再增加。";
    expect((await page("for=any", externalId)).add).toMatchObject({
      status: "可用 480 条",
      lines: [expect.any(String), expect.any(String), most],
      ask: null,
    });
    const id = await timed(24 * 28);
    await env.DB.prepare(
      "UPDATE mini_permits SET expires_at=? WHERE reserved_for='any' AND user_id=?",
    )
      .bind(Date.now() + 5 * 86_400_000, userId)
      .run();
    expect((await page(`for=opening&id=${id}`, externalId)).add).toMatchObject({
      status: most,
      missing: 0,
      ask: null,
    });
  });

  it("gives one to practise with on Stage alone, whatever the request says", async () => {
    await settings(true);
    const { id: userId, externalId } = await person();
    expect((await page("for=square", externalId)).add?.practice).toBe(true);
    const practice = { practice: true, for: { kind: "square" } };
    const kept = await page("for=square", externalId, practice);
    expect(kept).toMatchObject({
      status: 200,
      add: { status: "已预留 1 条", practice: true },
    });
    expect(await permitCount(bindings, userId)).toMatchObject({ ready: 1 });
    expect(
      await env.DB.prepare("SELECT 1 FROM square_watchers WHERE user_id=?")
        .bind(userId)
        .first(),
    ).not.toBeNull();
    expect(
      (
        await page("for=square", externalId, {
          ...practice,
          token: "theirs",
        })
      ).status,
    ).toBe(400);

    const stage = bindings;
    // Its own word for what it is counts as well as the app's channel.
    bindings = { ...stage, APP_ENV: "production" };
    try {
      expect(await page("for=square", externalId, practice)).toMatchObject({
        status: 403,
      });
      expect((await page("for=square", externalId)).add?.practice).toBe(false);
    } finally {
      bindings = stage;
    }
    bindings = { ...stage, MINI_APP_CHANNEL: "production" };
    try {
      for (const channel of ["production", "sandbox"]) {
        const path = "/api/mini/permit?place=notice&for=square";
        const refused = await call(path, externalId, {
          json: practice,
          channel,
        });
        expect(refused).toMatchObject({
          status: 403,
          body: {
            error: {
              code:
                channel === "sandbox" ? "LOOK_ONLY" : "PRACTICE_ONLY_ON_STAGE",
            },
          },
        });
        const shown = await call<MiniExtras>(
          "/api/mini/extras?place=notice&for=square",
          externalId,
          { channel },
        );
        expect(shown.body.add?.practice).toBe(false);
      }
    } finally {
      bindings = stage;
    }
    expect(await permitCount(bindings, userId)).toMatchObject({ ready: 1 });
  });
});

describe("a notice", () => {
  const give = async (
    externalId: string,
    more: Record<string, unknown> = {},
  ) => {
    const given = permit(more);
    const kept = await call("/api/mini/permit?place=home", externalId, {
      json: given,
    });
    expect(kept.status).toBe(200);
    return given.token;
  };

  const inDays = (days: number) => Date.now() + days * 86_400_000;
  /** What each one still good is for, and the days it has left. */
  const left = async (userId: string) =>
    (
      await env.DB.prepare(
        "SELECT reserved_for, expires_at FROM mini_permits WHERE user_id=? AND state='ready' ORDER BY expires_at",
      )
        .bind(userId)
        .all<{ reserved_for: string; expires_at: number }>()
    ).results.map((row) => [
      row.reserved_for,
      Math.round((row.expires_at - Date.now()) / 86_400_000),
    ]);

  it("goes by the mini app when a permit fits, with no mail, the one kept for it first", async () => {
    await settings(true);
    const { id, externalId } = await person();
    const activityId = crypto.randomUUID();
    const own = await give(externalId, {
      for: { kind: "opening", id: activityId },
      expiresAt: Date.now() + 10 * 86_400_000,
    });
    await give(externalId);
    const sent = await (await queued(id, activityId)).run([taken()]);
    expect(sent.mails).toEqual([]);
    expect(sent.posts).toMatchObject([
      { url: deliveryUrl, auth: `Bearer ${own}` },
    ]);
    expect(JSON.parse(sent.posts[0]?.body ?? "")).toEqual({
      params: {
        title: "你等的红包开放了",
        text: "开放了。\n\n已使用 1 条微通知，剩余 1 条。",
      },
      query: { hb: activityId },
    });
    expect(sent.row).toMatchObject({ status: "sent", channel: "mini" });
    expect(await permitCount(bindings, id)).toMatchObject({ ready: 1 });
  });

  it("makes half-width brackets full-width, which the 社区 takes for a formula, and leaves links as they are", async () => {
    expect(wideBrackets("(1) [2] (（3)")).toBe("（1） ［2］ （（3）");
    const link = "https://hb.lafi.sh/a_(b)?x=1&y=(2)";
    for (const [said, shown] of [
      [`看(${link})。`, `看（${link}）。`],
      [`[${link}]`, `［${link}］`],
      [`${link} (a)`, `${link} （a）`],
      ["http://a.b/(c", "http://a.b/（c"],
      ["https://a.b/?x[]=1", "https://a.b/?x%5B%5D=1"],
      // Written as another link's words.
      [
        "https://[https://hb.lafi.sh/a](https://b.example/)",
        "https://%5Bhttps://hb.lafi.sh/a%5D(https://b.example/)",
      ],
    ] as const)
      expect(wideBrackets(said)).toBe(shown);

    await settings(true);
    const { id, externalId } = await person();
    const activityId = crypto.randomUUID();
    await give(externalId);
    const key = `opening_watch:${activityId}:${id}`;
    const words = said("opening", activityId);
    await notify(bindings, {
      userId: id,
      kind: "opening_watch",
      key,
      ...words,
      mini: { ...words.mini, text: "“甲(1)[2]”开放了。" },
    });
    const notice = await env.DB.prepare(
      "SELECT id FROM notifications WHERE dedupe_key=?",
    )
      .bind(key)
      .first<string>("id");
    const { posts } = await runOf(notice ?? "")([taken()]);
    expect(JSON.parse(posts[0]?.body ?? "")).toMatchObject({
      params: { text: expect.stringContaining("“甲（1）［2］”开放了。") },
      query: { hb: activityId },
    });
  });

  it("uses the soonest to lapse of all they have, and what that one was kept for keeps as many", async () => {
    await settings(true);
    const { id, externalId } = await person();
    const activityId = crypto.randomUUID();
    await give(externalId, {
      for: { kind: "opening", id: activityId },
      expiresAt: inDays(30),
    });
    const square = await give(externalId, {
      for: { kind: "square" },
      expiresAt: inDays(5),
    });
    // Free, and in its last day: not counted, and still good for this.
    const lapsing = await give(externalId, { expiresAt: inDays(0.5) });
    const first = await (await queued(id, activityId)).run([taken()]);
    expect(first.posts).toMatchObject([{ auth: `Bearer ${lapsing}` }]);
    expect(await left(id)).toEqual([
      ["square", 5],
      ["any", 30],
    ]);
    // With only what is free to go by, the same.
    const second = await (await queued(id)).run([taken()]);
    expect(second.posts).toMatchObject([{ auth: `Bearer ${square}` }]);
    expect(await left(id)).toEqual([["square", 30]]);
    // What is kept for something else is never used up by this.
    const third = await (await queued(id)).run([taken()]);
    expect(third.posts).toEqual([]);
    expect(await left(id)).toEqual([["square", 30]]);
  });

  it("is as before with 微通知 or its kind off, or no permit", async () => {
    await settings(true);
    const { id, externalId } = await person();
    await give(externalId);
    await settings(true, { off: ["opening"] });
    const off = await (await queued(id)).run([taken()]);
    // Nobody here has a 隐私邮箱: the mail's own way says so.
    expect(off).toMatchObject({ posts: [], row: { reason: "no_email" } });
    const without = await person();
    await settings(true);
    const none = await (await queued(without.id)).run([taken()]);
    expect(none).toMatchObject({ posts: [], row: { reason: "no_email" } });
  });

  it("keeps the permit when they turned the 社区's notices off, and drops one that is no good", async () => {
    await settings(true);
    const { id, externalId } = await person();
    await give(externalId, { expiresAt: Date.now() + 1_000_000 });
    await give(externalId);
    const disabled = await (await queued(id)).run([
      refusal(403, "NOTIFICATIONS_DISABLED"),
    ]);
    expect(disabled.posts).toHaveLength(1);
    expect(disabled.row).toMatchObject({ reason: "no_email" });
    expect(await statesOf(id)).toMatchObject([
      { state: "ready", last_code: "NOTIFICATIONS_DISABLED" },
      { state: "ready" },
    ]);
    const next = await (await queued(id)).run([
      refusal(410, "NOTIFICATION_TOKEN_INVALID"),
      taken(),
    ]);
    expect(next.posts).toHaveLength(2);
    expect(next.row).toMatchObject({ status: "sent", channel: "mini" });
    expect(await statesOf(id)).toMatchObject([
      { state: "dead" },
      { state: "used" },
    ]);
  });

  it("asks again with the very same permit and words when the answer was lost", async () => {
    await settings(true);
    const { id, externalId } = await person();
    await give(externalId);
    await give(externalId);
    const notice = await queued(id);
    const lost = await notice.run([new Error("timeout")]);
    expect(lost.row).toMatchObject({ status: "queued", attempts: 1 });
    expect(lost.mails).toEqual([]);
    // It had gone: the 社区 says the token is used up.
    const again = await notice.run([
      refusal(410, "NOTIFICATION_TOKEN_INVALID"),
    ]);
    expect(again.posts).toEqual(lost.posts);
    expect(again.row).toMatchObject({ status: "sent", channel: "mini" });
    expect(await permitCount(bindings, id)).toMatchObject({ ready: 1 });
  });

  it("is not sent twice by a run that stopped before writing it down", async () => {
    await settings(true);
    const { id, externalId } = await person();
    await give(externalId);
    await give(externalId);
    const notice = await queued(id);
    await notice.run([taken()]);
    await env.DB.prepare(
      "UPDATE notifications SET status='queued',sent_at=NULL WHERE id=?",
    )
      .bind(notice.id)
      .run();
    const again = await notice.run([taken()]);
    expect(again).toMatchObject({ posts: [], row: { status: "sent" } });
    expect(await permitCount(bindings, id)).toMatchObject({ ready: 1 });
  });

  const mail = async (id: string, externalId: string) =>
    env.DB.prepare("UPDATE users SET email_ciphertext=? WHERE id=?")
      .bind(
        await encryptString(
          `${externalId}@privaterelay.linux.do`,
          bindings,
          emailAssociatedData("linux_do", externalId),
        ),
        id,
      )
      .run();
  const reserved = (userId: string) =>
    env.DB.prepare(
      "SELECT state,reserved_for,notice_id FROM mini_permits WHERE user_id=?",
    )
      .bind(userId)
      .first<{ state: string; reserved_for: string; notice_id: string }>();
  const sweepAt = () => Math.ceil((Date.now() + 1_200_000) / 900_000) * 900_000;

  it("waits while the 社区 is busy, for as long as a mail would with no mail to turn to", async () => {
    await settings(true);
    const { id, externalId } = await person();
    await give(externalId);
    const notice = await queued(id);
    for (const answer of [
      refusal(503, "NOTIFICATIONS_UNAVAILABLE"),
      new Response("slow down", { status: 429 }),
      new Response("bad gateway", { status: 502 }),
      new Error("timeout"),
    ])
      expect((await notice.run([answer])).row).toMatchObject({
        status: "queued",
      });
    const sent = await notice.run([taken()]);
    expect(sent.row).toMatchObject({ status: "sent", channel: "mini" });
    expect(await statesOf(id)).toMatchObject([{ state: "used" }]);
  });

  it("goes by mail after three tries, and a permit that was not taken stays good", async () => {
    await settings(true);
    const { id, externalId } = await person();
    await mail(id, externalId);
    await give(externalId);
    const notice = await queued(id);
    const busy = () => refusal(503, "NOTIFICATIONS_UNAVAILABLE");
    await notice.run([busy()]);
    await notice.run([busy()]);
    const last = await notice.run([busy()]);
    expect(last.mails).toHaveLength(1);
    expect(last.row).toMatchObject({ status: "sent", channel: "linux_do" });
    expect(await permitCount(bindings, id)).toMatchObject({ ready: 1 });
  });

  it("is never mailed too once the 社区 may have it, whatever is turned off since", async () => {
    await settings(true);
    const { id, externalId } = await person();
    await mail(id, externalId);
    await give(externalId);
    const notice = await queued(id);
    await notice.run([new Error("timeout")]);
    await settings(false);
    const again = await notice.run([
      refusal(410, "NOTIFICATION_TOKEN_INVALID"),
    ]);
    expect(again.posts).toHaveLength(1);
    expect(again.mails).toEqual([]);
    expect(again.row).toMatchObject({ status: "sent", channel: "mini" });
  });

  it("is not called sent when the 社区 only said it was busy before the token went bad", async () => {
    await settings(true);
    const { id, externalId } = await person();
    await mail(id, externalId);
    await give(externalId);
    const notice = await queued(id);
    await notice.run([new Response(null, { status: 429 })]);
    const after = await notice.run([
      refusal(410, "NOTIFICATION_TOKEN_INVALID"),
    ]);
    expect(after.mails).toHaveLength(1);
    expect(after.row).toMatchObject({ status: "sent", channel: "linux_do" });
  });

  it("goes by no other permit and no mail after a lost answer, whatever is said next", async () => {
    await settings(true);
    for (const said of [
      refusal(403, "NOTIFICATIONS_DISABLED"),
      refusal(403, "NOTIFICATION_PERMISSION_DENIED"),
      new Response("<html>", { status: 403 }),
    ]) {
      const { id, externalId } = await person();
      await mail(id, externalId);
      await give(externalId);
      await give(externalId);
      const notice = await queued(id);
      const lost = await notice.run([new Error("timeout")]);
      const next = await notice.run([said]);
      expect(next.posts).toEqual(lost.posts);
      expect(next.mails).toEqual([]);
      expect(next.row).toMatchObject({ status: "queued" });
      // It had gone, and the 社区 says so at last.
      const end = await notice.run([
        refusal(410, "NOTIFICATION_TOKEN_INVALID"),
      ]);
      expect(end).toMatchObject({
        mails: [],
        row: { status: "sent", channel: "mini" },
      });
      expect(await permitCount(bindings, id)).toMatchObject({ ready: 1 });
    }
  });

  it("is the mail's for good once the mini app was given up on", async () => {
    await settings(true);
    const { id, externalId } = await person();
    await mail(id, externalId);
    for (let index = 0; index < 3; index += 1) await give(externalId);
    const notice = await queued(id);
    for (let index = 0; index < 2; index += 1)
      await notice.run([new Error("timeout")]);
    const mailed = await notice.run([new Error("timeout")]);
    expect(mailed.mails).toHaveLength(1);
    // As if that mail had failed for now.
    await env.DB.prepare("UPDATE notifications SET status='queued' WHERE id=?")
      .bind(notice.id)
      .run();
    const again = await notice.run([taken()]);
    expect(again.posts).toEqual([]);
    expect(again.mails).toHaveLength(1);
    expect(await permitCount(bindings, id)).toMatchObject({ ready: 2 });
  });

  it("takes no permit about to lapse, and a refusal without a code is not the end", async () => {
    await settings(true);
    const { id, externalId } = await person();
    await give(externalId, { expiresAt: Date.now() + 60_000 });
    const good = await give(externalId);
    const notice = await queued(id);
    const page = await notice.run([new Response("<html>", { status: 403 })]);
    expect(page.posts).toMatchObject([{ auth: `Bearer ${good}` }]);
    expect(page.row).toMatchObject({ status: "queued" });
    expect((await notice.run([taken()])).row).toMatchObject({
      status: "sent",
      channel: "mini",
    });
  });

  it("tries another permit when one is refused, and that one last from then on", async () => {
    await settings(true);
    const { id, externalId } = await person();
    const odd = await give(externalId, { expiresAt: Date.now() + 1_000_000 });
    const good = await give(externalId, { expiresAt: Date.now() + 2_000_000 });
    const next = await give(externalId);
    const first = await (await queued(id)).run([
      refusal(422, "NOTIFICATION_INVALID_ARGUMENTS"),
      taken(),
    ]);
    expect(first.posts.map(({ auth }) => auth)).toEqual([
      `Bearer ${odd}`,
      `Bearer ${good}`,
    ]);
    const second = await (await queued(id)).run([taken()]);
    expect(second.posts.map(({ auth }) => auth)).toEqual([`Bearer ${next}`]);
  });

  it("goes by the one set aside for it when the soonest to lapse is refused", async () => {
    await settings(true);
    const token = "NOTIFICATION_TOKEN_INVALID";
    const reminded = async (squares: number[], free: number[]) => {
      const { id, externalId } = await person();
      const activityId = crypto.randomUUID();
      const own = await give(externalId, {
        for: { kind: "opening", id: activityId },
        expiresAt: inDays(28),
      });
      for (const days of squares)
        await give(externalId, {
          for: { kind: "square" },
          expiresAt: inDays(days),
        });
      for (const days of free)
        await give(externalId, { expiresAt: inDays(days) });
      const { run } = await queued(id, activityId);
      return {
        id,
        own: `Bearer ${own}`,
        label: `opening:${activityId}`,
        run,
      };
    };

    // The 广场's was no good: it is the 广场 that goes without.
    const bad = await reminded([5], []);
    const first = await bad.run([refusal(410, token), taken()]);
    expect(first.posts).toHaveLength(2);
    expect(first.posts[1]?.auth).toBe(bad.own);
    expect(first.row).toMatchObject({ status: "sent" });
    expect(await left(bad.id)).toEqual([]);

    // With a free one, that is kept for the 广场 instead.
    const spare = await reminded([5], [20]);
    const second = await spare.run([refusal(410, token), taken()]);
    expect(second.posts[1]?.auth).toBe(spare.own);
    expect(await left(spare.id)).toEqual([["square", 20]]);

    // Refused, and still good: the 广场 keeps it.
    const odd = await reminded([5], []);
    const third = await odd.run([
      refusal(422, "NOTIFICATION_INVALID_ARGUMENTS"),
      taken(),
    ]);
    expect(third.posts[1]?.auth).toBe(odd.own);
    expect(await left(odd.id)).toEqual([["square", 5]]);

    // Busy: all is as it was until the next run, which begins anew.
    const busy = await reminded([5], []);
    await busy.run([refusal(503, "NOTIFICATIONS_UNAVAILABLE")]);
    expect(await left(busy.id)).toEqual([
      ["square", 5],
      [busy.label, 28],
    ]);
    const later = await busy.run([refusal(410, token), taken()]);
    expect(later.posts[1]?.auth).toBe(busy.own);
    expect(later.row).toMatchObject({ status: "sent" });

    // Notices turned off in the 社区: the same.
    const off = await reminded([5], []);
    const fourth = await off.run([refusal(403, "NOTIFICATIONS_DISABLED")]);
    expect(fourth.posts).toHaveLength(1);
    expect(await left(off.id)).toEqual([
      ["square", 5],
      [off.label, 28],
    ]);

    // However many others there are, its own is next.
    const many = await reminded([4], [2, 3]);
    const fifth = await many.run([refusal(410, token), taken()]);
    expect(fifth.posts[1]?.auth).toBe(many.own);
    expect(await left(many.id)).toEqual([
      ["any", 3],
      ["square", 4],
    ]);

    // Its own is no good either: the free ones, and never the 广场's.
    const none = await reminded([4, 6], [9]);
    const sixth = await none.run([
      refusal(422, "NOTIFICATION_INVALID_ARGUMENTS"),
      refusal(410, token),
      taken(),
    ]);
    expect(sixth.posts).toHaveLength(3);
    expect(sixth.row).toMatchObject({ status: "sent" });
    expect(await left(none.id)).toEqual([
      ["square", 4],
      ["square", 6],
    ]);
  });

  it("keeps as many for the 广场 whatever comes of a lost answer", async () => {
    await settings(true);
    const { id, externalId } = await person();
    const activityId = crypto.randomUUID();
    await give(externalId, {
      for: { kind: "opening", id: activityId },
      expiresAt: inDays(28),
    });
    const sooner = await give(externalId, {
      for: { kind: "square" },
      expiresAt: inDays(5),
    });
    const notice = await queued(id, activityId);
    const lost = await notice.run([new Error("timeout")]);
    expect(lost.posts.map(({ auth }) => auth)).toEqual([`Bearer ${sooner}`]);
    expect(lost.posts[0]?.body).toContain("剩余 1 条");
    expect(await left(id)).toEqual([["square", 28]]);
    // A new 红包 there meanwhile uses the last: the one asked about again
    // is not kept for it any more.
    expect(await spendSquare(bindings, crypto.randomUUID(), [id])).toEqual([
      { userId: id, mail: false, last: true },
    ]);
    const again = await notice.run([
      refusal(410, "NOTIFICATION_TOKEN_INVALID"),
    ]);
    expect(again.posts).toEqual(lost.posts);
    expect(again.row).toMatchObject({ status: "sent", channel: "mini" });
  });

  it("changes nothing for what else 微通知 are kept for while it is on its way", async () => {
    await settings(true);
    const during = async (
      what: (who: { id: string }) => Promise<unknown>,
      kept: { kind: string; id?: string } = { kind: "square" },
    ) => {
      const { id, externalId } = await person();
      const activityId = crypto.randomUUID();
      await give(externalId, {
        for: { kind: "opening", id: activityId },
        expiresAt: inDays(28),
      });
      const sooner = await give(externalId, {
        for: kept,
        expiresAt: inDays(5),
      });
      const { run } = await queued(id, activityId);
      let seen: unknown;
      const sent = await run([
        async () => {
          seen = await what({ id });
          return taken();
        },
      ]);
      expect(sent.posts).toMatchObject([{ auth: `Bearer ${sooner}` }]);
      expect(sent.row).toMatchObject({ status: "sent" });
      return { id, seen };
    };
    const waits = (userId: string) =>
      env.DB.prepare("SELECT mail FROM square_watchers WHERE user_id=?")
        .bind(userId)
        .first();

    // The pages count it as it was.
    const page = await during(({ id }) => poolOf(bindings, id));
    expect(page.seen).toMatchObject({
      ready: 1,
      free: 0,
      reserved: [{ for: { kind: "square" }, count: 1 }],
    });
    // The quarter hour's look: they wait on.
    const swept = await during(() => sweepNotices(bindings, sweepAt()));
    expect(await waits(swept.id)).toEqual({ mail: 0 });
    expect(await left(swept.id)).toEqual([["square", 28]]);
    // A new 红包 in the 广场: told, with the one that is there now.
    const next = crypto.randomUUID();
    const opened = await during(({ id }) => spendSquare(bindings, next, [id]));
    expect(opened.seen).toMatchObject([{ last: true }]);
    expect(await left(opened.id)).toEqual([[`square:${next}`, 28]]);
    // Called off: it stays so.
    const draw = { kind: "draw", id: crypto.randomUUID() };
    const off = await during(
      ({ id }) => releasePermits(bindings, id, `draw:${draw.id}`).run(),
      draw,
    );
    expect(await left(off.id)).toEqual([["any", 28]]);
  });

  /** A run that ends with its permit held, and no word written of a post. */
  async function stoppedBeforePost<T>(run: () => Promise<T>) {
    const whole = bindings;
    const DB = new Proxy(env.DB, {
      get(db, name) {
        if (name === "prepare")
          return (sql: string) => {
            if (sql.startsWith("UPDATE mini_permits SET params=?"))
              throw new Error("stopped");
            return db.prepare(sql);
          };
        const value = Reflect.get(db, name);
        return typeof value === "function" ? value.bind(db) : value;
      },
    });
    bindings = { ...whole, DB };
    return run().finally(() => {
      bindings = whole;
    });
  }

  it("still has its own after a run that stopped before the first post", async () => {
    await settings(true);
    for (const refused of [
      refusal(410, "NOTIFICATION_TOKEN_INVALID"),
      refusal(422, "NOTIFICATION_INVALID"),
    ]) {
      const { id, externalId } = await person();
      const activityId = crypto.randomUUID();
      const own = await give(externalId, {
        for: { kind: "opening", id: activityId },
        expiresAt: inDays(28),
      });
      const sooner = await give(externalId, {
        for: { kind: "square" },
        expiresAt: inDays(5),
      });
      const { run } = await queued(id, activityId);
      const stopped = await stoppedBeforePost(() => run([]));
      expect(stopped).toMatchObject({ posts: [], row: { status: "queued" } });
      expect(await left(id)).toEqual([["square", 28]]);

      const gone = refused.status === 410;
      const again = await run([refused, taken()]);
      expect(again).toMatchObject({
        posts: [{ auth: `Bearer ${sooner}` }, { auth: `Bearer ${own}` }],
        row: { status: "sent" },
      });
      expect(await left(id)).toEqual(gone ? [] : [["square", 5]]);
    }
  });

  it("goes by another kept for the 广场 when a new 红包 there used the one it traded with", async () => {
    await settings(true);
    const { id, externalId } = await person();
    const activityId = crypto.randomUUID();
    await give(externalId, {
      for: { kind: "opening", id: activityId },
      expiresAt: inDays(10),
    });
    await give(externalId, { for: { kind: "square" }, expiresAt: inDays(5) });
    const spare = await give(externalId, {
      for: { kind: "square" },
      expiresAt: inDays(20),
    });
    const { run } = await queued(id, activityId);
    const next = crypto.randomUUID();
    const sent = await run([
      async () => {
        await spendSquare(bindings, next, [id]);
        return refusal(410, "NOTIFICATION_TOKEN_INVALID");
      },
      taken(),
    ]);
    expect(sent).toMatchObject({
      posts: [{}, { auth: `Bearer ${spare}` }],
      row: { status: "sent" },
    });
    expect(await left(id)).toEqual([[`square:${next}`, 10]]);
  });

  it("is told by the one it has in place of the one it traded, never left without that too", async () => {
    await settings(true);
    const { id, externalId } = await person();
    await give(externalId, { expiresAt: inDays(10) });
    await give(externalId, { for: { kind: "square" }, expiresAt: inDays(5) });
    const spare = await give(externalId, {
      for: { kind: "square" },
      expiresAt: inDays(20),
    });
    // Good for anything, as is what it goes by.
    const key = `draw_won:${crypto.randomUUID()}`;
    const words = said("draw", crypto.randomUUID());
    await notify(bindings, {
      userId: id,
      kind: "draw_won",
      key,
      ...words,
      mini: { ...words.mini, reservedFor: null },
    });
    const row = () =>
      env.DB.prepare("SELECT id,status FROM notifications WHERE dedupe_key=?")
        .bind(key)
        .first<{ id: string; status: string }>();
    const next = crypto.randomUUID();
    const { posts } = await runOf((await row())?.id ?? "")([
      async () => {
        await spendSquare(bindings, next, [id]);
        return refusal(410, "NOTIFICATION_TOKEN_INVALID");
      },
      taken(),
    ]);
    expect(posts).toMatchObject([{}, { auth: `Bearer ${spare}` }]);
    expect((await row())?.status).toBe("sent");
    expect(await left(id)).toEqual([[`square:${next}`, 10]]);
  });

  it("leaves alone the one it traded with once that is set aside for something else", async () => {
    await settings(true);
    const { id, externalId } = await person();
    const activityId = crypto.randomUUID();
    await give(externalId, {
      for: { kind: "opening", id: activityId },
      expiresAt: inDays(28),
    });
    const sooner = await give(externalId, { expiresAt: inDays(5) });
    const { run } = await queued(id, activityId);
    await stoppedBeforePost(() => run([]));
    const later = `opening:${crypto.randomUUID()}`;
    await reservePermits(bindings, id, later, 1, inDays(15)).run();
    expect(await left(id)).toEqual([[later, 28]]);
    const again = await run([refusal(410, "NOTIFICATION_TOKEN_INVALID")]);
    expect(again.posts).toMatchObject([{ auth: `Bearer ${sooner}` }]);
    expect(again.row?.status).not.toBe("queued");
    expect(await left(id)).toEqual([[later, 28]]);
  });

  it("keeps them waiting for the 广场 while the last one kept for it is on its way", async () => {
    await settings(true);
    const { id, externalId } = await person();
    for (const days of [5, 10])
      await give(externalId, {
        for: { kind: "square" },
        expiresAt: inDays(days),
      });
    const waiting = () =>
      env.DB.prepare("SELECT 1 FROM square_watchers WHERE user_id=?")
        .bind(id)
        .first();
    const first = crypto.randomUUID();
    expect(await spendSquare(bindings, first, [id])).toMatchObject([
      { last: false },
    ]);
    const key = `square_watch:${first}:${id}`;
    await notify(bindings, {
      userId: id,
      kind: "square_watch",
      key,
      ...said("square", first),
    });
    const noticeId = (
      await env.DB.prepare("SELECT id FROM notifications WHERE dedupe_key=?")
        .bind(key)
        .first<{ id: string }>()
    )?.id;
    await runOf(noticeId ?? "")([
      refusal(410, "NOTIFICATION_TOKEN_INVALID"),
      async () => {
        // Another opens, and the quarter hour's look comes by: none to spend,
        // and none lost.
        expect(await spendSquare(bindings, crypto.randomUUID(), [id])).toEqual(
          [],
        );
        await sweepNotices(bindings, sweepAt());
        expect(await waiting()).not.toBeNull();
        return refusal(422, "NOTIFICATION_INVALID");
      },
    ]);
    expect(await left(id)).toEqual([["square", 10]]);
    expect(await waiting()).not.toBeNull();
    expect(await spendSquare(bindings, crypto.randomUUID(), [id])).toEqual([
      { userId: id, mail: false, last: true },
    ]);
    expect(await waiting()).toBeNull();
  });

  it("asks the same one again after a refusal that says nothing of it", async () => {
    await settings(true);
    const { id, externalId } = await person();
    const activityId = crypto.randomUUID();
    await give(externalId, {
      for: { kind: "opening", id: activityId },
      expiresAt: inDays(28),
    });
    const sooner = await give(externalId, {
      for: { kind: "square" },
      expiresAt: inDays(5),
    });
    const { run } = await queued(id, activityId);
    await run([new Response("<html>", { status: 403 })]);
    const again = await run([taken()]);
    expect(again.posts).toMatchObject([{ auth: `Bearer ${sooner}` }]);
    expect(await left(id)).toEqual([["square", 28]]);
  });

  it("goes by a free one when the one spent on a 红包 is refused, or the next one kept for the 广场, and says so of the last", async () => {
    await settings(true);
    const square = { kind: "square" };
    const told = async (squares: number[], free: number[]) => {
      const { id, externalId } = await person();
      for (const days of squares)
        await give(externalId, { for: square, expiresAt: inDays(days) });
      for (const days of free)
        await give(externalId, { expiresAt: inDays(days) });
      const activityId = crypto.randomUUID();
      expect(await spendSquare(bindings, activityId, [id])).toHaveLength(1);
      const key = `square_watch:${activityId}:${id}`;
      await notify(bindings, {
        userId: id,
        kind: "square_watch",
        key,
        ...said("square", activityId),
      });
      const notice = await env.DB.prepare(
        "SELECT id FROM notifications WHERE dedupe_key=?",
      )
        .bind(key)
        .first<{ id: string }>();
      const { posts } = await runOf(notice?.id ?? "")([
        refusal(410, "NOTIFICATION_TOKEN_INVALID"),
        taken(),
      ]);
      expect(posts).toHaveLength(2);
      return { left: await left(id), says: posts[1]?.body };
    };
    const free = await told([5, 10], [20]);
    expect(free.left).toEqual([["square", 10]]);
    expect(free.says).not.toContain("用完了");
    const next = await told([5, 10, 15], []);
    expect(next.left).toEqual([["square", 15]]);
    expect(next.says).not.toContain("用完了");
    const last = await told([5, 10], []);
    expect(last.left).toEqual([]);
    expect(last.says).toContain("用完了");
  });

  it("lets go of a permit whose notice ended another way, or whose 红包 will not open", async () => {
    await settings(true);
    const { id, externalId } = await person();
    await give(externalId);
    const notice = await queued(id);
    // As a run that stopped before it posted leaves it.
    await env.DB.prepare(
      "UPDATE mini_permits SET state='sending',notice_id=? WHERE user_id=?",
    )
      .bind(notice.id, id)
      .run();
    await env.DB.prepare("UPDATE notifications SET status='skipped' WHERE id=?")
      .bind(notice.id)
      .run();
    await sweepPermits(bindings, sweepAt());
    expect(await reserved(id)).toMatchObject({
      state: "ready",
      notice_id: null,
    });
    const other = await person();
    const activityId = await hongbao({}, false);
    await env.DB.prepare("UPDATE activities SET scheduled_open_at=? WHERE id=?")
      .bind(Date.now() + 86_400_000, activityId)
      .run();
    const label = `opening:${activityId}`;
    const waits = () =>
      env.DB.prepare(
        "SELECT mail FROM opening_watchers WHERE user_id=? AND activity_id=?",
      )
        .bind(other.id, activityId)
        .first();
    const timed = (at: number | null, updatedAt = Date.now()) =>
      env.DB.prepare(
        "UPDATE activities SET scheduled_open_at=?,updated_at=? WHERE id=?",
      )
        .bind(at, updatedAt, activityId)
        .run();
    const ask = () =>
      give(other.externalId, { for: { kind: "opening", id: activityId } });
    const swept = async () => {
      await sweepPermits(bindings, sweepAt());
      return [
        (await reserved(other.id))?.reserved_for,
        (await waits()) !== null,
      ];
    };
    await ask();
    expect(await swept()).toEqual([label, true]);
    // 取消定时 to change it: timed again within the hour, all is as it was.
    await timed(null);
    expect(await swept()).toEqual([label, true]);
    await timed(null, Date.now() - 3_600_000);
    expect(await swept()).toEqual(["any", false]);
    // Put off until after it lapses.
    await timed(Date.now() + 86_400_000);
    await env.DB.prepare("DELETE FROM mini_permits WHERE user_id=?")
      .bind(other.id)
      .run();
    await ask();
    await timed(Date.now() + 29 * 86_400_000);
    expect(await swept()).toEqual([label, true]);
    await timed(Date.now() + 40 * 86_400_000);
    expect(await swept()).toEqual(["any", false]);
  });

  it("keeps the one set aside for an opening while its notice is on the way", async () => {
    await settings(true);
    const { id, externalId } = await person();
    const activityId = await hongbao({}, false);
    await env.DB.prepare("UPDATE activities SET scheduled_open_at=? WHERE id=?")
      .bind(Date.now() + 86_400_000, activityId)
      .run();
    await give(externalId, { for: { kind: "opening", id: activityId } });
    const version = await env.DB.prepare(
      "SELECT version FROM activities WHERE id=?",
    )
      .bind(activityId)
      .first<number>("version");
    await openActivity(bindings, activityId, authorId, version ?? 0);
    await sweepPermits(bindings, sweepAt());
    expect(await reserved(id)).toMatchObject({
      reserved_for: `opening:${activityId}`,
    });
    // 微通知 turned off before it went: not sent, and no failure.
    await settings(true, { off: ["opening"] });
    const { posts, row } = await (await queued(id, activityId)).run([taken()]);
    expect(posts).toEqual([]);
    expect(row).toMatchObject({ status: "skipped" });
    await sweepPermits(bindings, sweepAt());
    expect(await reserved(id)).toMatchObject({ reserved_for: "any" });
  });

  it("is kept without a limit of its own while 可用, up to 20 for 红包广场, and in all to a guard", async () => {
    await settings(true);
    const { id, externalId } = await person();
    const add = (kind: "any" | "square") =>
      call<MiniExtras>("/api/mini/permit?place=home", externalId, {
        json: permit({ for: { kind } }),
      });
    const asks = async () =>
      (await call<MiniExtras>("/api/mini/extras?place=home", externalId)).body
        .notices?.asks;
    const refused = (message: string) => ({
      status: 409,
      body: { error: { code: "PERMITS_FULL", message } },
    });
    await fill(id, "square", MINI_SQUARE_MAX);
    // 红包广场 has all it may, with room left for anything else.
    const no = "红包广场最多预留 20 条，用掉一些后才能再加。";
    expect(await add("square")).toMatchObject(refused(no));
    expect(await asks()).toMatchObject([
      {
        for: { kind: "square" },
        done: `红包广场有新红包时通知你（已预留 20 条）。${no}`,
        on: true,
      },
      { for: { kind: "any" }, on: false },
    ]);
    await fill(id, "any", 30);
    const kept = await add("any");
    expect(kept.body.notices).toMatchObject({ ready: 51, free: 31 });
    expect(kept.body.notices?.asks[1]).toMatchObject({ on: false });
    // More than that from before stay; the next goes once it is below.
    await fill(id, "square", 1);
    expect(await asks()).toMatchObject([
      { done: expect.stringContaining("（已预留 21 条）"), on: true },
      { on: false },
    ]);
    await env.DB.prepare(
      "UPDATE mini_permits SET state='used' WHERE id IN (SELECT id FROM mini_permits WHERE user_id=? AND reserved_for='square' LIMIT 2)",
    )
      .bind(id)
      .run();
    expect(await add("square")).toMatchObject({ status: 200 });

    const { ready } = await permitCount(bindings, id);
    await fill(id, "any", MINI_PERMIT_MAX - ready);
    const most =
      "每人最多 500 条微通知，已经加满了，收到通知用掉一些后才能再增加。";
    expect(await add("any")).toMatchObject(refused(most));
    // The home keeps its lines, or the app would draw no 微通知 at all.
    expect(await asks()).toMatchObject([
      { for: { kind: "square" }, on: true },
      {
        for: { kind: "any" },
        done: `可用的微通知（480 条）。${most}`,
        on: true,
      },
    ]);
    // Nor is one asked for that would be turned away.
    const opening = await hongbao({}, false);
    await env.DB.prepare("UPDATE activities SET scheduled_open_at=? WHERE id=?")
      .bind(Date.now() + 86_400_000, opening)
      .run();
    expect(
      (
        await call<MiniExtras>(
          `/api/mini/extras?place=hongbao&id=${opening}`,
          externalId,
        )
      ).body.notices?.asks,
    ).toMatchObject([
      {
        for: { kind: "opening" },
        done: expect.stringContaining("请到红包站打开这个红包"),
        on: true,
      },
    ]);
  });

  it("never goes by mail when it was asked for by 微通知, and says it did not reach them", async () => {
    await settings(true);
    const { id, externalId } = await person();
    await mail(id, externalId);
    const only = async () => {
      const activityId = crypto.randomUUID();
      await notify(bindings, {
        userId: id,
        kind: "opening_watch",
        key: `opening_watch:${activityId}:${id}`,
        ...said("opening", activityId),
        mini: { ...said("opening", activityId).mini, only: true },
      });
      return queued(id, activityId);
    };
    const none = await (await only()).run([taken()]);
    expect(none).toMatchObject({ posts: [], mails: [] });
    expect(none.row).toMatchObject({ status: "failed" });
    // Refused for good: not mailed either.
    await give(externalId);
    const refused = await (await only()).run([
      refusal(403, "NOTIFICATIONS_DISABLED"),
    ]);
    expect(refused).toMatchObject({ mails: [], row: { status: "failed" } });
    // Busy: asked again for as long as a mail would be.
    const busy = await only();
    for (let index = 0; index < 4; index += 1)
      expect(
        (await busy.run([refusal(503, "NOTIFICATIONS_UNAVAILABLE")])).row,
      ).toMatchObject({ status: "queued" });
    expect(await busy.run([taken()])).toMatchObject({
      mails: [],
      row: { status: "sent", channel: "mini" },
    });
  });

  it("gives back one spent on a 广场 红包 whose notice did without it, and drops a wait whose last one lapsed", async () => {
    await settings(true);
    const { id, externalId } = await person();
    await give(externalId, { for: { kind: "square" } });
    const activityId = crypto.randomUUID();
    expect(await spendSquare(bindings, activityId, [id])).toEqual([
      { userId: id, mail: false, last: true },
    ]);
    // Two openings at once: the other finds nothing to spend.
    expect(await spendSquare(bindings, crypto.randomUUID(), [id])).toEqual([]);
    const key = `square_watch:${activityId}:${id}`;
    await notify(bindings, {
      userId: id,
      kind: "square_watch",
      key,
      ...said("square", activityId),
    });
    await sweepPermits(bindings, sweepAt());
    expect(await reserved(id)).toMatchObject({
      reserved_for: `square:${activityId}`,
    });
    await env.DB.prepare(
      "UPDATE notifications SET status='failed' WHERE dedupe_key=?",
    )
      .bind(key)
      .run();
    await sweepPermits(bindings, sweepAt());
    expect(await reserved(id)).toMatchObject({ reserved_for: "any" });

    const other = await person();
    await give(other.externalId, { for: { kind: "square" } });
    const waits = () =>
      env.DB.prepare("SELECT mail FROM square_watchers WHERE user_id=?")
        .bind(other.id)
        .first();
    await sweepPermits(bindings, sweepAt());
    expect(await waits()).toEqual({ mail: 0 });
    await env.DB.prepare("UPDATE mini_permits SET expires_at=1 WHERE user_id=?")
      .bind(other.id)
      .run();
    await sweepPermits(bindings, sweepAt());
    expect(await waits()).toBeNull();
  });

  it("waits for the 广场 as long as there is one for it, and says so with the last before it lapses", async () => {
    await settings(true);
    const keeps = await person();
    const ends = await person();
    const square = { kind: "square" };
    await give(keeps.externalId, { for: square, expiresAt: inDays(0.5) });
    await give(keeps.externalId, { expiresAt: inDays(20) });
    const last = await give(ends.externalId, {
      for: square,
      expiresAt: inDays(0.5),
    });
    await give(ends.externalId, { for: square, expiresAt: inDays(0.9) });
    // One lapsing, and one that is not: nothing to say yet.
    const later = await person();
    await give(later.externalId, { for: square, expiresAt: inDays(0.5) });
    await give(later.externalId, { for: square });
    const labels = async (who: { id: string }) =>
      (
        await env.DB.prepare(
          "SELECT reserved_for FROM mini_permits WHERE user_id=? ORDER BY expires_at",
        )
          .bind(who.id)
          .all<{ reserved_for: string }>()
      ).results.map((row) => row.reserved_for);
    const waiting = async () =>
      (
        await env.DB.prepare(
          "SELECT user_id FROM square_watchers WHERE user_id IN (?,?,?)",
        )
          .bind(keeps.id, ends.id, later.id)
          .all<{ user_id: string }>()
      ).results
        .map((row) => row.user_id)
        .sort();
    const written = async () =>
      (
        await env.DB.prepare(
          "SELECT id,user_id FROM notifications WHERE kind='square_watch' AND user_id IN (?,?,?)",
        )
          .bind(keeps.id, ends.id, later.id)
          .all<{ id: string; user_id: string }>()
      ).results;
    // Not while the kind is off.
    await settings(true, { off: ["square"] });
    await sweepNotices(bindings, sweepAt());
    expect(await waiting()).toHaveLength(3);
    expect(await written()).toEqual([]);

    await settings(true);
    await sweepNotices(bindings, sweepAt());
    expect(await waiting()).toEqual([keeps.id, later.id].sort());
    expect(await labels(keeps)).toEqual(["any", "square"]);
    expect(await labels(later)).toEqual(["square", "square"]);
    const [notice, ...more] = await written();
    expect(more).toEqual([]);
    expect(notice?.user_id).toBe(ends.id);
    // Once, whenever it is looked at again.
    await sweepNotices(bindings, sweepAt());
    expect(await written()).toHaveLength(1);
    const sent = await runOf(notice?.id ?? "")([taken()]);
    expect(sent.mails).toEqual([]);
    expect(sent.posts).toMatchObject([{ auth: `Bearer ${last}` }]);
    expect(JSON.parse(sent.posts[0]?.body ?? "")).toMatchObject({
      params: { title: "还要继续收红包广场的新红包通知吗？" },
    });
  });

  it("reaches the 站长 this way alone", async () => {
    await settings(true);
    const admin =
      (await env.DB.prepare("SELECT id FROM users WHERE external_id=?")
        .bind(owner)
        .first<{ id: string }>()) ?? (await person(owner));
    const nothing = await queued(admin.id);
    expect(nothing.id).toBe("");
    await give(owner);
    const sent = await (await queued(admin.id)).run([taken()]);
    expect(sent.row).toMatchObject({ status: "sent", channel: "mini" });
  });
});

describe("测试页", () => {
  it("is the 站长's alone, works while 微通知 is off, and gives the 社区's answer as it came", async () => {
    if (
      !(await env.DB.prepare("SELECT 1 FROM users WHERE external_id=?")
        .bind(owner)
        .first())
    )
      await person(owner);
    await env.DB.prepare(
      "DELETE FROM mini_permits WHERE user_id=(SELECT id FROM users WHERE external_id=?)",
    )
      .bind(owner)
      .run();
    const other = await person();
    expect(
      await call("/api/mini/test", other.externalId, {
        json: { action: "read" },
      }),
    ).toMatchObject({ status: 403 });
    for (let index = 0; index < 3; index += 1)
      expect(
        await call("/api/mini/permit?place=home", owner, {
          json: permit({ expiresAt: Date.now() + (index + 1) * 1_000_000 }),
        }),
      ).toMatchObject({ status: 200, body: { tester: true, notices: null } });
    const view = await call<MiniTestView>("/api/mini/test", owner, {
      json: { action: "read" },
    });
    expect(view.body).toMatchObject({ version: "0.3.0", noticesOn: false });
    expect(view.body.permits).toHaveLength(3);
    // The one asked for, not the first to lapse.
    const chosen = view.body.permits[1]?.id ?? "";
    const post = vi
      .spyOn(globalThis, "fetch")
      .mockResolvedValueOnce(refusal(403, "NOTIFICATIONS_DISABLED"))
      .mockResolvedValueOnce(taken());
    const input = {
      action: "send",
      permitId: chosen,
      title: "测试",
      body: "正文",
      delaySeconds: 0,
    };
    const refused = await call<MiniTestView>("/api/mini/test", owner, {
      json: input,
    });
    expect(refused.body.answer).toEqual({
      status: 403,
      code: "NOTIFICATIONS_DISABLED",
    });
    const sent = await call<MiniTestView>("/api/mini/test", owner, {
      json: input,
    });
    expect(sent.body.answer).toEqual({ status: 202, code: null });
    expect(post).toHaveBeenCalledTimes(2);
    expect(sent.body.permits.find(({ id }) => id === chosen)?.state).toBe(
      "used",
    );
    expect(sent.body.sent.map(({ status }) => status).sort()).toEqual([
      "failed",
      "sent",
    ]);
    expect(await call("/api/mini/test", owner, { json: input })).toMatchObject({
      status: 409,
    });
    // Later: written for the queue, not sent yet.
    const later = await call<MiniTestView>("/api/mini/test", owner, {
      json: {
        ...input,
        permitId: view.body.permits[0]?.id,
        delaySeconds: 60,
      },
    });
    expect(later.body.sent[0]).toMatchObject({ status: "queued" });
    expect(post).toHaveBeenCalledTimes(2);
  });
});

describe("公告 and the home", () => {
  it("shows a 公告 where and to whom it was meant", async () => {
    const entry = (id: string, more: Record<string, unknown> = {}) => ({
      id,
      places: ["home"],
      text: id,
      label: "去看看",
      to: "/square",
      maxVersion: null,
      on: true,
      ...more,
    });
    await settings(false, {
      board: [
        entry("shown"),
        entry("off", { on: false }),
        entry("elsewhere", { places: ["hongbao"] }),
        entry("older", { maxVersion: "0.2.5" }),
        entry("plain", { label: "", to: "", maxVersion: "0.3.0" }),
      ],
    });
    const { externalId } = await person();
    const extras = await call<MiniExtras>(
      "/api/mini/extras?place=home",
      externalId,
    );
    expect(extras.body).toMatchObject({
      notices: null,
      board: [
        { id: "shown", button: { label: "去看看", to: "/square" } },
        { id: "plain", button: null },
      ],
    });
  });

  it("lists what they took part in and the 红包广场's running ones, without a page or code", async () => {
    const { externalId } = await person();
    const shown = await hongbao({
      joinSquare: true,
      passwords: ["广场里的口令"],
    });
    await hongbao();
    const claimed = await call<{ result: string }>(
      `/api/mini/claim?id=${shown}`,
      externalId,
      {
        json: {
          submissionId: crypto.randomUUID(),
          password: "广场里的口令",
        },
      },
    );
    expect(claimed.body.result).toBe("claimed");
    const home = await call<MiniHome>("/api/mini/home", externalId);
    expect(home.status).toBe(200);
    expect(home.body.joined).toMatchObject({
      total: 1,
      items: [{ kind: "claim", claim: { activity: { id: shown } } }],
    });
    expect(home.body.square.map(({ id }) => id)).toEqual([shown]);
    expect(home.body.square[0]?.myClaim).not.toBeNull();
  });
});
