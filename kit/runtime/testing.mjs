// tests.json (协议第 5 节): read, held to what can happen on the site, run
// and compared the same way by the kit's npm test and npm run check and by
// the site's 部署. A test is one submission, or steps: several people
// in turn, carried forward as the site does (scenario.mjs). Each test says
// only what matters to it; everything else takes the defaults below. From
// protocol 5 (docs/multi-prize-design.md §6) a 红包 has no shares: a test
// writes the pool, the people already playing (`players`) and expects
// what each add, settle and own state came to. A step may be a wake()
// (docs/judge-wake-design.md §8), and a test may start from setup().
import { sha256Text } from "./hash.mjs";
import { defaultCount } from "./money.mjs";
import { NETWORK_LIMITS, NETWORK_METHODS } from "./network.mjs";
import { paramValues, revealRows } from "./params.mjs";
import {
  judgeNext,
  pointsProblem,
  raiseScenario,
  shownCounts,
  startScenario,
  unitFieldsOf,
  wakeNext,
} from "./scenario.mjs";
import { setupSeed } from "./seeds.mjs";
import {
  LEDGER_PROTOCOL,
  LIMITS,
  LINK,
  nestsDeeper,
  ownProblem,
  revealProblem,
  wakeTime,
} from "./verdict.mjs";

/** A link parameter as a test writes it: null when none (or null) is fine. */
export const linkProblem = (value, where) =>
  value === undefined ||
  value === null ||
  (typeof value === "string" && LINK.test(value))
    ? null
    : `${where}param 要是 1–64 个字母、数字、- 或 _`;

/** The 红包 ID tests run as, for their seeds. */
export const TEST_HONGBAO_ID = "test";
/** 2026-10-24 12:00 北京时间. */
const TEST_NOW = Date.parse("2026-10-24T12:00:00+08:00");
/** The seed when a test names none: fixed, so random answers repeat. */
export const TEST_SEED = sha256Text("hb.lafi.sh/judge/v1/test-seed");

export const TEST_DEFAULTS = Object.freeze({
  user: Object.freeze({ id: 10000, username: "tester", level: 2, attempts: 0 }),
  hongbao: Object.freeze({
    title: "测试红包",
    total: 10000,
    count: 10,
    minEach: 1,
  }),
  now: TEST_NOW,
});

export const MINUTE = 60_000;
export const HOUR = 3_600_000;
export const DAY = 86_400_000;
/** The people in steps, numbered as they first appear. */
export const FIRST_PERSON = 10001;
/** The claims a number stands for. */
const FIRST_PLACEHOLDER = 20001;

export const HEX64 = /^[0-9a-f]{64}$/;
const NOTES = ["cap", "floor", "last"];
const NOTE_WORDS = {
  cap: "按上限发",
  floor: "按每份至少发",
  last: "最后一份，发完剩下的",
};
const encoder = new TextEncoder();
export const isObject = (value) =>
  value !== null && typeof value === "object" && !Array.isArray(value);
export const isWhole = (value) => Number.isSafeInteger(value);
export const characters = (text) => [...text].length;
export const isName = (value) =>
  typeof value === "string" && value.trim() !== "" && characters(value) <= 60;
export const isLevel = (value) =>
  value === null || [0, 1, 2, 3, 4].includes(value);
// A written time names its zone: without one Date.parse reads the machine's
// own, and npm test (the author's zone) and 部署 (UTC) would disagree.
const ISO_WITH_ZONE =
  /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d{1,3})?)?(?:Z|[+-]\d{2}:\d{2})$/;
const TIME_WORDS =
  "要是毫秒（整数）或带时区的 ISO 时间，比如 2026-10-24T12:00:00+08:00";
const isTime = (value) =>
  typeof value === "number"
    ? isWhole(value)
    : typeof value === "string" &&
      ISO_WITH_ZONE.test(value) &&
      Number.isFinite(Date.parse(value));
/** Whether this engine can write it as JSON: nested too deep, it cannot. */
export const writable = (value) => {
  try {
    return JSON.stringify(value) !== undefined;
  } catch {
    return false;
  }
};
export const toMs = (value) =>
  value === undefined
    ? undefined
    : typeof value === "number"
      ? value
      : Date.parse(value);

/** A time as tests.json may write it, in 北京时间: a difference is read, then pasted. */
export const timeText = (ms) =>
  `${new Date(ms + 8 * HOUR).toISOString().slice(0, ms % 1000 === 0 ? 19 : 23)}+08:00`;

/**
 * One object of tests.json or simulate.json that may have `param`: written
 * with its old name, `link`, the same with `param`. One with both keeps
 * both, for bothNames to say.
 */
export function underParam(value) {
  if (!isObject(value) || !Object.hasOwn(value, "link")) return value;
  if (Object.hasOwn(value, "param")) return value;
  const { link, ...rest } = value;
  return { ...rest, param: link };
}

/** That one of them has both names, or null. */
export const bothNames = (value, where) =>
  Object.hasOwn(value, "param") && Object.hasOwn(value, "link")
    ? `${where}写了 param 又写了 link：link 是 param 的旧名字，只写 param`
    : null;

/** Each value of an object (one by name), changed. */
const eachOf = (value, change) =>
  isObject(value)
    ? Object.fromEntries(
        Object.entries(value).map(([name, item]) => [name, change(item)]),
      )
    : value;

/** A test's or a step's own `link`, and those in its players and expect. */
function stepUnderParam(raw) {
  if (!isObject(raw)) return raw;
  const step = { ...underParam(raw) };
  if (Object.hasOwn(step, "players"))
    step.players = eachOf(step.players, underParam);
  if (isObject(step.expect)) {
    const expect = { ...step.expect };
    for (const name of ["player", "playerIncludes"])
      if (Object.hasOwn(expect, name)) expect[name] = underParam(expect[name]);
    if (Object.hasOwn(expect, "people"))
      expect.people = eachOf(expect.people, underParam);
    step.expect = expect;
  }
  return step;
}

/**
 * A test with every `link` in it under `param`, so what reads it after
 * this knows one name. Whatever is not written right stays as it is.
 */
function testUnderParam(raw) {
  const test = stepUnderParam(raw);
  return isObject(test) && Array.isArray(test.steps)
    ? { ...test, steps: test.steps.map(stepUnderParam) }
    : test;
}

export function only(value, keys, where) {
  const both = keys.includes("param") ? bothNames(value, where) : null;
  if (both) return both;
  const extra = Object.keys(value).filter((key) => !keys.includes(key));
  return extra.length > 0 ? `${where}没有 ${extra.join("、")} 这一项` : null;
}

export function timeProblem(value, label) {
  return value !== undefined && !isTime(value)
    ? `${label} ${TIME_WORDS}`
    : null;
}

/** An input as the site takes it: one line, 1–200 characters once trimmed. */
export function inputProblem(input, label = "input") {
  if (typeof input !== "string") return `${label} 要是字符串`;
  const text = input.trim();
  if (/[\r\n]/.test(text)) return `${label} 只能是一行`;
  if (characters(text) < 1 || characters(text) > LIMITS.inputCharacters)
    return `${label} 要是 1–${LIMITS.inputCharacters} 个字`;
  return null;
}

function userProblem(user) {
  if (user === undefined) return null;
  if (!isObject(user)) return "user 要是一个对象";
  const extra = only(
    user,
    ["id", "username", "name", "avatar", "level", "attempts"],
    "user 里",
  );
  if (extra) return extra;
  const { id, username, name, avatar, level, attempts } = user;
  if (id !== undefined && (!isWhole(id) || id < 1)) return "user.id 要是正整数";
  if (username !== undefined && !isName(username))
    return "user.username 要是 1–60 个字";
  if (name !== undefined && !isName(name)) return "user.name 要是 1–60 个字";
  if (
    avatar !== undefined &&
    avatar !== null &&
    (typeof avatar !== "string" || !/^https:\/\/\S{1,2000}$/.test(avatar))
  )
    return "user.avatar 要是 https:// 开头的地址，或 null";
  if (level !== undefined && !isLevel(level))
    return "user.level 要是 0–4 或 null";
  if (attempts !== undefined && (!isWhole(attempts) || attempts < 0))
    return "user.attempts 要是 0 或正整数";
  return null;
}

