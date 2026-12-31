// tests.json for a judge.js written with hooks (docs/judge-hooks-design.md
// §5): read, held to what can happen on the site, run and compared the same
// way by the kit's npm test and npm run check and by the site's 部署. Each
// test is a 红包 and what happens in it, step by step: `hook` says which one
// runs (onUserSubmit when only `input` is written), and `expect` what it came
// to. One step alone may be written on the test itself, without `steps`.
// What the old style's tests share with these (testing.mjs) is said there.
import {
  closeHookScenario,
  nextTimer,
  raiseHookScenario,
  runHook,
  startHookScenario,
} from "./hook-scenario.mjs";
import {
  HOOK_LIMITS,
  HOOK_NAMES,
  HOOKS,
  timersAfter,
  timerTime,
} from "./hooks.mjs";
import { paramValues, revealRows } from "./params.mjs";
import { LIMITS, nestsDeeper, readOwn, revealProblem } from "./reading.mjs";
import { shownCounts, unitFieldsOf } from "./scenario.mjs";
import {
  canonicalJson,
  characters,
  claimsInconsistency,
  claimsProblem,
  DAY,
  FIRST_PERSON,
  failureWords,
  fetchProblem,
  HEX64,
  HOUR,
  hongbaoProblem,
  includesDifference,
  inputProblem,
  isLevel,
  isName,
  isObject,
  isWhole,
  linkProblem,
  MINUTE,
  networkDifferences,
  only,
  partDifferences,
  partProblem,
  placeholders,
  sameJson,
  stepTimeProblem,
  TEST_DEFAULTS,
  TEST_HONGBAO_ID,
  TEST_SEED,
  timeProblem,
  timeText,
  toMs,
  WINDOW,
  within,
  writable,
} from "./testing.mjs";
import { LEDGER_PROTOCOL } from "./verdict.mjs";

/** Who a one-step test's submission is from when it names none. */
const SOMEONE = TEST_DEFAULTS.user.username;
const encoder = new TextEncoder();
/** A time as written, in ms: null for none. */
const msOf = (value) => (value === null ? null : (toMs(value) ?? null));
const isText = (value, max) =>
  typeof value === "string" && value.trim() !== "" && characters(value) <= max;

/** The hook a step runs. */
const hookOf = (step) => step.hook ?? "onUserSubmit";
/** “第 2 步（onUserSubmit，小明）”. */
export const hookStepName = (index, step) =>
  `第 ${index + 1} 步（${[hookOf(step), step.who].filter(Boolean).join("，")}）`;

/** `timers`, a player's or expect's: names and times (null: none waiting). */
function timersProblem(timers, where, nullable) {
  if (timers === undefined) return null;
  if (!isObject(timers))
    return `${where}timers 要写成 { 名字: 时间 }，比如 { "hold": "2026-10-24T12:10:00+08:00" }`;
  for (const [key, at] of Object.entries(timers)) {
    if (nullable && at === null) continue;
    const problem = timeProblem(at ?? "", `${where}timers.${key}`);
    if (problem) return `${problem}${nullable ? "；没有在等的写 null" : ""}`;
  }
  return null;
}

/** players: those in it before the test and not settled, by name. */
function playersProblem(players) {
  if (players === undefined) return null;
  if (!isObject(players))
    return 'players 要是一个对象：名字对应这个人的 { pending, state }，比如 { "小明": { "pending": 50 } }';
  for (const [name, player] of Object.entries(players)) {
    const where = `players 里的“${name}”`;
    if (!isName(name)) return "players 里的名字要是 1–60 个字";
    if (!isObject(player))
      return `${where}要是一个对象，比如 { "pending": 50 }`;
    const extra = only(
      player,
      ["pending", "state", "view", "param", "level", "attempts", "timers"],
      where,
    );
    if (extra) return extra;
    const { pending, level, attempts } = player;
    if (pending !== undefined && (!isWhole(pending) || pending < 0))
      return `${where}的 pending 要是 0 或正整数（分）`;
    if (level !== undefined && !isLevel(level))
      return `${where}的 level 要是 0–4 或 null`;
    if (attempts !== undefined && (!isWhole(attempts) || attempts < 1))
      return `${where}的 attempts 要是正整数：参加过的人至少提交过 1 次`;
    const own = readOwn(player, `${where}的 `);
    if ("error" in own) return own.error;
    const timers = timersProblem(player.timers, `${where}的 `, false);
    if (timers) return timers;
  }
  return null;
}

const PERSON_EXPECTS = [
  "add",
  "pending",
  "settled",
  "state",
  "stateIncludes",
  "view",
  "viewIncludes",
  "param",
  "message",
  "messageIncludes",
  "notify",
  "last",
  "announce",
  "timers",
  "reminders",
];

/** What one person comes to: expect.player, or one of expect.people. */
function personProblem(part, where) {
  if (!isObject(part)) return `${where}要是一个对象`;
  const extra = only(part, PERSON_EXPECTS, where);
  if (extra) return extra;
  const at = `${where}的 `;
  if (part.add !== undefined && !isWhole(part.add))
    return `${at}add 要是整数（分），可以是负数`;
  for (const name of ["message", "messageIncludes", "announce"])
    if (part[name] !== undefined && typeof part[name] !== "string")
      return `${at}${name} 要是字符串`;
  if (part.message !== undefined && part.messageIncludes !== undefined)
    return `${at}message 和 messageIncludes 只能写一个`;
  for (const key of ["notify", "last"])
    if (part[key] !== undefined && typeof part[key] !== "boolean")
      return `${at}${key} 要是 true 或 false`;
  if (
    part.reminders !== undefined &&
    (!Array.isArray(part.reminders) ||
      part.reminders.some((key) => typeof key !== "string"))
  )
    return `${at}reminders 要是提醒的 key 的数组，按时间先后，比如 ["round-3"]`;
  return partProblem(part, at) ?? timersProblem(part.timers, at, true);
}

