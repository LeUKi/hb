import { describe, expect, it, vi } from "vitest";
import {
  copyFormOf,
  emptyForm,
  formOf,
  inputOf,
  openedInputOf,
  sameInput,
  withConvertSent,
} from "../../apps/web/src/components/hongbao-form/form-state";
import { paymentMoves, paymentOpen } from "../../apps/web/src/lib/live-state";
import {
  convertedPayment,
  failedPaymentNote,
  heldPaymentReason,
  merchantPause,
  merchantPausedFor,
  payoutLabel,
  refusedNote,
  resendNote,
  shortPaymentReason,
} from "../../apps/web/src/lib/payment-display";
import { paymentAttempts, paymentSteps } from "../../apps/web/src/lib/payments";
import {
  type ActivityInput,
  type ClaimConversionView,
  emptyActivityInput,
  type ManagedActivity,
  type MerchantPaymentDetail,
  PAYMENT_LABELS,
  type PaymentAttemptView,
  type PaymentConversion,
  type PaymentState,
  type PaymentView,
} from "../../packages/contracts/src/index";

// lib/payments.ts brings the API client in, which reads the page's origin.
vi.hoisted(() => {
  Object.assign(globalThis, { window: { location: { origin: "http://hb" } } });
});

// A reward's state in words, its 经过, and 改发到🐟额 in the 发红包 form
// (docs/claim-convert-design.md §2, §8.1).

const claimed = Date.parse("2026-12-19T06:00:00Z");
const at = (minutes: number) =>
  new Date(claimed + minutes * 60_000).toISOString();

const view = (extra: Partial<PaymentView> = {}): PaymentView => ({
  id: "p1",
  mode: "real",
  status: "pending",
  reason: null,
  confirmedAt: null,
  ...extra,
});

const claimantSide = (
  status: ClaimConversionView["status"],
): ClaimConversionView => ({
  status,
  credit: "15.98",
  feePercent: 15,
  creditedAt: status === "done" ? at(3) : null,
});

const conversion = (
  extra: Partial<PaymentConversion> = {},
): PaymentConversion => ({
  role: "payment",
  via: "payment",
  status: "sending",
  credit: "15.98",
  feePercent: 15,
  triggeredBy: "claimant",
  creditedAt: null,
  otherId: "other",
  ...extra,
});

