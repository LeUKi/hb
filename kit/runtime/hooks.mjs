// The hooks (docs/judge-hooks-design.md): the new way judge.js is written.
// Each is `(input, tools)`; writing one is declaring what sets it off. They
// all answer the same shape, read here into what the site's ledger, the
// scenario (hook-scenario.mjs) and a replay go on with. judge(), wake() and
// setup() are the old way, read in verdict.mjs, and never come through here.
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

/**
 * Every hook, by what it answers for. `submit`: one person's submission,
 * judged in a batch. `alone`: run by itself, with everyone who takes part.
 * `open`: as the 红包 opens, nobody there yet. `end`: once it is over, before
 * what is pending is settled.
 */
export const HOOKS = Object.freeze({
  onUserJoin: "submit",
  onUserSubmit: "submit",
  onUserTimer: "alone",
  onHongbaoOpen: "open",
  onHongbaoTimer: "alone",
  onHongbaoRaise: "alone",
  onHongbaoEnd: "end",
  onBackendUserEvent: "submit",
  onBackendEvent: "alone",
});
export const HOOK_NAMES = Object.freeze(Object.keys(HOOKS));

export const HOOK_LIMITS = Object.freeze({
  /** People one run writes to: a submission's, besides its own. */
  others: LIMITS.others,
  people: 500,
  /** People onHongbaoEnd writes to, and so who may join a 红包 with one. */
  endPeople: 5000,
  /** A message, from a submission and from the rest. */
  messageCharacters: LIMITS.messageCharacters,
  longMessageCharacters: 200,
  /**
   * 动态 one run adds, but a submission: its own line alone. The first
   * written are kept: the rest are left out, as no run is to fail of how many
   * people it had something to say of.
   */
  announces: 10,
  /** A person's timers waiting at once, and their reminders. */
  timers: 5,
  reminders: 120,
  reminderTitleCharacters: 20,
  /** What names a timer or a reminder. */
  keyCharacters: 32,
  /** retryAfter, in seconds, and how long after its first run it may ask. */
  retryAfterMin: 5,
  retryAfterMax: 60,
  retryWindowMs: 3 * 60_000,
  /** A run's whole answer as JSON. */
  answerBytes: 1024 * 1024,
});

/** The clock a run has, but for waiting on its requests: as the site's. */
export const hookRunMs = (name) => (HOOKS[name] === "submit" ? 1000 : 3000);

const HOOK_NAME = new RegExp(`\\b(?:${HOOK_NAMES.join("|")})\\b`);
/**
 * Whether a source names any hook at all. One that does not is written the
 * old way and never meets this runtime; one that does is asked what it
 * exports (main.mjs `describe`), since a name may be only in a comment.
 */
export const namesHooks = (source) => HOOK_NAME.test(source);

/** Whether the 玩法's backend sets it off. */
export const isBackend = (name) =>
  name === "onBackendUserEvent" || name === "onBackendEvent";

const TIMER_KEY = /^[A-Za-z0-9_-]+$/;
const keyProblem = (key) =>
  key.length > HOOK_LIMITS.keyCharacters || !TIMER_KEY.test(key)
    ? `要是 1–${HOOK_LIMITS.keyCharacters} 个字母、数字、- 或 _`
    : null;

const PERSON_KEYS = [
  "id",
  "add",
  "settle",
  "state",
  "view",
  "param",
  "message",
  "notify",
  "last",
  "timers",
  "reminders",
  "announce",
];
const ANSWER_KEYS = [
  "players",
  "state",
  "view",
  "timer",
  "notices",
  "reveal",
  "end",
];
/** Where what the old style wrote is written now. */
const MOVED = {
  add: "写进 players 里这个人那一项",
  settle: "写进 players 里这个人那一项",
  message: "写进 players 里这个人那一项",
  announce: "写进 players 里这个人那一项",
  param: "写进 players 里这个人那一项",
  player: "本人也写进 players，和别人一样",
  others: "改名叫 players，本人也写在里面",
  wakeAt: "改名叫 timer",
  timers: "写进 players 里这个人那一项，整个红包的定时写 timer",
  reminders: "写进 players 里这个人那一项",
  notify: "写进 players 里这个人那一项",
  last: "写进 players 里这个人那一项",
  ok: "改成 players: [{ id, add, settle: true }]",
  amount: "改成 players: [{ id, add, settle: true }]",
};

const isObject = (value) =>
  value !== null && typeof value === "object" && !Array.isArray(value);
const bad = (detail) => ({ error: detail });

