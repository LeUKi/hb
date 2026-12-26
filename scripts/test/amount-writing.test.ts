import { describe, expect, it } from "vitest";
import {
  cents,
  copyFormOf,
  count,
  emptyForm,
  type FormState,
  inputOf,
  issuesOf,
  plan,
} from "../../apps/web/src/components/hongbao-form/form-state";
import {
  amountText,
  fullAmount,
  fullAmountText,
  inputAmount,
  minorOf,
  sdkUnitOf,
  typedAmount,
} from "../../apps/web/src/lib/units";
import {
  emptyActivityInput,
  type ManagedActivity,
} from "../../packages/contracts/src/index";

// Two ways to write an amount (docs/third-party-points-design.md §2,
// 2026-12-27): with thousands separators to read, plain digits in a field
// and to the API. What is copied off a page is taken back by every field.

describe("to read", () => {
  it("has thousands separators, exact unless it is a short one", () => {
    expect(fullAmount("23841.52")).toBe("23,841.52");
    expect(fullAmountText("1234567.89")).toBe("1,234,567.89 LDC");
    expect(amountText("1234567.89")).toBe("123.4万 LDC");
    const stars = { unit: "星星", step: 100 };
    expect(fullAmountText("1234567.00", stars)).toBe("1,234,567 星星");
  });
});

describe("in a field and to the API", () => {
  it("has none", () => {
    expect(inputAmount(123_450)).toBe("1234.50");
    // A 打赏卡's 数额: whole LDC without cents.
    expect(inputAmount(200_000, 100)).toBe("2000");
    expect(inputAmount(250, 100)).toBe("2.50");
  });

  it("is what 附带网页's SDK gives a page: plain, as ever", () => {
    expect(sdkUnitOf({ funding: "balance" }).amount("1234567.80")).toBe(
      "1234567.80",
    );
  });

  it("takes an amount copied off a page, and sends it without", () => {
    expect(minorOf("1,234.50")).toBe(123_450);
    expect(minorOf(" 1，234.5 ")).toBe(123_450);
    expect(minorOf("1,5")).toBeNull();
    expect(typedAmount(" 1,234.5 ")).toBe("1234.5");
    // Not rewritten beyond that: the same press is the same request.
    expect(typedAmount("1234.5")).toBe("1234.5");
    expect(typedAmount("12.")).toBe("12");
    expect(minorOf("-1,234.50")).toBe(-123_450);
    expect(cents("12,345.67")).toBe(1_234_567);
    expect(cents("12,34")).toBeNull();
    expect(count("1,000")).toBe(1000);
    expect(count("1,00")).toBeNull();
  });
});

describe("发红包", () => {
  const form = (own: Partial<FormState>): FormState => ({
    ...emptyForm(),
    title: "红包",
    passwords: ["金额写法2026"],
    ...own,
  });

  it("splits what was typed with separators and saves plain digits", () => {
    const base = emptyForm();
    const custom = form({
      mode: "custom",
      custom: { ...base.custom, lines: "1,234.50\n0.5" },
    });
    expect(plan(custom)).toMatchObject({ total: 123_500, shares: 2 });
    expect(inputOf(custom, "").money).toMatchObject({
      amounts: ["1234.50", "0.50"],
    });
    const fixed = form({
      mode: "fixed",
      fixed: { ...base.fixed, unit: "1,000", count: "3" },
    });
    expect(inputOf(fixed, "").money).toMatchObject({ totalAmount: "3000.00" });
  });

  it("takes 报名上限 with separators, as the other counts", () => {
    const base = emptyForm();
    const draw = (limit: string) =>
      form({
        mode: "timed_draw",
        draw: { ...base.draw, pool: "100", winners: "10", limit },
      });
    const wrong = (limit: string) =>
      issuesOf(draw(limit)).some(({ field }) => field === "hb-draw-limit");
    expect(wrong("1,200")).toBe(false);
    expect(inputOf(draw(" 1,200 "), "").money).toMatchObject({
      participantLimit: 1200,
    });
    expect(inputOf(draw(""), "").money).toMatchObject({
      participantLimit: null,
    });
    // 1,2 groups nothing: asked again, never read as 12.
    expect(wrong("1,2")).toBe(true);
    expect(wrong("0")).toBe(true);
  });

  it("opens a saved one with plain digits in its boxes", () => {
    const saved = {
      id: "activity",
      status: "active",
      participationMode: "password",
      config: {
        ...emptyActivityInput(),
        money: { mode: "fixed", totalAmount: "3703.50", count: 3 },
      },
    } as ManagedActivity;
    expect(copyFormOf(saved, new Set()).fixed.unit).toBe("1234.50");
  });
});