export function hongbaoProblem(hongbao, protocol) {
  if (hongbao === undefined) return null;
  if (!isObject(hongbao)) return "hongbao 要是一个对象";
  // The table in §5: what follows from claims is never written.
  for (const key of ["remaining", "remainingCount", "unclaimed"])
    if (Object.hasOwn(hongbao, key))
      return `hongbao.${key} 由 claims 推出来，不能直接写`;
  if (protocol >= LEDGER_PROTOCOL) {
    const shares = ["count", "minEach"].filter((key) =>
      Object.hasOwn(hongbao, key),
    );
    if (shares.length > 0)
      return `第五版没有份数和每份至少，只有总奖池：去掉 ${shares.map((key) => `hongbao.${key}`).join("、")}`;
  }
  const extra = only(
    hongbao,
    [
      "title",
      "total",
      ...(protocol >= LEDGER_PROTOCOL ? ["raised"] : []),
      "count",
      "minEach",
      "openedAt",
      "endsAt",
      "points",
    ],
    "hongbao 里",
  );
  if (extra) return extra;
  const points = pointsProblem(hongbao.points);
  if (points) return points;
  if (
    hongbao.title !== undefined &&
    (typeof hongbao.title !== "string" ||
      !hongbao.title.trim() ||
      characters(hongbao.title) > 100)
  )
    return "hongbao.title 要是 1–100 个字";
  for (const key of ["total", "count", "minEach"])
    if (
      hongbao[key] !== undefined &&
      (!isWhole(hongbao[key]) || hongbao[key] < 1)
    )
      return `hongbao.${key} 要是正整数`;
  if (hongbao.count !== undefined && hongbao.count > 1000)
    return "hongbao.count 最多 1000";
  if (
    hongbao.raised !== undefined &&
    (!isWhole(hongbao.raised) || hongbao.raised < 0)
  )
    return "hongbao.raised 要是 0 或正整数";
  return (
    timeProblem(hongbao.openedAt, "hongbao.openedAt") ??
    timeProblem(hongbao.endsAt, "hongbao.endsAt")
  );
}

export function claimsProblem(claims) {
  if (claims === undefined) return null;
  if (typeof claims === "number")
    return isWhole(claims) && claims >= 0
      ? null
      : "claims 写数字时要是 0 或正整数";
  if (!Array.isArray(claims)) return "claims 要是数字或数组";
  for (const [index, claim] of claims.entries()) {
    const where = `claims 第 ${index + 1} 条`;
    if (!isObject(claim)) return `${where}要是一个对象`;
    const extra =
      only(claim, ["user", "amount", "input", "at"], `${where}里`) ??
      (isObject(claim.user)
        ? only(claim.user, ["id", "username"], `${where}的 user 里`)
        : null);
    if (extra) return extra;
    if (
      !isObject(claim.user) ||
      !isWhole(claim.user.id) ||
      claim.user.id < 1 ||
      !isName(claim.user.username)
    )
      return `${where}的 user 要有 id（正整数）和 username（1–60 个字）`;
    if (!isWhole(claim.amount) || claim.amount < 1)
      return `${where}的 amount 要是正整数（分）`;
    const input = inputProblem(claim.input, `${where}的 input`);
    if (input) return input;
    if (!isTime(claim.at)) return `${where}的 at ${TIME_WORDS}`;
  }
  return null;
}

/**
 * players (protocol 5): the people judged before the test and not settled,
 * by name, each with what they have: pending, their own state and view.
 */
function playersProblem(players) {
  if (players === undefined) return null;
  if (!isObject(players))
    return 'players 要是一个对象：名字对应这个人的 { pending, state, view }，比如 { "小明": { "pending": 50 } }';
  for (const [name, player] of Object.entries(players)) {
    const where = `players 里的“${name}”`;
    if (!isName(name)) return `players 里的名字要是 1–60 个字`;
    if (!isObject(player))
      return `${where}要是一个对象，比如 { "pending": 50 }`;
    const extra = only(
      player,
      ["pending", "state", "view", "param"],
      `${where}`,
    );
    if (extra) return extra;
    if (
      player.pending !== undefined &&
      (!isWhole(player.pending) || player.pending < 0)
    )
      return `${where}的 pending 要是 0 或正整数（分）`;
    if (player.state !== undefined && !writable(player.state))
      return `${where}的 state 要能转成 JSON`;
    if (player.view !== undefined && !writable(player.view))
      return `${where}的 view 要能转成 JSON`;
    const own =
      ownProblem({ state: player.state, view: player.view }, `${where}的 `) ??
      linkProblem(player.param, `${where}的 `);
    if (own) return own;
  }
  return null;
}

const ANSWER_ERRORS = ["timeout", "unreachable", "too-big"];

/**
 * fetch, one test's or one step's (协议第 9 节): the answers this judgment
 * gets, each `{ url, method, status, headers, json | text }`, or
 * `{ url, method, error }` for a request that fails. simulate.json's
 * submissions take the same.
 */
export function fetchProblem(list) {
  if (list === undefined) return null;
  if (!Array.isArray(list)) return "fetch 要是一个数组，每个是一个请求的返回";
  if (list.length > NETWORK_LIMITS.requests)
    return `fetch 最多写 ${NETWORK_LIMITS.requests} 个：一次判定或定时更新最多发 ${NETWORK_LIMITS.requests} 个请求`;
  for (const [index, answer] of list.entries()) {
    const where = `fetch 第 ${index + 1} 个`;
    if (!isObject(answer)) return `${where}要是一个对象`;
    const extra = only(
      answer,
      ["url", "method", "status", "headers", "json", "text", "error"],
      `${where}里`,
    );
    if (extra) return extra;
    if (typeof answer.url !== "string") return `${where}要有 url`;
    try {
      new URL(answer.url);
    } catch {
      return `${where}的 url 不是有效的地址`;
    }
    if (answer.method !== undefined && !NETWORK_METHODS.includes(answer.method))
      return `${where}的 method 要是 ${NETWORK_METHODS.map((method) => `"${method}"`).join(" 或 ")}`;
    if (answer.error !== undefined) {
      if (!ANSWER_ERRORS.includes(answer.error))
        return `${where}的 error 要是 "timeout"（超时）、"unreachable"（连不上）或 "too-big"（返回超过 64 KB）`;
      const more = ["status", "headers", "json", "text"].filter((key) =>
        Object.hasOwn(answer, key),
      );
      if (more.length > 0)
        return `${where}写了 error 就不能写 ${more.join("、")}`;
      continue;
    }
    if (
      answer.status !== undefined &&
      (!isWhole(answer.status) || answer.status < 200 || answer.status > 599)
    )
      return `${where}的 status 要是 200–599 的整数`;
    if (
      answer.headers !== undefined &&
      (!isObject(answer.headers) ||
        Object.values(answer.headers).some(
          (value) => typeof value !== "string",
        ))
    )
      return `${where}的 headers 要是一个对象，值都是字符串`;
    if (Object.hasOwn(answer, "json") && Object.hasOwn(answer, "text"))
      return `${where}的 json 和 text 只能写一个`;
    if (answer.text !== undefined && typeof answer.text !== "string")
      return `${where}的 text 要是字符串`;
    if (Object.hasOwn(answer, "json") && !writable(answer.json))
      return `${where}的 json 要能转成 JSON`;
  }
  return null;
}

/** What a person comes to (protocol 5): expect's own, or one of its people. */
export function partProblem(part, where) {
  if (
    part.pending !== undefined &&
    (!isWhole(part.pending) || part.pending < 0)
  )
    return `${where}pending 要是 0 或正整数（分）`;
  if (
    part.settled !== undefined &&
    part.settled !== null &&
    (!isWhole(part.settled) || part.settled < 0)
  )
    return `${where}settled 要是结算的金额（分），还没结算写 null`;
  const param = linkProblem(part.param, where);
  if (param) return param;
  for (const name of ["state", "view"]) {
    const includes = `${name}Includes`;
    if (part[name] !== undefined && part[includes] !== undefined)
      return `${where}${name} 和 ${includes} 只能写一个`;
    if (part[name] !== undefined && !writable(part[name]))
      return `${where}${name} 要能转成 JSON`;
    if (part[includes] !== undefined && !isObject(part[includes]))
      return `${where}${includes} 要是一个对象（只比写了的键）`;
  }
  return null;
}

/** expect, protocol 5's (docs/multi-prize-design.md §6). */
function ledgerExpectProblem(expect) {
  const old = ["asked", "note"].filter((key) => Object.hasOwn(expect, key));
  if (old.length > 0)
    return `第五版没有 ${old.join("、")}：判定器给的写 add，加上以后的待结算写 pending`;
  const extra = only(
    expect,
    [
      "ok",
      "amount",
      "add",
      "settle",
      "pending",
      "settled",
      "player",
      "playerIncludes",
      "people",
      "message",
      "messageIncludes",
      "state",
      "stateIncludes",
      "view",
      "viewIncludes",
      "announce",
      "end",
    ],
    "expect 里",
  );
  if (extra) return extra;
  if (expect.ok !== undefined && typeof expect.ok !== "boolean")
    return "expect.ok 要是 true 或 false";
  if (expect.ok === false && expect.amount !== undefined)
    return "expect.ok 是 false 时不能写 amount";
  if (
    expect.amount !== undefined &&
    (!isWhole(expect.amount) || expect.amount < 1)
  )
    return "expect.amount 要是正整数（分）";
  if (expect.add !== undefined && !isWhole(expect.add))
    return "expect.add 要是整数（分），可以是负数";
  if (expect.settle !== undefined && typeof expect.settle !== "boolean")
    return "expect.settle 要是 true 或 false";
  const own = partProblem(
    { pending: expect.pending, settled: expect.settled },
    "expect.",
  );
  if (own) return own;
  if (expect.player !== undefined && expect.playerIncludes !== undefined)
    return "expect.player 和 expect.playerIncludes 只能写一个";
  for (const name of ["player", "playerIncludes"]) {
    const value = expect[name];
    if (value === undefined) continue;
    if (!isObject(value))
      return `expect.${name} 要是一个对象，写 state、view、param 里要比的`;
    const more = only(value, ["state", "view", "param"], `expect.${name} 里`);
    if (more) return more;
    if (!writable(value)) return `expect.${name} 要能转成 JSON`;
    const param = linkProblem(value.param, `expect.${name}.`);
    if (param) return param;
  }
  return peopleProblem(expect.people) ?? sharedExpectProblem(expect);
}

