import { expect, test } from "@playwright/test";
import { endLabels } from "../apps/web/src/lib/hongbao";
import { statusOf } from "../apps/web/src/lib/hongbao-text";
import { sentRecordOf } from "../apps/web/src/lib/record-shapes";
import {
  sentLine,
  sentNote,
  sentPaused,
  sentQuantity,
} from "../apps/web/src/lib/sent-words";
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

const open = (extra: Partial<ActivitySummary> = {}) =>
  sentRecordOf(
    { ...ended(undefined, 5 * hour), status: "active", ...extra },
    author,
  );
const stars = {
  id: "s",
  name: "星尘公益站",
  unit: "星星",
  step: 1,
  host: "stars.example",
};

test("a sent row's number says how far along it is, with a bar only while it runs", () => {
  expect(sentQuantity(open())).toEqual({ text: "已领 12 / 50 份", part: 0.24 });
  expect(sentQuantity(open({ status: "draft", openedAt: null }))).toBeNull();
  const waiting = (participantLimit: number | null) =>
    open({
      reward: { mode: "timed_draw", totalAmount: "66.00", count: 5 },
      draw: { ...draw("waiting"), registeredCount: 128, participantLimit },
    });
  expect(sentQuantity(waiting(null))).toEqual({ text: "128 人报名" });
  expect(sentQuantity(waiting(200))).toEqual({
    text: "128 / 200 人报名",
    part: 0.64,
  });
  const code = {
    participationMode: "code" as const,
    claimedCount: 8,
    poolLeft: "50.00",
    reward: { mode: "code" as const, totalAmount: "200.00" },
  };
  expect(sentQuantity(open(code))).toEqual({
    text: "还剩 50.00 LDC",
    part: 0.25,
  });
  expect(sentLine(open(code))).toMatch(/ · 已领 8 人$/);
  // Over: numbers alone, and only the people of a pool that went back.
  const over = (extra: Partial<ActivitySummary>) =>
    sentRecordOf(ended("manual", hour, extra), author);
  expect(sentQuantity(over({}))).toEqual({ text: "已领 12 / 50 份" });
  expect(sentQuantity(over(code))).toEqual({ text: "已领 8 人" });
  expect(sentLine(over(code))).not.toContain("已领");
  expect(
    sentQuantity(over({ draw: { ...draw("completed"), winnerCount: 5 } })),
  ).toEqual({ text: "5 人中奖" });
});

test("a sent row says first where it is paid from, LDC 商户 being the usual", () => {
  expect(sentLine(open())).toMatch(/^拼手气 · 100\.00 LDC 奖池/);
  expect(
    sentLine(
      open({
        funding: "balance",
        reward: {
          mode: "fixed",
          totalAmount: "250.00",
          unitAmount: "5.00",
          count: 50,
        },
        raise: { amount: "30.00", people: 3, count: 4 },
      }),
    ),
  ).toBe("🐟额 · 固定均分 · 5.00 LDC / 份 · 含加注 30.00（3 人）");
  expect(sentLine(open({ funding: "points", points: stars }))).toMatch(
    /^星尘公益站 · 拼手气 · /,
  );
});

test("a sent row's last line says what matters most", () => {
  const now = new Date(2026, 11, 26, 20, 0).getTime();
  const at = iso(new Date(2026, 11, 28, 21, 23).getTime());
  const opened = iso(new Date(2026, 11, 26, 9, 5).getTime());
  const note = (extra: Partial<ActivitySummary>, over?: ActivityEndReason) => {
    // Whether its deadline is over goes by the clock: it says `now` too, or
    // this fails from the 28th on.
    const clock = Date.now;
    Date.now = () => now;
    try {
      return sentNote(
        over
          ? sentRecordOf(
              ended(over, 5 * hour, { openedAt: opened, ...extra }),
              author,
            )
          : open({ openedAt: opened, deadlineAt: at, ...extra }),
        now,
      );
    } finally {
      Date.now = clock;
    }
  };
  expect(note({}).text).toBe("09:05 开放 · 截止 12月28日 21:23");
  expect(note({ openPayments: 3 })).toMatchObject({
    lead: "3 笔付款卡住了",
    text: "09:05 开放 · 截止 12月28日 21:23",
  });
  expect(note({ fundsPaused: { stopAt: at } })).toMatchObject({
    text: "商户余额不足，12月28日 21:23 前补足会自动恢复",
    tone: "warning",
  });
  // That time over and it still waits (暂停付款 holds the stop): none given.
  expect(note({ fundsPaused: { stopAt: null } })).toMatchObject({
    text: "商户余额不足，补足后会自动恢复",
    tone: "warning",
  });
  expect(note({ claimsPaused: "judge" }).text).toBe(
    "判定器连续出错，已暂停领取",
  );
  // One 到点执行 paused it (judge-wake-design.md §2.4).
  expect(note({ claimsPaused: "judge", claimsPausedByWake: true }).text).toBe(
    "判定器定时更新红包时出错，已暂停领取",
  );
  expect(note({ claimsPaused: "points", points: stars }).text).toBe(
    "星尘公益站暂时无法发放，恢复后可以继续领取",
  );
  expect(sentPaused(open({ claimsPaused: "points", points: stars }))).toBe(
    true,
  );
  expect(note({ fundsStopped: true }, "funds").text).toBe(
    "商户余额不足，红包已结束 · 09:05 开放",
  );
  expect(
    note({ points: { ...stars, stop: "key_invalid" as const } }, "points").text,
  ).toBe(`你在 ${stars.host} 的密钥已失效，红包已提前结束 · 09:05 开放`);
  const draft = { status: "draft" as const, openedAt: null };
  expect(note({ ...draft, scheduledOpenAt: at }).text).toBe(
    "12月28日 21:23 开放",
  );
  expect(
    note({ ...draft, scheduleFailure: { at: opened, reason: "🐟额可用不够" } }),
  ).toMatchObject({ text: "🐟额可用不够", tone: "danger" });
});
