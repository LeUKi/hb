import { env, runInDurableObject } from "cloudflare:test";
import { afterEach, describe, expect, it, vi } from "vitest";
import { sweepActivityLifecycle } from "../src/activities/lifecycle";
import { getPublicActivity } from "../src/activities/service";
import { ActivityDO } from "../src/durable-objects";
import type { ApiBindings } from "../src/env";
import { sweepKeys } from "../src/judge/keys";
import { runWake } from "../src/judge/wake";
import { sweepPermits } from "../src/notices/mini";
import {
  ask,
  hold,
  letGo,
  listens,
  push,
  row,
  server,
} from "./backend-fixtures";
import { actor, bindings } from "./code-fixtures";
import {
  activityRow,
  admin,
  alarm,
  alarmAt,
  author,
  clock,
  code,
  hookStage,
  join,
  MINUTE,
  object,
  open,
  people,
  post,
  stateOf,
  submit,
  uid,
} from "./hook-fixtures";

// onHongbaoEnd (docs/judge-hooks-design.md §8): once a 红包 is over by its
// deadline or its sender, before anyone is settled.

hookStage();
afterEach(letGo);

const API = "https://mine.example.com/api/";
/**
 * Tests a judge.js with onHongbaoEnd has to have; `online`, how often it asks,
 * and whether it is to be asked again once that failed.
 */
const ending = (online?: { asks: number; again: boolean }) => {
  const end = (name: string, fetch?: Record<string, unknown>, expect = {}) => ({
    name,
    hook: "onHongbaoEnd",
    players: { 小明: {}, 小红: {} },
    ...(fetch
      ? { fetch: Array(online?.asks).fill({ url: `${API}end`, ...fetch }) }
      : {}),
    expect,
  });
  const again = online?.again ? { retryAfter: 30 } : {};
  return JSON.stringify({
    tests: online
      ? [
          end("结束", { json: { won: [] } }),
          end("连不上", { error: "timeout" }, again),
          end("后端出错", { status: 500 }, again),
        ]
      : [end("结束")],
  });
};
/** Opened with onHongbaoEnd doing `end`. */
const opened = (
  end: string,
  {
    online,
    more = "",
    total = "1.00",
    ...parts
  }: { online?: Parameters<typeof ending>[0]; total?: string } & NonNullable<
    Parameters<typeof open>[0]
  > = {},
) =>
  open(
    {
      open: "return { state: { joined: 0 }, notices: 2 };",
      ...parts,
      more: `${online ? `export const network = [{ url: ${JSON.stringify(API)}, only: ["onHongbaoEnd"] }];` : ""}
export ${online ? "async " : ""}function onHongbaoEnd({ now, reason, events, canRetry, players, state, hongbao }) { ${end} }
${more}`,
    },
    {},
    total,
    ending(online),
  );
const GIVES =
  "return { state: { reason, canRetry, events }, view: { summary: '完了' }, players: players.map(({ id }) => ({ id, add: 5, message: '发给你' })) };";
/** Asks its own server who won, again while it may. */
const ASKS = `try {
    const answer = await fetch("${API}end");
    if (!answer.ok) throw new Error("答了 " + answer.status);
    const { won } = await answer.json();
    return { state: { won }, players: won.map((id) => ({ id, add: 20 })) };
  } catch (error) {
    if (canRetry) return { retryAfter: 30 };
    return { state: { gaveUp: error.message } };
  }`;

const ASKED = { asks: 1, again: true };

/** What its server answers, and how often it was asked. */
function answers(answer: (asked: number) => Response | Promise<Response>) {
  const site = { asked: 0 };
  vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
    const url = input instanceof Request ? input.url : String(input);
    if (!url.startsWith(API)) throw new Error(`Unexpected ${url}`);
    site.asked += 1;
    const late = new Promise<never>((_resolve, reject) => {
      init?.signal?.addEventListener("abort", () =>
        reject(init.signal?.reason),
      );
    });
    return Promise.race([answer(site.asked), late]);
  });
  return site;
}
async function ends(id: string) {
  const version = await env.DB.prepare(
    "SELECT version FROM activities WHERE id = ?",
  )
    .bind(id)
    .first("version");
  const response = await post(author, `/api/me/activities/${id}/end`, {
    version,
  });
  expect(response.status).toBe(200);
}
/** Its deadline passed, and its object knows nothing of it. */
const pastDeadline = (id: string) =>
  env.DB.prepare("UPDATE activities SET deadline = ? WHERE id = ?")
    .bind(Date.now() - clock.ahead - 300, id)
    .run();
