// The thresholds are the contracts', so the 站长's pages name the same ones
// (sweep 2026-11-21).
import {
  ADMIN_DIAGNOSTIC_THRESHOLDS,
  type AdminJobRun,
  type AdminJobState,
} from "@hb/contracts";
import {
  isUnfinished,
  JOB_FAILURE_KEPT_MS,
  parseJobReason,
} from "../runtime/job-reason";

export const ADMIN_RUNTIME_BLOCKERS = {
  appEnv: "APP_ENV",
  ldcNetworkMode: "LDC_NETWORK_MODE",
  stopOpenings: "LDC_STOP_NEW_OPENINGS",
  stopClaims: "LDC_STOP_NEW_CLAIMS",
  stopSends: "LDC_STOP_SENDS",
  platformControl: "PLATFORM_CONTROL",
  timedDraw: "LDC_TIMED_DRAW_ENABLED",
} as const;

type QueueDiagnostics = {
  observations: Array<{
    role?: string;
    status: string;
    metrics?: { backlogCount: number } | null;
  }>;
};

/** One row of maintenance_runs. */
export type MaintenanceRow = {
  job: string;
  started_at: number;
  finished_at: number | null;
  status: string;
  reason: string | null;
};

/**
 * How a job goes (AdminJobState): the state 概览 shows, and since when. No
 * run for too long comes first, whatever the last one came to: with the
 * timer stopped, one that happened to fail last is no trouble of its own.
 * One that failed is still failing while it runs again, and one that never
 * ends is told by what each new run writes down (job-reason.ts): its times
 * are the new run's, minutes old at most.
 */
export function maintenanceState(
  row: Omit<MaintenanceRow, "job">,
  now: number,
): { state: AdminJobState; since: number | null } {
  const { failure, failing, unfinishedSince } = parseJobReason(row.reason);
  const seen = row.finished_at ?? row.started_at;
  if (now - seen > ADMIN_DIAGNOSTIC_THRESHOLDS.maintenanceStaleMs)
    return { state: "late", since: seen };
  if (row.status === "failed" || (row.status === "running" && failing))
    return { state: "failed", since: failure?.at ?? seen };
  if (isUnfinished(row.reason, now))
    return { state: "unfinished", since: unfinishedSince };
  return { state: "ok", since: null };
}

/** The last sign of any job; no row until two have run. */
export const MAINTENANCE_SEEN_SQL =
  "SELECT MAX(COALESCE(finished_at,started_at)) AS seen FROM maintenance_runs HAVING COUNT(*)>1";

/**
 * The newest job late (maintenanceState) is all of them late: the timer
 * itself has stopped, since then.
 */
export const maintenanceStoppedSince = (
  seen: number | null | undefined,
  now: number,
) =>
  typeof seen === "number" &&
  now - seen > ADMIN_DIAGNOSTIC_THRESHOLDS.maintenanceStaleMs
    ? seen
    : null;

export function adminJobRun(row: MaintenanceRow, now: number): AdminJobRun {
  const { failure } = parseJobReason(row.reason);
  const { state, since } = maintenanceState(row, now);
  const told =
    failure &&
    (state === "failed" ||
      row.status === "failed" ||
      (failure.at !== null && now - failure.at < JOB_FAILURE_KEPT_MS));
  return {
    job: row.job,
    state,
    since,
    startedAt: row.started_at,
    finishedAt: row.finished_at,
    failure: told ? failure : null,
  };
}

