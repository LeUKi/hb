import { createHash } from "node:crypto";
import { cpSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import {
  type CommandOptions,
  checkCommand,
  replayCommand,
  simulateCommand,
  startPage,
  testCommand,
} from "../../kit/cli/index.mjs";
import type { ParamDeclaration, WakeAnswer } from "../../kit/judge";
import {
  PARAM_LIMITS,
  paramValues,
  readParams,
  readTests,
  revealRows,
  secretsInView,
  seedCommitment,
  startScenario,
  TEST_DEFAULTS,
  TEST_HONGBAO_ID,
  TEST_SEED,
  wakeNext,
} from "../../kit/runtime/index.mjs";

// 先公开几行 (docs/judge-wake-design.md §7.1): what setup() and wake() may
// show of a 结束后公开 table before the end, in the runtime and in the kit's
// commands; and the columns that came with it, 多行文字 and eight of them.

const root = join(import.meta.dirname, "../..");
const MINUTE = 60_000;
const made: string[] = [];
afterAll(() => {
  for (const dir of made) rmSync(dir, { recursive: true, force: true });
});

const ROUNDS = {
  key: "rounds",
  label: "回合",
  type: "table",
  minRows: 1,
  maxRows: 10,
  revealAtEnd: true,
  columns: [
    { key: "question", label: "题目", type: "text", maxLength: 40 },
    { key: "story", label: "背景故事", type: "textarea", required: false },
    { key: "a", label: "选项一", type: "text" },
    { key: "b", label: "选项二", type: "text" },
  ],
};
const PARAMS = [
  ROUNDS,
  { key: "words", label: "暗号", type: "list", revealAtEnd: true },
  { key: "hint", label: "提示", type: "text", default: "想好再选" },
];
const row = (question: string, a = "可以", b = "不可以") => ({
  question,
  story: null,
  a,
  b,
});
const VALUES = {
  rounds: [
    row("可以吃火锅吗"),
    row("周末加班吗", "不加", "加班"),
    row("养猫还是养狗", "养猫", "养狗"),
  ],
  words: ["芝麻开门"],
  hint: "想好再选",
};

function listOf(value: unknown): ParamDeclaration[] {
  const read = readParams(value);
  if ("problems" in read) throw new Error(read.problems.join("；"));
  return read.list;
}
const problemsOf = (value: unknown) => {
  const read = readParams(value);
  return "problems" in read ? read.problems.join("；") : "";
};
const LIST = listOf(PARAMS);

/** One round every ten minutes: its row shown as it starts. */
const JUDGE = `export const params = ${JSON.stringify(PARAMS)};
const ask = (rounds, round) => ({
  view: { summary: \`第 \${round} 题：\${rounds[round - 1].question}\` },
  reveal: { rounds: round },
});
export function setup({ rounds }, { openedAt }) {
  return { state: { round: 1 }, wakeAt: openedAt + 600_000, ...ask(rounds, 1) };
}
export const judge = ({ state }) => ({ message: \`第 \${state.round} 题收到\` });
export function wake({ state, params, now }) {
  const round = state.round + 1;
  if (round > params.rounds.length) return { end: true };
  return { state: { round }, wakeAt: now + 600_000, ...ask(params.rounds, round) };
}
`;

/** A kit directory of its own with these files. */
function kit(files: Record<string, unknown>) {
  const dir = mkdtempSync(join(tmpdir(), "hb-reveal-"));
  made.push(dir);
  for (const [name, content] of Object.entries(files))
    writeFileSync(
      join(dir, name),
      typeof content === "string" ? content : JSON.stringify(content),
    );
  return dir;
}

/** A command's lines and exit code, nothing printed. */
async function run<T extends { exitCode: number }>(
  command: (options: CommandOptions) => Promise<T>,
  options: Omit<CommandOptions, "print">,
) {
  const lines: string[] = [];
  const result = await command({
    ...options,
    print: (line) => lines.push(line),
  });
  return { ...result, lines };
}

describe("a table's columns", () => {
  const columns = (count: number, more = {}) => [
    {
      ...ROUNDS,
      columns: Array.from({ length: count }, (_, index) => ({
        key: `c${index}`,
        label: `第 ${index + 1} 列`,
        type: "text",
        ...more,
      })),
    },
  ];

  it("are one to eight", () => {
    expect(PARAM_LIMITS.columns).toBe(8);
    expect(problemsOf(columns(8))).toBe("");
    expect(problemsOf(columns(9))).toContain("columns 要 1–8 列");
    expect(problemsOf(columns(0))).toContain("columns 要 1–8 列");
  });

  it("may be 多行文字: 200 字 unless it says, at most 1000, its line breaks kept", () => {
    expect(listOf([ROUNDS])).toMatchObject([
      {
        columns: [{}, { type: "textarea", maxLength: 200 }, {}, {}],
      },
    ]);
    expect(problemsOf(columns(1, { type: "textarea", maxLength: 1000 }))).toBe(
      "",
    );
    expect(
      problemsOf(columns(1, { type: "textarea", maxLength: 1001 })),
    ).toContain("maxLength");
    const told = (story: unknown) =>
      paramValues(LIST, {
        ...VALUES,
        rounds: [{ ...row("题"), story }],
      });
    expect(told(" 第一段\n\n第二段 ")).toMatchObject({
      values: { rounds: [{ story: "第一段\n\n第二段" }] },
    });
    expect(told("字".repeat(200))).toHaveProperty("values");
    expect(told("字".repeat(201))).toMatchObject({
      problems: [{ key: "rounds", message: "第 1 行的背景故事最多 200 个字" }],
    });
    // required: false: null when left empty, as any column's.
    expect(told("  ")).toMatchObject({ values: { rounds: [{ story: null }] } });
  });
});

describe("revealRows", () => {
  const { rounds } = VALUES;

  it("shows the first rows, only ever more, all of them past the last", () => {
    const first = revealRows(LIST, VALUES, null, { rounds: 1 });
    expect(first).toEqual({ shown: { rounds: rounds.slice(0, 1) } });
    if ("error" in first) throw new Error(first.error);
    for (const [asked, count] of [
      [null, 1],
      [{}, 1],
      [{ rounds: 0 }, 1],
      [{ rounds: 2 }, 2],
      [{ rounds: 99 }, 3],
    ] as const)
      expect(revealRows(LIST, VALUES, first.shown, asked)).toEqual({
        shown: { rounds: rounds.slice(0, count) },
      });
    expect(revealRows(LIST, VALUES, first.shown, { words: 1 })).toEqual({
      shown: { rounds: rounds.slice(0, 1), words: ["芝麻开门"] },
    });
    expect(revealRows(LIST, VALUES, null, { rounds: 0 })).toEqual({
      shown: null,
    });
    expect(revealRows(LIST, VALUES, null, null)).toEqual({ shown: null });
  });

  it("refuses anything but a 结束后公开 table or list", () => {
    const secret = listOf([
      { key: "answer", label: "答案", type: "text", revealAtEnd: true },
      { ...ROUNDS, key: "open", revealAtEnd: false },
    ]);
    for (const [list, key] of [
      [LIST, "nothing"],
      [LIST, "hint"],
      [secret, "answer"],
      [secret, "open"],
    ] as const)
      expect(revealRows(list, VALUES, null, { [key]: 1 })).toEqual({
        error: `reveal 的 ${key} 要是结束后公开（revealAtEnd）的表格或列表`,
      });
  });

  it("shows none of one its `when` hides", () => {
    expect(
      revealRows(LIST, { ...VALUES, rounds: null }, null, { rounds: 2 }),
    ).toEqual({ shown: null });
  });
});

describe("secretsInView with rows shown", () => {
  const leaks = (summary: string, reveal?: Record<string, number>) =>
    secretsInView(LIST, VALUES, { summary }, reveal);

  it("counts what is still hidden, not the rows shown nor what they say already", () => {
    const first = "第 1 题：可以吃火锅吗（可以 / 不可以）";
    expect(leaks(first)).toEqual(["rounds"]);
    expect(leaks(first, { rounds: 1 })).toEqual([]);
    expect(leaks("下一题：周末加班吗", { rounds: 1 })).toEqual(["rounds"]);
    expect(leaks("下一题：周末加班吗", { rounds: 2 })).toEqual([]);
    expect(leaks("芝麻开门", { rounds: 3 })).toEqual(["words"]);
    // A later row with the same options as the first.
    const again = { ...VALUES, rounds: [row("甲题"), row("乙题")] };
    expect(
      secretsInView(LIST, again, { summary: "选：可以" }, { rounds: 1 }),
    ).toEqual([]);
  });
});

describe("a scenario with reveal", () => {
  const openedAt = TEST_DEFAULTS.now;
  const start = () =>
    startScenario({
      hongbao: { total: 1000, openedAt, endsAt: openedAt + 1440 * MINUTE },
      hongbaoId: TEST_HONGBAO_ID,
      secret: TEST_SEED,
      params: VALUES,
      declared: LIST,
      shown: { rounds: VALUES.rounds.slice(0, 1) },
      wakeAt: openedAt + 10 * MINUTE,
    });
  const answering = (answer: WakeAnswer) => async () => ({ answer });

  it("carries the rows on from wake() to wake()", async () => {
    const scenario = start();
    const next = openedAt + 20 * MINUTE;
    await wakeNext(scenario, {}, answering({ wakeAt: next }));
    expect(scenario.shown?.rounds).toHaveLength(1);
    await wakeNext(
      scenario,
      {},
      answering({ reveal: { rounds: 2 }, wakeAt: next + 10 * MINUTE }),
    );
    expect(scenario.shown?.rounds).toHaveLength(2);
  });

  it("fails a wake() that reveals another param, and moves nothing", async () => {
    const scenario = start();
    const before = structuredClone(scenario);
    expect(
      await wakeNext(
        scenario,
        {},
        answering({ state: 1, reveal: { rounds: 2, hint: 1 } }),
      ),
    ).toMatchObject({
      reading: {
        error: {
          kind: "invalid",
          detail:
            "wake 的 reveal 的 hint 要是结束后公开（revealAtEnd）的表格或列表",
        },
      },
    });
    expect(scenario).toEqual(before);
  });
});

describe("tests.json with reveal", () => {
  const problemOf = (test: Record<string, unknown>, protocol = 5) => {
    const read = readTests(
      JSON.stringify({ tests: [{ name: "a", ...test }] }),
      { protocol },
    );
    return "problem" in read ? read.problem : null;
  };

  it("says what is wrong with how it is written", () => {
    const wake = (reveal: unknown) => ({
      steps: [{ wake: true, expect: { reveal } }],
    });
    const shape = "要写成 { 参数的 key: 公开到第几行 }，比如 { rounds: 1 }";
    for (const [test, problem] of [
      [wake(2), `第 1 步（定时更新）：expect.reveal ${shape}`],
      [
        wake({ rounds: "2" }),
        "第 1 步（定时更新）：expect.reveal 的 rounds 要是不小于 0 的整数",
      ],
      [{ input: "a", expect: {}, reveal: [1] }, `reveal ${shape}`],
      [
        { setup: true, reveal: { rounds: 1 }, input: "a", expect: {} },
        "写了 setup: true 就是从刚开放开始：不写 reveal",
      ],
      [
        { input: "a", expect: { reveal: { rounds: 1 } } },
        "expect 里没有 reveal 这一项",
      ],
    ] as const)
      expect(problemOf(test)).toBe(`第 1 条测试（a）：${problem}`);
    expect(problemOf(wake({ rounds: 0 }))).toBeNull();
    // None of it before protocol 5.
    expect(
      problemOf({ input: "a", expect: { ok: true }, reveal: {} }, 4),
    ).toContain("没有 reveal 这一项");
  });

  it("starts from setup()'s or the test's, follows each wake(), and says how many rows differ", async () => {
    const wake = (expected = {}) => ({ wake: true, expect: expected });
    const { lines, exitCode } = await run(testCommand, {
      dir: kit({
        "judge.js": JUDGE,
        "tests.json": {
          params: VALUES,
          tests: [
            {
              name: "从开放开始",
              setup: true,
              steps: [
                wake({ reveal: { rounds: 2, words: 0 } }),
                wake({ reveal: { rounds: 3 } }),
                wake({ end: true, reveal: { rounds: 3 } }),
              ],
            },
            {
              name: "从第 2 题开始",
              state: { round: 1 },
              reveal: { rounds: 2 },
              wakeAt: TEST_DEFAULTS.now,
              steps: [wake({ reveal: { rounds: 2 } })],
            },
            {
              name: "不对",
              setup: true,
              steps: [wake({ reveal: { rounds: 1, words: 1 } })],
            },
            {
              name: "写错了参数",
              state: { round: 1 },
              reveal: { hint: 1 },
              input: "a",
              expect: {},
            },
          ],
        },
      }),
    });
    expect(lines.filter((line) => /^[✓✗]/.test(line))).toEqual([
      expect.stringMatching(/^✓ 从开放开始/),
      expect.stringMatching(/^✓ 从第 2 题开始/),
      "✗ 不对：第 1 步（定时更新）：rounds 公开的行数（reveal）应该是 1，实际是 2；words 公开的行数（reveal）应该是 1，实际是 0",
      "✗ 写错了参数：reveal 的 hint 要是结束后公开（revealAtEnd）的表格或列表",
    ]);
    expect(lines).toContainEqual(
      expect.stringMatching(/^ {2}实际：.*"reveal":\{"rounds":2\}/),
    );
    expect(exitCode).toBe(1);
  }, 30_000);

  it("fails a setup() or wake() that reveals a param it may not", async () => {
    const wrong = JUDGE.replace(
      "reveal: { rounds: round }",
      "reveal: { hint: round }",
    );
    const said = "reveal 的 hint 要是结束后公开（revealAtEnd）的表格或列表";
    const { lines } = await run(testCommand, {
      dir: kit({
        "judge.js": wrong,
        "tests.json": {
          params: VALUES,
          tests: [
            { name: "开放", setup: true, input: "a", expect: {} },
            {
              name: "到点",
              state: { round: 1 },
              wakeAt: TEST_DEFAULTS.now,
              steps: [{ wake: true, expect: {} }],
            },
          ],
        },
      }),
    });
    expect(lines).toContain(`✗ 开放：setup 出错：返回不对：setup 的 ${said}`);
    expect(lines).toContain(
      `✗ 到点：第 1 步（定时更新）：返回不对：wake 的 ${said}`,
    );
    const simulated = await run(simulateCommand, {
      dir: kit({
        "judge.js": wrong,
        "simulate.json": {
          params: VALUES,
          submissions: [{ who: "小明", input: "a" }],
        },
      }),
    });
    expect(simulated.lines).toContain(
      `✗ setup 出错：返回不对：setup 的 ${said}`,
    );
    expect(simulated.exitCode).toBe(1);
  }, 30_000);

  it("npm run check says nothing of the rows shown, and still finds one that is not", async () => {
    const tests = {
      params: VALUES,
      tests: [
        {
          name: "三题",
          setup: true,
          steps: [
            { who: "小明", input: "a", expect: {} },
            { wake: true, expect: {} },
            { wake: true, expect: {} },
          ],
        },
      ],
    };
    const warning =
      "提醒：公开数据里出现了结束后才公开的参数 rounds 的值，开放后所有人都看得到。";
    const clean = await run(checkCommand, {
      dir: kit({ "judge.js": JUDGE, "tests.json": tests }),
    });
    expect(clean.lines).not.toContain(warning);
    expect(clean.lines.at(-1)).toBe("可以去网站部署了");
    const early = await run(checkCommand, {
      dir: kit({
        "judge.js": JUDGE.replace(
          "reveal: { rounds: round }",
          "reveal: { rounds: round - 1 }",
        ),
        "tests.json": tests,
      }),
    });
    expect(early.lines).toContain(warning);
  }, 30_000);
});

describe("the simulator and replay with reveal", () => {
  const SIMULATION = {
    hongbao: { openedAt: TEST_DEFAULTS.now },
    params: VALUES,
    submissions: [{ who: "小明", input: "可以" }],
  };

  it("npm run simulate says when more is shown, and npm run replay compares it", async () => {
    const dir = kit({ "judge.js": JUDGE, "simulate.json": SIMULATION });
    const { lines, simulation } = await run(simulateCommand, { dir });
    expect(
      lines.filter((line) => /setup|^定时更新|公开参数/.test(line)),
    ).toEqual([
      "开放时 setup",
      "  公开参数 rounds 的前 1 行（共 3 行）",
      expect.stringMatching(/^定时更新 · 第 1 次/),
      "  公开参数 rounds 的前 2 行（共 3 行）",
      expect.stringMatching(/^定时更新 · 第 2 次/),
      "  公开参数 rounds 的全部 3 行",
      expect.stringMatching(/^定时更新 · 第 3 次/),
    ]);
    expect(simulation?.setup?.reveal).toEqual({ rounds: 1 });
    if (!simulation) throw new Error("No simulation");

    const { hongbao, hongbaoId, seed } = simulation;
    const [first] = simulation.judged;
    if (!first || !("submission" in first)) throw new Error("Not judged");
    const wakes = simulation.wakes.map(
      ({ n, dueAt, input, answer, after }) => ({
        n,
        dueAt,
        at: input.now,
        after,
        title: hongbao.title,
        answer: ("answer" in answer ? answer.answer : {}) as WakeAnswer,
      }),
    );
    const [one, ...others] = wakes;
    if (!one) throw new Error("No wakes");
    const setup = {
      at: hongbao.openedAt,
      title: hongbao.title,
      state: { round: 1 },
      view: { summary: "第 1 题：可以吃火锅吗" },
      wakeAt: hongbao.openedAt + 10 * MINUTE,
      reveal: { rounds: 1 },
    };
    const replay = async (changed: Record<string, unknown> = {}) => {
      const { lines } = await run(replayCommand, {
        dir,
        cwd: kit({
          "judge-records-x.json": {
            protocol: 5,
            hongbao: {
              id: hongbaoId,
              total: hongbao.total,
              openedAt: hongbao.openedAt,
              endsAt: hongbao.endsAt,
              fingerprint: createHash("sha256").update(JUDGE).digest("hex"),
              seedCommitment: seedCommitment(hongbaoId, seed),
              seed,
            },
            params: VALUES,
            setup,
            judgments: [
              {
                at: first.submission.now,
                input: first.submission.input,
                user: first.submission.user,
                title: hongbao.title,
                verdict: { message: "第 1 题收到" },
              },
            ],
            wakes,
            ...changed,
          },
        }),
        args: ["judge-records-x.json"],
      });
      return lines;
    };
    expect((await replay()).at(-1)).toBe("1 次判定、3 次定时更新全部一致");

    const forged = await replay({
      setup: { ...setup, reveal: { rounds: 2 } },
      wakes: [
        { ...one, answer: { ...one.answer, reveal: { rounds: 3 } } },
        ...others,
      ],
    });
    expect(forged).toContain(
      '开放时 setup 不一致：reveal 记录是 {"rounds":2}，重放是 {"rounds":1}',
    );
    expect(forged).toContain(
      '第 1 次定时更新 不一致：reveal 记录是 {"rounds":3}，重放是 {"rounds":2}',
    );
    // One the code no longer writes; and a file that says nothing of it.
    const last = wakes.at(-1);
    if (!last) throw new Error("No last wake");
    const more = await replay({
      wakes: [
        ...wakes.slice(0, -1),
        { ...last, answer: { ...last.answer, reveal: { rounds: 3 } } },
      ],
    });
    expect(more).toContain(
      '第 3 次定时更新 不一致：reveal 记录是 {"rounds":3}，重放没写',
    );
    const { reveal: _setup, ...bare } = setup;
    const { reveal: _wake, ...answer } = one.answer;
    expect(
      (
        await replay({ setup: bare, wakes: [{ ...one, answer }, ...others] })
      ).at(-1),
    ).toBe("1 次判定、3 次定时更新全部一致");
  }, 60_000);

  it("npm run page gives the page and 红包信息 the rows shown, the whole table once over", async () => {
    const dir = kit({ "judge.js": JUDGE, "simulate.json": SIMULATION });
    cpSync(join(root, "kit/page"), join(dir, "page"), { recursive: true });
    const printed: string[] = [];
    const page = await startPage({
      root: dir,
      port: 0,
      print: (line) => printed.push(line),
    });
    const ask = async (path: string, body?: unknown) =>
      (
        await fetch(
          `${page.hostUrl}${path}`,
          body === undefined
            ? {}
            : { method: "POST", body: JSON.stringify(body) },
        )
      ).json();
    /** What a page's hongbao.params and 红包信息 have, the same. */
    const paramsNow = async () => {
      const { hongbao } = await ask("/api/state");
      const info = await ask(`/api/hongbao/${TEST_HONGBAO_ID}`);
      expect(info.params).toEqual(hongbao.params);
      return hongbao.params;
    };
    try {
      expect(printed).toContain("开放时公开参数 rounds 的前 1 行（共 3 行）");
      expect(await paramsNow()).toEqual({
        hint: "想好再选",
        rounds: VALUES.rounds.slice(0, 1),
      });
      const { state } = await ask("/api/wake", {});
      expect(state.wakes[0].text).toContain(
        "公开参数 rounds 的前 2 行（共 3 行）",
      );
      expect((await paramsNow()).rounds).toEqual(VALUES.rounds.slice(0, 2));
      // Which are shown only in part, as the site's page bridge says it.
      const partial = async () =>
        (await ask("/api/state")).hongbao.partialParams;
      expect(await partial()).toEqual(["rounds"]);
      await ask("/api/end", {});
      expect(await paramsNow()).toEqual(VALUES);
      expect(await partial()).toBeUndefined();
      // 重新开始: the first row alone again.
      await ask("/api/reset", {});
      expect((await paramsNow()).rounds).toHaveLength(1);
    } finally {
      await page.close();
    }
  }, 60_000);
});
