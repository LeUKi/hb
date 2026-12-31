// simulate.json (协议第 5 节): a 红包, the params it was sent with (协议第三
// 版) and the submissions made to it, in
// order, each written like a step of a multi-step test in tests.json (with
// the answers its requests get, `fetch`), only without expect; `wakes`, the
// answers each 定时更新's requests get, the first one's first. Unlike a
// step, someone already settled or a submission after the 红包 ended is no
// mistake here: npm run simulate says 已结算 or 已结束, as the site would
// turn them away. The 红包 and the times follow tests.json's rules and
// defaults (runtime/testing.mjs): a pool, no shares (protocol 5). Of a
// judge.js written with hooks it has `steps` in place of both, each written
// like a test's there.
import {
  bothNames,
  defaultCount,
  fetchProblem,
  hookStepName,
  hookStepProblem,
  LIMITS,
  LINK,
  pointsProblem,
  TEST_DEFAULTS,
  TEST_SEED,
  underParam,
} from "../../runtime/index.mjs";

const MINUTE = 60_000;
const HOUR = 3_600_000;
const DAY = 86_400_000;
/** People are numbered as they first appear, as in tests.json's steps. */
const FIRST_PERSON = 10001;
const HEX64 = /^[0-9a-f]{64}$/;
const ISO_WITH_ZONE =
  /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d{1,3})?)?(?:Z|[+-]\d{2}:\d{2})$/;
const TIME_WORDS =
  "要是毫秒（整数）或带时区的 ISO 时间，比如 2026-10-24T12:00:00+08:00";

const isObject = (value) =>
  value !== null && typeof value === "object" && !Array.isArray(value);
const characters = (text) => [...text].length;
const isTime = (value) =>
  typeof value === "number"
    ? Number.isSafeInteger(value)
    : typeof value === "string" &&
      ISO_WITH_ZONE.test(value) &&
      Number.isFinite(Date.parse(value));
const toMs = (value) =>
  value === undefined
    ? undefined
    : typeof value === "number"
      ? value
      : Date.parse(value);

function extraKey(value, keys, where) {
  const extra = Object.keys(value).filter((key) => !keys.includes(key));
  return extra.length > 0 ? `${where}没有 ${extra.join("、")} 这一项` : null;
}

function timeProblem(value, label) {
  return value !== undefined && !isTime(value)
    ? `${label} ${TIME_WORDS}`
    : null;
}

function hongbaoProblem(hongbao) {
  if (hongbao === undefined) return null;
  if (!isObject(hongbao)) return "hongbao 要是一个对象";
  const shares = ["count", "minEach"].filter((key) =>
    Object.hasOwn(hongbao, key),
  );
  if (shares.length > 0)
    return `第五版没有份数和每份至少，只有总奖池：去掉 ${shares.map((key) => `hongbao.${key}`).join("、")}`;
  const extra = extraKey(
    hongbao,
    ["title", "total", "openedAt", "endsAt", "points"],
    "hongbao 里",
  );
  if (extra) return extra;
  const points = pointsProblem(hongbao.points);
  if (points) return points;
  const { title } = hongbao;
  if (
    title !== undefined &&
    (typeof title !== "string" || !title.trim() || characters(title) > 100)
  )
    return "hongbao.title 要是 1–100 个字";
  if (
    hongbao.total !== undefined &&
    (!Number.isSafeInteger(hongbao.total) || hongbao.total < 1)
  )
    return "hongbao.total 要是正整数";
  return (
    timeProblem(hongbao.openedAt, "hongbao.openedAt") ??
    timeProblem(hongbao.endsAt, "hongbao.endsAt")
  );
}

function submissionProblem(item) {
  if (!isObject(item)) return "要是一个对象";
  const extra =
    bothNames(item, "") ??
    extraKey(item, ["who", "input", "level", "at", "param", "fetch"], "");
  if (extra) return extra;
  if (typeof item.who !== "string" || !item.who.trim())
    return "要有 who（谁提交的）";
  if (characters(item.who) > 60) return "who 最多 60 个字";
  if (typeof item.input !== "string") return "input 要是字符串";
  const input = item.input.trim();
  if (/[\r\n]/.test(input)) return "input 只能是一行";
  if (characters(input) < 1 || characters(input) > LIMITS.inputCharacters)
    return `input 要是 1–${LIMITS.inputCharacters} 个字`;
  if (item.level !== undefined && ![0, 1, 2, 3, 4, null].includes(item.level))
    return "level 要是 0–4 或 null";
  if (
    item.param !== undefined &&
    (typeof item.param !== "string" || !LINK.test(item.param))
  )
    return "param 要是 1–64 个字母、数字、- 或 _";
  return timeProblem(item.at, "at") ?? fetchProblem(item.fetch);
}