/** Its deadline comes `ms` from now (the database's clock is the machine's). */
async function toDeadline(id: string, ms = -300) {
  await env.DB.prepare("UPDATE activities SET deadline = ? WHERE id = ?")
    .bind(Date.now() - clock.ahead + ms, id)
    .run();
  await object(id).fetch(
    `https://activity.internal/internal/activities/${id}/refresh`,
    { method: "POST" },
  );
}
const runs = async (id: string) =>
  (
    await env.DB.prepare(
      "SELECT n, hook, due_at AS dueAt, ran_at AS ranAt, ends FROM judge_wakes WHERE activity_id = ? ORDER BY n",
    )
      .bind(id)
      .all<{ n: number; hook: string; dueAt: number; ranAt: number }>()
  ).results;
const failures = async (id: string) =>
  (
    await env.DB.prepare(
      "SELECT hook, kind, detail, paused FROM judge_run_failures WHERE activity_id = ?",
    )
      .bind(id)
      .all()
  ).results;
const amounts = async (id: string) =>
  (await people(id)).map(({ settled }) => settled);
/** Nobody settled yet, and it still is to run. */
async function waits(id: string) {
  expect((await activityRow(id)).endedAt).not.toBeNull();
  expect(await code(id)).toMatchObject({ settled_at: null, end_ran_at: null });
  for (const settled of await amounts(id)) expect(settled).toBeNull();
}
/**
 * Run and settled: by its alarm set off here, or by itself (it is due at
 * once, and the clock of alarms is the machine's).
 */
async function done(id: string, timeout = 5000) {
  await alarm(id);
  await vi.waitFor(
    async () =>
      expect(await code(id)).toMatchObject({
        settled_at: expect.any(Number),
        pending_minor: 0,
      }),
    { timeout },
  );
}
/** Run, and to be run again: when. */
async function again(id: string) {
  const before = (await code(id)).end_next_at;
  await alarm(id);
  await vi.waitFor(async () => {
    expect((await code(id)).end_next_at).not.toBe(before);
    expect(await alarmAt(id)).toBe((await code(id)).end_next_at);
  });
  await waits(id);
  return Number(await alarmAt(id));
}
const setEnv = (id: string, change: Partial<ApiBindings>) =>
  runInDurableObject(object(id), (instance) => {
    const held = instance as unknown as { env: ApiBindings };
    held.env = { ...held.env, ...change };
  });

describe("什么时候执行", () => {
  it("runs once its sender ended it, before anyone is settled, and pays what it wrote", async () => {
    const [one, two] = [await actor(), await actor()];
    const id = await opened(GIVES);
    await join(id, one);
    await join(id, two);
    await ends(id);
    const { endedAt } = await activityRow(id);
    // Over already, or settled by then: it is due at once, and may run first.
    expect(["ended", "already_claimed"]).toContain(
      (await submit(id, one, "add 5")).body.result,
    );
    await done(id);
    expect(await stateOf(id)).toEqual({
      reason: "sender",
      canRetry: true,
      events: [],
    });
    expect(await amounts(id)).toEqual([5, 5]);
    expect(await runs(id)).toMatchObject([
      { n: 1, hook: "onHongbaoEnd", dueAt: endedAt, ends: 0 },
    ]);
    expect(await code(id)).toMatchObject({
      end_ran_at: (await runs(id))[0]?.ranAt,
      view_summary: "完了",
      settling_run: null,
    });
    await done(id);
    // Once only, however often its alarm goes off.
    await alarm(id);
    expect(await runs(id)).toHaveLength(1);
    expect(await failures(id)).toEqual([]);
  });

  it("runs by itself at its deadline, on what is pending", async () => {
    const [one, two] = [await actor(), await actor()];
    const id = await opened(
      "return { state: reason, players: players.map(({ id, pending }) => ({ id, add: pending > 0 ? -4 : 9 })) };",
    );
    await join(id, one);
    await join(id, two);
    await submit(id, one, "add 10");
    expect(await alarmAt(id)).toBe((await activityRow(id)).deadline + 250);
    await toDeadline(id, 1500);
    expect(await alarmAt(id)).toBe((await activityRow(id)).deadline + 250);
    expect((await activityRow(id)).endedAt).toBeNull();
    await vi.waitFor(() => done(id), { timeout: 10_000 });
    expect(await activityRow(id)).toMatchObject({ endReason: "expired" });
    expect(await stateOf(id)).toBe("deadline");
    expect(await amounts(id)).toEqual([6, 9]);
    await done(id);
  });

  it("runs when the alarm was lost, by the 5-minute sweep", async () => {
    const user = await actor();
    const id = await opened(GIVES);
    await join(id, user);
    await pastDeadline(id);
    await runInDurableObject(object(id), async (_instance, state) => {
      await state.storage.deleteAll();
      await state.storage.deleteAlarm();
    });
    await sweepActivityLifecycle(bindings);
    await vi.waitFor(async () => expect(await amounts(id)).toEqual([5]), {
      timeout: 10_000,
    });
    expect(await runs(id)).toHaveLength(1);
    await done(id);
  });

  it("does not run once its code ended it, all of it is given, it is paused or stopped", async () => {
    const user = await actor();
    const over = async (go: (id: string) => Promise<unknown>) => {
      const id = await opened(GIVES, { does: ["mine({ add: 100 })"] });
      await join(id, user);
      await submit(id, user, "add 10");
      await go(id);
      await done(id);
      expect(await runs(id)).toEqual([]);
      expect((await code(id)).end_ran_at).toBeNull();
      return { ...(await activityRow(id)), amounts: await amounts(id) };
    };
    expect(await over((id) => submit(id, user, "end"))).toMatchObject({
      endReason: "judge",
      amounts: [10],
    });
    expect(await over((id) => submit(id, user, "add 90"))).toMatchObject({
      endReason: "exhausted",
      amounts: [100],
    });
    expect(
      await over(async (id) => {
        for (let n = 0; n < 5; n += 1) await submit(id, user, "boom");
        expect((await code(id)).paused_at).not.toBeNull();
        await toDeadline(id);
        await alarm(id);
      }),
    ).toMatchObject({ endReason: "expired", amounts: [10] });
    clock.ahead = 0;
    expect(await over(stopped)).toMatchObject({
      endReason: "stopped",
      amounts: [10],
    });
  });
});

