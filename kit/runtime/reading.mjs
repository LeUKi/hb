// The parts an answer is made of, read one by one (协议第 4.2 节): a line of
// text, a JSON value, state, view, an add, a link parameter. Both styles of
// judge.js are read with these — judge(), wake() and setup() in verdict.mjs,
// the hooks in hooks.mjs (docs/judge-hooks-design.md §2) — and what they say
// of a wrong one is the same, word for word: 红包 already sent are held to it
// (scripts/judge-golden.ts).

export const LIMITS = Object.freeze({
  codeBytes: 256 * 1024,
  stateBytes: 64 * 1024,
  /**
   * How deep state may nest. JSON.stringify recurses, and how deep it gets
   * depends on the machine's stack: past this, every machine refuses it.
   */
  stateDepth: 100,
  messageCharacters: 100,
  /** view.summary, said by the site itself (protocol 4). */
  summaryCharacters: 200,
  /** view.data, for the 附带网页 (protocol 4). */
  viewBytes: 16 * 1024,
  /** One line in 动态 (protocol 4). */
  announceCharacters: 100,
  /** player.state, each person's own (protocol 5). */
  playerStateBytes: 4 * 1024,
  /** player.view.data, for that person's 附带网页 (protocol 5). */
  playerViewBytes: 4 * 1024,
  /** People one judgment writes to besides the one judged (protocol 5). */
  others: 10,
  /** People one wake() writes to, and each one's message (judge-wake §1). */
  wakeOthers: 500,
  wakeMessageCharacters: 200,
  /** wake()s one 红包 runs (§2.1): its state is kept with each. */
  wakes: 500,
  /** wake()'s whole answer as JSON. */
  wakeBytes: 1024 * 1024,
  /** 微通知 a newcomer may be asked to set aside (judge-wake §4). */
  notices: 20,
  inputCharacters: 200,
  promptCharacters: 40,
  tests: 200,
});

/**
 * 链接参数 (hb's docs/liebian-design.md §1): what a 红包 link carries after
 * `?p=`, given to the code as `submission.param` and written by it as a
 * person's `param`. Only these characters: nothing in it needs escaping.
 * Its name was `link` until 2026-12-22: code written before still reads
 * and writes that (givenParam, readParam).
 */
export const LINK = /^[A-Za-z0-9_-]{1,64}$/;

/** A link parameter as the site takes it: the string, or null for none. */
export const linkOf = (value) =>
  typeof value === "string" && LINK.test(value) ? value : null;

const encoder = new TextEncoder();

/**
 * Whether a value nests arrays and objects more than `limit` deep (a bare
 * value is 0 deep, `[]` and `{}` 1), found without recursion; a value that
 * refers to itself is too deep.
 */
export function nestsDeeper(value, limit) {
  const stack = [[value, 0]];
  while (stack.length > 0) {
    const [item, depth] = stack.pop();
    if (item === null || typeof item !== "object") continue;
    if (depth >= limit) return true;
    for (const child of Array.isArray(item) ? item : Object.values(item))
      stack.push([child, depth + 1]);
  }
  return false;
}

/** Control characters that are no whitespace: nobody sees them. */
// biome-ignore lint/suspicious/noControlCharactersInRegex: what it is for.
const UNSEEN = /[\0-\x08\x0e-\x1f\x7f]/g;

/**
 * One line of text: whitespace runs made one space, ends trimmed, control
 * characters dropped (the site's database counts a text up to its first
 * NUL, and would refuse the whole answer), "" none.
 */
export function line(raw, name, limit) {
  if (typeof raw !== "string") return { error: `${name} 要是字符串` };
  const text = raw.replace(UNSEEN, "").replace(/\s+/g, " ").trim();
  if ([...text].length > limit) return { error: `${name} 超过 ${limit} 个字` };
  return { value: text === "" ? undefined : text };
}

/** A JSON value within `bytes` and the depth state has: `{ value }` or `{ error }`. */
export function json(raw, name, bytes) {
  if (nestsDeeper(raw, LIMITS.stateDepth))
    return { error: `${name} 嵌套超过 ${LIMITS.stateDepth} 层` };
  let text;
  try {
    text = JSON.stringify(raw);
  } catch {
    return { error: `${name} 转不成 JSON` };
  }
  if (text === undefined) return { error: `${name} 转不成 JSON` };
  if (encoder.encode(text).length > bytes)
    return { error: `${name} 超过 ${bytes / 1024} KB` };
  return { value: JSON.parse(text) };
}

