import {
  CONVERSION_REFUSALS,
  formatCount,
  type Merchant,
  type MerchantPayment,
  type MerchantPaymentDetail,
  PAYMENT_LABELS,
  PAYMENT_RESEND_MINUTES,
  PAYOUT_FUNDS_WAIT_DAYS,
  type PaymentView,
} from "@hb/contracts";
import { type ChipTone, paymentTone } from "./hongbao-text";
import { afterWord, clockLabel, openingLabel } from "./roster-time";

/** Where a sender tops up the 集市应用 that pays (LINUX DO Credit). */
export const CREDIT_MERCHANT_URL = "https://credit.linux.do/merchant";

/** A conversion as either side reads it. */
type AnyConversion = PaymentView["conversion"] | MerchantPayment["conversion"];

/** What a payment's state is read from: the claimant's view or the sender's. */
type LabelledPayment = Pick<PaymentView, "status" | "reason"> & {
  resendUntil?: string;
  convertsAfter?: true;
  conversion?: AnyConversion;
};

/** Which of the claim's two payments a sender's row is; null for a claimant. */
const rowOf = (conversion: AnyConversion) =>
  conversion && "role" in conversion ? conversion : null;

/**
 * A reward's state in words, one function for the claimant, the sender and
 * the 站长 (docs/claim-convert-design.md §2): its 转入🐟额 first, then
 * 待重新发送 while its claimant can still send it again, then PAYMENT_LABELS.
 */
export function payoutLabel(payment: LabelledPayment): {
  text: string;
  tone: ChipTone;
} {
  const { status, reason, resendUntil, conversion } = payment;
  const row = rowOf(conversion);
  // With via direct there is no other payment: the refused one stands for it.
  if (row?.role === "original" && row.via === "payment")
    return { text: "已改为转入🐟额", tone: "neutral" };
  if (conversion?.status === "done")
    return { text: "已转入🐟额", tone: "success" };
  if (
    conversion?.status === "waiting" ||
    // The sender's side of waiting: its claimant's time is over, and the
    // 5-minute job is to convert it.
    (payment.convertsAfter && !resendUntil && status !== "failed") ||
    // Refused by Credit: the same job ends it. The 站长's list has it as is.
    (conversion?.status === "sending" &&
      status !== "failed" &&
      (status !== "attention" || CONVERSION_REFUSALS.includes(reason ?? "")))
  )
    return { text: "正在转入🐟额", tone: "warning" };
  if (status === "attention" && reason === "recipient" && resendUntil)
    return { text: "待重新发送", tone: "warning" };
  return { text: PAYMENT_LABELS[status], tone: paymentTone(status) };
}

/**
 * 发放失败, and why: one sentence for each page that shows it (sweep
 * 2026-11-21, A3; docs/payout-stop-design.md §3, §4). A claim's payment
 * ends so in three ways (migrations 0070 and 0076): its merchant short of
 * funds through the whole wait, no Credit account by the end of its
 * 重新发送, or a share over 800 LDC the day's limit refused on two days
 * (docs/payout-cap-design.md §3). A 转入🐟额 Credit refused is a fourth
 * (docs/claim-convert-design.md §2.1, §8.4), a payment to its claimant it
 * refused for good a fifth (CLAIM_REFUSALS, migration 0096). The claimant
 * reads of the 红包作者's merchant and their own account; the sender and the
 * 站长, of the 商户 and the 收款人.
 */
