// One batch's judgments, whichever way the 红包's code is written (batch.ts):
// what it is asked, how its answer is read and what that writes, and what
// each leaves for the next one judged. judge() is here; the hooks (docs/
// judge-hooks-design.md) are in hook-judging.ts, with the same way in.
import type { Json, Submission } from "../../../../kit/judge";
import {
  givenName,
  givenParam,
  othersProblem,
  readVerdict,
  submissionSeed,
  userSeed,
} from "../../../../kit/runtime/index.mjs";
import type { ActivityError } from "../activities/errors";
import type { ActivityRow } from "../activities/storage";
import type { ApiBindings } from "../env";
import {
  judgeUnitOf,
  readingFromJudge,
  submissionForJudge,
} from "../points/judge";
import type { QueuedJudgment } from "./batch";
import {
  type judgmentStatements,
  ledgerHongbao,
  ledgerJudgmentStatements,
  type Payee,
} from "./ledger";
import { type JudgeNetwork, type JudgeRun, runJudge } from "./sandbox";
import type { FetchRecord } from "./session";
import type { JudgeRow } from "./storage";

/** Someone's account, as it is now. */
export type Account = {
  id: string;
  externalId: string;
  username: string;
  name: string;
  avatar: string | null;
  level: number | null;
};

/** Someone's own part, as the code left it. */
export type Own = {
  pending: number;
  settled: boolean;
  state: Json;
  view: Submission["player"]["view"];
  /** 链接参数 the code wrote for them (player.param); null for none. */
  link: string | null;
};

export type Claims = Submission["claims"];

/** What a batch read once, for all of it. */
export type BatchFacts = {
  activity: ActivityRow;
  code: string;
  secret: string;
  params: Submission["params"];
  state: Json;
  /** What the pool holds, and everyone's pending together, in 分. */
  left: number;
  pending: number;
  claims: Claims;
  /** Everyone judged here: whom others may name, and their pending. */
  people: {
    userId: string;
    externalId: string;
    pending: number;
    settled: number;
  }[];
  /** Those the batch judges: their own parts and next attempts. */
  owns: Map<string, Own>;
  attempts: Map<string, number>;
  /**
   * How someone judged here is paid (shareStatements), read once for the
   * batch; undefined for anyone else, read as they are settled.
   */
  payee(userId: string): Promise<Payee | undefined>;
};

/** One submission about to be judged. */
export type Asking = {
  item: QueuedJudgment;
  account: Account;
  now: number;
  /** The 红包 as the judgments before it left it: its sandbox, its failures. */
  row: JudgeRow;
};

/** What a run comes back with: an answer to read, or how it failed. */
export type Ran =
  | { answer: unknown }
  | Extract<Awaited<ReturnType<typeof runJudge>>, { failure: unknown }>;

export type Parts = Awaited<ReturnType<typeof judgmentStatements>>;

/** An answer that may be written. */
export type Answered = {
  message?: string | undefined;
  /** Its statements; from here on the next one is judged on what it left. */
  write(given: { sequence: number; fetches: FetchRecord[] }): Promise<Parts>;
};

export type Judging = {
  attempts(userId: string): number;
  settled(userId: string): boolean;
  /** Why the site does not run the code for this one at all. */
  turnedAway(item: QueuedJudgment): ActivityError | null;
  /** The addresses this one's run may ask (联网), or null. */
  networkFor(item: QueuedJudgment): string[] | null;
  ask(asking: Asking): {
    run(
      online: ({ network: JudgeNetwork } & Pick<JudgeRun, "timer">) | null,
    ): Promise<Ran>;
    read(
      answer: unknown,
    ): Promise<{ invalid: string } | { refused: string } | Answered>;
  };
  /**
   * What only they see, and their 链接参数, once judged; their own times to
   * come, when this one changed them.
   */
  own(
    userId: string,
  ): Pick<Own, "view" | "link"> & { timers?: { key: string; at: number }[] };
  /** The claims read again: someone else was paid, whose input is theirs. */
  reclaim(claims: Claims): void;
  /**
   * Whether one of them changed a time to come (docs/judge-hooks-design.md
   * §5): the 红包's own next run, which its page shows, or a person's.
   */
  timed: false | "shown" | "unseen";
};

const nobody: Own = {
  pending: 0,
  settled: false,
  state: null,
  view: null,
  link: null,
};

