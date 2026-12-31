import { describe, expect, it } from "vitest";
import {
  ADMIN_AUDIT_GROUPS,
  ADMIN_AUDIT_KIND_LABELS,
  ADMIN_DIAGNOSTIC_THRESHOLDS,
  adminAuditCursorPattern,
  adminAuditKindsOf,
  adminAuditQuerySchema,
  adminAuditTypeSchema,
  adminThresholdText,
} from "../src";

// The 站长's checks (redesign/07 §10): the numbers the API counts and
// filters by, and the words the pages name them with (sweep 2026-11-21).
describe("the 站长's thresholds", () => {
  it("are named as the pages always named them", () => {
    const { paymentWaitMs, drawWaitMs, outboxWaitMs, maintenanceStaleMs } =
      ADMIN_DIAGNOSTIC_THRESHOLDS;
    expect(adminThresholdText(paymentWaitMs)).toBe("一小时");
    expect(adminThresholdText(drawWaitMs)).toBe("十分钟");
    expect(adminThresholdText(outboxWaitMs)).toBe("十分钟");
    expect(adminThresholdText(maintenanceStaleMs)).toBe("十五分钟");
  });

  it("are written in whole hours, else minutes, in words up to 99", () => {
    const minutes = (count: number) => count * 60_000;
    expect(adminThresholdText(minutes(1))).toBe("一分钟");
    expect(adminThresholdText(minutes(2))).toBe("两分钟");
    expect(adminThresholdText(minutes(12))).toBe("十二分钟");
    expect(adminThresholdText(minutes(20))).toBe("二十分钟");
    expect(adminThresholdText(minutes(22))).toBe("二十二分钟");
    expect(adminThresholdText(minutes(45))).toBe("四十五分钟");
    expect(adminThresholdText(minutes(90))).toBe("九十分钟");
    expect(adminThresholdText(minutes(120))).toBe("两小时");
    expect(adminThresholdText(minutes(24 * 60))).toBe("二十四小时");
    expect(adminThresholdText(minutes(150))).toBe("150 分钟");
  });
});

describe("操作记录's cursor", () => {
  it("takes a page that ends on any kind of change, and nothing else", () => {
    const id = "33333333-1111-4222-8333-444444444444";
    for (const type of adminAuditTypeSchema.options)
      expect(adminAuditCursorPattern.test(`1797900000000:${type}:${id}`)).toBe(
        type !== "all",
      );
    expect(adminAuditCursorPattern.test(`1797900000000:other:${id}`)).toBe(
      false,
    );
    expect(adminAuditCursorPattern.test("1797900000000:roadmap:")).toBe(false);
  });
});

describe("操作记录's 类型", () => {
  it("has every kind in one group, with a name", () => {
    const kinds = adminAuditTypeSchema.options.filter((type) => type !== "all");
    expect(Object.values(ADMIN_AUDIT_GROUPS).flat().sort()).toEqual(
      [...kinds].sort(),
    );
    expect(Object.keys(ADMIN_AUDIT_KIND_LABELS).sort()).toEqual(
      [...kinds].sort(),
    );
  });

  it("reads groups and kinds, commas between; all for none; null for a word it does not know", () => {
    expect(adminAuditKindsOf(undefined)).toHaveLength(22);
    expect(adminAuditKindsOf("all")).toHaveLength(22);
    expect(adminAuditKindsOf("stops,code_stop,points")).toEqual([
      "code_stop",
      "page_stop",
      "backend_stop",
      "tip_stop",
      "token_stop",
      "payment_pause",
      "points",
    ]);
    expect(adminAuditKindsOf("balance")).toEqual([
      "balance_adjustment",
      "topup_confirm",
      "withdrawal_release",
      "plus_cancel",
    ]);
    expect(adminAuditKindsOf("settings,other")).toBeNull();
    expect(adminAuditKindsOf("toString")).toBeNull();
    // As 筛选 sends them with any one of them off.
    const kinds = adminAuditKindsOf(undefined) ?? [];
    for (const off of kinds)
      expect(
        adminAuditQuerySchema.safeParse({
          type: kinds.filter((kind) => kind !== off).join(","),
        }).success,
        off,
      ).toBe(true);
  });
});
