import { execFileSync, spawn } from "node:child_process";
import { createHash } from "node:crypto";
import {
  cpSync,
  existsSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { afterAll, describe, expect, it, vi } from "vitest";
import {
  COMPATIBILITY_DATE,
  type CommandOptions,
  checkCommand,
  defaultsReminders,
  openSandbox,
  PROTOCOL,
  replayCommand,
  SANDBOX_MODULES,
  shotCommand,
  simulateCommand,
  startPage,
  TESTS_BYTES,
  testCommand,
} from "../../kit/cli/index.mjs";
import type { JudgeRecords, WakeAnswer } from "../../kit/judge";
import {
  allowedBy,
  hongbaoRuleProblems,
  judgeNext,
  paramsCommitment,
  readHongbaoRules,
  readNetwork,
  requestProblem,
  seedCommitment,
  sha256Text,
  startScenario,
  TEST_DEFAULTS,
  TEST_HONGBAO_ID,
  TEST_SEED,
} from "../../kit/runtime/index.mjs";
import {
  JUDGE_LIMITS,
  JUDGE_PROTOCOL,
} from "../../packages/contracts/src/judge";
import { SANDBOX_MODULES as SITE_MODULES } from "../judge-runtime";

// The kit's four commands (docs/programmable-hongbao-design.md §5) on the
// real local workerd, through wrangler's Miniflare as an author runs them.

const root = join(import.meta.dirname, "../..");
const kitDir = join(root, "kit");
const made: string[] = [];

afterAll(() => {
  for (const dir of made) rmSync(dir, { recursive: true, force: true });
});

/** A kit directory of its own: judge.js and whichever JSON files are given. */
function kit(files: Record<string, unknown>) {
  const dir = mkdtempSync(join(tmpdir(), "hb-kit-"));
  made.push(dir);
  for (const [name, content] of Object.entries(files))
    writeFileSync(
      join(dir, name),
      typeof content === "string" ? content : JSON.stringify(content),
    );
  return dir;
}

/** simulate.json of two examples while they were written with judge(). */
const JUDGE_STYLE_PLANS = {
  "number-bomb": {
    hongbao: { title: "数字炸弹", total: 3000 },
    params: { max: 100, bombs: 3 },
    submissions: [
      { who: "小明", input: "50" },
      { who: "小红", input: "25" },
      { who: "小刚", input: "12" },
      { who: "小明", input: "6" },
      { who: "小红", input: "9" },
      { who: "小刚", input: "10" },
      { who: "小明", input: "11" },
      { who: "小红", input: "50" },
      { who: "小刚", input: "70" },
    ],
  },
  "timed-guess": {
    hongbao: { title: "限时竞猜", openedAt: "2026-10-24T12:00:00+08:00" },
    params: { rounds: 2, minutes: 10 },
    submissions: [
      { who: "小明", input: "大" },
      { who: "小红", input: "小" },
      { who: "小刚", input: "小", at: "2026-10-24T12:12:00+08:00" },
    ],
  },
};
/**
 * An example as it was written with judge(), wake() and setup(), before the
 * kit's moved to 事件处理函数: the code fixtures/judge-v5 keeps, with the
 * example's own page. 判定器 written so are deployed and maintained, so the
 * commands stay tried on them.
 */
function judgeStyle(name: keyof typeof JUDGE_STYLE_PLANS) {
  const kept = JSON.parse(
    readFileSync(
      join(import.meta.dirname, `fixtures/judge-v5/${name}.json`),
      "utf8",
    ),
  );
  const dir = kit({
    "judge.js": kept.code,
    "tests.json": kept.tests,
    "simulate.json": JUDGE_STYLE_PLANS[name],
  });
  const page = join(kitDir, "examples", name, "page");
  if (existsSync(page)) cpSync(page, join(dir, "page"), { recursive: true });
  return dir;
}
/** 数字炸弹 both ways: what the site does to both is tried on both. */
const BOMBS: [string, () => string][] = [
  ["事件处理函数", () => join(kitDir, "examples/number-bomb")],
  ["judge()", () => judgeStyle("number-bomb")],
];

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

const ANSWER = "flag{n0t_s0_s1mpl3}";

/** One submission straight to a sandbox, as runTest would make it (protocol 5). */
function submissionOf(input: string) {
  return {
    input,
    now: Date.UTC(2026, 9, 24),
    user: {
      id: 1,
      username: "tester",
      name: "tester",
      avatar: null,
      level: 2 as const,
      attempts: 0,
    },
    hongbao: {
      title: "测试红包",
      total: 10000,
      unclaimed: 10000,
      remaining: 10000,
      count: 100,
      minEach: 1,
      remainingCount: 100,
      openedAt: 0,
      endsAt: Date.UTC(2027, 0, 1),
    },
    share: { min: 1, max: 10000, last: false },
    claims: [],
    state: null,
    params: {},
    player: { pending: 0, state: null, view: null },
    param: null,
    link: null,
  };
}
const SEEDS = { submission: TEST_SEED, user: TEST_SEED };

describe("the kit's sandbox", () => {
  it("is built as the site builds it", () => {
    const site = readFileSync(
      join(root, "apps/api/src/judge/sandbox.ts"),
      "utf8",
    );
    expect(SANDBOX_MODULES).toEqual(SITE_MODULES);
    expect(site).toContain(`COMPATIBILITY_DATE = "${COMPATIBILITY_DATE}"`);
    expect(PROTOCOL).toBe(JUDGE_PROTOCOL);
    expect(TESTS_BYTES).toBe(JUDGE_LIMITS.testsBytes);
    // Authors run the workerd and Miniflare the site is built with.
    const wrangler = (path: string) =>
      JSON.parse(readFileSync(join(root, path), "utf8")).devDependencies
        .wrangler;
    expect(wrangler("kit/package.json")).toBe(wrangler("package.json"));
  });

  it("has nodejs_compat and no network, and starts afresh after an endless loop", async () => {
    const sandbox = await openSandbox(`import { createHash } from "node:crypto";
export async function judge(submission) {
  if (submission.input === "loop") for (;;) {}
  if (submission.input === "net") await fetch("https://example.com/");
  return { ok: false, message: createHash("sha256").update(submission.input).digest("hex") };
}`);
    const submission = submissionOf;
    const seeds = SEEDS;
    try {
      expect(sandbox.loadMs).toEqual(expect.any(Number));
      expect(await sandbox.run(submission("a"), seeds)).toEqual({
        verdict: {
          ok: false,
          message: createHash("sha256").update("a").digest("hex"),
        },
      });
      expect(await sandbox.run(submission("net"), seeds)).toMatchObject({
        failure: "threw",
        detail: expect.stringContaining(
          "联网失败：这个红包没有联网（judge.js 没有导出 network）",
        ),
      });
      const started = Date.now();
      expect(await sandbox.run(submission("loop"), seeds)).toEqual({
        failure: "timeout",
        detail: "超过 1 秒没有判定完",
      });
      expect(Date.now() - started).toBeLessThan(5000);
      expect(sandbox.restarts).toBe(1);
      expect(await sandbox.run(submission("b"), seeds)).toMatchObject({
        verdict: { ok: false },
      });
    } finally {
      await sandbox.close();
    }
  }, 20_000);

  it("times out every judgment at once when judge.js's top level never ends", async () => {
    const sandbox = await openSandbox(`for (;;) {}
export function judge() { return { ok: false }; }`);
    try {
      expect(sandbox.loadMs).toBeNull();
      const started = Date.now();
      for (const input of ["a", "b", "c"])
        expect(await sandbox.run(submissionOf(input), SEEDS)).toEqual({
          failure: "timeout",
          detail: "judge.js 顶层的代码超过 1 秒还没跑完",
        });
      // No judgment waits for its second, nor starts workerd afresh.
      expect(Date.now() - started).toBeLessThan(500);
      expect(sandbox.restarts).toBe(0);
    } finally {
      await sandbox.close();
    }
  }, 20_000);
});

describe("npm test", () => {
  // As a developer runs it: a new process loading cli/test.mjs first. In
  // here the modules were already loaded in another order, so an import
  // cycle (words ↔ sandbox, 2026-11-02 to 11-06) broke only the real one.
  it("starts as a developer starts it, in a process of its own", () => {
    const out = execFileSync(process.execPath, ["cli/test.mjs"], {
      cwd: kitDir,
      encoding: "utf8",
    });
    expect(out.trim().split("\n").at(-1)).toMatch(/^测试 (\d+) \/ \1 通过$/);
  }, 20_000);

  it("passes on the templates, a multi-step test included", async () => {
    const { exitCode, lines } = await run(testCommand, { dir: kitDir });
    expect(lines.at(-1)).toMatch(/^测试 (\d+) \/ \1 通过$/);
    expect(lines).toContainEqual(
      expect.stringMatching(/^✓ 几个人依次猜（6 步，\d+ 毫秒/),
    );
    expect(lines).not.toContainEqual(expect.stringMatching(/慢|提醒/));
    expect(exitCode).toBe(0);
  }, 20_000);

  it("shows what the code returned when a test fails, and its console output", async () => {
    const dir = kit({
      "judge.js": `export function judge(submission) {
  console.log("收到", submission.input);
  return { ok: true, amount: 30, message: "对了" };
}`,
      "tests.json": {
        tests: [
          { name: "对了", input: "x", expect: { ok: true, amount: 30 } },
          { name: "给多了", input: "y", expect: { ok: true, amount: 50 } },
        ],
      },
    });
    const { exitCode, lines } = await run(testCommand, { dir });
    expect(lines).toEqual([
      expect.stringMatching(/^✓ 对了（\d+ 毫秒）$/),
      "  收到 x",
      "✗ 给多了：应该领到 50，实际领到 30",
      '  实际：{"ok":true,"amount":30,"add":30,"settle":true,"pending":0,"settled":30,"player":{"state":null,"view":null},"message":"对了","state":null}',
      "  收到 y",
      "测试 1 / 2 通过",
    ]);
    expect(exitCode).toBe(1);

    const only = await run(testCommand, { dir, args: ["多"] });
    expect(only.lines.at(-1)).toBe("测试 0 / 1 通过");
  }, 20_000);

  it("catches an import outside the list before running anything", async () => {
    // No tests.json: the imports are checked first.
    const dir = kit({
      "judge.js": `import { readFileSync } from "node:fs";
import _ from "lodash";
export function judge() { return { ok: false }; }`,
    });
    const { exitCode, lines } = await run(testCommand, { dir });
    expect(lines).toEqual([
      expect.stringMatching(/^✗ judge\.js 第 1 行：node:fs 不在能用的模块里/),
      "✗ judge.js 第 2 行：不能 import npm 包（lodash），要用的部分放进 judge.js",
      "先改好上面的问题，测试没跑",
    ]);
    expect(exitCode).toBe(1);
  });

  it("times out an endless loop, kills the runtime and goes on", async () => {
    const dir = kit({
      "judge.js": `export function judge(submission) {
  if (submission.input === "loop") for (;;) {}
  return { ok: false };
}`,
      "tests.json": {
        tests: [
          { name: "死循环", input: "loop", expect: { ok: false } },
          { name: "之后照常", input: "x", expect: { ok: false } },
        ],
      },
    });
    const { exitCode, lines } = await run(testCommand, { dir });
    expect(lines).toEqual([
      "✗ 死循环：超时：超过 1 秒没有判定完",
      expect.stringMatching(/^✓ 之后照常（\d+ 毫秒）$/),
      "测试 1 / 2 通过",
    ]);
    expect(exitCode).toBe(1);
  }, 20_000);

  it("times out a judgment waiting on a Promise that never settles, and goes on", async () => {
    const dir = kit({
      "judge.js": `export async function judge(submission) {
  if (submission.input === "hang") await new Promise(() => {});
  return { ok: false };
}`,
      "tests.json": {
        tests: [
          { name: "等不到", input: "hang", expect: { ok: false } },
          { name: "之后照常", input: "x", expect: { ok: false } },
        ],
      },
    });
    const { exitCode, lines } = await run(testCommand, { dir });
    expect(lines).toEqual([
      "✗ 等不到：超时：代码一直没有返回（在等一个永远不会完成的 Promise）",
      expect.stringMatching(/^✓ 之后照常（\d+ 毫秒）$/),
      "测试 1 / 2 通过",
    ]);
    expect(exitCode).toBe(1);
  }, 20_000);

  it("says when judge.js's top level is slow: online it runs in a sandbox's first judgment", async () => {
    // About 200 ms here: well past 50 ms, well short of the 1 s timeout.
    const dir = kit({
      "judge.js": `let sum = 0;
for (let i = 1; i < 3e7; i++) sum += Math.sqrt(i) % 1;
export const total = sum;
export function judge() { return { ok: false }; }`,
      "tests.json": {
        tests: [{ name: "a", input: "x", expect: { ok: false } }],
      },
    });
    const slowLoad = expect.stringMatching(
      /^提醒：judge\.js 顶层的代码跑了 \d+ 毫秒，超过 50 毫秒：线上算在每个沙箱的第一次判定里，可能超时$/,
    );
    const tested = await run(testCommand, { dir });
    expect(tested.lines).toEqual([
      expect.stringMatching(/^✓ a（\d+ 毫秒）$/),
      slowLoad,
      "测试 1 / 1 通过",
    ]);
    expect(tested.exitCode).toBe(0);
    const checked = await run(checkCommand, { dir });
    expect(checked.lines).toContainEqual(slowLoad);
    expect(checked.lines.at(-1)).toBe("可以去网站部署了");
  }, 20_000);
});

describe("npm run check", () => {
  it("passes on the templates with the site's fingerprint", async () => {
    const { exitCode, lines, fingerprint } = await run(checkCommand, {
      dir: kitDir,
    });
    const code = readFileSync(join(kitDir, "judge.js"), "utf8");
    const sha = createHash("sha256").update(code).digest("hex");
    expect(fingerprint).toBe(sha);
    expect(lines.slice(0, 3)).toEqual([
      "✓ import 都在清单里",
      "✓ 代码能加载，导出了 onUserSubmit",
      expect.stringMatching(/^✓ 测试 (\d+) \/ \1 通过$/),
    ]);
    expect(lines).toContain(`  代码指纹 ${sha}`);
    expect(lines).not.toContainEqual(expect.stringContaining("提醒"));
    expect(lines.at(-1)).toBe("可以去网站部署了");
    expect(exitCode).toBe(0);
  }, 20_000);

  it("reads files saved with CRLF or a BOM as the site gets them pasted", async () => {
    const code = readFileSync(join(kitDir, "judge.js"), "utf8");
    const windows = (text: string) => `\uFEFF${text.replace(/\n/g, "\r\n")}`;
    const dir = kit({
      "judge.js": windows(code),
      "tests.json": windows(readFileSync(join(kitDir, "tests.json"), "utf8")),
    });
    const { exitCode, lines, fingerprint } = await run(checkCommand, { dir });
    // The site's editor gives LF and no BOM: its fingerprint is of that.
    expect(fingerprint).toBe(createHash("sha256").update(code).digest("hex"));
    expect(lines.at(-1)).toBe("可以去网站部署了");
    expect(exitCode).toBe(0);
  }, 20_000);

  it("flags true randomness, which no replay can match", async () => {
    const dir = kit({
      "judge.js": `export function judge() {
  return { ok: false, message: crypto.getRandomValues(new Uint32Array(4)).join() };
}`,
      "tests.json": {
        tests: [
          { name: "可以重放", input: "x", expect: { ok: false } },
          {
            name: "真随机",
            steps: [{ who: "小明", input: "x", expect: { ok: false } }],
          },
        ],
      },
    });
    const { exitCode, lines, unstable } = await run(checkCommand, { dir });
    expect(unstable).toEqual(["可以重放", "真随机"]);
    expect(lines).toContain(
      "提醒：两次跑出的结果不一样：可以重放、真随机。用了真随机，线上没法重放",
    );
    expect(lines.at(-1)).toBe("可以去网站部署了");
    expect(exitCode).toBe(0);
  }, 20_000);

  it("says what stops a 红包 from opening", async () => {
    const dir = kit({
      "judge.js": "export function judge( {",
      "tests.json": {
        tests: [{ name: "a", input: "x", expect: { ok: false } }],
      },
    });
    const { exitCode, lines } = await run(checkCommand, { dir });
    expect(lines.slice(0, 3)).toEqual([
      "✓ import 都在清单里",
      "✗ 代码能加载、导出了 judge",
      "  代码加载不了：Failed to start Worker:",
    ]);
    expect(lines).toContainEqual(expect.stringContaining("SyntaxError"));
    expect(lines.at(-1)).toBe("还不能开放");
    expect(exitCode).toBe(1);
  }, 20_000);
});

/**
 * A 拼手气 for each who gets it right, the pool in 3: the seed decides
 * every amount, and the third takes what is left.
 */
const LUCKY = `export function judge(submission, tools) {
  if (submission.input !== "${ANSWER}") return { message: "不对" };
  return { add: tools.money.lucky("double", 3), settle: true, state: { last: submission.user.username } };
}`;
/** The same, as written before protocol 5: shares decide. */
const LUCKY_OLD = `export function judge(submission, tools) {
  if (submission.input !== "${ANSWER}") return { ok: false, message: "不对" };
  return { ok: true, amount: tools.money.lucky(), state: { last: submission.user.username } };
}`;

/** One wrong, each right in turn, then the first again. */
const turns = (people: string[]) => [
  { who: people[0] ?? "", input: "flag{guess}" },
  ...people.map((who) => ({ who, input: ANSWER })),
  { who: people[0] ?? "", input: ANSWER },
];

function simulation(people: string[]) {
  return { hongbao: { total: 1000 }, submissions: turns(people) };
}

const HOUR = 3_600_000;
const DAY = 86_400_000;
const MINUTE = 60_000;

/**
 * A run as npm run simulate made it before protocol 5 (`count` shares), on
 * that protocol's runtime: what 红包 opened then left in their records.
 */
async function simulateOld(
  code: string,
  {
    count,
    people,
    seed: text,
  }: { count: number; people: string[]; seed: string },
  protocol: number,
) {
  const seed = sha256Text(`hb.lafi.sh/judge/v1/simulate\n${text}`);
  const now = TEST_DEFAULTS.now;
  const hongbao = {
    title: "测试红包",
    total: 1000,
    count,
    minEach: 1,
    openedAt: now - HOUR,
    endsAt: now + DAY,
  };
  const scenario = startScenario({
    hongbao,
    hongbaoId: TEST_HONGBAO_ID,
    secret: seed,
    protocol,
    ...(protocol >= 3 ? { params: {} } : {}),
  });
  const sandbox = await openSandbox(code, { protocol });
  const ids = new Map<string, number>();
  const judged = [];
  try {
    for (const [index, { who, input }] of turns(people).entries()) {
      ids.set(who, ids.get(who) ?? 10001 + ids.size);
      const at = now + index * MINUTE;
      const user = { id: ids.get(who) ?? 0, username: who, level: 2 as const };
      judged.push({
        who,
        user,
        input,
        at,
        fetch: [],
        ...(await judgeNext(scenario, { user, input, at }, sandbox.run)),
      });
    }
  } finally {
    await sandbox.close();
  }
  return { hongbao, hongbaoId: TEST_HONGBAO_ID, seed, judged };
}

/** 砍一刀, its 链接参数 written as `name`. */
const cutting = (name: "param" | "link") => `export function judge(submission) {
  const mine = String(submission.user.id);
  if (!submission.${name}) return { player: { ${name}: mine } };
  return {
    message: "帮 " + submission.${name} + " 砍了",
    others: [{ id: Number(submission.${name}), add: 5, ${name}: null }],
  };
}`;
const cuts = (name: "param" | "link") => ({
  hongbao: { total: 1000 },
  submissions: [
    { who: "小明", input: "开" },
    { who: "小红", input: "砍", [name]: "10001" },
  ],
});

describe("npm run simulate", () => {
  it("runs the template", async () => {
    const { exitCode, lines } = await run(simulateCommand, { dir: kitDir });
    expect(lines.at(-1)).toMatch(/^发出 .+ \/ 总奖池 .+，\d+ 人领到钱/);
    expect(exitCode).toBe(0);
  }, 20_000);

  it("is the same for a seed, and stops judging once the pool is taken", async () => {
    const dir = kit({
      "judge.js": LUCKY,
      "simulate.json": simulation(["小明", "小红", "小刚", "小李", "小王"]),
    });
    const first = await run(simulateCommand, { dir });
    const again = await run(simulateCommand, { dir });
    const other = await run(simulateCommand, { dir, args: ["--seed", "2"] });
    expect(again.lines).toEqual(first.lines);
    expect(other.lines.slice(2)).not.toEqual(first.lines.slice(2));
    expect(first.lines.slice(0, 1)).toEqual(["测试红包：总奖池 10.00"]);
    expect(first.lines.slice(2)).toEqual([
      '第 1 次  小明  "flag{guess}"  金额没变  代码的回复：不对',
      expect.stringMatching(
        /^第 2 次 {2}小明 {2}"flag\{n0t_s0_s1mpl3\}" {2}\+\d+\.\d\d · 结算 \d+\.\d\d$/,
      ),
      expect.stringMatching(/^第 3 次 {2}小红 .* · 结算 \d+\.\d\d$/),
      expect.stringMatching(/^第 4 次 {2}小刚 .* · 结算 \d+\.\d\d$/),
      "奖池占满了，红包结束",
      '第 5 次  小李  "flag{n0t_s0_s1mpl3}"  已结束',
      '第 6 次  小王  "flag{n0t_s0_s1mpl3}"  已结束',
      '第 7 次  小明  "flag{n0t_s0_s1mpl3}"  已结束',
      "发出 10.00 / 总奖池 10.00，3 人领到钱",
    ]);
    // The code is never asked once it has ended.
    expect(
      first.simulation?.judged.map((entry) =>
        "refused" in entry ? entry.refused : "judged",
      ),
    ).toEqual([
      "judged",
      "judged",
      "judged",
      "judged",
      "ended",
      "ended",
      "ended",
    ]);
    expect(first.exitCode).toBe(0);

    const settled = await run(simulateCommand, {
      dir,
      args: ["more.json"],
      cwd: kit({ "more.json": simulation(["小明", "小红"]) }),
    });
    expect(settled.lines.at(-2)).toBe(
      '第 4 次  小明  "flag{n0t_s0_s1mpl3}"  已结算',
    );
    expect(settled.lines.at(-1)).toMatch(
      /，2 人领到钱，剩下的 \d+\.\d\d 退回$/,
    );
  }, 30_000);

  it("writes long amounts with thousands separators, as the site does", async () => {
    const dir = kit({
      "judge.js": `export function judge() {
  return { add: 123450 };
}`,
      "simulate.json": {
        hongbao: { total: 500000 },
        submissions: [{ who: "小明", input: "a" }],
      },
    });
    const { lines } = await run(simulateCommand, { dir });
    expect(lines.join("\n")).toContain(
      '小明  "a"  +1,234.50 · 待结算 1,234.50',
    );
    expect(lines.at(-1)).toBe(
      "发出 1,234.50 / 总奖池 5,000.00，1 人领到钱，剩下的 3,765.50 退回",
    );
  }, 20_000);

  it("settles at the deadline whoever the code has not", async () => {
    const dir = kit({
      "judge.js": `export function judge(submission) {
  return { add: 30, message: "攒着" };
}`,
      "simulate.json": {
        hongbao: { total: 1000 },
        submissions: [
          { who: "小明", input: "a" },
          { who: "小红", input: "b" },
          { who: "小明", input: "c" },
        ],
      },
    });
    const { lines } = await run(simulateCommand, { dir });
    expect(lines.slice(2)).toEqual([
      '第 1 次  小明  "a"  +0.30 · 待结算 0.30  代码的回复：攒着',
      '第 2 次  小红  "b"  +0.30 · 待结算 0.30  代码的回复：攒着',
      '第 3 次  小明  "c"  +0.30 · 待结算 0.60  代码的回复：攒着',
      "到截止时间，还没结算的人一起结算：小明 0.60、小红 0.30",
      "发出 0.90 / 总奖池 10.00，2 人领到钱，剩下的 9.10 退回",
    ]);
  }, 20_000);

  it("passes each submission's param and says those the code wrote (docs/liebian-design.md §1)", async () => {
    const code = cutting("param");
    const dir = kit({ "judge.js": code, "simulate.json": cuts("param") });
    const { lines, simulation: simulated } = await run(simulateCommand, {
      dir,
    });
    expect(lines.slice(2, 7)).toEqual([
      '第 1 次  小明  "开"  金额没变',
      "  小明分享时链接带上 ?p=10001",
      '第 2 次  小红（从 ?p=10001 来）  "砍"  金额没变  代码的回复：帮 10001 砍了',
      "  小明：+0.05 · 待结算 0.05",
      "  小明的链接参数清掉了",
    ]);
    const wrong = kit({
      "judge.js": "export function judge() { return {}; }",
      "simulate.json": {
        submissions: [{ who: "小明", input: "开", param: "不 行" }],
      },
    });
    const refused = await run(simulateCommand, { dir: wrong });
    expect(refused.exitCode).toBe(1);
    expect(refused.lines.join("\n")).toContain(
      "第 1 次提交（小明）：param 要是 1–64 个字母、数字、- 或 _",
    );
    // The records call it link: a replay gives it back as param.
    if (!simulated) throw new Error("No simulation");
    const records = recordsOf(simulated, code);
    expect(records.judgments.map((judgment) => judgment.link)).toEqual([
      undefined,
      "10001",
    ]);
    const replayed = await run(replayCommand, {
      dir,
      cwd: kit({ "judge-records-x.json": records }),
      args: ["judge-records-x.json"],
    });
    expect(replayed.lines.at(-1)).toBe("2 次判定全部一致");
  }, 30_000);

  it("still takes link, param's old name, from the code and in simulate.json, but not both", async () => {
    const linesOf = async (name: "param" | "link") =>
      (
        await run(simulateCommand, {
          dir: kit({ "judge.js": cutting(name), "simulate.json": cuts(name) }),
        })
      ).lines;
    expect(await linesOf("link")).toEqual(await linesOf("param"));
    const both = await run(simulateCommand, {
      dir: kit({
        "judge.js": cutting("param"),
        "simulate.json": {
          submissions: [{ who: "小明", input: "开", param: "a", link: "a" }],
        },
      }),
    });
    expect(both.exitCode).toBe(1);
    expect(both.lines.join("\n")).toContain(
      "第 1 次提交（小明）：写了 param 又写了 link：link 是 param 的旧名字，只写 param",
    );
  }, 30_000);
});

type Simulated = Pick<
  NonNullable<Awaited<ReturnType<typeof simulateCommand>>["simulation"]>,
  "hongbao" | "hongbaoId" | "seed" | "judged"
> & {
  setup?: NonNullable<
    Awaited<ReturnType<typeof simulateCommand>>["simulation"]
  >["setup"];
  wakes?: NonNullable<
    Awaited<ReturnType<typeof simulateCommand>>["simulation"]
  >["wakes"];
};

/**
 * The full records the site would give for a simulated run (records.ts),
 * opened on `protocol`: from 5, each answer as the code wrote it.
 */
function recordsOf(
  simulated: Simulated,
  code: string,
  protocol = PROTOCOL,
): JudgeRecords {
  const { hongbao, hongbaoId, seed } = simulated;
  const judgments: JudgeRecords["judgments"] = [];
  for (const entry of simulated.judged) {
    if ("refused" in entry || !entry.reading || "error" in entry.reading)
      continue;
    const { reading, submission } = entry;
    if ("add" in reading) {
      if (!("verdict" in entry.answer)) continue;
      judgments.push({
        at: submission.now,
        input: submission.input,
        user: submission.user,
        title: submission.hongbao.title,
        ...(submission.param !== null ? { link: submission.param } : {}),
        verdict: entry.answer
          .verdict as JudgeRecords["judgments"][number]["verdict"],
      });
      continue;
    }
    judgments.push({
      at: submission.now,
      input: submission.input,
      user: submission.user,
      title: submission.hongbao.title,
      verdict: {
        ok: reading.ok,
        ...(reading.ok ? { amount: reading.asked } : {}),
        ...(reading.message ? { message: reading.message } : {}),
        ...(reading.state.keep ? {} : { state: reading.state.value }),
        ...(reading.view && !reading.view.keep
          ? { view: reading.view.value }
          : {}),
        ...(reading.announce !== undefined
          ? { announce: reading.announce }
          : {}),
        ...(reading.end ? { end: true as const } : {}),
      },
      ...(reading.ok
        ? {
            paid: reading.paid,
            ...(reading.note ? { note: reading.note } : {}),
            claimedAt: entry.at,
          }
        : {}),
    });
  }
  return {
    protocol,
    hongbao: {
      id: hongbaoId,
      total: hongbao.total,
      ...(protocol < 5
        ? { count: hongbao.count, minEach: hongbao.minEach }
        : {}),
      openedAt: hongbao.openedAt,
      endsAt: hongbao.endsAt,
      fingerprint: createHash("sha256").update(code).digest("hex"),
      seedCommitment: seedCommitment(hongbaoId, seed),
      seed,
    },
    ...(simulated.setup
      ? {
          setup: {
            at: hongbao.openedAt,
            title: hongbao.title,
            ...(simulated.setup.state.keep
              ? {}
              : { state: simulated.setup.state.value }),
            ...(simulated.setup.view.keep
              ? {}
              : { view: simulated.setup.view.value }),
            ...(simulated.setup.wakeAt !== null
              ? { wakeAt: simulated.setup.wakeAt }
              : {}),
            ...(simulated.setup.notices !== null
              ? { notices: simulated.setup.notices }
              : {}),
          },
        }
      : {}),
    judgments,
    ...(simulated.wakes?.length
      ? {
          wakes: simulated.wakes.flatMap(
            ({ n, dueAt, input, answer, after }) =>
              "answer" in answer
                ? {
                    n,
                    dueAt,
                    at: input.now,
                    after,
                    title: hongbao.title,
                    answer: answer.answer as WakeAnswer,
                  }
                : [],
          ),
        }
      : {}),
  };
}

describe("npm run replay", () => {
  it("agrees with a simulated run, and says where it does not", async () => {
    const dir = kit({
      "judge.js": LUCKY,
      "simulate.json": simulation(["小明", "小红", "小刚", "小李"]),
    });
    const { simulation: simulated } = await run(simulateCommand, {
      dir,
      args: ["--seed", "replay"],
    });
    if (!simulated) throw new Error("No simulation");
    const records = recordsOf(simulated, LUCKY);
    expect(records.judgments).toHaveLength(4);
    const downloads = kit({ "judge-records-x.json": records });
    const replayed = await run(replayCommand, {
      dir,
      cwd: downloads,
      args: ["judge-records-x.json"],
    });
    expect(replayed.lines).toEqual([
      `✓ 指纹一致 ${records.hongbao.fingerprint}`,
      "✓ 种子和封存值对得上",
      "第 1 次判定 一致",
      "第 2 次判定 一致",
      "第 3 次判定 一致",
      "第 4 次判定 一致",
      "4 次判定全部一致",
    ]);
    expect(replayed.exitCode).toBe(0);

    const replayWith = (changed: unknown) => {
      writeFileSync(
        join(downloads, "judge-records-x.json"),
        JSON.stringify(changed),
      );
      return run(replayCommand, {
        dir,
        cwd: downloads,
        args: ["judge-records-x.json"],
      });
    };

    // A seed that is not the sealed one, or none yet: nothing is replayed.
    const otherSeed = await replayWith({
      ...records,
      hongbao: { ...records.hongbao, seed: "0".repeat(64) },
    });
    expect(otherSeed.lines).toEqual([
      `✓ 指纹一致 ${records.hongbao.fingerprint}`,
      "✗ 种子和封存值对不上：记录里的种子不是开放时封存的那个",
    ]);
    expect(otherSeed.exitCode).toBe(1);
    const unsealed = await replayWith({
      ...records,
      hongbao: { ...records.hongbao, seed: null },
    });
    expect(unsealed.lines).toEqual([
      `✓ 指纹一致 ${records.hongbao.fingerprint}`,
      "✗ 记录里还没有种子：红包结束后才公开，到时候再下载一次完整记录",
    ]);
    expect(unsealed.exitCode).toBe(1);
    await expect(replayWith({ ...records, protocol: 7 })).rejects.toThrow(
      "记录是第 7 版协议，这个开发包只认第 1 到第 5 版：换一个新的开发包再重放",
    );

    // The last, so the pool before the others is as it was.
    const last = records.judgments[3];
    if (!last) throw new Error("No fourth judgment");
    last.verdict = { ...last.verdict, add: 1, state: { last: "别人" } };
    const tampered = await replayWith(records);
    expect(tampered.lines).toContainEqual(
      expect.stringMatching(
        /^第 4 次判定 不一致：add 记录是 1，重放是 \d+；state 记录是 \{"last":"别人"\}，重放是 \{"last":"小刚"\}$/,
      ),
    );
    expect(tampered.lines.at(-1)).toBe("4 次判定里 1 次不一致");
    expect(tampered.exitCode).toBe(1);

    // judge.js changed since: nothing is replayed.
    writeFileSync(join(dir, "judge.js"), `${LUCKY}\n`);
    const changed = await run(replayCommand, {
      dir,
      cwd: downloads,
      args: ["judge-records-x.json"],
    });
    expect(changed.lines.slice(0, 1)).toEqual([
      "✗ 本地 judge.js 的指纹和记录里的不一样",
    ]);
    expect(changed.lines).not.toContainEqual(expect.stringContaining("次判定"));
    expect(changed.exitCode).toBe(1);
  }, 30_000);

  // The records give amounts, unit, step and points as the code saw them
  // (records.ts); a replay hands the code the same, setup() too. Before,
  // every 三方积分 and 🐟 one read as 不一致 (sweep 2026-11-21).
  const UNITS = `export const meta = { name: "按单位", points: true };
export function setup(params, hongbao) {
  return { view: { summary: "奖池 " + hongbao.total + " " + hongbao.unit } };
}
export function judge(submission, tools) {
  if (submission.input !== "${ANSWER}") return { message: "不对" };
  const add = Math.min(5, submission.hongbao.unclaimed);
  return { add, settle: true, message: "领到 " + tools.money.format(add) + " " + submission.hongbao.unit };
}`;

  const replayOf = async (records: JudgeRecords, dir: string) =>
    run(replayCommand, {
      dir,
      cwd: kit({ "judge-records-x.json": records }),
      args: ["judge-records-x.json"],
    });

  it("replays a 三方积分 红包 in its 最小单位, with its unit", async () => {
    const points = { name: "星星", unit: "星星", step: "1" };
    const dir = kit({
      "judge.js": UNITS,
      "simulate.json": {
        hongbao: { total: 1000, points },
        submissions: turns(["小明", "小红"]),
      },
    });
    const { simulation: simulated } = await run(simulateCommand, {
      dir,
      args: ["--seed", "points"],
    });
    if (!simulated) throw new Error("No simulation");
    const records = recordsOf(simulated, UNITS);
    expect(records.judgments[1]?.verdict.message).toBe("领到 5 星星");
    records.hongbao = {
      ...records.hongbao,
      unit: "星星",
      step: "1",
      points: { name: "星星", unit: "星星", host: "points.example.com" },
    };
    const replayed = await replayOf(records, dir);
    expect(replayed.lines).toContain("开放时 setup 一致");
    expect(replayed.lines.at(-1)).toBe(
      `${records.judgments.length} 次判定全部一致`,
    );
    expect(replayed.exitCode).toBe(0);
  }, 30_000);

  it("replays a 🐟 红包 with 🐟 as its unit, and an older file as LDC", async () => {
    const dir = kit({
      "judge.js": UNITS,
      "simulate.json": simulation(["小明", "小红"]),
    });
    const { simulation: simulated } = await run(simulateCommand, {
      dir,
      args: ["--seed", "fish"],
    });
    if (!simulated) throw new Error("No simulation");
    const ldc = recordsOf(simulated, UNITS);
    // An older file, without unit: LDC, as before.
    const older = await replayOf(ldc, dir);
    expect(older.lines.at(-1)).toBe(`${ldc.judgments.length} 次判定全部一致`);
    // What the site gave a 🐟 红包's code says 🐟 where LDC's says LDC.
    const fish = JSON.parse(
      JSON.stringify(ldc).replaceAll(" LDC", " 🐟"),
    ) as JudgeRecords;
    fish.hongbao = { ...fish.hongbao, unit: "🐟", step: "0.01", points: null };
    const replayed = await replayOf(fish, dir);
    expect(replayed.lines).toContain("开放时 setup 一致");
    expect(replayed.lines.at(-1)).toBe(
      `${fish.judgments.length} 次判定全部一致`,
    );
    expect(replayed.exitCode).toBe(0);
  }, 30_000);

  it("compares the 链接参数 each was written, called link in the records", async () => {
    const code = cutting("param");
    const dir = kit({ "judge.js": code, "simulate.json": cuts("param") });
    const { simulation: simulated } = await run(simulateCommand, { dir });
    if (!simulated) throw new Error("No simulation");
    // As the site gives them (ledger.ts): link, whichever name was written.
    const records = JSON.parse(
      JSON.stringify(recordsOf(simulated, code)).replaceAll(
        '"param":',
        '"link":',
      ),
    ) as JudgeRecords;
    const [first, second] = records.judgments;
    if (!first || !second) throw new Error("No two judgments");
    expect(first.verdict.player).toEqual({ link: "10001" });
    expect(second.verdict.others).toEqual([{ id: 10001, add: 5, link: null }]);
    expect((await replayOf(records, dir)).lines.at(-1)).toBe(
      "2 次判定全部一致",
    );
    first.verdict.player = { link: "zzz" };
    second.verdict.others = [{ id: 10001, add: 5, link: "yyy" }];
    const other = (param: string | null) =>
      `[{"id":10001,"add":5,"settle":false,"state":"不变","view":"不变","param":${JSON.stringify(param)},"message":null}]`;
    const differing = await replayOf(records, dir);
    expect(differing.lines.slice(2)).toEqual([
      '第 1 次判定 不一致：player.param 记录是 "zzz"，重放是 "10001"',
      `第 2 次判定 不一致：others 记录是 ${other("yyy")}，重放是 ${other(null)}`,
      "2 次判定里 2 次不一致",
    ]);
    expect(differing.exitCode).toBe(1);
    first.verdict.player = {};
    second.verdict.player = { link: null };
    const unwritten = await replayOf(records, dir);
    expect(unwritten.lines[2]).toBe(
      "第 1 次判定 不一致：记录里没写 player.param，重放写了",
    );
    expect(unwritten.lines[3]).toContain("记录里写了 player.param，重放没写");
  }, 30_000);
});

// 联网 (docs/programmable-hongbao-design.md §9): the rules, and the kit's
// commands answering requests from what the tests wrote.
describe("network", () => {
  const API = "https://api.example.com/hb/";

  it("reads the list judge.js exports, and lets out only what it names", () => {
    expect(readNetwork(undefined)).toEqual({ list: null });
    expect(readNetwork([API, "https://b.example.com"])).toEqual({
      list: [API, "https://b.example.com/"],
    });
    const problems = (value: unknown) =>
      (readNetwork(value) as { problems: string[] }).problems;
    expect(problems("x")[0]).toContain("network 要是数组");
    expect(problems([])[0]).toContain("至少写一个地址");
    expect(problems([API, API])).toEqual(["network 第 2 个和前面的重复了"]);
    expect(problems(["a", "b", "c", "d"])).toEqual(["network 最多写 3 个地址"]);
    for (const [entry, said] of [
      ["http://api.example.com/", "只能用 https://"],
      ["https://1.2.3.4/", "不能写 IP 地址"],
      ["https://[::1]/", "不能写 IP 地址"],
      ["https://localhost/", "要写完整的域名"],
      ["https://connect.linux.do/", "不能请求 linux.do 和它的子域名"],
      ["https://hb.lafi.sh/api/", "不能请求 hb.lafi.sh 和它的子域名"],
      // The host the site moved from sends every request on to it.
      ["https://meme.442224.xyz/api/", "不能请求 meme.442224.xyz 和它的子域名"],
      ["https://api.example.com:8443/", "不能带端口"],
      ["https://u:p@api.example.com/", "不能带用户名和密码"],
      ["https://api.example.com/?x=1", "不能带 ? 和 #"],
      ["https://API.example.com/hb", "要写成 https://api.example.com/hb"],
      ["https://api.example.com/a%2fb", "编码过的斜杠"],
    ] as const)
      expect(problems([entry])[0]).toContain(said);

    const list = ["https://a.example.com/api", "https://b.example.com/x/"];
    for (const [address, allowed] of [
      ["https://a.example.com/api", true],
      ["https://a.example.com/api/v1?q=1", true],
      ["https://a.example.com/apix", false],
      ["https://a.example.com/api/../admin", false],
      ["https://a.example.com/api/%2e%2e/admin", false],
      ["https://a.example.com/api/a%2Fb", false],
      ["https://a.example.com:444/api", false],
      ["http://a.example.com/api", false],
      ["https://b.example.com/x/y", true],
      ["https://b.example.com/x", false],
      ["https://c.example.com/api", false],
    ] as const)
      expect([address, allowedBy(list, address)]).toEqual([address, allowed]);
    expect(
      requestProblem(
        { method: "PUT", address: `${API}x`, headers: [], bodyBytes: 0 },
        [API],
      ),
    ).toBe("只能用 GET 和 POST");
    expect(
      requestProblem(
        {
          method: "POST",
          address: `${API}x`,
          headers: ["X-Hb-Hongbao"],
          bodyBytes: 0,
        },
        [API],
      ),
    ).toBe("不能设请求头 X-Hb-Hongbao");
    expect(
      requestProblem(
        { method: "POST", address: `${API}x`, headers: [], bodyBytes: 20_000 },
        [API],
      ),
    ).toBe("请求体超过 16 KB");
  });

  const NETWORKED = `export const network = ["${API}"];
export async function judge(submission) {
  const response = await fetch("${API}check?input=" + encodeURIComponent(submission.input));
  const answer = await response.json();
  return answer.right ? { ok: true, amount: 100, message: answer.say } : { ok: false, message: answer.say };
}
`;
  const right = (input: string) => ({
    url: `${API}check?input=${input}`,
    json: { right: true, say: "对" },
  });
  const wrong = (input: string) => ({
    url: `${API}check?input=${input}`,
    json: { right: false, say: "不对" },
  });

  it("answers requests from the tests, and fails a test that misses one or leaves one unused", async () => {
    const dir = kit({
      "judge.js": NETWORKED,
      "tests.json": {
        tests: [
          {
            name: "对",
            input: "a",
            fetch: [right("a")],
            expect: { ok: true, amount: 100, message: "对" },
          },
          {
            name: "没写返回",
            input: "b",
            expect: { ok: false },
          },
          {
            name: "多写了",
            input: "c",
            fetch: [wrong("c"), wrong("d")],
            expect: { ok: false, message: "不对" },
          },
        ],
      },
    });
    const tested = await run(testCommand, { dir });
    expect(tested.lines[0]).toMatch(/^✓ 对（\d+ 毫秒）$/);
    expect(tested.lines[1]).toContain(
      `✗ 没写返回：代码抛错：TypeError: 联网失败：测试里没写这个请求的返回：GET ${API}check?input=b`,
    );
    expect(tested.lines).toContain(
      `✗ 多写了：写了的返回没用上：GET ${API}check?input=d`,
    );
    expect(tested.exitCode).toBe(1);
    const checked = await run(checkCommand, { dir });
    expect(checked.lines).toContain(`✓ 联网：${API}`);
  }, 30_000);

  it("gives check the tests' answers too, both runs of each", async () => {
    const dir = kit({
      "judge.js": NETWORKED,
      "tests.json": {
        tests: [
          {
            name: "对",
            input: "a",
            fetch: [right("a")],
            expect: { ok: true, amount: 100, message: "对" },
          },
          {
            name: "不对",
            input: "b",
            fetch: [wrong("b")],
            expect: { ok: false, message: "不对" },
          },
        ],
      },
    });
    const checked = await run(checkCommand, { dir });
    expect(checked.lines).toContain("✓ 测试 2 / 2 通过");
    expect(checked.unstable).toEqual([]);
    expect(checked.lines.at(-1)).toBe("可以去网站部署了");
    expect(checked.exitCode).toBe(0);
  }, 30_000);

  it("says what is wrong with the list before any test runs", async () => {
    const dir = kit({
      "judge.js": `export const network = ["http://api.example.com/"];
export function judge() { return { ok: false }; }`,
      "tests.json": {
        tests: [{ name: "不发", input: "x", expect: { ok: false } }],
      },
    });
    const tested = await run(testCommand, { dir });
    expect(tested.lines).toEqual([
      "✗ network 第 1 个（http://api.example.com/）：只能用 https://",
      "先改好 judge.js 的 network，测试没跑",
    ]);
    const checked = await run(checkCommand, { dir });
    expect(checked.lines).toContain("✗ network 写得不对");
    expect(checked.exitCode).toBe(1);
  }, 30_000);

  it("replays a 联网 红包 with the answers the site got, and says where the requests differ", async () => {
    const dir = kit({
      "judge.js": NETWORKED,
      "simulate.json": {
        submissions: [
          { who: "小明", input: "a", fetch: [wrong("a")] },
          { who: "小明", input: "b", fetch: [right("b")] },
        ],
      },
    });
    const { simulation: simulated } = await run(simulateCommand, {
      dir,
      args: ["--seed", "network"],
    });
    if (!simulated) throw new Error("No simulation");
    const records = recordsOf(simulated, NETWORKED);
    const [first, second] = records.judgments;
    if (!first || !second) throw new Error("No judgments");
    // As the site's gateway kept them (records.ts).
    first.fetches = [
      {
        method: "GET",
        url: `${API}check?input=a`,
        status: 200,
        contentType: "application/json",
        response: JSON.stringify({ right: false, say: "不对" }),
        ms: 5,
      },
    ];
    second.fetches = [
      {
        method: "GET",
        url: `${API}check?input=b`,
        status: 200,
        contentType: "application/json",
        response: JSON.stringify({ right: true, say: "对" }),
        ms: 5,
      },
    ];
    const downloads = kit({ "judge-records-x.json": records });
    const replay = () =>
      run(replayCommand, {
        dir,
        cwd: downloads,
        args: ["judge-records-x.json"],
      });
    expect((await replay()).lines.slice(-3)).toEqual([
      "第 1 次判定 一致",
      "第 2 次判定 一致",
      "2 次判定全部一致",
    ]);
    first.fetches = first.fetches.map((asked) => ({
      ...asked,
      url: `${API}check?input=z`,
    }));
    writeFileSync(
      join(downloads, "judge-records-x.json"),
      JSON.stringify(records),
    );
    const differing = await replay();
    expect(differing.lines).toContain(
      `第 1 次判定 不一致：第 1 个请求 记录是 GET ${API}check?input=z，重放是 GET ${API}check?input=a；重放时代码抛错：TypeError: 联网失败：测试里没写这个请求的返回：GET ${API}check?input=a`,
    );
    expect(differing.exitCode).toBe(1);
  }, 30_000);

  it("replays a 红包 opened on the first protocol with its own runtime", async () => {
    const dir = kit({ "judge.js": LUCKY_OLD });
    const simulated = await simulateOld(
      LUCKY_OLD,
      { count: 3, people: ["小明", "小红"], seed: "v1" },
      1,
    );
    const records = recordsOf(simulated, LUCKY_OLD, 1);
    const downloads = kit({ "judge-records-x.json": records });
    const replayed = await run(replayCommand, {
      dir,
      cwd: downloads,
      args: ["judge-records-x.json"],
    });
    expect(replayed.lines.at(-1)).toBe(
      `${records.judgments.length} 次判定全部一致`,
    );
    expect(replayed.exitCode).toBe(0);
  }, 30_000);
});

// 协议第三版 (docs/judge-square-design.md §3–§5): meta, params, hongbao and
// check, through every command.
const GUESS = `export const meta = { name: "猜数字", description: "猜中的领" };
export const params = [
  { key: "max", label: "最大", type: "integer", min: 2, max: 1000, default: 100 },
  { key: "answer", label: "答案", type: "integer", secret: true },
  { key: "words", label: "提示", type: "list", required: false },
];
export const hongbao = { count: { min: 1, max: 10, default: 5 } };
export function check(params) {
  return params.answer > params.max
    ? [{ key: "answer", message: "答案不能大于最大" }]
    : [];
}
export function judge(submission) {
  const ok = Number(submission.input) === submission.params.answer;
  return ok
    ? { ok, amount: submission.share.min }
    : { ok, message: \`不对，范围 1–\${submission.params.max}\` };
}`;
const GUESS_TESTS = {
  params: { answer: 42 },
  tests: [
    { name: "猜中", input: "42", expect: { ok: true } },
    {
      name: "猜错",
      input: "7",
      expect: { ok: false, message: "不对，范围 1–100" },
    },
    {
      name: "自己的参数",
      input: "7",
      params: { answer: 7, max: 10 },
      expect: { ok: true },
    },
    {
      name: "参数不对",
      input: "7",
      params: { answer: "七" },
      expect: { ok: false },
    },
    {
      name: "没过 check",
      input: "7",
      params: { answer: 500 },
      expect: { ok: false },
    },
  ],
};

describe("协议第三版：参数", () => {
  it("npm test gives each test its params, held to the declarations and to check()", async () => {
    const dir = kit({ "judge.js": GUESS, "tests.json": GUESS_TESTS });
    const { exitCode, lines } = await run(testCommand, { dir });
    expect(lines).toEqual([
      expect.stringMatching(/^✓ 猜中（/),
      expect.stringMatching(/^✓ 猜错（/),
      expect.stringMatching(/^✓ 自己的参数（/),
      "✗ 参数不对：params 的 answer：答案要是整数",
      "✗ 没过 check：params 没通过 check：answer：答案不能大于最大",
      "测试 3 / 5 通过",
    ]);
    expect(exitCode).toBe(1);
  }, 20_000);

  it("npm run check draws the form, and says what is wrong with the declarations", async () => {
    const good = kit({
      "judge.js": GUESS,
      "tests.json": { ...GUESS_TESTS, tests: GUESS_TESTS.tests.slice(0, 3) },
    });
    const passed = await run(checkCommand, { dir: good });
    expect(passed.lines.slice(0, 6)).toEqual([
      "✓ import 都在清单里",
      "✓ 代码能加载、导出了 judge",
      "✓ 参数表单预览",
      "  最大（整数，2–1000，默认 100）",
      "  答案（整数，结束后公开）",
      "  提示（列表，选填）",
    ]);
    expect(passed.lines.at(-1)).toBe("可以去网站部署了");
    const bad = kit({
      "judge.js": `export const meta = { name: "名字太长了名字太长了名字太长了名字太长了名字" };
export const params = [{ key: "x", label: "选", type: "choice", options: [{ value: "a", label: "A" }] }];
export const hongbao = { deadline: { value: 2, unit: "weeks" } };
export function judge() { return { ok: false }; }`,
      "tests.json": {
        tests: [{ name: "一条", input: "x", expect: { ok: false } }],
      },
    });
    const failed = await run(checkCommand, { dir: bad });
    expect(failed.lines.slice(2, 6)).toEqual([
      "✗ 参数声明写得不对",
      "  meta.name 最多 20 个字",
      "  params 第 1 项（x）：options 要 2–20 个",
      '  hongbao.deadline 要写成 { value: 正整数, unit: "minutes" | "hours" | "days" }',
    ]);
    expect(failed.lines.at(-1)).toBe("还不能开放");
    expect(failed.exitCode).toBe(1);
  }, 20_000);

  it("npm run check shows the 附带网页 meta.page carries, and says what is wrong with it (judge-page §11.9)", async () => {
    const tests = {
      tests: [{ name: "一条", input: "x", expect: { ok: false } }],
    };
    const judge = (
      page: string,
    ) => `export const meta = { name: "炸弹", page: "${page}" };
export function judge() { return { ok: false }; }`;
    const good = await run(checkCommand, {
      dir: kit({
        "judge.js": judge("https://Bomb.Example.com/play"),
        "tests.json": tests,
      }),
    });
    expect(good.lines).toContain("✓ 附带网页：https://bomb.example.com/play");
    expect(good.exitCode).toBe(0);
    const bad = await run(checkCommand, {
      dir: kit({
        "judge.js": judge("https://127.0.0.1/play"),
        "tests.json": tests,
      }),
    });
    expect(bad.lines.slice(2, 4)).toEqual([
      "✗ 参数声明写得不对",
      "  meta.page：不能写 IP 地址",
    ]);
    expect(bad.exitCode).toBe(1);
  }, 20_000);

  it("npm run simulate sends the params in, and stops at ones that do not pass", async () => {
    const dir = kit({
      "judge.js": GUESS,
      "simulate.json": {
        params: { answer: 42 },
        hongbao: { total: 1000 },
        submissions: [
          { who: "小明", input: "7" },
          { who: "小红", input: "42" },
        ],
      },
    });
    const simulated = await run(simulateCommand, { dir });
    expect(simulated.lines).toContainEqual(
      expect.stringMatching(
        /^第 1 次 {2}小明 {2}"7" {2}金额没变 {2}代码的回复：不对，范围 1–100/,
      ),
    );
    expect(simulated.lines).toContainEqual(
      expect.stringMatching(/^第 2 次 {2}小红 {2}"42" {2}\+0\.01 · 结算 0\.01/),
    );
    const missing = kit({
      "judge.js": GUESS,
      "simulate.json": { submissions: [{ who: "小明", input: "7" }] },
    });
    const refused = await run(simulateCommand, { dir: missing });
    expect(refused.lines.at(-1)).toBe("✗ params 的 answer：请填写答案");
    expect(refused.exitCode).toBe(1);
  }, 30_000);

  it("npm run replay gives a third-protocol 红包 its params, and a second-protocol one its own runtime", async () => {
    const dir = kit({
      "judge.js": GUESS,
      "simulate.json": {
        params: { answer: 42, max: 50 },
        hongbao: { total: 1000 },
        submissions: [
          { who: "小明", input: "7" },
          { who: "小红", input: "42" },
        ],
      },
    });
    const { simulation: simulated } = await run(simulateCommand, { dir });
    if (!simulated) throw new Error("No simulation");
    const records = {
      ...recordsOf(simulated, GUESS),
      params: { answer: 42, max: 50, words: [] },
    };
    const downloads = kit({ "judge-records-x.json": records });
    const replayed = await run(replayCommand, {
      dir,
      cwd: downloads,
      args: ["judge-records-x.json"],
    });
    expect(replayed.lines.at(-1)).toBe("2 次判定全部一致");
    // Its secret params against their 封存值, once it is over.
    const salt = "c".repeat(64);
    const sealed = kit({
      "judge-records-x.json": {
        ...records,
        paramsSealed: {
          keys: ["answer"],
          commitment: paramsCommitment({ answer: 42 }, salt),
          salt,
        },
      },
    });
    const checked = await run(replayCommand, {
      dir,
      cwd: sealed,
      args: ["judge-records-x.json"],
    });
    expect(checked.lines).toContain("✓ 结束后公开的参数和封存值对得上");
    const forged = kit({
      "judge-records-x.json": {
        ...records,
        paramsSealed: {
          keys: ["answer"],
          commitment: paramsCommitment({ answer: 7 }, salt),
          salt,
        },
      },
    });
    const caught = await run(replayCommand, {
      dir,
      cwd: forged,
      args: ["judge-records-x.json"],
    });
    expect(caught.lines.at(-1)).toBe(
      "✗ 结束后公开的参数和封存值对不上：记录里的参数不是开放时封存的那份",
    );
    expect(caught.exitCode).toBe(1);
    // Another answer: the replay is given it, and the judgments differ.
    const other = kit({
      "judge-records-x.json": { ...records, params: { answer: 7, max: 50 } },
    });
    const differing = await run(replayCommand, {
      dir,
      cwd: other,
      args: ["judge-records-x.json"],
    });
    expect(differing.exitCode).toBe(1);

    const lucky = kit({ "judge.js": LUCKY_OLD });
    const second = await simulateOld(
      LUCKY_OLD,
      { count: 3, people: ["小明", "小红"], seed: "v2" },
      2,
    );
    const v2 = kit({
      "judge-records-x.json": recordsOf(second, LUCKY_OLD, 2),
    });
    const old = await run(replayCommand, {
      dir: lucky,
      cwd: v2,
      args: ["judge-records-x.json"],
    });
    expect(old.lines.at(-1)).toMatch(/^\d+ 次判定全部一致$/);
    expect(old.exitCode).toBe(0);
  }, 40_000);
});

// 数字炸弹, small (docs/judge-page-design.md §7): setup() hides the bomb,
// each guess narrows what everyone sees and says so in 动态, the one who
// steps on it is paid and ends the 红包.
const BOMB = `export const params = [{ key: "word", label: "暗号", type: "text", secret: true, required: false }];
export function setup() {
  const bomb = 1 + Math.floor(Math.random() * 100);
  return {
    state: { bomb, low: 1, high: 100 },
    view: { summary: "安全区间 1–100", data: { low: 1, high: 100 } },
  };
}
export function judge({ input, state, user, params, share }) {
  const guess = Number(input);
  if (!Number.isInteger(guess) || guess < state.low || guess > state.high)
    return { ok: false, message: \`要猜 \${state.low}–\${state.high} 的整数\` };
  if (guess === state.bomb)
    return { ok: true, amount: share.max, announce: \`@\${user.username} 踩中了炸弹\`, end: true };
  const low = guess < state.bomb ? guess + 1 : state.low;
  const high = guess > state.bomb ? guess - 1 : state.high;
  const said = params.word ? \`\${params.word}：\` : "";
  return {
    ok: false,
    message: "安全",
    state: { ...state, low, high },
    view: { summary: \`\${said}安全区间 \${low}–\${high}\`, data: { low, high } },
    announce: \`@\${user.username} 猜了 \${guess}，安全\`,
  };
}`;
const BOMB_STATE = { bomb: 50, low: 1, high: 100 };

describe("协议第四版：公开数据、动态和结束", () => {
  it("npm test checks view, announce and end, and turns away whoever comes after the end", async () => {
    const dir = kit({
      "judge.js": BOMB,
      "tests.json": {
        tests: [
          {
            name: "安全",
            state: BOMB_STATE,
            input: "30",
            expect: {
              ok: false,
              viewIncludes: { summary: "安全区间 31–100" },
              announce: "@tester 猜了 30，安全",
              end: false,
            },
          },
          {
            name: "踩中",
            state: BOMB_STATE,
            input: "50",
            expect: { ok: true, announce: "@tester 踩中了炸弹", end: true },
          },
          {
            name: "说错了",
            state: BOMB_STATE,
            input: "30",
            expect: {
              ok: false,
              view: { summary: "安全区间 1–29" },
              announce: "猜了 30",
              end: true,
            },
          },
          {
            name: "结束以后",
            state: BOMB_STATE,
            steps: [
              { who: "小明", input: "50", expect: { ok: true, end: true } },
              { who: "小红", input: "10", expect: { ok: false } },
            ],
          },
        ],
      },
    });
    const { exitCode, lines } = await run(testCommand, { dir });
    expect(lines[0]).toMatch(/^✓ 安全（/);
    expect(lines[1]).toMatch(/^✓ 踩中（/);
    expect(lines).toContain(
      "✗ 说错了：view 和 expect.view 不一样；动态应该是“猜了 30”，实际是“@tester 猜了 30，安全”；应该结束红包，实际没结束",
    );
    expect(lines).toContain(
      "✗ 结束以后：第 2 步（小红）：红包已经结束了，线上不会交给代码",
    );
    expect(lines.at(-1)).toBe("测试 2 / 4 通过");
    expect(exitCode).toBe(1);
  }, 20_000);

  it("npm run check warns when a secret param shows in what everyone sees", async () => {
    const dir = kit({
      "judge.js": BOMB,
      "tests.json": {
        params: { word: "芝麻开门" },
        tests: [
          {
            name: "安全",
            state: BOMB_STATE,
            input: "30",
            expect: { ok: false },
          },
        ],
      },
    });
    const { exitCode, lines } = await run(checkCommand, { dir });
    expect(lines).toContain(
      "提醒：公开数据里出现了结束后才公开的参数 word 的值，开放后所有人都看得到。",
    );
    expect(lines.at(-1)).toBe("可以去网站部署了");
    expect(exitCode).toBe(0);
  }, 20_000);

  it("npm run simulate opens with setup() and says what everyone sees, 动态 and the end", async () => {
    // 1, 2, 3, … : someone steps on the bomb, wherever setup() hid it.
    const dir = kit({
      "judge.js": BOMB,
      "simulate.json": {
        hongbao: { total: 1000 },
        submissions: Array.from({ length: 100 }, (_, index) => ({
          who: `第${index + 1}人`,
          input: String(index + 1),
        })),
      },
    });
    const { lines, simulation } = await run(simulateCommand, { dir });
    expect(lines.slice(2, 4)).toEqual([
      "开放时 setup",
      '  公开：安全区间 1–100  data {"low":1,"high":100}',
    ]);
    const state = simulation?.setup?.state;
    if (!state || state.keep) throw new Error("No state from setup()");
    const { bomb } = state.value as { bomb: number };
    if (bomb > 1) {
      expect(lines.slice(4, 7)).toEqual([
        '第 1 次  第1人  "1"  金额没变  代码的回复：安全',
        '  公开：安全区间 2–100  data {"low":2,"high":100}',
        "  动态：@第1人 猜了 1，安全",
      ]);
    }
    const hit = lines.findIndex((line) =>
      line.startsWith(
        `第 ${bomb} 次  第${bomb}人  "${bomb}"  +10.00 · 结算 10.00`,
      ),
    );
    expect(lines.slice(hit + 1, hit + 3)).toEqual([
      `  动态：@第${bomb}人 踩中了炸弹`,
      "判定器结束了这个红包",
    ]);
    if (bomb < 100)
      expect(lines[hit + 3]).toBe(
        `第 ${bomb + 1} 次  第${bomb + 1}人  "${bomb + 1}"  已结束`,
      );
  }, 30_000);

  it("npm run replay checks setup() and each view, line in 动态 and end", async () => {
    const dir = kit({
      "judge.js": BOMB,
      "simulate.json": {
        hongbao: { total: 1000 },
        submissions: Array.from({ length: 100 }, (_, index) => ({
          who: `第${index + 1}人`,
          input: String(index + 1),
        })),
      },
    });
    const { simulation } = await run(simulateCommand, { dir });
    if (!simulation) throw new Error("No simulation");
    const records = recordsOf(simulation, BOMB);
    expect(records.setup?.state).toMatchObject({ low: 1, high: 100 });
    expect(records.judgments.at(-1)?.verdict.end).toBe(true);
    const downloads = kit({ "judge-records-x.json": records });
    const replayed = await run(replayCommand, {
      dir,
      cwd: downloads,
      args: ["judge-records-x.json"],
    });
    expect(replayed.lines[2]).toBe("开放时 setup 一致");
    expect(replayed.lines.at(-1)).toBe(
      `${records.judgments.length} 次判定全部一致`,
    );
    expect(replayed.exitCode).toBe(0);
    // Another bomb at opening: setup() differs.
    const forged = kit({
      "judge-records-x.json": {
        ...records,
        setup: { ...records.setup, state: { bomb: 101, low: 1, high: 100 } },
      },
    });
    const caught = await run(replayCommand, {
      dir,
      cwd: forged,
      args: ["judge-records-x.json"],
    });
    expect(caught.lines[2]).toMatch(/^开放时 setup 不一致：state 记录是 /);
    expect(caught.exitCode).toBe(1);
    // A line in 动态 the code never wrote, and an end it never made.
    const [first, ...rest] = records.judgments;
    if (!first) throw new Error("No judgments");
    const said = kit({
      "judge-records-x.json": {
        ...records,
        judgments: [
          {
            ...first,
            verdict: { ...first.verdict, announce: "别人写的", end: true },
          },
          ...rest,
        ],
      },
    });
    const differing = await run(replayCommand, {
      dir,
      cwd: said,
      args: ["judge-records-x.json"],
    });
    expect(differing.lines[3]).toMatch(
      /^第 1 次判定 不一致：动态 记录是“别人写的”，重放是“@第1人 猜了 1，安全”；记录里结束了红包，重放没结束$|^第 1 次判定 不一致：动态 记录是“别人写的”，重放是“@第1人 踩中了炸弹”$/,
    );
    expect(differing.exitCode).toBe(1);
  }, 40_000);
});

// The six 判定器 of the first 站长精选 (docs/judge-square-design.md §9,
// §15.5), the two with 定时更新, 限时竞猜 and 少数决
// (docs/judge-wake-design.md §8), and 帖子里猜数字, with a backend
// (docs/judge-hooks-design.md §3): each passes its own tests and its check,
// declarations and all. Every one but 少数决 is written with 事件处理函数.
describe("kit/examples", () => {
  const examples = [
    "guess-number",
    "quiz",
    "daily-question",
    "by-level",
    "first-correct",
    "timed-password",
    "timed-guess",
    "minority",
    "forum-guess",
  ];
  it.each(examples)("%s passes npm test and npm run check", async (name) => {
    const dir = join(kitDir, "examples", name);
    const tested = await run(testCommand, { dir, cwd: dir, args: [] });
    expect(tested.lines.at(-1)).toMatch(/^测试 (\d+) \/ \1 通过$/);
    expect(tested.exitCode).toBe(0);
    const checked = await run(checkCommand, { dir, cwd: dir, args: [] });
    expect(checked.lines).toContain("✓ 参数表单预览");
    expect(checked.exitCode).toBe(0);
  });

  it("are written with 事件处理函数, as the template is, but for 少数决", () => {
    const folders = readdirSync(join(kitDir, "examples"), {
      withFileTypes: true,
    }).flatMap((entry) => (entry.isDirectory() ? entry.name : []));
    expect(folders).toHaveLength(13);
    const guide = readFileSync(join(kitDir, "examples/README.md"), "utf8");
    for (const name of [...folders.map((one) => `examples/${one}`), "."]) {
      const old = name === "examples/minority";
      const read = (file: string) =>
        readFileSync(join(kitDir, name, file), "utf8");
      expect(/^export (async )?function judge\b/m.test(read("judge.js"))).toBe(
        old,
      );
      const up = name === "." ? "./" : "../../";
      for (const file of ["tests", "simulate"])
        if (existsSync(join(kitDir, name, `${file}.json`)))
          expect(JSON.parse(read(`${file}.json`)).$schema).toBe(
            `${up}${file}${old ? "" : ".hooks"}.schema.json`,
          );
      // Each is in the README's table of what to start from.
      if (name !== ".")
        expect(guide).toContain(`\`${name.slice("examples/".length)}\``);
    }
  });
});

// 游戏放在自己的服务上 (docs/kit-game-guide-design.md §5): the sample's
// judge passes its own tests and check, takes 三方积分 and has no reminders.
describe("kit/examples", () => {
  it.each(["guess-number", "quiz", "timed-password"])(
    "%s has enough for as many as may get some",
    async (name) => {
      const { check } = await import(
        pathToFileURL(join(kitDir, "examples", name, "judge.js")).href
      );
      const params = { max: 100, answer: 42, winners: 501 };
      expect(check(params, { total: 500 })).toEqual([
        { key: "winners", message: "奖池不够 501 个人每人 0.01" },
      ]);
      expect(check({ ...params, winners: 500 }, { total: 500 })).toEqual([]);
    },
  );

  it("game-service gives nobody more than the site pays one of LDC", async () => {
    const { check } = await import(
      pathToFileURL(join(kitDir, "examples/game-service/judge.js")).href
    );
    const params = { prize: 50_000, rounds: 2 };
    const pool = { total: 500_000, step: "0.01" };
    expect(check(params, { ...pool, unit: "LDC" })).toEqual([
      {
        key: "prize",
        message: "每局奖励 × 每人几局是 1000.00 LDC，这个玩法每人最多 800 LDC",
      },
    ]);
    expect(check(params, { ...pool, unit: "🐟" })).toEqual([]);
    expect(
      check({ ...params, prize: 40_000 }, { ...pool, unit: "LDC" }),
    ).toEqual([]);
  });

  it.each(["forum-guess", "game-service"])(
    "%s reads the site's keys again once it is back",
    async (name) => {
      const { readSiteToken } = await import(
        `${pathToFileURL(join(kitDir, "examples", name, "service/push.mjs")).href}?again`
      );
      const pair = await crypto.subtle.generateKey(
        { name: "ECDSA", namedCurve: "P-256" },
        true,
        ["sign", "verify"],
      );
      const part = (value: unknown) =>
        Buffer.from(JSON.stringify(value)).toString("base64url");
      const site = "https://hb.example.com";
      const self = "https://game.example.com";
      const text = `${part({ alg: "ES256", kid: "k" })}.${part({
        iss: `${site}/judge`,
        aud: self,
        exp: Date.now() / 1000 + 60,
        hongbao: "h",
      })}`;
      const signature = await crypto.subtle.sign(
        { name: "ECDSA", hash: "SHA-256" },
        pair.privateKey,
        Buffer.from(text),
      );
      const token = `${text}.${Buffer.from(signature).toString("base64url")}`;
      const key = await crypto.subtle.exportKey("jwk", pair.publicKey);
      const answers = [
        () =>
          Response.json({ error: { code: "MAINTENANCE" } }, { status: 503 }),
        () => {
          throw new TypeError("fetch failed");
        },
        () => Response.json({ keys: [{ ...key, kid: "k" }] }),
      ];
      vi.stubGlobal("fetch", async () => answers.shift()?.());
      try {
        const read = () => readSiteToken(token, { site, self });
        expect(await read()).toBeNull();
        expect(await read()).toBeNull();
        expect(await read()).toMatchObject({ hongbao: "h" });
      } finally {
        vi.unstubAllGlobals();
      }
    },
  );
});

describe("kit/examples/game-service", () => {
  it("passes npm test and npm run check with nothing to remind of", async () => {
    const dir = join(kitDir, "examples", "game-service");
    const tested = await run(testCommand, { dir, cwd: dir, args: [] });
    expect(tested.lines.at(-1)).toMatch(/^测试 (\d+) \/ \1 通过$/);
    const checked = await run(checkCommand, { dir, cwd: dir, args: [] });
    expect(checked.lines.at(-1)).toBe("可以去网站部署了");
    expect(checked.lines.filter((line) => line.startsWith("提醒"))).toEqual([]);
    const file = (name: string) => readFileSync(join(dir, name), "utf8");
    expect(file("judge.js")).toContain("points: true");
    expect(file("tests.json")).toContain('"points"');
  }, 40_000);

  it("takes push.mjs as forum-guess has it: one file, in both", () => {
    const [here, there] = ["game-service", "forum-guess"].map((name) =>
      readFileSync(join(kitDir, "examples", name, "service/push.mjs"), "utf8"),
    );
    expect(here).toBe(there);
  });

  it("its service plays a round with who joined, and at the end says what each won", async () => {
    const dir = join(kitDir, "examples/game-service");
    const { service: port, site: sitePort } = await freePorts();
    const local = `http://127.0.0.1:${port}`;
    const keys = mkdtempSync(join(tmpdir(), "hb-game-"));
    made.push(keys);
    const service = spawn("bun", ["run", join(dir, "service/server.ts")], {
      env: {
        ...process.env,
        NODE_ENV: "development",
        PORT: String(port),
        SITE: `http://127.0.0.1:${sitePort}`,
        PAGE: local,
        DB: join(keys, "game.sqlite"),
        KEY_FILE: join(keys, "voucher.jwk"),
        PUSH_KEY_FILE: join(keys, "push.json"),
      },
      stdio: "ignore",
    });
    let page: Awaited<ReturnType<typeof startPage>> | undefined;
    try {
      const at = (path: string) => fetch(`${local}${path}`);
      await expect
        .poll(
          () =>
            at("/health").then(
              (one) => one.ok,
              () => false,
            ),
          { timeout: 15_000 },
        )
        .toBe(true);
      // What is deployed: judge.js with this service's own key.
      const judge = await (await at("/judge/judge.js")).text();
      expect(
        (
          await run(testCommand, {
            dir: kit({
              "judge.js": judge,
              "tests.json": await (await at("/judge/tests.json")).text(),
            }),
          })
        ).exitCode,
      ).toBe(0);
      const published = await (await at("/.well-known/hb-keys.json")).json();
      expect(published.keys).toHaveLength(1);
      expect(published.keys[0]).not.toHaveProperty("d");
      // Only the site asks for what each won.
      expect((await at("/api/result")).status).toBe(403);

      page = await startPage({
        root: kit({
          "judge.js": judge,
          "simulate.json": {
            params: { level: "easy", rounds: 2, prize: 30 },
            steps: [{ hook: "onUserJoin", who: "小明" }],
          },
        }),
        port: sitePort,
        local,
        print: () => {},
      });
      const { hostUrl } = page;
      const ask = async (path: string, body?: unknown) =>
        (
          await fetch(
            `${hostUrl}${path}`,
            body === undefined
              ? {}
              : { method: "POST", body: JSON.stringify(body) },
          )
        ).json();
      const identify = async (who: string, nonce: string) =>
        (await ask("/api/identity", { who, nonce })).token as string;

      const stranger = await talk(local);
      stranger.send({ t: "nonce" });
      const first = await stranger.until("nonce");
      stranger.send({
        t: "auth",
        token: await identify("小红", String(first.nonce)),
      });
      expect((await stranger.until("deny", "hello")).t).toBe("deny");
      stranger.close();

      expect((await ask("/api/join", { who: "小明" })).result.judged).toBe(
        true,
      );
      const player = await talk(local);
      player.send({ t: "nonce" });
      const { nonce } = await player.until("nonce");
      player.send({
        t: "auth",
        token: await identify("小明", String(nonce)),
      });
      expect((await player.until("deny", "hello")).t).toBe("hello");
      player.send({ t: "play" });
      expect(await winRound(player)).toMatchObject({ won: true, amount: 30 });
      player.close();

      // Half way, and gone: 小明 handed nothing in. The judge asks.
      const ended = await ask("/api/end", {});
      expect(ended.state.settled).toEqual([{ name: "小明", amount: "0.30" }]);
      const mine = await ask(`/api/me?who=${encodeURIComponent("小明")}`);
      expect(mine.settled).toBe("0.30");
    } finally {
      await page?.close();
      service.kill();
    }
  }, 60_000);

  it("its service's own tests pass", () => {
    // Throws when one fails.
    execFileSync("bun", ["test"], {
      cwd: join(kitDir, "examples/game-service"),
      stdio: "pipe",
    });
  }, 60_000);
});

/** Ports nothing listens on now: one for a service, and the simulator's, which takes the next one too. */
async function freePorts() {
  const { createServer } = await import("node:net");
  const held: import("node:net").Server[] = [];
  const hold = (port: number) =>
    new Promise<number>((done) => {
      const server = createServer();
      server.once("error", () => done(0));
      server.listen(port, "127.0.0.1", () => {
        held.push(server);
        const address = server.address();
        done(address && typeof address === "object" ? address.port : 0);
      });
    });
  const service = await hold(0);
  let site = await hold(0);
  while (!(await hold(site + 1))) site = await hold(0);
  for (const server of held) await new Promise((done) => server.close(done));
  return { service, site };
}

type Said = { t: string; [key: string]: unknown };

/** game-service's WebSocket, as its page opens it. */
async function talk(service: string) {
  const inbox: Said[] = [];
  let wake = () => {};
  // Node's own takes headers, which the DOM's types have no word for.
  const socket = new (
    WebSocket as unknown as new (
      url: string,
      options: { headers: Record<string, string> },
    ) => WebSocket
  )(`${service.replace(/^http/, "ws")}/ws`, { headers: { origin: service } });
  socket.addEventListener("message", ({ data }) => {
    inbox.push(JSON.parse(String(data)));
    wake();
  });
  await new Promise<void>((open, fail) => {
    socket.addEventListener("open", () => open());
    socket.addEventListener("error", () => fail(new Error("no WebSocket")));
  });
  return {
    send: (said: Said) => socket.send(JSON.stringify(said)),
    close: () => socket.close(),
    /** The next of these kinds, in the order they came. */
    async until(...kinds: string[]) {
      for (;;) {
        const at = inbox.findIndex((one) => kinds.includes(one.t));
        const found = at < 0 ? undefined : inbox.splice(at, 1)[0];
        if (found) return found;
        await new Promise<void>((done) => {
          wake = done;
        });
      }
    },
  };
}

/** One round played with a perfect memory: never more than six wrong of 12. */
async function winRound(player: Awaited<ReturnType<typeof talk>>) {
  const size = Number((await player.until("state")).size);
  const faces = new Map<number, unknown>();
  const matched = new Set<number>();
  const fresh = () =>
    Array.from({ length: size }, (_, i) => i).find((i) => !faces.has(i)) ?? 0;
  const twin = (i: number) =>
    [...faces.keys()].find(
      (j) => j !== i && !matched.has(j) && faces.get(j) === faces.get(i),
    );
  const flip = async (i: number) => {
    // The service takes ten a second.
    await new Promise((done) => setTimeout(done, 110));
    player.send({ t: "flip", i });
    const told = await player.until("flip");
    faces.set(i, told.face);
    return told;
  };
  for (;;) {
    const known = [...faces.keys()].find(
      (i) => !matched.has(i) && twin(i) !== undefined,
    );
    const one = known ?? fresh();
    await flip(one);
    const two = twin(one) ?? fresh();
    const told = await flip(two);
    if (told.match) matched.add(one).add(two);
    if (told.result) return told.result;
  }
}

// 判定器带的标题和说明 (docs/judge-square-design.md §4.1).
describe("hongbao.title 和 hongbao.note", () => {
  it("keeps them trimmed, line ends as LF, and says what is wrong", () => {
    expect(
      readHongbaoRules({
        title: " 数字炸弹 ",
        note: "第一行\r\n\n[打开网页参与游戏](#附带网页)\n",
      }),
    ).toEqual({
      rules: {
        title: "数字炸弹",
        note: "第一行\n\n[打开网页参与游戏](#附带网页)",
      },
    });
    expect(
      readHongbaoRules({ title: "字".repeat(101), note: "字".repeat(2001) }),
    ).toEqual({
      problems: ["hongbao.title 最多 100 个字", "hongbao.note 最多 2000 个字"],
    });
    expect(readHongbaoRules({ title: "", note: 3 })).toEqual({
      problems: [
        "hongbao.title 要是不空的字符串",
        "hongbao.note 要是不空的字符串",
      ],
    });
    // 打开红包页时自动打开, suggested (attached-page §2.7).
    expect(readHongbaoRules({ pageAutoOpen: true })).toEqual({
      rules: { pageAutoOpen: true },
    });
    expect(readHongbaoRules({ pageAutoOpen: "yes" })).toEqual({
      problems: ["hongbao.pageAutoOpen 要是 true 或 false"],
    });
    expect(readHongbaoRules({ name: "x" })).toEqual({
      problems: [
        "hongbao 里不认识 name：只能写 count、total、minEach、deadline、prompt、humanCheck、pageAutoOpen、title、note",
      ],
    });
  });
});

// 发多少's range in the 红包's own unit (sweep 2026-11-21): the form
// scales a meta.points judge's min and max by the step, as its default,
// and words them in the 三方积分's unit.
describe("hongbaoRuleProblems", () => {
  it("says the pool's range in LDC, or in the unit it is given", () => {
    expect(
      hongbaoRuleProblems({ total: { min: 123_450 } }, { total: 100 }),
    ).toEqual([
      { field: "total", message: "这个判定器要求总奖池 至少 1,234.50 LDC" },
    ]);
    const rules = { total: { min: 100, max: 5000 } };
    expect(hongbaoRuleProblems(rules, { total: 1000 })).toEqual([]);
    expect(hongbaoRuleProblems(rules, { total: 50 })).toEqual([
      { field: "total", message: "这个判定器要求总奖池 1.00–50.00 LDC" },
    ]);
    // 1 星星 is 100 分: in 分, 1000 星星 is within 100–5000 星星.
    const step = 100;
    const stars = {
      format: (minor: number) => String(minor / step),
      unit: "星星",
    };
    const scaled = { total: { min: 100 * step, max: 5000 * step } };
    expect(hongbaoRuleProblems(scaled, { total: 1000 * step }, stars)).toEqual(
      [],
    );
    expect(hongbaoRuleProblems(scaled, { total: 6000 * step }, stars)).toEqual([
      { field: "total", message: "这个判定器要求总奖池 100–5000 星星" },
    ]);
    expect(
      hongbaoRuleProblems({ total: { min: 5 * step } }, { total: step }, stars),
    ).toEqual([
      { field: "total", message: "这个判定器要求总奖池 至少 5 星星" },
    ]);
  });
});

// 附带网页 (docs/judge-page-design.md §11.10): the samples with a page,
// the SDK the kit serves, and npm run page's simulator.
describe("附带网页", () => {
  it.each(["number-bomb", "scratch-card", "hot-potato"])(
    "examples/%s passes npm test and npm run check, and has a page",
    async (name) => {
      const dir = join(kitDir, "examples", name);
      const tested = await run(testCommand, { dir, cwd: dir, args: [] });
      expect(tested.lines.at(-1)).toMatch(/^测试 (\d+) \/ \1 通过$/);
      const checked = await run(checkCommand, { dir, cwd: dir, args: [] });
      expect(checked.lines.at(-1)).toBe("可以去网站部署了");
      expect(readFileSync(join(dir, "page/index.html"), "utf8")).toContain(
        '<script src="https://hb.lafi.sh/sdk/v1.js"></script>',
      );
    },
    40_000,
  );

  it("serves the site's own SDK", () => {
    expect(readFileSync(join(kitDir, "cli/page/sdk-v1.js"), "utf8")).toBe(
      readFileSync(join(root, "apps/web/public/sdk/v1.js"), "utf8"),
    );
  });

  it("--local: the judge's { url, token: true } requests and its meta.page answered by a service on this computer", async () => {
    const { createServer } = await import("node:http");
    const asked: { path: string; token: string | null; body: string }[] = [];
    const service = createServer((request, response) => {
      const chunks: Buffer[] = [];
      request.on("data", (chunk: Buffer) => chunks.push(chunk));
      request.on("end", () => {
        asked.push({
          path: request.url ?? "",
          token: (request.headers["x-hb-token"] as string) ?? null,
          body: Buffer.concat(chunks).toString("utf8"),
        });
        if (request.url?.startsWith("/play/"))
          return response
            .writeHead(200, {
              "content-type": "text/html; charset=utf-8",
              "content-security-policy":
                "default-src 'self' https:; frame-ancestors 'self' https://hb.lafi.sh",
              "x-frame-options": "SAMEORIGIN",
            })
            .end(
              '<script src="https://hb.lafi.sh/sdk/v1.js"></script><p>本机的网页</p>',
            );
        response
          .writeHead(200, { "content-type": "application/json" })
          .end(JSON.stringify({ add: 25 }));
      });
    });
    await new Promise<void>((done) => service.listen(0, "127.0.0.1", done));
    const address = service.address();
    if (!address || typeof address === "string") throw new Error("NO_PORT");
    const local = `http://127.0.0.1:${address.port}`;
    const dir = kit({
      "judge.js": `export const meta = { name: "本机联调", page: "https://game.example.com/play/" };
export const network = [{ url: "https://game.example.com/api/", token: true }];
export async function judge({ user }) {
  try {
    const answer = await (await fetch("https://game.example.com/api/judge?x=1", { method: "POST", body: JSON.stringify({ id: user.id }) })).json();
    return { add: answer.add, settle: true, message: "收到" };
  } catch {
    return { message: "连不上" };
  }
}`,
      "simulate.json": {
        hongbao: { title: "本机联调", total: 1000 },
        submissions: [{ who: "小明", input: "来" }],
      },
    });
    try {
      const simulated = await run(simulateCommand, {
        dir,
        args: ["--local", local],
      });
      expect(simulated.exitCode).toBe(0);
      expect(simulated.lines.join("\n")).toContain(
        `--local：带 X-Hb-Token 的请求改发到 ${local}，路径不变`,
      );
      expect(simulated.lines.join("\n")).toContain("结算 0.25");
      const judged = asked.find((item) => item.path === "/api/judge?x=1");
      expect(judged?.body).toBe(JSON.stringify({ id: 10001 }));
      const claims = JSON.parse(
        Buffer.from(
          (judged?.token ?? "").split(".")[1] ?? "",
          "base64url",
        ).toString("utf8"),
      );
      // Signed for the address asked, as the site signs for the one online.
      expect(claims).toMatchObject({ aud: local, judge: "test" });
      expect(claims.iss).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/judge$/);
      const page = await startPage({
        root: dir,
        port: 0,
        local,
        print: () => {},
      });
      try {
        expect(page.served).toBe(`${local}/play/`);
        const answer = await fetch(`${page.pageUrl}/play/`);
        // It lets the site embed it alone: the simulator is let too.
        expect(answer.headers.get("x-frame-options")).toBeNull();
        expect(answer.headers.get("content-security-policy")).toBe(
          "default-src 'self' https:",
        );
        const html = await answer.text();
        expect(html).toContain("本机的网页");
        expect(html).toContain(`<script src="${page.hostUrl}/sdk/v1.js">`);
      } finally {
        await page.close();
      }
      await expect(
        run(simulateCommand, { dir, args: ["--local", "https://a.dev"] }),
      ).rejects.toThrow("--local 要写本机服务的地址");
    } finally {
      await new Promise((done) => service.close(done));
    }
  });

  it("npm run page: the 红包 page and the page on two addresses, the SDK pointed here, submissions judged by judge.js", async () => {
    const lines: string[] = [];
    const page = await startPage({
      root: judgeStyle("number-bomb"),
      port: 0,
      cooldown: 60,
      // 链接参数 (--param): the ?p= the 红包 page is opened with.
      param: "sharer-1",
      print: (line) => lines.push(line),
    });
    try {
      expect(new URL(page.hostUrl).hostname).toBe("127.0.0.1");
      expect(new URL(page.pageUrl).hostname).toBe("localhost");
      const host = await (await fetch(page.hostUrl)).text();
      expect(host).toContain("<title>模拟器</title>");
      expect(host).toContain(`"pageOrigin":"${page.pageUrl}"`);
      expect(host).toContain(`"param":"sharer-1"`);
      const html = await (await fetch(`${page.pageUrl}/`)).text();
      expect(html).toContain(`<script src="${page.hostUrl}/sdk/v1.js">`);
      expect(html).not.toContain("https://hb.lafi.sh/sdk/v1.js");
      expect(await (await fetch(`${page.hostUrl}/sdk/v1.js`)).text()).toBe(
        readFileSync(join(kitDir, "cli/page/sdk-v1.js"), "utf8"),
      );
      // Nothing outside page/.
      expect(
        (await fetch(`${page.pageUrl}/..%2Fjudge.js`)).status,
      ).toBeGreaterThanOrEqual(400);
      const state = await (await fetch(`${page.hostUrl}/api/state`)).json();
      expect(state.hongbao).toMatchObject({
        title: "数字炸弹",
        code: true,
        status: "active",
        // No shares from protocol 5: what is left unclaimed instead.
        shares: null,
        pool: "30.00",
        unclaimed: "30.00",
        judged: 0,
      });
      expect(state.view.summary).toBe("第 1 颗炸弹 · 安全区间 1–100");
      const submit = async (who: string, input: string) =>
        (
          await fetch(`${page.hostUrl}/api/submit`, {
            method: "POST",
            body: JSON.stringify({ who, input }),
          })
        ).json();
      // What it moved for them too (multi-prize §4.4).
      expect((await submit("小明", "500")).result).toEqual({
        judged: true,
        claimed: false,
        reply: "请猜 1 到 100 之间的整数",
        added: "0.00",
        pending: "0.00",
        settled: false,
      });
      expect((await submit("小明", "7")).result).toMatchObject({
        judged: false,
        reason: "cooldown",
      });
      expect((await submit("没登录", "7")).result).toEqual({
        judged: false,
        reason: "login",
      });
      expect((await submit("小红", "第一行\n第二行")).result).toEqual({
        judged: false,
        reason: "invalid_input",
        message: "只能输入一行",
      });
      const mine = await (
        await fetch(
          `${page.hostUrl}/api/mine?who=${encodeURIComponent("小明")}`,
        )
      ).json();
      expect(mine).toMatchObject({
        total: 1,
        items: [
          { n: 1, input: "500", claimed: false, added: "0.00", settled: false },
        ],
        next: null,
      });
      // hb.people(): those judged only, not who was turned away.
      expect(await (await fetch(`${page.hostUrl}/api/people`)).json()).toEqual([
        {
          id: expect.any(Number),
          name: "小明",
          avatar: expect.stringMatching(/^data:image/),
        },
      ]);
      // hb.me()'s 待结算 and hb.myView(), as the site gives them.
      expect(
        await (
          await fetch(
            `${page.hostUrl}/api/me?who=${encodeURIComponent("小明")}`,
          )
        ).json(),
      ).toEqual({
        pending: "0.00",
        settled: null,
        myView: null,
        // What the judge wrote as their player.param (liebian-design §1).
        param: null,
        // No 定时更新 to come tells them anything.
        notices: null,
        // The simulator counts the cooldown down (docs/kit-simulator-design.md).
        cooldownUntil: expect.any(Number),
      });
      expect(
        await (
          await fetch(
            `${page.hostUrl}/api/me?who=${encodeURIComponent("小红")}`,
          )
        ).json(),
      ).toEqual({
        pending: null,
        settled: null,
        myView: null,
        param: null,
        notices: null,
        cooldownUntil: null,
      });
      expect(lines).toContain(
        '小明  "500"  金额没变  代码的回复：请猜 1 到 100 之间的整数',
      );
      // 快进到截止 (kit-simulator-design §2): everyone left settled then.
      const ended = await (
        await fetch(`${page.hostUrl}/api/end`, { method: "POST", body: "{}" })
      ).json();
      expect(ended.settled).toEqual(["小明 0.00"]);
      expect(ended.state).toMatchObject({
        hongbao: { status: "ended" },
        endedBy: "deadline",
        settled: [{ name: "小明", amount: "0.00" }],
      });
      // 认人 (docs/page-identity-design.md §4): signed with this run's key,
      // iss this fake page, aud the page; its keys check it.
      const identity = await (
        await fetch(`${page.hostUrl}/api/identity`, {
          method: "POST",
          body: JSON.stringify({ who: "小明", nonce: "nonce-1234" }),
        })
      ).json();
      expect(identity.user).toEqual({
        id: "10001",
        username: "小明",
        name: "小明",
        level: 2,
        // The simulator's picture of them, in the token too.
        avatar: expect.stringMatching(/^data:image\/svg\+xml,/),
      });
      const [header, claims, signature] = identity.token.split(".");
      const decode = (part: string) =>
        JSON.parse(Buffer.from(part, "base64url").toString("utf8"));
      const { keys } = await (
        await fetch(`${page.hostUrl}/api/page-identity/keys`)
      ).json();
      const key = await crypto.subtle.importKey(
        "jwk",
        keys.find((item: { kid: string }) => item.kid === decode(header).kid),
        { name: "ECDSA", namedCurve: "P-256" },
        false,
        ["verify"],
      );
      expect(
        await crypto.subtle.verify(
          { name: "ECDSA", hash: "SHA-256" },
          key,
          Buffer.from(signature, "base64url"),
          new TextEncoder().encode(`${header}.${claims}`),
        ),
      ).toBe(true);
      expect(decode(claims)).toMatchObject({
        iss: page.hostUrl,
        aud: page.pageUrl,
        sub: "10001",
        hongbao: "test",
        sender: "10000",
        judge: "test",
        judgeVersion: 0,
        nonce: "nonce-1234",
        avatar: identity.user.avatar,
      });
      // 红包信息 (docs/judge-address-design.md §13.4), as the site's: ended
      // once fast-forwarded, its params as simulate.json has them.
      const info = await fetch(`${page.hostUrl}/api/hongbao/test`);
      expect(info.headers.get("access-control-allow-origin")).toBe("*");
      expect(await info.json()).toEqual({
        id: "test",
        status: "ended",
        paused: false,
        sender: "10000",
        judge: { id: "test", version: 0 },
        fingerprint: expect.stringMatching(/^[0-9a-f]{64}$/),
        params: expect.any(Object),
        // Its pool and times (§13.7): simulate.json's 红包, nobody won, and
        // the default clock (12:00 Beijing time, opened an hour before).
        unit: "LDC",
        step: "0.01",
        points: null,
        pool: "30.00",
        raised: "0.00",
        raises: null,
        unclaimed: "30.00",
        units: { pool: 3000, raised: 0, unclaimed: 3000 },
        openedAt: "2026-10-24T03:00:00.000Z",
        deadlineAt: "2026-10-25T04:00:00.000Z",
        page: null,
        pageAt: null,
        scope: null,
      });
      expect(
        (
          await fetch(`${page.hostUrl}/api/identity`, {
            method: "POST",
            body: JSON.stringify({ who: "没登录" }),
          })
        ).status,
      ).toBe(400);
    } finally {
      await page.close();
    }
  }, 40_000);

  // 2026-11-02: two players at once both started from the same state, and
  // the later write lost the other's (a dig gone from 矿洞夺宝's board).
  it("npm run page: the page gets the site's permissions, no more and no fewer", () => {
    // Wherever the site's frame has them (shell/attached-page.tsx, page-frame.tsx).
    const shell = join(root, "apps/web/src/components/shell");
    const site = readdirSync(shell)
      .filter((file) => file.endsWith(".tsx"))
      .map((file) => readFileSync(join(shell, file), "utf8"))
      .join("\n");
    const listed = (name: string) =>
      [
        ...(site
          .match(new RegExp(`const ${name} = \\[([\\s\\S]*?)\\]\\.join`))?.[1]
          ?.matchAll(/^\s*"([a-z-]+)",/gm) ?? []),
      ].map((found) => found[1]);
    expect(listed("PAGE_SANDBOX").length).toBeGreaterThan(5);
    expect(listed("PAGE_FEATURES").length).toBeGreaterThan(5);
    // The 红包 page's, and the form step's (docs/judge-wake-design.md §7.2).
    for (const file of ["host.html", "form.html"]) {
      const here = readFileSync(join(root, "kit/cli/page", file), "utf8");
      const allowed = (name: string) =>
        here.match(new RegExp(`const ${name} =\\s*"([^"]+)"`))?.[1];
      expect(allowed("PAGE_SANDBOX")).toBe(listed("PAGE_SANDBOX").join(" "));
      expect(allowed("PAGE_FEATURES")).toBe(listed("PAGE_FEATURES").join("; "));
    }
  });

  it.each(BOMBS)(
    "npm run page: two submissions at once are judged one after the other, as on the site（%s）",
    async (_, root) => {
      const page = await startPage({
        root: root(),
        port: 0,
        cooldown: 0,
        print: () => {},
      });
      try {
        const submit = async (who: string, input: string) =>
          (
            await fetch(`${page.hostUrl}/api/submit`, {
              method: "POST",
              body: JSON.stringify({ who, input }),
            })
          ).json();
        const together = await Promise.all([
          submit("小明", "60"),
          submit("小红", "60"),
        ]);
        // The second sees the first's guess: never both safe at 60.
        expect(
          together.filter((answer) => answer.result.reply?.startsWith("安全"))
            .length,
        ).toBeLessThanOrEqual(1);
        const state = await (await fetch(`${page.hostUrl}/api/state`)).json();
        expect(state.hongbao.judged).toBe(2);
        // 加注 needs meta.raise here too.
        const refused = await fetch(`${page.hostUrl}/api/raise`, {
          method: "POST",
          body: JSON.stringify({ who: "小明", amount: 500 }),
        });
        expect(await refused.json()).toEqual({
          error: "判定器的 meta 里没写 raise: true，不能加注",
        });
      } finally {
        await page.close();
      }
    },
    40_000,
  );

  it("npm run page: a submission carries the ?p= of its 红包 page, and /api/me what the code wrote for them (docs/liebian-design.md §1)", async () => {
    const dir = mkdtempSync(join(tmpdir(), "hb-param-"));
    made.push(dir);
    cpSync(join(kitDir, "page"), join(dir, "page"), { recursive: true });
    writeFileSync(
      join(dir, "judge.js"),
      `export function judge({ user, param }) {
  return { message: "从 " + param + " 来", player: { param: "u" + user.id } };
}`,
    );
    const page = await startPage({ root: dir, port: 0, print: () => {} });
    try {
      const submitted = await (
        await fetch(`${page.hostUrl}/api/submit`, {
          method: "POST",
          body: JSON.stringify({ who: "小明", input: "开", param: "car-7" }),
        })
      ).json();
      expect(submitted.result.reply).toBe("从 car-7 来");
      const me = await (
        await fetch(`${page.hostUrl}/api/me?who=${encodeURIComponent("小明")}`)
      ).json();
      expect(me.param).toBe("u10001");
    } finally {
      await page.close();
    }
  }, 40_000);

  // docs/raise-design.md §10: a game's own server is tried against it.
  it.each(BOMBS)(
    "npm run page: 加注 grows the pool, and 红包信息 says who and how much（%s）",
    async (_, root) => {
      const dir = mkdtempSync(join(tmpdir(), "hb-raise-"));
      made.push(dir);
      cpSync(root(), dir, { recursive: true });
      const judge = join(dir, "judge.js");
      const code = readFileSync(judge, "utf8");
      expect(code).toContain("export const meta = {");
      writeFileSync(
        judge,
        code.replace(
          "export const meta = {",
          "export const meta = { raise: true,",
        ),
      );
      const page = await startPage({ root: dir, port: 0, print: () => {} });
      const raise = async (body: unknown) =>
        (
          await fetch(`${page.hostUrl}/api/raise`, {
            method: "POST",
            body: JSON.stringify(body),
          })
        ).json();
      const info = async () =>
        (await fetch(`${page.hostUrl}/api/hongbao/test`)).json();
      try {
        const before = await info();
        expect(before).toMatchObject({ raised: "0.00", raises: [] });
        expect(
          (await raise({ who: "小明", amount: 500 })).state.hongbao,
        ).toMatchObject({
          raised: "5.00",
          pool: ((before.units.pool + 500) / 100).toFixed(2),
        });
        await raise({ who: "小红", amount: 100 });
        expect(await info()).toMatchObject({
          raised: "6.00",
          raises: [
            { n: 1, username: "小明", amount: "5.00", units: 500 },
            { n: 2, username: "小红", amount: "1.00", units: 100 },
          ],
          units: {
            pool: before.units.pool + 600,
            raised: 600,
            unclaimed: before.units.unclaimed + 600,
          },
        });
        expect(await raise({ who: "小明", amount: 0 })).toEqual({
          error: "amount 要是正整数",
        });
        await fetch(`${page.hostUrl}/api/end`, { method: "POST", body: "{}" });
        expect(await raise({ who: "小明", amount: 500 })).toEqual({
          error: "红包已经结束，不能加注",
        });
      } finally {
        await page.close();
      }
    },
    40_000,
  );
});

