// Protocol 5 (docs/multi-prize-design.md): each person a 代码判定红包
// judged has pending, their own state and view, and is settled once — by
// the code, or by the site as the 红包 ends. A judgment's money moves as
// kit/runtime/ledger.mjs moves it, in one batch with the judgment, the
// people it moved and whoever it settled; a judgment that ends it (end, or
// the pool taken) ends it in that batch. Then 结算中: everyone not settled
// is, a page at a time (settleEnded), and only then the rest goes back.
import {
  type ClaimActivityInput,
  type ClaimResult,
  formatSignedAmount,
  type LdcActivityInput,
  ldcTotalMinor,
  maxEachOf,
  type PublicQuantity,
} from "@hb/contracts";
import type { Json, Submission } from "../../../../kit/judge";
import {
  defaultCount,
  type LedgerReading,
  moveMoney,
} from "../../../../kit/runtime/index.mjs";
import { getClaimDetail } from "../activities/claim-queries";
import {
  type Admitted,
  attemptAssociatedData,
  claimGuardStatement,
  shareStatements,
} from "../activities/claim-service";
import { databaseNow } from "../activities/lifecycle";
import { type ActivityRow, findActivity } from "../activities/storage";
import { refundStatement } from "../balance/hongbao";
import type { ApiBindings } from "../env";
import { flushPaymentOutbox } from "../payments/scheduler";
import { pointsPaymentId, wakeActivityPoints } from "../points/payments";
import { attemptWriteStatements } from "../runtime/attempt-cooldown";
import {
  allowsRealClaim,
  readPlatformControls,
  stageBalanceHongbao,
} from "../runtime/controls";
import {
  decryptString,
  digestPassword,
  encryptString,
} from "../security/crypto";
import { waitsForEnd } from "./ending";
import type { BatchFacts } from "./judging";
import { pausedByWakeSql } from "./pause";
import type { FetchRecord } from "./session";
import { type JudgeRow, judgeData } from "./storage";
import { PUSHED_ITEM_BYTES, soonestFirst, weigh } from "./timers";
import { usageStatement } from "./usage";

/** Where a person's own state and view are sealed: theirs alone. */
export const ownData = (
  activityId: string,
  userId: string,
  part: "state" | "view",
) => `${judgeData(activityId, "player")}:${userId}:${part}`;

type PartRow = {
  userId: string;
  externalId: string;
  pending: number;
  settledAt: number | null;
  ownState: string | null;
  ownView: string | null;
};

/** This person's part (protocol 5), as the code is given it; null before their first judgment. */
export async function ownPart(
  env: ApiBindings,
  activityId: string,
  userId: string,
) {
  const row = await env.DB.prepare(
    `SELECT pending_minor AS pending, settled_at AS settledAt, own_state_ciphertext AS ownState,
      own_view_ciphertext AS ownView, link FROM code_judge_people WHERE activity_id = ? AND user_id = ?`,
  )
    .bind(activityId, userId)
    .first<Omit<PartRow, "userId" | "externalId"> & { link: string | null }>();
  if (!row)
    return { settled: false, pending: 0, state: null, view: null, link: null };
  const read = async (cipher: string | null, part: "state" | "view") =>
    cipher === null
      ? null
      : JSON.parse(
          await decryptString(cipher, env, ownData(activityId, userId, part)),
        );
  return {
    settled: row.settledAt !== null,
    pending: row.pending,
    state: (await read(row.ownState, "state")) as Json,
    view: (await read(row.ownView, "view")) as Submission["player"]["view"],
    link: row.link,
  };
}

/**
 * Their own part as they see it (§3.4, §4.1): pending, settled, their view
 * — never the code's own state — and what a 到点执行 has told them since they
 * last submitted (docs/judge-wake-design.md §3), told apart by the place in
 * the line, as both may have the same time; and their own times to come
 * (docs/judge-hooks-design.md §5). Null before their first judgment, or on a
 * 红包 before protocol 5.
 */
export async function ownStanding(
  env: ApiBindings,
  activityId: string,
  userId: string,
) {
  const row = await env.DB.prepare(
    `SELECT p.pending_minor AS pending, p.settled_at AS settledAt, p.own_view_ciphertext AS ownView,
      p.link AS link,
      (SELECT m.message FROM judge_wake_moves m JOIN judge_wakes w ON w.activity_id = m.activity_id AND w.n = m.n
        WHERE m.activity_id = p.activity_id AND m.user_id = p.user_id AND m.message IS NOT NULL
          AND w.judged_before > (SELECT j.sequence FROM code_judgments j
            WHERE j.activity_id = p.activity_id AND j.user_id = p.user_id AND j.attempt = p.judged - 1)
        ORDER BY m.n DESC LIMIT 1) AS said,
      (SELECT json_group_array(json_object('key', t.key, 'at', t.due_at)) FROM judge_timers t
        WHERE t.activity_id = p.activity_id AND t.user_id = p.user_id AND t.kind = 'user') AS timers
      FROM code_judge_people p JOIN activity_code c ON c.activity_id = p.activity_id AND c.protocol >= 5
      WHERE p.activity_id = ? AND p.user_id = ?`,
  )
    .bind(activityId, userId)
    .first<{
      pending: number;
      settledAt: number | null;
      ownView: string | null;
      link: string | null;
      said: string | null;
      timers: string;
    }>();
  if (!row) return null;
  const timers = soonestFirst(
    JSON.parse(row.timers) as { key: string; at: number }[],
  );
  return {
    pending: formatSignedAmount(row.pending),
    settled: row.settledAt !== null,
    view: await ownViewOf(env, activityId, userId, row.ownView),
    link: row.link,
    ...(row.said !== null ? { said: row.said } : {}),
    ...(timers.length > 0 ? { timers } : {}),
  };
}

/** What only they see (player.view), from its stored cipher; null for none. */
async function ownViewOf(
  env: ApiBindings,
  activityId: string,
  userId: string,
  cipher: string | null,
) {
  return cipher === null
    ? null
    : (JSON.parse(
        await decryptString(cipher, env, ownData(activityId, userId, "view")),
      ) as { summary?: string; data?: unknown });
}

