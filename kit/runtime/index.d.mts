import type {
  Backend,
  FetchAnswer,
  HongbaoRules,
  HookHongbao,
  HookInput,
  HookName,
  HookNetwork,
  HookOpening,
  HookPlayer,
  HookRecords,
  HookTestCase,
  HookTestStep,
  HookTools,
  Json,
  JudgeNote,
  JudgeRecords,
  Meta,
  OpeningHongbao,
  ParamDeclaration,
  ParamProblem,
  ParamRef,
  Params,
  PlayersInput,
  Random,
  RecordedRun,
  SetupTools,
  Submission,
  SubmitInput,
  SubmitTools,
  TestCase,
  Tools,
  View,
  WakeInput,
} from "../judge";

export type Fill = (bytes: Uint8Array) => void;
/** Who submits next: `name` is their username when not said, `avatar` null. */
export type NextUser = Pick<Submission["user"], "id" | "username" | "level"> &
  Partial<Pick<Submission["user"], "name" | "avatar" | "attempts">>;

// hash.mjs
export function utf8(text: string): Uint8Array;
export function toHex(bytes: Uint8Array): string;
export function sha256(data: Uint8Array): Uint8Array;
export function sha1(data: Uint8Array): Uint8Array;
export function hmacSha256(key: Uint8Array, message: Uint8Array): Uint8Array;
export function hmacSha1(key: Uint8Array, message: Uint8Array): Uint8Array;
export function sha256Text(text: string): string;

// random.mjs
export function seedStream(seed: string): Fill;
export function randomIntegerInclusive(
  minimum: bigint,
  maximum: bigint,
  fill: Fill,
): bigint;
export function createRandom(seed: string): { api: Random; fill: Fill };

// seeds.mjs
export function seedCommitment(hongbaoId: string, secret: string): string;
export function submissionSeed(
  hongbaoId: string,
  secret: string,
  userId: number | string,
  attempts: number,
): string;
export function userSeed(
  hongbaoId: string,
  secret: string,
  userId: number | string,
): string;
export function setupSeed(hongbaoId: string, secret: string): string;
/** wake()'s randomness, the 红包's n-th from 1 (docs/judge-wake-design.md §1). */
export function wakeSeed(hongbaoId: string, secret: string, n: number): string;

// money.mjs
export interface Share {
  min: number;
  max: number;
  last: boolean;
}
export function shareRange(input: {
  remaining: number;
  remainingCount: number;
  minEach: number;
}): Share;
export function settle(asked: number, share: Share): number;
export function formatAmount(amount: number): string;
export function evenAmount(
  hongbao: { remaining: number; remainingCount: number },
  share: Share,
): number;
export function luckyAmount(
  kind: "double" | "bounded",
  hongbao: {
    total: number;
    count: number;
    minEach: number;
    remaining: number;
    remainingCount: number;
  },
  share: Share,
  fill: Fill,
): number;
/** Protocol 5's n when the code gives none: the pool in whole LDC, at least 1. */
export function defaultCount(total: number): number;
/** even(n), protocol 5: `settled` is how many were paid (claims). */
export function evenOf(
  hongbao: Pick<Submission["hongbao"], "total" | "count" | "unclaimed">,
  settled: number,
  n?: number,
): number;
export function luckyOf(
  kind: "double" | "bounded",
  hongbao: Pick<Submission["hongbao"], "total" | "count" | "unclaimed">,
  settled: number,
  n: number | undefined,
  fill: Fill,
): number;

// ledger.mjs
export function othersProblem(
  others: readonly { id: number }[],
  self: number,
  standing: (id: number) => "unknown" | "settled" | "out" | null,
): string | null;
/** That every one of wake()'s others is among the players it was given, or why not. */
export function wakeOthersProblem(
  others: readonly { id: number }[],
  players: readonly { id: number }[],
): string | null;
export function moveMoney(
  unclaimed: number,
  moves: readonly { id: number; pending: number; add: number }[],
  maxEach?: number,
): {
  moves: { id: number; before: number; after: number }[];
  unclaimed: number;
};

// codes.mjs
export function crockford(bytes: Uint8Array): string;
export function normalizeCode(text: string): string;
export function sameCode(input: string, code: string): boolean;
export function personalCode(
  key: string,
  parts: readonly (string | number)[],
  length?: number,
): string;
export function base32Decode(text: string): Uint8Array;
export function totp(
  secret: string,
  options: { now: number; step?: number; digits?: number; offset?: number },
): string;
export function timeWindow(now: number, seconds: number): number;

// text.mjs
export function normalizeText(text: string): string;

// time.mjs
export function timeParts(
  ms: number,
  timeZone?: string,
): {
  year: number;
  month: number;
  day: number;
  hour: number;
  minute: number;
  second: number;
  weekday: number;
};

// tools.mjs
export function createTools(
  submission: Submission,
  seeds: { submission: string; user: string },
): { tools: Tools; next: () => number };
/** setup()'s and wake()'s, with no one submitting; `settled` were paid. */
export function createSetupTools(
  context: {
    hongbao: Pick<
      Submission["hongbao"],
      "total" | "count" | "unclaimed" | "step"
    >;
    settled: number;
    now: number;
  },
  seed: string,
): { tools: SetupTools; next: () => number };

/** A hook's: with `seeds.user`, a submission's, userRandom too. */
export function createHookTools(
  input: {
    hongbao: Pick<HookHongbao, "total" | "step"> & { unclaimed?: number };
    claims?: readonly unknown[];
    now: number;
  },
  seeds: HookSeeds,
): { tools: HookTools | SubmitTools; next: () => number };

