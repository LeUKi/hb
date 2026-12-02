import {
  type AccountPaymentDetail,
  type AccountPaymentFilter,
  type AccountPaymentList,
  type MerchantPaymentDetail,
  PAYMENT_RESEND_WINDOW_MS,
  PAYOUT_FUNDS_WAIT_DAYS,
  type PaymentAttemptView,
} from "@hb/contracts";
import { useInfiniteQuery, useQuery } from "@tanstack/react-query";
import { useMerchantIdentity } from "./merchants";
import {
  duplicateProbeActive,
  failedPaymentNote,
  paymentAttemptOutcome,
  paymentReason,
} from "./payment-display";
import { clockLabel } from "./roster-time";

// 付款记录 (/payments, 🧾) and 付款详情 (/payments/<编号>): the account's
// payments across its merchants, and how one of them got where it is.

// Keyed by the sign-in (`useMerchantIdentity`), like the merchants: the
// cache keeps them while the session is read again, and drops them when it
// changes.
export const paymentKeys = {
  list: (identity: string) =>
    ["merchant-private", identity, "account-payments"] as const,
  detail: (identity: string, id: string) =>
    ["merchant-private", identity, "account-payment", id] as const,
};

/** The account's payments grouped by 红包 (or one 红包's), 20 at a time. */
export function useAccountPaymentPages(
  userId: string,
  filter: AccountPaymentFilter,
  activityId?: string,
) {
  const session = useMerchantIdentity(userId);
  return useInfiniteQuery({
    queryKey: [
      ...paymentKeys.list(session.identity),
      activityId ?? "*",
      filter,
    ],
    enabled: session.enabled,
    initialPageParam: null as string | null,
    queryFn: async ({ pageParam, signal }) => {
      const query = new URLSearchParams({ status: filter });
      if (activityId) query.set("activity", activityId);
      if (pageParam) query.set("cursor", pageParam);
      return session.read<AccountPaymentList>(
        await fetch(`/api/me/payments?${query.toString()}`, {
          signal,
          cache: "no-store",
        }),
      );
    },
    getNextPageParam: (last) => last.nextCursor,
    retry: false,
    // Another filter's payments stay, dimmed, until this one's are in —
    // the same merchant identity's and the same 红包's only.
    placeholderData: (previous, previousQuery) =>
      previousQuery?.queryKey[1] === session.identity &&
      previousQuery.queryKey[3] === (activityId ?? "*")
        ? previous
        : undefined,
    // Every loaded page is read again each time: often while payments are
    // on their way, once a minute otherwise, so a new claim's still shows
    // (docs/redesign/07 §8).
    refetchInterval: (query) => {
      const summary = query.state.data?.pages[0]?.summary;
      return !summary || summary.openCount - summary.attentionCount > 0
        ? 15_000
        : 60_000;
    },
    refetchIntervalInBackground: false,
  });
}

/** One payment; read again while it may still move on. */
export function useAccountPayment(userId: string, id: string) {
  const session = useMerchantIdentity(userId);
  return useQuery({
    queryKey: paymentKeys.detail(session.identity, id),
    enabled: session.enabled,
    queryFn: async ({ signal }) =>
      session.read<AccountPaymentDetail>(
        await fetch(`/api/me/payments/${encodeURIComponent(id)}`, {
          signal,
          cache: "no-store",
        }),
      ),
    retry: false,
    refetchInterval: (query) => {
      const payment = query.state.data?.payment;
      return payment?.status === "confirmed" &&
        !duplicateProbeActive(payment.duplicateProbe)
        ? false
        : 15_000;
    },
  });
}

export type PaymentStep = {
  at: number;
  title: string;
  detail?: string;
  /** done: green; now: where it stands; warn / stop: went wrong. */
  tone: "done" | "now" | "warn" | "stop";
};

const time = (value: string | null | undefined) =>
  value ? Date.parse(value) : null;

/** The current merchant's key failed: the sender fixes it on /merchant. */
export function needsMerchantKey(payment: MerchantPaymentDetail) {
  return (
    payment.status === "waiting" &&
    !payment.config?.canRepairCredentials &&
    (payment.reason === "credentials" ||
      payment.reason === "credential_rejected")
  );
}

