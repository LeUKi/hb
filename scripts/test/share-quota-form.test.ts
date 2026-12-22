import { describe, expect, it } from "vitest";
import {
  durationMs,
  emptyForm,
  type FormState,
  issuesOf,
  withTimeUnit,
} from "../../apps/web/src/components/hongbao-form/form-state";
import {
  laterWeek,
  longDeadlineHint,
  roomLine,
  type SharesAsked,
  shortLine,
  shortOfShares,
} from "../../apps/web/src/lib/share-quota-plan";
import {
  LDC_UNIT,
  type LimitedShareQuota,
  startOfBeijingWeek,
  WEEK_MS,
} from "../../packages/contracts/src/index";

// 发放份数额度 on the pages (docs/send-quota-design.md §5, §7): what a form
// is short of, and the deadline's own rules.

const DAY = 86_400_000;
const now = Date.now();
const week = startOfBeijingWeek(now);

const quota = (used: number[], packs: LimitedShareQuota["packs"] = []) =>
  ({
    limited: true,
    weekly: 3000,
    weeks: used.map((taken, index) => ({
      at: new Date(week + index * WEEK_MS).toISOString(),
      used: taken,
    })),
    packs,
    offers: null,
    availableMinor: null,
  }) satisfies LimitedShareQuota;

const lasting = (shares: number, ms: number): SharesAsked => ({
  shares,
  unit: "份",
  openMs: () => ms,
});

describe("what a 红包 is short of", () => {
  it("is nothing while there is room, or nothing to count yet", () => {
    const left = quota([2600]);
    expect(shortOfShares(left, lasting(400, DAY), now)).toBeNull();
    expect(shortOfShares(left, null, now)).toBeNull();
    expect(shortOfShares(undefined, lasting(9999, DAY), now)).toBeNull();
    // No usable deadline, or one over 90 days: the deadline says so itself.
    expect(shortOfShares(left, lasting(1000, Number.NaN), now)).toBeNull();
    expect(shortOfShares(left, lasting(1000, 91 * DAY), now)).toBeNull();
  });

  it("counts 天数 ÷ 3 past three days, and says what it counts for", () => {
    const short = shortOfShares(quota([2600]), lasting(100, 30 * DAY), now);
    expect(short).toMatchObject({ needed: 1000, missing: 600 });
    if (!short) return;
    expect(shortLine(short)).toContain(
      "100 份按 1,000 份算，本周还能发 400 份",
    );
    expect(longDeadlineHint(short.asked, now)).toBe(
      "超过 3 天，100 份按 1,000 份算。",
    );
    expect(longDeadlineHint(lasting(100, 3 * DAY), now)).toBeUndefined();
    expect(longDeadlineHint(lasting(100, 91 * DAY), now)).toBeUndefined();
  });

  it("is its own week's when timed, and names that week", () => {
    const later = week + 2 * WEEK_MS + DAY;
    const left = quota([0, 0, 2900]);
    expect(shortOfShares(left, lasting(500, DAY), later)?.missing).toBe(400);
    expect(roomLine(left, later)).toMatch(/^\d+ 月 \d+ 日那周还能发 100 份$/);
  });

  it("counts an 额度包 only while it lasts", () => {
    const pack = {
      id: "a",
      shares: 1000,
      left: 1000,
      expiresAt: new Date(week + WEEK_MS + DAY).toISOString(),
    };
    const left = quota([3000, 3000], [pack]);
    expect(shortOfShares(left, lasting(500, DAY), now)).toBeNull();
    expect(
      shortOfShares(left, lasting(500, DAY), week + WEEK_MS + 2 * DAY)?.missing,
    ).toBe(500);
  });
});

describe("the later week offered", () => {
  it("is the first with room, by the time 定时开放 reaches", () => {
    const short = shortOfShares(quota([3000, 2900]), lasting(500, DAY), now);
    expect(short && laterWeek(short)).toBe(week + 2 * WEEK_MS);
    const never = shortOfShares(quota([3000]), lasting(1000, 30 * DAY), now);
    expect(never && laterWeek(never)).toBeNull();
  });

  it("counts a set deadline from that week, and none past it", () => {
    const until = (at: number): SharesAsked => ({
      shares: 1000,
      unit: "份",
      openMs: (from) => at - from,
    });
    const soon = until(week + WEEK_MS - 1);
    const short = shortOfShares(quota([3000]), soon, week);
    expect(short && laterWeek(short)).toBeNull();
  });
});

describe("the deadline", () => {
  const timed = (value: string, unit: FormState["timing"]["unit"]) =>
    ({ ...emptyForm(now).timing, value, unit }) as FormState["timing"];

  it("keeps its length in another unit, or its number when not whole", () => {
    expect(withTimeUnit(timed("24", "hours"), "days").value).toBe("1");
    expect(withTimeUnit(timed("1", "days"), "hours").value).toBe("24");
    expect(withTimeUnit(timed("90", "minutes"), "seconds").value).toBe("5400");
    expect(withTimeUnit(timed("3", "hours"), "days")).toMatchObject({
      value: "3",
      unit: "days",
    });
    expect(withTimeUnit(timed("", "hours"), "days").value).toBe("");
  });

  it("is 90 days at most from when it opens, unless it is fixed", () => {
    const form = (timing: FormState["timing"]) => ({
      ...emptyForm(now),
      timing,
    });
    const problems = (value: FormState, fixed = false, opensAt?: number) =>
      issuesOf(value, now, LDC_UNIT, fixed, opensAt)
        .filter((issue) => issue.field.startsWith("hb-timing"))
        .map((issue) => issue.message);
    expect(problems(form(timed("90", "days")))).toEqual([]);
    expect(problems(form(timed("91", "days")))).toEqual(["最长 90 天"]);
    expect(problems(form(timed("91", "days")), true)).toEqual([]);
    const at = form({
      ...timed("1", "days"),
      kind: "at",
      at: new Date(now + 95 * DAY).toISOString().slice(0, 16),
    });
    expect(problems(at)).toEqual(["最长 90 天"]);
    // Timed ten days on, it stays open for 85.
    expect(problems(at, false, now + 10 * DAY)).toEqual([]);
    expect(durationMs(at, now + 10 * DAY)).toBeLessThan(86 * DAY);
  });
});
