import { useMutationState } from "@tanstack/react-query";
import { useAtomValue } from "jotai";
import { useEffect, useMemo, useRef, useState } from "react";
import { claimMutationKey } from "../../lib/claims";
import { heldAtom, useAttachedPageOpener } from "../shell/attached-page-state";
import type { HongbaoData } from "./use-hongbao";

// 到点执行 with the 附带网页 open (docs/judge-wake-design.md §3): the page
// plays out what came of it (a vote counted, a life lost), a few seconds
// long, and the 红包 page right beside it had said the end at once.

/** How long the page has it alone, from when the 红包 page knew. */
const TELLS_MS = 7_000;
/** Nothing came of the time: the 红包 page goes on as it is. */
const WAITS_MS = 60_000;
/** A clock a little slow: held a moment early, which nobody sees. */
const EARLY_MS = 1_500;
/** The longest setTimeout waits; a longer one it would run at once. */
const LONGEST_WAIT = 2 ** 31 - 1;

type Hold = {
  wakeAt: string;
  data: HongbaoData;
  /** Their own submissions answered by then. */
  answered: number[];
  /** One more was answered since: their own part is not held any more. */
  own?: true;
};

/**
 * The 红包's data as the 红包 page shows it: as it was at a time its code
 * set, until the open page has told what came of it.
 */
export function usePageTellsFirst(live: HongbaoData) {
  const { isOpen } = useAttachedPageOpener();
  const { loaded } = useAtomValue(heldAtom);
  const page = isOpen && loaded;
  const { judge, fundsPaused } = live.activity;
  // Paused or stopped, no time runs: nothing for the page to tell.
  const wakeAt =
    judge?.paused || judge?.stopped || fundsPaused ? undefined : judge?.wakeAt;
  const halted = judge?.wakeAt !== wakeAt;
  const latest = useRef(live);
  latest.current = live;
  const answered = useMutationState({
    filters: {
      mutationKey: claimMutationKey,
      status: "success",
      predicate: ({ state }) =>
        (state.variables as { id?: unknown } | undefined)?.id ===
        live.activity.id,
    },
    select: ({ mutationId }) => mutationId,
  });
  const latestAnswered = useRef(answered);
  latestAnswered.current = answered;
  const [hold, setHold] = useState<Hold | null>(null);

  // From its own time on, before anything is known: what comes of it
  // arrives in parts (a push, the 红包, their own part), in any order.
  useEffect(() => {
    if (!page || !wakeAt) return;
    const left = Date.parse(wakeAt) - Date.now();
    // Past already: the page opened while it ran, or it runs late. Or
    // weeks away, and no page is open that long.
    if (left <= 0 || left > LONGEST_WAIT) return;
    const timer = setTimeout(
      () =>
        setHold({
          wakeAt,
          data: latest.current,
          answered: latestAnswered.current,
        }),
      Math.max(0, left - EARLY_MS),
    );
    return () => clearTimeout(timer);
  }, [page, wakeAt]);

  const held =
    page && !halted && hold?.data.activity.id === live.activity.id
      ? hold
      : null;
  const ran = held !== null && held.wakeAt !== wakeAt;
  useEffect(() => {
    if (!hold) return;
    if (!held) {
      setHold(null);
      return;
    }
    const timer = setTimeout(() => setHold(null), ran ? TELLS_MS : WAITS_MS);
    return () => clearTimeout(timer);
  }, [hold, held, ran]);

  // What they sent themselves meanwhile was answered: their own part shows
  // that, as 我的记录 does. Kept with the hold: the next one they send
  // takes this answer's place in the cache.
  const own =
    held !== null &&
    (held.own === true || answered.some((id) => !held.answered.includes(id)));
  useEffect(() => {
    if (own) setHold((hold) => hold && (hold.own ? hold : { ...hold, own }));
  }, [own]);
  // 已判定 N 次 goes on: it tells nothing of what came of the time. Once the
  // 红包 is over the count pushed is gone (lib/live.ts), and the read held
  // here, older than that, would take it back.
  const before = held?.data;
  const judged = judge?.judged;
  const data = useMemo(() => {
    if (!before?.activity.judge || judged === undefined) return before;
    const { activity } = before;
    return {
      ...before,
      activity: { ...activity, judge: { ...activity.judge, judged } },
    } as HongbaoData;
  }, [before, judged]);
  return {
    data: !data
      ? live
      : own
        ? { ...data, mine: live.mine, standing: live.standing }
        : data,
    held: held !== null,
    /** The time held for: what came of it is not told beside the page. */
    since: held ? Date.parse(held.wakeAt) : null,
  };
}
