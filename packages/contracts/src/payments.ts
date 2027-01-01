import { z } from "zod";
import type { PublicUserProfile } from "./profile";

export const paymentModeSchema = z.enum(["simulation", "real"]);
export type PaymentMode = z.infer<typeof paymentModeSchema>;
export const paymentStateSchema = z.enum([
  "pending",
  "sending",
  "reconciling",
  "waiting",
  "confirmed",
  "attention",
  /**
   * 未发出, final, with no order made: a 🐟额 转出 turned down for good, or
   * a claim's payment whose recipient had no Credit account and was not
   * sent again in time (payments/resend.ts).
   */
  "failed",
]);
export type PaymentState = z.infer<typeof paymentStateSchema>;
export const simulationScenarioSchema = z.enum([
  "normal",
  "response_lost",
  "query_delayed",
  "query_unavailable",
  "insufficient_funds",
  "daily_limit",
  "invalid_credentials",
  "conflict",
  /**
   * Credit finds no account for the claimant; a conversion's payment, to the
   * 站长, still goes (docs/claim-convert-design.md §10).
   */
  "no_recipient",
]);
export type SimulationScenario = z.infer<typeof simulationScenarioSchema>;
export const moneySchema = z
  .string()
  .regex(/^(0|[1-9]\d{0,13})(\.\d{1,2})?$/, "金额须为正数，最多两位小数")
  .refine((value) => {
    if (!/^(0|[1-9]\d{0,13})(\.\d{1,2})?$/.test(value)) return false;
    const [whole, decimal = ""] = value.split(".");
    const cents = BigInt(whole ?? "0") * 100n + BigInt(decimal.padEnd(2, "0"));
    return cents > 0n && cents <= BigInt(Number.MAX_SAFE_INTEGER);
  }, "金额要大于 0，也不能太大");
export function amountToMinor(value: string): number {
  const parsed = moneySchema.parse(value);
  const [whole, decimal = ""] = parsed.split(".");
  return Number(BigInt(whole ?? "0") * 100n + BigInt(decimal.padEnd(2, "0")));
}
/**
 * Plain digits, "1234.50": what an API, a request body or an input field
 * carries. What people read is formatFullAmount's, "1,234.50" (amount.ts).
 */
export function formatAmount(minor: number): string {
  if (!Number.isSafeInteger(minor) || minor < 0)
    throw new Error("Invalid amount");
  return `${Math.floor(minor / 100)}.${String(minor % 100).padStart(2, "0")}`;
}
export const createMerchantSchema = z.strictObject({
  requestId: z.uuid(),
  mode: paymentModeSchema.default("simulation"),
  label: z.string().trim().min(1).max(100),
  clientId: z
    .string()
    .trim()
    .min(1)
    .max(200)
    .regex(/^[A-Za-z0-9_-]+$/),
  secret: z.string().min(1).max(4096),
});
export const updateMerchantSchema = z.strictObject({
  requestId: z.uuid().optional(),
  clientId: createMerchantSchema.shape.clientId.optional(),
  confirmationToken: z.string().max(512).optional(),
  version: z.number().int().positive(),
  label: z.string().trim().min(1).max(100),
  secret: z.string().min(1).max(4096).optional(),
});
export const repairPaymentCredentialSchema = z.strictObject({
  requestId: z.uuid(),
  version: z.number().int().positive(),
  secret: z.string().min(1).max(4096),
});
export type RepairPaymentCredentialInput = z.infer<
  typeof repairPaymentCredentialSchema
>;
export type MerchantChangeImpact = {
  activeActivities: number;
  unfinishedDraws: number;
  pendingPayments: number;
  sendingPayments: number;
  reconcilingPayments: number;
};
export type MerchantChangePreview = {
  impact: MerchantChangeImpact;
  confirmationToken: string;
};
/** What a merchant pays for: its 红包 and their payments (商户页). */
export type MerchantUsage = {
  activities: number;
  /** Still running, or a draw still to settle. */
  activeActivities: number;
  payments: number;
  /** Not confirmed yet (发放失败 not: it is over), as /payments counts them. */
  openPayments: number;
  openAmount: string;
  failedPayments: number;
  confirmedAmount: string;
};
export type CreateMerchantInput = z.input<typeof createMerchantSchema>;
export type UpdateMerchantInput = z.infer<typeof updateMerchantSchema>;
export type CredentialVerificationStatus =
  | "unverified"
  | "checking"
  | "passed"
  | "rejected"
  | "unavailable";
