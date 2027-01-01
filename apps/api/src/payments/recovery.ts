import { eq } from "drizzle-orm";
import { withdrawalSettlementStatements } from "../balance/withdrawal-settlement";
import { createDb } from "../db/client";
import { merchants, paymentDuplicateProbes, paymentTasks } from "../db/schema";
import type { ApiBindings } from "../env";
import { allowsRealSending, readPlatformControls } from "../runtime/controls";
import { encryptString } from "../security/crypto";
import {
  type AdapterResult,
  ensureEvidenceMatchesTask,
  ensureQueryEvidenceMatchesTask,
  type PaymentAdapter,
  type PaymentTaskRow,
} from "./adapter";
import {
  ASIDE_RESEND_MS,
  asidePayments,
  asideSql,
  mayStandAside,
  roomAside,
  setAsideSql,
  standsAsideSql,
} from "./aside";
import { settleConversionQuietly } from "./convert";
import {
  credentialRejectionStatement,
  loadMerchantSecret,
} from "./credentials";
import { endsPayment } from "./current";
import {
  type EffectivePaymentTaskRow,
  effectiveClaimPaymentTask,
  merchantOwnsClientId,
  paymentIdentitySnapshotGuard,
  synchronizeMerchantPaymentIdentities,
} from "./identity";
import {
  claimPaymentIdentitySql,
  claimPaymentParameterDigest,
  effectivePaymentTask,
  isOrdinaryPayment,
  loadPaymentUsernameCorrection,
  ordinaryPaymentSql,
  ordinaryRecoveryPolicy,
  type PaymentUsernameCorrectionRow,
  paymentParameterDigest,
  realQueryDecision,
  realSendDecision,
  runtimeRealPolicy,
  usablePaymentRetryGrant,
  withdrawalPaymentIdentitySql,
} from "./policy";
import {
  quotaCloses,
  quotaOpenSql,
  quotaRefusalStatement,
  quotaResumeOf,
} from "./quota";
import { paymentRemark } from "./remark";
import type { CycleResult } from "./scheduler";

type MerchantRow = typeof merchants.$inferSelect;
type ProbeRow = typeof paymentDuplicateProbes.$inferSelect;
type Operation = "send" | "query";
const LEASE_MS = 30_000;
const PROBE_WINDOW_MS = 10 * 60_000;
/**
 * How soon a payment whose key could not be read is tried again. Nothing
 * went out and nothing is recorded: before 2026-12-21 a send whose key read
 * failed (the database busy) was written down as sent with its result
 * unknown, then waited for the key to be checked again, and its merchant's
 * whole queue waited behind it.
 */
const SECRET_RETRY_MS = 30_000;
/**
 * How soon an order Credit acknowledged is looked up. Credit answers a 分发
 * only once its order is written, so the order is there, and until it is
 * confirmed the next payment in the line waits. Not sooner still, as a read
 * there may go to a copy of its database: one not found yet is looked up
 * again by `backoff`, and an acknowledged order is never sent again
 * (hasOrder).
 */
const ACKNOWLEDGED_LOOKUP_MS = 500;

function backoff(count: number, operation: Operation = "query") {
  const steps =
    operation === "query"
      ? [2_000, 5_000, 15_000, 30_000, 60_000, 300_000]
      : [10_000, 30_000, 120_000, 300_000, 900_000, 1_800_000];
  const base =
    steps[Math.max(0, Math.min(count - 1, steps.length - 1))] ??
    steps[0] ??
    2_000;
  const random = new Uint32Array(1);
  crypto.getRandomValues(random);
  return Math.ceil(base * (0.8 + ((random[0] ?? 0) / 2 ** 32) * 0.4));
}

/**
 * Credit's 分发 answered 400 in words this site does not know
 * (real-protocol.ts): it refuses inside its one transaction, so no order was
 * made, and a resend under the same 业务号 cannot pay twice (its orders are
 * unique by client and 业务号). Such a payment is sent again this long after
 * each refusal, once a query finds no order; past the last it waits for the
 * 站长, who is told (2026-11-05: two such refusals each held their merchant
 * for nine hours, 141 claims behind one).
 */
export const UNKNOWN_REFUSAL_RETRY_MS = [
  5 * 60_000,
  30 * 60_000,
  2 * 3_600_000,
];

/** SQL: send `a` was refused so. */
export const unknownRefusalSql = (a: string) =>
  `${a}.outcome='unknown' AND ${a}.reason='http' AND ${a}.http_status=400`;

/**
 * When a payment whose last send was such a refusal may be sent again; null
 * when its last send was something else, or it was tried enough.
 */
export async function unknownRefusalRetryAt(env: ApiBindings, taskId: string) {
  const row = await env.DB.prepare(
    `SELECT COUNT(*) AS refusals,MAX(finished_at) AS last,
      (SELECT outcome='unknown' AND reason='http' AND http_status=400 FROM payment_attempts
        WHERE task_id=?1 AND operation='send' ORDER BY started_at DESC,id DESC LIMIT 1) AS latest
    FROM payment_attempts WHERE task_id=?1 AND operation='send' AND outcome='unknown' AND reason='http' AND http_status=400`,
  )
    .bind(taskId)
    .first<{ refusals: number; last: number | null; latest: number | null }>();
  if (!row?.latest || row.last === null) return null;
  const wait = UNKNOWN_REFUSAL_RETRY_MS[row.refusals - 1];
  return wait === undefined ? null : row.last + wait;
}

/**
 * Whether a payment's last send was refused for good (endsPayment), with no
 * order made. One sent before that may have timed out, so this is asked
 * beside a lookup that finds no order: together they leave nothing unknown,
 * and the payment no longer holds its merchant.
 */
async function refusedWithNoOrder(env: ApiBindings, task: PaymentTaskRow) {
  if (!endsPayment(task, task.sendBlockReason) || hasOrder(task)) return false;
  const last = await env.DB.prepare(
    `SELECT outcome,reason,no_order_evidence AS evidence FROM payment_attempts
      WHERE task_id=? AND operation='send' ORDER BY started_at DESC,id DESC LIMIT 1`,
  )
    .bind(task.id)
    .first<{
      outcome: string;
      reason: string | null;
      evidence: string | null;
    }>();
  return (
    last?.outcome === "rejected" &&
    last.reason === task.sendBlockReason &&
    last.evidence === "protocol_rejection_v1"
  );
}

/**
 * How long until the next lookup, the `count`th in a row. One that holds
 * its merchant's line counts from its last send, and however old it is the
 * payments behind wait for the answer; one standing aside keeps nobody.
 */
function queryWait(
  task: PaymentTaskRow,
  count: number,
  now: number,
  beside: boolean,
) {
  const holds = isOrdinaryPayment(task) && !beside;
  return !holds && now - task.createdAt >= 86_400_000
    ? 1_800_000
    : backoff(count);
}

/**
 * Its lookups are counted from each send, however many went before: the
 * line waits for what came of this one.
 */
const lookupsCountAnew = (task: PaymentTaskRow, operation: Operation) =>
  operation === "send" && isOrdinaryPayment(task);

function queryDue(task: PaymentTaskRow) {
  return Math.max(
    task.nextQueryAt ?? task.nextRunAt,
    task.queryRetryAfterAt ?? 0,
  );
}

function hasOrder(task: PaymentTaskRow) {
  return (
    task.orderObservedAt !== null ||
    task.externalOrderId !== null ||
    task.sendAcknowledgedAt !== null
  );
}

function temporaryQueryFailure(result: AdapterResult) {
  return (
    result.kind === "unknown" &&
    (result.reason === "network" ||
      result.reason === "timeout" ||
      (result.reason === "http" && (result.httpStatus ?? 0) >= 500))
  );
}

async function loadTask(env: ApiBindings, id: string) {
  return createDb(env.DB)
    .select()
    .from(paymentTasks)
    .where(eq(paymentTasks.id, id))
    .get();
}

async function loadProbe(env: ApiBindings, taskId: string) {
  return createDb(env.DB)
    .select()
    .from(paymentDuplicateProbes)
    .where(eq(paymentDuplicateProbes.taskId, taskId))
    .get();
}

async function credentialPassed(
  env: ApiBindings,
  merchantId: string,
  version: number,
  clientId?: string,
) {
  return (
    (
      await env.DB.prepare(
        `SELECT verification_status FROM merchant_credentials WHERE merchant_id=? AND version=? ${clientId === undefined ? "" : "AND client_id=?"}`,
      )
        .bind(
          merchantId,
          version,
          ...(clientId === undefined ? [] : [clientId]),
        )
        .first<{ verification_status: string }>()
    )?.verification_status === "passed"
  );
}

async function attemptCredential(
  env: ApiBindings,
  taskId: string,
  clientId: string,
  operation?: Operation,
) {
  return (
    await env.DB.prepare(
      `SELECT a.credential_version FROM payment_attempts a JOIN merchant_credentials c ON c.merchant_id=(SELECT merchant_id FROM payment_tasks WHERE id=a.task_id) AND c.version=a.credential_version
       WHERE a.task_id=? AND a.purpose='recovery' AND c.client_id=? ${operation ? "AND a.operation=?" : ""} ORDER BY a.started_at DESC,a.id DESC LIMIT 1`,
    )
      .bind(taskId, clientId, ...(operation ? [operation] : []))
      .first<{ credential_version: number }>()
  )?.credential_version;
}

