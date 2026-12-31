// A 红包 whose judge.js is written with hooks, carried forward run after run
// as the site does (docs/judge-hooks-design.md §4): someone joins or
// submits, a timer comes due, someone adds to the pool, the backend pushes,
// the end. tests.json's steps, npm run simulate and npm run replay go through
// here; scenario.mjs has the old style's. Nothing here checks who may submit
// but what the code itself decides: the rest is the site's.
import {
  HOOK_LIMITS,
  HOOKS,
  hookNow,
  hookPeopleProblem,
  hookTimersProblem,
  keptReminders,
  moveHookMoney,
  readHookAnswer,
  timersAfter,
  timerTime,
} from "./hooks.mjs";
import { revealRows } from "./params.mjs";
import { linkOf } from "./reading.mjs";
import { givenName, unitFieldsOf } from "./scenario.mjs";
import { setupSeed, submissionSeed, userSeed, wakeSeed } from "./seeds.mjs";

/** Who someone is, as a run is told: as they were when they last submitted. */
const userOf = (user) => ({
  id: user.id,
  username: user.username,
  name: givenName(user.name ?? user.username),
  avatar: user.avatar ?? null,
  level: user.level ?? null,
});

/**
 * A 红包 before its first run here. `hooks` are the names judge.js exports;
 * `hongbao` its numbers (title, total, raised, openedAt, endsAt, points or
 * a replay's units, maxEach); `claims` those paid already; `players` those
 * who take part and are not settled, in the order they joined: `{ user, attempts,
 * pending, state, view, param, input, timers: [{ key, at }], reminders }`,
 * all but user optional. `timer` is when onHongbaoTimer is due, null for
 * none; `runs` how many runs without a submission there were. `declared` and
 * `shown` as startScenario's.
 */
export function startHookScenario({
  hooks,
  hongbao,
  claims = [],
  players = [],
  params = {},
  state = null,
  view = null,
  hongbaoId,
  secret = null,
  timer = null,
  notices = 0,
  runs = 0,
  declared = null,
  shown = null,
}) {
  const scenario = {
    hooks: [...hooks],
    hongbao: { ...hongbao },
    params,
    hongbaoId,
    secret,
    claims: claims.map((claim) => ({ ...claim, user: { ...claim.user } })),
    paid: claims.reduce((sum, claim) => sum + claim.amount, 0),
    /** Everyone's pending, together. */
    pending: 0,
    state,
    view,
    /** User ID → their part, in the order they joined. */
    people: new Map(),
    timer,
    notices,
    runs,
    declared,
    shown,
    /** Since it stopped taking submissions, waiting for onHongbaoEnd. */
    ending: null,
    ended: false,
    /** "judge" (end), "empty", "deadline" or "sender". */
    endedBy: null,
  };
  for (const player of players) {
    const pending = player.pending ?? 0;
    scenario.people.set(player.user.id, {
      user: userOf(player.user),
      attempts: player.attempts ?? 1,
      pending,
      settled: null,
      state: player.state ?? null,
      view: player.view ?? null,
      param: player.param ?? null,
      input: player.input ?? "占位",
      timers: [...(player.timers ?? [])],
      reminders: [...(player.reminders ?? [])],
    });
    scenario.pending += pending;
  }
  return scenario;
}

const has = (scenario, hook) => scenario.hooks.includes(hook);
export const hookUnclaimed = (scenario) =>
  scenario.hongbao.total - scenario.paid - scenario.pending;
const waitingPeople = (scenario) =>
  [...scenario.people.values()].filter((person) => person.settled === null);

/** "unknown", "settled" or null: whether an answer may name them. */
export function hookStanding(scenario, id) {
  if (scenario.claims.some((claim) => claim.user.id === id)) return "settled";
  const person = scenario.people.get(id);
  if (!person) return "unknown";
  return person.settled === null ? null : "settled";
}

/**
 * Why the site would not run `hook` for this person: "ended", "settled",
 * "joined" already, "not-joined" yet, or "full", as many as onHongbaoEnd can
 * write to. Null when it would.
 */
export function hookRefusal(scenario, hook, id) {
  if (scenario.ended || scenario.ending) return "ended";
  const standing = hookStanding(scenario, id);
  if (standing === "settled") return "settled";
  const newcomer = standing === "unknown";
  if (hook === "onUserJoin" && !newcomer) return "joined";
  if (hook === "onUserSubmit" && newcomer && has(scenario, "onUserJoin"))
    return "not-joined";
  // The backend may push only for those who are in it already.
  if (hook === "onBackendUserEvent" && newcomer) return "not-joined";
  if (
    newcomer &&
    has(scenario, "onHongbaoEnd") &&
    scenario.people.size >= HOOK_LIMITS.endPeople
  )
    return "full";
  return null;
}