/** Decrypted once per isolate: a settled person's input never changes. */
const settledInputs = new Map<string, string>();

/**
 * The claims the code is given (protocol 5): everyone settled with money,
 * in the order settled (their share's place), each with the input of
 * their last judgment, their name then, and when they were settled — as a
 * replay works them out (kit/runtime/scenario.mjs).
 */
export async function ledgerClaimsOf(env: ApiBindings, activityId: string) {
  const rows =
    await env.DB.prepare(`SELECT p.claim_id AS claimId, p.settled_minor AS amount, p.settled_at AS at,
      u.external_id AS externalId, j.username, j.submission_row_id AS rowId, e.ciphertext
    FROM code_judge_people p JOIN users u ON u.id = p.user_id
    JOIN claims c ON c.id = p.claim_id
    JOIN reward_inventory r ON r.activity_id = c.activity_id AND r.id = c.inventory_id
    JOIN code_judgments j ON j.activity_id = p.activity_id AND j.user_id = p.user_id AND j.attempt = p.judged - 1
    JOIN attempt_events e ON e.submission_row_id = j.submission_row_id
    WHERE p.activity_id = ? AND p.claim_id IS NOT NULL ORDER BY r.position`)
      .bind(activityId)
      .all<{
        claimId: string;
        amount: number;
        at: number;
        externalId: string;
        username: string;
        rowId: string;
        ciphertext: string;
      }>();
  return Promise.all(
    rows.results.map(async (row) => {
      let input = settledInputs.get(row.claimId);
      if (input === undefined) {
        input = await decryptString(
          row.ciphertext,
          env,
          attemptAssociatedData(activityId, row.rowId),
        );
        settledInputs.set(row.claimId, input);
      }
      return {
        user: { id: Number(row.externalId), username: row.username },
        amount: row.amount,
        input,
        at: row.at,
      };
    }),
  );
}

/**
 * What is left of its pool (§2): the 🐟额 still locked, or for 商户直发,
 * which locks nothing, the total less the shares made (as the database's
 * guard counts it, migration 0047).
 */
export async function poolLeft(env: ApiBindings, activity: ActivityRow) {
  if (activity.funding === "balance")
    return env.DB.prepare(
      "SELECT remaining_minor AS remaining FROM balance_locks WHERE activity_id = ? AND purpose = 'activity' AND status = 'active'",
    )
      .bind(activity.id)
      .first<number>("remaining");
  const made = await env.DB.prepare(
    "SELECT COALESCE(SUM(amount_minor), 0) AS made FROM reward_inventory WHERE activity_id = ?",
  )
    .bind(activity.id)
    .first<number>("made");
  return made === null
    ? null
    : ldcTotalMinor(JSON.parse(activity.config) as LdcActivityInput) - made;
}

/**
 * 奖池还剩 (§4.1, §4.5) of these 红包, in 分, in one read: for a protocol
 * 5 红包 that has opened, the pool less what was paid and everyone's
 * pending; for a 代码判定 draft (it opens on protocol 5), its whole pool.
 * Others are not in it: they have shares.
 */
export async function ledgerPools(
  env: ApiBindings,
  activityIds: string[],
): Promise<Map<string, number>> {
  const states = await ledgerStates(env, activityIds);
  return new Map(
    [...states].flatMap(([id, state]) =>
      state.left === null ? [] : [[id, state.left] as const],
    ),
  );
}

export type LedgerState = {
  /** 奖池还剩 in 分; null for one with shares (before protocol 5). */
  left: number | null;
  /** 结算中: protocol 5, over, and not everyone settled yet (§2). */
  settling: boolean;
  /** Its code failed: claims wait; and whether a 到点执行 did it. */
  paused: boolean;
  pausedByWake: boolean;
};

/**
 * Where these 代码判定 红包 stand, in one read: ledgerPools' numbers, and
 * from the same row of each whether it is settling or paused.
 */
export async function ledgerStates(
  env: ApiBindings,
  activityIds: string[],
): Promise<Map<string, LedgerState>> {
  if (activityIds.length === 0) return new Map();
  const total = `CAST(ROUND(CAST(json_extract(a.config, '$.money.totalAmount') AS REAL) * 100) AS INTEGER)`;
  const untaken = `${total} + a.raised_minor
            - COALESCE((SELECT SUM(amount_minor) FROM reward_inventory WHERE activity_id = a.id), 0)`;
  const found = await env.DB.prepare(`SELECT a.id, MAX(0, CASE
        WHEN a.opened_at IS NULL THEN ${total}
        WHEN COALESCE(c.protocol, 0) < 5 THEN NULL
        -- Over, its lock has given back what is left: that is what it was.
        WHEN a.funding = 'balance'
          THEN COALESCE((SELECT remaining_minor FROM balance_locks WHERE activity_id = a.id AND purpose = 'activity' AND status = 'active'), ${untaken})
            - c.pending_minor
        ELSE ${untaken} - c.pending_minor END) AS left,
      c.protocol >= 5 AND a.ended_at IS NOT NULL AND c.settled_at IS NULL AS settling,
      c.paused_at IS NOT NULL AS paused, ${pausedByWakeSql("c")} AS pausedByWake
    FROM activities a LEFT JOIN activity_code c ON c.activity_id = a.id
    WHERE a.id IN (SELECT value FROM json_each(?)) AND a.participation_mode = 'code'`)
    .bind(JSON.stringify(activityIds))
    .all<{
      id: string;
      left: number | null;
      settling: number | null;
      paused: number;
      pausedByWake: number | null;
    }>();
  return new Map(
    found.results.map((row) => [
      row.id,
      {
        left: row.left,
        settling: row.settling === 1,
        paused: row.paused === 1,
        pausedByWake: row.pausedByWake === 1,
      },
    ]),
  );
}

