import { env } from "cloudflare:test";
import type { JudgeCheck } from "@hb/contracts";
import { beforeEach, describe, expect, it } from "vitest";
import { mayDeployHooks, mayOpenHooks } from "../src/judge/settings";
import {
  type Actor,
  actor,
  check,
  give,
  judgeSettings,
  plus,
  settings,
} from "./code-fixtures";

// 新写法 (docs/judge-hooks-design.md): judge.js written with hooks —
// deployed, opened, joined and submitted to, and its timers run.

/** A 红包 that counts who joins and what they send, and says so in time. */
const GAME = `export const meta = { name: "钩子" };
export function onHongbaoOpen({ hongbao, now }) {
  return { state: { joined: 0 }, view: { summary: "刚开放" }, timer: now + 120000, notices: 2 };
}
export function onUserJoin({ player, state, now }) {
  if (state.joined >= 3) return { refuse: "人满了" };
  return {
    state: { joined: state.joined + 1 },
    view: { summary: "来了 " + (state.joined + 1) + " 个人" },
    players: [{ id: player.id, state: { at: now }, message: "进来了", announce: "进来了" }],
  };
}
export function onUserSubmit({ player, input, state }) {
  const [verb, arg] = input.split(" ");
  if (verb === "boom") throw new Error("炸了");
  if (verb === "add") return { players: [{ id: player.id, add: Number(arg), message: "加了" }] };
  if (verb === "cash") return { players: [{ id: player.id, settle: true, message: "拿走了" }] };
  if (verb === "at") return { timer: Number(arg) };
  return { players: [{ id: player.id, message: JSON.stringify([state, player.state]) }] };
}
export function onHongbaoTimer({ players, now, hongbao }) {
  return {
    timer: now + 60000,
    view: { summary: "到点了" },
    players: players.map(({ id }, index) => ({
      id,
      add: 5,
      message: "到点加 0.05",
      notify: true,
      ...(index === 0 ? { announce: "到点了" } : {}),
    })),
  };
}
`;
const GAME_TESTS = JSON.stringify({
  tests: [
    {
      name: "参加再加",
      open: true,
      steps: [
        {
          hook: "onUserJoin",
          who: "小明",
          at: "2026-10-24T12:00:20+08:00",
          expect: { player: { message: "进来了" } },
        },
        {
          hook: "onUserSubmit",
          who: "小明",
          input: "add 10",
          at: "2026-10-24T12:00:30+08:00",
          expect: { player: { pending: 10 } },
        },
        {
          hook: "onHongbaoTimer",
          expect: { people: { 小明: { pending: 15 } } },
        },
      ],
    },
  ],
});

let admin: Actor;
let author: Actor;

beforeEach(async () => {
  admin = await actor();
  author = await actor();
  await settings({ hongbao_enabled: 1, raise_enabled: 1 });
  await judgeSettings({
    enabled: 1,
    hooks_level: 3,
    network_enabled: 1,
    daily_deploy_limit_plus: 100,
  });
  await plus(author);
  await give(admin, author, "50.00");
});

/** What keeps a check from passing, all of it. */
const wrongWith = ({ body }: Awaited<ReturnType<typeof check>>) =>
  [
    ...(body.check.declarationProblems ?? []),
    ...(body.check.networkProblems ?? []),
    body.check.testsProblem ?? body.check.loadProblem ?? [],
    ...body.check.tests.map((test) => test.problem ?? []),
  ].flat();

/** What the check left on record of the version. */
const kept = (checked: JudgeCheck) =>
  env.DB.prepare(
    "SELECT passed, network, hooks FROM judge_checks WHERE user_id = ? AND fingerprint = ? ORDER BY created_at DESC, rowid DESC",
  )
    .bind(author.id, checked.fingerprint)
    .first<{ passed: number; network: string | null; hooks: string | null }>();

