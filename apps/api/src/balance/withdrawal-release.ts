// 结束这笔转出 (docs/balance-design.md §5.3): a 转出 whose result can never
// be found. A send of it had no clear answer, Credit has refused it since,
// and no lookup finds an order: the queue does not send it again and looks
// it up for ever, beside the line (payments/aside.ts) or in its way. Once
// the 站长 has looked in Credit's own back office, it ends here and its 🐟
// go back. No other 转出 ends with a send unanswered, so each condition is
// asked twice: here, to say why not, and by the database in the batch that
// does it (0104, balance_withdrawal_releases_insert_valid). Any doubt moves
// nothing.
import { WITHDRAWAL_RELEASE_WAIT_MS } from "@hb/contracts";
import type { ApiBindings } from "../env";
import { UNKNOWN_REFUSAL_RETRY_MS } from "../payments/recovery";
import { wakePayment } from "../payments/scheduler";
import { BEIJING_OFFSET_MS, nextBeijingMidnight } from "../runtime/day";
import { balanceError } from "./errors";
import { withdrawalSettlementStatements } from "./withdrawal-settlement";

/** SQL: a send Credit answered 400 in words this site does not know. */
const unknownWords = (a: "a" | "s") =>
  `${a}.outcome='unknown' AND ${a}.reason='http' AND ${a}.http_status=400`;

/** SQL: any sign of an order for payment `p`. */
const ORDERED = `(p.external_order_id IS NOT NULL OR p.order_observed_at IS NOT NULL OR p.order_evidence IS NOT NULL
  OR p.send_acknowledged_at IS NOT NULL OR p.confirmed_at IS NOT NULL)`;

/**
 * SQL: whether a 转出's payment `p` is at a standstill, its result unknown
 * and the site never to send it again by itself (payments/recovery.ts).
 * 'end': refused for good, or in unknown words as often as it is tried, so
 * the 站长 may end it. 'look': an answer that says nothing of an order, so
 * only Credit's back office can tell. NULL: it goes on by itself.
 */
export const STANDSTILL = `(SELECT CASE
    WHEN p.send_block_reason IN ('recipient','self_payment','configuration','validation') THEN
      CASE WHEN s.outcome='rejected' AND s.reason=p.send_block_reason
        AND s.no_order_evidence='protocol_rejection_v1' THEN 'end' ELSE 'look' END
    WHEN p.send_block_reason='http' AND ${unknownWords("s")} THEN
      CASE WHEN (SELECT COUNT(*) FROM payment_attempts a WHERE a.task_id=p.id AND a.operation='send'
        AND ${unknownWords("a")})>${UNKNOWN_REFUSAL_RETRY_MS.length} THEN 'end' END
    ELSE 'look' END
  FROM payment_attempts s WHERE s.id=(SELECT a.id FROM payment_attempts a
      WHERE a.task_id=p.id AND a.operation='send' ORDER BY a.started_at DESC,a.id DESC LIMIT 1)
    AND p.source='withdrawal' AND p.mode='real' AND p.recovery_policy='withdrawal_same_order_v1'
    AND p.status='reconciling' AND p.unknown_outcome=1 AND NOT ${ORDERED} AND p.next_send_at IS NULL
    AND p.send_block_reason NOT IN ('funds','quota','throttled','credentials'))`;

/** SQL: when payment `p` was last sent, by its answer. */
export const LAST_SENT = `(SELECT MAX(a.finished_at) FROM payment_attempts a WHERE a.task_id=p.id AND a.operation='send')`;

type State = {
  taskId: string;
  merchantId: string;
  released: number;
  standstill: "end" | "look" | null;
  ordered: number;
  lastSentAt: number | null;
  retryAfterAt: number | null;
  /** The platform app is asking Credit something, about this one or another. */
  leased: number;
  /** Its newest attempt, a lookup or a send. */
  attemptId: string | null;
  running: number;
  notFound: number;
  /** Credit answered that it does not know the platform app's key. */
  keyRefused: number;
};

