// 旧写法的标准答案 (docs/judge-hooks-design.md §1): what the 判定器 written
// with judge(), wake() and setup() were answered before the hooks came. The
// old style keeps its own runtime (kit/runtime/frozen/v5.json) and its own
// readers, and this holds everything it can be told — how an answer is
// read, how money moves, which seeds are drawn, and every example run
// through the local sandbox — to what it said then, word for word.
// `node scripts/judge-golden.ts` writes the answers (Miniflare is asked over
// Node's fetch, not Bun's). They were written once, from 3c934467: a change
// here is a change to 红包 already sent.
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { openSandbox } from "../kit/cli/index.mjs";
import * as kit from "../kit/runtime/index.mjs";

const root = join(import.meta.dirname, "..");
export const GOLDEN_FILE = join(
  import.meta.dirname,
  "test/fixtures/judge-v5-golden.json",
);

// The runtime is plain JavaScript: its answers are only kept, never read.
// biome-ignore lint/suspicious/noExplicitAny: wrong shapes are the point.
type Loose = any;
const runtime = kit as Loose;

/** `call`'s answer, or what it threw. */
function said(call: () => unknown) {
  try {
    return call() ?? null;
  } catch (error) {
    return { threw: String(error) };
  }
}

function deep(levels: number) {
  let value: unknown = 1;
  for (let level = 0; level < levels; level += 1) value = [value];
  return value;
}

const long = (length: number) => "字".repeat(length);
const OWN = [
  {},
  { state: { a: 1 } },
  { state: null },
  { state: "x".repeat(4096) },
  { state: deep(101) },
  { view: null },
  { view: { summary: "  一行\n两行  ", data: [1] } },
  { view: { summary: long(201) } },
  { view: { title: "x" } },
  { view: "x" },
  { view: { data: "x".repeat(4096) } },
  { param: "abc_-9" },
  { link: "abc" },
  { param: "a", link: "a" },
  { param: "a", link: "b" },
  { param: null },
  { param: "有字" },
  { param: "x".repeat(65) },
];
const SHARED = [
  { message: "  好\u0000的\t呀 " },
  { message: "" },
  { message: long(100) },
  { message: long(101) },
  { message: 1 },
  { state: { deep: true } },
  { state: "x".repeat(65536) },
  { state: deep(100) },
  { state: deep(101) },
  { view: null },
  { view: { summary: "说明", data: { n: 1 } } },
  { view: { data: "x".repeat(16384) } },
  { view: [] },
  { end: true },
  { end: false },
  { end: "yes" },
];
const VERDICTS: unknown[] = [
  null,
  undefined,
  [],
  "x",
  {},
  { ok: true, amount: 100 },
  { ok: true },
  { ok: true, amount: 1.5 },
  { ok: "yes", amount: 1 },
  { ok: false, message: "不对" },
  { ok: false, add: 1 },
  { ok: true, amount: 1, settle: true },
  { amount: 5 },
  { add: 5 },
  { add: -5, settle: true },
  { add: "5" },
  { add: 2 ** 60 },
  { settle: 1 },
  { add: 1, settle: false, extra: 1, others2: 2 },
  { announce: "  来了 " },
  { announce: long(101) },
  { announce: 1 },
  { player: null },
  { player: [] },
  { player: { message: "x" } },
  ...SHARED,
  ...OWN.map((player) => ({ player })),
  { others: {} },
  { others: [null] },
  { others: [{}] },
  { others: [{ id: 0 }] },
  { others: [{ id: 2, add: 1 }, { id: 2 }] },
  { others: [{ id: 2, name: "x" }] },
  { others: [{ id: 2, add: 1.5 }] },
  { others: [{ id: 2, settle: "x" }] },
  { others: [{ id: 2, message: long(101) }] },
  { others: [{ id: 2, message: " 你好 ", settle: true, add: -3 }] },
  { others: Array.from({ length: 10 }, (_, at) => ({ id: at + 1, add: at })) },
  { others: Array.from({ length: 11 }, (_, at) => ({ id: at + 1 })) },
  ...OWN.map((own) => ({ others: [{ id: 2, ...own }] })),
];
const WAKING = [
  { wakeAt: 1000 },
  { wakeAt: null },
  { wakeAt: "x" },
  { wakeAt: 1.5 },
  { notices: 0 },
  { notices: 20 },
  { notices: 21 },
  { notices: null },
  { notices: -1 },
  { reveal: { rounds: 1 } },
  { reveal: { rounds: -1 } },
  { reveal: [] },
  { reveal: null },
  { extra: 1 },
];
const SETUPS: unknown[] = [undefined, null, [], "x", {}, ...SHARED, ...WAKING];
const WAKES: unknown[] = [
  ...SETUPS,
  { others: {} },
  { others: [1] },
  { others: [{ id: 1, add: 5, message: "到账", notify: true, last: true }] },
  { others: [{ id: 1, notify: true }] },
  { others: [{ id: 1, notify: 1 }] },
  { others: [{ id: 1, last: "x" }] },
  { others: [{ id: 1, settle: true }] },
  { others: [{ id: 1, state: 1 }] },
  { others: [{ id: "1" }] },
  { others: [{ id: 1 }, { id: 1 }] },
  { others: [{ id: 1, message: long(200) }] },
  { others: [{ id: 1, message: long(201) }] },
  { others: Array.from({ length: 500 }, (_, at) => ({ id: at + 1 })) },
  { others: Array.from({ length: 501 }, (_, at) => ({ id: at + 1 })) },
];

