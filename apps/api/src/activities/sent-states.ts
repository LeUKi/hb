import { type ActivitySummary, formatSignedAmount } from "@hb/contracts";
import type { ApiBindings } from "../env";
import { codeIds, ledgerStates } from "../judge/ledger";
import { currentPaymentSql } from "../payments/current";
import { fundsHolds, isoStop } from "../payments/funds-stop";
import { quotaOpenSql } from "../payments/quota";
import { deliverable, type PointsSystemRow } from "../points/systems";
import type { ActivityRow } from "./storage";

// 我发的 (redesign 07 §3): what a row of one's own 红包记录 says beyond the
// 红包's own columns. Read for the page's rows together, and only when some
// row can have it: this list is read again every 15 seconds.

/** A payment still open this long after its claim is held up, whatever by. */
const PAYMENT_LATE_MS = 10 * 60_000;

/**
 * 三方积分 that cannot pay out now: claims are turned away (points §5), but
 * a draw's sign-ups are not.
 */
async function pointsAway(env: ApiBindings, systemIds: string[]) {
  const ids = [...new Set(systemIds)];
  if (ids.length === 0) return new Set<string>();
  const rows = await env.DB.prepare(
    "SELECT * FROM points_systems WHERE id IN (SELECT value FROM json_each(?))",
  )
    .bind(JSON.stringify(ids))
    .all<PointsSystemRow>();
  const going = new Set(
    rows.results.filter((row) => deliverable(row)).map((row) => row.id),
  );
  return new Set(ids.filter((id) => !going.has(id)));
}

/**
 * How many payments of each 红包 are held up: refused for now, behind their
 * merchant's empty balance or the day's limit, or open for ten minutes.
 * From the author's own merchants to their open payments (an index of just
 * those), then each one's claim for its 红包; nothing without either.
 */
export async function heldPayments(
  env: ApiBindings,
  authorId: string,
  now = Date.now(),
): Promise<Map<string, number>> {
  const rows = await env.DB.prepare(HELD_PAYMENTS_SQL(now))
    .bind(authorId, now - PAYMENT_LATE_MS)
    .all<{ id: string; count: number }>();
  return new Map(rows.results.map((row) => [row.id, row.count]));
}

export const HELD_PAYMENTS_SQL = (now: number) =>
  `SELECT c.activity_id AS id, COUNT(*) AS count
    FROM merchants m CROSS JOIN payment_tasks p CROSS JOIN claims c
    WHERE m.author_id=?1 AND m.kind='author'
      AND p.merchant_id=m.id AND p.status NOT IN ('confirmed','failed')
      AND ${currentPaymentSql("p")} AND c.id=p.claim_id
      AND (p.status='waiting' OR p.created_at<=?2 OR m.funds_wait_since IS NOT NULL
        OR NOT (${quotaOpenSql("p", "m", now)}))
    GROUP BY c.activity_id`;

/** Running and taking claims, as far as its own columns say. */
const running = (item: ActivitySummary) =>
  item.status === "active" && item.draw?.state !== "settling";

/**
 * The rows with what they wait for: 代码判定's 奖池还剩 (multi-prize §4.5)
 * and 结算中 (§2); whether claims are paused, by the merchant's balance
 * (payout-stop §6), the code's failures or the 三方积分; and how many
 * payments are held up.
 */
export async function withSentStates(
  env: ApiBindings,
  authorId: string,
  rows: { row: ActivityRow; item: ActivitySummary }[],
): Promise<ActivitySummary[]> {
  const open = rows.filter(({ item }) => running(item)).map(({ row }) => row);
  const [ledgers, waits, away, held] = await Promise.all([
    ledgerStates(env, codeIds(rows.map(({ item }) => item))),
    fundsHolds(
      env,
      open.flatMap((row) =>
        row.funding === "merchant" && row.merchantId ? [row.merchantId] : [],
      ),
    ),
    pointsAway(
      env,
      open.flatMap((row) =>
        row.pointsSystemId && row.drawState === null
          ? [row.pointsSystemId]
          : [],
      ),
    ),
    // A page of 🐟额 and 三方积分 (or nothing opened) has none to pay.
    rows.some(({ row }) => row.funding === "merchant" && row.openedAt !== null)
      ? heldPayments(env, authorId)
      : new Map<string, number>(),
  ]);
  return rows.map(({ row, item }) => {
    const ledger = ledgers.get(row.id);
    const stopAt =
      running(item) && row.funding === "merchant" && row.merchantId
        ? waits.get(row.merchantId)
        : undefined;
    const paused = !running(item)
      ? undefined
      : ledger?.paused
        ? "judge"
        : row.pointsSystemId &&
            row.drawState === null &&
            away.has(row.pointsSystemId)
          ? "points"
          : undefined;
    const waiting = held.get(row.id);
    return {
      ...item,
      ...(ledger && ledger.left !== null
        ? { poolLeft: formatSignedAmount(ledger.left) }
        : {}),
      ...(ledger?.settling ? { settling: true as const } : {}),
      ...(stopAt !== undefined
        ? { fundsPaused: { stopAt: isoStop(stopAt) } }
        : {}),
      ...(paused ? { claimsPaused: paused } : {}),
      ...(paused === "judge" && ledger?.pausedByWake
        ? { claimsPausedByWake: true as const }
        : {}),
      ...(waiting ? { openPayments: waiting } : {}),
    };
  });
}
