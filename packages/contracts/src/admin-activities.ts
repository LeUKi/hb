// 网站管理 · 红包.
import { z } from "zod";
import { adminCursorSchema, adminRewardTypeSchema } from "./admin-core";
import type { ActivityAuthor, ActivitySummary } from "./index";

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
};

export type AdminActivityDetail = AdminActivityListItem & {
  updatedAt: number;
  deadline: number | null;
  endReason: string | null;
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
    stoppedAt: number | null;
    stoppedBy: string | null;
  };
  /** 附带网页 (docs/attached-page-design.md): its address and the 站长's 停用. */
  page?: {
    url: string;
    stoppedAt: number | null;
    stoppedBy: string | null;
  };
  payments: {
    total: number;
    pending: number;
    confirmed: number;
    attention: number;
    unknown: number;
  };
};

export type AdminActivitySummary = AdminActivityListItem;

export const adminActivitiesQuerySchema = z.strictObject({
  q: z.string().trim().max(2048).optional(),
  cursor: adminCursorSchema,
  authorId: z.string().trim().min(1).max(128).optional(),
  rewardType: adminRewardTypeSchema.optional(),
  status: adminActivityStatusSchema.optional(),
  drawException: z.enum(["0", "1"]).optional(),
});