// hooks.mjs (docs/judge-hooks-design.md)
export type HookFamily = "submit" | "alone" | "open" | "end";
export const HOOKS: Readonly<Record<HookName, HookFamily>>;
export const HOOK_NAMES: readonly HookName[];
export const HOOK_LIMITS: Readonly<{
  others: number;
  people: number;
  endPeople: number;
  messageCharacters: number;
  longMessageCharacters: number;
  announces: number;
  timers: number;
  reminders: number;
  reminderTitleCharacters: number;
  keyCharacters: number;
  retryAfterMin: number;
  retryAfterMax: number;
  retryWindowMs: number;
  answerBytes: number;
}>;
/** The clock a run has, but for waiting on its requests. */
export function hookRunMs(name: HookName): number;
/** Whether a source names any hook at all, in a comment too. */
export function namesHooks(source: string): boolean;
export function isBackend(name: HookName): boolean;
/** A person's timer waiting: its name and when it is due. */
export type HookTimer = { key: string; at: number };
export type HookReminder = {
  key: string;
  at: number;
  title: string;
  message: string;
};
/** One of an answer's `players`, read. */
export type HookWrite = OwnChange & {
  id: number;
  add: number;
  settle: boolean;
  message?: string;
  notify: boolean;
  last: boolean;
  /** Each asked for at `at`, null taking it back. */
  timers: { key: string; at: number | null }[];
  /** All of them from now on (keptReminders); null when not written. */
  reminders: HookReminder[] | null;
  announce?: string;
};
export type HookReading = {
  /** onUserJoin's: why they may not join; nothing else is said. */
  refuse: string | null;
  /** onHongbaoEnd's: run it again in this many seconds; nothing else is said. */
  retryAfter: number | null;
  /** A submission's own person; null for the rest. */
  self: HookWrite | null;
  others: HookWrite[];
  state: StateChange;
  view: ViewChange;
  timer: { keep: true } | { keep: false; value: number | null };
  notices: number | null;
  reveal: Record<string, number> | null;
  end: boolean;
  /** Lines of 动态 left out, past HOOK_LIMITS.announces. */
  unsaid: number;
};
export function readHookAnswer(
  raw: unknown,
  hook: HookName,
  options?: { selfId?: number; canRetry?: boolean },
): { error: { kind: "invalid"; detail: string } } | HookReading;
export function hookPeopleProblem(
  hook: HookName,
  others: readonly { id: number }[],
  standing: (id: number) => "unknown" | "settled" | "out" | null,
): string | null;
/** A time written that none of `names` would run at. */
export function hookTimersProblem(
  hook: HookName,
  reading: HookReading,
  names: readonly HookName[],
): string | null;
/** Adds moved, what is taken off first; `short` is what the pool could not give. */
export function moveHookMoney(
  unclaimed: number,
  moves: readonly { id: number; pending: number; add: number }[],
  maxEach?: number,
): {
  moves: { id: number; before: number; after: number; short?: number }[];
  unclaimed: number;
};
/** What a run of `hook` made at `now` goes by: the 时间表's, its whole minute. */
export function hookNow(hook: HookName, now: number): number;
/** When a timer asked for at `asked` comes due; null when not before the end. */
export function timerTime(
  asked: number | null | undefined,
  when: { now: number; endsAt: number },
): number | null;
export function timersAfter(
  waiting: readonly HookTimer[],
  written: HookWrite["timers"],
  when: { now: number; endsAt: number },
): { timers: HookTimer[] } | { error: string };
export function keptReminders(
  list: readonly HookReminder[],
  when: { now: number; endsAt: number },
): { reminders: HookReminder[]; cut: number };

// declared.mjs
/** What { describe: true } of the hooks' runtime says of a judge.js's style. */
export function styleOf(answer: unknown): "judge" | "hooks" | "mixed" | "none";
/** Why one written both ways is not taken. */
export function mixedStyles(answer: unknown): string;
/** What a version with hooks keeps of them. */
export type DeclaredHooks = {
  names: HookName[];
  backend: Backend | null;
  /** For each entry of `network`, the hooks that may ask it; null for all. */
  only: (HookName[] | null)[];
};
export function readHookDeclarations(answer: unknown): Declarations & {
  hooks: DeclaredHooks;
  network: NetworkEntry[] | null;
  networkProblems: string[];
};
export function hooksOf(
  names: readonly HookName[],
  family: HookFamily,
): HookName[];

// hook-scenario.mjs
/** A submission's two, or one alone. */
export type HookSeeds = { random: string; user?: string };
export type HookRefusal =
  | "ended"
  | "settled"
  | "joined"
  | "not-joined"
  | "full";
export type HookSource = "viewer" | "token" | "backend";
type HookUser = Pick<HookPlayer, "id" | "username"> &
  Partial<Pick<HookPlayer, "name" | "avatar" | "level">>;