export function adminDiagnosticQueries(now: number) {
  return [
    {
      name: "draws",
      tables: ["activities", "activity_draw_plans", "activity_registrations"],
      sql: `SELECT a.payment_mode,a.draw_state,COUNT(*) AS activities,
      SUM(a.registered_count) AS registrations,
      SUM(CASE WHEN a.draw_state='waiting' AND a.deadline<=${now} THEN 1 ELSE 0 END) AS overdue,
      MAX(CASE WHEN a.draw_state IN ('waiting','settling') THEN MAX(0,(${now}-COALESCE(a.draw_closed_at,a.deadline))/1000.0) ELSE 0 END) AS oldest_wait_seconds,
      SUM(CASE WHEN a.draw_state='settling' AND EXISTS(SELECT 1 FROM activity_draw_plans p WHERE p.activity_id=a.id) THEN 1 ELSE 0 END) AS unpublished_plans
      FROM activities a WHERE a.reward_type='ldc' AND a.deleted_at IS NULL AND a.draw_state IS NOT NULL
      GROUP BY a.payment_mode,a.draw_state`,
    },
    {
      name: "pendingByModeStatusReason",
      tables: ["payment_tasks"],
      sql: `SELECT mode,status,COALESCE(reason,'') AS reason,COUNT(*) AS tasks,
      MAX((${now}-created_at)/1000.0) AS oldest_age_seconds
      FROM payment_tasks WHERE status NOT IN ('confirmed','failed') GROUP BY mode,status,reason ORDER BY mode,status,reason`,
    },
    {
      name: "protection",
      tables: ["payment_tasks"],
      sql: `SELECT mode,status,COALESCE(reason,'') AS reason,unknown_outcome,COUNT(*) AS tasks
      FROM payment_tasks WHERE unknown_outcome=1 OR status IN ('sending','reconciling','attention')
      GROUP BY mode,status,reason,unknown_outcome ORDER BY mode,status,reason`,
    },
    {
      name: "outbox",
      tables: ["payment_outbox"],
      sql: `SELECT CASE WHEN delivered_at IS NULL THEN 'undelivered' ELSE 'delivered' END AS state,
      COUNT(*) AS items,MAX((${now}-created_at)/1000.0) AS oldest_age_seconds
      FROM payment_outbox GROUP BY CASE WHEN delivered_at IS NULL THEN 'undelivered' ELSE 'delivered' END`,
    },
    {
      name: "merchantLocks",
      tables: ["merchants"],
      sql: `SELECT mode,COALESCE(paused_reason,'') AS paused_reason,COUNT(*) AS merchants,
      SUM(CASE WHEN active_task_id IS NULL THEN 0 ELSE 1 END) AS active_tasks,MIN(lease_until) AS earliest_lease_until
      FROM merchants GROUP BY mode,paused_reason ORDER BY mode,paused_reason`,
    },
    {
      name: "retrySchedules",
      tables: ["payment_tasks"],
      sql: `SELECT mode,next_action,COALESCE(send_block_reason,'') AS send_block_reason,
      COALESCE(order_evidence,'') AS order_evidence,COUNT(*) AS tasks,MIN(next_send_at) AS earliest_send_at,MIN(next_query_at) AS earliest_query_at
      FROM payment_tasks WHERE status NOT IN ('confirmed','failed') GROUP BY mode,next_action,send_block_reason,order_evidence`,
    },
    {
      name: "retryAuthorizations",
      tables: ["payment_retry_grants"],
      sql: `SELECT CASE WHEN revoked_at IS NOT NULL THEN 'revoked'
      WHEN expires_at<=${now} THEN 'expired' WHEN used_additional_sends>=max_additional_sends THEN 'exhausted' ELSE 'active' END AS state,
      COUNT(*) AS grants,SUM(used_additional_sends) AS consumed,SUM(max_additional_sends) AS permitted FROM payment_retry_grants GROUP BY state`,
    },
    {
      name: "duplicateProbes",
      tables: ["payment_duplicate_probes"],
      sql: `SELECT status,COALESCE(reason,'') AS reason,COUNT(*) AS probes,
      SUM(CASE WHEN permit_consumed_at IS NULL THEN 0 ELSE 1 END) AS consumed FROM payment_duplicate_probes GROUP BY status,reason`,
    },
    {
      name: "acceptance",
      tables: ["payment_acceptances"],
      sql: "SELECT COUNT(*) AS grants,SUM(CASE WHEN send_consumed_at IS NULL THEN 1 ELSE 0 END) AS unconsumed FROM payment_acceptances",
    },
    {
      name: "controls",
      tables: ["platform_controls"],
      sql: "SELECT id,version,allow_real_open,allow_real_claim,allow_real_send,updated_at FROM platform_controls WHERE id='global'",
    },
    {
      name: "maintenance",
      tables: ["maintenance_runs"],
      sql: `SELECT job,scheduled_at,started_at,finished_at,status,reason,
      CASE WHEN finished_at IS NULL THEN NULL ELSE (${now}-finished_at)/1000.0 END AS finished_age_seconds FROM maintenance_runs ORDER BY job`,
    },
    {
      name: "queueProbes",
      tables: ["queue_probes"],
      sql: "SELECT id,requested_at,consumed_at,last_seen_at,delivery_count FROM queue_probes ORDER BY requested_at DESC LIMIT 20",
    },
    {
      name: "migrations",
      tables: ["d1_migrations"],
      sql: "SELECT id,name,applied_at FROM d1_migrations ORDER BY id DESC LIMIT 5",
    },
  ];
}

export function adminDiagnosticWarnings(
  data: Record<string, Array<Record<string, unknown>>>,
  queues?: QueueDiagnostics,
  now = Date.now(),
) {
  const warnings: string[] = [];
  if (
    data.draws?.some(
      (row) =>
        ["waiting", "settling"].includes(String(row.draw_state)) &&
        Number(row.oldest_wait_seconds) >
          ADMIN_DIAGNOSTIC_THRESHOLDS.drawWaitMs / 1000,
    )
  )
    warnings.push("DRAW_SETTLEMENT_WAIT_OVER_TEN_MINUTES");
  if (data.protection?.some((row) => Number(row.tasks) > 0))
    warnings.push("PAYMENT_PROTECTION_ACTIVE");
  if (
    data.pendingByModeStatusReason?.some(
      (row) =>
        Number(row.oldest_age_seconds) >
        ADMIN_DIAGNOSTIC_THRESHOLDS.paymentWaitMs / 1000,
    )
  )
    warnings.push("PAYMENT_WAIT_OVER_ONE_HOUR");
  if (
    data.outbox?.some(
      (row) =>
        row.state === "undelivered" &&
        Number(row.oldest_age_seconds) >
          ADMIN_DIAGNOSTIC_THRESHOLDS.outboxWaitMs / 1000,
    )
  )
    warnings.push("OUTBOX_WAIT_OVER_TEN_MINUTES");
  if (
    data.maintenance?.some((row) => {
      const time = (value: unknown) =>
        typeof value === "number" ? value : null;
      const run = {
        status: String(row.status),
        started_at: time(row.started_at) ?? now,
        finished_at: time(row.finished_at),
        reason: typeof row.reason === "string" ? row.reason : null,
      };
      return maintenanceState(run, now).state !== "ok";
    })
  )
    warnings.push("MAINTENANCE_FAILED_OR_STALE");
  if (queues?.observations.some((item) => item.status === "unknown"))
    warnings.push("QUEUE_METRICS_UNAVAILABLE");
  if (
    queues?.observations.some(
      (item) =>
        item.role === "payment" &&
        item.status === "ok" &&
        (item.metrics?.backlogCount ?? 0) > 0,
    )
  )
    warnings.push("PAYMENT_QUEUE_HAS_BACKLOG");
  if (
    queues?.observations.some(
      (item) =>
        item.role === "dead_letter" &&
        item.status === "ok" &&
        (item.metrics?.backlogCount ?? 0) > 0,
    )
  )
    warnings.push("DEAD_LETTER_QUEUE_HAS_MESSAGES");
  return warnings;
}
