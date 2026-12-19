import { describe, expect, it } from "vitest";
import {
  activityInputSchema,
  adminPaymentAnomalySchema,
  balanceSettingsSchema,
  convertClaimPaymentSchema,
  emptyActivityInput,
  isNoticeCategory,
  NOTICE_CATEGORIES,
  NOTICE_SWITCHES,
  quoteConversion,
  simulationScenarioSchema,
} from "../src";

describe("发放失败转入🐟额 (docs/claim-convert-design.md)", () => {
  it("keeps Credit's 分发费 of the share, rounded as Credit does", () => {
    expect(quoteConversion(15, 1880)).toEqual({
      debitMinor: 1880,
      feeMinor: 282,
      creditMinor: 1598,
    });
    // Too little to take anything from, and too little to leave anything.
    expect(quoteConversion(15, 1).creditMinor).toBe(1);
    expect(quoteConversion(50, 1).creditMinor).toBe(0);
    expect(quoteConversion(0, 1880).creditMinor).toBe(1880);
    for (const percent of [0, 1, 15, 33, 50])
      for (let minor = 1; minor < 400; minor += 7) {
        const quote = quoteConversion(percent, minor);
        expect(quote.creditMinor + quote.feeMinor).toBe(minor);
      }
  });

  it("leaves the site's switch and percent as they are when a change does not say", () => {
    const settings = {
      topupEnabled: true,
      withdrawEnabled: true,
      topupFeePercent: 0,
      withdrawFeePercent: 0,
      withdrawMaxMinor: 100_000,
    };
    const kept = balanceSettingsSchema.parse(settings);
    expect("claimConvertEnabled" in kept).toBe(false);
    expect("claimConvertFeePercent" in kept).toBe(false);
    const changed = balanceSettingsSchema.parse({
      ...settings,
      claimConvertEnabled: true,
      claimConvertFeePercent: 15,
    });
    expect(changed.claimConvertEnabled).toBe(true);
    expect(changed.claimConvertFeePercent).toBe(15);
    for (const claimConvertFeePercent of [-1, 51, 12.5])
      expect(
        balanceSettingsSchema.safeParse({ ...settings, claimConvertFeePercent })
          .success,
      ).toBe(false);
  });

  it("tells a save that leaves convertToBalance out from one that turns it off", () => {
    const input = {
      ...emptyActivityInput(),
      title: "t",
      participationMode: "direct" as const,
    };
    const parsed = activityInputSchema.safeParse(input);
    expect(parsed.success && "convertToBalance" in parsed.data).toBe(false);
    for (const convertToBalance of [true, false]) {
      const said = activityInputSchema.safeParse({
        ...input,
        convertToBalance,
      });
      expect(said.success && said.data.convertToBalance).toBe(convertToBalance);
    }
  });

  it("takes the 🐟 the claimant was shown, and nothing else", () => {
    expect(convertClaimPaymentSchema.parse({ credit: "15.98" })).toEqual({
      credit: "15.98",
    });
    for (const body of [{}, { credit: "0.00" }, { credit: 15.98 }])
      expect(convertClaimPaymentSchema.safeParse(body).success).toBe(false);
  });

  it("has its 私信, filters and simulated refusal", () => {
    expect(isNoticeCategory("claim_converted")).toBe(true);
    expect(
      NOTICE_SWITCHES.find((item) => item.id === "claim_converted"),
    ).toMatchObject({ group: "claim", title: "奖励自动转入🐟额" });
    expect(NOTICE_SWITCHES.map((item) => item.id).sort()).toEqual(
      [...NOTICE_CATEGORIES].sort(),
    );
    expect(adminPaymentAnomalySchema.options).toEqual(
      expect.arrayContaining(["conversion", "conversion_refused"]),
    );
    expect(simulationScenarioSchema.safeParse("no_recipient").success).toBe(
      true,
    );
  });
});