export function failedPaymentNote(
  payment: Pick<PaymentView, "reason"> & { conversion?: AnyConversion },
  reader: "claimant" | "sender" = "sender",
) {
  const claimant = reader === "claimant";
  if (
    payment.reason === "convert" ||
    // As the 站长's pages have it, in the payment's own reason.
    (rowOf(payment.conversion)?.role === "payment" &&
      payment.reason !== "funds" &&
      payment.reason !== "quota")
  )
    return claimant
      ? "系统未能把这份奖励转入🐟额，本次奖励发放已终止。"
      : "Credit 站拒绝了这笔付款，未能转入对方的🐟额，本次发放已终止。";
  if (payment.reason === "funds")
    return claimant
      ? `红包作者的 LDC 商户余额不足，系统自动重试 ${PAYOUT_FUNDS_WAIT_DAYS} 天仍未成功，本次奖励发放已终止。`
      : `商户余额不足，系统自动重试 ${PAYOUT_FUNDS_WAIT_DAYS} 天仍未成功，本次发放已终止。`;
  if (payment.reason === "quota")
    return claimant
      ? "这一份超过了红包作者在 Credit 站每天能发出的额度，第二天重试仍未成功，本次奖励发放已终止。"
      : "这一份超过了商户在 Credit 站每天能发出的额度，第二天重试仍未成功，本次发放已终止。";
  if (payment.reason === "recipient")
    return claimant
      ? "LINUX DO Credit 站未找到你的账户，重新发送期限已过，本次奖励发放已终止。"
      : "收款人没有 LINUX DO Credit 账户，重新发送期限已过，本次发放已终止。";
  if (payment.reason === "self_payment")
    return claimant
      ? "你的 Credit 账户就是这个红包的付款账户，不能付给自己，本次奖励发放已终止。"
      : "收款人就是付款的账号，Credit 站不能付给自己，本次发放已终止。";
  if (payment.reason === "validation")
    return claimant
      ? "Credit 站没有接受这笔付款，本次奖励发放已终止。"
      : "Credit 站没有接受这笔订单，本次发放已终止。";
  // Any other reason: that it is over, without guessing why.
  return "本次发放已终止，奖励没有发出。";
}

/** 发放暂停 for funds: until when it is retried (payout-stop §3). */
export function fundsWaitNote(stopAt: string) {
  return `红包作者的 LDC 商户余额不足，奖励暂未发放。系统将自动重试，直至 ${openingLabel(Date.parse(stopAt))}；届时仍未成功，本次发放将终止。`;
}

/** 发放暂停 for the day's limit: when it goes on (payout-stop §3). */
export function quotaNote(resumeAt?: string) {
  const when = quotaResumeWords(resumeAt);
  return `红包作者今日在 Credit 站的发放额度已用完，系统将${when === "稍后" ? "稍后" : `于${when}`}自动继续发放。`;
}

/**
 * A send Credit turned down in words this site does not know: no order was
 * made (UNKNOWN_REFUSAL_RETRY_MS, apps/api/src/payments/recovery.ts), though
 * its outcome is kept as unknown until a lookup finds none.
 */
export const refusedUnread = (attempt: {
  operation: string;
  outcome: string;
  reason: string | null;
  httpStatus: number | null;
}) =>
  attempt.operation === "send" &&
  attempt.outcome === "unknown" &&
  attempt.reason === "http" &&
  attempt.httpStatus === 400;
export const REFUSED_UNREAD = "Credit 站没有接受这次发送，原因不明";

export function paymentAttemptOutcome(outcome: string) {
  const labels: Record<string, string> = {
    started: "进行中",
    succeeded: "成功",
    rejected: "没通过",
    unknown: "结果不明",
  };
  return labels[outcome] ?? "等待核对";
}

/**
 * A payment's reason code in words. A code with no words of its own gets
 * `fallback`: the merchant's catch-all, unless the caller has a better one.
 */
