import {
  env,
  runDurableObjectAlarm,
  runInDurableObject,
} from "cloudflare:test";
import type {
  ActivityInput,
  ActivityLiveMessage,
  ActivityParticipationResponse,
  JudgeRecordRow,
} from "@hb/contracts";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { givenOf } from "../../../kit/runtime/index.mjs";
import { getCurrentClaim } from "../src/activities/claim-queries";
import {
  endActivity,
  sweepActivityLifecycle,
} from "../src/activities/lifecycle";
import { raiseActivity } from "../src/activities/raise-service";
import { openScheduled } from "../src/activities/schedule";
import {
  createActivity,
  getManagedActivity,
  getPublicActivity,
} from "../src/activities/service";
import { app } from "../src/app";
import type { ApiBindings } from "../src/env";
import { judgeBatch, type QueuedJudgment } from "../src/judge/batch";
import { myJudgmentCursor, myJudgments } from "../src/judge/mine";
import {
  judgePerson,
  judgeRecordFacts,
  judgeTimeline,
} from "../src/judge/record-views";
import { judgeRecords } from "../src/judge/records";
import { NetworkSession } from "../src/judge/session";
import { runWake } from "../src/judge/wake";
import {
  judgeUnitOf,
  minorFromJudge,
  readingFromJudge,
  wakeForJudge,
} from "../src/points/judge";
import { advanceAttemptCooldown } from "./advance-attempt-cooldown";
import {
  type Actor,
  actor,
  bindings,
  check,
  coded,
  give,
  judgeSettings,
  origin,
  plus,
  settings,
} from "./code-fixtures";

// 到点执行 (docs/judge-wake-design.md §2, §3): a 红包's code runs by itself
// when its time comes, in its Durable Object's line and by its alarm.

const MINUTE = 60_000;

/** Its judge() adds, settles, throws or says its `now`; the rest is given. */
const game = ({
  meta = "",
  setup = "wakeAt: hongbao.openedAt + 120000, notices: 2",
  wake = "return {};",
  network = "",
}: {
  meta?: string;
  setup?: string;
  wake?: string;
  /** 联网: the address it exports. */
  network?: string;
} = {}) => `export const meta = { name: "到点", raise: true, ${meta} };
${network && `export const network = [${JSON.stringify(network)}];`}
export function setup(params, hongbao) {
  return { state: { opened: [hongbao.openedAt, hongbao.endsAt] }, view: { summary: "等着" }, ${setup} };
}
export function judge(s) {
  const [verb, arg] = s.input.split(" ");
  if (verb === "boom") throw new Error("炸了");
  if (verb === "add")
    return { add: Number(arg), message: "加了", player: { state: { input: s.input } } };
  if (verb === "cash") return { settle: true };
  return { message: String(s.now) };
}
export async function wake(given, tools) {
  const { state, now, hongbao, players } = given;
  const id = (index) => players[index]?.id;
  ${wake}
}`;
const TESTS = JSON.stringify({
  tests: [{ name: "加", input: "add 10", expect: { pending: 10 } }],
});

let admin: Actor;
let author: Actor;
/** How far the clock is ahead of the machine's: alarms are run by hand. */
let ahead = 0;
const opened: string[] = [];

beforeEach(async () => {
  ahead = 0;
  const real = Date.now.bind(Date);
  vi.spyOn(Date, "now").mockImplementation(() => real() + ahead);
  admin = await actor();
  author = await actor();
  await settings({ hongbao_enabled: 1, raise_enabled: 1 });
  await judgeSettings({ enabled: 1 });
  await plus(author);
  await give(admin, author, "50.00");
});

afterEach(async () => {
  for (const id of opened.splice(0))
    await runInDurableObject(object(id), async (_instance, state) => {
      await state.storage.deleteAlarm();
    });
  vi.restoreAllMocks();
});

const object = (id: string) =>
  env.ACTIVITY_DO.get(env.ACTIVITY_DO.idFromName(id));

const alarmAt = (id: string) =>
  runInDurableObject(object(id), (_instance, state) =>
    state.storage.getAlarm(),
  );

/** The alarm, as its time coming would run it. */
const alarm = (id: string) => runDurableObjectAlarm(object(id));

function post(user: Actor, path: string, body: unknown) {
  return app.request(
    `${origin}${path}`,
    {
      method: "POST",
      headers: {
        Origin: origin,
        Cookie: user.cookie,
        "X-CSRF-Token": user.csrf,
        "Content-Type": "application/json",
      },
      body: JSON.stringify(body),
    },
    bindings,
  );
}

/** Its code deployed into a 判定器 of its own, sent as a page does it. */
async function draft(
  parts: Parameters<typeof game>[0] = {},
  extra: Partial<ActivityInput> = {},
  totalAmount = "1.00",
  tests = TESTS,
) {
  const code = game(parts);
  const { body } = await check(author, code, tests, { name: "到点" });
  expect(body.check).toMatchObject({ passed: true });
  return createActivity(bindings, author.id, {
    requestId: crypto.randomUUID(),
    activity: {
      ...coded(
        { totalAmount },
        {
          code,
          tests,
          judgeId: body.check.judge?.id,
          version: body.check.judge?.version,
        },
      ),
      allowRaise: true,
      ...extra,
    } as ActivityInput,
  });
}

async function open(...given: Parameters<typeof draft>) {
  const saved = await draft(...given);
  const response = await post(author, `/api/me/activities/${saved.id}/open`, {
    version: saved.version,
  });
  expect(response.status).toBe(200);
  opened.push(saved.id);
  return saved.id;
}

/** A draft timed six minutes on, and the clock then moved to its time. */
async function timed(...given: Parameters<typeof draft>) {
  const saved = await draft(...given);
  const at = Math.ceil((Date.now() + 6 * MINUTE) / MINUTE) * MINUTE;
  const response = await post(
    author,
    `/api/me/activities/${saved.id}/schedule`,
    { version: saved.version, at: new Date(at).toISOString() },
  );
  expect(response.status).toBe(200);
  opened.push(saved.id);
  ahead = at - Date.now() + 5;
  return saved.id;
}

/** A submission as its page sends it. */
async function send(
  id: string,
  user: Actor,
  input: string,
  submissionId: string = crypto.randomUUID(),
) {
  await advanceAttemptCooldown(env.DB, user.id);
  const response = await post(user, `/api/activities/${id}/claim`, {
    submissionId,
    participationMode: "code",
    input,
  });
  return {
    status: response.status,
    body: (await response.json()) as Record<string, unknown> & {
      message?: string;
      error?: { code: string; message: string };
    },
  };
}

type Wake = {
  n: number;
  dueAt: number;
  createdAt: number;
  tries: number;
  failure: string | null;
  detail: string | null;
  ranAt: number | null;
  judgedBefore: number | null;
  ends: number;
};
const wakes = async (id: string) =>
  (
    await env.DB.prepare(`SELECT n, due_at AS dueAt, created_at AS createdAt, tries, failure, failure_detail AS detail,
        ran_at AS ranAt, judged_before AS judgedBefore, ends FROM judge_wakes WHERE activity_id = ? ORDER BY n`)
      .bind(id)
      .all<Wake>()
  ).results;

const part = (id: string, user: Actor) =>
  env.DB.prepare(
    "SELECT pending_minor AS pending, settled_minor AS settled FROM code_judge_people WHERE activity_id = ? AND user_id = ?",
  )
    .bind(id, user.id)
    .first<{ pending: number; settled: number | null }>();

const code = (id: string) =>
  env.DB.prepare(
    "SELECT notices, sealed, sandbox, paused_at AS pausedAt, pending_minor AS pending FROM activity_code WHERE activity_id = ?",
  )
    .bind(id)
    .first<{
      notices: number;
      sealed: number;
      sandbox: number;
      pausedAt: number | null;
      pending: number;
    }>();

const activityRow = (id: string) =>
  env.DB.prepare(
    "SELECT opened_at AS openedAt, deadline, ended_at AS endedAt, end_reason AS endReason FROM activities WHERE id = ?",
  )
    .bind(id)
    .first<{
      openedAt: number;
      deadline: number;
      endedAt: number | null;
      endReason: string | null;
    }>() as Promise<{
    openedAt: number;
    deadline: number;
    endedAt: number | null;
    endReason: string | null;
  }>;

/** The machine's sandboxes, but each wake() asked of them answered by `on`. */
const loading = (on: () => Promise<Response>): ApiBindings => ({
  ...bindings,
  LOADER: {
    get: (...args: Parameters<ApiBindings["LOADER"]["get"]>) => {
      const worker = env.LOADER.get(...args);
      return {
        getEntrypoint: (...entry: Parameters<typeof worker.getEntrypoint>) => ({
          fetch: (input: string, init: RequestInit) =>
            String(init.body).startsWith('{"wake"')
              ? on()
              : worker.getEntrypoint(...entry).fetch(input, init),
        }),
      };
    },
  } as unknown as ApiBindings["LOADER"],
});

/** The 红包's object as if it had been deployed with `other`. */
const within = (id: string, other: ApiBindings) =>
  runInDurableObject(object(id), (instance) => {
    (instance as unknown as { env: ApiBindings }).env = other;
  });

const publicJudge = async (id: string) =>
  (await getPublicActivity(bindings, id)).judge;