/** expect, one step's: what it may say depends on the hook. */
function expectProblem(expect, hook) {
  if (!isObject(expect)) return "要有 expect";
  const family = HOOKS[hook];
  const extra = only(
    expect,
    [
      ...(family === "submit" ? ["player"] : []),
      ...(family === "open" ? [] : ["people"]),
      "state",
      "stateIncludes",
      "view",
      "viewIncludes",
      "reveal",
      ...(family === "end" ? ["retryAfter"] : ["timer", "notices"]),
      ...(family === "submit" || family === "alone" ? ["end"] : []),
      ...(hook === "onUserJoin" ? ["refuse"] : []),
    ],
    `${hook} 的 expect 里`,
  );
  if (extra) return extra;
  for (const name of ["refuse", "retryAfter"])
    if (expect[name] !== undefined && Object.keys(expect).length > 1)
      return `expect 写了 ${name} 就不写别的：这时什么都不改`;
  if (expect.refuse !== undefined && !isText(expect.refuse, 200))
    return "expect.refuse 要是不让参加的原因";
  if (expect.retryAfter !== undefined && !isWhole(expect.retryAfter))
    return "expect.retryAfter 要是整数（秒）";
  if (expect.player !== undefined) {
    const problem = personProblem(expect.player, "expect.player ");
    if (problem) return problem;
  }
  if (expect.people !== undefined) {
    if (!isObject(expect.people))
      return 'expect.people 要是一个对象：名字对应这个人执行以后的样子，比如 { "小明": { "pending": 50 } }';
    for (const [name, part] of Object.entries(expect.people)) {
      const problem = personProblem(part, `expect.people 里的“${name}”`);
      if (problem) return problem;
    }
  }
  for (const name of ["state", "view"]) {
    const includes = `${name}Includes`;
    if (expect[name] !== undefined && expect[includes] !== undefined)
      return `expect.${name} 和 expect.${includes} 只能写一个`;
    if (expect[name] !== undefined && !writable(expect[name]))
      return `expect.${name} 要能转成 JSON`;
    if (expect[includes] !== undefined && !isObject(expect[includes]))
      return `expect.${includes} 要是一个对象（只比写了的键）`;
  }
  if (expect.timer !== undefined && expect.timer !== null) {
    const time = timeProblem(expect.timer, "expect.timer");
    if (time) return `${time}；没有在等的写 null`;
  }
  if (
    expect.notices !== undefined &&
    (!isWhole(expect.notices) ||
      expect.notices < 0 ||
      expect.notices > LIMITS.notices)
  )
    return `expect.notices 要是 0–${LIMITS.notices} 的整数`;
  if (expect.end !== undefined && typeof expect.end !== "boolean")
    return "expect.end 要是 true 或 false";
  return expect.reveal === undefined
    ? null
    : revealProblem(expect.reveal, "expect.reveal");
}

/** An event's id, as the site takes it (apps/api/src/judge/events.ts). */
const EVENT_ID = /^[A-Za-z0-9._-]{1,64}$/;

function eventProblem(event, where) {
  if (!isObject(event))
    return `${where} 要写成 { "type": "round.finished", "data": { … } }`;
  const extra = only(event, ["id", "type", "data"], `${where} 里`);
  if (extra) return extra;
  if (!isText(event.type, 64)) return `${where}.type 要是 1–64 个字`;
  if (event.id !== undefined && !EVENT_ID.test(event.id))
    return `${where}.id 要是 1–64 个字母、数字、点、下划线或短横线`;
  if (event.data !== undefined && !writable(event.data))
    return `${where}.data 要能转成 JSON`;
  return null;
}

/** What only some hooks' steps have, by hook. */
const STEP_KEYS = {
  onUserJoin: ["who", "level", "param"],
  onUserSubmit: ["who", "level", "param", "input", "source"],
  onBackendUserEvent: ["who", "input"],
  onHongbaoRaise: ["raises"],
  onHongbaoEnd: ["reason", "events"],
  onBackendEvent: ["event"],
};

