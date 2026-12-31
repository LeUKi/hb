import { ADMIN_DIAGNOSTIC_THRESHOLDS, type AdminOverview } from "@hb/contracts";
import { LEDGER_KEPT_SQL, ledgerTrouble } from "../balance/admin-ledger";
import type { ApiBindings } from "../env";
import {
  allowsRealClaim,
  allowsRealOpening,
  allowsRealSending,
  controlsOf,
  platformControlsStatement,
} from "../runtime/controls";
import {
  ADMIN_RUNTIME_BLOCKERS,
  adminJobRun,
  type MaintenanceRow,
} from "./diagnostics";
import { LINE_STATES_SQL } from "./merchant-stops";
import { PAUSE_SQL, sendControlOf } from "./payment-pause";
import { asInt } from "./query";
import {
  adminWaitingRead,
  paymentOverdueBefore,
  paymentOverdueSql,
} from "./waiting";

/** How long a new 需求 is told of here. */
const NEW_REQUEST_MS = 7 * 86_400_000;

/**
 * What 概览 reads every 30 s beside `waiting`. Each goes through open rows
 * only, by an index that holds nothing else (exported for the test that
 * keeps it so): a payment that is over, a 红包 or a person costs it nothing.
 * What counts a whole table is admin/days.ts's, read far less often.
 */
export const OVERVIEW_QUERIES = {
  /**
   * The payments still in line, from the index of just those, and what
   * holds their merchants, which is not what one standing aside waits for.
   * Bound: now, overdue before.
   */
  line: `SELECT COALESCE(SUM(q.payments),0) AS payments,
      COALESCE(SUM(q.overdue),0) AS overdue,MIN(q.overdueSince) AS overdueSince,
      COUNT(CASE WHEN q.waiting>0 AND m.funds_wait_since IS NOT NULL THEN 1 END) AS fundsMerchants,
      COALESCE(SUM(CASE WHEN m.funds_wait_since IS NOT NULL THEN q.waiting END),0) AS fundsPayments,
      MIN(CASE WHEN q.waiting>0 THEN m.funds_wait_since END) AS fundsSince,
      COUNT(CASE WHEN q.waiting>0 AND m.funds_wait_since IS NULL AND m.quota_until>?1 THEN 1 END) AS quotaMerchants,
      COALESCE(SUM(CASE WHEN m.funds_wait_since IS NULL AND m.quota_until>?1 THEN q.waiting END),0) AS quotaPayments
    FROM (SELECT p.merchant_id,COUNT(*) AS payments,
        COUNT(CASE WHEN p.set_aside_at IS NULL THEN 1 END) AS waiting,
        COUNT(CASE WHEN ${paymentOverdueSql("?2")} THEN 1 END) AS overdue,
        MIN(CASE WHEN ${paymentOverdueSql("?2")} THEN p.created_at END) AS overdueSince
      FROM payment_tasks p INDEXED BY payment_tasks_merchant_active_order_idx
      WHERE p.status IN ${LINE_STATES_SQL} GROUP BY p.merchant_id) q
    JOIN merchants m ON m.id=q.merchant_id`,
  attention:
    "SELECT COUNT(*) AS count FROM payment_tasks WHERE status='attention'",
  /** Bound: overdue before. */
  undelivered:
    "SELECT COUNT(*) AS count,MIN(created_at) AS since FROM payment_outbox WHERE delivered_at IS NULL AND created_at<=?",
  /** Bound: since when. */
  requests:
    "SELECT COUNT(*) AS count FROM roadmap_items WHERE status='request' AND created_at>=? AND hidden=0",
  platformKey: `SELECT c.verification_status AS status FROM merchants m
    JOIN merchant_credentials c ON c.merchant_id=m.id AND c.version=m.credential_version
    WHERE m.kind='platform' AND m.usage_status='current'`,
  /** 暂停付款 (payment-pause.ts), while nothing changed the switch since. */
  pause: PAUSE_SQL,
  ledger: LEDGER_KEPT_SQL,
  jobs: "SELECT job,started_at,finished_at,status,reason FROM maintenance_runs ORDER BY job",
};