/**
 * Whether every send of a payment stopped before reaching Credit: its key
 * could not be read, so no request was made (real-protocol.ts gives that,
 * alone, as unknown "credentials" with no HTTP status and no message).
 */
async function neverReachedCredit(env: ApiBindings, taskId: string) {
  const row = await env.DB.prepare(
    `SELECT EXISTS(SELECT 1 FROM payment_attempts WHERE task_id=?1 AND operation='send')
      AND NOT EXISTS(SELECT 1 FROM payment_attempts WHERE task_id=?1 AND operation='send'
        AND NOT (outcome IS 'unknown' AND reason IS 'credentials' AND http_status IS NULL AND diagnostic_ciphertext IS NULL)) AS never`,
  )
    .bind(taskId)
    .first<{ never: number }>();
  return row?.never === 1;
}

async function context(
  env: ApiBindings,
  merchant: MerchantRow,
  task: PaymentTaskRow,
  operation: Operation,
) {
  let credentialVersion =
    task.clientId === merchant.clientId
      ? merchant.credentialVersion
      : (
          await env.DB.prepare(
            "SELECT version FROM merchant_credentials WHERE merchant_id=? AND client_id=? ORDER BY version DESC LIMIT 1",
          )
            .bind(merchant.id, task.clientId)
            .first<{ version: number }>()
        )?.version;
  if (credentialVersion === undefined)
    throw new Error("Payment credential identity missing");
  if (
    operation === "query" &&
    !(await credentialPassed(
      env,
      merchant.id,
      credentialVersion,
      task.clientId,
    ))
  ) {
    credentialVersion =
      (await attemptCredential(env, task.id, task.clientId)) ??
      credentialVersion;
  }
  let clientSecret: string | undefined;
  try {
    clientSecret = await loadMerchantSecret(
      env,
      merchant.id,
      credentialVersion,
      task.clientId,
    );
  } catch {
    clientSecret = undefined;
  }
  return {
    credentialVersion,
    clientSecret,
    clientId: task.clientId,
    remark: operation === "send" ? await paymentRemark(env, task) : undefined,
  };
}

async function diagnostic(
  env: ApiBindings,
  taskId: string,
  attemptId: string,
  result: AdapterResult,
) {
  if (!result.upstreamMessage) return null;
  try {
    return await encryptString(
      result.upstreamMessage.slice(0, 512),
      env,
      `payment-diagnostic:${taskId}:${attemptId}`,
    );
  } catch {
    // A diagnostic must never prevent recording a payment outcome or fall back to plaintext.
    return null;
  }
}

/**
 * SQL: from a merchant's line alone, oldest first: its open payments but
 * those standing aside (aside.ts). Left to choose,
 * SQLite goes through payment_tasks_merchant_time_idx, which holds the
 * finished ones too: a merchant with 33,000 of them read them all for every
 * payment it sent (2026-12-22). The index is partial, so the query must name
 * the open statuses exactly as it does.
 */
const OPEN_PAYMENTS_SQL = `payment_tasks p INDEXED BY payment_tasks_merchant_active_order_idx
     JOIN merchants m ON m.id=p.merchant_id
     WHERE p.merchant_id=? AND p.status IN ('pending','waiting','reconciling','sending')
       AND p.set_aside_at IS NULL`;

/** The payment the merchant is at, or else the next in its line. */
async function selectTask(env: ApiBindings, merchant: MerchantRow) {
  if (merchant.activeTaskId) return loadTask(env, merchant.activeTaskId);
  const policy = runtimeRealPolicy(env);
  const queryClaims =
    env.APP_ENV === "production" &&
    (policy.networkMode === "live" || policy.networkMode === "verify");
  const sendClaims = allowsRealSending(env, await readPlatformControls(env));
  // On a day the limit refused one, only what may still go that day
  // (quota.ts); the refused ones wait for the day to turn.
  const open = quotaOpenSql("p", "m", Date.now());
  const row = await env.DB.prepare(
    `SELECT p.id FROM ${OPEN_PAYMENTS_SQL}
       AND p.mode='real' AND ${open} AND ${ordinaryPaymentSql("p")}
       AND ((?=1 AND p.first_send_at IS NOT NULL) OR ?=1)
     ORDER BY p.created_at,p.id LIMIT 1`,
  )
    .bind(merchant.id, Number(queryClaims), Number(sendClaims))
    .first<{ id: string }>();
  if (row) return loadTask(env, row.id);
  const acceptance = await selectLocalAcceptance(env, merchant, open);
  if (acceptance) return loadTask(env, acceptance);
  // Keep the existing fail-closed behavior for a directly invoked initial send.
  const fallback = await env.DB.prepare(
    `SELECT p.id FROM ${OPEN_PAYMENTS_SQL} AND ${open}
      ORDER BY p.created_at,p.id LIMIT 1`,
  )
    .bind(merchant.id)
    .first<{ id: string }>();
  return fallback ? loadTask(env, fallback.id) : undefined;
}

/**
 * The next 验收 payment, on a local machine only. A confirmed one counts while
 * its duplicate probe is not over, so this look cannot keep to the open ones.
 */
async function selectLocalAcceptance(
  env: ApiBindings,
  merchant: MerchantRow,
  open: string,
) {
  const policy = runtimeRealPolicy(env);
  if (
    policy.appEnv !== "local" ||
    (policy.networkMode !== "verify" && policy.networkMode !== "acceptance")
  )
    return undefined;
  const row = await env.DB.prepare(
    `SELECT p.id FROM payment_tasks p JOIN merchants m ON m.id=p.merchant_id
     LEFT JOIN payment_acceptances a ON a.id=p.acceptance_id
     WHERE p.merchant_id=? AND p.mode='real' AND p.source='acceptance' AND ${open}
       AND ((p.status IN ('pending','waiting','reconciling','sending') AND (a.send_consumed_at IS NOT NULL OR a.id=?))
         OR (p.status='confirmed' AND EXISTS(SELECT 1 FROM payment_duplicate_probes d WHERE d.task_id=p.id AND d.status IN ('pending','sending','reconciling','awaiting_evidence'))))
     ORDER BY p.created_at,p.id LIMIT 1`,
  )
    .bind(
      merchant.id,
      policy.networkMode === "acceptance" ? (policy.acceptanceId ?? "") : "",
    )
    .first<{ id: string }>();
  return row?.id;
}

async function permitsRecoverySend(
  env: ApiBindings,
  task: PaymentTaskRow,
  now: number,
) {
  if (isOrdinaryPayment(task)) {
    const effective = await effectiveClaimPaymentTask(env, task);
    const current = await env.DB.prepare(
      "SELECT client_id FROM merchants WHERE id=?",
    )
      .bind(task.merchantId)
      .first<{ client_id: string }>();
    return (
      task.recoveryPolicy === ordinaryRecoveryPolicy(task.source) &&
      task.firstSendAt !== null &&
      current?.client_id === effective.clientId &&
      (await realQueryDecision(env, task)).allowed &&
      allowsRealSending(env, await readPlatformControls(env))
    );
  }
  const retry = await usablePaymentRetryGrant(env, task, now);
  const policy = runtimeRealPolicy(env);
  return (
    retry.allowed &&
    policy.appEnv === "local" &&
    policy.networkMode === "acceptance" &&
    policy.acceptanceId === task.acceptanceId &&
    env.LDC_STOP_SENDS !== "true"
  );
}

/**
 * What is next for a payment, and when. `held`: another payment holds its
 * merchant's line, so it is looked up and not sent meanwhile (aside.ts).
 */
async function operationForTask(
  env: ApiBindings,
  task: PaymentTaskRow,
  now: number,
  held = false,
) {
  if (
    task.status === "confirmed" ||
    task.status === "attention" ||
    task.status === "failed"
  )
    return null;
  if (task.attemptCount === 0 && !task.unknownOutcome && !hasOrder(task)) {
    return { operation: "send" as const, due: task.nextRunAt };
  }
  const currentCredential =
    task.nextAction === "send" && !held
      ? await env.DB.prepare(
          "SELECT credential_version FROM merchants WHERE id=?",
        )
          .bind(task.merchantId)
          .first<{ credential_version: number }>()
      : null;
  if (
    task.nextAction === "send" &&
    task.nextSendAt !== null &&
    currentCredential &&
    (await credentialPassed(
      env,
      task.merchantId,
      currentCredential.credential_version,
    ))
  ) {
    const decision = await realSendDecision(env, task);
    if (decision.allowed)
      return { operation: "send" as const, due: task.nextSendAt };
    if (decision.reason === "not_due") {
      if (
        (await permitsRecoverySend(env, task, now)) &&
        !hasOrder(task) &&
        task.sendBlockReason === null &&
        task.queriedSendCount === task.attemptCount &&
        task.queriedRecoveryVersion === task.recoveryVersion
      ) {
        return { operation: "send" as const, due: task.nextSendAt };
      }
    }
  }
  return { operation: "query" as const, due: queryDue(task) };
}