/** What is wrong with the fields of an answer that has others than `known`. */
function extraProblem(raw, known, where) {
  const extra = Object.keys(raw).filter((key) => !known.includes(key));
  if (extra.length === 0) return null;
  const moved = extra.filter((key) => where === "" && MOVED[key]);
  const hint = moved.map((key) => `${key} ${MOVED[key]}`).join("；");
  return `${where}没有 ${extra.join("、")} 这一项${hint ? `：${hint}` : `，能写的有 ${known.join("、")}`}`;
}

/** A moment, or null to take it back: `{ keep: true }`, `{ keep: false, value }`. */
function readTime(raw, name) {
  if (raw === undefined) return { keep: true };
  if (raw !== null && !Number.isSafeInteger(raw))
    return bad(`${name} 要是整数（毫秒），取消写 null`);
  return { keep: false, value: raw };
}

/** `timers`: `{ hold: at }`, each a moment or null; those left out stay. */
function readTimers(raw, where) {
  if (raw === undefined) return { value: [] };
  if (!isObject(raw))
    return bad(`${where}timers 要写成 { 名字: 时间 }，比如 { hold: at }`);
  const names = Object.keys(raw);
  if (names.length > HOOK_LIMITS.timers * 2)
    return bad(`${where}timers 一次最多写 ${HOOK_LIMITS.timers * 2} 个`);
  const value = [];
  for (const key of names) {
    const wrong = keyProblem(key);
    if (wrong) return bad(`${where}timers 的名字 ${key} ${wrong}`);
    const at = readTime(raw[key], `${where}timers.${key}`);
    if ("error" in at) return at;
    if (!at.keep) value.push({ key, at: at.value });
  }
  if (value.filter(({ at }) => at !== null).length > HOOK_LIMITS.timers)
    return bad(`${where}timers 每人最多 ${HOOK_LIMITS.timers} 个`);
  return { value };
}

/**
 * `reminders`: everything this person can be reminded of from now on, in
 * the order of their time (keptReminders says which are kept); null when
 * not written: as before.
 */
function readReminders(raw, where) {
  if (raw === undefined) return { value: null };
  if (!Array.isArray(raw))
    return bad(
      `${where}reminders 要是一个数组，比如 [{ key, at, title, message }]`,
    );
  if (raw.length > HOOK_LIMITS.people)
    return bad(`${where}reminders 最多写 ${HOOK_LIMITS.people} 条`);
  const seen = new Set();
  const value = [];
  for (const [index, item] of raw.entries()) {
    const at = `${where}reminders 第 ${index + 1} 条`;
    if (!isObject(item))
      return bad(`${at}要是一个对象，比如 { key, at, title, message }`);
    const extra = extraProblem(item, ["key", "at", "title", "message"], at);
    if (extra) return bad(extra);
    const wrong = typeof item.key === "string" ? keyProblem(item.key) : "要写";
    if (wrong) return bad(`${at}的 key ${wrong}`);
    if (seen.has(item.key))
      return bad(`${where}reminders 里 ${item.key} 写了两次`);
    seen.add(item.key);
    if (!Number.isSafeInteger(item.at))
      return bad(`${at}的 at 要是整数（毫秒）`);
    const title = line(
      item.title,
      `${at}的 title`,
      HOOK_LIMITS.reminderTitleCharacters,
    );
    if ("error" in title) return title;
    if (title.value === undefined) return bad(`${at}的 title 不能空着`);
    const message = line(
      item.message,
      `${at}的 message`,
      HOOK_LIMITS.longMessageCharacters,
    );
    if ("error" in message) return message;
    if (message.value === undefined) return bad(`${at}的 message 不能空着`);
    value.push({
      key: item.key,
      at: item.at,
      title: title.value,
      message: message.value,
    });
  }
  return { value: value.sort((a, b) => a.at - b.at) };
}

const flag = (raw, name) =>
  raw === undefined || typeof raw === "boolean"
    ? { value: raw === true }
    : bad(`${name} 要是 true 或 false`);

