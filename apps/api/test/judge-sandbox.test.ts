import { env } from "cloudflare:test";
import { describe, expect, it, vi } from "vitest";
import type { Submission, WakeInput } from "../../../kit/judge";
import frozenV4 from "../../../kit/runtime/frozen/v4.json";
import {
  createRandom,
  readCheckAnswer,
  readDeclarations,
  readSetup,
  readWake,
  setupSeed,
  sha256Text,
  submissionSeed,
  userSeed,
  wakeSeed,
} from "../../../kit/runtime/index.mjs";
import {
  checkParamsInJudge,
  describeJudge,
  runJudge,
  sandboxId,
  setupInJudge,
  wakeInJudge,
} from "../src/judge/sandbox";

const secret = "0123456789abcdef".repeat(4);
const seeds = {
  submission: submissionSeed("hb-test", secret, 7, 0),
  user: userSeed("hb-test", secret, 7),
};

/** A protocol 5 submission: 100 LDC, nobody paid, nothing pending. */
function submission(): Submission {
  return {
    input: "flag{x}",
    now: Date.UTC(2026, 9, 24, 0, 30),
    user: {
      id: 7,
      username: "tester",
      name: "tester",
      avatar: null,
      level: 2,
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
      openedAt: Date.UTC(2026, 9, 24),
      endsAt: Date.UTC(2026, 9, 25),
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

/** Each code gets its own isolate, as each 红包's code does. */
function judge(
  code: string,
  extra: { capture?: boolean; waitMs?: number } = {},
) {
  return runJudge(
    env,
    {
      code,
      fingerprint: sha256Text(code),
      submission: submission(),
      seeds,
      ...extra,
    },
    true,
  );
}

describe("the judge sandbox", () => {
  it("gives judge() the submission and the tools, and returns its answer", async () => {
    const outcome = await judge(`import { createHash } from "node:crypto";
export function judge(submission, tools) {
  return {
    ok: true,
    amount: tools.money.even(10),
    message: createHash("sha256").update(submission.input).digest("hex").slice(0, 8),
    state: { user: submission.user.username, hour: tools.time.parts().hour },
  };
}`);
    expect(outcome).toEqual({
      verdict: {
        ok: true,
        amount: 1000,
        message: sha256Text("flag{x}").slice(0, 8),
        state: { user: "tester", hour: 8 },
      },
    });
  });

  it("pins the time and draws Math.random() from this submission's stream", async () => {
    const outcome = await judge(`export function judge(submission, tools) {
  return { ok: false, state: [Date.now(), new Date().getTime(), Math.random(), tools.random.next(), tools.userRandom.next()] };
}`);
    const stream = createRandom(seeds.submission).api;
    const now = Date.UTC(2026, 9, 24, 0, 30);
    expect(outcome).toEqual({
      verdict: {
        ok: false,
        state: [
          now,
          now,
          stream.next(),
          stream.next(),
          createRandom(seeds.user).api.next(),
        ],
      },
    });
  });

  it("has no network, no cache and no secrets", async () => {
    const outcome = await judge(`export async function judge() {
  let network = "open";
  try { await fetch("https://example.com/"); } catch { network = "blocked"; }
  return { ok: false, state: { network, caches: typeof caches, env: Object.keys(globalThis.process?.env ?? {}).length } };
}`);
    expect(outcome).toEqual({
      verdict: {
        ok: false,
        state: { network: "blocked", caches: "undefined", env: 0 },
      },
    });
  });

  it("keeps console output only when asked", async () => {
    const code = `export function judge(s) { console.log("input", s.input, { n: 1 }); console.warn("careful"); return { ok: false }; }`;
    expect(await judge(code, { capture: true })).toEqual({
      verdict: { ok: false },
      logs: ['input flag{x} {"n":1}', "warn: careful"],
    });
    expect(await judge(code)).toEqual({ verdict: { ok: false } });
  });

  it("tells each kind of failure apart", async () => {
    expect(
      await judge(`export function judge() { throw new TypeError("坏了"); }`),
    ).toMatchObject({
      failure: "threw",
      detail: "TypeError: 坏了",
    });
    expect(
      await judge(`export function decide() { return { ok: false }; }`),
    ).toMatchObject({
      failure: "no-judge",
    });
    expect(
      await judge(
        `export function judge() { return { ok: false, state: 1n }; }`,
      ),
    ).toMatchObject({
      failure: "invalid",
    });
    // Too deep for JSON.stringify on some machines: refused on all.
    expect(
      await judge(
        `export function judge() { return { ok: false, state: JSON.parse("[".repeat(5000) + "]".repeat(5000)) }; }`,
      ),
    ).toMatchObject({
      failure: "invalid",
      detail: "state 嵌套超过 100 层",
    });
    expect(
      await judge(
        `export function judge() { return { ok: false, state: JSON.parse("[".repeat(100) + "]".repeat(100)) }; }`,
      ),
    ).toMatchObject({ verdict: { ok: false } });
    expect(await judge(`export function judge( {`)).toMatchObject({
      failure: "load",
    });
    expect(
      await judge(
        `const START = Date.now(); export function judge() { return { ok: false }; }`,
      ),
    ).toMatchObject({
      failure: "load",
      detail: expect.stringContaining("Date.now() 只能在 judge 里用"),
    });
  });

  // The runtime cancels a judgment nothing is left to answer: it would
  // never end, so it times out (a deploy and a claim alike), as in the kit.
  it("times out a judgment that awaits a promise that never settles", async () => {
    const code = `export async function judge() { await new Promise(() => {}); return { ok: false }; }`;
    for (const loading of [true, false])
      expect(
        await runJudge(
          env,
          {
            code,
            fingerprint: sha256Text(code),
            submission: submission(),
            seeds,
          },
          loading,
        ),
      ).toEqual({
        failure: "timeout",
        detail: "代码一直没有返回（在等一个永远不会完成的 Promise）",
        hung: true,
      });
    // Not at its top level: that is code that never loads.
    expect(
      await judge(
        `await new Promise(() => {}); export function judge() { return { ok: false }; }`,
      ),
    ).toMatchObject({ failure: "load" });
  });

  // Locally workerd neither limits CPU nor runs the sandbox apart from its
  // caller, so a real endless loop would stall the test; in production the
  // caller's clock keeps going (docs/programmable-hongbao-design.md §7). This
  // checks the caller's own deadline with a sandbox that never answers.
  it("stops waiting after its deadline", async () => {
    const silent = {
      LOADER: {
        get: () => ({
          getEntrypoint: () => ({
            fetch: () => new Promise<Response>(() => {}),
          }),
        }),
      },
    } as unknown as typeof env;
    const outcome = await runJudge(silent, {
      code: "",
      fingerprint: "silent",
      submission: submission(),
      seeds,
      waitMs: 50,
    });
    expect(outcome).toEqual({
      failure: "timeout",
      detail: "超过 50 毫秒没有判定完",
    });
  });

  // Only code that does not compile fails to start on its own account;
  // Dynamic Workers failing is no fault of the code, a deploy or a claim.
  it("tells the platform failing apart from code that does not compile", async () => {
    expect(await judge(`export function judge( {`)).toMatchObject({
      failure: "load",
      detail: expect.stringContaining("SyntaxError"),
    });
    const down = {
      LOADER: {
        get: () => ({
          getEntrypoint: () => ({
            fetch: () =>
              Promise.reject(new Error("Dynamic Worker loader unavailable")),
          }),
        }),
      },
    } as unknown as typeof env;
    for (const loading of [true, false])
      expect(
        await runJudge(
          down,
          {
            code: "",
            fingerprint: "down",
            submission: submission(),
            seeds,
          },
          loading,
        ),
      ).toEqual({
        failure: "unavailable",
        detail: "Dynamic Worker loader unavailable",
      });
    expect(
      await describeJudge(down, { code: "", fingerprint: "down" }),
    ).toEqual({
      failure: "unavailable",
      detail: "Dynamic Worker loader unavailable",
    });
  });

  // Cloudflare throws the SyntaxError itself, its message without the name
  // (seen on Stage 2026-12-03): code that does not compile, in a deploy.
  it("takes Cloudflare's own SyntaxError as code that does not compile", async () => {
    const strict = {
      LOADER: {
        get: () => ({
          getEntrypoint: () => ({
            fetch: () =>
              Promise.reject(new SyntaxError("Unexpected token ':'")),
          }),
        }),
      },
    } as unknown as typeof env;
    const run = {
      code: "",
      fingerprint: "strict",
      submission: submission(),
      seeds,
    };
    expect(await runJudge(strict, run, true)).toEqual({
      failure: "load",
      detail: "SyntaxError: Unexpected token ':'",
    });
    // Code that loaded once: the platform's failure.
    expect(await runJudge(strict, run, false)).toMatchObject({
      failure: "unavailable",
    });
    expect(await describeJudge(strict, run)).toEqual({
      failure: "load",
      detail: "SyntaxError: Unexpected token ':'",
    });
  });

  it("says when code to describe will not load or has no judge", async () => {
    for (const code of [`{ "tests": [] }`, `export function judge( {`])
      expect(
        await describeJudge(env, { code, fingerprint: sha256Text(code) }),
      ).toMatchObject({
        failure: "load",
        detail: expect.stringContaining("SyntaxError"),
      });
    const none = "export const meta = {};";
    expect(
      await describeJudge(env, { code: none, fingerprint: sha256Text(none) }),
    ).toEqual({ failure: "no-judge", detail: "judge.js 没有导出 judge 函数" });
  });

  // 协议第三版 (docs/judge-square-design.md §3, §4).
  it("describes meta, params, hongbao and check, and hands the params to judge()", async () => {
    const code = `export const meta = { name: "猜数字" };
export const params = [
  { key: "max", label: "最大", type: "integer", min: 2, default: 100 },
  { key: "answer", label: "答案", type: "integer", secret: true },
];
export const hongbao = { count: { min: 1, max: 10, default: 5 } };
export function check(params, hongbao) {
  return params.answer > params.max
    ? [{ key: "answer", message: \`答案不能大于 \${params.max}（\${hongbao.count} 份）\` }]
    : [];
}
export function judge(submission) {
  return { ok: Number(submission.input) === submission.params.answer };
}`;
    const run = { code, fingerprint: sha256Text(code) };
    const describing = await describeJudge(env, run);
    const described = "described" in describing ? describing.described : null;
    expect(readDeclarations(described)).toEqual({
      meta: { name: "猜数字" },
      params: [
        { key: "max", label: "最大", type: "integer", min: 2, default: 100 },
        { key: "answer", label: "答案", type: "integer", secret: true },
      ],
      hongbao: { count: { min: 1, max: 10, default: 5 } },
      form: null,
      check: true,
      setup: false,
      explain: false,
      wake: false,
      problems: [],
    });
    const checked = await checkParamsInJudge(env, run, {
      params: { max: 100, answer: 120 },
      hongbao: { title: "测试红包", total: 10000, count: 5, minEach: 1 },
    });
    expect(
      "answer" in checked &&
        readCheckAnswer(checked.answer, readDeclarations(described).params),
    ).toEqual({
      problems: [{ key: "answer", message: "答案不能大于 100（5 份）" }],
    });
    const outcome = await runJudge(
      env,
      {
        ...run,
        submission: {
          ...submission(),
          input: "42",
          params: { max: 100, answer: 42 },
        },
        seeds,
      },
      true,
    );
    expect(outcome).toEqual({ verdict: { ok: true } });
  });

  it("says what is wrong with the declarations, and when check() throws", async () => {
    const code = `export const params = [{ key: "a-b", label: "x", type: "date" }];
export const hongbao = { count: { min: 5, max: 2 } };
export const check = 3;
export function judge() { return { ok: false }; }`;
    const run = { code, fingerprint: sha256Text(code) };
    const describing = await describeJudge(env, run);
    expect(
      readDeclarations("described" in describing ? describing.described : null)
        .problems,
    ).toEqual([
      "params 第 1 项（a-b）：type 只能是 text、textarea、integer、money、time、switch、choice、list、table、key、url",
      "hongbao.count.min 不能大于 hongbao.count.max",
      "check 要是一个函数",
    ]);
    const throwing = `export function check() { throw new Error("坏了"); }
export function judge() { return { ok: false }; }`;
    expect(
      await checkParamsInJudge(
        env,
        { code: throwing, fingerprint: sha256Text(throwing) },
        { params: {}, hongbao: {} },
      ),
    ).toEqual({ failure: "threw", detail: "Error: 坏了" });
  });
});

// 到点执行 (docs/judge-wake-design.md §1).
describe("wake() in the judge sandbox", () => {
  const input = (): WakeInput => {
    const { hongbao, now } = submission();
    return {
      state: { round: 1 },
      params: { rounds: 2 },
      now,
      hongbao: { ...hongbao, unclaimed: 9000, step: "0.5", unit: "星" },
      players: [{ id: 7, username: "tester", pending: 1000, state: "是" }],
    };
  };
  const seed = wakeSeed("hb-test", secret, 1);
  const judging = "export function judge() { return {}; }";
  const wake = (
    code: string,
    {
      capture,
      loading,
      network,
    }: {
      capture?: boolean;
      loading?: boolean;
      network?: Parameters<typeof wakeInJudge>[1]["network"];
    } = {},
  ) =>
    wakeInJudge(
      env,
      { code, fingerprint: sha256Text(code), capture, network },
      { input: input(), settled: 1, seed },
      loading,
    );

  it("gives wake() what it asks for, its tools and its time, and returns its answer", async () => {
    const outcome = await wake(`${judging}
export async function wake({ state, params, now, hongbao, players }, tools) {
  return {
    state: { round: state.round + 1, of: params.rounds, at: [now, Date.now(), new Date().getTime()] },
    view: { data: [Math.random(), tools.random.next(), "userRandom" in tools] },
    others: players.map(({ id, pending }) => ({
      id,
      add: tools.money.even(10),
      message: tools.money.format(pending) + hongbao.unit + tools.time.parts().hour,
      notify: true,
    })),
    wakeAt: now + 60000,
  };
}`);
    const { now } = submission();
    const stream = createRandom(seed).api;
    expect(readWake("answer" in outcome ? outcome.answer : null)).toEqual({
      state: { keep: false, value: { round: 2, of: 2, at: [now, now, now] } },
      view: {
        keep: false,
        value: { data: [stream.next(), stream.next(), false] },
      },
      // 9000 unclaimed into 10, one of them paid.
      others: [
        { id: 7, add: 1000, message: "500.0星8", notify: true, last: false },
      ],
      wakeAt: now + 60_000,
      notices: null,
      reveal: null,
      end: false,
      unknown: [],
    });
  });

  it("asks as judge() does, and only when it is given a network", async () => {
    const asking = `export const network = ["https://example.com/"];
${judging}
export async function wake() {
  const said = [];
  for (const path of ["draw", "late"])
    try {
      const response = await fetch("https://example.com/" + path);
      said.push(await response.json());
    } catch (error) { said.push(error.message); }
  return { state: said };
}`;
    const none = "联网失败：这个红包没有联网（judge.js 没有导出 network）";
    expect(await wake(asking)).toEqual({ answer: { state: [none, none] } });
    expect(
      await wake(asking, {
        network: {
          mode: "mock",
          list: ["https://example.com/"],
          answers: [
            { url: "https://example.com/draw", json: { out: 6 } },
            { url: "https://example.com/other", json: 1 },
          ],
        },
      }),
    ).toEqual({
      answer: { state: [{ out: 6 }, expect.stringContaining("联网失败：")] },
      requests: [
        { method: "GET", url: "https://example.com/draw" },
        { method: "GET", url: "https://example.com/late", unanswered: true },
      ],
      unused: [{ method: "GET", url: "https://example.com/other" }],
    });
  });

  it("is given up on by its own clock when it has one", async () => {
    const endless = `${judging}
export async function wake() { await new Promise((resolve) => setTimeout(resolve, 60_000)); }`;
    for (const [late, detail] of [
      ["compute", "除了等网络，wake 超过 3 秒没有返回"],
      ["total", "wake 超过 15 秒没有返回"],
    ] as const) {
      const stop = vi.fn();
      expect(
        await wakeInJudge(
          env,
          {
            code: endless,
            fingerprint: sha256Text(endless),
            timer: { late: Promise.resolve(late), stop },
          },
          { input: input(), settled: 1, seed },
        ),
      ).toEqual({ failure: "timeout", detail });
      expect(stop).toHaveBeenCalledTimes(1);
    }
  });

  it("tells each kind of failure apart, as a judgment's", async () => {
    expect(
      await wake(`${judging}
export function wake() { throw new TypeError("坏了"); }`),
    ).toEqual({ failure: "threw", detail: "TypeError: 坏了" });
    expect(await wake(judging)).toEqual({
      failure: "invalid",
      detail: "judge.js 没有导出 wake 函数",
    });
    expect(
      await wake(`${judging}
export function wake() { return { state: 1n }; }`),
    ).toEqual({ failure: "invalid", detail: "wake 返回的值转不成 JSON" });
    expect(
      await wake(`${judging}
export function wake() { return { state: JSON.parse("[".repeat(5000) + "]".repeat(5000)) }; }`),
    ).toEqual({
      failure: "invalid",
      detail: "wake 的 state 嵌套超过 100 层",
    });
    expect(
      await wake(`${judging}
export async function wake() { await new Promise(() => {}); }`),
    ).toEqual({
      failure: "timeout",
      detail: "代码一直没有返回（在等一个永远不会完成的 Promise）",
      hung: true,
    });
    // Code that loaded once, at its deploy: the platform's failure.
    const broken = "export function judge( {";
    expect(await wake(broken)).toMatchObject({ failure: "unavailable" });
    expect(await wake(broken, { loading: true })).toMatchObject({
      failure: "load",
    });
  });

  it("answers at most 1 MB", async () => {
    const answer = (characters: number) => `${judging}
export function wake() { return { state: "x".repeat(${characters}) }; }`;
    const room = 1024 * 1024 - JSON.stringify({ state: "" }).length;
    const most = await wake(answer(room));
    expect(
      "answer" in most && (most.answer as { state: string }).state.length,
    ).toBe(room);
    expect(await wake(answer(room + 1))).toEqual({
      failure: "invalid",
      detail: "wake 返回的值超过 1 MB",
    });
    // Its code shares main.mjs's isolate: what the reply says is not enough.
    expect(
      await wake(`const whole = Response;
globalThis.Response = class { constructor() { return new whole("x".repeat(2 * 1024 * 1024)); } };
${judging}
export function wake() { return {}; }`),
    ).toEqual({ failure: "invalid", detail: "wake 返回的值太大" });
  });

  it("keeps console output only when asked", async () => {
    const code = `${judging}
export function wake({ players }) { console.log("到点", players.length); return {}; }`;
    expect(await wake(code, { capture: true })).toEqual({
      answer: {},
      logs: ["到点 1"],
    });
    expect(await wake(code)).toEqual({ answer: {} });
  });

  it("has 200 ms of CPU and is waited for 3 seconds", async () => {
    const limits: unknown[] = [];
    const silent = {
      LOADER: {
        get: () => ({
          getEntrypoint: (_: undefined, options: unknown) => {
            limits.push(options);
            return { fetch: () => new Promise<Response>(() => {}) };
          },
        }),
      },
    } as unknown as typeof env;
    const started = performance.now();
    expect(
      await wakeInJudge(
        silent,
        { code: "", fingerprint: "silent" },
        { input: input(), settled: 0, seed },
      ),
    ).toEqual({ failure: "timeout", detail: "wake 超过 3 秒没有返回" });
    expect(performance.now() - started).toBeGreaterThan(2900);
    expect(limits).toEqual([{ limits: { cpuMs: 200 } }]);
  });

  it("gives setup() its tools and the times of the 红包", async () => {
    const code = `${judging}
export function setup(params, hongbao, tools) {
  return {
    state: [hongbao.openedAt, hongbao.endsAt, tools.money.format(3), tools.money.even(4),
      tools.time.parts().hour, tools.random.next(), Math.random(), "userRandom" in tools, "unclaimed" in hongbao],
    wakeAt: params.at,
    notices: 2,
  };
}`;
    const { now, hongbao } = submission();
    const { title, total, count, minEach, openedAt, endsAt } = hongbao;
    const outcome = await setupInJudge(
      env,
      { code, fingerprint: sha256Text(code) },
      {
        params: { at: now + 600_000 },
        hongbao: {
          title,
          total,
          count,
          minEach,
          openedAt,
          endsAt,
          unit: "星",
          step: "0.5",
          points: null,
        },
        now,
        seed: setupSeed("hb-test", secret),
      },
    );
    const stream = createRandom(setupSeed("hb-test", secret)).api;
    expect(readSetup("answer" in outcome ? outcome.answer : null)).toEqual({
      state: {
        keep: false,
        value: [
          openedAt,
          endsAt,
          "1.5",
          2500,
          8,
          stream.next(),
          stream.next(),
          false,
          false,
        ],
      },
      view: { keep: true },
      wakeAt: now + 600_000,
      notices: 2,
      reveal: null,
      unknown: [],
    });
  });

  // An isolate loaded before a release may still be handed out after it.
  it("loads the current protocol's code by this release's runtime too", async () => {
    const loaded: { id: string; modules: unknown }[] = [];
    const noting = {
      LOADER: {
        get: (
          id: string,
          code: () => Promise<{ modules: Record<string, unknown> }>,
        ) => {
          code().then(({ modules }) => loaded.push({ id, modules }));
          return {
            getEntrypoint: () => ({ fetch: async () => Response.json({}) }),
          };
        },
      },
    } as unknown as typeof env;
    const run = { code: "", fingerprint: "noted" };
    await wakeInJudge(noting, run, { input: input(), settled: 0, seed });
    await runJudge(noting, { ...run, submission: submission(), seeds });
    await runJudge(noting, {
      ...run,
      submission: submission(),
      seeds,
      protocol: 4,
    });
    const [woken, judged, frozen] = loaded;
    expect(woken?.id).toMatch(/^judge:v5:noted@[0-9a-f]{8}$/);
    expect(judged?.id).toBe(woken?.id);
    // Frozen runtimes never change: their isolates are the 用量's own ID.
    expect(frozen?.id).toBe(sandboxId("noted", 0, 4));
    expect(frozen?.modules).toHaveProperty(
      ["main.mjs", "js"],
      frozenV4["main.mjs"],
    );
  });
});
