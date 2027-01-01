// 判定器微通知 (docs/judge-wake-design.md §4): what a 红包 asks a newcomer to
// set aside before their first submission is judged, and what its 判定器
// tells people by them at its times. The wakes are written here as the engine
// leaves them, under the triggers of 0099.
import { env } from "cloudflare:test";
import {
  type ActivityInput,
  encodeActivityEmoji,
  type JudgeNoticesView,
  MINI_PERMIT_MAX,
  type MiniExtras,
  type PublicActivity,
} from "@hb/contracts";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { endActivity } from "../src/activities/lifecycle";
import { createActivity, openActivity } from "../src/activities/service";
import { findActivity } from "../src/activities/storage";
import { app } from "../src/app";
import type { ApiBindings } from "../src/env";
import { judgeBatch, type QueuedJudgment } from "../src/judge/batch";
import { admitCodeClaim } from "../src/judge/claims";
import { runWake } from "../src/judge/wake";
import { nextTold } from "../src/notices/judge";
import { sweepPermits } from "../src/notices/mini";
import { handleNoticeBatch, NOTIFY_CHUNK } from "../src/notices/outbox";
import { sendMissedWakeNotices, sendWakeNotices } from "../src/notices/wake";
import { runMaintenance } from "../src/scheduled";
import { encryptString } from "../src/security/crypto";
import { advanceAttemptCooldown } from "./advance-attempt-cooldown";
import {
  type Actor,
  actor,
  check,
  coded,
  give,
  judgeSettings,
  origin,
  plus,
  settings,
} from "./code-fixtures";
import { type MiniForum, miniForum } from "./mini-fixtures";

const DAY = 86_400_000;
const GAME = `export function judge(s) {
  if (s.input === "boom") throw new Error("炸了");
  if (s.input === "leave") return { settle: true, message: "走了" };
  return { add: 10, message: "记下了" };
}`;
const TESTS = JSON.stringify({
  tests: [{ name: "加", input: "add", expect: { pending: 10 } }],
});

let mini: MiniForum;
let bindings: ApiBindings;
let author: Actor;
/** What was put on the queue, in order. */
let enqueued: string[] = [];

beforeAll(async () => {
  mini = await miniForum(
    {
      ...env,
      NOTICE_QUEUE: {
        sendBatch: async (messages: Iterable<{ body: { id: string } }>) => {
          enqueued.push(...[...messages].map(({ body }) => body.id));
        },
      },
    } as unknown as ApiBindings,
    origin,
  );
  bindings = mini.bindings;
  const admin = await actor();
  author = await actor();
  await settings({ hongbao_enabled: 1 });
  await judgeSettings({
    enabled: 1,
    daily_deploy_limit: 100,
    daily_open_limit_plus: 100,
  });
  await plus(author);
  await give(admin, author, "100.00");
  await check(author, GAME, TESTS);
  await switches(true);
});

/** 微通知 on or off, and the kinds turned off. */
const switches = (on: boolean, off: string[] = []) =>
  env.DB.prepare(
    "UPDATE mini_settings SET notices_on=?,kinds_off=? WHERE id='global'",
  )
    .bind(on ? 1 : 0, JSON.stringify(off))
    .run();

afterEach(async () => {
  vi.restoreAllMocks();
  await switches(true);
  enqueued = [];
});

/** One open that asks a newcomer for `notices`, as its setup() said. */
async function open(notices: number, extra: Partial<ActivityInput> = {}) {
  const saved = await createActivity(bindings, author.id, {
    requestId: crypto.randomUUID(),
    activity: {
      ...coded({}, { code: GAME, tests: TESTS }),
      title: "三国杀",
      ...extra,
    },
  });
  const opened = await openActivity(
    bindings,
    saved.id,
    author.id,
    saved.version,
  );
  await env.DB.prepare("UPDATE activity_code SET notices=? WHERE activity_id=?")
    .bind(notices, opened.id)
    .run();
  return opened.id;
}

/** Longer than a 微通知 has to last. */
const TEN_DAYS: Partial<ActivityInput> = {
  deadline: { mode: "duration", value: 10, unit: "days" },
};

/** Ended early by its author. */
async function end(id: string) {
  const { version } = (await findActivity(bindings, id)) ?? { version: 0 };
  await endActivity(bindings, id, author.id, version);
}

/** That many 微通知 for `label`, with so many days left. */
async function fill(
  userId: string,
  label: string,
  count: number,
  { days = 30 } = {},
) {
  const token = await encryptString(
    `token-${crypto.randomUUID()}`,
    bindings,
    `mini-permit:${userId}`,
  );
  await env.DB.prepare(
    `WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i+1 FROM n WHERE i<?3)
     INSERT INTO mini_permits (id,user_id,token_hash,token_ciphertext,delivery_url,template,reserved_for,state,created_at,expires_at,updated_at)
     SELECT 'mp_'||lower(hex(randomblob(16))),?1,lower(hex(randomblob(32))),?6,'https://linux.do/mini-app-api/notification-deliveries','message',?2,'ready',?4,?5,?4 FROM n`,
  )
    .bind(userId, label, count, Date.now(), Date.now() + days * DAY, token)
    .run();
}

/** How many of theirs are kept for each thing. */
const kept = async (userId: string) =>
  Object.fromEntries(
    (
      await env.DB.prepare(
        "SELECT reserved_for AS label, COUNT(*) AS n FROM mini_permits WHERE user_id=? AND state='ready' GROUP BY 1",
      )
        .bind(userId)
        .all<{ label: string; n: number }>()
    ).results.map(({ label, n }) => [label, n]),
  );

const admit = (
  id: string,
  person: Actor,
  input: string,
  more: { notices?: number; submissionId?: string } = {},
  humanVerified = false,
) =>
  admitCodeClaim(
    bindings,
    id,
    person.id,
    {
      submissionId: crypto.randomUUID(),
      participationMode: "code",
      input,
      ...more,
    },
    humanVerified,
    Date.now(),
  );

async function itemOf(admitted: ReturnType<typeof admit>) {
  const it = await admitted;
  if (!("item" in it)) throw new Error("NOT_QUEUED");
  return it.item as QueuedJudgment;
}

async function submit(
  id: string,
  person: Actor,
  body: Record<string, unknown> = {},
) {
  const response = await app.request(
    `${origin}/api/activities/${id}/claim`,
    {
      method: "POST",
      headers: {
        Origin: origin,
        Cookie: person.cookie,
        "X-CSRF-Token": person.csrf,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        submissionId: crypto.randomUUID(),
        participationMode: "code",
        input: "add",
        ...body,
      }),
    },
    bindings,
  );
  return {
    status: response.status,
    body: (await response.json()) as Record<string, unknown>,
  };
}

const ask = async <T>(path: string, person?: Actor) =>
  (await (
    await app.request(
      `${origin}/api${path}`,
      { headers: person ? { Cookie: person.cookie } : {} },
      bindings,
    )
  ).json()) as T;

/** People judged here before, each with nothing pending. */
async function joined(id: string, people: Actor[]) {
  await env.DB.batch(
    people.map(({ id: userId }) =>
      env.DB.prepare(
        "INSERT INTO code_judge_people (activity_id,user_id,judged,claimed,first_at,last_at) VALUES (?1,?2,1,0,?3,?3)",
      ).bind(id, userId, Date.now()),
    ),
  );
}

type Said = {
  to: Actor;
  message: string | null;
  notify?: boolean;
  last?: boolean;
};

/** The nth wake of a 红包, run `ago` ms ago, and what it said to whom. */
async function wake(id: string, n: number, said: Said[], ago = 0) {
  const ran = Date.now() - ago;
  await env.DB.batch([
    env.DB.prepare(
      "INSERT INTO judge_wakes (activity_id,n,due_at,created_at) VALUES (?,?,?,?)",
    ).bind(id, n, ran - 1, ran - 60_000),
    env.DB.prepare(
      `UPDATE judge_wakes SET ran_at=?1,title='到点',judged_before=(
         SELECT COALESCE(MAX(sequence)+1,0) FROM code_judgments WHERE activity_id=?2)
       WHERE activity_id=?2 AND n=?3`,
    ).bind(ran, id, n),
    ...said.map(({ to, message, notify = true, last = false }, position) =>
      env.DB.prepare(
        `INSERT INTO judge_wake_moves (activity_id,n,position,user_id,add_minor,before_minor,after_minor,message,notify,last,created_at)
         VALUES (?,?,?,?,0,0,0,?,?,?,?)`,
      ).bind(
        id,
        n,
        position,
        to.id,
        message,
        Number(notify),
        Number(last),
        ran,
      ),
    ),
  ]);
}

const notified = (id: string, n: number) =>
  env.DB.prepare(
    "SELECT notified_at FROM judge_wakes WHERE activity_id=? AND n=?",
  )
    .bind(id, n)
    .first<number | null>("notified_at");

