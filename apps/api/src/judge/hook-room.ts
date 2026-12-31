// A 红包 written with hooks as kit/runtime carries it from run to run (hook-
// scenario.mjs): made from what is stored, in the units its code counts in,
// so a run here, in npm test and in a replay moves the money by the same
// lines. What a run did to it is then written down (hook-judging.ts,
// hook-run.ts).
import {
  type JudgeParams,
  type LdcActivityInput,
  ldcTotalMinor,
  maxEachOf,
} from "@hb/contracts";
import type {
  Json,
  PlayerAnswer,
  Submission,
  View,
} from "../../../../kit/judge";
import {
  type HookPerson,
  type HookReading,
  type HookScenario,
  type HookWrite,
  type RevealedRows,
  startHookScenario,
} from "../../../../kit/runtime/index.mjs";
import type { ActivityRow } from "../activities/storage";
import type { ApiBindings } from "../env";
import {
  inUnits,
  type JudgeUnit,
  judgeUnitOf,
  minorFromJudge,
  unitsOf,
} from "../points/judge";
import { declarationsFor } from "./params";
import type { JudgeRow, OpenedHooks } from "./storage";
import { type TimerChanges, userTimersOf } from "./timers";

export type HookRoom = {
  scenario: HookScenario;
  unit: JudgeUnit;
  /** LINUX DO ID → who they are here, everyone who ever took part. */
  userOf: Map<number, string>;
};

/** What a 红包's scenario is made from; amounts in 分. */
export type HookFacts = {
  activity: ActivityRow;
  row: JudgeRow;
  opened: OpenedHooks;
  secret: string;
  params: JudgeParams;
  state: Json;
  /** What the pool holds (ledger.ts poolLeft), and everyone's pending. */
  left: number;
  pending: number;
  claims: Submission["claims"];
  /** Runs without a submission so far. */
  runs: number;
};

export function hookRoom(facts: HookFacts): HookRoom {
  const { activity, row } = facts;
  const unit = judgeUnitOf(activity);
  const config = JSON.parse(activity.config) as LdcActivityInput;
  const total = ldcTotalMinor(config) + activity.raisedMinor;
  // 每人上限 (docs/payout-cap-design.md §1): no one's pending past it.
  const maxEach = maxEachOf(config.money);
  const scenario = startHookScenario({
    hooks: facts.opened.names,
    hongbao: {
      title: activity.title,
      total: inUnits(total, unit),
      raised: inUnits(activity.raisedMinor, unit),
      openedAt: activity.openedAt ?? 0,
      endsAt: activity.deadline ?? 0,
      units: unitsOf(unit),
      ...(maxEach === null ? {} : { maxEach: Math.floor(maxEach / unit.step) }),
    },
    claims: claimsInUnits(facts.claims, unit),
    params: facts.params,
    state: facts.state,
    hongbaoId: activity.id,
    secret: facts.secret,
    notices: row.notices,
    runs: facts.runs,
    shown:
      row.paramsShown === null
        ? null
        : (JSON.parse(row.paramsShown) as RevealedRows),
  });
  // The database's own numbers, which its guards hold every write to.
  scenario.paid = inUnits(total - facts.left, unit);
  scenario.pending = inUnits(facts.pending, unit);
  return { scenario, unit, userOf: new Map() };
}

export const claimsInUnits = (
  claims: Submission["claims"],
  unit: JudgeUnit,
): Submission["claims"] =>
  claims.map((claim) => ({ ...claim, amount: inUnits(claim.amount, unit) }));

/** Someone in it, as far as they were read; pending in 分. */
export function seat(
  { scenario, unit, userOf }: HookRoom,
  person: {
    userId: string;
    externalId: string;
    pending: number;
    settled: boolean;
  } & Partial<Pick<HookPerson, "attempts" | "state" | "view" | "param">> & {
      user?: Partial<HookPerson["user"]>;
    },
) {
  const id = Number(person.externalId);
  userOf.set(id, person.userId);
  scenario.people.set(id, {
    user: {
      username: "",
      name: "",
      avatar: null,
      level: null,
      ...person.user,
      id,
    },
    attempts: person.attempts ?? 1,
    pending: inUnits(person.pending, unit),
    settled: person.settled ? 0 : null,
    state: person.state ?? null,
    view: person.view ?? null,
    param: person.param ?? null,
    input: "",
    timers: [],
    reminders: [],
  });
}

/** Everyone an answer writes to, a submission's own person first. */
export const writesOf = (reading: HookReading) =>
  reading.self ? [reading.self, ...reading.others] : reading.others;

/**
 * Reads what checking this answer takes besides (hookAnswerProblem): the
 * timers waiting of those it sets some for, and the declared params when it
 * shows rows of them.
 */