// 定时更新, 微通知 and 封票 in the five commands (docs/judge-wake-design.md
// §8), on 限时竞猜 as written with judge(), setup() and wake(): two rounds
// of 10 minutes, opened at 12:00. With 事件处理函数: judge-hooks.test.ts.
describe("定时更新、微通知和结束前保密", () => {
  const example = judgeStyle("timed-guess");
  const GUESS = readFileSync(join(example, "judge.js"), "utf8");
  const SIMULATION = JUDGE_STYLE_PLANS["timed-guess"];
  /** The example with its last wake() going wrong. */
  const BROKEN = GUESS.replace(
    "const dice = ",
    'if (round === 2) throw new Error("坏了");\n  const dice = ',
  );
  const ONE = { tests: [{ name: "a", input: "大", expect: {} }] };

  it("npm run simulate runs each wake() when it is due, and says who is told and what they have set aside", async () => {
    const { lines, exitCode, simulation } = await run(simulateCommand, {
      dir: example,
    });
    expect(lines.filter((line) => !line.includes("公开："))).toEqual([
      "限时竞猜：总奖池 100.00",
      expect.stringMatching(/^种子 /),
      "开放时 setup",
      "  下次定时更新：2026-10-24 12:10",
      "  新来的人要预留 2 条微通知",
      '第 1 次  小明  "大"  金额没变  代码的回复：第 1 轮押了大，到时间揭晓',
      "  预留 2 条微通知",
      '第 2 次  小红  "小"  金额没变  代码的回复：第 1 轮押了小，到时间揭晓',
      "  预留 2 条微通知",
      "定时更新 · 第 1 次（2026-10-24 12:10）",
      "  小明：金额没变",
      "  微通知给小明（还剩 1 条）：你没押中。第 2 轮 10月24日 12:20 前押：大还是小？第 1 轮开出 3 点，是小。",
      "  小红：+50.00 · 待结算 50.00",
      "  微通知给小红（还剩 1 条）：你押中了，加 50.00 LDC。第 2 轮 10月24日 12:20 前押：大还是小？第 1 轮开出 3 点，是小。",
      "  下次定时更新：2026-10-24 12:20",
      "  新来的人要预留 1 条微通知",
      // After the first wake(): one round left, one 微通知.
      '第 3 次  小刚  "小"  金额没变  代码的回复：第 2 轮押了小，到时间揭晓',
      "  预留 1 条微通知",
      "定时更新 · 第 2 次（2026-10-24 12:20）",
      "  小明：结算，没有领到",
      "  微通知给小明（还剩 0 条）：你这轮没押。红包结束，待结算已经结算。第 2 轮开出 6 点，是大。",
      "  小红：结算 50.00",
      "  微通知给小红（还剩 0 条）：你这轮没押。红包结束，待结算已经结算。第 2 轮开出 6 点，是大。",
      "  小刚：结算，没有领到",
      "  微通知给小刚（还剩 0 条）：你没押中。红包结束，待结算已经结算。第 2 轮开出 6 点，是大。",
      "判定器结束了这个红包",
      "发出 50.00 / 总奖池 100.00，1 人领到钱，剩下的 50.00 退回",
    ]);
    expect(exitCode).toBe(0);
    expect(simulation?.wakes.map(({ n, after }) => [n, after])).toEqual([
      [1, 2],
      [2, 3],
    ]);
  }, 30_000);

  it("npm run simulate stops where a wake() fails, and tells nobody out of 微通知", async () => {
    const broken = await run(simulateCommand, {
      dir: kit({ "judge.js": BROKEN, "simulate.json": SIMULATION }),
    });
    const at = broken.lines.findIndex((line) => line.includes("第 2 次（"));
    expect(broken.lines.slice(at, at + 3)).toEqual([
      "定时更新 · 第 2 次（2026-10-24 12:20）  出错：代码抛错：Error: 坏了",
      "线上红包会在这里暂停领取，后面的没跑",
      "到截止时间，还没结算的人一起结算：小红 50.00",
    ]);
    expect(broken.exitCode).toBe(1);

    // Asks for none, and tells them all the same; setup() without wake().
    const none = await run(simulateCommand, {
      dir: kit({
        "judge.js": `export function setup(_params, { openedAt }) {
  return { wakeAt: openedAt + 60_000 };
}
export const judge = () => ({});
export const wake = ({ players }) => ({
  others: players.map(({ id }) => ({ id, message: "醒了", notify: true })),
});`,
        "simulate.json": {
          submissions: [{ who: "小明", input: "a" }],
          hongbao: { openedAt: TEST_DEFAULTS.now },
        },
      }),
    });
    expect(none.lines).toContain(
      "  小明没有预留的微通知，不发，只在红包页上看得到：醒了",
    );
    // Asks for some with no time to come: online nobody is asked for any.
    const never = await run(simulateCommand, {
      dir: kit({
        "judge.js": `export const setup = () => ({ notices: 2 });
export const judge = () => ({});
export const wake = () => ({});`,
        "simulate.json": { submissions: [{ who: "小明", input: "a" }] },
      }),
    });
    expect(never.exitCode).toBe(0);
    expect(never.lines.join("\n")).not.toContain("预留");
    // Out at the first of two: what is left of theirs is good for anything.
    const out = await run(simulateCommand, {
      dir: kit({
        "judge.js": `export function setup(_params, { openedAt }) {
  return { wakeAt: openedAt + 60_000, notices: 3 };
}
export const judge = () => ({});
export const wake = ({ players, now, state }) => ({
  others: state ? [] : players.map(({ id }) => ({ id, message: "你出局了", notify: true, last: true })),
  ...(state ? {} : { state: 1, wakeAt: now + 60_000 }),
});`,
        "simulate.json": {
          submissions: [{ who: "小明", input: "a" }],
          hongbao: { openedAt: TEST_DEFAULTS.now },
        },
      }),
    });
    expect(
      out.lines.filter(
        (line) => line.includes("微通知") || line.includes("恢复"),
      ),
    ).toEqual(
      expect.arrayContaining([
        "  微通知给小明（还剩 2 条）：你出局了",
        "  以后不再通知小明，没用上的 2 条恢复可用",
      ]),
    );
    const unheard = await run(simulateCommand, {
      dir: kit({
        "judge.js": `export function setup(_params, { openedAt }) {
  return { wakeAt: openedAt + 60_000 };
}
export const judge = () => ({});`,
        "simulate.json": { submissions: [{ who: "小明", input: "a" }] },
      }),
    });
    expect(unheard.lines).toContain(
      "提醒：setup 写了 wakeAt，judge.js 却没有导出 wake：到了时间不会跑，测试也不会通过",
    );
    expect(unheard.lines.join()).not.toContain("定时更新 · ");
  }, 40_000);

  it("npm test and npm run check fail a wakeAt nobody runs, and check says 封票 and what rules it out", async () => {
    const unheard = kit({
      "judge.js": `export function setup(_params, { openedAt }) {
  return { wakeAt: openedAt + 60_000 };
}
export const judge = () => ({});`,
      "tests.json": ONE,
    });
    const problem =
      "setup 写了 wakeAt，judge.js 却没有导出 wake：到了时间没有可跑的。加上 export function wake(input, tools)";
    const tested = await run(testCommand, { dir: unheard });
    expect(tested.lines).toContain(`✗ a：${problem}`);
    expect(tested.exitCode).toBe(1);
    const checked = await run(checkCommand, { dir: unheard });
    expect(checked.lines).toContain(`  a：${problem}`);
    expect(checked.exitCode).toBe(1);

    const guess = await run(checkCommand, { dir: example });
    expect(guess.lines).toContain(
      "✓ 结束前保密：红包结束前，红包站不给红包作者看大家提交了什么",
    );
    expect(guess.lines).toContainEqual(
      expect.stringMatching(/^ {2}最慢一次定时更新（wake）\d+ 毫秒$/),
    );
    for (const [code, why] of [
      [
        'export const meta = { name: "封", sealed: true };\nexport const network = ["https://api.example.com/"];',
        "写了 meta.sealed（结束前保密）就不能联网：去掉 network",
      ],
      [
        'export const meta = { name: "封", sealed: true, page: { param: "server" } };\nexport const params = [{ key: "server", label: "服务", type: "url" }];',
        "meta.page",
      ],
    ] as const) {
      const sealed = kit({
        "judge.js": `${code}\nexport const judge = () => ({});`,
        "tests.json": ONE,
      });
      const refused = await run(checkCommand, { dir: sealed });
      expect(refused.lines.join("\n")).toContain(why);
      expect(refused.exitCode).toBe(1);
      expect((await run(testCommand, { dir: sealed })).exitCode).toBe(1);
    }
  }, 60_000);

  it("npm run replay runs each wake() again where it ran, and says where it differs", async () => {
    const { simulation } = await run(simulateCommand, { dir: example });
    if (!simulation) throw new Error("No simulation");
    const records = {
      ...recordsOf(simulation, GUESS),
      params: SIMULATION.params,
    };
    const replay = (changed: unknown) =>
      run(replayCommand, {
        dir: example,
        cwd: kit({ "judge-records-x.json": changed }),
        args: ["judge-records-x.json"],
      });
    const same = await replay(records);
    expect(same.lines.slice(2)).toEqual([
      "开放时 setup 一致",
      "第 1 次判定 一致",
      "第 2 次判定 一致",
      "第 1 次定时更新 一致",
      "第 3 次判定 一致",
      "第 2 次定时更新 一致",
      "3 次判定、2 次定时更新全部一致",
    ]);
    expect(same.exitCode).toBe(0);

    const [first, last] = records.wakes ?? [];
    if (!first || !last || !records.setup) throw new Error("No wakes");
    const [told, ...others] = first.answer.others ?? [];
    if (!told) throw new Error("Nobody told");
    const tampered = await replay({
      ...records,
      setup: { ...records.setup, notices: 5 },
      wakes: [
        {
          ...first,
          answer: {
            ...first.answer,
            others: [{ ...told, add: 7 }, ...others],
            notices: 4,
          },
        },
        last,
      ],
    });
    expect(tampered.lines[2]).toBe(
      "开放时 setup 不一致：notices 记录是 5 条，重放是 2 条",
    );
    expect(tampered.lines).toContainEqual(
      expect.stringMatching(
        /^第 1 次定时更新 不一致：others 第 1 项 记录是 .*"add":7.*，重放是 .*"add":0.*；notices 记录是 4 条，重放是 1 条$/,
      ),
    );
    expect(tampered.exitCode).toBe(1);

    await expect(
      replay({ ...records, wakes: [{ ...first, after: "一" }] }),
    ).rejects.toThrow("第 1 次定时更新的记录不全");
  }, 60_000);

  it("npm run page: a wake() runs at its time or on 跳到下一次, 微通知 in the log, and one that fails pauses it", async () => {
    const play = async (code: string) => {
      const dir = kit({ "judge.js": code, "simulate.json": SIMULATION });
      cpSync(join(kitDir, "page"), join(dir, "page"), { recursive: true });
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
      const who = encodeURIComponent("小红");
      return { page, printed, ask, who };
    };
    const game = await play(GUESS);
    try {
      const { ask, who, printed } = game;
      expect((await ask("/api/state")).wake).toEqual({
        at: TEST_DEFAULTS.now + 600_000,
        text: "定时更新 · 第 1 次：2026-10-24 12:10",
      });
      const submitted = await ask("/api/submit", { who: "小红", input: "小" });
      // hb.submit() never asks here; what they set aside is said.
      expect(submitted.result.judged).toBe(true);
      expect(submitted.line).toContain("预留 2 条微通知");
      expect(await ask(`/api/me?who=${who}`)).toMatchObject({
        pending: "0.00",
        notices: 2,
      });

      const { state } = await ask("/api/wake", {});
      expect(state.now).toBeGreaterThanOrEqual(TEST_DEFAULTS.now + 600_000);
      expect(state.wakes).toEqual([
        {
          n: 1,
          text: expect.stringContaining(
            "微通知给小红（还剩 1 条）：你押中了，加 50.00 LDC。",
          ),
        },
      ]);
      expect(printed).toContain(state.wakes[0].text);
      expect(state.view.data.round).toBe(2);
      expect(await ask(`/api/me?who=${who}`)).toMatchObject({
        pending: "50.00",
        notices: 1,
      });
      expect((await ask(`/api/mine?who=${who}`)).items).toEqual([
        {
          n: 1,
          at: "2026-10-24T04:10:00.000Z",
          wake: true,
          claimed: false,
          reply:
            "你押中了，加 50.00 LDC。第 2 轮 10月24日 12:20 前押：大还是小？第 1 轮开出 3 点，是小。",
          added: "50.00",
          pending: "50.00",
          settled: false,
        },
        expect.objectContaining({ n: 1, input: "小" }),
      ]);
      // 快进到截止 runs those before it first: the last ends it.
      const ended = await ask("/api/end", {});
      expect(ended.state.wakes).toHaveLength(2);
      expect(ended.state.endedBy).toBe("judge");
      expect(await ask("/api/wake", {})).toEqual({
        error: "没有等着的定时更新",
      });
      // 重新开始 waits for the first again.
      const again = await ask("/api/reset", {});
      expect(again.state).toMatchObject({
        wake: { text: expect.stringContaining("第 1 次") },
        wakes: [],
      });
    } finally {
      await game.page.close();
    }

    const broken = await play(BROKEN);
    try {
      const { ask } = broken;
      await ask("/api/wake", {});
      const { state } = await ask("/api/wake", {});
      expect(state.paused).toBe(true);
      expect(state.wakes[1].text).toContain("线上红包会在这里暂停领取");
      const refused = await ask("/api/submit", { who: "小红", input: "小" });
      expect(refused.result).toEqual({ judged: false, reason: "paused" });
      expect((await ask("/api/wake", {})).error).toContain("红包暂停了");
    } finally {
      await broken.page.close();
    }
  }, 60_000);

  /** Every 10 minutes asks its own server what came out; twice, then the end. */
  const LEDGER = "https://api.example.com/ledger";
  const ASKING = `export const network = [{ url: "${LEDGER}", token: true }];
export const setup = (_params, { openedAt }) => ({
  state: 1, view: { summary: "第 1 回合" }, wakeAt: openedAt + 600_000, notices: 1,
});
export const judge = () => ({});
export async function wake({ state: round, players, now }) {
  let won;
  try {
    won = (await (await fetch("${LEDGER}?round=" + round)).json()).won;
  } catch (error) {
    return { view: { summary: error.message }, wakeAt: now + 60_000 };
  }
  const others = players.filter(({ username }) => username === won).map(({ id }) => ({ id, add: 100 }));
  return round === 2 ? { others, end: true } : { others, state: 2, wakeAt: now + 600_000 };
}`;
  const came = (round: number, won: string) => ({
    url: `${LEDGER}?round=${round}`,
    json: { won },
  });
  const down = (round: number) => ({
    url: `${LEDGER}?round=${round}`,
    error: "unreachable",
  });

  it("tests and simulates a wake() that goes online, from the answers written for it", async () => {
    const step = (more: object, expected: object) => ({
      wake: true,
      ...more,
      expect: expected,
    });
    const opened = {
      setup: true,
      steps: [{ who: "小明", input: "a", expect: {} }] as object[],
    };
    const dir = kit({
      "judge.js": ASKING,
      "tests.json": {
        tests: [
          {
            name: "连不上再试",
            ...opened,
            steps: [
              ...opened.steps,
              step(
                { fetch: [down(1)] },
                { viewIncludes: { summary: "联网失败：连不上对方" }, state: 1 },
              ),
              step(
                { fetch: [came(1, "小明")] },
                { state: 2, people: { 小明: { pending: 100 } } },
              ),
            ],
          },
          {
            name: "没写返回",
            ...opened,
            steps: [...opened.steps, step({}, { state: 2 })],
          },
          {
            name: "多写了",
            ...opened,
            steps: [
              ...opened.steps,
              step({ fetch: [came(1, "小明"), came(2, "小明")] }, {}),
            ],
          },
        ],
      },
      "simulate.json": {
        hongbao: { openedAt: TEST_DEFAULTS.now },
        submissions: [{ who: "小明", input: "a" }],
        wakes: [
          { fetch: [came(1, "小明")] },
          { fetch: [down(2)] },
          { fetch: [came(2, "小明")] },
        ],
      },
    });
    const tested = await run(testCommand, { dir });
    expect(tested.lines[0]).toMatch(/^✓ 连不上再试/);
    expect(tested.lines[1]).toBe(
      `✗ 没写返回：第 2 步（定时更新）：state 和 expect.state 不一样；有请求没写返回：GET ${LEDGER}?round=1`,
    );
    expect(tested.lines[3]).toBe(
      `✗ 多写了：第 2 步（定时更新）：写了的返回没用上：GET ${LEDGER}?round=2`,
    );
    expect(tested.exitCode).toBe(1);

    // check is given the answers too, both runs of each.
    const checked = await run(checkCommand, { dir });
    expect(checked.lines).toContain("✗ 测试 1 / 3 通过");
    expect(checked.lines.join("\n")).not.toContain("连不上再试");
    expect(checked.unstable).toEqual([]);

    const simulated = await run(simulateCommand, { dir });
    const lines = simulated.lines.filter((line) =>
      /定时更新 ·|公开：|小明/.test(line),
    );
    expect(lines).toEqual([
      "  公开：第 1 回合",
      '第 1 次  小明  "a"  金额没变',
      "定时更新 · 第 1 次（2026-10-24 12:10）",
      "  小明：+1.00 · 待结算 1.00",
      "定时更新 · 第 2 次（2026-10-24 12:20）",
      "  公开：联网失败：连不上对方",
      "定时更新 · 第 3 次（2026-10-24 12:21）",
      "  小明：+1.00 · 结算 2.00",
    ]);
    expect(simulated.exitCode).toBe(0);

    // Not caught: online it is tried again before the 红包 is paused.
    const thrown = await run(simulateCommand, {
      dir: kit({
        "judge.js": ASKING.replace(
          "return { view",
          "throw error;\n    return { view",
        ),
        "simulate.json": {
          hongbao: { openedAt: TEST_DEFAULTS.now },
          submissions: [{ who: "小明", input: "a" }],
          wakes: [{ fetch: [down(1)] }],
        },
      }),
    });
    expect(thrown.lines).toContain(
      "线上连过网的会再试 5 次，还不行就在这里暂停领取，后面的没跑",
    );
    expect(thrown.exitCode).toBe(1);

    // Answers written wrong are said before anything runs.
    for (const [wakes, problem] of [
      [{}, "wakes 要是一个数组"],
      [[{ who: "小明" }], "wakes 第 1 项：没有 who 这一项"],
      [[{}, { fetch: [{}] }], "wakes 第 2 项：fetch 第 1 个"],
    ] as const) {
      const wrong = await run(simulateCommand, {
        dir: kit({
          "judge.js": ASKING,
          "simulate.json": {
            submissions: [{ who: "小明", input: "a" }],
            wakes,
          },
        }),
      });
      expect(wrong.lines.join("\n")).toContain(problem);
      expect(wrong.exitCode).toBe(1);
    }
  }, 60_000);

  it("replays a wake() that went online with the answers the site got, and says where the requests differ", async () => {
    const dir = kit({
      "judge.js": ASKING,
      "simulate.json": {
        hongbao: { openedAt: TEST_DEFAULTS.now },
        submissions: [{ who: "小明", input: "a" }],
        wakes: [{ fetch: [came(1, "小明")] }, { fetch: [came(2, "小红")] }],
      },
    });
    const { simulation } = await run(simulateCommand, { dir });
    if (!simulation) throw new Error("No simulation");
    const records = recordsOf(simulation, ASKING);
    const asked = (round: number, won: string) => ({
      method: "GET" as const,
      url: `${LEDGER}?round=${round}`,
      status: 200,
      contentType: "application/json",
      response: JSON.stringify({ won }),
      ms: 5,
    });
    const [first, second] = records.wakes ?? [];
    if (!first || !second) throw new Error("No wakes");
    first.fetches = [asked(1, "小明")];
    second.fetches = [asked(2, "小红")];
    const replay = () =>
      run(replayCommand, {
        dir,
        cwd: kit({ "judge-records-x.json": records }),
        args: ["judge-records-x.json"],
      });
    expect((await replay()).lines.slice(-4)).toEqual([
      "第 1 次判定 一致",
      "第 1 次定时更新 一致",
      "第 2 次定时更新 一致",
      "1 次判定、2 次定时更新全部一致",
    ]);
    second.fetches = [asked(3, "小红")];
    const differing = await replay();
    expect(differing.lines).toContainEqual(
      expect.stringContaining(
        `第 2 次定时更新 不一致：第 1 个请求 记录是 GET ${LEDGER}?round=3，重放是 GET ${LEDGER}?round=2`,
      ),
    );
    expect(differing.exitCode).toBe(1);
  }, 60_000);

  it("npm run page: hb.reserve() keeps as many in all as agreed to, only for whom a 定时更新 to come may tell", async () => {
    const dir = kit({ "judge.js": GUESS, "simulate.json": SIMULATION });
    cpSync(join(kitDir, "page"), join(dir, "page"), { recursive: true });
    const page = await startPage({ root: dir, port: 0, print: () => {} });
    const ask = async (path: string, body?: unknown) =>
      (
        await fetch(
          `${page.hostUrl}${path}`,
          body === undefined
            ? {}
            : { method: "POST", body: JSON.stringify(body) },
        )
      ).json();
    const reserve = (count: unknown) =>
      ask("/api/reserve", { who: "小红", count });
    const notices = async () =>
      (await ask(`/api/me?who=${encodeURIComponent("小红")}`)).notices;
    try {
      expect(await notices()).toBeNull();
      expect(await reserve(5)).toEqual({ notices: null });
      await ask("/api/submit", { who: "小红", input: "小" });
      expect(await notices()).toBe(2);
      expect(await reserve(5)).toEqual({ notices: 5 });
      // In all, and never fewer.
      expect(await reserve(3)).toEqual({ notices: 5 });
      await ask("/api/wake", {});
      expect(await notices()).toBe(4);
      // The last one ends it: nothing more to be told.
      await ask("/api/wake", {});
      expect(await notices()).toBeNull();
      expect(await reserve(5)).toEqual({ notices: null });
    } finally {
      await page.close();
    }
  }, 60_000);

  // hb.mine() as the site gives it (apps/api/src/judge/mine.ts): a page that
  // read `pending` or waited for `settled` here broke there.
  it("npm run page: 我的记录 has a wake() for whom it moved or spoke to, and never settles there; said in place of the older summary", async () => {
    const dir = kit({
      "judge.js": `export const setup = (_params, { openedAt }) => ({ wakeAt: openedAt + 600_000 });
export const judge = ({ input }) => ({
  add: input === "赢" ? 100 : 0,
  player: { view: { summary: "选了" + input } },
});
export const wake = ({ players, now, hongbao }) =>
  now < hongbao.openedAt + 900_000
    ? { others: players.slice(0, 1).map(({ id }) => ({ id, message: "只说一句" })), wakeAt: now + 600_000 }
    : { others: players.map(({ id }) => ({ id, add: 50 })), end: true };`,
      "simulate.json": {
        hongbao: { openedAt: TEST_DEFAULTS.now },
        submissions: [
          { who: "小明", input: "赢" },
          { who: "小红", input: "等" },
        ],
      },
    });
    cpSync(join(kitDir, "page"), join(dir, "page"), { recursive: true });
    const page = await startPage({
      root: dir,
      port: 0,
      cooldown: 0,
      print: () => {},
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
    const mineOf = async (who: string) =>
      (await ask(`/api/mine?who=${encodeURIComponent(who)}`)).items;
    const meOf = (who: string) => ask(`/api/me?who=${encodeURIComponent(who)}`);
    try {
      await page.play(() => {});
      await ask("/api/wake", {});
      expect((await mineOf("小明"))[0]).toEqual({
        n: 1,
        at: "2026-10-24T04:10:00.000Z",
        wake: true,
        claimed: false,
        reply: "只说一句",
      });
      // Neither moved nor spoken to: nothing in theirs.
      expect(await mineOf("小红")).toHaveLength(1);
      expect(await meOf("小明")).toMatchObject({
        said: "只说一句",
        myView: { summary: "选了赢" },
      });
      expect((await meOf("小红")).said).toBeUndefined();
      await ask("/api/submit", { who: "小明", input: "等" });
      expect((await meOf("小明")).said).toBeUndefined();
      await ask("/api/wake", {});
      // It ended the 红包, which settled them: not the wake's to say.
      expect((await mineOf("小明"))[0]).toEqual({
        n: 2,
        at: "2026-10-24T04:20:00.000Z",
        wake: true,
        claimed: false,
        added: "0.50",
        pending: "1.50",
        settled: false,
      });
      expect((await meOf("小明")).settled).toBe("1.50");
    } finally {
      await page.close();
    }
  }, 60_000);

  it("npm run page -- --play judges each submission at its own time, as simulate does", async () => {
    const plan = {
      hongbao: { openedAt: TEST_DEFAULTS.now },
      submissions: [
        { who: "小明", input: "早" },
        { who: "小明", input: "晚", at: "2026-10-24T12:30:00+08:00" },
        { who: "小红", input: "醒后", at: "2026-10-24T13:05:00+08:00" },
      ],
    };
    const dir = kit({
      "judge.js": `export const setup = (_params, { openedAt }) => ({ wakeAt: openedAt + 3_600_000 });
export const judge = ({ now, hongbao }) => ({ message: "第 " + Math.floor((now - hongbao.openedAt) / 60_000) + " 分钟" });
export const wake = () => ({});`,
      "simulate.json": plan,
    });
    cpSync(join(kitDir, "page"), join(dir, "page"), { recursive: true });
    const said = (lines: string[]) =>
      lines.flatMap((line) => /第 \d+ 分钟/.exec(line)?.[0] ?? []);
    const simulated = await run(simulateCommand, { dir });
    const page = await startPage({
      root: dir,
      port: 0,
      cooldown: 0,
      print: () => {},
    });
    try {
      const played: string[] = [];
      await page.play((line) => played.push(line));
      expect(said(played)).toEqual(["第 0 分钟", "第 30 分钟", "第 65 分钟"]);
      expect(said(simulated.lines)).toEqual(said(played));
    } finally {
      await page.close();
    }
  }, 60_000);

  it("the template page says a 定时更新 as one, with no input and no 待结算 it was not given", async () => {
    const dir = kit({ "judge.js": GUESS, "simulate.json": SIMULATION });
    cpSync(join(kitDir, "page"), join(dir, "page"), { recursive: true });
    const page = await startPage({
      root: dir,
      port: 0,
      cooldown: 0,
      print: () => {},
    });
    let browser: import("@playwright/test").Browser | undefined;
    try {
      const { chromium } = await import("@playwright/test");
      for (const channel of ["chrome", "msedge", undefined])
        try {
          browser = await chromium.launch(channel ? { channel } : {});
          break;
        } catch {
          // The next one.
        }
      // No browser here: nothing to open it in.
      if (!browser) return;
      await page.play(() => {});
      const tab = await browser.newPage();
      await tab.goto(`${page.hostUrl}/?layout=wide&open=1&accept=1`);
      const mine = tab.frameLocator("iframe").locator("#mine");
      await expect
        .poll(() => mine.textContent(), { timeout: 10_000 })
        .toContain("定时更新 · 第 1 次：你没押中。");
      expect(await mine.textContent()).not.toContain("undefined");
    } finally {
      await browser?.close();
      await page.close();
    }
  }, 60_000);
});

// The simulator's time (docs/kit-simulator-design.md §2): the red packet's
// clock starts at simulate.json's now, wherever that is from today, and
// hb.now(), cooldownUntil and expiresAt are on it, as the site's are on its
// server's. A developer found hb.now() on this computer's clock instead
// (2026-11-01): every countdown in a page was off.
describe("npm run page: the red packet's clock", () => {
  /** number-bomb with simulate.json's now moved, or as it is (2026-10-24). */
  function bombAt(now?: string, from = join(kitDir, "examples/number-bomb")) {
    const dir = mkdtempSync(join(tmpdir(), "hb-clock-"));
    made.push(dir);
    cpSync(from, dir, { recursive: true });
    if (now) {
      const file = join(dir, "simulate.json");
      writeFileSync(
        file,
        JSON.stringify({ ...JSON.parse(readFileSync(file, "utf8")), now }),
      );
    }
    return dir;
  }
  const post = async (url: string, body: unknown) =>
    (await fetch(url, { method: "POST", body: JSON.stringify(body) })).json();

  it.each(
    BOMBS.flatMap(([written, root]) => [
      [`before today, ${written}`, undefined, root] as const,
      [`after today, ${written}`, "2027-06-01T12:00:00+08:00", root] as const,
    ]),
  )(
    "%s: the clock moves on from now; cooldownUntil, expiresAt and 快进到截止 on it",
    async (_, now, root) => {
      const page = await startPage({
        root: bombAt(now, root()),
        port: 0,
        cooldown: 3,
        print: () => {},
      });
      try {
        const state = await (await fetch(`${page.hostUrl}/api/state`)).json();
        expect(Math.abs(Date.now() + state.clock - state.now)).toBeLessThan(
          1000,
        );
        expect(state.now).toBeGreaterThanOrEqual(
          Date.parse(now ?? "2026-10-24T12:00:00+08:00"),
        );
        expect(state.now).toBeLessThan(
          Date.parse(now ?? "2026-10-24T12:00:00+08:00") + 60_000,
        );
        const answer = await post(`${page.hostUrl}/api/submit`, {
          who: "小明",
          input: "50",
        });
        expect(answer.result.judged).toBe(true);
        const me = await (
          await fetch(
            `${page.hostUrl}/api/me?who=${encodeURIComponent("小明")}`,
          )
        ).json();
        const left = me.cooldownUntil - (Date.now() + state.clock);
        expect(left).toBeGreaterThan(2000);
        expect(left).toBeLessThanOrEqual(3000);
        const identity = await post(`${page.hostUrl}/api/identity`, {
          who: "小明",
        });
        const lasts =
          Date.parse(identity.expiresAt) - (Date.now() + state.clock);
        expect(lasts).toBeGreaterThan(590_000);
        expect(lasts).toBeLessThanOrEqual(600_000);
        // The token itself stays on this computer's clock, as a server
        // checks it.
        const claims = JSON.parse(
          Buffer.from(identity.token.split(".")[1], "base64url").toString(),
        );
        expect(Math.abs(claims.exp * 1000 - Date.now() - 600_000)).toBeLessThan(
          2000,
        );
        const ended = (await post(`${page.hostUrl}/api/end`, {})).state;
        expect(ended.clock).toBeGreaterThan(state.clock);
        expect(
          Math.abs(
            Date.now() + ended.clock - Date.parse(ended.hongbao.deadlineAt),
          ),
        ).toBeLessThan(1000);
        const reset = (await post(`${page.hostUrl}/api/reset`, {})).state;
        expect(Math.abs(Date.now() + reset.clock - reset.now)).toBeLessThan(
          1000,
        );
        expect(reset.clock).toBeLessThan(ended.clock);
      } finally {
        await page.close();
      }
    },
    40_000,
  );

  it("hb.now() in the page is on it, from hello and after 快进到截止", async () => {
    const page = await startPage({
      root: bombAt("2027-06-01T12:00:00+08:00"),
      port: 0,
      cooldown: 3,
      print: () => {},
    });
    let browser: import("@playwright/test").Browser | undefined;
    try {
      const { chromium } = await import("@playwright/test");
      for (const channel of ["chrome", "msedge", undefined])
        try {
          browser = await chromium.launch(channel ? { channel } : {});
          break;
        } catch {
          // The next one.
        }
      // No browser here: nothing to open it in.
      if (!browser) return;
      const tab = await browser.newPage();
      await tab.goto(`${page.hostUrl}/?layout=wide&open=1&accept=1`);
      await tab.waitForFunction(
        () =>
          Object.keys(
            (window as unknown as { __sim: { connected: object } }).__sim
              .connected,
          ).length > 0,
      );
      const frame = tab
        .frames()
        .find((one) => one.url().startsWith(page.pageUrl));
      if (!frame) throw new Error("the page is not open");
      const gap = async () => {
        const state = await (await fetch(`${page.hostUrl}/api/state`)).json();
        const shown = await frame.evaluate(() =>
          (window as unknown as { hb: { now(): number } }).hb.now(),
        );
        return shown - state.now;
      };
      expect(Math.abs(await gap())).toBeLessThan(1000);
      await tab.getByRole("button", { name: "快进到截止" }).click();
      await expect.poll(gap, { timeout: 5000 }).toBeGreaterThan(-1000);
      expect(Math.abs(await gap())).toBeLessThan(1000);
    } finally {
      await browser?.close();
      await page.close();
    }
  }, 60_000);
});

// 让开发者的 Agent 默认就写对 (docs/kit-guide-design.md): the key points,
// one text wherever an agent reads them, and check's reminders.
describe("开发文档的要点", () => {
  const between = (text: string) => {
    const start = text.indexOf("<!-- 要点：");
    const end = text.indexOf("<!-- 要点到这里 -->");
    if (start < 0 || end < 0) throw new Error("NO_KEY_POINTS");
    return text.slice(start, end);
  };
  const read = (path: string) => readFileSync(join(root, path), "utf8");

  it("is the same in the Skill, AGENTS.md and the Cursor rule, and /help/code takes it from the Skill", () => {
    const skill = between(read("kit/.claude/skills/hongbao-judge/SKILL.md"));
    expect(skill).toContain("人机验证默认不开");
    expect(between(read("kit/AGENTS.md"))).toBe(skill);
    expect(between(read("kit/.cursor/rules/hongbao-judge.mdc"))).toBe(skill);
    expect(read("apps/web/src/lib/kit-guide.ts")).toContain(
      'from "../../../../kit/.claude/skills/hongbao-judge/SKILL.md?raw"',
    );
  });

  it("has 选做法 once: the same in the Skill and AGENTS.md, and every section it sends you to exists", () => {
    const table = (text: string) => {
      const start = text.indexOf("<!-- 选做法：");
      const end = text.indexOf("<!-- 选做法到这里 -->");
      if (start < 0 || end < 0) throw new Error("NO_APPROACHES");
      return text.slice(start, end);
    };
    const agents = read("kit/AGENTS.md");
    const skill = table(read("kit/.claude/skills/hongbao-judge/SKILL.md"));
    expect(table(agents)).toBe(skill);
    const rows = skill.split("\n").filter((line) => line.startsWith("|"));
    expect(rows.length).toBeGreaterThan(2);
    const headings = new Set(
      [...agents.matchAll(/^#{2,3} (.+)$/gm)].map((match) => match[1]),
    );
    for (const row of rows.slice(2)) {
      const cells = row.slice(1, -1).split("|");
      expect(cells, row).toHaveLength(5);
      const reading = cells[4] ?? "";
      expect(reading, row).toMatch(/“[^”]+”|\[[^\]]+\]\(https:/);
      for (const [, section] of reading.matchAll(/“([^”]+)”/g))
        expect(headings, row).toContain(section);
    }
  });

  it("says every SDK method in AGENTS.md's SDK section", () => {
    const agents = read("kit/AGENTS.md");
    const start = agents.indexOf("### SDK");
    const section = agents.slice(start, agents.indexOf("\n## ", start));
    const types = read("kit/page/hb.d.ts");
    const methods = new Set(
      [...types.matchAll(/^ {2}([a-zA-Z]+)\(/gm)].map((match) => match[1]),
    );
    expect(methods.size).toBeGreaterThan(8);
    for (const method of methods) expect(section).toContain(`hb.${method}(`);
  });

  it("npm run check reminds of 人机验证 on, and of a page not opening by itself or its button not first", () => {
    const page = { page: "https://game.example.com/" };
    expect(defaultsReminders({ meta: null, hongbao: null })).toEqual([]);
    expect(
      defaultsReminders({
        meta: page,
        hongbao: { pageAutoOpen: true, note: "[开始](#附带网页)\n规则" },
      }),
    ).toEqual([]);
    expect(
      defaultsReminders({ meta: null, hongbao: { humanCheck: true } }),
    ).toEqual([
      "hongbao.humanCheck 会让用它发的红包默认打开领取前人机验证，有些网络和浏览器加载不出验证，这些人领不了。红包作者没要求就删掉。",
    ]);
    expect(defaultsReminders({ meta: page, hongbao: null })).toEqual([
      "带了附带网页，没写 hongbao.pageAutoOpen: true。主要在网页里玩的，写上它，进红包页就打开网页。",
      "带了附带网页，没写 hongbao.note。写一段说明，第一行放打开网页的按钮，比如 [打开网页开始玩](#附带网页)。",
    ]);
    expect(
      defaultsReminders({
        meta: page,
        hongbao: { pageAutoOpen: true, note: "规则\n\n[开始](#附带网页)" },
      }),
    ).toEqual([
      "hongbao.note 的第一行不是打开网页的按钮。把 [文字](#附带网页) 放在第一行：说明长了会折叠，放在后面要点“展开”才看得到。",
    ]);
  });

  it("npm run check reminds of money params without meta.points, and of more than 6 params", () => {
    const money = { type: "money" };
    expect(
      defaultsReminders({ meta: null, hongbao: null, params: [money] }),
    ).toEqual([
      "有金额参数，没写 meta.points: true，三方积分红包用不了这个判定器。金额都按奖池和参数算、代码里没写死金额的，写上它（见 AGENTS.md 的“三方积分红包”）。",
    ]);
    expect(
      defaultsReminders({
        meta: { points: true },
        hongbao: null,
        params: [money],
      }),
    ).toEqual([]);
    const seven = Array.from({ length: 7 }, () => ({ type: "integer" }));
    expect(
      defaultsReminders({ meta: null, hongbao: null, params: seven }),
    ).toEqual([
      "参数有 7 项，发红包的人不好填。把细的数值合进一个难度预设（choice 选项的 set），只留几个关键开关。",
    ]);
    expect(
      defaultsReminders({ meta: null, hongbao: null, params: seven.slice(1) }),
    ).toEqual([]);
  });

  it("the examples do as the key points say: no 人机验证, the page ones open by themselves with their button first", () => {
    for (const name of [
      "by-level",
      "number-bomb",
      "scratch-card",
      "hot-potato",
      "forum-guess",
    ])
      expect(read(`kit/examples/${name}/judge.js`)).not.toContain("humanCheck");
    for (const name of ["number-bomb", "scratch-card", "hot-potato"]) {
      const code = read(`kit/examples/${name}/judge.js`);
      expect(code).toContain("pageAutoOpen: true");
      expect(code).toMatch(/note: "\[[^\]]+\]\(#附带网页\)\\n/);
    }
  });
});

// 选项联动 (docs/judge-square-design.md §3): an option sets other params
// and says more, checked as those params take values.
describe("选项联动", () => {
  const level = (options: unknown[]) => ({
    key: "level",
    label: "难度",
    type: "choice",
    options,
  });
  const bombs = { key: "bombs", label: "炸弹", type: "integer", max: 20 };

  it("keeps hint and set, and previews what each option sets", async () => {
    const { readParams, optionLines } = await import(
      "../../kit/runtime/index.mjs"
    );
    const read = readParams([
      level([
        { value: "easy", label: "简单", hint: " 炸弹少 ", set: { bombs: 3 } },
        { value: "hard", label: "困难", set: { bombs: 10 } },
      ]),
      bombs,
    ]);
    if (!("list" in read)) throw new Error("NOT_READ");
    expect(read.list[0]).toMatchObject({
      options: [
        { value: "easy", label: "简单", hint: "炸弹少", set: { bombs: 3 } },
        { value: "hard", label: "困难", set: { bombs: 10 } },
      ],
    });
    const [choice] = read.list;
    if (!choice) throw new Error("NO_CHOICE");
    expect(optionLines(choice, read.list)).toEqual([
      "选简单：炸弹 3。炸弹少",
      "选困难：炸弹 10",
    ]);
  });

  it("refuses a set of itself, of a param not declared, or a value that param refuses", async () => {
    const { readParams } = await import("../../kit/runtime/index.mjs");
    expect(
      readParams([
        level([
          { value: "a", label: "A", set: { bombs: 99, nope: 1, level: "a" } },
          { value: "b", label: "B" },
        ]),
        bombs,
      ]),
    ).toEqual({
      problems: [
        "params（level）的 options 第 1 个的 set：炸弹最大是 20",
        "params（level）的 options 第 1 个的 set：没有参数 nope",
        "params（level）的 options 第 1 个的 set：不能改自己",
      ],
    });
    // The option chosen to start with and the default it sets agree.
    expect(
      readParams([
        {
          ...level([
            { value: "a", label: "A", set: { bombs: 3 } },
            { value: "b", label: "B" },
          ]),
          default: "a",
        },
        { ...bombs, default: 5 },
      ]),
    ).toEqual({
      problems: [
        "params（level）的 options 第 1 个的 set：默认选“A”，它把炸弹改成 3，和炸弹的 default 不一样，改成一样的",
      ],
    });
    expect(
      readParams([
        level([
          { value: "a", label: "A", set: [] },
          { value: "b", label: "B" },
        ]),
      ]),
    ).toEqual({
      problems: [
        "params 第 1 项（level）：options 第 1 个的 set 要是 { 参数的 key: 值 }",
      ],
    });
  });
});

// 看情况显示 and explain() (docs/judge-square-design.md §3.2, §3.3): an item
// shown only while an earlier choice or switch is one of its values, null
// for the code while hidden; and lines a sender sees as they fill the form.
describe("看情况显示和 explain()", () => {
  const mode = {
    key: "mode",
    label: "怎么定",
    type: "choice",
    options: [
      { value: "auto", label: "自动" },
      { value: "fixed", label: "自己定" },
    ],
    default: "auto",
  };
  const each = {
    key: "each",
    label: "每人",
    type: "money",
    min: 1,
    when: { param: "mode", is: ["fixed"] },
  };

  it("hides an item while what it follows is not one of its values", async () => {
    const { readParams, paramValues, shownParams, paramLine } = await import(
      "../../kit/runtime/index.mjs"
    );
    const read = readParams([mode, each]);
    if (!("list" in read)) throw new Error("NOT_READ");
    // Hidden: not required, and null whatever the form still holds.
    expect(paramValues(read.list, { each: 5 })).toEqual({
      values: { mode: "auto", each: null },
    });
    expect(paramValues(read.list, { mode: "fixed" })).toEqual({
      problems: [{ key: "each", message: "请填写每人" }],
    });
    expect(paramValues(read.list, { mode: "fixed", each: 5 })).toEqual({
      values: { mode: "fixed", each: 5 },
    });
    expect([...shownParams(read.list, {})]).toEqual(["mode"]);
    expect([...shownParams(read.list, { mode: "fixed" })]).toEqual([
      "mode",
      "each",
    ]);
    const [, money] = read.list;
    if (!money) throw new Error("NO_ITEM");
    expect(paramLine(money, { params: read.list })).toBe(
      "每人（金额，至少 0.01 LDC，怎么定选自己定时才有）",
    );
  });

  it("follows only an earlier choice or switch, by its values", async () => {
    const { readParams } = await import("../../kit/runtime/index.mjs");
    const following = (when: unknown) =>
      readParams([
        mode,
        { key: "on", label: "开关", type: "switch" },
        { key: "x", label: "X", type: "integer", when },
      ]);
    expect(following({ param: "mode", is: ["nope"] })).toEqual({
      problems: ["params（x）的 when：怎么定没有“nope”这个选项"],
    });
    expect(following({ param: "on", is: ["auto"] })).toEqual({
      problems: ["params（x）的 when：开关是开关，is 写 true 或 false"],
    });
    expect(following({ param: "gone", is: ["auto"] })).toEqual({
      problems: ["params（x）的 when：没有参数 gone"],
    });
    expect("list" in following({ param: "on", is: true })).toBe(true);
    // One value may be written alone; it is kept as a list.
    const one = following({ param: "mode", is: "fixed" });
    expect("list" in one && one.list[2]?.when).toEqual({
      param: "mode",
      is: ["fixed"],
    });
    expect(
      readParams([{ ...each, when: { param: "mode", is: ["fixed"] } }, mode]),
    ).toEqual({ problems: ["params（each）的 when：mode 要写在这一项前面"] });
    expect(
      readParams([
        mode,
        {
          key: "k",
          label: "密钥",
          type: "key",
          to: "https://api.example.com/",
          when: { param: "mode", is: ["fixed"] },
        },
      ]),
    ).toEqual({
      problems: ["params 第 2 项（k）：密钥不能看情况显示，不能写 when"],
    });
  });

  it("reads explain()'s lines by declared key, short, a summary of three", async () => {
    const { readExplainAnswer, readParams } = await import(
      "../../kit/runtime/index.mjs"
    );
    const read = readParams([mode, each]);
    if (!("list" in read)) throw new Error("NOT_READ");
    expect(readExplainAnswer(null, read.list)).toEqual({
      hints: {},
      warnings: {},
      summary: [],
    });
    expect(
      readExplainAnswer(
        {
          hints: { each: " 够 10 人 " },
          warnings: { mode: "很快结束" },
          summary: ["一局"],
        },
        read.list,
      ),
    ).toEqual({
      hints: { each: "够 10 人" },
      warnings: { mode: "很快结束" },
      summary: ["一局"],
    });
    expect(readExplainAnswer({ hints: { nope: "x" } }, read.list)).toEqual({
      invalid: "explain 的 hints 里的 key（nope）不是声明过的参数",
    });
    expect(
      readExplainAnswer({ hints: { each: "字".repeat(61) } }, read.list),
    ).toEqual({ invalid: "explain 的 hints.each 要是 1–60 个字" });
    expect(
      readExplainAnswer({ summary: ["1", "2", "3", "4"] }, read.list),
    ).toEqual({ invalid: "explain 的 summary 最多 3 行" });
    expect(readExplainAnswer({ more: 1 }, read.list)).toEqual({
      invalid: "explain 返回的值不认识 more",
    });
  });

  it("npm run check shows explain() on the default params and skips hidden ones in tests", async () => {
    const dir = kit({
      "judge.js": `export const params = ${JSON.stringify([mode, each])};
export function check(params) {
  return params.mode === "fixed" && params.each > 500 ? [{ key: "each", message: "太多" }] : [];
}
export function explain(params, hongbao) {
  return params.mode === "auto"
    ? { hints: { mode: "按奖池分，每人约 " + hongbao.total / 10 + " 分" }, summary: ["单位 " + hongbao.unit] }
    : { warnings: { each: "很快结束" } };
}
export function judge() {
  return { ok: true, amount: 1 };
}
`,
      "tests.json": JSON.stringify({
        tests: [
          {
            name: "自动，藏起来的不管",
            params: { each: 999 },
            input: "x",
            expect: { ok: true },
          },
          {
            name: "自己定",
            params: { mode: "fixed", each: 100 },
            input: "x",
            expect: { ok: true },
          },
        ],
      }),
    });
    const { exitCode, lines } = await run(checkCommand, { dir });
    expect(lines).toContain("✓ explain()：默认参数时表单上写的");
    expect(lines).toContain("  怎么定：按奖池分，每人约 1000 分");
    expect(lines).toContain("  单位 LDC");
    expect(lines).toContainEqual(expect.stringMatching(/^✓ 测试 2 \/ 2 通过$/));
    expect(exitCode).toBe(0);
  }, 20_000);

  it("npm run check fails on what explain() may not return", async () => {
    const dir = kit({
      "judge.js": `export function explain() {
  return { hints: { gone: "x" } };
}
export function judge() {
  return { ok: true, amount: 1 };
}
`,
      "tests.json": JSON.stringify({
        tests: [{ name: "一条", input: "x", expect: { ok: true } }],
      }),
    });
    const { exitCode, lines } = await run(checkCommand, { dir });
    expect(lines).toContain("✗ explain() 返回的不对");
    expect(lines).toContain(
      "  explain 的 hints 里的 key（gone）不是声明过的参数",
    );
    expect(exitCode).not.toBe(0);
  }, 20_000);
});

// npm run page --shot (docs/kit-simulator-design.md §4): the simulator in a
// browser no one sees, three shots and what went wrong in the page. Only
// where a browser can be started (Chrome, Edge or Playwright's Chromium).
// 三种参数 (docs/judge-key-design.md): revealAtEnd is secret as first
// written; a 密钥 is never among the params, goes only to its own address.
describe("结束后公开和密钥", () => {
  const key = {
    key: "ai",
    label: "AI 密钥",
    type: "key",
    to: "https://api.openai.com/v1/",
  };

  it("reads revealAtEnd as secret was read: split off, sealed, previewed", async () => {
    const { readParams, splitParams, secretKeys, paramLine } = await import(
      "../../kit/runtime/index.mjs"
    );
    const read = readParams([
      { key: "answer", label: "答案", type: "integer", revealAtEnd: true },
      { key: "old", label: "旧", type: "text", secret: true },
      { key: "max", label: "最大", type: "integer" },
    ]);
    if (!("list" in read)) throw new Error("NOT_READ");
    expect(secretKeys(read.list)).toEqual(["answer", "old"]);
    expect(splitParams(read.list, { answer: 7, old: "x", max: 9 })).toEqual({
      shown: { max: 9 },
      secret: { answer: 7, old: "x" },
    });
    expect(read.list.map((item) => paramLine(item))).toEqual([
      "答案（整数，结束后公开）",
      "旧（文字，结束后公开）",
      "最大（整数）",
    ]);
  });

  it("keeps a 密钥 out of the params, previews where it goes, and adds it only to its own address", async () => {
    const { readParams, paramValues, paramLine, keyHeaders } = await import(
      "../../kit/runtime/index.mjs"
    );
    const read = readParams([
      { ...key, header: "x-api-key", prefix: "" },
      { key: "max", label: "最大", type: "integer", default: 5 },
    ]);
    if (!("list" in read)) throw new Error("NOT_READ");
    expect(paramValues(read.list, {})).toEqual({ values: { max: 5 } });
    expect(paramValues(read.list, { ai: "sk" })).toEqual({
      problems: [{ key: "ai", message: "AI 密钥是密钥，不放在参数里" }],
    });
    expect(paramLine(read.list[0] as never)).toBe(
      "AI 密钥（密钥，发红包的人自己填，不公开，只发给 https://api.openai.com/v1/）",
    );
    expect(
      keyHeaders(read.list, { ai: "sk-1" }, "https://api.openai.com/v1/chat"),
    ).toEqual([["x-api-key", "sk-1"]]);
    expect(
      keyHeaders(read.list, { ai: "sk-1" }, "https://api.openai.com/v2/chat"),
    ).toEqual([]);
  });

  it("refuses a 密钥 with revealAtEnd, a default, an address not https, a header the gateway sets, or more than 3", async () => {
    const { readParams, keyNetworkProblems } = await import(
      "../../kit/runtime/index.mjs"
    );
    const problem = (item: Record<string, unknown>) => {
      const read = readParams([item]);
      return "problems" in read ? read.problems[0] : null;
    };
    expect(problem({ ...key, revealAtEnd: true })).toBe(
      "params 第 1 项（ai）：密钥本来就不公开，不用写 revealAtEnd",
    );
    expect(problem({ ...key, default: "sk" })).toBe(
      "params 第 1 项（ai）：密钥不能写 default，由发红包的人自己填",
    );
    expect(problem({ ...key, to: "http://api.openai.com/" })).toBe(
      "params 第 1 项（ai）：to 只能用 https://",
    );
    expect(problem({ ...key, header: "Cookie" })).toBe(
      "params 第 1 项（ai）：header 不能是 Cookie",
    );
    const four = readParams(
      [1, 2, 3, 4].map((n) => ({ ...key, key: `k${n}` })),
    );
    expect("problems" in four && four.problems).toEqual([
      "params 里的密钥最多 3 项",
    ]);
    const read = readParams([key]);
    if (!("list" in read)) throw new Error("NOT_READ");
    expect(keyNetworkProblems(read.list, ["https://api.openai.com/"])).toEqual(
      [],
    );
    expect(keyNetworkProblems(read.list, ["https://example.com/"])).toEqual([
      "params（ai）的 to：https://api.openai.com/v1/ 不在 network 里",
    ]);
  });
});

describe("地址参数 (docs/judge-address-design.md)", () => {
  const server = {
    key: "server",
    label: "服务地址",
    type: "url",
    guide: "https://github.com/someone/server#readme",
  };
  const token = {
    key: "token",
    label: "服务密钥",
    type: "key",
    to: { param: "server" },
  };

  it("reads an address as filled, ending in /, and refuses what the network refuses", async () => {
    const { readParams, paramValues } = await import(
      "../../kit/runtime/index.mjs"
    );
    const read = readParams([server]);
    if (!("list" in read)) throw new Error("NOT_READ");
    const value = (given: unknown, local = false) => {
      const answer = paramValues(read.list, { server: given }, { local });
      return "values" in answer
        ? answer.values.server
        : answer.problems[0]?.message;
    };
    expect(value("https://A.workers.dev")).toBe("https://a.workers.dev/");
    expect(value(" https://a.workers.dev/api ")).toBe(
      "https://a.workers.dev/api/",
    );
    expect(value("http://a.workers.dev/")).toBe(
      "服务地址只能用 https:// 开头的地址",
    );
    expect(value("https://a.workers.dev:8443/")).toBe("服务地址不能带端口");
    expect(value("https://a.workers.dev/?x=1")).toBe("服务地址不能带 ? 和 #");
    expect(value("https://1.2.3.4/")).toBe("服务地址不能写 IP 地址");
    expect(value("https://hb.lafi.sh/")).toBe(
      "服务地址不能请求 hb.lafi.sh 和它的子域名",
    );
    expect(value("")).toBe("请填写服务地址");
    // The kit's --live only: a service run beside it.
    expect(value("http://localhost:8787")).toBe(
      "服务地址只能用 https:// 开头的地址",
    );
    expect(value("http://localhost:8787", true)).toBe("http://localhost:8787/");
  });

  it("refuses an address with a default or revealAtEnd, more than 3, a guide not https, and a 密钥 to what is no address", async () => {
    const { readParams } = await import("../../kit/runtime/index.mjs");
    const problems = (items: Record<string, unknown>[]) => {
      const read = readParams(items);
      return "problems" in read ? read.problems : [];
    };
    expect(problems([{ ...server, default: "https://a.dev/" }])).toEqual([
      "params 第 1 项（server）：地址不能写 default，由发红包的人自己填",
    ]);
    expect(problems([{ ...server, revealAtEnd: true }])).toEqual([
      "params 第 1 项（server）：地址要公开，领的人要看得到判定器会请求哪里，不能写 revealAtEnd",
    ]);
    expect(
      problems([1, 2, 3, 4].map((n) => ({ ...server, key: `s${n}` }))),
    ).toEqual(["params 里的地址最多 3 项"]);
    expect(problems([{ ...server, guide: "http://a.dev/" }])).toEqual([
      "params 第 1 项（server）：guide 只能用 https:// 开头的地址",
    ]);
    expect(problems([token])).toEqual([
      "params（token）的 to：没有参数 server",
    ]);
    expect(
      problems([{ key: "server", label: "服务地址", type: "text" }, token]),
    ).toEqual(['params（token）的 to：server 要是地址参数（type: "url"）']);
  });

  it("takes { param } in network, resolves it per 红包, and says what is wrong or unused", async () => {
    const {
      readParams,
      readNetwork,
      resolveNetwork,
      networkParamProblems,
      keyNetworkProblems,
      addressReminders,
      paramLine,
    } = await import("../../kit/runtime/index.mjs");
    const read = readParams([server, token]);
    if (!("list" in read)) throw new Error("NOT_READ");
    const network = readNetwork([
      { param: "server" },
      "https://api.openai.com/v1/",
    ]);
    if (!("list" in network) || !network.list) throw new Error("NOT_READ");
    expect(network.list).toEqual([
      { param: "server" },
      "https://api.openai.com/v1/",
    ]);
    expect(
      resolveNetwork(network.list, { server: "https://a.workers.dev/" }),
    ).toEqual(["https://a.workers.dev/", "https://api.openai.com/v1/"]);
    // Not filled: left out; nothing left, not online.
    expect(resolveNetwork([{ param: "server" }], { server: null })).toBe(null);
    expect(networkParamProblems(read.list, network.list)).toEqual([]);
    expect(networkParamProblems(read.list, [{ param: "other" }])).toEqual([
      "network 第 1 个：没有参数 other",
    ]);
    expect(keyNetworkProblems(read.list, network.list)).toEqual([]);
    expect(keyNetworkProblems(read.list, ["https://a.dev/"])).toEqual([
      'params（token）的 to：network 里没有 { param: "server" }',
    ]);
    expect(
      addressReminders({ meta: null, params: read.list }, network.list),
    ).toEqual([]);
    expect(
      addressReminders(
        { meta: null, params: [read.list[0] as never] },
        network.list,
      ),
    ).toEqual([]);
    expect(
      addressReminders({ meta: null, params: [read.list[0] as never] }, null),
    ).toEqual([
      "地址参数 server 没用上：判定器请求它会被拦下（附带网页从 hongbao.params 读它的，不用管这条）",
    ]);
    expect(
      read.list.map((item) =>
        paramLine(item, { params: read.list, network: network.list }),
      ),
    ).toEqual([
      "服务地址（地址，发红包的人自己填，判定器会请求它）",
      "服务密钥（密钥，发红包的人自己填，不公开，只发给服务地址）",
    ]);
    expect(readNetwork([{ param: "server" }, { param: "server" }])).toEqual({
      problems: ["network 第 2 个和前面的重复了"],
    });
    expect(readNetwork([{ address: "x" }])).toEqual({
      problems: [
        'network 第 1 个：要是地址，或者 { param: "地址参数的 key" }、{ url: "地址", token: true }',
      ],
    });
  });

  it("takes { url, token: true } and says which addresses carry the site's token (§12)", async () => {
    const { readNetwork, resolveNetwork, tokenAddresses, fixedAddresses } =
      await import("../../kit/runtime/index.mjs");
    const network = readNetwork([
      { param: "server" },
      { url: "https://api.example.com/author", token: true },
      "https://api.openai.com/v1/",
    ]);
    if (!("list" in network) || !network.list) throw new Error("NOT_READ");
    expect(network.list).toEqual([
      { param: "server" },
      { url: "https://api.example.com/author", token: true },
      "https://api.openai.com/v1/",
    ]);
    const filled = { server: "https://a.workers.dev/" };
    expect(resolveNetwork(network.list, filled)).toEqual([
      "https://a.workers.dev/",
      "https://api.example.com/author",
      "https://api.openai.com/v1/",
    ]);
    // Never to one written as a plain address (a third party's).
    expect(tokenAddresses(network.list, filled)).toEqual([
      "https://a.workers.dev/",
      "https://api.example.com/author",
    ]);
    expect(tokenAddresses(network.list, {})).toEqual([
      "https://api.example.com/author",
    ]);
    expect(fixedAddresses(network.list)).toEqual([
      "https://api.example.com/author",
      "https://api.openai.com/v1/",
    ]);
    expect(readNetwork([{ url: "https://a.dev/", token: false }])).toEqual({
      problems: ["network 第 1 个：token 只能写 true"],
    });
    expect(
      readNetwork(["https://a.dev/", { url: "https://a.dev/", token: true }]),
    ).toEqual({ problems: ["network 第 2 个和前面的重复了"] });
    expect(readNetwork([{ url: "http://a.dev/", token: true }])).toEqual({
      problems: ["network 第 1 个（http://a.dev/）：只能用 https://"],
    });
  });

  it("sends a 密钥 to an 地址参数 only to the address filled, and lets the kit's localhost in only under its own entry", async () => {
    const { readParams, keyHeaders, allowedBy } = await import(
      "../../kit/runtime/index.mjs"
    );
    const read = readParams([server, token]);
    if (!("list" in read)) throw new Error("NOT_READ");
    const filled = { server: "https://a.workers.dev/" };
    expect(
      keyHeaders(
        read.list,
        { token: "t" },
        "https://a.workers.dev/api/x",
        filled,
      ),
    ).toEqual([["Authorization", "Bearer t"]]);
    expect(
      keyHeaders(
        read.list,
        { token: "t" },
        "https://b.workers.dev/api/x",
        filled,
      ),
    ).toEqual([]);
    expect(
      keyHeaders(read.list, { token: "t" }, "https://a.workers.dev/api/x", {}),
    ).toEqual([]);
    expect(
      allowedBy(["http://localhost:8787/"], "http://localhost:8787/api"),
    ).toBe(true);
    expect(
      allowedBy(["http://localhost:8787/"], "http://localhost:9999/api"),
    ).toBe(false);
    expect(allowedBy(["https://a.dev/"], "http://localhost:8787/api")).toBe(
      false,
    );
    expect(allowedBy(["https://a.dev/"], "https://a.dev:8443/api")).toBe(false);
  });

  it("puts meta.page under an 地址参数, with a path, and checks it names one", async () => {
    const { readDeclarations, pageOf } = await import(
      "../../kit/runtime/index.mjs"
    );
    const declared = readDeclarations({
      meta: { name: "核对", page: { param: "server", path: "play/" } },
      params: [server],
    });
    expect(declared.problems).toEqual([]);
    expect(declared.meta?.page).toEqual({ param: "server", path: "play/" });
    expect(pageOf(declared.meta, { server: "https://a.workers.dev/" })).toBe(
      "https://a.workers.dev/play/",
    );
    expect(pageOf(declared.meta, { server: null })).toBe(null);
    expect(
      readDeclarations({
        meta: { name: "核对", page: { param: "x" } },
        params: [],
      }).problems,
    ).toEqual(["meta.page：没有参数 x"]);
    expect(
      readDeclarations({
        meta: { name: "核对", page: { param: "server", path: "/play/" } },
        params: [server],
      }).problems,
    ).toEqual(["meta.page：path 不以 / 开头，接在地址后面"]);
    expect(
      readDeclarations({
        meta: { name: "核对", page: { param: "server", path: "../x" } },
        params: [server],
      }).problems,
    ).toEqual(["meta.page：path 不能带 . 和 .."]);
  });
});

describe("npm run page --shot", () => {
  it("shoots wide and the phone's sheet down and up, and says the page reached the SDK without errors", async () => {
    const out = mkdtempSync(join(tmpdir(), "hb-shots-"));
    made.push(out);
    const lines: string[] = [];
    let answer: { exitCode: number };
    try {
      answer = await shotCommand({
        root: join(kitDir, "examples/number-bomb"),
        out,
        play: true,
        live: false,
        print: (line: string) => lines.push(line),
      });
    } catch (error) {
      // No browser here: nothing to shoot with.
      if (String(error).includes("没找到浏览器")) return;
      throw error;
    }
    expect(answer.exitCode).toBe(0);
    for (const file of [
      "wide.png",
      "wide-720.png",
      "phone.png",
      "phone-open.png",
      "phone-turned.png",
    ])
      expect(readFileSync(join(out, file)).subarray(1, 4).toString()).toBe(
        "PNG",
      );
    expect(lines).toContain("✓ 网页连上了红包站的 SDK");
    expect(lines).toContain("✓ 网页没有报错，请求都加载成功");
    expect(lines.at(-1)).toBe("没有发现问题：看看五张图，宽屏和手机都对就行");
  }, 120_000);
});

describe("examples/hot-potato after the site was down", () => {
  it("counts a raise from now, as the potato was due while nobody could throw it", async () => {
    const { onHongbaoRaise } = await import(
      pathToFileURL(join(kitDir, "examples/hot-potato/judge.js")).href
    );
    const raised = (due: string) => {
      const now = Date.parse("2026-10-24T12:15:00+08:00");
      const [holder] = onHongbaoRaise({
        now,
        raises: [{ id: 3, username: "小李", amount: 500, at: now - 300_000 }],
        hongbao: { endsAt: now + 3_600_000 },
        state: { names: { 2: "小红" }, holders: { 2: Date.parse(due) } },
      }).players;
      return new Date(holder.timers.potato).toISOString().slice(11, 16);
    };
    expect(raised("2026-10-24T12:12:00+08:00")).toBe("04:21");
    expect(raised("2026-10-24T12:18:00+08:00")).toBe("04:19");
  });
});

describe("the kit's types", () => {
  it("find nothing to mark in the template, the examples and the manual's code, as an editor reads them", () => {
    const dir = mkdtempSync(join(tmpdir(), "hb-types-"));
    made.push(dir);
    for (const file of ["judge.d.ts", "modules.d.ts", "judge.js"])
      cpSync(join(kitDir, file), join(dir, file));
    const examples = readdirSync(join(kitDir, "examples")).filter((name) =>
      existsSync(join(kitDir, "examples", name, "judge.js")),
    );
    for (const name of examples)
      writeFileSync(
        join(dir, `${name}.js`),
        readFileSync(join(kitDir, "examples", name, "judge.js"), "utf8")
          // Beside judge.d.ts here, as an example copied over judge.js is.
          .replaceAll('import("../../judge")', 'import("./judge")'),
      );
    const manual = readFileSync(join(kitDir, "AGENTS.md"), "utf8");
    const typed = [...manual.matchAll(/```js\n(.*?)```/gs)]
      .map(([, code]) => code ?? "")
      .filter((code) => code.includes('import("./judge")'));
    expect(typed.length).toBeGreaterThan(5);
    for (const [index, code] of typed.entries())
      writeFileSync(join(dir, `manual-${index + 1}.js`), code);
    const config = JSON.parse(
      readFileSync(join(kitDir, "jsconfig.json"), "utf8"),
    );
    writeFileSync(
      join(dir, "tsconfig.json"),
      JSON.stringify({ ...config, include: ["*.js", "modules.d.ts"] }),
    );
    let said = "";
    try {
      execFileSync(join(root, "node_modules/.bin/tsc"), ["-p", dir]);
    } catch (error) {
      said = String((error as { stdout?: Buffer }).stdout);
    }
    expect(said).toBe("");
  }, 60_000);
});