describe("payoutLabel", () => {
  it("words each state, its 转入🐟额 first", () => {
    const rows: [Parameters<typeof payoutLabel>[0], string, string][] = [
      // The refused one, replaced, whatever became of the other.
      [
        {
          status: "failed",
          reason: "converted",
          conversion: conversion({ role: "original", status: "done" }),
        },
        "已改为转入🐟额",
        "neutral",
      ],
      [
        {
          status: "failed",
          reason: "converted",
          conversion: conversion({ role: "original", status: "failed" }),
        },
        "已改为转入🐟额",
        "neutral",
      ],
      // Credited: the payment to the 站长, the 站长's own 红包, the claimant.
      [
        {
          status: "confirmed",
          reason: null,
          conversion: conversion({ status: "done" }),
        },
        "已转入🐟额",
        "success",
      ],
      [
        {
          status: "confirmed",
          reason: null,
          conversion: conversion({
            role: "original",
            via: "direct",
            status: "done",
            otherId: null,
          }),
        },
        "已转入🐟额",
        "success",
      ],
      [
        view({ status: "confirmed", conversion: claimantSide("done") }),
        "已转入🐟额",
        "success",
      ],
      // On the way: about to start, queued, held up by itself.
      [
        view({ conversion: claimantSide("waiting") }),
        "正在转入🐟额",
        "warning",
      ],
      [
        { status: "pending", reason: null, convertsAfter: true },
        "正在转入🐟额",
        "warning",
      ],
      [
        view({ conversion: claimantSide("sending") }),
        "正在转入🐟额",
        "warning",
      ],
      [
        view({
          status: "waiting",
          reason: "funds",
          conversion: claimantSide("sending"),
        }),
        "正在转入🐟额",
        "warning",
      ],
      // Just refused by Credit, as the 站长's list has it: the job ends it.
      [
        {
          status: "attention",
          reason: "self_payment",
          conversion: conversion({ status: "sending" }),
        },
        "正在转入🐟额",
        "warning",
      ],
      // Waiting on the sender, or over.
      [
        view({
          status: "attention",
          reason: "configuration",
          conversion: claimantSide("sending"),
        }),
        "发放异常",
        "danger",
      ],
      [
        view({
          status: "failed",
          reason: "convert",
          conversion: claimantSide("failed"),
        }),
        "发放失败",
        "neutral",
      ],
      // Its claimant can still send it again, converted later or not.
      [
        view({ status: "attention", reason: "recipient", resendUntil: at(15) }),
        "待重新发送",
        "warning",
      ],
      [
        {
          status: "attention",
          reason: "recipient",
          resendUntil: at(15),
          convertsAfter: true,
        },
        "待重新发送",
        "warning",
      ],
      [
        view({ status: "attention", reason: "recipient" }),
        "发放异常",
        "danger",
      ],
    ];
    for (const [payment, text, tone] of rows)
      expect(payoutLabel(payment), JSON.stringify(payment)).toEqual({
        text,
        tone,
      });
  });

  it("is PAYMENT_LABELS for everything else", () => {
    for (const status of Object.keys(PAYMENT_LABELS) as PaymentState[])
      expect(payoutLabel({ status, reason: null }).text).toBe(
        PAYMENT_LABELS[status],
      );
  });

  it("says why it failed, or waits, to each reader", () => {
    const refused = { reason: "convert" };
    expect(failedPaymentNote(refused, "claimant")).toBe(
      "系统未能把这份奖励转入🐟额，本次奖励发放已终止。",
    );
    const toSender =
      "Credit 站拒绝了这笔付款，未能转入对方的🐟额，本次发放已终止。";
    expect(failedPaymentNote(refused)).toBe(toSender);
    // 网站管理 has the payment's own reason.
    expect(
      failedPaymentNote({ reason: "self_payment", conversion: conversion() }),
    ).toBe(toSender);
    expect(
      failedPaymentNote({ reason: "funds", conversion: conversion() }),
    ).toContain("商户余额不足");
    expect(
      heldPaymentReason({ reason: "recipient", convertsAfter: true }),
    ).toBe(
      "收款人还没有 LINUX DO Credit 账户，发放已暂停；领取者可在 15 分钟内重新发送一次或转入🐟额，逾期系统将自动转入对方的🐟额。",
    );
    expect(heldPaymentReason({ reason: "recipient" })).toContain(
      "逾期本次发放将终止",
    );
  });

  it("says of one Credit refused for good that it is over, or about to be", () => {
    const [self, order] = [
      { reason: "self_payment" },
      { reason: "validation" },
    ];
    expect(failedPaymentNote(self)).toBe(
      "收款人就是付款的账号，Credit 站不能付给自己，本次发放已终止。",
    );
    expect(failedPaymentNote(order)).toBe(
      "Credit 站没有接受这笔订单，本次发放已终止。",
    );
    expect(failedPaymentNote(self, "claimant")).toBe(
      "你的 Credit 账户就是这个红包的付款账户，不能付给自己，本次奖励发放已终止。",
    );
    expect(failedPaymentNote(order, "claimant")).toBe(
      "Credit 站没有接受这笔付款，本次奖励发放已终止。",
    );
    // The minutes before the job ends it: nobody is waited for.
    const stopped = { source: "claim", status: "attention" } as const;
    for (const reader of ["sender", "admin"] as const) {
      expect(heldPaymentReason({ ...stopped, ...self }, reader)).toBe(
        "收款人就是付款的账号，Credit 站不能付给自己，系统将在几分钟内终止本次发放。",
      );
      expect(heldPaymentReason({ ...stopped, ...order }, reader)).toBe(
        "Credit 站没有接受这笔订单，系统将在几分钟内终止本次发放。",
      );
    }
    for (const reason of ["self_payment", "validation"]) {
      const note = refusedNote({ status: "attention", reason });
      expect(note).toMatch(/，系统将在几分钟内终止本次奖励发放。$/);
      expect(note).not.toMatch(/等待|暂停/);
      expect(refusedNote({ status: "failed", reason })).toBeNull();
      expect(payoutLabel({ status: "failed", reason }).text).toBe("发放失败");
      // The page hears of the end on the live channel, with no polling.
      const claimed = view({ status: "attention", reason });
      expect(paymentMoves(claimed)).toBe(true);
      expect(paymentOpen(claimed)).toBe(false);
      expect(paymentMoves({ ...claimed, status: "failed" })).toBe(false);
    }
    expect(refusedNote({ status: "attention", reason: "conflict" })).toBeNull();
    for (const reason of ["recipient", "configuration", "conflict"])
      expect(paymentMoves(view({ status: "attention", reason }))).toBe(false);
  });

  it("tells the sender of their own 密钥, and the 站长 of the sender's", () => {
    const refused = { reason: "credential_rejected" };
    const config = {
      originalClientId: "a",
      effectiveClientId: "a",
      credentialVersion: 1,
      identityCorrectionVersion: 0,
      canRepairCredentials: false,
    };
    // A list does not know which 集市应用 it is about.
    expect(heldPaymentReason(refused)).toBe("商户密钥未通过检查，发放已暂停。");
    expect(heldPaymentReason({ ...refused, config })).toBe(
      "你的商户密钥未通过检查，发放已暂停。",
    );
    expect(
      heldPaymentReason({
        ...refused,
        config: { ...config, canRepairCredentials: true },
      }),
    ).toBe("原来集市应用的密钥未通过检查，发放已暂停。");
    expect(heldPaymentReason({ ...refused, config }, "admin")).toBe(
      "当前凭证认证未通过，奖励已锁定，等待红包作者更新密钥。",
    );
  });

  it("says it in a few words on a phone, never empty for one held up", () => {
    const short = (status: PaymentState, reason: string | null) =>
      shortPaymentReason({ status, reason });
    expect(short("pending", null)).toBeNull();
    expect(short("confirmed", "timeout")).toBeNull();
    expect(short("waiting", "funds")).toBe("商户余额不足");
    expect(short("waiting", "credentials")).toBe("密钥未通过检查");
    expect(short("waiting", "credential_checking")).toBe("等待检查密钥");
    expect(short("attention", "recipient")).toBe("没有 Credit 账户");
    expect(short("reconciling", "timeout")).toBe("正在核对原订单");
    // Stopped for what has no short word: its page says it.
    expect(short("attention", "retry_expired")).toBe("点开看原因");
    expect(short("failed", "quota")).toBe("超过每日额度");
    expect(short("failed", "converted")).toBeNull();
    for (const status of ["attention", "failed"] as const) {
      expect(short(status, "self_payment")).toBe("不能付给自己");
      expect(short(status, "validation")).toBe("订单未被接受");
    }
    expect(
      shortPaymentReason({
        status: "failed",
        reason: "self_payment",
        conversion: conversion(),
      }),
    ).toBe("未能转入🐟额");
  });

  it("knows the payment that is the claimant's 🐟", () => {
    expect(convertedPayment({ conversion: conversion() })).toBe(true);
    expect(
      convertedPayment({
        conversion: conversion({ role: "original", via: "direct" }),
      }),
    ).toBe(true);
    expect(
      convertedPayment({ conversion: conversion({ role: "original" }) }),
    ).toBe(false);
    expect(convertedPayment({})).toBe(false);
  });
});