type Row = {
  id: string;
  user_id: string;
  dedupe_key: string;
  status: string;
  reason: string | null;
  kind: string;
  mini: string;
  attempts: number;
};
/** The 红包's address, as its 微通知 has it. */
const addressOf = (id: string) => `${origin}/🧧/${encodeActivityEmoji(id)}`;
const rowsOf = async (id: string) =>
  (
    await env.DB.prepare(
      "SELECT id,user_id,dedupe_key,status,reason,kind,mini,attempts FROM notifications WHERE dedupe_key LIKE ? ORDER BY rowid",
    )
      .bind(`judge:${id}:%`)
      .all<Row>()
  ).results;

/** A run of the queue over one notice, the 社区 answering as `says`. */
async function run(
  noticeId: string,
  says = () => new Response(null, { status: 202 }),
  within: Partial<ApiBindings> = {},
) {
  const posts: { params: { title: string; text: string }; query: unknown }[] =
    [];
  await handleNoticeBatch(
    {
      queue: "notices",
      messages: [
        {
          id: noticeId,
          timestamp: new Date(),
          body: { type: "notice.send", id: noticeId },
          attempts: 1,
          ack: () => {},
          retry: () => {},
        },
      ],
      ackAll: () => {},
      retryAll: () => {},
    } as unknown as Parameters<typeof handleNoticeBatch>[0],
    { ...bindings, ...within },
    async () => {
      throw new Error("no mail for these");
    },
    undefined,
    (async (_url: string, init: RequestInit) => {
      posts.push(JSON.parse(String(init.body)));
      return says();
    }) as typeof fetch,
  );
  return posts;
}

/** That many as Stage gives them to practise with (keepPractice). */
async function practise(
  userId: string,
  label: string,
  count: number,
  days = 30,
) {
  await fill(userId, label, count, { days });
  await env.DB.prepare(
    "UPDATE mini_permits SET token_ciphertext='practice' WHERE user_id=? AND reserved_for=?",
  )
    .bind(userId, label)
    .run();
}

/** How SQLite reads for each statement `asked` that looks at notices. */
async function plansOf(asked: (within: ApiBindings) => Promise<unknown>) {
  const seen = new Set<string>();
  await asked({
    ...bindings,
    DB: new Proxy(env.DB, {
      get(db, name) {
        if (name === "prepare")
          return (sql: string) => {
            if (/\bnotifications [a-z]\b/.test(sql)) seen.add(sql);
            return db.prepare(sql);
          };
        const value = Reflect.get(db, name);
        return typeof value === "function" ? value.bind(db) : value;
      },
    }),
  });
  return Promise.all(
    [...seen].map(async (sql) => {
      const most = Math.max(
        sql.split("?").length - 1 - (sql.match(/\?\d/g)?.length ?? 0),
        ...[...sql.matchAll(/\?(\d+)/g)].map((found) => Number(found[1])),
      );
      const { results } = await env.DB.prepare(`EXPLAIN QUERY PLAN ${sql}`)
        .bind(...Array.from({ length: most }, () => null))
        .all<{ detail: string }>();
      return results.map(({ detail }) => detail).join("\n");
    }),
  );
}

/** The mini app's page that adds them, as it shows for `query`. */
async function addPage(person: Actor, query: string) {
  const url = new URL(`/api/mini/extras?place=notice&${query}`, origin);
  const token = await mini.token(url.pathname, {
    sub: person.externalId,
    version: "0.5.0",
    query_keys: [...url.searchParams.keys()],
  });
  const answer = await app.request(
    url.href,
    {
      headers: {
        Origin: "https://linux.do",
        Authorization: `Bearer ${token}`,
      },
    },
    bindings,
  );
  return ((await answer.json()) as MiniExtras).add;
}

/** One written with hooks: 参加 first, then whatever is sent, `tell` telling. */
const HOOKS = `export function onHongbaoOpen() { return { notices: 2 }; }
export function onUserJoin({ state }) { return state ? { refuse: "人满了" } : {}; }
export function onHongbaoTimer({ players }) {
  return { players: players.map(({ id }, index) => ({ id, message: "开打了", notify: index < 2, last: index === 1 })) };
}
export function onUserSubmit({ input, player, now }) {
  if (input === "full") return { state: "满" };
  if (input === "later") return { timer: now + 60000 };
  const [what, id] = input.split(" ");
  const said = { id: id ? Number(id) : player.id, message: what + "！", notify: what !== "last", last: what !== "tell" };
  return { players: [said] };
}
`;
async function openHooks() {
  await judgeSettings({ hooks_level: 3 });
  const tests = JSON.stringify({
    tests: [
      { name: "参加", hook: "onUserJoin", expect: { player: { pending: 0 } } },
    ],
  });
  const { body } = await check(author, HOOKS, tests);
  expect(
    [
      body.check.declarationProblems ?? [],
      body.check.testsProblem ?? body.check.loadProblem ?? [],
      body.check.tests.map((test) => test.problem ?? []),
    ].flat(2),
  ).toEqual([]);
  const saved = await createActivity(bindings, author.id, {
    requestId: crypto.randomUUID(),
    activity: {
      ...coded({}, { code: HOOKS, tests }),
      title: "三国杀",
      ...TEN_DAYS,
    },
  });
  await openActivity(bindings, saved.id, author.id, saved.version);
  return saved.id;
}
const joining = { join: true, input: undefined };

