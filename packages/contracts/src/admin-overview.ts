// 网站管理 · 概览.
import { z } from "zod";

export type AdminRuntimeFlag = {
  allowed: boolean;
  blockers: string[];
};

/**
 * What waits for the 站长, by the page that handles it (admin/waiting.ts
 * counts it): 概览's 要处理的 and the numbers on the tabs. `since`: when the
 * oldest of them began to wait.
 */
export type AdminWaiting = {
  /** Draws past their time. */
  activities: { draws: number; since?: number | null };
  /**
   * No result for three hours, and not to be sent again by the site itself;
   * 发放异常 not waiting for its claimant.
   */
  payments: { stuck: number; attention: number; since?: number | null };
  balance: { topups: number; withdrawals: number; since?: number | null };
  /** Under review, words changed and not seen, payouts with no result. */
  points: {
    count: number;
    reviewing?: number;
    changes?: number;
    payouts?: number;
    since?: number | null;
  };
  /** Every scheduled job has stopped coming since then; null while they run. */
  maintenance?: { stoppedSince: number | null };
};

/** One number for each page, as its tab shows it. */
export function adminWaitingCounts(waiting: AdminWaiting) {
  const { activities, payments, balance, points } = waiting;
  return {
    activities: activities.draws,
    payments: payments.stuck + payments.attention,
    balance: balance.topups + balance.withdrawals,
    points: points.count,
  };
}

/**
 * The jobs the server runs by itself (apps/api/src/scheduled.ts), as 概览
 * names them, in the order a reader thinks of them. The scheduler's names
 * are typed by these keys, so a job added there without a name here does not
 * compile.
 */
export const ADMIN_JOBS = {
  activities: "红包到点结束和开奖",
  payments: "付款的发送和查单",
  payment_withdrawals: "🐟额转出的收尾",
  balance_ledger: "🐟额对账",
  payment_resends: "没发出去的付款收尾",
  payment_conversions: "奖励转入🐟额",
  payment_funds: "等作者补余额的付款",
  payment_quota: "超过每天额度的付款",
  points_payments: "三方积分的发放",
  credentials: "商户密钥检查",
  identity: "过期登录清理",
  judge_usage: "判定器旧用量清理",
  judge_backends: "停用后端时一起停的红包",
  judge_events: "后端推送旧结果清理",
  judge_migration: "旧红包迁到判定器",
  judge_stats: "判定器广场的统计",
  judge_keys: "判定器密钥清理",
  tips: "打赏到账检查",
  notices: "私信补发和清理",
} as const satisfies Record<string, string>;

export type AdminJob = keyof typeof ADMIN_JOBS;

/**
 * How a job goes. `failed`: its last run threw, or did and it runs again
 * now; `unfinished`: for over ADMIN_DIAGNOSTIC_THRESHOLDS.maintenanceStaleMs
 * no run has ended before the next one began; `late`: none has run for that
 * long, whatever the last one came to.
 */
export type AdminJobState = "ok" | "failed" | "unfinished" | "late";

export type AdminJobRun = {
  job: string;
  state: AdminJobState;
  /** Its last run; `finishedAt` null while it runs. */
  startedAt: number;
  finishedAt: number | null;
  /** Since when it is not `ok`. */
  since: number | null;
  /**
   * Its last failure within a day, though runs since may have gone well.
   * `cause` is one of a few words of ours or an error code of ours, never
   * what the error said (runtime/job-reason.ts).
   */
  failure: { at: number | null; cause: string } | null;
};

/** The switch real payments go out by, as 概览 shows it. */
export type AdminSendControl = {
  /** What a command to change it must name (resumePaymentsCommand). */
  version: number;
  on: boolean;
  /** 暂停付款 from the page, while nothing has changed the switch since. */
  pause: {
    at: number;
    reason: string;
    by: { username: string; displayName: string };
  } | null;
};

/** 暂停付款: why. There is no way back here: that is a command. */
export const adminPausePaymentsSchema = z.strictObject({
  reason: z
    .string()
    .trim()
    .min(1, "写一下暂停的原因")
    .max(200, "原因最多 200 个字"),
});

/**
 * What the 站长 runs in the project's folder to let payments out again
 * (scripts/platform-controls.ts; a test there takes it as it is).
 */
export const resumePaymentsCommand = (version: number) =>
  `bun run platform:controls --env production --allow-real-send true --expected-version ${version} --execute`;

export type AdminOverview = {
  readAt: number;
  runtime: {
    environment: string;
    realPayments: AdminRuntimeFlag;
    realActivityOpening: AdminRuntimeFlag;
    realClaims: AdminRuntimeFlag;
    timedDraw: AdminRuntimeFlag;
    /** The 🐟额 platform app's key did not pass its check; false with no app. */
    platformKeyFailed: boolean;
    /** allow_real_send, which 暂停付款 turns off; not the whole of realPayments. */
    sendControl?: AdminSendControl;
  };
  waiting: AdminWaiting;
  /**
   * Worth knowing, nothing for the 站长 to do: they go on by themselves, or
   * others see to them. Not in the tabs' numbers.
   */
  reminders: {
    /**
     * In line for over ADMIN_DIAGNOSTIC_THRESHOLDS.paymentWaitMs, its result
     * not unknown (admin/waiting.ts, paymentOverdueSql).
     */
    overdue: { count: number; since: number | null };
    /** Made, and not handed to the queue for over outboxWaitMs. */
    undelivered: { count: number; since: number | null };
    /** Merchants whose balance ran short, and the payments behind them. */
    funds: { merchants: number; payments: number; since: number | null };
    /** Merchants past the day's limit, and the payments behind them. */
    quota: { merchants: number; payments: number };
    /** 转入🐟额 Credit refused in the last 7 days: ended, nothing clears it. */
    conversionsRefused: number;
    /** 施工's 需求 put in during the last 7 days, and still 需求. */
    requests: number;
  };
  /** 🐟额 places two 对账 in a row found not to add up; null for none. */
  ledger?: { count: number; since: number } | null;
  /** Payments neither confirmed nor failed. */
  openPayments: number;
  /** One for each job that has ever run. */
  jobs: AdminJobRun[];
};
