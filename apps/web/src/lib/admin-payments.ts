// 网站管理 · 付款 (redesign/07 §10): its reads, and why a payment or a
// merchant stands still, in words. Read only.
import {
  type AdminMerchantDetailResponse,
  type AdminMerchantList,
  type AdminMerchantListItem,
  type AdminMerchantStop,
  type AdminPaymentDetailResponse,
  type AdminPaymentHold,
  type AdminPaymentList,
  type AdminPaymentListItem,
  PAYMENT_LABELS,
} from "@hb/contracts";
import {
  keepPreviousData,
  useInfiniteQuery,
  useQuery,
  useQueryClient,
} from "@tanstack/react-query";
import { useRouterState } from "@tanstack/react-router";
import { useEffect, useRef } from "react";
import { useSearchStep } from "../components/shell/use-search-choice";
import { adminKey, readAdmin, useAdminIdentity } from "./admin";
import type { ChipTone } from "./hongbao-text";
import { paymentReason, quotaResumeWords } from "./payment-display";
import { afterWord, openingLabel } from "./roster-time";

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
 * The chosen row of 付款's list, or of 商户, in the address. The address
 * changes a moment before the page does (a link to a person, or from one of
 * the two lists to the other): till then its `id` is no row of this list,
 * and reading it would only bring a 404.
 */
export function useChosenRow(part?: "merchants") {
  const step = useSearchStep("id");
  // Left for another page, the step keeps the row it had.
  const here = useRouterState({
    select: ({ location }) =>
      location.pathname !== "/admin/payments" ||
      ((location.search as Record<string, unknown>).part === "merchants") ===
        (part === "merchants"),
  });
  return here ? step : { ...step, value: null };
}

/**
 * Goes from a payment's detail to another's (the one in front, the other of
 * a 转入🐟额), which may be on no page of the list: read first, so a phone's
 * dialog changes what it shows instead of closing for the read. `chosen` is
 * the one open now: closed, another row pressed or the page left meanwhile,
 * the read opens nothing.
 */