describe("a 红包 written with hooks (docs/judge-hooks-design.md §7)", () => {
  it("asks for them as they join, and never for a time to come", async () => {
    const id = await openHooks();
    const person = await actor();
    expect(await submit(id, person, joining)).toMatchObject({
      status: 409,
      body: { error: { code: "JUDGE_NOTICES" }, judgeNotices: { need: 2 } },
    });
    await fill(person.id, "any", 3);
    // Turned away for not having joined: nothing is set aside for that.
    expect(await submit(id, person, { notices: 2 })).toMatchObject({
      body: { error: { code: "NOT_JOINED" } },
    });
    expect(await kept(person.id)).toEqual({ any: 3 });
    expect((await submit(id, person, { ...joining, notices: 2 })).status).toBe(
      200,
    );
    expect(await kept(person.id)).toEqual({ any: 1, [`judge:${id}`]: 2 });
    // No timer waits, and a run may tell them something all the same.
    expect(await nextTold(bindings, id, person.id)).toMatchObject({
      until: expect.any(Number),
    });
    await sweepPermits(bindings, sweepAt());
    expect(await kept(person.id)).toEqual({ any: 1, [`judge:${id}`]: 2 });
    await end(id);
    await sweepPermits(bindings, sweepAt());
    expect(await kept(person.id)).toEqual({ any: 3 });
  });

  it("gives them back to someone onUserJoin turns away", async () => {
    const id = await openHooks();
    const [one, late] = [await actor(), await actor()];
    await fill(one.id, "any", 2);
    await fill(late.id, "any", 2);
    await submit(id, one, { ...joining, notices: 2 });
    await advanceAttemptCooldown(env.DB, one.id);
    await submit(id, one, { input: "full" });
    expect(await submit(id, late, { ...joining, notices: 2 })).toMatchObject({
      status: 409,
      body: { error: { code: "JOIN_REFUSED", message: "人满了" } },
    });
    expect(await kept(late.id)).toEqual({ any: 2 });
    expect(await kept(one.id)).toEqual({ [`judge:${id}`]: 2 });
  });

  it("tells whom a submission says to, the newest alone, and no one after `last`", async () => {
    const id = await openHooks();
    const [one, two] = [await actor(), await actor()];
    for (const person of [one, two]) {
      await fill(person.id, "any", 2);
      await submit(id, person, { ...joining, notices: 2 });
    }
    const due = () =>
      env.DB.prepare(
        "SELECT submission_row_id AS id FROM judge_notices_due WHERE activity_id=? ORDER BY created_at, rowid",
      )
        .bind(id)
        .all<{ id: string }>();
    const says = async (input: string) => {
      await advanceAttemptCooldown(env.DB, one.id);
      const { body } = await submit(id, one, { input });
      expect(body.error).toBeUndefined();
    };
    await says(`tell ${two.externalId}`);
    await vi.waitFor(async () => expect(await rowsOf(id)).toHaveLength(1));
    const [first] = await rowsOf(id);
    expect(first).toMatchObject({ user_id: two.id, status: "queued" });
    expect((await due()).results).toEqual([]);
    // One after it has something newer: that takes its place.
    await says(`over ${two.externalId}`);
    await vi.waitFor(async () => expect(await rowsOf(id)).toHaveLength(2));
    expect((await rowsOf(id)).map(({ status }) => status)).toEqual([
      "skipped",
      "queued",
    ]);
    expect(await nextTold(bindings, id, two.id)).toBeNull();
    expect(await nextTold(bindings, id, one.id)).not.toBeNull();
    const [, last] = await rowsOf(id);
    const [post] = await run(String(last?.id));
    expect(post?.params.text).toContain("over！");
    // Told so, what is left of theirs is let go of, and no one else's.
    await sweepPermits(bindings, sweepAt());
    expect(await kept(two.id)).toEqual({ any: 1 });
    expect(await kept(one.id)).toEqual({ [`judge:${id}`]: 2 });
  });

  it("tells whom a run says to, over what a submission had for them", async () => {
    const id = await openHooks();
    const people = [await actor(), await actor(), await actor()];
    for (const person of people) {
      await fill(person.id, "any", 2);
      await submit(id, person, { ...joining, notices: 2 });
    }
    const [one, two, three] = people as [Actor, Actor, Actor];
    await advanceAttemptCooldown(env.DB, one.id);
    await submit(id, one, { input: `tell ${two.externalId}` });
    await vi.waitFor(async () => expect(await rowsOf(id)).toHaveLength(1));
    await advanceAttemptCooldown(env.DB, one.id);
    await submit(id, one, { input: "later" });
    // Its time, come already.
    const past = Math.floor(Date.now() / 60_000) * 60_000;
    await env.DB.prepare(
      "UPDATE judge_timers SET due_at = ? WHERE activity_id = ?",
    )
      .bind(past, id)
      .run();
    expect(await runWake(bindings, id)).toEqual({
      kind: "ran",
      n: 1,
      ended: false,
    });
    expect(
      (await rowsOf(id)).map(({ user_id, status }) => [user_id, status]).sort(),
    ).toEqual(
      [
        [one.id, "queued"],
        [two.id, "queued"],
        [two.id, "skipped"],
      ].sort(),
    );
    expect(
      await env.DB.prepare(
        "SELECT notified_at IS NOT NULL AS told FROM judge_wakes WHERE activity_id = ?",
      )
        .bind(id)
        .first("told"),
    ).toBe(1);
    // The last word to one of them; the rest may still hear something.
    expect(await nextTold(bindings, id, two.id)).toBeNull();
    for (const person of [one, three])
      expect(await nextTold(bindings, id, person.id)).not.toBeNull();
    // What they were told is theirs to read again.
    const mine = await ask<{ items: { wake?: true; message?: string }[] }>(
      `/activities/${id}/judgments`,
      three,
    );
    expect(mine.items[0]).toMatchObject({ wake: true, message: "开打了" });
  });

  it("is made good by the cron when nobody saw to a submission's", async () => {
    const id = await openHooks();
    const one = await actor();
    await fill(one.id, "any", 2);
    await submit(id, one, { ...joining, notices: 2 });
    await advanceAttemptCooldown(env.DB, one.id);
    await switches(false);
    await submit(id, one, { input: "tell" });
    await switches(true);
    await env.DB.prepare(
      `INSERT OR REPLACE INTO judge_notices_due (submission_row_id,activity_id,created_at)
       SELECT submission_row_id, activity_id, ? FROM code_judgments WHERE activity_id=? AND hook='onUserSubmit'`,
    )
      .bind(Date.now() - 90_000, id)
      .run();
    await runMaintenance(bindings, Date.now());
    expect(await rowsOf(id)).toMatchObject([
      { user_id: one.id, status: "queued" },
    ]);
    expect(
      await env.DB.prepare(
        "SELECT COUNT(*) AS n FROM judge_notices_due WHERE activity_id=?",
      )
        .bind(id)
        .first("n"),
    ).toBe(0);
  });
});

describe("what a 红包 asks a newcomer to set aside", () => {
  it("turns down a submission that agrees to none or has too few, says how many beside the error, and writes nothing", async () => {
    const id = await open(4, TEN_DAYS);
    const person = await actor();
    await fill(person.id, "any", 2);
    await fill(person.id, "any", 3, { days: 6 });
    // Fewer than 7 days left: no good for it.
    expect(await submit(id, person, { notices: 4 })).toEqual({
      status: 409,
      body: {
        error: {
          code: "JUDGE_NOTICES",
          message: "这个红包要先预留 4 条微通知，你还差 2 条。",
        },
        judgeNotices: { need: 4, usable: 2, missing: 2 },
      },
    });
    await fill(person.id, "any", 2);
    // Enough now, but nobody asked them.
    expect(await submit(id, person)).toMatchObject({
      status: 409,
      body: {
        error: {
          code: "JUDGE_NOTICES",
          message: "这个红包要先预留 4 条微通知，同意后才能提交。",
        },
        judgeNotices: { need: 4, usable: 4, missing: 0 },
      },
    });
    // Asked for as many as it asked before 4: asked again.
    expect(await submit(id, person, { notices: 2 })).toMatchObject({
      status: 409,
    });
    expect(await kept(person.id)).toEqual({ any: 7 });
    expect(
      await env.DB.prepare(
        "SELECT 1 FROM redemption_submissions WHERE activity_id=? AND user_id=?",
      )
        .bind(id, person.id)
        .first(),
    ).toBeNull();
  });

  it("takes those that last to its end when that is sooner than 7 days", async () => {
    const id = await open(2, {
      deadline: { mode: "duration", value: 3, unit: "days" },
    });
    const person = await actor();
    await fill(person.id, "any", 1, { days: 2 });
    await fill(person.id, "any", 1, { days: 4 });
    expect(await submit(id, person, { notices: 2 })).toMatchObject({
      status: 409,
      body: { judgeNotices: { need: 2, usable: 1, missing: 1 } },
    });
    expect(
      JSON.stringify(await addPage(person, `for=judge&id=${id}`)),
    ).toContain("你可用的 2 条里有 1 条等不到红包结束就会过期，这次用不上。");
    await fill(person.id, "any", 1, { days: 4 });
    expect((await submit(id, person, { notices: 2 })).status).toBe(200);
    expect(await kept(person.id)).toEqual({ any: 1, [`judge:${id}`]: 2 });
  });

  it("sets them aside, all of them, with the submission that agrees, and asks no more once they are judged", async () => {
    const id = await open(3);
    const person = await actor();
    await fill(person.id, "any", 5);
    const first = await submit(id, person, { notices: 3 });
    expect(first.status).toBe(200);
    expect(await kept(person.id)).toEqual({ any: 2, [`judge:${id}`]: 3 });
    // As they are used one by one, nobody is asked for more.
    await env.DB.prepare(
      "UPDATE mini_permits SET state='used' WHERE user_id=? AND reserved_for=?",
    )
      .bind(person.id, `judge:${id}`)
      .run();
    await advanceAttemptCooldown(env.DB, person.id);
    expect((await submit(id, person)).status).toBe(200);
    expect(await kept(person.id)).toEqual({ any: 2 });
  });

  it("takes those set aside before as they are: one more after calling some off, none asked again when all are there", async () => {
    const id = await open(2);
    const label = `judge:${id}`;
    const person = await actor();
    await fill(person.id, label, 1, { days: 3 });
    await expect(admit(id, person, "add", { notices: 2 })).rejects.toThrow(
      "你还差 1 条",
    );
    await fill(person.id, "any", 1);
    await itemOf(admit(id, person, "add", { notices: 2 }));
    expect(await kept(person.id)).toEqual({ [label]: 2 });
    // An older page sends no `notices`: there is nothing left to agree to.
    await itemOf(admit(id, person, "add"));
    expect(await kept(person.id)).toEqual({ [label]: 2 });
  });

  it("asks its author too, when they take part", async () => {
    const id = await open(1);
    await expect(admit(id, author, "add")).rejects.toMatchObject({
      code: "JUDGE_NOTICES",
      judgeNotices: { need: 1, usable: 0, missing: 1 },
    });
  });

  it("asks before the human check, whose answer would lapse meanwhile, and sets them aside only after it", async () => {
    const id = await open(1, {
      humanCheck: true,
      humanCheckMethod: "turnstile",
    });
    const person = await actor();
    await expect(admit(id, person, "add")).rejects.toMatchObject({
      code: "JUDGE_NOTICES",
    });
    await fill(person.id, "any", 1);
    await expect(
      admit(id, person, "add", { notices: 1 }),
    ).rejects.toMatchObject({
      code: "HUMAN_CHECK_REQUIRED",
    });
    expect(await kept(person.id)).toEqual({ any: 1 });
    await itemOf(admit(id, person, "add", { notices: 1 }, true));
    expect(await kept(person.id)).toEqual({ [`judge:${id}`]: 1 });
  });

  it("asks nobody with 微通知 or this kind off, or of a 红包 that wants none", async () => {
    const id = await open(2);
    const other = await open(0);
    const person = await actor();
    await itemOf(admit(other, person, "add"));
    for (const [on, off] of [
      [false, []],
      [true, ["judge"]],
    ] as const) {
      await switches(on, [...off]);
      await itemOf(admit(id, person, "add"));
      expect(await ask(`/activities/${id}/judge-notices`, person)).toEqual({
        judgeNotices: null,
      });
      const shown = await ask<{ activity: PublicActivity }>(
        `/activities/${id}`,
        person,
      );
      expect(shown.activity.judge).toBeDefined();
      expect(shown.activity.judge?.notices).toBeUndefined();
    }
  });

  it("keeps them set aside when the submission then fails to be judged, and does not ask again for them", async () => {
    const id = await open(2);
    const person = await actor();
    await fill(person.id, "any", 2);
    const submissionId = crypto.randomUUID();
    const item = await itemOf(
      admit(id, person, "boom", { notices: 2, submissionId }),
    );
    // What they agreed to is no part of what the code sees or is kept.
    expect(item.input).toEqual({
      submissionId,
      participationMode: "code",
      input: "boom",
    });
    const [outcome] = await judgeBatch(bindings, id, [item]);
    expect(outcome).toMatchObject({ error: { code: "JUDGE_FAILED" } });
    expect(await kept(person.id)).toEqual({ [`judge:${id}`]: 2 });
    await advanceAttemptCooldown(env.DB, person.id);
    const next = await itemOf(admit(id, person, "add"));
    expect(await judgeBatch(bindings, id, [next])).toMatchObject([
      { result: { result: "judged" } },
    ]);
  });

  it("answers the same submission again whether or not it says how many", async () => {
    const id = await open(1);
    const person = await actor();
    await fill(person.id, "any", 1);
    const submissionId = crypto.randomUUID();
    const first = await submit(id, person, { notices: 1, submissionId });
    expect(first.status).toBe(200);
    expect(await submit(id, person, { submissionId })).toEqual({
      status: 200,
      body: { ...first.body, attemptCooldown: expect.any(Object) },
    });
  });

  it("says how many to everyone while it is open, and where one stands to them alone", async () => {
    const id = await open(3, TEN_DAYS);
    const person = await actor();
    await fill(person.id, "any", 1);
    await fill(person.id, "any", 2, { days: 2 });
    const shown = await ask<{ activity: PublicActivity }>(`/activities/${id}`);
    expect(shown.activity.judge?.notices).toBe(3);
    const at = `/activities/${id}/judge-notices`;
    expect(await ask<JudgeNoticesView>(at, person)).toEqual({
      judgeNotices: { need: 3, usable: 1, missing: 2, free: 3, fit: 1 },
    });
    expect(await ask(at)).toEqual({ judgeNotices: null });
    await joined(id, [person]);
    expect(await ask(at, person)).toEqual({ judgeNotices: null });
    await end(id);
    const over = await ask<{ activity: PublicActivity }>(`/activities/${id}`);
    expect(over.activity.judge?.notices).toBeUndefined();
    expect(await ask(at, await actor())).toEqual({ judgeNotices: null });
  });

  it("explains on the mini app's page what they are for, how many are missing, and which lapse too soon", async () => {
    const id = await open(3, TEN_DAYS);
    const person = await actor();
    await fill(person.id, "any", 1);
    await fill(person.id, "any", 2, { days: 2 });
    // `n` in the address is only what the page that opened it reckoned.
    const add = await addPage(person, `for=judge&id=${id}&n=9`);
    expect(add).toMatchObject({
      missing: 2,
      ask: {
        for: { kind: "judge", id },
        reason: "这个红包有新消息时通知你",
      },
    });
    const words = JSON.stringify(add);
    expect(words).toContain(
      "“三国杀”有新消息时，社区会私信你，每次用 1 条。参加前要先预留 3 条。",
    );
    expect(words).toContain(
      "你可用的 3 条里有 2 条不到 7 天就会过期，这次用不上。",
    );
    await fill(person.id, "any", 2);
    expect(
      JSON.stringify(await addPage(person, `for=judge&id=${id}&n=9`)),
    ).toContain("够了，回红包站就能提交。");
    await joined(id, [person]);
    // Judged, and no time of its to come.
    expect(
      JSON.stringify(await addPage(person, `for=judge&id=${id}`)),
    ).toContain("“三国杀”不会再通知你了，不用再预留。");
    await switches(true, ["judge"]);
    expect(
      JSON.stringify(await addPage(person, `for=judge&id=${id}`)),
    ).toContain("新消息的通知暂时关闭，不用预留。");
  });
});