function wakeProblem(item) {
  if (!isObject(item)) return "要是一个对象";
  return extraKey(item, ["fetch"], "") ?? fetchProblem(item.fetch);
}

const named = (item) =>
  isObject(item) && typeof item.who === "string" && item.who.trim()
    ? `（${item.who}）`
    : "";

/** The file as JSON with only `keys` in it: `{ data }` or `{ problem }`. */
function readFile(text, file, keys, first) {
  let data;
  try {
    data = JSON.parse(text);
  } catch (error) {
    return { problem: `${file} 不是有效的 JSON：${error.message}` };
  }
  if (!isObject(data))
    return {
      problem: `${file} 要是一个对象，提交写在它的 ${first} 里：{ "${first}": [ … ] }`,
    };
  const problem =
    extraKey(
      data,
      ["$schema", "now", "hongbao", "seed", "params", ...keys],
      `${file} 里`,
    ) ??
    (data.$schema !== undefined && typeof data.$schema !== "string"
      ? "$schema 要是字符串"
      : null) ??
    (data.params !== undefined && !isObject(data.params)
      ? "params 要是一个对象（参数的 key 对应填的值）"
      : null) ??
    timeProblem(data.now, "now") ??
    hongbaoProblem(data.hongbao) ??
    (data.seed !== undefined &&
    (typeof data.seed !== "string" || !HEX64.test(data.seed))
      ? "seed 要是 64 位小写十六进制"
      : null);
  return problem ? { problem } : { data };
}

/** The params written in it, before it is read for what judge.js exports. */
export function paramsIn(text) {
  try {
    const { params } = JSON.parse(text);
    return isObject(params) ? params : {};
  } catch {
    return {};
  }
}

/** The 红包 of the file, its defaults filled in; `opens`, when by default. */
function hongbaoOf(data, now, opens) {
  return {
    ...TEST_DEFAULTS.hongbao,
    ...data.hongbao,
    openedAt: toMs(data.hongbao?.openedAt) ?? opens,
    endsAt: toMs(data.hongbao?.endsAt) ?? now + DAY,
  };
}
const ENDS_LATER = "hongbao.endsAt 要晚于 hongbao.openedAt";
const BETWEEN =
  "时间要在开放和截止之间（不早于 hongbao.openedAt，早于 hongbao.endsAt）";

/** Who each name is, numbered as they first appear. */
function peopleOf() {
  const people = new Map();
  return (who, level) => {
    if (!people.has(who)) people.set(who, FIRST_PERSON + people.size);
    return {
      id: people.get(who),
      username: who,
      level: level === undefined ? TEST_DEFAULTS.user.level : level,
    };
  };
}

/**
 * simulate.json, read: `{ plan }` with the 红包 (defaults filled in), the
 * seed and each submission with who, the user they are and when; or
 * `{ problem }`. `file` names the file in what is said.
 */
