// What the platform makes of judge()'s answer (协议第 4.2 节). The site runs
// this after every judgment and the kit runs it in tests, so both read an
// answer alike; the sandbox's entry (main.mjs) holds state to the same depth.
// From protocol 4 (docs/judge-page-design.md §2) an answer may also carry
// `view` (what everyone sees), `announce` (a line in 动态) and `end`; and
// setup()'s answer, at opening, its first `state` and `view`. From
// protocol 5 (docs/multi-prize-design.md §3) a judgment adds to or takes
// from each person's pending and settles them: `add`, `settle`, the
// person's own `player: { state, view }` and `others` at the same table;
// `{ ok, amount }` is short for an add settled at once. wake()'s answer
// (docs/judge-wake-design.md §1), with no one submitting, is read here too,
// and when the next one runs.
import { settle } from "./money.mjs";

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

/** The protocol whose answers have view, announce and end. */
export const VIEW_PROTOCOL = 4;
/** The protocol where each person has pending, settled once (multi-prize). */
export const LEDGER_PROTOCOL = 5;
const KNOWN = new Set(["ok", "amount", "message", "state"]);
const KNOWN_V4 = new Set([...KNOWN, "view", "announce", "end"]);
const KNOWN_V5 = new Set([...KNOWN_V4, "add", "settle", "player", "others"]);
const OTHER_KEYS = ["id", "add", "settle", "state", "view", "param", "message"];
const SETUP_KEYS = new Set(["state", "view"]);
const SETUP_KEYS_V5 = new Set([...SETUP_KEYS, "wakeAt", "notices", "reveal"]);
const WAKE_KEYS = new Set([...SETUP_KEYS_V5, "others", "end"]);
const WAKE_OTHER_KEYS = ["id", "add", "message", "notify", "last"];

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

/** submission.param, and submission.link, its old name, the same. */
export const givenParam = (value) => ({
  param: value ?? null,
  link: value ?? null,
});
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
function line(raw, name, limit) {
  if (typeof raw !== "string") return { error: `${name} 要是字符串` };
  const text = raw.replace(UNSEEN, "").replace(/\s+/g, " ").trim();
  if ([...text].length > limit) return { error: `${name} 超过 ${limit} 个字` };
  return { value: text === "" ? undefined : text };
}