/** Only 代码判定 may have a pool: a list without one reads nothing more. */
export const codeIds = (items: { id: string; participationMode?: string }[]) =>
  items.flatMap((item) => (item.participationMode === "code" ? [item.id] : []));

/**
 * Public reads of a list (广场, a topic's): 奖池还剩 for quantity where
 * one has it, never shares it has not.
 */
export async function withPoolQuantities<
  T extends {
    id: string;
    participationMode?: string;
    quantity: PublicQuantity;
  },
>(env: ApiBindings, items: T[]): Promise<T[]> {
  const pools = await ledgerPools(env, codeIds(items));
  return items.map((item) => {
    const left = pools.get(item.id);
    return left === undefined
      ? item
      : { ...item, quantity: { mode: "pool", left: formatSignedAmount(left) } };
  });
}

/** Summaries (one's own lists, payments, the 站长's): 奖池还剩 beside them. */
export async function withPoolLeft<
  T extends { id: string; participationMode?: string },
>(env: ApiBindings, items: T[]): Promise<(T & { poolLeft?: string })[]> {
  const pools = await ledgerPools(env, codeIds(items));
  return items.map((item) => {
    const left = pools.get(item.id);
    return left === undefined
      ? item
      : { ...item, poolLeft: formatSignedAmount(left) };
  });
}

/** One 红包's 奖池还剩 (ledgerPools); null when it has shares instead. */
export async function ledgerPool(env: ApiBindings, activityId: string) {
  return (await ledgerPools(env, [activityId])).get(activityId) ?? null;
}

/** Everyone's pending together (protocol 5). */
export async function pendingTotal(env: ApiBindings, activityId: string) {
  return (
    (await env.DB.prepare(
      "SELECT pending_minor FROM activity_code WHERE activity_id = ?",
    )
      .bind(activityId)
      .first<number>("pending_minor")) ?? 0
  );
}

/**
 * Protocol 5's submission (§3.1, §3.5): the old numbers as n shares would
 * have them, n about 1 LDC each, with `unclaimed`; `player`, this
 * person's own. Its total has what 加注 put in, said apart as `raised`
 * (docs/raise-design.md §10). As kit/runtime/scenario.mjs gives it.
 */
export function ledgerHongbao(
  activity: ActivityRow,
  remaining: number,
  pending: number,
  claims: number,
) {
  const raised = activity.raisedMinor;
  const total =
    ldcTotalMinor(JSON.parse(activity.config) as LdcActivityInput) + raised;
  const count = defaultCount(total);
  const unclaimed = remaining - pending;
  return {
    hongbao: {
      title: activity.title,
      total,
      raised,
      count,
      minEach: 1,
      remaining,
      remainingCount: Math.max(1, count - claims),
      unclaimed,
      openedAt: activity.openedAt ?? 0,
      endsAt: activity.deadline ?? 0,
    },
    share: { min: 1, max: unclaimed, last: false },
  };
}

/**
 * Settles one person (§2), in a batch: their pending is what they get, a
 * claim when it is not 0 — its share next in line, the way it reaches them
 * (🐟额 or a payment, shareStatements) — and their part marked settled at
 * `at`. `claimId` is the claim made, or null for 0; `paymentId`, the
 * 商户's payment made with it, and `pointsId`, the 三方积分 payout, if one
 * was. `known`: their account and the 商户, read already.
 */
export async function settlementStatements(
  env: ApiBindings,
  activity: ActivityRow,
  person: { userId: string; amount: number; at: number },
  known?: Payee,
) {
  const settle = (claimId: string | null) =>
    env.DB.prepare(`UPDATE code_judge_people SET settled_at = ?, settled_minor = pending_minor, claim_id = ?,
      claimed = pending_minor > 0, paid_minor = NULLIF(pending_minor, 0), pending_minor = 0
      WHERE activity_id = ? AND user_id = ? AND settled_at IS NULL AND pending_minor = ?`).bind(
      person.at,
      claimId,
      activity.id,
      person.userId,
      person.amount,
    );
  if (person.amount === 0)
    return {
      claimId: null,
      paymentId: null,
      pointsId: null,
      statements: [settle(null)],
      merchantVersion: null,
    };
  const claimId = crypto.randomUUID();
  const inventoryId = crypto.randomUUID();
  const taskId = crypto.randomUUID();
  const pointsId =
    activity.funding === "points" && activity.authorId !== person.userId
      ? pointsPaymentId()
      : null;
  const way = await shareStatements(
    env,
    activity,
    {
      claimId,
      taskId,
      userId: person.userId,
      inventoryId,
      amountMinor: person.amount,
      ...(pointsId ? { pointsPaymentId: pointsId } : {}),
    },
    known,
  );
  return {
    claimId,
    pointsId,
    paymentId:
      activity.funding === "merchant" && activity.authorId !== person.userId
        ? taskId
        : null,
    merchantVersion: way.merchantVersion,
    statements: [
      env.DB.prepare(`INSERT INTO reward_inventory (id, activity_id, position, kind, ciphertext, amount_minor, created_at)
        SELECT ?, id, claimed_count, 'ldc', NULL, ?, ${databaseNow} FROM activities WHERE id = ?`).bind(
        inventoryId,
        person.amount,
        activity.id,
      ),
      env.DB.prepare(
        `INSERT INTO claims (id, activity_id, user_id, inventory_id, password_id, claimed_at) VALUES (?, ?, ?, ?, NULL, ${databaseNow})`,
      ).bind(claimId, activity.id, person.userId, inventoryId),
      env.DB.prepare(
        `UPDATE activities SET claimed_count = claimed_count + 1, updated_at = ${databaseNow} WHERE id = ?`,
      ).bind(activity.id),
      ...way.statements,
      settle(claimId),
    ],
  };
}

/** A protocol 5 红包 ended and not everyone settled yet: 结算中. */
export async function isSettling(env: ApiBindings, activityId: string) {
  return Boolean(
    await env.DB.prepare(`SELECT 1 FROM activity_code c JOIN activities a ON a.id = c.activity_id
      WHERE c.activity_id = ? AND c.protocol >= 5 AND c.settled_at IS NULL AND a.ended_at IS NOT NULL`)
      .bind(activityId)
      .first(),
  );
}