function stepProblem(step, names, alone) {
  if (!isObject(step)) return "要是一个对象";
  if (step.wake !== undefined)
    return '没有 wake 这一项，现在写 { "hook": "onHongbaoTimer" }';
  const hook = hookOf(step);
  if (!Object.hasOwn(HOOKS, hook))
    return `hook 要是 ${HOOK_NAMES.join("、")} 里的一个`;
  if (step.hook === undefined && step.input === undefined)
    return '要有 hook（执行哪一个），比如 { "hook": "onUserJoin", "who": "小明" }；提交可以只写 input';
  if (hook === "onHongbaoOpen")
    return "从刚开放开始，在测试上写 open: true，不写成一步";
  if (!names.includes(hook)) return `judge.js 没有导出 ${hook}`;
  const extra = only(
    step,
    [
      "hook",
      ...(alone ? [] : ["at"]),
      "raise",
      "fetch",
      "expect",
      ...(STEP_KEYS[hook] ?? []),
    ],
    `${hook} 这一步`,
  );
  if (extra) return extra;
  const submits = HOOKS[hook] === "submit";
  if (submits && !alone && step.who === undefined)
    return "要有 who（谁提交的）";
  if (step.who !== undefined && !isName(step.who)) return "who 要是 1–60 个字";
  if (submits && hook !== "onUserJoin") {
    const input = inputProblem(step.input);
    if (input) return input;
  }
  if (step.source !== undefined && !["viewer", "token"].includes(step.source))
    return 'source 要是 "viewer"（他的浏览器，默认）或 "token"（个人令牌）；后端推送的写 hook: "onBackendUserEvent"';
  if (step.level !== undefined && !isLevel(step.level))
    return "level 要是 0–4 或 null";
  if (step.raise !== undefined && (!isWhole(step.raise) || step.raise < 1))
    return "raise 要是正整数（分）";
  if (step.raise !== undefined && names.includes("onHongbaoRaise"))
    return '写了 onHongbaoRaise，加注就写成一步：{ "hook": "onHongbaoRaise", "raises": [{ "who": "小红", "amount": 500 }] }';
  if (hook === "onHongbaoRaise") {
    if (!Array.isArray(step.raises) || step.raises.length === 0)
      return 'raises 要是一个数组，比如 [{ "who": "小红", "amount": 500 }]';
    for (const [index, raise] of step.raises.entries()) {
      const where = `raises 第 ${index + 1} 项`;
      if (!isObject(raise) || !isName(raise.who))
        return `${where}要有 who（谁加的）`;
      const more = only(raise, ["who", "amount"], `${where}里`);
      if (more) return more;
      if (!isWhole(raise.amount) || raise.amount < 1)
        return `${where}的 amount 要是正整数（分）`;
    }
  }
  if (hook === "onBackendEvent") {
    const event = eventProblem(step.event, "event");
    if (event) return event;
  }
  if (hook === "onHongbaoEnd") {
    if (
      step.reason !== undefined &&
      !["deadline", "sender"].includes(step.reason)
    )
      return 'reason 要是 "deadline"（到截止时间，默认）或 "sender"（红包作者提前结束）';
    if (step.events !== undefined) {
      if (!Array.isArray(step.events)) return "events 要是一个数组";
      for (const [index, event] of step.events.entries()) {
        const problem = eventProblem(event, `events 第 ${index + 1} 项`);
        if (problem) return problem;
      }
    }
  }
  return (
    timeProblem(step.at, "at") ??
    (step.param === null ? "param 不写就是没有，不用写 null" : null) ??
    linkProblem(step.param, "") ??
    fetchProblem(step.fetch) ??
    expectProblem(step.expect, hook)
  );
}

/**
 * One of simulate.json's steps: a test's, without expect. As stepProblem, in
 * words or null.
 */
export const hookStepProblem = (step, names) =>
  isObject(step) && step.expect !== undefined
    ? "模拟的一步没有 expect：对结果的测试写在 tests.json 里"
    : stepProblem(
        isObject(step) ? { ...step, expect: {} } : step,
        names,
        false,
      );

const TEST_KEYS = [
  "name",
  "now",
  "hongbao",
  "claims",
  "players",
  "state",
  "seed",
  "params",
  "open",
  "timer",
  "reveal",
];
const STEP_ALONE = [
  "hook",
  "who",
  "level",
  "param",
  "input",
  "source",
  "raise",
  "raises",
  "reason",
  "events",
  "event",
  "fetch",
  "expect",
];
/** What the old style's tests have, and what says it now. */
const OLD_KEYS = {
  setup: "现在写 open: true",
  wakeAt: "现在写 timer",
  user: "现在写 who 和 level",
};

/** One test's steps, one written on the test itself as the only one. */
const stepsOf = (test) =>
  Array.isArray(test.steps)
    ? test.steps
    : [
        Object.fromEntries(
          STEP_ALONE.filter((key) => Object.hasOwn(test, key)).map((key) => [
            key,
            test[key],
          ]),
        ),
      ];

function shapeProblem(test, names) {
  if (!isObject(test)) return "要是一个对象";
  if (!isText(test.name, 100)) return "要有 name（测试的名字，最多 100 个字）";
  for (const [key, now] of Object.entries(OLD_KEYS))
    if (Object.hasOwn(test, key)) return `没有 ${key} 这一项，${now}`;
  const many = Object.hasOwn(test, "steps");
  if (many) {
    const both = STEP_ALONE.filter((key) => Object.hasOwn(test, key));
    if (both.length > 0)
      return `有 steps 就不写 ${both.join("、")}：写在每一步上`;
    if (!Array.isArray(test.steps)) return "steps 要是一个数组";
    if (test.steps.length === 0 && !test.open)
      return "steps 至少一步，除非写了 open: true（只看刚开放时）";
  }
  const extra = only(
    test,
    [
      ...TEST_KEYS,
      ...(many ? ["steps", "expectOpen"] : [...STEP_ALONE, "expectOpen"]),
    ],
    "",
  );
  if (extra) return extra;
  if (test.params !== undefined && !isObject(test.params))
    return "params 要是一个对象（参数的 key 对应填的值）";
  if (test.open !== undefined) {
    if (test.open !== true) return "open 要是 true，或者不写";
    if (!names.includes("onHongbaoOpen"))
      return "open: true 只能用在导出了 onHongbaoOpen 的判定器上";
    const given = ["state", "timer", "reveal", "claims", "players"].filter(
      (key) => Object.hasOwn(test, key),
    );
    if (isObject(test.hongbao) && Object.hasOwn(test.hongbao, "raised"))
      given.push("hongbao.raised");
    if (given.length > 0)
      return `写了 open: true 就是从刚开放开始：不写 ${given.join("、")}`;
  }
  if (test.expectOpen !== undefined) {
    if (!test.open) return "expectOpen 要和 open: true 一起写";
    const problem = expectProblem(test.expectOpen, "onHongbaoOpen");
    if (problem) return problem.replaceAll("expect.", "expectOpen.");
  }
  if (test.timer !== undefined && !names.includes("onHongbaoTimer"))
    return "timer 只能用在导出了 onHongbaoTimer 的判定器上";
  const common =
    timeProblem(test.now, "now") ??
    hongbaoProblem(test.hongbao, LEDGER_PROTOCOL) ??
    claimsProblem(test.claims) ??
    playersProblem(test.players) ??
    timeProblem(test.timer, "timer") ??
    (test.reveal === undefined ? null : revealProblem(test.reveal)) ??
    (test.state !== undefined && !writable(test.state)
      ? "state 要能转成 JSON"
      : null) ??
    (test.seed !== undefined &&
    (typeof test.seed !== "string" || !HEX64.test(test.seed))
      ? "seed 要是 64 位小写十六进制"
      : null);
  if (common) return common;
  for (const [index, step] of stepsOf(test).entries()) {
    const problem = stepProblem(step, names, !many);
    if (problem)
      return many
        ? `${isObject(step) ? hookStepName(index, step) : `第 ${index + 1} 步`}：${problem}`
        : problem;
  }
  return null;
}