export function paymentReason(
  reason: string | null,
  fallback: string | null = "付款任务正在等待处理，请查看商户状态。",
) {
  if (!reason) return null;
  const labels: Record<string, string> = {
    unknown: "付款结果不明，正在核对原订单。",
    funds: "LDC 商户余额不足，奖励暂未发放，系统将自动重试。",
    quota:
      "今日在 Credit 站的发放额度已用完，系统将于明天 0 点后自动继续发放。",
    credentials:
      "商户的 Client ID 或密钥未通过检查，发放已暂停，等待红包作者更新。",
    conflict: "订单信息对不上，要核对原订单。",
    query_unavailable: "暂时查不到订单状态，系统会继续核对。",
    query_delayed: "订单查询有延迟，系统会继续核对。",
    checking_not_found: "暂时没查到这笔订单，系统会继续核对。",
    interrupted: "处理中途断开了，系统会继续核对原订单。",
    network: "没连上 Credit 站，还不确定有没有发出，系统会继续核对原订单。",
    timeout:
      "Credit 站太久没有回应，还不确定有没有发出，系统会继续核对原订单。",
    http: "Credit 站出错了，还不确定有没有发出，系统会继续核对原订单。",
    redirect:
      "Credit 站把请求转到了别的地址，系统没有跟过去，会继续核对原订单。",
    invalid_response:
      "Credit 站的回复无法识别，还不确定有没有发出，系统会继续核对原订单。",
    recipient: `收款人还没有 LINUX DO Credit 账户，发放已暂停；领取者可在 ${PAYMENT_RESEND_MINUTES} 分钟内注册后重新发送一次，逾期本次发放将终止。`,
    resend: "领取者已重新发送，系统先核对原订单再发放。",
    self_payment: "收款人就是付款的账号，不能付给自己，发放已暂停。",
    configuration: "Credit 站找不到这个集市应用的支付配置，发放已暂停。",
    validation: "订单内容没有被接受，发放已暂停。",
    throttled: "请求太频繁，系统会等到允许的时间再继续。",
    upstream_pending: "已查到订单，Credit 站还没确认完成，系统会继续查。",
    duplicate_order: "Credit 站已经有同一业务号的订单，系统会继续核对原订单。",
    retry_not_authorized: "这笔付款没有重发原订单的许可。",
    retry_expired: "重发原订单的许可已到期，系统只核对，不再发送。",
    retry_revoked: "重发原订单的许可已撤销，系统只核对，不再发送。",
    retry_exhausted: "重发原订单的次数已用完，系统只核对，不再发送。",
    order_observed: "已查到原订单，不再发送，系统会继续核对。",
    query_required: "要先核对原来的业务号，再决定怎么处理。",
    send_blocked: "这笔订单不能再发送，系统只继续核对。",
    not_due: "还没到发送的时间。",
    unsupported: "此任务不支持当前恢复操作。",
    probe_query_required: "重复请求已返回原订单，继续核对后台交易记录。",
    probe_protocol_unverified: "原订单查单已确认，重复请求的协议响应仍需核实。",
    probe_backend_evidence_required: "协议核对已完成，等待后台交易记录核验。",
    probe_duplicate: "重复请求已识别到原业务号，等待独立查单核对。",
    probe_receipt: "重复请求已返回订单响应，等待独立查单核对。",
    probe_inconclusive: "重复请求验证证据不足，保留原订单信息。",
    probe_timeout: "重复请求验证未在规定时间内取得完整证据。",
    disabled: "当前运行环境未启用此真实付款操作。",
    real_disabled: "当前运行环境未启用真实付款。",
    credential_unverified:
      "当前凭证尚未通过检查，奖励已锁定，等待检查后恢复付款。",
    credential_checking: "当前凭证正在检查，奖励已锁定，等待检查后恢复付款。",
    credential_rejected:
      "当前凭证认证未通过，奖励已锁定，等待红包作者更新密钥。",
    credential_unavailable: "当前凭证暂时无法验证，奖励已锁定，等待恢复付款。",
  };
  return labels[reason] ?? fallback;
}

/** A 密钥 not checked yet, being checked, or whose check got no answer. */
const uncheckedKey = [
  "credential_unverified",
  "credential_checking",
  "credential_unavailable",
];

/** The merchant's 密钥 was turned down. */
export function keyRefused(reason: string | null) {
  return reason === "credentials" || reason === "credential_rejected";
}

/** Refused for good (CLAIM_REFUSALS), in the minutes before the job ends it. */
const endingSoon: Record<string, string> = {
  self_payment:
    "收款人就是付款的账号，Credit 站不能付给自己，系统将在几分钟内终止本次发放。",
  validation: "Credit 站没有接受这笔订单，系统将在几分钟内终止本次发放。",
};

/**
 * Why a sender's payment is held up: as paymentReason, but one that 转入🐟额
 * follows says so (docs/claim-convert-design.md §8.4), and to its sender,
 * whose merchant it is, the 密钥 is their own to fix. A list's payment has
 * no `config`: which 集市应用 it is about is not known there. One refused
 * for good waits for nobody: the 5-minute job ends it.
 */
