// 三方积分 payouts (docs/third-party-points-design.md §5): written in the
// claim's own batch, sent from the queue (never inside the 红包's object),
// with no queued waits. A business answer ends the payout at once; 额度不够
// and 密钥无效 end the 红包 too and stop the rest of its payouts without a
// call. Only a send that got no answer is tried again, at most three times
// (1, 5, 30 minutes), each time asking first whether the order is there: one
// run asks, and when it is not there the next one, a second on, sends.
// Many at once (a 红包 settled as it ended, a draw) are woken together, at
// the issuer's calls a second (wakePointsPayments).
import {
  PAYMENT_RESEND_WINDOW_MS,
  type PaymentView,
  POINTS_LIMITS,
} from "@hb/contracts";
import { ActivityError } from "../activities/errors";
import type { ApiBindings } from "../env";
import { noticePointsEnded } from "../notices/events";
import { returnStatement } from "../quota/shares";
import { activityObject } from "../runtime/objects";
import {
  COUNTED_MS,
  callsNow,
  issuerQuery,
  issuerTransfer,
  PLACE_MS,
  pointsTradeNo,
  SEND_BY_MS,
} from "./issuer";
import { keySecret, type PointsKeyRow } from "./keys";
import { deliverable, endpointKept, type PointsSystemRow } from "./systems";

export type PointsPaymentRow = {
  id: string;
  claim_id: string;
  activity_id: string;
  system_id: string;
  author_id: string;
  recipient_user_id: string;
  recipient_external_id: string;
  recipient_username: string;
  amount_minor: number;
  out_trade_no: string;
  status: "pending" | "sending" | "confirmed" | "held" | "unknown" | "failed";
  reason: string | null;
  trade_no: string | null;
  misses: number;
  attempts: number;
  resend_count: number;
  resend_until: number | null;
  next_run_at: number | null;
  query_first: number;
  lease_token: string | null;
  lease_until: number | null;
  created_at: number;
  updated_at: number;
  done_at: number | null;
};

/** A payout's id: "pp_" so a claim's answer can tell it from LDC's. */
export function pointsPaymentId() {
  return `pp_${crypto.randomUUID()}`;
}

export function isPointsPaymentId(id: string) {
  return id.startsWith("pp_");
}

/**
 * The payout of a claim of a 三方积分红包, in the claim's batch (自领 has
 * none; points_payments_insert_consistency holds the rest).
 */
export function pointsPaymentStatement(
  env: ApiBindings,
  input: {
    id: string;
    claimId: string;
    activityId: string;
    systemId: string;
    authorId: string;
    userId: string;
    recipient: { externalId: string; username: string };
    inventoryId: string;
  },
) {
  const now = Date.now();
  return env.DB.prepare(
    `INSERT INTO points_payments (id,claim_id,activity_id,system_id,author_id,recipient_user_id,
      recipient_external_id,recipient_username,amount_minor,out_trade_no,status,next_run_at,
      created_at,updated_at)
     VALUES (?1,?2,?3,?4,?5,?6,?7,?8,
      (SELECT amount_minor FROM reward_inventory WHERE activity_id=?3 AND id=?9 AND kind='ldc'),
      ?10,'pending',?11,?11,?11)`,
  ).bind(
    input.id,
    input.claimId,
    input.activityId,
    input.systemId,
    input.authorId,
    input.userId,
    input.recipient.externalId,
    input.recipient.username,
    input.inventoryId,
    pointsTradeNo(input.claimId),
    now,
  );
}

