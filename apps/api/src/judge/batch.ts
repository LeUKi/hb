// 一批一起写 (docs/programmable-hongbao-design.md §3): a protocol 5 红包's
// submissions waiting in its Durable Object, judged together. What they
// need is read once — the 红包, its code, the shared state, the pool,
// everyone's pending, those settled, each one's own part — then each is
// judged in turn in memory, as one at a time would be: the state, the pool
// and each pending carried on from one to the next. All of it goes into one
// batch, the database's guards checking each as it would on its own. One
// that cannot go along (the 红包 ended in it, a write refused) is judged on
// its own after (claims.ts).

import {
  type ClaimActivityInput,
  type ClaimResult,
  formatSignedAmount,
} from "@hb/contracts";
import type { Json } from "../../../../kit/judge";
import { LEDGER_PROTOCOL } from "../../../../kit/runtime/index.mjs";
import { getClaimDetail } from "../activities/claim-queries";
import { claimBlockedError, viewerBlocked } from "../activities/claim-scope";
import {
  type Admitted,
  resumePendingActivityClaims,
} from "../activities/claim-service";
import { ActivityError, activityNotFound } from "../activities/errors";
import { requireHumanCheck } from "../activities/human-check";
import { endedByCode, refreshActivityLifecycle } from "../activities/lifecycle";
import { activityStatus } from "../activities/service";
import { findActivity } from "../activities/storage";
import type { ApiBindings } from "../env";
import { returnNotices } from "../notices/judge";
import {
  assertAttemptAllowed,
  attemptWriteStatements,
} from "../runtime/attempt-cooldown";
import {
  countsToPause,
  failed,
  failureKind,
  paused,
  recordFailure,
  SANDBOXES,
  stateOf,
} from "./claims";
import { hookFor, hookJudging, joinRefused } from "./hook-judging";
import {
  type Account,
  type Judging,
  type Own,
  type Parts,
  type Ran,
  verdictJudging,
} from "./judging";
import {
  judgedResult,
  ledgerClaimsOf,
  merchantOf,
  ownPart,
  pendingTotal,
} from "./ledger";
import { judgedParams } from "./params";
import { FAILURES_TO_PAUSE } from "./pause";
import { JUDGE_WAIT_MS, NETWORK_WAIT_MS } from "./sandbox";
import type { FetchRecord, JudgeHooks } from "./session";
import { codeOf, findJudgeRow, hooksOf, networkOf, readSeed } from "./storage";
import { nextDueSql } from "./timers";
import { usageStatement } from "./usage";

type CodeClaim = Extract<ClaimActivityInput, { participationMode: "code" }>;

/** At most this many judged in one batch (each one person). */
export const JUDGE_BATCH = 10;

/** A submission let in (claims.ts admitCodeClaim), waiting its turn. */
export type QueuedJudgment = {
  userId: string;
  input: CodeClaim;
  fingerprint: string;
  admission: Pick<Admitted, "testPermission" | "realActivityPermitted">;
  humanVerified: boolean;
  /** When it reached the 红包 (JudgeHooks.arrivedAt). */
  arrivedAt: number;
  /** What sent it: absent, their browser (docs/judge-hooks-design.md §2). */
  source?: "token" | "backend" | undefined;
  /** 后端推送 (events.ts): the event it is one of. */
  event?: PushedBy | undefined;
};

/** One its person sent themselves (their browser, or their 个人令牌). */
export type SentJudgment = QueuedJudgment & { source?: "token" | undefined };

/** The event an item came in, and whether one of its failures counted yet. */
export type PushedBy = { id: string; counted: { value: boolean } };

export type BatchOutcome =
  | {
      result: Extract<ClaimResult, { result: "judged" }>;
      rowId: string;
      /** 后端推送: the payment that settled them, to wake. */
      paymentId?: string;
    }
  | { error: unknown }
  /** Not judged here: to be judged on its own (claims.ts claimByCode). */
  | { alone: true };

const unavailable = () =>
  new ActivityError(503, "JUDGE_UNAVAILABLE", "暂时领不了，请稍后再试。");

const settledAlready = () =>
  new ActivityError(
    409,
    "CODE_SETTLED",
    "你在这个红包里已经结算了，不能再提交。",
  );