const stopped = async (id: string) => {
  const response = await object(id).fetch(
    `https://activity.internal/internal/activities/${id}/stop`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ adminId: admin.id }),
    },
  );
  expect(response.status).toBe(200);
};

describe("后端答不上来", () => {
  it("asks again when its code says so, and pays by the answer that came", async () => {
    const user = await actor();
    const id = await opened(ASKS, { online: ASKED });
    await join(id, user);
    const site = answers((asked) =>
      asked < 3
        ? new Response("", { status: 500 })
        : Response.json({ won: [uid(user)] }),
    );
    await ends(id);
    for (let asked = 1; asked < 3; asked += 1) {
      const next = await again(id);
      expect(site.asked).toBe(asked);
      expect(next).toBeGreaterThan(Date.now() + 28_000);
      expect(next).toBeLessThanOrEqual(Date.now() + 30_000);
      clock.ahead += 31_000;
    }
    await done(id);
    expect(await amounts(id)).toEqual([20]);
    expect(await stateOf(id)).toEqual({ won: [uid(user)] });
    expect(await runs(id)).toHaveLength(1);
    expect(await failures(id)).toEqual([]);
    expect(
      await env.DB.prepare(
        "SELECT SUM(fetches) AS fetches, SUM(tries) AS tries FROM judge_usage WHERE activity_id = ? AND networked = 1",
      )
        .bind(id)
        .first(),
    ).toEqual({ fetches: 3, tries: 3 });
    await done(id);
  });

  it("may ask to wait for three minutes, then settles by what is pending", async () => {
    const user = await actor();
    const id = await opened(ASKS, { online: ASKED });
    await join(id, user);
    await submit(id, user, "add 7");
    answers(() => new Response("", { status: 500 }));
    await toDeadline(id);
    await again(id);
    clock.ahead += 3 * MINUTE;
    await done(id);
    expect(await stateOf(id)).toEqual({ gaveUp: "答了 500" });
    expect(await amounts(id)).toEqual([7]);
    await done(id);
  });

  it("leaves its code time to say something after two that never answer", async () => {
    const user = await actor();
    const id = await opened(
      `const told = [];
      for (let n = 0; n < 2; n += 1)
        try { const answer = await fetch("${API}end"); if (!answer.ok) throw new Error("答了 " + answer.status); }
        catch (error) { told.push(error.message); }
      return { state: told };`,
      { online: { asks: 2, again: false } },
    );
    await join(id, user);
    await submit(id, user, "add 7");
    const site = answers(() => new Promise<Response>(() => {}));
    await toDeadline(id);
    await done(id, 20_000);
    expect(site.asked).toBe(2);
    expect(await stateOf(id)).toEqual([
      expect.stringContaining("超时"),
      expect.stringContaining("超时"),
    ]);
    expect(await failures(id)).toEqual([]);
    expect(await amounts(id)).toEqual([7]);
  }, 30_000);
});

