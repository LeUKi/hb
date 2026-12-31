import { cpSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import {
  type CommandOptions,
  checkCommand,
  openSandbox,
  testCommand,
} from "../../kit/cli/index.mjs";
import type { HookName } from "../../kit/judge";
import {
  HOOK_LIMITS,
  type HookReading,
  type HookSandbox,
  hookPeopleProblem,
  hookReminders,
  hookTestProblems,
  keptReminders,
  mixedStyles,
  moveHookMoney,
  namesHooks,
  nextTimer,
  readBackend,
  readHookAnswer,
  readHookDeclarations,
  readHookNetwork,
  readHookTests,
  resolveBackend,
  resolveHookNetwork,
  runHook,
  runHookTest,
  startHookScenario,
  styleOf,
  TEST_SEED,
  timersAfter,
  timerTime,
} from "../../kit/runtime/index.mjs";

// A judge.js written with hooks (docs/judge-hooks-design.md): how an answer
// is read, what it declares, a 红包 carried forward run after run, its
// tests.json, and the kit's commands on it.

const fixtures = join(import.meta.dirname, "fixtures/judge-hooks");
const MINUTE = 60_000;
const NOON = Date.parse("2026-10-24T12:00:00+08:00");
const END = NOON + 24 * 60 * MINUTE;
const made: string[] = [];
afterAll(() => {
  for (const dir of made) rmSync(dir, { recursive: true, force: true });
});

/** A 开发包's directory: the fixture `from`, with these files over it. */
function kit(from: string | null, files: Record<string, unknown> = {}) {
  const dir = mkdtempSync(join(tmpdir(), "hb-hooks-"));
  made.push(dir);
  if (from) cpSync(join(fixtures, from), dir, { recursive: true });
  for (const [name, content] of Object.entries(files))
    writeFileSync(
      join(dir, name),
      typeof content === "string" ? content : JSON.stringify(content),
    );
  return dir;
}

async function run(
  command: (options: CommandOptions) => Promise<{ exitCode: number }>,
  dir: string,
) {
  const lines: string[] = [];
  const { exitCode } = await command({
    dir,
    print: (line) => lines.push(line),
  });
  return { exitCode, text: lines.join("\n") };
}

/** An answer that reads well, or the reason it does not. */
function read(
  answer: unknown,
  hook: HookName = "onUserSubmit",
  options: { selfId?: number; canRetry?: boolean } = { selfId: 1 },
) {
  const reading = readHookAnswer(answer, hook, options);
  return "error" in reading ? reading.error.detail : reading;
}
const reads = (...asked: Parameters<typeof read>) =>
  read(...asked) as HookReading;

describe("a hook's answer", () => {
  it("has everyone in players, a submission's own person among them", () => {
    const reading = reads({
      players: [
        { id: 2, add: -5, message: "扣了 5" },
        { id: 1, add: 5, settle: true, announce: "抢到了", param: "a-1" },
      ],
      state: { round: 2 },
      view: { summary: " 第 2  回合 " },
      timer: NOON,
      notices: 3,
      reveal: { rounds: 1 },
    });
    expect(reading.self).toMatchObject({
      id: 1,
      add: 5,
      settle: true,
      announce: "抢到了",
      param: { keep: false, value: "a-1" },
      state: { keep: true },
      timers: [],
      reminders: null,
    });
    expect(reading.others).toMatchObject([
      { id: 2, add: -5, message: "扣了 5", settle: false },
    ]);
    expect(reading).toMatchObject({
      refuse: null,
      retryAfter: null,
      state: { keep: false, value: { round: 2 } },
      view: { keep: false, value: { summary: "第 2 回合" } },
      timer: { keep: false, value: NOON },
      notices: 3,
      reveal: { rounds: 1 },
      end: false,
    });
    // Saying nothing of oneself is changing nothing.
    expect(reads({}).self).toMatchObject({ id: 1, add: 0, settle: false });
    expect(reads({}, "onHongbaoTimer").self).toBeNull();
  });

  it("says what is wrong, and where the old style's fields went", () => {
    expect(read(undefined)).toBe(
      "onUserSubmit 的返回：没有返回东西，没有要改的也要返回 {}",
    );
    expect(read({ add: 5 })).toContain("add 写进 players 里这个人那一项");
    expect(read({ wakeAt: NOON })).toContain("wakeAt 改名叫 timer");
    expect(read({ players: [{ id: 1, amout: 5 }] })).toContain(
      "players 第 1 项没有 amout 这一项",
    );
    expect(read({ players: [{ id: 1 }, { id: 1 }] })).toContain(
      "players 里 1 写了两次",
    );
    expect(read({ players: [{ id: 1, notify: true }] })).toContain(
      "就要写 message",
    );
    expect(read({ players: [{ id: 2, announce: "看我" }] })).toContain(
      "提交时只有本人那一项能写动态",
    );
    expect(read({ players: [{ id: 1, timers: { "a b": NOON } }] })).toContain(
      "timers 的名字 a b",
    );
    expect(read({ timer: "12:00" })).toContain("timer 要是整数（毫秒）");
    expect(read({ players: [], end: 1 })).toContain("end 要是 true 或 false");
  });

  it("is held to its hook's own limits", () => {
    const many = (count: number) => ({
      players: Array.from({ length: count }, (_, index) => ({ id: index + 1 })),
    });
    expect(reads(many(11)).others).toHaveLength(10);
    expect(read(many(12))).toContain("players 最多 11 个人");
    // Eleven others, none of them the one who submitted.
    expect(read(many(11), "onUserSubmit", { selfId: 99 })).toContain(
      "除了本人，最多写 10 个人",
    );
    expect(reads(many(500), "onHongbaoTimer").others).toHaveLength(500);
    expect(read(many(501), "onHongbaoTimer")).toContain("最多 500 个人");
    expect(reads(many(5000), "onHongbaoEnd").others).toHaveLength(5000);
    expect(read(many(5001), "onHongbaoEnd")).toContain("最多 5000 个人");
    const said = (length: number) => ({
      players: [{ id: 1, message: "字".repeat(length) }],
    });
    expect(read(said(101))).toContain("message 超过 100 个字");
    expect(reads(said(200), "onUserTimer").others[0]?.message).toHaveLength(
      200,
    );
    expect(read(many(1), "onHongbaoOpen")).toContain("还不能写 players");
    const loud = {
      players: Array.from({ length: 11 }, (_, index) => ({
        id: index + 1,
        announce: "动态",
      })),
    };
    expect(read(loud, "onBackendEvent")).toContain("最多写 10 条动态");
  });

  it("may refuse someone who joins, and ask to end again later", () => {
    expect(reads({ refuse: " 人满了 " }, "onUserJoin").refuse).toBe("人满了");
    expect(read({ refuse: "人满了" })).toContain("只有 onUserJoin 能写 refuse");
    expect(read({ refuse: "人满了", state: {} }, "onUserJoin")).toContain(
      "refuse 要单独返回，不能和 state 一起写",
    );
    const again = (retryAfter: number, canRetry = true) =>
      read({ retryAfter }, "onHongbaoEnd", { canRetry });
    expect(again(30)).toMatchObject({ retryAfter: 30, others: [] });
    expect(again(4)).toContain("5–60 的整数（秒）");
    expect(again(30, false)).toContain("已经不能再等了");
    // What only a running 红包 has is nothing at the end, but not wrong unset.
    expect(
      reads(
        { players: [{ id: 1, settle: true, timers: { a: null } }], end: true },
        "onHongbaoEnd",
      ),
    ).toMatchObject({ end: false, others: [{ settle: false, timers: [] }] });
    expect(read({ timer: NOON }, "onHongbaoEnd")).toContain("不会再有定时");
  });

  it("names only people who are in it and not settled", () => {
    const standing = (id: number) =>
      id === 1 ? null : id === 2 ? "settled" : "unknown";
    expect(hookPeopleProblem("onUserTimer", [{ id: 1 }], standing)).toBeNull();
    expect(hookPeopleProblem("onUserTimer", [{ id: 2 }], standing)).toContain(
      "已经结算了",
    );
    expect(hookPeopleProblem("onUserTimer", [{ id: 3 }], standing)).toContain(
      "没有参加这个红包",
    );
  });
});

describe("what a run moves", () => {
  it("takes off first, so what is given can come from it", () => {
    const moves = [
      { id: 1, pending: 0, add: 80 },
      { id: 2, pending: 100, add: -60 },
      { id: 3, pending: 10, add: -50 },
    ];
    // 20 unclaimed, 60 and 10 back first: 90, of which 80 are given.
    expect(moveHookMoney(20, moves)).toEqual({
      moves: [
        { id: 1, before: 0, after: 80 },
        { id: 2, before: 100, after: 40 },
        { id: 3, before: 10, after: 0 },
      ],
      unclaimed: 10,
    });
    expect(moveHookMoney(5, [{ id: 1, pending: 0, add: 80 }])).toEqual({
      moves: [{ id: 1, before: 0, after: 5, short: 75 }],
      unclaimed: 0,
    });
    // 每人上限, and what was over it before stays.
    expect(
      moveHookMoney(500, [{ id: 1, pending: 10, add: 80 }], 50).moves,
    ).toEqual([{ id: 1, before: 10, after: 50, short: 40 }]);
  });

  it("comes due on the whole minute, before the end", () => {
    const when = { now: NOON + 1, endsAt: END };
    expect(timerTime(NOON + 90_000, when)).toBe(NOON + 2 * MINUTE);
    expect(timerTime(NOON - MINUTE, when)).toBe(NOON + 2 * MINUTE);
    expect(timerTime(NOON - MINUTE, { now: NOON, endsAt: END })).toBe(
      NOON + MINUTE,
    );
    expect(timerTime(END - 1, when)).toBeNull();
    expect(timerTime(null, when)).toBeNull();
  });

  it("keeps five timers a person, a key's new one in place of its old", () => {
    const when = { now: NOON, endsAt: END };
    const waiting = [
      { key: "a", at: NOON + 9 * MINUTE },
      { key: "b", at: NOON + 5 * MINUTE },
    ];
    expect(
      timersAfter(
        waiting,
        [
          { key: "a", at: NOON + 2 * MINUTE },
          { key: "b", at: null },
          { key: "c", at: END + MINUTE },
        ],
        when,
      ),
    ).toEqual({ timers: [{ key: "a", at: NOON + 2 * MINUTE }] });
    const more = ["c", "d", "e", "f"].map((key) => ({
      key,
      at: NOON + 5 * MINUTE,
    }));
    expect(timersAfter(waiting, more, when)).toEqual({
      error: "的定时超过 5 个：a、b、c、d、e、f",
    });
  });

  it("keeps the nearest reminders, none whose time is past", () => {
    const reminder = (minutes: number) => ({
      key: `r${minutes}`,
      at: NOON + minutes * MINUTE - 1,
      title: "开打",
      message: "还有 10 分钟开打",
    });
    const list = Array.from({ length: 24 }, (_, index) => reminder(index - 1));
    const kept = keptReminders(list, { now: NOON, endsAt: END });
    expect(kept.reminders).toHaveLength(HOOK_LIMITS.reminders);
    expect(kept.reminders[0]).toMatchObject({ key: "r1", at: NOON + MINUTE });
    expect(kept.cut).toBe(2);
  });
});

describe("what judge.js declares", () => {
  const described = (answer: Record<string, unknown>) => ({
    network: null,
    backend: null,
    meta: null,
    params: null,
    hongbao: null,
    form: null,
    check: null,
    explain: null,
    hooks: {},
    old: [],
    unreadable: [],
    ...answer,
  });
  const on = (...names: HookName[]) =>
    Object.fromEntries(names.map((name) => [name, true]));

  it("is one style or the other", () => {
    expect(
      namesHooks("// onUserJoin 以后再写\nexport function judge() {}"),
    ).toBe(true);
    expect(namesHooks("const onUserJoined = 1")).toBe(false);
    expect(styleOf(described({ old: ["judge"] }))).toBe("judge");
    expect(styleOf(described({ hooks: on("onUserSubmit") }))).toBe("hooks");
    expect(styleOf(described({}))).toBe("none");
    const both = described({ hooks: on("onUserSubmit"), old: ["wake"] });
    expect(styleOf(both)).toBe("mixed");
    expect(mixedStyles(both)).toBe(
      "wake 是旧写法，onUserSubmit 是新写法，一份代码只能用一种",
    );
  });

  it("needs a way in, a backend for its pushes and a page to be in", () => {
    const problems = (answer: Record<string, unknown>) =>
      readHookDeclarations(described(answer)).problems.join("\n");
    expect(problems({ hooks: on("onHongbaoTimer") })).toContain(
      "onUserJoin 和 onUserSubmit 至少写一个",
    );
    expect(problems({ hooks: on("onUserJoin", "onBackendEvent") })).toContain(
      "就要写 backend",
    );
    const backend = "https://game.example.com";
    expect(problems({ hooks: on("onUserJoin"), backend })).toContain(
      "就要写 onBackendUserEvent 或 onBackendEvent",
    );
    expect(
      problems({
        hooks: on("onUserJoin", "onBackendEvent"),
        backend,
        meta: { name: "保密", sealed: true },
      }),
    ).toContain("就不能有 backend");
    expect(
      problems({
        hooks: on("onUserJoin"),
        meta: { name: "没网页", pageOnly: true },
      }),
    ).toContain("就要写 meta.page");
    expect(
      problems({
        hooks: on("onUserJoin", "onBackendEvent"),
        backend: { param: "server" },
      }),
    ).toMatch(/^backend：/m);
    const good = readHookDeclarations(
      described({
        hooks: on("onHongbaoRaise", "onUserJoin", "onBackendEvent"),
        backend,
        network: [{ url: `${backend}/`, token: true, only: ["onUserJoin"] }],
        meta: { name: "好的", page: `${backend}/`, pageOnly: true },
      }),
    );
    expect(good.problems).toEqual([]);
    expect(good).toMatchObject({
      hooks: {
        names: ["onUserJoin", "onHongbaoRaise", "onBackendEvent"],
        backend,
        only: [["onUserJoin"]],
      },
      network: [{ url: `${backend}/`, token: true }],
      // Written for a 加注, it takes them.
      meta: { name: "好的", pageOnly: true, raise: true },
      wake: false,
      setup: false,
    });
  });

  it("lets each address be asked by some hooks alone", () => {
    const names: HookName[] = ["onUserSubmit", "onHongbaoEnd"];
    const read = readHookNetwork(
      [
        "https://a.example.com/",
        { param: "server", only: ["onHongbaoEnd", "onHongbaoEnd"] },
      ],
      names,
    );
    expect(read).toEqual({
      list: ["https://a.example.com/", { param: "server" }],
      only: [null, ["onHongbaoEnd"]],
    });
    if (!("list" in read)) throw new Error("unread");
    const values = { server: "https://b.example.com/" };
    expect(resolveHookNetwork(read.list, read.only, names, values)).toEqual({
      onUserSubmit: ["https://a.example.com/"],
      onHongbaoEnd: ["https://a.example.com/", "https://b.example.com/"],
    });
    expect(
      readHookNetwork(
        [{ url: "https://a.example.com/", only: ["onUserJoin"] }],
        names,
      ),
    ).toEqual({
      problems: [
        "network 第 1 个：only 里的 onUserJoin 不是这份代码导出的事件处理函数",
      ],
    });
  });

  it("never goes online as the 红包 opens", () => {
    const names: HookName[] = ["onUserSubmit", "onHongbaoOpen"];
    expect(
      readHookNetwork(
        [{ url: "https://a.example.com/", only: ["onHongbaoOpen"] }],
        names,
      ),
    ).toEqual({
      problems: [
        "network 第 1 个：only 不能写 onHongbaoOpen：红包开放时不能联网",
      ],
    });
    expect(
      resolveHookNetwork(["https://a.example.com/"], [null], names, {}),
    ).toEqual({ onUserSubmit: ["https://a.example.com/"] });
  });

  it("names its backend by the site alone", () => {
    expect(readBackend("https://game.example.com/")).toEqual({
      backend: "https://game.example.com",
    });
    expect(readBackend("https://game.example.com/api/")).toEqual({
      problem: "backend（https://game.example.com/api/）只写到域名，不带路径",
    });
    expect(readBackend("http://game.example.com")).toHaveProperty("problem");
    expect(resolveBackend({ param: "server" }, { server: null })).toBeNull();
    expect(
      resolveBackend(
        { param: "server" },
        { server: "https://a.workers.dev/x/" },
      ),
    ).toBe("https://a.workers.dev");
  });
});

/** A 红包 of 100.00 with these hooks, `answers` said in turn. */
function game(
  hooks: Partial<Record<HookName, (input: never) => unknown>>,
  options: Partial<Parameters<typeof startHookScenario>[0]> = {},
) {
  const scenario = startHookScenario({
    hooks: Object.keys(hooks) as HookName[],
    hongbao: { title: "试", total: 10_000, openedAt: NOON, endsAt: END },
    hongbaoId: "test",
    secret: TEST_SEED,
    ...options,
  });
  const sandbox: HookSandbox = async (hook, input) => ({
    answer: hooks[hook]?.(structuredClone(input) as never),
  });
  const player = (id: number) => ({ id, username: `u${id}` });
  return {
    scenario,
    submit: (hook: HookName, id: number, input = "", minutes = 1) =>
      runHook(
        scenario,
        hook,
        { user: player(id), input, at: NOON + minutes * MINUTE },
        sandbox,
      ),
    alone: (hook: HookName, more: Record<string, unknown> = {}) =>
      runHook(scenario, hook, more, sandbox),
  };
}

describe("a 红包 with hooks, run after run", () => {
  it("takes those who joined, and nobody the join refused", async () => {
    const { scenario, submit } = game({
      onUserJoin: ({ state }: { state: number | null }) =>
        (state ?? 0) >= 1 ? { refuse: "人满了" } : { state: 1 },
      onUserSubmit: () => ({}),
      onBackendUserEvent: () => ({}),
    });
    expect(await submit("onUserSubmit", 1, "嗨")).toEqual({
      refused: "not-joined",
    });
    expect(await submit("onUserJoin", 1)).toMatchObject({
      input: { player: { attempts: 0 }, input: "", source: "viewer" },
    });
    expect(await submit("onUserJoin", 1)).toEqual({ refused: "joined" });
    expect(await submit("onUserJoin", 2)).toMatchObject({
      reading: { refuse: "人满了" },
    });
    expect([...scenario.people.keys()]).toEqual([1]);
    // Joining was their first.
    expect(await submit("onUserSubmit", 1, "嗨", 2)).toMatchObject({
      input: { player: { attempts: 1 } },
    });
    expect(await submit("onBackendUserEvent", 2, "嗨", 3)).toEqual({
      refused: "not-joined",
    });
  });

  it("settles whom an answer says to, and ends with the pool", async () => {
    const { scenario, submit, alone } = game({
      onUserSubmit: ({ player, input }: never) => ({
        players: [
          {
            id: (player as { id: number }).id,
            add: Number(input),
            timers: { nap: NOON + 9 * MINUTE },
          },
        ],
      }),
      onUserTimer: () => ({}),
      onBackendEvent: ({ players }: { players: { id: number }[] }) => ({
        players: players.map(({ id }) => ({ id, add: 100, settle: id === 1 })),
      }),
    });
    await submit("onUserSubmit", 1, "300");
    await submit("onUserSubmit", 2, "200", 2);
    const pushed = await alone("onBackendEvent", {
      at: NOON + 3 * MINUTE,
      event: { id: "e1", type: "x", at: NOON, data: null },
    });
    expect(pushed).toMatchObject({
      ledger: {
        settled: [{ id: 1, amount: 400 }],
        ended: null,
      },
    });
    // Settled, nothing of theirs comes due any more.
    expect(nextTimer(scenario)).toMatchObject({
      hook: "onUserTimer",
      due: [{ person: { user: { id: 2 } } }],
    });
    expect(await submit("onUserSubmit", 1, "1", 4)).toEqual({
      refused: "settled",
    });
    expect(await submit("onUserSubmit", 2, "99999", 5)).toMatchObject({
      ledger: {
        moves: [{ id: 2, before: 300, after: 9600, short: 90_699 }],
        settled: [{ id: 2, amount: 9600 }],
        ended: "empty",
      },
    });
    expect(scenario).toMatchObject({ ended: true, paid: 10_000, pending: 0 });
  });

  it("runs the timers of one minute together, 500 people at a time", async () => {
    const told: number[] = [];
    const { scenario, alone } = game(
      {
        onUserSubmit: () => ({}),
        onUserTimer: ({ timers }: { timers: unknown[] }) => {
          told.push(timers.length);
          return {};
        },
        onHongbaoTimer: () => ({}),
      },
      {
        timer: NOON + 5 * MINUTE,
        players: Array.from({ length: 501 }, (_, index) => ({
          user: { id: index + 1, username: `u${index + 1}` },
          timers: [{ key: "nap", at: NOON + 5 * MINUTE }],
        })),
      },
    );
    expect(await alone("onHongbaoTimer")).toEqual({ refused: "none" });
    expect(await alone("onUserTimer", { at: NOON })).toEqual({
      refused: "early",
    });
    await alone("onUserTimer");
    await alone("onUserTimer");
    expect(told).toEqual([500, 1]);
    expect(await alone("onUserTimer")).toEqual({ refused: "none" });
    expect(await alone("onHongbaoTimer")).toMatchObject({
      at: NOON + 5 * MINUTE,
    });
    expect(scenario).toMatchObject({ timer: null, runs: 3 });
  });

  it("takes nothing of an answer that names a stranger", async () => {
    const { scenario, submit } = game({
      onUserSubmit: () => ({ state: 1, players: [{ id: 7, add: 1 }] }),
    });
    expect(await submit("onUserSubmit", 1, "嗨")).toMatchObject({
      reading: {
        error: {
          kind: "invalid",
          detail: "onUserSubmit 的返回：players 里的 7 没有参加这个红包",
        },
      },
    });
    expect(scenario.state).toBeNull();
    expect(scenario.people.size).toBe(0);
  });

  it("takes no time that nothing would run at", async () => {
    const { submit } = game({
      onUserSubmit: ({ input, now }: { input: string; now: number }) =>
        input === "红包"
          ? { timer: now }
          : input === "我"
            ? { players: [{ id: 1, timers: { hold: now } }] }
            : { timer: null, players: [{ id: 1, timers: { hold: null } }] },
    });
    const invalid = (detail: string) => ({
      reading: { error: { kind: "invalid", detail } },
    });
    expect(await submit("onUserSubmit", 1, "红包")).toMatchObject(
      invalid(
        "onUserSubmit 的返回：写了 timer，就要导出 onHongbaoTimer，不然时间到了没有可执行的",
      ),
    );
    expect(await submit("onUserSubmit", 1, "我")).toMatchObject(
      invalid(
        "onUserSubmit 的返回：players 里 1 写了 timers，就要导出 onUserTimer，不然时间到了没有可执行的",
      ),
    );
    expect(await submit("onUserSubmit", 1, "都不要")).toMatchObject({
      ledger: { ended: null },
    });
  });
});

describe("tests.json for hooks", () => {
  const names: HookName[] = ["onUserJoin", "onUserSubmit", "onHongbaoEnd"];
  const problemOf = (test: Record<string, unknown>) => {
    const read = readHookTests(
      JSON.stringify({ tests: [{ name: "甲", ...test }] }),
      names,
    );
    return "problem" in read ? read.problem : null;
  };

  it("says what is wrong, and what the old style's is now", () => {
    expect(problemOf({ input: "嗨", expect: {} })).toBeNull();
    expect(problemOf({ hook: "onUserJoin", expect: {} })).toBeNull();
    expect(problemOf({ setup: true, input: "嗨", expect: {} })).toContain(
      "现在写 open: true",
    );
    expect(
      problemOf({ user: { level: 1 }, input: "嗨", expect: {} }),
    ).toContain("现在写 who 和 level");
    expect(problemOf({ steps: [{ wake: true, expect: {} }] })).toContain(
      '现在写 { "hook": "onHongbaoTimer" }',
    );
    expect(problemOf({ hook: "onUserTimer", expect: {} })).toContain(
      "judge.js 没有导出 onUserTimer",
    );
    expect(problemOf({ input: "嗨", expect: { ok: true } })).toContain(
      "onUserSubmit 的 expect 里没有 ok 这一项",
    );
    expect(problemOf({ steps: [{ input: "嗨", expect: {} }] })).toContain(
      "要有 who（谁提交的）",
    );
    expect(
      problemOf({ hook: "onUserJoin", expect: { refuse: "满了", state: 1 } }),
    ).toContain("写了 refuse 就不写别的");
  });

  const tested = async (
    test: Record<string, unknown>,
    answer: (input: never) => unknown,
    hooks: HookName[] = names,
  ) => {
    const read = readHookTests(
      JSON.stringify({ tests: [{ name: "甲", ...test }] }),
      hooks,
    );
    if ("problem" in read) throw new Error(read.problem);
    const [only] = read.tests;
    if (!only) throw new Error("none");
    return runHookTest(
      only,
      async (_hook, input) => ({ answer: answer(input as never) }),
      { hooks },
    );
  };

  it("holds each step to what can happen on the site", async () => {
    const problem = async (steps: unknown[], more = {}) =>
      (await tested({ steps, ...more }, () => ({}))).problem;
    expect(await problem([{ who: "小明", input: "嗨", expect: {} }])).toContain(
      '前面先写一步 { "hook": "onUserJoin", "who": "小明" }',
    );
    const end = { hook: "onHongbaoEnd", expect: {} };
    expect(await problem([end, end])).toContain("红包已经结束了");
    expect(
      await problem([{ ...end, at: "2026-10-24T13:00:00+08:00" }]),
    ).toContain("早于截止时间");
    expect(
      await problem([{ ...end, reason: "sender" }], {
        players: { 小明: { pending: 1 } },
      }),
    ).toContain("红包作者不能提前结束");
    expect(await problem([{ ...end, reason: "sender" }])).toBeUndefined();
  });

  it("lists every difference in words", async () => {
    const result = await tested(
      {
        players: { 小红: { pending: 9 } },
        input: "嗨",
        expect: {
          player: { pending: 6, message: "好", notify: true },
          people: { 小红: { pending: 9 }, 小刚: { pending: 0 } },
          state: 1,
          end: true,
        },
      },
      ({ player }: { player: { id: number } }) => ({
        players: [{ id: player.id, add: 5, message: "行" }],
      }),
      ["onUserSubmit"],
    );
    expect(result.problem).toBe(
      "待结算应该是 6，实际是 5；回复（message）应该是“好”，实际是“行”；" +
        "notify 应该是 true，实际没写；“小刚”没有参加这个红包；" +
        "state 和 expect.state 不一样；应该结束红包，实际没结束",
    );
    expect(result.actual).toEqual({
      player: { add: 5, pending: 5, message: "行" },
      state: null,
    });
    expect(result.steps).toBeUndefined();
  });

  it("asks for a way out where onHongbaoEnd has only one chance", () => {
    const read = (steps: unknown[]) => {
      const file = readHookTests(
        JSON.stringify({ tests: [{ name: "甲", steps }] }),
        names,
      );
      if ("problem" in file) throw new Error(file.problem);
      return file.tests;
    };
    const join = { hook: "onUserJoin", who: "小明", expect: {} };
    const end = (fetch?: unknown) => ({
      hook: "onHongbaoEnd",
      ...(fetch
        ? { fetch: [{ url: "https://a.example.com/", ...fetch }] }
        : {}),
      expect: {},
    });
    expect(hookTestProblems(read([join]), names, false)).toEqual([
      "写了 onHongbaoEnd，要有一条正常结束的测试",
    ]);
    expect(hookTestProblems(read([end()]), names, false)).toEqual([]);
    expect(hookTestProblems(read([end()]), names, true)).toHaveLength(2);
    const both = read([end({ status: 503 }), end({ error: "timeout" }), end()]);
    expect(hookTestProblems(both, names, true)).toEqual([]);
    expect(
      hookReminders(
        {
          hooks: { names, backend: "https://a.example.com", only: [null] },
          network: ["https://a.example.com/"],
        },
        read([join]),
      ).join("\n"),
    ).toMatch(/没有测试执行过 onUserSubmit、onHongbaoEnd[\s\S]*一个一个判定/);
  });
});

describe("the kit's commands on hooks", () => {
  it("test and check run them in the sandbox", async () => {
    const dir = kit("mine");
    const tested = await run(testCommand, dir);
    expect(tested.text).toContain("测试 4 / 4 通过");
    expect(tested.exitCode).toBe(0);
    const checked = await run(checkCommand, dir);
    expect(checked.text).toContain(
      "✓ 联网：https://mine.example.com/（带 X-Hb-Token），只有 onHongbaoEnd 能用",
    );
    expect(checked.text).toContain(
      "✓ 后端：https://mine.example.com，能推送事件",
    );
    expect(checked.text).toContain("可以去网站部署了");
    expect(checked.exitCode).toBe(0);
  });

  it("stop at a judge.js written both ways, or with too few tests", async () => {
    const both = kit("mine", {
      "judge.js":
        "export function judge() { return {}; }\nexport function onUserJoin() { return {}; }",
    });
    for (const command of [testCommand, checkCommand]) {
      const { text, exitCode } = await run(command, both);
      expect(text).toContain(
        "judge 是旧写法，onUserJoin 是新写法，一份代码只能用一种",
      );
      expect(exitCode).toBe(1);
    }
    const untested = kit(null, {
      "judge.js":
        "export function onUserSubmit() { return {}; }\nexport function onHongbaoEnd() { return {}; }",
      "tests.json": { tests: [{ name: "甲", input: "嗨", expect: {} }] },
    });
    const checked = await run(checkCommand, untested);
    expect(checked.text).toContain("✓ 测试 1 / 1 通过");
    expect(checked.text).toContain(
      "✗ 写了 onHongbaoEnd，要有一条正常结束的测试",
    );
    expect(checked.exitCode).toBe(1);
  });

  it("keep a hook that may not from going online, and say why", async () => {
    const sandbox = await openSandbox(
      `export const network = [{ url: "https://a.example.com/", only: ["onHongbaoEnd"] }];
       const ask = async () => {
         try { await fetch("https://a.example.com/x"); return { state: "通了" }; }
         catch (error) { return { state: error.message }; }
       };
       export const onUserSubmit = ask;
       export const onHongbaoEnd = ask;`,
    );
    try {
      const { hook } = sandbox as unknown as { hook: HookSandbox };
      const input = {
        now: NOON,
        params: {},
        hongbao: { total: 100, step: "0.01" },
        state: null,
        claims: [],
      } as never;
      const seeds = { random: TEST_SEED, user: TEST_SEED };
      expect(await hook("onUserSubmit", input, seeds)).toMatchObject({
        answer: {
          state: expect.stringContaining("这个事件处理函数不能联网"),
        },
      });
      const answers = [{ url: "https://a.example.com/x", json: 1 }];
      expect(await hook("onHongbaoEnd", input, seeds, answers)).toMatchObject({
        answer: { state: "通了" },
      });
    } finally {
      await sandbox.close();
    }
  });
});
