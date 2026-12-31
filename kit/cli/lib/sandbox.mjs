// The local sandbox (协议第 5 节, 开发包的样子): workerd started through the
// Miniflare that comes with wrangler, running judge.js in the same kind of
// Dynamic Worker as the site, with the same compatibility date, nodejs_compat
// and runtime modules. Its fetch() is answered from what the test wrote
// (协议第 9 节); with `live` it goes out from this computer through a
// gateway holding the site's rules (gateway.mjs). Locally the CPU is not
// limited, so each judgment is cut off by the clock instead: past 1 second
// it is a timeout (going out with --live, past the site's 5; wake(), past
// 3), and workerd is thrown away and started afresh, as the site moves to a
// new sandbox after one. A judge.js written with hooks (docs/judge-hooks-
// design.md) runs on the runtime beside this file; one with judge(), on the
// runtime it always had (runtime/frozen/v5.json).
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { pathToFileURL } from "node:url";
import {
  hookRunMs,
  keyParams,
  keyTarget,
  mixedStyles,
  NETWORK_LIMITS,
  namesHooks,
  paramValues,
  readCheckAnswer,
  readDeclarations,
  readExplainAnswer,
  readHookDeclarations,
  readNetwork,
  readSetup,
  resolveHookNetwork,
  resolveNetwork,
  styleOf,
  TEST_HONGBAO_ID,
  tokenAddresses,
  VIEW_PROTOCOL,
} from "../../runtime/index.mjs";
import { fingerprintOf, KitError } from "./files.mjs";
import { LOCAL_JUDGE } from "./signer.mjs";

/** Protocol v5: this runtime on this compatibility date with nodejs_compat. */
export const PROTOCOL = 5;
export const COMPATIBILITY_DATE = "2026-09-01";
/** What runs beside a judge.js with hooks, as hb's scripts/judge-runtime.ts copies it to the site. */
export const SANDBOX_MODULES = Object.freeze([
  "main.mjs",
  "prelude.mjs",
  "tools.mjs",
  "hooks.mjs",
  "reading.mjs",
  "codes.mjs",
  "hash.mjs",
  "money.mjs",
  "network.mjs",
  "random.mjs",
  "text.mjs",
  "time.mjs",
]);
export const TIMEOUT_MS = 1000;
/** wake() has longer, as on the site (docs/judge-wake-design.md §1). */
export const WAKE_TIMEOUT_MS = 3000;
export { SLOW_MS } from "./words.mjs";

const runtimeDir = new URL("../../runtime/", import.meta.url);
const host = readFileSync(new URL("./host.mjs", import.meta.url), "utf8");
const gateway = readFileSync(new URL("./gateway.mjs", import.meta.url), "utf8");
const networkRules = readFileSync(new URL("network.mjs", runtimeDir), "utf8");
const LATE = Symbol("late");

async function loadMiniflare() {
  let wrangler;
  try {
    wrangler = createRequire(import.meta.url).resolve("wrangler/package.json");
  } catch {
    throw new KitError(
      "没找到 wrangler：先在开发包的目录里运行 npm install（本地的沙箱靠它）",
    );
  }
  const fromWrangler = createRequire(wrangler);
  return import(pathToFileURL(fromWrangler.resolve("miniflare")).href);
}

/**
 * The modules of the Dynamic Worker: .js names are modules there. A judge.js
 * with judge() has its protocol's runtime as 红包 opened with it, kept
 * frozen: so today's answers, and a replay's, are the site's.
 */
function modulesWith(code, protocol, style) {
  const modules = {};
  if (style === "judge") {
    const frozen = JSON.parse(
      readFileSync(new URL(`frozen/v${protocol}.json`, runtimeDir), "utf8"),
    );
    for (const [name, js] of Object.entries(frozen)) modules[name] = { js };
  } else
    for (const name of SANDBOX_MODULES)
      modules[name] = { js: readFileSync(new URL(name, runtimeDir), "utf8") };
  modules["judge.js"] = code;
  return modules;
}