describe("opening with a 到点执行", () => {
  it("waits for the first time setup() gave, its alarm set, and says so", async () => {
    const id = await open();
    const { openedAt, deadline } = await activityRow(id);
    expect(await wakes(id)).toMatchObject([
      { n: 1, dueAt: openedAt + 2 * MINUTE, createdAt: openedAt, ranAt: null },
    ]);
    expect(await code(id)).toMatchObject({ notices: 2, sealed: 0 });
    expect(await alarmAt(id)).toBe(openedAt + 2 * MINUTE);
    expect((await publicJudge(id))?.wakeAt).toBe(
      new Date(openedAt + 2 * MINUTE).toISOString(),
    );
    // setup() was told the real opening and end, and is kept as it wrote.
    const records = await judgeRecords(bindings, id, author.id);
    expect(records.setup).toMatchObject({
      at: openedAt,
      state: { opened: [openedAt, deadline] },
      wakeAt: openedAt + 2 * MINUTE,
      notices: 2,
    });
    expect(records.wakes).toBeUndefined();
  });

  it("pulls the time in from both ends, and waits for none when none is given", async () => {
    const soon = await open({ setup: "wakeAt: 5" });
    const late = await open({ setup: "wakeAt: hongbao.endsAt + 5" });
    const none = await open({ setup: "notices: 0" });
    const first = await activityRow(soon);
    expect((await wakes(soon))[0]?.dueAt).toBe(first.openedAt + MINUTE);
    expect((await wakes(late))[0]?.dueAt).toBe(
      (await activityRow(late)).deadline - MINUTE,
    );
    expect(await wakes(none)).toEqual([]);
    expect(await alarmAt(none)).toBeNull();
    expect((await publicJudge(none))?.wakeAt).toBeUndefined();
    // With no time to come nobody is asked for any 微通知; what setup()
    // wrote is kept as it wrote it.
    const quiet = await open({ setup: "notices: 2" });
    expect(await code(quiet)).toMatchObject({ notices: 0 });
    expect(
      (await judgeRecords(bindings, quiet, author.id)).setup,
    ).toMatchObject({ notices: 2 });
  });

  it("counts from the real opening of one opened by its time, its alarm going on to it", async () => {
    const saved = await draft();
    const at = new Date(Date.now() + 10 * MINUTE).toISOString();
    const timed = await post(
      author,
      `/api/me/activities/${saved.id}/schedule`,
      { version: saved.version, at },
    );
    expect(timed.status).toBe(200);
    opened.push(saved.id);
    expect(await wakes(saved.id)).toEqual([]);
    ahead = 11 * MINUTE;
    expect(await alarm(saved.id)).toBe(true);
    const { openedAt } = await activityRow(saved.id);
    expect(openedAt).toBeGreaterThan(Date.parse(at));
    expect(await wakes(saved.id)).toMatchObject([
      { n: 1, dueAt: openedAt + 2 * MINUTE },
    ]);
    expect(await alarmAt(saved.id)).toBe(openedAt + 2 * MINUTE);
    ahead += 2 * MINUTE + 1_000;
    expect(await alarm(saved.id)).toBe(true);
    expect((await wakes(saved.id))[0]?.ranAt).not.toBeNull();
  });

  it("has its alarm set after an opening cut short right after its write", async () => {
    const id = await timed();
    expect(await openScheduled(bindings, id)).toEqual({ kind: "opened" });
    // The runtime's second try of the alarm that opened it.
    await runInDurableObject(object(id), async (_instance, state) => {
      expect(await state.storage.get("scheduledOpenId")).toBe(id);
      await state.storage.put({ activityAlarm: 0, activityTurn: true });
      await state.storage.setAlarm(Date.now() + MINUTE);
    });
    expect(await alarm(id)).toBe(true);
    const [wake] = await wakes(id);
    expect(wake).toMatchObject({ n: 1, ranAt: null });
    expect(await alarmAt(id)).toBe(wake?.dueAt);
  });

  it("has its alarm set when D1 fails the first read after the opening's write", async () => {
    const id = await timed();
    let failed = 0;
    const DB = new Proxy(env.DB, {
      get(target, key) {
        if (key === "prepare")
          return (sql: string) => {
            const statement = target.prepare(sql);
            if (failed > 0 || !/^select .* from "activities"/i.test(sql))
              return statement;
            return new Proxy(statement, {
              get(inner, name) {
                const value = Reflect.get(inner, name);
                if (typeof value !== "function") return value;
                if (name !== "bind") return value.bind(inner);
                return (...values: unknown[]) => {
                  const bound = inner.bind(...values);
                  const raw = bound.raw.bind(bound);
                  bound.raw = (async (options: never) => {
                    if (failed === 0 && (await activityRow(id)).openedAt) {
                      failed += 1;
                      throw new Error("D1_ERROR: Network connection lost.");
                    }
                    return raw(options);
                  }) as typeof bound.raw;
                  return bound;
                };
              },
            });
          };
        const value = Reflect.get(target, key);
        return typeof value === "function" ? value.bind(target) : value;
      },
    });
    await within(id, { ...bindings, DB } as ApiBindings);
    await alarm(id);
    await within(id, bindings);
    expect(failed).toBe(1);
    const [wake] = await wakes(id);
    expect(wake).toMatchObject({ n: 1, ranAt: null });
    const next = (await alarmAt(id)) ?? Number.POSITIVE_INFINITY;
    if (next < (wake?.dueAt ?? 0)) {
      ahead += Math.max(0, next - Date.now()) + 10;
      expect(await alarm(id)).toBe(true);
    }
    expect(await alarmAt(id)).toBe(wake?.dueAt);
  });

  it.each([
    ["is out of reach", () => Promise.reject(new Error("Network lost."))],
    ["does not answer", () => new Promise<Response>(() => {})],
  ] as const)(
    "opens at its time though the sandbox %s for a moment",
    async (_, away) => {
      const id = await timed();
      let left = 1;
      const other = {
        ...bindings,
        LOADER: {
          get: (...args: Parameters<ApiBindings["LOADER"]["get"]>) => {
            const worker = env.LOADER.get(...args);
            return {
              getEntrypoint: (
                ...entry: Parameters<typeof worker.getEntrypoint>
              ) => ({
                fetch: (input: string, init: RequestInit) =>
                  left-- > 0
                    ? away()
                    : worker.getEntrypoint(...entry).fetch(input, init),
              }),
            };
          },
        } as unknown as ApiBindings["LOADER"],
      } as ApiBindings;
      // Away for both its tries: tried again, as a paused site is.
      left = 2;
      expect(await openScheduled(other, id)).toMatchObject({ kind: "retry" });
      expect(await wakes(id)).toEqual([]);
      // For one: the second opens it.
      left = 1;
      expect(await openScheduled(other, id)).toEqual({ kind: "opened" });
      expect(await wakes(id)).toMatchObject([{ n: 1, ranAt: null }]);
    },
    15_000,
  );

  it("ends the timing at once when setup() itself fails", async () => {
    const id = await timed({
      setup:
        "...(params.x ? {} : { get wakeAt() { throw new Error('坏了'); } })",
    });
    expect(await openScheduled(bindings, id)).toEqual({ kind: "failed" });
  });

  it("notes 封票 from opening on", async () => {
    const id = await open({ meta: "sealed: true" });
    expect(await code(id)).toMatchObject({ sealed: 1 });
  });
});

