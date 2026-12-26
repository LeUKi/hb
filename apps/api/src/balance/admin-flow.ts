// 网站管理 · 🐟额's 最近 30 天: what came in from Credit and what went out to
// it, day by day in Beijing (docs/balance-design.md §7). Read once with the
// page, off the lists' own time indexes: about two months of rows.
import {
  type AdminBalanceDay,
  type AdminBalanceMoves,
  CREDIT_VERIFY,
} from "@hb/contracts";
import type { ApiBindings } from "../env";
import { BEIJING_OFFSET_MS, startOfBeijingDay } from "../runtime/day";

const DAY_MS = 86_400_000;
export const FLOW_DAYS = 30;
/**
 * The indexes are by when a row was made; a day is by when it was credited
 * or sent. One made longer than this before it was is not in the picture (a
 * 转入 confirmed by hand after a month).
 */
const MADE_BEFORE_MS = 30 * DAY_MS;

type Kind = Exclude<keyof AdminBalanceDay, "day">;

export async function balanceFlow(
  env: ApiBindings,
  now = Date.now(),
): Promise<{ days: AdminBalanceDay[] }> {
  const since = startOfBeijingDay(now) - (FLOW_DAYS - 1) * DAY_MS;
  const made = since - MADE_BEFORE_MS;
  const day = (at: string) =>
    `CAST((${at}+${BEIJING_OFFSET_MS})/${DAY_MS} AS INTEGER)`;
  const moves = (kind: string, at: string, minor: string) =>
    `SELECT ${kind} AS kind,${day(at)} AS day,COUNT(*) AS count,SUM(${minor}) AS minor`;
  const results = await env.DB.batch<{
    kind: Kind;
    day: number;
    count: number;
    minor: number;
  }>([
    env.DB.prepare(
      `${moves("'topups'", "credited_at", "credit_minor")} FROM balance_topups
      WHERE status='credited' AND created_at>=? AND credited_at>=? GROUP BY 2`,
    ).bind(made, since),
    // 奖励转入 the author's merchant paid to the platform account; the 站长's
    // own 红包 (direct) brings no LDC in (docs/claim-convert-design.md §8).
    env.DB.prepare(
      `${moves("'conversions'", "credited_at", "credit_minor")} FROM claim_conversions
      WHERE status='done' AND via='payment' AND updated_at>=? AND credited_at>=? GROUP BY 2`,
    ).bind(since, since),
    env.DB.prepare(
      `${moves("'withdrawals'", "sent_at", "debit_minor")} FROM balance_withdrawals
      WHERE status='sent' AND created_at>=? AND sent_at>=?
        AND substr(request_id,1,${CREDIT_VERIFY.requestPrefix.length})!=? GROUP BY 2`,
    ).bind(made, since, CREDIT_VERIFY.requestPrefix),
    // A 转账 to a Credit account is a 转出, counted above. A 退回 is one more
    // 转账: 🐟 that moved, as every other here.
    env.DB.prepare(
      `${moves("'transfers'", "created_at", "amount_minor")} FROM balance_transfers
      WHERE created_at>=? AND destination='balance' GROUP BY 2`,
    ).bind(since),
    env.DB.prepare(
      `${moves("CASE direction WHEN 'add' THEN 'added' ELSE 'deducted' END", "created_at", "amount_minor")}
      FROM balance_adjustments WHERE created_at>=? GROUP BY 1,2`,
    ).bind(since),
  ]);
  const found = new Map(
    results.flatMap(({ results: rows }) =>
      rows.map((row) => [
        `${row.kind}:${row.day}`,
        { count: Number(row.count), minor: Number(row.minor) },
      ]),
    ),
  );
  const none: AdminBalanceMoves = { count: 0, minor: 0 };
  return {
    days: Array.from({ length: FLOW_DAYS }, (_, index) => {
      const at = since + index * DAY_MS;
      const of = (kind: Kind) =>
        found.get(`${kind}:${(at + BEIJING_OFFSET_MS) / DAY_MS}`) ?? none;
      return {
        day: at,
        topups: of("topups"),
        conversions: of("conversions"),
        withdrawals: of("withdrawals"),
        transfers: of("transfers"),
        added: of("added"),
        deducted: of("deducted"),
      };
    }),
  };
}
