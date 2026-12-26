// 网站管理 · 概览.

export type AdminRuntimeFlag = {
  allowed: boolean;
  blockers: string[];
};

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