describe("running it", () => {
  it("is run by the alarm's second try when a restart cut the first one short", async () => {
    const id = await open({ wake: `return { state: "好了" };` });
    await send(id, await actor(), "add 10");
    // As the first try leaves it: its time taken, its turn not done.
    await runInDurableObject(object(id), async (_instance, state) => {
      await state.storage.put({ activityAlarm: 0, activityTurn: true });
      await state.storage.setAlarm(Date.now() + MINUTE);
    });
    ahead = 2 * MINUTE + 5;
    expect(await alarm(id)).toBe(true);
    expect((await wakes(id))[0]?.ranAt).not.toBeNull();
    expect(
      await runInDurableObject(object(id), (_instance, state) =>
        state.storage.get("activityTurn"),
      ),
    ).toBeUndefined();
  });

  it("is run by the alarm: money, words, the view and the next time at once, and pushed", async () => {
    const id = await open({
      wake: `return {
        state: { given: { ...given, state: null }, seed: Math.random() },
        view: { summary: "第一轮" },
        others: [{ id: id(1), add: -5, message: "你输了" }, { id: id(0), add: 7, message: "你赢了" }, { id: id(2), message: "看着" }],
        wakeAt: state.seed === undefined ? now + 600000 : null,
        notices: 1,
      };`,
    });
    const people = [await actor(), await actor(), await actor()] as const;
    for (const [index, person] of people.entries())
      await send(id, person, `add ${10 * (index + 1)}`);
    const live = await app.request(
      `${origin}/api/activities/${id}/live`,
      {
        headers: {
          Upgrade: "websocket",
          Origin: origin,
          Cookie: people[0].cookie,
        },
      },
      bindings,
    );
    const socket = live.webSocket;
    if (!socket) throw new Error("no WebSocket");
    const heard: ActivityLiveMessage[] = [];
    socket.addEventListener("message", (event) => {
      if (String(event.data) !== "pong")
        heard.push(JSON.parse(String(event.data)));
    });
    socket.accept();
    await vi.waitFor(() => expect(heard[0]?.type).toBe("activity"));
    heard.length = 0;

    ahead = 2 * MINUTE + 500;
    expect(await alarm(id)).toBe(true);
    const [ran, next] = await wakes(id);
    expect(ran).toMatchObject({
      n: 1,
      judgedBefore: 3,
      ends: 0,
      failure: null,
    });
    expect(ran?.ranAt).toBeGreaterThanOrEqual(ran?.dueAt ?? Infinity);
    expect(next).toMatchObject({
      n: 2,
      createdAt: ran?.ranAt,
      dueAt: (ran?.ranAt ?? 0) + 10 * MINUTE,
      ranAt: null,
    });
    expect(await alarmAt(id)).toBe(next?.dueAt);
    expect(await part(id, people[0])).toEqual({ pending: 17, settled: null });
    expect(await part(id, people[1])).toEqual({ pending: 15, settled: null });
    expect(await part(id, people[2])).toEqual({ pending: 30, settled: null });
    expect(await code(id)).toMatchObject({ notices: 1, pending: 62 });
    const seen = await publicJudge(id);
    expect(seen).toMatchObject({
      view: { summary: "第一轮" },
      unclaimed: "0.38",
      judged: 3,
      wakeAt: new Date(next?.dueAt ?? 0).toISOString(),
    });
    // Everyone's page has the new view; the one moved reads their part again.
    await vi.waitFor(() => {
      expect(heard.map((message) => message.type)).toContain("mine");
      expect(JSON.stringify(heard)).toContain("第一轮");
    });
    socket.close();

    // Usage: one run of it, on the sender's row.
    expect(
      await env.DB.prepare(
        "SELECT SUM(tries) AS tries, SUM(claims) AS claims FROM judge_usage WHERE activity_id = ? OR (user_id = ? AND activity_id IS NULL)",
      )
        .bind(id, author.id)
        .first(),
    ).toEqual({ tries: 2, claims: 3 });

    // The download: as written, and replayed to the very same input.
    const records = await judgeRecords(bindings, id, author.id);
    expect(records.wakes).toMatchObject([
      {
        n: 1,
        dueAt: ran?.dueAt,
        at: ran?.ranAt,
        after: 3,
        answer: {
          view: { summary: "第一轮" },
          others: [
            { id: Number(people[1].externalId), add: -5, message: "你输了" },
            { id: Number(people[0].externalId), add: 7, message: "你赢了" },
            { id: Number(people[2].externalId), message: "看着" },
          ],
          wakeAt: next?.dueAt,
          notices: 1,
        },
      },
    ]);
    const replayed = givenOf(records).flatMap((given) =>
      "wake" in given ? [given.input] : [],
    );
    expect(replayed).toHaveLength(1);
    const kept = records.wakes?.[0]?.answer.state as
      | { given: unknown }
      | undefined;
    expect({ ...replayed[0], state: null }).toEqual(kept?.given);
    expect(replayed[0]?.players).toMatchObject([
      { pending: 10, state: { input: "add 10" } },
      { pending: 20, state: { input: "add 20" } },
      { pending: 30, state: { input: "add 30" } },
    ]);

    // The second time none is asked for: nothing waits, no alarm is left.
    ahead = 13 * MINUTE;
    expect(await alarm(id)).toBe(true);
    expect(await wakes(id)).toHaveLength(2);
    expect((await publicJudge(id))?.wakeAt).toBeUndefined();
  });

  it("does not run before its time, whatever else wakes the object", async () => {
    const id = await open();
    ahead = MINUTE;
    expect(await alarm(id)).toBe(true);
    expect((await wakes(id))[0]?.ranAt).toBeNull();
    expect(await alarmAt(id)).toBe((await wakes(id))[0]?.dueAt);
  });

  it("takes off before it adds: a pool with nothing spare is dealt out anew", async () => {
    const id = await open({
      wake: `return { others: [{ id: id(0), add: -60 }, { id: id(1), add: 60 }, { id: id(2), add: 5 }] };`,
    });
    const people = [await actor(), await actor(), await actor()] as const;
    await send(id, people[0], "add 60");
    await send(id, people[1], "add 38");
    await send(id, people[2], "add 1");
    ahead = 2 * MINUTE + 100;
    await alarm(id);
    // 99 of 100 pending: 60 off, 60 on, and only 1 of the 5 still fits,
    // which takes the pool: everyone is settled (exhausted).
    expect(await part(id, people[0])).toEqual({ pending: 0, settled: 0 });
    expect(await part(id, people[1])).toEqual({ pending: 0, settled: 98 });
    expect(await part(id, people[2])).toEqual({ pending: 0, settled: 2 });
    expect(await activityRow(id)).toMatchObject({ endReason: "exhausted" });
    const moves = await env.DB.prepare(
      "SELECT add_minor AS added, before_minor AS before, after_minor AS after FROM judge_wake_moves WHERE activity_id = ? ORDER BY position",
    )
      .bind(id)
      .all();
    expect(moves.results).toEqual([
      { added: -60, before: 60, after: 0 },
      { added: 60, before: 38, after: 98 },
      { added: 5, before: 1, after: 2 },
    ]);
  });

  it("ends the 红包 when it says so, everyone settled, the rest given back", async () => {
    const id = await open({
      wake: `return { others: [{ id: id(0), add: 20, message: "赢了" }], end: true, wakeAt: now + 600000 };`,
    });
    const [winner, other] = [await actor(), await actor()];
    await send(id, winner, "add 10");
    await send(id, other, "add 5");
    ahead = 2 * MINUTE + 100;
    await alarm(id);
    expect(await activityRow(id)).toMatchObject({ endReason: "judge" });
    expect(await wakes(id)).toMatchObject([{ n: 1, ends: 1 }]);
    expect(await part(id, winner)).toEqual({ pending: 0, settled: 30 });
    expect(await part(id, other)).toEqual({ pending: 0, settled: 5 });
    expect(await publicJudge(id)).toMatchObject({ endedByCode: true });
    expect(
      await env.DB.prepare(
        "SELECT remaining_minor AS remaining, status FROM balance_locks WHERE activity_id = ?",
      )
        .bind(id)
        .first(),
    ).toMatchObject({ remaining: 0 });
    // What it told them last is 判定器的回复, though their judgment said more.
    expect(await getCurrentClaim(bindings, id, winner.id)).toMatchObject({
      amount: "0.30",
      judge: { input: "add 10", message: "赢了", atEnd: true },
    });
    expect((await send(id, winner, "add 1")).body.result).not.toBe("judged");
  });

  it("ends one whose end was written and not gone through with", async () => {
    const [claimed, swept] = [await open(), await open()];
    ahead = 2 * MINUTE + 5;
    const saidEnd = (id: string) =>
      env.DB.prepare(
        "UPDATE judge_wakes SET ran_at = ?, judged_before = 0, title = '到点', ends = 1 WHERE activity_id = ?",
      )
        .bind(Date.now(), id)
        .run();
    await saidEnd(claimed);
    const late = await send(claimed, await actor(), "add 1");
    expect(late.body.result).not.toBe("judged");
    expect(await publicJudge(claimed)).toMatchObject({ endedByCode: true });
    await saidEnd(swept);
    await sweepActivityLifecycle(bindings);
    expect(await activityRow(swept)).toMatchObject({ endReason: "judge" });
  });
});

describe("prizes that do not come out even", () => {
  /**
   * As 少数决 pays: a round's 3% shared by everyone, then what is left by
   * whoever is still there, each share rounded down.
   */
  const SHARES = `const share = (amount, people) => Math.floor(amount / people);
    if (!state.round)
      return {
        state: { round: 1 },
        others: players.map((one) => ({ id: one.id, add: share(Math.floor(hongbao.total * 0.03), players.length), message: "小奖" })),
        wakeAt: now + 600000,
      };
    const last = players.slice(1);
    return {
      others: last.map((one) => ({ id: one.id, add: share(hongbao.unclaimed, last.length), message: "最终奖" })),
      end: true,
    };`;
  const lockOf = (id: string) =>
    env.DB.prepare(
      "SELECT remaining_minor AS remaining FROM balance_locks WHERE activity_id = ?",
    )
      .bind(id)
      .first<number>("remaining");
  const balanceOf = async (user: Actor) =>
    (await env.DB.prepare(
      "SELECT available_minor AS available FROM balance_accounts WHERE user_id = ?",
    )
      .bind(user.id)
      .first<number>("available")) ?? 0;

  it.each([
    // [total, players, the round's share each, then what each ends up with]
    ["1.00", 5, 0, [0, 25, 25, 25, 25]],
    ["1.00", 4, 0, [0, 33, 33, 33]],
    ["1.00", 3, 1, [1, 49, 49]],
    ["0.05", 8, 0, [0, 0, 0, 0, 0, 0, 0, 0]],
  ])(
    "of %s among %d: pending and the pool add up all along, and what is over goes back",
    async (totalAmount, count, small, ends) => {
      const total = Math.round(Number(totalAmount) * 100);
      const before = await balanceOf(author);
      const id = await open({ wake: SHARES }, {}, totalAmount);
      expect(await balanceOf(author)).toBe(before - total);
      const people: Actor[] = [];
      for (let index = 0; index < count; index += 1) {
        const person = await actor();
        people.push(person);
        await send(id, person, "看看");
      }
      const sum = (values: (number | null | undefined)[]) =>
        values.reduce<number>((all, value) => all + (value ?? 0), 0);
      const parts = () => Promise.all(people.map((each) => part(id, each)));

      ahead = 2 * MINUTE + 5;
      await alarm(id);
      const waiting = await parts();
      expect(waiting).toEqual(
        people.map(() => ({ pending: small, settled: null })),
      );
      const pending = sum(waiting.map((each) => each?.pending));
      expect((await code(id))?.pending).toBe(pending);
      expect(await lockOf(id)).toBe(total);
      expect((await publicJudge(id))?.unclaimed).toBe(
        ((total - pending) / 100).toFixed(2),
      );

      ahead += 10 * MINUTE + 5;
      await alarm(id);
      expect(await activityRow(id)).toMatchObject({
        endReason: expect.stringMatching(/^(judge|exhausted)$/),
      });
      const settled = await parts();
      expect(settled).toEqual(
        ends.map((amount) => ({ pending: 0, settled: amount })),
      );
      expect((await code(id))?.pending).toBe(0);
      expect(await lockOf(id)).toBe(0);
      // Each has theirs, the sender the rest: not one 分 more or less.
      const got = await Promise.all(people.map(balanceOf));
      expect(got).toEqual(ends);
      expect((await balanceOf(author)) - (before - total)).toBe(
        total - sum(got),
      );
    },
  );
});

