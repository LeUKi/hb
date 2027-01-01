import { env } from "cloudflare:test";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { HookRecords } from "../../../kit/judge";
import { VIA_HEADER } from "../src/activities/claim-service";
import { sweepActivityLifecycle } from "../src/activities/lifecycle";
import { getPublicActivity } from "../src/activities/service";
import { tryMyJudge } from "../src/judge/judges";
import { judgeData } from "../src/judge/storage";
import { runWake } from "../src/judge/wake";
import { base64UrlDecode, decryptString } from "../src/security/crypto";
import { advanceAttemptCooldown } from "./advance-attempt-cooldown";
import { hold, letGo } from "./backend-fixtures";
import {
  type Actor,
  actor,
  bindings,
  check,
  give,
  judgeRecords,
  judgeSettings,
  settings,
} from "./code-fixtures";
import {
  type Answer,
  activityRow,
  admin,
  alarm,
  alarmAt,
  author,
  claim,
  clock,
  code,
  draft,
  game,
  hookStage,
  join,
  MINUTE,
  minute,
  object,
  open,
  opening,
  opens,
  people,
  post,
  said,
  stateOf,
  submit,
  TESTS,
  timers,
  uid,
} from "./hook-fixtures";

// A 红包 whose judge.js is written with hooks (docs/judge-hooks-design.md):
// opened, joined, submitted to, its timers run.

hookStage();
afterEach(letGo);

/** What onUserSubmit was given of it, by one that says so. */
const given = (answer: Answer) =>
  (answer.body.view as { data: Record<string, unknown> }).data;
/** What each submission is kept with, in the order they were judged. */
const judged = async (id: string) =>
  Promise.all(
    (
      await env.DB.prepare(
        "SELECT submission_row_id AS rowId, user_id AS userId, attempt, hook, state_ciphertext AS state, ledger_ciphertext AS ledger, message FROM code_judgments WHERE activity_id = ? ORDER BY sequence",
      )
        .bind(id)
        .all<{
          rowId: string;
          userId: string;
          attempt: number;
          hook: string | null;
          state: string | null;
          ledger: string;
          message: string | null;
        }>()
    ).results.map(async ({ rowId, state, ledger, ...row }) => ({
      ...row,
      state:
        state === null
          ? undefined
          : JSON.parse(
              await decryptString(
                state,
                env,
                `${judgeData(id, "state")}:${rowId}`,
              ),
            ),
      ledger: JSON.parse(
        await decryptString(ledger, env, `${judgeData(id, "ledger")}:${rowId}`),
      ),
    })),
  );

describe("开放", () => {
  it("runs onHongbaoOpen once: its state, view, 微通知 and first time", async () => {
    const id = await open();
    const { openedAt, deadline } = await activityRow(id);
    const row = await code(id);
    expect(JSON.parse(String(row.hooks))).toEqual({
      names: ["onUserJoin", "onUserSubmit", "onHongbaoOpen", "onHongbaoTimer"],
      backend: null,
      network: null,
    });
    expect(row).toMatchObject({
      notices: 2,
      view_summary: "等人",
      network: null,
      protocol: 5,
    });
    expect(await timers(id)).toMatchObject([
      {
        userId: "",
        kind: "hongbao",
        key: "",
        dueAt: minute(openedAt + 90_000),
        enabled: 1,
      },
    ]);
    expect(await opening(id)).toEqual({
      at: openedAt,
      title: expect.any(String),
      hook: "onHongbaoOpen",
      state: { joined: 0 },
      view: { summary: "等人" },
      timer: openedAt + 90_000,
      notices: 2,
    });
    expect(deadline).toBeGreaterThan(openedAt);
  });

  it("tells it the 红包 and nothing of anyone, and opens without one", async () => {
    const id = await open({
      open: "return { state: [now, params, hongbao, state, claims] };",
    });
    const { openedAt, deadline } = await activityRow(id);
    const { state } = await opening(id);
    expect(state).toEqual([
      openedAt,
      {},
      {
        title: expect.any(String),
        total: 100,
        raised: 0,
        unclaimed: 100,
        openedAt,
        endsAt: deadline,
        unit: "🐟",
        step: "0.01",
        points: null,
      },
      null,
      [],
    ]);
    expect(await timers(id)).toEqual([]);
    const plain = await open({ open: null });
    const row = await code(plain);
    expect(row.setup_ciphertext).toBeNull();
    expect(row.state_ciphertext).toBeNull();
    expect(JSON.parse(String(row.hooks)).names).not.toContain("onHongbaoOpen");
  });

  it("tells the 红包 page whether they join first, and only its page plays it", async () => {
    const shown = async (...given: Parameters<typeof draft>) => {
      const { judge } = await getPublicActivity(bindings, await open(...given));
      const { joins, joinOnly, pageOnly } = judge ?? {};
      return { joins, joinOnly, pageOnly };
    };
    const none = { joins: undefined, joinOnly: undefined, pageOnly: undefined };
    expect(await shown({ join: null })).toEqual(none);
    expect(await shown()).toEqual({ ...none, joins: true });
    const JOIN = JSON.stringify({
      tests: [
        {
          name: "参加",
          hook: "onUserJoin",
          who: "小明",
          state: { joined: 0 },
          expect: { player: { message: "进来了" } },
        },
      ],
    });
    expect(await shown({ submit: false }, {}, "1.00", JOIN)).toEqual({
      ...none,
      joins: true,
      joinOnly: true,
    });
    expect(
      await shown({
        join: null,
        meta: 'page: "https://game.example.com/", pageOnly: true,',
      }),
    ).toEqual({ ...none, pageOnly: true });
  });

  it("names the site whose 事件 it takes, as its 联网", async () => {
    const id = await open({
      more: 'export const backend = "https://game.example.com";\nexport const onBackendUserEvent = onUserSubmit;',
    });
    const { judge } = await getPublicActivity(bindings, id);
    expect(judge?.backend).toBe("https://game.example.com");
    expect(judge?.network).toBeUndefined();
    expect(judge?.networkFilled).toBeUndefined();
  });

  it("is refused for what it threw, a time nothing would run at, or a level that keeps it to the 站长", async () => {
    for (const [parts, words] of [
      [{ open: "throw new Error('没准备好');" }, "没准备好"],
      [{ open: "return { players: [] };" }, "红包刚开放，还不能写 players"],
      [
        { open: "return { timer: now + 90000 };", timer: null },
        "onHongbaoTimer",
      ],
    ] as const) {
      const response = await opens(await draft(parts));
      expect(response.status).toBe(409);
      expect(await response.json()).toMatchObject({
        error: {
          code: "JUDGE_SETUP_FAILED",
          message: expect.stringContaining(words),
        },
      });
    }
    const saved = await draft();
    await judgeSettings({ hooks_level: 1 });
    const kept = await opens(saved);
    expect(kept.status).toBe(409);
    expect(await kept.json()).toMatchObject({
      error: { code: "JUDGE_HOOKS_CLOSED" },
    });
    await judgeSettings({ hooks_level: 2 });
    expect((await opens(saved)).status).toBe(200);
  });
});