/**
 * tests.json, read, for a judge.js that exports the hooks `names`: `{ tests }`
 * or `{ problem }`, as readTests. Each test given back has its `steps`,
 * `single` where it was one written on the test itself.
 */
export function readHookTests(text, names) {
  if (typeof text !== "string" || !text.trim())
    return { problem: "至少写一条测试" };
  let file;
  try {
    file = JSON.parse(text);
  } catch (error) {
    return { problem: `tests.json 不是有效的 JSON：${error.message}` };
  }
  if (!isObject(file))
    return {
      problem:
        'tests.json 要是一个对象，测试写在它的 tests 里：{ "tests": [ … ] }',
    };
  const extra = only(file, ["$schema", "params", "tests"], "tests.json 里");
  if (extra) return { problem: extra };
  if (file.params !== undefined && !isObject(file.params))
    return {
      problem: "顶层的 params 要是一个对象（每条测试默认用这一份参数）",
    };
  if (!Array.isArray(file.tests))
    return { problem: "tests 要是一个数组，每条测试是其中一项" };
  if (file.tests.length === 0) return { problem: "至少写一条测试" };
  const seen = new Set();
  let runs = 0;
  for (const [index, test] of file.tests.entries()) {
    const which = `第 ${index + 1} 条测试`;
    const problem = shapeProblem(test, names);
    if (problem)
      return {
        problem: `${which}${isText(test?.name, 100) ? `（${test.name}）` : ""}：${problem}`,
      };
    if (seen.has(test.name))
      return { problem: `${which}：名字“${test.name}”重复了` };
    seen.add(test.name);
    runs += stepsOf(test).length + Number(test.open === true);
  }
  if (runs > LIMITS.tests)
    return {
      problem: `所有测试加起来最多执行 ${LIMITS.tests} 次（一步算一次，open: true 也算一次），现在是 ${runs} 次`,
    };
  return {
    tests: file.tests.map((test) => ({
      ...Object.fromEntries(
        [...TEST_KEYS, "expectOpen"]
          .filter((key) => Object.hasOwn(test, key))
          .map((key) => [key, test[key]]),
      ),
      ...(test.params === undefined && file.params !== undefined
        ? { params: file.params }
        : {}),
      steps: stepsOf(test),
      ...(Object.hasOwn(test, "steps") ? {} : { single: true }),
    })),
  };
}

/**
 * What a judge.js's own hooks ask of its tests before it may be deployed:
 * onHongbaoEnd has no second chance, so one test runs it to its end, and
 * where it goes online one has the request fail and one is answered 500.
 * `online` is whether onHongbaoEnd may ask anything. One line each.
 */
export function hookTestProblems(tests, names, online) {
  if (!names.includes("onHongbaoEnd")) return [];
  const ends = tests.flatMap((test) =>
    test.steps.filter((step) => hookOf(step) === "onHongbaoEnd"),
  );
  const answers = ends.flatMap((step) => step.fetch ?? []);
  const broken = (answer) =>
    answer.error !== undefined || (answer.status ?? 200) >= 500;
  const problems = [];
  if (
    !ends.some(
      (step) =>
        step.expect.retryAfter === undefined &&
        !(step.fetch ?? []).some(broken),
    )
  )
    problems.push("要有一条正常结束的测试");
  if (online) {
    if (!answers.some((answer) => answer.error !== undefined))
      problems.push('要有一条联网失败的测试（fetch 里写 error: "timeout"）');
    if (!answers.some((answer) => (answer.status ?? 200) >= 500))
      problems.push("要有一条后端返回 500 的测试（fetch 里写 status: 500）");
  }
  return problems.map((problem) => `写了 onHongbaoEnd，${problem}`);
}

/**
 * What an author may have forgotten, one line each: nothing here keeps it
 * from being deployed. `online` is each entry of `network` with the hooks that
 * may ask it (readHookNetwork's list and only); `bytes` the most one answer
 * came to in the tests.
 */
export function hookReminders({ hooks, network }, tests, bytes = 0) {
  const { names, backend, only } = hooks;
  const lines = [];
  const untested = names.filter(
    (name) =>
      !tests.some((test) =>
        name === "onHongbaoOpen"
          ? test.open
          : test.steps.some((step) => hookOf(step) === name),
      ),
  );
  if (untested.length > 0)
    lines.push(`没有测试执行过 ${untested.join("、")}。`);
  // A submission that may go online is judged alone, not ten at once.
  const slow = names.filter(
    (name) =>
      HOOKS[name] === "submit" &&
      (network ?? []).some(
        (_, index) => !only[index] || only[index].includes(name),
      ),
  );
  if (slow.length > 0)
    lines.push(
      `${slow.join("、")} 能联网，所以提交要一个一个判定，人多时会排队。只有别的事件处理函数要联网的，在 network 那一项写 only，比如 only: ["onHongbaoEnd"]。`,
    );
  if (backend !== null && !names.includes("onHongbaoEnd"))
    lines.push(
      "写了 backend，没写 onHongbaoEnd。后端一直没推送的话，到截止时间只按已经记下的待结算发，没记下的退回红包作者。",
    );
  if (bytes > HOOK_LIMITS.answerBytes / 2)
    lines.push(
      `有一次返回了 ${Math.ceil(bytes / 1024)} KB，超过 ${HOOK_LIMITS.answerBytes / 1024} KB 就算出错。`,
    );
  return lines;
}