const attempt = (
  id: string,
  minutes: number,
  extra: Partial<PaymentAttemptView> = {},
): PaymentAttemptView => ({
  id,
  operation: "send",
  purpose: "recovery",
  outcome: "rejected",
  reason: "recipient",
  recipientUsername: "someone",
  diagnosticSummary: null,
  httpStatus: 400,
  credentialVersion: 1,
  startedAt: at(minutes),
  finishedAt: at(minutes),
  ...extra,
});

const payment = (
  extra: Partial<MerchantPaymentDetail> = {},
): MerchantPaymentDetail =>
  ({
    ...view(),
    amount: "18.80",
    businessNo: "hb_1",
    externalOrderId: null,
    createdAt: at(0),
    nextRunAt: at(60),
    source: "claim",
    claimId: "c1",
    activityId: "a1",
    acceptanceId: null,
    recipientProfile: null,
    recoveryPolicy: "claim_same_order_v1",
    firstSendAt: at(1),
    endedAt: null,
    usernameCorrection: null,
    nextAction: "none",
    nextSendAt: null,
    nextQueryAt: null,
    sendBlockReason: null,
    orderObservedAt: null,
    orderEvidence: null,
    retryAuthorization: null,
    duplicateProbe: null,
    recipientId: "1",
    recipientUsername: "someone",
    attemptCount: 1,
    reconciliationCount: 0,
    unknownOutcome: false,
    sendAcknowledgedAt: null,
    attempts: [attempt("s1", 1)],
    nextAttemptsCursor: null,
    ...extra,
  }) as MerchantPaymentDetail;

