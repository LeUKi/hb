// 网站管理 · 付款.
import { z } from "zod";
import {
  type AdminCursorList,
  adminCursorSchema,
  adminPaymentModeSchema,
} from "./admin-core";
import { adminDaySchema } from "./admin-dates";
import type {
  MerchantPaymentDetail,
  PaymentConversion,
  paymentStateSchema,
} from "./payments";

export const adminPaymentStatusSchema = z.enum([
  "all",
  /** 没发完: every state but the two that are over (ADMIN_OPEN_PAYMENTS). */
  "open",
  "pending",
  "sending",
  "reconciling",
  "waiting",
  "confirmed",
  "attention",
  "failed",
]);

export type AdminPaymentStatus = z.infer<typeof adminPaymentStatusSchema>;

/** The states of a payment not over yet: 没发完. */
export const ADMIN_OPEN_PAYMENTS = [
  "pending",
  "sending",
  "reconciling",
  "waiting",
  "attention",
] as const satisfies readonly z.infer<typeof paymentStateSchema>[];

/**
 * Unknown this long after its first send, a payment is the 站长's to look at,
 * unless the site is still to send it again by itself (payments/queries.ts).
 */
export const ADMIN_STUCK_PAYMENT_MS = 3 * 60 * 60 * 1000;

export const adminPaymentAnomalySchema = z.enum([
  /** What the 付款 tab's number counts (AdminWaiting.payments). */
  "waiting",
  /**
   * Its outcome unknown for over ADMIN_STUCK_PAYMENT_MS: in waiting too, but
   * for those the site still sends again by itself.
   */
  "stuck",
  "unknown",
  "attention",
  /** In line for over an hour, neither 发放异常 nor 结果不明. */
  "overdue",
  "undelivered",
  /** 转入🐟额 (docs/claim-convert-design.md §7): all, and those Credit refused. */
  "conversion",
  "conversion_refused",
]);

/** What a payment is for: a reward, a 🐟额 转出, or a reward turned into 🐟. */
export const adminPaymentTypeSchema = z.enum([
  "claim",
  "withdrawal",
  "conversion",
]);
export type AdminPaymentType = z.infer<typeof adminPaymentTypeSchema>;

/**
 * Why a merchant's payments stand still, the first that holds (07 §10):
 * a send whose outcome is not known yet (nothing else goes out until it
 * is), the author's key refused, the merchant's balance short, Credit's
 * daily limit used up (smaller ones may still go), or nothing moving at all
 * though one is due.
 */
export const ADMIN_MERCHANT_STOPS = [
  "unknown",
  "credentials",
  "funds",
  "quota",
  "idle",
] as const;
export type AdminMerchantStop = {
  by: (typeof ADMIN_MERCHANT_STOPS)[number];
  /** The payment at the front the others wait for; none for the daily limit. */
  paymentId: string | null;
  /** funds: since when it waits; unknown: when it was first sent. */
  since: number | null;
  /** quota: when it goes on; funds: when its unsent payments are ended. */
  until: number | null;
};

/** Why an unfinished payment has not gone out. */
export type AdminPaymentHold = {
  /**
   * Its merchant's stop; "line": others of its merchant go first; "off":
   * real payments are switched off for the whole site.
   */
  by: AdminMerchantStop["by"] | "line" | "off";
  /** The other payment in front of it; null when it is this one itself. */
  paymentId: string | null;
  until: number | null;
};

