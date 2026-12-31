// One judgment in a 代码判定红包's sandbox: the sender's judge.js beside the
// runtime from kit/runtime, in its own Dynamic Worker with no bindings and
// no secrets (docs/programmable-hongbao-design.md §4, §7). Its network is
// none, or for a 联网 红包 the gateway (gateway.ts, §9.7).
import { JUDGE_PROTOCOL } from "@hb/contracts";
import type {
  FetchAnswer,
  HookName,
  Submission,
  WakeInput,
} from "../../../../kit/judge";
import frozenV1 from "../../../../kit/runtime/frozen/v1.json";
import frozenV2 from "../../../../kit/runtime/frozen/v2.json";
import frozenV3 from "../../../../kit/runtime/frozen/v3.json";
import frozenV4 from "../../../../kit/runtime/frozen/v4.json";
import frozenV5 from "../../../../kit/runtime/frozen/v5.json";
import {
  HOOK_LIMITS,
  HOOKS,
  LIMITS,
  NETWORK_LIMITS,
  sha256Text,
} from "../../../../kit/runtime/index.mjs";
import type { ApiBindings } from "../env";
import runtime from "./runtime.generated.json";

/**
 * Protocol v5: this compatibility date with nodejs_compat. A judge.js with
 * judge() runs beside its protocol's runtime as 红包 opened with it; one with
 * hooks (docs/judge-hooks-design.md §1) beside runtime.generated.json.
 */
export { JUDGE_PROTOCOL };

const COMPATIBILITY_DATE = "2026-09-01";
/** The sandbox is killed past about cpuMs + 2 s; the caller stops waiting first. */
const CPU_MS = 50;
export const JUDGE_WAIT_MS = 1000;
/** wake() may go through everyone (docs/judge-wake-design.md §1). */
const WAKE_CPU_MS = 200;
export const WAKE_WAIT_MS = 3000;
/**
 * What of a wake()'s answer is read at most: main.mjs holds the answer to
 * LIMITS.wakeBytes, but shares its isolate with judge.js. Its console
 * output comes with it when kept.
 */
const WAKE_REPLY_BYTES = LIMITS.wakeBytes + 1024;
const HOOK_REPLY_BYTES = HOOK_LIMITS.answerBytes + 64 * 1024;
const WAKE_LOG_BYTES = 3 * 1024 * 1024;
/**
 * A 联网 judgment or wake(), all of it (§9.3). Its requests are waited for;
 * the rest of it still has JUDGE_WAIT_MS, or WAKE_WAIT_MS (session.ts's
 * deadline).
 */
export const NETWORK_WAIT_MS = NETWORK_LIMITS.judgmentMs;

/** A wait in words: "1 秒", "15 秒", "50 毫秒". */
const waitText = (ms: number) =>
  ms % 1000 === 0 ? `${ms / 1000} 秒` : `${ms} 毫秒`;

export type SandboxFailure =
  /** judge.js would not load: a syntax error or a throw at its top level. */
  | "load"
  | "no-judge"
  | "threw"
  /** Its answer is not JSON (the protocol itself is read by readVerdict). */
  | "invalid"
  | "timeout"
  | "memory"
  /** Dynamic Workers failed us: not the code's fault. */
  | "unavailable";

/** A test's requests against the answers it wrote (kit/runtime/testing.mjs). */
type Asked = {
  requests?: {
    method: string;
    url: string;
    body?: string;
    unanswered?: true;
  }[];
  unused?: { method: string; url: string }[];
};

export type SandboxOutcome = (
  | { verdict: unknown; logs?: string[] }
  | {
      failure: SandboxFailure;
      detail: string;
      logs?: string[];
      /**
       * A timeout the runtime cut short at once: nothing is left running in
       * its sandbox, so the next judgment can go on in it.
       */
      hung?: true;
    }
) &
  Asked;

/** The kinds main.mjs itself reports. */
const REPORTED = new Set<SandboxFailure>([
  "load",
  "no-judge",
  "threw",
  "invalid",
]);

// Dynamic Workers take .js names as modules; the runtime's .mjs files say so.
const modulesOf = (copy: Record<string, string>) =>
  Object.fromEntries(Object.entries(copy).map(([name, js]) => [name, { js }]));
