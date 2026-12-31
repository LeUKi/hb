// The sender's full records (JudgeRecords in judge.d.ts) back into what
// each judgment was given: the claims so far, the pool left and the state
// all follow from the judgments before it (from protocol 4, the first
// state from setup()'s), stepped on as the site did (scenario.mjs). From
// protocol 5 each person's pending and own state follow too, moved by each
// recorded answer as the site moved them (ledger.mjs), wake()'s among them
// (docs/judge-wake-design.md §3).
import {
  advanceHook,
  aloneInput,
  closeHookScenario,
  dropDue,
  dueInput,
  hookAnswerProblem,
  hookSeeds,
  raiseHookScenario,
  startHookScenario,
  submitInput,
} from "./hook-scenario.mjs";
import { HOOKS, readHookAnswer } from "./hooks.mjs";
import {
  advance,
  advanceLedger,
  advanceWake,
  nextSubmission,
  nextWake,
  raiseScenario,
  startScenario,
  unitFieldsOf,
} from "./scenario.mjs";
import { LEDGER_PROTOCOL, readVerdict, readWake } from "./verdict.mjs";

/** The number of the records of a judge.js written with hooks (HookRecords). */
export const HOOK_RECORDS = 6;

/**
 * What a judgment's requests, or a wake()'s, got (协议第 9 节), as a test writes its answers
 * (`fetch`): so a replay answers them as the site's gateway did.
 */
export function answersOf(ran) {
  return (ran.fetches ?? []).map((asked) =>
    asked.error
      ? { url: asked.url, method: asked.method, error: asked.error }
      : {
          url: asked.url,
          method: asked.method,
          status: asked.status,
          headers: asked.contentType
            ? { "content-type": asked.contentType }
            : {},
          text: asked.response ?? "",
        },
  );
}

/**
 * hongbao.unit, step and points as the site gave the code (protocol 5):
 * from the records, where the site writes them (🐟 and 三方积分 too, whose
 * amounts the records give in 最小单位); LDC's for a file from before it
 * did, or before protocol 5 (sweep 2026-11-21).
 */
export function unitsOfRecords(records) {
  const { hongbao } = records;
  if (records.protocol < LEDGER_PROTOCOL || typeof hongbao.unit !== "string")
    return unitFieldsOf(null);
  return {
    unit: hongbao.unit,
    step: hongbao.step,
    points: hongbao.points ?? null,
  };
}

/** Each judgment's submission, in order. */
export function submissionsOf(records) {
  return givenOf(records).flatMap((given) =>
    "submission" in given ? [given.submission] : [],
  );
}

/**
 * What each judgment and each wake() was given, in the order they ran:
 * `{ submission }`, or `{ wake, input, settled }` — a recorded wake, its
 * input and how many were paid by then — between the judgments it ran
 * between (its `after`).
 */
export function givenOf(records) {
  const { hongbao } = records;
  const ledgered = records.protocol >= LEDGER_PROTOCOL;
  const scenario = startScenario({
    hongbao: {
      total: hongbao.total,
      ...(!ledgered ? { count: hongbao.count, minEach: hongbao.minEach } : {}),
      openedAt: hongbao.openedAt,
      endsAt: hongbao.endsAt,
      ...(ledgered ? { units: unitsOfRecords(records) } : {}),
      ...(hongbao.maxEach !== undefined ? { maxEach: hongbao.maxEach } : {}),
    },
    hongbaoId: hongbao.id,
    secret: hongbao.seed,
    // 协议第三版: what the sender filled, the same for every judgment.
    ...(records.protocol >= 3 ? { params: records.params ?? {} } : {}),
    ...(records.setup && "state" in records.setup
      ? { state: records.setup.state ?? null }
      : {}),
    protocol: records.protocol,
  });
  // 加注 (protocol 5): each in the pool from the first judgment at its time
  // or after, as the site's times have it (raise-service.ts, batch.ts).
  const raises = [...(records.raises ?? [])];
  const raiseUntil = (at) => {
    while (raises.length > 0 && raises[0].at <= at)
      raiseScenario(scenario, raises.shift().amount);
  };
  const wakes = [...(records.wakes ?? [])];
  /** Those that ran before the judgment with `before` others before it. */
  const wakeUntil = (before) => {
    const given = [];
    while (wakes.length > 0 && wakes[0].after <= before) {
      const wake = wakes.shift();
      raiseUntil(wake.at);
      const input = nextWake(scenario, { now: wake.at, title: wake.title });
      given.push({ wake, input, settled: scenario.claims.length });
      // The site kept only answers it took: read as it read them.
      const reading = readWake(wake.answer);
      if (!("error" in reading)) advanceWake(scenario, reading, wake.at);
    }
    return given;
  };
  const judged = (judgment) => {
    raiseUntil(judgment.at);
    const submission = nextSubmission(scenario, {
      input: judgment.input,
      now: judgment.at,
      user: judgment.user,
      title: judgment.title,
      // 链接参数: the records file calls it link.
      param: judgment.link,
    });
    if (records.protocol >= LEDGER_PROTOCOL) {
      // The site kept only answers it took: read as it read them.
      const reading = readVerdict(
        judgment.verdict,
        submission.share,
        records.protocol,
      );
      if (!("error" in reading))
        advanceLedger(scenario, submission, reading, judgment.at);
      return submission;
    }
    // A share judged but never claimed (the 红包 ended first) is no claim.
    const claimed =
      judgment.claimedAt !== undefined && judgment.paid !== undefined;
    const { verdict } = judgment;
    advance(scenario, submission, {
      state:
        "state" in verdict
          ? { keep: false, value: verdict.state ?? null }
          : { keep: true },
      view:
        "view" in verdict
          ? { keep: false, value: verdict.view ?? null }
          : { keep: true },
      end: verdict.end === true,
      ...(claimed ? { paid: judgment.paid, at: judgment.claimedAt } : {}),
    });
    return submission;
  };
  return [
    ...records.judgments.flatMap((judgment, index) => [
      ...wakeUntil(index),
      { submission: judged(judgment) },
    ]),
    ...wakeUntil(records.judgments.length),
  ];
}