describe("执行不了", () => {
  it("settles at once by what is pending when its code fails, and says why", async () => {
    for (const [end, kind, words] of [
      ["throw new Error('炸了');", "threw", "炸了"],
      [
        "return { players: [{ id: 424242424, add: 1 }] };",
        "invalid",
        "424242424",
      ],
      [
        "return { players: [{ id: players[0].id, add: '多' }] };",
        "invalid",
        "add",
      ],
      ["return { timer: now + 60000 };", "invalid", "不会再有定时"],
    ] as const) {
      const user = await actor();
      const id = await opened(
        `if (players.every(({ pending }) => pending === 0)) return {}; ${end}`,
      );
      await join(id, user);
      await submit(id, user, "add 8");
      await toDeadline(id);
      await done(id);
      expect(await failures(id)).toEqual([
        {
          hook: "onHongbaoEnd",
          kind,
          detail: expect.stringContaining(words),
          paused: 0,
        },
      ]);
      expect(await runs(id)).toEqual([]);
      expect(await code(id)).toMatchObject({
        paused_at: null,
        end_ran_at: expect.any(Number),
      });
      expect(await amounts(id)).toEqual([8]);
      await done(id);
      clock.ahead = 0;
    }
  });

  it("is tried for ten minutes while the site itself fails, not its code", async () => {
    const user = await actor();
    const id = await opened(ASKS, { online: ASKED });
    await join(id, user);
    await submit(id, user, "add 7");
    await pastDeadline(id);
    // No gateway to ask through: no fault of the code's.
    expect(await runWake(bindings, id)).toEqual({ kind: "retry" });
    await waits(id);
    clock.ahead += 9 * MINUTE;
    expect(await runWake(bindings, id)).toEqual({ kind: "retry" });
    await waits(id);
    clock.ahead += MINUTE;
    expect(await runWake(bindings, id)).toEqual({ kind: "failed" });
    expect(await failures(id)).toMatchObject([
      {
        hook: "onHongbaoEnd",
        kind: "timeout",
        detail: expect.stringContaining("10 分钟"),
        paused: 0,
      },
    ]);
    expect(await amounts(id)).toEqual([7]);
    await done(id);
  });

  /** Its sandbox does `fault` in place of running it, `times` times over. */
  const faulty = (fault: () => Promise<Response>, times: number) => {
    const seen = { asked: 0, sandboxes: new Set<string>() };
    const LOADER = {
      get: (name: string, load: () => Promise<WorkerLoaderWorkerCode>) => ({
        getEntrypoint: (entry?: string, options?: object) => ({
          fetch: async (url: string, init: { body: string }) => {
            if (init.body.includes('"onHongbaoEnd"')) {
              seen.asked += 1;
              seen.sandboxes.add(name);
              if (seen.asked <= times) return fault();
            }
            return env.LOADER.get(name, load)
              .getEntrypoint(entry, options)
              .fetch(url, init as RequestInit);
          },
        }),
      }),
    } as unknown as WorkerLoader;
    return { seen, LOADER };
  };
  const outOfMemory = () =>
    Promise.reject<Response>(new Error("Worker exceeded memory limit."));

  it.each([
    ["memory", outOfMemory],
    ["time", () => new Promise<Response>(() => {})],
  ] as const)(
    "is run again in another sandbox once one is out of %s",
    async (_what, fault) => {
      const user = await actor();
      const id = await opened(GIVES);
      await join(id, user);
      const { LOADER, seen } = faulty(fault, 1);
      await pastDeadline(id);
      expect(await runWake({ ...bindings, LOADER }, id)).toEqual({
        kind: "retry",
      });
      await waits(id);
      expect(await runWake({ ...bindings, LOADER }, id)).toMatchObject({
        kind: "ran",
      });
      expect(seen.sandboxes.size).toBe(2);
      await done(id);
      expect(await amounts(id)).toEqual([5]);
      expect(await failures(id)).toEqual([]);
    },
    30_000,
  );

  it("is given up after ten minutes of running out of memory, and says so", async () => {
    const user = await actor();
    const id = await opened(GIVES);
    await join(id, user);
    await submit(id, user, "add 7");
    const site = { ...bindings, ...faulty(outOfMemory, 100) };
    await pastDeadline(id);
    expect(await runWake(site, id)).toEqual({ kind: "retry" });
    clock.ahead += 9 * MINUTE;
    expect(await runWake(site, id)).toEqual({ kind: "retry" });
    await waits(id);
    clock.ahead += MINUTE;
    expect(await runWake(site, id)).toEqual({ kind: "failed" });
    expect(await failures(id)).toMatchObject([
      { hook: "onHongbaoEnd", kind: "memory", paused: 0 },
    ]);
    await done(id);
    expect(await amounts(id)).toEqual([7]);
  });

  /**
   * Reading everyone's data (or `at`) takes its object down while `falls`,
   * and comes to nothing while `fails`.
   */
  function fallen() {
    const seen = {
      read: 0,
      falls: true,
      fails: false,
      at: "p.own_state_ciphertext AS ownState",
    };
    let ctx: DurableObjectState | null = null;
    const proto = ActivityDO.prototype as unknown as {
      alarm(): Promise<void>;
      ctx: DurableObjectState;
    };
    const wakes = proto.alarm;
    vi.spyOn(proto, "alarm").mockImplementation(function (this: typeof proto) {
      ctx = this.ctx;
      return wakes.call(this);
    });
    const db = Object.getPrototypeOf(env.DB) as D1Database;
    const prepare = db.prepare;
    vi.spyOn(db, "prepare").mockImplementation(function (
      this: D1Database,
      sql: string,
    ) {
      const real = prepare.call(this, sql);
      if (!sql.includes(seen.at)) return real;
      seen.read += 1;
      if (!seen.falls && !seen.fails) return real;
      const falls = () => {
        if (seen.fails)
          return Promise.reject(new Error("D1_ERROR: Network connection lost"));
        ctx?.abort("Durable Object's isolate exceeded its memory limit.");
        return new Promise<never>(() => {});
      };
      return {
        bind: () => ({ all: falls, run: falls }),
      } as unknown as D1PreparedStatement;
    });
    return seen;
  }
  /** The 5-minute sweep comes by, and the alarm that sets. */
  async function sweeps(id: string, minutes: number) {
    clock.ahead += minutes * MINUTE;
    await sweepActivityLifecycle(bindings).catch(() => {});
    await alarm(id).catch(() => {});
    await scheduler.wait(20);
  }

  it("is given up after ten minutes of taking its object down each time", async () => {
    const user = await actor();
    const id = await opened(GIVES);
    await join(id, user);
    await submit(id, user, "add 7");
    await pastDeadline(id);
    const seen = fallen();
    await sweeps(id, 0);
    await sweeps(id, 5);
    await sweeps(id, 4);
    expect(seen.read).toBeGreaterThanOrEqual(3);
    expect(await failures(id)).toEqual([]);
    await waits(id);
    // Past them it is tried in earnest once more.
    const { read } = seen;
    await sweeps(id, 2);
    expect(seen.read).toBe(read + 1);
    await sweeps(id, 5);
    await done(id);
    expect(seen.read).toBe(read + 1);
    expect(await failures(id)).toMatchObject([
      {
        hook: "onHongbaoEnd",
        kind: "memory",
        detail: expect.stringContaining("没能跑完"),
        paused: 0,
      },
    ]);
    expect(await amounts(id)).toEqual([7]);
  });

  it("runs however long its object was away, once it no longer falls", async () => {
    const user = await actor();
    const id = await opened(GIVES);
    await join(id, user);
    await submit(id, user, "add 7");
    await pastDeadline(id);
    const seen = fallen();
    for (const minutes of [0, 1, 1]) await sweeps(id, minutes);
    expect(seen.read).toBeGreaterThanOrEqual(3);
    await waits(id);
    seen.falls = false;
    await sweeps(id, 60);
    await done(id);
    expect(await failures(id)).toEqual([]);
    expect(await amounts(id)).toEqual([12]);
  });

  it("counts none of the runs lost before 维护模式, should the next be lost too", async () => {
    const user = await actor();
    const id = await opened(GIVES);
    await join(id, user);
    await submit(id, user, "add 7");
    await pastDeadline(id);
    const seen = fallen();
    for (const minutes of [0, 1, 1]) await sweeps(id, minutes);
    expect(seen.read).toBeGreaterThanOrEqual(3);
    await setEnv(id, { MAINTENANCE_MODE: "true" });
    clock.ahead += 30 * MINUTE;
    // The runtime tries an alarm that fell again: run by hand, it does not.
    await runInDurableObject(object(id), (_instance, state) =>
      state.storage.setAlarm(Date.now()),
    );
    await alarm(id);
    await setEnv(id, { MAINTENANCE_MODE: "false" });
    // Before it has written down that its time starts over.
    Object.assign(seen, { read: 0, at: "SET end_first_at = ?" });
    await sweeps(id, 0);
    expect(seen.read).toBe(1);
    seen.falls = false;
    await sweeps(id, 1);
    await done(id);
    expect(await failures(id)).toEqual([]);
    expect(await amounts(id)).toEqual([12]);
  });

  it("starts its ten minutes over after 维护模式, should the first after it be lost", async () => {
    const user = await actor();
    const id = await opened(GIVES);
    await join(id, user);
    await submit(id, user, "add 7");
    await pastDeadline(id);
    const seen = fallen();
    await sweeps(id, 0);
    await setEnv(id, { MAINTENANCE_MODE: "true" });
    clock.ahead += 30 * MINUTE;
    await runInDurableObject(object(id), (_instance, state) =>
      state.storage.setAlarm(Date.now()),
    );
    await alarm(id);
    await setEnv(id, { MAINTENANCE_MODE: "false" });
    // Before it has written down that its time starts over.
    Object.assign(seen, { read: 0, at: "SET end_first_at = " });
    await sweeps(id, 0);
    expect(seen.read).toBe(1);
    // The next comes to nothing for no fault of its code.
    const at = "p.own_state_ciphertext AS ownState";
    Object.assign(seen, { read: 0, falls: false, fails: true, at });
    await sweeps(id, 1);
    expect(seen.read).toBeGreaterThan(0);
    expect(await failures(id)).toEqual([]);
    seen.fails = false;
    await sweeps(id, 1);
    await done(id);
    expect(await failures(id)).toEqual([]);
    expect(await amounts(id)).toEqual([12]);
  });

  it("runs after 维护模式, whose time is not counted", async () => {
    const user = await actor();
    const id = await opened(ASKS, { online: ASKED });
    await join(id, user);
    await submit(id, user, "add 7");
    answers(() => new Response("", { status: 500 }));
    await toDeadline(id);
    await again(id);
    await setEnv(id, { MAINTENANCE_MODE: "true" });
    clock.ahead += 40 * MINUTE;
    await alarm(id);
    expect(await runs(id)).toEqual([]);
    await waits(id);
    await setEnv(id, { MAINTENANCE_MODE: "false" });
    // Its three minutes start over: it still may ask to wait.
    await again(id);
    expect(await failures(id)).toEqual([]);
    clock.ahead += MINUTE;
    answers(() => Response.json({ won: [uid(user)] }));
    await done(id);
    expect(await amounts(id)).toEqual([27]);
  });

  it("ends in 维护模式, and runs once that is over", async () => {
    const user = await actor();
    const id = await opened(GIVES);
    await join(id, user);
    await setEnv(id, { MAINTENANCE_MODE: "true" });
    await toDeadline(id);
    await alarm(id);
    expect(await runs(id)).toEqual([]);
    expect(await amounts(id)).toEqual([null]);
    await setEnv(id, { MAINTENANCE_MODE: "false" });
    clock.ahead += 20 * MINUTE;
    await done(id);
    expect(await amounts(id)).toEqual([5]);
    await done(id);
  });

  it("pays once when it was written and only the answer was lost", async () => {
    const [one, two] = [await actor(), await actor()];
    const id = await opened(GIVES);
    await join(id, one);
    await join(id, two);
    await pastDeadline(id);
    let lost = 0;
    const DB = new Proxy(env.DB, {
      get(target, key) {
        if (key === "batch")
          return async (statements: D1PreparedStatement[]) => {
            const answer = await target.batch(statements);
            if (lost === 0 && (await runs(id)).length === 1) {
              lost += 1;
              throw new Error("D1_ERROR: Network connection lost");
            }
            return answer;
          };
        const value = Reflect.get(target, key);
        return typeof value === "function" ? value.bind(target) : value;
      },
    });
    await runWake({ ...bindings, DB }, id);
    expect(lost).toBe(1);
    await alarm(id);
    expect(await runs(id)).toHaveLength(1);
    expect(await amounts(id)).toEqual([5, 5]);
    expect(await failures(id)).toEqual([]);
    await done(id);
  });

  it("is given up when the 站长 stops it while it waits", async () => {
    const user = await actor();
    const id = await opened(ASKS, { online: ASKED });
    await join(id, user);
    await submit(id, user, "add 7");
    answers(() => new Response("", { status: 500 }));
    await toDeadline(id);
    await again(id);
    await stopped(id);
    expect(await activityRow(id)).toMatchObject({ endReason: "expired" });
    expect(await code(id)).toMatchObject({
      stopped_at: expect.any(Number),
      end_ran_at: null,
    });
    await vi.waitFor(async () => expect(await amounts(id)).toEqual([7]));
    await done(id);
    clock.ahead += MINUTE;
    await alarm(id);
    expect(await runs(id)).toEqual([]);
    expect(
      await env.DB.prepare(
        "SELECT COUNT(*) AS n FROM notifications WHERE user_id = ? AND kind = 'hongbao_stopped'",
      )
        .bind(author.id)
        .first("n"),
    ).toBe(1);
  });
});