const runtimeModules: Record<number, Record<string, { js: string }>> = {
  1: modulesOf(frozenV1),
  2: modulesOf(frozenV2),
  3: modulesOf(frozenV3),
  4: modulesOf(frozenV4),
  5: modulesOf(frozenV5),
};
const hookModules = modulesOf(runtime);

/**
 * The isolate's ID: the protocol and the code's fingerprint, so a day's
 * claims on one code share one Dynamic Worker and only code changes make a
 * new one; a 联网 红包's own after it (§9.7), so the gateway it goes out
 * through knows whose it is. `fresh` > 0 moves past an isolate stuck in a
 * slow judgment.
 */
export function sandboxId(
  fingerprint: string,
  fresh = 0,
  protocol = JUDGE_PROTOCOL,
  networkedFor?: string,
) {
  return `judge:v${protocol}:${fingerprint}${networkedFor ? `:${networkedFor}` : ""}${fresh > 0 ? `:${fresh}` : ""}`;
}

const releases = new Map<object, string>();
const releaseOf = (copy: Record<string, string>) => {
  let release = releases.get(copy);
  if (release === undefined) {
    release = sha256Text(JSON.stringify(copy)).slice(0, 8);
    releases.set(copy, release);
  }
  return release;
};

/**
 * What the loader keeps an isolate by: its sandboxId and, on the current
 * protocol, which runtime this release gives it. An isolate loaded before a
 * release can still be handed out after it, and an older main.mjs takes a
 * request it does not know for something else. Earlier protocols' runtimes
 * are frozen and never change; so is judge()'s on this one, whose ID is what
 * it was before the hooks. 用量 stays by sandboxId, so the day of a release
 * may have a few 份 more than it counts.
 */
function loaderId(id: string, protocol: number, hooks: boolean) {
  if (hooks) return `${id}@h${releaseOf(runtime)}`;
  return protocol === JUDGE_PROTOCOL ? `${id}@${releaseOf(frozenV5)}` : id;
}

/**
 * The network a judgment has: none; a test's written answers (`mock`); or
 * out through `outbound`, the gateway made for this 红包 (`live`).
 */
export type JudgeNetwork =
  | {
      mode: "mock";
      list: string[] | null;
      answers: readonly FetchAnswer[];
      elsewhere?: boolean;
    }
  | {
      mode: "live";
      list: string[];
      activityId: string;
      outbound: Fetcher;
    }
  /** This hook asks nothing, though another may (`only`). */
  | { mode: "none"; elsewhere: true };

/** The network a run has, as main.mjs is told it. */
const networkBody = (network?: JudgeNetwork) =>
  !network
    ? null
    : network.mode === "mock"
      ? {
          list: network.list,
          mode: "mock",
          answers: network.answers,
          ...(network.elsewhere ? { elsewhere: true } : {}),
        }
      : network.mode === "none"
        ? { list: null, mode: "live", elsewhere: true }
        : { list: network.list, mode: "live" };

/**
 * A test's requests (written answers only: a claim's or a 定时更新's are the
 * gateway's to keep, where the code cannot reach).
 */
const askedOf = (network: JudgeNetwork | undefined, body: Asked): Asked =>
  network?.mode === "mock" && (body.requests?.length || body.unused?.length)
    ? { requests: body.requests ?? [], unused: body.unused ?? [] }
    : {};

export type JudgeRun = {
  code: string;
  fingerprint: string;
  submission: Submission;
  /** This submission's and this person's seeds (kit/runtime/seeds.mjs). */
  seeds: { submission: string; user: string };
  /** Keep console output: a deploy, never a claim. */
  capture?: boolean;
  fresh?: number;
  waitMs?: number;
  /** The protocol the 红包 runs (JUDGE_PROTOCOL for a deploy). */
  protocol?: number;
  /** Its judge.js is written with hooks: another runtime (loaderId). */
  hooks?: boolean;
  network?: JudgeNetwork;
  /**
   * When to give up, if not after `waitMs`: a 联网 judgment's or wake()'s
   * clock, which stops while a request is out (session.ts).
   */
  timer?: { late: Promise<"compute" | "total">; stop: () => void };
};