/** As the claim's page shows it: the LDC payment's states, read alike. */
export function pointsPaymentView(row: PointsPaymentRow): PaymentView {
  const iso = (value: number | null) =>
    value === null ? null : new Date(value).toISOString();
  if (row.status === "confirmed")
    return {
      id: row.id,
      mode: "real",
      status: "confirmed",
      reason: null,
      confirmedAt: iso(row.done_at),
    };
  if (row.status === "held")
    return {
      id: row.id,
      mode: "real",
      status: "attention",
      reason: "recipient",
      confirmedAt: null,
      ...(row.resend_until !== null &&
      row.resend_count === 0 &&
      row.resend_until > Date.now()
        ? { resendUntil: new Date(row.resend_until).toISOString() }
        : {}),
    };
  if (row.status === "unknown")
    return {
      id: row.id,
      mode: "real",
      status: "attention",
      reason: "unknown",
      confirmedAt: null,
    };
  if (row.status === "failed")
    return {
      id: row.id,
      mode: "real",
      status: "failed",
      reason: row.reason === "no_recipient" ? "recipient" : row.reason,
      confirmedAt: null,
    };
  return {
    id: row.id,
    mode: "real",
    status: row.misses > 0 ? "reconciling" : "sending",
    reason: null,
    confirmedAt: null,
  };
}

export async function pointsPaymentsOfClaims(
  env: ApiBindings,
  claimIds: string[],
) {
  if (!claimIds.length) return new Map<string, PointsPaymentRow>();
  const rows = await env.DB.prepare(
    "SELECT * FROM points_payments WHERE claim_id IN (SELECT value FROM json_each(?))",
  )
    .bind(JSON.stringify(claimIds))
    .all<PointsPaymentRow>();
  return new Map(rows.results.map((row) => [row.claim_id, row]));
}

/** Ask the queue to run a payout, now or after `delaySeconds`. */
export async function wakePointsPayment(
  env: ApiBindings,
  id: string,
  delaySeconds = 0,
) {
  await env.PAYMENT_QUEUE.send(
    { type: "points.run", id },
    delaySeconds > 0 ? { delaySeconds } : undefined,
  );
}

/** Messages one sendBatch takes (Queues). */
const QUEUE_BATCH = 100;

/**
 * Ask the queue to run many payouts, each system's at its calls a second:
 * so many now, as many more a second on, and so on, not all at once. The cap
 * (runPointsPayment) still turns some back for a few seconds, as it counts a
 * call from its answer. Each one's time is written down first
 * (next_run_at), so the 5-minute sweep leaves alone what is on its way and
 * sends again what its time passed by; one asked for twice runs once, at
 * the time given last. Those no longer waiting, or waiting for a later try,
 * are left as they are.
 */
export async function wakePointsPayments(env: ApiBindings, ids: string[]) {
  if (ids.length === 0) return;
  const now = Date.now();
  // CROSS JOIN keeps the order: each asked looked up by its id. Left to
  // choose, SQLite walks every payout waiting on the site and the whole list
  // for each.
  const timed = await env.DB.prepare(
    `UPDATE points_payments SET next_run_at=?1+1000*due.wait
     FROM (SELECT p.id AS id,
         (ROW_NUMBER() OVER (PARTITION BY p.system_id ORDER BY p.next_run_at,p.id)-1)/s.rate AS wait
       FROM json_each(?2) asked CROSS JOIN points_payments p ON p.id=asked.value
         JOIN points_systems s ON s.id=p.system_id
       WHERE p.status='pending' AND (p.next_run_at IS NULL OR p.next_run_at<=?1)) AS due
     WHERE points_payments.id=due.id
     RETURNING id,next_run_at`,
  )
    .bind(now, JSON.stringify(ids))
    .all<{ id: string; next_run_at: number }>();
  const waiting = timed.results.sort((a, b) => a.next_run_at - b.next_run_at);
  for (let from = 0; from < waiting.length; from += QUEUE_BATCH)
    try {
      await env.PAYMENT_QUEUE.sendBatch(
        waiting.slice(from, from + QUEUE_BATCH).map(({ id, next_run_at }) => ({
          body: { type: "points.run", id },
          ...(next_run_at > now
            ? { delaySeconds: Math.ceil((next_run_at - now) / 1000) }
            : {}),
        })),
      );
    } catch {
      // The sweep finds them once their time has passed.
      console.error("points_wake_failed", { from });
    }
}

