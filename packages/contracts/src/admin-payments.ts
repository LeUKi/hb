// 网站管理 · 付款.
import { z } from "zod";
import { adminCursorSchema, adminPaymentModeSchema } from "./admin-core";
import type {
  MerchantPaymentDetail,
  PaymentConversion,
  paymentStateSchema,
} from "./payments";

export const adminPaymentStatusSchema = z.enum([
  "all",
  "pending",
  "sending",
  "reconciling",
  "waiting",
  "confirmed",
  "attention",
  "failed",
]);

export type AdminPaymentStatus = z.infer<typeof adminPaymentStatusSchema>;

export const adminPaymentAnomalySchema = z.enum([
  "unknown",
  "attention",
  "overdue",
  "undelivered",
  /** 转入🐟额 (docs/claim-convert-design.md §7): all, and those Credit refused. */
  "conversion",
  "conversion_refused",
]);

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
});

export const adminPaymentDetailQuerySchema = z.strictObject({
  attemptsCursor: adminCursorSchema,
});
