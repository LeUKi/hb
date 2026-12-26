import type { PaymentLine, PaymentView } from "@hb/contracts";
import { useAtomValue } from "jotai";
import { createContext, useContext } from "react";
import { livePlaceAtom } from "../../../web/src/lib/live-state";
import {
  type LineSource,
  useResumedLine,
  useWordsOfLine,
} from "../../../web/src/lib/use-line";

// Built in place of apps/web/src/lib/use-payment-line.ts (vite.config.ts): a
// pending payment's place in line (docs/payout-line-design.md) as the 红包
// page here hears it — its read, through the forum, and the live channel's
// push (app.tsx) — said by the same words and rules (lib/use-line.ts).

/** The read's place, when it came, and how it is read again. */
export const OwnLineContext = createContext<{
  line: PaymentLine | null | undefined;
  readAt: number;
  readAgain: () => void;
}>({ line: undefined, readAt: 0, readAgain: () => {} });

function useLineNews(activityId: string): LineSource {
  const { line, readAt, readAgain } = useContext(OwnLineContext);
  const live = useAtomValue(livePlaceAtom);
  return {
    news: { line, readAt, pushed: live?.id === activityId ? live : null },
    readAgain,
  };
}

export const useLineWords = (activityId: string) =>
  useWordsOfLine(useLineNews(activityId));
export const useLineResumed = (
  payment: PaymentView | null,
  activityId: string,
) => useResumedLine(payment, useLineNews(activityId));