/** Tell the 红包's page: its claimant's and author's parts, and whether it ended. */
async function tellPage(
  env: ApiBindings,
  activityId: string,
  userIds: string[],
  ended: boolean,
) {
  try {
    const stub = activityObject(env, activityId);
    const response = await stub.fetch(
      `https://activity.internal/internal/activities/${encodeURIComponent(activityId)}/live/points`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ userIds: userIds.slice(0, 2), ended }),
      },
    );
    await response.arrayBuffer();
  } catch {
    // The page reads it again by itself on its next look.
  }
}

/**
 * 额度不够 or 密钥无效 (§5): the 红包 ends now, and every payout of it not
 * yet sent is not sent, without a call. One sent with no answer may be paid:
 * it stays, for its next run to ask first (attempt).
 */
function stopStatements(
  env: ApiBindings,
  activityId: string,
  reason: string,
  now: number,
) {
  return [
    env.DB.prepare(
      `UPDATE activities SET ended_at=?1,end_reason='points',points_stop_reason=?2,
        version=version+1,updated_at=?1
       WHERE id=?3 AND funding='points' AND ended_at IS NULL`,
    ).bind(now, reason, activityId),
    // Its unclaimed 份 go back (docs/send-quota-design.md §2).
    returnStatement(env, activityId),
    env.DB.prepare(
      `UPDATE points_payments SET status='failed',reason='stopped',next_run_at=NULL,
        lease_token=NULL,lease_until=NULL,done_at=?1,updated_at=?1
       WHERE activity_id=?2 AND status='pending' AND query_first=0`,
    ).bind(now, activityId),
  ];
}

/** An answer that ends the 红包 too (stopStatements). */
type Stop = "insufficient" | "key_invalid";

type Outcome =
  | { status: "confirmed"; tradeNo: string }
  | { status: "failed"; reason: string; stop?: Stop }
  | { status: "held" }
  | { status: "unknown"; reason: string; stop?: Stop }
  /** Asked, and the issuer has no such order: sent by a run of its own. */
  | { status: "absent"; delayMs: number }
  | { status: "retry"; delayMs: number }
  | { status: "final"; delayMs: number }
  | { status: "later"; delayMs: number };

/** Over the cap, the longest a payout stays away before it asks again. */
const BUSY_SPREAD_SECONDS = 20;

/**
 * Run one payout: due, leased, one call to the issuer: a send, or after a
 * miss a query, which leaves the send to the next run.
 */
export async function runPointsPayment(env: ApiBindings, id: string) {
  const now = Date.now();
  const token = crypto.randomUUID();
  // The issuer's own cap on calls a second (§6, rate), asked in the lease's
  // own write: writes go one after another, so of ten run at the same moment
  // only as many go as it lets, and each counts until a second after its
  // answer (callsNow). A payout let through makes one call: the query and
  // the send of one tried again each have their own turn, or an issuer that
  // refuses what is over its calls a second (429, no answer to us) refuses
  // the send every time, until the tries run out and it is never paid.
  // What the call needs is read along with it: a place is held from here,
  // and reads of their own, one after another, held it for nothing.
  const held = "p.id=?1 AND p.lease_token=?2";
  const [leased, payments, activities, systems, keys] = await env.DB.batch([
    env.DB.prepare(
      `UPDATE points_payments SET status='sending',lease_token=?1,lease_until=?2,
        attempts=attempts+1,updated_at=?3
       WHERE id=?4 AND status='pending' AND (next_run_at IS NULL OR next_run_at<=?3)
         AND ${callsNow("points_payments.system_id", "?3")}
           <(SELECT rate FROM points_systems ps WHERE ps.id=points_payments.system_id)`,
    ).bind(token, now + PLACE_MS, now, id),
    env.DB.prepare(`SELECT p.* FROM points_payments p WHERE ${held}`).bind(
      id,
      token,
    ),
    env.DB.prepare(
      `SELECT a.title,a.points_stop_reason FROM points_payments p
        JOIN activities a ON a.id=p.activity_id WHERE ${held}`,
    ).bind(id, token),
    env.DB.prepare(
      `SELECT ps.* FROM points_payments p
        JOIN points_systems ps ON ps.id=p.system_id WHERE ${held}`,
    ).bind(id, token),
    env.DB.prepare(
      `SELECT k.* FROM points_payments p JOIN points_keys k
        ON k.system_id=p.system_id AND k.author_id=p.author_id AND k.removed_at IS NULL
       WHERE ${held}`,
    ).bind(id, token),
  ]);
  if (!leased?.meta.changes) {
    // Over the cap, still waiting: again in a second or two, or, with many
    // waiting, somewhere in the time they take up to 20 seconds, so they do
    // not all come back together. Untouched: no lease, no try counted, no
    // word to the page.
    const busy = await env.DB.prepare(
      `SELECT ps.rate AS rate,(SELECT COUNT(*) FROM points_payments w
         WHERE w.system_id=p.system_id AND w.status='pending') AS waiting
       FROM points_payments p JOIN points_systems ps ON ps.id=p.system_id
       WHERE p.id=?1 AND p.status='pending' AND (p.next_run_at IS NULL OR p.next_run_at<=?2)`,
    )
      .bind(id, now)
      .first<{ rate: number; waiting: number }>();
    if (!busy) return "skipped" as const;
    const spread = Math.min(
      BUSY_SPREAD_SECONDS,
      Math.max(2, Math.ceil(busy.waiting / busy.rate)),
    );
    await wakePointsPayment(
      env,
      id,
      1 + Math.floor(Math.random() * spread),
    ).catch(() => {
      // The sweep finds it when it is due.
    });
    return "later" as const;
  }
  const row = payments?.results[0] as PointsPaymentRow | undefined;
  if (!row) return "skipped" as const;
  const calls: D1PreparedStatement[] = [];
  const outcome = await attempt(env, row, calls, now, {
    activity: activities?.results[0] as Attempted["activity"],
    system: systems?.results[0] as Attempted["system"],
    key: keys?.results[0] as Attempted["key"],
  });
  await finish(env, row, token, outcome, calls);
  return outcome.status;
}