/** A failure the way the site's runJudge names it. */
function failureOf(detail) {
  if (/exceeded CPU time limit/i.test(detail))
    return { failure: "timeout", detail };
  if (/exceeded memory limit/i.test(detail))
    return { failure: "memory", detail };
  // workerd gives up at once on a judgment with nothing left that could
  // answer it: it never ends, so it is a timeout, and the sandbox goes on.
  if (/code had hung|never generate a response/i.test(detail))
    return {
      failure: "timeout",
      detail: "代码一直没有返回（在等一个永远不会完成的 Promise）",
    };
  return { failure: "load", detail };
}

/** workerd's answer to one request, or LATE once `waitMs` has passed. */
async function ask(runtime, body, waitMs = TIMEOUT_MS) {
  const request = runtime
    .dispatchFetch("http://judge/", { method: "POST", body })
    .then((response) => response.json());
  // A request given up on still ends (or is killed) later: nothing waits.
  request.catch(() => {});
  let timer;
  const late = new Promise((resolve) => {
    timer = setTimeout(() => resolve(LATE), waitMs);
  });
  try {
    return await Promise.race([request, late]);
  } finally {
    clearTimeout(timer);
  }
}

/**
 * What an answer says beside itself: its console output, and what the code
 * asked of the network, when there is something to say.
 */
const saidBy = (body) => ({
  ...(body.logs?.length ? { logs: body.logs } : {}),
  ...(body.requests?.length || body.unused?.length
    ? { requests: body.requests ?? [], unused: body.unused ?? [] }
    : {}),
});

const described = (answer) =>
  answer && answer !== LATE && typeof answer.host !== "string" ? answer : null;

/** What judge.js exports as `network`: `{ list }` or `{ problems }`. */
function networkOf(answer) {
  const read = described(answer);
  if (!read) return { list: null };
  // The second protocol's runtime marked it in place.
  if (read.network?.unreadable || read.unreadable?.includes("network"))
    return {
      problems: ['network 要是数组，每项是地址或 { param: "地址参数的 key" }'],
    };
  return readNetwork(read.network ?? null);
}

/**
 * A sandbox for this judge.js. `run(submission, seeds, answers)` judges
 * once, the way runTest and judgeNext call it, always keeping console
 * output; fetch() gets `answers` (a test's), or with `live` goes out.
 * `network` is what judge.js exports; `addresses`, what it may ask with
 * `params` (simulate.json's, docs/judge-address-design.md §8) — the list
 * going out with `live`, those of `tokened` with X-Hb-Token signed with
 * `token` (`{ iss, sender, kid, jwk }`, §12.5). `protocol` 1 runs the first protocol's runtime,
 * which has no network. `close()` stops workerd. Call close when done, or
 * the process stays.
 *
 * A judge.js with hooks (`style` "hooks") has `hook(name, input, seeds,
 * answers)` in place of run, setup and wake; one with both a judge() and
 * hooks (`style` "mixed") only its problems.
 */
export async function openSandbox(code, options = {}) {
  const { protocol = PROTOCOL } = options;
  // A name may be only in a comment: what it exports says which it is.
  if (protocol < PROTOCOL || !namesHooks(code))
    return openWith(code, options, "judge");
  const sandbox = await openWith(code, options, "hooks");
  if (sandbox.style !== "judge") return sandbox;
  await sandbox.close();
  return openWith(code, options, "judge");
}

