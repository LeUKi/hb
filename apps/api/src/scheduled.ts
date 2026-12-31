import type { AdminJob } from "@hb/contracts";
import { sweepActivityLifecycle } from "./activities/lifecycle";
import { checkLedgerWhenDue } from "./balance/admin-ledger";
import { settleEndedWithdrawals } from "./balance/withdrawal-settlement";
import type { ApiBindings } from "./env";
import { stopLeftHongbao } from "./judge/backend-admin";
import { pruneEvents } from "./judge/events";
import { migrateJudgesOf } from "./judge/judges";
import { sweepKeys } from "./judge/keys";
import { refreshJudgeStats } from "./judge/square";
import { pruneJudgeUsage } from "./judge/usage";
import { sendMissedEvents } from "./notices/events";
import { sweepNotices } from "./notices/outbox";
import { sendMissedReminders } from "./notices/reminders";
import { sendMissedWakeNotices } from "./notices/wake";
import { settleEndedConversions } from "./payments/convert";
import { sweepFundsWaits } from "./payments/funds-stop";
import { sweepQuotaFailures } from "./payments/quota";
import { sweepRefusedKeys } from "./payments/refused-keys";
import { endLapsedResends } from "./payments/resend";
import { sweepPayments } from "./payments/scheduler";
import { recoverCredentialChecks } from "./payments/verification";
import { sweepPointsPayments } from "./points/payments";
import {
  causeOf,
  failureReason,
  reasonAfterSuccessSql,
  reasonAtStartSql,
} from "./runtime/job-reason";
import { inMaintenanceMode } from "./runtime/maintenance-mode";
import { maintenanceObject } from "./runtime/objects";
import { sweepTips } from "./tips/service";

export async function runScheduled(
  event: ScheduledController,
  env: ApiBindings,
  _ctx: ExecutionContext,
) {
  console.log("scheduled", {
    cron: event.cron,
    scheduledTime: event.scheduledTime,
  });
  // 维护模式: the run is skipped; the next one after it catches up.
  if (inMaintenanceMode(env)) {
    console.log("scheduled.skipped", { reason: "maintenance_mode" });
    return;
  }
  const coordinator = maintenanceObject(env);
  const response = await coordinator.fetch(
    "https://activity.internal/internal/maintenance",
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ scheduledAt: event.scheduledTime }),
    },
  );
  if (!response.ok) throw new Error("MAINTENANCE_JOB_FAILED");
}

// Cron only wakes this DO. Its independent job observations and D1 conditions
// remain the source of truth, including retries of the same scheduled event.
export async function runMaintenance(env: ApiBindings, scheduledAt: number) {
  // Each has its name on 概览 (ADMIN_JOBS).
  const jobs: (MaintenanceJob & { name: AdminJob })[] = [
    {
      name: "identity",
      run: () => cleanupExpiredIdentityRows(env.DB, new Date(scheduledAt)),
    },
    { name: "activities", run: () => sweepActivityLifecycle(env) },
    // 付款补偿 and the four checks that ran after it in the same job: each
    // its own job now, so one that throws no longer skips the rest and its
    // own row says which failed (sweep 2026-11-21, B7). Every step guards
    // its own writes, as it must beside the queue and the merchants' alarms.
    { name: "payments", run: () => sweepPayments(env) },
    // A 转出 left 发放中 after its payment ended (it should never be).
    { name: "payment_withdrawals", run: () => settleEndedWithdrawals(env) },
    // 🐟额's 对账, once an hour (balance/admin-ledger.ts).
    { name: "balance_ledger", run: () => checkLedgerWhenDue(env) },
    // A payment refused for want of a Credit account, past its resend:
    // ended, or put into the claimant's 🐟额 (claim-convert-design §6.4).
    { name: "payment_resends", run: () => endLapsedResends(env) },
    // 转入🐟额 whose payment ended and the cycle did not settle (§6.5).
    { name: "payment_conversions", run: () => settleEndedConversions(env) },
    // A merchant short of funds: its wait, and three days on its stop.
    { name: "payment_funds", run: () => sweepFundsWaits(env) },
    // A share over 800 LDC the day's limit refused on two days.
    { name: "payment_quota", run: () => sweepQuotaFailures(env) },
    // 三方积分's payouts: due, stale leases, lapsed resends.
    { name: "points_payments", run: () => sweepPointsPayments(env) },
    // Key checks cut short, then the keys refused: their owners are told.
    {
      name: "credentials",
      run: async () => {
        await recoverCredentialChecks(env);
        await sweepRefusedKeys(env);
      },
    },
    // 代码判定红包's 用量记录 are kept 90 days (programmable-hongbao §7).
    { name: "judge_usage", run: () => pruneJudgeUsage(env, scheduledAt) },
    // 红包 sent before 判定器, moved over a few at a time (judge-square §14.3).
    { name: "judge_migration", run: () => migrateJudgesOf(env) },
    // 红包 to be stopped with a 后端 the 站长 stopped (backend-admin.ts).
    { name: "judge_backends", run: () => stopLeftHongbao(env) },
    // 后端推送事件's results are kept 7 days after the 红包 (events.ts).
    { name: "judge_events", run: () => pruneEvents(env, scheduledAt) },
    // 判定器广场's numbers (judge-square §15.2), at most a run behind.
    { name: "judge_stats", run: () => refreshJudgeStats(env, scheduledAt) },
    // 密钥 let go once their 红包 is over (docs/judge-key-design.md §1).
    { name: "judge_keys", run: () => sweepKeys(env, scheduledAt) },
    // 打赏's 兜底检查 (docs/tip-design.md §5): links still waiting.
    { name: "tips", run: () => sweepTips(env) },
    // 私信通知 (docs/notification-design.md §2.3): what a 判定器 said and was
    // not written yet (docs/judge-wake-design.md §4), reminders past their
    // time (judge-hooks §5), an opening or a pause nobody heard of, left
    // queued, old bodies.
    {
      name: "notices",
      run: async () => {
        await sendMissedWakeNotices(env, scheduledAt);
        await sendMissedReminders(env, scheduledAt);
        await sendMissedEvents(env, scheduledAt);
        await sweepNotices(env, scheduledAt);
      },
    },
  ];
  return runScheduledJobs(env.DB, scheduledAt, jobs);
}