/** As they were when the payout was let through. */
type Attempted = {
  activity?: { title: string; points_stop_reason: string | null };
  system?: PointsSystemRow;
  key?: PointsKeyRow;
};

async function attempt(
  env: ApiBindings,
  row: PointsPaymentRow,
  calls: D1PreparedStatement[],
  leasedAt: number,
  { activity, system, key }: Attempted,
): Promise<Outcome> {
  // Stopped by an earlier 额度不够 or 密钥无效, or the key or the system
  // gone: not sent. One sent before with no answer is asked about first all
  // the same, as it may be paid; what cannot be asked about is 结果不明, never
  // 未发出 (§5).
  const asks = row.query_first === 1;
  const stopped = activity?.points_stop_reason
    ? "stopped"
    : !system || system.status === "retired"
      ? "retired"
      : null;
  if (stopped && !asks) return { status: "failed", reason: stopped };
  if (!system || (system.status === "retired" && !endpointKept(system)))
    return { status: "unknown", reason: "retired" };
  if (asks && !key) return { status: "unknown", reason: "key_removed" };
  if (system.status !== "retired" && !deliverable(system)) {
    // Paused or resting after misses: it waits for that, not for answers.
    const until =
      system.status === "online" && system.breaker_until
        ? system.breaker_until - Date.now()
        : POINTS_LIMITS.breakerPauseMs;
    return { status: "later", delayMs: Math.max(30_000, until) };
  }
  if (!key) return { status: "failed", reason: "key_removed" };
  const secret = await keySecret(env, key).catch(async (error: unknown) => {
    // No call is made, so its place is given back at once: a few of these
    // would keep every other payout of the system waiting out their leases.
    // The run still ends here, for the sweep to count as a miss.
    await env.DB.prepare(
      "UPDATE points_payments SET lease_until=? WHERE id=? AND lease_token=?",
    )
      .bind(Date.now(), row.id, row.lease_token)
      .run();
    throw error;
  });
  // Told so late that it was let through that its place, its lease, may end
  // before its call does: no call, and let through anew.
  if (Date.now() - leasedAt >= SEND_BY_MS)
    return { status: "later", delayMs: 1000 };
  const target = { id: system.id, baseUrl: system.base_url };
  const options = { payout: { id: row.id, rows: calls } };

  if (asks) {
    const last = row.reason === "final_query";
    const found = await issuerQuery(
      env,
      target,
      secret,
      row.out_trade_no,
      options,
    );
    if (found.kind === "ok") return confirmedOrOdd(row, found);
    // It says nothing about the order.
    if (found.kind === "key_invalid")
      return { status: "unknown", reason: "key_invalid", stop: "key_invalid" };
    // After the third: not there is 未发出; no answer is 结果不明. Once
    // stopped it is not sent again, so not there is 未发出 at once.
    if (found.kind === "not_found" && (stopped || last))
      return { status: "failed", reason: stopped ?? "network" };
    if (found.kind !== "not_found")
      return last ? { status: "unknown", reason: "network" } : missed(row);
    // Not there: sent again under the same number, in a turn of its own.
    return { status: "absent", delayMs: COUNTED_MS };
  }
  const sent = await issuerTransfer(
    env,
    target,
    secret,
    {
      outTradeNo: row.out_trade_no,
      toId: row.recipient_external_id,
      toUsername: row.recipient_username,
      amount: row.amount_minor,
      title: activity?.title ?? "",
    },
    options,
  );
  switch (sent.kind) {
    case "ok":
      return confirmedOrOdd(row, sent);
    case "insufficient":
    case "key_invalid":
      return { status: "failed", reason: sent.kind, stop: sent.kind };
    case "no_recipient":
      return row.resend_count >= 1
        ? { status: "failed", reason: "no_recipient" }
        : { status: "held" };
    case "not_allowed":
    case "bad_request":
    case "conflict":
      return { status: "failed", reason: sent.kind };
    default:
      return missed(row);
  }
}