export type CredentialVerification = {
  status: CredentialVerificationStatus;
  credentialVersion: number;
  checkedAt: string | null;
  nextCheckAt: string | null;
  reason: string | null;
};
export type Merchant = {
  appliedChange?: {
    requestId: string;
    resultVersion: number;
    clientId: string;
    credentialVersion: number;
  };
  id: string;
  label: string;
  usageStatus: "current" | "legacy";
  publicationEligibility: {
    allowed: boolean;
    reason: LdcOpeningBlockedReason | null;
    credentialVersion: number;
  };
  clientId: string;
  version: number;
  credentialVersion: number;
  pausedReason: string | null;
  /** Stopped by Credit's daily limit: when it sends again (ISO). */
  quotaResumeAt?: string;
  /**
   * Short of funds: when its unsent payments stop if still short (ISO,
   * docs/payout-stop-design.md §4). Null: still short, and that time is
   * over (暂停付款 can hold the stop), so there is none to give.
   */
  fundsStopAt?: string | null;
  createdAt: string;
  updatedAt: string;
  credentialVerification: CredentialVerification;
  capabilities: {
    canExecutePayments: boolean;
    canSimulate: boolean;
  };
} & ({ mode: "simulation"; scenario: SimulationScenario } | { mode: "real" });
export type LdcOpeningBlockedReason =
  | "REAL_LDC_NOT_ENABLED"
  /** 发放份数额度 (docs/send-quota-design.md §2): not enough that week. */
  | "SHARE_QUOTA_INSUFFICIENT"
  /** It would stay open past 90 days (docs/send-quota-design.md §7). */
  | "DEADLINE_TOO_LONG"
  /** 三方积分红包 (docs/third-party-points-design.md §5): its switch is off. */
  | "POINTS_HONGBAO_PAUSED"
  /** 三方积分红包: its system is paused, under review or retired. */
  | "POINTS_NOT_ONLINE"
  /** 三方积分红包: the sender has no key for its system. */
  | "POINTS_KEY_NEEDED"
  /** 三方积分 needs a 判定器 that declares meta.points (§10). */
  | "JUDGE_NOT_FOR_POINTS"
  /** 🐟额红包 (docs/balance-design.md §14): its switch is off. */
  | "BALANCE_HONGBAO_PAUSED"
  /** 🐟额红包: 可用 does not cover the total. */
  | "BALANCE_INSUFFICIENT"
  /** 代码判定红包 (docs/programmable-hongbao-design.md §1): its switch is off. */
  | "CODE_HONGBAO_PAUSED"
  /** 代码判定红包: no 判定器 of this code passed these tests (部署, §5). */
  | "JUDGE_CHECK_REQUIRED"
  /** 代码判定红包: this code is deployed, but tests.json changed since: rerun it. */
  | "JUDGE_RERUN_REQUIRED"
  /**
   * 代码判定红包: a 旧判定器, its tests passed only on a protocol before 5
   * (docs/multi-prize-design.md §3.6): rerun them on the new rules.
   */
  | "JUDGE_OLD_PROTOCOL"
  /** 代码判定红包: today's openings are used up. */
  | "CODE_HONGBAO_DAILY_LIMIT"
  /** 代码判定红包: its code goes online, and 联网 is off (§9.7). */
  | "CODE_NETWORK_PAUSED"
  /** 判定器's params (docs/judge-square-design.md §3) not as declared. */
  | "JUDGE_PARAMS_INVALID"
  /** Another's 判定器, taken down by the 站长 (judge-square §15.3). */
  | "JUDGE_TAKEN_DOWN"
  /** 判定器's version withdrawn by its author (judge-square §17). */
  | "JUDGE_VERSION_WITHDRAWN"
  /**
   * 判定器 written with hooks (docs/judge-hooks-design.md §9), before this
   * sender may open one.
   */
  | "JUDGE_HOOKS_CLOSED"
  /** 停用后端 (docs/judge-hooks-design.md §3): a site it uses is stopped. */
  | "JUDGE_BACKEND_STOPPED"
  /** 封票 (docs/judge-wake-design.md §5): its 附带网页 is not its 判定器's. */
  | "JUDGE_SEALED_PAGE"
  /** 封票: its version goes online, or has its sender fill the page in. */
  | "JUDGE_SEALED_INVALID"
  /** A 密钥 its version needs is not filled (docs/judge-key-design.md §3). */
  | "JUDGE_KEY_MISSING"
  | "TIMED_DRAW_NOT_ENABLED"
  /** 商户直发 saved as a draft before its sender had a merchant. */
  | "MERCHANT_NEEDED"
  /** Its merchant's Credit balance ran short; payments wait (payout-stop §6). */
  | "MERCHANT_FUNDS_PAUSED"
  | "MERCHANT_LEGACY"
  | "MERCHANT_CREDENTIALS_UNVERIFIED"
  | "MERCHANT_CREDENTIALS_CHECKING"
  | "MERCHANT_CREDENTIALS_REJECTED"
  | "MERCHANT_CREDENTIALS_UNAVAILABLE";