/**
 * One test, defaults filled in and held to what can happen on the site:
 * `{ problem }`, or the 红包 before its first step and who each name is.
 */
function planOf(test, names) {
  const now = toMs(test.now) ?? TEST_DEFAULTS.now;
  const { title, total } = TEST_DEFAULTS.hongbao;
  const hongbao = {
    title,
    total,
    ...test.hongbao,
    openedAt: toMs(test.hongbao?.openedAt) ?? (test.open ? now : now - HOUR),
    endsAt: toMs(test.hongbao?.endsAt) ?? now + DAY,
  };
  const fail = (problem) => ({ problem });
  if ((hongbao.raised ?? 0) >= hongbao.total)
    return fail("hongbao.raised 是总奖池里加注来的，要少于 hongbao.total");
  if (hongbao.endsAt <= hongbao.openedAt)
    return fail("hongbao.endsAt 要晚于 hongbao.openedAt");
  if (!within(hongbao, now)) return fail(`now 要${WINDOW}`);
  const start = Math.min(toMs(test.steps[0]?.at) ?? now, hongbao.endsAt - 1);
  const written =
    typeof test.claims === "number" ? test.claims : (test.claims ?? []).length;
  if (written >= hongbao.total)
    return fail(
      `claims 写了 ${written} 份，总奖池不够每份至少 0.01 以后还剩一点`,
    );
  const claims =
    typeof test.claims === "number"
      ? placeholders(
          test.claims,
          { ...hongbao, count: Math.max(1, Math.floor(hongbao.total / 100)) },
          start,
          true,
        )
      : (test.claims ?? []).map((claim) => ({
          user: { id: claim.user.id, username: claim.user.username },
          amount: claim.amount,
          input: claim.input.trim(),
          at: toMs(claim.at),
        }));
  const given = Object.entries(test.players ?? {});
  const held = given.reduce((sum, [, { pending = 0 }]) => sum + pending, 0);
  const inconsistent = claimsInconsistency(
    claims,
    hongbao,
    start,
    test.steps.length > 1,
    true,
    held,
  );
  if (inconsistent) return fail(inconsistent);
  const state = test.state ?? null;
  if (nestsDeeper(state, LIMITS.stateDepth))
    return fail(`state 嵌套超过 ${LIMITS.stateDepth} 层`);
  if (encoder.encode(canonicalJson(state)).length > LIMITS.stateBytes)
    return fail(`state 超过 ${LIMITS.stateBytes / 1024} KB`);

  // The same name is the same person: someone in claims, or the next number.
  const people = new Map(
    claims.map(({ user }) => [user.username, { ...user, level: 2 }]),
  );
  const taken = new Set(claims.map(({ user }) => user.id));
  let next = FIRST_PERSON;
  const personOf = (name, level) => {
    let user = people.get(name);
    if (!user) {
      while (taken.has(next)) next += 1;
      taken.add(next);
      user = { id: next, username: name, level: TEST_DEFAULTS.user.level };
      people.set(name, user);
    }
    if (level !== undefined) user.level = level;
    return user;
  };
  const when = { now: hongbao.openedAt, endsAt: hongbao.endsAt };
  const players = [];
  for (const [name, player] of given) {
    if (people.has(name))
      return fail(
        `players 里的“${name}”已经在 claims 里领过了：结算过的人不能再玩`,
      );
    const user = personOf(name, player.level);
    const written = Object.entries(player.timers ?? {}).map(([key, at]) => ({
      key,
      at: toMs(at),
    }));
    if (written.length > 0 && !names.includes("onUserTimer"))
      return fail("players 的 timers 只能用在导出了 onUserTimer 的判定器上");
    const timers = timersAfter([], written, when);
    if ("error" in timers) return fail(`players 里的“${name}”${timers.error}`);
    if (
      written.some(
        ({ key, at }) =>
          !timers.timers.some((timer) => timer.key === key && timer.at === at),
      )
    )
      return fail(
        `players 里的“${name}”的 timers 要是整分钟，在开放 1 分钟以后、截止以前`,
      );
    players.push({
      user,
      attempts: player.attempts ?? 1,
      pending: player.pending ?? 0,
      state: player.state ?? null,
      view: player.view ?? null,
      param: player.param ?? null,
      timers: timers.timers,
    });
  }
  const timer = msOf(test.timer);
  if (timer !== null && timerTime(timer, when) !== timer)
    return fail("timer 要是整分钟，在开放 1 分钟以后、截止以前");
  return {
    now,
    hongbao,
    claims,
    players,
    state,
    timer,
    reveal: test.reveal ?? null,
    secret: test.seed ?? TEST_SEED,
    personOf,
  };
}

const whenText = (at) => (at === null ? "没有" : timeText(at));

/** Each person by name as they stand, with what `moves` said to those it named. */
function peopleNow(scenario, moves) {
  const people = {};
  for (const claim of scenario.claims)
    people[claim.user.username] = {
      pending: 0,
      settled: claim.amount,
      state: null,
      view: null,
      param: null,
    };
  for (const person of scenario.people.values())
    people[person.user.username] = {
      pending: person.pending,
      settled: person.settled,
      state: person.state,
      view: person.view,
      param: person.param,
      timers: Object.fromEntries(
        person.timers.map(({ key, at }) => [key, timeText(at)]),
      ),
      reminders: person.reminders.map(({ key }) => key),
    };
  for (const move of moves)
    people[move.username] = {
      ...people[move.username],
      add: move.add,
      ...(move.short ? { short: move.short } : {}),
      ...(move.message !== undefined ? { message: move.message } : {}),
      ...(move.notify ? { notify: true } : {}),
      ...(move.last ? { last: true } : {}),
      ...(move.announce !== undefined ? { announce: move.announce } : {}),
    };
  return people;
}