function classify(error: unknown, loading: boolean): SandboxOutcome {
  const detail = String(error instanceof Error ? error.message : error).slice(
    0,
    500,
  );
  if (/exceeded CPU time limit/i.test(detail))
    return { failure: "timeout", detail };
  if (/exceeded memory limit/i.test(detail))
    return { failure: "memory", detail };
  // The runtime gives up at once on a judgment nothing is left to answer
  // (it awaits a promise that never settles): it would never end, so it is
  // a timeout, and its sandbox goes on, as the kit has it
  // (kit/cli/lib/sandbox.mjs).
  if (/code had hung|never generate a response|runtime canceled/i.test(detail))
    return {
      failure: "timeout",
      detail: "代码一直没有返回（在等一个永远不会完成的 Promise）",
      hung: true,
    };
  // Only code that does not compile fails to start this way; a throw at its
  // top level comes back from main.mjs. Local workerd says "Uncaught
  // SyntaxError: …" in its message; Cloudflare throws the SyntaxError itself,
  // its message without the name ("Unexpected token ':'"). Anything else is
  // taken as the platform failing us, and code that loaded once (its deploy
  // passed) only fails to load again if it does.
  const syntax = error instanceof Error && error.name === "SyntaxError";
  if (loading && (syntax || /Uncaught|SyntaxError/.test(detail)))
    return {
      failure: "load",
      detail:
        syntax && !detail.includes("SyntaxError")
          ? `SyntaxError: ${detail}`.slice(0, 500)
          : detail,
    };
  // What the platform said, for the next time it fails us.
  console.warn("judge_unavailable", {
    loading,
    name: error instanceof Error ? error.name : typeof error,
    detail,
  });
  return { failure: "unavailable", detail };
}

/** This code's Dynamic Worker (a fresh one by `fresh`), its CPU limited. */
function judgeEntrypoint(
  env: ApiBindings,
  run: Pick<
    JudgeRun,
    "code" | "fingerprint" | "fresh" | "protocol" | "hooks" | "network"
  >,
  cpuMs = CPU_MS,
) {
  const protocol = run.protocol ?? JUDGE_PROTOCOL;
  const hooks = run.hooks === true;
  const modules = hooks ? hookModules : runtimeModules[protocol];
  if (!modules) throw new Error(`No runtime for protocol ${protocol}`);
  const live = run.network?.mode === "live" ? run.network : null;
  return env.LOADER.get(
    loaderId(
      sandboxId(run.fingerprint, run.fresh, protocol, live?.activityId),
      protocol,
      hooks,
    ),
    async () => ({
      compatibilityDate: COMPATIBILITY_DATE,
      compatibilityFlags: ["nodejs_compat"],
      mainModule: "main.mjs",
      modules: { ...modules, "judge.js": run.code },
      globalOutbound: live ? live.outbound : null,
    }),
  ).getEntrypoint(undefined, { limits: { cpuMs } });
}

/**
 * Before a 部署's first judgment on a sandbox: the two requests the kit
 * makes (kit/cli/lib/sandbox.mjs), which main.mjs stops at — one it cannot
 * read starts the Dynamic Worker, an empty one imports judge.js — so the
 * start and judge.js's top level are not timed as a judgment (最慢). The
 * same Worker ID on the same day: no further 份 (§7). What they answer the
 * judgments say again; each is waited on JUDGE_WAIT_MS at most. A 联网
 * 红包's own sandbox (`network`) for its 定时更新; code loading asks nothing.
 */
export async function warmJudge(
  env: ApiBindings,
  run: Pick<
    JudgeRun,
    "code" | "fingerprint" | "fresh" | "protocol" | "hooks" | "network"
  >,
) {
  const entrypoint = judgeEntrypoint(env, run);
  for (const body of ["", "{}"]) {
    let timer: ReturnType<typeof setTimeout> | undefined;
    await Promise.race([
      entrypoint
        .fetch("http://judge/", { method: "POST", body })
        .then((response) => response.text())
        .catch(() => {}),
      new Promise((resolve) => {
        timer = setTimeout(resolve, JUDGE_WAIT_MS);
      }),
    ]);
    clearTimeout(timer);
  }
}