describe("what a 判定器 tells people at its times", () => {
  it("writes one for each it notifies who has a 微通知 set aside for this 红包, in the author's name, once", async () => {
    const id = await open(1);
    const label = `judge:${id}`;
    const [told, quiet, bare, elsewhere] = [
      await actor(),
      await actor(),
      await actor(),
      await actor(),
    ];
    await joined(id, [told, quiet, bare, elsewhere]);
    await fill(told.id, label, 1);
    await fill(quiet.id, label, 1);
    // 可用 is not asked for here, nor what is kept for something else.
    await fill(bare.id, "any", 2);
    await fill(elsewhere.id, `judge:${crypto.randomUUID()}`, 1);
    await wake(id, 1, [
      { to: told, message: "天黑了（第 2 夜）" },
      { to: quiet, message: "你出局了", notify: false },
      { to: bare, message: "天黑了" },
      { to: elsewhere, message: "天黑了" },
    ]);
    await sendWakeNotices(bindings, id, 1);
    const rows = await rowsOf(id);
    expect(rows).toMatchObject([
      {
        user_id: told.id,
        dedupe_key: `judge:${id}:${told.id}:1`,
        status: "queued",
        kind: "judge_wake",
      },
    ]);
    expect(JSON.parse(rows[0]?.mini ?? "")).toEqual({
      kind: "judge",
      reservedFor: label,
      held: true,
      only: true,
      title: "你参加的《三国杀》有新消息",
      text: `@code_${author.id.slice(0, 8)} 的红包：天黑了（第 2 夜）\n\n${addressOf(id)}`,
      query: { hb: id },
    });
    expect(enqueued).toEqual([rows[0]?.id]);
    const at = await notified(id, 1);
    expect(at).toEqual(expect.any(Number));
    // Again: nothing more.
    await sendWakeNotices(bindings, id, 1);
    expect(await rowsOf(id)).toEqual(rows);
    expect(enqueued).toHaveLength(1);
    expect(await notified(id, 1)).toBe(at);
  });

  it("cuts what is too long but not the address, and makes half-width brackets full-width as it goes out", async () => {
    const id = await open(1);
    const person = await actor();
    await joined(id, [person]);
    await fill(person.id, `judge:${id}`, 1);
    await wake(id, 1, [{ to: person, message: `(a)[b]${"长".repeat(194)}` }]);
    await sendWakeNotices(bindings, id, 1);
    const [row] = await rowsOf(id);
    const text = JSON.parse(row?.mini ?? "").text as string;
    const [said = "", address, ...more] = text.split("\n\n");
    // 200 of it, then “…”; the address below it whole.
    expect([...said]).toHaveLength(201);
    expect(said.endsWith("长…")).toBe(true);
    expect([address, more]).toEqual([addressOf(id), []]);
    const [post] = await run(row?.id ?? "");
    expect(post?.query).toEqual({ hb: id });
    expect(post?.params.text).toContain("的红包：（a）［b］长");
    // Lines of their own: what it said, the address as it was, what is left.
    expect(post?.params.text.split("\n\n").slice(1)).toEqual([
      addressOf(id),
      expect.stringMatching(/^已使用 1 条微通知，/),
    ]);
    expect(post?.params.text).not.toMatch(/[()[\]]/);
  });

  it("goes by one kept for it alone, never a 可用 one; one that lapses sooner changes places with it", async () => {
    const id = await open(1);
    const label = `judge:${id}`;
    const person = await actor();
    await joined(id, [person]);
    await fill(person.id, label, 1);
    await fill(person.id, "any", 1, { days: 10 });
    await wake(id, 1, [{ to: person, message: "天黑了" }]);
    await sendWakeNotices(bindings, id, 1);
    const [first] = await rowsOf(id);
    expect(await run(first?.id ?? "")).toHaveLength(1);
    expect(
      (
        await env.DB.prepare(
          "SELECT state,expires_at-created_at AS lasts FROM mini_permits WHERE user_id=? ORDER BY expires_at",
        )
          .bind(person.id)
          .all()
      ).results,
    ).toMatchObject([{ state: "used" }, { state: "ready" }]);
    expect(await kept(person.id)).toEqual({ any: 1 });
    // Called off between the writing and the sending: the 可用 one stays.
    await fill(person.id, label, 1);
    await wake(id, 2, [{ to: person, message: "天亮了" }]);
    await sendWakeNotices(bindings, id, 2);
    await env.DB.prepare(
      "UPDATE mini_permits SET reserved_for='any' WHERE user_id=? AND reserved_for=?",
    )
      .bind(person.id, label)
      .run();
    const second = (await rowsOf(id))[1];
    expect(await run(second?.id ?? "")).toEqual([]);
    expect((await rowsOf(id))[1]).toMatchObject({ status: "failed" });
    expect(await kept(person.id)).toEqual({ any: 2 });
  });

  it("is not told by a 可用 one when the 社区 will not take the one kept for it", async () => {
    const id = await open(1);
    const label = `judge:${id}`;
    const person = await actor();
    await joined(id, [person]);
    await fill(person.id, label, 1);
    await fill(person.id, "any", 2);
    await wake(id, 1, [{ to: person, message: "天黑了" }]);
    await sendWakeNotices(bindings, id, 1);
    const [row] = await rowsOf(id);
    const code = "NOTIFICATION_TOKEN_INVALID";
    expect(
      await run(row?.id ?? "", () =>
        Response.json({ code, message: code }, { status: 410 }),
      ),
    ).toHaveLength(1);
    expect(await rowsOf(id)).toMatchObject([{ status: "failed" }]);
    expect(await kept(person.id)).toEqual({ any: 2 });
  });

  it("takes the place of what an earlier time had for them and nobody was asked to send", async () => {
    const id = await open(2);
    const label = `judge:${id}`;
    const [waiting, asked, other] = [
      await actor(),
      await actor(),
      await actor(),
    ];
    await joined(id, [waiting, asked, other]);
    for (const { id: userId } of [waiting, asked, other])
      await fill(userId, label, 2);
    await wake(id, 1, [
      { to: waiting, message: "天黑了" },
      { to: asked, message: "天黑了" },
      { to: other, message: "天黑了" },
    ]);
    await sendWakeNotices(bindings, id, 1);
    // One is out to the 社区 now: a permit is held for it.
    const out = (await rowsOf(id)).find(({ user_id }) => user_id === asked.id);
    await env.DB.prepare(
      `UPDATE mini_permits SET state='sending',notice_id=? WHERE id=(
         SELECT id FROM mini_permits WHERE user_id=? LIMIT 1)`,
    )
      .bind(out?.id, asked.id)
      .run();
    await wake(id, 2, [
      { to: waiting, message: "天亮了" },
      { to: asked, message: "天亮了" },
    ]);
    await sendWakeNotices(bindings, id, 2);
    const states = Object.fromEntries(
      (await rowsOf(id)).map(({ dedupe_key, status, reason }) => [
        dedupe_key.slice(label.length + 1),
        reason ?? status,
      ]),
    );
    expect(states).toEqual({
      [`${waiting.id}:1`]: "replaced",
      [`${asked.id}:1`]: "queued",
      // Nothing newer for them.
      [`${other.id}:1`]: "queued",
      [`${waiting.id}:2`]: "queued",
      [`${asked.id}:2`]: "queued",
    });
    // The one replaced asks nobody when its turn comes.
    const [old] = await rowsOf(id);
    if (old?.user_id === waiting.id) expect(await run(old.id)).toEqual([]);
  });

  it("writes none while 微通知 or this kind is off, and is done with all the same", async () => {
    const id = await open(1);
    const person = await actor();
    await joined(id, [person]);
    await fill(person.id, `judge:${id}`, 2);
    await switches(true, ["judge"]);
    await wake(id, 1, [{ to: person, message: "天黑了" }]);
    await sendWakeNotices(bindings, id, 1);
    expect(await notified(id, 1)).toEqual(expect.any(Number));
    await switches(false);
    await wake(id, 2, [{ to: person, message: "天亮了" }]);
    await sendWakeNotices(bindings, id, 2);
    expect(await notified(id, 2)).toEqual(expect.any(Number));
    await switches(true);
    await sendWakeNotices(bindings, id, 1);
    await sendMissedWakeNotices(bindings, Date.now() + DAY);
    expect(await rowsOf(id)).toEqual([]);
  });

  it("tells hundreds at once, put on the queue in the order they were written, by no fixed order", async () => {
    const id = await open(1);
    const some = NOTIFY_CHUNK * 2 + 5;
    const ids = Array.from({ length: some }, () => crypto.randomUUID());
    const now = Date.now();
    for (const statement of [
      `INSERT INTO users (id,provider,external_id,username,display_name,active,created_at,updated_at)
       SELECT value,'linux_do','many_'||key,'many_'||key,'M',1,?2,?2 FROM json_each(?1)`,
      `INSERT INTO code_judge_people (activity_id,user_id,judged,claimed,first_at,last_at) SELECT '${id}',value,1,0,?2,?2 FROM json_each(?1)`,
      `INSERT INTO mini_permits (id,user_id,token_hash,token_ciphertext,delivery_url,template,reserved_for,state,created_at,expires_at,updated_at)
       SELECT 'mp_'||lower(hex(randomblob(16))),value,lower(hex(randomblob(32))),'none','https://linux.do/x','message','judge:${id}','ready',?2,?2+2592000000,?2 FROM json_each(?1)`,
    ])
      await env.DB.prepare(statement).bind(JSON.stringify(ids), now).run();
    await wake(id, 1, []);
    await env.DB.prepare(
      `INSERT INTO judge_wake_moves (activity_id,n,position,user_id,add_minor,before_minor,after_minor,message,notify,created_at)
       SELECT ?1,1,key,value,0,0,0,'天黑了',1,(SELECT ran_at FROM judge_wakes WHERE activity_id=?1) FROM json_each(?2)`,
    )
      .bind(id, JSON.stringify(ids))
      .run();
    await sendWakeNotices(bindings, id, 1);
    const rows = await rowsOf(id);
    expect(rows).toHaveLength(some);
    expect(rows.map((row) => row.id)).toEqual(enqueued);
    const order = rows.map((row) => row.user_id);
    expect([...order].sort()).toEqual([...ids].sort());
    expect(order).not.toEqual(ids);
  });

  it("is made good by the cron when the run after a wake was cut short, each still told once", async () => {
    const id = await open(1);
    const [one, two] = [await actor(), await actor()];
    await joined(id, [one, two]);
    await fill(one.id, `judge:${id}`, 2);
    await fill(two.id, `judge:${id}`, 2);
    await wake(
      id,
      1,
      [
        { to: one, message: "天黑了" },
        { to: two, message: "天黑了" },
      ],
      90_000,
    );
    // Its rows were being written as it stopped: one is there, never queued.
    const broken = {
      ...bindings,
      NOTICE_QUEUE: {
        sendBatch: async () => {
          throw new Error("queue down");
        },
      },
    } as unknown as ApiBindings;
    const failed = vi.spyOn(console, "error").mockImplementation(() => {});
    await sendWakeNotices(broken, id, 1);
    expect(failed).toHaveBeenCalledWith(
      "notice.wake_failed",
      expect.objectContaining({ activityId: id, n: 1 }),
    );
    expect(await notified(id, 1)).toBeNull();
    expect(await rowsOf(id)).toHaveLength(2);
    // One that ran just now is left to whoever ran it.
    await wake(id, 2, [{ to: two, message: "天亮了" }]);
    await runMaintenance(bindings, Date.now());
    expect(await notified(id, 1)).toEqual(expect.any(Number));
    expect(await notified(id, 2)).toBeNull();
    const rows = await rowsOf(id);
    expect(rows).toHaveLength(2);
    // Two is told by the later one alone, once it is seen to.
    await sendWakeNotices(bindings, id, 2);
    expect(
      (await rowsOf(id)).filter(({ status }) => status === "queued"),
    ).toMatchObject([
      { dedupe_key: `judge:${id}:${one.id}:1` },
      { dedupe_key: `judge:${id}:${two.id}:2` },
    ]);
    for (const row of rows) expect(enqueued).toContain(row.id);
  });

  it("does not tell of an earlier time what a later one has word on", async () => {
    const id = await open(1);
    const [one, two] = [await actor(), await actor()];
    await joined(id, [one, two]);
    await fill(one.id, `judge:${id}`, 2);
    await fill(two.id, `judge:${id}`, 2);
    await wake(
      id,
      1,
      [
        { to: one, message: "天黑了" },
        { to: two, message: "天黑了" },
      ],
      5_000,
    );
    await wake(id, 2, [{ to: two, message: "天亮了" }]);
    await sendWakeNotices(bindings, id, 2);
    await sendWakeNotices(bindings, id, 1);
    expect((await rowsOf(id)).map(({ dedupe_key }) => dedupe_key)).toEqual([
      `judge:${id}:${two.id}:2`,
      `judge:${id}:${one.id}:1`,
    ]);
  });
});