/**
 * Judges `items` of one protocol 5 红包, one person each, in order. `single`
 * (one submission on its own): a refused write is its error, not a turn to
 * be judged alone again.
 */
export async function judgeBatch(
  env: ApiBindings,
  activityId: string,
  items: QueuedJudgment[],
  hooks: JudgeHooks = {},
  options: { single?: boolean } = {},
): Promise<BatchOutcome[]> {
  const outcomes: (BatchOutcome | undefined)[] = items.map(() => undefined);
  const rest = (outcome: BatchOutcome) =>
    outcomes.map((given) => given ?? outcome);
  const users = items.map((item) => item.userId);
  const [
    resumed,
    activity,
    row,
    ends,
    held,
    sequence,
    pending,
    claims,
    people,
    accounts,
    attempts,
    owns,
    cooldowns,
  ] = await Promise.all([
    // An earlier protocol's interrupted claim: finished first, as on its own.
    resumePendingActivityClaims(env, activityId),
    findActivity(env, activityId),
    findJudgeRow(env, activityId),
    endedByCode(env, activityId),
    // What the pool holds (ledger.ts poolLeft), read without the 红包 first;
    // when its last 加注 and 到点执行 were, which no judgment after may be
    // before; and when the next is due, which none judged first may be at
    // (docs/judge-wake-design.md §2.2).
    env.DB.prepare(`SELECT (SELECT created_at FROM activity_raises WHERE activity_id = a.id ORDER BY seq DESC LIMIT 1) AS raisedAt,
      (SELECT ran_at FROM judge_wakes WHERE activity_id = a.id AND ran_at IS NOT NULL ORDER BY n DESC LIMIT 1) AS ranAt,
      ${nextDueSql("a.id")} AS dueAt,
      CASE WHEN a.funding = 'balance'
        THEN (SELECT remaining_minor FROM balance_locks WHERE activity_id = a.id AND purpose = 'activity' AND status = 'active')
        ELSE CAST(ROUND(CAST(json_extract(a.config, '$.money.totalAmount') AS REAL) * 100) AS INTEGER)
          - COALESCE((SELECT SUM(amount_minor) FROM reward_inventory WHERE activity_id = a.id), 0) END AS remaining
      FROM activities a WHERE a.id = ?`)
      .bind(activityId)
      .first<{
        raisedAt: number | null;
        ranAt: number | null;
        dueAt: number | null;
        remaining: number | null;
      }>(),
    env.DB.prepare(
      "SELECT COALESCE(MAX(sequence) + 1, 0) AS count FROM code_judgments WHERE activity_id = ?",
    )
      .bind(activityId)
      .first<number>("count"),
    pendingTotal(env, activityId),
    ledgerClaimsOf(env, activityId),
    // Everyone judged here: whom others may name, and their pending.
    env.DB.prepare(`SELECT p.user_id AS userId, u.external_id AS externalId, p.pending_minor AS pending,
        p.settled_at IS NOT NULL AS settled FROM code_judge_people p JOIN users u ON u.id = p.user_id
        WHERE p.activity_id = ?`)
      .bind(activityId)
      .all<{
        userId: string;
        externalId: string;
        pending: number;
        settled: number;
      }>(),
    env.DB.prepare(`SELECT id, external_id AS externalId, username, COALESCE(NULLIF(display_name, ''), username) AS name,
          avatar_url AS avatar, trust_level AS level FROM users
        WHERE id IN (SELECT value FROM json_each(?))`)
      .bind(JSON.stringify(users))
      .all<Account>(),
    // Each one's next attempt: the last plus one (the 0055 guard), one index
    // seek per person; a GROUP BY read every judgment they made. One with
    // none comes back as 0, as attemptsOf reads a missing one (sweep 2026-11-21).
    env.DB.prepare(`SELECT value AS userId, (SELECT COALESCE(MAX(attempt) + 1, 0) FROM code_judgments
        WHERE activity_id = ?1 AND user_id = value) AS count FROM json_each(?2)`)
      .bind(activityId, JSON.stringify(users))
      .all<{ userId: string; count: number }>(),
    Promise.all(users.map((userId) => ownPart(env, activityId, userId))),
    // Since they were let in, one may have submitted somewhere else.
    Promise.all(
      // What a backend pushed for them is no attempt of theirs.
      items.map(({ userId, source }) =>
        source === "backend"
          ? null
          : assertAttemptAllowed(env, userId, "activity").then(
              () => null,
              (error: unknown) => error,
            ),
      ),
    ),
  ]);
  if (!activity) activityNotFound();
  if (!row?.seedCiphertext) throw new Error("代码判定红包 has no sealed code");
  const accountOf = new Map(
    accounts.results.map((account) => [account.id, account]),
  );
  let merchant: ReturnType<typeof merchantOf> | null = null;
  const left = held?.remaining ?? null;
  // Ended, ending, or not one for here: each answered on its own.
  if (
    resumed > 0 ||
    ends ||
    activityStatus(activity) !== "active" ||
    row.protocol < LEDGER_PROTOCOL ||
    left === null ||
    sequence === null
  )
    return rest({ alone: true });
  if (row.pausedAt !== null || row.stoppedAt !== null)
    return rest({ error: paused(row) });
  const [shared, code, secret, params] = await Promise.all([
    stateOf(env, row),
    codeOf(env, row),
    readSeed(env, row),
    judgedParams(env, row),
  ]);
  const facts = {
    activity,
    code,
    secret,
    params,
    state: shared as Json,
    left,
    pending,
    claims,
    people: people.results,
    owns: new Map<string, Own>(
      users.flatMap((userId, index) => {
        const own = owns[index];
        return own ? [[userId, own] as const] : [];
      }),
    ),
    attempts: new Map(
      attempts.results.map((each) => [each.userId, Number(each.count)]),
    ),
    payee: async (userId: string) => {
      const user = accountOf.get(userId);
      if (!user) return undefined;
      merchant ??= merchantOf(env, activity);
      return { user, merchant: await merchant };
    },
  };
  const opened = hooksOf(row);
  const judging: Judging = opened
    ? hookJudging(env, row, opened, facts)
    : verdictJudging(env, networkOf(row), facts);

  // What each judgment leaves for the next.
  let judge = { ...row };
  let next = sequence;
  const told = new Set<string>();
  /** Turned away as they joined: the 微通知 set aside for it are theirs again. */
  const unjoined: string[] = [];
  let ended = false;
  /** Of one judged now: before the 到点执行 that waits, after all before it. */
  const judgedNow = () =>
    Math.max(
      held?.dueAt ? Math.min(Date.now(), held.dueAt - 1) : Date.now(),
      held?.raisedAt ?? 0,
      held?.ranAt ?? 0,
    );

  // Judged and not yet written, and written.
  let statements: D1PreparedStatement[] = [];
  let unwritten: {
    index: number;
    userId: string;
    message?: string;
    parts: Parts;
    /** What only they see once it is judged, for their answer (§4.4). */
    view: Own["view"];
    /** Their 链接参数 once it is judged, for 分享 (liebian-design §1). */
    link: Own["link"];
    /** Their own times to come, when it changed them (judge-hooks §5). */
    timers?: { key: string; at: number }[];
  }[] = [];
  const written: typeof unwritten = [];
  /** Writes what is judged; false when the database refused it all. */
  const flush = async () => {
    if (statements.length === 0) return true;
    try {
      await env.DB.batch(statements);
    } catch (error) {
      for (const judged of unwritten)
        outcomes[judged.index] = options.single ? { error } : { alone: true };
      statements = [];
      unwritten = [];
      return false;
    }
    written.push(...unwritten);
    statements = [];
    unwritten = [];
    return true;
  };

  /** Paused by the one at `index`: those after it are turned away. */
  const pauseAfter = (index: number) => {
    for (let after = index + 1; after < items.length; after += 1)
      outcomes[after] = { error: paused() };
  };

  /** The code failed this one (or named whom it may not): as on its own. */
  const failing = async (
    index: number,
    item: QueuedJudgment,
    kind: "threw" | "timeout" | "invalid" | "memory",
    detail: string,
    now: number,
    hung: boolean,
    fetches: number,
  ) => {
    if (!(await flush())) return "stop" as const;
    const counts =
      countsToPause(judge, activity.authorId, item.userId) &&
      item.event?.counted.value !== true;
    const pausedNow = await recordFailure(
      env,
      judge,
      activity.authorId,
      item.userId,
      { kind, detail, now, hung, fetches },
      opened
        ? {
            name: hookFor(item.input, item.source),
            networked: judging.networkFor(item) !== null,
            eventId: item.event?.id ?? null,
            counts,
          }
        : undefined,
    );
    if (item.event) item.event.counted.value = true;
    const moves = kind === "timeout" && !hung;
    judge = {
      ...judge,
      failuresInRow: Math.min(
        judge.failuresInRow + Number(counts),
        FAILURES_TO_PAUSE,
      ),
      sandbox: moves ? (judge.sandbox + 1) % SANDBOXES : judge.sandbox,
    };
    outcomes[index] = { error: failed() };
    if (pausedNow) {
      hooks.paused?.();
      return "paused" as const;
    }
    return "next" as const;
  };

  for (const [index, item] of items.entries()) {
    if (ended) break;
    const cooldown = cooldowns[index];
    if (cooldown) {
      outcomes[index] = { error: cooldown };
      continue;
    }
    const account = accountOf.get(item.userId);
    if (!account) {
      outcomes[index] = { error: new Error("A judged person has no account") };
      continue;
    }
    if (judging.settled(item.userId)) {
      outcomes[index] = { error: settledAlready() };
      continue;
    }
    // Checked as they were let in, and here again: a 黑名单 saved while they
    // waited counts (docs/claim-blocklist-design.md §6), but not in a 封票
    // one or one with hooks for someone judged before (sealed.ts staysIn).
    if (
      !((row.sealed || opened) && judging.attempts(item.userId) > 0) &&
      viewerBlocked(activity, {
        external_id: account.externalId,
        username: account.username,
      })
    ) {
      outcomes[index] = { error: claimBlockedError(activity) };
      continue;
    }
    const away = judging.turnedAway(item);
    if (away) {
      outcomes[index] = { error: away };
      if (item.input.join) unjoined.push(item.userId);
      continue;
    }
    try {
      requireHumanCheck(env, activity, item.humanVerified);
    } catch (error) {
      outcomes[index] = { error };
      continue;
    }
    const network = judging.networkFor(item);
    const online = network ? hooks.network : undefined;
    if (network && !online) {
      outcomes[index] = { error: unavailable() };
      continue;
    }
    const now = judgedNow();
    const asked = judging.ask({ item, account, now, row: judge });
    // 联网 (only ever one on its own): its requests kept as the gateway
    // saw them; one the gateway failed on makes it count for nothing.
    const session = online?.start();
    let fetches: FetchRecord[] = [];
    let outcome: Ran;
    try {
      outcome = await asked.run(
        network && online && session
          ? {
              network: {
                mode: "live",
                list: network,
                activityId,
                outbound: online.outbound(activityId, network),
              },
              timer: session.deadline(JUDGE_WAIT_MS, NETWORK_WAIT_MS, {
                hooks: opened !== null,
              }),
            }
          : null,
      );
      if (session) {
        fetches = await session.close();
        if (session.broken) throw unavailable();
      }
    } catch (error) {
      outcomes[index] = { error };
      continue;
    } finally {
      online?.end();
    }
    // Not the code's fault: nothing counts, nothing is noted.
    if ("failure" in outcome && outcome.failure === "unavailable") {
      outcomes[index] = { error: unavailable() };
      continue;
    }
    const read = "failure" in outcome ? null : await asked.read(outcome.answer);
    if (!read || "invalid" in read || "failure" in outcome) {
      const after = await ("failure" in outcome
        ? failing(
            index,
            item,
            failureKind(
              outcome.failure === "load" || outcome.failure === "unavailable"
                ? "threw"
                : outcome.failure,
            ),
            outcome.detail,
            now,
            outcome.hung ?? false,
            fetches.length,
          )
        : failing(
            index,
            item,
            "invalid",
            read && "invalid" in read ? read.invalid : "",
            now,
            false,
            fetches.length,
          ));
      if (after === "stop") break;
      if (after === "paused") {
        pauseAfter(index);
        break;
      }
      continue;
    }
    judge = { ...judge, failuresInRow: 0 };
    // onUserJoin said no: nobody joined, and it was no failure. Only their
    // attempt interval and the 用量 are written.
    if ("refused" in read) {
      statements.push(
        ...attemptWriteStatements(
          env,
          item.userId,
          "activity",
          crypto.randomUUID(),
        ),
        env.DB.prepare(
          "UPDATE activity_code SET failures_in_row = 0 WHERE activity_id = ? AND failures_in_row > 0",
        ).bind(activityId),
        usageStatement(env, {
          now,
          fingerprint: judge.fingerprint,
          fresh: judge.sandbox,
          protocol: judge.protocol,
          networked: network !== null,
          userId: activity.authorId,
          activityId,
          tries: 1,
          fetches: fetches.length,
        }),
      );
      outcomes[index] = { error: joinRefused(read.refused) };
      unjoined.push(item.userId);
      continue;
    }
    const parts = await read.write({ sequence: next, fetches });
    statements.push(...parts.statements);
    unwritten.push({
      index,
      userId: item.userId,
      ...(read.message ? { message: read.message } : {}),
      parts,
      ...judging.own(item.userId),
    });
    next += 1;
    for (const userId of parts.others) told.add(userId);
    if (parts.ended) ended = true;
    // Someone else paid: their last input is theirs to read, as claims go.
    else if (
      parts.settled.some(
        ({ userId, amount }) => userId !== item.userId && amount > 0,
      )
    ) {
      if (!(await flush())) break;
      judging.reclaim(await ledgerClaimsOf(env, activityId));
    }
  }
  await flush();
  if (unjoined.length > 0 && row.notices > 0)
    await returnNotices(env, activityId, unjoined);

  // It ended the 红包: everyone not settled now is, as 结算中 (§2).
  const ender = written.find((judged) => judged.parts.ended);
  if (ender) {
    try {
      await refreshActivityLifecycle(env, activityId);
    } finally {
      // The end is written: told, and settled on, though a page failed.
      hooks.ended?.();
    }
  }
  if (told.size > 0) hooks.moved?.([...told]);
  if (judging.timed && written.length > 0)
    hooks.timed?.(judging.timed === "shown");
  const telling = written.flatMap((judged) =>
    judged.parts.tells ? [judged.parts.rowId] : [],
  );
  if (telling.length > 0) hooks.told?.(telling);
  // Each one judged has their own payout with their answer (a claim's way);
  // whoever else was settled on the way has theirs woken here.
  const isPushed = (index: number) => items[index]?.source === "backend";
  const payouts = written.flatMap((judged) =>
    judged.parts.settled.flatMap((person) =>
      person.pointsId &&
      (person.userId !== judged.userId || isPushed(judged.index))
        ? [person.pointsId]
        : [],
    ),
  );
  if (payouts.length > 0) hooks.paid?.(payouts);
  await Promise.all(
    written.map(async (judged) => {
      // The one that ended it may have been settled by the end itself.
      if (judged === ender) {
        outcomes[judged.index] = {
          result: await judgedResult(env, judged.parts.rowId, judged.userId),
          rowId: judged.parts.rowId,
        };
        return;
      }
      const self = judged.parts.moves[0];
      const settled = judged.parts.settled.find(
        (person) => person.userId === judged.userId,
      );
      // Nobody waits for a pushed one's answer: how it is paid will do.
      const pushed = isPushed(judged.index);
      outcomes[judged.index] = {
        rowId: judged.parts.rowId,
        ...(pushed && settled?.paymentId
          ? { paymentId: settled.paymentId }
          : {}),
        result: {
          result: "judged",
          ...(judged.message ? { message: judged.message } : {}),
          moved: {
            added: formatSignedAmount((self?.after ?? 0) - (self?.before ?? 0)),
            pending: formatSignedAmount(self?.after ?? 0),
          },
          ...(settled
            ? {
                settled: {
                  claim:
                    settled.claimId === null || pushed
                      ? null
                      : await getClaimDetail(
                          env,
                          settled.claimId,
                          judged.userId,
                        ),
                },
              }
            : {}),
          view: judged.view,
          link: judged.link,
          ...(judged.timers ? { timers: judged.timers } : {}),
        },
      };
    }),
  );
  return rest({ alone: true });
}