/**
 * While new claims are paused, a real-money 红包 settles nobody who has
 * some pending (Stage's 🐟额红包 do, as they are claimed there:
 * runtime/controls.ts).
 */
export async function settlingPaused(env: ApiBindings, activity: ActivityRow) {
  return (
    activity.paymentMode === "real" &&
    activity.funding !== "points" &&
    !stageBalanceHongbao(env, activity.funding) &&
    !allowsRealClaim(env, await readPlatformControls(env))
  );
}

/** What paying someone takes (shareStatements), read already. */
export type Payee = NonNullable<Parameters<typeof shareStatements>[3]>;

/** The 商户 a 红包's shares are paid from; null for one paid otherwise. */
export async function merchantOf(
  env: ApiBindings,
  activity: ActivityRow,
): Promise<Payee["merchant"]> {
  if (activity.funding !== "merchant") return null;
  return env.DB.prepare(
    "SELECT client_id, version FROM merchants WHERE id = ? AND author_id = ? AND mode = ?",
  )
    .bind(activity.merchantId, activity.authorId, activity.paymentMode)
    .first<{ client_id: string; version: number }>();
}

/** People settled a batch at a time, and batches a call. */
const SETTLE_PAGE = 20;
const SETTLE_ROUNDS = 10;

/**
 * Settles these people together, in this order (settlementStatements), what
 * each payment takes of their accounts and of the 商户 read once for all;
 * `more` goes in after them. Which 三方积分 payouts were made comes back.
 */
async function settlePage(
  env: ApiBindings,
  activity: ActivityRow,
  people: { userId: string; pending: number }[],
  at: number,
  more: D1PreparedStatement[] = [],
) {
  // A 🐟额红包 pays by the user's ID alone.
  const paid = people.filter(({ pending }) => pending > 0);
  const elsewhere = activity.funding !== "balance" && paid.length > 0;
  const [accounts, merchant] = elsewhere
    ? await Promise.all([
        env.DB.prepare(
          "SELECT id, external_id AS externalId, username FROM users WHERE id IN (SELECT value FROM json_each(?))",
        )
          .bind(JSON.stringify(paid.map(({ userId }) => userId)))
          .all<{ id: string; externalId: string; username: string }>(),
        merchantOf(env, activity),
      ])
    : [null, null];
  const accountOf = new Map(accounts?.results.map((user) => [user.id, user]));
  const statements: D1PreparedStatement[] = [];
  const pointsIds: string[] = [];
  let paymentId: string | null = null;
  for (const { userId, pending } of people) {
    const settlement = await settlementStatements(
      env,
      activity,
      { userId, amount: pending, at },
      elsewhere ? { user: accountOf.get(userId) ?? null, merchant } : undefined,
    );
    statements.push(...settlement.statements);
    if (settlement.pointsId) pointsIds.push(settlement.pointsId);
    paymentId ??= settlement.paymentId;
  }
  if (statements.length + more.length > 0)
    await env.DB.batch([...statements, ...more]);
  // One of the page's wakes its 商户, which goes on to the rest itself, one
  // at a time.
  if (paymentId)
    await flushPaymentOutbox(env, paymentId).catch(() => {
      console.error("activity_settle_wake_failed", { activityId: activity.id });
    });
  return pointsIds;
}

/**
 * 结算中 (§2 红包结束时的统一结算): everyone a protocol 5 红包 that has
 * ended has not settled is, with their pending, a page at a time, first
 * judged first; once nobody is left it is marked settled and what nobody
 * took goes back. Each person settles only while still unsettled, so a
 * page cut off or done twice pays nobody twice. A real-money 红包 waits
 * while new claims are paused, one with onHongbaoEnd until that has run
 * (ending.ts). True once it is done (or has nothing to do), false when there
 * is more for the next call.
 */
export async function settleEnded(env: ApiBindings, activityId: string) {
  for (let round = 0; round < SETTLE_ROUNDS; round += 1) {
    if (!(await isSettling(env, activityId))) return true;
    if (round === 0 && (await waitsForEnd(env, activityId))) return false;
    const activity = await findActivity(env, activityId);
    if (!activity) return true;
    const page =
      await env.DB.prepare(`SELECT user_id AS userId, pending_minor AS pending FROM code_judge_people
      WHERE activity_id = ? AND settled_at IS NULL ORDER BY first_at, user_id LIMIT ?`)
        .bind(activityId, SETTLE_PAGE)
        .all<{ userId: string; pending: number }>();
    if (page.results.length === 0) {
      const [done] = await env.DB.batch([
        env.DB.prepare(`UPDATE activity_code SET settled_at = ${databaseNow}, updated_at = ${databaseNow}
          WHERE activity_id = ? AND settled_at IS NULL
            AND NOT EXISTS(SELECT 1 FROM code_judge_people WHERE activity_id = ? AND settled_at IS NULL)`).bind(
          activityId,
          activityId,
        ),
        refundStatement(env, activityId),
        // Those a run had settled just before it ended are paid as well.
        env.DB.prepare(
          "UPDATE activity_code SET settling_run = NULL WHERE activity_id = ? AND settling_run IS NOT NULL",
        ).bind(activityId),
      ]);
      // Everyone's 三方积分 payout is written: woken together, once, by
      // whichever call marked it settled. The 5-minute sweep sends what a
      // lost wake leaves.
      if (activity.funding === "points" && (done?.meta.changes ?? 0) > 0)
        await wakeActivityPoints(env, activityId).catch(() => {
          console.error("activity_settle_wake_failed", { activityId });
        });
      return true;
    }
    if (
      page.results.some((person) => person.pending > 0) &&
      (await settlingPaused(env, activity))
    )
      return false;
    // Never before the end by the database's clock (events.ts loadPush).
    await settlePage(
      env,
      activity,
      page.results,
      Math.max(Date.now(), activity.endedAt ?? 0),
    );
  }
  return !(await isSettling(env, activityId));
}

