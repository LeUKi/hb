import { describe, expect, it } from "vitest";
import {
  hearLine,
  type LineNews,
  lineWords,
} from "../../apps/web/src/lib/payment-line";
import { PAYMENT_LINE_MAX } from "../../packages/contracts/src/index";

// 待发放's place in line (docs/payout-line-design.md §4).

describe("a place in words", () => {
  it("says how many and about how long, rounded up", () => {
    expect(lineWords(0, true)).toEqual({
      form: "next",
      text: "马上就发",
      leave: false,
    });
    expect(lineWords(6, true)).toEqual({
      form: "soon",
      text: "前面还有 6 笔，不到 1 分钟",
      leave: false,
    });
    expect(lineWords(11, true)?.text).toBe("前面还有 11 笔，不到 1 分钟");
    expect(lineWords(12, true)?.text).toBe("前面还有 12 笔，大约 1 分钟");
    expect(lineWords(13, true)?.text).toBe("前面还有 13 笔，大约 2 分钟");
    expect(lineWords(37, true)).toEqual({
      form: "minutes",
      text: "前面还有 37 笔，大约 4 分钟",
      leave: true,
    });
    expect(lineWords(700, true)?.text).toBe("前面还有 700 笔，大约 59 分钟");
    // Another unit, another sentence: it cross-fades, as only figures roll.
    expect(lineWords(720, true)).toEqual({
      form: "hours",
      text: "前面还有 720 笔，大约 1 小时",
      leave: true,
    });
    expect(lineWords(721, true)?.text).toBe("前面还有 721 笔，大约 1.5 小时");
  });

  it("says no time once the line stands still, and nothing at its head", () => {
    expect(lineWords(37, false)).toEqual({
      form: "plain",
      text: "前面还有 37 笔",
      leave: true,
    });
    expect(lineWords(0, false)).toBeNull();
  });

  it("stops counting where the server does", () => {
    for (const timed of [true, false])
      expect(lineWords(PAYMENT_LINE_MAX, timed)?.text).toBe(
        "前面还有 1,000 笔以上",
      );
  });
});

describe("the number to show", () => {
  const pushed = (ahead: number, at: number): LineNews["pushed"] => ({
    ahead,
    at,
  });
  const read = (line: LineNews["line"], readAt: number) => ({ line, readAt });

  it("is whichever came last, the read or the push", () => {
    const own = read({ ahead: 9 }, 1_000);
    let news: LineNews = { ...own, pushed: null };
    let heard = hearLine(null, news, 1_000);
    expect(heard).toMatchObject({ ahead: 9, since: 1_000, stalled: false });
    // Nothing new: the very same, so the page need not render again.
    expect(hearLine(heard, { ...news }, 2_000)).toBe(heard);

    news = { ...own, pushed: pushed(8, 3_000) };
    heard = hearLine(heard, news, 3_000);
    expect(heard).toMatchObject({ ahead: 8, since: 3_000 });

    // Read again later, with a payment sent again back in front.
    news = { ...news, ...read({ ahead: 9 }, 4_000) };
    heard = hearLine(heard, news, 4_000);
    expect(heard).toMatchObject({ ahead: 9, since: 4_000 });

    // The same for a page that only comes to say it now.
    expect(hearLine(null, news, 5_000).ahead).toBe(9);
    expect(
      hearLine(null, { ...own, pushed: pushed(8, 3_000) }, 5_000).ahead,
    ).toBe(8);
  });

  it("comes from the push alone right after a claim, whose answer does not say", () => {
    let heard = hearLine(null, { ...read(undefined, 1_000), pushed: null }, 1);
    expect(heard.ahead).toBeNull();
    // Pushed just before that answer landed, too.
    heard = hearLine(
      heard,
      { ...read(undefined, 1_000), pushed: pushed(4, 900) },
      1_200,
    );
    expect(heard).toMatchObject({ ahead: 4, since: 1_200 });
  });

  it("is none once a later read has none to say", () => {
    const last = pushed(37, 1_000);
    const heard = hearLine(
      null,
      { ...read(undefined, 500), pushed: last },
      1_000,
    );
    const held = { ...read(null, 80_000), pushed: last };
    expect(hearLine(heard, held, 80_000).ahead).toBeNull();
    // It moves again: said again.
    expect(
      hearLine(heard, { ...held, pushed: pushed(20, 90_000) }, 90_000).ahead,
    ).toBe(20);
  });

  it("said again is no news: the time it stood still goes on", () => {
    let heard = hearLine(
      null,
      { ...read(undefined, 0), pushed: pushed(5, 1_000) },
      1_000,
    );
    heard = hearLine(
      heard,
      { ...read(undefined, 0), pushed: pushed(5, 20_000) },
      20_000,
    );
    expect(heard).toMatchObject({ ahead: 5, since: 1_000 });
    // The read made after a minute says why, or only that it stands still.
    const still = read({ ahead: 5, stalled: true }, 70_000);
    heard = hearLine(heard, { ...still, pushed: heard.pushed }, 70_000);
    expect(heard).toMatchObject({ ahead: 5, since: 1_000, stalled: true });
    // It moves again.
    heard = hearLine(heard, { ...still, pushed: pushed(4, 90_000) }, 90_000);
    expect(heard).toMatchObject({ ahead: 4, since: 90_000, stalled: false });
    // A push says it of a line that stopped, as well.
    heard = hearLine(
      heard,
      { ...still, pushed: { ahead: 6, stalled: true, at: 95_000 } },
      95_000,
    );
    expect(heard).toMatchObject({ ahead: 6, stalled: true });
  });
});