describe("微通知 to practise with, on Stage", () => {
  const stage = { APP_ENV: "staging", MINI_APP_CHANNEL: "sandbox" };
  const states = async (userId: string) =>
    (
      await env.DB.prepare(
        "SELECT state,COUNT(*) AS n FROM mini_permits WHERE user_id=? GROUP BY 1 ORDER BY 1",
      )
        .bind(userId)
        .all<{ state: string; n: number }>()
    ).results.map(({ state, n }) => [state, n]);
  /** One told at a time of a 红包 of its own. */
  async function toldOne(count: number) {
    const id = await open(1);
    const person = await actor();
    await joined(id, [person]);
    await practise(person.id, `judge:${id}`, count);
    await wake(id, 1, [{ to: person, message: "天黑了" }]);
    await sendWakeNotices(bindings, id, 1);
    const [row] = await rowsOf(id);
    return { id, person, noticeId: row?.id ?? "" };
  }

  it("are used one a notice, which ends as sent with nothing posted, whether or not Stage may write to them", async () => {
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    const { id, person, noticeId } = await toldOne(4);
    // Nobody is on Stage's list here, and a real one is not touched.
    await fill(person.id, "any", 1, { days: 3 });
    expect(await run(noticeId, undefined, stage)).toEqual([]);
    expect(await rowsOf(id)).toMatchObject([
      { status: "sent", reason: null, attempts: 1 },
    ]);
    expect(await states(person.id)).toEqual([
      ["ready", 4],
      ["used", 1],
    ]);
    expect(await kept(person.id)).toEqual({ any: 1, [`judge:${id}`]: 3 });
    const said = log.mock.calls.filter(([what]) => what === "notice.practice");
    expect(said).toEqual([
      [
        "notice.practice",
        { permit: expect.any(String), title: "你参加的《三国杀》有新消息" },
      ],
    ]);
    // Its second time takes the second.
    await wake(id, 2, [{ to: person, message: "天亮了" }]);
    await sendWakeNotices(bindings, id, 2);
    const second = (await rowsOf(id))[1];
    await run(second?.id ?? "", undefined, {
      ...stage,
      NOTICE_ALLOWED_LINUX_DO_IDS: person.externalId,
    });
    expect((await rowsOf(id))[1]).toMatchObject({ status: "sent" });
    expect(await states(person.id)).toEqual([
      ["ready", 3],
      ["used", 2],
    ]);
  });

  it("leave whoever Stage may not write to untold with none of them", async () => {
    const id = await open(1);
    const person = await actor();
    await joined(id, [person]);
    await fill(person.id, `judge:${id}`, 1);
    await wake(id, 1, [{ to: person, message: "天黑了" }]);
    await sendWakeNotices(bindings, id, 1);
    const [row] = await rowsOf(id);
    expect(await run(row?.id ?? "", undefined, stage)).toEqual([]);
    expect(await rowsOf(id)).toMatchObject([{ status: "failed" }]);
    expect(await kept(person.id)).toEqual({ [`judge:${id}`]: 1 });
  });

  it("tell nobody anything on the published site, where one is a token that cannot be read", async () => {
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    const published = { APP_ENV: "production", MINI_APP_CHANNEL: "production" };
    // Either of the two says so.
    for (const within of [
      published,
      { ...published, MINI_APP_CHANNEL: "sandbox" },
      { ...published, APP_ENV: "local" },
    ]) {
      const { id, person, noticeId } = await toldOne(1);
      expect(await run(noticeId, undefined, within)).toEqual([]);
      expect(await rowsOf(id)).toMatchObject([{ status: "failed" }]);
      expect(await states(person.id)).toEqual([["dead", 1]]);
    }
    expect(log).not.toHaveBeenCalledWith("notice.practice", expect.anything());
  });
});