/** expect.people: each one's part after it; `more` are keys only a wake()'s has. */
function peopleProblem(people, more = []) {
  if (people === undefined) return null;
  if (!isObject(people))
    return 'expect.people 要是一个对象：名字对应这个人判定后的样子，比如 { "小明": { "pending": 50 } }';
  for (const [name, part] of Object.entries(people)) {
    const where = `expect.people 里的“${name}”`;
    if (!isObject(part)) return `${where}要是一个对象`;
    const extra = only(
      part,
      [
        "pending",
        "settled",
        "state",
        "stateIncludes",
        "view",
        "viewIncludes",
        "param",
        "message",
        ...more,
      ],
      where,
    );
    if (extra) return extra;
    if (part.message !== undefined && typeof part.message !== "string")
      return `${where}的 message 要是字符串`;
    for (const key of ["notify", "last"])
      if (part[key] !== undefined && typeof part[key] !== "boolean")
        return `${where}的 ${key} 要是 true 或 false`;
    const problem = partProblem(part, `${where}的 `);
    if (problem) return problem;
  }
  return null;
}

/** A wake()'s expect (docs/judge-wake-design.md §8; judge.d.ts WakeExpect). */
function wakeExpectProblem(expect) {
  if (!isObject(expect)) return "要有 expect";
  const extra = only(
    expect,
    [
      "state",
      "stateIncludes",
      "view",
      "viewIncludes",
      "end",
      "wakeAt",
      "notices",
      "reveal",
      "people",
    ],
    "定时更新的 expect 里",
  );
  if (extra) return extra;
  if (expect.wakeAt !== undefined && expect.wakeAt !== null) {
    const time = timeProblem(expect.wakeAt, "expect.wakeAt");
    if (time) return `${time}；没有下一次写 null`;
  }
  if (
    expect.notices !== undefined &&
    (!isWhole(expect.notices) ||
      expect.notices < 0 ||
      expect.notices > LIMITS.notices)
  )
    return `expect.notices 要是 0–${LIMITS.notices} 的整数`;
  const reveal =
    expect.reveal === undefined
      ? null
      : revealProblem(expect.reveal, "expect.reveal");
  if (reveal) return reveal;
  return (
    peopleProblem(expect.people, ["notify", "last"]) ??
    sharedExpectProblem(expect)
  );
}

/** expect, one test's or one step's. */
function expectProblem(expect, protocol) {
  if (!isObject(expect)) return "要有 expect";
  if (protocol >= LEDGER_PROTOCOL) return ledgerExpectProblem(expect);
  const extra = only(
    expect,
    [
      "ok",
      "amount",
      "asked",
      "note",
      "message",
      "messageIncludes",
      "state",
      "stateIncludes",
      "view",
      "viewIncludes",
      "announce",
      "end",
    ],
    "expect 里",
  );
  if (extra) return extra;
  if (typeof expect.ok !== "boolean") return "expect.ok 要是 true 或 false";
  if (!expect.ok) {
    const money = ["amount", "asked", "note"].filter((key) =>
      Object.hasOwn(expect, key),
    );
    if (money.length > 0)
      return `expect.ok 是 false 时不能写 ${money.join("、")}`;
  }
  if (
    expect.amount !== undefined &&
    (!isWhole(expect.amount) || expect.amount < 1)
  )
    return "expect.amount 要是正整数（分）";
  if (expect.asked !== undefined && !isWhole(expect.asked))
    return "expect.asked 要是整数（分）";
  if (
    expect.note !== undefined &&
    expect.note !== null &&
    !NOTES.includes(expect.note)
  )
    return 'expect.note 要是 "cap"、"floor"、"last" 或 null';
  return sharedExpectProblem(expect);
}

/** expect's reply, state, view, line in 动态 and end: every protocol's. */
function sharedExpectProblem(expect) {
  if (expect.message !== undefined && expect.messageIncludes !== undefined)
    return "expect.message 和 expect.messageIncludes 只能写一个";
  if (expect.message !== undefined && typeof expect.message !== "string")
    return "expect.message 要是字符串";
  if (
    expect.messageIncludes !== undefined &&
    (typeof expect.messageIncludes !== "string" || !expect.messageIncludes)
  )
    return "expect.messageIncludes 要是不空的字符串";
  if (expect.state !== undefined && expect.stateIncludes !== undefined)
    return "expect.state 和 expect.stateIncludes 只能写一个";
  if (expect.stateIncludes !== undefined && !isObject(expect.stateIncludes))
    return "expect.stateIncludes 要是一个对象（只比写了的键）";
  // 协议第四版: what everyone sees, the line in 动态, the end.
  if (expect.view !== undefined && expect.viewIncludes !== undefined)
    return "expect.view 和 expect.viewIncludes 只能写一个";
  if (
    expect.view !== undefined &&
    expect.view !== null &&
    (!isObject(expect.view) || !writable(expect.view))
  )
    return "expect.view 要是一个对象（summary、data）或 null";
  if (expect.viewIncludes !== undefined && !isObject(expect.viewIncludes))
    return "expect.viewIncludes 要是一个对象（只比写了的键）";
  if (expect.announce !== undefined && typeof expect.announce !== "string")
    return "expect.announce 要是字符串";
  if (expect.end !== undefined && typeof expect.end !== "boolean")
    return "expect.end 要是 true 或 false";
  return null;
}

const raiseProblem = (raise) =>
  raise !== undefined && (!isWhole(raise) || raise < 1)
    ? "raise 要是正整数（分）"
    : null;

/** A step that is a wake() (docs/judge-wake-design.md §8). */
function wakeStepProblem(step) {
  if (step.wake !== true) return "wake 要是 true";
  const given = ["who", "input", "level", "param", "link"].filter((key) =>
    Object.hasOwn(step, key),
  );
  if (given.length > 0) return `定时更新没有提交的人：不写 ${given.join("、")}`;
  return (
    only(step, ["wake", "at", "raise", "fetch", "expect"], "") ??
    timeProblem(step.at, "at") ??
    raiseProblem(step.raise) ??
    fetchProblem(step.fetch) ??
    wakeExpectProblem(step.expect)
  );
}

function stepProblem(step, protocol) {
  if (!isObject(step)) return "要是一个对象";
  if (isWakeStep(step, protocol)) return wakeStepProblem(step);
  const extra = only(
    step,
    [
      "who",
      "input",
      "level",
      "at",
      ...(protocol >= LEDGER_PROTOCOL ? ["raise", "param"] : []),
      "fetch",
      "expect",
    ],
    "",
  );
  if (extra) return extra;
  if (typeof step.who !== "string" || !step.who.trim())
    return "要有 who（谁提交的）";
  if (characters(step.who) > 60) return "who 最多 60 个字";
  return (
    inputProblem(step.input) ??
    (step.level !== undefined && !isLevel(step.level)
      ? "level 要是 0–4 或 null"
      : null) ??
    timeProblem(step.at, "at") ??
    raiseProblem(step.raise) ??
    (step.param === null ? "param 不写就是没有，不用写 null" : null) ??
    linkProblem(step.param, "") ??
    fetchProblem(step.fetch) ??
    expectProblem(step.expect, protocol)
  );
}

const isWakeStep = (step, protocol) =>
  protocol >= LEDGER_PROTOCOL && isObject(step) && Object.hasOwn(step, "wake");

const named = (value, key) =>
  isObject(value) && typeof value[key] === "string" && value[key].trim()
    ? `（${value[key]}）`
    : "";

/** What says where a 红包 stands, never written with setup: true. */
const BEFORE = ["state", "wakeAt", "reveal", "claims", "players"];

/** setup: true, or a waiting wake() and rows shown (docs/judge-wake-design.md §8). */
function startProblem(test) {
  if (test.setup === undefined)
    return (
      timeProblem(test.wakeAt, "wakeAt") ??
      (test.reveal === undefined ? null : revealProblem(test.reveal))
    );
  if (test.setup !== true) return "setup 要是 true，或者不写";
  const given = [
    ...BEFORE.filter((key) => Object.hasOwn(test, key)),
    ...(isObject(test.hongbao) && Object.hasOwn(test.hongbao, "raised")
      ? ["hongbao.raised"]
      : []),
  ];
  return given.length > 0
    ? `写了 setup: true 就是从刚开放开始：不写 ${given.join("、")}`
    : null;
}