describe("参加、提交", () => {
  it("joins once by onUserJoin, and only then takes what they type", async () => {
    const id = await open();
    const user = await actor();
    expect(said(await submit(id, user, "你好"))).toEqual({
      status: 409,
      code: "NOT_JOINED",
    });
    expect(await people(id)).toEqual([]);
    const joined = await join(id, user);
    expect(joined).toMatchObject({
      status: 200,
      body: {
        result: "judged",
        message: "进来了",
        moved: { added: "0.00", pending: "0.00" },
      },
    });
    expect(said(await join(id, user))).toEqual({
      status: 409,
      code: "ALREADY_JOINED",
    });
    const next = await submit(id, user, "你好", { link: "abc" });
    expect(given(next)).toEqual({
      now: expect.any(Number),
      player: {
        id: uid(user),
        username: expect.any(String),
        name: expect.any(String),
        avatar: null,
        level: 2,
        attempts: 1,
        pending: 0,
        state: { joinedAt: expect.any(Number) },
      },
      input: "你好",
      param: "abc",
      source: "viewer",
      unclaimed: 100,
      state: { joined: 1 },
    });
    expect(await stateOf(id)).toEqual({ joined: 1 });
    const [first, second] = await judged(id);
    expect(first).toEqual({
      userId: user.id,
      attempt: 0,
      hook: "onUserJoin",
      message: "进来了",
      state: { joined: 1 },
      ledger: {
        add: 0,
        settle: false,
        shorthand: false,
        source: "viewer",
        player: { state: { joinedAt: expect.any(Number) } },
        others: [],
      },
    });
    expect(second).toMatchObject({
      attempt: 1,
      hook: "onUserSubmit",
      state: undefined,
    });
    expect(await people(id)).toMatchObject([
      { userId: user.id, judged: 2, pending: 0, notice: null, toldLast: 0 },
    ]);
    const { results } = await env.DB.prepare(
      "SELECT text FROM activity_announcements WHERE activity_id = ?",
    )
      .bind(id)
      .all();
    expect(results).toEqual([{ text: "进来了" }]);
  });

  it("has the page's token say whether its viewer joined, where they have to", async () => {
    await settings({
      hongbao_enabled: 1,
      raise_enabled: 1,
      page_enabled: 1,
    });
    const page = { pageUrl: "https://game.example.com/" };
    const user = await actor();
    const token = async (id: string) => {
      const response = await post(
        user,
        `/api/activities/${id}/page-identity`,
        {},
      );
      const { token } = (await response.json()) as { token: string };
      return JSON.parse(
        new TextDecoder().decode(base64UrlDecode(token.split(".")[1] ?? "")),
      );
    };
    const id = await open({}, page);
    expect(await token(id)).toMatchObject({ hongbao: id, joined: false });
    await join(id, user);
    expect(await token(id)).toMatchObject({ joined: true });
    const other = await open({ join: null }, page);
    expect(await token(other)).not.toHaveProperty("joined");
  });

  it("answers the same 参加 sent again, and never takes it for a submission", async () => {
    const id = await open();
    const user = await actor();
    const submissionId = crypto.randomUUID();
    const first = await join(id, user, { submissionId });
    const again = await join(id, user, { submissionId });
    const { attemptCooldown: _, ...body } = first.body;
    expect(again).toMatchObject({ status: 200, body });
    expect(
      said(await submit(id, user, "你好", { submissionId })),
    ).toMatchObject({ status: 409 });
    expect(await judged(id)).toHaveLength(1);
    // Neither, or both, is no request at all.
    for (const wrong of [{}, { join: true, input: "你好" }, { input: "" }])
      expect((await claim(id, user, wrong)).status).toBe(400);
  });

  it("needs no 参加 where the code has none", async () => {
    const id = await open({ open: "return { state: '共享' };", join: null });
    expect(given(await submit(id, await actor(), "x"))).toMatchObject({
      player: { attempts: 0, pending: 0, state: null },
      input: "x",
      param: null,
      state: "共享",
    });
    // Sent with a 个人令牌, it says so (routes.ts), and nothing else can.
    const user = await actor();
    await advanceAttemptCooldown(env.DB, user.id);
    const sent = await object(id).fetch(
      `https://activity.internal/internal/activities/${id}/claim`,
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          [VIA_HEADER]: "token",
        },
        body: JSON.stringify({
          userId: user.id,
          participationMode: "code",
          submissionId: crypto.randomUUID(),
          input: "x",
        }),
      },
    );
    expect(
      ((await sent.json()) as { view: { data: unknown } }).view.data,
    ).toMatchObject({ source: "token" });
    // Nothing to join here, so nothing is asked of them first.
    expect(said(await join(id, await actor()))).toEqual({
      status: 409,
      code: "JOIN_UNUSED",
    });
    expect((await judged(id)).map(({ ledger }) => ledger.source)).toEqual([
      "viewer",
      "token",
    ]);
  });

  it("keeps whom onUserJoin refuses out of it: no one joined, nothing failed", async () => {
    const id = await open({
      join: "return state.joined >= 1 ? { refuse: '人满了' } : { state: { joined: state.joined + 1 } };",
    });
    await join(id, await actor());
    const late = await actor();
    const refused = await join(id, late);
    expect(refused.status).toBe(409);
    expect(refused.error).toEqual({ code: "JOIN_REFUSED", message: "人满了" });
    expect(await people(id)).toHaveLength(1);
    expect(await judged(id)).toHaveLength(1);
    expect(await code(id)).toMatchObject({ failures_in_row: 0 });
    const { results } = await env.DB.prepare(
      "SELECT 1 FROM redemption_submissions WHERE activity_id = ? AND user_id = ?",
    )
      .bind(id, late.id)
      .all();
    expect(results).toEqual([]);
    // It took their turn all the same: 2 seconds before the next.
    const soon = await post(late, `/api/activities/${id}/claim`, {
      participationMode: "code",
      join: true,
      submissionId: crypto.randomUUID(),
    });
    expect(soon.status).toBe(429);
  });

  it("moves, settles and ends as judge() does, in units of the code's", async () => {
    const [one, two] = [await actor(), await actor()];
    const id = await open({
      does: [
        `{ players: [
          { id: ${uid(one)}, add: -10, view: { summary: "少了" }, param: "p1" },
          { id: ${uid(two)}, add: 25, state: 1, message: "给你" },
        ] }`,
      ],
    });
    await join(id, one);
    await join(id, two);
    expect((await submit(id, one, "add 30")).body).toMatchObject({
      moved: { added: "0.30", pending: "0.30" },
    });
    const passed = await submit(id, one, "do 0");
    expect(passed.body).toMatchObject({
      moved: { added: "-0.10", pending: "0.20" },
      view: { summary: "少了" },
      link: "p1",
    });
    expect(await people(id)).toMatchObject([
      { pending: 20, link: "p1" },
      { pending: 25 },
    ]);
    expect((await judged(id)).at(-1)?.ledger).toEqual({
      add: -10,
      settle: false,
      shorthand: false,
      source: "viewer",
      player: { view: { summary: "少了" }, link: "p1" },
      others: [
        { id: uid(two), add: 25, settle: false, state: 1, message: "给你" },
      ],
    });
    expect((await submit(id, two, "cash")).body).toMatchObject({
      settled: { claim: { amount: "0.25" } },
    });
    // Theirs already: answered with it, and nothing is judged.
    const before = (await judged(id)).length;
    expect((await submit(id, two, "再来")).status).toBe(200);
    expect(await judged(id)).toHaveLength(before);
    expect((await submit(id, one, "end")).body).toMatchObject({
      settled: { claim: { amount: "0.20" } },
    });
    expect(await activityRow(id)).toMatchObject({ endReason: "judge" });
    expect(await timers(id)).toEqual([]);
  });

  it("gives one what it takes from another, though less than that is left", async () => {
    const [one, two] = [await actor(), await actor()];
    const id = await open({
      does: [
        `{ players: [{ id: player.id, add: 50 }, { id: ${uid(one)}, add: -50 }] }`,
      ],
    });
    await join(id, one);
    await join(id, two);
    await submit(id, one, "add 90");
    expect((await submit(id, two, "do 0")).body).toMatchObject({
      moved: { added: "0.50", pending: "0.50" },
    });
    expect(await people(id)).toMatchObject([{ pending: 40 }, { pending: 50 }]);
    expect(await code(id)).toMatchObject({ pending_minor: 90 });
  });

  it("keeps the times and reminders a submission sets, and runs none of someone settled", async () => {
    const [one, two] = [await actor(), await actor()];
    const at = Date.now() + 10 * MINUTE;
    const id = await open({
      more: "export function onUserTimer() { return {}; }",
      open: null,
      join: "return {};",
      does: [
        `{ timer: ${at}, players: [
          {
            id: ${uid(one)},
            timers: { hatch: ${at + 1}, feed: ${at + MINUTE} },
            reminders: [{ key: "r1", at: ${at + 2 * MINUTE}, title: "开打", message: "来" }],
          },
          { id: ${uid(two)}, timers: { hatch: ${at} } },
        ] }`,
        `{ timer: null, players: [{
          id: ${uid(one)},
          timers: { hatch: null },
          reminders: [
            { key: "r1", at: ${at + 3 * MINUTE}, title: "改了", message: "来" },
            { key: "r2", at: ${at + 3 * MINUTE}, title: "新的", message: "来" },
          ],
        }] }`,
      ],
    });
    await join(id, one);
    await join(id, two);
    expect((await submit(id, one, "do 0")).error).toBeUndefined();
    const own = (key: string, dueAt: number, user = one) => ({
      userId: user.id,
      kind: "user",
      key,
      dueAt,
      enabled: 1,
    });
    const rows = await timers(id);
    expect(rows).toHaveLength(5);
    expect(rows).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ kind: "hongbao", dueAt: minute(at) }),
        expect.objectContaining(own("hatch", minute(at + 1))),
        expect.objectContaining(own("feed", minute(at + MINUTE))),
        expect.objectContaining(own("hatch", minute(at), two)),
        expect.objectContaining({
          userId: one.id,
          kind: "reminder",
          key: "r1",
          title: "开打",
          message: "来",
          enabled: 0,
        }),
      ]),
    );
    // One turned on stays on, whatever is written over it.
    await env.DB.prepare(
      "UPDATE judge_timers SET enabled = 1 WHERE activity_id = ? AND key = 'r1'",
    )
      .bind(id)
      .run();
    await submit(id, one, "do 1");
    expect(
      (await timers(id))
        .filter((row) => row.userId !== two.id)
        .map((row) => [row.kind, row.key, row.title, row.enabled]),
    ).toEqual([
      ["reminder", "r1", "改了", 1],
      ["reminder", "r2", "新的", 0],
      ["user", "feed", null, 1],
    ]);
    await submit(id, one, "cash");
    expect(await timers(id)).toMatchObject([own("hatch", minute(at), two)]);
  });

  it("counts what its answer may not say as a failure, and pauses after five", async () => {
    const user = await actor();
    const id = await open({
      does: [
        "{ players: [{ id: 424242424, add: 1 }] }",
        "{ players: [{ id: player.id, timers: { a: now + 60000 } }] }",
        "{ ok: true, amount: 5 }",
        "{ players: [{ id: player.id, add: 1e300 }] }",
      ],
    });
    await join(id, user);
    for (const nth of [0, 1, 2, 3])
      expect(said(await submit(id, user, `do ${nth}`))).toEqual({
        status: 503,
        code: "JUDGE_FAILED",
      });
    const { results } = await env.DB.prepare(
      "SELECT kind, detail FROM code_failures WHERE activity_id = ? ORDER BY rowid",
    )
      .bind(id)
      .all<{ kind: string; detail: string }>();
    expect(results.map(({ kind }) => kind)).toEqual(Array(4).fill("invalid"));
    expect(results[0]?.detail).toContain("424242424");
    expect(results[1]?.detail).toContain("onUserTimer");
    expect(said(await submit(id, user, "boom"))).toEqual({
      status: 503,
      code: "JUDGE_FAILED",
    });
    expect(said(await submit(id, user, "你好"))).toEqual({
      status: 409,
      code: "CODE_PAUSED",
    });
    expect(said(await join(id, await actor()))).toEqual({
      status: 409,
      code: "CODE_PAUSED",
    });
  });

  it("judges several at once one after another, each on what the last left", async () => {
    const id = await open();
    const users = await Promise.all(Array.from({ length: 6 }, () => actor()));
    const joins = await Promise.all(users.map((user) => join(id, user)));
    expect(joins.map(({ status }) => status)).toEqual(Array(6).fill(200));
    expect(await stateOf(id)).toEqual({ joined: 6 });
    const adds = await Promise.all(
      users.map((user) => submit(id, user, "add 20")),
    );
    // In whichever order they came.
    expect(adds.map(({ body }) => body.result).sort()).toEqual([
      "ended",
      ...Array(5).fill("judged"),
    ]);
    expect(await activityRow(id)).toMatchObject({ endReason: "exhausted" });
  });

  it("lets one put on the 黑名单 after they joined go on, and no one new", async () => {
    const id = await open();
    const [user, other] = [await actor(), await actor()];
    await join(id, user);
    await env.DB.prepare(
      "UPDATE activities SET config = json_set(config, '$.blocked', json(?)) WHERE id = ?",
    )
      .bind(
        JSON.stringify(
          [user, other].map((each) => ({
            linuxDoId: each.externalId,
            username: `u${uid(each)}`,
          })),
        ),
        id,
      )
      .run();
    expect((await submit(id, user, "add 5")).status).toBe(200);
    expect(said(await join(id, other))).toMatchObject({ status: 403 });
  });
});