/** A time the sweep acts at: every 15 minutes. */
const sweepAt = () => Math.ceil((Date.now() + 120_000) / 900_000) * 900_000;

describe("微通知 kept for a 判定器", () => {
  it("are looked at by each one's own keys, however many notices the site has queued", async () => {
    const id = await open(1);
    const person = await actor();
    await joined(id, [person]);
    await fill(person.id, `judge:${id}`, 1);
    await wake(id, 1, [{ to: person, message: "天黑了" }]);
    const plans = await plansOf(async (within) => {
      await sendWakeNotices(within, id, 1);
      await sweepPermits(within, sweepAt());
    });
    const ranges = plans.filter((plan) => plan.includes("dedupe_key>?"));
    // What an earlier time had for them, and the sweep's.
    expect(ranges).toHaveLength(2);
    for (const plan of plans)
      expect(plan).not.toContain("notifications_status_updated_idx");
  });

  it("are 可用 again once the 红包 is over or they are done there, not while one of theirs is still to go", async () => {
    const id = await open(1);
    const label = `judge:${id}`;
    const [playing, left, waiting] = [
      await actor(),
      await actor(),
      await actor(),
    ];
    await joined(id, [playing, waiting]);
    for (const person of [playing, left, waiting])
      await fill(person.id, label, 2);
    await judgeBatch(bindings, id, [await itemOf(admit(id, left, "leave"))]);
    await wake(id, 1, [{ to: waiting, message: "天黑了" }]);
    // The last of it still to be written: nobody's go back.
    await end(id);
    await sweepPermits(bindings, sweepAt());
    for (const person of [playing, left, waiting])
      expect(await kept(person.id)).toEqual({ [label]: 2 });
    await sendWakeNotices(bindings, id, 1);
    await sweepPermits(bindings, sweepAt());
    expect(await kept(playing.id)).toEqual({ any: 2 });
    expect(await kept(left.id)).toEqual({ any: 2 });
    expect(await kept(waiting.id)).toEqual({ [label]: 2 });
    const [row] = await rowsOf(id);
    expect(await run(row?.id ?? "")).toHaveLength(1);
    await sweepPermits(bindings, sweepAt());
    expect(await kept(waiting.id)).toEqual({ any: 1 });
  });

  it("are 可用 again for whoever settled while it goes on, and stay for the rest", async () => {
    const id = await open(1);
    const label = `judge:${id}`;
    const [playing, left] = [await actor(), await actor()];
    for (const person of [playing, left]) await fill(person.id, label, 1);
    await judgeBatch(bindings, id, [
      await itemOf(admit(id, left, "leave")),
      await itemOf(admit(id, playing, "add")),
    ]);
    await sweepPermits(bindings, sweepAt());
    expect(await kept(left.id)).toEqual({ any: 1 });
    expect(await kept(playing.id)).toEqual({ [label]: 1 });
  });

  it("are given back by 取消预留 like any other, listed with the 红包 they are for", async () => {
    const id = await open(1);
    const person = await actor();
    await fill(person.id, `judge:${id}`, 2);
    const listed = await ask<{ mini: { reserved: unknown[] } }>(
      "/me/notifications",
      person,
    );
    expect(JSON.stringify(listed)).toContain("三国杀");
    const response = await app.request(
      `${origin}/api/me/notifications/release`,
      {
        method: "POST",
        headers: {
          Origin: origin,
          Cookie: person.cookie,
          "X-CSRF-Token": person.csrf,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ for: { kind: "judge", id } }),
      },
      bindings,
    );
    expect(response.status).toBe(200);
    expect(await kept(person.id)).toEqual({ any: 2 });
  });
});

