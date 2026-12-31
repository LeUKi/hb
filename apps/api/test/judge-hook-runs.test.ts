import {
  env,
  runDurableObjectAlarm,
  runInDurableObject,
} from "cloudflare:test";
import type { ActivityInput } from "@hb/contracts";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createActivity, getPublicActivity } from "../src/activities/service";
import { app } from "../src/app";
import { type JudgeRow, judgeData } from "../src/judge/storage";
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
  more = "",
}: {
  meta?: string;
  /** Null: without onHongbaoOpen. */
  open?: string | null;
  join?: string | null;
  timer?: string | null;
  /** Other exports. */
  more?: string;
} = {}) => `export const meta = { name: "钩子", raise: true, ${meta} };
${open === null ? "" : `export function onHongbaoOpen({ now, params, hongbao, state, claims }) { ${open} }`}
${join === null ? "" : `export function onUserJoin({ now, player, input, hongbao, state }) { ${join} }`}
export function onUserSubmit(given) {
  const { now, player, input, param, source, hongbao, state } = given;
  const [verb, ...rest] = input.split(" ");
  const mine = (write) => ({ players: [{ id: player.id, ...write }] });
  if (verb === "boom") throw new Error("炸了");
  if (verb === "add") return mine({ add: Number(rest[0]), message: "加了", state: { last: input } });
  if (verb === "cash") return mine({ settle: true, message: "拿走了" });
  if (verb === "do") return JSON.parse(rest.join(" "));
  if (verb === "end") return { end: true };
  return mine({ message: JSON.stringify({ now, attempts: player.attempts, pending: player.pending, own: player.state, input, param, source, unclaimed: hongbao.unclaimed, state }).slice(0, 100) });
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