/** One person's part in a 红包 with hooks. */
export type HookPerson = {
  user: Omit<HookPlayer, "attempts" | "pending" | "state">;
  attempts: number;
  pending: number;
  settled: number | null;
  state: Json;
  view: View | null;
  param: string | null;
  input: string;
  timers: HookTimer[];
  reminders: HookReminder[];
};
export type HookScenario = {
  hooks: HookName[];
  hongbao: Pick<HookHongbao, "total" | "openedAt" | "endsAt"> & {
    title?: string;
    raised?: number;
    points?: TestPoints | null;
    units?: Pick<HookHongbao, "unit" | "step" | "points">;
    maxEach?: number;
  };
  params: Params;
  hongbaoId?: string;
  secret: string | null;
  claims: Submission["claims"];
  paid: number;
  pending: number;
  state: Json;
  view: View | null;
  people: Map<number, HookPerson>;
  timer: number | null;
  notices: number;
  runs: number;
  declared: readonly ParamDeclaration[] | null;
  shown: RevealedRows | null;
  ending: {
    reason: "deadline" | "sender";
    at: number;
    firstRunAt: number | null;
  } | null;
  ended: boolean;
  endedBy: "judge" | "empty" | "deadline" | "sender" | null;
};
export function startHookScenario(input: {
  hooks: readonly HookName[];
  hongbao: HookScenario["hongbao"];
  claims?: Submission["claims"];
  players?: (Partial<Omit<HookPerson, "user" | "settled">> & {
    user: HookUser;
  })[];
  params?: Params;
  state?: Json;
  view?: View | null;
  hongbaoId?: string;
  secret?: string | null;
  timer?: number | null;
  notices?: number;
  runs?: number;
  declared?: readonly ParamDeclaration[] | null;
  shown?: RevealedRows | null;
}): HookScenario;
export function hookUnclaimed(scenario: HookScenario): number;
export function hookStanding(
  scenario: HookScenario,
  id: number,
): "unknown" | "settled" | null;
export function hookRefusal(
  scenario: HookScenario,
  hook: HookName,
  id: number,
): HookRefusal | null;
export function hookHongbao(
  scenario: HookScenario,
  title?: string,
): HookHongbao;
export function hookPlayer(
  person: Pick<HookPerson, "user" | "attempts" | "pending" | "state">,
): HookPlayer;
/** What one run moved. */
export type HookMoves = {
  /** A submission's own person first. */
  moves: {
    id: number;
    username: string;
    before: number;
    after: number;
    add: number;
    /** What the pool could not give. */
    short?: number;
    settle: boolean;
    message?: string;
    notify: boolean;
    last: boolean;
    announce?: string;
    /** Reminders past the most a person may have. */
    cut?: number;
  }[];
  settled: { id: number; username: string; amount: number }[];
  ended: HookScenario["endedBy"];
};
export function endHookScenario(
  scenario: HookScenario,
  by: NonNullable<HookScenario["endedBy"]>,
  at: number,
): HookMoves["settled"];
/** Who was settled with, or null while onHongbaoEnd is to run first. */
export function closeHookScenario(
  scenario: HookScenario,
  reason: "deadline" | "sender",
  at: number,
): HookMoves["settled"] | null;
export function canRetryEnd(scenario: HookScenario, at: number): boolean;
export function raiseHookScenario(scenario: HookScenario, amount: number): void;
export function nextTimer(
  scenario: HookScenario,
  now?: number,
): {
  hook: "onUserTimer" | "onHongbaoTimer";
  at: number;
  due: { person: HookPerson; due: HookTimer[] }[];
} | null;
export function submitInput(
  scenario: HookScenario,
  next: {
    user: HookUser;
    input?: string;
    param?: string | null;
    source?: HookSource;
    now: number;
    title?: string;
  },
): SubmitInput;
export function aloneInput(
  scenario: HookScenario,
  hook: HookName,
  next: { now: number; title?: string } & Record<string, unknown>,
): HookInput | PlayersInput;
export function dueInput(
  due: { person: HookPerson; due: HookTimer[] }[],
): { player: HookPlayer; due: HookTimer[] }[];
export function dropDue(due: { person: HookPerson; due: HookTimer[] }[]): void;
export function hookSeeds(
  scenario: HookScenario,
  hook: HookName,
  player?: Pick<HookPlayer, "id" | "attempts">,
): HookSeeds;
export function hookAnswerProblem(
  scenario: HookScenario,
  hook: HookName,
  reading: HookReading,
  at: { now: number; self?: { id: number } },
): string | null;
export function advanceHook(
  scenario: HookScenario,
  hook: HookName,
  reading: HookReading,
  ran: { at: number; player?: HookPlayer; input?: string },
): HookMoves;
/** The sandbox: one run of one hook, its requests answered from `answers`. */
export type HookSandbox<
  Answer extends WakeSandboxAnswer = WakeSandboxAnswer & { bytes?: number },
> = (
  hook: HookName,
  input: HookInput,
  seeds: HookSeeds,
  answers?: readonly FetchAnswer[],
) => Promise<Answer>;
export type HookRun<
  Answer extends WakeSandboxAnswer = WakeSandboxAnswer & { bytes?: number },
> = {
  hook: HookName;
  at: number;
  input: HookInput;
  seeds: HookSeeds;
  answer: Answer;
  ms: number;
  reading?: HookReading | { error: { kind: "invalid"; detail: string } };
  /** What it moved: none when it failed, or said refuse or retryAfter. */
  ledger?: HookMoves;
};
export function runHook<
  Answer extends WakeSandboxAnswer = WakeSandboxAnswer & { bytes?: number },
>(
  scenario: HookScenario,
  hook: HookName,
  next: {
    at?: number;
    title?: string;
    user?: HookUser;
    input?: string;
    param?: string | null;
    source?: HookSource;
    fetch?: readonly FetchAnswer[];
  } & Record<string, unknown>,
  run: HookSandbox<Answer>,
): Promise<{ refused: HookRefusal | "none" | "early" } | HookRun<Answer>>;

// hook-testing.mjs
/** A test as read: its steps, `single` where it was written on the test itself. */
export type HookTest = Omit<HookTestCase, "steps"> & {
  steps: HookTestStep[];
  single?: true;
};
export function readHookTests(
  text: string,
  names: readonly HookName[],
): { tests: HookTest[] } | { problem: string };
/** The tests onHongbaoEnd asks for before it may be deployed, one line each missing. */
export function hookTestProblems(
  tests: readonly HookTest[],
  names: readonly HookName[],
  online: boolean,
): string[];
/** What an author may have forgotten, one line each: no reason not to deploy. */
export function hookReminders(
  declared: { hooks: DeclaredHooks; network: NetworkEntry[] | null },
  tests: readonly HookTest[],
  bytes?: number,
): string[];
/** One of simulate.json's steps: a test's, without expect. In words, or null. */
export function hookStepProblem(
  step: unknown,
  names: readonly HookName[],
): string | null;
/** “第 2 步（onUserSubmit，小明）”. */
export function hookStepName(
  index: number,
  step: { hook?: HookName; who?: string },
): string;
/** One person after a run, as expect.player and expect.people say it. */
export type HookPersonActual = {
  add?: number;
  short?: number;
  pending: number;
  settled?: number;
  state?: Json;
  view?: View;
  param?: string;
  message?: string;
  notify?: true;
  last?: true;
  announce?: string;
  timers?: Record<string, string>;
  reminders?: string[];
};
export type HookActual = {
  player?: HookPersonActual;
  people?: Record<string, HookPersonActual>;
  state?: Json;
  view?: View;
  timer?: string;
  notices?: number;
  reveal?: Record<string, number>;
  end?: true;
  refuse?: string;
  retryAfter?: number;
};
export type HookTestRun = Pick<
  TestRun,
  "passed" | "problem" | "ms" | "logs" | "failure" | "unstable"