/** An ok whose order is not the one asked for: the 站长 looks (§7). */
function confirmedOrOdd(
  row: PointsPaymentRow,
  order: { tradeNo: string; amount: number; toId: string },
): Outcome {
  if (
    order.amount !== row.amount_minor ||
    order.toId !== row.recipient_external_id
  )
    return { status: "unknown", reason: "mismatch" };
  return { status: "confirmed", tradeNo: order.tradeNo };
}

/**
 * No answer (or one that cannot be read): again after 1, 5, 30 minutes,
 * asking first; past the third, one last query five minutes on decides.
 */
function missed(row: PointsPaymentRow): Outcome {
  const delays = POINTS_LIMITS.retryDelaysMs;
  if (row.misses < delays.length)
    return { status: "retry", delayMs: delays[row.misses] ?? 60_000 };
  return { status: "final", delayMs: 5 * 60_000 };
}

async function finish(
  env: ApiBindings,
  row: PointsPaymentRow,
  token: string,
  outcome: Outcome,
  calls: D1PreparedStatement[],
) {
  const now = Date.now();
  const lease = "id=? AND lease_token=?";
  const statements: D1PreparedStatement[] = [];
  let ended = false;
  let stopAt: number | null = null;
  if (outcome.status === "confirmed")
    statements.push(
      env.DB.prepare(
        `UPDATE points_payments SET status='confirmed',trade_no=?,reason=NULL,next_run_at=NULL,
          lease_token=NULL,lease_until=NULL,done_at=?,updated_at=? WHERE ${lease}`,
      ).bind(outcome.tradeNo, now, now, row.id, token),
    );
  else if (outcome.status === "failed" || outcome.status === "unknown") {
    statements.push(
      env.DB.prepare(
        `UPDATE points_payments SET status=?,reason=?,next_run_at=NULL,
          lease_token=NULL,lease_until=NULL,done_at=?,updated_at=? WHERE ${lease}`,
      ).bind(
        outcome.status,
        outcome.reason,
        outcome.status === "failed" ? now : null,
        now,
        row.id,
        token,
      ),
    );
    if (outcome.stop) {
      stopAt = statements.length;
      statements.push(
        ...stopStatements(env, row.activity_id, outcome.stop, now),
      );
      ended = true;
    }
  } else if (outcome.status === "held")
    statements.push(
      env.DB.prepare(
        `UPDATE points_payments SET status='held',reason='no_recipient',next_run_at=NULL,
          resend_until=?,lease_token=NULL,lease_until=NULL,updated_at=? WHERE ${lease}`,
      ).bind(now + PAYMENT_RESEND_WINDOW_MS, now, row.id, token),
    );
  else if (outcome.status === "absent")
    // Nothing left 额度 yet, and the next run need not ask again.
    statements.push(
      env.DB.prepare(
        `UPDATE points_payments SET status='pending',query_first=0,next_run_at=?,
          lease_token=NULL,lease_until=NULL,updated_at=? WHERE ${lease}`,
      ).bind(now + outcome.delayMs, now, row.id, token),
    );
  else if (outcome.status === "retry")
    statements.push(
      env.DB.prepare(
        `UPDATE points_payments SET status='pending',misses=misses+1,query_first=1,
          next_run_at=?,lease_token=NULL,lease_until=NULL,updated_at=? WHERE ${lease}`,
      ).bind(now + outcome.delayMs, now, row.id, token),
    );
  else if (outcome.status === "final")
    statements.push(
      env.DB.prepare(
        `UPDATE points_payments SET status='pending',reason='final_query',query_first=1,
          next_run_at=?,lease_token=NULL,lease_until=NULL,updated_at=? WHERE ${lease}`,
      ).bind(now + outcome.delayMs, now, row.id, token),
    );
  else
    statements.push(
      env.DB.prepare(
        `UPDATE points_payments SET status='pending',next_run_at=?,lease_token=NULL,
          lease_until=NULL,updated_at=? WHERE ${lease}`,
      ).bind(now + outcome.delayMs, now, row.id, token),
    );
  // Its call's row in the write that ends its lease: counted all along, once
  // (callsNow).
  const results = await env.DB.batch([...statements, ...calls]);
  // 三方积分红包提前结束 (docs/notification-design.md §3.3): its sender, once.
  if (
    stopAt !== null &&
    (outcome.status === "failed" || outcome.status === "unknown") &&
    outcome.stop &&
    (results[stopAt]?.meta.changes ?? 0) > 0
  )
    await noticePointsEnded(env, [row.activity_id], outcome.stop);
  const waiting =
    outcome.status === "absent" ||
    outcome.status === "retry" ||
    outcome.status === "final" ||
    outcome.status === "later";
  if (waiting)
    await wakePointsPayment(
      env,
      row.id,
      Math.ceil(outcome.delayMs / 1000),
    ).catch(() => {
      // The sweep finds it when it is due.
    });
  // Still 核对中 to its page: nothing to tell.
  if (outcome.status === "absent") return;
  if (!waiting)
    console.info(
      JSON.stringify({
        event: "points_payment_done",
        paymentId: row.id,
        systemId: row.system_id,
        status: outcome.status,
        reason: "reason" in outcome ? outcome.reason : null,
      }),
    );
  await tellPage(
    env,
    row.activity_id,
    [row.recipient_user_id, row.author_id],
    ended,
  );
}