async function probeDue(
  env: ApiBindings,
  task: PaymentTaskRow,
  probe: ProbeRow,
) {
  if (task.source !== "acceptance") return null;
  if (
    probe.status === "passed" ||
    probe.status === "conflict" ||
    probe.status === "inconclusive"
  )
    return null;
  if (probe.status === "awaiting_evidence" && probe.protocolVerifiedAt !== null)
    return null;
  if (probe.permitConsumedAt !== null) {
    return (await realQueryDecision(env, task)).allowed
      ? Math.min(
          probe.permitConsumedAt + PROBE_WINDOW_MS,
          Math.max(probe.nextRunAt, task.queryRetryAfterAt ?? 0),
        )
      : null;
  }
  const correction = await loadPaymentUsernameCorrection(env, task.id);
  if (
    correction &&
    (task.sendAcknowledgedAt === null ||
      !(await env.DB.prepare(
        "SELECT id FROM payment_attempts WHERE task_id=? AND operation='send' AND purpose='recovery' AND outcome='succeeded' AND finished_at=? AND recipient_username=? AND parameter_digest=? LIMIT 1",
      )
        .bind(
          task.id,
          task.sendAcknowledgedAt,
          correction.correctedUsername,
          correction.correctedParameterDigest,
        )
        .first()))
  )
    return null;
  const policy = runtimeRealPolicy(env);
  const grant = await usablePaymentRetryGrant(env, task, Date.now(), true);
  if (
    policy.appEnv !== "local" ||
    policy.networkMode !== "acceptance" ||
    env.LDC_STOP_SENDS === "true" ||
    policy.acceptanceId !== task.acceptanceId ||
    !grant.allowed
  )
    return null;
  return probe.nextRunAt;
}

/**
 * Whether `task` is only to be looked up for now, a send of it due or not:
 * another payment holds the merchant's line, or it stands aside (aside.ts)
 * and the day's limit keeps back a payment of this much.
 */
const onlyLookedUp = (
  merchant: MerchantRow,
  task: PaymentTaskRow,
  now: number,
) =>
  merchant.activeTaskId !== task.id &&
  (merchant.activeTaskId !== null ||
    (task.setAsideAt !== null &&
      quotaCloses(merchant, task.amountMinor, now) > 0));

/**
 * What is next for the payments standing aside (aside.ts), the soonest
 * first; `by`: of those only what may be due by then. One is looked up
 * whatever the merchant is at. Sent again, it may leave its result unknown
 * once more and then holds the line itself, so that waits until no other
 * does, and for what the day's limit lets go.
 */
async function asideSteps(
  env: ApiBindings,
  merchant: MerchantRow,
  now: number,
  by = Number.MAX_SAFE_INTEGER,
): Promise<{ task: PaymentTaskRow; operation: Operation; due: number }[]> {
  const rows = await env.DB.prepare(
    `SELECT p.id FROM ${asidePayments("p")} WHERE p.merchant_id=?1 AND ${asideSql("p")} AND p.id IS NOT ?2
      AND (COALESCE(p.next_query_at,p.next_run_at)<=?3 OR (p.next_action='send' AND p.next_send_at<=?3))`,
  )
    .bind(merchant.id, merchant.activeTaskId, by)
    .all<{ id: string }>();
  const steps: Awaited<ReturnType<typeof asideSteps>> = [];
  for (const { id } of rows.results) {
    const task = await loadTask(env, id);
    const next =
      task &&
      (await operationForTask(
        env,
        task,
        now,
        onlyLookedUp(merchant, task, now),
      ));
    if (
      next &&
      (next.operation === "send" ||
        (await realQueryDecision(env, task)).allowed)
    )
      steps.push({ task, ...next });
  }
  return steps.sort((a, b) => a.due - b.due);
}

/**
 * The one standing aside to change places with the payment that holds the
 * line, which could stand aside itself but that as many do as may: the first
 * due to go out again. Neither would ever see its turn else: those aside are
 * not sent while the line is held, and the one that holds it may never be.
 */
async function toChangePlaces(
  env: ApiBindings,
  merchant: MerchantRow,
  now: number,
) {
  if (await roomAside(env, merchant.id)) return null;
  const steps = await asideSteps(
    env,
    { ...merchant, activeTaskId: null },
    now,
    now,
  );
  return (
    steps.find(({ operation, due }) => operation === "send" && due <= now)
      ?.task ?? null
  );
}

/**
 * The payment to go on with: the one the merchant is at when it is due,
 * else one standing aside that is, else the next in the line.
 */
async function nextTask(env: ApiBindings, merchant: MerchantRow, now: number) {
  const [aside] = await asideSteps(env, merchant, now, now);
  const task = await selectTask(env, merchant);
  if (!aside || aside.due > now) return task;
  if (task && merchant.activeTaskId === task.id) {
    if (task.status === "confirmed") return task;
    const own = await operationForTask(env, task, now);
    if (own && own.due <= now) return task;
  }
  return aside.task;
}

export async function realMerchantNextDue(
  env: ApiBindings,
  merchantId: string,
): Promise<number | null> {
  const merchant = await createDb(env.DB)
    .select()
    .from(merchants)
    .where(eq(merchants.id, merchantId))
    .get();
  if (!merchant) return null;
  if (merchant.leaseUntil && merchant.leaseUntil > Date.now())
    return merchant.leaseUntil;
  const line = await lineDue(env, merchant);
  const now = Date.now();
  if (line !== null && line <= now) return line;
  const [aside] = await asideSteps(env, merchant, now);
  if (!aside) return line;
  return line === null ? aside.due : Math.min(line, aside.due);
}

/** When the merchant's line goes on, those standing aside left out. */
async function lineDue(
  env: ApiBindings,
  merchant: MerchantRow,
): Promise<number | null> {
  const task = await selectTask(env, merchant);
  // Nothing it may try today: what the day's limit keeps back goes as the
  // day turns for it (quota.ts).
  if (!task)
    return merchant.quotaUntil !== null && merchant.quotaUntil > Date.now()
      ? merchant.quotaUntil
      : null;
  if (task.status === "confirmed") {
    const probe = await loadProbe(env, task.id);
    return probe ? probeDue(env, task, probe) : null;
  }
  const selection = await operationForTask(env, task, Date.now());
  if (!selection) return null;
  if (
    selection.operation === "query" &&
    !(await realQueryDecision(env, task)).allowed
  )
    return null;
  if (
    selection.operation === "send" &&
    task.attemptCount === 0 &&
    !(await realSendDecision(env, task)).allowed
  )
    return null;
  return selection.due;
}

/**
 * The payment a lease is for: its attempt has the lease's token. It is the
 * one the merchant is at, or one standing aside, looked up beside it.
 */
async function leasedTaskId(env: ApiBindings, merchant: MerchantRow) {
  const row = await env.DB.prepare(
    `SELECT a.task_id AS id FROM payment_attempts a WHERE a.token=?1 AND a.task_id IN (
      SELECT ?2 UNION ALL SELECT p.id FROM ${asidePayments("p")} WHERE p.merchant_id=?3 AND ${asideSql("p")}) LIMIT 1`,
  )
    .bind(merchant.leaseToken, merchant.activeTaskId, merchant.id)
    .first<{ id: string }>();
  return row?.id ?? merchant.activeTaskId;
}

async function recoverExpiredLease(
  env: ApiBindings,
  merchant: MerchantRow,
  now: number,
) {
  if (!merchant.leaseToken || (merchant.leaseUntil ?? Infinity) > now) return;
  // Null: nothing of it is left to put right, and the turn is given back.
  const taskId = await leasedTaskId(env, merchant);
  await env.DB.batch([
    env.DB.prepare(`UPDATE payment_tasks SET status='reconciling',unknown_outcome=MAX(unknown_outcome,EXISTS(SELECT 1 FROM payment_attempts x WHERE x.task_id=payment_tasks.id AND x.token=? AND x.operation='send' AND x.outcome='started')),reason='interrupted',next_action='query',next_query_at=MAX(?,COALESCE(next_query_at,0),COALESCE(query_retry_after_at,0)),next_run_at=MAX(?,COALESCE(next_query_at,0),COALESCE(query_retry_after_at,0)),queried_recovery_version=NULL,recovery_version=recovery_version+1,updated_at=?
      WHERE id=? AND status IN ('sending','reconciling') AND EXISTS(SELECT 1 FROM merchants WHERE id=? AND lease_token=? AND lease_until<=?)`).bind(
      merchant.leaseToken,
      now,
      now,
      now,
      taskId,
      merchant.id,
      merchant.leaseToken,
      now,
    ),
    env.DB.prepare(
      `UPDATE payment_duplicate_probes SET status='reconciling',reason='interrupted',next_run_at=?,updated_at=? WHERE task_id=? AND permit_consumed_at IS NOT NULL AND status IN ('sending','reconciling','awaiting_evidence') AND EXISTS(SELECT 1 FROM merchants WHERE id=? AND lease_token=? AND lease_until<=?)`,
    ).bind(now, now, taskId, merchant.id, merchant.leaseToken, now),
    env.DB.prepare(
      `UPDATE payment_attempts SET outcome='unknown',reason='interrupted',finished_at=? WHERE task_id=? AND token=? AND outcome='started' AND EXISTS(SELECT 1 FROM merchants WHERE id=? AND lease_token=? AND lease_until<=?)`,
    ).bind(
      now,
      taskId,
      merchant.leaseToken,
      merchant.id,
      merchant.leaseToken,
      now,
    ),
    env.DB.prepare(
      "UPDATE merchants SET lease_token=NULL,lease_until=NULL,paused_reason=CASE WHEN active_task_id=? THEN 'unknown' ELSE paused_reason END WHERE id=? AND lease_token=? AND lease_until<=?",
    ).bind(taskId, merchant.id, merchant.leaseToken, now),
  ]);
  console.info(
    JSON.stringify({
      event: "ldc_payment_interrupted",
      taskId,
      merchantId: merchant.id,
      reason: "interrupted",
    }),
  );
}