function readState(env: ApiBindings, withdrawalId: string) {
  return env.DB.prepare(
    `SELECT p.id AS taskId,p.merchant_id AS merchantId,
      EXISTS(SELECT 1 FROM balance_withdrawal_releases r WHERE r.withdrawal_id=w.id) AS released,
      ${STANDSTILL} AS standstill,${ORDERED} AS ordered,${LAST_SENT} AS lastSentAt,
      p.query_retry_after_at AS retryAfterAt,m.lease_token IS NOT NULL AND m.lease_until>? AS leased,
      q.id AS attemptId,q.id IS NOT NULL AND q.finished_at IS NULL AS running,
      q.operation='query' AND q.outcome='unknown' AND q.reason='checking_not_found' AND q.http_status=404 AS notFound,
      q.operation='query' AND q.reason='credentials' AND q.http_status=400 AS keyRefused
    FROM balance_withdrawals w JOIN payment_tasks p ON p.withdrawal_id=w.id
    JOIN merchants m ON m.id=p.merchant_id
    LEFT JOIN payment_attempts q ON q.id=(SELECT a.id FROM payment_attempts a
      WHERE a.task_id=p.id ORDER BY a.started_at DESC,a.id DESC LIMIT 1)
    WHERE w.id=?`,
  )
    .bind(Date.now(), withdrawalId)
    .first<State>();
}

const refuse = (code: string, message: string) =>
  balanceError(409, `WITHDRAWAL_${code}`, message);

const refuseThis = () => refuse("NOT_ENDABLE", "这笔转出现在不能结束。");
const refuseBusy = () => refuse("BUSY", "正在查这笔订单，等一下再试一次。");
const refuseTurn = () =>
  refuse("BUSY", "正在发别的转出，还没轮到查这一笔。等一下再试一次。");

/** A time in Beijing as the page's clockLabel says it: "18:47", "明天 00:10". */
function clockWords(at: number) {
  const local = new Date(at + BEIJING_OFFSET_MS);
  const clock = local.toISOString().slice(11, 16);
  const midnight = nextBeijingMidnight();
  if (at < midnight) return clock;
  return at < nextBeijingMidnight(midnight)
    ? `明天 ${clock}`
    : `${local.getUTCMonth() + 1}月${local.getUTCDate()}日 ${clock}`;
}

/**
 * A lookup under way may be another press's, and another payment may have
 * the platform app's turn: how long either is waited for. The step begun
 * last may take as long as one request to Credit on top.
 */
const LOOK_AGAIN_MS = 500;
const LOOKS = 24;

async function restingState(env: ApiBindings, withdrawalId: string) {
  let state = await readState(env, withdrawalId);
  for (let look = 0; state?.running && look < LOOKS; look++) {
    await pause();
    state = await readState(env, withdrawalId);
  }
  return state;
}

const pause = () =>
  new Promise((resolve) => setTimeout(resolve, LOOK_AGAIN_MS));

/**
 * Asks Credit once more, by the queue's own way: it holds the lease. A wake
 * takes one step of the queue, which may be another payment's: the next is
 * this one's, as it is due before the rest of the line. True when it was not
 * asked about, others having had the turn.
 */
async function lookUp(env: ApiBindings, withdrawalId: string, state: State) {
  let others = false;
  const now = Date.now();
  // Due a minute ago: the merchant's object may run on another clock.
  const due = await env.DB.prepare(
    `UPDATE payment_tasks SET next_query_at=?1,next_run_at=?1
    WHERE id=?2 AND source='withdrawal' AND status='reconciling' AND COALESCE(query_retry_after_at,0)<=?3`,
  )
    .bind(now - 60_000, state.taskId, now)
    .run();
  // Credit asked for a wait, or it is in the queue no more: said below.
  if (!due.meta.changes) return false;
  try {
    // Woken in a row with nothing done and nobody's turn: the one it was
    // turned away for may have ended just then, so twice.
    let idle = 0;
    for (
      let look = 0;
      look < LOOKS && Date.now() < now + LOOKS * LOOK_AGAIN_MS;
      look++
    ) {
      const stepped = await wakePayment(env, state.taskId);
      const after = await readState(env, withdrawalId);
      const own =
        after?.attemptId !== state.attemptId ||
        (state.running === 1 && after?.running === 0);
      if (own || !after || after.released) return false;
      if (stepped || after.leased) others = true;
      idle = stepped || after.leased || after.running ? 0 : idle + 1;
      // Credit cannot be asked from here.
      if (idle > 1) break;
      if (after.leased || after.running) await pause();
    }
  } catch {
    // Nothing new was found out: said as that below.
    console.error(
      JSON.stringify({
        event: "balance_withdrawal_release_lookup_failed",
        taskId: state.taskId,
      }),
    );
  }
  return others;
}