/** Where one person differs from what is expected of them. */
function personDifferences(wanted, part, who) {
  const found = partDifferences(wanted, part, who);
  if (wanted.add !== undefined && wanted.add !== (part.add ?? 0))
    found.push(`${who}add 应该是 ${wanted.add}，实际是 ${part.add ?? 0}`);
  for (const [name, label] of [
    ["message", "回复"],
    ["announce", "动态"],
  ]) {
    const got = part[name] ?? "";
    if (wanted[name] !== undefined && wanted[name] !== got)
      found.push(
        `${who}${label}（${name}）应该是“${wanted[name]}”，${got ? `实际是“${got}”` : "实际没有"}`,
      );
  }
  if (
    wanted.messageIncludes !== undefined &&
    !(part.message ?? "").includes(wanted.messageIncludes)
  )
    found.push(
      `${who}回复（message）应该含“${wanted.messageIncludes}”，${part.message ? `实际是“${part.message}”` : "实际没有"}`,
    );
  for (const name of ["notify", "last"])
    if (wanted[name] !== undefined && wanted[name] !== (part[name] === true))
      found.push(
        `${who}${name} 应该是 ${wanted[name]}，实际${part[name] ? "写了 true" : "没写"}`,
      );
  for (const [key, at] of Object.entries(wanted.timers ?? {})) {
    const got = part.timers?.[key];
    if (msOf(at) !== msOf(got))
      found.push(
        `${who}定时 ${key} 应该是 ${whenText(msOf(at))}，实际是 ${got ?? "没有"}`,
      );
  }
  if (
    wanted.reminders !== undefined &&
    !sameJson(wanted.reminders, part.reminders ?? [])
  )
    found.push(
      `${who}提醒应该是 ${JSON.stringify(wanted.reminders)}，实际是 ${JSON.stringify(part.reminders ?? [])}`,
    );
  return found;
}

/** Where a run differs from its expect, `people` as peopleNow has them. */
function runDifferences(expect, scenario, people, self) {
  const found = [];
  if (expect.player !== undefined)
    found.push(...personDifferences(expect.player, people[self], ""));
  for (const [name, wanted] of Object.entries(expect.people ?? {}))
    found.push(
      ...(people[name]
        ? personDifferences(wanted, people[name], `“${name}”的`)
        : [`“${name}”没有参加这个红包`]),
    );
  for (const name of ["state", "view"]) {
    const includes = `${name}Includes`;
    if (expect[name] !== undefined && !sameJson(expect[name], scenario[name]))
      found.push(`${name} 和 expect.${name} 不一样`);
    if (expect[includes] !== undefined)
      found.push(
        ...includesDifference(
          name,
          `expect.${includes}`,
          expect[includes],
          scenario[name],
        ),
      );
  }
  if (expect.timer !== undefined && msOf(expect.timer) !== scenario.timer)
    found.push(
      `红包定时（timer）应该是 ${whenText(msOf(expect.timer))}，实际是 ${whenText(scenario.timer)}`,
    );
  if (expect.notices !== undefined && expect.notices !== scenario.notices)
    found.push(
      `新来的人要预留的微通知（notices）应该是 ${expect.notices} 条，实际是 ${scenario.notices} 条`,
    );
  for (const [key, wanted] of Object.entries(expect.reveal ?? {})) {
    const rows = scenario.shown?.[key]?.length ?? 0;
    if (wanted !== rows)
      found.push(`${key} 公开的行数（reveal）应该是 ${wanted}，实际是 ${rows}`);
  }
  if (expect.end !== undefined && expect.end !== scenario.ended)
    found.push(
      expect.end ? "应该结束红包，实际没结束" : "不应该结束红包，实际结束了",
    );
  return found;
}

/** What a run came to, as `expect` would say it: those it touched by name. */
function actualOf(scenario, people, self, touched) {
  const shown = shownCounts(scenario.shown);
  const partOf = (name) => {
    const { timers, reminders, ...part } = people[name];
    return Object.fromEntries(
      Object.entries({
        ...part,
        ...(timers && Object.keys(timers).length > 0 ? { timers } : {}),
        ...(reminders?.length ? { reminders } : {}),
      }).filter(([, value]) => value !== null),
    );
  };
  const others = [...touched].filter((name) => name !== self);
  return {
    ...(self ? { player: partOf(self) } : {}),
    ...(others.length > 0
      ? {
          people: Object.fromEntries(
            others.map((name) => [name, partOf(name)]),
          ),
        }
      : {}),
    state: scenario.state,
    ...(scenario.view !== null ? { view: scenario.view } : {}),
    ...(scenario.timer !== null ? { timer: timeText(scenario.timer) } : {}),
    ...(scenario.notices > 0 ? { notices: scenario.notices } : {}),
    ...(shown ? { reveal: shown } : {}),
    ...(scenario.ended ? { end: true } : {}),
  };
}

const REFUSALS = {
  ended: "红包已经结束了，线上不会执行",
  settled: "这个人已经结算了，线上不会执行",
  joined: "这个人已经参加过了，线上不会再执行 onUserJoin",
  "not-joined": "这个人还没参加，线上不会执行",
  full: `已经有 ${HOOK_LIMITS.endPeople} 人参加，线上不收新人了`,
};