type MaintenanceJob = { name: string; run: () => Promise<unknown> };

export async function runScheduledJobs(
  database: D1Database,
  scheduledAt: number,
  jobs: MaintenanceJob[],
) {
  if (!jobs.length) return [];
  const scans = jobs.map((job) => ({ ...job, startedAt: Date.now() }));
  try {
    await database
      .prepare(
        `INSERT INTO maintenance_runs (job,scheduled_at,started_at,finished_at,status,reason)
         SELECT json_extract(value,'$.job'),?,json_extract(value,'$.startedAt'),NULL,'running',NULL
         FROM json_each(?) WHERE 1
         ON CONFLICT(job) DO UPDATE SET scheduled_at=excluded.scheduled_at,
          started_at=excluded.started_at,finished_at=NULL,status='running',reason=${reasonAtStartSql}
         WHERE excluded.scheduled_at>maintenance_runs.scheduled_at
          OR (excluded.scheduled_at=maintenance_runs.scheduled_at AND excluded.started_at>=maintenance_runs.started_at)`,
      )
      .bind(
        scheduledAt,
        JSON.stringify(
          scans.map((job) => ({ job: job.name, startedAt: job.startedAt })),
        ),
      )
      .run();
  } catch {
    for (const job of scans)
      console.log("maintenance.observation_failed", {
        job: job.name,
        reason: "database",
      });
  }
  // Start observations share one round trip; finishes stay independent so a
  // stalled job cannot hide already-completed work or delay its durable result.
  const outcomes = await Promise.allSettled(
    scans.map(async (job) => {
      const { startedAt } = job;
      let failure: { error: unknown } | null = null;
      try {
        await job.run();
      } catch (error) {
        failure = { error };
      }
      const status = failure ? "failed" : "succeeded";
      const finishedAt = Date.now();
      try {
        await database
          .prepare(
            `UPDATE maintenance_runs SET finished_at=?,status=?,reason=${failure ? "?" : reasonAfterSuccessSql}
         WHERE job=? AND scheduled_at=? AND started_at=?`,
          )
          .bind(
            finishedAt,
            status,
            failure ? failureReason(finishedAt, failure.error) : finishedAt,
            job.name,
            scheduledAt,
            startedAt,
          )
          .run();
      } catch {
        console.log("maintenance.observation_failed", {
          job: job.name,
          reason: "database",
        });
      }
      console.log("maintenance.result", {
        job: job.name,
        status,
        durationMs: finishedAt - startedAt,
        ...(failure && { cause: causeOf(failure.error) }),
      });
      return { job: job.name, status };
    }),
  );
  return outcomes.map((outcome, index) =>
    outcome.status === "fulfilled"
      ? outcome.value
      : { job: jobs[index]?.name ?? "unknown", status: "failed" as const },
  );
}

export async function cleanupExpiredIdentityRows(
  database: D1Database,
  now = new Date(),
) {
  const cutoff = now.getTime();
  await database.batch([
    database
      .prepare("DELETE FROM oauth_attempts WHERE expires_at<?")
      .bind(cutoff),
    database.prepare("DELETE FROM sessions WHERE expires_at<?").bind(cutoff),
  ]);
}