/** Every run nobody submitted for, in order, with what it wrote. */
const runs = async (id: string) =>
  Promise.all(
    (
      await env.DB.prepare(
        "SELECT n, hook, due_at AS dueAt, ran_at AS ranAt, judged_before AS judgedBefore, ends, bytes, ledger_ciphertext AS ledger FROM judge_wakes WHERE activity_id = ? ORDER BY n",
      )
        .bind(id)
        .all<{
          n: number;
          hook: string;
          dueAt: number;
          ranAt: number;
          judgedBefore: number;
          ends: number;
          bytes: number;
          ledger: string;
        }>()
    ).results.map(async ({ ledger, ...row }) => ({
      ...row,
      ledger: JSON.parse(
        await decryptString(
          ledger,
          env,
          `${judgeData(id, "ledger")}:wake:${row.n}`,
        ),
      ),
    })),
  );
const runMoves = async (id: string) =>
  (
    await env.DB.prepare(
      "SELECT n, position, user_id AS userId, before_minor AS was, after_minor AS now, settles, message FROM judge_wake_moves WHERE activity_id = ? ORDER BY n, position",
    )
      .bind(id)
      .all()
  ).results;
/** The clock to the minute `at` comes due at, and its alarm run. */
async function pass(id: string, at: number) {
  clock.ahead += Math.max(0, minute(at) - Date.now());
  await alarm(id);
}

