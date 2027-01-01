import { env, runInDurableObject } from "cloudflare:test";
import {
  type NoticeSettingsView,
  REMINDERS_MAX,
  type RemindersView,
} from "@hb/contracts";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { app } from "../src/app";
import type { ApiBindings } from "../src/env";
import { nextDueSql, timerStatements } from "../src/judge/timers";
import { nextTold } from "../src/notices/judge";
import { sweepPermits } from "../src/notices/mini";
import { handleNoticeBatch } from "../src/notices/outbox";
import { runMaintenance } from "../src/scheduled";
import { encryptString } from "../src/security/crypto";
import { type Actor, actor, bindings, origin } from "./code-fixtures";
import {
  alarm,
  alarmAt,
  clock,
  hookStage,
  join,
  MINUTE,
  object,
  open,
  post,
  submit,
  timers,
} from "./hook-fixtures";

// Reminders (docs/judge-hooks-design.md §5): offered by the code, turned on
// by whom they are for with 微通知 set aside for them, and sent at their time.

hookStage();

const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

beforeEach(async () => {
  await switches(true);
});

const switches = (on: boolean, off: string[] = []) =>
  env.DB.prepare(
    "UPDATE mini_settings SET notices_on=?,kinds_off=? WHERE id='global'",
  )
    .bind(on ? 1 : 0, JSON.stringify(off))
    .run();

/** That many 微通知 of theirs for `label`, with so long left. */
async function fill(
  user: Actor,
  label: string,
  count: number,
  left = 25 * DAY,
) {
  const token = await encryptString(
    `token-${crypto.randomUUID()}`,
    env,
    `mini-permit:${user.id}`,
  );
  await env.DB.prepare(
    `WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i+1 FROM n WHERE i<?3)
     INSERT INTO mini_permits (id,user_id,token_hash,token_ciphertext,delivery_url,template,reserved_for,state,created_at,expires_at,updated_at)
     SELECT 'mp_'||lower(hex(randomblob(16))),?1,lower(hex(randomblob(32))),?6,'https://linux.do/mini-app-api/notification-deliveries','message',?2,'ready',?4,?5,?4 FROM n`,
  )
    .bind(user.id, label, count, Date.now(), Date.now() + left, token)
    .run();
}
const kept = async (user: Actor) =>
  Object.fromEntries(
    (
      await env.DB.prepare(
        "SELECT reserved_for AS label, COUNT(*) AS n FROM mini_permits WHERE user_id=? AND state='ready' GROUP BY 1",
      )
        .bind(user.id)
        .all<{ label: string; n: number }>()
    ).results.map(({ label, n }) => [label, n]),
  );

/** One that offers each who joins what `offers` says, JS of `at` (now). */
const offering = (
  offers: string,
  { does = [], ...more }: Parameters<typeof open>[0] = {},
  extra: Parameters<typeof open>[1] = {
    deadline: { mode: "duration", value: 20, unit: "days" },
  },
) =>
  open(
    {
      open: null,
      join: `const at = now; return { players: [{ id: player.id, reminders: ${offers} }] };`,
      does,
      ...more,
    },
    extra,
  );
const one = (key: string, at: string, title = "开打") =>
  `{ key: "${key}", at: ${at}, title: "${title}", message: "${title}啦" }`;

/** One each round, `r1` the first of them, as `n` of `i` has their order. */
const rounds = (count: number, n: string, every: number) =>
  `Array.from({ length: ${count} }, (_, i) => ${n}).map((n) => ({ key: "r" + n, at: at + n * ${every}, title: "第 " + n + " 回合", message: "快开始了" }))`;

async function ask<T>(user: Actor | null, path: string) {
  const response = await app.request(
    `${origin}/api${path}`,
    { headers: user ? { Cookie: user.cookie } : {} },
    bindings,
  );
  return (await response.json()) as T;
}
const read = (id: string, user: Actor | null, ...keys: string[]) =>
  ask<RemindersView>(
    user,
    `/activities/${id}/reminders?${keys.map((key) => `key=${key}`).join("&")}`,
  );