describe("a merchant that cannot pay", () => {
  const paused = (
    pausedReason: string | null,
    status: "passed" | "checking" | "rejected" | "unavailable" = "passed",
    fundsStopAt?: string | null,
  ) =>
    merchantPausedFor({
      pausedReason,
      ...(fundsStopAt === undefined ? {} : { fundsStopAt }),
      credentialVerification: {
        status,
        credentialVersion: 1,
        checkedAt: null,
        nextCheckAt: null,
        reason: null,
      },
    });

  it("is said for the balance, the 密钥 and the day's limit alone", () => {
    expect(paused(null)).toBeNull();
    // Each payment sent leaves this until its order is checked.
    expect(paused("unknown")).toBeNull();
    expect(paused("checking_not_found")).toBeNull();
    expect(paused("timeout")).toBeNull();
    expect(paused("funds")).toBe("funds");
    // Short of funds, whatever the engine's last word.
    expect(paused("unknown", "passed", at(60))).toBe("funds");
    // Its time over, and it waits all the same.
    expect(paused("unknown", "passed", null)).toBe("funds");
    expect(paused("quota")).toBe("quota");
    expect(paused(null, "rejected")).toBe("credentials");
    expect(paused("credentials", "unavailable")).toBe("credentials");
    // A new 密钥 is being checked, or has just passed.
    expect(paused("credentials", "checking")).toBeNull();
    expect(paused("credential_rejected")).toBeNull();
  });

  it("says what to do, and never both that and 无需在此操作", () => {
    const funds = merchantPause("funds", { queued: 32, stopAt: at(60) });
    expect(funds.title).toBe("发放已暂停：商户余额不足");
    expect(funds.text).toMatch(
      /^还有 32 笔付款未完成，补足余额后自动继续。.+ 前仍不足，没发出的奖励会终止发放，进行中的红包也会结束。在此期间，用它发的红包暂停领取，也不能开放新红包。$/,
    );
    // Nothing read of how many, or how long: neither is said.
    expect(merchantPause("funds").text).toBe(
      "在 Credit 站补足余额后，系统会自动继续发放。在此期间，用它发的红包暂停领取，也不能开放新红包。",
    );
    // Its time over, and it waits all the same: no time that has passed.
    expect(merchantPause("funds", { queued: 32, stopAt: null }).text).toBe(
      "还有 32 笔付款未完成，补足余额后自动继续。在此期间，用它发的红包暂停领取，也不能开放新红包。",
    );
    expect(merchantPause("funds", { brief: true }).text).toBe(
      "在 Credit 站补足余额后，系统会自动继续发放。",
    );
    expect(merchantPause("credentials", { brief: true })).toEqual({
      title: "发放已暂停：商户的 Client ID 或密钥未通过检查",
      text: "更新密钥、检查通过后，系统会自动继续发放。",
    });
    expect(merchantPause("credential_rejected").text).not.toContain("无需");
  });
});

const options = { draw: false, recipient: "林间" };
const titles = (
  detail: MerchantPaymentDetail,
  extra: Partial<Parameters<typeof paymentSteps>[1]> = {},
) => paymentSteps(detail, { ...options, ...extra });

