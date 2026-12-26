// 网站管理 · 付款 (redesign/07 §10): its reads, and why a payment or a
// merchant stands still, in words. Read only.
import type {
  AdminMerchantDetailResponse,
  AdminMerchantList,
  AdminMerchantStop,
  AdminPaymentDetailResponse,
  AdminPaymentHold,
  AdminPaymentList,
  AdminPaymentListItem,
} from "@hb/contracts";
import {
  keepPreviousData,
  useInfiniteQuery,
  useQuery,
  useQueryClient,
} from "@tanstack/react-query";
import { adminKey, readAdmin, useAdminIdentity } from "./admin";
import type { ChipTone } from "./hongbao-text";
import { paymentReason, quotaResumeWords } from "./payment-display";
import { openingLabel } from "./roster-time";

/** The list, 20 at a time; a new filter keeps the rows until its own are in. */
export function useAdminPayments(params: Record<string, string | undefined>) {
  const identity = useAdminIdentity();
  return useInfiniteQuery({
    queryKey: adminKey(identity, "payments", params),
    initialPageParam: null as string | null,
    queryFn: ({ pageParam, signal }) =>
      readAdmin<AdminPaymentList>(
        "payments",
        { ...params, cursor: pageParam ?? undefined },
        signal,
      ),
    getNextPageParam: (last) => last.nextCursor,
    placeholderData: keepPreviousData,
    retry: false,
  });
}

/**
 * Goes from a payment's detail to another's (the one in front, the other of
 * a 转入🐟额), which may be on no page of the list: read first, so a phone's
 * dialog changes what it shows instead of closing for the read.
 */
export function useOpenPayment(choose: (id: string) => void) {
  const identity = useAdminIdentity();
  const queryClient = useQueryClient();
  return (id: string) =>
    void queryClient
      .prefetchQuery({
        queryKey: adminKey(identity, "payments", "detail", id),
        queryFn: ({ signal }) =>
          readAdmin<AdminPaymentDetailResponse>(
            `payments/${encodeURIComponent(id)}`,
            {},
            signal,
          ),
      })
      .then(() => choose(id));
}

/**
 * The merchants with payments still to go out. Read on opening, by 刷新 and
 * when the window comes back, never on a timer: each read is one row for
 * every unfinished payment.
 */
export function useAdminMerchants() {
  const identity = useAdminIdentity();
  return useQuery({
    queryKey: adminKey(identity, "merchants"),
    queryFn: ({ signal }) =>
      readAdmin<AdminMerchantList>("merchants", {}, signal),
    retry: false,
    refetchOnWindowFocus: true,
  });
}

/** One merchant; `read: false` only uses what is cached. */
export function useAdminMerchant(id: string | null, read = true) {
  const identity = useAdminIdentity();
  return useQuery({
    queryKey: adminKey(identity, "merchants", "detail", id),
    queryFn: ({ signal }) =>
      readAdmin<AdminMerchantDetailResponse>(
        `merchants/${encodeURIComponent(id ?? "")}`,
        {},
        signal,
      ),
    enabled: id !== null && read,
    retry: false,
  });
}

/** A merchant's stop as its chip says it; null: they go out one by one. */
export function stopLabel(stop: AdminMerchantStop | null): {
  text: string;
  tone: ChipTone;
} {
  if (!stop) return { text: "正常发放", tone: "success" };
  return {
    unknown: { text: "结果不明", tone: "danger" as const },
    credentials: { text: "密钥失效", tone: "danger" as const },
    funds: { text: "余额不足", tone: "warning" as const },
    quota: { text: "额度用完", tone: "warning" as const },
    idle: { text: "没有动静", tone: "danger" as const },
  }[stop.by];
}

/** "明天 0 点后": when the daily limit is over. */
export const quotaAgain = (until: number | null, now?: number) =>
  quotaResumeWords(
    until === null ? undefined : new Date(until).toISOString(),
    now,
  );

type Held = Pick<AdminPaymentHold, "by" | "paymentId" | "until">;