/** hongbao, as every hook gets it. */
export function hookHongbao(scenario, title) {
  const { hongbao } = scenario;
  return {
    title: title ?? hongbao.title,
    total: hongbao.total,
    raised: hongbao.raised ?? 0,
    unclaimed: hookUnclaimed(scenario),
    openedAt: hongbao.openedAt,
    endsAt: hongbao.endsAt,
    ...(hongbao.units ?? unitFieldsOf(hongbao.points)),
  };
}

/** One of `players`, and `player`: the same shape everywhere. */
export const hookPlayer = ({ user, attempts, pending, state }) => ({
  ...user,
  attempts,
  pending,
  state,
});

const everyRun = (scenario, now, title) => ({
  now,
  params: structuredClone(scenario.params),
  hongbao: hookHongbao(scenario, title),
  state: scenario.state,
  claims: scenario.claims.map((claim) => ({
    ...claim,
    user: { id: claim.user.id, username: claim.user.username },
  })),
});

/** What a submission's hook gets: `source` "viewer", "token" or "backend". */
export function submitInput(
  scenario,
  { user, input = "", param = null, source = "viewer", now, title },
) {
  const own = scenario.people.get(user.id);
  return {
    ...everyRun(scenario, now, title),
    player: {
      // The backend knows only who: the rest is as they last submitted.
      ...(source === "backend" && own ? own.user : userOf(user)),
      attempts: own?.attempts ?? 0,
      pending: own?.pending ?? 0,
      state: own?.state ?? null,
    },
    input,
    param: linkOf(param),
    source,
  };
}

/**
 * What a run without a submission gets: `more` is what its hook has besides
 * (timers, raises, event, events and reason). None there yet at the opening.
 */
export function aloneInput(scenario, hook, { now, title, ...more }) {
  const base = everyRun(scenario, hookNow(hook, now), title);
  if (HOOKS[hook] === "open") return base;
  return { ...base, players: waitingPeople(scenario).map(hookPlayer), ...more };
}

/** onUserTimer's `timers`: whose are due, `[{ person, due }]` (nextTimer). */
export const dueInput = (due) =>
  due.map((item) => ({ player: hookPlayer(item.person), due: item.due }));
/** Those told of are due no more, whatever becomes of the answer's own. */
export function dropDue(due) {
  for (const item of due)
    item.person.timers = item.person.timers.filter(
      (timer) => !item.due.includes(timer),
    );
}

/** A run's seeds: a submission's, the opening's, or the `runs` + 1-th's. */
export function hookSeeds(scenario, hook, player) {
  const { hongbaoId, secret, runs } = scenario;
  if (player)
    return {
      random: submissionSeed(hongbaoId, secret, player.id, player.attempts),
      user: userSeed(hongbaoId, secret, player.id),
    };
  return {
    random:
      HOOKS[hook] === "open"
        ? setupSeed(hongbaoId, secret)
        : wakeSeed(hongbaoId, secret, runs + 1),
  };
}

/** What is public once `asked` is too: `{ shown }` or `{ error }`. */
function revealed(scenario, asked) {
  const { declared, params, shown } = scenario;
  return declared ? revealRows(declared, params, shown, asked) : { shown };
}

/**
 * Why a well written answer still may not be taken: someone who may not be
 * named, a time nothing would run at, too many timers, a param that has no
 * rows to show. In words, or null.
 */
export function hookAnswerProblem(scenario, hook, reading, { now, self }) {
  const people = hookPeopleProblem(hook, reading.others, (id) =>
    hookStanding(scenario, id),
  );
  if (people) return people;
  const unset = hookTimersProblem(hook, reading, scenario.hooks);
  if (unset) return unset;
  const when = {
    now: hookNow(hook, now),
    endsAt: scenario.hongbao.endsAt,
  };
  for (const write of reading.self
    ? [reading.self, ...reading.others]
    : reading.others) {
    const waiting = scenario.people.get(write.id)?.timers ?? [];
    const after = timersAfter(waiting, write.timers, when);
    if ("error" in after)
      return `${hook} 的返回：${self?.id === write.id ? "本人" : write.id} ${after.error}`;
  }
  const { error } = revealed(scenario, reading.reveal);
  return error ? `${hook} 的返回：${error}` : null;
}