> & {
  actual?: HookActual;
  steps?: {
    hook: HookName;
    who?: string;
    input?: string;
    at?: number;
    passed: boolean;
    problem?: string;
    actual?: HookActual;
    ms: number;
    logs?: string[];
  }[];
  /** The most one answer came to, as JSON. */
  bytes?: number;
};
/** check(), told a 红包 without the old style's numbers. */
export type RunHookCheck = (
  params: Params,
  hongbao: HookOpening,
) => ReturnType<RunCheck>;
export function runHookTest(
  test: HookTest,
  run: HookSandbox,
  options: {
    hooks: readonly HookName[];
    params?: readonly ParamDeclaration[];
    check?: RunHookCheck;
    points?: boolean;
    raise?: boolean;
    twice?: boolean;
  },
): Promise<HookTestRun>;

// verdict.mjs
export const LIMITS: Readonly<{
  codeBytes: number;
  stateBytes: number;
  stateDepth: number;
  messageCharacters: number;
  summaryCharacters: number;
  viewBytes: number;
  announceCharacters: number;
  playerStateBytes: number;
  playerViewBytes: number;
  others: number;
  wakeOthers: number;
  wakeMessageCharacters: number;
  wakes: number;
  wakeBytes: number;
  notices: number;
  inputCharacters: number;
  promptCharacters: number;
  tests: number;
}>;
/** The protocol whose answers have view, announce and end. */
export const VIEW_PROTOCOL: 4;
/** The protocol where each person has pending, settled once (multi-prize). */
export const LEDGER_PROTOCOL: 5;
export function nestsDeeper(value: unknown, limit: number): boolean;
export type StateChange = { keep: true } | { keep: false; value: Json };
/** A view as read: null clears it. */
export type ViewChange = { keep: true } | { keep: false; value: View | null };
/** From protocol 4 (VIEW_PROTOCOL); absent before it. */
type Public = { view?: ViewChange; announce?: string; end?: boolean };
export type VerdictReading =
  | { error: { kind: "invalid"; detail: string } }
  | ({
      ok: false;
      message?: string;
      state: StateChange;
      unknown: string[];
    } & Public)
  | ({
      ok: true;
      asked: number;
      paid: number;
      note: "floor" | "cap" | "last" | null;
      message?: string;
      state: StateChange;
      unknown: string[];
    } & Public);
/** A link parameter as read: null clears it (hb's liebian-design §1). */
export type LinkChange = { keep: true } | { keep: false; value: string | null };
/** A person's own state, view and link parameter as read (protocol 5). */
export type OwnChange = {
  state: StateChange;
  view: ViewChange;
  param: LinkChange;
};
/** Protocol 5's answer, read (docs/multi-prize-design.md §3.2). */
export type LedgerReading = {
  add: number;
  settle: boolean;
  /** It was written { ok, amount }. */
  shorthand: boolean;
  player: OwnChange;
  others: ({
    id: number;
    add: number;
    settle: boolean;
    message?: string;
  } & OwnChange)[];
  message?: string;
  state: StateChange;
  view: ViewChange;
  announce?: string;
  end: boolean;
  unknown: string[];
};
export function readVerdict(
  raw: unknown,
  share: Share,
  protocol: 1 | 2 | 3 | 4,
): VerdictReading;
export function readVerdict(
  raw: unknown,
  share: Share,
  protocol?: number,
): VerdictReading | LedgerReading;
export function ownProblem(raw: unknown, where: string): string | null;
/** 链接参数: 1–64 letters, digits, - or _ (hb's liebian-design §1). */
export const LINK: RegExp;
export function linkOf(value: unknown): string | null;
/** submission.param and its old name, submission.link. */
export function givenParam(
  value: string | null | undefined,
): Pick<Submission, "param" | "link">;
/** What setup() and wake() ask of the site (docs/judge-wake-design.md §1). */
export type WakingReading = {
  /** When wake() is to run, as asked (wakeTime says when it does); null for none. */
  wakeAt: number | null;
  /** 微通知 a newcomer sets aside; null when not written. */
  notices: number | null;
  /** 先公开几行 (§7.1), by param, as asked (revealRows says what shows); null when not written. */
  reveal: Record<string, number> | null;
};
/** Why `reveal` is not `{ key: rows }`, called `name` in it, or null. */
export function revealProblem(reveal: unknown, name?: string): string | null;
/** The first rows shown so far of the tables and lists kept back until the end, by key. */
export type RevealedRows = Record<string, unknown[]>;
/** What shows once `asked` (WakingReading's `reveal`) is answered; it only grows. */
export function revealRows(
  list: readonly ParamDeclaration[],
  values: Params,
  before: RevealedRows | null,
  asked: Record<string, number> | null,
): { shown: RevealedRows | null } | { error: string };
/** `wakeAt` and `notices` are read from protocol 5 (the default) on. */
export function readSetup(
  raw: unknown,
  protocol?: number,
):
  | { error: { kind: "invalid"; detail: string } }
  | ({
      state: StateChange;
      view: ViewChange;
      unknown: string[];
    } & WakingReading);
/** wake()'s answer, read (docs/judge-wake-design.md §1). */
export type WakeReading = {
  state: StateChange;
  view: ViewChange;
  /** Each among the players it was given, by wakeOthersProblem. */
  others: {
    id: number;
    add: number;
    message?: string;
    notify: boolean;
    last: boolean;
  }[];
  end: boolean;
  unknown: string[];
} & WakingReading;
export function readWake(
  raw: unknown,
): { error: { kind: "invalid"; detail: string } } | WakeReading;
/**
 * When a wake asked for at `asked` runs (§2.1): a minute from `now` at the
 * soonest, a minute before `endsAt` at the latest; null for none.
 */
export function wakeTime(
  asked: number | null | undefined,
  options: { now: number; endsAt: number; n: number },
): number | null;

// imports.mjs
export const ALLOWED_MODULES: readonly string[];
export function scanImports(
  source: string,
): (
  | { kind: "static"; specifier: string; at: number }
  | { kind: "dynamic"; at: number }
)[];
export function checkSource(
  source: string,
): { line: number; message: string }[];
/** Whether the source says wakeAt, comments aside. */
export function namesWakeAt(source: string): boolean;
/** Protocol 5: each even() or lucky() called without n. */
export function uncountedShares(
  source: string,
): { line: number; message: string }[];