describe("someone judged here with none left set aside", () => {
  const put = async (id: string, person: Actor, body: unknown) => {
    const response = await app.request(
      `${origin}/api/activities/${id}/judge-notices`,
      {
        method: "PUT",
        headers: {
          Origin: origin,
          Cookie: person.cookie,
          "X-CSRF-Token": person.csrf,
          "Content-Type": "application/json",
        },
        body: JSON.stringify(body),
      },
      bindings,
    );
    return {
      status: response.status,
      body: (await response.json()) as JudgeNoticesView,
    };
  };
  const view = (id: string, person?: Actor) =>
    ask<JudgeNoticesView>(`/activities/${id}/judge-notices`, person);
  /** Its next time to come, `hours` from now. */
  const next = (id: string, n: number, hours = 1) =>
    env.DB.prepare(
      "INSERT INTO judge_wakes (activity_id,n,due_at,created_at) VALUES (?,?,?,?)",
    )
      .bind(id, n, Date.now() + hours * 3_600_000, Date.now())
      .run();

  it("sees how it stands with the next time, and sets one aside for it", async () => {
    const id = await open(2, {
      deadline: { mode: "duration", value: 3, unit: "days" },
    });
    const [person, stranger] = [await actor(), await actor()];
    await joined(id, [person]);
    // No time to come: nothing to be told of.
    expect(await view(id, person)).toEqual({ judgeNotices: null });
    expect((await put(id, person, { reserved: 1 })).status).toBe(409);
    await next(id, 1, 48);
    const none = {
      judgeNotices: null,
      next: { reserved: 0, free: 0, fit: 0, more: 0 },
    };
    expect(await view(id, person)).toEqual(none);
    expect(await put(id, person, { reserved: 1 })).toEqual({
      status: 200,
      body: { ...none, short: 1 },
    });
    // One that lapses before that time will not do, and is left alone.
    await fill(person.id, "any", 1, { days: 1.05 });
    expect((await put(id, person, { reserved: 1 })).body).toEqual({
      judgeNotices: null,
      next: { reserved: 0, free: 1, fit: 0, more: 0 },
      short: 1,
    });
    // Less than 7 days left is enough: only that time is to come.
    await fill(person.id, "any", 2, { days: 3 });
    expect((await put(id, person, { reserved: 1 })).body).toEqual({
      judgeNotices: null,
      next: { reserved: 1, free: 2, fit: 1, more: 0 },
    });
    // Pressed twice, one all the same.
    await put(id, person, { reserved: 1 });
    expect(await kept(person.id)).toEqual({ any: 2, [`judge:${id}`]: 1 });
    for (const reserved of [0, 1.5, 121])
      expect((await put(id, person, { reserved })).status).toBe(400);
    // Whoever has not submitted is asked for all of them, then.
    expect(await view(id, stranger)).toMatchObject({
      judgeNotices: { need: 2, usable: 0, missing: 2 },
    });
    expect((await put(id, stranger, { reserved: 1 })).status).toBe(409);
    expect(await view(id)).toEqual({ judgeNotices: null });
  });

  it("is told so only where a time to come tells them something: not settled, and told before or newcomers asked", async () => {
    const id = await open(0);
    const [told, untold, done] = [await actor(), await actor(), await actor()];
    await joined(id, [told, untold, done]);
    await wake(id, 1, [
      { to: told, message: "回来" },
      { to: untold, message: "记一笔", notify: false },
      { to: done, message: "回来" },
    ]);
    await judgeBatch(bindings, id, [await itemOf(admit(id, done, "leave"))]);
    await next(id, 2);
    expect(await view(id, told)).toHaveProperty("next");
    for (const person of [untold, done])
      expect(await view(id, person)).toEqual({ judgeNotices: null });
    await switches(true, ["judge"]);
    expect(await view(id, told)).toEqual({ judgeNotices: null });
  });

  it("sets aside as many in all as they want, those that last, all that are missing or none", async () => {
    const id = await open(2, {
      deadline: { mode: "duration", value: 25, unit: "days" },
    });
    const label = `judge:${id}`;
    const person = await actor();
    await joined(id, [person]);
    await next(id, 1, 48);
    // One for the next time may lapse soon after it: not so the ones after.
    await fill(person.id, "any", 1, { days: 3 });
    await fill(person.id, "any", 1, { days: 20 });
    const before = {
      judgeNotices: null,
      next: { reserved: 0, free: 2, fit: 2, more: 1 },
    };
    expect(await view(id, person)).toEqual(before);
    expect((await put(id, person, { reserved: 3 })).body).toEqual({
      ...before,
      short: 2,
    });
    expect(await kept(person.id)).toEqual({ any: 2 });
    const page = (n: number) =>
      addPage(person, `for=judge&id=${id}&n=${n}`) as Promise<{
        missing: number;
      }>;
    expect((await page(3)).missing).toBe(2);
    expect((await page(1)).missing).toBe(0);
    // A reminder each round takes more than one puts in at a time.
    expect((await page(55)).missing).toBe(54);
    expect((await page(9_999)).missing).toBeLessThanOrEqual(MINI_PERMIT_MAX);
    // The first is for the next time alone, and takes the sooner to lapse.
    await put(id, person, { reserved: 1 });
    await fill(person.id, "any", 1, { days: 20 });
    expect((await page(3)).missing).toBe(0);
    // Pressed twice at once: three in all.
    await Promise.all([
      put(id, person, { reserved: 3 }),
      put(id, person, { reserved: 3 }),
    ]);
    expect(await kept(person.id)).toEqual({ [label]: 3 });
    expect(await page(3)).toMatchObject({
      status: "已预留 3 条",
      missing: 0,
      enough: "预留好了，有新消息时会私信你。",
    });
    // Fewer than there are changes nothing.
    expect((await put(id, person, { reserved: 1 })).body.next).toMatchObject({
      reserved: 3,
    });
    expect(await kept(person.id)).toEqual({ [label]: 3 });
  });

  it("takes those that last to the end where the 红包 is over within a week", async () => {
    const id = await open(2, {
      deadline: { mode: "duration", value: 2, unit: "days" },
    });
    const person = await actor();
    await joined(id, [person]);
    await next(id, 1, 5);
    await fill(person.id, "any", 1, { days: 1.5 });
    await fill(person.id, "any", 2, { days: 3 });
    expect((await view(id, person)).next).toEqual({
      reserved: 0,
      free: 3,
      fit: 3,
      more: 2,
    });
    expect((await put(id, person, { reserved: 2 })).body.next).toMatchObject({
      reserved: 2,
      free: 1,
    });
  });

  it("does not count one that lapses before the next time, and sets aside one that lasts", async () => {
    const id = await open(2, {
      deadline: { mode: "duration", value: 25, unit: "days" },
    });
    const label = `judge:${id}`;
    const person = await actor();
    await joined(id, [person]);
    await fill(person.id, label, 1, { days: 8 });
    await fill(person.id, "any", 1, { days: 29 });
    await next(id, 1, 240);
    expect((await view(id, person)).next).toEqual({
      reserved: 0,
      free: 1,
      fit: 1,
      more: 1,
    });
    expect(await addPage(person, `for=judge&id=${id}`)).toMatchObject({
      status: "可用 1 条",
      missing: 0,
      enough: "够了，回红包页就能预留。",
    });
    // Pressed twice at once: one more all the same.
    const [first] = await Promise.all([
      put(id, person, { reserved: 1 }),
      put(id, person, { reserved: 1 }),
    ]);
    expect(first.body).toEqual({
      judgeNotices: null,
      next: { reserved: 1, free: 0, fit: 0, more: 0 },
    });
    expect(await kept(person.id)).toEqual({ [label]: 2 });
    expect(await addPage(person, `for=judge&id=${id}`)).toMatchObject({
      status: "已预留 1 条",
      missing: 0,
      enough: "预留好了，有新消息时会私信你。",
    });
  });

  it("asks for none while one given today would lapse before the next time", async () => {
    const person = await actor();
    const off = async (days: number) => {
      const id = await open(2, {
        deadline: { mode: "duration", value: 60, unit: "days" },
      });
      await joined(id, [person]);
      await next(id, 1, days * 24);
      return id;
    };
    const far = await off(45);
    expect(await view(far, person)).toEqual({ judgeNotices: null });
    expect((await put(far, person, { reserved: 1 })).status).toBe(409);
    expect(await addPage(person, `for=judge&id=${far}`)).toMatchObject({
      missing: 0,
      status:
        "离下次更新还有 30 天以上，今天增加的到那时已经过期，过些天再来。",
    });
    const near = await off(25);
    expect((await view(near, person)).next).toEqual({
      reserved: 0,
      free: 0,
      fit: 0,
      more: 0,
    });
    expect(await addPage(person, `for=judge&id=${near}`)).toMatchObject({
      missing: 1,
    });
  });

  it("asks a newcomer for none that no time could use: the next too far off, or none left to come", async () => {
    const far = await open(2, {
      deadline: { mode: "duration", value: 60, unit: "days" },
    });
    await next(far, 1, 45 * 24);
    const over = await open(2);
    await wake(over, 1, []);
    for (const id of [far, over]) {
      const person = await actor();
      expect(await view(id, person)).toEqual({ judgeNotices: null });
      const shown = await ask<{ activity: PublicActivity }>(
        `/activities/${id}`,
      );
      expect(shown.activity.judge).not.toHaveProperty("notices");
      expect(await addPage(person, `for=judge&id=${id}`)).toMatchObject({
        status: "“三国杀”现在不用预留微通知。",
        ask: null,
      });
      expect((await submit(id, person)).status).toBe(200);
    }
  });

  it("keeps a newcomer's that last past the next time before those that do not", async () => {
    const id = await open(1, {
      deadline: { mode: "duration", value: 25, unit: "days" },
    });
    await next(id, 1, 240);
    const person = await actor();
    await fill(person.id, "any", 1, { days: 8 });
    await fill(person.id, "any", 1, { days: 29 });
    expect((await submit(id, person, { notices: 1 })).status).toBe(200);
    expect((await view(id, person)).next).toEqual({
      reserved: 1,
      free: 1,
      fit: 0,
      more: 0,
    });
  });

  it("asks nothing of whoever was told it was the last, and gives back what is left of theirs, until it tells them again", async () => {
    const id = await open(3);
    const label = `judge:${id}`;
    const [out, playing] = [await actor(), await actor()];
    await joined(id, [out, playing]);
    for (const person of [out, playing]) await fill(person.id, label, 3);
    await wake(id, 1, [
      { to: out, message: "你出局了", last: true },
      { to: playing, message: "下一回合" },
    ]);
    await next(id, 2);
    // Still to be told of it.
    await sweepPermits(bindings, sweepAt());
    expect(await kept(out.id)).toEqual({ [label]: 3 });
    await sendWakeNotices(bindings, id, 1);
    for (const row of await rowsOf(id)) await run(row.id);
    await sweepPermits(bindings, sweepAt());
    expect(await kept(out.id)).toEqual({ any: 2 });
    expect(await kept(playing.id)).toEqual({ [label]: 2 });
    // Not told of the next time, nor asked to set one aside for it.
    expect(await view(id, out)).toEqual({ judgeNotices: null });
    expect(await view(id, playing)).toHaveProperty("next");
    expect((await put(id, out, { reserved: 1 })).status).toBe(409);
    const revived = await open(3);
    await joined(revived, [out]);
    await wake(revived, 1, [{ to: out, message: "你出局了", last: true }]);
    await wake(revived, 2, [{ to: out, message: "你复活了" }]);
    await next(revived, 3);
    expect(await view(revived, out)).toHaveProperty("next");
  });

  it("gives back what is set aside once nothing more is to be told: paused, or its last time over", async () => {
    const sweep = () =>
      sweepPermits(bindings, Math.ceil(Date.now() / 900_000) * 900_000);
    const [paused, over, going] = [await open(2), await open(2), await open(2)];
    const person = await actor();
    for (const id of [paused, over, going]) {
      await joined(id, [person]);
      await fill(person.id, `judge:${id}`, 2);
    }
    await next(paused, 1);
    await wake(over, 1, [{ to: person, message: "最后一次" }]);
    await wake(going, 1, [{ to: person, message: "还有下次" }]);
    await next(going, 2);
    await env.DB.prepare(
      "UPDATE activity_code SET paused_at=? WHERE activity_id=?",
    )
      .bind(Date.now(), paused)
      .run();
    await sweep();
    // What the last time told is on its way first.
    expect(await kept(person.id)).toEqual({
      any: 2,
      [`judge:${over}`]: 2,
      [`judge:${going}`]: 2,
    });
    await sendWakeNotices(bindings, over, 1);
    await sweep();
    expect(await kept(person.id)).toMatchObject({ [`judge:${over}`]: 2 });
    for (const row of await rowsOf(over)) await run(row.id);
    await sweep();
    expect(await kept(person.id)).toEqual({
      any: 3,
      [`judge:${going}`]: 2,
    });
  });

  it("does not count the one that what it was just told is about to use", async () => {
    const id = await open(2);
    const label = `judge:${id}`;
    const person = await actor();
    await joined(id, [person]);
    await fill(person.id, label, 1);
    await wake(id, 1, [{ to: person, message: "天黑了" }]);
    await next(id, 2);
    const used = { reserved: 0, free: 0, fit: 0, more: 0 };
    // Its time has come and the pages read again: nothing written yet.
    expect((await view(id, person)).next).toEqual(used);
    await sendWakeNotices(bindings, id, 1);
    expect((await view(id, person)).next).toEqual(used);
    expect(await addPage(person, `for=judge&id=${id}`)).toMatchObject({
      status: "还差 1 条",
      missing: 1,
    });
    expect((await put(id, person, { reserved: 1 })).body).toMatchObject({
      next: used,
      short: 1,
    });
    await fill(person.id, "any", 2);
    const one = { reserved: 1, free: 1, fit: 1, more: 1 };
    for (const _ of [1, 2])
      expect((await put(id, person, { reserved: 1 })).body.next).toEqual(one);
    expect(await kept(person.id)).toEqual({ any: 1, [label]: 2 });
    // Out, it has used one: the other is still there for the next time.
    const [row] = await rowsOf(id);
    expect(await run(row?.id ?? "")).toHaveLength(1);
    expect((await view(id, person)).next).toEqual(one);
    expect(await kept(person.id)).toEqual({ any: 1, [label]: 1 });
  });

  it("counts one that lasts while what it was just told goes by one that does not", async () => {
    const id = await open(2, {
      deadline: { mode: "duration", value: 25, unit: "days" },
    });
    const person = await actor();
    await joined(id, [person]);
    await fill(person.id, `judge:${id}`, 1, { days: 5 });
    await fill(person.id, `judge:${id}`, 1, { days: 29 });
    await wake(id, 1, [{ to: person, message: "天黑了" }]);
    await next(id, 2, 240);
    await sendWakeNotices(bindings, id, 1);
    const one = { reserved: 1, free: 0, fit: 0, more: 0 };
    expect((await view(id, person)).next).toEqual(one);
    const [row] = await rowsOf(id);
    await run(row?.id ?? "");
    expect((await view(id, person)).next).toEqual(one);
  });

  it("asks nothing of anyone once it is paused or stopped, which it never comes back from", async () => {
    for (const gone of [
      "paused_at=?1",
      `stopped_at=?1,stopped_by_user_id='${author.id}'`,
    ]) {
      const id = await open(2);
      const [person, newcomer] = [await actor(), await actor()];
      await joined(id, [person]);
      await next(id, 1);
      expect(await view(id, person)).toHaveProperty("next");
      expect((await view(id, newcomer)).judgeNotices).toMatchObject({
        need: 2,
      });
      await env.DB.prepare(
        `UPDATE activity_code SET ${gone} WHERE activity_id=?2`,
      )
        .bind(Date.now(), id)
        .run();
      const shown = await ask<{ activity: PublicActivity }>(
        `/activities/${id}`,
      );
      expect(shown.activity.status).toBe("active");
      expect(shown.activity.judge).not.toHaveProperty("notices");
      for (const someone of [person, newcomer])
        expect(await view(id, someone)).toEqual({ judgeNotices: null });
      expect(await addPage(newcomer, `for=judge&id=${id}`)).toMatchObject({
        status: "“三国杀”现在不用预留微通知。",
        ask: null,
      });
      expect(await addPage(person, `for=judge&id=${id}`)).toMatchObject({
        status: "“三国杀”不会再通知你了，不用再预留。",
        ask: null,
      });
    }
  });

  it("adds one on the mini app's page, where it stays set aside", async () => {
    const id = await open(2);
    const person = await actor();
    await joined(id, [person]);
    await next(id, 1);
    expect(await addPage(person, `for=judge&id=${id}&n=1`)).toMatchObject({
      missing: 1,
      ask: { for: { kind: "judge", id } },
    });
    await fill(person.id, "any", 1);
    expect(
      JSON.stringify(await addPage(person, `for=judge&id=${id}`)),
    ).toContain("够了，回红包页就能预留。");
    await fill(person.id, `judge:${id}`, 1);
    expect(
      JSON.stringify(await addPage(person, `for=judge&id=${id}`)),
    ).toContain("预留好了，有新消息时会私信你。");
  });
});

