import {
  amountToMinor,
  type BalanceCheckout,
  type BalanceTopup,
  type BalanceWithdrawal,
} from "@hb/contracts";
import type { PaymentStep } from "../../lib/payments";
import { clockLabel } from "../../lib/roster-time";
import { typedAmount } from "../../lib/units";
import type { ChipTone } from "../ui/status-chip";

// Where a 转入, a 转出 and a 转账 through 对方的收银台 stand, in the words
// 明细 and their own pages share (docs/redesign/07-pages.md §14).

/** Where one registers with Credit 站, by signing in there once. */
export const CREDIT_URL = "https://credit.linux.do";

export type State = { text: string; tone: ChipTone };

export const topupStatusText = {
  pending: "待确认",
  unpaid: "未完成",
  credited: "已到账",
} as const;
export const topupStatusTone = {
  pending: "warning",
  unpaid: "neutral",
  credited: "success",
} as const;

const checkoutStatusText = {
  pending: "待确认",
  unpaid: "未完成",
  paid: "已付款",
} as const;
const checkoutStatusTone = {
  pending: "warning",
  unpaid: "neutral",
  paid: "success",
} as const;

/**
 * Credit 站 answered for it with an order that is not this one, and nothing
 * came in: whatever its status, it is for someone to look into, and not to
 * be paid again.
 */
export const topupMismatch = (topup: BalanceTopup) =>
  topup.flag === "mismatch" && topup.status !== "credited";
export const checkoutMismatch = (checkout: BalanceCheckout) =>
  checkout.mismatch && checkout.status !== "paid";

export const topupState = (topup: BalanceTopup): State =>
  topupMismatch(topup)
    ? { text: "核对中", tone: "warning" }
    : {
        text: topupStatusText[topup.status],
        tone: topupStatusTone[topup.status],
      };

export const checkoutState = (checkout: BalanceCheckout): State =>
  checkoutMismatch(checkout)
    ? { text: "对不上", tone: "warning" }
    : {
        text: checkoutStatusText[checkout.status],
        tone: checkoutStatusTone[checkout.status],
      };

/** What a 转入 has been through, oldest first. */
export function topupSteps(topup: BalanceTopup): PaymentStep[] {
  const ordered: PaymentStep = {
    at: topup.createdAt,
    title: "在本站下单",
    tone: "done",
  };
  if (topupMismatch(topup))
    return [
      ordered,
      {
        at: topup.lastCheckedAt ?? topup.createdAt,
        title: "等站长核对",
        tone: "now",
      },
    ];
  if (topup.status === "credited" && topup.creditedAt !== null)
    return [
      ordered,
      {
        at: topup.creditedAt,
        title: "已到账",
        detail:
          topup.creditedBy === "admin"
            ? "站长在 Credit 站核对后确认到账"
            : "Credit 站确认付款成功",
        tone: "done",
      },
    ];
  return [
    ordered,
    unpaidStep(topup.status === "unpaid", topup.lastCheckedAt, topup),
  ];
}

/** What a 转账 to 对方的收银台 has been through, oldest first. */
export function checkoutSteps(checkout: BalanceCheckout): PaymentStep[] {
  const ordered: PaymentStep = {
    at: checkout.createdAt,
    title: "在本站下单",
    tone: "done",
  };
  if (checkoutMismatch(checkout))
    return [
      ordered,
      {
        at: checkout.lastCheckedAt ?? checkout.createdAt,
        title: "Credit 站的回复对不上",
        tone: "now",
      },
    ];
  if (checkout.status === "paid" && checkout.paidAt !== null)
    return [
      ordered,
      {
        at: checkout.paidAt,
        title: "已付款",
        detail: "Credit 站确认付款成功",
        tone: "done",
      },
    ];
  return [
    ordered,
    unpaidStep(checkout.status === "unpaid", checkout.lastCheckedAt, checkout),
  ];
}

const unpaidStep = (
  unpaid: boolean,
  checkedAt: number | null,
  order: { createdAt: number; payableUntil: number },
): PaymentStep =>
  unpaid
    ? {
        at: checkedAt ?? order.payableUntil,
        title: "没有查到付款",
        tone: "warn",
      }
    : {
        at: checkedAt ?? order.createdAt,
        title: "等你在 Credit 站确认",
        tone: "now",
      };

export const withdrawalStatusText = {
  sending: "发放中",
  sent: "已发放",
  failed: "转出失败",
} as const;
export const withdrawalStatusTone = {
  sending: "warning",
  sent: "success",
  failed: "neutral",
} as const;

/** Why one is still 发放中, in the person's words. */
export function withdrawalWaitText(withdrawal: BalanceWithdrawal) {
  switch (withdrawal.wait) {
    case "quota":
      return withdrawal.resumeAt
        ? `本站今天能发出的额度用完了，${clockLabel(withdrawal.resumeAt)} 后继续发。`
        : "本站今天能发出的额度用完了，0 点后继续发。";
    case "funds":
      return "本站的 LDC 暂时不够，站长补足后继续发。";
    case "credentials":
      return "本站在 Credit 站的密钥要重新检查，通过后继续发。";
    case "paused":
      return "本站暂停了付款，恢复后会自动继续发。";
    case "checking":
      return "正在向 Credit 站确认…";
    case "attention":
      return "Credit 站的回复和这笔转出对不上，站长会核对。🐟 仍在转出中。";
    default:
      // Behind one that is held, or behind many: no longer a matter of seconds.
      return Date.now() - withdrawal.createdAt > 60_000
        ? "排队的时间比平时长，轮到后会自动发出。"
        : "排队发放，通常几秒内就发出。";
  }
}

/**
 * Beside its time in 明细: why it is still 发放中, when that is not a matter
 * of seconds (a day, or the 站长). All of them read 发放中.
 */
export function waitNote(withdrawal: BalanceWithdrawal | null) {
  if (withdrawal?.status !== "sending") return null;
  switch (withdrawal.wait) {
    case "quota":
      return withdrawal.resumeAt
        ? `${clockLabel(withdrawal.resumeAt)} 后继续发`
        : "0 点后继续发";
    case "funds":
      return "等站长补足 LDC";
    case "credentials":
      return "等本站检查密钥";
    case "paused":
      return "等本站恢复付款";
    case "attention":
      return "等站长核对";
    default:
      return null;
  }
}

/**
 * Cents from what was typed, or null while it is not an amount yet. The
 * same text goes to the API as typedAmount, never as it was typed.
 */
export function typedMinor(value: string) {
  const amount = typedAmount(value);
  if (!/^\d{1,7}(\.\d{1,2})?$/.test(amount)) return null;
  try {
    return amountToMinor(amount);
  } catch {
    return null;
  }
}