describe("its place among submissions (§2.2)", () => {
  it("judges those from before its time first, as before it, and itself before those after", async () => {
    const id = await open({
      wake: "return { state: { saw: players.length } };",
    });
    const [early, late] = [await actor(), await actor()];
    const due = (await wakes(id))[0]?.dueAt ?? 0;
    expect((await send(id, early, "几点")).status).toBe(200);
    // Come before its time, judged as it has passed.
    ahead = 2 * MINUTE + 5;
    const [item] = await queued([[early, "几点"]], due - 1);
    const [judged] = await judgeBatch(bindings, id, item ? [item] : []);
    expect(judged).toMatchObject({ result: { message: String(due - 1) } });
    // The alarm lost: the first to come after its time runs it, then is
    // judged at that time or later.
    const after = await send(id, late, "几点");
    expect(after.status).toBe(200);
    const [ran] = await wakes(id);
    expect(ran).toMatchObject({ n: 1, judgedBefore: 2 });
    expect(Number(after.body.message)).toBeGreaterThanOrEqual(ran?.ranAt ?? 0);
    const records = await judgeRecords(bindings, id, author.id);
    expect(records.wakes?.[0]?.answer.state).toEqual({ saw: 1 });
  });

  // Up to 11 are written at once; one of them refused, each is judged alone.
  it.each([
    "one of them moved their own cooldown on elsewhere",
    "D1 refuses the write once",
  ] as const)("keeps those of one batch before it when %s", async (why) => {
    const id = await open({
      wake: "return { state: { saw: players.length } };",
    });
    const people = [await actor(), await actor()];
    const due = (await wakes(id))[0]?.dueAt ?? 0;
    const elsewhere = why.startsWith("one");
    let spoil = true;
    const DB = new Proxy(env.DB, {
      get(target, key) {
        if (key === "batch" && !elsewhere)
          return async (statements: D1PreparedStatement[]) => {
            if (spoil && statements.length > 8) {
              spoil = false;
              throw new Error("D1_ERROR: D1 DB is overloaded.");
            }
            return target.batch(statements);
          };
        const value = Reflect.get(target, key);
        return typeof value === "function" ? value.bind(target) : value;
      },
    });
    const LOADER = {
      get: (...args: Parameters<ApiBindings["LOADER"]["get"]>) => {
        const worker = env.LOADER.get(...args);
        return {
          getEntrypoint: (
            ...entry: Parameters<typeof worker.getEntrypoint>
          ) => ({
            fetch: async (input: string, init: RequestInit) => {
              if (elsewhere && spoil) {
                spoil = false;
                await env.DB.prepare(
                  `INSERT INTO account_attempt_cooldowns (user_id, revision, origin, attempt_id, accepted_at, next_allowed_at)
                   VALUES (?1, 1, 'activity', ?2, ?3, ?3 + 2000)`,
                )
                  .bind(people[0]?.id, crypto.randomUUID(), Date.now())
                  .run();
              }
              return worker.getEntrypoint(...entry).fetch(input, init);
            },
          }),
        };
      },
    } as unknown as ApiBindings["LOADER"];
    await within(id, { ...bindings, DB, LOADER } as ApiBindings);
    const said = await runInDurableObject(object(id), async (instance) => {
      const inside = instance as unknown as {
        serialize(action: () => Promise<void>): Promise<void>;
        claimCode(
          id: string,
          userId: string,
          input: unknown,
          humanVerified: boolean,
        ): Promise<Response>;
        alarm(): Promise<void>;
      };
      const soon = () => new Promise((resolve) => setTimeout(resolve, 300));
      let go: () => void = () => {};
      const held = inside.serialize(
        () =>
          new Promise<void>((resolve) => {
            go = resolve;
          }),
      );
      // Both in line two minutes before the time; it comes, and its
      // 到点执行 takes its place behind them.
      const asked: Promise<string | undefined>[] = [];
      for (const { id: userId } of people) {
        const input = {
          submissionId: crypto.randomUUID(),
          participationMode: "code",
          input: "几点",
        };
        asked.push(
          inside.claimCode(id, userId, input, false).then(
            async (response) =>
              ((await response.json()) as { message?: string }).message,
            (error: Error) => error.message,
          ),
        );
        await soon();
      }
      ahead = 2 * MINUTE + 5;
      const run = inside.alarm();
      await soon();
      go();
      await Promise.all([held, run]);
      return Promise.all(asked);
    });
    expect(spoil).toBe(false);
    expect(Number(said[1])).toBeLessThan(due);
    const [ran] = await wakes(id);
    const { wakes: records } = await judgeRecords(bindings, id, author.id);
    const judged = elsewhere ? 1 : 2;
    expect(ran?.judgedBefore).toBe(judged);
    expect(records?.[0]?.answer.state).toEqual({ saw: judged });
  });

  it("waits for one still being let in, three seconds at most", async () => {
    const id = await open();
    const due = (await wakes(id))[0]?.dueAt ?? 0;
    type Inside = {
      arrive(at: number): () => void;
      alarm(): Promise<void>;
    };
    ahead = 2 * MINUTE + 5;
    const [held, letIn] = await runInDurableObject(
      object(id),
      async (instance) => {
        const inside = instance as unknown as Inside;
        const done = inside.arrive(due - 1);
        inside.arrive(due);
        const started = performance.now();
        const run = inside.alarm();
        await new Promise((resolve) => setTimeout(resolve, 400));
        const before = (await wakes(id))[0]?.ranAt;
        done();
        await run;
        return [performance.now() - started, before] as const;
      },
    );
    expect(letIn).toBeNull();
    expect(held).toBeLessThan(2_900);
    expect((await wakes(id))[0]?.ranAt).not.toBeNull();
  });

  it("asks for another try when it cannot run now, and has it run in a minute", async () => {
    const id = await open();
    await send(id, await actor(), "add 5");
    ahead = 2 * MINUTE + 5;
    // Its sandbox cannot be had: not the code's fault.
    await within(
      id,
      loading(() => Promise.reject(new Error("internal error"))),
    );
    const turned = await send(id, await actor(), "add 5");
    expect(turned).toMatchObject({
      status: 503,
      body: {
        error: {
          code: "JUDGE_WAKING",
          message: "时间到了，红包正在更新，请稍后再提交。",
        },
      },
    });
    expect((await wakes(id))[0]).toMatchObject({ ranAt: null, tries: 0 });
    // Tried again a few seconds on, not by every submission meanwhile.
    expect((await send(id, await actor(), "add 5")).status).toBe(503);
    expect(await alarm(id)).toBe(true);
    expect((await wakes(id))[0]).toMatchObject({ ranAt: null, tries: 0 });
    const again = ((await alarmAt(id)) ?? 0) - Date.now();
    expect(again).toBeGreaterThan(1_000);
    expect(again).toBeLessThanOrEqual(5_000);
    await within(id, bindings);
    ahead += 6_000;
    expect(await alarm(id)).toBe(true);
    expect((await wakes(id))[0]?.ranAt).not.toBeNull();
  });

  it("lets one person wait once at a time; the same submission sent twice is one", async () => {
    const id = await open({ setup: "notices: 0" });
    const person = await actor();
    const same = crypto.randomUUID();
    const [once, twice] = await Promise.all([
      send(id, person, "add 5", same),
      send(id, person, "add 5", same),
    ]);
    expect([once.status, twice.status]).toEqual([200, 200]);
    expect(await part(id, person)).toEqual({ pending: 5, settled: null });
    expect((await send(id, person, "add 5", same)).body).toMatchObject({
      result: "judged",
    });
    expect(await part(id, person)).toEqual({ pending: 5, settled: null });
    // Another of theirs while the first still waits its turn.
    type Line = {
      serialize(action: () => Promise<unknown>): Promise<unknown>;
      claimCode(
        id: string,
        userId: string,
        input: unknown,
        humanVerified: boolean,
      ): Promise<Response>;
    };
    await advanceAttemptCooldown(env.DB, person.id);
    const outcomes = await runInDurableObject(object(id), async (instance) => {
      const line = instance as unknown as Line;
      let go: () => void = () => {};
      const held = line.serialize(
        () =>
          new Promise<void>((resolve) => {
            go = resolve;
          }),
      );
      const ask = (input: string) =>
        line
          .claimCode(
            id,
            person.id,
            {
              submissionId: crypto.randomUUID(),
              participationMode: "code",
              input,
            },
            false,
          )
          .then(
            (response) => response.status,
            (error: { status: number; message: string }) => [
              error.status,
              error.message,
            ],
          );
      const first = ask("add 1");
      await new Promise((resolve) => setTimeout(resolve, 300));
      const second = await ask("add 2");
      go();
      await held;
      return [await first, second];
    });
    expect(outcomes).toEqual([200, [429, "太快了，请稍后再试。"]]);
  });
});