/** One of `players`, whoever it is. */
function readPerson(item, where, family) {
  const at = `${where}的 `;
  if (!Number.isSafeInteger(item.id) || item.id < 1)
    return bad(`${at}id 要是玩家的 id（LINUX DO 数字编号）`);
  const extra = extraProblem(item, PERSON_KEYS, where);
  if (extra) return bad(extra);
  const add = readAdd(item.add, `${at}add`);
  if ("error" in add) return add;
  const settle = readSettle(item.settle, `${at}settle`);
  if ("error" in settle) return settle;
  const own = readOwn(item, at);
  if ("error" in own) return own;
  let message;
  if (item.message !== undefined) {
    const read = line(
      item.message,
      `${at}message`,
      family === "submit"
        ? HOOK_LIMITS.messageCharacters
        : HOOK_LIMITS.longMessageCharacters,
    );
    if ("error" in read) return read;
    message = read.value;
  }
  const notify = flag(item.notify, `${at}notify`);
  if ("error" in notify) return notify;
  if (notify.value && message === undefined)
    return bad(`${where}写了 notify: true，就要写 message：私信里发的是它`);
  const last = flag(item.last, `${at}last`);
  if ("error" in last) return last;
  const timers = readTimers(item.timers, at);
  if ("error" in timers) return timers;
  const reminders = readReminders(item.reminders, at);
  if ("error" in reminders) return reminders;
  let announce;
  if (item.announce !== undefined) {
    const read = line(
      item.announce,
      `${at}announce`,
      LIMITS.announceCharacters,
    );
    if ("error" in read) return read;
    announce = read.value;
  }
  // The 红包 is over: everyone settles, and nothing more comes due.
  if (family === "end") {
    if (timers.value.some((timer) => timer.at !== null))
      return bad(`${where}写了 timers：红包已经结束，不会再有定时`);
    if (reminders.value?.length)
      return bad(`${where}写了 reminders：红包已经结束，不会再提醒`);
  }
  return {
    value: {
      id: item.id,
      add: add.value,
      settle: family === "end" ? false : settle.value,
      ...own,
      message,
      notify: notify.value,
      last: last.value,
      timers: family === "end" ? [] : timers.value,
      reminders: family === "end" ? null : reminders.value,
      announce,
    },
  };
}

const blankPerson = (id) => ({
  id,
  add: 0,
  settle: false,
  state: { keep: true },
  view: { keep: true },
  param: { keep: true },
  message: undefined,
  notify: false,
  last: false,
  timers: [],
  reminders: null,
  announce: undefined,
});

function readPlayers(raw, family) {
  if (raw === undefined) return { value: [] };
  if (!Array.isArray(raw))
    return bad("players 要是一个数组，每一项是一个人，比如 [{ id, add }]");
  // A submission's own item is not one of its others.
  const most =
    family === "submit"
      ? HOOK_LIMITS.others + 1
      : family === "end"
        ? HOOK_LIMITS.endPeople
        : HOOK_LIMITS.people;
  if (raw.length > most) return bad(`players 最多 ${most} 个人`);
  const seen = new Set();
  const value = [];
  for (const [index, item] of raw.entries()) {
    const where = `players 第 ${index + 1} 项`;
    if (!isObject(item)) return bad(`${where}要是一个对象，比如 { id, add }`);
    const person = readPerson(item, where, family);
    if ("error" in person) return person;
    if (seen.has(item.id)) return bad(`players 里 ${item.id} 写了两次`);
    seen.add(item.id);
    value.push(person.value);
  }
  return { value };
}

/** An answer with a field that says it all, `refuse` or `retryAfter`: alone. */
function readAlone(raw, name) {
  const others = Object.keys(raw).filter((key) => key !== name);
  return others.length > 0
    ? `${name} 要单独返回，不能和 ${others.join("、")} 一起写`
    : null;
}

/**
 * A hook's answer, read: `{ error: { kind, detail } }` when it does not
 * follow the rules, else
 *
 * - `refuse`: onUserJoin's only, why they may not join; `retryAfter`:
 *   onHongbaoEnd's only, seconds to wait before it runs again. With either,
 *   nothing else is said.
 * - `self`: for a submission, its own person's item (`selfId`), blank when
 *   it wrote none; null for the rest. `others`: everyone else named, in the
 *   order written, each `{ id, add, settle, state, view, param, message,
 *   notify, last, timers: [{ key, at }], reminders, announce }`.
 * - `state`, `view`, `timer`: `{ keep: true }` or `{ keep: false, value }`;
 *   `notices`, `reveal`: null when not written; `end`. `unsaid`: how many
 *   lines of 动态 were left out (HOOK_LIMITS.announces).
 *
 * Whether each may be named is the ledger's (hookPeopleProblem), and what
 * each add moves moveHookMoney's.
 */