describe("paymentSteps with 转入🐟额", () => {
  it("held: its claimant chooses, and it is converted after that", () => {
    const steps = titles(
      payment({
        status: "attention",
        reason: "recipient",
        sendBlockReason: "recipient",
        resendUntil: at(16),
        convertsAfter: true,
      }),
    );
    expect(steps.map((step) => step.title)).toEqual([
      "领取成功，创建付款",
      "发给 Credit 站",
      "等领取者选择",
    ]);
    expect(steps.at(-1)).toMatchObject({
      detail: expect.stringMatching(
        /^\S+ 前可以重新发送一次或转入🐟额，逾期自动转入$/,
      ),
      tone: "now",
    });
    // A 红包 without it waits for 重新发送 alone, as before.
    expect(
      titles(
        payment({
          status: "attention",
          reason: "recipient",
          sendBlockReason: "recipient",
          resendUntil: at(16),
        }),
      ).at(-1)?.title,
    ).toBe("等领取者重新发送");
  });

  it("its time over, not converted yet: the system is about to", () => {
    const over = { status: "pending", convertsAfter: true } as const;
    const last = (attempts: PaymentAttemptView[]) =>
      titles(payment({ ...over, attempts })).at(-1);
    const step = {
      title: "正在转入🐟额",
      detail: "系统将在几分钟内转入对方的🐟额",
      tone: "now",
    };
    expect(last([attempt("s1", 1)])).toEqual({
      at: Date.parse(at(16)),
      ...step,
    });
    expect(last([attempt("s1", 1), attempt("s2", 9)])).toEqual({
      at: Date.parse(at(9)),
      ...step,
    });
  });

  it("replaced: how the conversion began, with nothing in red", () => {
    const causes = {
      claimant: "领取者选择",
      lapse: "15 分钟内没有选择",
      refused: "重新发送后仍未找到账户",
    } as const;
    for (const [triggeredBy, detail] of Object.entries(causes)) {
      const steps = titles(
        payment({
          status: "failed",
          reason: "converted",
          sendBlockReason: "recipient",
          endedAt: at(17),
          ...(triggeredBy === "refused"
            ? { attempts: [attempt("s1", 1), attempt("s2", 9)] }
            : {}),
          conversion: conversion({
            role: "original",
            triggeredBy: triggeredBy as PaymentConversion["triggeredBy"],
          }),
        }),
      );
      expect(steps.at(-1)).toEqual({
        at: Date.parse(at(17)),
        title: "改为转入对方的🐟额",
        detail,
        tone: "done",
      });
      expect(steps.some((step) => step.tone === "stop")).toBe(false);
    }
  });

  it("to the 站长's account: from the conversion to the 🐟", () => {
    const sent = attempt("s1", 3, { outcome: "succeeded", reason: null });
    const onItsWay = titles(
      payment({
        status: "reconciling",
        attempts: [sent],
        firstSendAt: at(3),
        conversion: conversion(),
      }),
    );
    expect(onItsWay.map((step) => step.title)).toEqual([
      "改为转入🐟额，创建付款",
      "发给 Credit 站",
      "结果核对中",
    ]);
    expect(onItsWay[0]?.detail).toBe(
      "18.80 LDC 由你的商户发给站长的 Credit 账户",
    );
    const done = payment({
      status: "confirmed",
      confirmedAt: at(4),
      orderEvidence: "query",
      attempts: [sent],
      conversion: conversion({ status: "done", creditedAt: at(4) }),
    });
    expect(titles(done).at(-1)).toMatchObject({
      title: "已转入🐟额",
      detail: "查单确认到账，系统已给对方记 15.98 🐟",
      tone: "done",
    });
    // Read from 网站管理, the merchant is the sender's.
    expect(titles(done, { admin: true })[0]?.detail).toBe(
      "18.80 LDC 由红包作者的商户发给站长的 Credit 账户",
    );
  });

  it("refused there: nothing for its claimant to wait for", () => {
    const steps = titles(
      payment({
        status: "failed",
        reason: "convert",
        endedAt: at(6),
        conversion: conversion({ status: "failed" }),
      }),
    );
    expect(steps.map((step) => step.title)).toEqual([
      "改为转入🐟额，创建付款",
      "发给 Credit 站",
      "发放失败",
    ]);
    expect(steps.at(-1)?.detail).toBe(
      "Credit 站拒绝了这笔付款，未能转入对方的🐟额，本次发放已终止",
    );
  });

  it("the 站长's own 红包: credited with no payment", () => {
    const detail = payment({
      status: "confirmed",
      confirmedAt: at(5),
      endedAt: at(5),
      sendBlockReason: "recipient",
      conversion: conversion({
        role: "original",
        via: "direct",
        status: "done",
        creditedAt: at(5),
        otherId: null,
      }),
    });
    expect(titles(detail).at(-1)).toEqual({
      at: Date.parse(at(5)),
      title: "已转入🐟额",
      detail: "你是站长，不经过 Credit 站，系统已直接给对方记 15.98 🐟",
      tone: "done",
    });
    expect(titles(detail, { admin: true }).at(-1)?.detail).toMatch(
      /^红包作者是站长，/,
    );
  });
});