/**
 * Takes the merchant's one turn, which every request to Credit needs. For a
 * payment in its line, that is where the merchant is from now on. `beside`:
 * a lookup of one standing aside, which leaves where it is, and
 * `updated_at`, by which a line that stands still is told, as they are.
 * A turn that ran out is first given back by recoverExpiredLease, which
 * notes that its payment's result is unknown: one still there belongs to a
 * request begun since the merchant was read, and is never taken over.
 */
function leaseStatement(
  env: ApiBindings,
  merchant: MerchantRow,
  task: PaymentTaskRow,
  token: string,
  now: number,
  beside = false,
) {
  // From this moment, not from when the cycle began to read.
  const until = Date.now() + LEASE_MS;
  if (beside)
    return env.DB.prepare(
      "UPDATE merchants SET version=CASE WHEN lease_token IS NULL THEN version ELSE NULL END,lease_token=?,lease_until=? WHERE id=?",
    ).bind(token, until, merchant.id);
  return env.DB.prepare(`UPDATE merchants SET version=CASE WHEN lease_token IS NULL AND (active_task_id IS NULL OR active_task_id=?) THEN version ELSE NULL END,
    active_task_id=?,lease_token=?,lease_until=?,updated_at=? WHERE id=?`).bind(
    task.id,
    task.id,
    token,
    until,
    now,
    merchant.id,
  );
}

/**
 * Whether a batch fell because leaseStatement did not get the turn. By the
 * time that is read, the one it went to may have given it back.
 */
const turnTaken = (error: unknown) =>
  String(error).includes("merchants.version");

function correctionSnapshotGuard(
  taskId: string,
  correction: PaymentUsernameCorrectionRow | null,
) {
  if (!correction)
    return {
      sql: "AND NOT EXISTS(SELECT 1 FROM payment_username_corrections WHERE task_id=?)",
      values: [taskId] as (string | number)[],
    };
  return {
    sql: "AND EXISTS(SELECT 1 FROM payment_username_corrections WHERE task_id=? AND original_username=? AND corrected_username=? AND original_parameter_digest=? AND corrected_parameter_digest=? AND created_at=?)",
    values: [
      taskId,
      correction.originalUsername,
      correction.correctedUsername,
      correction.originalParameterDigest,
      correction.correctedParameterDigest,
      correction.createdAt,
    ],
  };
}

async function beginAttempt(
  env: ApiBindings,
  merchant: MerchantRow,
  task: PaymentTaskRow,
  operation: Operation,
  token: string,
  attemptId: string,
  credentialVersion: number,
  now: number,
  correction: PaymentUsernameCorrectionRow | null,
  sendTask: EffectivePaymentTaskRow,
  beside: boolean,
) {
  const decision =
    operation === "send"
      ? await realSendDecision(env, task)
      : await realQueryDecision(env, task);
  if (!decision.allowed) {
    if (isOrdinaryPayment(task)) return false;
    throw new Error("REAL_LDC_NOT_ENABLED");
  }
  if (
    operation === "send" &&
    !(await credentialPassed(
      env,
      merchant.id,
      credentialVersion,
      sendTask.clientId,
    ))
  ) {
    if (isOrdinaryPayment(task)) return false;
    throw new Error("REAL_LDC_CREDENTIALS_NOT_VERIFIED");
  }
  const statements = [leaseStatement(env, merchant, task, token, now, beside)];
  const countsAnew = lookupsCountAnew(task, operation);
  let sendGuard = "";
  const guardValues: (number | string)[] = [];
  if (
    operation === "send" &&
    (decision.source === "claim" || decision.source === "withdrawal")
  ) {
    const isFirstSend = task.firstSendAt === null;
    sendGuard = `AND parameter_digest=? AND ${decision.source === "claim" ? claimPaymentIdentitySql("payment_tasks") : withdrawalPaymentIdentitySql("payment_tasks")}
      AND EXISTS(SELECT 1 FROM platform_controls WHERE id='global' AND version=? AND allow_real_send=1)
      AND ${isFirstSend ? "first_send_at IS NULL AND attempt_count=0 AND unknown_outcome=0 AND order_observed_at IS NULL AND external_order_id IS NULL AND send_acknowledged_at IS NULL" : "first_send_at IS NOT NULL AND order_observed_at IS NULL AND external_order_id IS NULL AND send_acknowledged_at IS NULL AND send_block_reason IS NULL AND next_action='send' AND next_send_at<=? AND queried_send_count=attempt_count AND queried_recovery_version=recovery_version"}`;
    guardValues.push(
      task.parameterDigest ?? "",
      decision.controlsVersion ?? -1,
    );
    if (!isFirstSend) guardValues.push(now);
  } else if (
    operation === "send" &&
    decision.source === "acceptance" &&
    decision.grant
  ) {
    const grant = decision.grant;
    statements.push(
      env.DB.prepare(
        `UPDATE payment_retry_grants SET used_additional_sends=CASE WHEN used_additional_sends=? AND revoked_at IS NULL AND expires_at>? AND used_additional_sends<max_additional_sends AND parameter_digest=? THEN used_additional_sends+1 ELSE NULL END WHERE task_id=?`,
      ).bind(grant.usedAdditionalSends, now, grant.parameterDigest, task.id),
    );
    sendGuard = `AND order_observed_at IS NULL AND external_order_id IS NULL AND send_acknowledged_at IS NULL AND send_block_reason IS NULL AND next_action='send' AND next_send_at<=?
      AND queried_send_count=attempt_count AND queried_recovery_version=recovery_version
      AND EXISTS(SELECT 1 FROM payment_retry_grants g WHERE g.task_id=payment_tasks.id AND g.used_additional_sends=? AND g.revoked_at IS NULL AND g.expires_at>? AND g.parameter_digest=?)`;
    guardValues.push(
      now,
      grant.usedAdditionalSends + 1,
      now,
      grant.parameterDigest,
    );
  } else if (operation === "send" && decision.source === "acceptance") {
    statements.push(
      env.DB.prepare(
        `UPDATE payment_acceptances SET amount_minor=CASE WHEN send_consumed_at IS NULL THEN amount_minor ELSE NULL END,send_consumed_at=? WHERE id=?`,
      ).bind(now, task.acceptanceId),
    );
    sendGuard =
      "AND attempt_count=0 AND unknown_outcome=0 AND EXISTS(SELECT 1 FROM payment_acceptances a WHERE a.id=payment_tasks.acceptance_id AND a.send_consumed_at=?)";
    guardValues.push(now);
  }
  if (operation === "send") {
    sendGuard += ` AND EXISTS(SELECT 1 FROM merchants m JOIN merchant_credentials c ON c.merchant_id=m.id
        WHERE m.id=payment_tasks.merchant_id AND c.version=? AND c.client_id=? AND c.verification_status='passed'
        ${isOrdinaryPayment(task) ? "AND m.client_id=c.client_id AND m.credential_version=c.version" : ""})`;
    guardValues.push(credentialVersion, sendTask.clientId);
    const snapshot = correctionSnapshotGuard(task.id, correction);
    sendGuard += ` ${snapshot.sql}`;
    guardValues.push(...snapshot.values);
  }
  const identitySnapshot = paymentIdentitySnapshotGuard(task.id, sendTask);
  sendGuard += ` ${identitySnapshot.sql}`;
  guardValues.push(...identitySnapshot.values);
  statements.push(
    env.DB.prepare(`UPDATE payment_tasks SET amount_minor=CASE WHEN status=? AND recovery_version=? AND attempt_count=? AND reconciliation_count=? ${sendGuard} THEN amount_minor ELSE NULL END,
      status=?,first_send_at=CASE WHEN source IN ('claim','withdrawal') AND ?=1 THEN COALESCE(first_send_at,?) ELSE first_send_at END,next_action='query',recovery_version=recovery_version+1,attempt_count=attempt_count+?,reconciliation_count=reconciliation_count+?,send_backoff_count=send_backoff_count+?,next_send_at=CASE WHEN ?=1 THEN ? ELSE next_send_at END,query_backoff_count=CASE WHEN ?=1 THEN 0 ELSE query_backoff_count+? END,next_query_at=MAX(?,COALESCE(query_retry_after_at,0)),set_aside_at=CASE WHEN ?=1 THEN NULL ELSE set_aside_at END,updated_at=? WHERE id=?`).bind(
      task.status,
      task.recoveryVersion,
      task.attemptCount,
      task.reconciliationCount,
      ...guardValues,
      operation === "send" ? "sending" : "reconciling",
      Number(operation === "send"),
      now,
      Number(operation === "send"),
      Number(operation === "query"),
      Number(operation === "send"),
      Number(operation === "send"),
      now + backoff(task.sendBackoffCount + 1, "send"),
      Number(countsAnew),
      Number(operation === "query"),
      now +
        (countsAnew
          ? backoff(1)
          : queryWait(task, task.queryBackoffCount + 1, now, beside)),
      // Sent again, its result may be unknown once more: it holds the line.
      Number(operation === "send"),
      now,
      task.id,
    ),
    env.DB.prepare(
      "INSERT INTO payment_attempts(id,task_id,token,operation,purpose,outcome,credential_version,started_at,recipient_username,parameter_digest,client_id,identity_correction_version) VALUES(?,?,?,?,'recovery','started',?,?,?,?,?,?)",
    ).bind(
      attemptId,
      task.id,
      token,
      operation,
      credentialVersion,
      now,
      operation === "send" ? sendTask.recipientUsername : null,
      isOrdinaryPayment(task)
        ? await claimPaymentParameterDigest(sendTask)
        : await paymentParameterDigest(sendTask),
      sendTask.clientId,
      sendTask.identityCorrectionVersion ?? 0,
    ),
  );
  // The turn was free, so nobody waits for an earlier lookup of it any more.
  // One can be left open by the API before 0104 alone, which does not know
  // of lookups beside the line; it would keep the payment from being ended.
  if (operation === "query" && isOrdinaryPayment(task))
    statements.push(
      env.DB.prepare(
        "UPDATE payment_attempts SET outcome='unknown',reason='interrupted',finished_at=? WHERE task_id=? AND operation='query' AND outcome='started' AND token<>?",
      ).bind(now, task.id, token),
    );
  try {
    await env.DB.batch(statements);
    return true;
  } catch (error) {
    if (turnTaken(error)) return false;
    const currentTask = await loadTask(env, task.id);
    const currentMerchant = await createDb(env.DB)
      .select()
      .from(merchants)
      .where(eq(merchants.id, merchant.id))
      .get();
    if (
      currentTask?.recoveryVersion !== task.recoveryVersion ||
      (currentMerchant?.leaseToken && currentMerchant.leaseToken !== token) ||
      (!beside &&
        currentMerchant?.activeTaskId &&
        currentMerchant.activeTaskId !== task.id)
    )
      return false;
    if (isOrdinaryPayment(task) && operation === "send") {
      const currentDecision = await realSendDecision(env, task);
      if (
        !currentDecision.allowed ||
        currentDecision.source !== task.source ||
        ((decision.source === "claim" || decision.source === "withdrawal") &&
          (currentDecision.source === "claim" ||
            currentDecision.source === "withdrawal") &&
          currentDecision.controlsVersion !== decision.controlsVersion) ||
        currentMerchant?.credentialVersion !== credentialVersion ||
        currentMerchant?.clientId !== sendTask.clientId ||
        !(await credentialPassed(
          env,
          merchant.id,
          credentialVersion,
          sendTask.clientId,
        ))
      )
        return false;
    }
    throw error;
  }
}