/** judge(submission, tools), protocol 5. */
export function verdictJudging(
  env: ApiBindings,
  network: string[] | null,
  facts: BatchFacts,
): Judging {
  const { activity, secret } = facts;
  const activityId = activity.id;
  // 三方积分 (docs/third-party-points-design.md §10): the code counts in
  // 最小单位; LDC and 🐟 in 分 as before (step 1).
  const unit = judgeUnitOf(activity);
  // What each judgment leaves for the next.
  let state = facts.state;
  let unclaimedLeft = facts.left;
  let pendingAll = facts.pending;
  let settledClaims = facts.claims;
  const byUser = new Map(
    facts.people.map((person) => [
      person.userId,
      {
        externalId: person.externalId,
        pending: person.pending,
        settled: person.settled === 1,
      },
    ]),
  );
  const userOf = new Map(
    [...byUser].map(([userId, person]) => [Number(person.externalId), userId]),
  );
  const { attempts: attemptsOf, owns: ownOf } = facts;

  return {
    timed: false,
    attempts: (userId) => attemptsOf.get(userId) ?? 0,
    settled: (userId) => ownOf.get(userId)?.settled ?? false,
    turnedAway: () => null,
    networkFor: () => network,
    own: (userId) => {
      const { view, link } = ownOf.get(userId) ?? nobody;
      return { view, link };
    },
    reclaim: (claims) => {
      settledClaims = claims;
    },
    ask: ({ item, account, now, row }) => {
      const own = ownOf.get(item.userId) ?? nobody;
      const { hongbao, share } = ledgerHongbao(
        activity,
        unclaimedLeft,
        pendingAll,
        settledClaims.length,
      );
      const linuxDoId = Number(account.externalId);
      const attempt = attemptsOf.get(item.userId) ?? 0;
      const submission = {
        input: item.input.input,
        now,
        user: {
          id: linuxDoId,
          username: account.username,
          name: givenName(account.name),
          avatar: account.avatar,
          level: (account.level ?? null) as Submission["user"]["level"],
          attempts: attempt,
        },
        hongbao,
        share,
        claims: settledClaims,
        state,
        params: facts.params,
        player: { pending: own.pending, state: own.state, view: own.view },
        // 链接参数 (docs/liebian-design.md §1): the ?p= it was sent from.
        ...givenParam(item.input.link),
      } as Submission;
      const asked = submissionForJudge(submission, unit);
      return {
        run: async (online) => {
          const outcome = await runJudge(env, {
            code: facts.code,
            fingerprint: row.fingerprint,
            submission: asked,
            seeds: {
              submission: submissionSeed(
                activityId,
                secret,
                linuxDoId,
                attempt,
              ),
              user: userSeed(activityId, secret, linuxDoId),
            },
            fresh: row.sandbox,
            protocol: row.protocol,
            ...online,
          });
          return "failure" in outcome ? outcome : { answer: outcome.verdict };
        },
        read: async (answer) => {
          const answered = readVerdict(answer, asked.share, row.protocol);
          const read =
            "add" in answered ? readingFromJudge(answered, unit) : answered;
          if ("error" in read) return { invalid: read.error.detail };
          if (!("add" in read)) return { invalid: "判定结果不是第 5 版的写法" };
          // Whom its others name: judged here and not settled (ledger.mjs othersProblem).
          const problem = othersProblem(read.others, linuxDoId, (id) => {
            const userId = userOf.get(id);
            const person = userId ? byUser.get(userId) : undefined;
            if (!person) return "unknown";
            return person.settled ? "settled" : null;
          });
          if (problem) return { invalid: problem };
          const named = read.others.map((other) => {
            const userId = userOf.get(other.id) ?? "";
            const person = byUser.get(userId);
            if (!person) throw new Error("A named other has no part");
            return {
              userId,
              externalId: person.externalId,
              pending: person.pending,
              settledAt: null,
            };
          });
          return {
            message: read.message,
            write: async ({ sequence, fetches }) => {
              const parts = await ledgerJudgmentStatements(env, {
                activity,
                row,
                admission: item.admission,
                userId: item.userId,
                input: item.input,
                fingerprint: item.fingerprint,
                arrivedAt: item.arrivedAt,
                submission,
                reading: read,
                people: named,
                sequence,
                fetches,
                networked: network !== null,
              });
              // What it leaves for the next one judged.
              attemptsOf.set(item.userId, attempt + 1);
              if (!read.state.keep) state = read.state.value as Json;
              if (!byUser.has(item.userId)) {
                byUser.set(item.userId, {
                  externalId: account.externalId,
                  pending: 0,
                  settled: false,
                });
                userOf.set(linuxDoId, item.userId);
              }
              for (const move of parts.moves) {
                pendingAll += move.after - move.before;
                const person = byUser.get(move.userId);
                if (person) person.pending = move.after;
                const theirs = ownOf.get(move.userId);
                if (theirs) {
                  theirs.pending = move.after;
                  if (!move.state.keep) theirs.state = move.state.value as Json;
                  if (!move.view.keep)
                    theirs.view = move.view
                      .value as Submission["player"]["view"];
                  if (!move.param.keep) theirs.link = move.param.value;
                }
              }
              for (const settled of parts.settled) {
                pendingAll -= settled.amount;
                unclaimedLeft -= settled.amount;
                const person = byUser.get(settled.userId);
                if (person) {
                  person.pending = 0;
                  person.settled = true;
                }
                const theirs = ownOf.get(settled.userId);
                if (theirs) {
                  theirs.pending = 0;
                  theirs.settled = true;
                }
                if (settled.amount > 0 && settled.userId === item.userId)
                  settledClaims = [
                    ...settledClaims,
                    {
                      user: { id: linuxDoId, username: account.username },
                      amount: settled.amount,
                      input: item.input.input,
                      at: now,
                    },
                  ];
              }
              return parts;
            },
          };
        },
      };
    },
  };
}
