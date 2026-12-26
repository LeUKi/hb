import {
  type ActivityPayoutSummary,
  formatAmount,
  type LdcActivityInput,
  ldcTotalMinor,
  type PayoutTotal,
} from "@hb/contracts";
import type { ApiBindings } from "../env";
import { listedSql, STATE } from "../payments/account-queries";
import { fundsStopAt } from "../payments/funds-stop";
import { movingPaymentSql } from "./live";
import { type ActivityRow, ownedActivity } from "./storage";

// 发放情况 on the sender's own 红包 page (docs/redesign/05-hongbao.md §3):
// how much is out, what is not, what failed. It reads this 红包's payouts
// only, through an index: about three rows a claim (its claim, its payment,
// the 红包) for 商户直发, two for 三方积分 and 🐟额. The page asks as it
// opens and once the live channel said something moved, never on a timer.

type Sum = { count: number; minor: number | null };

const totalOf = (sum: Sum | undefined): PayoutTotal => ({
  count: Number(sum?.count ?? 0),
  amount: formatAmount(Number(sum?.minor ?? 0)),
});

const none: PayoutTotal = { count: 0, amount: "0.00" };

export async function payoutSummary(
  env: ApiBindings,
  activityId: string,
  authorId: string,
): Promise<ActivityPayoutSummary> {
  const activity = await ownedActivity(env, activityId, authorId);
  const parts =
    activity.funding === "balance"
      ? await fromBalance(env, activity)
      : activity.funding === "points"
        ? await fromPoints(env, activity)
        : await fromMerchant(env, activity);
  return {
    ...parts,
    claimed: activity.claimedCount,
    registered: activity.drawState ? activity.registeredCount : null,
  };
}

type Parts = Omit<ActivityPayoutSummary, "claimed" | "registered">;

/** 商户直发: the same payments and states as 付款记录 (account-queries.ts). */
async function fromMerchant(
  env: ApiBindings,
  activity: ActivityRow,
): Promise<Parts> {
  const now = Date.now();
  const sums = {
    confirmed: `${STATE}='confirmed'`,
    open: `${STATE} NOT IN ('confirmed','failed')`,
    failed: `${STATE}='failed'`,
    moving: `p.superseded_at IS NULL AND ${movingPaymentSql("p", "a")}`,
    // As the 名单 says 余额不足 (claim-queries.ts): what is not sent yet,
    // but for one that waits on Credit's daily limit.
    held: `p.superseded_at IS NULL AND p.status IN ('pending','waiting')
      AND NOT (p.status='waiting' AND p.reason='quota' AND p.next_run_at>${now})`,
    stopped: `${STATE}='failed' AND p.reason='funds'`,
  };
  const [row, stopAt] = await Promise.all([
    env.DB.prepare(
      `SELECT ${Object.entries(sums)
        .map(
          ([
            name,
            when,
          ]) => `COALESCE(SUM(CASE WHEN ${when} THEN 1 ELSE 0 END),0) AS ${name},
        COALESCE(SUM(CASE WHEN ${when} THEN p.amount_minor ELSE 0 END),0) AS ${name}Minor`,
        )
        .join(",\n        ")}
      FROM payment_tasks p JOIN claims c ON c.id=p.claim_id JOIN activities a ON a.id=c.activity_id
      WHERE ${listedSql(activity.id)}`,
    )
      .bind(activity.authorId, activity.id)
      .first<Record<string, number>>(),
    activity.merchantId ? fundsStopAt(env, activity.merchantId) : null,
  ]);
  const of = (name: keyof typeof sums) =>
    totalOf({ count: row?.[name] ?? 0, minor: row?.[`${name}Minor`] ?? 0 });
  const held = of("held");
  const stopped = of("stopped");
  return {
    confirmed: of("confirmed"),
    open: of("open"),
    failed: of("failed"),
    moving: of("moving").count,
    ...(stopAt !== null && held.count > 0
      ? { held: { ...held, stopAt: new Date(stopAt).toISOString() } }
      : {}),
    ...(stopped.count > 0 ? { stopped } : {}),
  };
}

/** 三方积分: its own payouts (docs/third-party-points-design.md §5). */
async function fromPoints(
  env: ApiBindings,
  activity: ActivityRow,
): Promise<Parts> {
  const rows = await env.DB.prepare(
    `SELECT status, COUNT(*) AS count, SUM(amount_minor) AS minor
      FROM points_payments WHERE activity_id=? GROUP BY status`,
  )
    .bind(activity.id)
    .all<Sum & { status: string }>();
  const among = (statuses: string[]) =>
    totalOf(
      rows.results
        .filter((row) => statuses.includes(row.status))
        .reduce<Sum>(
          (sum, row) => ({
            count: sum.count + row.count,
            minor: (sum.minor ?? 0) + (row.minor ?? 0),
          }),
          { count: 0, minor: 0 },
        ),
    );
  return {
    confirmed: among(["confirmed"]),
    open: among(["pending", "sending", "held", "unknown"]),
    failed: among(["failed"]),
    // As liveWaiting: held and unknown ones wait on a person.
    moving: among(["pending", "sending"]).count,
  };
}

/**
 * 🐟额: a share is there as it is taken. What nobody took waits in the
 * 红包's lock, which gives it back at the end (balance/hongbao.ts
 * refundStatement); the sender's own share went back to them as they took it.
 */
async function fromBalance(
  env: ApiBindings,
  activity: ActivityRow,
): Promise<Parts> {
  const [given, lock] = await Promise.all([
    env.DB.prepare(
      `SELECT COUNT(*) AS count, SUM(r.amount_minor) AS minor
        FROM claims c JOIN reward_inventory r ON r.activity_id=c.activity_id AND r.id=c.inventory_id
        WHERE c.activity_id=?1 AND c.user_id<>?2`,
    )
      .bind(activity.id, activity.authorId)
      .first<Sum>(),
    env.DB.prepare(
      "SELECT remaining_minor AS minor FROM balance_locks WHERE activity_id=? AND status='active'",
    )
      .bind(activity.id)
      .first<number>("minor"),
  ]);
  const confirmed = totalOf(given ?? undefined);
  const total =
    ldcTotalMinor(JSON.parse(activity.config) as LdcActivityInput) +
    activity.raisedMinor;
  const returned = activity.endedAt !== null && lock === null;
  return {
    confirmed,
    open: none,
    failed: none,
    moving: 0,
    left: {
      amount: formatAmount(
        lock ?? Math.max(0, total - Number(given?.minor ?? 0)),
      ),
      returned,
    },
  };
}