/**
 * 新写法 (docs/judge-hooks-design.md §6): whom the nth run of a hook settled,
 * up to 500 of them, a page at a time in the order it named them, right
 * after the run was written (activity_code.settling_run). Until the last is,
 * nothing else is judged there; one cut short is gone on with first. Which
 * are left: none, `some` for the next call, or those it may not pay now
 * (`waits`); `pointsIds`, the 三方积分 payouts made, to wake.
 */
export async function settleRun(
  env: ApiBindings,
  activity: ActivityRow,
  n: number,
): Promise<{ left: "none" | "some" | "waits"; pointsIds: string[] }> {
  const pointsIds: string[] = [];
  for (let round = 0; round < SETTLE_ROUNDS; round += 1) {
    const page =
      await env.DB.prepare(`SELECT m.user_id AS userId, p.pending_minor AS pending, m.created_at AS at
      FROM judge_wake_moves m JOIN code_judge_people p ON p.activity_id = m.activity_id AND p.user_id = m.user_id
      WHERE m.activity_id = ? AND m.n = ? AND m.settles = 1 AND p.settled_at IS NULL ORDER BY m.position LIMIT ?`)
        .bind(activity.id, n, SETTLE_PAGE)
        .all<{ userId: string; pending: number; at: number }>();
    if (
      page.results.some((person) => person.pending > 0) &&
      (await settlingPaused(env, activity))
    )
      return { left: "waits", pointsIds };
    const last = page.results.length < SETTLE_PAGE;
    pointsIds.push(
      ...(await settlePage(
        env,
        activity,
        page.results,
        // As the run said it, whenever it comes to it.
        page.results[0]?.at ?? 0,
        last
          ? [
              env.DB.prepare(
                "UPDATE activity_code SET settling_run = NULL WHERE activity_id = ? AND settling_run = ?",
              ).bind(activity.id, n),
            ]
          : [],
      )),
    );
    if (last) return { left: "none", pointsIds };
  }
  return { left: "some", pointsIds };
}

/** A protocol 5 judgment's own part of ClaimResult: what moved, what it settled. */
export async function judgedResult(
  env: ApiBindings,
  submissionRowId: string,
  userId: string,
): Promise<Extract<ClaimResult, { result: "judged" }>> {
  const row =
    await env.DB.prepare(`SELECT j.activity_id AS activityId, j.message, m.add_minor AS added, m.before_minor AS before, m.after_minor AS after,
      m.settles, p.settled_at AS settledAt, p.claim_id AS claimId, p.settled_minor AS settled, p.own_view_ciphertext AS ownView, p.link,
      (SELECT MAX(sequence) FROM code_judgments WHERE activity_id = j.activity_id AND user_id = j.user_id) = j.sequence AS latest
    FROM code_judgments j JOIN code_judgment_moves m ON m.submission_row_id = j.submission_row_id AND m.position = 0
    JOIN code_judge_people p ON p.activity_id = j.activity_id AND p.user_id = j.user_id
    WHERE j.submission_row_id = ?`)
      .bind(submissionRowId)
      .first<{
        activityId: string;
        message: string | null;
        added: number;
        before: number;
        after: number;
        settles: number;
        settledAt: number | null;
        claimId: string | null;
        settled: number | null;
        ownView: string | null;
        link: string | null;
        latest: number;
      }>();
  if (!row) throw new Error("A protocol 5 judgment has no move");
  // Settled by this judgment: its own, or the 红包 ending with it.
  const settledHere = row.settledAt !== null && row.latest === 1;
  return {
    result: "judged",
    ...(row.message ? { message: row.message } : {}),
    moved: {
      added: formatSignedAmount(row.after - row.before),
      pending: formatSignedAmount(row.after),
    },
    ...(settledHere
      ? {
          settled: {
            claim:
              row.claimId === null
                ? null
                : await getClaimDetail(env, row.claimId, userId),
          },
        }
      : {}),
    view: await ownViewOf(env, row.activityId, userId, row.ownView),
    link: row.link,
  };
}

/** What a protocol 5 judgment needs written, as claims.ts gathered it. */
export type LedgerJudgment = {
  activity: ActivityRow;
  row: JudgeRow;
  admission: Pick<Admitted, "testPermission" | "realActivityPermitted">;
  userId: string;
  input: Extract<ClaimActivityInput, { participationMode: "code" }>;
  fingerprint: string;
  /** When it reached the 红包: the submission's created_at. */
  arrivedAt: number;
  submission: Submission;
  reading: LedgerReading;
  /** The people its others name, in order (othersOf). */
  people: Omit<PartRow, "ownState" | "ownView">[];
  sequence: number;
  fetches: FetchRecord[];
  networked: boolean;
};

const sealed = (env: ApiBindings, value: Json, data: string) =>
  encryptString(JSON.stringify(value), env, data);

/** One person a judgment writes to, the one judged first. */
export type LedgerWrite = LedgerReading["player"] & {
  userId: string;
  /** Theirs before it, in 分. */
  pending: number;
  add: number;
  settle: boolean;
  /** An other's; the one judged has it on the judgment. */
  message?: string | undefined;
  /** 新写法 (docs/judge-hooks-design.md §7): sent as a 微通知 too. */
  notify?: boolean;
  last?: boolean;
};