describe("定时", () => {
  it("says the first ten lines of 动态 when it has more, and gives everyone theirs", async () => {
    const id = await open({
      timer: `return { players: players.map(({ id }, index) => ({ id, add: 1, announce: "第 " + index })) };`,
    });
    const { openedAt } = await activityRow(id);
    for (let count = 0; count < 12; count += 1) await join(id, await actor());
    await pass(id, openedAt + 90_000);
    expect(await code(id)).toMatchObject({ paused_at: null });
    expect((await people(id)).map(({ pending }) => pending)).toEqual(
      Array.from({ length: 12 }, () => 1),
    );
    const { results } = await env.DB.prepare(
      "SELECT text FROM activity_announcements WHERE activity_id = ? ORDER BY n",
    )
      .bind(id)
      .all<{ text: string }>();
    expect(results.map(({ text }) => text).slice(-10)).toEqual(
      Array.from({ length: 10 }, (_, index) => `第 ${index}`),
    );
    expect(results.some(({ text }) => text === "第 10")).toBe(false);
  }, 30_000);

  it("runs onHongbaoTimer at its minute, with everyone there, and then the next it asked for", async () => {
    const [one, two] = [await actor(), await actor()];
    const id = await open({
      timer: `return {
        state: { given: players, unclaimed: hongbao.unclaimed, state },
        view: { summary: "换了一轮" },
        timer: now + 5 * 60000,
        players: [
          { id: players[1].id, add: 12, message: "到你了", state: { round: 1 }, announce: "先到先得" },
          { id: players[0].id, add: -5, view: { summary: "少了" }, param: "p2" },
        ],
      };`,
    });
    const { openedAt } = await activityRow(id);
    const due = minute(openedAt + 90_000);
    expect(await alarmAt(id)).toBeLessThanOrEqual(due);
    expect((await getPublicActivity(bindings, id)).judge?.wakeAt).toBe(
      new Date(due).toISOString(),
    );
    await join(id, one);
    await join(id, two);
    await submit(id, one, "add 30");
    // Not before its time.
    await alarm(id);
    expect(await runs(id)).toEqual([]);

    await pass(id, due);
    const [run, ...more] = await runs(id);
    expect(more).toEqual([]);
    expect(run).toMatchObject({
      n: 1,
      hook: "onHongbaoTimer",
      dueAt: due,
      judgedBefore: 3,
      ends: 0,
      ledger: {
        players: [
          { id: uid(two), add: 12, settle: false, state: { round: 1 } },
          { id: uid(one), add: -5, view: { summary: "少了" }, link: "p2" },
        ],
      },
    });
    const ranAt = Number(run?.ranAt);
    expect(ranAt).toBeGreaterThanOrEqual(due);
    const kept = await stateOf(id);
    expect(kept).toEqual({
      given: [
        {
          id: uid(one),
          username: expect.any(String),
          name: expect.any(String),
          avatar: null,
          level: 2,
          attempts: 2,
          pending: 30,
          state: { last: "add 30" },
        },
        expect.objectContaining({
          id: uid(two),
          attempts: 1,
          pending: 0,
          state: { joinedAt: expect.any(Number) },
        }),
      ],
      unclaimed: 70,
      state: { joined: 2 },
    });
    expect(await runMoves(id)).toMatchObject([
      { userId: two.id, was: 0, now: 12, settles: 0, message: "到你了" },
      { userId: one.id, was: 30, now: 25, settles: 0, message: null },
    ]);
    expect(await people(id)).toMatchObject([
      { pending: 25, link: "p2" },
      { pending: 12 },
    ]);
    const row = await code(id);
    expect(row).toMatchObject({
      view_summary: "换了一轮",
      run_bytes: run?.bytes,
      settling_run: null,
      pending_minor: 37,
    });
    expect(Number(run?.bytes)).toBeGreaterThanOrEqual(1024 + 200);
    // The next, and everyone told what they may see.
    // Five minutes from its minute, however late it got going.
    const next = minute(ranAt - MINUTE + 1) + 5 * MINUTE;
    expect(await timers(id)).toMatchObject([{ kind: "hongbao", dueAt: next }]);
    expect(await alarmAt(id)).toBeLessThanOrEqual(next);
    const shown = await getPublicActivity(bindings, id);
    expect(shown.judge).toMatchObject({
      wakeAt: new Date(next).toISOString(),
      announcements: { latest: [{ text: "先到先得" }, {}, {}] },
    });
    expect(given(await submit(id, two, "看看"))).toMatchObject({
      player: { pending: 12, state: { round: 1 } },
    });
  });

  it("tells onUserTimer whose times came, people's before the 红包's own, and each once", async () => {
    const [one, two, three] = [await actor(), await actor(), await actor()];
    const at = minute(Date.now() + 2 * MINUTE);
    const id = await open({
      open: `return { state: [], timer: ${at} };`,
      join: `return { players: [{ id: player.id, timers:
        player.id === ${uid(one)} ? { hatch: ${at}, feed: ${at - MINUTE}, late: ${at + 9 * MINUTE} }
        : player.id === ${uid(two)} ? { hatch: ${at - 1} } : { hatch: ${at + 9 * MINUTE} } }] };`,
      timer: "return { state: [...state, 'hongbao'] };",
      more: `export function onUserTimer({ now, timers, players, state }) {
        return {
          state: [...state, timers.map(({ player, due }) => [player.id, due, player.attempts]), players.length],
          players: timers.map(({ player, due }) => ({
            id: player.id,
            add: due.length,
            timers: { hatch: now + 60000, feed: null },
          })),
        };
      }`,
    });
    for (const user of [two, one, three]) await join(id, user);
    // Nobody's own times are anyone else's to see.
    expect((await getPublicActivity(bindings, id)).judge?.wakeAt).toBe(
      new Date(at).toISOString(),
    );
    // Late: what came due meanwhile is one run.
    clock.ahead += at - Date.now() + 1;
    await alarm(id);
    expect(await runs(id)).toMatchObject([
      {
        hook: "onUserTimer",
        dueAt: at - MINUTE,
        ledger: {
          due: [
            { id: uid(two), keys: ["hatch"] },
            { id: uid(one), keys: ["feed", "hatch"] },
          ],
        },
      },
    ]);
    // The 红包's own is still due: at once, on the next alarm.
    expect(await alarmAt(id)).toBeLessThanOrEqual(Date.now() + 1000);
    await alarm(id);
    expect((await runs(id)).map(({ hook }) => hook)).toEqual([
      "onUserTimer",
      "onHongbaoTimer",
    ]);
    expect(await stateOf(id)).toEqual([
      [
        [uid(two), [{ key: "hatch", at }], 1],
        [
          uid(one),
          [
            { key: "feed", at: at - MINUTE },
            { key: "hatch", at },
          ],
          1,
        ],
      ],
      3,
      "hongbao",
    ]);
    expect(await people(id)).toMatchObject([
      { userId: two.id, pending: 1 },
      { userId: one.id, pending: 2 },
      { userId: three.id, pending: 0 },
    ]);
    const left = await timers(id);
    // A minute on from the one it ran in, a moment late as it was.
    const again = at + MINUTE;
    expect(left).toHaveLength(4);
    expect(left).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ userId: one.id, key: "hatch", dueAt: again }),
        expect.objectContaining({ userId: two.id, key: "hatch", dueAt: again }),
        expect.objectContaining({ userId: one.id, key: "late" }),
        expect.objectContaining({ userId: three.id, key: "hatch" }),
      ]),
    );
    expect(
      (await getPublicActivity(bindings, id)).judge?.wakeAt,
    ).toBeUndefined();
  });

  it("tells of 501 people's of one minute in two runs, one right after the other", async () => {
    const users = await Promise.all(Array.from({ length: 501 }, () => actor()));
    const id = await open({
      open: `return { state: [] };`,
      join: `return { players: [{ id: player.id, timers: { hatch: hongbao.openedAt + 30 * 60000 } }] };`,
      timer: null,
      more: `export function onUserTimer({ timers, state }) {
        return { state: [...state, timers.length], players: timers.map(({ player }) => ({ id: player.id, message: "孵出来了" })) };
      }`,
    });
    for (let start = 0; start < users.length; start += 50)
      await Promise.all(
        users.slice(start, start + 50).map((user) => join(id, user)),
      );
    const { openedAt } = await activityRow(id);
    expect(await timers(id)).toHaveLength(501);
    await pass(id, openedAt + 30 * MINUTE);
    expect(await alarmAt(id)).toBeLessThanOrEqual(Date.now() + 1000);
    await alarm(id);
    expect(await stateOf(id)).toEqual([500, 1]);
    expect(await timers(id)).toEqual([]);
  }, 120_000);

  it("runs no one's past the deadline, though it was moved up over them", async () => {
    const user = await actor();
    const id = await open({
      open: null,
      join: `return { players: [{ id: player.id, timers: { hatch: hongbao.endsAt - 60000, never: hongbao.endsAt + 60000 } }] };`,
      timer: null,
      more: "export function onUserTimer() { return { state: 'ran' }; }",
    });
    await join(id, user);
    expect((await timers(id)).map(({ key }) => key)).toEqual(["hatch"]);
    const { deadline } = await activityRow(id);
    clock.ahead += deadline - Date.now() + 1;
    expect(await runWake(bindings, id)).toMatchObject({ kind: "none" });
    expect(await stateOf(id)).toBeNull();
  });

  it("sets its alarm for a time a submission asked for, and runs it before whoever comes after", async () => {
    const [user, other] = [await actor(), await actor()];
    const at = minute(Date.now() + 2 * MINUTE);
    const id = await open({
      open: null,
      join: "return {};",
      does: [`{ timer: ${at} }`, "{ timer: null }"],
      timer: "return { state: 'ran' };",
    });
    const { deadline } = await activityRow(id);
    expect((await alarmAt(id)) ?? deadline).toBeGreaterThan(at);
    await join(id, user);
    await submit(id, user, "do 0");
    await vi.waitFor(async () =>
      expect(await alarmAt(id)).toBeLessThanOrEqual(at),
    );
    // Taken back: nothing runs at it. Asked for again, it does.
    await submit(id, user, "do 1");
    expect(await timers(id)).toEqual([]);
    await submit(id, user, "do 0");
    // Past it, its alarm not yet gone off: whoever comes now comes after.
    clock.ahead += at - Date.now() + 5;
    expect(
      given(
        await submit(id, other, "x").then(async (answer) => {
          expect(said(answer)).toEqual({ status: 409, code: "NOT_JOINED" });
          return submit(id, user, "看看");
        }),
      ),
    ).toMatchObject({ state: "ran" });
    expect(await runs(id)).toMatchObject([{ judgedBefore: 4, dueAt: at }]);
  });

  it("waits for as long as no claims are taken, then runs once with the time it was due", async () => {
    const user = await actor();
    const id = await open({
      join: "return { players: [{ id: player.id, timers: { hatch: now + 60000 } }] };",
      more: `export const onUserTimer = ({ timers }) => ({
        players: timers.map(({ player }) => ({ id: player.id, add: 3 })),
      });`,
    });
    expect((await join(id, user)).status).toBe(200);
    const due = Math.max(...(await timers(id)).map(({ dueAt }) => dueAt));
    await hold(id, true);
    await pass(id, due);
    // Held: both are due, neither runs, and it looks again within a minute.
    expect(await runs(id)).toEqual([]);
    expect(await timers(id)).toHaveLength(2);
    expect(await alarmAt(id)).toBeLessThanOrEqual(Date.now() + MINUTE);
    clock.ahead += 3 * MINUTE;
    await alarm(id);
    expect(await runs(id)).toEqual([]);

    await hold(id, false);
    clock.ahead += MINUTE;
    await alarm(id);
    // The 红包's own right after, on the next alarm.
    expect(await alarmAt(id)).toBeLessThanOrEqual(Date.now() + 1000);
    await alarm(id);
    const ran = await runs(id);
    expect(ran.map(({ hook }) => hook)).toEqual([
      "onUserTimer",
      "onHongbaoTimer",
    ]);
    for (const { dueAt, ranAt } of ran) {
      expect(Number(dueAt)).toBeLessThanOrEqual(due);
      expect(Number(ranAt)).toBeGreaterThanOrEqual(due + 4 * MINUTE);
    }
    expect(await people(id)).toMatchObject([{ pending: 3 }]);
    await alarm(id);
    expect(await runs(id)).toHaveLength(2);
  });

  it("ends the 红包 when it says so, or has given all of it, everyone settled", async () => {
    for (const [answer, endReason, amounts] of [
      [
        "{ end: true, players: [{ id: players[1].id, add: 40, settle: true }] }",
        "judge",
        [10, 40],
      ],
      [
        "{ players: players.map(({ id }) => ({ id, add: 50 })) }",
        "exhausted",
        [60, 40],
      ],
    ] as const) {
      const [one, two] = [await actor(), await actor()];
      const id = await open({
        join: `return { players: [{ id: player.id, timers: { a: now + ${20 * MINUTE} } }] };`,
        timer: `return ${answer};`,
        more: "export function onUserTimer() { return {}; }",
      });
      await join(id, one);
      await join(id, two);
      await submit(id, one, "add 10");
      const { openedAt } = await activityRow(id);
      await pass(id, openedAt + 90_000);
      expect(await activityRow(id)).toMatchObject({ endReason });
      expect((await people(id)).map(({ settled }) => settled)).toEqual(amounts);
      expect(await code(id)).toMatchObject({ settling_run: null });
      expect(await timers(id)).toEqual([]);
      expect(await runs(id)).toHaveLength(1);
    }
  });

  it("pauses at once for what it threw or may not say, and keeps why", async () => {
    for (const [timer, kind, words] of [
      ["throw new Error('炸了');", "threw", "炸了"],
      [
        "return { players: [{ id: 424242424, add: 1 }] };",
        "invalid",
        "424242424",
      ],
      ["return { refuse: '不' };", "invalid", "refuse"],
      [
        "return { players: [{ id: players[0].id, timers: { a: now + 60000 } }] };",
        "invalid",
        "onUserTimer",
      ],
    ] as const) {
      const user = await actor();
      const id = await open({ timer });
      await join(id, user);
      const { openedAt } = await activityRow(id);
      await pass(id, openedAt + 90_000);
      const { results } = await env.DB.prepare(
        "SELECT hook, kind, detail, paused FROM judge_run_failures WHERE activity_id = ?",
      )
        .bind(id)
        .all();
      expect(results).toEqual([
        {
          hook: "onHongbaoTimer",
          kind,
          detail: expect.stringContaining(words),
          paused: 1,
        },
      ]);
      expect(await runs(id)).toEqual([]);
      expect(await code(id)).toMatchObject({
        paused_at: expect.any(Number),
        run_bytes: 0,
      });
      expect((await getPublicActivity(bindings, id)).judge).toMatchObject({
        paused: true,
        pausedByWake: true,
      });
      expect(said(await submit(id, user, "x"))).toEqual({
        status: 409,
        code: "CODE_PAUSED",
      });
    }
  });

  it("names someone settled as settled, not as a stranger", async () => {
    const [one, two] = [await actor(), await actor()];
    const id = await open({
      timer: `return { players: [{ id: ${uid(one)}, add: 1 }] };`,
    });
    await join(id, one);
    await join(id, two);
    await submit(id, one, "cash");
    const { openedAt } = await activityRow(id);
    await pass(id, openedAt + 90_000);
    expect(
      await env.DB.prepare(
        "SELECT detail FROM judge_run_failures WHERE activity_id = ?",
      )
        .bind(id)
        .first("detail"),
    ).toContain("已经结算了");
  });

  it("pays everyone one run settled, many at a time, before anything else is judged", async () => {
    const users = await Promise.all(Array.from({ length: 25 }, () => actor()));
    const id = await open({
      timer: `return {
        players: players.map((player, index) => ({ id: player.id, add: index % 5 === 4 ? 0 : 1, settle: index !== 24, message: "发给你" })),
      };`,
    });
    await Promise.all(users.map((user) => join(id, user)));
    const { openedAt } = await activityRow(id);
    await pass(id, openedAt + 90_000);
    const [run] = await runs(id);
    const kept = await env.DB.prepare(
      "SELECT p.user_id AS userId, p.settled_minor AS amount, p.settled_at AS at, r.position FROM code_judge_people p LEFT JOIN claims c ON c.id = p.claim_id LEFT JOIN reward_inventory r ON r.id = c.inventory_id AND r.activity_id = c.activity_id JOIN judge_wake_moves m ON m.activity_id = p.activity_id AND m.user_id = p.user_id WHERE p.activity_id = ? ORDER BY m.position",
    )
      .bind(id)
      .all<{ at: number | null; amount: number | null; position: number }>();
    expect(kept.results.map(({ at }) => at)).toEqual([
      ...Array(24).fill(run?.ranAt),
      null,
    ]);
    // Claims in the order it named them; those with nothing have none.
    expect(
      kept.results.flatMap(({ position }) =>
        position === null ? [] : [position],
      ),
    ).toEqual(Array.from({ length: 20 }, (_, index) => index));
    expect(await code(id)).toMatchObject({ settling_run: null });
    expect(await activityRow(id)).toMatchObject({ endedAt: null });
    const last = kept.results[24] as unknown as { userId: string };
    for (const user of users)
      expect(said(await submit(id, user, "还在"))).toEqual(
        user.id === last.userId ||
          (kept.results.find(
            (row) => (row as unknown as { userId: string }).userId === user.id,
          )?.amount ?? 0) > 0
          ? { status: 200, code: undefined }
          : { status: 409, code: "CODE_SETTLED" },
      );
  });

  it("goes on with whom it settled when that was cut short, before anything else", async () => {
    const [one, two] = [await actor(), await actor()];
    const id = await open({
      timer: `return { state: "ran", timer: now + 60000, players: players.map(({ id }) => ({ id, add: 7, settle: true })) };`,
    });
    await join(id, one);
    await join(id, two);
    const { openedAt } = await activityRow(id);
    clock.ahead += minute(openedAt + 90_000) - Date.now();
    // Its own batch goes in; the one that pays them is lost.
    let batches = 0;
    const DB = new Proxy(env.DB, {
      get(target, key) {
        if (key === "batch")
          return (statements: D1PreparedStatement[]) => {
            batches += 1;
            if (batches > 1)
              throw new Error("D1_ERROR: Network connection lost");
            return target.batch(statements);
          };
        const value = Reflect.get(target, key);
        return typeof value === "function" ? value.bind(target) : value;
      },
    });
    expect(await runWake({ ...bindings, DB }, id)).toEqual({ kind: "retry" });
    expect(await code(id)).toMatchObject({
      settling_run: 1,
      pending_minor: 14,
    });
    expect(await runs(id)).toHaveLength(1);
    // The database itself takes nothing else meanwhile, nor forgets them.
    await expect(
      env.DB.prepare(
        "UPDATE activity_code SET settling_run = NULL WHERE activity_id = ?",
      )
        .bind(id)
        .run(),
    ).rejects.toThrow("invalid_activity_code");
    // The next to come has them paid first: one of them, who is then done.
    expect(said(await submit(id, one, "x"))).toEqual({
      status: 409,
      code: "CODE_SETTLED",
    });
    expect(await code(id)).toMatchObject({ settling_run: null });
    expect(await people(id)).toMatchObject([{ settled: 7 }, { settled: 7 }]);
    expect(await runs(id)).toHaveLength(1);
    expect(await judged(id)).toHaveLength(2);
  });

  it.each([200, 230])(
    "pays all %i one run settled, and runs the next, though nobody comes",
    async (count) => {
      const id = await open(
        {
          join: "return {};",
          timer: `return state.joined === 0
            ? { state: { joined: 1 }, timer: now + 60000, players: players.slice(0, -1).map(({ id }) => ({ id, add: 1, settle: true })) }
            : { players: players.map(({ id }) => ({ id, add: 40, settle: true })) };`,
        },
        {},
        "10.00",
      );
      for (let some = 0; some <= count; some += 50)
        await Promise.all(
          Array.from({ length: Math.min(50, count + 1 - some) }, async () =>
            expect(said(await join(id, await actor())).status).toBe(200),
          ),
        );
      const { openedAt } = await activityRow(id);
      await pass(id, openedAt + 90_000);
      const amounts = async () =>
        (await people(id)).map(({ settled }) => settled).sort();
      // More than are paid at one go: it goes on by itself, at once.
      await vi.waitFor(
        async () => {
          await alarm(id);
          expect(await code(id)).toMatchObject({ settling_run: null });
        },
        { timeout: 10_000 },
      );
      expect(await amounts()).toEqual([...Array(count).fill(1), null]);
      await pass(id, Math.max(...(await timers(id)).map(({ dueAt }) => dueAt)));
      expect(await runs(id)).toHaveLength(2);
      expect(await amounts()).toEqual([...Array(count).fill(1), 40]);
    },
    120_000,
  );

  it("pays whom a run settled after its object was gone, with nothing else to wake it", async () => {
    const [one, two] = [await actor(), await actor()];
    const id = await open({
      timer:
        "return { timer: now + 5 * 60000, players: players.slice(0, 1).map(({ id }) => ({ id, add: 30, settle: true })) };",
    });
    await join(id, one);
    await join(id, two);
    const { openedAt } = await activityRow(id);
    clock.ahead += minute(openedAt + 90_000) - Date.now();
    // The run goes in; what pays them does not.
    let batches = 0;
    const DB = new Proxy(env.DB, {
      get(target, key) {
        if (key === "batch")
          return (statements: D1PreparedStatement[]) => {
            batches += 1;
            if (batches > 1)
              throw new Error("D1_ERROR: Network connection lost");
            return target.batch(statements);
          };
        const value = Reflect.get(target, key);
        return typeof value === "function" ? value.bind(target) : value;
      },
    });
    expect(await runWake({ ...bindings, DB }, id)).toEqual({ kind: "retry" });
    expect(await code(id)).toMatchObject({ settling_run: 1 });
    await sweepActivityLifecycle(bindings);
    await vi.waitFor(async () => {
      await alarm(id);
      expect(await code(id)).toMatchObject({ settling_run: null });
    });
    expect(await people(id)).toMatchObject([
      { settled: 30 },
      { settled: null },
    ]);
    // And its next is still to come.
    expect(await alarmAt(id)).toBeGreaterThan(Date.now() + 3 * MINUTE);
  });

  it("runs no timer any more once its records are full, and goes on judging", async () => {
    const user = await actor();
    const id = await open({
      timer:
        'return { state: String(now).padEnd(60000, "x"), timer: now + 60000 };',
    });
    await join(id, user);
    const { openedAt } = await activityRow(id);
    await pass(id, openedAt + 90_000);
    const [run] = await runs(id);
    expect(Number(run?.bytes)).toBeGreaterThan(64 * 1024);
    // Large, but there is room: its next still runs.
    expect(await timers(id)).toHaveLength(1);
    expect((await getPublicActivity(bindings, id)).judge?.wakeAt).toBeDefined();
    await env.DB.prepare(
      "UPDATE activity_code SET run_bytes = 32 * 1024 * 1024 WHERE activity_id = ?",
    )
      .bind(id)
      .run();
    expect(
      (await getPublicActivity(bindings, id)).judge?.wakeAt,
    ).toBeUndefined();
    clock.ahead += 5 * MINUTE;
    await alarm(id);
    expect(await runs(id)).toHaveLength(1);
    expect((await submit(id, user, "add 5")).status).toBe(200);
    expect(await runs(id)).toHaveLength(1);
    expect(await timers(id)).toHaveLength(1);
  });
});