export function useOpenPayment(
  chosen: string | null,
  choose: (id: string) => void,
) {
  const identity = useAdminIdentity();
  const queryClient = useQueryClient();
  const now = useRef<string | null>(null);
  useEffect(() => {
    now.current = chosen;
    return () => {
      now.current = null;
    };
  }, [chosen]);
  return (id: string) => {
    const from = now.current;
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
      .then(() => {
        if (from !== null && now.current === from) choose(id);
      });
  };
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

/**
 * What holds a merchant's payments, in its chip's few words: the same on
 * 商户 and on 用户's 发出.
 */
export const stopLabels: Record<
  AdminMerchantStop["by"],
  { text: string; tone: ChipTone }
> = {
  unknown: { text: "结果不明", tone: "danger" },
  credentials: { text: "密钥失效", tone: "danger" },
  funds: { text: "余额不足", tone: "warning" },
  quota: { text: "额度用完", tone: "warning" },
  idle: { text: "没有进展", tone: "danger" },
};

/**
 * How a merchant stands, as its chip says it: its stop; nothing left in its
 * line, only what went wrong or has no known result; real payments switched
 * off for the whole site (`sending`); or its payments go out one by one.
 */
export function merchantLabel(
  {
    stop,
    open,
    attention,
    aside,
    mode,
  }: Pick<
    AdminMerchantListItem,
    "stop" | "open" | "attention" | "aside" | "mode"
  >,
  sending: boolean,
): {
  text: string;
  tone: ChipTone;
} {
  if (!stop) {
    if (open > 0 && open === attention)
      return { text: PAYMENT_LABELS.attention, tone: "danger" };
    if (open > 0 && open === attention + aside) return stopLabels.unknown;
    if (mode === "real" && !sending)
      return { text: "付款关着", tone: "neutral" };
    return { text: "正常发放", tone: "success" };
  }
  return stopLabels[stop.by];
}

/** "明天 0 点后": when the daily limit is over. */
export const quotaAgain = (until: number | null, now?: number) =>
  quotaResumeWords(
    until === null ? undefined : new Date(until).toISOString(),
    now,
  );

type Held = Pick<AdminPaymentHold, "by" | "paymentId" | "until">;
type Source = AdminPaymentListItem["source"];

/**
 * A 🐟额转出 is sent by the platform's own app, which is the 站长's to see
 * to: what is said of a 红包作者's merchant, said of it.
 */
const byWhom = (source: Source, text: string) =>
  source === "withdrawal"
    ? text.replace("商户密钥", "平台应用的密钥").replace("商户", "平台应用")
    : text;

/**
 * Why an unfinished payment has not gone out, on its row: one short line.
 * `checking`: its state reads 结果核对中, so what it waits for is to be
 * looked up, and only then, if ever, to be sent.
 */
function holdLine(hold: Held, source: Source, checking = false) {
  const platform = source === "withdrawal";
  switch (hold.by) {
    case "quota":
      return checking
        ? `额度用完了，${quotaAgain(hold.until)}先核对再发`
        : byWhom(source, `商户当天的额度用完了，${quotaAgain(hold.until)}继续`);
    case "funds":
      if (checking) return byWhom(source, "等商户补足余额，先核对再发");
      if (platform) return "平台应用余额不足，要补";
      return hold.until === null
        ? "商户余额不足，等作者补足"
        : `商户余额不足，重试到${afterWord(openingLabel(hold.until))}`;
    case "credentials":
      return byWhom(
        source,
        checking ? "商户密钥没有通过检查，核对不了" : "商户密钥没有通过检查",
      );
    case "unknown":
      return hold.paymentId
        ? "排在一笔结果不明的付款后面"
        : "结果不明，正在核对";
    case "off":
      return "网站的真实付款关着";
    case "idle":
      return checking ? "轮到核对了，还没有进展" : "轮到发放了，还没有进展";
    case "line":
      return platform ? "排在平台应用别的付款后面" : "排在同一个商户的付款后面";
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
 * Why its last send came to nothing, inside a sentence about a payment that
 * is looked up now (结果核对中): the refusal by itself would read as what it
 * waits for.
 */
const lastRefusals: Record<string, string> = {
  funds: "余额不足",
  quota: "额度用完",
  credentials: "密钥没通过检查",
  recipient: "收款人没有账户",
  self_payment: "收款人就是付款的账号",
  configuration: "商户设置有问题",
  validation: "订单内容没被接受",
};

/**
 * What an unfinished payment waits for, for its row; null once it is over,
 * or when it is simply on its way. It goes with the state beside it: one
 * going out says nothing of its last try, and one looked up says so.
 */
export function waitLine(
  payment: Pick<
    AdminPaymentListItem,
    "source" | "status" | "reason" | "hold" | "unknownOutcome"
  >,
) {
  const { source, status, reason, hold, unknownOutcome } = payment;
  if (status === "confirmed" || status === "failed") return null;
  const checking = status === "reconciling";
  // Held by its own unknown result: what it last met says more, below.
  if (hold && (hold.by !== "unknown" || hold.paymentId))
    return holdLine(hold, source, checking);
  if (status === "sending")
    return unknownOutcome ? "上次发送没有结果，正在重发" : null;
  const refused = checking && reason ? lastRefusals[reason] : undefined;
  const refusal = refused && byWhom(source, refused);
  if (refusal)
    return unknownOutcome
      ? `结果不明，上次重发时${refusal}`
      : `上次因为${refusal}没发出，正在核对`;
  if (checking && reason === "throttled") return "请求太频繁，等一会儿再核对";
  const own = reason
    ? (ownReasons[reason] ?? paymentReason(reason, null)?.replace(/。$/u, ""))
    : null;
  if (own) return byWhom(source, own);
  return unknownOutcome ? "结果不明，正在核对" : null;
}

/**
 * Why it is held up, in its detail: a title, and what makes it go on.
 * `checking`: as holdLine has it.
 */
export function holdNote(
  hold: Held,
  source: Source,
  checking = false,
): { title: string; text: string } {
  const platform = source === "withdrawal";
  const goesOn = checking ? "系统会先核对再发" : "系统会接着发";
  const keyGoesOn = checking ? "系统会接着核对" : goesOn;
  switch (hold.by) {
    case "quota":
      return {
        title: byWhom(source, "商户当天的额度用完了"),
        text: `${platform ? "平台应用" : "这个商户"}今天在 Credit 站能发出的额度用完了，${quotaAgain(hold.until)}${goesOn}。`,
      };
    case "funds":
      return {
        title: byWhom(source, "商户余额不足"),
        text: platform
          ? `平台应用的余额补足以后，${goesOn}。`
          : // Only what was never sent ends with the wait (funds-stop.ts).
            hold.until === null || checking
            ? `红包作者补足余额以后，${goesOn}。`
            : `红包作者补足余额以后，系统会接着发。系统重试到${afterWord(openingLabel(hold.until))}，到时还没补足，没发出去的就终止发放。`,
      };
    case "credentials":
      return {
        title: byWhom(source, "商户密钥没有通过检查"),
        text: platform
          ? `在网站设置里换上能用的密钥以后，${keyGoesOn}。`
          : `红包作者换上能用的密钥以后，${keyGoesOn}。`,
      };
    case "unknown":
      return {
        title: "前面一笔结果不明",
        text: `${platform ? "平台应用" : "同一个商户"}一次只发一笔。在 Credit 站查清楚前面那笔以后，后面的会接着发。`,
      };
    case "off":
      return {
        title: "网站的真实付款关着",
        text: "开关打开以后，系统会接着发。",
      };
    case "idle":
      return {
        title: holdLine(hold, source, checking),
        text: "没有找到挡住它的原因。概览的“运行情况”里能看到定时维护有没有停。",
      };
    case "line":
      return {
        title: "正在排队",
        text: `${platform ? "平台应用" : "同一个商户"}一次只发一笔，轮到它就会发。`,
      };
  }
}