/** What a judgment, however its code is written, comes to in the ledger. */
export type JudgmentWrite = {
  activity: ActivityRow;
  row: JudgeRow;
  admission: Pick<Admitted, "testPermission" | "realActivityPermitted">;
  userId: string;
  submissionId: string;
  fingerprint: string;
  /** When it reached the 红包: the submission's created_at. */
  arrivedAt: number;
  /**
   * 后端推送: no attempt of theirs, so no interval before their next; what
   * it writes counts for the 红包's 执行记录 (docs/judge-hooks-design.md §6).
   */
  pushed?: boolean;
  /** What was typed, "" for 参加. */
  input: string;
  /** Its 链接参数, null for none. */
  link: string | null;
  now: number;
  title: string;
  /** The one judged, as the code was told. */
  user: {
    attempts: number;
    username: string;
    name: string | null;
    avatar: string | null;
    level: number | null;
  };
  sequence: number;
  fetches: FetchRecord[];
  networked: boolean;
  writes: LedgerWrite[];
  /** What of each add moved (moveMoney), in the same order. */
  moves: { before: number; after: number }[];
  state: LedgerReading["state"];
  view: LedgerReading["view"];
  message?: string | undefined;
  announce?: string | undefined;
  /** The code asked for the end; `ended` whatever ended it. */
  end: boolean;
  ended: "judge" | "empty" | null;
  /** What it wrote besides the shared state and view, for the records. */
  ledger: Json;
  /** How someone is paid, when the batch has read it already. */
  payee?: BatchFacts["payee"];
  /** 新写法: the hook that ran and what only it may write. */
  hook?: {
    name: "onUserJoin" | "onUserSubmit" | "onBackendUserEvent";
    /** activity_code.notices from here on; null: as before. */
    notices: number | null;
    /** activity_code.params_shown from here on; null: as before. */
    shown: string | null;
    /** The 时间表's rows it wrote, after the people and before anyone settles. */
    timers: D1PreparedStatement[];
  };
};

/**
 * A protocol 5 judgment's batch (§2, §3.2), not yet written, from what its
 * judge() answered: its adds moved as kit/runtime/ledger.mjs has it.
 */
export async function ledgerJudgmentStatements(
  env: ApiBindings,
  judgment: LedgerJudgment,
) {
  const { activity, submission, reading, userId, people, input } = judgment;
  const writes: LedgerWrite[] = [
    {
      userId,
      pending: submission.player.pending,
      add: reading.add,
      settle: reading.settle,
      ...reading.player,
    },
    ...reading.others.map((other, index) => {
      const person = people[index];
      if (!person) throw new Error("A named other has no part");
      return {
        userId: person.userId,
        pending: person.pending,
        add: other.add,
        settle: other.settle,
        state: other.state,
        view: other.view,
        param: other.param,
        message: other.message,
      };
    }),
  ];
  // 每人上限 (docs/payout-cap-design.md §1): no one's pending past it.
  const maxEach = maxEachOf(
    (JSON.parse(activity.config) as LdcActivityInput).money,
  );
  const moved = moveMoney(
    submission.hongbao.unclaimed,
    writes.map((write, index) => ({
      id: index,
      pending: write.pending,
      add: write.add,
    })),
    maxEach ?? undefined,
  );
  return judgmentStatements(env, {
    activity,
    row: judgment.row,
    admission: judgment.admission,
    userId,
    submissionId: input.submissionId,
    fingerprint: judgment.fingerprint,
    arrivedAt: judgment.arrivedAt,
    input: input.input,
    link: submission.param ?? null,
    now: submission.now,
    title: submission.hongbao.title,
    user: submission.user,
    sequence: judgment.sequence,
    fetches: judgment.fetches,
    networked: judgment.networked,
    writes,
    moves: moved.moves,
    state: reading.state,
    view: reading.view,
    message: reading.message,
    announce: reading.announce,
    end: reading.end,
    ended: reading.end ? "judge" : moved.unclaimed === 0 ? "empty" : null,
    // The records call the 链接参数 link, whichever name the code wrote.
    ledger: {
      add: reading.add,
      settle: reading.settle,
      shorthand: reading.shorthand,
      player: ownWritten(reading.player),
      others: reading.others.map((other) => ({
        id: other.id,
        add: other.add,
        settle: other.settle,
        ...ownWritten(other),
        ...(other.message !== undefined ? { message: other.message } : {}),
      })),
    } as Json,
  });
}

/**
 * code_judge_people's notice and told_last after a run or a submission, by
 * its `key` there; null: as they were.
 */
export const toldBy = (
  write: { notify?: boolean; last?: boolean } | undefined,
  key: string,
): [notice: string | null, toldLast: 0 | 1 | null] => [
  write?.notify ? key : null,
  write?.last ? 1 : write?.notify ? 0 : null,
];

/** Someone's own state, view and 链接参数, those that were written. */
export const ownWritten = (own: LedgerReading["player"]) => ({
  ...(own.state.keep ? {} : { state: own.state.value }),
  ...(own.view.keep ? {} : { view: own.view.value }),
  ...(own.param.keep ? {} : { link: own.param.value }),
});

/**
 * A judgment's batch: the submission and its input, the judgment with what
 * it wrote (ledger_ciphertext), each person it moved (code_judgment_moves,
 * written before their pending moves), the one judged's part and the
 * others' (pending as moved, own state and view as written), the shared
 * state and view, its line in 动态, 用量, then whoever it settles, the one
 * judged first; and when it ends the 红包 (end, or the pool taken), the end,
 * last. Several of one 红包 go in one batch (batch.ts), each as it would on
 * its own. What moved and settled comes back, for the answer, for telling
 * the others, and for the next one judged after it.
 */