/** `state` as answered: `{ keep: true }`, `{ keep: false, value }` or `{ error }`. */
export function readState(raw, name = "state", bytes = LIMITS.stateBytes) {
  if (raw === undefined) return { keep: true };
  const read = json(raw, name, bytes);
  return "error" in read ? read : { keep: false, value: read.value };
}

/**
 * `view` as answered (protocol 4): `{ keep: true }`, `{ keep: false, value }`
 * — `value` null clears it, else `{ summary?, data? }` — or `{ error }`.
 * Protocol 5's own views are read the same, named and sized as theirs.
 */
export function readView(raw, name = "view", bytes = LIMITS.viewBytes) {
  if (raw === undefined) return { keep: true };
  if (raw === null) return { keep: false, value: null };
  if (typeof raw !== "object" || Array.isArray(raw))
    return { error: `${name} 要是一个对象，比如 { summary, data }，或者 null` };
  const extra = Object.keys(raw).filter(
    (key) => key !== "summary" && key !== "data",
  );
  if (extra.length > 0)
    return {
      error: `${name} 只能有 summary 和 data，多了 ${extra.join("、")}`,
    };
  const value = {};
  if (raw.summary !== undefined) {
    const summary = line(
      raw.summary,
      `${name}.summary`,
      LIMITS.summaryCharacters,
    );
    if ("error" in summary) return summary;
    if (summary.value !== undefined) value.summary = summary.value;
  }
  if (raw.data !== undefined) {
    const data = json(raw.data, `${name}.data`, bytes);
    if ("error" in data) return data;
    value.data = data.value;
  }
  return { keep: false, value };
}

/** An add (protocol 5): whole 分, either way; none is 0. */
export function readAdd(raw, name) {
  if (raw === undefined) return { value: 0 };
  if (!Number.isSafeInteger(raw))
    return { error: `${name} 要是整数，单位是分，可以是负数` };
  return { value: raw };
}

export function readSettle(raw, name) {
  if (raw === undefined) return { value: false };
  if (typeof raw !== "boolean") return { error: `${name} 要是 true 或 false` };
  return { value: raw };
}

/**
 * A person's own state, view and link parameter as answered (protocol 5):
 * each `{ keep: true }` or `{ keep: false, value }`, or `{ error }`.
 * `where` comes before their names ("player.", "others 第 1 项的 ").
 */
export function readOwn(raw, where) {
  const state = readState(raw.state, `${where}state`, LIMITS.playerStateBytes);
  if ("error" in state) return state;
  const view = readView(raw.view, `${where}view`, LIMITS.playerViewBytes);
  if ("error" in view) return view;
  const param = readParam(raw, where);
  if ("error" in param) return param;
  return { state, view, param };
}

/**
 * A person's link parameter as answered, `param` or its old name `link`:
 * `{ keep: true }` when neither is written, `{ keep: false, value }` (null
 * clears it), or `{ error }`, as when the two differ.
 */
export function readParam(raw, where) {
  if (
    raw.param !== undefined &&
    raw.link !== undefined &&
    raw.param !== raw.link
  )
    return {
      error: `${where}param 和 link 写的不一样：link 是 param 的旧名字，只写 param`,
    };
  const value = raw.param === undefined ? raw.link : raw.param;
  if (value === undefined) return { keep: true };
  if (value === null) return { keep: false, value: null };
  if (typeof value !== "string" || !LINK.test(value))
    return {
      error: `${where}param 要是 1–64 个字母、数字、- 或 _，清掉写 null`,
    };
  return { keep: false, value };
}

/** Why `reveal` (a code's, or a test's as `name`) is not `{ key: rows }`, or null. */
export function revealProblem(reveal, name = "reveal") {
  if (reveal === null || typeof reveal !== "object" || Array.isArray(reveal))
    return `${name} 要写成 { 参数的 key: 公开到第几行 }，比如 { rounds: 1 }`;
  const wrong = Object.keys(reveal).find(
    (key) => !Number.isSafeInteger(reveal[key]) || reveal[key] < 0,
  );
  return wrong === undefined ? null : `${name} 的 ${wrong} 要是不小于 0 的整数`;
}