async function openWith(
  code,
  {
    live = false,
    protocol = PROTOCOL,
    keys = {},
    params = {},
    token = null,
    local = null,
  },
  style,
) {
  const { Miniflare, convertV4MiniflareOptions } = await loadMiniflare();
  // The list the gateway lets out, known once judge.js is read; the 密钥
  // it adds (keys.local.json, docs/judge-key-design.md §5).
  let allowed = [];
  let keyed = [];
  let signing = null;
  const options = () =>
    convertV4MiniflareOptions({
      // Request.cf is fetched from Cloudflare and cached in the working
      // directory otherwise: nothing here needs it.
      cf: false,
      workers: [
        {
          name: "judge-host",
          // By contents: a path would be named relative to the working directory.
          modules: [{ type: "ESModule", path: "host.mjs", contents: host }],
          compatibilityDate: COMPATIBILITY_DATE,
          bindings: {
            ID: `${style}:v${protocol}:${fingerprintOf(code)}${live ? ":live" : ""}`,
            COMPATIBILITY_DATE,
            MODULES: modulesWith(code, protocol, style),
            LIVE: live,
          },
          serviceBindings: { GATEWAY: "judge-gateway" },
          workerLoaders: { LOADER: {} },
        },
        {
          name: "judge-gateway",
          modules: [
            { type: "ESModule", path: "gateway.mjs", contents: gateway },
            { type: "ESModule", path: "network.mjs", contents: networkRules },
          ],
          compatibilityDate: COMPATIBILITY_DATE,
          bindings: {
            LIST: JSON.stringify(allowed),
            KEYS: JSON.stringify(keyed),
            HONGBAO: TEST_HONGBAO_ID,
            TOKEN: JSON.stringify(signing),
            LOCAL: local ?? "",
            HOOKS: style === "hooks",
          },
        },
      ],
    });
  // Before the first judgment, two requests main.mjs stops at: one it
  // cannot read starts the Dynamic Worker without importing judge.js, then
  // an empty one imports it. The second's time is judge.js's top level,
  // which the site counts in the first judgment of each sandbox; neither is
  // timed as a judgment here. What they answer, judgments say again.
  const start = async () => {
    const runtime = new Miniflare(options());
    await runtime.ready;
    await ask(runtime, "").catch(() => {});
    const began = Date.now();
    const warm = await ask(runtime, "{}").catch(() => null);
    const hung = warm === LATE;
    return { runtime, hung, loadMs: hung ? null : Date.now() - began };
  };
  let { runtime, hung, loadMs } = await start();
  let restarts = 0;
  // What judge.js exports besides judge: a request main.mjs answers once
  // judge.js is loaded (none in the first protocol).
  const answer =
    hung || protocol === 1
      ? null
      : await ask(runtime, JSON.stringify({ describe: true })).catch(
          () => null,
        );
  const hooked =
    style === "hooks" ? readHookDeclarations(described(answer)) : null;
  // What is there when the code answers nothing its tests say (load, hung).
  const found =
    style === "judge" || !described(answer) || described(answer).error
      ? style
      : styleOf(described(answer));
  const network = !hooked
    ? networkOf(answer)
    : hooked.networkProblems.length > 0
      ? { problems: hooked.networkProblems }
      : { list: hooked.network };
  // The third protocol's meta, params, hongbao and check; the fourth's setup.
  const declarations =
    hooked ?? readDeclarations(protocol >= 3 ? described(answer) : null);
  if (found === "mixed")
    declarations.problems = [mixedStyles(described(answer))];
  const list = "list" in network ? network.list : null;
  // Each 地址参数 as simulate.json fills it; one it gets wrong is said
  // where its params are read.
  const filled = paramValues(declarations.params, params, { local: true });
  const values = "values" in filled ? filled.values : {};
  const addresses = resolveNetwork(list, values);
  const tokened = tokenAddresses(list, values);
  // Going out, the gateway knows the list: workerd again, with it.
  if (live && addresses) {
    allowed = addresses;
    keyed = keyParams(declarations.params)
      .filter(
        (item) =>
          typeof keys[item.key] === "string" &&
          keyTarget(item, values) !== null,
      )
      .map((item) => ({
        to: keyTarget(item, values),
        header: item.header ?? "Authorization",
        value: `${item.prefix ?? "Bearer "}${keys[item.key]}`,
      }));
    if (token && tokened.length > 0)
      signing = {
        ...token,
        hongbao: TEST_HONGBAO_ID,
        judge: LOCAL_JUDGE.id,
        judgeVersion: LOCAL_JUDGE.version,
        addresses: tokened,
      };
    const first = runtime;
    ({ runtime, hung, loadMs } = await start());
    await first.dispose().catch(() => {});
  }
  // Written answers come back at once: waiting buys no time, as on the
  // site, where the clock stops while a request is out. Going out, a
  // judgment or a wake() has the site's 15 seconds in all.
  const waitFor = (ms) =>
    live && addresses ? Math.max(ms, NETWORK_LIMITS.judgmentMs) : ms;
  const waitMs = waitFor(TIMEOUT_MS);
  /** The network of a run with these params, its requests given `answers`. */
  const networkFor = (values, answers) =>
    live && addresses
      ? { list: addresses, mode: "live" }
      : { list: resolveNetwork(list, values), mode: "mock", answers };

  /**
   * The same of one hook: what it may ask by the `only` of each address,
   * or that only another may.
   */
  const hookNetworkFor = (name, values, answers) => {
    const { names, only } = declarations.hooks;
    const mine =
      resolveHookNetwork(
        list,
        only,
        names,
        live && addresses ? filled.values : values,
      )?.[name] ?? null;
    return {
      list: mine,
      ...(mine === null && list !== null ? { elsewhere: true } : {}),
      ...(live && addresses ? { mode: "live" } : { mode: "mock", answers }),
    };
  };

  // A judgment that will not end keeps workerd busy: start a new one.
  const restart = async () => {
    const stuck = runtime;
    ({ runtime, hung } = await start());
    restarts += 1;
    await stuck.dispose().catch(() => {});
  };

  async function run(submission, seeds, answers = []) {
    // A top level that never ends blocks every judgment, as it would online:
    // no judgment is sent, and no new workerd would do better.
    if (hung)
      return {
        failure: "timeout",
        detail: `judge.js 顶层的代码超过 ${TIMEOUT_MS / 1000} 秒还没跑完`,
      };
    try {
      const body = await ask(
        runtime,
        JSON.stringify({
          submission,
          seeds,
          capture: true,
          network: networkFor(submission.params, answers),
        }),
        waitMs,
      );
      if (body === LATE) {
        await restart();
        return {
          failure: "timeout",
          detail: `超过 ${waitMs / 1000} 秒没有判定完`,
        };
      }
      if (typeof body.host === "string") return failureOf(body.host);
      const said = saidBy(body);
      if (body.error)
        return {
          failure: body.error.kind,
          detail: body.error.detail,
          ...said,
        };
      return { verdict: body.verdict, ...said };
    } catch (error) {
      // workerd itself went away: start it again for the next judgment.
      await restart();
      return {
        failure: "unavailable",
        detail: error instanceof Error ? error.message : String(error),
      };
    }
  }

  /**
   * check(params, hongbao) once (协议第三版): `{ problems }`, `{ invalid }`
   * or `{ failure, detail }`, as runTest takes it.
   */
  // The same params and numbers ask check() once: tests share theirs.
  const checked = new Map();
  async function check(params, hongbao) {
    const key = JSON.stringify([params, hongbao]);
    if (!checked.has(key)) checked.set(key, await checkOnce(params, hongbao));
    return checked.get(key);
  }
  async function checkOnce(params, hongbao) {
    if (hung)
      return {
        failure: "timeout",
        detail: `judge.js 顶层的代码超过 ${TIMEOUT_MS / 1000} 秒还没跑完`,
      };
    try {
      const body = await ask(
        runtime,
        JSON.stringify({
          check: { params, hongbao, now: Date.now() },
          capture: true,
        }),
      );
      if (body === LATE) {
        await restart();
        return {
          failure: "timeout",
          detail: `check 超过 ${TIMEOUT_MS / 1000} 秒没有返回`,
        };
      }
      if (typeof body.host === "string") return failureOf(body.host);
      if (body.error)
        return { failure: body.error.kind, detail: body.error.detail };
      return readCheckAnswer(body.answer, declarations.params);
    } catch (error) {
      await restart();
      return {
        failure: "unavailable",
        detail: error instanceof Error ? error.message : String(error),
      };
    }
  }

  /**
   * explain(params, hongbao) once (docs/judge-square-design.md §3.3), as
   * the site asks it while a sender fills the form: `{ hints, warnings,
   * summary }`, `{ invalid }` or `{ failure, detail }`.
   */
  async function explain(params, hongbao) {
    if (hung)
      return {
        failure: "timeout",
        detail: `judge.js 顶层的代码超过 ${TIMEOUT_MS / 1000} 秒还没跑完`,
      };
    try {
      const body = await ask(
        runtime,
        JSON.stringify({
          explain: { params, hongbao, now: Date.now() },
          capture: true,
        }),
      );
      if (body === LATE) {
        await restart();
        return {
          failure: "timeout",
          detail: `explain 超过 ${TIMEOUT_MS / 1000} 秒没有返回`,
        };
      }
      if (typeof body.host === "string") return failureOf(body.host);
      if (body.error)
        return { failure: body.error.kind, detail: body.error.detail };
      return readExplainAnswer(body.answer, declarations.params);
    } catch (error) {
      await restart();
      return {
        failure: "unavailable",
        detail: error instanceof Error ? error.message : String(error),
      };
    }
  }

  /**
   * setup() or wake() (`name`) once, with no one submitting: `{ answer,
   * logs? }` or `{ failure, detail, logs? }`; what a wake() asked of its
   * `network` with it, as run() says it.
   */
  async function askAlone(name, asked, waitMs, network, called = name) {
    if (hung)
      return {
        failure: "timeout",
        detail: `judge.js 顶层的代码超过 ${TIMEOUT_MS / 1000} 秒还没跑完`,
      };
    try {
      const body = await ask(
        runtime,
        JSON.stringify({ [name]: asked, capture: true, network }),
        waitMs,
      );
      if (body === LATE) {
        await restart();
        return {
          failure: "timeout",
          detail: `${called} 超过 ${waitMs / 1000} 秒没有返回`,
        };
      }
      if (typeof body.host === "string") return failureOf(body.host);
      const said = saidBy(body);
      if (body.error)
        return { failure: body.error.kind, detail: body.error.detail, ...said };
      return {
        answer: body.answer ?? null,
        ...(body.bytes !== undefined ? { bytes: body.bytes } : {}),
        ...said,
      };
    } catch (error) {
      await restart();
      return {
        failure: "unavailable",
        detail: error instanceof Error ? error.message : String(error),
      };
    }
  }

  /**
   * setup(params, hongbao, tools) once (协议第四版), at `now`, Math.random()
   * drawn from `seed`: `{ state, view, wakeAt, notices, reveal, unknown,
   * logs? }` as readSetup reads it, or `{ failure, detail, logs? }`. Null
   * before the fourth protocol.
   */
  async function setup(params, hongbao, { now, seed }) {
    if (protocol < VIEW_PROTOCOL) return null;
    const { answer, ...asked } = await askAlone(
      "setup",
      { params, hongbao, now, seed },
      TIMEOUT_MS,
    );
    if ("failure" in asked) return asked;
    const reading = readSetup(answer, protocol);
    return "error" in reading
      ? { failure: "invalid", detail: reading.error.detail, ...asked }
      : { ...reading, ...asked };
  }

  /**
   * wake(input, tools) once (docs/judge-wake-design.md §1), `settled` people
   * paid by then, its randomness drawn from `seed`: `{ answer, logs? }`, as
   * wakeNext and runTest take it, or `{ failure, detail, logs? }`. Its
   * fetch() gets `answers`, or with `live` goes out, as run()'s.
   */
  const wake = (input, { seed, settled }, answers = []) =>
    askAlone(
      "wake",
      { input, settled, seed },
      waitFor(WAKE_TIMEOUT_MS),
      networkFor(input.params, answers),
    );

  /**
   * One hook once (docs/judge-hooks-design.md §2): `{ answer, bytes?, logs? }`
   * or `{ failure, detail, logs? }`, what it asked of its `network` with it,
   * its randomness drawn from `seeds` (`{ random, user? }`). Its fetch() gets
   * `answers`, or with `live` goes out.
   */
  async function hook(name, input, seeds, answers = []) {
    const online = hookNetworkFor(name, input.params, answers);
    const asked = await askAlone(
      "hook",
      { name, input, seeds },
      live && online.list
        ? Math.max(hookRunMs(name), NETWORK_LIMITS.judgmentMs)
        : hookRunMs(name),
      online,
      name,
    );
    return asked;
  }

  return {
    /** "judge", "hooks", or "mixed", which runs nothing. */
    style: found,
    ...(style === "hooks" ? { hook } : { run, setup, wake }),
    check,
    explain,
    /** What judge.js exports as `network`: `{ list }` or `{ problems }`. */
    network,
    /** Its addresses with `params` filled in: null when none. */
    addresses,
    /** Those of them that take X-Hb-Token. */
    tokened,
    /** Those params, read as simulate.json may write them. */
    values,
    /** 协议第三版: meta, params, hongbao and check, with their problems; 第四版's setup; 第五版's wake. */
    declarations,
    /** How many times workerd was started afresh after a timeout. */
    get restarts() {
      return restarts;
    },
    /** How long judge.js's top level took to run, or null if it never ended. */
    loadMs,
    close: () => runtime.dispose(),
  };
}