export type MerchantList = {
  items: Merchant[];
  nextCursor: string | null;
  currentMerchantId: string | null;
  canCreate: boolean;
  canSimulate: boolean;
};
/**
 * A claim's payment turned down for want of the recipient's LINUX DO Credit
 * account can be sent again by its claimant, once they have one: within
 * this long of the first such answer, this many times (once). Nothing
 * retries it by itself, and past that it is not paid (user's rule; 5
 * minutes until 2026-11-16, then 15). 三方积分's 找不到收款人 uses the same.
 */
export const PAYMENT_RESEND_MINUTES = 15;
export const PAYMENT_RESEND_WINDOW_MS = PAYMENT_RESEND_MINUTES * 60_000;
export const PAYMENT_RESEND_LIMIT = 1;

/**
 * 转入🐟额 (docs/claim-convert-design.md §6.3): the 🐟 the claimant was shown
 * it brings; refused when it is no longer that.
 */
export const convertClaimPaymentSchema = z.strictObject({
  credit: moneySchema,
});
export type ConvertClaimPaymentInput = z.infer<
  typeof convertClaimPaymentSchema
>;

/**
 * What its claimant sees of a conversion. waiting: the choice is over and
 * the 5-minute job is to start it. done: credited, at `creditedAt` (ISO).
 */
export type ClaimConversionView = {
  status: "waiting" | "sending" | "done" | "failed";
  /** The 🐟 it brings, "15.98". */
  credit: string;
  feePercent: number;
  creditedAt: string | null;
};

/**
 * Credit's refusals that end a conversion's payment for good, no order made:
 * the 站长's Credit account has a problem, or is the sender's own. The
 * 5-minute job ends it; until then it reads as on its way.
 */
export const CONVERSION_REFUSALS: readonly string[] = [
  "recipient",
  "self_payment",
  "validation",
];

/**
 * Those of them that end the payment to the claimant themself as well: its
 * merchant's Credit account is the claimant's own, or Credit did not take
 * the order. Nobody can put either right, so the same job ends it with no
 * 重新发送 and no 转入🐟额 (docs/claim-convert-design.md §6.4); `recipient`
 * waits for its claimant first.
 */
export const CLAIM_REFUSALS: readonly string[] = ["self_payment", "validation"];

/** A conversion beside one of the claim's two payments, for the sender and the 站长. */
export type PaymentConversion = {
  /** This row: the payment Credit refused, or the one to the 站长. */
  role: "original" | "payment";
  /** direct: the 站长's own 红包, credited with no payment. */
  via: "payment" | "direct";
  status: "sending" | "done" | "failed";
  credit: string;
  feePercent: number;
  /** The claimant's button, 15 minutes over, or the resend refused again. */
  triggeredBy: "claimant" | "lapse" | "refused";
  creditedAt: string | null;
  /** The other payment; null when there is none (direct). */
  otherId: string | null;
};

/**
 * Where a payment waiting its turn stands. A merchant sends one payment at a
 * time, oldest first (docs/payout-line-design.md).
 */