/** Long texts and lists said by their length and digest: the file stays small. */
function short(value: unknown): unknown {
  const text = JSON.stringify(value);
  return text !== undefined && text.length > 2000
    ? { length: text.length, sha256: runtime.sha256Text(text) }
    : value;
}

function readers() {
  const share = { min: 1, max: 5000, last: false };
  return {
    verdicts: VERDICTS.map((raw) =>
      short(said(() => runtime.readVerdict(raw, share, 5))),
    ),
    setups: SETUPS.map((raw) => short(said(() => runtime.readSetup(raw, 5)))),
    wakes: WAKES.map((raw) => short(said(() => runtime.readWake(raw)))),
    limits: runtime.LIMITS,
    network: runtime.NETWORK_LIMITS,
  };
}

function money() {
  const moves: unknown[] = [];
  const adds = [
    [{ id: 1, pending: 0, add: 60 }],
    [
      { id: 1, pending: 0, add: 60 },
      { id: 2, pending: 10, add: 60 },
    ],
    [
      { id: 1, pending: 5, add: -10 },
      { id: 2, pending: 0, add: 200 },
      { id: 3, pending: 90, add: -50 },
      { id: 4, pending: 0, add: 45 },
    ],
    [
      { id: 1, pending: 70, add: 0 },
      { id: 2, pending: 40, add: 5 },
    ],
  ];
  for (const unclaimed of [0, 1, 50, 100, 1000])
    for (const list of adds)
      for (const maxEach of [undefined, 40])
        moves.push(runtime.moveMoney(unclaimed, list, maxEach));
  const hongbao = {
    total: 10000,
    count: 100,
    unclaimed: 6543,
    remaining: 6543,
    step: "0.01",
  };
  const shares: unknown[] = [];
  for (const settled of [0, 3, 99, 200])
    for (const n of [undefined, 1, 7, 100, 0, 1.5]) {
      shares.push(said(() => runtime.evenOf(hongbao, settled, n)));
      for (const kind of ["double", "bounded", "x"])
        shares.push(
          said(() =>
            runtime.luckyOf(
              kind,
              hongbao,
              settled,
              n,
              runtime.createRandom("a".repeat(64)).fill,
            ),
          ),
        );
    }
  const others = [{ id: 1 }, { id: 2 }, { id: 3 }, { id: 4 }];
  const standing = (id: number) =>
    ({ 1: null, 2: "unknown", 3: "settled", 4: "out" })[id] ?? null;
  return {
    moves,
    shares,
    named: others.flatMap((other) => [
      runtime.othersProblem([other], 9, standing),
      runtime.othersProblem([other], other.id, standing),
      runtime.wakeOthersProblem([other], [{ id: 1 }, { id: 3 }]),
    ]),
    times: [
      [null, 0, 600_000, 1],
      [0, 0, 600_000, 1],
      [90_500, 0, 600_000, 1],
      [900_000, 0, 600_000, 1],
      [90_000, 0, 100_000, 1],
      [90_000, 0, 600_000, 500],
      [90_000, 0, 600_000, 501],
    ].map(([asked, now, endsAt, n]) =>
      runtime.wakeTime(asked, { now, endsAt, n }),
    ),
    seeds: [
      runtime.seedCommitment("hb", "b".repeat(64)),
      runtime.submissionSeed("hb", "b".repeat(64), 7, 2),
      runtime.userSeed("hb", "b".repeat(64), 7),
      runtime.setupSeed("hb", "b".repeat(64)),
      runtime.wakeSeed("hb", "b".repeat(64), 3),
    ],
  };
}