/** SQL: `what` of payment `b` (its id bound), back from aside; else null. */
const backInLine = (what: string) =>
  `(SELECT ${what} FROM payment_tasks b WHERE b.id=? AND b.status='reconciling' AND b.set_aside_at IS NULL)`;

async function finishAttempt(
  env: ApiBindings,
  merchant: MerchantRow,
  task: PaymentTaskRow,
  operation: Operation,
  token: string,
  attemptId: string,
  credentialVersion: number,
  attemptStartedAt: number,
  result: AdapterResult,
  requestTask: PaymentTaskRow,
  beside: boolean,
) {
  const now = Date.now();
  let status: PaymentTaskRow["status"] = "reconciling";
  let reason: string =
    "reason" in result ? (result.reason ?? "unknown") : "unknown";
  let unknown = operation === "send" ? true : task.unknownOutcome;
  let externalOrderId = task.externalOrderId;
  let observedAt = task.orderObservedAt;
  let orderEvidence = task.orderEvidence;
  let acknowledgedAt = task.sendAcknowledgedAt;
  let sendBlock = task.sendBlockReason;
  let nextSend = task.nextSendAt;
  const countsAnew = lookupsCountAnew(task, operation);
  let nextQuery =
    now +
    (countsAnew
      ? backoff(1)
      : queryWait(task, task.queryBackoffCount + 1, now, beside));
  let queryRetryAfter = task.queryRetryAfterAt;
  let nextAction: PaymentTaskRow["nextAction"] = "query";
  let outcome = "unknown";
  let sendBackoff = task.sendBackoffCount;
  let queryBackoff = countsAnew ? 0 : task.queryBackoffCount;
  /** 400 in unknown words: when it is sent again; undefined for the rest. */
  let refusalRetryAt: number | null | undefined;
  /** To be sent again at `nextSend`, looked up until then (not_found). */
  let waitsToSend = false;
  const noOrderEvidence =
    operation === "send" &&
    result.noOrderEvidence === "protocol_rejection_v1" &&
    (result.kind === "waiting" || result.kind === "rejected")
      ? result.noOrderEvidence
      : null;
  if (operation === "send") {
    sendBackoff++;
    nextSend = now + backoff(sendBackoff, "send");
    if (
      result.kind === "sent" &&
      ensureEvidenceMatchesTask(requestTask, result.evidence, "send")
    ) {
      observedAt ??= now;
      orderEvidence ??= "receipt";
      externalOrderId ??= result.evidence.externalOrderId ?? null;
      acknowledgedAt ??= now;
      sendBlock = "order_observed";
      reason = "unknown";
      outcome = "succeeded";
      nextSend = null;
      // However long it waited in the line before (queryWait).
      nextQuery = now + ACKNOWLEDGED_LOOKUP_MS;
    } else if (result.kind === "duplicate") {
      observedAt ??= now;
      orderEvidence ??= "duplicate";
      sendBlock = "order_observed";
      nextSend = null;
    } else if (result.kind === "waiting") {
      unknown = task.unknownOutcome;
      status = unknown ? "reconciling" : "waiting";
      sendBlock = result.reason;
      if (noOrderEvidence) outcome = "rejected";
      nextSend =
        result.reason === "funds"
          ? now + Math.max(300_000, backoff(sendBackoff, "send"))
          : result.reason === "quota"
            ? Math.max(
                quotaResumeOf(merchant, now),
                now + backoff(sendBackoff, "send"),
              )
            : null;
    } else if (result.kind === "throttled") {
      sendBlock = "throttled";
      nextSend =
        now +
        Math.max(result.retryAfterMs ?? 30_000, backoff(sendBackoff, "send"));
    } else if (result.kind === "rejected") {
      unknown = task.unknownOutcome;
      // A 转出 Credit refused for good, with no order made: 未发出, and its
      // 🐟 go back in this same batch (no one is asked to resend it).
      status = unknown
        ? "reconciling"
        : task.source === "withdrawal" && noOrderEvidence && !hasOrder(task)
          ? "failed"
          : "attention";
      sendBlock = result.reason;
      nextSend = null;
      outcome = "rejected";
    } else if (
      result.kind === "conflict" ||
      result.kind === "confirmed" ||
      result.kind === "sent"
    ) {
      status = "attention";
      reason = "conflict";
      sendBlock = "conflict";
      observedAt ??= now;
      orderEvidence ??= "receipt";
      nextSend = null;
      outcome = "rejected";
    } else if (!temporaryQueryFailure(result)) {
      // Unknown 400, invalid responses and redirects are not automatic retry authority.
      sendBlock = result.reason ?? "unknown";
      nextSend = null;
    }
  } else {
    queryBackoff++;
    if (
      result.kind === "confirmed" &&
      ensureEvidenceMatchesTask(requestTask, result.evidence, "query")
    ) {
      status = "confirmed";
      reason = "";
      unknown = false;
      externalOrderId ??= result.evidence.externalOrderId ?? null;
      observedAt ??= now;
      orderEvidence ??= "query";
      nextAction = "none";
      sendBlock = null;
      nextSend = null;
      nextQuery = now;
      queryRetryAfter = null;
      queryBackoff = 0;
      outcome = "succeeded";
    } else if (
      result.kind === "unconfirmed" &&
      ensureQueryEvidenceMatchesTask(requestTask, result.evidence)
    ) {
      unknown = true;
      observedAt ??= now;
      orderEvidence ??= "query";
      externalOrderId ??= result.evidence.externalOrderId ?? null;
      sendBlock = "order_observed";
      nextSend = null;
    } else if (
      result.kind === "conflict" ||
      result.kind === "confirmed" ||
      result.kind === "unconfirmed"
    ) {
      unknown = true;
      observedAt ??= now;
      orderEvidence ??= "query";
      status = "attention";
      reason = "conflict";
      sendBlock = "conflict";
      nextSend = null;
      outcome = "rejected";
    } else if (result.kind === "throttled") {
      queryRetryAfter = now + (result.retryAfterMs ?? 30_000);
      nextQuery = Math.max(nextQuery, queryRetryAfter);
    } else if (
      result.kind === "not_found" &&
      unknown &&
      (await refusedWithNoOrder(env, task))
    ) {
      // Stopped, as one refused at its first send is.
      status = "attention";
      reason = task.sendBlockReason ?? reason;
      unknown = false;
      nextSend = null;
    } else if (result.kind === "not_found" || temporaryQueryFailure(result)) {
      if (
        sendBlock === "funds" ||
        sendBlock === "quota" ||
        sendBlock === "throttled"
      ) {
        if (nextSend !== null && nextSend <= now) sendBlock = null;
      } else if (
        sendBlock === "credentials" &&
        result.kind === "not_found" &&
        (await neverReachedCredit(env, task.id))
      ) {
        // Every send of it stopped before going out, its key unread (an
        // attempt written down that way before SECRET_RETRY_MS). No order
        // can be there, and none was found: the same 业务号, as at first.
        sendBlock = null;
        nextSend = now;
      } else if (sendBlock === "credentials") {
        const previous = await env.DB.prepare(
          "SELECT credential_version,finished_at FROM payment_attempts WHERE task_id=? AND purpose='recovery' AND operation='send' ORDER BY started_at DESC,id DESC LIMIT 1",
        )
          .bind(task.id)
          .first<{ credential_version: number; finished_at: number | null }>();
        const current = await env.DB.prepare(
          "SELECT verification_status,verification_checked_at FROM merchant_credentials WHERE merchant_id=? AND version=?",
        )
          .bind(merchant.id, credentialVersion)
          .first<{
            verification_status: string;
            verification_checked_at: number | null;
          }>();
        if (
          previous &&
          current?.verification_status === "passed" &&
          (credentialVersion > previous.credential_version ||
            (isOrdinaryPayment(task) &&
              credentialVersion === previous.credential_version &&
              current.verification_checked_at !== null &&
              previous.finished_at !== null &&
              current.verification_checked_at >= previous.finished_at))
        ) {
          sendBlock = null;
          nextSend = now + backoff(sendBackoff, "send");
        }
      } else if (
        sendBlock === "http" &&
        result.kind === "not_found" &&
        isOrdinaryPayment(task)
      ) {
        // Refused in unknown words, and still no order: the same 业务号
        // again, at its time (UNKNOWN_REFUSAL_RETRY_MS).
        const at = await unknownRefusalRetryAt(env, task.id);
        refusalRetryAt = at;
        if (at !== null && at <= now) sendBlock = null;
        else if (at !== null) nextQuery = Math.min(nextQuery, at);
      }
      const goesAgain = async () =>
        (await permitsRecoverySend(env, task, now)) &&
        !hasOrder(task) &&
        observedAt === null &&
        sendBlock === null &&
        (await credentialPassed(env, merchant.id, merchant.credentialVersion));
      if (
        isOrdinaryPayment(task) &&
        !beside &&
        nextSend !== null &&
        nextSend - now > ASIDE_RESEND_MS &&
        (result.kind !== "not_found" || !(await roomAside(env, merchant.id)))
      ) {
        // Long until it goes again, and the line waits: Credit did not
        // answer, or as many stand aside as may. Asked again meanwhile, so
        // that the payments behind go on as soon as it can stand aside.
        nextQuery = Math.min(nextQuery, nextSend);
        waitsToSend = result.kind === "not_found" && (await goesAgain());
      } else if (await goesAgain()) {
        nextAction = "send";
        nextSend = Math.max(
          nextSend ?? now + backoff(sendBackoff, "send"),
          now,
        );
      }
    }
  }
  if (status === "failed") nextAction = "none";
  // Stopped by the daily limit or the paying account's funds with nothing
  // sent: there is nothing to look up before its next send (for the limit,
  // once the day turns), so it sleeps until then, still saying why. A lookup
  // in between would only find no order and say that instead.
  if (
    !unknown &&
    (sendBlock === "quota" || sendBlock === "funds") &&
    nextSend !== null &&
    nextSend > now
  ) {
    status = "waiting";
    reason = sendBlock;
    nextQuery = Math.max(nextQuery, nextSend);
  }
  const retryAfterAt =
    result.retryAfterMs !== undefined
      ? now + result.retryAfterMs
      : result.kind === "throttled"
        ? now + 30_000
        : null;
  if (status !== "confirmed" && retryAfterAt !== null) {
    queryRetryAfter = Math.max(task.queryRetryAfterAt ?? 0, retryAfterAt);
    nextQuery = Math.max(nextQuery, queryRetryAfter);
    // A lookup put off leaves the next send where it was: it waits for one
    // Credit answers anyway, and a time moved on with each of them would say
    // for ever that it is about to go (goesAgainByItselfSql).
    if (nextSend !== null && (operation === "send" || nextAction === "send"))
      nextSend = Math.max(nextSend, queryRetryAfter);
  }
  const nextRunAt =
    nextAction === "send"
      ? (nextSend ?? nextQuery)
      : Math.max(nextQuery, queryRetryAfter ?? 0);
  const cipher = await diagnostic(env, task.id, attemptId, result);
  // Refused by the day's limit with no order made (Credit's refusal on
  // record, or a lookup since that found none): it waits for the day to
  // turn by itself, and the merchant goes on with smaller ones (quota.ts).
  const refusedForQuota =
    operation === "send" &&
    result.kind === "waiting" &&
    result.reason === "quota" &&
    noOrderEvidence !== null;
  const quotaHeld =
    !unknown &&
    status === "waiting" &&
    reason === "quota" &&
    (refusedForQuota || (operation === "query" && result.kind === "not_found"));
  const retain =
    !quotaHeld &&
    status !== "confirmed" &&
    status !== "failed" &&
    (unknown || status !== "attention");
  // Standing aside (aside.ts): from a lookup Credit answered with no such
  // order, through every later one beside the line that leaves it unknown.
  const aside =
    operation === "query" &&
    status === "reconciling" &&
    unknown &&
    isOrdinaryPayment(task) &&
    (beside ||
      (result.kind === "not_found" &&
        !hasOrder(task) &&
        observedAt === null &&
        orderEvidence === null &&
        mayStandAside(
          sendBlock,
          nextAction === "send" || waitsToSend
            ? nextSend
            : sendBlock !== null
              ? (refusalRetryAt ?? nextSend)
              : // Kept back for now with every other (暂停付款, the key not
                // checked), or for good: made for an app it no longer has.
                requestTask.clientId === merchant.clientId
                ? now
                : null,
          now,
        )));
  const back =
    aside && !beside ? await toChangePlaces(env, merchant, now) : null;
  const rejectedCredentials =
    (result.kind === "waiting" && result.reason === "credentials") ||
    (result.kind === "unknown" &&
      result.reason === "credentials" &&
      result.httpStatus !== undefined);
  const saved = await env.DB.batch([
    // First, which makes the room this one then takes (setAsideSql).
    ...(back
      ? [
          env.DB.prepare(
            `UPDATE payment_tasks SET set_aside_at=NULL,updated_at=? WHERE id=? AND recovery_version=? AND status='reconciling' AND set_aside_at IS NOT NULL
              AND EXISTS(SELECT 1 FROM merchants WHERE id=? AND lease_token=?)`,
          ).bind(now, back.id, back.recoveryVersion, merchant.id, token),
        ]
      : []),
    env.DB.prepare(`UPDATE payment_tasks SET amount_minor=CASE WHEN recovery_version=? THEN amount_minor ELSE NULL END,status=?,reason=?,unknown_outcome=?,external_order_id=?,send_acknowledged_at=?,order_observed_at=?,order_evidence=?,send_block_reason=?,next_action=?,next_send_at=?,next_query_at=?,query_retry_after_at=?,send_backoff_count=?,query_backoff_count=?,queried_send_count=?,queried_recovery_version=?,next_run_at=?,set_aside_at=${setAsideSql},updated_at=?,confirmed_at=?
      WHERE id=? AND EXISTS(SELECT 1 FROM merchants WHERE id=? AND lease_token=?)`).bind(
      task.recoveryVersion + 1,
      status,
      reason || null,
      Number(unknown),
      externalOrderId,
      acknowledgedAt,
      observedAt,
      orderEvidence,
      sendBlock,
      nextAction,
      nextSend,
      status === "confirmed" ? null : nextQuery,
      queryRetryAfter,
      sendBackoff,
      queryBackoff,
      operation === "query" ? task.attemptCount : null,
      operation === "query" ? task.recoveryVersion + 1 : null,
      nextRunAt,
      Number(aside),
      now,
      now,
      status === "confirmed" ? now : null,
      task.id,
      merchant.id,
      token,
    ),
    ...(rejectedCredentials
      ? [
          credentialRejectionStatement(
            env,
            merchant.id,
            credentialVersion,
            attemptStartedAt,
            token,
            now,
            result.httpStatus,
          ),
        ]
      : []),
    env.DB.prepare(
      "UPDATE payment_attempts SET outcome=?,reason=?,http_status=?,diagnostic_ciphertext=?,no_order_evidence=?,finished_at=? WHERE id=? AND EXISTS(SELECT 1 FROM merchants WHERE id=? AND lease_token=?)",
    ).bind(
      outcome,
      reason || null,
      result.httpStatus ?? null,
      cipher,
      noOrderEvidence,
      now,
      attemptId,
      merchant.id,
      token,
    ),
    ...(refusedForQuota && nextSend !== null
      ? [
          quotaRefusalStatement(
            env,
            merchant.id,
            token,
            task.amountMinor,
            nextSend,
            now,
          ),
        ]
      : []),
    beside
      ? // Where the merchant is stays as it was, but for one with an order
        // that does not match: it holds the line, unless another does already.
        env.DB.prepare(
          `UPDATE merchants SET lease_token=NULL,lease_until=NULL${retain && !aside ? ",paused_reason=CASE WHEN active_task_id IS NULL THEN ?3 ELSE paused_reason END,active_task_id=COALESCE(active_task_id,?4),updated_at=?5" : ""}
            WHERE id=?1 AND lease_token=?2`,
        ).bind(
          merchant.id,
          token,
          ...(retain && !aside ? [reason || "unknown", task.id, now] : []),
        )
      : env.DB.prepare(
          `UPDATE merchants SET active_task_id=CASE WHEN ${standsAsideSql} THEN ${backInLine("b.id")} ELSE ? END,lease_token=NULL,lease_until=NULL,
            paused_reason=CASE WHEN ${standsAsideSql} THEN ${backInLine("COALESCE(b.reason,'unknown')")} ELSE ? END,updated_at=? WHERE id=? AND lease_token=?`,
        ).bind(
          task.id,
          back?.id ?? null,
          retain ? task.id : null,
          task.id,
          back?.id ?? null,
          retain ? reason || "unknown" : null,
          now,
          merchant.id,
          token,
        ),
    // A 转出's own end, with its payment's (balance/withdrawal-settlement.ts).
    ...(task.source === "withdrawal"
      ? withdrawalSettlementStatements(env, task.id, now)
      : []),
  ]);
  const written = saved[back ? 1 : 0]?.meta.changes;
  // 转入🐟额's, in a batch of its own (convert.ts).
  if (
    written &&
    task.conversionId &&
    (status === "confirmed" || status === "failed")
  )
    await settleConversionQuietly(env, task.id);
  if (written)
    console.info(
      JSON.stringify({
        event: "ldc_payment_attempt",
        taskId: task.id,
        merchantId: merchant.id,
        mode: "real",
        operation,
        purpose: "recovery",
        credentialVersion,
        outcome,
        status,
        reason: reason || null,
        httpStatus: result.httpStatus ?? null,
      }),
    );
}