export function readHookAnswer(raw, hook, { selfId, canRetry = false } = {}) {
  const family = HOOKS[hook];
  const invalid = (detail) => ({
    error: { kind: "invalid", detail: `${hook} 的返回：${detail}` },
  });
  if (raw === undefined || raw === null)
    return invalid("没有返回东西，没有要改的也要返回 {}");
  if (!isObject(raw))
    return invalid("要是一个对象，比如 { players: [{ id, add }] } 或 {}");
  const reading = {
    refuse: null,
    retryAfter: null,
    self: family === "submit" ? blankPerson(selfId) : null,
    others: [],
    state: { keep: true },
    view: { keep: true },
    timer: { keep: true },
    notices: null,
    reveal: null,
    end: false,
    unsaid: 0,
  };
  if (raw.refuse !== undefined) {
    if (hook !== "onUserJoin")
      return invalid("只有 onUserJoin 能写 refuse（不让参加）");
    const together = readAlone(raw, "refuse");
    if (together) return invalid(together);
    const refuse = line(raw.refuse, "refuse", HOOK_LIMITS.messageCharacters);
    if ("error" in refuse) return invalid(refuse.error);
    if (refuse.value === undefined)
      return invalid("refuse 要写原因，对方会看到");
    return { ...reading, refuse: refuse.value };
  }
  if (raw.retryAfter !== undefined) {
    if (hook !== "onHongbaoEnd")
      return invalid("只有 onHongbaoEnd 能写 retryAfter");
    const together = readAlone(raw, "retryAfter");
    if (together) return invalid(together);
    const { retryAfterMin: min, retryAfterMax: max } = HOOK_LIMITS;
    if (
      !Number.isSafeInteger(raw.retryAfter) ||
      raw.retryAfter < min ||
      raw.retryAfter > max
    )
      return invalid(`retryAfter 要是 ${min}–${max} 的整数（秒）`);
    if (!canRetry)
      return invalid(
        "已经不能再等了（input.canRetry 是 false），要返回能用的结果",
      );
    return { ...reading, retryAfter: raw.retryAfter };
  }
  const extra = extraProblem(raw, ANSWER_KEYS, "");
  if (extra) return invalid(extra);
  if (family === "open")
    for (const key of ["players", "end"])
      if (raw[key] !== undefined) return invalid(`红包刚开放，还不能写 ${key}`);
  const players = readPlayers(raw.players, family);
  if ("error" in players) return invalid(players.error);
  if (family === "submit") {
    reading.self =
      players.value.find((person) => person.id === selfId) ?? reading.self;
    reading.others = players.value.filter((person) => person.id !== selfId);
    if (reading.others.length > HOOK_LIMITS.others)
      return invalid(`players 除了本人，最多写 ${HOOK_LIMITS.others} 个人`);
    const loud = reading.others.find((person) => person.announce !== undefined);
    if (loud)
      return invalid(
        `players 里 ${loud.id} 写了 announce：提交时只有本人那一项能写动态`,
      );
  } else {
    reading.others = players.value;
    const left = players.value
      .filter((person) => person.announce !== undefined)
      .slice(HOOK_LIMITS.announces);
    for (const person of left) person.announce = undefined;
    reading.unsaid = left.length;
  }
  const state = readState(raw.state);
  if ("error" in state) return invalid(state.error);
  const view = readView(raw.view);
  if ("error" in view) return invalid(view.error);
  const timer = readTime(raw.timer, "timer");
  if ("error" in timer) return invalid(timer.error);
  if (family === "end" && !timer.keep && timer.value !== null)
    return invalid("写了 timer：红包已经结束，不会再有定时");
  const { notices = null, reveal = null } = raw;
  if (
    raw.notices !== undefined &&
    (!Number.isSafeInteger(notices) || notices < 0 || notices > LIMITS.notices)
  )
    return invalid(`notices 要是 0–${LIMITS.notices} 的整数`);
  const hidden = raw.reveal === undefined ? null : revealProblem(reveal);
  if (hidden) return invalid(hidden);
  const end = flag(raw.end, "end");
  if ("error" in end) return invalid(end.error);
  return {
    ...reading,
    state,
    view,
    timer: family === "end" ? { keep: true } : timer,
    notices: family === "end" ? null : notices,
    reveal,
    end: family === "end" ? false : end.value,
  };
}

/**
 * Whom an answer may name: people who take part and are not settled.
 * `standing(id)` says "unknown", "settled", "out" (outside the claim scope;
 * a submission's others only) or null. The first problem, in words, or null.
 */
export function hookPeopleProblem(hook, others, standing) {
  for (const { id } of others) {
    const why = standing(id);
    if (why === null) continue;
    return `${hook} 的返回：players 里的 ${id} ${
      why === "settled"
        ? "已经结算了，不能再改"
        : why === "out"
          ? "不在这个红包的领取范围以内"
          : "没有参加这个红包"
    }`;
  }
  return null;
}