/** Payouts a sweep wakes, of every system. */
const SWEEP_LIMIT = 500;

/**
 * The 5-minute sweep (§13): payouts due whose message was lost, leases
 * that outlived a run (no answer is known: ask first), and 找不到收款人
 * past their resend time.
 */
export async function sweepPointsPayments(env: ApiBindings) {
  const now = Date.now();
  const retries = POINTS_LIMITS.retryDelaysMs.length;
  const [lapsed] = await env.DB.batch([
    // A lease that outlived its run counts as a miss: the run died with no
    // answer kept. Past the retries it ends 结果不明 for the 站长, as an
    // unanswered payout does (§5): one whose runs kept dying (a key that
    // cannot be read, say) never reached finish, so its misses never grew
    // and it was sent again every five minutes for ever (sweep 2026-11-21,
    // B10). One statement, so the table is read once (the SET reads the
    // old misses).
    env.DB.prepare(
      `UPDATE points_payments SET
        status=CASE WHEN misses>=?2 THEN 'unknown' ELSE 'pending' END,
        reason=CASE WHEN misses>=?2 THEN 'interrupted' ELSE reason END,
        next_run_at=CASE WHEN misses>=?2 THEN NULL ELSE ?1 END,
        misses=MIN(misses+1,?2),query_first=1,lease_token=NULL,lease_until=NULL,updated_at=?1
       WHERE status='sending' AND lease_until<?1
       RETURNING id,status,system_id,activity_id,recipient_user_id,author_id`,
    ).bind(now, retries),
    env.DB.prepare(
      `UPDATE points_payments SET status='failed',next_run_at=NULL,done_at=?1,updated_at=?1
       WHERE status='held' AND (resend_until IS NULL OR resend_until<=?1)`,
    ).bind(now),
    env.DB.prepare("DELETE FROM points_calls WHERE at<?").bind(
      now - 30 * 86_400_000,
    ),
  ]);
  for (const row of (lapsed?.results ?? []) as Pick<
    PointsPaymentRow,
    | "id"
    | "status"
    | "system_id"
    | "activity_id"
    | "recipient_user_id"
    | "author_id"
  >[]) {
    if (row.status !== "unknown") continue;
    console.info(
      JSON.stringify({
        event: "points_payment_done",
        paymentId: row.id,
        systemId: row.system_id,
        status: "unknown",
        reason: "interrupted",
      }),
    );
    await tellPage(
      env,
      row.activity_id,
      [row.recipient_user_id, row.author_id],
      false,
    );
  }
  const due = await env.DB.prepare(
    `SELECT id FROM points_payments WHERE status='pending' AND next_run_at<=?
      ORDER BY next_run_at LIMIT ${SWEEP_LIMIT}`,
  )
    .bind(now)
    .all<{ id: string }>();
  await wakePointsPayments(
    env,
    due.results.map((item) => item.id),
  ).catch(() => {
    console.error("points_sweep_wake_failed");
  });
  return due.results.length;
}