/** LDC's 收款人不存在: the claimant may send it again (resend-rules.ts). */
const refusedForRecipient = (attempt: PaymentAttemptView) =>
  attempt.operation === "send" &&
  attempt.outcome === "rejected" &&
  attempt.reason === "recipient";

/** What LDC made of a send, in a phrase. */
function sendDetail(attempt: PaymentAttemptView) {
  if (attempt.outcome === "succeeded") return "LDC 已建单";
  if (attempt.outcome === "started") return "正在等 LDC 回应";
  // What it means for the claimant is the next step's (等领取者重新发送).
  if (refusedForRecipient(attempt))
    return "LDC 拒绝：收款人还没有 LINUX DO Credit 账户";
  const reason = paymentReason(attempt.reason)?.replace(/。$/u, "");
  if (attempt.outcome === "rejected")
    return reason ? `LDC 拒绝：${reason}` : "LDC 拒绝了这次请求";
  return reason ?? "没有收到结果";
}

/**
 * 经过: what happened to the payment, for people (06 §9): created, sent to
 * LDC and how LDC answered, then where it stands now. 处理记录 keeps every
 * request as it was. Refused for want of a Credit account, it waits for its
 * claimant to send it again until a deadline (等领取者重新发送), shows when
 * they did (领取者重新发送), and ends 发放失败 when it ended, not at its
 * last request (2026-12-02: one sent 21:46:19 read 发放失败 21:46:19, and
 * ended 22:05:18).
 */
export function paymentSteps(
  payment: MerchantPaymentDetail,
  options: { draw: boolean; recipient: string },
): PaymentStep[] {
  const created = Date.parse(payment.createdAt);
  const steps: PaymentStep[] = [
    {
      at: created,
      title: options.draw ? "中奖，创建付款" : "领取成功，创建付款",
      detail: `${payment.amount} LDC 付给 ${options.recipient}`,
      tone: "done",
    },
  ];
  const sends = payment.attempts
    .filter((attempt) => attempt.operation === "send")
    .sort((a, b) => Date.parse(a.startedAt) - Date.parse(b.startedAt));
  const first = sends[0];
  const firstAt = first
    ? Date.parse(first.startedAt)
    : time(payment.firstSendAt);
  if (firstAt !== null)
    steps.push({
      at: firstAt,
      title: "发给 LDC",
      detail: first ? sendDetail(first) : "已发出",
      tone:
        !first || first.outcome === "succeeded"
          ? "done"
          : payment.status === "failed" ||
              (payment.status === "attention" && !refusedForRecipient(first))
            ? "stop"
            : "warn",
    });
  const latest = Math.max(
    created,
    firstAt ?? 0,
    ...payment.attempts.map((attempt) => Date.parse(attempt.startedAt)),
    time(payment.orderObservedAt) ?? 0,
  );
  // 收款人不存在: from the first such answer, the claimant has the window
  // (the server counts it so too, resend-rules.ts).
  const refusal = sends.find(refusedForRecipient);
  const refusedAt = refusal
    ? (time(refusal.finishedAt) ?? Date.parse(refusal.startedAt))
    : null;
  const resendBy =
    refusedAt === null ? null : refusedAt + PAYMENT_RESEND_WINDOW_MS;
  const held =
    payment.status === "attention" && payment.sendBlockReason === "recipient";
  // Sent again: the first request after the refusal (a check of the order
  // comes first), and how the send after it went.
  const again =
    refusedAt === null
      ? []
      : payment.attempts
          .filter((attempt) => Date.parse(attempt.startedAt) > refusedAt)
          .sort((a, b) => Date.parse(a.startedAt) - Date.parse(b.startedAt));
  if (refusedAt !== null && resendBy !== null) {
    steps.push({
      at: refusedAt,
      title: "等领取者重新发送",
      detail: `领取者可在 ${clockLabel(resendBy, refusedAt)} 前注册 Credit 账户后重新发送一次`,
      tone: held ? "now" : "done",
    });
    const resent = again[0];
    if (resent) {
      const send = again.find((attempt) => attempt.operation === "send");
      steps.push({
        at: Date.parse(resent.startedAt),
        title: "领取者重新发送",
        detail: !send
          ? "先核对原订单，再发给 LDC"
          : refusedForRecipient(send)
            ? "LDC 仍然拒绝：收款人还没有 LINUX DO Credit 账户"
            : sendDetail(send),
        tone:
          !send || send.outcome === "succeeded"
            ? "done"
            : payment.status === "failed"
              ? "stop"
              : "warn",
      });
    }
  }
  const lastQuery = payment.attempts
    .filter((attempt) => attempt.operation === "query")
    .map((attempt) => Date.parse(attempt.startedAt))
    .sort((a, b) => b - a)[0];
  switch (payment.status) {
    case "confirmed":
      steps.push({
        at: time(payment.confirmedAt) ?? latest,
        title: "已发放",
        detail: confirmedBy(payment),
        tone: "done",
      });
      break;
    case "attention":
      // Held for its claimant: 等领取者重新发送 says where it stands.
      if (!held)
        steps.push({
          at: latest,
          title: "发放已暂停",
          detail: "这笔付款不会自动重新发送",
          tone: "stop",
        });
      break;
    case "failed":
      steps.push({
        at: Math.max(time(payment.endedAt) ?? latest, latest),
        title: "发放失败",
        // The detail page's words, as a step: no closing mark.
        detail:
          payment.reason === "recipient" && resendBy !== null
            ? again.length
              ? "重新发送后仍然被拒，本次发放已终止"
              : `${clockLabel(resendBy, refusedAt ?? resendBy)} 前没有重新发送，本次发放已终止`
            : failedPaymentNote(payment).replace(/。$/u, ""),
        tone: "stop",
      });
      break;
    case "waiting":
      steps.push(
        payment.config?.canRepairCredentials
          ? {
              at: latest,
              title: "等待更新原来集市应用的密钥",
              detail: "这笔付款用的是更换前的应用，更新它现在的密钥后继续",
              tone: "now",
            }
          : {
              at: latest,
              title: "发放暂停",
              detail: needsMerchantKey(payment)
                ? "商户密钥更新、检查通过后自动继续"
                : payment.reason === "funds"
                  ? `商户余额不足，补足后自动继续；${PAYOUT_FUNDS_WAIT_DAYS} 天内仍不足则终止`
                  : "条件满足后自动继续",
              tone: "now",
            },
      );
      break;
    case "reconciling":
      steps.push({
        at: lastQuery ?? latest,
        title: "结果核对中",
        detail: "查清之前不会重新发送，不会重复付款",
        tone: "now",
      });
      break;
    default:
      if (firstAt === null)
        steps.push({
          at: created,
          title: "等待发送",
          detail: "系统会按计划发给 LDC",
          tone: "now",
        });
  }
  return steps.sort((a, b) => a.at - b.at);
}

