import { expect, test } from "@playwright/test";
import { endLabels } from "../apps/web/src/lib/hongbao";
import { statusOf } from "../apps/web/src/lib/hongbao-text";
import { sentRecordOf } from "../apps/web/src/lib/record-shapes";
import type {
  ActivityEndReason,
  ActivitySummary,
  DrawSummary,
} from "../packages/contracts/src";

// The words of a record's row, straight from the functions that write them
// (no page here).

const hour = 3_600_000;
const author = { id: "a", username: "a", displayName: "A", avatarUrl: null };
const iso = (at: number) => new Date(at).toISOString();

function ended(
  endReason: ActivityEndReason | undefined,
  /** How far from now its deadline is: ahead for one ended early. */
  deadline: number,
  extra: Partial<ActivitySummary> = {},
): ActivitySummary {
  return {
    id: "00000000-1111-4111-8111-111111111111",
    title: "红包",
    rewardType: "ldc",
    participationMode: "password",
    forceDedicated: false,
    status: "ended",
    version: 2,
    createdAt: iso(Date.now() - 30 * hour),
    openedAt: iso(Date.now() - 30 * hour),
    deadlineAt: iso(Date.now() + deadline),
    topicUrl: null,
    totalCount: 50,
    claimedCount: 12,
    reward: { mode: "random", totalAmount: "100.00", count: 50 },
    ...(endReason ? { endReason } : {}),
    ...extra,
  };
}
const draw = (state: DrawSummary["state"]): DrawSummary => ({
  state,
  deadlineAt: iso(Date.now() - hour),
  closedAt: iso(Date.now() - hour),
  reason: "deadline",
  registeredCount: 3,
  winnerCount: 1,
  participantLimit: null,
});
/** What the record says it ended by, and what the results page does. */
const words = (summary: ActivitySummary) => {
  const { view } = sentRecordOf(summary, author);
  return [
    view.endReason && endLabels[view.endReason],
    statusOf({ ...summary, quantity: undefined }).text,
  ];
};

test("names an end as it was stored, before the deadline and after it", () => {
  const said: Record<ActivityEndReason, string> = {
    exhausted: "已领完",
    expired: "已过期",
    manual: "已提前结束",
    judge: "判定器结束",
    stopped: "已停用",
    funds: "已提前结束",
    points: "已提前结束",
  };
  for (const [reason, text] of Object.entries(said))
    for (const deadline of [9 * hour, -2 * hour])
      expect(
        words(ended(reason as ActivityEndReason, deadline)),
        `${reason}, ${deadline}`,
      ).toEqual([text, text]);
});

test("goes by the clock and the shares while no end is stored yet", () => {
  expect(words(ended(undefined, -1000))).toEqual(["已过期", "已过期"]);
  expect(words(ended(undefined, hour, { claimedCount: 50 }))).toEqual([
    "已领完",
    "已领完",
  ]);
  expect(words(ended(undefined, hour))).toEqual(["已提前结束", "已提前结束"]);
});

test("says a draw's result, unless its payouts stopped before it ran", () => {
  expect(words(ended("expired", -hour, { draw: draw("completed") }))).toEqual([
    "已开奖",
    "已开奖",
  ]);
  expect(words(ended("manual", -hour, { draw: draw("empty") }))).toEqual([
    "无人报名",
    "无人报名",
  ]);
  for (const reason of ["funds", "points"] as const)
    expect(words(ended(reason, -hour, { draw: draw("empty") }))).toEqual([
      "已提前结束",
      "已提前结束",
    ]);
});

test("reads a 代码判定 whose rest went back by its end, and 结算中 before that", () => {
  const code = {
    participationMode: "code" as const,
    funding: "balance" as const,
    poolLeft: "0.00",
    claimedCount: 8,
    reward: { mode: "code" as const, totalAmount: "200.00" },
  };
  expect(words(ended("judge", -hour, code))[0]).toBe("判定器结束");
  expect(words(ended("manual", hour, code))[0]).toBe("已提前结束");
  expect(words(ended("judge", hour, { ...code, settling: true }))[0]).toBe(
    "结算中",
  );
});