/** Settles one: their pending paid, a claim when not 0, nothing left due. */
function settleOne(scenario, person, at) {
  const amount = person.pending;
  person.settled = amount;
  person.pending = 0;
  person.timers = [];
  person.reminders = [];
  scenario.pending -= amount;
  if (amount > 0) {
    scenario.claims.push({
      user: { id: person.user.id, username: person.user.username },
      amount,
      input: person.input,
      at,
    });
    scenario.paid += amount;
  }
  return { id: person.user.id, username: person.user.username, amount };
}

/** Ends it: everyone left is settled, in the order they joined. */
export function endHookScenario(scenario, by, at) {
  scenario.ended = true;
  scenario.endedBy = by;
  scenario.ending = null;
  scenario.timer = null;
  return waitingPeople(scenario).map((person) =>
    settleOne(scenario, person, at),
  );
}

/**
 * Its deadline, or its sender ending it early (`reason` "deadline" or
 * "sender"): nobody submits from now on. With onHongbaoEnd it waits for
 * that run (scenario.ending); without, everyone is settled, and who comes back.
 */
export function closeHookScenario(scenario, reason, at) {
  scenario.timer = null;
  for (const person of scenario.people.values()) {
    person.timers = [];
    person.reminders = [];
  }
  if (!has(scenario, "onHongbaoEnd"))
    return endHookScenario(scenario, reason, at);
  scenario.ending = { reason, at, firstRunAt: null };
  return null;
}

/** Whether onHongbaoEnd, run at `at`, may still ask to be run again. */
export const canRetryEnd = ({ ending }, at) =>
  at < (ending?.firstRunAt ?? at) + HOOK_LIMITS.retryWindowMs;

/** Someone adds `amount` to its pool while it runs (加注). */
export function raiseHookScenario(scenario, amount) {
  scenario.hongbao.total += amount;
  scenario.hongbao.raised = (scenario.hongbao.raised ?? 0) + amount;
}

/**
 * What comes due next: `{ hook, at, due }`, the player timers first when
 * both are due at once, or null. `due` is who onUserTimer would be told of at
 * `now` (when it runs; when it is due unless later): everyone with a timer
 * come due by then, HOOK_LIMITS.people of them at a time.
 */
export function nextTimer(scenario, now = 0) {
  if (scenario.ended || scenario.ending) return null;
  const waiting = waitingPeople(scenario);
  const first = Math.min(
    ...waiting.flatMap(({ timers }) => timers.map(({ at }) => at)),
  );
  if (Number.isFinite(first) && first <= (scenario.timer ?? first)) {
    const until = Math.max(first, now);
    const due = waiting
      .map((person) => ({
        person,
        due: person.timers.filter(({ at }) => at <= until),
      }))
      .filter((item) => item.due.length > 0)
      .slice(0, HOOK_LIMITS.people);
    return { hook: "onUserTimer", at: first, due };
  }
  return scenario.timer === null
    ? null
    : { hook: "onHongbaoTimer", at: scenario.timer, due: [] };
}

/**
 * One run's mark at `at`, its answer read (readHookAnswer) and checked
 * (hookAnswerProblem): the shared state and view; every add moved, what is
 * taken first; each one's own state, view, link parameter, timers and
 * reminders; whoever is to settle, and everyone once it ended the 红包 or
 * nothing is left unclaimed. What moved: `moves` `{ id, username, before,
 * after, add, short, settle, message, notify, last, announce, cut }`, a
 * submission's own person first; `settled` `{ id, username, amount }`;
 * `ended` "judge", "empty", "deadline", "sender" or null.
 */
