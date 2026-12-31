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
import {
  LIMITS,
  line,
  readAdd,
  readOwn,
  readSettle,
  readState,
  readView,
  revealProblem,
} from "./reading.mjs";

export {
  LIMITS,
  LINK,
  linkOf,
  nestsDeeper,
  revealProblem,
} from "./reading.mjs";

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

/** submission.param, and submission.link, its old name, the same. */
export const givenParam = (value) => ({
  param: value ?? null,
  link: value ?? null,
});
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
