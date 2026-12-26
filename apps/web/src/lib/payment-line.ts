import {
  formatCount,
  PAYMENT_LINE_MAX,
  PAYMENT_LINE_SECONDS,
  type PaymentLine,
} from "@hb/contracts";

// 待发放's place in its merchant's line (docs/payout-line-design.md §4). The
// server says the whole number, in the claimant's own read and pushed as
// payments leave the line; the page never counts down by itself, and says
// less once it hears nothing new.

/** Unchanged this long, how long it still takes is not said any more. */
export const LINE_TIMED_MS = 30_000;

/** A place in words. `form` names the sentence: its figures alone may roll. */
export type LineWords = {
  form: "next" | "soon" | "minutes" | "hours" | "plain" | "many";
  text: string;
  /** Long enough to say that the page may be left. */
  leave: boolean;
};

/** `timed`: the line moves, so the place says about how long too. */
export function lineWords(ahead: number, timed: boolean): LineWords | null {
  if (ahead >= PAYMENT_LINE_MAX)
    return {
      form: "many",
      text: `前面还有 ${formatCount(PAYMENT_LINE_MAX)} 笔以上`,
      leave: true,
    };
  if (ahead <= 0)
    return timed ? { form: "next", text: "马上就发", leave: false } : null;
  const place = `前面还有 ${formatCount(ahead)} 笔`;
  if (!timed) return { form: "plain", text: place, leave: true };
  const seconds = ahead * PAYMENT_LINE_SECONDS;
  if (seconds < 60)
    return { form: "soon", text: `${place}，不到 1 分钟`, leave: false };
  // Up to the next whole minute, half hours past one: rather more than less.
  const minutes = Math.ceil(seconds / 60);
  return minutes < 60
    ? { form: "minutes", text: `${place}，大约 ${minutes} 分钟`, leave: true }
    : {
        form: "hours",
        text: `${place}，大约 ${Math.ceil(minutes / 30) / 2} 小时`,
        leave: true,
      };
}

/** What the page has been told, by its own read and by the live channel. */
export type LineNews = {
  /** The read's (PaymentView.line); undefined: it was not asked. */
  line: PaymentLine | null | undefined;
  readAt: number;
  pushed: ({ at: number } & PaymentLine) | null;
};

type Heard = LineNews & {
  /** The number to show, and since when it has been that. */
  ahead: number | null;
  since: number;
  /** The line stands still, as last told of this number. */
  stalled: boolean;
};

/**
 * What is known now, given what the page heard before: the read or the push,
 * whichever came last. The same number said again is no news.
 */
export function hearLine(
  before: Heard | null,
  news: LineNews,
  now: number,
): Heard {
  const { line, readAt, pushed } = news;
  if (
    before &&
    before.line === line &&
    before.readAt === readAt &&
    before.pushed === pushed
  )
    return before;
  const read = line !== undefined && !(pushed && pushed.at > readAt);
  const latest = read ? line : pushed;
  const ahead = latest?.ahead ?? null;
  const stalled = Boolean(latest?.stalled);
  if (before && before.ahead === ahead)
    return { ...before, ...news, stalled: before.stalled || stalled };
  return { ...news, ahead, since: now, stalled };
}