describe("when it fails (§2.4)", () => {
  it("pauses the 红包 at once on a throw, the reason kept and shown", async () => {
    const id = await open({ wake: `throw new Error("算不出来");` });
    const person = await actor();
    await send(id, person, "add 10");
    ahead = 2 * MINUTE + 5;
    await alarm(id);
    expect(await wakes(id)).toMatchObject([
      { n: 1, ranAt: null, tries: 1, failure: "threw" },
    ]);
    expect((await wakes(id))[0]?.detail).toContain("算不出来");
    expect((await code(id))?.pausedAt).not.toBeNull();
    expect(await publicJudge(id)).toMatchObject({
      paused: true,
      pausedByWake: true,
    });
    expect((await publicJudge(id))?.wakeAt).toBeUndefined();
    expect(await alarmAt(id)).toBeNull();
    // Its sender is told so once, and not why.
    const told = await vi.waitFor(async () => {
      const row = await env.DB.prepare(
        "SELECT user_id AS userId, subject, body FROM notifications WHERE dedupe_key = ?",
      )
        .bind(`judge_paused:${id}`)
        .first<{ userId: string; subject: string; body: string }>();
      if (!row) throw new Error("NOT_TOLD");
      return row;
    });
    expect(told).toMatchObject({
      userId: author.id,
      subject: expect.stringContaining("的判定器出错，暂停领取"),
    });
    // The mail's lines are folded.
    expect(told.body.replaceAll("\n", "")).toContain(
      "的判定器定时更新红包时出错，已经暂停领取",
    );
    expect(told.body).not.toContain("算不出来");
    expect(await send(id, person, "add 1")).toMatchObject({
      status: 409,
      body: {
        error: {
          code: "CODE_PAUSED",
          message: "判定器出错，暂停领取。",
        },
      },
    });
    const timeline = await judgeTimeline(
      bindings,
      id,
      author.id,
      "failed",
      null,
    );
    expect(timeline?.items).toMatchObject([
      { kind: "wake", n: 1, people: 0, notified: 0, failure: "threw" },
    ]);
    expect(await judgeRecordFacts(bindings, id, author.id)).toMatchObject({
      failed: 1,
      wakes: 0,
    });
    // It may be ended by its sender, as one paused by its judgments.
    const managed = await getManagedActivity(bindings, id, author.id);
    await endActivity(bindings, id, author.id, managed.version);
    expect(await part(id, person)).toEqual({ pending: 0, settled: 10 });
  });

  it.each([
    ["nothing answered", "return;", "没有返回东西"],
    [
      "someone it was not given",
      "return { others: [{ id: 1, add: 1 }] };",
      "不在 players 里",
    ],
    [
      "a 微通知 with no words",
      "return { others: [{ id: id(0), notify: true }] };",
      "message",
    ],
  ])("pauses it on %s", async (_name, wake, detail) => {
    const id = await open({ wake });
    await send(id, await actor(), "add 10");
    ahead = 2 * MINUTE + 5;
    expect(await runWake(bindings, id)).toEqual({ kind: "paused" });
    const [failed] = await wakes(id);
    expect(failed).toMatchObject({ failure: "invalid", ranAt: null });
    expect(failed?.detail).toContain(detail);
  });

  it("gives a timeout five more tries, each in the next sandbox, then pauses", async () => {
    const id = await open();
    await send(id, await actor(), "add 10");
    ahead = 2 * MINUTE + 5;
    const stuck = loading(() => new Promise<Response>(() => {}));
    expect(await runWake(stuck, id)).toEqual({ kind: "retry" });
    expect(await code(id)).toMatchObject({ sandbox: 1, pausedAt: null });
    expect((await wakes(id))[0]).toMatchObject({ tries: 1, failure: null });
    // Cut short by the runtime itself: nothing is left running there.
    const hung = loading(() =>
      Promise.reject(new Error("The script will never generate a response.")),
    );
    await within(id, hung);
    await object(id).fetch(
      `https://activity.internal/internal/activities/${id}/refresh`,
      { method: "POST" },
    );
    const waits: number[] = [];
    for (let again = 0; again < 4; again += 1) {
      expect(await alarm(id)).toBe(true);
      const at = (await alarmAt(id)) ?? 0;
      waits.push(Math.round((at - Date.now()) / 1_000));
      ahead += at - Date.now() + 10;
    }
    expect(waits.map((wait, index) => wait / 2 ** index)).toEqual([
      expect.closeTo(5, 0),
      expect.closeTo(5, 0),
      expect.closeTo(5, 0),
      expect.closeTo(5, 0),
    ]);
    expect((await wakes(id))[0]).toMatchObject({ tries: 5, failure: null });
    expect(await code(id)).toMatchObject({ sandbox: 1, pausedAt: null });
    expect(await alarm(id)).toBe(true);
    expect((await wakes(id))[0]).toMatchObject({
      tries: 6,
      failure: "timeout",
    });
    expect((await code(id))?.pausedAt).not.toBeNull();
    expect(await alarmAt(id)).toBeNull();
  }, 60_000);

  it("gives one out of memory another sandbox: other 红包 of this code share it", async () => {
    const id = await open();
    await send(id, await actor(), "add 10");
    ahead = 2 * MINUTE + 5;
    const full = loading(() =>
      Promise.reject(new Error("Worker exceeded memory limit.")),
    );
    expect(await runWake(full, id)).toEqual({ kind: "retry" });
    expect(await code(id)).toMatchObject({ sandbox: 1, pausedAt: null });
    expect((await wakes(id))[0]).toMatchObject({ tries: 1, failure: null });
    expect(await runWake(bindings, id)).toMatchObject({ kind: "ran" });
  });

  it("takes a summary a player's NUL begins, the character dropped", async () => {
    const id = await open({
      wake: "return { view: { summary: players[0].state.input.slice(6) + ' 赢了' }, end: true };",
    });
    await send(id, await actor(), "add 1 \0小明");
    ahead = 2 * MINUTE + 5;
    expect(await runWake(bindings, id)).toMatchObject({ kind: "ran" });
    expect((await publicJudge(id))?.view?.summary).toBe("小明 赢了");
  });

  it("gives an answer the database refuses five more tries, then pauses, and says why", async () => {
    const id = await open({
      // Within what is read of a view, and over what is kept of one: half a
      // character is written as six.
      wake: `return { view: { summary: "\\ud800".repeat(200), data: "a".repeat(16370) } };`,
    });
    ahead = 2 * MINUTE + 5;
    const paused = vi.fn();
    for (let tries = 1; tries <= 5; tries += 1) {
      expect(await runWake(bindings, id, { paused })).toEqual({
        kind: "retry",
      });
      expect(await wakes(id)).toMatchObject([{ tries, failure: null }]);
    }
    expect(await runWake(bindings, id, { paused })).toEqual({ kind: "paused" });
    expect(paused).toHaveBeenCalledTimes(1);
    expect(await wakes(id)).toMatchObject([
      { failure: "invalid", detail: expect.stringContaining("没能写下") },
    ]);
    expect((await code(id))?.pausedAt).not.toBeNull();
  });

  it("waits, and does not fail, while the 红包 takes no claims", async () => {
    const id = await open();
    ahead = 2 * MINUTE + 5;
    const closed = { ...bindings, MAINTENANCE_MODE: "true" };
    expect(await runWake(closed, id)).toEqual({ kind: "wait" });
    expect((await wakes(id))[0]).toMatchObject({ tries: 0, ranAt: null });
    // The site's 领取 switched off: nobody may claim (admitClaim's checks).
    const shut = loading(() => Promise.reject(new Error("never asked")));
    const controls = (allowed: number) =>
      env.DB.prepare(
        "UPDATE platform_controls SET allow_real_claim = ?, version = version + 1 WHERE id = 'global'",
      )
        .bind(allowed)
        .run();
    await controls(0);
    await within(id, { ...shut, APP_ENV: "production" } as ApiBindings);
    expect(await alarm(id)).toBe(true);
    expect((await wakes(id))[0]).toMatchObject({ tries: 0, ranAt: null });
    const at = (await alarmAt(id)) ?? 0;
    expect(at - Date.now()).toBeGreaterThan(50_000);
    expect(at - Date.now()).toBeLessThanOrEqual(60_000);
    await controls(1);
    await within(id, bindings);
    ahead += MINUTE;
    expect(await alarm(id)).toBe(true);
    expect((await wakes(id))[0]?.ranAt).not.toBeNull();
  });

  it("looks once more just before the deadline, not past it", async () => {
    const id = await open();
    const { openedAt, deadline } = await activityRow(id);
    // Due long ago and 40 s left: a minute on would be too late.
    ahead = deadline - openedAt - 40_000;
    const controls = (allowed: number) =>
      env.DB.prepare(
        "UPDATE platform_controls SET allow_real_claim = ?, version = version + 1 WHERE id = 'global'",
      )
        .bind(allowed)
        .run();
    await controls(0);
    await within(id, { ...bindings, APP_ENV: "production" } as ApiBindings);
    expect(await alarm(id)).toBe(true);
    expect((await wakes(id))[0]).toMatchObject({ tries: 0, ranAt: null });
    const left = deadline - ((await alarmAt(id)) ?? 0);
    expect(left).toBeGreaterThan(5_000);
    expect(left).toBeLessThanOrEqual(10_000);
    await controls(1);
    await within(id, bindings);
    ahead += 31_000;
    expect(await alarm(id)).toBe(true);
    expect((await wakes(id))[0]?.ranAt).not.toBeNull();
  });

  it("lets go of it past the deadline, and does not wake for it again", async () => {
    const id = await open();
    const { openedAt, deadline } = await activityRow(id);
    ahead = deadline - openedAt + 5_000;
    expect(await alarm(id)).toBe(true);
    expect(await wakes(id)).toMatchObject([{ ranAt: null, tries: 0 }]);
    expect(await alarmAt(id)).toBeNull();
  });
});

