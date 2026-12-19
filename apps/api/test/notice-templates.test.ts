// 奖励发放已终止 and 奖励发放失败 (docs/payout-stop-design.md §4, §6 point 2):
// the 私信 name the funds wait in the days it is counted in, as every other
// sentence that names it does (sweep 2026-11-21).
import { env } from "cloudflare:test";
import { PAYOUT_FUNDS_WAIT_DAYS } from "@hb/contracts";
import { describe, expect, it } from "vitest";
import type { ApiBindings } from "../src/env";
import {
  claimConverted,
  payoutFailed,
  payoutStopped,
} from "../src/notices/templates";

const bindings = {
  ...env,
  APP_ORIGIN: "https://hb.example.com",
} as ApiBindings;

/** A notice's words, wherever its lines break. */
const said = (text: string) => text.replace(/\s+/gu, "");

/** Each “N 天” in a notice, as numbers (a line may break between them). */
const daysIn = (text: string) =>
  [...text.matchAll(/(\d+)\s*天/gu)].map((match) => Number(match[1]));

describe("a funds stop's 私信", () => {
  it("tells the sender and each claimant the wait in its own days", () => {
    const stopped = payoutStopped(bindings, {
      firstTitle: "周五摸鱼",
      activities: 2,
      payments: 3,
      amount: "1.50 LDC",
    });
    expect(stopped.subject).toBe("红包站：奖励发放已终止：Credit 余额不足");
    expect(daysIn(stopped.body)).toEqual([PAYOUT_FUNDS_WAIT_DAYS]);
    const failed = payoutFailed(bindings, {
      activityId: crypto.randomUUID(),
      title: "周五摸鱼",
      amount: "0.50 LDC",
    });
    expect(failed.subject).toBe("红包站：《周五摸鱼》的奖励发放失败");
    expect(daysIn(failed.body)).toEqual([PAYOUT_FUNDS_WAIT_DAYS]);
  });
});

describe("发放失败转入🐟额's 私信 (docs/claim-convert-design.md §8.7)", () => {
  it("says why, what came in after the fee, and where it is", () => {
    const { subject, body } = claimConverted(bindings, {
      title: "周五摸鱼",
      amount: "18.80 LDC",
      credit: "15.98 🐟",
      feePercent: 15,
    });
    expect(subject).toBe("红包站：《周五摸鱼》的奖励已转入🐟额");
    expect(said(body)).toContain(
      said(
        "LINUX DO Credit 站未找到你的账户，你在《周五摸鱼》领到的 18.80 LDC 没有发到 Credit 账户。",
      ),
    );
    expect(said(body)).toContain(said("扣除 15% 的分发费后，到账 15.98 🐟。"));
    expect(said(body)).toContain(
      said(
        "以后想换成 LDC，可以注册 Credit 账户后从🐟额转出，Credit 站会再收一次分发费。",
      ),
    );
    expect(body).toContain("https://hb.example.com/balance");
  });

  it("tells one that could not be put there apart from the sender's want of funds", () => {
    const activityId = crypto.randomUUID();
    const { subject, body } = payoutFailed(bindings, {
      activityId,
      title: "周五摸鱼",
      amount: "18.80 LDC",
      reason: "convert",
    });
    expect(subject).toBe("红包站：《周五摸鱼》的奖励发放失败");
    expect(said(body)).toContain(
      said(
        "LINUX DO Credit 站未找到你的账户，系统也未能把你在《周五摸鱼》领到的 18.80 LDC 转入🐟额，发放已终止。",
      ),
    );
    expect(said(body)).not.toContain("余额不足");
    expect(daysIn(body)).toEqual([]);
  });
});