async function turn(
  id: string,
  user: Actor,
  keys: string | string[],
  body: Record<string, unknown> = { on: true },
) {
  const response = await app.request(
    `${origin}/api/activities/${id}/reminders`,
    {
      method: "PUT",
      headers: {
        Origin: origin,
        Cookie: user.cookie,
        "X-CSRF-Token": user.csrf,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ keys: [keys].flat(), ...body }),
    },
    bindings,
    {
      waitUntil: (promise: Promise<unknown>) => void waiting.push(promise),
      passThroughOnException: () => {},
    } as unknown as ExecutionContext,
  );
  await Promise.all(waiting.splice(0));
  return {
    status: response.status,
    ...((await response.json()) as RemindersView & {
      error?: { code: string };
    }),
  };
}
const waiting: Promise<unknown>[] = [];
const on = (view: RemindersView) =>
  view.reminders.filter((reminder) => reminder.on).map(({ key }) => key);

const notices = async (id: string) =>
  (
    await env.DB.prepare(
      "SELECT id, user_id AS userId, kind, subject, status, mini, dedupe_key AS key FROM notifications WHERE dedupe_key LIKE ? ORDER BY rowid",
    )
      .bind(`remind:${id}:%`)
      .all<
        Record<
          "id" | "userId" | "subject" | "status" | "mini" | "key" | "kind",
          string
        >
      >()
  ).results;

