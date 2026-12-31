// A submission to a 红包 written with hooks (docs/judge-hooks-design.md §2):
// 参加 runs onUserJoin, anything typed after it onUserSubmit, judged in the
// same batches as judge()'s (batch.ts) and written by the same statements
// (ledger.ts judgmentStatements), over the kit's own scenario.
import type { Json } from "../../../../kit/judge";
import {
  advanceHook,
  hookAnswerProblem,
  hookRefusal,
  hookSeeds,
  readHookAnswer,
  submitInput,
} from "../../../../kit/runtime/index.mjs";
import { ActivityError } from "../activities/errors";
import type { ApiBindings } from "../env";
import type { QueuedJudgment } from "./batch";
import {
  claimsInUnits,
  hongbaoRecord,
  hookRoom,
  minorOf,
  readyFor,
  sameJson,
  seat,
  timerChanges,
  tooLarge,
  writeRecord,
  writesOf,
} from "./hook-room";
import type { BatchFacts, Judging } from "./judging";
import { judgmentStatements, type LedgerWrite } from "./ledger";
import { hookInJudge } from "./sandbox";
import { hooksOf, type JudgeRow, networkOf, type OpenedHooks } from "./storage";
import { soonestFirst, timerStatements } from "./timers";

/** onUserJoin's own words for why someone may not take part. */
export const joinRefused = (why: string) =>
  new ActivityError(409, "JOIN_REFUSED", why);

const turnedAwayFor = {
  "not-joined": () =>
    new ActivityError(409, "NOT_JOINED", "先参加这个红包，才能提交。"),
  joined: () =>
    new ActivityError(409, "ALREADY_JOINED", "你已经参加这个红包了。"),
  full: () => new ActivityError(409, "JOIN_FULL", "参加的人满了，不能再参加。"),
  settled: () =>
    new ActivityError(
      409,
      "CODE_SETTLED",
      "你在这个红包里已经结算了，不能再提交。",
    ),
  ended: () => new ActivityError(409, "ACTIVITY_ENDED", "红包已经结束了。"),
};

/** The hook a submission runs, by what sent it. */
export const hookFor = (
  input: { join?: true | undefined },
  source?: QueuedJudgment["source"],
) =>
  source === "backend"
    ? ("onBackendUserEvent" as const)
    : input.join
      ? ("onUserJoin" as const)
      : ("onUserSubmit" as const);

/**
 * A submission no hook of this 红包 takes: 参加 where there is nothing to
 * join, or something typed where nothing is.
 */
export function hookMissing(
  opened: OpenedHooks | null,
  input: { join?: true | undefined },
  source?: QueuedJudgment["source"],
) {
  const hook = hookFor(input, source);
  if (opened ? opened.names.includes(hook) : !input.join) return null;
  return input.join
    ? new ActivityError(409, "JOIN_UNUSED", "这个红包不用先参加，直接提交。")
    : new ActivityError(409, "SUBMIT_UNUSED", "这个红包参加就行，不用提交。");
}

/** The addresses a submission's run may ask (联网), or null. */
export const networkFor = (
  row: JudgeRow,
  opened: OpenedHooks | null,
  input: { join?: true | undefined },
  source?: QueuedJudgment["source"],
) =>
  opened ? (opened.network?.[hookFor(input, source)] ?? null) : networkOf(row);

/**
 * What is known of a submission before it waits its turn, or has any 微通知
 * set aside: whether a hook takes it, and whether they have joined. Asked
 * again as it is judged (Judging.turnedAway).
 */
export async function assertHookTakes(
  env: ApiBindings,
  row: JudgeRow,
  userId: string,
  input: { join?: true | undefined },
) {
  const opened = hooksOf(row);
  const missing = hookMissing(opened, input);
  if (missing) throw missing;
  if (!opened?.names.includes("onUserJoin")) return;
  const own = await env.DB.prepare(
    "SELECT settled_at IS NOT NULL AS settled FROM code_judge_people WHERE activity_id = ? AND user_id = ?",
  )
    .bind(row.activityId, userId)
    .first<{ settled: number }>();
  if (own?.settled) throw turnedAwayFor.settled();
  if (own && input.join) throw turnedAwayFor.joined();
  if (!own && !input.join) throw turnedAwayFor["not-joined"]();
}

