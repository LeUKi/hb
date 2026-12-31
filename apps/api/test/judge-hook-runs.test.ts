import {
  env,
  runDurableObjectAlarm,
  runInDurableObject,
} from "cloudflare:test";
import type { ActivityInput } from "@hb/contracts";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { SOURCE_HEADER } from "../src/activities/claim-service";
import { createActivity, getPublicActivity } from "../src/activities/service";
import { app } from "../src/app";
import { tryMyJudge } from "../src/judge/judges";
import { judgeData } from "../src/judge/storage";
import { runWake } from "../src/judge/wake";
import { decryptString } from "../src/security/crypto";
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

// A 红包 whose judge.js is written with hooks (docs/judge-hooks-design.md):
// opened, joined, submitted to, its timers run.

const MINUTE = 60_000;

/** What the code does as it opens; the rest of it is given. */
const game = ({
  meta = "",
  open = "return { state: { joined: 0 }, view: { summary: '等人' }, notices: 2, timer: hongbao.openedAt + 90000 };",
  join = "return { state: { joined: state.joined + 1 }, players: [{ id: player.id, state: { joinedAt: now }, message: '进来了', announce: '进来了' }] };",
  timer = "return {};",
  does = [],
  submit = true,
  more = "",
}: {
  meta?: string;
  /** Null: without onHongbaoOpen. */
  open?: string | null;
  join?: string | null;
  timer?: string | null;
  /** onUserSubmit's answer to "do <n>", JS, one after another. */
  does?: string[];
  /** False: without onUserSubmit. */
  submit?: boolean;
  /** Other exports. */
  more?: string;
} = {}) => `export const meta = { name: "钩子", raise: true, ${meta} };
${open === null ? "" : `export function onHongbaoOpen({ now, params, hongbao, state, claims }) { ${open} }`}
${join === null ? "" : `export function onUserJoin({ now, player, input, hongbao, state }) { ${join} }`}
${submit ? "export " : ""}function onUserSubmit(given) {
  const { now, player, input, param, source, hongbao, state } = given;
  const [verb, ...rest] = input.split(" ");
  const mine = (write) => ({ players: [{ id: player.id, ...write }] });
  if (verb === "boom") throw new Error("炸了");
  if (verb === "add") return mine({ add: Number(rest[0]), message: "加了", state: { last: input } });
  if (verb === "cash") return mine({ settle: true, message: "拿走了" });
  if (verb === "do") return [${does.map((answer) => `() => (${answer})`).join(", ")}][Number(rest[0])]();
  if (verb === "end") return { end: true };
  return mine({ view: { summary: "收到", data: { now, player, input, param, source, unclaimed: hongbao.unclaimed, state } } });
}
${timer === null ? "" : `export function onHongbaoTimer({ now, players, state, hongbao }) { ${timer} }`}
${more}
`;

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
  await judgeSettings({
    enabled: 1,
    hooks_level: 3,
    network_enabled: 1,
    daily_deploy_limit_plus: 100,
    daily_open_limit_plus: 100,
  });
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

const TESTS = JSON.stringify({
  tests: [
    {
      name: "加",
      hook: "onUserSubmit",
      who: "小明",
      input: "add 10",
      players: { 小明: {} },
      expect: { player: { pending: 10 } },
    },
  ],
});

