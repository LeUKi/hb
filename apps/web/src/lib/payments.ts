import {
  type AccountPaymentDetail,
  type AccountPaymentFilter,
  type AccountPaymentList,
  CLAIM_REFUSALS,
  type MerchantPaymentDetail,
  PAYMENT_RESEND_MINUTES,
  PAYMENT_RESEND_WINDOW_MS,
  PAYOUT_FUNDS_WAIT_DAYS,
  type PaymentAttemptView,
  type PaymentConversion,
} from "@hb/contracts";
import { useInfiniteQuery, useQuery } from "@tanstack/react-query";
import { useMerchantIdentity } from "./merchants";
import {
  duplicateProbeActive,
  failedPaymentNote,
  keyRefused,
  pastPaymentReason,
  paymentAttemptOutcome,
  paymentReason,
  REFUSED_UNREAD,
  refusedUnread,
  resendNote,
} from "./payment-display";
import { clockLabel } from "./roster-time";
import { fullAmount, fullAmountText } from "./units";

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

/**
 * The account's payments grouped by 红包 (or one 红包's), 20 at a time:
 * `search` finds a recipient's name or a 本站业务号 among them.
 */
export function useAccountPaymentPages(
  userId: string,
  filter: AccountPaymentFilter,
  activityId?: string,
  search = "",
) {
  const session = useMerchantIdentity(userId);
  return useInfiniteQuery({
    queryKey: [
      ...paymentKeys.list(session.identity),
      activityId ?? "*",
      filter,
      search,
    ],
    enabled: session.enabled,
    initialPageParam: null as string | null,
    queryFn: async ({ pageParam, signal }) => {
      const query = new URLSearchParams({ status: filter });
      if (activityId) query.set("activity", activityId);
      if (search) query.set("q", search);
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
    // Another filter's (or search's) payments stay, dimmed, until this
    // one's are in — the same merchant identity's and the same 红包's only.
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
      return !summary ||
        summary.openCount - summary.attentionCount - summary.heldCount > 0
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
      // 发放失败 is over too; one turned into 🐟 waits for the other's end.
      return (payment?.status === "confirmed" ||
        (payment?.status === "failed" &&
          payment.conversion?.status !== "sending")) &&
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
    keyRefused(payment.reason)
  );
}

/** LDC's 收款人不存在: the claimant may send it again (resend-rules.ts). */
const refusedForRecipient = (attempt: PaymentAttemptView) =>
  attempt.operation === "send" &&
  attempt.outcome === "rejected" &&
  attempt.reason === "recipient";

/**
 * What LDC made of a send, in a phrase: what happened then, for its sender;
 * the 站长's pages keep each code's full words.
 */
function sendDetail(attempt: PaymentAttemptView, admin = false) {
  if (attempt.outcome === "succeeded") return "Credit 站已建单";
  if (attempt.outcome === "started") return "正在等 Credit 站回应";
  // What it means for the claimant is the next step's (等领取者重新发送).
  if (refusedForRecipient(attempt))
    return "Credit 站拒绝：收款人还没有 LINUX DO Credit 账户";
  if (refusedUnread(attempt)) return REFUSED_UNREAD;
  const reason = admin
    ? paymentReason(attempt.reason)?.replace(/。$/u, "")
    : attempt.reason && pastPaymentReason(attempt.reason);
  if (attempt.outcome === "rejected")
    return reason ? `Credit 站拒绝：${reason}` : "Credit 站拒绝了这次请求";
  return reason || "没有收到结果";
}

/** How a 转入🐟额 began (docs/claim-convert-design.md §2.2). */
const conversionCause: Record<PaymentConversion["triggeredBy"], string> = {
  claimant: "领取者选择",
  lapse: `${PAYMENT_RESEND_MINUTES} 分钟内没有选择`,
  refused: "重新发送后仍未找到账户",
};

/**
 * 经过: what happened to the payment, for people (06 §9): created, sent to
 * LDC and how LDC answered, then where it stands now. 处理记录 keeps every
 * request as it was. Refused for want of a Credit account, it waits for its
 * claimant to send it again until a deadline (等领取者重新发送), shows when
 * they did (领取者重新发送), and ends 发放失败 when it ended, not at its
 * last request (2026-12-02: one sent 21:46:19 read 发放失败 21:46:19, and
 * ended 22:05:18). Turned into 🐟 (docs/claim-convert-design.md §2.2), the
 * refused one ends with how that began, and the one to the 站长 starts from
 * it. `admin`: read from 网站管理, not by the 红包's sender.
 */
export function paymentSteps(
  payment: MerchantPaymentDetail,
  options: { draw: boolean; recipient: string; admin?: boolean },
): PaymentStep[] {
  const created = Date.parse(payment.createdAt);
  const { conversion } = payment;
  const toOwner = conversion?.role === "payment";
  // A refused one turned into 🐟 ended in no loss: not a red step.
  const lost = payment.status === "failed" && conversion?.role !== "original";
  const steps: PaymentStep[] = [
    toOwner
      ? {
          at: created,
          title: "改为转入🐟额，创建付款",
          detail: `${fullAmountText(payment.amount)} 由${options.admin ? "红包作者" : "你"}的商户发给站长的 Credit 账户`,
          tone: "done",
        }
      : {
          at: created,
          title: options.draw ? "中奖，创建付款" : "领取成功，创建付款",
          detail: `${fullAmountText(payment.amount)} 付给 ${options.recipient}`,
          tone: "done",
        },
  ];
  const sends = payment.attempts
    .filter((attempt) => attempt.operation === "send")
    .sort((a, b) => Date.parse(a.startedAt) - Date.parse(b.startedAt));
  const first = sends[0];
  // Only its latest 20 requests come with it: with more before them, the
  // first of these is not the first there was.
  const earlier = Boolean(payment.nextAttemptsCursor && payment.firstSendAt);
  const firstAt =
    first && !earlier ? Date.parse(first.startedAt) : time(payment.firstSendAt);
  if (firstAt !== null)
    steps.push({
      at: firstAt,
      title: "发给 Credit 站",
      detail: earlier
        ? payment.attemptCount > 1
          ? `前后共发送 ${payment.attemptCount} 次`
          : "已发出"
        : first
          ? sendDetail(first, options.admin)
          : "已发出",
      tone:
        !first || first.outcome === "succeeded"
          ? "done"
          : lost ||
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
  // (the server counts it so too, resend-rules.ts). The 站长's account not
  // found has nothing to wait for.
  const refusal = toOwner ? undefined : sends.find(refusedForRecipient);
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
    const by = clockLabel(resendBy, refusedAt);
    steps.push({
      at: refusedAt,
      ...(payment.convertsAfter || conversion
        ? {
            title: "等领取者选择",
            detail: `${by} 前可以重新发送一次或转入🐟额，逾期自动转入`,
          }
        : {
            title: "等领取者重新发送",
            detail: `领取者可在 ${by} 前注册 Credit 账户后重新发送一次`,
          }),
      tone: held ? "now" : "done",
    });
    const resent = again[0];
    if (resent) {
      const send = again.find((attempt) => attempt.operation === "send");
      steps.push({
        at: Date.parse(resent.startedAt),
        title: "领取者重新发送",
        detail: !send
          ? "先核对原订单，再发给 Credit 站"
          : refusedForRecipient(send)
            ? "Credit 站仍然拒绝：收款人还没有 LINUX DO Credit 账户"
            : sendDetail(send, options.admin),
        tone:
          !send || send.outcome === "succeeded"
            ? "done"
            : lost
              ? "stop"
              : "warn",
      });
    }
  }
  const lastQuery = payment.attempts
    .filter((attempt) => attempt.operation === "query")
    .map((attempt) => Date.parse(attempt.startedAt))
    .sort((a, b) => b - a)[0];
  // Its part is over: the rest is the conversion's.
  if (conversion?.role === "original") {
    const direct = conversion.via === "direct";
    steps.push({
      at: Math.max(
        time(direct ? conversion.creditedAt : payment.endedAt) ?? latest,
        latest,
      ),
      title: direct ? "已转入🐟额" : "改为转入对方的🐟额",
      detail: direct
        ? `${options.admin ? "红包作者" : "你"}是站长，不经过 Credit 站，系统已直接给对方记 ${fullAmount(conversion.credit)} 🐟`
        : conversionCause[conversion.triggeredBy],
      tone: "done",
    });
    return steps.sort((a, b) => a.at - b.at);
  }
  switch (payment.status) {
    case "confirmed":
      steps.push({
        at: time(payment.confirmedAt) ?? latest,
        ...(conversion?.status === "done"
          ? {
              title: "已转入🐟额",
              detail: `${confirmedBy(payment)}，系统已给对方记 ${fullAmount(conversion.credit)} 🐟`,
            }
          : { title: "已发放", detail: confirmedBy(payment) }),
        tone: "done",
      });
      break;
    case "attention":
      // Held for its claimant: 等领取者重新发送 says where it stands.
      if (!held)
        steps.push({
          at: latest,
          title: "发放已暂停",
          detail:
            payment.reason === "configuration"
              ? "换成新的集市应用后自动继续"
              : payment.source === "claim" &&
                  CLAIM_REFUSALS.includes(payment.reason ?? "")
                ? "系统将在几分钟内终止本次发放"
                : "这笔付款不会自动重新发送",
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
                  ? // The step is where it was last tried, which can be days
                    // after the first.
                    `${sends.length > 1 && !options.admin ? "最近一次尝试仍未成功。" : ""}商户余额不足，补足后自动继续；${PAYOUT_FUNDS_WAIT_DAYS} 天内仍不足则终止`
                  : payment.reason === "quota" && !options.admin
                    ? "每日额度恢复后自动继续"
                    : "条件满足后自动继续",
              tone: "now",
            },
      );
      break;
    case "reconciling":
      steps.push({
        at: lastQuery ?? latest,
        title: "结果核对中",
        detail:
          resendNote(payment)?.step ?? "查清之前不会重新发送，不会重复付款",
        tone: "now",
      });
      break;
    default:
      // Its claimant's time is over, and the 5-minute job converts it.
      if (payment.convertsAfter)
        steps.push({
          at: again.length ? latest : Math.max(resendBy ?? latest, latest),
          title: "正在转入🐟额",
          detail: "系统将在几分钟内转入对方的🐟额",
          tone: "now",
        });
      else if (firstAt === null)
        steps.push({
          at: created,
          title: "等待发送",
          // True too while its merchant is stopped: the note says what it
          // waits for.
          detail: options.admin
            ? "系统会按计划发给 Credit 站"
            : "还没有发给 Credit 站",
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

/** An order check that found no order: LDC has nothing under this 业务号. */
const foundNothing = (attempt: PaymentAttemptView) =>
  attempt.operation === "query" &&
  attempt.outcome === "unknown" &&
  // Asleep for the balance or the day's limit, the check keeps that reason.
  ["checking_not_found", "funds", "quota"].includes(attempt.reason ?? "");

/**
 * 处理记录: each request to LDC and each order check, oldest first. The same
 * answer to one send after another is one line, with the checks between them
 * that found no order (131 tries over three days read as one). `admin`
 * (网站管理) adds the HTTP status each request got, as production showed it,
 * and keeps different ones apart.
 */
export function paymentAttempts(
  payment: MerchantPaymentDetail,
  { admin = false }: { admin?: boolean } = {},
) {
  type Run = {
    first: PaymentAttemptView;
    last: PaymentAttemptView;
    sends: number;
    /** Of the pauses between them, those with a check of the order. */
    checked: number;
  };
  const runs: Run[] = [];
  // The sends so far with one answer, and the checks since the last of them.
  let open: Run | null = null;
  let checks: Run[] = [];
  const alike = (a: PaymentAttemptView, b: PaymentAttemptView) =>
    b.operation === "send" &&
    a.outcome === b.outcome &&
    a.reason === b.reason &&
    refusedUnread(a) === refusedUnread(b) &&
    (!admin || a.httpStatus === b.httpStatus);
  for (const attempt of [...payment.attempts].sort(
    (a, b) => Date.parse(a.startedAt) - Date.parse(b.startedAt),
  )) {
    if (open && alike(open.last, attempt)) {
      open.last = attempt;
      open.sends += 1;
      open.checked += checks.length > 0 ? 1 : 0;
      checks = [];
      continue;
    }
    const run: Run = {
      first: attempt,
      last: attempt,
      sends: 1,
      checked: 0,
    };
    if (open && foundNothing(attempt)) {
      checks.push(run);
      continue;
    }
    runs.push(...checks, run);
    checks = [];
    open =
      attempt.operation === "send" && attempt.outcome !== "started"
        ? run
        : null;
  }
  runs.push(...checks);
  return runs.map(({ first, last, sends, checked }) => {
    const many = sends > 1;
    const unread = refusedUnread(first);
    const why = unread
      ? REFUSED_UNREAD
      : !first.reason
        ? (first.diagnosticSummary ?? "")
        : admin
          ? (paymentReason(first.reason) ?? "")
          : foundNothing(first)
            ? "没有查到订单"
            : pastPaymentReason(first.reason);
    const note =
      first.outcome === "succeeded"
        ? first.operation === "send"
          ? payment.externalOrderId
            ? `已在 Credit 站下单，Credit 订单号 ${payment.externalOrderId}`
            : "已在 Credit 站下单"
          : "查到了订单"
        : many && checked === sends - 1
          ? `${why && !why.endsWith("。") ? `${why}。` : why}每次发送前都先查过原订单，没有重复付款。`
          : why;
    const status =
      admin && first.httpStatus !== null ? `HTTP ${first.httpStatus}` : "";
    return {
      id: first.id,
      at: Date.parse(first.startedAt),
      /** The last of several alike; null for one alone. */
      until: many ? Date.parse(last.startedAt) : null,
      action:
        first.operation === "send"
          ? `发送${many ? ` ${sends} 次` : ""}`
          : "订单查询",
      result: paymentAttemptOutcome(unread ? "rejected" : first.outcome),
      note: [note, status].filter(Boolean).join(" · "),
    };
  });
}
