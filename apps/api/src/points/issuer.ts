// Calls to an issuer, each written down (points_calls, §7) and counted for
// its 熔断 (§5): this many answers missed in a row rest the system a while;
// any answer resets the count.

import { waitUntil } from "cloudflare:workers";
import { POINTS_LIMITS, pointsRemark } from "@hb/contracts";
import type { ApiBindings } from "../env";
import { noticePointsBreaker } from "../notices/events";
import {
  type BalanceAnswer,
  callIssuer,
  type PointsCall,
  type PointsCallKind,
  type PointsCallOptions,
  type QueryAnswer,
  readBalance,
  readQuery,
  readTransfer,
  type TransferAnswer,
} from "./protocol";

export type IssuerTarget = { id: string; baseUrl: string };

/**
 * How long a call counts after its answer: a second, as it may have reached
 * the issuer that late, and a tenth for clocks apart (each run has its own).
 */
export const COUNTED_MS = 1100;

/** The `result` of a call written down before it is made (takePlace). */
export const ASKING = "asking";

/**
 * What counts now toward a system's calls a second (§12), in SQL: answered
 * within COUNTED_MS, or not answered yet however long since: a payout let
 * through and not done (`sending`, until its lease ends), and every other
 * call written down, one still waiting for its place too. A payout is let
 * through where this is under the rate, in one write with taking its place;
 * a call that waits, where all this but those written after it is (`mine`,
 * its rowid). So of the calls that reach the issuer within one second, the
 * payout let through last or the call written last, whichever got its place
 * later, counted all the others.
 */
export const callsNow = (system: string, now: string, mine?: string) =>
  `((SELECT COUNT(*) FROM points_calls c
      WHERE c.system_id=${system} AND c.at>${now}-${COUNTED_MS}
        ${mine ? `AND (c.result<>'${ASKING}' OR c.rowid<${mine})` : ""})
    +(SELECT COUNT(*) FROM points_payments s
      WHERE s.system_id=${system} AND s.status='sending' AND s.lease_until>${now}))`;

/**
 * A call not answered counts this long, a payout's or any other, so one not
 * sent by SEND_BY_MS is not made: its place has to outlast it.
 */
export const PLACE_MS = 60_000;
export const SEND_BY_MS = PLACE_MS - POINTS_LIMITS.timeoutMs - 2000;

/**
 * A call no place came for in this long is not made. Payouts leave it the
 * next one, so that takes a slow issuer, many such calls before it in the
 * line or, at a low rate, a run that died and still counts.
 */
const PLACE_WAIT_MS = POINTS_LIMITS.timeoutMs + 2000;
const PLACE_ASK_MS = 300;

/**
 * Its place for a call that is not a payout's (额度, 自检, a key pasted):
 * written down first, so payouts that would take the next one count it, and
 * let through once those before it leave room. False: none came.
 */
async function takePlace(
  env: ApiBindings,
  target: IssuerTarget,
  kind: PointsCallKind,
  id: string,
) {
  const from = Date.now();
  const come = (now: number) =>
    env.DB.prepare(
      `SELECT 1 FROM points_calls mine JOIN points_systems ps ON ps.id=mine.system_id
       WHERE mine.id=?1 AND ${callsNow("ps.id", "?2", "mine.rowid")}<ps.rate`,
    ).bind(id, now);
  let written = false;
  for (;;) {
    try {
      // Written again only while no answer said it was: one that was after
      // all keeps its rowid, its place in the line.
      const answers = await env.DB.batch([
        ...(written
          ? []
          : [
              env.DB.prepare(
                `INSERT INTO points_calls (id,system_id,kind,result,ms,at)
                 VALUES (?1,?2,?3,'${ASKING}',0,?4) ON CONFLICT(id) DO NOTHING`,
              ).bind(id, target.id, kind, from + PLACE_MS),
            ]),
        come(Date.now()),
      ]);
      written = true;
      if (answers.at(-1)?.results.length) return true;
      if (Date.now() - from >= PLACE_WAIT_MS) return false;
    } catch (error) {
      // Asked again, as one of many reads lost is no reason to give up; a
      // self-test cut short after its transfer would have to start over.
      if (Date.now() - from >= PLACE_WAIT_MS) throw error;
    }
    await new Promise((resolve) =>
      setTimeout(resolve, PLACE_ASK_MS * (0.5 + Math.random())),
    );
  }
}