function requests() {
  const list = ["https://a.example.com/v1/", { param: "server" }];
  const read = runtime.readNetwork(list);
  const resolved = runtime.resolveNetwork(list, {
    server: "https://b.example.com/x/",
  });
  return {
    read,
    resolved,
    lists: [
      null,
      [],
      "x",
      ["http://a.example.com/"],
      ["https://a.example.com/", "https://a.example.com/"],
      [{ url: "https://a.example.com/", token: true }],
      [{ url: "https://a.example.com/", token: false }],
      [{ url: "https://a.example.com/", only: ["wake"] }],
      ["https://1.2.3.4/"],
      Array.from({ length: 4 }, (_, at) => `https://a${at}.example.com/`),
    ].map((value) => said(() => runtime.readNetwork(value))),
    problems: [
      ["GET", "https://a.example.com/v1/x", [], 0],
      ["GET", "https://a.example.com/v2/x", [], 0],
      ["PUT", "https://a.example.com/v1/x", [], 0],
      ["POST", "https://b.example.com/x/y", ["content-type"], 16384],
      ["POST", "https://b.example.com/x/y", ["content-type"], 16385],
      ["POST", "https://b.example.com/x/y", ["x-hb-token"], 1],
      ["GET", "https://a.example.com/v1/../x", [], 0],
    ].map(([method, address, headers, bodyBytes]) =>
      said(() =>
        runtime.requestProblem(
          { method, address, headers, bodyBytes },
          resolved,
        ),
      ),
    ),
  };
}