export function heldPaymentReason(
  payment: Pick<MerchantPayment, "reason" | "convertsAfter"> &
    Partial<Pick<MerchantPaymentDetail, "config" | "source" | "status">>,
  reader: "sender" | "admin" = "sender",
) {
  const { reason, config } = payment;
  if (payment.convertsAfter && reason === "recipient")
    return `收款人还没有 LINUX DO Credit 账户，发放已暂停；领取者可在 ${PAYMENT_RESEND_MINUTES} 分钟内重新发送一次或转入🐟额，逾期系统将自动转入对方的🐟额。`;
  if (
    payment.source === "claim" &&
    payment.status === "attention" &&
    reason &&
    reason in endingSoon
  )
    return endingSoon[reason] ?? null;
  if (reader === "sender" && reason) {
    if (keyRefused(reason))
      return !config
        ? "商户密钥未通过检查，发放已暂停。"
        : config.canRepairCredentials
          ? "原来集市应用的密钥未通过检查，发放已暂停。"
          : "你的商户密钥未通过检查，发放已暂停。";
    if (reason === "credential_unavailable")
      return "暂时无法检查密钥，系统稍后会再查。";
    if (uncheckedKey.includes(reason))
      return "正在等待密钥检查，通过后自动继续发放。";
  }
  return paymentReason(reason);
}

/**
 * heldPaymentReason and failedPaymentNote in a few words, for a row on a
 * phone: never cut there. Null when the time says enough.
 */
export function shortPaymentReason(
  payment: Pick<MerchantPayment, "status" | "reason" | "conversion">,
): string | null {
  const { status, reason } = payment;
  if (status === "confirmed" || !reason) return null;
  if (status === "failed") {
    const ended: Record<string, string> = {
      funds: "商户余额不足",
      recipient: "没有 Credit 账户",
      quota: "超过每日额度",
      convert: "未能转入🐟额",
      self_payment: "不能付给自己",
      validation: "订单未被接受",
    };
    // As failedPaymentNote: a 转入🐟额's, whatever Credit said to it.
    const converting =
      payment.conversion?.role === "payment" &&
      reason !== "funds" &&
      reason !== "quota";
    return ended[converting ? "convert" : reason] ?? null;
  }
  if (keyRefused(reason)) return "密钥未通过检查";
  if (uncheckedKey.includes(reason)) return "等待检查密钥";
  const held: Record<string, string | null> = {
    funds: "商户余额不足",
    quota: "今日额度已用完",
    recipient: "没有 Credit 账户",
    self_payment: "不能付给自己",
    configuration: "集市应用不可用",
    validation: "订单未被接受",
    conflict: "订单信息对不上",
    throttled: "请求太频繁，稍后再发",
    // Nothing went out, so there is no order to check.
    disabled: null,
    real_disabled: null,
  };
  if (reason in held) return held[reason] ?? null;
  return status === "attention" ? "点开看原因" : "正在核对原订单";
}

/**
 * What a claimant is told of a payment Credit turned down for good, in the
 * minutes before the 5-minute job ends it (failedPaymentNote then); null
 * for others.
 */
export const refusedNote = ({
  status,
  reason,
}: Pick<PaymentView, "status" | "reason">) => {
  if (status !== "attention") return null;
  if (reason === "self_payment")
    return "你的 Credit 账户就是这个红包的付款账户，不能付给自己，系统将在几分钟内终止本次奖励发放。";
  if (reason === "validation")
    return "Credit 站没有接受这笔付款，系统将在几分钟内终止本次奖励发放。";
  return null;
};

/**
 * What a request met, once it is over: what happened then, without what
 * the site was to do next (it has done it since).
 */