export async function judgmentStatements(
  env: ApiBindings,
  judgment: JudgmentWrite,
) {
  const { activity, row, userId, writes, moves, now, ended, user, hook } =
    judgment;
  const activityId = activity.id;
  const rowId = crypto.randomUUID();
  const stateText = judgment.state.keep
    ? null
    : JSON.stringify(judgment.state.value);
  const view = judgment.view.keep ? null : judgment.view;
  const [
    inputCiphertext,
    digest,
    stateCiphertext,
    judgmentState,
    fetchesCiphertext,
    ledgerCiphertext,
    owns,
  ] = await Promise.all([
    encryptString(
      judgment.input,
      env,
      attemptAssociatedData(activityId, rowId),
    ),
    digestPassword(judgment.input, env.PASSWORD_DIGEST_KEY),
    stateText === null
      ? null
      : encryptString(stateText, env, judgeData(activityId, "state")),
    stateText === null
      ? null
      : encryptString(
          stateText,
          env,
          `${judgeData(activityId, "state")}:${rowId}`,
        ),
    judgment.fetches.length === 0
      ? null
      : encryptString(
          JSON.stringify(judgment.fetches),
          env,
          `${judgeData(activityId, "fetches")}:${rowId}`,
        ),
    sealed(env, judgment.ledger, `${judgeData(activityId, "ledger")}:${rowId}`),
    Promise.all(
      writes.map(async (write) => ({
        state: write.state.keep
          ? undefined
          : await sealed(
              env,
              write.state.value,
              ownData(activityId, write.userId, "state"),
            ),
        view: write.view.keep
          ? undefined
          : write.view.value === null
            ? null
            : await sealed(
                env,
                write.view.value as Json,
                ownData(activityId, write.userId, "view"),
              ),
      })),
    ),
  ]);
  // Whoever it settles, the one judged first, with what they then have.
  const settling: Awaited<ReturnType<typeof settlementStatements>>[] = [];
  for (const [index, write] of writes.entries()) {
    if (!write.settle) continue;
    const after = moves[index]?.after ?? 0;
    settling.push(
      await settlementStatements(
        env,
        activity,
        { userId: write.userId, amount: after, at: now },
        after > 0 ? await judgment.payee?.(write.userId) : undefined,
      ),
    );
  }
  // The one judged settled with money now: this attempt won it, as a
  // claim's attempt does (尝试统计, 第 N 次领到, the roster).
  const selfClaim =
    writes[0]?.settle && (moves[0]?.after ?? 0) > 0
      ? (settling[0]?.claimId ?? null)
      : null;
  const ownState = (index: number) => owns[index]?.state;
  const ownView = (index: number) => owns[index]?.view;
  // 链接参数 (liebian-design §1): plain, it goes on links anyway;
  // undefined keeps the one there.
  const ownLink = (index: number) => {
    const param = writes[index]?.param;
    return param && !param.keep ? param.value : undefined;
  };
  const self = owns[0];
  // Beside its rows, what grows with what its code keeps.
  const pushedBytes = Math.max(
    PUSHED_ITEM_BYTES,
    [
      judgmentState,
      fetchesCiphertext,
      ledgerCiphertext,
      view ? JSON.stringify(view.value) : null,
    ].reduce((sum, text) => sum + weigh(text), 0),
  );
  // Those its others named: their pending and own state and view.
  const others = writes.slice(1).map((write, offset) => {
    const index = offset + 1;
    return {
      takes: (moves[index]?.after ?? 0) < (moves[index]?.before ?? 0),
      statement: env.DB.prepare(`UPDATE code_judge_people SET pending_minor = ?,
          own_state_ciphertext = CASE WHEN ? THEN own_state_ciphertext ELSE ? END,
          own_view_ciphertext = CASE WHEN ? THEN own_view_ciphertext ELSE ? END,
          link = CASE WHEN ? THEN link ELSE ? END,
          notice = COALESCE(?, notice), told_last = COALESCE(?, told_last)
        WHERE activity_id = ? AND user_id = ? AND settled_at IS NULL AND pending_minor = ?`).bind(
        moves[index]?.after ?? 0,
        Number(ownState(index) === undefined),
        ownState(index) ?? null,
        Number(ownView(index) === undefined),
        ownView(index) ?? null,
        Number(ownLink(index) === undefined),
        ownLink(index) ?? null,
        ...toldBy(write, rowId),
        activityId,
        write.userId,
        write.pending,
      ),
    };
  });
  const statements = [
    ...(judgment.pushed
      ? []
      : attemptWriteStatements(env, userId, "activity", rowId)),
    claimGuardStatement(env, activity, "code", userId, judgment.admission),
    env.DB.prepare(`INSERT INTO redemption_submissions
      (id, activity_id, user_id, submission_id, fingerprint, purpose, participation_mode, outcome, matched_password_id, created_at, validated_at, finished_at)
      VALUES (?, ?, ?, ?, ?, 'claim', 'code', 'incorrect', NULL, ?, ${databaseNow}, ${databaseNow})`).bind(
      rowId,
      activityId,
      userId,
      judgment.submissionId,
      judgment.fingerprint,
      judgment.arrivedAt,
    ),
    env.DB.prepare(`INSERT INTO attempt_events
      (id, submission_row_id, activity_id, user_id, ciphertext, digest, matched, matched_password_id, validated_at)
      SELECT ?, id, activity_id, user_id, ?, ?, ?, NULL, validated_at FROM redemption_submissions WHERE id = ?`).bind(
      crypto.randomUUID(),
      inputCiphertext,
      digest,
      Number(selfClaim !== null),
      rowId,
    ),
    env.DB.prepare(`INSERT INTO code_judgments
      (submission_row_id, activity_id, user_id, sequence, attempt, title, username, level, ok, asked_minor, paid_minor, note, message, state_ciphertext, fetches_ciphertext, judged_at, view, ends, ledger_ciphertext, link, display_name, avatar_url, hook)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, 0, NULL, NULL, NULL, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).bind(
      rowId,
      activityId,
      userId,
      judgment.sequence,
      user.attempts,
      judgment.title,
      user.username,
      user.level,
      judgment.message ?? null,
      judgmentState,
      fetchesCiphertext,
      now,
      view ? JSON.stringify(view.value) : null,
      Number(judgment.end),
      ledgerCiphertext,
      judgment.link,
      user.name,
      user.avatar,
      hook?.name ?? null,
    ),
    // Each one moved, before their pending moves (the guard reads it).
    ...writes.map((write, index) =>
      env.DB.prepare(`INSERT INTO code_judgment_moves
        (submission_row_id, position, activity_id, user_id, add_minor, before_minor, after_minor, settles, message, created_at, notify, last)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).bind(
        rowId,
        index,
        activityId,
        write.userId,
        write.add,
        moves[index]?.before ?? 0,
        moves[index]?.after ?? 0,
        Number(write.settle),
        index > 0 ? (write.message ?? null) : null,
        now,
        Number(write.notify === true),
        Number(write.last === true),
      ),
    ),
    // What is taken goes in first, as it is worked out: the pool is checked
    // again at each of these, and what one gives another may be all of it.
    ...others.filter(({ takes }) => takes).map(({ statement }) => statement),
    // The one judged: counted, their pending and own state and view.
    env.DB.prepare(`INSERT INTO code_judge_people
      (activity_id, user_id, judged, claimed, paid_minor, first_at, last_at, pending_minor, own_state_ciphertext, own_view_ciphertext, link, notice, told_last)
      VALUES (?1, ?2, 1, 0, NULL, ?3, ?3, ?4, ?6, ?8, ?10, ?11, COALESCE(?12, 0))
      ON CONFLICT (activity_id, user_id) DO UPDATE SET judged = judged + 1,
        last_at = MAX(last_at, excluded.last_at), pending_minor = ?4,
        own_state_ciphertext = CASE WHEN ?5 THEN own_state_ciphertext ELSE ?6 END,
        own_view_ciphertext = CASE WHEN ?7 THEN own_view_ciphertext ELSE ?8 END,
        link = CASE WHEN ?9 THEN link ELSE ?10 END,
        notice = COALESCE(?11, notice), told_last = COALESCE(?12, told_last)`).bind(
      activityId,
      userId,
      now,
      moves[0]?.after ?? 0,
      Number(self?.state === undefined),
      self?.state ?? null,
      Number(self?.view === undefined),
      self?.view ?? null,
      Number(ownLink(0) === undefined),
      ownLink(0) ?? null,
      ...toldBy(writes[0], rowId),
    ),
    ...others.filter(({ takes }) => !takes).map(({ statement }) => statement),
    env.DB.prepare(`UPDATE activity_code SET failures_in_row = 0,
      state_ciphertext = CASE WHEN ?1 THEN state_ciphertext ELSE ?2 END,
      view_summary = CASE WHEN ?3 THEN view_summary ELSE ?4 END,
      view_data = CASE WHEN ?3 THEN view_data ELSE ?5 END,
      view_at = CASE WHEN ?3 THEN view_at ELSE ?6 END,
${hook?.shown ? " params_shown = ?9," : ""}${judgment.pushed ? ` run_bytes = run_bytes + ${pushedBytes},` : ""}
      notices = COALESCE(?8, notices), updated_at = ${databaseNow}
      WHERE activity_id = ?7`).bind(
      Number(stateText === null),
      stateCiphertext,
      Number(view === null),
      view?.value?.summary ?? null,
      view?.value?.data === undefined ? null : JSON.stringify(view.value.data),
      now,
      activityId,
      hook?.notices ?? null,
      ...(hook?.shown ? [hook.shown] : []),
    ),
    // 动态: the last line plus one, as activity_announcements_insert_guard
    // reads it, instead of counting every line (sweep 2026-11-21).
    ...(judgment.announce !== undefined
      ? [
          env.DB.prepare(`INSERT INTO activity_announcements
            (activity_id, n, user_id, submission_row_id, text, created_at)
            VALUES (?1, (SELECT COALESCE(MAX(n) + 1, 0) FROM activity_announcements WHERE activity_id = ?1), ?2, ?3, ?4, ?5)`).bind(
            activityId,
            userId,
            rowId,
            judgment.announce,
            now,
          ),
        ]
      : []),
    usageStatement(env, {
      now,
      fingerprint: row.fingerprint,
      fresh: row.sandbox,
      protocol: row.protocol,
      networked: judgment.networked,
      userId: activity.authorId,
      activityId,
      claims: 1,
      fetches: judgment.fetches.length,
    }),
    ...(hook?.timers ?? []),
    // Those it tells by 微通知 are told once it is written (notices/wake.ts).
    ...(writes.some((write) => write.notify)
      ? [
          env.DB.prepare(
            "INSERT INTO judge_notices_due (submission_row_id, activity_id, created_at) VALUES (?, ?, ?)",
          ).bind(rowId, activityId, now),
        ]
      : []),
    ...settling.flatMap((settlement) => settlement.statements),
    ...(selfClaim
      ? [
          env.DB.prepare(
            "UPDATE attempt_events SET claim_id = ? WHERE submission_row_id = ? AND matched = 1",
          ).bind(selfClaim, rowId),
        ]
      : []),
    // It ended the 红包: the end, last; everyone else settles as 结算中.
    ...(ended
      ? [
          env.DB.prepare(`UPDATE activities SET ended_at = ${databaseNow}, end_reason = ?, version = version + 1,
            updated_at = ${databaseNow} WHERE id = ? AND ended_at IS NULL`).bind(
            ended === "judge" ? "judge" : "exhausted",
            activityId,
          ),
        ]
      : []),
  ];
  return {
    statements,
    rowId,
    ended,
    /** Whether it has a 微通知 for anyone (judge_notices_due). */
    tells: writes.some((write) => write.notify),
    /** Those it moved besides the one judged, to tell. */
    others: writes.slice(1).map((write) => write.userId),
    /** Each one moved, the one judged first: pending before and after. */
    moves: writes.map((write, index) => ({
      userId: write.userId,
      before: moves[index]?.before ?? 0,
      after: moves[index]?.after ?? 0,
      settles: write.settle,
      state: write.state,
      view: write.view,
      param: write.param,
    })),
    /**
     * Whoever it settled, with what, and the claim when it paid (its
     * 三方积分 payout too, when that is how).
     */
    settled: writes.flatMap((write, index) => {
      if (!write.settle) return [];
      const settlement =
        settling[writes.slice(0, index).filter((w) => w.settle).length];
      return [
        {
          userId: write.userId,
          amount: moves[index]?.after ?? 0,
          claimId: settlement?.claimId ?? null,
          pointsId: settlement?.pointsId ?? null,
          paymentId: settlement?.paymentId ?? null,
        },
      ];
    }),
  };
}