/** Permits are swept four times an hour. */
const QUARTER = Math.floor(Date.now() / (15 * MINUTE)) * 15 * MINUTE;

describe("等着的时候", () => {
  it("shows its seed and code to nobody, and keeps its 密钥 and 微通知, until it has run", async () => {
    const user = await actor();
    const id = await opened(ASKS, { online: ASKED });
    await join(id, user);
    await env.DB.batch([
      env.DB.prepare(
        "INSERT INTO activity_keys (activity_id, names, ciphertext, updated_at) VALUES (?, '[\"key\"]', 'x', ?)",
      ).bind(id, Date.now()),
      env.DB.prepare(
        "INSERT INTO mini_permits (id, user_id, token_hash, token_ciphertext, delivery_url, template, state, reserved_for, expires_at, created_at, updated_at) VALUES (?1, ?2, ?1, 'x', 'x', 'x', 'ready', ?3, ?4, ?5, ?6)",
      ).bind(
        id,
        user.id,
        `judge:${id}`,
        Date.now() + 30 * 24 * 60 * MINUTE,
        Date.now(),
        Date.now(),
      ),
    ]);
    const kept = async () => ({
      ...(await env.DB.prepare(
        "SELECT (SELECT COUNT(*) FROM activity_keys WHERE activity_id = ?1) AS keys, (SELECT reserved_for = 'judge:' || ?1 FROM mini_permits WHERE id = ?1) AS notice",
      )
        .bind(id)
        .first()),
      seed: (await getPublicActivity(bindings, id)).judge?.seed !== undefined,
      code: (await getPublicActivity(bindings, id)).judge?.code !== undefined,
    });
    answers((asked) =>
      asked === 1
        ? new Response("", { status: 500 })
        : Response.json({ won: [] }),
    );
    await toDeadline(id);
    await again(id);
    await sweepKeys(bindings, Date.now());
    await sweepPermits(bindings, QUARTER);
    expect(await kept()).toEqual({
      keys: 1,
      notice: 1,
      seed: false,
      code: false,
    });
    clock.ahead += 31_000;
    await done(id);
    await done(id);
    await sweepKeys(bindings, Date.now());
    await sweepPermits(bindings, QUARTER);
    expect(await kept()).toEqual({
      keys: 0,
      notice: 0,
      seed: true,
      code: true,
    });
  });

  it("is handed the events that came too late to run by themselves", async () => {
    const site = await server();
    const user = await actor();
    const id = await open(
      listens(
        site,
        {
          more: "export function onHongbaoEnd({ events, players }) { return { state: events, players: events.map(() => ({ id: players[0].id, add: 3 })) }; }",
        },
        "return { state: 'ran' };",
      ),
      {},
      "1.00",
      ending(),
    );
    await join(id, user);
    await hold(id, true);
    await push(site, id, { id: "a", type: "full", data: { mined: 3 } });
    await ends(id);
    expect(await ask(site, id, "a")).toMatchObject({
      status: 202,
      body: { status: "queued", message: expect.stringContaining("结束") },
    });
    await hold(id, false);
    await done(id);
    expect(await stateOf(id)).toEqual([
      {
        id: "a",
        type: "full",
        data: { mined: 3 },
        at: expect.any(Number),
      },
    ]);
    expect(await amounts(id)).toEqual([3]);
    expect(await ask(site, id, "a")).toMatchObject({
      status: 200,
      body: { status: "done", hongbao: { status: "ended" } },
    });
    expect(await row(id, "a")).toMatchObject({
      outcome: "done",
      run_n: 1,
      body_ciphertext: null,
    });
  });

  it.each([
    ["as it is read", "SELECT MAX(n) FROM judge_wakes"],
    ["as it is asked whether it may run", "run_bytes AS runBytes"],
  ])("is handed one its deadline came before %s", async (_when, sql) => {
    const site = await server();
    const user = await actor();
    const id = await open(
      listens(
        site,
        {
          more: "export function onHongbaoEnd({ events, players }) { return { players: events.map(() => ({ id: players[0].id, add: 60 })) }; }",
        },
        "return { players: [{ id: players[0].id, add: 60 }] };",
      ),
      {},
      "1.00",
      ending(),
    );
    await join(id, user);
    await hold(id, true);
    await push(site, id, { id: "a", type: "full" });
    await hold(id, false);
    const { deadline } = await activityRow(id);
    let passed = false;
    const DB = new Proxy(env.DB, {
      get(target, key) {
        if (key === "prepare")
          return (asked: string) => {
            if (!passed && asked.includes(sql)) {
              passed = true;
              clock.ahead += deadline - Date.now() + 1;
            }
            return target.prepare(asked);
          };
        const value = Reflect.get(target, key);
        return typeof value === "function" ? value.bind(target) : value;
      },
    });
    // Its end is next, and at once.
    expect(await runWake({ ...bindings, DB }, id)).toEqual({
      kind: "early",
      at: deadline,
    });
    expect(passed).toBe(true);
    clock.ahead = 0;
    await toDeadline(id);
    await done(id);
    expect(await amounts(id)).toEqual([60]);
    expect(await ask(site, id, "a")).toMatchObject({
      status: 200,
      body: { status: "done" },
    });
  });

  it("is not handed what a push of people's items had not come to, which says so", async () => {
    const site = await server();
    const [one, two] = [await actor(), await actor()];
    const id = await open(
      listens(site, {
        more: "export function onHongbaoEnd({ events }) { return { state: events }; }",
      }),
      {},
      "1.00",
      ending(),
    );
    await join(id, one);
    await join(id, two);
    await hold(id, true);
    await push(site, id, {
      id: "a",
      users: [one, two].map((user) => ({ id: uid(user), input: "add 3" })),
    });
    await ends(id);
    await hold(id, false);
    await done(id);
    expect(await stateOf(id)).toEqual([]);
    await vi.waitFor(async () => {
      await alarm(id);
      expect(await ask(site, id, "a")).toMatchObject({
        status: 200,
        body: { hongbao: { status: "ended" } },
      });
    });
    const { results } = (await ask(site, id, "a")).body;
    expect(results).toHaveLength(2);
    for (const { result } of results ?? []) expect(result).not.toBe("done");
  });
});

