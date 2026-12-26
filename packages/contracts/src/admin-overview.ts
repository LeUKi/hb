// 网站管理 · 概览.

export type AdminRuntimeFlag = {
  allowed: boolean;
  blockers: string[];
};

/**
 * What waits for the 站长, by the page that handles it (admin/waiting.ts
 * counts it): 概览's 要处理的 and the numbers on the tabs.
 */
export type AdminWaiting = {
  /** Draws past their time. */
  activities: { draws: number };
  /** No result for three hours; 发放异常 not waiting for its claimant. */
  payments: { stuck: number; attention: number };
  balance: { topups: number; withdrawals: number };
  /** Under review, words changed and not seen, payouts with no result. */
  points: { count: number };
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

export type AdminOverview = {
  readAt: number;
  counts: {
    users: number;
    activities: number;
    /** Of the activities, those never opened. */
    drafts: number;
    payments: { total: number; unconfirmed: number };
  };
  runtime: {
    environment: string;
    realPayments: AdminRuntimeFlag;
    realActivityOpening: AdminRuntimeFlag;
    realClaims?: AdminRuntimeFlag;
    timedDraw: AdminRuntimeFlag;
  };
  paymentQueue: { backlog: "未接入"; note: string };
  waiting: AdminWaiting;
  warnings: {
    stalePayments: number;
    unknownPayments: number;
    attentionPayments: number;
    drawBacklog: number;
    undeliveredPaymentTasks: number;
    undeliveredPaymentTasksOverdue: number;
    staleMaintenance: number;
    /** 🐟额: 转入 with a flag or a refused key; 转出 held, unclear or slow. */
    balanceTopups: number;
    balanceWithdrawals: number;
    /** 转入🐟额 Credit refused in the last 7 days; absent from an older API. */
    balanceConversions?: number;
  };
  paymentsByMode: {
    mode: "simulation" | "real";
    status: string;
    count: number;
    oldestAgeSeconds: number | null;
  }[];
  maintenance: {
    job: string;
    scheduledAt: number;
    startedAt: number;
    finishedAt: number | null;
    status: "running" | "succeeded" | "failed";
    reason: string | null;
    stale: boolean;
  }[];
};

export type AdminOverviewResponse = AdminOverview;