/**
 * What judge.js exports besides judge, read by main.mjs once it is loaded:
 * `network` (§9.2) and from v3 `meta`, `params`, `hongbao` and `check`
 * (docs/judge-square-design.md §3, §4), each as JSON (null for none, named
 * in `unreadable` when it is not JSON), as `described`. Code that will not
 * load, or has no judge, says so as a deploy's failure; `described` is null
 * when the sandbox could not say in time. readNetwork and readDeclarations
 * read it.
 */
export async function describeJudge(
  env: ApiBindings,
  run: Pick<JudgeRun, "code" | "fingerprint" | "fresh" | "hooks">,
): Promise<
  | { described: Record<string, unknown> | null }
  | { failure: SandboxFailure; detail: string }
> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const answer = await Promise.race([
      judgeEntrypoint(env, run)
        .fetch("http://judge/", {
          method: "POST",
          body: JSON.stringify({ describe: true }),
        })
        .then((response) => response.json<Record<string, unknown>>()),
      new Promise<null>((resolve) => {
        timer = setTimeout(() => resolve(null), JUDGE_WAIT_MS);
      }),
    ]);
    if (!answer || typeof answer !== "object") return { described: null };
    if ("network" in answer) return { described: answer };
    // main.mjs's own words (load, no-judge); judge.js can forge them, and
    // only fails its own deploy.
    const error = answer.error as
      | { kind?: SandboxFailure; detail?: unknown }
      | undefined;
    return error && typeof error === "object"
      ? {
          failure:
            error.kind && REPORTED.has(error.kind) ? error.kind : "invalid",
          detail: String(error.detail ?? "").slice(0, 500),
        }
      : { described: null };
  } catch (error) {
    const outcome = classify(error, true);
    return "failure" in outcome
      ? { failure: outcome.failure, detail: outcome.detail }
      : { described: null };
  } finally {
    clearTimeout(timer);
  }
}

/** A reply's text, or null once it is longer than `bytes`. */
async function textWithin(response: Response, bytes: number) {
  const reader = response.body?.getReader();
  if (!reader) return "";
  const decoder = new TextDecoder();
  let text = "";
  let length = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) return text + decoder.decode();
    length += value.byteLength;
    if (length > bytes) {
      reader.cancel().catch(() => {});
      return null;
    }
    text += decoder.decode(value, { stream: true });
  }
}

/** What setup(), check(), explain() or wake() answered, or how it failed. */
export type AskOutcome = (
  | { answer: unknown; logs?: string[] }
  | {
      failure: SandboxFailure;
      detail: string;
      logs?: string[];
      /** As SandboxOutcome's: its sandbox can go on. */
      hung?: true;
    }
) &
  Asked;

/**
 * One request main.mjs answers with `{ answer }` once judge.js is loaded:
 * what it answered, or how it failed, cut off after `waitMs`, or by the
 * run's own `timer` (runJudge's). `name` says what timed out; `loading` is
 * runJudge's; `bytes` is the longest reply read, when it has a limit.
 */
async function askJudge(
  env: ApiBindings,
  run: Pick<
    JudgeRun,
    | "code"
    | "fingerprint"
    | "fresh"
    | "protocol"
    | "hooks"
    | "network"
    | "timer"
  >,
  body: Record<string, unknown>,
  name: string,
  {
    waitMs = JUDGE_WAIT_MS,
    cpuMs,
    loading = true,
    bytes,
  }: {
    waitMs?: number;
    cpuMs?: number;
    loading?: boolean;
    bytes?: number;
  } = {},
): Promise<AskOutcome> {
  const request = judgeEntrypoint(env, run, cpuMs)
    .fetch("http://judge/", { method: "POST", body: JSON.stringify(body) })
    .then((response) =>
      bytes === undefined ? response.text() : textWithin(response, bytes),
    );
  request.catch(() => {});
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = run.timer
    ? run.timer.late.then((late) => ({ late }))
    : new Promise<{ late: "all" }>((resolve) => {
        timer = setTimeout(() => resolve({ late: "all" }), waitMs);
      });
  try {
    const text = await Promise.race([request, late]);
    if (text !== null && typeof text === "object")
      return {
        failure: "timeout",
        detail:
          text.late === "compute"
            ? `除了等网络，${name} 超过 ${waitText(waitMs)}没有返回`
            : `${name} 超过 ${waitText(text.late === "total" ? NETWORK_WAIT_MS : waitMs)}没有返回`,
      };
    if (text === null)
      return { failure: "invalid", detail: `${name} 返回的值太大` };
    const read = JSON.parse(text) as {
      answer?: unknown;
      error?: { kind: SandboxFailure; detail: string };
      logs?: string[];
    } & Asked;
    const said = {
      ...(read.logs?.length ? { logs: read.logs } : {}),
      ...askedOf(run.network, read),
    };
    if (read.error) {
      const kind = REPORTED.has(read.error.kind) ? read.error.kind : "invalid";
      return {
        // Checked code that stops loading is the platform's failure, as
        // runJudge has it.
        failure: kind === "load" && !loading ? "unavailable" : kind,
        detail: String(read.error.detail ?? "").slice(0, 500),
        ...said,
      };
    }
    return { answer: read.answer ?? null, ...said };
  } catch (error) {
    const outcome = classify(error, loading);
    return "failure" in outcome
      ? {
          failure: outcome.failure,
          detail: outcome.detail,
          ...(outcome.hung ? { hung: true as const } : {}),
        }
      : { failure: "unavailable", detail: `${name} 没有返回` };
  } finally {
    clearTimeout(timer);
    run.timer?.stop();
  }
}

