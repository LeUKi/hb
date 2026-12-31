// The sandbox's entry: one request is one run of one hook (docs/judge-hooks-
// design.md §2). The site (and the kit) sends { hook: { name, input, seeds },
// capture, network } and gets back { answer, logs } or { error, logs }, with
// a test's requests when it answered them (prelude.mjs). The secret seed
// never comes here, only this run's: a submission's two (seeds.mjs
// submissionSeed, userSeed), anything else's one as `random`.
// { describe: true } asks what judge.js exports, for a deploy to check: the
// data of DESCRIBED, which hooks it has, and whether it still has a judge(),
// setup() or wake() — the old style, which never runs here but on the
// runtime it always had (frozen/v5.json).
// { check: { params, hongbao, now } } runs check(params, hongbao) once;
// { explain: { params, hongbao, now } } runs explain(params, hongbao) once,
// as a sender fills the form (docs/judge-square-design.md §3.3).

import { HOOK_LIMITS, HOOK_NAMES, HOOKS } from "./hooks.mjs";
import { begin, finish } from "./prelude.mjs";
import { createRandom } from "./random.mjs";
import { LIMITS, nestsDeeper } from "./reading.mjs";
import { createHookTools } from "./tools.mjs";

/** The exports a deploy reads, as data. */
const DESCRIBED = ["network", "backend", "meta", "params", "hongbao", "form"];
/** What only the old style exports. */
const OLD_STYLE = ["judge", "setup", "wake"];
/** check() has no submission to seed it: Math.random() is the same for all. */
const CHECK_SEED = "0".repeat(64);
const encoder = new TextEncoder();

// The sender's code loads at the first run, so the prelude has always fixed
// the time, Math.random() and console before any of its lines run.
let loading;

function reply(body) {
  return new Response(JSON.stringify(body), {
    headers: { "content-type": "application/json" },
  });
}

function explain(error) {
  if (error instanceof Error)
    return `${error.name}: ${error.message}`.slice(0, 500);
  return String(error).slice(0, 500);
}

/**
 * What judge.js exports, as JSON for the site to read: each of DESCRIBED
 * (null when absent; listed in `unreadable` when it does not turn into
 * JSON), whether `check` and `explain` are functions, `hooks` by name
 * (whether each is a function) and which of OLD_STYLE it has.
 */
function exported(code) {
  const answer = { unreadable: [] };
  for (const name of DESCRIBED) {
    if (code[name] === undefined) {
      answer[name] = null;
      continue;
    }
    try {
      answer[name] = JSON.parse(JSON.stringify(code[name])) ?? null;
    } catch {
      answer[name] = null;
      answer.unreadable.push(name);
    }
  }
  for (const name of ["check", "explain"])
    answer[name] =
      code[name] === undefined ? null : typeof code[name] === "function";
  answer.hooks = Object.fromEntries(
    HOOK_NAMES.filter((name) => code[name] !== undefined).map((name) => [
      name,
      typeof code[name] === "function",
    ]),
  );
  answer.old = OLD_STYLE.filter((name) => code[name] !== undefined);
  return answer;
}

/** The JSON parts of an answer, where they are, deepest first. */
function partsOf(answer) {
  const players = Array.isArray(answer.players) ? answer.players : [];
  return [
    ...players.flatMap((player, index) => [
      [`players 第 ${index + 1} 项的 view.data`, player?.view?.data],
      [`players 第 ${index + 1} 项的 state`, player?.state],
    ]),
    ["view.data", answer.view?.data],
    ["state", answer.state],
  ];
}

/**
 * An answer nested too deep for JSON.stringify here on one machine and
 * not another: the same refusal for all (reading.mjs, state's depth), or
 * null.
 */
function tooDeep(answer, name) {
  if (
    answer === null ||
    typeof answer !== "object" ||
    !nestsDeeper(answer, LIMITS.stateDepth + 4)
  )
    return null;
  const [where] =
    partsOf(answer).find(([, part]) => nestsDeeper(part, LIMITS.stateDepth)) ??
    [];
  return {
    kind: "invalid",
    detail: `${name} 的返回：${
      where ? `${where} 嵌套超过 ${LIMITS.stateDepth} 层` : "要能转成 JSON"
    }`,
  };
}

/** One hook, run once: its answer, or how it failed. */
async function runHook(code, { name, input, seeds }, capture, network) {
  const hook = Object.hasOwn(HOOKS, name) ? code[name] : undefined;
  if (typeof hook !== "function")
    return reply({
      error: { kind: "invalid", detail: `judge.js 没有导出 ${name}` },
    });
  const { tools, next } = createHookTools(input, seeds);
  begin({ now: input.now, next, capture, network });
  let answer;
  try {
    answer = await hook(structuredClone(input), tools);
  } catch (error) {
    const said = finish();
    return reply({ error: { kind: "threw", detail: explain(error) }, ...said });
  }
  const said = finish();
  const invalid = (detail) =>
    reply({
      error: { kind: "invalid", detail: `${name} 的返回：${detail}` },
      ...said,
    });
  const deep = tooDeep(answer, name);
  if (deep) return reply({ error: deep, ...said });
  let text;
  try {
    text = JSON.stringify(answer ?? null);
  } catch {
    return invalid("要能转成 JSON");
  }
  if (text === undefined) return invalid("要能转成 JSON");
  const bytes = encoder.encode(text).length;
  if (bytes > HOOK_LIMITS.answerBytes)
    return invalid(`超过 ${HOOK_LIMITS.answerBytes / 1024 / 1024} MB`);
  // Written once: a whole answer may be a megabyte.
  const rest = JSON.stringify({ bytes, ...said }).slice(1);
  return new Response(`{"answer":${text},${rest}`, {
    headers: { "content-type": "application/json" },
  });
}

/**
 * check(params, hongbao) or explain(params, hongbao) once: its answer, or
 * how it failed. Neither has a submission to seed it.
 */
async function runOnParams(code, name, { params, hongbao, now }, capture) {
  if (typeof code[name] !== "function")
    return reply({ answer: name === "check" ? [] : null });
  begin({ now, next: createRandom(CHECK_SEED).api.next, capture });
  let answer;
  try {
    answer = await code[name](
      structuredClone(params),
      structuredClone(hongbao),
    );
  } catch (error) {
    const { logs } = finish();
    return reply({ error: { kind: "threw", detail: explain(error) }, logs });
  }
  const { logs } = finish();
  try {
    return reply({ answer: answer ?? null, logs });
  } catch {
    return reply({
      error: { kind: "invalid", detail: `${name} 返回的值转不成 JSON` },
      logs,
    });
  }
}

export default {
  async fetch(request) {
    const {
      hook,
      capture,
      network,
      describe,
      check,
      explain: explaining,
    } = await request.json();
    let code;
    try {
      loading ??= import("./judge.js");
      code = await loading;
    } catch (error) {
      return reply({ error: { kind: "load", detail: explain(error) } });
    }
    if (describe === true) return reply(exported(code));
    if (check) return runOnParams(code, "check", check, capture);
    if (explaining) return runOnParams(code, "explain", explaining, capture);
    if (hook) return runHook(code, hook, capture, network ?? null);
    return reply({ error: { kind: "invalid", detail: "没有说要执行什么" } });
  },
};
