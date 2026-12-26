import type { PaymentView } from "@hb/contracts";
import { payoutLabel, quotaResumeWords, refusedNote } from "./payment-display";
import { openingLabel } from "./roster-time";

/**
 * Why a reward has not arrived, and what comes next: the line under its row
 * in 我参与的 (redesign 07 §3), so the 红包 need not be opened to learn it.
 * Amber (`warning`) while it can still arrive, quiet once it failed. Null
 * for one that is on its way as usual or arrived: its status says it all.
 */
export function payoutWait(
  payment: PaymentView | null,
  {
    points,
    now = Date.now(),
  }: {
    /** A 三方积分红包's: whose account it goes to (no merchant, no Credit). */
    points?: string;
    now?: number;
  } = {},
): { text: string; tone: "warning" | "quiet" } | null {
  if (!payment) return null;
  const { status, reason, resendUntil, fundsStopAt } = payment;
  if (status === "failed")
    return {
      // The issuer's own codes, 三方积分's, have no words here.
      text: failed(points && reason !== "recipient" ? null : reason),
      tone: "quiet",
    };
  // 正在转入🐟额 and 已转入🐟额 need nothing said, whatever stopped it before.
  if (
    (status !== "waiting" && status !== "attention") ||
    payoutLabel(payment).text.includes("🐟额")
  )
    return null;
  const amber = (text: string) => ({ text, tone: "warning" as const });
  if (reason === "recipient") {
    const missing = points
      ? `没有找到你在「${points}」的账户`
      : "没有找到你的 Credit 账户";
    if (!resendUntil || Date.parse(resendUntil) <= now)
      return amber(`${missing}，重新发送期限已过。`);
    const until = openingLabel(Date.parse(resendUntil), now).replace(
      /^今天 /,
      "",
    );
    return amber(
      payment.convert
        ? `${missing}，请在 ${until} 前打开红包，选择重新发送或转入🐟额。`
        : `${missing}，请在 ${until} 前打开红包重新发送。`,
    );
  }
  if (points) return amber("发放已暂停，等待处理。");
  if (reason === "funds")
    return amber(
      fundsStopAt
        ? // A date after 到 has a space before it, 明天 none.
          `红包作者的商户余额不足，系统会重试到${openingLabel(Date.parse(fundsStopAt), now).replace(/^(?=\d)/, " ")}。`
        : "红包作者的商户余额不足，系统会自动重试。",
    );
  if (reason === "quota")
    return amber(
      `红包作者今天的发放额度用完了，${quotaResumeWords(payment.quotaResumeAt, now)}继续发放。`,
    );
  if (reason === "credentials")
    return amber("红包作者的商户密钥没有通过检查，更新后会继续发放。");
  // Its merchant was just put right: the next try is the system's.
  if (status === "waiting" && !reason)
    return amber("奖励暂未发放，系统将自动重试。");
  // Shorter than the result card's, which breaks inside its first half here.
  if (reason === "self_payment")
    return amber(`${ownAccount}，系统将在几分钟内终止本次奖励发放。`);
  return amber(refusedNote(payment) ?? "发放已暂停，等待红包作者处理。");
}

const ownAccount = "付款账户就是你自己的 Credit 账户";

function failed(reason: string | null) {
  if (reason === "funds")
    return "红包作者的商户余额一直不足，这份奖励没有发出。";
  if (reason === "quota")
    return "这一份超过了红包作者每天能发出的额度，没有发出。";
  if (reason === "recipient") return "没有找到你的账户，这份奖励没有发出。";
  if (reason === "self_payment") return `${ownAccount}，这份奖励没有发出。`;
  if (reason === "validation")
    return "Credit 站没有接受这笔付款，这份奖励没有发出。";
  return "这份奖励没有发出。";
}