// As a judgment's (code-network.test.ts): through the gateway, and kept.
describe("asking what came out (联网, §1)", () => {
  const API = "https://api.example.com/draw/";
  const DRAW = {
    network: API,
    wake: `const response = await fetch("${API}now", { method: "POST", body: JSON.stringify(players.length) });
  const { winner, add } = await response.json();
  return { state: { status: response.status }, others: [{ id: winner, add, message: "中了" }], end: true };`,
  };
  const DRAWN = JSON.stringify({
    tests: [
      {
        name: "开奖",
        now: "2026-10-24T12:00:00+08:00",
        wakeAt: "2026-10-24T12:02:00+08:00",
        steps: [
          { who: "a", input: "add 10", expect: { pending: 10 } },
          {
            wake: true,
            fetch: [
              {
                url: `${API}now`,
                method: "POST",
                json: { winner: 10001, add: 5 },
              },
            ],
            expect: {
              people: { a: { settled: 15, message: "中了" } },
              end: true,
            },
          },
        ],
      },
    ],
  });
  const internet = globalThis.fetch;
  let outside: {
    method: string;
    url: string;
    body: string;
    from: string | null;
  }[] = [];
  let answer: () => Response | Promise<Response>;

  beforeEach(async () => {
    await judgeSettings({ enabled: 1, network_enabled: 1 });
    outside = [];
    answer = () => new Response("", { status: 500 });
    globalThis.fetch = (async (
      input: RequestInfo | URL,
      init?: RequestInit,
    ) => {
      const request = new Request(input, init);
      if (!request.url.startsWith(API)) return internet(input, init);
      outside.push({
        method: request.method,
        url: request.url,
        body: await request.clone().text(),
        from: request.headers.get("x-hb-hongbao"),
      });
      return answer();
    }) as typeof fetch;
  });
  afterEach(() => {
    globalThis.fetch = internet;
  });
  const draw = (wake = DRAW.wake, tests = TESTS) =>
    open({ ...DRAW, wake }, {}, "1.00", tests);
  const usage = (id: string) =>
    env.DB.prepare(
      "SELECT SUM(fetches) AS fetches, SUM(tries) AS tries, MIN(networked) AS networked, COUNT(*) AS days FROM judge_usage WHERE activity_id = ? AND networked = 1",
    )
      .bind(id)
      .first();

  it("asks its address by the alarm, pays by the answer, and keeps both for a replay", async () => {
    const id = await draw(DRAW.wake, DRAWN);
    const [one, two] = [await actor(), await actor()];
    await send(id, one, "add 10");
    await send(id, two, "add 20");
    const winner = Number(
      await env.DB.prepare("SELECT external_id AS id FROM users WHERE id = ?")
        .bind(two.id)
        .first("id"),
    );
    answer = () => Response.json({ winner, add: 7 }, { status: 201 });
    ahead = 2 * MINUTE + 5;
    await alarm(id);
    expect(outside).toEqual([
      { method: "POST", url: `${API}now`, body: "2", from: id },
    ]);
    expect(await wakes(id)).toMatchObject([{ n: 1, ends: 1, tries: 0 }]);
    expect(await part(id, one)).toMatchObject({ settled: 10 });
    expect(await part(id, two)).toMatchObject({ settled: 27 });
    const kept = await env.DB.prepare(
      "SELECT fetches_ciphertext AS f FROM judge_wakes WHERE activity_id = ?",
    )
      .bind(id)
      .first<string>("f");
    expect(kept).toBeTruthy();
    expect(kept).not.toContain("winner");
    const records = await judgeRecords(bindings, id, author.id);
    expect(records.wakes).toMatchObject([
      {
        n: 1,
        answer: { state: { status: 201 }, end: true },
        fetches: [
          {
            method: "POST",
            url: `${API}now`,
            body: "2",
            status: 201,
            response: JSON.stringify({ winner, add: 7 }),
          },
        ],
      },
    ]);
    expect(await usage(id)).toMatchObject({ networked: 1, fetches: 1 });
    // What it asked is as fixed as what it answered.
    await expect(
      env.DB.prepare(
        "UPDATE judge_wakes SET fetches_ciphertext = 'x', notified_at = COALESCE(notified_at, 1) WHERE activity_id = ?",
      )
        .bind(id)
        .run(),
    ).rejects.toThrow("immutable_judge_wake");
  });

  it("tries one that failed after asking five more times in the same sandbox, then pauses", async () => {
    const id = await draw();
    await send(id, await actor(), "add 10");
    ahead = 2 * MINUTE + 5;
    // Through its object, which alone has the gateway; past each wait.
    for (let tries = 1; tries <= 5; tries += 1) {
      await alarm(id);
      expect(await wakes(id)).toMatchObject([
        { tries, ranAt: null, failure: null },
      ]);
      expect(await code(id)).toMatchObject({ pausedAt: null, sandbox: 0 });
      ahead += 5 * MINUTE;
    }
    expect(outside).toHaveLength(5);
    await alarm(id);
    expect(outside).toHaveLength(6);
    expect(await wakes(id)).toMatchObject([
      { tries: 6, ranAt: null, failure: "threw" },
    ]);
    expect((await code(id))?.pausedAt).not.toBeNull();
    expect(await usage(id)).toMatchObject({ fetches: 6 });
  });

  it("goes on with the answer once the address gives one", async () => {
    const id = await draw(
      `const response = await fetch("${API}now");
  return { state: await response.json(), others: [{ id: id(0), add: 3 }] };`,
    );
    const person = await actor();
    await send(id, person, "add 10");
    ahead = 2 * MINUTE + 5;
    await alarm(id);
    expect(await wakes(id)).toMatchObject([{ tries: 1, ranAt: null }]);
    answer = () => Response.json({ out: 6 });
    ahead += MINUTE;
    await alarm(id);
    expect(await wakes(id)).toMatchObject([
      { tries: 1, ranAt: expect.any(Number), failure: null },
    ]);
    expect(await part(id, person)).toMatchObject({ pending: 13 });
    // Only what the run that counted asked.
    const records = await judgeRecords(bindings, id, author.id);
    expect(records.wakes?.[0]?.fetches).toMatchObject([
      { status: 200, response: JSON.stringify({ out: 6 }) },
    ]);
  });

  it("lets the code catch it and come back later", async () => {
    const id =
      await draw(`try { await fetch("${API}now"); throw new Error("没开"); }
  catch { return { wakeAt: now + 60_000 }; }`);
    await send(id, await actor(), "add 10");
    ahead = 2 * MINUTE + 5;
    await alarm(id);
    const [first, second] = await wakes(id);
    expect(first).toMatchObject({ n: 1, tries: 0, failure: null });
    expect(second).toMatchObject({
      n: 2,
      dueAt: (first?.ranAt ?? 0) + MINUTE,
      ranAt: null,
    });
  });

  it("pauses at once one that throws before asking anything, or asks off its list", async () => {
    for (const wake of [
      `throw new Error("算不出来");`,
      `await fetch("https://api.example.com/other");`,
    ]) {
      const id = await draw(wake);
      await send(id, await actor(), "add 10");
      ahead = 2 * MINUTE + 5;
      await alarm(id);
      expect(await wakes(id)).toMatchObject([{ tries: 1, failure: "threw" }]);
      expect((await code(id))?.pausedAt).not.toBeNull();
      ahead = 0;
    }
    expect(outside).toHaveLength(0);
  });

  it("counts nothing when the gateway itself failed, or there is none", async () => {
    const id = await draw(`return { state: "没联网" };`);
    ahead = 2 * MINUTE + 5;
    expect(await runWake(bindings, id)).toEqual({ kind: "retry" });
    const ended = vi.fn();
    expect(
      await runWake(bindings, id, {
        network: {
          start: () => {
            const session = new NetworkSession();
            const begun = session.begin();
            if ("index" in begun) session.fail(begun.index);
            return session;
          },
          end: ended,
          outbound: () => null as unknown as Fetcher,
          waiting: () => 0,
        },
      }),
    ).toEqual({ kind: "retry" });
    expect(ended).toHaveBeenCalledTimes(1);
    expect(await wakes(id)).toMatchObject([
      { tries: 0, ranAt: null, failure: null },
    ]);
  });
});

describe("the 5-minute sweep (§2.5)", () => {
  it("wakes one whose alarm was lost, and drops what an ended 红包 waited for", async () => {
    // Its time long past and its object told nothing of it.
    const lost = await open({ setup: "notices: 0" });
    await env.DB.prepare(
      "INSERT INTO judge_wakes (activity_id, n, due_at, created_at) VALUES (?, 1, ?, ?)",
    )
      .bind(lost, Date.now() - MINUTE, Date.now() - 3 * MINUTE)
      .run();
    expect(await alarmAt(lost)).toBeNull();
    const over = await open();
    const managed = await getManagedActivity(bindings, over, author.id);
    await endActivity(bindings, over, author.id, managed.version);
    expect(await wakes(over)).toHaveLength(1);
    await sweepActivityLifecycle(bindings);
    expect(await wakes(over)).toEqual([]);
    // Armed for its time, which has passed: the alarm goes off at once.
    await vi.waitFor(
      async () => expect((await wakes(lost))[0]?.ranAt).not.toBeNull(),
      { timeout: 10_000 },
    );
  });

  it("sets the lost alarm of one due before the next sweep, so it runs on time", async () => {
    const id = await open();
    const due = (await wakes(id))[0]?.dueAt;
    await runInDurableObject(object(id), async (_instance, state) => {
      await state.storage.put("activityAlarm", 0);
      await state.storage.deleteAlarm();
    });
    await sweepActivityLifecycle(bindings);
    expect(await alarmAt(id)).toBe(due);
    expect((await wakes(id))[0]?.ranAt).toBeNull();
  });
});