export function hookJudging(
  env: ApiBindings,
  row: JudgeRow,
  opened: OpenedHooks,
  facts: BatchFacts,
): Judging {
  const { activity } = facts;
  const room = hookRoom({ ...facts, row, opened, runs: 0 });
  const { scenario, unit, userOf } = room;
  const idOf = new Map<string, number>();
  for (const person of facts.people) {
    const own = facts.owns.get(person.userId);
    idOf.set(person.userId, Number(person.externalId));
    seat(room, {
      ...person,
      settled: person.settled === 1,
      attempts: facts.attempts.get(person.userId) ?? 1,
      ...(own
        ? { state: own.state, view: own.view as never, param: own.link }
        : {}),
    });
  }
  const partOf = (userId: string) => {
    const id = idOf.get(userId);
    return id === undefined ? undefined : scenario.people.get(id);
  };
  const timed = new Set<string>();

  const judging: Judging = {
    timed: false,
    attempts: (userId) => partOf(userId)?.attempts ?? 0,
    settled: (userId) => (partOf(userId)?.settled ?? null) !== null,
    turnedAway: (item) => {
      const missing = hookMissing(opened, item.input, item.source);
      if (missing) return missing;
      // Someone not in it yet has no number here, and none has 0.
      const why = hookRefusal(
        scenario,
        hookFor(item.input, item.source),
        idOf.get(item.userId) ?? 0,
      );
      return why ? turnedAwayFor[why]() : null;
    },
    networkFor: (item) => networkFor(row, opened, item.input, item.source),
    own: (userId) => {
      const part = partOf(userId);
      return {
        view: (part?.view ?? null) as never,
        link: part?.param ?? null,
        // Settled, none of them waits any more.
        ...(part && timed.has(userId)
          ? { timers: part.settled === null ? soonestFirst(part.timers) : [] }
          : {}),
      };
    },
    reclaim: (claims) => {
      scenario.claims = claimsInUnits(claims, unit);
    },
    ask: ({ item, account, now, row: current }) => {
      const hook = hookFor(item.input, item.source);
      const user = {
        id: Number(account.externalId),
        username: account.username,
        name: account.name,
        avatar: account.avatar,
        level: account.level as never,
      };
      // What a backend pushes says only who: the rest is theirs in the room
      // (submitInput), which was not read into it.
      const part = partOf(item.userId);
      if (part && item.source === "backend") part.user = user;
      const asked = submitInput(scenario, {
        user,
        input: item.input.input,
        param: item.input.link ?? null,
        source: item.source ?? "viewer",
        now,
      });
      const { player } = asked;
      return {
        run: async (online) =>
          hookInJudge(
            env,
            {
              code: facts.code,
              fingerprint: current.fingerprint,
              fresh: current.sandbox,
              protocol: current.protocol,
              ...(online ??
                (opened.network
                  ? { network: { mode: "none", elsewhere: true } }
                  : {})),
            },
            {
              name: hook,
              input: asked,
              seeds: hookSeeds(scenario, hook, player),
            },
          ),
        read: async (answer) => {
          const reading = readHookAnswer(answer, hook, { selfId: player.id });
          if ("error" in reading) return { invalid: reading.error.detail };
          if (reading.refuse !== null) return { refused: reading.refuse };
          await readyFor(env, room, { activity, row }, reading, timed);
          const large = tooLarge(reading, unit);
          const invalid = large
            ? `${hook} 的返回：${large}`
            : hookAnswerProblem(scenario, hook, reading, { now, self: player });
          if (invalid) return { invalid };
          return {
            message: reading.self?.message,
            write: async ({ sequence, fetches }) => {
              userOf.set(player.id, item.userId);
              idOf.set(item.userId, player.id);
              const written = writesOf(reading);
              // As the code was given them, before its answer moves on.
              const states = written.map(
                ({ id }) => scenario.people.get(id)?.state ?? null,
              );
              const state = scenario.state;
              const { moves, ended } = advanceHook(scenario, hook, reading, {
                at: now,
                player,
                input: item.input.input,
              });
              const writes: LedgerWrite[] = written.map((write, index) => {
                const userId = userOf.get(write.id);
                const move = moves[index];
                if (!userId || !move)
                  throw new Error("A named one has no part");
                return {
                  userId,
                  pending: minorOf(move.before, unit),
                  add: minorOf(write.add, unit),
                  settle: write.settle,
                  state: write.state,
                  view: write.view,
                  param: write.param,
                  message: write.message,
                  notify: write.notify,
                  last: write.last,
                };
              });
              const records = written.map((write, index) =>
                writeRecord(write, unit, states[index] ?? null, moves[index]),
              );
              const {
                state: ownState,
                view,
                link,
                ...self
              } = {
                state: undefined,
                view: undefined,
                link: undefined,
                ...records[0],
              };
              const same =
                !reading.state.keep && sameJson(reading.state.value, state);
              const changes = timerChanges(room, reading);
              if (changes)
                judging.timed =
                  judging.timed === "shown" || changes.hongbao !== undefined
                    ? "shown"
                    : "unseen";
              return judgmentStatements(env, {
                activity,
                row: current,
                admission: item.admission,
                userId: item.userId,
                submissionId: item.input.submissionId,
                fingerprint: item.fingerprint,
                arrivedAt: item.arrivedAt,
                pushed: item.source === "backend",
                payee: facts.payee,
                input: item.input.input,
                link: asked.param,
                now,
                title: asked.hongbao.title,
                user: player,
                sequence,
                fetches,
                networked: judging.networkFor(item) !== null,
                writes,
                moves: moves.map(({ before, after }) => ({
                  before: minorOf(before, unit),
                  after: minorOf(after, unit),
                })),
                state: same ? { keep: true } : reading.state,
                view: reading.view,
                message: reading.self?.message,
                announce: reading.self?.announce,
                end: reading.end,
                ended: ended === "judge" || ended === "empty" ? ended : null,
                ledger: {
                  ...self,
                  shorthand: false,
                  source: asked.source,
                  ...(item.event ? { event: item.event.id } : {}),
                  player: {
                    ...(ownState === undefined ? {} : { state: ownState }),
                    ...(view === undefined ? {} : { view }),
                    ...(link === undefined ? {} : { link }),
                  },
                  others: reading.others.map((other, index) => ({
                    id: other.id,
                    ...records[index + 1],
                    ...(other.message !== undefined
                      ? { message: other.message }
                      : {}),
                  })),
                  ...hongbaoRecord(reading),
                  ...(same ? { sameState: true } : {}),
                } as Json,
                hook: {
                  name: hook,
                  notices: reading.notices,
                  shown:
                    reading.reveal === null
                      ? null
                      : JSON.stringify(scenario.shown),
                  timers: changes
                    ? timerStatements(env, activity.id, changes, now)
                    : [],
                },
              });
            },
          };
        },
      };
    },
  };
  return judging;
}
