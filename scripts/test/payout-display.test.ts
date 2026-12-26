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
import {
  convertedPayment,
  failedPaymentNote,
  heldPaymentReason,
  payoutLabel,
} from "../../apps/web/src/lib/payment-display";
import { paymentSteps } from "../../apps/web/src/lib/payments";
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
      copyFormOf(saved({ convertToBalance: true }), new Set()).convertToBalance,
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