describe("加注 beside it (§2.7)", () => {
  it("lets one that is due run first", async () => {
    const id = await open();
    const raiser = await actor();
    await give(admin, raiser, "10.00");
    ahead = 2 * MINUTE + 5;
    // Its alarm not in yet.
    await runInDurableObject(object(id), async (_instance, state) => {
      await state.storage.deleteAlarm();
    });
    const response = await post(raiser, `/api/activities/${id}/raises`, {
      requestId: crypto.randomUUID(),
      kind: "amount",
      amount: "1.00",
    });
    expect(response.status, await response.clone().text()).toBe(200);
    const [ran] = await wakes(id);
    const raisedAt = await env.DB.prepare(
      "SELECT created_at AS at FROM activity_raises WHERE activity_id = ?",
    )
      .bind(id)
      .first<number>("at");
    expect(ran?.ranAt).not.toBeNull();
    expect(raisedAt).toBeGreaterThanOrEqual(ran?.ranAt ?? Infinity);
  });

  it("in line before its time and not reached by then, goes after it and those in time behind it", async () => {
    const id = await open({
      wake: "return { state: { saw: players.length } };",
    });
    const [person, raiser] = [await actor(), await actor()];
    await give(admin, raiser, "10.00");
    const due = (await wakes(id))[0]?.dueAt ?? 0;
    // The database's clock goes along with the one here.
    const DB = new Proxy(env.DB, {
      get(target, key) {
        if (key === "prepare")
          return (sql: string) =>
            target.prepare(
              sql.replaceAll(
                "julianday('now')",
                `julianday('now','+${(ahead / 1000).toFixed(3)} seconds')`,
              ),
            );
        const value = Reflect.get(target, key);
        return typeof value === "function" ? value.bind(target) : value;
      },
    });
    await within(id, { ...bindings, DB } as ApiBindings);
    const said = await runInDurableObject(object(id), async (instance) => {
      const inside = instance as unknown as {
        serialize(action: () => Promise<void>): Promise<void>;
        raiseInLine(id: string, input: unknown): Promise<Response>;
        claimCode(
          id: string,
          userId: string,
          input: unknown,
          humanVerified: boolean,
        ): Promise<Response>;
        alarm(): Promise<void>;
      };
      const soon = () => new Promise((resolve) => setTimeout(resolve, 300));
      let go: () => void = () => {};
      const held = inside.serialize(
        () =>
          new Promise<void>((resolve) => {
            go = resolve;
          }),
      );
      const raised = inside.raiseInLine(id, {
        userId: raiser.id,
        requestId: crypto.randomUUID(),
        kind: "amount",
        amount: "1.00",
      });
      await soon();
      const claimed = inside.claimCode(
        id,
        person.id,
        {
          submissionId: crypto.randomUUID(),
          participationMode: "code",
          input: "几点",
        },
        false,
      );
      await soon();
      ahead = 2 * MINUTE + 5;
      const run = inside.alarm();
      await soon();
      go();
      await Promise.all([held, run]);
      expect((await raised).status).toBe(200);
      return ((await (await claimed).json()) as { message?: string }).message;
    });
    expect(Number(said)).toBeLessThan(due);
    const [ran] = await wakes(id);
    expect(ran).toMatchObject({ judgedBefore: 1 });
    expect(
      await env.DB.prepare(
        "SELECT created_at AS at FROM activity_raises WHERE activity_id = ?",
      )
        .bind(id)
        .first<number>("at"),
    ).toBeGreaterThanOrEqual(ran?.ranAt ?? Infinity);
  });

  it("comes after the last run, and the next run after it, both in the pool a replay counts", async () => {
    const id = await open({
      wake: `return { state: { total: hongbao.total, raised: hongbao.raised }, wakeAt: now + 60000 };`,
    });
    const helper = await actor();
    await give(admin, helper, "10.00");
    ahead = 2 * MINUTE + 5;
    await alarm(id);
    const [ran] = await wakes(id);
    // The database's clock is behind this one's: the 加注 is told after it.
    const raised = await raiseActivity(bindings, id, helper.id, {
      requestId: crypto.randomUUID(),
      kind: "amount",
      amount: "2.00",
    });
    expect(raised.added).toBeTruthy();
    const at = await env.DB.prepare(
      "SELECT created_at FROM activity_raises WHERE activity_id = ?",
    )
      .bind(id)
      .first<number>("created_at");
    expect(at).toBeGreaterThan(ran?.ranAt ?? Infinity);
    ahead += MINUTE + 5;
    await alarm(id);
    const records = await judgeRecords(bindings, id, author.id);
    expect(records.wakes?.map((wake) => wake.answer.state)).toEqual([
      { total: 100, raised: 0 },
      { total: 300, raised: 200 },
    ]);
    expect(
      givenOf(records).flatMap((given) =>
        "wake" in given ? [given.input.hongbao.total] : [],
      ),
    ).toEqual([100, 300]);
  });
});