describe("部署", () => {
  it("runs the tests hook by hook and keeps what it exports", async () => {
    const checked = await check(author, GAME, GAME_TESTS, { name: "钩子" });
    const { body } = checked;
    expect(wrongWith(checked)).toEqual([]);
    expect(body.check).toMatchObject({
      passed: true,
      network: null,
      declarations: {
        meta: { name: "钩子" },
        hooks: {
          names: [
            "onUserJoin",
            "onUserSubmit",
            "onHongbaoOpen",
            "onHongbaoTimer",
          ],
          backend: null,
          only: [],
        },
      },
    });
    expect(body.check.tests).toHaveLength(1);
    const row = await kept(body.check);
    expect(row).toMatchObject({ passed: 1, network: null });
    expect(JSON.parse(row?.hooks ?? "null")).toEqual(
      body.check.declarations.hooks,
    );
    expect(
      await env.DB.prepare(
        "SELECT json_extract(declarations, '$.hooks.names[0]') AS first FROM judge_versions WHERE judge_id = ?",
      )
        .bind(body.check.judge?.id)
        .first("first"),
    ).toBe("onUserJoin");
  });

  it("holds its tests' params to its check()", async () => {
    const code = `${GAME}
export const params = [{ key: "most", label: "最多几人", type: "integer", min: 1, max: 9, default: 3 }];
export const check = ({ most }, { total }) =>
  most * 100 > total ? [{ key: "most", message: "奖池不够这么多人" }] : [];
`;
    const tests = (most: number) =>
      JSON.stringify({
        params: { most },
        tests: [
          {
            name: "参加",
            hook: "onUserJoin",
            who: "小明",
            state: { joined: 0 },
            hongbao: { total: 500 },
            expect: {},
          },
        ],
      });
    const good = await check(author, code, tests(3), { name: "钩子" });
    expect(wrongWith(good)).toEqual([]);
    expect(good.body.check.passed).toBe(true);
    const bad = await check(author, code, tests(9), {
      id: good.body.check.judge?.id ?? "",
    });
    expect(wrongWith(bad)).toEqual([
      expect.stringContaining("奖池不够这么多人"),
    ]);
  });

  it("goes on with judge() when a hook is only named in a comment", async () => {
    const code = `// 以后换成 onUserSubmit\nexport const judge = ({ input }) => ({ add: Number(input) });\n`;
    const { body } = await check(
      author,
      code,
      JSON.stringify({
        tests: [{ name: "加", input: "3", expect: { pending: 3 } }],
      }),
    );
    expect(body.check).toMatchObject({ passed: true });
    expect(body.check.declarations.hooks).toBeUndefined();
    expect(await kept(body.check)).toMatchObject({ passed: 1, hooks: null });
  });

  it("says what is wrong: both styles, a hook its tests cannot name, a failing step", async () => {
    const mixed = await check(
      author,
      `${GAME}export const judge = () => ({});`,
      GAME_TESTS,
    );
    expect(mixed.body.check).toMatchObject({
      passed: false,
      declarationProblems: [
        "judge 是旧写法，onUserJoin、onUserSubmit、onHongbaoOpen、onHongbaoTimer 是新写法，一份代码只能用一种",
      ],
    });
    const unknown = await check(
      author,
      GAME,
      JSON.stringify({
        tests: [{ name: "没有的", hook: "onUserTimer", expect: {} }],
      }),
    );
    expect(unknown.body.check.passed).toBe(false);
    expect(unknown.body.check.testsProblem).toContain("onUserTimer");
    const wrong = await check(
      author,
      GAME,
      JSON.stringify({
        tests: [
          {
            name: "加错",
            hook: "onUserSubmit",
            who: "小明",
            input: "add 1",
            players: { 小明: {} },
            expect: { player: { pending: 2 } },
          },
        ],
      }),
    );
    expect(wrong.body.check).toMatchObject({ passed: false });
    expect(wrongWith(wrong).join()).toContain("待结算");
  });

  it("keeps 联网, whose hooks alone may use it, and asks onHongbaoEnd for its three tests", async () => {
    const code = `export const network = [{ url: "https://mine.example.com/", token: true, only: ["onHongbaoEnd"] }];
export const onUserSubmit = ({ player }) => ({ players: [{ id: player.id, add: 1 }] });
export async function onHongbaoEnd({ canRetry }) {
  try {
    const answer = await fetch("https://mine.example.com/end");
    if (!answer.ok) throw new Error("没答上来");
    return {};
  } catch {
    return canRetry ? { retryAfter: 5 } : {};
  }
}
`;
    const end = (name: string, answer: object, expected: object) => ({
      name,
      hook: "onHongbaoEnd",
      fetch: [{ url: "https://mine.example.com/end", ...answer }],
      expect: expected,
    });
    const fine = end("正常", { json: {} }, {});
    const late = end("超时", { error: "timeout" }, { retryAfter: 5 });
    const broken = end("五百", { status: 500 }, { retryAfter: 5 });
    const missing = await check(
      author,
      code,
      JSON.stringify({ tests: [fine, late] }),
    );
    expect(missing.body.check).toMatchObject({
      passed: false,
      testsProblem:
        "写了 onHongbaoEnd，要有一条后端返回 500 的测试（fetch 里写 status: 500）",
    });
    const checked = await check(
      author,
      code,
      JSON.stringify({ tests: [fine, late, broken] }),
    );
    const { body } = checked;
    expect(wrongWith(checked)).toEqual([]);
    expect(body.check).toMatchObject({ passed: true });
    const row = await kept(body.check);
    expect(JSON.parse(row?.network ?? "null")).toEqual([
      { url: "https://mine.example.com/", token: true },
    ]);
    expect(JSON.parse(row?.hooks ?? "null")).toMatchObject({
      only: [["onHongbaoEnd"]],
    });
  });

  it("is open to those 判定器设置 says: nobody, the 站长, everyone", async () => {
    for (const level of [0, 1, 2]) {
      await judgeSettings({ hooks_level: level });
      const { body } = await check(author, GAME, GAME_TESTS);
      expect(body.check.passed).toBe(false);
      expect(body.check.declarationProblems?.[0]).toContain("还没开放");
    }
    const who = (allowed: typeof mayDeployHooks) =>
      [0, 1, 2, 3].map((hooksLevel) => [
        allowed({ hooksLevel }, true),
        allowed({ hooksLevel }, false),
      ]);
    // Of the 站长 and of anyone else, level by level.
    expect(who(mayDeployHooks)).toEqual([
      [false, false],
      [true, false],
      [true, false],
      [true, true],
    ]);
    expect(who(mayOpenHooks)).toEqual([
      [false, false],
      [true, false],
      [true, true],
      [true, true],
    ]);
  });
});