describe("a payment whose result is unknown", () => {
  const now = new Date(2026, 11, 20, 7, 30).getTime();
  const tomorrow = new Date(2026, 11, 21, 0, 21).toISOString();

  it("is said to go again, and when, where the site sends it again", () => {
    const note = (resend: MerchantPaymentDetail["resend"]) =>
      resendNote({ resend }, now);
    const refused = { after: "refused", needsFunds: false } as const;
    expect(note({ ...refused, at: tomorrow })).toEqual({
      title: "上次没有发成，会自动再发一次",
      text: "Credit 站没有接受上次发送。系统约在明天 00:21 再发，不会重复付款，不用处理",
      step: "Credit 站没有接受上次发送，约在明天 00:21 自动再发一次",
    });
    // A space before a digit, none before 明天.
    for (const [at, when] of [
      [new Date(2026, 11, 20, 8, 5), "约在 08:05 "],
      [new Date(2026, 11, 22, 0, 21), "约在 12月22日 00:21 "],
      [new Date(2027, 0, 1, 0, 21), "约在 2027年1月1日 00:21 "],
    ] as const)
      expect(note({ ...refused, at: at.toISOString() })?.step).toBe(
        `Credit 站没有接受上次发送，${when}自动再发一次`,
      );
    // No time to say, or one gone by: it waits its turn.
    for (const at of [null, new Date(now - 1).toISOString()])
      expect(note({ ...refused, at })).toMatchObject({
        text: "Credit 站没有接受上次发送。系统核对以后再发，不会重复付款，不用处理",
        step: "Credit 站没有接受上次发送，核对以后自动再发一次",
      });
    // Its sender has something to do about it.
    expect(note({ ...refused, needsFunds: true, at: null })).toEqual({
      title: "商户余额不足，补足以后才能再发",
      text: "Credit 站没有接受上次发送。补足以后，系统会先查原订单，没查到就再发一次，不会重复付款",
      step: "Credit 站没有接受上次发送。商户余额不足，补足以后才能再发",
    });
  });

  it("is never said to be refused when nobody answered", () => {
    const note = (needsFunds: boolean) =>
      resendNote({ resend: { after: "unknown", needsFunds, at: tomorrow } });
    const text =
      "还不知道上次发送有没有到账，系统会先查原订单，没查到就再发一次，不会重复付款";
    expect(note(false)).toEqual({ title: null, text, step: text });
    expect(note(true)?.title).toBe("商户余额不足，补足以后才能再发");
    for (const words of Object.values(note(true) ?? {}))
      expect(words).not.toContain("没有接受");
  });

  it("keeps the old words in 经过 where the site does not send it again", () => {
    const last = (resend?: MerchantPaymentDetail["resend"]) =>
      titles(
        payment({
          status: "reconciling",
          reason: "checking_not_found",
          unknownOutcome: true,
          attempts: [
            attempt("s1", 1, {
              outcome: "unknown",
              reason: "http",
              httpStatus: 400,
            }),
          ],
          ...(resend === undefined ? {} : { resend }),
        }),
      ).at(-1);
    for (const resend of [undefined, null])
      expect(last(resend)).toMatchObject({
        title: "结果核对中",
        detail: "查清之前不会重新发送，不会重复付款",
      });
    expect(
      last({ after: "refused", needsFunds: false, at: null }),
    ).toMatchObject({
      title: "结果核对中",
      detail: "Credit 站没有接受上次发送，核对以后自动再发一次",
    });
  });

  it.each([true, false])(
    "says the same of a send refused in unknown words wherever it is named (admin: %s)",
    (admin) => {
      const http = (id: string, minutes: number, httpStatus: number) =>
        attempt(id, minutes, {
          outcome: "unknown",
          reason: "http",
          httpStatus,
        });
      const one = payment({
        status: "reconciling",
        reason: "checking_not_found",
        unknownOutcome: true,
        attempts: [http("s1", 1, 400), http("s2", 2, 502)],
        resend: { after: "refused", needsFunds: false, at: null },
      });
      const words = "Credit 站没有接受这次发送，原因不明";
      expect(
        paymentSteps(one, { draw: false, recipient: "小满", admin })[1],
      ).toMatchObject({ title: "发给 Credit 站", detail: words });
      // Another status tells nothing, and is not one line with it.
      const rows = paymentAttempts(one, { admin });
      expect(rows.map((row) => row.result)).toEqual(["没通过", "结果不明"]);
      expect(rows[0]?.note).toBe(admin ? `${words} · HTTP 400` : words);
    },
  );
});