async function draft(
  parts: Parameters<typeof game>[0] = {},
  extra: Partial<ActivityInput> = {},
  totalAmount = "1.00",
  tests = TESTS,
) {
  const code = game(parts);
  const { body } = await check(author, code, tests, { name: "钩子" });
  expect(
    [
      body.check.declarationProblems ?? [],
      body.check.testsProblem ?? body.check.loadProblem ?? [],
      body.check.tests.map((test) => test.problem ?? []),
    ].flat(2),
  ).toEqual([]);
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

const opens = (saved: { id: string; version: number }) =>
  post(author, `/api/me/activities/${saved.id}/open`, {
    version: saved.version,
  });

async function open(...given: Parameters<typeof draft>) {
  const saved = await draft(...given);
  const response = await opens(saved);
  expect(response.status).toBe(200);
  opened.push(saved.id);
  return saved.id;
}

const code = (id: string) =>
  env.DB.prepare("SELECT * FROM activity_code WHERE activity_id = ?")
    .bind(id)
    .first<Record<string, unknown>>() as Promise<Record<string, unknown>>;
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
const timers = async (id: string) =>
  (
    await env.DB.prepare(
      "SELECT user_id AS userId, kind, key, due_at AS dueAt, tries, title, message, enabled FROM judge_timers WHERE activity_id = ? ORDER BY kind, user_id, due_at",
    )
      .bind(id)
      .all()
  ).results;
const opening = async (id: string) =>
  JSON.parse(
    await decryptString(
      String((await code(id)).setup_ciphertext),
      env,
      judgeData(id, "setup"),
    ),
  );

type Answer = {
  status: number;
  error?: { code: string; message: string };
  body: Record<string, unknown>;
};

async function claim(
  id: string,
  user: Actor,
  body: Record<string, unknown>,
): Promise<Answer> {
  const submissionId = String(body.submissionId ?? crypto.randomUUID());
  await advanceAttemptCooldown(env.DB, user.id, submissionId);
  const response = await post(user, `/api/activities/${id}/claim`, {
    participationMode: "code",
    ...body,
    submissionId,
  });
  const answer = (await response.json()) as Record<string, unknown>;
  return {
    status: response.status,
    body: answer,
    ...(answer.error ? { error: answer.error as Answer["error"] } : {}),
  };
}
const join = (id: string, user: Actor, more: Record<string, unknown> = {}) =>
  claim(id, user, { join: true, ...more });
const submit = (
  id: string,
  user: Actor,
  input: string,
  more: Record<string, unknown> = {},
) => claim(id, user, { input, ...more });
/** What onUserSubmit was given of it, by one that says so. */
const given = (answer: Answer) =>
  (answer.body.view as { data: Record<string, unknown> }).data;
const said = (answer: Answer) => ({
  status: answer.status,
  code: answer.error?.code,
});
const uid = (user: Actor) => Number(user.externalId);

const people = async (id: string) =>
  (
    await env.DB.prepare(
      "SELECT user_id AS userId, judged, pending_minor AS pending, settled_minor AS settled, link, notice, told_last AS toldLast FROM code_judge_people WHERE activity_id = ? ORDER BY first_at, rowid",
    )
      .bind(id)
      .all()
  ).results;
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
const stateOf = async (id: string) => {
  const kept = (await code(id)).state_ciphertext;
  return kept === null
    ? null
    : JSON.parse(
        await decryptString(String(kept), env, judgeData(id, "state")),
      );
};

/** Up to the whole minute a time asked for comes due at. */
const minute = (at: number) => Math.ceil(at / MINUTE) * MINUTE;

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
      const { judge } = await getPublicActivity(
        bindings,
        await open(...given),
      );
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
          [SOURCE_HEADER]: "token",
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
        .all<{ n: number; ledger: string } & Record<string, unknown>>()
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
  ahead += Math.max(0, minute(at) - Date.now());
  await alarm(id);
}

describe("定时", () => {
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
    const next = minute(ranAt + 5 * MINUTE);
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
    ahead += at - Date.now() + 1;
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
    const again = minute(at + 1 + MINUTE);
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
    ahead += at - Date.now() + 5;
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
    ahead += minute(openedAt + 90_000) - Date.now();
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
    ahead += 5 * MINUTE;
    await alarm(id);
    expect(await runs(id)).toHaveLength(1);
    expect((await submit(id, user, "add 5")).status).toBe(200);
    expect(await runs(id)).toHaveLength(1);
    expect(await timers(id)).toHaveLength(1);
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