export type PaymentLine = {
  /** How many of its merchant's go before it; PAYMENT_LINE_MAX means that or more. */
  ahead: number;
  /** The line stands still: no telling how long it takes. */
  stalled?: true;
};
/** A place is counted up to here. */
export const PAYMENT_LINE_MAX = 1000;
/** About how long one payment takes, for the time a place comes to. */
export const PAYMENT_LINE_SECONDS = 5;

/**
 * A claim has one payment that counts: once converted, the one to the 站长
 * (or, with via direct, the refused one). Its status and reason are worded
 * for pages that know no conversion (docs/claim-convert-design.md §9):
 * pending until one is under way or credited, confirmed once the 🐟 is in,
 * failed with reason "convert" when Credit refused it.
 */
export type PaymentView = {
  id: string;
  mode: PaymentMode;
  status: PaymentState;
  reason: string | null;
  confirmedAt: string | null;
  /**
   * Its place while pending, in its claimant's own read of the 红包 on the
   * site and in its sender's 付款详情 only: null when there is none to say
   * (the line is held). Absent anywhere else, a claim's answer too: not
   * asked.
   */
  line?: PaymentLine | null;
  /** Its claimant may send it again until then (ISO); absent otherwise. */
  resendUntil?: string;
  /**
   * Its merchant is stopped by Credit's daily limit (reason "quota"): when
   * it sends again (ISO). The payments queued behind wait for it too.
   */
  quotaResumeAt?: string;
  /**
   * Its merchant's Credit balance ran short (reason "funds"): retried until
   * then (ISO), when it stops if still short. The payments queued behind
   * wait for it too (docs/payout-stop-design.md §1). Absent with that
   * reason: no time to give.
   */
  fundsStopAt?: string;
  /** 转入🐟额 can be chosen now, and what it brings; absent otherwise. */
  convert?: { credit: string; fee: string; feePercent: number };
  /** Converted, or about to be; absent otherwise. */
  conversion?: ClaimConversionView;
};
/** `resendUntil` is until when its claimant may send it again, not its sender. */
export type MerchantPayment = Omit<PaymentView, "convert" | "conversion"> & {
  /** Refused for want of an account: converted by itself once that is over. */
  convertsAfter?: true;
  conversion?: PaymentConversion;
  amount: string;
  businessNo: string;
  externalOrderId: string | null;
  createdAt: string;
  nextRunAt: string;
} & (
    | {
        source: "claim";
        claimId: string;
        activityId: string;
        acceptanceId: null;
      }
    | {
        source: "acceptance";
        claimId: null;
        activityId: null;
        acceptanceId: string;
      }
  );