export function readSimulation(text, file = "simulate.json") {
  const read = readFile(text, file, ["submissions", "wakes"], "submissions");
  if ("problem" in read) return read;
  const { data } = read;
  const fail = (problem) => ({ problem });
  if (!Array.isArray(data.submissions) || data.submissions.length === 0)
    return fail("submissions 要是一个数组，至少一次提交");
  // `link`, the old name of a submission's `param`, is read as it.
  const written = data.submissions.map(underParam);
  for (const [index, item] of written.entries()) {
    const problem = submissionProblem(item);
    if (problem)
      return fail(`第 ${index + 1} 次提交${named(item)}：${problem}`);
  }

  if (data.wakes !== undefined && !Array.isArray(data.wakes))
    return fail(
      'wakes 要是一个数组，按先后写每次定时更新的返回：[ { "fetch": [ … ] } ]',
    );
  for (const [index, item] of (data.wakes ?? []).entries()) {
    const problem = wakeProblem(item);
    if (problem) return fail(`wakes 第 ${index + 1} 项：${problem}`);
  }

  const now = toMs(data.now) ?? TEST_DEFAULTS.now;
  const hongbao = hongbaoOf(data, now, now - HOUR);
  // check() and setup() are told n and 0.01 (protocol 5).
  hongbao.count = defaultCount(hongbao.total);
  hongbao.minEach = 1;
  if (hongbao.endsAt <= hongbao.openedAt) return fail(ENDS_LATER);
  const personOf = peopleOf();
  const submissions = [];
  for (const [index, item] of written.entries()) {
    const at =
      toMs(item.at) ?? (index === 0 ? now : submissions[index - 1].at + MINUTE);
    const where = `第 ${index + 1} 次提交${named(item)}`;
    if (index > 0 && at < submissions[index - 1].at)
      return fail(`${where}：时间早于上一次，要按先后写`);
    if (at < hongbao.openedAt || at >= hongbao.endsAt)
      return fail(`${where}：${BETWEEN}`);
    submissions.push({
      who: item.who,
      user: personOf(item.who, item.level),
      input: item.input.trim(),
      at,
      ...(item.param !== undefined ? { param: item.param } : {}),
      fetch: item.fetch ?? [],
    });
  }
  return {
    plan: {
      now,
      hongbao,
      seed: data.seed ?? TEST_SEED,
      // Checked against judge.js's params once it is loaded.
      params: data.params ?? {},
      submissions,
      /** The nth 定时更新's answers, from 1. */
      wakeFetch: (n) => data.wakes?.[n - 1]?.fetch ?? [],
    },
  };
}

/**
 * The same of a judge.js written with hooks, `names` those it exports: its
 * `steps`, each with its hook, who does it (`user`) and `at`. A timer comes
 * due by itself between them; written as a step, it has its answers there.
 */
export function readHookSimulation(text, names, file = "simulate.json") {
  const read = readFile(text, file, ["steps", "submissions", "wakes"], "steps");
  if ("problem" in read) return read;
  const { data } = read;
  const fail = (problem) => ({ problem });
  if (data.submissions !== undefined || data.wakes !== undefined)
    return fail(
      '用事件处理函数写的判定器，这里不写 submissions 和 wakes，都写成 steps：{ "steps": [{ "hook": "onUserJoin", "who": "小明" }, { "who": "小明", "input": "50" }] }',
    );
  if (!Array.isArray(data.steps) || data.steps.length === 0)
    return fail("steps 要是一个数组，至少一步");
  const now = toMs(data.now) ?? TEST_DEFAULTS.now;
  // From the opening on: what a timer waits for starts there.
  const hongbao = hongbaoOf(data, now, now);
  if (hongbao.endsAt <= hongbao.openedAt) return fail(ENDS_LATER);
  const personOf = peopleOf();
  const steps = [];
  let last = hongbao.openedAt;
  let ending = false;
  for (const [index, item] of data.steps.entries()) {
    const name = isObject(item)
      ? hookStepName(index, item)
      : `第 ${index + 1} 步`;
    const problem = hookStepProblem(item, names);
    if (problem) return fail(`${name}：${problem}`);
    const { hook = "onUserSubmit", who, level, ...rest } = item;
    const ends = hook === "onHongbaoEnd";
    const timer = hook === "onUserTimer" || hook === "onHongbaoTimer";
    if (ending && !ends) return fail(`${name}：红包已经结束了`);
    const written = toMs(item.at);
    if (written !== undefined && written < last)
      return fail(`${name}：时间早于上一步，要按先后写`);
    if (ends && !ending && item.reason !== "sender" && written < hongbao.endsAt)
      return fail(
        `${name}：早于截止时间，红包作者提前结束的写 reason: "sender"`,
      );
    // When a timer comes, and the end by its deadline, is not the file's to say.
    const at =
      written ??
      (timer || (ends && item.reason !== "sender") || ending
        ? undefined
        : last + MINUTE);
    if (at !== undefined) {
      if (!ends && (at < hongbao.openedAt || at >= hongbao.endsAt))
        return fail(`${name}：${BETWEEN}`);
      last = at;
    }
    ending ||= ends;
    steps.push({
      ...rest,
      hook,
      at,
      ...(who === undefined ? {} : { who, user: personOf(who, level) }),
      ...(item.raises
        ? {
            raises: item.raises.map((one) => {
              const { id, username } = personOf(one.who);
              return { id, username, amount: one.amount };
            }),
          }
        : {}),
    });
  }
  return {
    plan: {
      now,
      hongbao,
      seed: data.seed ?? TEST_SEED,
      params: data.params ?? {},
      steps,
    },
  };
}