export function pastPaymentReason(reason: string) {
  if (keyRefused(reason)) return "密钥未通过检查";
  const labels: Record<string, string> = {
    funds: "商户余额不足",
    quota: "当天的额度已用完",
    recipient: "收款人没有 LINUX DO Credit 账户",
    self_payment: "收款人就是付款的账号，不能付给自己",
    configuration: "找不到这个集市应用的支付配置",
    validation: "订单内容没有被接受",
    conflict: "订单信息对不上",
    throttled: "请求太频繁",
    checking_not_found: "没有查到订单",
    query_unavailable: "没有查到订单状态",
    query_delayed: "订单查询有延迟",
    interrupted: "处理中途断开了",
    network: "没连上 Credit 站",
    timeout: "Credit 站太久没有回应",
    http: "Credit 站出错了",
    redirect: "Credit 站把请求转到了别的地址",
    invalid_response: "Credit 站的回复无法识别",
    upstream_pending: "已查到订单，Credit 站还没确认完成",
    duplicate_order: "Credit 站已经有同一业务号的订单",
  };
  return labels[reason] ?? paymentReason(reason)?.replace(/。$/u, "") ?? "";
}

/**
 * Whether this row is the money that went into the claimant's 🐟额: the
 * payment to the 站长, or, when the sender is the 站长, the refused one.
 */
export function convertedPayment(payment: Pick<MerchantPayment, "conversion">) {
  const { conversion } = payment;
  return conversion?.role === "payment" || conversion?.via === "direct";
}

/**
 * What is said of a payment whose result is unknown and which the site sends
 * again by itself (`resend`), its sentences without the last mark: 经过 has
 * them so. Null for any other. A refusal made no order; with no answer
 * nobody can say so, and it is looked up before it goes again.
 */
export function resendNote(
  { resend }: Pick<MerchantPaymentDetail, "resend">,
  now = Date.now(),
): { title: string | null; text: string; step: string } | null {
  if (!resend) return null;
  const refused = "Credit 站没有接受上次发送";
  const unknown = "还不知道上次发送有没有到账";
  const look = "系统会先查原订单，没查到就再发一次，不会重复付款";
  if (resend.needsFunds) {
    const after = resend.after === "unknown" ? unknown : refused;
    return {
      title: "商户余额不足，补足以后才能再发",
      text: `${after}。补足以后，${look}`,
      step: `${after}。商户余额不足，补足以后才能再发`,
    };
  }
  if (resend.after === "unknown") {
    const text = `${unknown}，${look}`;
    return { title: null, text, step: text };
  }
  const at = resend.at === null ? Number.NaN : Date.parse(resend.at);
  const when = at > now ? `约在${afterWord(clockLabel(at, now))} ` : "核对以后";
  return {
    title: "上次没有发成，会自动再发一次",
    text: `${refused}。系统${when}再发，不会重复付款，不用处理`,
    step: `${refused}，${when}自动再发一次`,
  };
}

export function paymentNextAction(action: MerchantPaymentDetail["nextAction"]) {
  return { query: "核对原订单", send: "等待发送", none: "暂时没有" }[action];
}

export function paymentOrderEvidence(
  evidence: MerchantPaymentDetail["orderEvidence"],
) {
  if (!evidence) return "还没查到订单";
  return {
    receipt: "发放时 Credit 站返回了订单",
    query: "查单时查到了订单",
    duplicate: "Credit 站已有同一业务号的订单",
  }[evidence];
}

export function duplicateProbeActive(
  probe: MerchantPaymentDetail["duplicateProbe"],
) {
  return (
    probe !== null &&
    ["pending", "sending", "reconciling", "awaiting_evidence"].includes(
      probe.status,
    )
  );
}

/** Why a merchant's 密钥 check did not pass. */
export function credentialReason(reason: string | null) {
  const labels: Record<string, string> = {
    credentials: "凭证认证未通过，请核对 Client ID 和密钥。",
    configuration: "商户配置无法用于验证，请核对 Client ID 和密钥。",
    interrupted: "凭证验证已中断，暂时无法确认结果。",
    network: "没连上 Credit 站，暂时无法验证凭证。",
    timeout: "Credit 站太久没有回应，暂时无法确认凭证。",
    http: "Credit 站出错了，暂时无法验证凭证。",
    redirect: "Credit 站把请求转到了别的地址，暂时无法确认凭证。",
    invalid_response: "Credit 站的回复无法识别，暂时无法验证凭证。",
  };
  return (reason && labels[reason]) || "凭证暂时无法确认，请稍后再查看。";
}

/**
 * When a merchant stopped by Credit's daily limit sends again, in words:
 * past midnight in Shanghai (where Credit's day turns), or in a few
 * minutes when that midnight has just passed.
 */