/** How the payment was confirmed: by a check of the order, or as LDC said. */
export function confirmedBy(payment: MerchantPaymentDetail) {
  return payment.orderEvidence === "query" ||
    payment.attempts.some(
      (attempt) =>
        attempt.operation === "query" && attempt.outcome === "succeeded",
    )
    ? "查单确认到账"
    : "确认到账";
}

/**
 * 处理记录: each request to LDC and each order check, oldest first. `admin`
 * (网站管理) adds the HTTP status each request got, as production showed it.
 */
export function paymentAttempts(
  payment: MerchantPaymentDetail,
  { admin = false }: { admin?: boolean } = {},
) {
  return [...payment.attempts]
    .sort((a, b) => Date.parse(a.startedAt) - Date.parse(b.startedAt))
    .map((attempt) => {
      const note =
        attempt.outcome === "succeeded"
          ? attempt.operation === "send"
            ? payment.externalOrderId
              ? `已在 Credit 站下单，Credit 订单号 ${payment.externalOrderId}`
              : "已在 Credit 站下单"
            : "订单已返回"
          : (paymentReason(attempt.reason) ?? attempt.diagnosticSummary ?? "");
      const status =
        admin && attempt.httpStatus !== null
          ? `HTTP ${attempt.httpStatus}`
          : "";
      return {
        id: attempt.id,
        at: Date.parse(attempt.startedAt),
        action: attempt.operation === "send" ? "分发请求" : "订单查询",
        result: paymentAttemptOutcome(attempt.outcome),
        note: [note, status].filter(Boolean).join(" · "),
      };
    });
}
