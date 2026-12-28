// The sandbox's entry: one request is one judgment. The site (and the kit)
// sends { submission, seeds, capture, network } and gets back
// { verdict, logs } or { error, logs }, with a test's requests when it
// answered them (prelude.mjs). The secret seed never comes here, only this
// submission's two seeds (seeds.mjs). { describe: true } asks what
// judge.js exports besides judge — `network` (协议第 9 节), and from the
// third version `meta`, `params`, `hongbao` and whether it has `check`
// (docs/judge-square-design.md §3, §4), from the fourth whether it has
// `setup` (docs/judge-page-design.md §2), and `form`, its author's own page
// to fill the params on (docs/judge-wake-design.md §7.2) — for a deploy to
// check.
// { check: { params, hongbao, now } } runs check(params, hongbao) once;
// { explain: { params, hongbao, now } } runs explain(params, hongbao) once,
// as a sender fills the form (docs/judge-square-design.md §3.3);
// { setup: { params, hongbao, now, seed } } runs setup(params, hongbao,
// tools) once, at opening, Math.random() drawn from `seed` (seeds.mjs);
// { wake: { input, settled, seed } } runs wake(input, tools) once, when it
// is due (docs/judge-wake-design.md §1), `settled` people paid so far.
// Fourth protocol: an answer's view.data is one level below its state.
// Fifth (docs/multi-prize-design.md §3): submission.player is this
// person's own; an answer's others[i].view.data is three below its state.

import { NETWORK_REASONS } from "./network.mjs";
import { begin, finish } from "./prelude.mjs";
import { createRandom } from "./random.mjs";
import { createSetupTools, createTools } from "./tools.mjs";
import { LIMITS, nestsDeeper } from "./verdict.mjs";

/** The exports a deploy reads, as data. */
const DESCRIBED = ["network", "meta", "params", "hongbao", "form"];
/** check() has no submission to seed it: Math.random() is the same for all. */
const CHECK_SEED = "0".repeat(64);
const encoder = new TextEncoder();

// The sender's code loads at the first judgment, so the prelude has always
// fixed the time, Math.random() and console before any of its lines run.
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
 * What judge.js exports besides judge, as JSON for the site to read: each
 * of DESCRIBED (null when absent; listed in `unreadable` when it does not
 * turn into JSON) and whether `check` is a function.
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
  for (const name of ["check", "setup", "explain", "wake"])
    answer[name] =
      code[name] === undefined ? null : typeof code[name] === "function";
  return answer;
}

/** The JSON parts of an answer, where they are, deepest first. */
function partsOf(answer) {
  const others = Array.isArray(answer.others) ? answer.others : [];
  return [
    ...others.flatMap((other, index) => [
      [`others 第 ${index + 1} 项的 view.data`, other?.view?.data],
      [`others 第 ${index + 1} 项的 state`, other?.state],
    ]),
    ["player.view.data", answer.player?.view?.data],
    ["player.state", answer.player?.state],
    ["view.data", answer.view?.data],
    ["state", answer.state],
  ];
}

/**
 * An answer nested too deep for JSON.stringify here on one machine and
 * not another: the same refusal for all (verdict.mjs, state's depth), or
 * null. `name` is what it answered for ("" for judge()).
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
  const detail = where
    ? `${where} 嵌套超过 ${LIMITS.stateDepth} 层`
    : "返回的值转不成 JSON";
  return { kind: "invalid", detail: name ? `${name} 的 ${detail}` : detail };
}

/**
 * setup() or wake() (`name`) once, called by `call`, with no one
 * submitting and no network: its answer, at most `bytes` as JSON, or how
 * it failed.
 */
async function runAlone(name, call, { bytes = Infinity, ...run }) {
  begin(run);
  let answer;
  try {
    answer = await call();
  } catch (error) {
    const { logs } = finish();
    return reply({ error: { kind: "threw", detail: explain(error) }, logs });
  }
  const { logs } = finish();
  const invalid = (detail) =>
    reply({ error: { kind: "invalid", detail }, logs });
  const deep = tooDeep(answer, name);
  if (deep) return reply({ error: deep, logs });
  try {
    if (
      bytes < Infinity &&
      encoder.encode(JSON.stringify(answer ?? null)).length > bytes
    )
      return invalid(`${name} 返回的值超过 ${bytes / 1024 / 1024} MB`);
    return reply({ answer: answer ?? null, logs });
  } catch {
    return invalid(`${name} 返回的值转不成 JSON`);
  }
}

/** setup(params, hongbao, tools) once at opening: no one is paid yet. */
function runSetup(code, { params, hongbao, now, seed }, capture) {
  if (typeof code.setup !== "function") return reply({ answer: null });
  const { tools, next } = createSetupTools(
    { hongbao: { ...hongbao, unclaimed: hongbao?.total }, settled: 0, now },
    seed,
  );
  return runAlone(
    "setup",
    () => code.setup(structuredClone(params), structuredClone(hongbao), tools),
    { now, next, capture },
  );
}

/** wake(input, tools) once, when it is due (docs/judge-wake-design.md §1). */
function runWake(code, { input, settled, seed }, capture) {
  if (typeof code.wake !== "function")
    return reply({
      error: { kind: "invalid", detail: "judge.js 没有导出 wake 函数" },
    });
  const { hongbao, now } = input;
  const { tools, next } = createSetupTools({ hongbao, settled, now }, seed);
  return runAlone("wake", () => code.wake(structuredClone(input), tools), {
    now,
    next,
    capture,
    why: NETWORK_REASONS.wake,
    bytes: LIMITS.wakeBytes,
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
      submission,
      seeds,
      capture,
      network,
      describe,
      check,
      setup,
      wake,
      explain: explaining,
    } = await request.json();
    let code;
    try {
      loading ??= import("./judge.js");
      code = await loading;
    } catch (error) {
      return reply({ error: { kind: "load", detail: explain(error) } });
    }
    if (typeof code.judge !== "function")
      return reply({
        error: { kind: "no-judge", detail: "judge.js 没有导出 judge 函数" },
      });
    if (describe === true) return reply(exported(code));
    if (check) return runOnParams(code, "check", check, capture);
    if (explaining) return runOnParams(code, "explain", explaining, capture);
    if (setup) return runSetup(code, setup, capture);
    if (wake) return runWake(code, wake, capture);
    const { tools, next } = createTools(submission, seeds);
    begin({ now: submission.now, next, capture, network: network ?? null });
    let verdict;
    try {
      verdict = await code.judge(structuredClone(submission), tools);
    } catch (error) {
      const { logs, ...asked } = finish();
      return reply({
        error: { kind: "threw", detail: explain(error) },
        logs,
        ...asked,
      });
    }
    const { logs, ...asked } = finish();
    const deep = tooDeep(verdict, "");
    if (deep) return reply({ error: deep, logs, ...asked });
    try {
      return reply({ verdict, logs, ...asked });
    } catch {
      return reply({
        error: { kind: "invalid", detail: "返回的值转不成 JSON" },
        logs,
        ...asked,
      });
    }
  },
};