function runtimeOf(
  env: ApiBindings,
  controls: ReturnType<typeof controlsOf>,
): Omit<AdminOverview["runtime"], "platformKeyFailed" | "sendControl"> {
  const live = [
    ...(env.APP_ENV === "production" ? [] : [ADMIN_RUNTIME_BLOCKERS.appEnv]),
    ...(env.LDC_NETWORK_MODE === "live"
      ? []
      : [ADMIN_RUNTIME_BLOCKERS.ldcNetworkMode]),
  ];
  const blockers = (stopped: string | undefined, by: string, on: boolean) => [
    ...live,
    ...(stopped === "true" ? [by] : []),
    ...(on ? [] : [ADMIN_RUNTIME_BLOCKERS.platformControl]),
  ];
  const timedDraw = env.LDC_TIMED_DRAW_ENABLED === "true";
  return {
    environment: env.APP_ENV ?? "unknown",
    realPayments: {
      allowed: allowsRealSending(env, controls),
      blockers: blockers(
        env.LDC_STOP_SENDS,
        ADMIN_RUNTIME_BLOCKERS.stopSends,
        controls.allowRealSend,
      ),
    },
    realActivityOpening: {
      allowed: allowsRealOpening(env, controls),
      blockers: blockers(
        env.LDC_STOP_NEW_OPENINGS,
        ADMIN_RUNTIME_BLOCKERS.stopOpenings,
        controls.allowRealOpen,
      ),
    },
    realClaims: {
      allowed: allowsRealClaim(env, controls),
      blockers: blockers(
        env.LDC_STOP_NEW_CLAIMS,
        ADMIN_RUNTIME_BLOCKERS.stopClaims,
        controls.allowRealClaim,
      ),
    },
    timedDraw: {
      allowed: timedDraw,
      blockers: timedDraw ? [] : [ADMIN_RUNTIME_BLOCKERS.timedDraw],
    },
  };
}

export async function overview(env: ApiBindings): Promise<AdminOverview> {
  const now = Date.now();
  const read = (sql: string, ...values: number[]) =>
    env.DB.prepare(sql).bind(...values);
  const [{ waiting, conversionsRefused }, batch] = await Promise.all([
    adminWaitingRead(env, now),
    env.DB.batch<Record<string, unknown>>([
      platformControlsStatement(env),
      read(OVERVIEW_QUERIES.line, now, paymentOverdueBefore(now)),
      read(OVERVIEW_QUERIES.attention),
      read(
        OVERVIEW_QUERIES.undelivered,
        now - ADMIN_DIAGNOSTIC_THRESHOLDS.outboxWaitMs - 1,
      ),
      read(OVERVIEW_QUERIES.requests, now - NEW_REQUEST_MS),
      read(OVERVIEW_QUERIES.platformKey),
      read(OVERVIEW_QUERIES.pause),
      read(OVERVIEW_QUERIES.ledger),
      // Last: the one read whole and not by its first row.
      read(OVERVIEW_QUERIES.jobs),
    ]),
  ]);
  const [controls, line, attention, undelivered, requests, key, pause, ledger] =
    batch.map((result) => result.results[0]);
  const time = (value: unknown) => (typeof value === "number" ? value : null);
  return {
    readAt: now,
    runtime: {
      ...runtimeOf(env, controlsOf(controls)),
      platformKeyFailed: key?.status === "rejected",
      sendControl: sendControlOf(controlsOf(controls), pause),
    },
    waiting,
    reminders: {
      overdue: { count: asInt(line?.overdue), since: time(line?.overdueSince) },
      undelivered: {
        count: asInt(undelivered?.count),
        since: time(undelivered?.since),
      },
      funds: {
        merchants: asInt(line?.fundsMerchants),
        payments: asInt(line?.fundsPayments),
        since: time(line?.fundsSince),
      },
      quota: {
        merchants: asInt(line?.quotaMerchants),
        payments: asInt(line?.quotaPayments),
      },
      conversionsRefused,
      requests: asInt(requests?.count),
    },
    openPayments: asInt(line?.payments) + asInt(attention?.count),
    ledger: ledgerTrouble(ledger),
    jobs: ((batch.at(-1)?.results ?? []) as MaintenanceRow[]).map((row) =>
      adminJobRun(row, now),
    ),
  };
}