function resultOf(call: PointsCall) {
  if (!call.answered) return `missed:${call.miss}`;
  // The issuer's own word, which must not pass for a call not made yet.
  const result = call.result.slice(0, 40);
  return result === ASKING ? `${ASKING}?` : result;
}

async function record(
  env: ApiBindings,
  target: IssuerTarget,
  kind: PointsCallKind,
  call: PointsCall,
  id: string,
  payout: IssuerCallOptions["payout"],
) {
  const now = Date.now();
  // Over its own place; a payout's, new.
  const row = env.DB.prepare(
    `INSERT INTO points_calls (id,system_id,kind,result,http_status,ms,payment_id,at)
     VALUES (?,?,?,?,?,?,?,?)
     ON CONFLICT(id) DO UPDATE SET result=excluded.result,
      http_status=excluded.http_status,ms=excluded.ms,at=excluded.at`,
  ).bind(
    id,
    target.id,
    kind,
    resultOf(call),
    call.httpStatus ?? null,
    Math.max(0, Math.round(call.ms)),
    payout?.id ?? null,
    now,
  );
  const statements: D1PreparedStatement[] = [];
  if (payout) payout.rows.push(row);
  else statements.push(row);
  const counts = !!payout;
  // Only payouts' calls move the breaker; a self-test or a sender's check
  // that misses says so to the person who asked.
  // An answer ends an outage; the first trip of one is told to its owner
  // once (私信通知, docs/notification-design.md §3.3).
  if (counts && call.answered)
    // 操作记录 (§17): an outage ends with this answer.
    statements.push(
      env.DB.prepare(
        `INSERT INTO points_events (id,system_id,at,actor,actor_id,action,note)
         SELECT ?1,id,?2,'system',NULL,'breaker_end',NULL FROM points_systems
         WHERE id=?3 AND breaker_noticed_at IS NOT NULL AND status<>'retired'`,
      ).bind(crypto.randomUUID(), now, target.id),
    );
  const breakerAt = statements.length;
  if (counts)
    statements.push(
      call.answered
        ? env.DB.prepare(
            `UPDATE points_systems SET missed_in_row=0,breaker_noticed_at=NULL
             WHERE id=? AND (missed_in_row<>0 OR breaker_noticed_at IS NOT NULL)`,
          ).bind(target.id)
        : env.DB.prepare(
            `UPDATE points_systems SET
              missed_in_row=CASE WHEN missed_in_row+1>=?2 THEN 0 ELSE missed_in_row+1 END,
              breaker_until=CASE WHEN missed_in_row+1>=?2 THEN ?3 ELSE breaker_until END,
              breaker_noticed_at=CASE WHEN missed_in_row+1>=?2 AND breaker_noticed_at IS NULL THEN ?4 ELSE breaker_noticed_at END
             WHERE id=?1 AND status='online' RETURNING breaker_noticed_at`,
          ).bind(
            target.id,
            POINTS_LIMITS.breakerMisses,
            now + POINTS_LIMITS.breakerPauseMs,
            now,
          ),
    );
  if (counts && !call.answered)
    // 操作记录 (§17): the first trip of an outage, as its owner is told.
    statements.push(
      env.DB.prepare(
        `INSERT INTO points_events (id,system_id,at,actor,actor_id,action,note)
         SELECT ?1,id,?2,'system',NULL,'breaker',?3 FROM points_systems
         WHERE id=?4 AND breaker_noticed_at=?2`,
      ).bind(
        crypto.randomUUID(),
        now,
        `连续 ${POINTS_LIMITS.breakerMisses} 次没有回复，发放暂停 ${POINTS_LIMITS.breakerPauseMs / 60_000} 分钟`,
        target.id,
      ),
    );
  try {
    const results = await env.DB.batch(statements);
    const breaker =
      counts && !call.answered
        ? (results[breakerAt]?.results?.[0] as
            | { breaker_noticed_at: number | null }
            | undefined)
        : undefined;
    if (breaker?.breaker_noticed_at === now)
      await noticePointsBreaker(env, target.id, now);
  } catch (error) {
    // The numbers are for the 站长; a payout's own record is what counts.
    console.error(
      JSON.stringify({
        event: "points_call_record_failed",
        systemId: target.id,
        error: String(error),
      }),
    );
  }
}

