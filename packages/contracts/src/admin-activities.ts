// 网站管理 · 红包.
import { z } from "zod";
import {
  type AdminCursorList,
  adminCursorSchema,
  adminRewardTypeSchema,
} from "./admin-core";
import { adminDayOf, adminDayRange, adminDaySchema } from "./admin-dates";
import type { ActivityAuthor, ActivityFunding, ActivitySummary } from "./index";

export const adminActivityStatusSchema = z.enum([
  "all",
  "draft",
  "active",
  "ended",
  "archived",
]);

export type AdminActivityStatus = z.infer<typeof adminActivityStatusSchema>;

export const adminLifecycleSchema = adminActivityStatusSchema.exclude(["all"]);

export type AdminLifecycle = z.infer<typeof adminLifecycleSchema>;

/** 玩法: how the money is shared out (its config's mode). */
export const adminActivityPlaySchema = z.enum([
  "fixed",
  "random",
  "custom",
  "timed_draw",
  "code",
]);

export type AdminActivityPlay = z.infer<typeof adminActivityPlaySchema>;

/** What it pays from (index.ts's own list, which loads after this file). */
export const adminActivityFundingSchema = z.enum([
  "merchant",
  "balance",
  "points",
]) satisfies z.ZodType<ActivityFunding>;

/** Newest first, or the largest, or the most claimants. */
export const adminActivitySortSchema = z.enum(["new", "amount", "claimed"]);

export type AdminActivitySort = z.infer<typeof adminActivitySortSchema>;

/**
 * draw: a draw past its time and still not done, the same rule as 概览 and
 * the tab's number (AdminWaiting); failed: any of its payments is 发放异常.
 */
export const adminActivityAnomalySchema = z.enum(["draw", "failed"]);

export type AdminActivityAnomaly = z.infer<typeof adminActivityAnomalySchema>;

/** How far back the largest are looked for when no first day is chosen. */
export const ADMIN_ACTIVITY_SORT_DAYS = 30;

/**
 * The first day a list really starts from: the one chosen, or for an order
 * that has to compare every 红包 in reach, the last 30 days (never all of
 * them). The page shows it and the API reads by it.
 */
export function adminActivityFrom(
  sort: AdminActivitySort,
  from: string | undefined,
  to: string | undefined,
  now = Date.now(),
) {
  if (from || sort === "new") return from;
  const { before } = adminDayRange(undefined, to);
  return adminDayOf(
    before === null ? now : before - 1,
    ADMIN_ACTIVITY_SORT_DAYS - 1,
  );
}

/** A list counts its matches up to this many (and says 1000 多个 past it). */
export const ADMIN_ACTIVITY_COUNT_LIMIT = 1000;

export type AdminActivityListItem = {
  id: string;
  title: string;
  authorId: string;
  authorDisplayName: string;
  participationMode: "password" | "direct" | "code";
  rewardType: "ldc";
  paymentMode: "simulation" | "real" | null;
  lifecycle: AdminLifecycle;
  totalCount: number;
  claimedCount: number;
  registeredCount: number;
  drawState: string | null;
  topicId: string | null;
  postNumber: number;
  createdAt: number;
  openedAt: number | null;
  endedAt: number | null;
  archivedAt: number | null;
  /** As the sender's own lists read it (status, reward, draw). */
  summary: ActivitySummary;
  author: ActivityAuthor;
  /** How many of its payments are 发放异常: with anomaly=failed only. */
  failing?: number;
};

export type AdminActivityList = AdminCursorList<AdminActivityListItem> & {
  /** More match than were counted (ADMIN_ACTIVITY_COUNT_LIMIT). */
  totalOver?: true;
};

export type AdminActivityDetail = AdminActivityListItem & {
  updatedAt: number;
  deadline: number | null;
  endReason:
    | "expired"
    | "exhausted"
    | "manual"
    | "stopped"
    | "judge"
    | "points"
    | "funds"
    | null;
  drawClosedAt: number | null;
  drawPublishedAt: number | null;
  /** How many 口令 it has (never the 口令 themselves). */
  passwordCount: number;
  /**
   * 代码判定红包 (docs/programmable-hongbao-design.md §1): its code's
   * fingerprint, whether failing code paused it, and the 站长's 停用 (never
   * the code or anyone's input).
   */
  code?: {
    fingerprint: string;
    failuresInRow: number;
    pausedAt: number | null;
    /** One 到点执行 paused it (docs/judge-wake-design.md §2.4). */
    pausedByWake?: true;
    /** It is over; its onHongbaoEnd is still to run (docs/judge-hooks-design.md §8). */
    waitsForEnd?: true;
    stoppedAt: number | null;
    stoppedBy: string | null;
  };
  /** 附带网页 (docs/attached-page-design.md): its address and the 站长's 停用. */
  page?: {
    url: string;
    stoppedAt: number | null;
    stoppedBy: string | null;
  };
  /**
   * What became of each share that is sent to its claimant: a 商户直发's
   * payments, or a 三方积分's payouts. A 🐟额红包 credits its claimants on
   * the spot, so it has none. total = confirmed + pending + failed.
   */
  payments: {
    total: number;
    confirmed: number;
    /** Not over yet, `attention` among them (付款's 没发完). */
    pending: number;
    /** 发放异常; a 三方积分's whose answer is not known. */
    attention: number;
    /** 发放失败, for good. */
    failed: number;
    /** Not over, and Credit's answer is not known. */
    unknown: number;
  };
};

export const adminActivitiesQuerySchema = z.strictObject({
  q: z.string().trim().max(2048).optional(),
  cursor: adminCursorSchema,
  authorId: z.string().trim().min(1).max(128).optional(),
  rewardType: adminRewardTypeSchema.optional(),
  status: adminActivityStatusSchema.optional(),
  play: adminActivityPlaySchema.optional(),
  funding: adminActivityFundingSchema.optional(),
  /** Days it was made on, both included. */
  from: adminDaySchema.optional(),
  to: adminDaySchema.optional(),
  sort: adminActivitySortSchema.optional(),
  anomaly: adminActivityAnomalySchema.optional(),
});

export type AdminActivitiesQuery = z.infer<typeof adminActivitiesQuerySchema>;