/** A judge that does what its state tells it, for what only the sandbox says. */
const PROBE = `
export const network = ["https://a.example.com/"];
export const meta = { name: "探针" };
export const params = [{ key: "n", label: "数字", type: "integer", default: 3 }];
function deep(levels) {
  let value = 1;
  for (let level = 0; level < levels; level += 1) value = [value];
  return value;
}
async function act(input, tools, state) {
  const told = state ?? {};
  switch (told.do) {
    case "return": return told.value;
    case "throw": throw new RangeError("不行");
    case "throwText": throw "只是一句话";
    case "deep": return { state: deep(told.levels) };
    case "deepView": return { view: { data: deep(told.levels) } };
    case "deepPlayer": return { player: { state: deep(told.levels) } };
    case "deepOther": return { others: [{ id: 2, state: deep(told.levels) }] };
    case "cycle": { const value = {}; value.self = value; return { state: value }; }
    case "bigint": return { state: 1n };
    case "function": return { state: () => 1 };
    case "big": return { state: "x".repeat(told.bytes) };
    case "log": console.log("一", { b: 2 }); console.warn("二"); return {};
    case "date": return { state: [Date.now(), new Date().toISOString(), new Date(0).getTime(), typeof caches] };
    case "random": return { state: [Math.random(), tools.random.int(1, 1000), tools.random.pick(["a", "b", "c"]), tools.random.shuffle([1, 2, 3, 4, 5])] };
    case "user": return { state: [tools.userRandom?.int(1, 1000) ?? null, Math.random()] };
    case "tools": return { state: [
      tools.money.even(), tools.money.even(7), tools.money.lucky(), tools.money.lucky("bounded", 9),
      tools.money.format(1234), tools.code.personal("k", ["a", 1]), tools.code.totp("JBSWY3DPEHPK3PXP"),
      tools.code.window(60), tools.code.same("ab c", "ABC"), tools.text.normalize(" Ａb "),
      tools.time.parts("Asia/Shanghai"), Object.keys(tools).sort(),
    ] };
    case "fetch": {
      const got = [];
      for (const url of told.urls) {
        try {
          const answer = await fetch(url);
          got.push([answer.status, await answer.text()]);
        } catch (error) { got.push(String(error)); }
      }
      return { state: got };
    }
    case "hang": return new Promise(() => {});
    case "input": return { state: input };
    default: return {};
  }
}
export const judge = (submission, tools) => act(submission, tools, submission.state);
export const wake = (input, tools) => act(input, tools, input.state);
export const setup = (params, hongbao, tools) => act({ params, hongbao }, tools, JSON.parse(hongbao.title));
export const check = (params) => params.n === 3 ? [] : params.n === 4 ? [{ key: "n", message: "不能是 4" }] : params.n;
export const explain = (params) => ({ hints: { n: \`现在是 \${params.n}\` }, summary: ["一共 " + params.n] });
`;
const TOLD = [
  {},
  { do: "return", value: null },
  { do: "return", value: 7 },
  { do: "return", value: { add: 5, others: [{ id: 2, add: 3 }] } },
  { do: "return", value: { wakeAt: 5, others: [{ id: 2, add: 3 }] } },
  { do: "throw" },
  { do: "throwText" },
  { do: "deep", levels: 100 },
  { do: "deep", levels: 101 },
  { do: "deepView", levels: 101 },
  { do: "deepPlayer", levels: 101 },
  { do: "deepOther", levels: 101 },
  { do: "deep", levels: 20000 },
  { do: "cycle" },
  { do: "bigint" },
  { do: "function" },
  { do: "big", bytes: 1024 * 1024 + 1 },
  { do: "log" },
  { do: "date" },
  { do: "random" },
  { do: "user" },
  { do: "tools" },
  { do: "input" },
  {
    do: "fetch",
    urls: [
      "https://a.example.com/1",
      "https://a.example.com/2",
      "https://b.example.com/",
    ],
  },
  { do: "hang" },
];

function hongbaoOf(title: string) {
  return {
    title,
    total: 10000,
    raised: 0,
    unclaimed: 9000,
    remaining: 9500,
    count: 100,
    minEach: 1,
    remainingCount: 99,
    openedAt: 1_792_800_000_000,
    endsAt: 1_792_900_000_000,
    unit: "LDC",
    step: "0.01",
    points: null,
  };
}

async function probe() {
  const sandbox: Loose = await openSandbox(PROBE);
  try {
    const { ms: _ms, ...declared } = sandbox.declarations;
    const answers = [
      { url: "https://a.example.com/1", json: { a: 1 } },
      { url: "https://a.example.com/2", error: "timeout" },
    ];
    const params = { n: 3 };
    const judged: unknown[] = [];
    const waked: unknown[] = [];
    const opened: unknown[] = [];
    for (const state of TOLD) {
      const hongbao = hongbaoOf("探针");
      const now = 1_792_850_000_123;
      judged.push(
        short(
          await sandbox.run(
            {
              input: "说一句",
              param: null,
              link: null,
              now,
              user: {
                id: 1,
                username: "a",
                name: "甲",
                avatar: null,
                level: 2,
                attempts: 1,
              },
              hongbao,
              share: { min: 1, max: 9000, last: false },
              claims: [
                {
                  user: { id: 3, username: "c" },
                  amount: 500,
                  input: "领",
                  at: now - 5,
                },
              ],
              state,
              params,
              player: { pending: 500, state: null, view: null },
            },
            { submission: "c".repeat(64), user: "d".repeat(64) },
            state.do === "fetch" ? answers : [],
          ),
        ),
      );
      waked.push(
        short(
          await sandbox.wake(
            {
              state,
              params,
              now,
              hongbao,
              players: [{ id: 1, username: "a", pending: 500, state: null }],
            },
            { seed: "e".repeat(64), settled: 1 },
            state.do === "fetch" ? answers : [],
          ),
        ),
      );
      if (["hang", "input"].includes(String(state.do))) continue;
      opened.push(
        short(
          await sandbox.setup(params, hongbaoOf(JSON.stringify(state)), {
            now,
            seed: "f".repeat(64),
          }),
        ),
      );
    }
    const checked: unknown[] = [];
    for (const n of [3, 4, 5])
      checked.push(
        await sandbox.check({ n }, hongbaoOf("x")),
        await sandbox.explain({ n }, hongbaoOf("x")),
      );
    return {
      declared,
      network: sandbox.network,
      judged,
      waked,
      opened,
      checked,
    };
  } finally {
    await sandbox.close();
  }
}