describe("加注", () => {
  const raise = async (id: string, user: Actor, amount: string) => {
    const response = await post(user, `/api/activities/${id}/raises`, {
      requestId: crypto.randomUUID(),
      kind: "amount",
      amount,
    });
    expect(response.status).toBe(200);
  };
  /** The clock where the minute has most of itself left. */
  const early = () => {
    clock.ahead += minute(Date.now()) - Date.now() + 1;
  };

  it("tells onHongbaoRaise of a minute's in one run, before whose time comes then", async () => {
    const [one, other] = [await actor(), await actor()];
    await give(admin, other, "10.00");
    early();
    // Holds a potato that burns in a minute: every 加注 gives another.
    const id = await open({
      open: "return { state: [] };",
      join: "return { players: [{ id: player.id, timers: { burn: now + 60000 } }] };",
      timer: null,
      more: `export function onHongbaoRaise({ now, raises, players, hongbao, state }) {
        return {
          state: [...state, { raises, total: hongbao.total, raised: hongbao.raised }],
          players: players.map(({ id }) => ({ id, add: 1, timers: { burn: now + 60000 }, message: "多 1 分钟", announce: "多 1 分钟" })),
        };
      }
      export function onUserTimer({ state }) { return { state: [...state, "burnt"] }; }`,
    });
    await join(id, one);
    const due = (await timers(id))[0]?.dueAt as number;
    await raise(id, other, "1.00");
    await raise(id, author, "2.50");
    expect(await timers(id)).toMatchObject([
      { userId: "", kind: "raise", key: "1", dueAt: expect.any(Number) },
      { userId: one.id, kind: "user", key: "burn", dueAt: due },
    ]);
    const [waiting] = await timers(id);
    const told = Number(waiting?.dueAt);
    // At the next whole minute, no later; nobody is shown it as a 下次更新.
    expect(told % MINUTE).toBe(0);
    expect(told).toBeLessThanOrEqual(due);
    expect(await alarmAt(id)).toBeLessThanOrEqual(told);
    expect(
      (await getPublicActivity(bindings, id)).judge?.wakeAt,
    ).toBeUndefined();
    expect(await runs(id)).toEqual([]);

    clock.ahead += due - Date.now() + 1;
    await alarm(id);
    expect(await runs(id)).toMatchObject([
      { hook: "onHongbaoRaise", dueAt: told },
    ]);
    const at = await env.DB.prepare(
      "SELECT created_at FROM activity_raises WHERE activity_id = ? ORDER BY seq",
    )
      .bind(id)
      .all<{ created_at: number }>();
    expect(await stateOf(id)).toEqual([
      {
        raises: [
          {
            id: uid(other),
            username: expect.any(String),
            amount: 100,
            at: at.results[0]?.created_at,
          },
          {
            id: uid(author),
            username: expect.any(String),
            amount: 250,
            at: at.results[1]?.created_at,
          },
        ],
        total: 450,
        raised: 350,
      },
    ]);
    expect(await people(id)).toMatchObject([{ userId: one.id, pending: 1 }]);
    // Its time was put off before it came.
    expect(await timers(id)).toMatchObject([
      { userId: one.id, kind: "user", key: "burn" },
    ]);

    // Those after are the next run's alone.
    await raise(id, other, "1.00");
    expect(await timers(id)).toMatchObject([
      { kind: "raise", key: "3" },
      { kind: "user" },
    ]);
    await pass(id, Date.now() + MINUTE);
    const state = (await stateOf(id)) as { raises: unknown[]; total: number }[];
    expect(state[1]).toMatchObject({ raises: [{ amount: 100 }], total: 550 });
    expect(state[1]?.raises).toHaveLength(1);
    const records = await judgeRecords<HookRecords>(bindings, id, author.id);
    expect(records.runs.at(-1)).toMatchObject({
      hook: "onHongbaoRaise",
      raises: [{ id: uid(other), amount: 100 }],
      answer: { players: [{ id: uid(one), add: 1 }] },
    });
  });

  it("waits for none where the code is not told of them, or it is over by then", async () => {
    const quiet = await open({ open: "return { state: 0 };" });
    await raise(quiet, author, "1.00");
    expect(await timers(quiet)).toEqual([]);
    const id = await open({
      open: "return { state: 0 };",
      timer: null,
      more: "export function onHongbaoRaise() { return { state: 'ran' }; }",
    });
    // A 加注 takes the database's own time: not in a minute about to be over.
    const left = minute(Date.now()) - Date.now();
    if (left < 5000) await new Promise((done) => setTimeout(done, left + 10));
    await env.DB.prepare("UPDATE activities SET deadline = ? WHERE id = ?")
      .bind(minute(Date.now()), id)
      .run();
    await raise(id, author, "1.00");
    expect(await timers(id)).toEqual([]);
    expect(await runs(id)).toEqual([]);
  });

  it("pauses at once for what it threw, and nothing of it is kept", async () => {
    const id = await open({
      open: "return { state: 0 };",
      timer: null,
      more: "export function onHongbaoRaise() { throw new Error('加炸了'); }",
    });
    await raise(id, author, "1.00");
    await pass(id, minute(Date.now()));
    expect(await runs(id)).toEqual([]);
    expect(
      await env.DB.prepare(
        "SELECT hook, kind, detail, paused FROM judge_run_failures WHERE activity_id = ?",
      )
        .bind(id)
        .all(),
    ).toMatchObject({
      results: [
        {
          hook: "onHongbaoRaise",
          kind: "threw",
          detail: expect.stringContaining("加炸了"),
          paused: 1,
        },
      ],
    });
    expect((await getPublicActivity(bindings, id)).judge).toMatchObject({
      paused: true,
      pausedByWake: true,
    });
  });
});

