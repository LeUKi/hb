import type { ParamDeclaration, Submission } from "../judge";
import type {
  HookRun,
  LedgerMoves,
  LedgerReading,
  Refusal,
  RunWake,
  SandboxAnswer,
  Seeds,
  StateChange,
  VerdictReading,
  ViewChange,
  wakeNext,
} from "../runtime/index.mjs";

/** The 红包 a run plays: shares (count, minEach) as protocol 5 tells check() and setup(). */
export type PlayedHongbao = Pick<
  Submission["hongbao"],
  "title" | "total" | "count" | "minEach" | "openedAt" | "endsAt"
>;

export type Print = (line: string) => void;

export type CommandOptions = {
  /** The kit's directory: judge.js, tests.json and simulate.json are here. */
  dir: string;
  /** What follows the command, as npm passes it after `--`. */
  args?: string[];
  /** Where a file argument is read from (npm's INIT_CWD); `dir` by default. */
  cwd?: string;
  /** Each line of output; console.log by default. */
  print?: Print;
};

export const PROTOCOL: number;
export const COMPATIBILITY_DATE: string;
export const SANDBOX_MODULES: readonly string[];
export const TIMEOUT_MS: number;
export const WAKE_TIMEOUT_MS: number;
export const SLOW_MS: number;
export const TESTS_BYTES: number;

export type Sandbox = {
  run(submission: Submission, seeds: Seeds): Promise<SandboxAnswer>;
  /** wake() once (docs/judge-wake-design.md §1). */
  wake: RunWake;
  /** How many times workerd was started afresh after a timeout. */
  readonly restarts: number;
  /** How long judge.js's top level took to run, or null if it never ended. */
  readonly loadMs: number | null;
  close(): Promise<void>;
};
/** `protocol` below the kit's runs that protocol's runtime, kept frozen. */
export function openSandbox(
  code: string,
  options?: { live?: boolean; protocol?: number },
): Promise<Sandbox>;

export function testCommand(
  options: CommandOptions,
): Promise<{ exitCode: number }>;

/**
 * npm run check's reminders of what a 红包 from this judge would start with
 * that its sender would not want by default (人机验证 on; a 附带网页 not
 * opening by itself, or its button not on the note's first line), and what
 * keeps it from being easy to use (money params without meta.points, so no
 * 三方积分红包; more than 6 params).
 */
export function defaultsReminders(declared: {
  meta: { page?: string; points?: boolean } | null;
  /** The declared params: money ones without meta.points, and more than 6. */
  params?: readonly { type: string }[];
  /** With a page of its own to fill them on, many are no trouble. */
  form?: object | null;
  hongbao: {
    humanCheck?: boolean;
    pageAutoOpen?: boolean;
    note?: string;
  } | null;
}): string[];

export function checkCommand(options: CommandOptions): Promise<{
  exitCode: number;
  fingerprint: string;
  /** Names of the tests whose two runs differed. */
  unstable: string[];
}>;

export type SimulatedSubmission = {
  who: string;
  user: Pick<Submission["user"], "id" | "username" | "level">;
  input: string;
  at: number;
} & (
  | { refused: Refusal }
  | {
      submission: Submission;
      seeds: Seeds;
      answer: SandboxAnswer;
      ms: number;
      reading?:
        | VerdictReading
        | LedgerReading
        | { error: { kind: "invalid"; detail: string } };
      /** Protocol 5: what it moved. */
      ledger?: LedgerMoves;
    }
);

export function simulateCommand(options: CommandOptions): Promise<{
  exitCode: number;
  simulation?: {
    hongbao: PlayedHongbao;
    hongbaoId: string;
    seed: string;
    /** 协议第四版: setup()'s answer, when judge.js exports setup. */
    setup?: {
      state: StateChange;
      view: ViewChange;
      wakeAt: number | null;
      notices: number | null;
      reveal: Record<string, number> | null;
    };
    judged: SimulatedSubmission[];
    /** 第五版: each wake() that ran, after how many judgments that counted. */
    wakes: (Exclude<
      Awaited<ReturnType<typeof wakeNext>>,
      { refused: unknown }
    > & { after: number })[];
  };
  /** A judge.js written with hooks: everything run, in turn. */
  played?: {
    hongbao: PlayedHongbao;
    hongbaoId: string;
    seed: string;
    raises: { at: number; amount: number }[];
    runs: HookRun[];
  };
}>;