export function advanceHook(scenario, hook, reading, { at, player, input }) {
  const family = HOOKS[hook];
  const when = { now: hookNow(hook, at), endsAt: scenario.hongbao.endsAt };
  if (player) {
    const { attempts, pending: _pending, state: _state, ...user } = player;
    const known = scenario.people.get(player.id);
    if (known) {
      Object.assign(known, { user, attempts: attempts + 1 });
      if (input !== "") known.input = input;
    } else
      scenario.people.set(player.id, {
        user,
        attempts: attempts + 1,
        pending: 0,
        settled: null,
        state: null,
        view: null,
        param: null,
        input,
        timers: [],
        reminders: [],
      });
  } else if (family !== "open") scenario.runs += 1;
  if (!reading.state.keep) scenario.state = reading.state.value;
  if (!reading.view.keep) scenario.view = reading.view.value;
  if (reading.notices !== null) scenario.notices = reading.notices;
  scenario.shown = revealed(scenario, reading.reveal).shown;
  if (hook === "onHongbaoTimer") scenario.timer = null;
  if (!reading.timer.keep)
    scenario.timer = timerTime(reading.timer.value, when);

  const writes = (
    reading.self ? [reading.self, ...reading.others] : reading.others
  ).map((write) => ({ write, person: scenario.people.get(write.id) }));
  const moved = moveHookMoney(
    hookUnclaimed(scenario),
    writes.map(({ write, person }) => ({
      id: write.id,
      pending: person.pending,
      add: write.add,
    })),
    scenario.hongbao.maxEach,
  );
  const moves = writes.map(({ write, person }, index) => {
    const { before, after, short } = moved.moves[index];
    person.pending = after;
    scenario.pending += after - before;
    for (const own of ["state", "view", "param"])
      if (!write[own].keep) person[own] = write[own].value;
    const { timers = person.timers } = timersAfter(
      person.timers,
      write.timers,
      when,
    );
    person.timers = timers;
    const kept = write.reminders && keptReminders(write.reminders, when);
    if (kept) person.reminders = kept.reminders;
    return {
      id: write.id,
      username: person.user.username,
      before,
      after,
      add: write.add,
      ...(short ? { short } : {}),
      settle: write.settle,
      ...(write.message !== undefined ? { message: write.message } : {}),
      notify: write.notify,
      last: write.last,
      ...(write.announce !== undefined ? { announce: write.announce } : {}),
      ...(kept?.cut ? { cut: kept.cut } : {}),
    };
  });
  const settled = writes
    .filter(({ write }) => write.settle)
    .map(({ person }) => settleOne(scenario, person, at));
  const ended =
    family === "end"
      ? scenario.ending.reason
      : reading.end
        ? "judge"
        : family !== "open" && hookUnclaimed(scenario) === 0
          ? "empty"
          : null;
  if (ended) settled.push(...endHookScenario(scenario, ended, at));
  return { moves, settled, ended };
}

/**
 * One run of `hook` at `at` by `run` (the sandbox: `run(hook, input, seeds,
 * fetch)` answers `{ answer }` or `{ failure, detail }`), and the 红包 moved
 * on. A submission's says who (`user`), `input`, `param` and `source`; the
 * rest take `more`, what their hook is told besides (aloneInput), but for
 * onUserTimer's timers and whether onHongbaoEnd may ask again, worked out
 * here. `{ refused }` when the site would not run it (hookRefusal; "none"
 * or "early" with no timer due). Otherwise what it was given and answered,
 * `reading` as readHookAnswer read it, and `ledger` what it moved: none when
 * it said refuse or retryAfter, which write nothing, as a failure does not.
 */
export async function runHook(
  scenario,
  hook,
  { at, title, user, input, param, source, fetch, ...more },
  run,
) {
  const submits = HOOKS[hook] === "submit";
  if (submits) {
    const refused = hookRefusal(scenario, hook, user.id);
    if (refused) return { refused };
  } else if (scenario.ended) return { refused: "ended" };
  let now = at;
  let due = null;
  if (hook === "onUserTimer" || hook === "onHongbaoTimer") {
    due = nextTimer(scenario, at);
    if (due?.hook !== hook) return { refused: "none" };
    now ??= due.at;
    if (now < due.at) return { refused: "early" };
  }
  if (hook === "onHongbaoEnd") more.canRetry = canRetryEnd(scenario, now);
  const asked = submits
    ? submitInput(scenario, { user, input, param, source, now, title })
    : aloneInput(scenario, hook, {
        now,
        title,
        ...(hook === "onUserTimer" ? { timers: dueInput(due.due) } : {}),
        ...more,
      });
  const { player } = asked;
  const seeds = hookSeeds(scenario, hook, player);
  const started = Date.now();
  const answer = await run(hook, asked, seeds, fetch);
  const ran = {
    hook,
    at: now,
    input: asked,
    seeds,
    answer,
    ms: Date.now() - started,
  };
  if (hook === "onHongbaoEnd") scenario.ending.firstRunAt ??= now;
  if ("failure" in answer) return ran;
  const reading = readHookAnswer(answer.answer, hook, {
    ...(player ? { selfId: player.id } : {}),
    canRetry: asked.canRetry === true,
  });
  if ("error" in reading) return { ...ran, reading };
  if (reading.refuse !== null || reading.retryAfter !== null)
    return { ...ran, reading };
  if (hook === "onUserTimer") dropDue(due.due);
  const problem = hookAnswerProblem(scenario, hook, reading, {
    now,
    self: player,
  });
  if (problem)
    return { ...ran, reading: { error: { kind: "invalid", detail: problem } } };
  const ledger = advanceHook(scenario, hook, reading, {
    at: now,
    player,
    input: asked.input,
  });
  return { ...ran, reading, ledger };
}