// network.mjs
export const NETWORK_LIMITS: Readonly<{
  entries: number;
  entryCharacters: number;
  requests: number;
  requestBytes: number;
  responseBytes: number;
  requestMs: number;
  judgmentMs: number;
}>;
export const NETWORK_METHODS: readonly ("GET" | "POST")[];
export const NETWORK_REASONS: Readonly<
  Record<
    | "none"
    | "wake"
    | "ended"
    | "tooMany"
    | "method"
    | "requestTooBig"
    | "responseTooBig"
    | "timeout"
    | "unreachable"
    | "upgrade",
    string
  >
>;
export function networkError(reason: string): TypeError;
/**
 * A `network` entry: an address prefix, an 地址参数 (judge-address §2), or
 * an address that takes the site's token (§12.2).
 */
export type NetworkEntry = string | ParamRef | { url: string; token?: true };
export function isParamEntry(entry: unknown): entry is ParamRef;
export function readNetwork(
  value: unknown,
): { list: NetworkEntry[] | null } | { problems: string[] };
/** What differs for a judge.js with hooks (docs/judge-hooks-design.md §3). */
export const HOOK_NETWORK: Readonly<{ responseBytes: number; spareMs: number }>;
export const HOOK_REASONS: Readonly<
  Record<"ended" | "responseTooBig" | "timeout" | "notHere", string>
>;
export function readHookNetwork(
  value: HookNetwork | unknown,
  hooks: readonly HookName[],
):
  | { list: NetworkEntry[] | null; only: DeclaredHooks["only"] }
  | { problems: string[] };
/** What each hook may ask in one 红包, those that may ask nothing left out. */
export type HookAddresses = Partial<Record<HookName, string[]>>;
export function resolveHookNetwork(
  list: readonly NetworkEntry[] | null | undefined,
  only: DeclaredHooks["only"],
  hooks: readonly HookName[],
  values: Readonly<Record<string, unknown>> | null | undefined,
): HookAddresses | null;
export function readBackend(
  value: unknown,
): { backend: Backend | null } | { problem: string };
/** The origin that may push to one 红包, or null. */
export function resolveBackend(
  backend: Backend | null | undefined,
  values: Readonly<Record<string, unknown>> | null | undefined,
): string | null;
/** The addresses written out in `network`. */
export function fixedAddresses(
  list: readonly NetworkEntry[] | null | undefined,
): string[];
/** The addresses one 红包 may ask: its 地址参数 filled in; null with none. */
export function resolveNetwork(
  list: readonly NetworkEntry[] | null | undefined,
  values: Readonly<Record<string, unknown>> | null | undefined,
): string[] | null;
/** Those of them requests to which carry X-Hb-Token (judge-address §12.2). */
export function tokenAddresses(
  list: readonly NetworkEntry[] | null | undefined,
  values: Readonly<Record<string, unknown>> | null | undefined,
): string[];
/** An 地址参数 as filled: ending in `/`; `local` takes the kit's localhost. */
export function readAddress(
  value: unknown,
  options?: { local?: boolean },
): { address: string } | { problem: string };
export function allowedBy(
  list: readonly string[] | null,
  address: string,
): boolean;
export function requestProblem(
  request: {
    method: string;
    address: string;
    headers: readonly string[];
    bodyBytes: number;
  },
  list: readonly string[] | null,
): string | null;