/** A JSON value within `bytes` and the depth state has: `{ value }` or `{ error }`. */
function json(raw, name, bytes) {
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
function readState(raw, name = "state", bytes = LIMITS.stateBytes) {
  if (raw === undefined) return { keep: true };
  const read = json(raw, name, bytes);
  return "error" in read ? read : { keep: false, value: read.value };
}

/**
 * `view` as answered (protocol 4): `{ keep: true }`, `{ keep: false, value }`
 * — `value` null clears it, else `{ summary?, data? }` — or `{ error }`.
 * Protocol 5's own views are read the same, named and sized as theirs.
 */
function readView(raw, name = "view", bytes = LIMITS.viewBytes) {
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
function readAdd(raw, name) {
  if (raw === undefined) return { value: 0 };
  if (!Number.isSafeInteger(raw))
    return { error: `${name} 要是整数，单位是分，可以是负数` };
  return { value: raw };
}

function readSettle(raw, name) {
  if (raw === undefined) return { value: false };
  if (typeof raw !== "boolean") return { error: `${name} 要是 true 或 false` };
  return { value: raw };
}

/**
 * A person's own state, view and link parameter as answered (protocol 5):
 * each `{ keep: true }` or `{ keep: false, value }`, or `{ error }`.
 * `where` comes before their names ("player.", "others 第 1 项的 ").
 */
function readOwn(raw, where) {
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
function readParam(raw, where) {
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

/**
 * A person's own state and view as a test writes them before it starts
 * (protocol 5): what is wrong, in words, or null. `where` as readOwn's.
 */
export function ownProblem(raw, where) {
  const read = readOwn(raw, where);
  return "error" in read ? read.error : null;
}

/** `player` as answered (protocol 5): `{ state, view, param }` or `{ error }`. */
function readPlayer(raw) {
  if (raw === undefined)
    return {
      state: { keep: true },
      view: { keep: true },
      param: { keep: true },
    };
  if (raw === null || typeof raw !== "object" || Array.isArray(raw))
    return { error: "player 要是一个对象，比如 { state, view }" };
  const extra = Object.keys(raw).filter(
    (key) => !["state", "view", "param", "link"].includes(key),
  );
  if (extra.length > 0)
    return {
      error: `player 只能有 state、view 和 param，多了 ${extra.join("、")}`,
    };
  return readOwn(raw, "player.");
}

/**
 * `others` as answered (protocol 5, §3.3): each `{ id, add, settle, state,
 * view, param, message }`, or `{ error }`. Whether each may be named is the
 * ledger's to say (ledger.mjs othersProblem): this reads the shape.
 */
function readOthers(raw) {
  if (raw === undefined) return { value: [] };
  if (!Array.isArray(raw))
    return { error: "others 要是一个数组，每一项是一个人，比如 [{ id, add }]" };
  if (raw.length > LIMITS.others)
    return { error: `others 最多 ${LIMITS.others} 个人` };
  const seen = new Set();
  const value = [];
  for (const [index, item] of raw.entries()) {
    const where = `others 第 ${index + 1} 项`;
    if (item === null || typeof item !== "object" || Array.isArray(item))
      return { error: `${where}要是一个对象，比如 { id, add }` };
    const extra = Object.keys(item).filter(
      (key) => !OTHER_KEYS.includes(key) && key !== "link",
    );
    if (extra.length > 0)
      return {
        error: `${where}只能有 ${OTHER_KEYS.join("、")}，多了 ${extra.join("、")}`,
      };
    if (!Number.isSafeInteger(item.id) || item.id < 1)
      return {
        error: `${where}的 id 要是 LINUX DO 数字 ID（同 submission.user.id）`,
      };
    if (seen.has(item.id)) return { error: `others 里 ${item.id} 写了两次` };
    seen.add(item.id);
    const add = readAdd(item.add, `${where}的 add`);
    if ("error" in add) return add;
    const settled = readSettle(item.settle, `${where}的 settle`);
    if ("error" in settled) return settled;
    const own = readOwn(item, `${where}的 `);
    if ("error" in own) return own;
    let message;
    if (item.message !== undefined) {
      const read = line(
        item.message,
        `${where}的 message`,
        LIMITS.messageCharacters,
      );
      if ("error" in read) return read;
      message = read.value;
    }
    value.push({
      id: item.id,
      add: add.value,
      settle: settled.value,
      ...own,
      message,
    });
  }
  return { value };
}

/**
 * judge()'s answer, read. `{ error }` when it does not follow the protocol;
 * otherwise `ok`, the `paid` amount (pulled into the share's range) with a
 * `note` saying why it differs from `asked` ("floor" 每份至少, "cap" 封顶 or
 * "last"), the `message`, and `state`: `{ keep: true }` or
 * `{ keep: false, value }`. From protocol 4 also `view` (as state), the
 * `announce` line and `end`. `unknown` lists fields the protocol does not
 * have, for a warning. From protocol 5 there is no share: see readLedger.
 */
export function readVerdict(raw, share, protocol = LEDGER_PROTOCOL) {
  if (raw === null || typeof raw !== "object" || Array.isArray(raw))
    return invalid(
      protocol >= LEDGER_PROTOCOL
        ? "返回的要是一个对象，比如 { add: 50 } 或 {}"
        : "返回的要是一个对象，比如 { ok: false }",
    );
  if (protocol >= LEDGER_PROTOCOL) return readLedger(raw);
  if (typeof raw.ok !== "boolean") return invalid("ok 要是 true 或 false");
  const v4 = protocol >= VIEW_PROTOCOL;
  const known = v4 ? KNOWN_V4 : KNOWN;
  const unknown = Object.keys(raw).filter((key) => !known.has(key));
  let message;
  if (raw.message !== undefined) {
    const read = line(raw.message, "message", LIMITS.messageCharacters);
    if ("error" in read) return invalid(read.error);
    message = read.value;
  }
  const state = readState(raw.state);
  if ("error" in state) return invalid(state.error);
  let view = { keep: true };
  let announce;
  let end = false;
  if (v4) {
    view = readView(raw.view);
    if ("error" in view) return invalid(view.error);
    if (raw.announce !== undefined) {
      const read = line(raw.announce, "announce", LIMITS.announceCharacters);
      if ("error" in read) return invalid(read.error);
      announce = read.value;
    }
    if (raw.end !== undefined) {
      if (typeof raw.end !== "boolean")
        return invalid("end 要是 true 或 false");
      end = raw.end;
    }
  }
  const more = v4 ? { view, announce, end } : {};
  if (!raw.ok) return { ok: false, message, state, ...more, unknown };
  if (!Number.isSafeInteger(raw.amount))
    return invalid("ok 为 true 时 amount 要是整数，单位是分");
  const paid = settle(raw.amount, share);
  let note = null;
  if (paid !== raw.amount)
    note = share.last ? "last" : paid > raw.amount ? "floor" : "cap";
  return {
    ok: true,
    asked: raw.amount,
    paid,
    note,
    message,
    state,
    ...more,
    unknown,
  };
}

/**
 * Protocol 5's answer (docs/multi-prize-design.md §3.2): `add` (0 when not
 * written) and `settle` for the one judged, their own `player` state and
 * view, `others` as written (each read as the one judged's are), and the
 * rest as protocol 4's. `{ ok: true, amount }` is read as `{ add: amount,
 * settle: true }` and `{ ok: false }` as nothing added (`shorthand`); `ok`
 * beside `add` or `settle` is an error. How much each add moves is the
 * ledger's to work out (ledger.mjs).
 */
function readLedger(raw) {
  const unknown = Object.keys(raw).filter((key) => !KNOWN_V5.has(key));
  const shorthand = raw.ok !== undefined;
  let add;
  let settled;
  if (shorthand) {
    if (typeof raw.ok !== "boolean") return invalid("ok 要是 true 或 false");
    const both = ["add", "settle"].filter((key) => raw[key] !== undefined);
    if (both.length > 0)
      return invalid(
        `ok 和 ${both.join("、")} 不能一起写：{ ok: true, amount } 是 { add: amount, settle: true } 的简写`,
      );
    if (raw.ok && !Number.isSafeInteger(raw.amount))
      return invalid("ok 为 true 时 amount 要是整数，单位是分");
    add = raw.ok ? raw.amount : 0;
    settled = raw.ok;
  } else {
    if (raw.amount !== undefined)
      return invalid("amount 只和 ok: true 一起写；给这个人加钱写 add");
    const read = readAdd(raw.add, "add");
    if ("error" in read) return invalid(read.error);
    add = read.value;
    const settling = readSettle(raw.settle, "settle");
    if ("error" in settling) return invalid(settling.error);
    settled = settling.value;
  }
  let message;
  if (raw.message !== undefined) {
    const read = line(raw.message, "message", LIMITS.messageCharacters);
    if ("error" in read) return invalid(read.error);
    message = read.value;
  }
  const state = readState(raw.state);
  if ("error" in state) return invalid(state.error);
  const view = readView(raw.view);
  if ("error" in view) return invalid(view.error);
  let announce;
  if (raw.announce !== undefined) {
    const read = line(raw.announce, "announce", LIMITS.announceCharacters);
    if ("error" in read) return invalid(read.error);
    announce = read.value;
  }
  let end = false;
  if (raw.end !== undefined) {
    if (typeof raw.end !== "boolean") return invalid("end 要是 true 或 false");
    end = raw.end;
  }
  const player = readPlayer(raw.player);
  if ("error" in player) return invalid(player.error);
  const others = readOthers(raw.others);
  if ("error" in others) return invalid(others.error);
  return {
    add,
    settle: settled,
    shorthand,
    player,
    others: others.value,
    message,
    state,
    view,
    announce,
    end,
    unknown,
  };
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

/**
 * `wakeAt`, `notices` and `reveal` as setup() and wake() answer them
 * (docs/judge-wake-design.md §1): `wakeAt` the time asked for, null for
 * none; the others null when not written. Or `{ error }`. When it really
 * runs is wakeTime's to say, and which params `reveal` may name is
 * revealRows' (params.mjs).
 */
function readWaking(raw) {
  const { wakeAt = null, notices = null } = raw;
  if (wakeAt !== null && !Number.isSafeInteger(wakeAt))
    return { error: "wakeAt 要是整数（毫秒），没有下一次写 null" };
  if (
    raw.notices !== undefined &&
    (!Number.isSafeInteger(notices) || notices < 0 || notices > LIMITS.notices)
  )
    return { error: `notices 要是 0–${LIMITS.notices} 的整数` };
  const { reveal = null } = raw;
  const wrong = raw.reveal === undefined ? null : revealProblem(reveal);
  if (wrong) return { error: wrong };
  return { wakeAt, notices, reveal };
}

/**
 * setup()'s answer at opening (protocol 4): `{ state, view }` as a verdict's
 * (`{ keep: true }` for what it leaves out), or `{ error }`. No setup, or
 * one answering nothing: both kept, so state starts null and view empty.
 * From protocol 5 also `wakeAt`, `notices` and `reveal` (readWaking), null when not
 * written; before it they are fields it does not have.
 */
export function readSetup(raw, protocol = LEDGER_PROTOCOL) {
  if (raw === undefined || raw === null)
    return {
      state: { keep: true },
      view: { keep: true },
      wakeAt: null,
      notices: null,
      reveal: null,
      unknown: [],
    };
  if (typeof raw !== "object" || Array.isArray(raw))
    return invalid("setup 返回的要是一个对象，比如 { state, view }");
  const v5 = protocol >= LEDGER_PROTOCOL;
  const known = v5 ? SETUP_KEYS_V5 : SETUP_KEYS;
  const unknown = Object.keys(raw).filter((key) => !known.has(key));
  const state = readState(raw.state);
  if ("error" in state) return invalid(`setup 的 ${state.error}`);
  const view = readView(raw.view);
  if ("error" in view) return invalid(`setup 的 ${view.error}`);
  const waking = readWaking(v5 ? raw : {});
  if ("error" in waking) return invalid(`setup 的 ${waking.error}`);
  return { state, view, ...waking, unknown };
}

/**
 * wake()'s `others` (docs/judge-wake-design.md §1): each `{ id, add,
 * message, notify, last }`, or `{ error }`. Whether each is one of the
 * `players` it was given is the ledger's to say (ledger.mjs
 * wakeOthersProblem).
 */
function readWakeOthers(raw) {
  if (raw === undefined) return { value: [] };
  if (!Array.isArray(raw))
    return { error: "others 要是一个数组，每一项是一个人，比如 [{ id, add }]" };
  if (raw.length > LIMITS.wakeOthers)
    return { error: `others 最多 ${LIMITS.wakeOthers} 个人` };
  const seen = new Set();
  const value = [];
  for (const [index, item] of raw.entries()) {
    const where = `others 第 ${index + 1} 项`;
    if (item === null || typeof item !== "object" || Array.isArray(item))
      return { error: `${where}要是一个对象，比如 { id, add }` };
    const extra = Object.keys(item).filter(
      (key) => !WAKE_OTHER_KEYS.includes(key),
    );
    if (extra.length > 0)
      return {
        error: `${where}只能有 ${WAKE_OTHER_KEYS.join("、")}，多了 ${extra.join("、")}`,
      };
    if (!Number.isSafeInteger(item.id) || item.id < 1)
      return { error: `${where}的 id 要是 players 里的 id` };
    if (seen.has(item.id)) return { error: `others 里 ${item.id} 写了两次` };
    seen.add(item.id);
    const add = readAdd(item.add, `${where}的 add`);
    if ("error" in add) return add;
    let message;
    if (item.message !== undefined) {
      const read = line(
        item.message,
        `${where}的 message`,
        LIMITS.wakeMessageCharacters,
      );
      if ("error" in read) return read;
      message = read.value;
    }
    for (const key of ["notify", "last"])
      if (item[key] !== undefined && typeof item[key] !== "boolean")
        return { error: `${where}的 ${key} 要是 true 或 false` };
    const notify = item.notify === true;
    if (notify && message === undefined)
      return {
        error: `${where}写了 notify: true，就要写 message：通知里发的是它`,
      };
    const last = item.last === true;
    value.push({ id: item.id, add: add.value, message, notify, last });
  }
  return { value };
}

/**
 * wake()'s answer (docs/judge-wake-design.md §1), read as a verdict is:
 * `{ error }`, or `state` and `view` as readVerdict gives them, `others`,
 * `wakeAt` (the next time as asked, null for none: wakeTime), `notices`
 * (null when not written: as before), `end` and `unknown`.
 */
export function readWake(raw) {
  if (raw === undefined || raw === null)
    return invalid("wake 没有返回东西：没有要改的也要返回 {}");
  if (typeof raw !== "object" || Array.isArray(raw))
    return invalid("wake 返回的要是一个对象，比如 { state, wakeAt } 或 {}");
  const unknown = Object.keys(raw).filter((key) => !WAKE_KEYS.has(key));
  const state = readState(raw.state);
  if ("error" in state) return invalid(`wake 的 ${state.error}`);
  const view = readView(raw.view);
  if ("error" in view) return invalid(`wake 的 ${view.error}`);
  const others = readWakeOthers(raw.others);
  if ("error" in others) return invalid(`wake 的 ${others.error}`);
  const waking = readWaking(raw);
  if ("error" in waking) return invalid(`wake 的 ${waking.error}`);
  if (raw.end !== undefined && typeof raw.end !== "boolean")
    return invalid("wake 的 end 要是 true 或 false");
  return {
    state,
    view,
    others: others.value,
    ...waking,
    end: raw.end === true,
    unknown,
  };
}

const WAKE_MARGIN_MS = 60_000;

/**
 * When a wake asked for at `asked` runs (docs/judge-wake-design.md §2.1):
 * at least a minute from `now` and at most a minute before `endsAt`; null
 * when none was asked for, the 红包 ends within two minutes, or this would be
 * its `n`th past LIMITS.wakes.
 */
export function wakeTime(asked, { now, endsAt, n }) {
  if (asked === null || asked === undefined || n > LIMITS.wakes) return null;
  const first = now + WAKE_MARGIN_MS;
  const last = endsAt - WAKE_MARGIN_MS;
  return first > last ? null : Math.min(last, Math.max(first, asked));
}

function invalid(detail) {
  return { error: { kind: "invalid", detail } };
}