describe("a payment tried again and again", () => {
  /** Newest first, as read: each send after a check that found no order. */
  const tries = (count: number, from = 0): PaymentAttemptView[] =>
    Array.from({ length: count }, (_, index) => [
      attempt(`s${index}`, from + index * 10 + 1, {
        reason: "funds",
        httpStatus: index === 0 ? 402 : 400,
      }),
      attempt(`q${index}`, from + index * 10, {
        operation: "query",
        outcome: "unknown",
        reason: "funds",
        httpStatus: 404,
      }),
    ])
      .flat()
      .reverse();

  it("starts from the first send there was, not the first of the latest 20", () => {
    const steps = titles(
      payment({
        status: "waiting",
        reason: "funds",
        attempts: tries(10, 4000),
        attemptCount: 131,
        nextAttemptsCursor: "more",
      }),
    );
    expect(steps[1]).toMatchObject({
      at: Date.parse(at(1)),
      title: "发给 Credit 站",
      detail: "前后共发送 131 次",
    });
    expect(steps.at(-1)).toMatchObject({
      at: Date.parse(at(4091)),
      detail:
        "最近一次尝试仍未成功。商户余额不足，补足后自动继续；3 天内仍不足则终止",
    });
  });

  it("is one line of 处理记录, with the checks between", () => {
    const rows = paymentAttempts(payment({ attempts: tries(10) }));
    expect(rows).toHaveLength(2);
    expect(rows[0]).toMatchObject({
      action: "订单查询",
      until: null,
      note: "没有查到订单",
    });
    expect(rows[1]).toMatchObject({
      at: Date.parse(at(1)),
      until: Date.parse(at(91)),
      action: "发送 10 次",
      result: "没通过",
      note: "商户余额不足。每次发送前都先查过原订单，没有重复付款。",
    });
    // 网站管理 keeps another HTTP status apart, and the full words.
    const admin = paymentAttempts(payment({ attempts: tries(10) }), {
      admin: true,
    });
    expect(admin.map((row) => row.action)).toEqual([
      "订单查询",
      "发送",
      "订单查询",
      "发送 9 次",
    ]);
    expect(admin[3]?.note).toBe(
      "LDC 商户余额不足，奖励暂未发放，系统将自动重试。每次发送前都先查过原订单，没有重复付款。 · HTTP 400",
    );
  });

  it("says a check came before each send only when it did", () => {
    // The third went out with no check before it.
    const attempts = tries(3).filter((one) => one.id !== "q2");
    const rows = paymentAttempts(payment({ attempts }));
    expect(rows.at(-1)).toMatchObject({
      action: "发送 3 次",
      note: "商户余额不足",
    });
  });

  it("keeps what broke the run: another answer, a check with none", () => {
    const rows = paymentAttempts(
      payment({
        attempts: [
          attempt("a", 1, { reason: "funds" }),
          attempt("b", 2, {
            operation: "query",
            outcome: "unknown",
            reason: "timeout",
          }),
          attempt("c", 3, { reason: "funds" }),
          attempt("d", 4, { reason: "throttled" }),
          attempt("e", 5, { outcome: "succeeded", reason: null }),
        ],
        externalOrderId: "42",
      }),
    );
    expect(rows.map((row) => [row.action, row.note])).toEqual([
      ["发送", "商户余额不足"],
      ["订单查询", "Credit 站太久没有回应"],
      ["发送", "商户余额不足"],
      ["发送", "请求太频繁"],
      ["发送", "已在 Credit 站下单，Credit 订单号 42"],
    ]);
  });

  it.each([
    ["self_payment", "收款人就是付款的账号，Credit 站不能付给自己"],
    ["validation", "Credit 站没有接受这笔订单"],
  ])("refused for good (%s): about to end, then ended", (reason, why) => {
    const attempts = [attempt("s1", 1, { reason })];
    expect(
      titles(payment({ status: "attention", reason, attempts })).at(-1),
    ).toMatchObject({
      title: "发放已暂停",
      detail: "系统将在几分钟内终止本次发放",
      tone: "stop",
    });
    expect(
      titles(
        payment({ status: "failed", reason, attempts, endedAt: at(5) }),
      ).at(-1),
    ).toMatchObject({
      at: Date.parse(at(5)),
      title: "发放失败",
      detail: `${why}，本次发放已终止`,
    });
  });

  it("stopped for its 集市应用: what makes it go on", () => {
    expect(
      titles(
        payment({
          status: "attention",
          reason: "configuration",
          attempts: [attempt("s1", 1, { reason: "configuration" })],
        }),
      ).at(-1),
    ).toMatchObject({
      title: "发放已暂停",
      detail: "换成新的集市应用后自动继续",
      tone: "stop",
    });
  });
});

