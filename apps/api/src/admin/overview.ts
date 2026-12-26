import { ADMIN_DIAGNOSTIC_THRESHOLDS, type AdminOverview } from "@hb/contracts";
import { balanceAttentionCounts } from "../balance/admin";
import type { ApiBindings } from "../env";
import {
  allowsRealClaim,
  allowsRealOpening,
  allowsRealSending,
  readPlatformControls,
} from "../runtime/controls";
import { ADMIN_RUNTIME_BLOCKERS, isAdminMaintenanceStale } from "./diagnostics";
import { asInt } from "./query";
import { adminWaiting } from "./waiting";

function firstBatchRow(
  result: { results?: unknown[] } | undefined,
  name: string,
): Record<string, unknown> {
  const row = result?.results?.[0];
  if (!row || typeof row !== "object")
    throw new Error(`Missing admin overview response: ${name}`);
  return row as Record<string, unknown>;
}

export async function overview(env: ApiBindings): Promise<AdminOverview> {
  const now = Date.now();
  const [controls, balance, waiting] = await Promise.all([
    readPlatformControls(env),
    balanceAttentionCounts(env),
    adminWaiting(env),
  ]);
  const [
    counts,
    stalePayments,
    unknownPayments,
    attentionPayments,
    drawBacklog,
    outboxOverdue,
    outboxTotal,
    byMode,
    maintenance,
  ] = await env.DB.batch([
    env.DB.prepare(`SELECT
      (SELECT COUNT(*) FROM users) AS users,
      (SELECT COUNT(*) FROM activities WHERE reward_type='ldc' AND deleted_at IS NULL) AS activities,
      (SELECT COUNT(*) FROM activities WHERE reward_type='ldc' AND deleted_at IS NULL AND opened_at IS NULL) AS drafts,
      (SELECT COUNT(*) FROM payment_tasks) AS payments,
      (SELECT COUNT(*) FROM payment_tasks WHERE status NOT IN ('confirmed','failed')) AS unconfirmedPayments`),
    env.DB.prepare(
      "SELECT COUNT(*) AS count FROM payment_tasks WHERE status NOT IN ('confirmed','failed') AND created_at<=?",
    ).bind(now - ADMIN_DIAGNOSTIC_THRESHOLDS.paymentWaitMs - 1),
    env.DB.prepare(
      "SELECT COUNT(*) AS count FROM payment_tasks WHERE unknown_outcome=1",
    ),
    env.DB.prepare(
      "SELECT COUNT(*) AS count FROM payment_tasks WHERE status='attention'",
    ),
    env.DB.prepare(`SELECT COUNT(*) AS count FROM activities
      WHERE reward_type='ldc' AND deleted_at IS NULL AND draw_state IN ('waiting','settling')
        AND COALESCE(draw_closed_at,deadline,created_at)<=?`).bind(
      now - ADMIN_DIAGNOSTIC_THRESHOLDS.drawWaitMs - 1,
    ),
    env.DB.prepare(
      "SELECT COUNT(*) AS count FROM payment_outbox WHERE delivered_at IS NULL AND created_at<=?",
    ).bind(now - ADMIN_DIAGNOSTIC_THRESHOLDS.outboxWaitMs - 1),
    env.DB.prepare(
      "SELECT COUNT(*) AS count FROM payment_outbox WHERE delivered_at IS NULL",
    ),
    env.DB.prepare(`SELECT mode,status,COUNT(*) AS count,
      MAX(CAST((? - created_at)/1000 AS INTEGER)) AS oldestAgeSeconds
      FROM payment_tasks WHERE status NOT IN ('confirmed','failed')
      GROUP BY mode,status ORDER BY mode,status`).bind(now),
    env.DB.prepare(
      "SELECT job,scheduled_at,started_at,finished_at,status,reason FROM maintenance_runs ORDER BY job",
    ),
  ]);
  const countRow = firstBatchRow(counts, "counts");
  const stalePaymentRow = firstBatchRow(stalePayments, "stalePayments");
  const unknownPaymentRow = firstBatchRow(unknownPayments, "unknownPayments");
  const attentionPaymentRow = firstBatchRow(
    attentionPayments,
    "attentionPayments",
  );
  const drawBacklogRow = firstBatchRow(drawBacklog, "drawBacklog");
  const outboxOverdueRow = firstBatchRow(outboxOverdue, "outboxOverdue");
  const outboxTotalRow = firstBatchRow(outboxTotal, "outboxTotal");
  const maintenanceRows = (maintenance?.results ?? []) as Array<{
    job: string;
    scheduled_at: number;
    started_at: number;
    finished_at: number | null;
    status: "running" | "succeeded" | "failed";
    reason: string | null;
  }>;
  const staleMaintenance = maintenanceRows.filter((row) =>
    isAdminMaintenanceStale(row, now),
  ).length;
  const liveBlockers = [
    ...(env.APP_ENV === "production" ? [] : [ADMIN_RUNTIME_BLOCKERS.appEnv]),
    ...(env.LDC_NETWORK_MODE === "live"
      ? []
      : [ADMIN_RUNTIME_BLOCKERS.ldcNetworkMode]),
  ];
  const sendBlockers = [
    ...liveBlockers,
    ...(env.LDC_STOP_SENDS === "true"
      ? [ADMIN_RUNTIME_BLOCKERS.stopSends]
      : []),
    ...(controls.allowRealSend ? [] : [ADMIN_RUNTIME_BLOCKERS.platformControl]),
  ];
  const openBlockers = [
    ...liveBlockers,
    ...(env.LDC_STOP_NEW_OPENINGS === "true"
      ? [ADMIN_RUNTIME_BLOCKERS.stopOpenings]
      : []),
    ...(controls.allowRealOpen ? [] : [ADMIN_RUNTIME_BLOCKERS.platformControl]),
  ];
  const claimBlockers = [
    ...liveBlockers,
    ...(env.LDC_STOP_NEW_CLAIMS === "true"
      ? [ADMIN_RUNTIME_BLOCKERS.stopClaims]
      : []),
    ...(controls.allowRealClaim
      ? []
      : [ADMIN_RUNTIME_BLOCKERS.platformControl]),
  ];
  const drawBlockers =
    env.LDC_TIMED_DRAW_ENABLED === "true"
      ? []
      : [ADMIN_RUNTIME_BLOCKERS.timedDraw];
  return {
    readAt: now,
    counts: {
      users: asInt(countRow?.users),
      activities: asInt(countRow?.activities),
      drafts: asInt(countRow?.drafts),
      payments: {
        total: asInt(countRow?.payments),
        unconfirmed: asInt(countRow?.unconfirmedPayments),
      },
    },
    runtime: {
      environment: env.APP_ENV ?? "unknown",
      realPayments: {
        allowed: allowsRealSending(env, controls),
        blockers: sendBlockers,
      },
      realActivityOpening: {
        allowed: allowsRealOpening(env, controls),
        blockers: openBlockers,
      },
      realClaims: {
        allowed: allowsRealClaim(env, controls),
        blockers: claimBlockers,
      },
      timedDraw: { allowed: !drawBlockers.length, blockers: drawBlockers },
    },
    paymentQueue: {
      backlog: "未接入",
      note: "首版未接入 Cloudflare 队列指标。",
    },
    waiting,
    warnings: {
      stalePayments: asInt(stalePaymentRow.count),
      unknownPayments: asInt(unknownPaymentRow.count),
      attentionPayments: asInt(attentionPaymentRow.count),
      drawBacklog: asInt(drawBacklogRow.count),
      undeliveredPaymentTasks: asInt(outboxTotalRow.count),
      undeliveredPaymentTasksOverdue: asInt(outboxOverdueRow.count),
      staleMaintenance,
      balanceTopups: balance.topups,
      balanceWithdrawals: balance.withdrawals,
      balanceConversions: balance.conversions,
    },
    paymentsByMode: (
      (byMode?.results ?? []) as Array<Record<string, unknown>>
    ).map((row) => ({
      mode: row.mode as "simulation" | "real",
      status: String(row.status),
      count: asInt(row.count),
      oldestAgeSeconds:
        row.oldestAgeSeconds === null ? null : asInt(row.oldestAgeSeconds),
    })),
    maintenance: maintenanceRows.map((row) => ({
      job: row.job,
      scheduledAt: row.scheduled_at,
      startedAt: row.started_at,
      finishedAt: row.finished_at,
      status: row.status,
      reason: row.reason,
      stale: isAdminMaintenanceStale(row, now),
    })),
  };
}
