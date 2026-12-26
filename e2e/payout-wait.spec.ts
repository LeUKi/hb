import { expect, test } from "@playwright/test";
import { payoutWait } from "../apps/web/src/lib/payout-wait";
import { joinedRecordOf } from "../apps/web/src/lib/record-shapes";
import type { Participation, PaymentView } from "../packages/contracts/src";

// Why a reward has not arrived, as its row in 我参与的 says it (no page here).

const at = (day: number, hour: number, minute: number) =>
  new Date(2026, 11, day, hour, minute).getTime();
const iso = (time: number) => new Date(time).toISOString();
const now = at(26, 21, 10);
const payment = (
  status: PaymentView["status"],
  reason: string | null = null,
  extra: Partial<PaymentView> = {},
): PaymentView => ({
  id: "p",
  mode: "real",
  status,
  reason,
  confirmedAt: null,
  ...extra,
});
const convert = { credit: "8.44", fee: "0.44", feePercent: 5 };
const said = (view: PaymentView | null, points?: string) => {
  const wait = payoutWait(view, { points, now });
  return wait && [wait.tone, wait.text];
};

test("says nothing of a reward that arrived or is on its way as usual", () => {
  expect(said(null)).toBeNull();
  for (const status of [
    "pending",
    "sending",
    "reconciling",
    "confirmed",
  ] as const)
    expect(said(payment(status)), status).toBeNull();
  // Its time to send again is over, and the money goes into 🐟额 by itself.
  expect(
    said(
      payment("attention", "recipient", {
        conversion: { status: "sending" } as PaymentView["conversion"],
      }),
    ),
  ).toBeNull();
});

test("says why one is held up, until when, and what the claimant can do", () => {
  const cases: [PaymentView, string | undefined, string][] = [
    [
      payment("waiting", "funds", { fundsStopAt: iso(at(27, 2, 25)) }),
      undefined,
      "红包作者的商户余额不足，系统会重试到明天 02:25。",
    ],
    [
      payment("waiting", "funds", { fundsStopAt: iso(at(28, 21, 23)) }),
      undefined,
      "红包作者的商户余额不足，系统会重试到 12月28日 21:23。",
    ],
    [
      payment("waiting", "funds"),
      undefined,
      "红包作者的商户余额不足，系统会自动重试。",
    ],
    [
      payment("waiting", "quota", {
        // The next midnight in Shanghai, where Credit's day turns.
        quotaResumeAt: iso(
          Math.ceil((now + 8 * 3_600_000) / 86_400_000) * 86_400_000 -
            8 * 3_600_000,
        ),
      }),
      undefined,
      "红包作者今天的发放额度用完了，明天 0 点后继续发放。",
    ],
    [
      payment("waiting", "quota"),
      undefined,
      "红包作者今天的发放额度用完了，0 点额度恢复后继续发放。",
    ],
    [
      payment("waiting", "credentials"),
      undefined,
      "红包作者的商户密钥没有通过检查，更新后会继续发放。",
    ],
    [
      payment("attention", "recipient", { resendUntil: iso(at(26, 21, 25)) }),
      undefined,
      "没有找到你的 Credit 账户，请在 21:25 前打开红包重新发送。",
    ],
    [
      payment("attention", "recipient", {
        resendUntil: iso(at(26, 21, 25)),
        convert,
      }),
      undefined,
      "没有找到你的 Credit 账户，请在 21:25 前打开红包，选择重新发送或转入🐟额。",
    ],
    [
      payment("attention", "recipient", { resendUntil: iso(at(26, 21, 25)) }),
      "星尘公益站",
      "没有找到你在「星尘公益站」的账户，请在 21:25 前打开红包重新发送。",
    ],
    [
      payment("attention", "recipient"),
      undefined,
      "没有找到你的 Credit 账户，重新发送期限已过。",
    ],
    [
      payment("attention", "conflict"),
      undefined,
      "发放已暂停，等待红包作者处理。",
    ],
    [payment("waiting"), undefined, "奖励暂未发放，系统将自动重试。"],
    // Turned down for good: nobody's to put right, and about to be ended.
    [
      payment("attention", "self_payment"),
      undefined,
      "付款账户就是你自己的 Credit 账户，系统将在几分钟内终止本次奖励发放。",
    ],
    [
      payment("attention", "validation"),
      undefined,
      "Credit 站没有接受这笔付款，系统将在几分钟内终止本次奖励发放。",
    ],
    [payment("attention", "unknown"), "星尘公益站", "发放已暂停，等待处理。"],
  ];
  for (const [view, points, text] of cases)
    expect(said(view, points)).toEqual(["warning", text]);
});

test("says of a failed one why it never came, no longer in amber", () => {
  const cases: [string, string | undefined, string][] = [
    ["funds", undefined, "红包作者的商户余额一直不足，这份奖励没有发出。"],
    ["quota", undefined, "这一份超过了红包作者每天能发出的额度，没有发出。"],
    ["recipient", undefined, "没有找到你的账户，这份奖励没有发出。"],
    ["recipient", "星尘公益站", "没有找到你的账户，这份奖励没有发出。"],
    ["convert", undefined, "这份奖励没有发出。"],
    [
      "self_payment",
      undefined,
      "付款账户就是你自己的 Credit 账户，这份奖励没有发出。",
    ],
    ["validation", undefined, "Credit 站没有接受这笔付款，这份奖励没有发出。"],
    ["insufficient", "星尘公益站", "这份奖励没有发出。"],
  ];
  for (const [reason, points, text] of cases)
    expect(said(payment("failed", reason), points), reason).toEqual([
      "quiet",
      text,
    ]);
});

test("keeps when a sign-up's draw is, only until it is drawn", () => {
  const signUp = (
    status: "registered" | "drawing" | "won" | "not_won",
    activity = "active",
  ) =>
    joinedRecordOf({
      kind: "registration",
      registration: {
        id: "r",
        activity: { id: "a", title: "开奖", status: activity },
        registeredAt: iso(now),
        status,
        drawAt: iso(at(27, 2, 23)),
        claim: null,
      },
    } as unknown as Participation).drawAt;
  expect(signUp("registered")).toBe(at(27, 2, 23));
  for (const status of ["drawing", "won", "not_won"] as const)
    expect(signUp(status), status).toBeUndefined();
  // Ended before its time (its payouts stopped): it never draws.
  expect(signUp("registered", "ended")).toBeUndefined();
});