/**
 * The payouts of a 红包 waiting now, all of them: its winners' after a draw,
 * everyone's once it has settled as it ended (judge/ledger.ts settleEnded).
 */
export async function wakeActivityPoints(env: ApiBindings, activityId: string) {
  const due = await env.DB.prepare(
    `SELECT id FROM points_payments WHERE activity_id=? AND status='pending'
      AND (next_run_at IS NULL OR next_run_at<=?)`,
  )
    .bind(activityId, Date.now())
    .all<{ id: string }>();
  await wakePointsPayments(
    env,
    due.results.map((item) => item.id),
  );
}

/** 重新发送 (§9): once, within five minutes of 找不到收款人. */
export async function resendPointsPayment(
  env: ApiBindings,
  userId: string,
  claimId: string,
) {
  const row = await env.DB.prepare(
    "SELECT * FROM points_payments WHERE claim_id=? AND recipient_user_id=?",
  )
    .bind(claimId, userId)
    .first<PointsPaymentRow>();
  if (!row)
    throw new ActivityError(
      404,
      "PAYMENT_RESEND_NOT_NEEDED",
      "这笔不用重新发送",
    );
  const now = Date.now();
  if (
    row.status !== "held" ||
    row.resend_count >= 1 ||
    row.resend_until === null ||
    row.resend_until <= now
  )
    throw new ActivityError(
      409,
      "PAYMENT_RESEND_CLOSED",
      "已经过了重新发送的时间",
    );
  const result = await env.DB.prepare(
    `UPDATE points_payments SET status='pending',resend_count=1,query_first=0,next_run_at=?1,
      updated_at=?1 WHERE id=?2 AND status='held' AND resend_count=0`,
  )
    .bind(now, row.id)
    .run();
  if (!result.meta.changes)
    throw new ActivityError(
      409,
      "PAYMENT_RESEND_CLOSED",
      "已经过了重新发送的时间",
    );
  await wakePointsPayment(env, row.id);
  return { resent: true };
}

/** Whether a system may take a claim now (§5): checked before a share is taken. */
export function claimBlockedBy(system: PointsSystemRow | null) {
  if (!system || system.status === "retired") return "这个积分已经下架了";
  if (!deliverable(system)) return `${system.name}暂时无法发放，请稍后再试`;
  return null;
}