/** Whether one test is written the way tests.json says: its problem, or null. */
function shapeProblem(test, protocol) {
  if (!isObject(test)) return "要是一个对象";
  if (typeof test.name !== "string" || !test.name.trim())
    return "要有 name（测试的名字）";
  if (characters(test.name) > 100) return "name 最多 100 个字";
  if (Object.hasOwn(test, "share")) return "share 由 claims 推出来，不能直接写";
  const multi = Object.hasOwn(test, "steps");
  if (multi && Object.hasOwn(test, "input")) return "input 和 steps 只能写一个";
  if (!multi && !Object.hasOwn(test, "input"))
    return "要有 input（一次提交）或 steps（几个人依次提交）";
  if (multi && Object.hasOwn(test, "user"))
    return "多步场景不写 user：每一步的人写在 who 和 level 上";
  if (multi && Object.hasOwn(test, "expect"))
    return "多步场景不写 expect：写在每一步上";
  if (multi && Object.hasOwn(test, "fetch"))
    return "多步场景不写 fetch：写在每一步上";
  // Under param here, whichever name the file has (testUnderParam).
  if (multi && protocol >= LEDGER_PROTOCOL && Object.hasOwn(test, "param"))
    return "多步场景不写 param（旧名字 link）：写在每一步上";
  if (!multi && protocol >= LEDGER_PROTOCOL && Object.hasOwn(test, "wakeAt"))
    return "wakeAt 只写在多步场景上：定时更新是其中一步";
  const extra = only(
    test,
    [
      "name",
      "now",
      "hongbao",
      "claims",
      "state",
      "seed",
      "params",
      ...(protocol >= LEDGER_PROTOCOL ? ["players", "setup", "reveal"] : []),
      ...(multi
        ? ["steps", ...(protocol >= LEDGER_PROTOCOL ? ["wakeAt"] : [])]
        : [
            "input",
            "user",
            ...(protocol >= LEDGER_PROTOCOL ? ["param"] : []),
            "fetch",
            "expect",
          ]),
    ],
    "",
  );
  if (extra) return extra;
  if (test.params !== undefined && !isObject(test.params))
    return "params 要是一个对象（参数的 key 对应填的值）";
  const common =
    timeProblem(test.now, "now") ??
    hongbaoProblem(test.hongbao, protocol) ??
    claimsProblem(test.claims) ??
    playersProblem(test.players) ??
    startProblem(test) ??
    (test.state !== undefined && !writable(test.state)
      ? "state 要能转成 JSON"
      : null) ??
    (test.seed !== undefined &&
    (typeof test.seed !== "string" || !HEX64.test(test.seed))
      ? "seed 要是 64 位小写十六进制"
      : null);
  if (common) return common;
  if (!multi)
    return (
      inputProblem(test.input) ??
      userProblem(test.user) ??
      (test.param === null ? "param 不写就是没有，不用写 null" : null) ??
      linkProblem(test.param, "") ??
      fetchProblem(test.fetch) ??
      expectProblem(test.expect, protocol)
    );
  if (!Array.isArray(test.steps) || test.steps.length === 0)
    return "steps 要是一个数组，至少一步";
  for (const [index, step] of test.steps.entries()) {
    const problem = stepProblem(step, protocol);
    if (problem)
      return `第 ${index + 1} 步${isWakeStep(step, protocol) ? "（定时更新）" : named(step, "who")}：${problem}`;
  }
  return null;
}

/**
 * tests.json, read: `{ tests }`, or `{ problem }` saying what is wrong
 * with the file or which test. Whether each test could happen on the site
 * is runTest's to say: such a test fails, the others still run. Read as
 * `protocol` has it (a 红包's rules: no shares from 5). The tests given back
 * say `param` where the file has its old name, `link`.
 */
export function readTests(text, { protocol = LEDGER_PROTOCOL } = {}) {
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
  if (file.$schema !== undefined && typeof file.$schema !== "string")
    return { problem: "$schema 要是字符串" };
  if (file.params !== undefined && !isObject(file.params))
    return {
      problem: "顶层的 params 要是一个对象（每条测试默认用这一份参数）",
    };
  if (!Array.isArray(file.tests))
    return { problem: "tests 要是一个数组，每条测试是其中一项" };
  if (file.tests.length === 0) return { problem: "至少写一条测试" };
  const names = new Set();
  let judgments = 0;
  // Before protocol 5 there is no link parameter, by either name.
  const tests =
    protocol >= LEDGER_PROTOCOL ? file.tests.map(testUnderParam) : file.tests;
  for (const [index, test] of tests.entries()) {
    const problem = shapeProblem(test, protocol);
    if (problem)
      return {
        problem: `第 ${index + 1} 条测试${named(test, "name")}：${problem}`,
      };
    if (names.has(test.name))
      return { problem: `第 ${index + 1} 条测试：名字“${test.name}”重复了` };
    names.add(test.name);
    judgments +=
      (multiStep(test) ? test.steps.length : 1) + Number(test.setup === true);
  }
  if (judgments > LIMITS.tests)
    return {
      problem: `所有测试加起来最多判定 ${LIMITS.tests} 次（多步的一步算一次${tests.some((test) => test.setup) ? "，setup: true 也算一次" : ""}），现在是 ${judgments} 次`,
    };
  // A test without its own params takes the file's (协议第三版).
  return {
    tests:
      file.params === undefined
        ? tests
        : tests.map((test) =>
            test.params === undefined ? { ...test, params: file.params } : test,
          ),
  };
}

const multiStep = (test) => Array.isArray(test.steps);
/** “第 2 步（小明）”, “第 3 步（定时更新）”. */
export const stepName = (index, step) =>
  `第 ${index + 1} 步（${step.wake ? "定时更新" : step.who}）`;

export const WINDOW =
  "在开放和截止之间（不早于 hongbao.openedAt，早于 hongbao.endsAt）";
export const within = (hongbao, at) =>
  at >= hongbao.openedAt && at < hongbao.endsAt;

/** Why a step cannot be `at` then, after one at `previous` (none yet: undefined). */
export const stepTimeProblem = (hongbao, at, previous) =>
  previous !== undefined && at < previous
    ? "时间早于上一步，要按先后写"
    : !within(hongbao, at)
      ? `这一步的时间要${WINDOW}`
      : null;

/**
 * A number of claims: placeholders, each the even share, up to `until`.
 * Protocol 5's are each about 1 LDC, leaving something in the pool.
 */
export function placeholders(count, hongbao, until, ledger) {
  const each = ledger
    ? Math.min(
        Math.floor(hongbao.total / hongbao.count),
        Math.floor((hongbao.total - 1) / Math.max(1, count)),
      )
    : Math.floor(hongbao.total / hongbao.count);
  // A minute apart, closer when that would start before the opening.
  const gap = Math.min(
    MINUTE,
    Math.floor((until - hongbao.openedAt) / (count + 1)),
  );
  return Array.from({ length: count }, (_, index) => ({
    user: { id: FIRST_PLACEHOLDER + index, username: `claimer${index + 1}` },
    amount: each,
    input: "占位",
    at: until - (count - index) * gap,
  }));
}

export const samePerson = (a, b) => a.id === b.id || a.username === b.username;

/**
 * The claims before the first submission, as the site could have them.
 * Protocol 5 (`ledger`) has no shares: only the pool, which they leave
 * something of, with the players' pending (`held`).
 */
export function claimsInconsistency(
  claims,
  hongbao,
  until,
  multi,
  ledger,
  held,
) {
  for (const [index, claim] of claims.entries()) {
    const where = `已领的第 ${index + 1} 份`;
    if (!ledger && claim.amount < hongbao.minEach)
      return `${where}少于每份至少（${hongbao.minEach}）`;
    if (claim.at < hongbao.openedAt)
      return `${where}早于开放（hongbao.openedAt）`;
    if (claim.at > until) return `${where}晚于${multi ? "第一步" : " now"}`;
    if (index > 0 && claim.at < claims[index - 1].at)
      return `${where}早于第 ${index} 份，要按先后写`;
    const earlier = claims.findIndex(
      (other, before) => before < index && samePerson(other.user, claim.user),
    );
    if (earlier >= 0)
      return `${where}和第 ${earlier + 1} 份是同一个人（${claim.user.username}）`;
  }
  const paid = claims.reduce((sum, claim) => sum + claim.amount, 0);
  if (ledger)
    return paid + held >= hongbao.total
      ? "已领的加上 players 的待结算，要少于总奖池：奖池占满了，红包就结束了"
      : null;
  if (hongbao.total - paid < (hongbao.count - claims.length) * hongbao.minEach)
    return "已领的加起来太多，剩下的不够剩下每份都拿到每份至少";
  return null;
}

