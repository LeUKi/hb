import type { PaymentView } from "@hb/contracts";
import { useAtomValue } from "jotai";
import { useEffect, useState } from "react";
import { useCachedQueryData } from "./cached-query";
import { useReadClaimAgain } from "./claims";
import { livePlaceAtom } from "./live-state";
import {
  type ParticipationCache,
  participationKey,
} from "./participation-cache";
import {
  hearLine,
  LINE_TIMED_MS,
  type LineNews,
  type LineWords,
  lineWords,
} from "./payment-line";
import { useIdentity } from "./session";
import { useBefore } from "./use-before";

/**
 * What the page was told of the viewer's place there. The read's, and when
 * it came, are taken from the cache together: never one of them newer.
 */
function useLineNews(activityId: string) {
  const userId = useIdentity().user?.id ?? "";
  const live = useAtomValue(livePlaceAtom);
  const own = useCachedQueryData<ParticipationCache>(
    userId ? participationKey(userId, activityId) : null,
  );
  const news: LineNews = {
    line: (own?.claim ?? own?.registration?.claim)?.payment?.line,
    readAt: own?.readAt ?? 0,
    pushed: live?.id === activityId ? live : null,
  };
  return { news, readAgain: useReadClaimAgain(userId, activityId) };
}

/** No news for this long: one's own part is read again. */
const READ_MS = 60_000;
/** Still none: each time after twice as long, up to this. */
const READ_MAX_MS = 300_000;
/** Everyone behind the same payment gets there together: spread over this. */
const READ_SPREAD_MS = 30_000;

/**
 * Reads one's own part while `asking`, `first` ms from now and then ever
 * less often, a read that failed too. `news` starts it over.
 */
function useSlowReads(
  asking: boolean,
  first: number,
  readAgain: () => void,
  news?: unknown,
) {
  // biome-ignore lint/correctness/useExhaustiveDependencies: news, as above
  useEffect(() => {
    if (!asking) return;
    let wait = first;
    let timer = setTimeout(
      function read() {
        readAgain();
        wait = Math.min(Math.max(wait * 2, READ_MS), READ_MAX_MS);
        timer = setTimeout(read, wait);
      },
      first + Math.random() * READ_SPREAD_MS,
    );
    return () => clearTimeout(timer);
  }, [asking, first, readAgain, news]);
}

/**
 * A pending payment's place in words, for its claimant on the 红包's page.
 * Once no place is pushed any more, the slow reads say why, if the server
 * knows (发放暂停), or a new place, where another 红包's payments go first.
 */
export function useLineWords(activityId: string): LineWords | null {
  const { news, readAgain } = useLineNews(activityId);
  const [heard, setHeard] = useState(() => hearLine(null, news, Date.now()));
  const now = hearLine(heard, news, Date.now());
  if (now !== heard) setHeard(now);
  const { ahead, since, stalled } = now;
  const timed = useBefore(since + LINE_TIMED_MS) && !stalled;
  useSlowReads(true, READ_MS, readAgain, news.pushed);
  return ahead === null ? null : lineWords(ahead, timed);
}

/**
 * 发放暂停 on the page, and it is over: a place was pushed since it was read
 * (places go only to payments whose line moves), or the day turned. Read
 * again, spread, as everyone hears that together.
 */
export function useLineResumed(
  payment: PaymentView | null,
  activityId: string,
) {
  const { news, readAgain } = useLineNews(activityId);
  const paused = payment?.status === "waiting";
  const resumeAt =
    paused && payment.quotaResumeAt ? Date.parse(payment.quotaResumeAt) : 0;
  const before = useBefore(resumeAt);
  const resumed =
    paused &&
    ((news.pushed !== null && news.pushed.at > news.readAt) ||
      (!before && news.readAt < resumeAt));
  useSlowReads(resumed, 0, readAgain);
}