describe("改发到对方的🐟额 in the form", () => {
  const saved = (
    extra: Partial<ActivityInput> = {},
    status: ManagedActivity["status"] = "active",
  ) =>
    ({
      id: "a1",
      status,
      participationMode: "password",
      config: {
        ...emptyActivityInput(),
        title: "周末红包",
        merchantId: "m1",
        passwords: ["口令2026"],
        money: { mode: "fixed", totalAmount: "0.30", count: 3 },
        ...extra,
      },
    }) as ManagedActivity;

  it("goes as it shows, off wherever it does not", () => {
    const on = { ...emptyForm(), convertToBalance: true };
    const sent = (form: typeof on, offered = true) =>
      inputOf(withConvertSent(form, offered), "m1").convertToBalance;
    expect(sent(on)).toBe(true);
    expect(sent(on, false)).toBe(false);
    expect(sent({ ...on, funding: "balance" })).toBe(false);
    expect(sent({ ...on, funding: "points" })).toBe(false);
    expect(sent({ ...on, convertToBalance: false })).toBe(false);
    // 接着玩 keeps the last choice.
    expect(
      copyFormOf(saved({ convertToBalance: true }), []).convertToBalance,
    ).toBe(true);
  });

  it("opened: sent to turn it on, never off, and left alone while hidden", () => {
    const opened = (activity: ManagedActivity, on: boolean, offered = true) =>
      openedInputOf(
        activity,
        withConvertSent({ ...formOf(activity), convertToBalance: on }, offered),
        [],
      ).convertToBalance;
    expect(opened(saved(), true)).toBe(true);
    expect(opened(saved(), false)).toBeUndefined();
    expect(opened(saved({ convertToBalance: true }), true)).toBe(true);
    expect(
      opened(saved({ convertToBalance: true }), true, false),
    ).toBeUndefined();
  });

  it("a save that left it out is not read as refused", () => {
    const config = saved({ convertToBalance: true }).config;
    const { convertToBalance: _, ...rest } = config;
    expect(sameInput(config, rest)).toBe(true);
    expect(sameInput(config, config)).toBe(true);
    expect(sameInput(rest, config)).toBe(false);
    expect(sameInput(rest, { ...rest, convertToBalance: false })).toBe(true);
  });
});
