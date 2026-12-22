import { describe, expect, it } from "vitest";
import {
  durationMs,
  emptyForm,
  type FormState,
  issuesOf,
  switchTimeUnit,
  withTimeUnit,
} from "../../apps/web/src/components/hongbao-form/form-state";
import {
  fitHint,
  laterTitle,
  laterWeek,
  longDeadlineHint,
  packsFor,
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

describe("the 额度包 offered", () => {
  const offers = {
    smallShares: 100,
    smallMinor: 1000,
    largeShares: 1000,
    largeMinor: 9000,
    days: 14,
  };
  const selling = (used: number[]): LimitedShareQuota => ({
    ...quota(used),
    offers,
    availableMinor: 0,
  });
  const full = [3000, 3000, 3000, 3000, 3000];

  it("make up for it while they last until it opens, and none after", () => {
    const at = (opensAt: number) => {
      const short = shortOfShares(selling(full), lasting(500, DAY), opensAt);
      return short && packsFor(short, now).map(({ shares }) => shares);
    };
    expect(at(now)).toEqual([500, 1000]);
    expect(at(now + 14 * DAY - 1)).toEqual([500, 1000]);
    expect(at(now + 14 * DAY)).toEqual([]);
    expect(at(now + 22 * DAY)).toEqual([]);
  });

  it("are none for someone who cannot pay in 🐟额", () => {
    const left = { ...selling(full), availableMinor: null };
    const short = shortOfShares(left, lasting(500, DAY), now);
    expect(short && packsFor(short, now)).toEqual([]);
  });
});

describe("what would make it fit, with nothing to offer", () => {
  const said = (used: number[], asked: SharesAsked, raising = false) => {
    const short = shortOfShares(quota(used), asked, now);
    return short && fitHint(short, raising);
  };
  it("is fewer 份, or a shorter time when that is what counts", () => {
    expect(said([2600], lasting(500, DAY))).toBe("把份数改小就能发。");
    expect(said([2600], lasting(300, 30 * DAY))).toBe(
      "把份数改小，或者把截止时间改短，就能发。",
    );
    expect(said([2600], { shares: 500, unit: "个名额" }, true)).toBe(
      "把名额改少就能加。",
    );
  });

  it("is another week once this one is used up", () => {
    expect(said([3000], lasting(500, 30 * DAY))).toBe(
      "这一周的份数用完了。把份数改小，或者把截止时间改短，就能定到下一周再开放。",
    );
    // A 截止时间 set before then.
    const until = { ...lasting(500, 1), openMs: (at: number) => now + 1 - at };
    expect(said([3000], until)).toMatch(
      /^这一周的份数用完了。把截止时间改到周.以后，就能定到下一周再开放。$/,
    );
    expect(said([3000], { shares: 5, unit: "份" }, true)).toMatch(
      /^本周的份数用完了，周. \d+:\d\d 重置以后再加。$/,
    );
  });
});

describe("the later week offered", () => {
  it("is 下周一 only when that is the day here, or else its date", () => {
    const here = new Date(week + WEEK_MS).getDay() === 1;
    expect(laterTitle(week + WEEK_MS, now)).toMatch(
      here ? /^下周一再开放$/ : /^\d+ 月 \d+ 日再开放$/,
    );
    expect(laterTitle(week + 2 * WEEK_MS, now)).toMatch(
      /^\d+ 月 \d+ 日再开放$/,
    );
  });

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

  it("is what was typed again, back at the unit it was typed in", () => {
    const through = (
      start: FormState["timing"],
      units: FormState["timing"]["unit"][],
    ) =>
      units.reduce<ReturnType<typeof switchTimeUnit>>(
        (last, unit) => switchTimeUnit(last.timing, unit, last.kept),
        { timing: start, kept: { typed: start, put: start } },
      );
    const { timing } = through(timed("36", "hours"), ["days", "hours"]);
    expect(timing).toMatchObject({ value: "36", unit: "hours" });
    expect(
      through(timed("180", "seconds"), ["hours", "minutes", "seconds"]).timing,
    ).toMatchObject({ value: "180", unit: "seconds" });
    // Typed over since: from that.
    const later = switchTimeUnit(timed("2", "days"), "hours", {
      typed: { value: "36", unit: "hours" },
      put: { value: "36", unit: "days" },
    });
    expect(later.timing.value).toBe("48");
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