describe("the records (§3)", () => {
  it("has them in the 时间线, one person's record and 我的提交, each in its place", async () => {
    const id = await open({
      wake: `return { others: [{ id: id(0), add: 5, message: "加给你", notify: true }, { id: id(1), message: "看着", last: true }], wakeAt: now + 60000 };`,
    });
    const [first, second] = [await actor(), await actor()];
    await send(id, first, "add 10");
    await send(id, second, "add 20");
    ahead = 2 * MINUTE + 5;
    await alarm(id);
    // Told by 微通知: counted off the notice's own key.
    await env.DB.prepare(`INSERT OR IGNORE INTO notifications (id, user_id, kind, dedupe_key, subject, body, status, created_at, updated_at)
      VALUES (?, ?, 'judge_wake', ?, '到点', '加给你', 'sent', ?, ?)`)
      .bind(
        crypto.randomUUID(),
        first.id,
        `judge:${id}:${first.id}:1`,
        Date.now(),
        Date.now(),
      )
      .run();
    await send(id, first, "add 1");
    ahead += MINUTE + 5;
    await alarm(id);
    const kinds = (rows: JudgeRecordRow[] | undefined) =>
      rows?.map((row) =>
        row.kind === "wake" ? `wake ${row.n}` : `${row.kind}`,
      );
    const timeline = await judgeTimeline(bindings, id, author.id, "all", null);
    expect(kinds(timeline?.items)).toEqual([
      "wake 2",
      "judged",
      "wake 1",
      "judged",
      "judged",
    ]);
    expect(timeline?.items[2]).toMatchObject({
      kind: "wake",
      n: 1,
      people: 1,
      notified: 1,
      others: [{ moved: { added: "0.05", pending: "0.15", settled: false } }],
    });
    expect(timeline?.nextCursor).toBeNull();
    expect(await judgeRecordFacts(bindings, id, author.id)).toMatchObject({
      judged: 3,
      failed: 0,
      wakes: 2,
    });
    expect(
      kinds(
        (await judgeTimeline(bindings, id, author.id, "added", null))?.items,
      ),
    ).toEqual(["judged", "judged", "judged"]);
    const person = await judgePerson(bindings, id, author.id, second.id, null);
    expect(person?.items).toMatchObject([
      { kind: "judged", attempt: 1 },
      { kind: "wake", n: 1, message: "看着" },
      { kind: "wake", n: 2, message: "看着" },
    ]);
    expect(person?.items[1]).not.toHaveProperty("moved");
    expect(person?.items[1]).not.toHaveProperty("others");
    expect(
      (await judgePerson(bindings, id, author.id, first.id, null))?.items,
    ).toMatchObject([
      { kind: "judged", moved: { pending: "0.10" } },
      {
        kind: "wake",
        n: 1,
        message: "加给你",
        moved: { added: "0.05", pending: "0.15", settled: false },
      },
      { kind: "judged", moved: { pending: "0.16" } },
      { kind: "wake", n: 2, moved: { pending: "0.21" } },
    ]);
    const mine = await myJudgments(bindings, id, first.id, null);
    expect(mine).toMatchObject({ total: 4, attempts: 2, nextCursor: null });
    expect(mine.items).toMatchObject([
      { wake: true, attempt: 2, message: "加给你", moved: { pending: "0.21" } },
      { attempt: 2, input: "add 1" },
      { wake: true, attempt: 1, moved: { added: "0.05", pending: "0.15" } },
      { attempt: 1, input: "add 10" },
    ]);
    const watched = await myJudgments(bindings, id, second.id, null);
    expect(watched.items[0]).toEqual({
      wake: true,
      attempt: 2,
      at: expect.any(String),
      message: "看着",
    });
    const { wakes: records } = await judgeRecords(bindings, id, author.id);
    expect(records?.[0]?.answer.others).toEqual([
      { id: Number(first.externalId), add: 5, message: "加给你", notify: true },
      { id: Number(second.externalId), message: "看着", last: true },
    ]);
  });

  it("gives each in their own part what a 到点执行 last told them, until they submit again", async () => {
    const id = await open({
      wake: `const n = (state.n ?? 0) + 1;
      return {
        state: { n },
        others: [{ id: id(0), add: 1, ...(n === 2 ? {} : { message: "第" + n + "次" }) }, ...(n === 1 ? [{ id: id(1), message: "你出局了" }] : [])],
        ...(n < 3 ? { wakeAt: now + 60000 } : { end: true }),
      };`,
    });
    const [playing, out, stranger] = [
      await actor(),
      await actor(),
      await actor(),
    ];
    const said = async (person: Actor) => {
      const response = await app.request(
        `${origin}/api/activities/${id}/participation`,
        { headers: { Cookie: person.cookie } },
        bindings,
      );
      expect(response.status).toBe(200);
      const { standing } =
        (await response.json()) as ActivityParticipationResponse;
      return standing && (standing.said ?? "没有");
    };
    await send(id, playing, "add 10");
    await send(id, out, "add 20");
    expect(await said(playing)).toBe("没有");
    expect(await said(stranger)).toBeUndefined();
    ahead = 2 * MINUTE + 5;
    await alarm(id);
    expect(await said(playing)).toBe("第1次");
    expect(await said(out)).toBe("你出局了");
    // Judged at the very time it ran, and after it: theirs is newer.
    const [ran] = await wakes(id);
    const [item] = await queued([[playing, "add 1"]], ran?.ranAt ?? 0);
    await judgeBatch(bindings, id, item ? [item] : []);
    expect(await said(playing)).toBe("没有");
    expect(await said(out)).toBe("你出局了");
    // Moved without a word: nothing newer is said.
    ahead += MINUTE + 5;
    await alarm(id);
    expect(await wakes(id)).toHaveLength(3);
    expect(await said(playing)).toBe("没有");
    ahead += MINUTE + 5;
    await alarm(id);
    // Over, and settled: still what they were told last.
    expect(await said(playing)).toBe("第3次");
    expect(await said(out)).toBe("你出局了");
  });

  it("turns their pages past twenty, none lost and none twice", async () => {
    const id = await open({
      wake: `return { others: [{ id: id(0), message: "第" + (state.count ?? 1) }], state: { count: (state.count ?? 1) + 1 }, wakeAt: now };`,
    });
    const person = await actor();
    await send(id, person, "add 1");
    const total = 24;
    for (let n = 1; n <= total; n += 1) {
      ahead += (n === 1 ? 2 : 1) * MINUTE + 5;
      expect(await runWake(bindings, id)).toMatchObject({ kind: "ran", n });
    }
    const pages = async (
      page: (
        cursor: string | null,
      ) => Promise<{ items: unknown[]; nextCursor: string | null } | null>,
    ) => {
      const seen: unknown[] = [];
      let cursor: string | null = null;
      do {
        const found: { items: unknown[]; nextCursor: string | null } | null =
          await page(cursor);
        seen.push(...(found?.items ?? []));
        cursor = found?.nextCursor ?? null;
      } while (cursor);
      return seen as { n?: number; attempt?: number; wake?: true }[];
    };
    const up = Array.from({ length: total }, (_, index) => index + 1);
    const down = [...up].reverse();
    const timeline = await pages((cursor) =>
      judgeTimeline(bindings, id, author.id, "all", cursor),
    );
    expect(timeline.map((row) => row.n)).toEqual([...down, undefined]);
    const theirs = await pages((cursor) =>
      judgePerson(bindings, id, author.id, person.id, cursor),
    );
    expect(theirs.map((row) => row.n)).toEqual([undefined, ...up]);
    const mine = await pages((cursor) =>
      myJudgments(
        bindings,
        id,
        person.id,
        cursor === null ? null : myJudgmentCursor(cursor),
      ),
    );
    expect(mine.map((row) => (row.wake ? row.attempt : 0))).toEqual([
      ...down,
      0,
    ]);
  }, 60_000);
});

describe("三方积分 (points/judge.ts)", () => {
  it("counts in the 最小单位 both ways", () => {
    const unit = judgeUnitOf({
      funding: "points",
      config: JSON.stringify({
        points: { name: "豆", unit: "豆", step: 100, host: "x.example.com" },
      }),
    });
    const input = wakeForJudge(
      {
        hongbao: {
          total: 5000,
          raised: 0,
          count: 50,
          minEach: 1,
          remaining: 5000,
          remainingCount: 50,
          unclaimed: 4700,
        },
        players: [{ pending: 300 }],
      },
      unit,
    );
    expect(input).toMatchObject({
      hongbao: { total: 50, unclaimed: 47, unit: "豆", step: "1" },
      players: [{ pending: 3 }],
    });
    expect(minorFromJudge(-3, unit)).toBe(-300);
    expect(minorFromJudge(Number.MAX_SAFE_INTEGER, unit)).toBeNull();
    const reading = { add: 2, others: [{ id: 7, add: -3 }] };
    expect(readingFromJudge(reading, unit)).toEqual({
      add: 200,
      others: [{ id: 7, add: -300 }],
    });
    // A fault of the code's, not of the site's: counted, and its sender told.
    const add = Number.MAX_SAFE_INTEGER;
    expect(readingFromJudge({ ...reading, add }, unit)).toEqual({
      error: { kind: "invalid", detail: "add 太大" },
    });
    expect(
      readingFromJudge({ add: 1, others: [{ id: 7, add }] }, unit),
    ).toEqual({
      error: { kind: "invalid", detail: "others 第 1 项（7）的 add 太大" },
    });
  });
});

/** Judged as the Durable Object queues them, by hand. */
async function queued(
  people: [Actor, string][],
  arrivedAt = Date.now(),
): Promise<QueuedJudgment[]> {
  const items: QueuedJudgment[] = [];
  for (const [person, input] of people) {
    await advanceAttemptCooldown(env.DB, person.id);
    items.push({
      userId: person.id,
      input: {
        submissionId: crypto.randomUUID(),
        participationMode: "code",
        input,
      },
      fingerprint: "f".repeat(64),
      admission: { testPermission: true, realActivityPermitted: true },
      humanVerified: false,
      arrivedAt,
    });
  }
  return items;
}

describe("500 people in one 到点执行", () => {
  it("moves, tells and notes them all in a handful of statements", async () => {
    const id = await open(
      {
        wake: `return {
          others: players.map((player, index) => ({ id: player.id, add: index % 2 ? 3 : -2, message: "第" + index + "位" + "字".repeat(190), notify: true })),
          wakeAt: now + 60000,
        };`,
      },
      {},
      "20.00",
    );
    const now = Date.now();
    const people = Array.from({ length: 500 }, (_, index) => ({
      id: crypto.randomUUID(),
      externalId: String(20_000_000 + index),
    }));
    await env.DB.prepare(`INSERT INTO users (id, external_id, username, display_name, trust_level, created_at, updated_at)
      SELECT json_extract(value, '$.id'), json_extract(value, '$.externalId'), 'many_' || key, '第' || key, 2, ?1, ?1
      FROM json_each(?2)`)
      .bind(now, JSON.stringify(people))
      .run();
    for (let start = 0; start < people.length; start += 10) {
      const batch = people
        .slice(start, start + 10)
        .map((person): [Actor, string] => [
          { ...person, cookie: "", csrf: "" },
          "add 2",
        ]);
      const outcomes = await judgeBatch(bindings, id, await queued(batch, now));
      expect(outcomes.every((outcome) => "result" in outcome)).toBe(true);
    }
    ahead = 2 * MINUTE + 5;
    const log = { prepared: 0, batches: [] as number[], longest: 0, ms: 0 };
    const db = new Proxy(env.DB, {
      get(target, key) {
        if (key === "prepare")
          return (sql: string) => {
            log.prepared += 1;
            log.longest = Math.max(log.longest, sql.length);
            return target.prepare(sql);
          };
        if (key === "batch")
          return async (list: D1PreparedStatement[]) => {
            log.batches.push(list.length);
            const started = performance.now();
            const done = await target.batch(list);
            log.ms = Math.max(log.ms, performance.now() - started);
            return done;
          };
        const value = Reflect.get(target, key);
        return typeof value === "function" ? value.bind(target) : value;
      },
    });
    const started = performance.now();
    expect(await runWake({ ...bindings, DB: db }, id)).toMatchObject({
      kind: "ran",
      n: 1,
    });
    const ms = performance.now() - started;
    console.log(
      `500 人的定时更新：共 ${Math.round(ms)} ms，写入 ${Math.round(log.ms)} ms，写入一批 ${log.batches.join("、")} 条，共准备 ${log.prepared} 条，最长 ${log.longest} 字符`,
    );
    expect(Math.max(...log.batches)).toBeLessThanOrEqual(8);
    expect(log.longest).toBeLessThan(100_000);
    const moved = await env.DB.prepare(
      "SELECT COUNT(*) AS count, SUM(pending_minor) AS pending FROM code_judge_people WHERE activity_id = ?",
    )
      .bind(id)
      .first<{ count: number; pending: number }>();
    expect(moved).toEqual({ count: 500, pending: 250 * 5 });
    expect(await code(id)).toMatchObject({ pending: 250 * 5 });
    expect(
      await env.DB.prepare(
        "SELECT COUNT(*) AS count FROM judge_wake_moves WHERE activity_id = ? AND notify = 1",
      )
        .bind(id)
        .first<number>("count"),
    ).toBe(500);
  }, 300_000);
});