/** Refuses, saying why, unless a lookup since `before` found no order. */
function requireNotFound(before: State, state: State | null, others = false) {
  if (!state) return refuseThis();
  if (state.ordered)
    return refuse("ORDER_FOUND", "刚查到了这笔订单，不能结束。");
  if (state.running) return refuseBusy();
  if (state.standstill !== "end") return refuseThis();
  // Answered since the press, whichever press or timer asked.
  const fresh = state.attemptId !== before.attemptId || before.running === 1;
  if (fresh && state.notFound) return state;
  // Another try gets the same until the key is changed.
  if (fresh && state.keyRefused)
    return refuse(
      "KEY_REFUSED",
      "Credit 站不认平台应用的密钥了，这次没查成，🐟还锁着。先去网站设置换一个密钥。",
    );
  // To the next whole minute: by the time it says, the wait must be over.
  const until = state.retryAfterAt ?? 0;
  if (until > Date.now()) {
    const clock = clockWords(Math.ceil(until / 60_000) * 60_000);
    return refuse("WAIT", `Credit 站要求等一等，${clock} 以后再试。`);
  }
  if (!fresh && (state.leased || others)) return refuseTurn();
  return refuse(
    "LOOKUP_FAILED",
    "没有连上 Credit 站，这次没查成，🐟还锁着。可以再试一次。",
  );
}

/**
 * Ends one, in this order: its state, one fresh lookup, one batch. Ended
 * already, by an earlier press or one beside this, it is left as it is.
 */
export async function releaseWithdrawal(
  env: ApiBindings,
  actorUserId: string,
  withdrawalId: string,
  reason: string,
) {
  const before = await readState(env, withdrawalId);
  if (!before)
    return balanceError(404, "WITHDRAWAL_NOT_FOUND", "没有找到这笔转出");
  if (before.released) return;
  if (before.standstill !== "end" || before.lastSentAt === null)
    return refuseThis();
  const readyAt = before.lastSentAt + WITHDRAWAL_RELEASE_WAIT_MS;
  if (Date.now() < readyAt)
    return refuse(
      "TOO_SOON",
      `离上次发送还不到一小时，${clockWords(readyAt)} 以后再来。`,
    );

  const others = await lookUp(env, withdrawalId, before);
  const found = await restingState(env, withdrawalId);
  if (found?.released) return;
  const { taskId, merchantId, attemptId } = requireNotFound(
    before,
    found,
    others,
  );

  const now = Date.now();
  try {
    await env.DB.batch([
      // Its trigger asks all of it again, and the batch falls with it.
      env.DB.prepare(
        `INSERT INTO balance_withdrawal_releases (withdrawal_id,task_id,lookup_attempt_id,refusal,actor_user_id,reason,created_at)
        SELECT p.withdrawal_id,p.id,?,p.send_block_reason,?,?,? FROM payment_tasks p WHERE p.id=? AND p.withdrawal_id=?`,
      ).bind(attemptId, actorUserId, reason, now, taskId, withdrawalId),
      env.DB.prepare(
        `UPDATE payment_tasks SET status='failed',unknown_outcome=0,reason=send_block_reason,next_action='none',
          next_send_at=NULL,next_query_at=NULL,set_aside_at=NULL,recovery_version=recovery_version+1,updated_at=?
        WHERE id=? AND status='reconciling'
          AND EXISTS(SELECT 1 FROM balance_withdrawal_releases r WHERE r.task_id=payment_tasks.id)`,
      ).bind(now, taskId),
      // The line behind it goes on, with the timer's next run. A lease held
      // now is another payment's: this one has nothing under way (the
      // trigger), and that one, looked up beside the line, moves nothing.
      env.DB.prepare(
        `UPDATE merchants SET active_task_id=NULL,paused_reason=NULL,updated_at=?
        WHERE id=? AND active_task_id=?
          AND EXISTS(SELECT 1 FROM payment_tasks p WHERE p.id=merchants.active_task_id AND p.status='failed')`,
      ).bind(now, merchantId, taskId),
      ...withdrawalSettlementStatements(env, taskId, now),
    ]);
  } catch (error) {
    const after = await restingState(env, withdrawalId);
    // Ended by the other press, or by this one with its answer lost.
    if (after?.released) return;
    requireNotFound(before, after);
    // Nothing stands in its way now: another press's lookup came in between.
    if (String(error).includes("withdrawal cannot be released")) refuseBusy();
    throw error;
  }
  console.info(
    JSON.stringify({ event: "balance_withdrawal_released", withdrawalId }),
  );
}