describe("试一试", () => {
  const hongbao = { title: "试", total: 100, quantity: 1, minEach: 1 };
  const tries = async (
    parts: Parameters<typeof game>[0],
    input: string,
    more: Partial<typeof hongbao> = {},
  ) => {
    const { body } = await check(author, game(parts), TESTS, { name: "钩子" });
    expect(body.check).toMatchObject({ passed: true });
    return tryMyJudge(
      bindings,
      author.id,
      String(body.check.judge?.id),
      Number(body.check.judge?.version),
      { params: {}, hongbao: { ...hongbao, ...more }, input },
    );
  };

  it("opens it, joins it and submits once, as a made-up person", async () => {
    expect(await tries({}, "add 30")).toEqual({
      judged: true,
      added: 30,
      settled: false,
      message: "加了",
    });
    expect(await tries({}, "add 200")).toMatchObject({
      added: 100,
      settled: true,
    });
    expect(await tries({}, "end")).toEqual({
      judged: true,
      added: 0,
      settled: true,
      message: "进来了",
    });
  });

  it("says what refused it, and what failed", async () => {
    expect(await tries({ join: "return { refuse: '人满了' };" }, "x")).toEqual({
      ok: false,
      refused: true,
      message: "人满了",
    });
    expect(await tries({}, "boom")).toEqual({
      failure: "error",
      detail: expect.stringContaining("炸了"),
    });
    expect(await tries({ open: "return { timer: '明天' };" }, "x")).toEqual({
      failure: "error",
      detail: expect.stringContaining("onHongbaoOpen"),
    });
  });
});