// params.mjs
export const PARAM_TYPES: readonly ParamDeclaration["type"][];
export const COLUMN_TYPES: readonly (
  | "text"
  | "textarea"
  | "integer"
  | "money"
  | "time"
)[];
export const PARAM_LIMITS: Readonly<{
  params: number;
  keyCharacters: number;
  labelCharacters: number;
  hintCharacters: number;
  textCharacters: number;
  textareaCharacters: number;
  /** 多行文字 in a table's column: unless it says, and at most. */
  cellCharacters: number;
  cellMaxCharacters: number;
  minOptions: number;
  maxOptions: number;
  optionValueCharacters: number;
  items: number;
  rows: number;
  columns: number;
  bytes: number;
  checkProblems: number;
  checkMessageCharacters: number;
  explainCharacters: number;
  explainSummary: number;
  whenValues: number;
  keys: number;
  keyValueCharacters: number;
  keyPrefixCharacters: number;
  urls: number;
  pagePathCharacters: number;
  /** 时间 (docs/judge-wake-design.md §7), in ms: from this, before that. */
  timeFrom: number;
  timeUntil: number;
}>;
export const META_LIMITS: Readonly<{
  name: number;
  description: number;
  page: number;
}>;
/** Why meta.page is not a page a 红包 may carry, or null. */
export function pageProblem(value: unknown): string | null;
export const HONGBAO_LIMITS: Readonly<{
  count: number;
  promptCharacters: number;
  titleCharacters: number;
  noteCharacters: number;
}>;
export function readParams(
  value: unknown,
): { list: ParamDeclaration[] } | { problems: string[] };
export function paramValues(
  list: readonly ParamDeclaration[],
  given: unknown,
  options?: { local?: boolean },
): { values: Params } | { problems: ParamProblem[] };
export function secretKeys(list: readonly ParamDeclaration[]): string[];
/** 结束后公开: revealAtEnd, or secret as it was first written. */
export function revealsAtEnd(item: ParamDeclaration): boolean;
/** 密钥 (docs/judge-key-design.md). */
export function keyParams(
  list: readonly ParamDeclaration[],
): Extract<ParamDeclaration, { type: "key" }>[];
export function readKeyValue(
  item: ParamDeclaration,
  given: unknown,
): { value: string } | { problem: string };
export function keyNetworkProblems(
  list: readonly ParamDeclaration[],
  network: readonly NetworkEntry[] | null,
): string[];
export function keyLikeParams(
  list: readonly ParamDeclaration[],
  network: readonly NetworkEntry[] | null,
): string[];
/** 地址参数 (docs/judge-address-design.md). */
export function addressParams(
  list: readonly ParamDeclaration[],
): Extract<ParamDeclaration, { type: "url" }>[];
/** Each `{ param }` in `network` an 地址参数: problems, one line each. */
export function networkParamProblems(
  list: readonly ParamDeclaration[],
  network: readonly NetworkEntry[] | null,
): string[];
/** 地址参数 used nowhere, or asked with no 密钥 to them. */
export function addressReminders(
  declarations: { meta: Meta | null; params: ParamDeclaration[] },
  network: readonly NetworkEntry[] | null,
): string[];
/** Where a 密钥 goes: its `to`, or the 地址参数 it names; null unfilled. */
export function keyTarget(
  item: Extract<ParamDeclaration, { type: "key" }>,
  params: Readonly<Record<string, unknown>> | null | undefined,
): string | null;
export function keyHeaders(
  list: readonly ParamDeclaration[],
  values: Readonly<Record<string, string>> | null | undefined,
  address: string,
  params?: Readonly<Record<string, unknown>> | null,
): [string, string][];
export function readCheckAnswer(
  value: unknown,
  list: readonly ParamDeclaration[],
): { problems: ParamProblem[] } | { invalid: string };
/** explain()'s answer (§3.3): lines by param key, a short summary. */
export type Explanation = {
  hints: Record<string, string>;
  warnings: Record<string, string>;
  summary: string[];
};
export function readExplainAnswer(
  value: unknown,
  list: readonly ParamDeclaration[],
): Explanation | { invalid: string };
/** 看情况显示 (§3.2): the keys of the items shown for these values. */
export function shownParams(
  list: readonly ParamDeclaration[],
  values: Readonly<Record<string, unknown>> | null | undefined,
): Set<string>;
export function readHongbaoRules(
  value: unknown,
): { rules: HongbaoRules | null } | { problems: string[] };
export function hongbaoRuleProblems(
  rules: HongbaoRules | null | undefined,
  numbers: {
    count?: number | null;
    total?: number | null;
    minEach?: number | null;
  },
  /** How the messages word an amount in 分: LDC's unless given. */
  amounts?: { format: (minor: number) => string; unit: string },
): { field: "count" | "total" | "minEach"; message: string }[];
export function readMeta(
  value: unknown,
): { meta: Meta | null } | { problems: string[] };
export function readForm(
  value: unknown,
): { form: Declarations["form"] } | { problems: string[] };
export function paramLine(
  item: ParamDeclaration,
  context?: {
    params?: readonly ParamDeclaration[];
    network?: readonly NetworkEntry[] | null;
  },
): string;
/** The 附带网页 a 判定器 carries for one 红包; null while not filled. */
export function pageOf(
  meta: Meta | null | undefined,
  values: Readonly<Record<string, unknown>> | null | undefined,
  options?: { local?: boolean },
): string | null;
/** 选项联动 in the params preview: “选简单：炸弹 3、最大 50。说明”, one per option. */
export function optionLines(
  item: ParamDeclaration,
  list: ParamDeclaration[],
): string[];
export type Declarations = {
  meta: Meta | null;
  params: ParamDeclaration[];
  hongbao: HongbaoRules | null;
  /** Its author's own page to fill the params on (docs/judge-wake-design.md §7.2). */
  form: { page: string; plain: boolean } | null;
  check: boolean;
  /** Protocol 4: it exports setup(params, hongbao). */
  setup: boolean;
  /** It exports explain(params, hongbao) (§3.3). */
  explain: boolean;
  /** Protocol 5: it exports wake(input, tools) (docs/judge-wake-design.md §1). */
  wake: boolean;
  problems: string[];
};
export function readDeclarations(answer: unknown): Declarations;
export function sortedJson(value: unknown): string;
export function splitParams(
  list: readonly ParamDeclaration[],
  values: Params,
): { shown: Params; secret: Params };
export function paramsCommitment(secret: Params, salt: string): string;
export function secretsInView(
  list: readonly ParamDeclaration[],
  values: Params,
  view: View | null | undefined,
  /** Rows shown early by then (shownCounts): no leak. */
  reveal?: Record<string, number> | null,
): string[];

// testing.mjs
export function fetchProblem(list: unknown): string | null;
/** An object of a test or a submission, its old `link` said as `param`. */
export function underParam<T>(value: T): T;
/** That it has both `param` and `link`, or null. */
export function bothNames(value: object, where: string): string | null;
export const TEST_HONGBAO_ID: string;
export const TEST_SEED: string;
export const TEST_DEFAULTS: Readonly<{
  user: Readonly<Submission["user"]>;
  hongbao: Readonly<
    Pick<Submission["hongbao"], "title" | "total" | "count" | "minEach">
  >;
  now: number;
}>;
export function readTests(
  text: string,
  options?: { protocol?: number },
): { tests: TestCase[] } | { problem: string };
export function sameJson(left: unknown, right: unknown): boolean;
export type SandboxFailureKind =
  | "load"
  | "no-judge"
  | "threw"
  | "invalid"
  | "timeout"
  | "memory"
  | "unavailable";
/** A request the code made, answered from what a test wrote. */
export type AskedRequest = {
  method: string;
  url: string;
  body?: string;
  /** No answer was written for it: fetch() threw. */
  unanswered?: true;
};
/** What answering from written answers left: what was asked, what went unused. */
export type AskedNetwork = {
  requests?: AskedRequest[];
  unused?: { method: string; url: string }[];
};
/** What the sandbox answered for one submission. */
export type SandboxAnswer = (
  | { verdict: unknown; logs?: string[] }
  | { failure: SandboxFailureKind; detail: string; logs?: string[] }
) &
  AskedNetwork;
/** The sandbox: one judgment, its requests answered from `answers`. */
export type RunSandbox = (
  submission: Submission,
  seeds: Seeds,
  answers?: readonly FetchAnswer[],
) => Promise<SandboxAnswer>;
export type Seeds = { submission: string; user: string };
/** What the sandbox answered for one wake(). */
export type WakeSandboxAnswer = (
  | { answer: unknown; logs?: string[] }
  | { failure: SandboxFailureKind; detail: string; logs?: string[] }
) &
  AskedNetwork;
/**
 * The sandbox: one wake(), `settled` people paid by then, its requests
 * answered from `answers`.
 */