async function runProbe(
  env: ApiBindings,
  merchant: MerchantRow,
  task: PaymentTaskRow,
  probe: ProbeRow,
  adapter: PaymentAdapter,
): Promise<CycleResult> {
  const now = Date.now();
  const due = await probeDue(env, task, probe);
  if (due === null || due > now) return { processed: false, nextRunAt: due };
  const correction = await loadPaymentUsernameCorrection(env, task.id);
  const sendTask = await effectivePaymentTask(env, task, correction);
  if (
    task.externalOrderId !== probe.baselineExternalOrderId ||
    probe.parameterDigest !== (await paymentParameterDigest(sendTask))
  )
    throw new Error("Payment probe identity mismatch");
  if (
    probe.permitConsumedAt !== null &&
    now >= probe.permitConsumedAt + PROBE_WINDOW_MS
  ) {
    await env.DB.batch([
      env.DB.prepare(
        "UPDATE payment_duplicate_probes SET status='inconclusive',reason='probe_inconclusive',updated_at=? WHERE task_id=? AND status NOT IN ('passed','conflict','inconclusive') AND permit_consumed_at=?",
      ).bind(now, task.id, probe.permitConsumedAt),
      env.DB.prepare(
        "UPDATE merchants SET active_task_id=?,paused_reason=?,updated_at=? WHERE id=? AND lease_token IS NULL AND (active_task_id IS NULL OR active_task_id=?)",
      ).bind(
        probe.backendVerifiedAt === null ? task.id : null,
        probe.backendVerifiedAt === null ? "probe_inconclusive" : null,
        now,
        merchant.id,
        task.id,
      ),
    ]);
    return { processed: true, nextRunAt: null };
  }
  const operation: Operation =
    probe.permitConsumedAt === null ? "send" : "query";
  const ctx = await context(env, merchant, task, operation);
  if (
    operation === "send" &&
    !(await credentialPassed(env, merchant.id, ctx.credentialVersion))
  )
    throw new Error("REAL_LDC_CREDENTIALS_NOT_VERIFIED");
  if (operation === "send" && ctx.clientSecret === undefined) {
    console.error(
      JSON.stringify({
        event: "ldc_payment_secret_unavailable",
        taskId: task.id,
        merchantId: merchant.id,
        operation,
      }),
    );
    return { processed: false, nextRunAt: now + SECRET_RETRY_MS };
  }
  const token = crypto.randomUUID();
  const attemptId = crypto.randomUUID();
  const grant = await usablePaymentRetryGrant(env, task, now, true);
  if (operation === "send" && !grant.allowed)
    return { processed: false, nextRunAt: null };
  const snapshot = correctionSnapshotGuard(task.id, correction);
  const correctedReceiptGuard = correction
    ? "AND EXISTS(SELECT 1 FROM payment_attempts a WHERE a.task_id=payment_duplicate_probes.task_id AND a.operation='send' AND a.purpose='recovery' AND a.outcome='succeeded' AND a.finished_at=? AND a.recipient_username=? AND a.parameter_digest=?)"
    : "";
  try {
    await env.DB.batch([
      leaseStatement(env, merchant, task, token, now),
      env.DB.prepare(`UPDATE payment_duplicate_probes SET parameter_digest=CASE WHEN status=? AND query_count=? AND permit_consumed_at IS ? AND parameter_digest=?
        ${operation === "send" ? `AND EXISTS(SELECT 1 FROM payment_retry_grants g WHERE g.task_id=payment_duplicate_probes.task_id AND g.revoked_at IS NULL AND g.expires_at>? AND COALESCE((SELECT corrected_parameter_digest FROM payment_username_corrections WHERE task_id=g.task_id),g.parameter_digest)=payment_duplicate_probes.parameter_digest) AND EXISTS(SELECT 1 FROM merchants m JOIN merchant_credentials c ON c.merchant_id=m.id AND c.version=m.credential_version WHERE m.id=? AND m.credential_version=? AND c.verification_status='passed') ${snapshot.sql} ${correctedReceiptGuard}` : ""}
        THEN parameter_digest ELSE NULL END,status=?,permit_consumed_at=COALESCE(permit_consumed_at,?),query_count=query_count+?,updated_at=? WHERE task_id=?`).bind(
        probe.status,
        probe.queryCount,
        probe.permitConsumedAt,
        probe.parameterDigest,
        ...(operation === "send"
          ? [now, merchant.id, ctx.credentialVersion, ...snapshot.values]
          : []),
        ...(operation === "send" && correction
          ? [
              task.sendAcknowledgedAt,
              correction.correctedUsername,
              correction.correctedParameterDigest,
            ]
          : []),
        operation === "send" ? "sending" : "reconciling",
        now,
        Number(operation === "query"),
        now,
        task.id,
      ),
      env.DB.prepare(
        "INSERT INTO payment_attempts(id,task_id,token,operation,purpose,outcome,credential_version,started_at,recipient_username,parameter_digest,client_id,identity_correction_version) VALUES(?,?,?,?,'probe','started',?,?,?,?,?,0)",
      ).bind(
        attemptId,
        task.id,
        token,
        operation,
        ctx.credentialVersion,
        now,
        operation === "send" ? sendTask.recipientUsername : null,
        operation === "send" ? probe.parameterDigest : null,
        task.clientId,
      ),
    ]);
  } catch (error) {
    const current = await loadProbe(env, task.id);
    if (
      current?.status !== probe.status ||
      current?.queryCount !== probe.queryCount ||
      current?.permitConsumedAt !== probe.permitConsumedAt
    )
      return {
        processed: false,
        nextRunAt: await realMerchantNextDue(env, merchant.id),
      };
    const currentMerchant = await createDb(env.DB)
      .select()
      .from(merchants)
      .where(eq(merchants.id, merchant.id))
      .get();
    if (currentMerchant?.leaseToken && currentMerchant.leaseToken !== token)
      return { processed: false, nextRunAt: currentMerchant.leaseUntil };
    throw error;
  }
  let result: AdapterResult;
  try {
    result = await adapter[operation](
      operation === "send" ? sendTask : task,
      ctx,
    );
  } catch {
    result = { kind: "unknown", reason: "network" };
  }
  const finishedAt = Date.now();
  let protocol = probe.protocolVerifiedAt;
  const backend = probe.backendVerifiedAt;
  let status: ProbeRow["status"] = "reconciling";
  let reason: string =
    "reason" in result ? (result.reason ?? "unknown") : "unknown";
  let outcome = "unknown";
  if (
    operation === "send" &&
    (result.kind === "duplicate" ||
      (result.kind === "sent" &&
        ensureEvidenceMatchesTask(task, result.evidence, "send")))
  ) {
    reason = result.kind === "duplicate" ? "probe_duplicate" : "probe_receipt";
    outcome = "succeeded";
  } else if (
    operation === "query" &&
    result.kind === "confirmed" &&
    ensureEvidenceMatchesTask(task, result.evidence, "query")
  ) {
    const sendEvidence = await env.DB.prepare(
      "SELECT id FROM payment_attempts WHERE task_id=? AND purpose='probe' AND operation='send' AND outcome='succeeded' AND reason IN ('probe_duplicate','probe_receipt') AND finished_at IS NOT NULL LIMIT 1",
    )
      .bind(task.id)
      .first();
    if (sendEvidence) protocol ??= finishedAt;
    reason =
      protocol === null
        ? "probe_protocol_unverified"
        : "probe_backend_evidence_required";
    status = "awaiting_evidence";
    outcome = "succeeded";
  } else if (
    result.kind === "conflict" ||
    (result.kind === "sent" &&
      !ensureEvidenceMatchesTask(task, result.evidence, "send")) ||
    (result.kind === "confirmed" &&
      !ensureEvidenceMatchesTask(task, result.evidence, "query")) ||
    (result.kind === "unconfirmed" &&
      !ensureQueryEvidenceMatchesTask(task, result.evidence))
  ) {
    status = "conflict";
    reason = "conflict";
    outcome = "rejected";
  }
  const deadline = (probe.permitConsumedAt ?? now) + PROBE_WINDOW_MS;
  const retryAfterAt =
    result.retryAfterMs !== undefined
      ? finishedAt + result.retryAfterMs
      : result.kind === "throttled"
        ? finishedAt + 30_000
        : null;
  const nextRunAt =
    status === "awaiting_evidence"
      ? deadline
      : Math.min(
          deadline,
          Math.max(
            finishedAt + backoff(probe.queryCount + 1),
            task.queryRetryAfterAt ?? 0,
            retryAfterAt ?? 0,
          ),
        );
  const retain = true;
  const cipher = await diagnostic(env, task.id, attemptId, result);
  const saved = await env.DB.batch([
    env.DB.prepare(
      "UPDATE payment_duplicate_probes SET status=?,reason=?,http_status=?,protocol_verified_at=?,backend_verified_at=?,next_run_at=?,updated_at=? WHERE task_id=? AND EXISTS(SELECT 1 FROM merchants WHERE id=? AND lease_token=?)",
    ).bind(
      status,
      reason || null,
      result.httpStatus ?? null,
      protocol,
      backend,
      nextRunAt,
      finishedAt,
      task.id,
      merchant.id,
      token,
    ),
    env.DB.prepare(
      "UPDATE payment_tasks SET query_retry_after_at=CASE WHEN ? IS NOT NULL THEN MAX(COALESCE(query_retry_after_at,0),?) ELSE query_retry_after_at END WHERE id=? AND EXISTS(SELECT 1 FROM merchants WHERE id=? AND lease_token=?)",
    ).bind(retryAfterAt, retryAfterAt, task.id, merchant.id, token),
    env.DB.prepare(
      "UPDATE payment_attempts SET outcome=?,reason=?,http_status=?,diagnostic_ciphertext=?,finished_at=? WHERE id=? AND EXISTS(SELECT 1 FROM merchants WHERE id=? AND lease_token=?)",
    ).bind(
      outcome,
      reason || null,
      result.httpStatus ?? null,
      cipher,
      finishedAt,
      attemptId,
      merchant.id,
      token,
    ),
    env.DB.prepare(
      "UPDATE merchants SET active_task_id=?,lease_token=NULL,lease_until=NULL,paused_reason=?,updated_at=? WHERE id=? AND lease_token=?",
    ).bind(
      retain ? task.id : null,
      retain ? reason : null,
      finishedAt,
      merchant.id,
      token,
    ),
  ]);
  if (saved[0]?.meta.changes)
    console.info(
      JSON.stringify({
        event: "ldc_payment_probe",
        taskId: task.id,
        merchantId: merchant.id,
        operation,
        purpose: "probe",
        credentialVersion: ctx.credentialVersion,
        outcome,
        status,
        reason: reason || null,
        httpStatus: result.httpStatus ?? null,
      }),
    );
  return {
    processed: true,
    nextRunAt: await realMerchantNextDue(env, merchant.id),
  };
}