/** One run, read against its step's `expect`. */
function outcomeOf(step, ran, scenario, who) {
  if ("refused" in ran)
    return {
      passed: false,
      problem: `${REFUSALS[ran.refused]}${
        ran.refused === "not-joined" && ran.hook !== "onBackendUserEvent"
          ? `：前面先写一步 { "hook": "onUserJoin", "who": "${who}" }`
          : ""
      }`,
      ms: 0,
    };
  const { answer, reading, ms, ledger } = ran;
  const logs = answer.logs?.length ? { logs: answer.logs } : {};
  if ("failure" in answer)
    return {
      passed: false,
      problem: `${failureWords[answer.failure] ?? "出错"}：${answer.detail}`,
      ms,
      ...logs,
      failure: { kind: answer.failure, detail: answer.detail },
    };
  if ("error" in reading)
    return { passed: false, problem: reading.error.detail, ms, ...logs };
  const { expect } = step;
  const online = networkDifferences(answer);
  // Said by itself: nothing was written.
  const [alone, said, words] =
    reading.refuse !== null
      ? ["refuse", reading.refuse, `没让参加：“${reading.refuse}”`]
      : reading.retryAfter !== null
        ? [
            "retryAfter",
            reading.retryAfter,
            `要过 ${reading.retryAfter} 秒再执行`,
          ]
        : [];
  if (alone) {
    const found = [
      ...(expect[alone] === said
        ? []
        : [
            expect[alone] === undefined
              ? `${words}，expect 里没写 ${alone}`
              : `${alone} 应该是 ${JSON.stringify(expect[alone])}，实际是 ${JSON.stringify(said)}`,
          ]),
      ...online,
    ];
    return {
      passed: found.length === 0,
      ...(found.length > 0 ? { problem: found.join("；") } : {}),
      actual: { [alone]: said },
      ms,
      ...logs,
    };
  }
  const people = peopleNow(scenario, ledger.moves);
  const touched = new Set(
    [...ledger.moves, ...ledger.settled].map(({ username }) => username),
  );
  const found = [
    ...(expect.refuse !== undefined
      ? [`应该不让参加（“${expect.refuse}”），实际参加了`]
      : []),
    ...(expect.retryAfter !== undefined
      ? [`应该过 ${expect.retryAfter} 秒再执行，实际直接结束了`]
      : []),
    ...runDifferences(expect, scenario, people, who),
    ...online,
  ];
  return {
    passed: found.length === 0,
    ...(found.length > 0 ? { problem: found.join("；") } : {}),
    actual: actualOf(scenario, people, who, touched),
    ms,
    ...logs,
  };
}

/**
 * One test, run: `run(hook, input, seeds, answers)` is the sandbox,
 * answering `{ answer, logs? }` or `{ failure, detail, logs? }`, with
 * `requests` and `unused` as runTest's. `hooks` are the names judge.js
 * exports; `params`, `check`, `points`, `raise` and `twice` as runTest's.
 * The result is runTest's too: `passed`, `problem`, `actual`, `ms`, `steps`,
 * `failure`, `unstable`, and `bytes`, the most one answer came to.
 */