/** Why an unfinished payment has not gone out, on its row: one short line. */
export function holdLine(hold: Held) {
  switch (hold.by) {
    case "quota":
      return `商户当天的额度用完了，${quotaAgain(hold.until)}继续`;
    case "funds":
      return hold.until === null
        ? "商户余额不足，等着补上"
        : `商户余额不足，重试到 ${openingLabel(hold.until)}`;
    case "credentials":
      return "商户密钥没有通过检查";
    case "unknown":
      return hold.paymentId
        ? "排在一笔结果不明的付款后面"
        : "结果不明，正在核对";
    case "off":
      return "网站的真实付款关着";
    case "idle":
      return "该发了，还没有动静";
    case "line":
      return "排在同一个商户的付款后面";
  }
}

/** The reasons a payment has of its own, as short as a row needs them. */
const ownReasons: Record<string, string> = {
  unknown: "结果不明，正在核对",
  network: "没连上 Credit 站，正在核对",
  timeout: "Credit 站没有回应，正在核对",
  http: "Credit 站出错，正在核对",
  invalid_response: "Credit 站的回复无法识别，正在核对",
  redirect: "Credit 站转到了别的地址，正在核对",
  interrupted: "处理中途断开，正在核对",
  query_unavailable: "暂时查不到订单，继续核对",
  query_delayed: "订单查得慢，继续核对",
  checking_not_found: "还没查到订单，继续核对",
  upstream_pending: "已查到订单，等 Credit 站确认",
  duplicate_order: "Credit 站已有这笔订单，继续核对",
  resend: "领取者重新发送过，先核对再发",
  throttled: "请求太频繁，等一会儿再发",
  funds: "商户余额不足",
  quota: "商户当天的额度用完了",
  credentials: "商户密钥没有通过检查",
  credential_unverified: "商户密钥还没有检查",
  credential_checking: "正在检查商户密钥",
  credential_rejected: "商户密钥没有通过检查",
  credential_unavailable: "商户密钥暂时查不了",
  conflict: "订单信息对不上",
  recipient: "收款人还没有 Credit 账户",
  self_payment: "收款人就是付款的账号",
  configuration: "商户的付款设置有问题",
  validation: "Credit 站没有接受订单内容",
};

/**
 * What an unfinished payment waits for, for its row; null once it is over,
 * or when it is simply on its way.
 */
export function waitLine(
  payment: Pick<
    AdminPaymentListItem,
    "status" | "reason" | "hold" | "unknownOutcome"
  >,
) {
  if (payment.status === "confirmed" || payment.status === "failed")
    return null;
  if (payment.hold) return holdLine(payment.hold);
  const own = payment.reason
    ? (ownReasons[payment.reason] ??
      paymentReason(payment.reason, null)?.replace(/。$/u, ""))
    : null;
  return own ?? (payment.unknownOutcome ? "结果不明，正在核对" : null);
}

/** Why it is held up, in its detail: a title, and what makes it go on. */
export function holdNote(
  hold: Held,
  source: AdminPaymentListItem["source"],
): { title: string; text: string } {
  const platform = source === "withdrawal";
  switch (hold.by) {
    case "quota":
      return {
        title: "商户当天的额度用完了",
        text: `这个商户今天在 Credit 站能发出的额度用完了，${quotaAgain(hold.until)}系统会接着发。`,
      };
    case "funds":
      return {
        title: "商户余额不足",
        text: platform
          ? "平台应用的余额补足以后，系统会接着发。"
          : hold.until === null
            ? "红包作者补足余额以后，系统会接着发。"
            : `红包作者补足余额以后，系统会接着发。系统重试到 ${openingLabel(hold.until)}，那时还没补上，没发出去的就结束。`,
      };
    case "credentials":
      return {
        title: "商户密钥没有通过检查",
        text: platform
          ? "在网站设置里换上能用的密钥以后，系统会接着发。"
          : "红包作者换上能用的密钥以后，系统会接着发。",
      };
    case "unknown":
      return {
        title: "前面一笔结果不明",
        text: "同一个商户一次只发一笔。前面那笔有了结果，后面的才会接着发。",
      };
    case "off":
      return {
        title: "网站的真实付款关着",
        text: "开关打开以后，系统会接着发。",
      };
    case "idle":
      return {
        title: "该发了，还没有动静",
        text: "没有找到挡住它的原因。概览的“运行情况”里能看到定时维护有没有停。",
      };
    case "line":
      return {
        title: "正在排队",
        text: "同一个商户一次只发一笔，轮到它就会发。",
      };
  }
}
