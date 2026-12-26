import type { PaymentView } from "@hb/contracts";
import { useAtomValue } from "jotai";
import { useCachedQueryData } from "./cached-query";
import { useReadClaimAgain } from "./claims";
import { livePlaceAtom } from "./live-state";
import {
  type ParticipationCache,
  participationKey,
} from "./participation-cache";
import { useIdentity } from "./session";
import { type LineSource, useResumedLine, useWordsOfLine } from "./use-line";

/**
 * What the page was told of the viewer's place there. The read's, and when
 * it came, are taken from the cache together: never one of them newer.
 */
function useLineNews(activityId: string): LineSource {
  const userId = useIdentity().user?.id ?? "";
  const live = useAtomValue(livePlaceAtom);
  const own = useCachedQueryData<ParticipationCache>(
    userId ? participationKey(userId, activityId) : null,
  );
  return {
    news: {
      line: (own?.claim ?? own?.registration?.claim)?.payment?.line,
      readAt: own?.readAt ?? 0,
      pushed: live?.id === activityId ? live : null,
    },
    readAgain: useReadClaimAgain(userId, activityId),
  };
}

/** A pending payment's place in words (use-line.ts). */
export const useLineWords = (activityId: string) =>
  useWordsOfLine(useLineNews(activityId));

/** 发放暂停 on the page, and it is over: read again (use-line.ts). */
export const useLineResumed = (
  payment: PaymentView | null,
  activityId: string,
) => useResumedLine(payment, useLineNews(activityId));