export async function runHookTest(
  test,
  run,
  {
    hooks,
    params: declared = [],
    check,
    points = false,
    raise = false,
    twice = false,
  },
) {
  const fail = (problem) => ({ passed: false, problem, ms: 0 });
  const plan = planOf(test, hooks);
  if ("problem" in plan) return fail(plan.problem);
  const { hongbao } = plan;
  if (hongbao.points && !points)
    return fail(
      "hongbao.points（三方积分红包）只能用在 meta 里写了 points: true 的判定器上",
    );
  if (
    hongbao.raised ||
    test.steps.some((step) => step.raise || hookOf(step) === "onHongbaoRaise")
  ) {
    if (!raise) return fail("加注只能用在 meta 里写了 raise: true 的判定器上");
    if (hongbao.points) return fail("三方积分红包不能加注");
  }
  const read = paramValues(declared, test.params);
  if ("problems" in read) {
    const [first] = read.problems;
    return fail(
      `params${first.key ? ` 的 ${first.key}` : ""}：${first.message}`,
    );
  }
  const params = read.values;
  if (check) {
    const { title, total, openedAt, endsAt } = hongbao;
    const checked = await check(params, {
      title,
      total,
      openedAt,
      endsAt,
      ...unitFieldsOf(hongbao.points),
    });
    if ("failure" in checked)
      return {
        ...fail(`check 出错：${checked.detail}`),
        failure: { kind: checked.failure, detail: checked.detail },
      };
    if ("invalid" in checked) return fail(checked.invalid);
    if (checked.problems.length > 0) {
      const [first] = checked.problems;
      return fail(`params 没通过 check：${first.key}：${first.message}`);
    }
  }
  const { shown, error } = revealRows(declared, params, null, plan.reveal);
  if (error) return fail(error);
  const scenario = startHookScenario({
    hooks,
    hongbao,
    claims: plan.claims,
    players: plan.players,
    params,
    state: plan.state,
    hongbaoId: TEST_HONGBAO_ID,
    secret: plan.secret,
    timer: plan.timer,
    declared,
    shown,
  });

  /** Everything the code answered, and how to ask it again (`twice`). */
  const asked = [];
  let bytes = 0;
  const once = async (hook, input, seeds, answers) => {
    const kept = structuredClone(input);
    const answer = await run(hook, input, seeds, answers);
    if ("answer" in answer) {
      bytes = Math.max(bytes, answer.bytes ?? 0);
      asked.push({
        answer: answer.answer,
        again: () => run(hook, kept, seeds, answers),
      });
    }
    return answer;
  };
  const steps = [];
  let previous;

  if (test.open) {
    const hook = "onHongbaoOpen";
    const step = { hook, expect: test.expectOpen ?? {} };
    const ran = await runHook(scenario, hook, { at: hongbao.openedAt }, once);
    const outcome = outcomeOf(step, ran, scenario);
    steps.push({ hook, at: hongbao.openedAt, ...outcome });
    if (!outcome.passed)
      return finished(`刚开放时（${hook}）：${outcome.problem}`);
    previous = hongbao.openedAt;
  }

  /** The time a step runs at, or why it cannot be then: `{ at }` or `{ problem }`. */
  const timeOf = (step, hook) => {
    const written = toMs(step.at);
    if (hook === "onHongbaoEnd") {
      // Again after retryAfter: when it asked for, unless later.
      if (scenario.ending) {
        const soonest = previous + (lastRetry ?? 0) * 1000;
        const at = written ?? soonest;
        return at < soonest
          ? { problem: `早于上一次说的时间（${timeText(soonest)}）` }
          : { at };
      }
      const early = step.reason === "sender";
      const at =
        written ??
        (early ? (previous ?? plan.now - MINUTE) + MINUTE : hongbao.endsAt);
      if (early) {
        const problem = stepTimeProblem(hongbao, at, previous);
        if (problem) return { problem };
        if (scenario.claims.length > 0 || scenario.pending > 0)
          return {
            problem: "已经有人领取，或者有人有待结算，红包作者不能提前结束",
          };
      } else if (at < hongbao.endsAt)
        return {
          problem: `早于截止时间（${timeText(hongbao.endsAt)}）：红包作者提前结束的写 reason: "sender"`,
        };
      const due = nextTimer(scenario);
      return due && due.at <= at ? { problem: timerFirst(due) } : { at };
    }
    const due = nextTimer(scenario, written);
    if (hook === "onUserTimer" || hook === "onHongbaoTimer") {
      if (due?.hook !== hook)
        return {
          problem: due
            ? timerFirst(due)
            : hook === "onUserTimer"
              ? "没有在等的玩家定时：前面的执行要写 timers，或者在 players 里写"
              : "没有在等的红包定时：前面的执行要写 timer，或者在测试上写",
        };
      const at = written ?? due.at;
      if (at < due.at)
        return {
          problem: `早于定的时间（${timeText(due.at)}）：线上只会晚，不会早`,
        };
      const problem = stepTimeProblem(hongbao, at, previous);
      return problem ? { problem } : { at };
    }
    const at =
      written ?? (previous === undefined ? plan.now : previous + MINUTE);
    const problem = stepTimeProblem(hongbao, at, previous);
    if (problem) return { problem };
    return due && at >= due.at ? { problem: timerFirst(due) } : { at };
  };
  const timerFirst = ({ hook, at }) =>
    `这时已经到了定时的时间（${timeText(at)}），线上会先执行它：前面先写一步 { "hook": "${hook}" }`;
  let lastRetry = null;
  const eventOf = (event, index, at) => ({
    id: event.id ?? `event-${index + 1}`,
    type: event.type,
    at,
    data: event.data ?? null,
  });

  const runStep = async (step, index) => {
    const hook = hookOf(step);
    if (scenario.ending && hook !== "onHongbaoEnd") return fail(REFUSALS.ended);
    if (scenario.ended) return fail(REFUSALS.ended);
    const time = timeOf(step, hook);
    if ("problem" in time) return fail(time.problem);
    const { at } = time;
    const submits = HOOKS[hook] === "submit";
    const who = submits ? (step.who ?? SOMEONE) : undefined;
    if (step.raise) raiseHookScenario(scenario, step.raise);
    const more = {};
    if (hook === "onHongbaoRaise") {
      more.raises = step.raises.map((one) => {
        const { id, username } = plan.personOf(one.who);
        raiseHookScenario(scenario, one.amount);
        return { id, username, amount: one.amount, at };
      });
    }
    if (hook === "onBackendEvent") more.event = eventOf(step.event, index, at);
    if (hook === "onHongbaoEnd") {
      if (!scenario.ending)
        closeHookScenario(scenario, step.reason ?? "deadline", at);
      more.reason = scenario.ending.reason;
      more.events = (step.events ?? []).map((event, order) =>
        eventOf(event, order, at),
      );
    }
    const ran = await runHook(
      scenario,
      hook,
      {
        at,
        fetch: step.fetch ?? [],
        ...(submits
          ? {
              user: plan.personOf(who, step.level),
              input: step.input?.trim() ?? "",
              param: step.param ?? null,
              source:
                hook === "onBackendUserEvent"
                  ? "backend"
                  : (step.source ?? "viewer"),
            }
          : more),
      },
      once,
    );
    lastRetry = ran.reading?.retryAfter ?? null;
    return { at, ...outcomeOf(step, { hook, ...ran }, scenario, who) };
  };

  for (const [index, step] of test.steps.entries()) {
    const outcome = await runStep(step, index);
    previous = outcome.at ?? previous;
    steps.push({
      hook: hookOf(step),
      ...(step.who !== undefined ? { who: step.who } : {}),
      ...(step.input !== undefined ? { input: step.input } : {}),
      ...outcome,
    });
    if (!outcome.passed)
      return finished(
        test.single
          ? outcome.problem
          : `${hookStepName(index, step)}：${outcome.problem}`,
      );
  }
  return finished();

  async function finished(problem) {
    const last = steps.at(-1);
    const { failure } = last;
    let unstable = false;
    if (twice && !failure)
      for (const first of asked) {
        const second = await first.again();
        if ("failure" in second) break;
        if (!sameJson(first.answer, second.answer)) {
          unstable = true;
          break;
        }
      }
    const said = steps.map(({ failure: _failure, ...step }) => step);
    return {
      passed: problem === undefined,
      ...(problem !== undefined ? { problem } : {}),
      ...(last.actual ? { actual: last.actual } : {}),
      ms: steps.reduce((sum, step) => sum + step.ms, 0),
      ...(test.single && !test.open
        ? last.logs
          ? { logs: last.logs }
          : {}
        : { steps: said }),
      bytes,
      ...(failure ? { failure } : {}),
      ...(unstable ? { unstable: true } : {}),
    };
  }
}