/**
 * Whether what went wrong may well pass: the platform failed us, or no
 * answer came in time (the wait counts the sandbox starting too). Code left
 * waiting for good is its own fault.
 */
export const mayPass = (
  outcome: object,
): outcome is { failure: SandboxFailure; detail: string } =>
  "failure" in outcome &&
  (outcome.failure === "unavailable" || outcome.failure === "timeout") &&
  !("hung" in outcome);

/** Asked once more when what went wrong may pass, the sandbox up by now. */
export async function askedTwice<T extends object>(ask: () => Promise<T>) {
  const outcome = await ask();
  return mayPass(outcome) ? ask() : outcome;
}

/**
 * check(params, hongbao) once (docs/judge-square-design.md §3 校验), in the
 * same 判定器 as its judgments: what it answered (for readCheckAnswer), or
 * how it failed.
 */
export function checkParamsInJudge(
  env: ApiBindings,
  run: Pick<JudgeRun, "code" | "fingerprint" | "fresh" | "hooks">,
  input: { params: unknown; hongbao: unknown },
) {
  return askJudge(env, run, { check: { ...input, now: Date.now() } }, "check");
}

/**
 * explain(params, hongbao) once as a sender fills the form
 * (docs/judge-square-design.md §3.3), in the same 判定器: what it
 * answered (for readExplainAnswer), or how it failed.
 */
export function explainParamsInJudge(
  env: ApiBindings,
  run: Pick<JudgeRun, "code" | "fingerprint" | "fresh" | "hooks">,
  input: { params: unknown; hongbao: unknown },
) {
  return askJudge(
    env,
    run,
    { explain: { ...input, now: Date.now() } },
    "explain",
  );
}

/**
 * setup(params, hongbao, tools) once at opening (docs/judge-page-design.md
 * §2, protocol 4), at `now`, Math.random() drawn from `seed` (setupSeed):
 * what it answered (for readSetup), or how it failed. Its tools tell the
 * time by `now` and write amounts by the 红包's `step`.
 */
export function setupInJudge(
  env: ApiBindings,
  run: Pick<JudgeRun, "code" | "fingerprint" | "fresh" | "protocol">,
  input: { params: unknown; hongbao: unknown; now: number; seed: string },
) {
  return askJudge(env, run, { setup: input }, "setup");
}

/**
 * wake(input, tools) once, when it is due (docs/judge-wake-design.md §1),
 * at `input.now`, tools.random and Math.random() drawn from `seed`
 * (wakeSeed), `settled` people paid by then: what it answered (for
 * readWake and wakeOthersProblem), or how it failed, as runJudge says it
 * (`loading` is runJudge's). Its `network` and `timer` are a judgment's: a
 * 联网 红包's wake() goes out as its judge() does, in the same 判定器.
 */