/**
 * One test, defaults filled in and held to what can happen on the site
 * (§5 只能写线上可能出现的情况): `{ problem }`, or the 红包 before the first
 * submission and each submission with who makes it, when and what is
 * expected.
 */
function planOf(test, protocol) {
  const multi = multiStep(test);
  const ledger = protocol >= LEDGER_PROTOCOL;
  const now = toMs(test.now) ?? TEST_DEFAULTS.now;
  const hongbao = {
    ...TEST_DEFAULTS.hongbao,
    ...test.hongbao,
    // `setup: true` starts as it opens: that is now.
    openedAt: toMs(test.hongbao?.openedAt) ?? (test.setup ? now : now - HOUR),
    endsAt: toMs(test.hongbao?.endsAt) ?? now + DAY,
  };
  // Protocol 5: no shares; check() and setup() are told n and 0.01.
  if (ledger) {
    hongbao.count = defaultCount(hongbao.total);
    hongbao.minEach = 1;
  }
  const fail = (problem) => ({ problem });
  if (hongbao.minEach * hongbao.count > hongbao.total)
    return fail("总奖池不够每份都拿到每份至少");
  if ((hongbao.raised ?? 0) >= hongbao.total)
    return fail("hongbao.raised 是总奖池里加注来的，要少于 hongbao.total");
  if (hongbao.endsAt <= hongbao.openedAt)
    return fail("hongbao.endsAt 要晚于 hongbao.openedAt");
  // When a wake() is due, null for none waiting: within a minute of either
  // end it would have been moved (wakeTime), so nothing waits there.
  const wakeAt = toMs(test.wakeAt) ?? null;
  if (
    wakeAt !== null &&
    wakeTime(wakeAt, {
      now: hongbao.openedAt,
      endsAt: hongbao.endsAt,
      n: 1,
    }) !== wakeAt
  )
    return fail(
      "wakeAt 要在开放 1 分钟以后、截止 1 分钟以前：线上只会在这段时间里跑",
    );
  // Each step's time; undefined from a wake() with none written until the
  // next that has one, for it runs when it is due (runTest's to say).
  const times = [];
  if (!multi) {
    if (!within(hongbao, now)) return fail(`now 要${WINDOW}`);
    times.push(now);
  } else {
    let latest;
    for (const [index, step] of test.steps.entries()) {
      const before = times[index - 1];
      const at =
        toMs(step.at) ??
        (step.wake
          ? undefined
          : index === 0
            ? now
            : before === undefined
              ? undefined
              : before + MINUTE);
      if (at !== undefined) {
        const problem = stepTimeProblem(hongbao, at, latest);
        if (problem) return fail(`${stepName(index, step)}：${problem}`);
        latest = at;
      }
      times.push(at);
    }
  }
  const start = times[0] ?? wakeAt ?? now;
  // Counted before a number becomes placeholders: "claims": 1e10 is a
  // test that cannot happen, not ten billion records.
  const written =
    typeof test.claims === "number" ? test.claims : (test.claims ?? []).length;
  if (ledger ? written >= hongbao.total : written >= hongbao.count)
    return fail(
      ledger
        ? `claims 写了 ${written} 份，总奖池不够每份至少 0.01 以后还剩一点`
        : `claims 写了 ${written} 份，红包一共 ${hongbao.count} 份，要留至少一份没领`,
    );
  const claims =
    typeof test.claims === "number"
      ? placeholders(test.claims, hongbao, start, ledger)
      : (test.claims ?? []).map((claim) => ({
          user: { id: claim.user.id, username: claim.user.username },
          amount: claim.amount,
          input: claim.input.trim(),
          at: toMs(claim.at),
        }));
  const writtenPlayers = Object.entries(test.players ?? {});
  const held = writtenPlayers.reduce(
    (sum, [, player]) => sum + (player.pending ?? 0),
    0,
  );
  const inconsistent = claimsInconsistency(
    claims,
    hongbao,
    start,
    multi,
    ledger,
    held,
  );
  if (inconsistent) return fail(inconsistent);
  for (const [name] of writtenPlayers)
    if (claims.some((claim) => claim.user.username === name))
      return fail(
        `players 里的“${name}”已经在 claims 里领过了：结算过的人不能再玩`,
      );
  const state = test.state ?? null;
  if (nestsDeeper(state, LIMITS.stateDepth))
    return fail(`state 嵌套超过 ${LIMITS.stateDepth} 层`);
  if (encoder.encode(canonicalJson(state)).length > LIMITS.stateBytes)
    return fail(`state 超过 ${LIMITS.stateBytes / 1024} KB`);
  const plan = {
    hongbao,
    claims,
    state,
    wakeAt,
    reveal: test.reveal ?? null,
    secret: test.seed ?? TEST_SEED,
  };
  // Protocol 5's players, numbered as steps' people are: judged once.
  const taken = new Set(claims.map((claim) => claim.user.id));
  let next = FIRST_PERSON;
  const numbered = () => {
    while (taken.has(next)) next += 1;
    taken.add(next);
    return next;
  };
  const playersWith = (idOf) =>
    writtenPlayers.map(([name, player]) => ({
      user: { id: idOf(name), username: name },
      pending: player.pending ?? 0,
      state: player.state ?? null,
      view: player.view ?? null,
      param: player.param ?? null,
      judged: 1,
    }));
  if (!multi) {
    const user = { ...TEST_DEFAULTS.user, ...test.user };
    if (claims.some((claim) => samePerson(claim.user, user)))
      return fail(`这个人（${user.username}）已经领过了，线上不会交给代码`);
    taken.add(user.id);
    const playing = writtenPlayers.some(([name]) => name === user.username);
    // Among the players, they were judged before.
    if (playing && test.user?.attempts === undefined) user.attempts = 1;
    plan.players = playersWith((name) =>
      name === user.username ? user.id : numbered(),
    );
    return {
      ...plan,
      steps: [
        {
          user,
          input: test.input.trim(),
          at: now,
          ...(test.param !== undefined ? { param: test.param } : {}),
          fetch: test.fetch ?? [],
          expect: test.expect,
        },
      ],
    };
  }
  // The same who is the same person: someone in claims or players by
  // that name, or the next number nobody has.
  const people = new Map(
    claims.map((claim) => [claim.user.username, claim.user.id]),
  );
  plan.players = playersWith((name) => {
    const id = numbered();
    people.set(name, id);
    return id;
  });
  return {
    ...plan,
    steps: test.steps.map((step, index) => {
      if (step.wake)
        return {
          wake: true,
          at: times[index],
          ...(step.raise !== undefined ? { raise: step.raise } : {}),
          fetch: step.fetch ?? [],
          expect: step.expect,
        };
      let id = people.get(step.who);
      if (id === undefined) {
        id = numbered();
        people.set(step.who, id);
      }
      return {
        who: step.who,
        user: {
          id,
          username: step.who,
          level:
            step.level === undefined ? TEST_DEFAULTS.user.level : step.level,
        },
        input: step.input.trim(),
        at: times[index],
        ...(step.raise !== undefined ? { raise: step.raise } : {}),
        ...(step.param !== undefined ? { param: step.param } : {}),
        fetch: step.fetch ?? [],
        expect: step.expect,
      };
    }),
  };
}

/**
 * JSON with every object's keys sorted. Written without recursion: a state
 * nested a few thousand deep is still small enough to be allowed, and a
 * tests.json can nest deeper than the stack goes.
 */
export function canonicalJson(value) {
  let text = "";
  // Last first: [true, text] is written as it is, [false, value] is a value.
  const todo = [[false, value ?? null]];
  while (todo.length > 0) {
    const [raw, item] = todo.pop();
    if (raw) text += item;
    else if (Array.isArray(item)) {
      todo.push([true, "]"]);
      for (let index = item.length - 1; index >= 0; index -= 1) {
        todo.push([false, item[index] ?? null]);
        if (index > 0) todo.push([true, ","]);
      }
      todo.push([true, "["]);
    } else if (isObject(item)) {
      const keys = Object.keys(item)
        .filter((key) => item[key] !== undefined)
        .sort();
      todo.push([true, "}"]);
      for (let index = keys.length - 1; index >= 0; index -= 1) {
        todo.push([false, item[keys[index]]]);
        todo.push([
          true,
          `${index > 0 ? "," : ""}${JSON.stringify(keys[index])}:`,
        ]);
      }
      todo.push([true, "{"]);
    } else text += JSON.stringify(item);
  }
  return text;
}

/** Equal as JSON, whatever the order of keys. */
export function sameJson(left, right) {
  return canonicalJson(left) === canonicalJson(right);
}

/**
 * Where `actual` differs from the keys `expected` names, as paths ("" for
 * the whole), in the order written: objects only by the keys written,
 * anything else whole. Without recursion, as canonicalJson.
 */