export type RunWake = (
  input: WakeInput,
  options: { seed: string; settled: number },
  answers?: readonly FetchAnswer[],
) => Promise<WakeSandboxAnswer>;
/** What the code answered, and what was paid. */
export type TestActual = {
  ok: boolean;
  amount?: number;
  asked?: number;
  note?: JudgeNote | null;
  /** Protocol 5: the add and settle written, the one judged after it. */
  add?: number;
  settle?: boolean;
  pending?: number;
  settled?: number | null;
  player?: { state: Json; view: View | null; param?: string };
  /** Protocol 5: those its others moved. */
  others?: {
    who: string;
    /** Settled with, or else pending after. */
    settled?: number;
    pending?: number;
    message?: string;
  }[];
  message?: string;
  /** The state after this judgment: what it wrote, or the one it kept. */
  state: Json;
  /** Protocol 4: the view after it, when there is one; its line in 动态; it ended it. */
  view?: View;
  announce?: string;
  end?: true;
  /** Rows of 结束后公开 params shown early by then, when there are any (§7.1). */
  reveal?: Record<string, number>;
};
/** What a wake() came to (docs/judge-wake-design.md §8), as its expect is written. */
export type WakeActual = {
  state: Json;
  view?: View;
  end?: true;
  /** When the next runs, as tests.json may write it; null for none. */
  wakeAt: string | null;
  notices: number;
  /** As TestActual's. */
  reveal?: Record<string, number>;
  /** Those it wrote to or settled, by name. */
  people?: {
    [name: string]: {
      pending: number;
      settled: number | null;
      message?: string;
      notify?: true;
    };
  };
  /** Never, so that a TestActual's can be read off either. */
  player?: undefined;
  others?: undefined;
};
export type StepRun = {
  who?: string;
  /** What was submitted; a wake() has `wake` instead. */
  input?: string;
  wake?: true;
  /** When it ran; none for a wake() with nothing waiting. */
  at?: number;
  passed: boolean;
  problem?: string;
  actual?: TestActual | WakeActual;
  ms: number;
  logs?: string[];
};
export type TestRun = {
  passed: boolean;
  /** Every difference; for steps, the step that failed and who. */
  problem?: string;
  actual?: TestActual | WakeActual;
  /** All its judgments, in milliseconds. */
  ms: number;
  /** A single test's console output. */
  logs?: string[];
  /** A multi-step test: each step that ran, the failing one last. */
  steps?: StepRun[];
  /** The sandbox failed rather than the code answering. */
  failure?: { kind: SandboxFailureKind; detail: string };
  /** Run twice, and an answer differed: true randomness. */
  unstable?: true;
};
/** check(params, hongbao) run once: what it said, or how it failed. */
export type RunCheck = (
  params: Params,
  hongbao: OpeningHongbao,
) => Promise<
  | { problems: ParamProblem[] }
  | { invalid: string }
  | { failure: SandboxFailureKind; detail: string }
>;
/** setup() run once at the opening: as readSetup reads it, or how it failed. */
export type RunSetup = (
  params: Params,
  hongbao: OpeningHongbao,
  options: { now: number; seed: string },
) => Promise<
  | (Exclude<ReturnType<typeof readSetup>, { error: unknown }> & {
      logs?: string[];
    })
  | { failure: SandboxFailureKind; detail: string; logs?: string[] }
>;
/** “第 2 步（小明）”, “第 3 步（定时更新）”. */
export function stepName(
  index: number,
  step: { who?: string; wake?: true },
): string;
/** A time in 北京时间, as tests.json may write it. */
export function timeText(ms: number): string;
export function runTest(
  test: TestCase,
  run: RunSandbox,
  options?: {
    twice?: boolean;
    /** 协议第三版: the declared params, each test's checked against them. */
    params?: readonly ParamDeclaration[];
    check?: RunCheck;
    /** How the test is read and run (the newest by default). */
    protocol?: number;
    /**
     * The judge declares meta.points: a test may make its 红包 a 三方积分红包
     * (hongbao.points); without it such a test does not pass.
     */
    points?: boolean;
    /** It declares meta.raise: a test may have 加注 (hongbao.raised, raise). */
    raise?: boolean;
    /** It exports setup: a test may start from the opening (setup: true). */
    setup?: RunSetup;
    /** It exports wake: a test may have one waiting (wakeAt) and run it. */
    wake?: RunWake;
    /**
     * Its source says wakeAt (namesWakeAt): without wake, setup() is run to
     * see whether it asks for one, which passes no test.
     */
    namesWakeAt?: boolean;
  },
): Promise<TestRun>;