/**
 * A time written that no hook of `names` would run at: in words, or null.
 */
export function hookTimersProblem(hook, reading, names) {
  const missing = (what, wanted) =>
    `${hook} 的返回：${what}，就要导出 ${wanted}，不然时间到了没有可执行的`;
  const { timer } = reading;
  if (!timer.keep && timer.value !== null && !names.includes("onHongbaoTimer"))
    return missing("写了 timer", "onHongbaoTimer");
  if (names.includes("onUserTimer")) return null;
  const timed = [...(reading.self ? [reading.self] : []), ...reading.others]
    .filter(({ timers }) => timers.some(({ at }) => at !== null))
    .map(({ id }) => id);
  return timed.length > 0
    ? missing(`players 里 ${timed[0]} 写了 timers`, "onUserTimer")
    : null;
}

/**
 * One run's adds, moved: what is taken off first, so it is back in the pool
 * before anything is given, whoever was written first. Each is pulled so
 * that pending stays at least 0 and takes no more than is unclaimed;
 * `maxEach` as moveMoney's (ledger.mjs). `moves` are `{ id, pending, add }`
 * and come back in the order given: `{ id, before, after }`, with `short`
 * when the pool could not give all of it.
 */
export function moveHookMoney(
  unclaimed,
  moves,
  maxEach = Number.POSITIVE_INFINITY,
) {
  let left = unclaimed;
  const after = moves.map(({ pending }) => pending);
  for (const taking of [true, false])
    for (const [index, { pending, add }] of moves.entries()) {
      if (add < 0 !== taking) continue;
      const next = Math.min(
        Math.max(pending, maxEach),
        pending + left,
        Math.max(0, pending + add),
      );
      left -= next - pending;
      after[index] = next;
    }
  return {
    moves: moves.map(({ id, pending, add }, index) => ({
      id,
      before: pending,
      after: after[index],
      ...(add > 0 && after[index] < pending + add
        ? { short: pending + add - after[index] }
        : {}),
    })),
    unclaimed: left,
  };
}

const MINUTE = 60_000;
/** Run at a whole minute, by the 时间表. */
const ON_THE_MINUTE = ["onUserTimer", "onHongbaoTimer", "onHongbaoRaise"];

/**
 * The time a run of `hook` made at `now` goes by: one the 时间表 runs, the
 * whole minute it runs in, not the moment after at which it got going. Its
 * "now + 2 minutes" is then two minutes on; a tenth of a second late made it
 * three.
 */
export const hookNow = (hook, now) =>
  ON_THE_MINUTE.includes(hook) ? now - (now % MINUTE) : now;

/**
 * When a timer or reminder asked for at `asked` comes due: at least a
 * minute from `now`, up to the next whole minute, so those of one minute
 * run together; null for one that the 红包's end comes before.
 */
export function timerTime(asked, { now, endsAt }) {
  if (asked === null || asked === undefined) return null;
  const at = Math.ceil(Math.max(asked, now + MINUTE) / MINUTE) * MINUTE;
  return at < endsAt ? at : null;
}

/**
 * A person's timers once an answer's are written over those `waiting`
 * (`[{ key, at }]`): each takes the place of its key's, null takes it back,
 * one that would come after the end is not kept. In the order they come due,
 * or `{ error }` with more than one person may have.
 */
export function timersAfter(waiting, written, when) {
  const after = new Map(waiting.map(({ key, at }) => [key, at]));
  for (const { key, at } of written) {
    const due = timerTime(at, when);
    if (due === null) after.delete(key);
    else after.set(key, due);
  }
  if (after.size > HOOK_LIMITS.timers)
    return {
      error: `的定时超过 ${HOOK_LIMITS.timers} 个：${[...after.keys()].join("、")}`,
    };
  return {
    timers: [...after]
      .map(([key, at]) => ({ key, at }))
      .sort((a, b) => a.at - b.at),
  };
}

/**
 * Which of a person's reminders are kept: those still to come before the
 * end, up to the next whole minute, the nearest HOOK_LIMITS.reminders. One
 * whose time is past is dropped, not said late: "还有 10 分钟" would be wrong.
 * `cut` is how many were too many.
 */
export function keptReminders(list, { now, endsAt }) {
  const coming = list
    .map((item) => ({ ...item, at: Math.ceil(item.at / MINUTE) * MINUTE }))
    .filter(({ at }) => at > now && at < endsAt);
  return {
    reminders: coming.slice(0, HOOK_LIMITS.reminders),
    cut: Math.max(0, coming.length - HOOK_LIMITS.reminders),
  };
}