function unmatched(expected, actual) {
  const found = [];
  // Last first, so the paths come out in the order written.
  const todo = [{ path: "", want: expected, got: actual }];
  while (todo.length > 0) {
    const { path, want, got, missing } = todo.pop();
    if (missing || (isObject(want) ? !isObject(got) : !sameJson(want, got)))
      found.push(path);
    else if (isObject(want))
      for (const key of Object.keys(want).reverse()) {
        const at = path ? `${path}.${key}` : key;
        todo.push(
          Object.hasOwn(got, key)
            ? { path: at, want: want[key], got: got[key] }
            : { path: at, missing: true },
        );
      }
  }
  return found;
}

const noteText = (note) =>
  note === null ? "null（没拉进范围）" : `"${note}"（${NOTE_WORDS[note]}）`;

/** Where `actual` differs from an Includes object, in words, or none. */
export function includesDifference(name, label, expected, actual) {
  const paths = unmatched(expected, actual);
  if (paths.includes("")) return [`${name} 和 ${label} 不一样`];
  if (paths.length > 0)
    return [`${name} 里的 ${paths.join("、")} 和 ${label} 不一样`];
  return [];
}

export const settledText = (settled) =>
  settled === null || settled === undefined ? "还没结算" : `结算了 ${settled}`;

/**
 * What one person came to against what was expected of them (protocol
 * 5): `part` their pending, settled, state and view after, `what` how they
 * are named ("待结算", "小明的待结算").
 */
export const paramText = (param) => (param === null ? "null" : `“${param}”`);

export function partDifferences(expect, part, who) {
  const found = [];
  if (expect.pending !== undefined && expect.pending !== part.pending)
    found.push(`${who}待结算应该是 ${expect.pending}，实际是 ${part.pending}`);
  if (expect.settled !== undefined && expect.settled !== part.settled)
    found.push(
      `${who}应该${settledText(expect.settled)}，实际${settledText(part.settled)}`,
    );
  if (expect.param !== undefined && expect.param !== (part.param ?? null))
    found.push(
      `${who}param 应该是 ${paramText(expect.param)}，实际是 ${paramText(part.param ?? null)}`,
    );
  for (const name of ["state", "view"]) {
    const includes = `${name}Includes`;
    if (expect[name] !== undefined && !sameJson(expect[name], part[name]))
      found.push(`${who}${name} 和期望的不一样`);
    if (expect[includes] !== undefined)
      found.push(
        ...includesDifference(
          `${who}${name}`,
          includes,
          expect[includes],
          part[name],
        ),
      );
  }
  return found;
}

/**
 * Protocol 5's differences (docs/multi-prize-design.md §6): `actual` is
 * what stepOutcome found — the add and settle written, the one judged's
 * part after, each named person's.
 */
function ledgerDifferences(expect, reading, actual) {
  const found = [];
  if (expect.ok !== undefined && expect.ok !== actual.ok)
    found.push(
      expect.ok
        ? "应该结算并领到钱，实际没有"
        : `不应该领到钱，实际结算领到 ${actual.amount}`,
    );
  else if (expect.amount !== undefined && expect.amount !== actual.amount)
    found.push(
      actual.ok
        ? `应该领到 ${expect.amount}，实际领到 ${actual.amount}`
        : `应该领到 ${expect.amount}，实际没领到`,
    );
  if (expect.add !== undefined && expect.add !== reading.add)
    found.push(`add 应该是 ${expect.add}，实际是 ${reading.add}`);
  if (expect.settle !== undefined && expect.settle !== reading.settle)
    found.push(
      expect.settle
        ? "应该说结算（settle: true），实际没说"
        : "不应该说结算，实际说了 settle: true",
    );
  found.push(
    ...partDifferences(
      { pending: expect.pending, settled: expect.settled },
      actual,
      "",
    ),
  );
  const player = expect.player ?? expect.playerIncludes;
  if (player) {
    const label = expect.player ? "expect.player" : "expect.playerIncludes";
    for (const name of ["state", "view"]) {
      if (!Object.hasOwn(player, name)) continue;
      if (expect.player && !sameJson(player[name], actual.player[name]))
        found.push(`player.${name} 和 ${label}.${name} 不一样`);
      if (expect.playerIncludes)
        found.push(
          ...includesDifference(
            `player.${name}`,
            `${label}.${name}`,
            player[name],
            actual.player[name],
          ),
        );
    }
    if (
      Object.hasOwn(player, "param") &&
      player.param !== (actual.player.param ?? null)
    )
      found.push(
        `player.param 应该是 ${paramText(player.param)}，实际是 ${paramText(actual.player.param ?? null)}`,
      );
  }
  return [...found, ...peopleDifferences(expect.people, actual.people)];
}

/** Where those expect.people names differ from who they are now (peopleOf). */
function peopleDifferences(expected = {}, people) {
  const found = [];
  for (const [name, wanted] of Object.entries(expected)) {
    const part = people?.[name];
    if (!part) {
      found.push(`“${name}”没有在这个红包里玩过`);
      continue;
    }
    found.push(...partDifferences(wanted, part, `“${name}”的`));
    if (wanted.message !== undefined && wanted.message !== (part.message ?? ""))
      found.push(
        `给“${name}”的话应该是“${wanted.message}”，${part.message ? `实际是“${part.message}”` : "实际没有"}`,
      );
    if (wanted.notify !== undefined && wanted.notify !== (part.notify === true))
      found.push(
        wanted.notify
          ? `应该给“${name}”发微通知，实际没写 notify: true`
          : `不应该给“${name}”发微通知，实际写了 notify: true`,
      );
    if (wanted.last !== undefined && wanted.last !== (part.last === true))
      found.push(
        wanted.last
          ? `以后应该不再通知“${name}”，实际没写 last: true`
          : `以后还应该通知“${name}”，实际写了 last: true`,
      );
  }
  return found;
}

export const wakeTimeText = (at) => (at === null ? "没有下一次" : timeText(at));

/** Where a wake() differs from its expect (docs/judge-wake-design.md §8). */
function wakeDifferences(expect, reading, scenario, people) {
  const found = sharedDifferences(
    expect,
    reading,
    scenario.state,
    scenario.view,
    scenario.ended,
  );
  if (expect.wakeAt !== undefined) {
    const wanted = expect.wakeAt === null ? null : toMs(expect.wakeAt);
    const next = scenario.wake?.dueAt ?? null;
    if (wanted !== next)
      found.push(
        `下一次的时间（wakeAt）应该是 ${wakeTimeText(wanted)}，实际是 ${wakeTimeText(next)}`,
      );
  }
  if (expect.notices !== undefined && expect.notices !== scenario.notices)
    found.push(
      `以后新来的人要预留的微通知（notices）应该是 ${expect.notices} 条，实际是 ${scenario.notices} 条`,
    );
  for (const [key, wanted] of Object.entries(expect.reveal ?? {})) {
    const rows = scenario.shown?.[key]?.length ?? 0;
    if (wanted !== rows)
      found.push(`${key} 公开的行数（reveal）应该是 ${wanted}，实际是 ${rows}`);
  }
  return [...found, ...peopleDifferences(expect.people, people)];
}

/** Every way a read answer differs from what was expected (§5 expect). */
function differences(expect, reading, state, view) {
  const found = [];
  if (expect.ok !== reading.ok)
    found.push(expect.ok ? "应该发，实际没发" : "不应该发，实际发了");
  else if (reading.ok) {
    if (expect.amount !== undefined && expect.amount !== reading.paid)
      found.push(
        reading.note === null
          ? `应该发 ${expect.amount}，实际发 ${reading.paid}`
          : `应该发 ${expect.amount}，实际发 ${reading.paid}（代码给的是 ${reading.asked}，${NOTE_WORDS[reading.note]}）`,
      );
    if (expect.asked !== undefined && expect.asked !== reading.asked)
      found.push(`代码应该给 ${expect.asked}，实际给 ${reading.asked}`);
    if (expect.note !== undefined && expect.note !== reading.note)
      found.push(
        `note 应该是 ${noteText(expect.note)}，实际是 ${noteText(reading.note)}`,
      );
  }
  return [...found, ...sharedDifferences(expect, reading, state, view)];
}

/**
 * Where the reply, state, view, line in 动态 and end differ, and fields
 * the protocol does not have: every protocol's. `ended` is whether the
 * 红包 ended with it (protocol 5: by end or with the pool taken).
 */