// scenario.mjs
/** Protocol 5: one person's part in a 红包. */
export type Person = {
  user: { id: number; username: string };
  pending: number;
  /** What they were settled with, or null. */
  settled: number | null;
  state: Json;
  view: View | null;
  /** 链接参数 the code wrote for them, or null. */
  param: string | null;
  /** Their latest input (a claim says it). */
  input: string;
};
/** Protocol 5: what one judgment moved (advanceLedger). */
export type LedgerMoves = {
  /** The one judged first, then others in order. */
  moves: {
    id: number;
    username: string;
    before: number;
    after: number;
    add: number;
    settle: boolean;
    /** What others told them. */
    message?: string;
  }[];
  settled: { id: number; username: string; amount: number }[];
  ended: "judge" | "empty" | null;
};
/** What one wake() moved (advanceWake). */
export type WakeMoves = {
  /** Its others, in the order written. */
  moves: {
    id: number;
    username: string;
    before: number;
    after: number;
    add: number;
    message?: string;
    notify: boolean;
    last: boolean;
  }[];
  settled: LedgerMoves["settled"];
  ended: LedgerMoves["ended"];
};
export type Scenario = {
  /** Shares (count, minEach) before protocol 5 only. */
  hongbao: Pick<Submission["hongbao"], "total" | "openedAt" | "endsAt"> &
    Partial<Pick<Submission["hongbao"], "count" | "minEach">> & {
      title?: string;
      /** 加注 its total has (protocol 5), none when not there. */
      raised?: number;
      /** A test's or simulate.json's 三方积分. */
      points?: TestPoints | null;
      /** A replay's: hongbao.unit, step and points as the site gave them. */
      units?: Pick<Submission["hongbao"], "unit" | "step" | "points">;
    };
  claims: Submission["claims"];
  paid: number;
  state: Json;
  /** Protocol 4: what everyone sees, and whether a judgment ended it. */
  view: View | null;
  ended: boolean;
  /** How its answers are read (readVerdict). */
  protocol: number;
  judged: Map<number, number>;
  hongbaoId?: string;
  secret: string | null;
  /** 协议第三版: submission.params. */
  params?: Params;
  /** Protocol 5: each person, in the order first judged. */
  people?: Map<number, Person>;
  /** Protocol 5: everyone's pending, together. */
  pending?: number;
  endedBy?: "judge" | "empty" | "deadline" | null;
  /** Protocol 5: how many times wake() ran, and the one waiting. */
  wakes?: number;
  wake?: { n: number; dueAt: number } | null;
  /** Protocol 5: 微通知 a newcomer is asked to set aside. */
  notices?: number;
  /** Protocol 5: the judge's params, for what wake() reveals; null for unknown. */
  declared?: readonly ParamDeclaration[] | null;
  /** Protocol 5: rows of 结束后公开 params shown before the end (§7.1). */
  shown?: RevealedRows | null;
};
/** How many rows of each are shown, as `reveal` is written; null for none. */
export function shownCounts(
  shown: RevealedRows | null | undefined,
): Record<string, number> | null;
/** A test's or simulate.json's 三方积分 (hongbao.points). */
export type TestPoints = {
  name: string;
  unit: string;
  step: string;
  host?: string;
};
/** The issuer's host a test's 三方积分 has when it names none. */
export const POINTS_TEST_HOST: string;
/** hongbao.unit, step and points as the site gives them: LDC's without points. */
export function unitFieldsOf(
  points?: TestPoints | null,
): Pick<Submission["hongbao"], "unit" | "step" | "points">;
/** Why hongbao.points is not one, or null. */
export function pointsProblem(points: unknown): string | null;
export function startScenario(input: {
  hongbao: Scenario["hongbao"];
  claims?: Submission["claims"];
  /** Protocol 5: people judged before and not settled, by when first judged. */
  players?: {
    user: { id: number; username: string };
    pending?: number;
    state?: Json;
    view?: View | null;
    param?: string | null;
    judged?: number;
    input?: string;
  }[];
  state?: Json;
  view?: View | null;
  hongbaoId?: string;
  secret?: string | null;
  params?: Params;
  protocol?: number;
  /** As setup() answered them (readSetup): waiting from openedAt on. */
  wakeAt?: number | null;
  notices?: number | null;
  /** The judge's params: wake() may reveal rows of them (§7.1). */
  declared?: readonly ParamDeclaration[] | null;
  /** Those shown already (revealRows of what setup() answered). */
  shown?: RevealedRows | null;
}): Scenario;
/** The next wake(), asked for at `now`, as the site would have it wait. */
export function scheduleWake(
  scenario: Scenario,
  asked: number | null,
  now: number,
): { n: number; dueAt: number } | null;
export type Refusal = "ended" | "claimed" | "sold-out" | "settled";
export function refusalOf(
  scenario: Scenario,
  user: { id: number },
): Refusal | null;
export function unclaimedOf(scenario: Scenario): number;
/** Someone adds `amount` to its pool (加注, meta.raise). */
export function raiseScenario(scenario: Scenario, amount: number): void;
export function standingOf(
  scenario: Scenario,
  id: number,
): "unknown" | "settled" | null;
export function endScenario(
  scenario: Scenario,
  by: "judge" | "empty" | "deadline",
  at: number,
): LedgerMoves["settled"];
export function advanceLedger(
  scenario: Scenario,
  submission: Submission,
  reading: LedgerReading,
  at: number,
): LedgerMoves;
/** What wake() is given at `now`. */
export function nextWake(
  scenario: Scenario,
  next: { now: number; title?: string },
): WakeInput;
/** One wake()'s mark, its others checked (wakeOthersProblem). */
export function advanceWake(
  scenario: Scenario,
  reading: WakeReading,
  at: number,
): WakeMoves;
/** The wake() waiting, run at `at`, when it is due unless told. */
export function wakeNext(
  scenario: Scenario,
  next:
    | { at?: number; title?: string; fetch?: readonly FetchAnswer[] }
    | undefined,
  run: RunWake,
): Promise<
  | { refused: "ended" | "none" | "early" }
  | {
      n: number;
      dueAt: number;
      input: WakeInput;
      seed: string;
      answer: WakeSandboxAnswer;
      ms: number;
      reading?: WakeReading | { error: { kind: "invalid"; detail: string } };
      ledger?: WakeMoves;
    }
>;
/** A 昵称 as the code gets it: at most 30 characters, a longer one cut and ending in …. */
export function givenName(name: string): string;
export function nextSubmission(
  scenario: Scenario,
  next: {
    input: string;
    now: number;
    user: NextUser;
    title?: string;
    /** 链接参数 (protocol 5): the ?p= they submitted from. */
    param?: string | null;
  },
): Submission;
export function advance(
  scenario: Scenario,
  submission: Submission,
  change: {
    state: StateChange;
    view?: ViewChange;
    end?: boolean;
    paid?: number;
    at?: number;
  },
): void;
export function judgeNext(
  scenario: Scenario,
  next: {
    user: NextUser;
    input: string;
    at: number;
    fetch?: readonly FetchAnswer[];
    /** 链接参数 (protocol 5): the ?p= they submitted from. */
    param?: string | null;
  },
  run: RunSandbox,
): Promise<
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
>;

// records.mjs
/** hongbao.unit, step and points as the site gave the code (LDC's for older files). */
export function unitsOfRecords(
  records: Pick<JudgeRecords, "protocol" | "hongbao">,
): Pick<Submission["hongbao"], "unit" | "step" | "points">;
export function submissionsOf(records: JudgeRecords): Submission[];
/** What each judgment and each wake() was given, in the order they ran. */
export function givenOf(records: JudgeRecords): (
  | { submission: Submission }
  | {
      wake: NonNullable<JudgeRecords["wakes"]>[number];
      input: WakeInput;
      settled: number;
    }
)[];
export function answersOf(
  ran:
    | JudgeRecords["judgments"][number]
    | NonNullable<JudgeRecords["wakes"]>[number]
    | RecordedRun,
): FetchAnswer[];
/** HookRecords.protocol. */
export const HOOK_RECORDS: 6;
/** What each run of a judge.js with hooks was given and answered, one at a time. */
export function runsOf(records: HookRecords): Generator<{
  run: RecordedRun;
  input: HookInput;
  seeds: HookSeeds;
  reading: HookReading | { error: { kind: "invalid"; detail: string } };
}>;
