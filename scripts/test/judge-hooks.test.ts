import { createHash } from "node:crypto";
import {
  cpSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { afterAll, describe, expect, it } from "vitest";
import {
  type CommandOptions,
  checkCommand,
  openSandbox,
  replayCommand,
  simulateCommand,
  startPage,
  testCommand,
} from "../../kit/cli/index.mjs";
import type { HookName, HookRecords, RecordedFetch } from "../../kit/judge";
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
  seedCommitment,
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
const kitDir = join(import.meta.dirname, "../../kit");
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
    // As many people as there are may have something said of them: the first
    // ten are, and the run does not fail of the rest.
    const heard = reads(loud, "onBackendEvent");
    expect(heard.unsaid).toBe(1);
    expect(heard.others.map(({ announce }) => announce)).toEqual([
      ...Array.from({ length: 10 }, () => "动态"),
      undefined,
    ]);
    expect(reads(many(10), "onBackendEvent").unsaid).toBe(0);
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
    const list = Array.from({ length: HOOK_LIMITS.reminders + 4 }, (_, index) =>
      reminder(index - 1),
    );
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

  it("goes by the whole minute in what the 时间表 runs, however late", async () => {
    const seen: number[] = [];
    const again = ({ now }: { now: number }) => {
      seen.push(now);
      return { timer: now + 2 * MINUTE, players: [] };
    };
    const { scenario, alone } = game(
      {
        onUserSubmit: () => ({}),
        onHongbaoTimer: again,
        onUserTimer: ({ now }: { now: number }) => ({
          players: [{ id: 1, timers: { nap: now + MINUTE } }],
        }),
        onBackendEvent: again,
      },
      {
        timer: NOON + 5 * MINUTE,
        players: [
          {
            user: { id: 1, username: "u1" },
            timers: [{ key: "nap", at: NOON + 4 * MINUTE }],
          },
        ],
      },
    );
    // A minute on is the next one, not the one after it.
    const nap = await alone("onUserTimer", { at: NOON + 4 * MINUTE + 130 });
    expect(nap).toMatchObject({ at: NOON + 4 * MINUTE + 130 });
    expect(scenario.people.get(1)?.timers).toEqual([
      { key: "nap", at: NOON + 5 * MINUTE },
    ]);
    await alone("onUserTimer", { at: NOON + 5 * MINUTE + 59_000 });
    await alone("onHongbaoTimer", { at: NOON + 5 * MINUTE + 59_999 });
    expect(scenario.timer).toBe(NOON + 7 * MINUTE);
    // Pushed at any moment, a run has that moment's time.
    await alone("onBackendEvent", {
      at: NOON + 6 * MINUTE + 130,
      event: { id: "e1", type: "x", at: NOON, data: null },
    });
    expect(scenario.timer).toBe(NOON + 9 * MINUTE);
    expect(seen).toEqual([NOON + 5 * MINUTE, NOON + 6 * MINUTE + 130]);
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

type Played = NonNullable<
  Awaited<ReturnType<typeof simulateCommand>>["played"]
>;

/** simulate, with what it played. */
async function simulate(dir: string) {
  const lines: string[] = [];
  const { exitCode, played } = await simulateCommand({
    dir,
    print: (line) => lines.push(line),
  });
  return { exitCode, lines, text: lines.join("\n"), played };
}

/**
 * The full records the site would give for one played here (record-file.ts):
 * the runs it took, `fetches` what each asked and got, by its place.
 */
function recordsOf(
  { hongbao, hongbaoId, seed, raises, runs }: Played,
  code: string,
  hooks: HookName[],
  fetches: Record<number, RecordedFetch[]> = {},
): HookRecords {
  let alone = 0;
  return {
    protocol: 6,
    hooks,
    params: runs[0]?.input.params ?? {},
    hongbao: {
      id: hongbaoId,
      total: hongbao.total,
      openedAt: hongbao.openedAt,
      endsAt: hongbao.endsAt,
      fingerprint: createHash("sha256").update(code).digest("hex"),
      seedCommitment: seedCommitment(hongbaoId, seed),
      seed,
    },
    raises,
    runs: runs.flatMap(({ hook, at, input, answer, reading }, index) => {
      if (!("answer" in answer) || !reading || "error" in reading) return [];
      if (reading.refuse !== null || reading.retryAfter !== null) return [];
      const told = input as unknown as Record<string, unknown> & {
        player?: Record<string, unknown>;
        timers?: { player: { id: number }; due: { key: string }[] }[];
      };
      const { pending: _pending, state: _state, ...user } = told.player ?? {};
      if (!told.player && hook !== "onHongbaoOpen") alone += 1;
      return [
        {
          hook,
          at,
          title: hongbao.title,
          ...(told.player
            ? {
                user,
                input: told.input,
                ...(told.param === null ? {} : { param: told.param }),
                source: told.source,
              }
            : { n: alone, dueAt: at }),
          ...(told.timers
            ? {
                due: told.timers.map(({ player, due }) => ({
                  id: player.id,
                  keys: due.map(({ key }) => key),
                })),
              }
            : {}),
          ...Object.fromEntries(
            ["raises", "event", "reason", "events", "canRetry"]
              .filter((key) => key in told)
              .map((key) => [key, told[key]]),
          ),
          answer: answer.answer,
          ...(fetches[index] ? { fetches: fetches[index] } : {}),
        } as HookRecords["runs"][number],
      ];
    }),
    judgments: [],
  };
}

const codeOf = (name: string) =>
  readFileSync(join(fixtures, name, "judge.js"), "utf8");

describe("npm run simulate, a judge.js written with hooks", () => {
  it("plays its steps with the timers between them, and its end", async () => {
    const { exitCode, lines, played } = await simulate(kit("mine"));
    expect(lines.slice(3)).toEqual([
      "第 1 步  小明 参加（2026-10-24 12:01）",
      "  告诉 小明：进来了",
      "  小明 的定时：hold 2026-10-24 12:11",
      "  新来的人要预留 1 条微通知",
      "第 2 步  小红 参加（2026-10-24 12:02）",
      "  预留 1 条微通知",
      "  告诉 小红：进来了",
      "  小红 的定时：hold 2026-10-24 12:12",
      '第 3 步  小刚 提交 "3"  还没参加',
      '第 4 步  小明 提交 "300"（2026-10-24 12:04）  +3.00 · 结算 3.00',
      "  告诉 小明：到账",
      '第 5 步  小明 提交 "300"  已结算',
      // Its timer went with 小明's settling: only 小红's comes due.
      "玩家定时 小红 hold（2026-10-24 12:12）",
      "  私信 小红（微通知还剩 0 条）：还没动",
      "  动态：小红 睡着了",
      "第 6 步  小王 参加（2026-10-24 12:30）",
      "  预留 1 条微通知",
      "  告诉 小王：进来了",
      "  小王 的定时：hold 2026-10-24 12:40",
      "第 7 步  小李 参加（2026-10-24 12:31）  不让参加：人满了",
      '第 8 步  后端替 小王 提交 "120"（2026-10-24 12:32）  +1.20 · 结算 1.20',
      "  告诉 小王：补发到账",
      '第 9 步  后端推送 closed {"total":1}（2026-10-24 12:33）',
      "红包结束（到了截止时间）（2026-10-25 12:00）  30 秒后再执行一次",
      "  TypeError: 联网失败：超时",
      "红包结束（到了截止时间）（2026-10-25 12:00:30）",
      "  小红：+1.00 · 结算 1.00",
      "  告诉 小红：收尾到账",
      "发出 5.20 / 总奖池 100.00，3 人领到钱，剩下的 94.80 退回",
    ]);
    expect(exitCode).toBe(0);
    expect(played?.runs.map(({ hook }) => hook)).toEqual([
      "onUserJoin",
      "onUserJoin",
      "onUserSubmit",
      "onUserTimer",
      "onUserJoin",
      "onUserJoin",
      "onBackendUserEvent",
      "onBackendEvent",
      "onHongbaoEnd",
      "onHongbaoEnd",
    ]);
  }, 30_000);

  it("opens it, raises it, and says views, reminders and links", async () => {
    const { exitCode, lines } = await simulate(kit("potato"));
    expect(lines.slice(2, 11)).toEqual([
      "开放（2026-10-24 12:00）",
      "  公开：山芋还没给人",
      "  红包定时：2026-10-24 12:10",
      "  新来的人要预留 2 条微通知",
      "第 1 步  小明 参加（2026-10-24 12:01）  +1.00 · 待结算 1.00",
      "  预留 2 条微通知",
      "  小明 分享时链接带上 ?p=p10001",
      "  小明 能打开的提醒：最后一小时 2026-10-24 13:01",
      "第 2 步  小红 参加（从 ?p=p10001 来）（2026-10-24 12:02）  +1.00 · 待结算 1.00",
    ]);
    const raised = lines.findIndex((line) => line.startsWith("第 4 步"));
    expect(lines.slice(raised, raised + 8)).toEqual([
      "第 4 步  加注 小李 10.00、小王 2.00（2026-10-24 12:11）",
      "  小刚 的定时：boom 2026-10-24 12:16",
      "  公开：小李 加注，多拿一会儿  data 1200",
      '第 5 步  小刚 提交 "小红"（2026-10-24 12:12）  待结算 1.00',
      "  小刚 没有在等的定时了",
      "  动态：小刚 扔给了 小红",
      "  私信 小红（微通知还剩 1 条）：山芋在你手上",
      "  小红 的定时：boom 2026-10-24 12:15",
    ]);
    expect(lines).toContain("第 7 步  玩家定时 小刚 boom（2026-10-24 12:16）");
    expect(lines).toContain("  小刚：−0.50 · 待结算 0.50");
    expect(lines.slice(-3)).toEqual([
      "红包定时（2026-10-24 12:50）",
      "判定器结束了这个红包，还没结算的人一起结算：小明 0.50、小红 1.00、小刚 0.50",
      "发出 2.00 / 总奖池 112.00，3 人领到钱，剩下的 110.00 退回",
    ]);
    expect(exitCode).toBe(0);
  }, 30_000);

  it("stops where the site would pause it, and settles whatever its end does", async () => {
    const timer = await simulate(
      kit(null, {
        "judge.js": `
          export const onUserSubmit = ({ player, now }) => ({
            players: [{ id: player.id, add: 100, timers: { a: now + 60000 } }],
          });
          export const onUserTimer = () => { throw new Error("坏了"); };`,
        "simulate.json": {
          steps: [
            { who: "小明", input: "1" },
            { who: "小红", input: "1", at: "2026-10-24T13:00:00+08:00" },
          ],
        },
      }),
    );
    expect(timer.lines.slice(-2)).toEqual([
      "玩家定时 小明 a（2026-10-24 12:02）  出错：代码抛错：Error: 坏了",
      "线上红包会在这里暂停领取，后面的没跑",
    ]);
    expect(timer.exitCode).toBe(1);

    const end = await simulate(
      kit(null, {
        "judge.js": `
          export const onUserSubmit = ({ player }) => ({
            players: [{ id: player.id, add: 100 }],
          });
          export const onHongbaoEnd = () => ({ players: [{ id: 1, add: 5 }] });`,
        "simulate.json": { steps: [{ who: "小明", input: "1" }] },
      }),
    );
    expect(end.text).toContain("返回不对");
    expect(end.lines.slice(-4)).toEqual([
      "线上会马上按已经记下的待结算结算，不再执行 onHongbaoEnd",
      "还没结算的人一起结算：小明 1.00",
      "出错 1 次：线上连续出错 5 次会暂停领取",
      "发出 1.00 / 总奖池 100.00，1 人领到钱，剩下的 99.00 退回",
    ]);
    expect(end.exitCode).toBe(1);
  }, 30_000);

  it("ends early only for a sender nobody has won from", async () => {
    const early = (input: string) =>
      simulate(
        kit(null, {
          "judge.js": `
            export const onUserSubmit = ({ player, input }) => ({
              players: [{ id: player.id, add: Number(input) }],
            });
            export const onHongbaoEnd = ({ reason, players }) => ({
              players: players.map(({ id }) => ({ id, add: 1, message: reason })),
            });`,
          "simulate.json": {
            steps: [
              { who: "小明", input },
              { hook: "onHongbaoEnd", reason: "sender" },
            ],
          },
        }),
      );
    expect((await early("0")).lines).toContain(
      "红包结束（红包作者提前结束）（2026-10-24 12:02）",
    );
    const won = await early("100");
    expect(won.lines).toContain(
      "已经有人领取，或者有人有待结算，红包作者不能提前结束，接着等到截止时间",
    );
    expect(won.lines).toContain("红包结束（到了截止时间）（2026-10-25 12:00）");
  }, 30_000);

  it("says what is wrong with simulate.json", async () => {
    const problemOf = async (simulation: unknown) =>
      (await simulate(kit("potato", { "simulate.json": simulation }))).lines[0];
    expect(
      await problemOf({ submissions: [{ who: "小明", input: "1" }] }),
    ).toContain("这里不写 submissions 和 wakes，都写成 steps");
    expect(await problemOf({ steps: [] })).toBe(
      "✗ steps 要是一个数组，至少一步",
    );
    expect(
      await problemOf({
        steps: [
          { hook: "onUserJoin", who: "小明" },
          {
            hook: "onUserJoin",
            who: "小红",
            at: "2026-10-24T12:00:30+08:00",
          },
        ],
      }),
    ).toBe("✗ 第 2 步（onUserJoin，小红）：时间早于上一步，要按先后写");
    expect(await problemOf({ steps: [{ hook: "onBackendEvent" }] })).toContain(
      "第 1 步（onBackendEvent）",
    );
  }, 30_000);
});

describe("npm run replay, a judge.js written with hooks", () => {
  const POTATO: HookName[] = [
    "onHongbaoOpen",
    "onUserJoin",
    "onUserSubmit",
    "onUserTimer",
    "onHongbaoTimer",
    "onHongbaoRaise",
    "onHongbaoEnd",
  ];

  it("runs every one again, and says what differs", async () => {
    const dir = kit("potato");
    const { played } = await simulate(dir);
    if (!played) throw new Error("Nothing played");
    const records = recordsOf(played, codeOf("potato"), POTATO);
    const replay = async (changed: unknown) => {
      writeFileSync(join(dir, "records.json"), JSON.stringify(changed));
      const lines: string[] = [];
      const { exitCode } = await replayCommand({
        dir,
        args: ["records.json"],
        print: (line) => lines.push(line),
      });
      return { exitCode, lines };
    };
    const same = await replay(records);
    expect(same.lines.slice(-13)).toEqual([
      "第 1 次（onHongbaoOpen） 一致",
      "第 2 次（onUserJoin，小明） 一致",
      "第 3 次（onUserJoin，小红） 一致",
      "第 4 次（onUserJoin，小刚） 一致",
      "第 5 次（onHongbaoTimer） 一致",
      "第 6 次（onHongbaoRaise） 一致",
      "第 7 次（onUserSubmit，小刚） 一致",
      "第 8 次（onUserSubmit，小红） 一致",
      "第 9 次（onUserTimer） 一致",
      "第 10 次（onHongbaoTimer） 一致",
      "第 11 次（onUserTimer） 一致",
      "第 12 次（onHongbaoTimer） 一致",
      "12 次执行全部一致",
    ]);
    expect(same.exitCode).toBe(0);
    // What the site gave one, changed: that one differs, the rest do not.
    const changed = structuredClone(records);
    const out = changed.runs[10]?.answer.players?.[0];
    if (!out) throw new Error("No timer run");
    out.add = -40;
    out.message = "没炸";
    const differs = await replay(changed);
    expect(differs.lines.at(-1)).toBe("12 次执行里 1 次不一致");
    expect(differs.lines.find((line) => line.startsWith("第 11 次"))).toMatch(
      /不一致：.*add 记录是 -40，重放是 -50/,
    );
    expect(differs.exitCode).toBe(1);
  }, 30_000);

  it("gives the end the answers the site got, its retries left out", async () => {
    const dir = kit("mine");
    const { played } = await simulate(dir);
    if (!played) throw new Error("Nothing played");
    const last = played.runs.length - 1;
    const records = recordsOf(
      played,
      codeOf("mine"),
      [
        "onUserJoin",
        "onUserSubmit",
        "onBackendUserEvent",
        "onUserTimer",
        "onBackendEvent",
        "onHongbaoEnd",
      ],
      {
        [last]: [
          {
            method: "GET",
            url: "https://mine.example.com/end",
            status: 200,
            contentType: "application/json",
            response: JSON.stringify({ done: true, people: { 10002: 100 } }),
            ms: 5,
          },
        ],
      },
    );
    writeFileSync(join(dir, "records.json"), JSON.stringify(records));
    const { exitCode, text } = await run(
      (options) => replayCommand({ ...options, args: ["records.json"] }),
      dir,
    );
    expect(text).toContain("第 8 次（onHongbaoEnd） 一致");
    expect(text).toContain("8 次执行全部一致");
    expect(exitCode).toBe(0);
  }, 30_000);
});

describe("npm run page with hooks", () => {
  /** The simulator on this kit; `ask` its /api. */
  const play = async (
    dir: string,
    options: Omit<Parameters<typeof startPage>[0], "root"> = {},
  ) => {
    const printed: string[] = [];
    const page = await startPage({
      root: dir,
      port: 0,
      print: (line) => printed.push(line),
      ...options,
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
    const of = (path: string, who: string) =>
      ask(`${path}?who=${encodeURIComponent(who)}`);
    return { page, printed, ask, of };
  };

  it("lets people join, throws the potato, and runs what is due", async () => {
    const dir = kit("potato");
    mkdirSync(join(dir, "page"));
    writeFileSync(join(dir, "page/index.html"), "<!doctype html>");
    const { page, printed, ask, of } = await play(dir);
    try {
      expect((await ask("/api/state")).hongbao.joins).toBe(true);
      expect((await ask("/api/state")).view.summary).toBe("山芋还没给人");
      // Nothing is taken from one who is not in.
      const early = await ask("/api/submit", { who: "小明", input: "小红" });
      expect(early.result).toEqual({ judged: false, reason: "not_joined" });
      expect(await of("/api/me", "小明")).toMatchObject({
        joined: false,
        pending: null,
        timers: [],
      });
      for (const who of ["小明", "小红"])
        expect((await ask("/api/join", { who })).result).toEqual({
          judged: true,
          claimed: false,
          added: "1.00",
          pending: "1.00",
          settled: false,
        });
      expect((await ask("/api/join", { who: "小明" })).result.reason).toBe(
        "already_joined",
      );
      expect(
        (await ask("/api/people")).map(({ name }: { name: string }) => name),
      ).toEqual(["小明", "小红"]);
      expect((await of("/api/mine", "小明")).items).toMatchObject([
        { n: 1, input: "", added: "1.00" },
      ]);

      // A reminder, on with what taking part set aside.
      const [reminder] = await of("/api/reminders", "小明");
      expect(reminder).toMatchObject({
        key: "last",
        title: "最后一小时",
        on: false,
      });
      const remind = { who: "小明", keys: ["last"], on: true };
      expect(await ask("/api/remind", remind)).toEqual({
        saved: true,
        on: true,
      });
      expect((await of("/api/reminders", "小明"))[0].on).toBe(true);
      expect(await ask("/api/remind", { ...remind, keys: ["other"] })).toEqual({
        saved: false,
        reason: "gone",
      });

      // 跳到下一次: the 红包's timer gives it to someone, their own takes it.
      const first = (await ask("/api/wake", {})).state;
      expect(first.view.summary).toBe("第 1 轮");
      expect(first.wake.text).toMatch(/^小[明红]的定时：/);
      const holder = first.wake.text.slice(0, 2);
      const { timers } = await of("/api/me", holder);
      expect(timers).toEqual([{ key: "boom", at: first.wake.at }]);
      // 加注: they keep it longer.
      const raised = await ask("/api/raise", { who: "小李", amount: 1000 });
      expect(raised.line).toContain("小李 加注，多拿一会儿");
      // 红包信息, as the game's own server reads it.
      expect(await ask("/api/hongbao/test")).toMatchObject({
        status: "active",
        units: { raised: 1000 },
        raises: [{ n: 1, username: "小李", units: 1000 }],
      });
      expect((await of("/api/me", holder)).timers[0].at).toBeGreaterThan(
        first.wake.at,
      );
      const boom = (await ask("/api/wake", {})).state;
      expect(boom.view.summary).toBe("炸了");
      expect((await of("/api/me", holder)).pending).toBe("0.50");
      expect((await of("/api/mine", holder)).items[0]).toMatchObject({
        wake: true,
        run: "定时更新",
        reply: "炸了",
        added: "-0.50",
      });
      // Too few are left: it ends, and the reminder is not sent any more.
      const over = (await ask("/api/wake", {})).state;
      expect(over.hongbao.status).toBe("ended");
      expect(over.paid).toBe("1.50");
      expect(over.wake).toBeNull();
      expect(await of("/api/reminders", "小明")).toEqual([]);
      expect(printed.join("\n")).not.toContain("山芋快凉了");

      // 重新开始, and 快进到截止 from there.
      await ask("/api/reset", {});
      await ask("/api/join", { who: "小明" });
      await ask("/api/remind", remind);
      const ended = await ask("/api/end", {});
      expect(ended.state.endedBy).toBe("judge");
      expect(ended.state.settled).toEqual([{ name: "小明", amount: "1.00" }]);
    } finally {
      await page.close();
    }
  }, 30_000);

  it("asks for the 微通知 a reminder takes, and sends it at its time", async () => {
    const dir = kit("potato", {
      "judge.js": codeOf("potato")
        .replace("notices: 2", "notices: 0")
        .replace("now + 60 * MINUTE", "now + 5 * MINUTE"),
    });
    mkdirSync(join(dir, "page"));
    writeFileSync(join(dir, "page/index.html"), "<!doctype html>");
    const { page, ask, of } = await play(dir);
    try {
      await ask("/api/join", { who: "小明" });
      const remind = { who: "小明", keys: ["last"], on: true };
      expect(await ask("/api/remind", remind)).toEqual({
        need: 1,
        kept: 0,
        title: "最后一小时",
        keys: ["last"],
      });
      // Several at once are asked for once, those gone left out.
      expect(
        await ask("/api/remind", { ...remind, keys: ["last", "gone"] }),
      ).toEqual({ need: 1, kept: 0, title: null, keys: ["last"] });
      expect((await of("/api/reminders", "小明"))[0].on).toBe(false);
      expect(await ask("/api/remind", { ...remind, reserve: true })).toEqual({
        saved: true,
        on: true,
      });
      const { state } = await ask("/api/wake", {});
      expect(state.wakes.at(-1).text).toMatch(
        /^提醒 小明（.*，微通知还剩 0 条）：山芋快凉了$/,
      );
      expect(await of("/api/reminders", "小明")).toEqual([]);
    } finally {
      await page.close();
    }
  }, 30_000);

  it("keeps each 120 reminders, turns on the soonest alone, and tells them all", async () => {
    const dir = kit("potato", {
      "judge.js": `export const meta = { name: "一回合一条" };
export function onUserJoin({ player, now }) {
  const reminders = Array.from({ length: 120 }, (_, n) => ({
    key: "r" + (n + 1),
    at: now + (n + 1) * 60_000,
    title: "第 " + (n + 1) + " 回合",
    message: "第 " + (n + 1) + " 回合开始了",
  }));
  return { players: [{ id: player.id, add: 1, reminders }] };
}
export function onUserSubmit({ player }) {
  return { players: [{ id: player.id, message: "收到" }] };
}`,
      "simulate.json": JSON.stringify({
        steps: [{ hook: "onUserJoin", who: "小明" }],
      }),
    });
    mkdirSync(join(dir, "page"));
    writeFileSync(join(dir, "page/index.html"), "<!doctype html>");
    const { page, ask, of } = await play(dir);
    try {
      const everyone = ["小明", "小红", "小李", "小王", "小张"];
      const keysOf = async (who: string, on: boolean) =>
        (await of("/api/reminders", who))
          .filter((reminder: { on: boolean }) => reminder.on === on)
          .map(({ key }: { key: string }) => key);
      for (const who of everyone) await ask("/api/join", { who });
      const keys = await keysOf("小明", false);
      expect(keys).toHaveLength(120);
      // Too few for all of them: the soonest, as the site offers.
      const some = { who: "小明", keys: keys.slice(0, 11), on: true };
      await ask("/api/remind", { ...some, reserve: true });
      expect(await keysOf("小明", true)).toEqual(keys.slice(0, 11));
      // What the rest takes, and which those are.
      expect(await ask("/api/remind", { ...some, keys })).toMatchObject({
        need: 120,
        kept: 11,
        keys: keys.slice(11),
      });
      for (const who of everyone)
        await ask("/api/remind", { who, keys, on: true, reserve: true });
      // All 600 come due before the deadline, none of them a run.
      const { state } = await ask("/api/end", {});
      const told = state.wakes.filter(({ text }: { text: string }) =>
        text.startsWith("提醒 "),
      );
      expect(told.at(-1).text).toContain("第 120 回合开始了");
      expect(state.paused).toBe(false);
    } finally {
      await page.close();
    }
  }, 30_000);

  it("plays simulate.json's steps up to its end", async () => {
    const dir = kit("potato");
    mkdirSync(join(dir, "page"));
    writeFileSync(join(dir, "page/index.html"), "<!doctype html>");
    const { page, ask } = await play(dir);
    try {
      const said: string[] = [];
      await page.play((line) => said.push(line));
      const text = said.join("\n");
      expect(text).toContain("小李 加注");
      expect(text).toContain("第 1 轮");
      const state = await ask("/api/state");
      expect(state.hongbao.raised).toBe("12.00");
      expect(state.hongbao.status).toBe("active");
    } finally {
      await page.close();
    }
  }, 30_000);

  it("takes what a backend on this computer pushes, signed as online", async () => {
    const dir = kit("mine");
    const pair = await crypto.subtle.generateKey(
      { name: "ECDSA", namedCurve: "P-256" },
      true,
      ["sign", "verify"],
    );
    const { x, y } = await crypto.subtle.exportKey("jwk", pair.publicKey);
    let done = false;
    const server = createServer((request, response) => {
      const at = new URL(request.url ?? "/", "http://x").pathname;
      response.setHeader("content-type", "application/json");
      if (at === "/.well-known/hb-keys.json")
        response.end(
          JSON.stringify({
            keys: [{ kty: "EC", crv: "P-256", x, y, kid: "a", use: "sig" }],
          }),
        );
      else {
        response.end(JSON.stringify({ done, people: { 10001: 70 } }));
        done = true;
      }
    });
    await new Promise<void>((up) => server.listen(0, "127.0.0.1", () => up()));
    const local = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    const { page, ask, of } = await play(dir, { local });
    const part = (value: unknown) =>
      Buffer.from(JSON.stringify(value)).toString("base64url");
    const push = async (
      event: { id: string } & Record<string, unknown>,
      change: Record<string, unknown> = {},
    ) => {
      const body = JSON.stringify(event);
      const now = Math.floor(Date.now() / 1000);
      const signing = `${part({ alg: "ES256", kid: "a" })}.${part({
        iss: "https://mine.example.com",
        aud: page.hostUrl,
        hongbao: "test",
        jti: event.id,
        iat: now,
        exp: now + 60,
        body: createHash("sha256").update(body).digest("base64url"),
        ...change,
      })}`;
      const signature = await crypto.subtle.sign(
        { name: "ECDSA", hash: "SHA-256" },
        pair.privateKey,
        new TextEncoder().encode(signing),
      );
      const response = await fetch(page.events ?? "", {
        method: "POST",
        headers: {
          authorization: `Bearer ${signing}.${Buffer.from(signature).toString("base64url")}`,
        },
        body,
      });
      return { status: response.status, answer: await response.json() };
    };
    try {
      expect(page.events).toBe(`${page.hostUrl}/api/hongbao/test/events`);
      // Its server reads the 红包 before anything: this one takes no 加注.
      expect(await ask("/api/hongbao/test")).toMatchObject({
        status: "active",
        raises: null,
      });
      const html = await (await fetch(page.hostUrl)).text();
      expect(html).toContain('"pageOnly":true');
      for (const who of ["小明", "小红"]) await ask("/api/join", { who });
      const { token } = await ask("/api/identity", { who: "小明" });
      const claims = (token: string) =>
        JSON.parse(
          Buffer.from(token.split(".")[1] ?? "", "base64url").toString(),
        );
      expect(claims(token).joined).toBe(true);
      const other = await ask("/api/identity", { who: "小刚" });
      expect(claims(other.token).joined).toBe(false);

      // Refused: another site's, a changed body, one not signed.
      const users = [
        { id: 10002, input: "120" },
        { id: 10009, input: "50" },
      ];
      expect(
        await push({ id: "a", users }, { iss: "https://other.example.com" }),
      ).toMatchObject({
        status: 401,
        answer: { error: { code: "BACKEND_UNAUTHORIZED" } },
      });
      expect((await push({ id: "a", users }, { body: "x" })).status).toBe(401);
      expect((await push({ id: "a", users: [] })).status).toBe(400);

      const pushed = await push({ id: "a", users });
      expect(pushed.status).toBe(200);
      expect(pushed.answer).toMatchObject({
        id: "a",
        status: "done",
        done: 2,
        total: 2,
        results: [
          {
            index: 0,
            id: 10002,
            result: "done",
            added: 120,
            pending: 0,
            settled: 120,
            message: "补发到账",
          },
          { index: 1, id: 10009, result: "not_joined" },
        ],
      });
      // Again: answered as before, and nothing done twice.
      expect((await push({ id: "a", users })).answer).toEqual(pushed.answer);
      expect((await push({ id: "a", type: "closed" })).answer.error.code).toBe(
        "EVENT_CHANGED",
      );
      expect((await of("/api/mine", "小红")).items[0]).toMatchObject({
        input: "120",
        source: "backend",
        amount: "1.20",
      });

      // The whole 红包's: it ends, asking the backend again for the rest.
      const { hongbao } = await ask("/api/state");
      const total = Math.round(Number(hongbao.pool) * 100);
      const closed = await push({ id: "b", type: "closed", data: { total } });
      expect(closed.answer).toMatchObject({
        status: "done",
        ends: true,
        results: [],
      });
      expect((await push({ id: "c", type: "closed" })).answer.error.code).toBe(
        "ACTIVITY_ENDED",
      );
    } finally {
      await page.close();
      server.close();
    }
  }, 30_000);

  // examples/forum-guess: its service/push.mjs is what a backend takes as it
  // is, and its 红包 has no 附带网页.
  it("plays a judge without a page, its backend pushing with the kit's push.mjs", async () => {
    const example = join(kitDir, "examples/forum-guess");
    const { hongbaoPush, makeKey, publicKeys, readSiteToken } = await import(
      pathToFileURL(join(example, "service/push.mjs")).href
    );
    const keys = [await makeKey(), await makeKey()];
    expect(JSON.stringify(publicKeys(keys))).not.toContain('"d"');
    let site = "";
    let local = "";
    let refused = 1;
    const asked: unknown[] = [];
    const server = createServer(async (request, response) => {
      const at = new URL(request.url ?? "/", "http://x").pathname;
      response.setHeader("content-type", "application/json");
      if (at === "/.well-known/hb-keys.json") {
        // Broken once: pushed again by itself.
        const answer = refused-- > 0 ? {} : publicKeys(keys);
        return response.end(JSON.stringify(answer));
      }
      const token = request.headers["x-hb-token"];
      asked.push(await readSiteToken(token, { site, self: local }));
      asked.push(await readSiteToken(token, { site, self: "https://x.com" }));
      const guesses = [{ id: 10001, input: "14" }];
      response.end(JSON.stringify({ done: true, guesses }));
    });
    await new Promise<void>((up) => server.listen(0, "127.0.0.1", () => up()));
    local = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    const { page, ask, of } = await play(example, { local });
    site = page.hostUrl;
    const { deliver } = hongbaoPush({
      keys,
      backend: "https://guess.example.com",
      site,
    });
    try {
      expect(page.paged).toBe(false);
      expect(await (await fetch(site)).text()).toContain('"pageUrl":null');
      for (const who of ["小明", "小红"]) await ask("/api/join", { who });
      const users = [
        { id: 10002, input: "14" },
        { id: 10003, input: "14" },
      ];
      expect(await deliver("test", { id: "a", users })).toMatchObject({
        status: "done",
        results: [
          {
            id: 10002,
            result: "done",
            settled: 5000,
            message: "猜中了，就是 14",
          },
          { id: 10003, result: "not_joined" },
        ],
      });
      // What a push did, for the window's 日志: the one turned down too.
      const lines = await ask("/api/pushes?from=0");
      expect(lines).toHaveLength(2);
      expect(lines[0]).toContain("没收（503）");
      expect(lines[1]).toBe("后端推送：2 条，判定了 1 条");
      await expect(
        deliver("test", { id: "a", type: "closed" }),
      ).rejects.toMatchObject({ status: 409, code: "EVENT_CHANGED" });
      await ask("/api/end", {});
      expect(asked).toEqual([
        expect.objectContaining({ hongbao: "test", iss: `${site}/judge` }),
        null,
      ]);
      expect((await of("/api/me", "小明")).settled).toBe("50.00");
      await expect(
        deliver("test", { id: "b", type: "closed" }),
      ).rejects.toMatchObject({ code: "ACTIVITY_ENDED" });
    } finally {
      await page.close();
      server.close();
    }
  }, 40_000);
});

// AGENTS.md “两份能直接改的模板”: what an AI copies from it runs as it stands.
describe("the kit's own words on hooks", () => {
  const agents = readFileSync(join(kitDir, "AGENTS.md"), "utf8");
  /** The code block after a `<!-- … -->` of the section. */
  const block = (mark: string) => {
    const start = agents.indexOf(`<!-- ${mark} -->`);
    const code = /```\w+\n([\s\S]*?)```/.exec(agents.slice(start))?.[1];
    if (start < 0 || !code) throw new Error(`NO_BLOCK ${mark}`);
    return code;
  };
  const checked = async (code: string, tests: unknown) => {
    const files = {
      "judge.js": code,
      "tests.json": typeof tests === "string" ? tests : { tests },
    };
    const { text } = await run(checkCommand, kit(null, files));
    return text
      .split("\n")
      .filter((line) => /^✗|网站部署了$|不能开放$/.test(line));
  };
  const deployable = ["可以去网站部署了"];

  it("the one without a backend", async () => {
    const steps = [
      { hook: "onUserJoin", who: "小明", expect: {} },
      { hook: "onUserJoin", who: "小红", expect: {} },
      { who: "小明", input: "中", expect: { player: { state: null } } },
      { who: "小明", input: "大", expect: {} },
      { who: "小红", input: "小", expect: {} },
      { hook: "onHongbaoTimer", expect: { end: true } },
    ];
    expect(
      await checked(block("模板：没有后端"), [
        { name: "押", open: true, steps },
      ]),
    ).toEqual(deployable);
  });

  it("the one with a backend", async () => {
    const url = "https://game.example.com/api/result";
    const players = { 小明: { pending: 100 }, 小红: {} };
    const scores = { 10001: 320, 10002: 50, 10009: 70 };
    const added = { 小明: { add: 220 }, 小红: { add: 50 } };
    const end = (fetch: object, expect: object) => ({
      hook: "onHongbaoEnd",
      fetch: [{ url, ...fetch }],
      expect,
    });
    expect(
      await checked(block("模板：有后端"), [
        { name: "参加", hook: "onUserJoin", who: "小明", expect: {} },
        {
          name: "推送",
          players,
          hook: "onBackendEvent",
          event: { type: "game.finished", data: { scores } },
          expect: { people: { 小明: { settled: 320 } }, end: true },
        },
        {
          name: "结束",
          players,
          ...end({ json: { done: true, scores } }, { people: added }),
        },
        {
          name: "超时",
          players,
          ...end({ error: "timeout" }, { retryAfter: 30 }),
        },
        { name: "出错", players, ...end({ status: 500 }, { retryAfter: 30 }) },
      ]),
    ).toEqual(deployable);
  });

  it("the tests.json", async () => {
    const example = join(kitDir, "examples/hot-potato/judge.js");
    const code = readFileSync(example, "utf8");
    // Every rule of the example isn't in it: its own tests are.
    expect(
      await checked(code, block("例子：测试 examples/hot-potato")),
    ).toEqual(deployable);
  });
});