export function quotaResumeWords(resumeAt?: string, now = Date.now()) {
  const at = resumeAt ? Date.parse(resumeAt) : Number.NaN;
  if (!Number.isFinite(at)) return "0 点额度恢复后";
  const day = (ms: number) => Math.floor((ms + 8 * 3_600_000) / 86_400_000);
  if (at <= now) return "稍后";
  return day(at) > day(now) ? "明天 0 点后" : "几分钟后";
}

type MerchantStanding = Pick<
  Merchant,
  "pausedReason" | "fundsStopAt" | "credentialVerification"
>;

/**
 * No money at Credit 站, whatever the engine's last word (payout-stop §4),
 * and with no time to give either (`fundsStopAt` null).
 */
export const merchantShort = (merchant: MerchantStanding) =>
  merchant.fundsStopAt !== undefined || merchant.pausedReason === "funds";

/**
 * Its 密钥 is refused: the one in use by its check, or by the last payment
 * where no check has said since. Why sending stopped stays over a 密钥
 * changed after it, until the next payment goes.
 */
export function merchantKeyRefused(merchant: MerchantStanding) {
  const { status } = merchant.credentialVerification;
  return (
    status === "rejected" ||
    (keyRefused(merchant.pausedReason) &&
      status !== "checking" &&
      status !== "passed")
  );
}

/**
 * What holds a merchant's payments back, when its owner is to hear of it.
 * `pausedReason` is the engine's last word on it, and between a payment's
 * sending and its check that is "unknown", for a moment, on every one:
 * nobody is told of those.
 */
export function merchantPausedFor(
  merchant: MerchantStanding,
): "funds" | "credentials" | "quota" | null {
  if (merchantShort(merchant)) return "funds";
  if (merchantKeyRefused(merchant)) return "credentials";
  return merchant.pausedReason === "quota" ? "quota" : null;
}

/** A merchant's sending is paused: why, briefly, and what happens next. */
export function merchantPause(
  reason: string,
  /**
   * For the daily limit: when it sends again, and how many wait for it;
   * for funds, when its unsent payments stop (payout-stop §4).
   */
  quota: {
    resumeAt?: string;
    queued?: number;
    stopAt?: string | null;
    /** On 付款记录: not what it means for its 红包, the merchant page has it. */
    brief?: boolean;
    /** A 历史商户: it opens no new 红包 anyway. */
    legacy?: boolean;
  } = {},
) {
  const short: Record<string, string> = {
    funds: "商户余额不足",
    quota: "今日在 Credit 站的发放额度已用完",
    credentials: "商户的 Client ID 或密钥未通过检查",
    credential_rejected: "商户的 Client ID 或密钥未通过检查",
  };
  const queued = quota.queued ? `，${formatCount(quota.queued)} 笔在排队` : "";
  const when = quotaResumeWords(quota.resumeAt);
  const stops = quota.stopAt
    ? `${openingLabel(Date.parse(quota.stopAt))} 前仍不足，没发出的奖励会终止发放，进行中的红包也会结束。`
    : "";
  return {
    title: `发放已暂停：${short[reason] ?? (paymentReason(reason) ?? "").replace(/。$/u, "")}`,
    text:
      reason === "funds"
        ? [
            quota.queued && !quota.brief
              ? `还有 ${formatCount(quota.queued)} 笔付款未完成，补足余额后自动继续。`
              : "在 Credit 站补足余额后，系统会自动继续发放。",
            stops,
            quota.brief
              ? ""
              : `在此期间，用它发的红包暂停领取${quota.legacy ? "" : "，也不能开放新红包"}。`,
          ].join("")
        : reason === "quota"
          ? `系统将${when === "稍后" ? "稍后" : `于${when}`}自动继续发放${queued}，无需在此操作。领取不受影响。`
          : keyRefused(reason)
            ? quota.brief
              ? "更新密钥、检查通过后，系统会自动继续发放。"
              : "密钥检查通过后，系统会自动继续发放。领取不受影响。"
            : "条件满足后系统将自动继续发放，无需在此操作。领取不受影响。",
  };
}