describe("刚通知你的红包", () => {
  it("is first on the mini app's home for a day, three at most, while the 红包 goes on", async () => {
    const person = await actor();
    const home = async () => {
      const token = await mini.token("/api/mini/extras", {
        sub: person.externalId,
        version: "0.5.0",
        query_keys: ["place"],
      });
      const answer = await app.request(
        `${origin}/api/mini/extras?place=home`,
        {
          headers: {
            Origin: "https://linux.do",
            Authorization: `Bearer ${token}`,
          },
        },
        bindings,
      );
      return ((await answer.json()) as MiniExtras).board;
    };
    expect(await home()).toEqual([]);
    const all: string[] = [];
    for (const title of ["甲", "乙", "丙", "丁"]) {
      const id = await open(1, { title });
      await joined(id, [person]);
      await fill(person.id, `judge:${id}`, 1);
      await wake(id, 1, [{ to: person, message: "天黑了" }]);
      await sendWakeNotices(bindings, id, 1);
      const [row] = await rowsOf(id);
      await run(row?.id ?? "");
      await env.DB.prepare("UPDATE notifications SET sent_at=? WHERE id=?")
        .bind(Date.now() + all.length - 10_000, row?.id)
        .run();
      all.push(id);
    }
    const board = await home();
    expect(board.map(({ text }) => text)).toEqual([
      "刚通知你的红包：“丁”",
      "刚通知你的红包：“丙”",
      "刚通知你的红包：“乙”",
    ]);
    const to = board[0]?.button?.to ?? "";
    expect(to).toMatch(/^\/[\x21-\x7e]+$/);
    expect(decodeURIComponent(to)).toMatch(/^\/🧧\//u);
    await end(all[3] ?? "");
    await env.DB.prepare(
      "UPDATE notifications SET created_at=created_at-?1,sent_at=sent_at-?1 WHERE dedupe_key LIKE ?2",
    )
      .bind(DAY, `judge:${all[2]}:%`)
      .run();
    expect((await home()).map(({ text }) => text)).toEqual([
      "刚通知你的红包：“乙”",
      "刚通知你的红包：“甲”",
    ]);
  });
});
