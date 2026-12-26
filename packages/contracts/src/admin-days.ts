// 网站管理 · 概览's 今天 and its 30 days (redesign/07 §10): GET
// /api/admin/days, worked out by apps/api/src/admin/days.ts.

/** How many days the chart shows, today with them. */
export const ADMIN_DAYS = 30;

/** One day in Beijing, "2026-12-26". */
export type AdminDay = {
  day: string;
  /** 红包 opened. */
  opened: number;
  /** Shares taken by others than the 红包作者, 三方积分's too. */
  claims: number;
  /** How many people took them. */
  people: number;
  /** What they came to in LDC, less what failed since: "120.50". */
  amount: string;
  /** Of `claims`, those whose payment ended 发放失败. */
  failed: number;
  /** People who signed in here for the first time. */
  users: number;
};

export type AdminDays = {
  /** When today's numbers were worked out: up to 5 minutes ago. */
  readAt: number;
  /** ADMIN_DAYS of them, oldest first; the last is today so far. */
  days: AdminDay[];
  /** The whole site, up to an hour old. */
  totals: {
    users: number;
    /** 红包 opened, and drafts never opened. */
    opened: number;
    drafts: number;
    payments: number;
  };
};