/** An answer as the site read it: what it said was as given, given back. */
function recordedReading(scenario, { hook, answer, canRetry, user }) {
  const { sameState, players, ...rest } = answer;
  return readHookAnswer(
    {
      ...rest,
      ...(sameState ? { state: scenario.state } : {}),
      ...(players
        ? {
            players: players.map(({ sameState: same, ...player }) => ({
              ...player,
              ...(same
                ? { state: scenario.people.get(player.id)?.state ?? null }
                : {}),
            })),
          }
        : {}),
    },
    hook,
    { ...(user ? { selfId: user.id } : {}), canRetry: canRetry === true },
  );
}

/**
 * The same of a judge.js written with hooks (docs/judge-hooks-design.md §6):
 * each run in turn, `{ run, input, seeds, reading }`, `reading` what the
 * site read of its recorded answer, or `{ error }`. The 红包 moves on by it
 * when the next is asked for, so where a replay differs once the rest is
 * still given what the site gave it. One at a time: each input has everyone
 * in it.
 */
export function* runsOf(records) {
  const { hongbao } = records;
  const scenario = startHookScenario({
    hooks: records.hooks,
    hongbao: {
      total: hongbao.total,
      openedAt: hongbao.openedAt,
      endsAt: hongbao.endsAt,
      units: unitsOfRecords(records),
      ...(hongbao.maxEach !== undefined ? { maxEach: hongbao.maxEach } : {}),
    },
    params: records.params ?? {},
    hongbaoId: hongbao.id,
    secret: hongbao.seed,
  });
  const raised = [...(records.raises ?? [])];
  for (const run of records.runs) {
    const { hook, at, title, user, input = "", param = null } = run;
    while (raised.length > 0 && raised[0].at <= at)
      raiseHookScenario(scenario, raised.shift().amount);
    if (HOOKS[hook] === "end" && !scenario.ending)
      closeHookScenario(scenario, run.reason, at);
    const { attempts: _attempts, ...who } = user ?? {};
    const known = user && scenario.people.get(user.id);
    // What a backend pushes says only who: the rest is as they were then.
    if (known) known.user = who;
    const due = (run.due ?? []).flatMap(({ id, keys }) => {
      const person = scenario.people.get(id);
      return person
        ? [
            {
              person,
              due: person.timers.filter(({ key }) => keys.includes(key)),
            },
          ]
        : [];
    });
    const { raises, event, reason, events, canRetry } = run;
    const asked = user
      ? submitInput(scenario, {
          user: who,
          input,
          param,
          source: run.source,
          now: at,
          title,
        })
      : aloneInput(scenario, hook, {
          now: at,
          title,
          ...(hook === "onUserTimer" ? { timers: dueInput(due) } : {}),
          ...(raises ? { raises } : {}),
          ...(event ? { event } : {}),
          ...(HOOKS[hook] === "end" ? { reason, events, canRetry } : {}),
        });
    const { player } = asked;
    const read = recordedReading(scenario, run);
    const problem =
      "error" in read
        ? null
        : hookAnswerProblem(scenario, hook, read, { now: at, self: player });
    const reading = problem
      ? { error: { kind: "invalid", detail: problem } }
      : read;
    yield {
      run,
      input: asked,
      seeds: hookSeeds(scenario, hook, player),
      reading,
    };
    if ("error" in reading) continue;
    dropDue(due);
    advanceHook(scenario, hook, reading, { at, player, input: asked.input });
  }
}