it("gives its pool to its players though its sender's own submissions failed", async () => {
  const [one, two] = [await actor(), await actor()];
  const id = await opened(
    "return { players: players.slice(0, 2).map(({ id }) => ({ id, add: 50 })) };",
  );
  for (const user of [one, two, author])
    expect((await join(id, user)).status).toBe(200);
  for (let n = 0; n < 5; n += 1)
    expect((await submit(id, author, "boom")).error?.code).toBe("JUDGE_FAILED");
  expect(await code(id)).toMatchObject({ failures_in_row: 0, paused_at: null });
  await ends(id);
  await done(id);
  expect(await amounts(id)).toEqual([50, 50, 0]);
});

it("has the database keep it to once, and to its place", async () => {
  const id = await opened(GIVES);
  await join(id, await actor());
  const set = (column: string) =>
    env.DB.prepare(
      `UPDATE activity_code SET ${column} = ? WHERE activity_id = ?`,
    )
      .bind(Date.now(), id)
      .run();
  const columns = ["end_first_at", "end_next_at", "end_ran_at"];
  for (const column of columns)
    await expect(set(column)).rejects.toThrow("invalid_activity_code");
  await ends(id);
  await done(id);
  for (const column of columns)
    await expect(set(column)).rejects.toThrow("invalid_activity_code");
});

it("tells it of six hundred people at once, and pays them page by page", async () => {
  const id = await opened(
    "return { players: players.map(({ id }, index) => ({ id, add: index === 0 ? 0 : 1, message: '发给你' })) };",
    { total: "10.00" },
  );
  for (let some = 0; some < 600; some += 60)
    await Promise.all(
      Array.from({ length: 60 }, async () =>
        expect((await join(id, await actor())).status).toBe(200),
      ),
    );
  await ends(id);
  await done(id, 60_000);
  expect(await runs(id)).toHaveLength(1);
  const settled = await amounts(id);
  expect(settled).toHaveLength(600);
  expect(settled.reduce<number>((sum, each) => sum + Number(each), 0)).toBe(
    599,
  );
  await done(id);
}, 120_000);