export async function readyFor(
  env: ApiBindings,
  room: HookRoom,
  facts: Pick<HookFacts, "activity" | "row">,
  reading: HookReading,
  /** Whose timers are in it already. */
  timed: Set<string>,
) {
  const { scenario, userOf } = room;
  const wanted = writesOf(reading).flatMap(({ id, timers }) => {
    const userId = userOf.get(id);
    return userId && timers.length > 0 && !timed.has(userId)
      ? [{ id, userId }]
      : [];
  });
  if (wanted.length > 0) {
    const waiting = await userTimersOf(
      env,
      facts.activity.id,
      wanted.map(({ userId }) => userId),
    );
    for (const { id, userId } of wanted) {
      const person = scenario.people.get(id);
      if (person) person.timers = waiting.get(userId) ?? [];
      timed.add(userId);
    }
  }
  if (reading.reveal !== null)
    scenario.declared ??=
      (await declarationsFor(env, facts.activity.authorId, facts.row))
        ?.params ?? [];
}

/** An add too large to be counted in 分, in words, or null. */
export function tooLarge(reading: HookReading, unit: JudgeUnit) {
  const over = writesOf(reading).find(
    ({ add }) => minorFromJudge(add, unit) === null,
  );
  return over ? `players 里 ${over.id} 的 add 太大` : null;
}

/** 分 of an amount the scenario moved. */
export const minorOf = (amount: number, unit: JudgeUnit) => amount * unit.step;

/**
 * What a run changed of the times to come, once advanceHook moved the
 * scenario on; null when it ended the 红包: then nothing comes any more, as
 * for anyone it settled.
 */
export function timerChanges(
  { scenario, userOf }: HookRoom,
  reading: HookReading,
): TimerChanges | null {
  if (scenario.ended) return null;
  const people = writesOf(reading).flatMap((write) => {
    const person = scenario.people.get(write.id);
    const userId = userOf.get(write.id);
    if (!person || !userId || person.settled !== null) return [];
    if (write.timers.length === 0 && write.reminders === null) return [];
    const waiting = new Map(person.timers.map(({ key, at }) => [key, at]));
    return [
      {
        userId,
        timers: write.timers.map(({ key }) => ({
          key,
          dueAt: waiting.get(key) ?? null,
        })),
        reminders: write.reminders === null ? null : person.reminders,
      },
    ];
  });
  if (reading.timer.keep && people.length === 0) return null;
  return {
    ...(reading.timer.keep ? {} : { hongbao: scenario.timer }),
    people,
  };
}

/**
 * What one person's item wrote, as the records keep it (分): beside what
 * judge()'s ledger says of them, what only hooks may write. `same`: the
 * state it answered is what it was given, not kept a second time.
 */
export const writeRecord = (
  write: HookWrite,
  unit: JudgeUnit,
  given: Json,
  moved: { short?: number | undefined; cut?: number | undefined } = {},
) => ({
  add: minorOf(write.add, unit),
  settle: write.settle,
  ...(write.state.keep
    ? {}
    : sameJson(write.state.value, given)
      ? { same: true }
      : { state: write.state.value }),
  ...(write.view.keep ? {} : { view: write.view.value }),
  ...(write.param.keep ? {} : { link: write.param.value }),
  ...(write.notify ? { notify: true } : {}),
  ...(write.last ? { last: true } : {}),
  ...(write.timers.length > 0
    ? {
        timers: Object.fromEntries(
          write.timers.map(({ key, at }) => [key, at]),
        ),
      }
    : {}),
  ...(write.reminders !== null ? { reminders: write.reminders } : {}),
  ...(moved.short ? { short: minorOf(moved.short, unit) } : {}),
  ...(moved.cut ? { cut: moved.cut } : {}),
});

/** writeRecord's, as it comes back: with an alone run's, whose it is. */
export type StoredWrite = {
  id?: number;
  add: number;
  settle: boolean;
  same?: true;
  state?: Json;
  view?: View | null;
  link?: string | null;
  notify?: true;
  last?: true;
  timers?: Record<string, number | null>;
  reminders?: PlayerAnswer["reminders"];
  message?: string;
};

/** The same JSON, written the same way: what a code gives back unchanged. */
export const sameJson = (one: Json, other: Json) =>
  JSON.stringify(one ?? null) === JSON.stringify(other ?? null);

/** What a run wrote of the 红包 itself besides its state and view. */
export const hongbaoRecord = (reading: HookReading) => ({
  ...(reading.timer.keep ? {} : { timer: reading.timer.value }),
  ...(reading.notices === null ? {} : { notices: reading.notices }),
  ...(reading.reveal === null ? {} : { reveal: reading.reveal }),
});