export function wakeInJudge(
  env: ApiBindings,
  run: Pick<
    JudgeRun,
    | "code"
    | "fingerprint"
    | "fresh"
    | "protocol"
    | "capture"
    | "network"
    | "timer"
  >,
  wake: { input: WakeInput; settled: number; seed: string },
  loading = false,
): Promise<AskOutcome> {
  const capture = run.capture === true;
  const body = { wake, capture, network: networkBody(run.network) };
  return askJudge(env, run, body, "wake", {
    waitMs: WAKE_WAIT_MS,
    cpuMs: WAKE_CPU_MS,
    loading,
    bytes: WAKE_REPLY_BYTES + (capture ? WAKE_LOG_BYTES : 0),
  });
}

/**
 * One hook once (docs/judge-hooks-design.md §2), at `input.now`, its
 * randomness drawn from `seeds`: what it answered (for readHookAnswer), or
 * how it failed, as wakeInJudge says it. A submission's hooks have a
 * judgment's time; the rest, wake()'s.
 */
export function hookInJudge(
  env: ApiBindings,
  run: Pick<
    JudgeRun,
    | "code"
    | "fingerprint"
    | "fresh"
    | "protocol"
    | "capture"
    | "network"
    | "timer"
  >,
  hook: {
    name: HookName;
    input: object;
    seeds: { random: string; user?: string };
  },
  loading = false,
): Promise<AskOutcome> {
  const capture = run.capture === true;
  const submits = HOOKS[hook.name] === "submit";
  return askJudge(
    env,
    { ...run, hooks: true },
    { hook, capture, network: networkBody(run.network) },
    hook.name,
    {
      waitMs: submits ? JUDGE_WAIT_MS : WAKE_WAIT_MS,
      cpuMs: submits ? CPU_MS : WAKE_CPU_MS,
      loading,
      bytes: HOOK_REPLY_BYTES + (capture ? WAKE_LOG_BYTES : 0),
    },
  );
}

/**
 * Runs judge() once. `loading` says whether a failure to start counts
 * against the code (a deploy) or the platform (a claim).
 */
export async function runJudge(
  env: ApiBindings,
  run: JudgeRun,
  loading = false,
): Promise<SandboxOutcome> {
  const waitMs =
    run.waitMs ??
    (run.network?.mode === "live" ? NETWORK_WAIT_MS : JUDGE_WAIT_MS);
  const request = judgeEntrypoint(env, run).fetch("http://judge/", {
    method: "POST",
    body: JSON.stringify({
      submission: run.submission,
      seeds: run.seeds,
      capture: run.capture === true,
      network: networkBody(run.network),
    }),
  });
  // A judgment given up on still ends (or is killed) later: nothing waits.
  request.catch(() => {});
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = run.timer
    ? run.timer.late
    : new Promise<"late">((resolve) => {
        timer = setTimeout(() => resolve("late"), waitMs);
      });
  try {
    const response = await Promise.race([request, late]);
    if (response === "late")
      return {
        failure: "timeout",
        detail: `超过 ${waitText(waitMs)}没有判定完`,
      };
    if (response === "compute")
      return {
        failure: "timeout",
        detail: `除了等网络，超过 ${waitText(JUDGE_WAIT_MS)}没有判定完`,
      };
    if (response === "total")
      return {
        failure: "timeout",
        detail: `超过 ${waitText(NETWORK_WAIT_MS)}没有判定完`,
      };
    const body = (await response.json()) as {
      verdict?: unknown;
      error?: { kind: SandboxFailure; detail: string };
      logs?: string[];
    } & Asked;
    const asked = askedOf(run.network, body);
    if (body.error) {
      // judge.js shares main.mjs's isolate and can forge its answer: a kind
      // main.mjs never reports (a timeout, the platform failing) is the
      // host's alone to say, and claimed by the code it is a wrong answer.
      const kind = REPORTED.has(body.error.kind) ? body.error.kind : "invalid";
      return {
        // Checked code that stops loading is the platform's failure too.
        failure: kind === "load" && !loading ? "unavailable" : kind,
        detail: String(body.error.detail ?? "").slice(0, 500),
        logs: body.logs,
        ...asked,
      };
    }
    return { verdict: body.verdict, logs: body.logs, ...asked };
  } catch (error) {
    return classify(error, loading);
  } finally {
    clearTimeout(timer);
    run.timer?.stop();
  }
}