export function replayCommand(
  options: CommandOptions,
): Promise<{ exitCode: number }>;

/** npm run page's viewer who has not signed in. */
export const GUEST: string;

/** npm run page: the simulator for the kit at `root` (judge.js, simulate.json, page/). */
export function startPage(options: {
  root: string;
  /** The 红包 page's; the page's is the next one (0: any two). */
  port?: number;
  /** Seconds each person waits after a submission. */
  cooldown?: number;
  /** 链接参数 (--param): the ?p= the 红包 page is opened with. */
  param?: string;
  live?: boolean;
  /** --local: the service on this computer that answers the judge's { url, token: true } addresses and its meta.page. */
  local?: string | null;
  /** --shot: a judge with a backend and no page/ has nothing to shoot. */
  shot?: boolean;
  print?: Print;
}): Promise<{
  hostUrl: string;
  pageUrl: string;
  /** Whether there is a 附带网页: a judge with a backend may do without. */
  paged: boolean;
  network: string[] | null;
  /** The service the page is passed through to (meta.page under an 地址参数, or --local), or null. */
  served: string | null;
  /** Where the backend judge.js declares pushes its events to, or null. */
  events: string | null;
  /** judge.js's own page to fill the params on (`form`), or null. */
  form: { page: string; plain: boolean } | null;
  /** --play: simulate.json's submissions (or steps, up to its end), in order. */
  play(say?: Print): Promise<void>;
  close(): Promise<void>;
}>;
/**
 * npm run page -- --form: the step where a sender fills the params, on the
 * page judge.js's `form` names (docs/judge-wake-design.md §7.2): page/
 * form.html here, or the service at `local`.
 */
export function startForm(options: {
  root: string;
  port?: number;
  local?: string | null;
  print?: Print;
}): Promise<{
  hostUrl: string;
  pageUrl: string;
  /** With `local`: where the page is on this computer. */
  served: string | null;
  /** Without: its file in page/. */
  file: string | null;
  /** The file its params came from, or null: the defaults. */
  from: string | null;
  close(): Promise<void>;
}>;
/**
 * hb.setParams() there: what of the form changes, and whether a choice set
 * others along with it; or why none is taken.
 */
export function paramsFromPage(
  list: readonly ParamDeclaration[],
  current: Record<string, unknown>,
  given: unknown,
  units: { unit: string; step: string },
): { values: Record<string, unknown>; follows: boolean } | { problem: string };
/** hb.form()'s values there. */
export function valuesForPage(
  list: readonly ParamDeclaration[],
  values: Record<string, unknown>,
): Record<string, unknown>;
export function pageCommand(
  options: CommandOptions,
): Promise<{ exitCode: number }>;
/**
 * npm run page --shot: the simulator in a browser no one sees, five shots
 * into `out` (with `form`, two of startForm's) and what went wrong in the
 * page; not 0 when something did.
 */
export function shotCommand(options: {
  root: string;
  out: string;
  form?: boolean;
  play: boolean;
  live: boolean;
  print: Print;
}): Promise<{ exitCode: number }>;

export type SimulationPlan = {
  /** simulate.json's now (ms), or the tests' default. */
  now: number;
  hongbao: PlayedHongbao;
  seed: string;
  submissions: {
    who: string;
    user: Pick<Submission["user"], "id" | "username" | "level">;
    input: string;
    at: number;
  }[];
};
export function readSimulation(
  text: string,
  file?: string,
): { plan: SimulationPlan } | { problem: string };