function sharedDifferences(
  expect,
  reading,
  state,
  view,
  ended = reading.end === true,
) {
  const found = [];
  const message = reading.message ?? "";
  const said = message ? `实际是“${message}”` : "实际没有回复";
  if (expect.message !== undefined && expect.message !== message)
    found.push(`回复应该是“${expect.message}”，${said}`);
  if (
    expect.messageIncludes !== undefined &&
    !message.includes(expect.messageIncludes)
  )
    found.push(`回复应该含“${expect.messageIncludes}”，${said}`);
  if (expect.state !== undefined && !sameJson(expect.state, state))
    found.push("state 和 expect.state 不一样");
  if (expect.stateIncludes !== undefined)
    found.push(
      ...includesDifference(
        "state",
        "expect.stateIncludes",
        expect.stateIncludes,
        state,
      ),
    );
  if (expect.view !== undefined && !sameJson(expect.view, view))
    found.push("view 和 expect.view 不一样");
  if (expect.viewIncludes !== undefined)
    found.push(
      ...includesDifference(
        "view",
        "expect.viewIncludes",
        expect.viewIncludes,
        view,
      ),
    );
  const announce = reading.announce ?? "";
  if (expect.announce !== undefined && expect.announce !== announce)
    found.push(
      `动态应该是“${expect.announce}”，${announce ? `实际是“${announce}”` : "实际没有动态"}`,
    );
  if (expect.end !== undefined && expect.end !== ended)
    found.push(
      expect.end ? "应该结束红包，实际没结束" : "不应该结束红包，实际结束了",
    );
  if (reading.unknown.length > 0)
    found.push(`代码返回了协议以外的字段：${reading.unknown.join("、")}`);
  return found;
}

const REFUSALS = {
  ended: "红包已经结束了，线上不会交给代码",
  claimed: "已经领过了，线上不会交给代码",
  "sold-out": "份已经领完了，线上不会交给代码",
  settled: "已经结算了，线上不会交给代码",
};

export const failureWords = {
  load: "代码加载不了",
  "no-judge": "judge.js 没有导出 judge 函数",
  threw: "代码抛错",
  invalid: "返回不对",
  timeout: "超时",
  memory: "内存超了",
  unavailable: "沙箱暂时不可用",
};

/**
 * What the code asked of the network against the answers the test wrote:
 * a request with no answer, an answer no request used.
 */
export function networkDifferences(answer) {
  const found = [];
  for (const request of answer.requests ?? [])
    if (request.unanswered)
      found.push(`有请求没写返回：${request.method} ${request.url}`);
  for (const unused of answer.unused ?? [])
    found.push(`写了的返回没用上：${unused.method} ${unused.url}`);
  return found;
}

/**
 * Protocol 5: each person by name, as they are after a judgment or a
 * wake() — those settled before the test as claims have them — and what
 * `others`, whose moves these are, told those it named.
 */
function peopleOf(scenario, others) {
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
    };
  for (const { username, message, notify, last } of others) {
    if (message !== undefined) people[username].message = message;
    if (notify) people[username].notify = true;
    if (last) people[username].last = true;
  }
  return people;
}

/** `reveal` as it stands, for `actual`: none when nothing is shown early. */
const shownNow = ({ shown }) => (shown ? { reveal: shownCounts(shown) } : {});

/** What a protocol 5 judgment came to (stepOutcome's `actual`). */
function ledgerActual(scenario, judged) {
  const { reading, submission, ledger } = judged;
  const self = scenario.people.get(submission.user.id);
  const settledNow = ledger.settled.find(
    (settled) => settled.id === submission.user.id,
  );
  const ok = settledNow !== undefined && settledNow.amount > 0;
  const others = ledger.moves.slice(1).map((move) => {
    const settled = ledger.settled.find((person) => person.id === move.id);
    return {
      who: move.username,
      ...(settled ? { settled: settled.amount } : { pending: move.after }),
      ...(move.message !== undefined ? { message: move.message } : {}),
    };
  });
  return {
    ok,
    ...(ok ? { amount: settledNow.amount } : {}),
    add: reading.add,
    settle: reading.settle,
    pending: self.pending,
    settled: self.settled,
    player: {
      state: self.state,
      view: self.view,
      ...(self.param !== null ? { param: self.param } : {}),
    },
    ...(others.length > 0 ? { others } : {}),
    ...(reading.message !== undefined ? { message: reading.message } : {}),
    state: scenario.state,
    ...(scenario.view !== null ? { view: scenario.view } : {}),
    ...(reading.announce !== undefined ? { announce: reading.announce } : {}),
    ...(scenario.ended ? { end: true } : {}),
    ...shownNow(scenario),
  };
}

/** What the sandbox or its answer went wrong with, or null when it read well. */
function failedOutcome({ answer, ms, reading }, logs) {
  if ("failure" in answer)
    return {
      passed: false,
      problem: `${failureWords[answer.failure] ?? "出错"}：${answer.detail}`,
      ms,
      ...logs,
      failure: { kind: answer.failure, detail: answer.detail },
    };
  if ("error" in reading)
    return {
      passed: false,
      problem: `返回不对：${reading.error.detail}`,
      ms,
      ...logs,
    };
  return null;
}

/** One wake() of a test, as it went (wakeNext's result): stepOutcome's. */
function wakeOutcome(step, ran, scenario) {
  const { reading, answer, ms, ledger } = ran;
  const logs = answer.logs?.length ? { logs: answer.logs } : {};
  const failed = failedOutcome(ran, logs);
  if (failed) return failed;
  const people = peopleOf(scenario, ledger.moves);
  // Those it wrote to or settled, named as expect.people names them.
  const touched = new Set(
    [...ledger.moves, ...ledger.settled].map((move) => move.username),
  );
  const found = [
    ...wakeDifferences(step.expect, reading, scenario, people),
    ...networkDifferences(answer),
  ];
  return {
    passed: found.length === 0,
    ...(found.length > 0 ? { problem: found.join("；") } : {}),
    actual: {
      state: scenario.state,
      ...(scenario.view !== null ? { view: scenario.view } : {}),
      ...(scenario.ended ? { end: true } : {}),
      wakeAt: scenario.wake ? timeText(scenario.wake.dueAt) : null,
      notices: scenario.notices,
      ...shownNow(scenario),
      ...(touched.size > 0
        ? {
            people: Object.fromEntries(
              [...touched].map((name) => {
                const { pending, settled, message, notify, last } =
                  people[name];
                return [
                  name,
                  {
                    pending,
                    settled,
                    ...(message !== undefined ? { message } : {}),
                    ...(notify ? { notify } : {}),
                    ...(last ? { last } : {}),
                  },
                ];
              }),
            ),
          }
        : {}),
    },
    ms,
    ...logs,
  };
}

/** Why there is no wake() to run at this step, in words. */
function noWake(scenario, test) {
  if (scenario.ended) return "红包已经结束了，不会再定时更新";
  if (scenario.wakes === 0 && !test.setup)
    return "没有在等的定时更新：测试上写 wakeAt（之前定下的时间），或者写 setup: true 从开放开始";
  return `没有在等的定时更新：${scenario.wakes > 0 ? "上一次 wake" : "setup"} 没有写 wakeAt，或者那时离截止已经不到 2 分钟`;
}

/**
 * One submission of a test, as it went (judgeNext's result), on
 * `scenario` as it is after it.
 */
function stepOutcome(step, judged, scenario) {
  if ("refused" in judged)
    return {
      passed: false,
      problem: REFUSALS[judged.refused],
      ms: 0,
    };
  const { answer, ms, reading, submission } = judged;
  const logs = answer.logs?.length ? { logs: answer.logs } : {};
  const failed = failedOutcome(judged, logs);
  if (failed) return failed;
  if (judged.ledger) {
    const actual = ledgerActual(scenario, judged);
    const found = [
      ...ledgerDifferences(step.expect, reading, {
        ...actual,
        people: peopleOf(scenario, judged.ledger.moves.slice(1)),
      }),
      ...sharedDifferences(
        step.expect,
        reading,
        actual.state,
        scenario.view,
        scenario.ended,
      ),
      ...networkDifferences(answer),
    ];
    return {
      passed: found.length === 0,
      ...(found.length > 0 ? { problem: found.join("；") } : {}),
      actual,
      ms,
      ...logs,
    };
  }
  const { view } = scenario;
  const state = reading.state.keep ? submission.state : reading.state.value;
  const actual = {
    ok: reading.ok,
    ...(reading.ok
      ? { amount: reading.paid, asked: reading.asked, note: reading.note }
      : {}),
    ...(reading.message !== undefined ? { message: reading.message } : {}),
    state,
    ...(view !== null ? { view } : {}),
    ...(reading.announce !== undefined ? { announce: reading.announce } : {}),
    ...(reading.end ? { end: true } : {}),
  };
  const found = [
    ...differences(step.expect, reading, state, view),
    ...networkDifferences(answer),
  ];
  return {
    passed: found.length === 0,
    ...(found.length > 0 ? { problem: found.join("；") } : {}),
    actual,
    ms,
    ...logs,
  };
}

/**
 * One test, run: `run(submission, seeds, answers)` is the sandbox,
 * answering `{ verdict, logs? }` or `{ failure, detail, logs? }`, with
 * `requests` and `unused` when it answered fetch() from `answers` (the
 * test's or step's `fetch`). A test that could
 * not happen on the site fails before the code runs; steps stop at the
 * first that fails. The result says whether it passed and, if not, why
 * (a step's problem names the step and who), what the code answered and
 * paid (`actual`), the time all its judgments took, each step for a
 * multi-step test, and `failure` when the sandbox failed (so the site can
 * stop on code that will not load). With `twice`, everything the code
 * judged is judged again in the same order: `unstable` when an answer
 * differs, true randomness that no replay can match.
 *
 * `setup` and `wake` run what judge.js exports by those names, given only
 * when it does (docs/judge-wake-design.md §8): a test that starts from the
 * opening, and steps that run by themselves. `namesWakeAt`, that its source
 * has the word (imports.mjs), makes setup() run for a code without wake(),
 * so one that asks for a wake() nobody can run passes no test.
 */