export type IssuerCallOptions = PointsCallOptions & {
  /**
   * A payout's call: its lease is its place already (payments.ts), kept
   * until `rows`, the call's own, is written along with what became of the
   * payout. In a write of its own, one lost left the call counted nowhere.
   * Only these move the breaker.
   */
  payout?: { id: string; rows: D1PreparedStatement[] };
  /** Run once the call has its place, just before it is made. */
  placed?: () => Promise<void>;
};

/** One call in its place among the system's calls a second, written down. */
async function called(
  env: ApiBindings,
  target: IssuerTarget,
  kind: PointsCallKind,
  key: string,
  body: Record<string, unknown>,
  { payout, placed, ...options }: IssuerCallOptions,
): Promise<PointsCall> {
  const id = crypto.randomUUID();
  const make = async () => {
    const call = await callIssuer(target.baseUrl, kind, key, body, options);
    await record(env, target, kind, call, id, payout);
    return call;
  };
  if (payout) return make();
  const from = Date.now();
  const inItsPlace = async (): Promise<PointsCall> => {
    let made = false;
    try {
      if (await takePlace(env, target, kind, id)) {
        await placed?.();
        made = Date.now() - from < SEND_BY_MS;
      }
      if (made) return await make();
      console.warn(
        JSON.stringify({
          event: "points_call_no_place",
          systemId: target.id,
          kind,
          ms: Date.now() - from,
        }),
      );
      return { answered: false, miss: "no_place", ms: Date.now() - from };
    } finally {
      if (!made)
        await env.DB.prepare("DELETE FROM points_calls WHERE id=?")
          .bind(id)
          .run()
          .catch(() => {
            // It counts for its minute.
          });
    }
  };
  // Its page closed midway, it still goes on to give its place back.
  const done = inItsPlace();
  waitUntil(done.catch(() => undefined));
  return done;
}

export async function issuerBalance(
  env: ApiBindings,
  target: IssuerTarget,
  key: string,
  options: IssuerCallOptions = {},
): Promise<BalanceAnswer & { call: PointsCall }> {
  const call = await called(env, target, "balance", key, {}, options);
  return { ...readBalance(call), call };
}

export async function issuerTransfer(
  env: ApiBindings,
  target: IssuerTarget,
  key: string,
  order: {
    outTradeNo: string;
    toId: string;
    toUsername: string;
    amount: number;
    title: string;
  },
  options: IssuerCallOptions = {},
): Promise<
  TransferAnswer & { call: PointsCall; sent: Record<string, unknown> }
> {
  const sent = {
    out_trade_no: order.outTradeNo,
    to: { id: Number(order.toId), username: order.toUsername },
    amount: String(order.amount),
    remark: pointsRemark(order.title),
  };
  const call = await called(env, target, "transfer", key, sent, options);
  return { ...readTransfer(call), call, sent };
}

export async function issuerQuery(
  env: ApiBindings,
  target: IssuerTarget,
  key: string,
  outTradeNo: string,
  options: IssuerCallOptions = {},
): Promise<QueryAnswer & { call: PointsCall }> {
  const call = await called(
    env,
    target,
    "query",
    key,
    { out_trade_no: outTradeNo },
    options,
  );
  return { ...readQuery(call), call };
}

/** "hbp_" and the claim's id without dashes: fixed for the claim (§3). */
export function pointsTradeNo(claimId: string) {
  return `hbp_${claimId.replaceAll("-", "")}`;
}