describe("a reminder (docs/judge-hooks-design.md §5)", () => {
  it("is theirs alone to see, soonest first, and off until they turn it on", async () => {
    const [user, other] = [await actor(), await actor()];
    const id = await offering(
      `[${one("b", "at + 7200000", "第二场")}, ${one("a", "at + 3600000", "第一场")}]`,
    );
    await join(id, user);
    const { reminders, ...rest } = await read(id, user);
    expect(rest).toEqual({});
    expect(reminders).toMatchObject([
      { key: "a", title: "第一场", message: "第一场啦", on: false },
      { key: "b", title: "第二场", on: false },
    ]);
    expect(reminders[0]?.at).toBe((await timers(id))[0]?.dueAt);
    for (const who of [null, other])
      expect(await read(id, who)).toEqual({ reminders: [] });
    // Nobody turned one on: no alarm for them, and nothing to be told of.
    expect((await alarmAt(id)) ?? Number.POSITIVE_INFINITY).toBeGreaterThan(
      Number(reminders[1]?.at),
    );
    expect(await turn(id, other, "a")).toMatchObject({
      status: 404,
      error: { code: "REMINDER_NOT_FOUND" },
    });
  });

  it("is one of up to 120, the soonest kept, and not read past by what runs next", async () => {
    const user = await actor();
    const id = await offering(rounds(130, "130 - i", HOUR));
    await join(id, user);
    const { reminders } = await read(id, user);
    expect(reminders.map(({ key }) => key)).toEqual(
      Array.from({ length: REMINDERS_MAX }, (_, i) => `r${i + 1}`),
    );
    await fill(user, `judge:${id}`, REMINDERS_MAX);
    const view = await turn(
      id,
      user,
      reminders.map(({ key }) => key),
    );
    expect(on(view)).toHaveLength(REMINDERS_MAX);
    const next = await env.DB.prepare(
      `SELECT ${nextDueSql("a.id")} AS at FROM activities a WHERE a.id=?`,
    )
      .bind(id)
      .all<{ at: number | null }>();
    expect(next.results).toEqual([{ at: null }]);
    expect(next.meta.rows_read).toBeLessThan(10);
  });

  it("is taken back from 500 people at a time without the others waiting for it", async () => {
    const id = await offering("[]");
    const many = JSON.stringify(
      Array.from({ length: 500 }, (_, person) => `${id}-${person}`),
    );
    await env.DB.batch([
      env.DB.prepare(`INSERT INTO users (id, external_id, username, display_name, created_at, updated_at)
        SELECT value, value, value, '多人', 0, 0 FROM json_each(?)`).bind(many),
      env.DB.prepare(`INSERT INTO code_judge_people (activity_id, user_id, judged, claimed, first_at, last_at)
        SELECT ?, value, 1, 0, 0, 0 FROM json_each(?)`).bind(id, many),
    ]);
    const at = Math.ceil(Date.now() / MINUTE) * MINUTE + HOUR;
    const write = (from: number) =>
      env.DB.batch(
        timerStatements(
          env,
          id,
          {
            people: Array.from({ length: 500 }, (_, person) => ({
              userId: `${id}-${person}`,
              timers: [],
              reminders: Array.from(
                { length: REMINDERS_MAX - from },
                (_, round) => ({
                  key: `r${from + round}`,
                  at: at + round * MINUTE,
                  title: "开打",
                  message: "快开始了",
                }),
              ),
            })),
          },
          Date.now(),
        ),
      );
    const half = REMINDERS_MAX / 2;
    await write(0);
    const [taken] = await write(half);
    expect(taken?.meta.changes).toBe(500 * half);
    // Each looked up, not looked for: a fifth of a second.
    expect(taken?.meta.duration).toBeLessThan(3_000);
    expect(
      await env.DB.prepare(
        "SELECT COUNT(*) AS n, COUNT(DISTINCT user_id) AS people, MIN(CAST(substr(key, 2) AS INTEGER)) AS first FROM judge_timers WHERE activity_id = ? AND kind = 'reminder'",
      )
        .bind(id)
        .first(),
    ).toEqual({ n: 500 * half, people: 500, first: half });
  }, 60_000);

  it("is turned on for the first of several, as many as there are 微通知 for", async () => {
    const user = await actor();
    const id = await offering(rounds(30, "i + 1", DAY / 2));
    await join(id, user);
    const keys = Array.from({ length: 30 }, (_, i) => `r${i + 1}`);
    const first = (count: number) => keys.slice(0, count);
    expect(await turn(id, user, keys)).toMatchObject({ need: 30, able: 0 });
    // Four last past the 7th (3.5 days) and not the 8th, three past them all.
    await fill(user, "any", 4, 4 * DAY);
    await fill(user, "any", 3);
    const short = await turn(id, user, keys, { on: true, reserve: true });
    expect(short).toMatchObject({
      need: 30,
      next: { reserved: 0, free: 7, fit: 3 },
      able: 7,
    });
    expect(on(short)).toEqual([]);
    const some = await turn(id, user, first(7), { on: true, reserve: true });
    expect(some).toMatchObject({ status: 200 });
    expect(some).not.toHaveProperty("next");
    expect(on(some)).toEqual(first(7));
    expect(await kept(user)).toEqual({ [`judge:${id}`]: 7 });
    // Beside those on already, two more; each more takes them past the end.
    await fill(user, "any", 2);
    expect(await read(id, user, ...keys)).toMatchObject({ need: 30, able: 2 });
    expect(await read(id, user, ...first(9))).toMatchObject({
      need: 9,
      next: { reserved: 7, fit: 2 },
      able: 2,
    });
  });

  it("is turned on with a 微通知 set aside for each, and says how many are missing", async () => {
    const user = await actor();
    const id = await offering(
      `[${one("a", "at + 3600000")}, ${one("b", "at + 7200000")}, ${one("c", "at + 10800000")}]`,
    );
    await join(id, user);
    // They can set some aside for it though it asks a newcomer for none.
    expect(await nextTold(bindings, id, user.id)).not.toBeNull();
    // None at all, then one, 可用 but not set aside.
    expect(await turn(id, user, "a")).toMatchObject({
      status: 200,
      need: 1,
      next: { reserved: 0, free: 0, fit: 0 },
    });
    await fill(user, "any", 1);
    const short = await turn(id, user, "a");
    expect(short).toMatchObject({ need: 1, next: { reserved: 0, fit: 1 } });
    expect(on(short)).toEqual([]);
    expect(await read(id, user, "a")).toMatchObject({
      need: 1,
      next: { reserved: 0, fit: 1 },
    });
    // Agreed to: set aside, and on.
    const done = await turn(id, user, "a", { on: true, reserve: true });
    expect(done.need).toBeUndefined();
    expect(on(done)).toEqual(["a"]);
    expect(await kept(user)).toEqual({ [`judge:${id}`]: 1 });
    // The one set aside is for that one: another takes another.
    expect(
      await turn(id, user, "b", { on: true, reserve: true }),
    ).toMatchObject({ need: 2, next: { reserved: 1, free: 0, fit: 0 } });
    await fill(user, `judge:${id}`, 2);
    expect(on(await turn(id, user, "b"))).toEqual(["a", "b"]);
    expect(on(await turn(id, user, "b"))).toEqual(["a", "b"]);
    // Off, what it had is another's.
    expect(on(await turn(id, user, "a", { on: false }))).toEqual(["b"]);
    expect(on(await turn(id, user, "c"))).toEqual(["b", "c"]);
    expect(await kept(user)).toEqual({ [`judge:${id}`]: 3 });
  });

  it("counts for each only those that last to its time", async () => {
    const user = await actor();
    const id = await offering(
      `[${one("soon", "at + 3600000")}, ${one("later", "at + 10 * 86400000")}]`,
    );
    await join(id, user);
    await fill(user, `judge:${id}`, 2, 5 * DAY);
    expect(on(await turn(id, user, "soon"))).toEqual(["soon"]);
    expect(await turn(id, user, "later")).toMatchObject({
      need: 2,
      next: { reserved: 1, fit: 0 },
    });
    await fill(user, "any", 1, 9 * DAY);
    await fill(user, "any", 1, 12 * DAY);
    expect(await read(id, user, "later")).toMatchObject({
      need: 2,
      next: { reserved: 1, free: 2, fit: 1 },
    });
    expect(
      on(await turn(id, user, "later", { on: true, reserve: true })),
    ).toEqual(["soon", "later"]);
    expect(await kept(user)).toEqual({ any: 1, [`judge:${id}`]: 3 });
  });

  it("is not turned on twice by one 微通知 when two are at once", async () => {
    const user = await actor();
    const id = await offering(
      `[${one("a", "at + 3600000")}, ${one("b", "at + 7200000")}]`,
    );
    await join(id, user);
    await fill(user, `judge:${id}`, 1);
    await Promise.all([turn(id, user, "a"), turn(id, user, "b")]);
    expect(on(await read(id, user))).toHaveLength(1);
  });

  it("turns several on or off together, all of them or none, but those gone", async () => {
    const user = await actor();
    const id = await offering(
      `[${one("a", "at + 3600000")}, ${one("b", "at + 7200000")}, ${one("c", "at + 10800000")}, ${one("far", "at + 32 * 86400000")}]`,
      {},
      { deadline: { mode: "duration", value: 40, unit: "days" } },
    );
    await join(id, user);
    await fill(user, `judge:${id}`, 1);
    await turn(id, user, "c");
    await fill(user, "any", 1);
    expect(await turn(id, user, ["a", "b", "c"])).toMatchObject({
      status: 200,
      need: 3,
      next: { reserved: 1, free: 1, fit: 1 },
    });
    expect(await read(id, user, "a", "b")).toMatchObject({ need: 3 });
    // One short: none of them, and nothing set aside.
    expect(
      on(await turn(id, user, ["a", "b"], { on: true, reserve: true })),
    ).toEqual(["c"]);
    expect(await kept(user)).toEqual({ any: 1, [`judge:${id}`]: 1 });
    await fill(user, "any", 1);
    // One of them is no more, another too far off for one given today.
    expect(
      on(
        await turn(id, user, ["a", "gone", "b", "far"], {
          on: true,
          reserve: true,
        }),
      ),
    ).toEqual(["a", "b", "c"]);
    expect(await kept(user)).toEqual({ [`judge:${id}`]: 3 });
    expect(on(await turn(id, user, ["a", "c"], { on: false }))).toEqual(["b"]);
    expect((await turn(id, user, ["gone"])).status).toBe(404);
    expect((await turn(id, user, [])).status).toBe(400);
  });

  it("waits until one given today would last to it, and while 微通知 are off", async () => {
    const user = await actor();
    const id = await offering(
      `[${one("far", "at + 32 * 86400000")}, ${one("a", "at + 3600000")}]`,
      {},
      { deadline: { mode: "duration", value: 40, unit: "days" } },
    );
    await join(id, user);
    await fill(user, `judge:${id}`, 3);
    expect(await turn(id, user, "far")).toMatchObject({
      status: 409,
      error: { code: "REMINDER_UNAVAILABLE" },
    });
    await switches(true, ["judge"]);
    expect(await turn(id, user, "a")).toMatchObject({ status: 409 });
    await switches(true);
    expect(on(await turn(id, user, "a"))).toEqual(["a"]);
  });

  it("is sent at its time by its 红包, once, to whoever turned it on, and the code runs for none of it", async () => {
    const [user, off, spent] = [await actor(), await actor(), await actor()];
    const id = await offering(
      `[${one("a", "at + 3600000", "第一场")}, ${one("b", "at + 7200000", "第二场")}]`,
    );
    for (const who of [user, off, spent]) {
      await join(id, who);
      await fill(who, `judge:${id}`, 2);
    }
    await turn(id, user, "a");
    await turn(id, user, "b");
    await turn(id, spent, "a");
    const [first] = (await read(id, user)).reminders;
    const at = Number(first?.at);
    expect(await alarmAt(id)).toBe(at);
    // Used up meanwhile by something else it told them.
    await env.DB.prepare("UPDATE mini_permits SET state='used' WHERE user_id=?")
      .bind(spent.id)
      .run();
    clock.ahead += at - Date.now() + 5;
    await alarm(id);
    const [sent, ...more] = await notices(id);
    expect(more).toEqual([]);
    expect(sent).toMatchObject({
      userId: user.id,
      kind: "judge_reminder",
      status: "queued",
    });
    expect(sent?.subject).toContain("第一场");
    const text = JSON.parse(String(sent?.mini));
    expect(text).toMatchObject({
      reservedFor: `judge:${id}`,
      only: true,
      held: true,
    });
    expect(text.text).toContain("的红包：第一场啦");
    expect(
      await env.DB.prepare(
        "SELECT COUNT(*) AS n FROM judge_wakes WHERE activity_id=?",
      )
        .bind(id)
        .first("n"),
    ).toBe(0);
    // It goes off the list, and the next is waited for.
    expect((await read(id, user)).reminders).toMatchObject([
      { key: "b", on: true },
    ]);
    expect(await alarmAt(id)).toBe(
      Number((await read(id, user)).reminders[0]?.at),
    );
    // One 微通知 is spoken for until it is out, the other is for the next.
    const { next } = (await read(id, user, "b")) as RemindersView;
    expect(next).toBeUndefined();
    await handOut(String(sent?.id));
    expect((await notices(id))[0]).toMatchObject({ status: "sent" });
    expect(await kept(user)).toEqual({ [`judge:${id}`]: 1 });
    await alarm(id);
    expect(await notices(id)).toHaveLength(1);
  });

  it("goes with what the code writes over it, and is not told of a time taken back", async () => {
    const user = await actor();
    const id = await offering(`[${one("a", "at + 3600000")}]`, {
      does: [
        `{ players: [{ id: player.id, reminders: [${one("a", "now + 7200000", "改了")}] }] }`,
        "{ players: [{ id: player.id, reminders: [] }] }",
      ],
    });
    await join(id, user);
    await fill(user, `judge:${id}`, 1);
    await turn(id, user, "a");
    await submit(id, user, "do 0");
    const [moved] = (await read(id, user)).reminders;
    expect(moved).toMatchObject({ key: "a", title: "改了", on: true });
    // The alarm set for the old time finds nothing due, and waits again.
    clock.ahead += HOUR + MINUTE;
    await alarm(id);
    expect(await notices(id)).toEqual([]);
    await vi.waitFor(async () =>
      expect(await alarmAt(id)).toBe(Number(moved?.at)),
    );
    await submit(id, user, "do 1");
    clock.ahead += HOUR + MINUTE;
    await alarm(id);
    expect(await notices(id)).toEqual([]);
  });

  it("is still sent when it was due as the code wrote it off, and the next is not", async () => {
    const user = await actor();
    const id = await offering(
      `[${one("a", "at + 3600000", "第一场")}, ${one("b", "at + 7200000", "第二场")}]`,
      { does: ["{ players: [{ id: player.id, reminders: [] }] }"] },
    );
    await join(id, user);
    await fill(user, `judge:${id}`, 2);
    await turn(id, user, "a");
    await turn(id, user, "b");
    const [first] = (await read(id, user)).reminders;
    clock.ahead += Number(first?.at) - Date.now() + 5;
    await submit(id, user, "do 0");
    await alarm(id);
    await vi.waitFor(async () =>
      expect((await notices(id)).map(({ subject }) => subject)).toEqual([
        expect.stringContaining("第一场"),
      ]),
    );
    clock.ahead += HOUR + MINUTE;
    await alarm(id);
    expect(await notices(id)).toHaveLength(1);
  });

  it("is made good by the cron, not once an hour past, and by neither for whoever settled", async () => {
    const [user, late, gone] = [await actor(), await actor(), await actor()];
    const id = await offering(
      `player.attempts ? [] : [${one("a", "at + 3600000")}, ${one("old", "at + 60000")}]`,
    );
    for (const who of [user, late, gone]) {
      await join(id, who);
      await fill(who, `judge:${id}`, 2);
      await turn(id, who, who === late ? "old" : "a");
    }
    await submit(id, gone, "cash");
    expect((await timers(id)).filter((row) => row.userId === gone.id)).toEqual(
      [],
    );
    // Its alarm lost.
    await runInDurableObject(object(id), async (_instance, state) => {
      await state.storage.deleteAll();
    });
    clock.ahead += HOUR + 3 * MINUTE;
    await runMaintenance(bindings, Date.now());
    expect(await notices(id)).toMatchObject([{ userId: user.id }]);
    expect((await timers(id)).filter((row) => row.enabled)).toEqual([]);
    await runMaintenance(bindings, Date.now() + 1);
    expect(await notices(id)).toHaveLength(1);
  });

  it("keeps its 微通知 after the last word of the code, and with 取消预留 is off", async () => {
    const user = await actor();
    const id = await offering(
      `[${one("a", "at + 3600000")}, ${one("b", "at + 7200000")}]`,
      {
        does: ["{ players: [{ id: player.id, message: '再见', last: true }] }"],
      },
    );
    await join(id, user);
    await fill(user, `judge:${id}`, 2);
    await turn(id, user, "a");
    await submit(id, user, "do 0");
    const quarter = (Math.floor(Date.now() / (15 * MINUTE)) + 1) * 15 * MINUTE;
    await sweepPermits(bindings, quarter);
    expect(await kept(user)).toEqual({ [`judge:${id}`]: 2 });
    // Shown on /notifications with what they are of.
    const settings = await ask<NoticeSettingsView>(user, "/me/notifications");
    expect(settings.reminders).toMatchObject([
      { activityId: id, key: "a", title: "开打", hongbao: expect.any(String) },
    ]);
    const released = await post(user, "/api/me/notifications/release", {
      for: { kind: "judge", id },
    });
    expect(await released.json()).toMatchObject({ released: 2, reminders: [] });
    expect(on(await read(id, user))).toEqual([]);
    // Told the last, with none on: what they set aside after goes back.
    await fill(user, `judge:${id}`, 1);
    await sweepPermits(bindings, quarter);
    expect(await kept(user)).toEqual({ any: 3 });
  });

  it("is sent to everyone whose time is the same, and to nobody while the 红包 is paused", async () => {
    const users = await Promise.all(Array.from({ length: 3 }, () => actor()));
    const opens = async () => {
      const id = await offering(`[${one("a", "hongbao.openedAt + 3600000")}]`);
      for (const user of users) {
        await join(id, user);
        await fill(user, `judge:${id}`, 1);
        await turn(id, user, "a");
      }
      return id;
    };
    const [id, paused] = [await opens(), await opens()];
    await env.DB.prepare(
      "UPDATE activity_code SET paused_at=? WHERE activity_id=?",
    )
      .bind(Date.now(), paused)
      .run();
    clock.ahead += HOUR + 2 * MINUTE;
    await alarm(id);
    await alarm(paused);
    await runMaintenance(bindings, Date.now());
    expect((await notices(id)).map(({ userId }) => userId).sort()).toEqual(
      users.map((user) => user.id).sort(),
    );
    expect(await notices(paused)).toEqual([]);
    // Nothing is left of it an hour on.
    clock.ahead += HOUR;
    await runMaintenance(bindings, Date.now());
    expect(await notices(paused)).toEqual([]);
    expect(await timers(paused)).toEqual([]);
  });
});

/** The queue's run over one, the 社区 taking it. */
async function handOut(noticeId: string) {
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
    { ...bindings, NOTICE_ALLOWED_LINUX_DO_IDS: undefined } as ApiBindings,
    async () => {
      throw new Error("no mail for these");
    },
    undefined,
    (async () =>
      new Response(null, { status: 202 })) as unknown as typeof fetch,
  );
}