export async function runTest(
  test,
  run,
  {
    twice = false,
    params: declared,
    check,
    protocol = LEDGER_PROTOCOL,
    points = false,
    raise = false,
    setup,
    wake,
    namesWakeAt = false,
  } = {},
) {
  const plan = planOf(test, protocol);
  if ("problem" in plan) return { passed: false, problem: plan.problem, ms: 0 };
  // 三方积分 (hb's docs/third-party-points-design.md §10): only a judge
  // that declares meta.points opens one.
  if (plan.hongbao.points && !points)
    return {
      passed: false,
      problem:
        "hongbao.points（三方积分红包）只能用在 meta 里写了 points: true 的判定器上",
      ms: 0,
    };
  const fail = (problem) => ({ passed: false, problem, ms: 0 });
  // 加注 (hb's docs/raise-design.md §10): only on a 🐟额红包 of a judge that
  // declares meta.raise.
  if (plan.hongbao.raised || plan.steps.some((step) => step.raise)) {
    if (!raise)
      return fail(
        "加注（hongbao.raised、步骤的 raise）只能用在 meta 里写了 raise: true 的判定器上",
      );
    if (plan.hongbao.points) return fail("三方积分红包不能加注");
  }
  // 协议第三版: the params it is judged with, as the site would take them
  // from a sender, and as check() would let them through.
  let params;
  if (declared !== undefined) {
    const read = paramValues(declared, test.params);
    if ("problems" in read) {
      const [first] = read.problems;
      return fail(
        `params${first.key ? ` 的 ${first.key}` : ""}：${first.message}`,
      );
    }
    params = read.values;
    if (check) {
      const { title, total, count, minEach, openedAt, endsAt } = plan.hongbao;
      const checked = await check(params, {
        title,
        total,
        count,
        minEach,
        openedAt,
        endsAt,
        ...unitFieldsOf(plan.hongbao.points),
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
  }
  if (test.setup && !setup)
    return fail("setup: true 只能用在导出了 setup 的判定器上");
  /** Everything the code answered, and how to ask it again (`twice`). */
  const asked = [];
  let opened = null;
  /** What `reveal` shows of the params (§7.1): `{ shown }` or `{ error }`. */
  const showing = (reveal) =>
    revealRows(declared ?? [], params ?? {}, null, reveal);
  if (setup && (test.setup || (namesWakeAt && !wake))) {
    const { title, total, count, minEach, openedAt, endsAt } = plan.hongbao;
    const open = () =>
      setup(
        params ?? {},
        {
          title,
          total,
          count,
          minEach,
          openedAt,
          endsAt,
          ...unitFieldsOf(plan.hongbao.points),
        },
        { now: openedAt, seed: setupSeed(TEST_HONGBAO_ID, plan.secret) },
      );
    let answer = await open();
    // Naming a param reveal may not is the answer's own error.
    const wrong = "failure" in answer ? null : showing(answer.reveal).error;
    if (wrong)
      answer = { ...answer, failure: "invalid", detail: `setup 的 ${wrong}` };
    const failed = "failure" in answer;
    if (!failed && !wake && answer.wakeAt !== null)
      return fail(
        "setup 写了 wakeAt，judge.js 却没有导出 wake：到了时间没有可跑的。加上 export function wake(input, tools)",
      );
    if (test.setup) {
      const logs = answer.logs?.length ? { logs: answer.logs } : {};
      if (failed)
        return {
          ...fail(
            `setup 出错：${failureWords[answer.failure] ?? "出错"}：${answer.detail}`,
          ),
          ...logs,
          failure: { kind: answer.failure, detail: answer.detail },
        };
      if (answer.unknown.length > 0)
        return {
          ...fail(`setup 返回了协议以外的字段：${answer.unknown.join("、")}`),
          ...logs,
        };
      opened = answer;
      const said = ({ state, view, wakeAt, notices, reveal }) => ({
        state,
        view,
        wakeAt,
        notices,
        reveal,
      });
      asked.push({
        answer: said(answer),
        again: async () => {
          const second = await open();
          return "failure" in second ? null : { answer: said(second) };
        },
      });
    }
  }
  if (!wake && (plan.wakeAt !== null || plan.steps.some((step) => step.wake)))
    return fail(
      "定时更新（测试的 wakeAt、wake 的步骤）只能用在导出了 wake 的判定器上",
    );
  const { shown, error } = showing(opened ? opened.reveal : plan.reveal);
  if (error) return fail(error);
  const scenario = startScenario({
    hongbao: plan.hongbao,
    claims: plan.claims,
    players: plan.players,
    state: plan.state,
    hongbaoId: TEST_HONGBAO_ID,
    secret: plan.secret,
    ...(params !== undefined ? { params } : {}),
    protocol,
    declared: declared ?? [],
    shown,
    wakeAt: plan.wakeAt,
    ...(opened
      ? {
          ...(opened.state.keep ? {} : { state: opened.state.value }),
          ...(opened.view.keep ? {} : { view: opened.view.value }),
          wakeAt: opened.wakeAt,
          notices: opened.notices,
        }
      : {}),
  });
  const refuse = (problem) => ({ passed: false, problem, ms: 0 });
  /** The wake() waiting, run when it is due or later. */
  const wakeStep = async (step, previous) => {
    const due = scenario.wake?.dueAt;
    if (due === undefined) return refuse(noWake(scenario, test));
    const at = step.at ?? due;
    const problem =
      at < due
        ? `早于定的时间（${timeText(due)}）：线上只会晚，不会早`
        : stepTimeProblem(plan.hongbao, at, previous);
    if (problem) return { at, ...refuse(problem) };
    if (step.raise) raiseScenario(scenario, step.raise);
    const settled = scenario.claims.length;
    const { fetch } = step;
    const ran = await wakeNext(scenario, { at, fetch }, wake);
    if ("answer" in ran.answer)
      asked.push({
        answer: ran.answer.answer,
        again: async () => {
          const second = await wake(
            ran.input,
            { seed: ran.seed, settled },
            fetch,
          );
          return "failure" in second ? null : { answer: second.answer };
        },
      });
    return { at, ...wakeOutcome(step, ran, scenario) };
  };
  /** One submission, a minute after the step before it unless it says when. */
  const submitStep = async (step, previous) => {
    const at = step.at ?? previous + MINUTE;
    const due = scenario.wake?.dueAt;
    const problem =
      stepTimeProblem(plan.hongbao, at, previous) ??
      (due !== undefined && at >= due
        ? `这时已经到了定时更新的时间（${timeText(due)}），线上会先跑它：前面先写一步 { "wake": true }`
        : null);
    if (problem) return { at, ...refuse(problem) };
    if (step.raise && !scenario.ended) raiseScenario(scenario, step.raise);
    const judged = await judgeNext(scenario, { ...step, at }, run);
    if ("answer" in judged && "verdict" in judged.answer)
      asked.push({
        answer: judged.answer.verdict,
        again: async () => {
          const second = await run(judged.submission, judged.seeds, step.fetch);
          return "failure" in second ? null : { answer: second.verdict };
        },
      });
    return { at, ...stepOutcome(step, judged, scenario) };
  };
  const steps = [];
  let ms = 0;
  let failure;
  let previous;
  for (const step of plan.steps) {
    const { failure: failed, ...outcome } = await (step.wake
      ? wakeStep(step, previous)
      : submitStep(step, previous));
    ms += outcome.ms;
    failure = failed;
    previous = outcome.at;
    steps.push({
      ...(step.wake
        ? { wake: true }
        : {
            ...(step.who !== undefined ? { who: step.who } : {}),
            input: step.input,
          }),
      ...outcome,
    });
    if (!outcome.passed) break;
  }
  let unstable = false;
  if (twice && !failure)
    for (const first of asked) {
      const second = await first.again();
      if (!second) break;
      if (!sameJson(first.answer, second.answer)) {
        unstable = true;
        break;
      }
    }
  // Steps stop at the first that fails: the last one says how it went.
  const last = steps.at(-1);
  const extra = {
    ...(failure ? { failure } : {}),
    ...(unstable ? { unstable: true } : {}),
  };
  if (!multiStep(test)) {
    const { input: _input, at: _at, ...single } = last;
    return { ...single, ...extra };
  }
  return {
    passed: last.passed,
    ...(last.problem
      ? { problem: `${stepName(steps.length - 1, last)}：${last.problem}` }
      : {}),
    ...(last.actual ? { actual: last.actual } : {}),
    ms,
    steps,
    ...extra,
  };
}