export type AdminPaymentListItem = {
  id: string;
  source: "claim" | "acceptance" | "withdrawal";
  mode: "simulation" | "real";
  status: z.infer<typeof paymentStateSchema>;
  reason: string | null;
  unknownOutcome: boolean;
  amount: string;
  businessNo: string;
  externalOrderId: string | null;
  activityId: string | null;
  activityTitle: string | null;
  merchantId: string;
  merchantLabel: string | null;
  recipientId: string;
  /**
   * The account here of the name shown (AdminLink's id): the recipient, or
   * the claimant of a reward turned into 🐟. Null: never signed in here.
   */
  recipientUserId?: string | null;
  recipientUsername: string | null;
  currentRecipientUsername: string | null;
  /** The recipient's account here, as it reads now. */
  recipientDisplayName: string | null;
  recipientAvatarUrl: string | null;
  createdAt: number;
  nextRunAt: number;
  /** 转入🐟额: either of the claim's two payments; absent otherwise. */
  conversion?: PaymentConversion;
  /** As its sender's lists have them (MerchantPayment). */
  resendUntil?: string;
  convertsAfter?: true;
  /** An unfinished one that is held up, and by what. */
  hold?: AdminPaymentHold;
};

export type AdminPaymentList = AdminCursorList<AdminPaymentListItem> & {
  /**
   * Instead of `total` (first page only): at least this many match. Not
   * counted to the end, which for the whole list reads every payment.
   */
  totalOver?: number;
  /** Payments may be simulated here (local, Stage): 付款模式 is a filter. */
  simulates?: boolean;
};

export type AdminPaymentAttempt = {
  id: string;
  operation: "send" | "query";
  purpose: "recovery" | "probe";
  outcome: string;
  reason: string | null;
  httpStatus: number | null;
  credentialVersion: number;
  startedAt: number;
  finishedAt: number | null;
};

export type AdminPaymentDetail = AdminPaymentListItem & {
  /** The merchant's Client ID now (the order may predate a change). */
  merchantClientId: string | null;
  /** Whose merchant it is; the platform app's (🐟额 转出) is the 站长's. */
  author?: { id: string; username: string; displayName: string } | null;
  /** How many of its merchant's payments go before it (at most 1,000). */
  ahead?: number | null;
  claimId: string | null;
  acceptanceId: string | null;
  /** A 🐟额 转出's own record (source "withdrawal"). */
  withdrawalId: string | null;
  attemptCount: number;
  reconciliationCount: number;
  nextAction: "query" | "send" | "none";
  nextSendAt: number | null;
  nextQueryAt: number | null;
  sendBlockReason: string | null;
  orderObservedAt: number | null;
  orderEvidence: "receipt" | "query" | "duplicate" | null;
  sendAcknowledgedAt: number | null;
  confirmedAt: number | null;
  attempts: AdminPaymentAttempt[];
  nextAttemptsCursor: string | null;
  /** Its latest send and what the upstream said, however far back. */
  lastSend: {
    at: number;
    outcome: string;
    reason: string | null;
    httpStatus: number | null;
    message: string | null;
  } | null;
};

export type AdminPaymentSummary = AdminPaymentListItem;

/** One payment for 网站管理: its own fields, and what its sender sees. */
export type AdminPaymentDetailResponse = {
  payment: AdminPaymentDetail;
  /** Null when the sender's view cannot be read for this row. */
  view: MerchantPaymentDetail | null;
  /** Paid to a winner of a timed draw. */
  draw: boolean;
};

export const adminPaymentsQuerySchema = z.strictObject({
  q: z.string().trim().max(2048).optional(),
  cursor: adminCursorSchema,
  authorId: z.string().trim().min(1).max(128).optional(),
  activityId: z.uuid().optional(),
  merchantId: z.uuid().optional(),
  recipientId: z.string().trim().min(1).max(64).optional(),
  /** The recipient's account here (either payment mode). */
  recipientUserId: z.string().trim().min(1).max(128).optional(),
  mode: adminPaymentModeSchema.optional(),
  status: adminPaymentStatusSchema.optional(),
  exception: z.enum(["0", "1"]).optional(),
  anomaly: adminPaymentAnomalySchema.optional(),
  type: adminPaymentTypeSchema.optional(),
  /** The days they were made, both included ("2026-12-01"). */
  from: adminDaySchema.optional(),
  to: adminDaySchema.optional(),
  /** Newest first unless "oldest". */
  sort: z.enum(["newest", "oldest"]).optional(),
});

export const adminPaymentDetailQuerySchema = z.strictObject({
  attemptsCursor: adminCursorSchema,
});