export async function runRealMerchantCycle(
  env: ApiBindings,
  merchantId: string,
  adapter: PaymentAdapter,
): Promise<CycleResult> {
  const now = Date.now();
  let merchant = await createDb(env.DB)
    .select()
    .from(merchants)
    .where(eq(merchants.id, merchantId))
    .get();
  if (merchant?.mode !== "real" || adapter.mode !== "real")
    throw new Error("Payment mode mismatch");
  if (merchant.leaseUntil && merchant.leaseUntil > now)
    return { processed: false, nextRunAt: merchant.leaseUntil };
  await recoverExpiredLease(env, merchant, now);
  merchant = await createDb(env.DB)
    .select()
    .from(merchants)
    .where(eq(merchants.id, merchantId))
    .get();
  if (!merchant) return { processed: false, nextRunAt: null };
  await synchronizeMerchantPaymentIdentities(env, merchant);
  const task = await nextTask(env, merchant, now);
  if (!task)
    return {
      processed: false,
      nextRunAt: await realMerchantNextDue(env, merchantId),
    };
  if (
    task.merchantId !== merchantId ||
    !(await merchantOwnsClientId(env, merchantId, task.clientId)) ||
    task.mode !== "real"
  )
    throw new Error("Payment identity mismatch");
  if (task.status === "confirmed") {
    const probe = await loadProbe(env, task.id);
    if (probe?.status === "passed" && merchant.activeTaskId === task.id) {
      await env.DB.prepare(
        "UPDATE merchants SET active_task_id=NULL,paused_reason=NULL WHERE id=? AND active_task_id=? AND lease_token IS NULL",
      )
        .bind(merchant.id, task.id)
        .run();
      return { processed: false, nextRunAt: null };
    }
    return probe
      ? runProbe(env, merchant, task, probe, adapter)
      : { processed: false, nextRunAt: null };
  }
  if (task.status === "failed" && merchant.activeTaskId === task.id) {
    // Ended by hand, and the merchant left at it: the API before 0104 does
    // so when a lookup beside the line has the turn at that moment.
    await env.DB.prepare(
      `UPDATE merchants SET active_task_id=NULL,paused_reason=NULL WHERE id=? AND active_task_id=?
        AND EXISTS(SELECT 1 FROM payment_tasks p WHERE p.id=merchants.active_task_id AND p.status='failed')`,
    )
      .bind(merchant.id, task.id)
      .run();
    return {
      processed: false,
      nextRunAt: await realMerchantNextDue(env, merchantId),
    };
  }
  const selected = await operationForTask(
    env,
    task,
    now,
    onlyLookedUp(merchant, task, now),
  );
  if (!selected || selected.due > now)
    return {
      processed: false,
      nextRunAt: await realMerchantNextDue(env, merchantId),
    };
  if (isOrdinaryPayment(task)) {
    const decision =
      selected.operation === "send"
        ? await realSendDecision(env, task)
        : await realQueryDecision(env, task);
    if (!decision.allowed)
      return {
        processed: false,
        nextRunAt: await realMerchantNextDue(env, merchantId),
      };
    if (
      selected.operation === "send" &&
      task.firstSendAt === null &&
      !(await credentialPassed(env, merchant.id, merchant.credentialVersion))
    ) {
      const waited = await env.DB.prepare(
        `UPDATE payment_tasks SET status='waiting',reason='credentials',next_run_at=?,updated_at=?
         WHERE id=? AND first_send_at IS NULL AND attempt_count=0 AND recovery_version=?
         AND status IN ('pending','waiting') AND NOT EXISTS(SELECT 1 FROM merchants m JOIN merchant_credentials c ON c.merchant_id=m.id AND c.version=m.credential_version WHERE m.id=payment_tasks.merchant_id AND c.verification_status='passed')`,
      )
        .bind(now + 300_000, now, task.id, task.recoveryVersion)
        .run();
      return {
        processed: false,
        nextRunAt: await realMerchantNextDue(env, merchantId),
        ...(waited.meta.changes &&
        (task.status !== "waiting" || task.reason !== "credentials")
          ? { moved: task.id }
          : {}),
      };
    }
  }
  const effective = await effectiveClaimPaymentTask(env, task);
  const correction =
    selected.operation === "send"
      ? await loadPaymentUsernameCorrection(env, task.id)
      : null;
  const sendTask =
    selected.operation === "send"
      ? await effectivePaymentTask(env, task, correction)
      : effective;
  const ctx = await context(env, merchant, sendTask, selected.operation);
  // A send only: a lookup without its key is one more lookup that found
  // nothing, and makes no order.
  if (
    selected.operation === "send" &&
    isOrdinaryPayment(task) &&
    ctx.clientSecret === undefined
  ) {
    console.error(
      JSON.stringify({
        event: "ldc_payment_secret_unavailable",
        taskId: task.id,
        merchantId,
        operation: selected.operation,
      }),
    );
    return { processed: false, nextRunAt: now + SECRET_RETRY_MS };
  }
  const token = crypto.randomUUID();
  const attemptId = crypto.randomUUID();
  // An active one may still say it stands aside: the API before 0104, gone
  // back to, sends one again without a word there.
  const beside =
    selected.operation === "query" &&
    task.setAsideAt !== null &&
    merchant.activeTaskId !== task.id;
  if (
    !(await beginAttempt(
      env,
      merchant,
      task,
      selected.operation,
      token,
      attemptId,
      ctx.credentialVersion,
      now,
      correction,
      sendTask,
      beside,
    ))
  )
    return {
      processed: false,
      nextRunAt: await realMerchantNextDue(env, merchantId),
    };
  let result: AdapterResult;
  try {
    result = await adapter[selected.operation](sendTask, ctx);
  } catch {
    result = { kind: "unknown", reason: "network" };
  }
  await finishAttempt(
    env,
    merchant,
    task,
    selected.operation,
    token,
    attemptId,
    ctx.credentialVersion,
    now,
    result,
    sendTask,
    beside,
  );
  const after = await env.DB.prepare(
    "SELECT status,reason FROM payment_tasks WHERE id=?",
  )
    .bind(task.id)
    .first<{ status: string; reason: string | null }>();
  // Credit took it, and the lookup that confirms it is half a second off:
  // its page is told with that lookup, however it ends. 结果核对中 (“还不确定
  // 这笔奖励有没有发出”) for one second worried people about nothing.
  const taken = selected.operation === "send" && result.kind === "sent";
  const lookedUp =
    selected.operation === "query" &&
    task.sendAcknowledgedAt !== null &&
    task.queryBackoffCount <= 1;
  const changed =
    after && (after.status !== task.status || after.reason !== task.reason);
  return {
    processed: true,
    nextRunAt: await realMerchantNextDue(env, merchantId),
    ...((taken ? after?.status !== "reconciling" : lookedUp || changed)
      ? { moved: task.id }
      : {}),
  };
}