/** Code the sandbox turns down, or declares more of. */
async function loads() {
  const found: Record<string, unknown> = {};
  for (const [name, code] of Object.entries({
    none: "export const x = 1;",
    notFunction: "export const judge = 1;",
    throws: 'throw new Error("顶层");',
    syntax: "export function judge( {",
    date: "const at = Date.now(); export const judge = () => ({ state: at });",
    unreadable:
      "export const judge = () => ({}); export const meta = { name: 1n }; export const wake = 1;",
  })) {
    const sandbox: Loose = await openSandbox(code);
    try {
      found[name] = {
        declared: sandbox.declarations,
        answer: await sandbox.run(
          {
            now: 1,
            input: "x",
            hongbao: hongbaoOf("x"),
            claims: [],
            state: null,
          },
          { submission: "c".repeat(64), user: "d".repeat(64) },
        ),
        wake: await sandbox.wake(
          { now: 1, state: null, hongbao: hongbaoOf("x"), players: [] },
          { seed: "e".repeat(64), settled: 0 },
        ),
      };
    } finally {
      await sandbox.close();
    }
  }
  return found;
}

/** Every 判定器 the kit comes with, its tests run and every step's answer. */
const JUDGES = [
  "judge",
  ...[
    "by-level",
    "daily-question",
    "first-correct",
    "guess-number",
    "minority",
    "number-bomb",
    "quiz",
    "scratch-card",
    "timed-guess",
    "timed-password",
  ].map((name) => `examples/${name}/judge`),
];

/** Without what the clock says. */
function timeless(value: unknown): unknown {
  return JSON.parse(
    JSON.stringify(value, (key, item) => (key === "ms" ? undefined : item)),
  );
}

async function examples(
  files: Record<string, { code: string; tests: string }>,
) {
  const found: Record<string, unknown> = {};
  for (const [name, { code, tests }] of Object.entries(files)) {
    const read = runtime.readTests(tests);
    const sandbox: Loose = await openSandbox(code);
    try {
      const { declarations } = sandbox;
      const options = {
        params: declarations.params,
        points: declarations.meta?.points === true,
        raise: declarations.meta?.raise === true,
        ...(declarations.check ? { check: sandbox.check } : {}),
        ...(declarations.setup ? { setup: sandbox.setup } : {}),
        ...(declarations.wake ? { wake: sandbox.wake } : {}),
        namesWakeAt: runtime.namesWakeAt(code),
        twice: true,
      };
      const ran = [];
      for (const test of read.tests)
        ran.push(
          short(timeless(await runtime.runTest(test, sandbox.run, options))),
        );
      found[name] = { declared: short(declarations), ran };
    } finally {
      await sandbox.close();
    }
  }
  return found;
}

const examplesDir = join(root, "scripts/test/fixtures/judge-v5");
/** The kit's 判定器 as 3c934467 had them: the kit's own may move on. */
function kept() {
  return Object.fromEntries(
    JUDGES.map((name) => {
      const label = name === "judge" ? "template" : name.split("/")[1];
      const read = JSON.parse(
        readFileSync(join(examplesDir, `${label}.json`), "utf8"),
      ) as { code: string; tests: string };
      return [label, read];
    }),
  );
}

/** Everything held, in the order run. */
export async function goldenAnswers() {
  return JSON.parse(
    JSON.stringify({
      readers: readers(),
      money: money(),
      requests: requests(),
      probe: await probe(),
      loads: await loads(),
      examples: await examples(kept() as Loose),
    }),
  );
}

if (process.argv[1] === import.meta.filename) {
  writeFileSync(
    GOLDEN_FILE,
    `${JSON.stringify(await goldenAnswers(), null, 1)}\n`,
  );
  console.log(`wrote ${GOLDEN_FILE}`);
}