export type PaymentAttemptView = {
  clientId?: string | null;
  identityCorrectionVersion?: number;
  noOrderEvidence?: string | null;
  recipientUsername: string | null;
  purpose: "recovery" | "probe";
  diagnosticSummary: string | null;
  httpStatus: number | null;
  id: string;
  operation: "send" | "query";
  outcome: string;
  reason: string | null;
  credentialVersion: number;
  startedAt: string;
  finishedAt: string | null;
};
/** A payment whose result is unknown, and which the site sends again itself. */
export type PaymentResend = {
  /**
   * What came of its sends. `refused`: Credit turned down the last and made
   * no order; `unknown`: nobody knows yet whether one of them was paid.
   */
  after: "refused" | "unknown";
  /**
   * Only once its sender has added LDC to the merchant: Credit refused it, or
   * the payment the merchant is waiting at, for want of them.
   */
  needsFunds: boolean;
  /** When it goes (ISO); null once that is past, or when nobody can say. */
  at: string | null;
};
export type MerchantPaymentDetail = MerchantPayment & {
  /**
   * Absent or null: its result is known, or the site does not count on
   * sending it again (the rule of 要处理, apps/api/src/payments/queries.ts).
   */
  resend?: PaymentResend | null;
  config?: {
    originalClientId: string;
    effectiveClientId: string;
    credentialVersion: number;
    identityCorrectionVersion: number;
    canRepairCredentials: boolean;
  };
  identityCorrections?: {
    version: number;
    originalClientId: string;
    correctedClientId: string;
    evidence: "never_sent" | "rejected_no_order";
    createdAt: string;
  }[];
  recipientProfile: PublicUserProfile | null;
  recoveryPolicy: "claim_same_order_v1" | null;
  firstSendAt: string | null;
  /**
   * When it ended 发放失败 (status failed; ISO), null otherwise: its 经过
   * shows it then, not at its last request (a lapsed 重新发送 ends up to 20
   * minutes after it, 2026-12-02).
   */
  endedAt: string | null;
  usernameCorrection: {
    originalUsername: string;
    correctedUsername: string;
    createdAt: string;
  } | null;
  nextAction: "query" | "send" | "none";
  nextSendAt: string | null;
  nextQueryAt: string | null;
  sendBlockReason: string | null;
  orderObservedAt: string | null;
  orderEvidence: "receipt" | "query" | "duplicate" | null;
  retryAuthorization: {
    policy: "same_order_v1";
    maxAdditionalSends: number;
    usedAdditionalSends: number;
    expiresAt: string;
    revokedAt: string | null;
  } | null;
  duplicateProbe: {
    status:
      | "pending"
      | "sending"
      | "reconciling"
      | "awaiting_evidence"
      | "passed"
      | "inconclusive"
      | "conflict";
    baselineExternalOrderId: string;
    permitConsumedAt: string | null;
    nextRunAt: string;
    queryCount: number;
    reason: string | null;
    protocolVerifiedAt: string | null;
    backendVerifiedAt: string | null;
  } | null;
  recipientId: string;
  recipientUsername: string | null;
  attemptCount: number;
  reconciliationCount: number;
  unknownOutcome: boolean;
  sendAcknowledgedAt: string | null;
  attempts: PaymentAttemptView[];
  nextAttemptsCursor: string | null;
};
export type MerchantPaymentList = {
  items: MerchantPayment[];
  nextCursor: string | null;
};
/**
 * A reward's 发放, one set of words everywhere: the site, the 社区小程序,
 * the share image, 私信 and the 站长's pages (docs/payout-stop-design.md §2).
 */
export const PAYMENT_LABELS: Record<PaymentState, string> = {
  pending: "待发放",
  sending: "发放中",
  reconciling: "结果核对中",
  waiting: "发放暂停",
  confirmed: "已发放",
  attention: "发放异常",
  failed: "发放失败",
};

/**
 * A merchant whose Credit balance ran short: its payments are retried this
 * many days from its oldest reward not yet paid; then the ones never sent
 * are stopped (failed, reason "funds") and its open 红包 end
 * (docs/payout-stop-design.md §1). Every sentence that names the wait reads
 * its days from here, none writes its own “3 天” (sweep 2026-11-21, A3).
 */
export const PAYOUT_FUNDS_WAIT_DAYS = 3;
export const PAYOUT_FUNDS_WAIT_MS = PAYOUT_FUNDS_WAIT_DAYS * 86_400_000;

/**
 * 每人上限 (docs/payout-cap-design.md §1): what one person can get from a
 * 商户直发 LDC 红包. Credit lets an account pay out 800–2000 LDC a day, by
 * its level: 800 goes through on every level, 2000 on none above it. A
 * 红包 that turns on 「单份可以超过 800 LDC」 (`largeShares`) may go up to
 * the second; one share over the first that Credit refuses for the day's
 * limit is tried once more the next day, then ends failed (§3).
 */
export const PAYOUT_SAFE_SHARE_MINOR = 80_000;
export const PAYOUT_MAX_SHARE_MINOR = 200_000;
/** The cap of one share, in 分, with 「单份可以超过 800 LDC」 or without. */
export function payoutShareCap(largeShares: boolean | undefined) {
  return largeShares ? PAYOUT_MAX_SHARE_MINOR : PAYOUT_SAFE_SHARE_MINOR;
}
/**
 * After the day's limit refuses a payment, a merchant tries at most this
 * many more that day, each smaller than the smallest refused (§2).
 */
export const QUOTA_MORE_TRIES = 5;

export function paymentLabel(mode: PaymentMode, status: PaymentState): string {
  if (status === "confirmed") {
    return mode === "simulation" ? "模拟发放已确认" : "已发放";
  }
  return PAYMENT_LABELS[status];
}
