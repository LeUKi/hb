import {
  type AmountUnit,
  formatCount,
  JUDGE_NOTICES_MAX,
  type MyStanding,
  pointsPrivacyLine,
} from "@hb/contracts";
import { Bell, BellRing } from "lucide-react";
import { AnimatePresence, motion, type Transition } from "motion/react";
import {
  type CSSProperties,
  type ReactNode,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { cn } from "../../lib/cn";
import { useEmbedded } from "../../lib/embedded";
import { haptic } from "../../lib/haptics";
import type { HongbaoActivity } from "../../lib/hongbao";
import { ease, useReducedMotionPref } from "../../lib/motion";
import {
  useJudgeNotices,
  useOpeningWatch,
  useSetJudgeNotice,
  useSetOpeningWatch,
  watchWords,
} from "../../lib/notices";
import { isApple } from "../../lib/platform";
import { openingLabel } from "../../lib/roster-time";
import { amountText, minorOf } from "../../lib/units";
import { useCooldownSeconds } from "../omnibox/cooldown";
import { omniboxElements } from "../omnibox/elements";
import { useAttachedPageOpener } from "../shell/attached-page-state";
import { MORPH_MS } from "../shell/layout-morph";
import { useWindowInfo } from "../shell/window-info";
import { Button } from "../ui/button";
import { ShortcutKbd } from "../ui/kbd";
import { MorphLabel, RollingNumber, RollingText } from "../ui/morph-label";
import { Reveal, RevealInline, Swap } from "../ui/reveal";
import { countdown, useNow } from "./clock";
import { CoverData, type CoverRaise } from "./cover-data";
import { CoverHead } from "./cover-head";
import { coverMotion } from "./cover-motion";
import { MyResult } from "./my-result";
import { Opening } from "./opening";
import { openingTimes } from "./opening-fx";
import { Seal } from "./parts";
import { useCoverHeight } from "./use-cover-height";
import { COVER_RESERVE, scrollerOf, useCoverState } from "./use-cover-state";
import type { Hongbao } from "./use-hongbao";
import { WatchResult } from "./watch-result";

/** “还有 02:13:05”, by the second, to a timed draft's opening. */
function OpensIn({ at }: { at: number }) {
  const now = useNow(1000);
  return (
    <p className="text-sm text-ink-2 tabular-nums">
      还有 {countdown(Math.max(1000, at - now))}
    </p>
  );
}

/**
 * The page's geometry, from the window (not the viewport) in its container's
 * units: the browser follows a window being resized by itself, the page need
 * not render again in each of its frames.
 */
export const sizeVars = {
  // A tall window gets a tall big cover (68% of it); a phone a little less
  // (60%), or the head floats in empty red. From one to the other as the
  // window widens, never at once: beside the 附带网页 the line between the two
  // is dragged by hand, and the red goes with it. Content can make it
  // taller, up to the window.
  "--hb-cover":
    "clamp(432px, clamp(60cqh, 60cqh + (100cqw - 32rem) * 0.25, 68cqh), 736px)",
  "--hb-curve": "clamp(36px, 6cqh, 64px)",
  "--seal": "clamp(76px, 20cqw, 112px)",
  "--hb-reserve": `${COVER_RESERVE}px`,
} as CSSProperties;

function CooldownText() {
  const seconds = useCooldownSeconds();
  return (
    <>
      还需等待 <RollingNumber value={seconds} /> 秒
    </>
  );
}

/** 开放时通知我: a 微通知 set aside to tell when this timed 红包 opens. */
function OpeningWatch({ activityId }: { activityId: string }) {
  // Read again on coming back: set or added in the 小程序 meanwhile.
  const watch = useOpeningWatch(activityId, true, "back");
  const save = useSetOpeningWatch(activityId);
  const mine = watch.data?.openingWatch ?? null;
  return (
    <Reveal show={mine !== null}>
      {/* A column, as the error's Reveal needs. */}
      <div
        className="flex flex-col items-center gap-1"
        data-hb-part="opening-watch"
      >
        {/* The tap answers in place: the same button takes the other
            words, and the sentence opens or closes beside it. */}
        <span className="flex items-center justify-center gap-2">
          <RevealInline show={Boolean(mine?.watching)}>
            <span className="inline-flex items-center gap-1.5 text-sm whitespace-nowrap text-ink-2">
              <BellRing aria-hidden="true" className="size-4 text-gold-ink" />
              {mine?.watching && !mine.reserved
                ? watchWords.openingOnce
                : watchWords.openingOn}
            </span>
          </RevealInline>
          <Button
            size="sm"
            variant="quiet"
            aria-disabled={save.isPending || undefined}
            onClick={() => !save.isPending && save.mutate(!mine?.watching)}
          >
            {!mine?.watching && <Bell aria-hidden="true" />}
            {mine?.watching
              ? save.isPending
                ? watchWords.releasing
                : mine.reserved
                  ? watchWords.release
                  : watchWords.cancel
              : save.isPending
                ? watchWords.saving
                : watchWords.opening}
          </Button>
        </span>
        <WatchResult
          save={save}
          off={save.variables === false}
          on={mine?.watching}
          now={mine?.watching}
        />
      </div>
    </Reveal>
  );
}

/** How many will be told as it opens: for guests and its sender too. */
function OpeningWaiting({ activityId }: { activityId: string }) {
  const waiting = useOpeningWatch(activityId, true, "back").data?.waiting ?? 0;
  return (
    <Reveal show={waiting > 0}>
      <p
        className="text-sm text-ink-3 tabular-nums"
        data-hb-part="opening-waiting"
      >
        <RollingNumber value={formatCount(waiting)} />{" "}
        {watchWords.openingWaiting}
      </p>
    </Reveal>
  );
}

/**
 * Their 待结算, its figure rolling as each judgment moves it. Not at 0 from
 * the start (one who only joined, or helped); one that came down to 0 while
 * they watch says so.
 */
function Pending({ pending, unit }: { pending: string; unit: AmountUnit }) {
  const some = minorOf(pending) !== 0;
  const had = useRef(some);
  if (some) had.current = true;
  return (
    <Reveal show={had.current}>
      <p className="text-sm text-ink-2">
        <RollingText text={`待结算 ${amountText(pending, unit)}`} />
        {some && "，判定器结算或红包结束时发给你"}
      </p>
    </Reveal>
  );
}

/** Past its time by this, a run that said nothing of them took it. */
const OWN_NEXT_LATE_MS = 60_000;

/**
 * When the 判定器 next runs for them alone (onUserTimer, docs/judge-hooks-
 * design.md §5): theirs to see, not to change.
 */
function OwnNext({ at }: { at: number }) {
  const now = useNow(1000);
  return at + OWN_NEXT_LATE_MS > now ? (
    <p className="text-sm text-ink-2 tabular-nums" data-hb-part="own-next">
      {at > now
        ? `你的记录下次更新 ${openingLabel(at, now)} · 还有 ${countdown(Math.max(1000, at - now))}`
        : "时间到了，正在更新…"}
    </p>
  ) : null;
}

/**
 * How long after a time has come what is set aside is counted again: the
 * private messages go out in the seconds after it, and take theirs.
 */
const SPENT_READS_MS = [2_000, 10_000, 30_000, 90_000];

/**
 * 判定器微通知 (docs/judge-wake-design.md §4): how many someone judged here
 * has set aside for its times to come, and one more; with none left they are
 * not told of the next.
 */
function JudgeWatch({
  activityId,
  wakeAt,
  standing,
}: {
  activityId: string;
  /** With hooks, none is to come yet, or it is nobody else's to see. */
  wakeAt: string | undefined;
  /** With hooks: their own, as it was last read. */
  standing: MyStanding | undefined;
}) {
  // Read again on coming back: its last one may have called them here.
  const { data, refetch } = useJudgeNotices(activityId, true, "back");
  const save = useSetJudgeNotice(activityId);
  const next = data?.next;
  const kept = next?.reserved ?? 0;
  const still = save.isPending || kept >= JUDGE_NOTICES_MAX;
  const read = useRef(refetch);
  read.current = refetch;
  // Told of nothing (its 判定器 sends none): none of theirs is ever taken.
  // It may begin to at any of its times, so each is looked at once.
  const told = useRef(false);
  told.current = next !== undefined;
  // Each time that comes takes one, a while after: whoever stays on the page
  // is told once theirs is gone. Every open page learns of the time at once,
  // so each reads at its own moment.
  const counted = useRef(wakeAt);
  useEffect(() => {
    if (counted.current === wakeAt) return;
    counted.current = wakeAt;
    const timers = SPENT_READS_MS.map((ms, index) =>
      window.setTimeout(
        () => {
          if (
            (told.current || index === 0) &&
            document.visibilityState === "visible"
          )
            void read.current();
        },
        ms * (1 + Math.random() / 2),
      ),
    );
    return () => {
      for (const timer of timers) window.clearTimeout(timer);
    };
  }, [wakeAt]);
  // With hooks, what only concerns them may take one too, or offer them a
  // reminder: read once more after each.
  const heard = useRef(standing);
  useEffect(() => {
    if (heard.current === standing) return;
    heard.current = standing;
    const timer = window.setTimeout(
      () => void read.current(),
      SPENT_READS_MS[0],
    );
    return () => window.clearTimeout(timer);
  }, [standing]);
  return (
    <Reveal show={next !== undefined}>
      <div
        className="flex flex-col items-center gap-1"
        data-hb-part="judge-watch"
      >
        {/* There before the press, so what it turns into is read out. */}
        <p
          role="status"
          className="flex items-center gap-1.5 text-sm text-ink-2"
        >
          {kept > 0 && (
            <BellRing
              aria-hidden="true"
              className="size-4 shrink-0 text-gold-ink"
            />
          )}
          {kept > 0 ? watchWords.judgeOn(kept) : watchWords.judgeNone}
        </p>
        <Button
          size="sm"
          variant="quiet"
          aria-disabled={still || undefined}
          onClick={() => !still && save.mutate("more")}
        >
          {kept === 0 && <Bell aria-hidden="true" />}
          {save.isPending
            ? watchWords.saving
            : kept > 0
              ? watchWords.judgeMore
              : watchWords.judgeOne}
        </Button>
        <WatchResult save={save} off={false} now={kept} />
      </div>
    </Reveal>
  );
}

/** Under the closed 红包: what the seal will do, and any result message. */
function ActionHint({
  activity,
  hongbao,
  hintId,
  action,
}: {
  activity: HongbaoActivity;
  hongbao: Hongbao;
  hintId: string;
  action?: ReactNode;
}) {
  const { compact } = useWindowInfo();
  const embedded = useEmbedded();
  const reduced = useReducedMotionPref();
  const { phase, message, standing } = hongbao;
  // Paused by its own errors or stopped, no time of its comes any more.
  const { judge } = activity;
  const runs = Boolean(judge && !judge.paused && !judge.stopped);
  // What only they see: what the last 到点执行 told them, until they submit
  // again (docs/judge-wake-design.md §3); the code's own line for them is
  // from their last submission, a round behind by then.
  const own = standing?.said ?? standing?.view?.summary;
  return (
    <div
      className="flex flex-col items-center gap-1.5 px-6 text-center"
      style={{ paddingTop: "calc(var(--seal) / 2 + 0.875rem)" }}
      data-hb-part="hint"
    >
      <p id={hintId} className="text-lg text-ink">
        <MorphLabel fit={false}>
          {/* 冷却 begins with the claim: its seconds wait for the answer. */}
          {hongbao.cooldown &&
          phase === "closed" &&
          hongbao.sealState !== "pending" ? (
            <CooldownText />
          ) : (
            hongbao.hint
          )}
        </MorphLabel>
      </p>
      {/* 三方积分 (docs/third-party-points-design.md §9): who learns their
          name when they take part, said before they do. */}
      {activity.points && !activity.draft && phase === "closed" && (
        <p className="text-xs text-ink-3">
          {pointsPrivacyLine(activity.points.host)}
        </p>
      )}
      {/* 判定器微通知 (docs/judge-wake-design.md §4): what their first
          submission sets aside, a condition of taking part, said before
          it; not once judged, nor while nobody can, nor in the mini app,
          where they cannot. */}
      {judge?.notices &&
      runs &&
      !embedded &&
      !activity.draft &&
      !standing &&
      phase === "closed" ? (
        <p
          className="text-sm text-balance text-ink-2"
          data-hb-part="judge-notices"
        >
          {watchWords.judge(judge.notices)}
        </p>
      ) : null}
      {/* 排队 (docs/claim-capacity-design.md §3 第 1 期): their claim waits
          for its share. They may close the page; they may leave the line. */}
      <Reveal show={Boolean(hongbao.leaveQueue)}>
        <div className="grid justify-items-center gap-1.5" data-hb-part="queue">
          <p className="text-sm text-ink-2">
            可以关掉页面，领到后在红包记录里看得到。
          </p>
          <Button
            size="sm"
            variant="quiet"
            aria-disabled={hongbao.leaving || undefined}
            onClick={() => void hongbao.leaveQueue?.()}
          >
            {hongbao.leaving ? "正在取消…" : "取消排队"}
          </Button>
          <Reveal show={Boolean(hongbao.leaveError)}>
            <p role="alert" className="text-sm text-danger">
              {hongbao.leaveError}
            </p>
          </Reveal>
        </div>
      </Reveal>
      {/* 代码判定, protocol 5 (docs/multi-prize-design.md §4.1): what only
          they see, and their 待结算 until it is settled. */}
      <Reveal show={Boolean(standing && !standing.settled)}>
        {standing && (
          <div
            className="flex flex-col items-center gap-1"
            data-hb-part="standing"
          >
            {/* Read out as a time changes it while they watch. */}
            <div aria-live="polite">
              <Reveal show={Boolean(own)}>
                <Swap id={own ?? ""}>
                  <p className="text-base break-words text-pretty text-ink">
                    {own}
                  </p>
                </Swap>
              </Reveal>
            </div>
            <Pending pending={standing.pending} unit={activity.unit} />
            {runs && standing.timers?.[0] && (
              <OwnNext at={standing.timers[0].at} />
            )}
          </div>
        )}
      </Reveal>
      {standing &&
        !standing.settled &&
        runs &&
        (judge?.wakeAt !== undefined || judge?.hooks) &&
        !embedded &&
        phase === "closed" && (
          <JudgeWatch
            activityId={activity.id}
            wakeAt={judge.wakeAt}
            standing={judge.hooks && standing}
          />
        )}
      {/* 定时开放 (scheduled-opening §6): how long until it opens. */}
      {hongbao.draft &&
        !hongbao.author &&
        activity.scheduledOpenAt !== undefined && (
          <OpensIn at={activity.scheduledOpenAt} />
        )}
      {/* 开放时通知我 (docs/notification-design.md §3.1): under the time,
          for anyone signed in but its sender. */}
      {hongbao.draft &&
        !hongbao.author &&
        activity.scheduledOpenAt !== undefined &&
        !embedded &&
        phase === "closed" && <OpeningWatch activityId={activity.id} />}
      {hongbao.draft &&
        activity.scheduledOpenAt !== undefined &&
        !embedded &&
        phase === "closed" && <OpeningWaiting activityId={activity.id} />}
      {/* Said by the command box's own announcer (one for every result). */}
      {message && phase === "closed" && (
        <p
          className={
            message.tone === "danger"
              ? "text-sm text-danger"
              : "text-sm text-ink-2"
          }
        >
          {message.text}
        </p>
      )}
      {/* The forum's mini app's own way to take part (its 口令 field, a
          link to 红包站), where the command box is on 红包站. */}
      {action}
      {/* Only beside a keyboard's room: the window turning narrow or wide
          folds it away or opens it (布局补间), the page below following. */}
      <AnimatePresence initial={false}>
        {!compact &&
          !embedded &&
          phase === "closed" &&
          activity.participation !== "direct" &&
          (hongbao.entry === null || hongbao.entry === "type") &&
          hongbao.sealState === "idle" &&
          !hongbao.gate &&
          !hongbao.author &&
          !hongbao.draft && (
            <motion.p
              key="shortcut"
              className="flex items-center gap-1.5 overflow-hidden text-sm text-ink-3"
              initial={{ opacity: 0, height: 0 }}
              animate={{ opacity: 1, height: "auto" }}
              exit={{ opacity: 0, height: 0 }}
              transition={{ duration: reduced ? 0 : MORPH_MS / 1000, ease }}
            >
              或按 <ShortcutKbd />
            </motion.p>
          )}
      </AnimatePresence>
    </div>
  );
}

/**
 * 红包皮 with its head, 说明 and 公开数据, then the hint (closed) or 我的结果
 * (taken part). Two covers (docs/redesign/05 §大小红包皮):
 *
 * - big: the whole cover, with the seal on its curved edge while it can
 *   still be opened;
 * - small: once taken part, pinned under the bar whenever the page is not
 *   at the very top; smaller type, one line of data, the 说明 folded.
 *
 * Three layers: the frame (sticky; holds the seal so it is not clipped), the
 * red face (its height animated in px, clipping the content), the content
 * (natural height, laid out on its own so the animation never moves it).
 * Flat only: on opening the seal pops away, a light crosses the cover, and
 * it collapses into the small cover while the result fades in below.
 */
export function HongbaoHero({
  activity,
  hongbao,
  arriveFrom = null,
  fromRed = false,
  action,
  raise,
}: {
  activity: HongbaoActivity;
  hongbao: Hongbao;
  /** Under the hint: the forum's mini app's own way to take part. */
  action?: ReactNode;
  /** Beside the 名单入口: 加注, the 红包 page's (docs/raise-design.md). */
  raise?: CoverRaise;
  /** The skeleton's cover height, when the page arrived after one. */
  arriveFrom?: number | null;
  /** That skeleton was red: a 代码判定红包's lacquer fades in from it. */
  fromRed?: boolean;
}) {
  const { phase, mine, fresh, reveal, reduced } = hongbao;
  const { compact } = useWindowInfo();
  const { available: paged } = useAttachedPageOpener();
  const opened = phase === "open";
  // What there is to open: their own press, or a draw's result arriving on
  // the open page, the gold without the seal. One who signed up here and
  // stayed for the draw gets both, one after the other.
  const moment = !opened ? null : reveal ? "draw" : fresh ? "claim" : null;
  // Came without the motion: turned on later, it is not played then.
  const [still, setStill] = useState<"claim" | "draw" | null>(null);
  if (moment && reduced && still !== moment) setStill(moment);
  const moves = !reduced && still !== moment;
  const play = moment === "claim" && moves;
  const drawn = moment === "draw" && moves;
  const won = mine?.kind === "claimed" || mine?.outcome === "won";
  const gold = play || (drawn && won);
  // When it began, by this device's clock (claimedAt is the server's).
  // D is kept as it was then: the command box closing turns it back.
  const [began, setBegan] = useState<{
    of: typeof moment;
    at: number;
    delay: number;
  } | null>(null);
  if (gold && began?.of !== moment)
    setBegan({
      of: moment,
      at: performance.now(),
      delay: play ? hongbao.openDelay : 0.1,
    });
  const delay = began?.delay ?? hongbao.openDelay;
  const resultRef = useRef<HTMLDivElement>(null);
  const frameRef = useRef<HTMLDivElement>(null);
  const faceRef = useRef<HTMLDivElement>(null);
  const innerRef = useRef<HTMLDivElement>(null);
  const hintId = useId();
  // Red for a frame, then the registered cover colours fade to lacquer.
  const [red, setRed] = useState(fromRed && activity.mode === "code");
  useEffect(() => {
    if (!red) return;
    let frame = requestAnimationFrame(() => {
      frame = requestAnimationFrame(() => setRed(false));
    });
    return () => cancelAnimationFrame(frame);
  }, [red]);

  // 震动反馈: success as the cover starts to open on a claim or sign-up
  // just made (once; StrictMode's second run must not drop it).
  const felt = useRef<number | null>(null);
  const claimedAt = opened && fresh && mine ? mine.at : null;
  useEffect(() => {
    if (claimedAt === null || felt.current === claimedAt) return;
    const timer = window.setTimeout(
      () => {
        felt.current = claimedAt;
        haptic("success");
      },
      reduced ? 0 : delay * 1000,
    );
    return () => window.clearTimeout(timer);
  }, [claimedAt, delay, reduced]);

  const cover = useCoverState({
    opened,
    claimedAt: opened && fresh && mine ? mine.at : null,
    openDelay: delay,
    reduced,
    anchorRef: frameRef,
  });
  const { state, pinned, opening, comp, unseen } = cover;
  const transition: Transition =
    reduced || unseen
      ? { duration: 0 }
      : opening
        ? { duration: openingTimes.foldFor, ease: [0.6, 0, 0.2, 1] }
        : { duration: 0.42, ease: [0.3, 0, 0.1, 1] };
  const motions = coverMotion(state, transition, opening, reduced);
  const { height, smallHeight } = useCoverHeight({
    state,
    comp,
    innerRef,
    faceRef,
    frameRef,
    transition,
    onSettled: cover.settle,
    from: arriveFrom,
  });

  // Focus and find-in-page stop below the pinned cover, not under it.
  useLayoutEffect(() => {
    const scroller = scrollerOf(frameRef);
    if (!pinned || !scroller) return;
    const before = scroller.style.scrollPaddingTop;
    scroller.style.scrollPaddingTop = `${(smallHeight.current || 240) + 8}px`;
    return () => {
      scroller.style.scrollPaddingTop = before;
    };
  }, [pinned, smallHeight]);

  /** 展开 on the small cover: back to the top, where the big one is. */
  const expand = () => scrollerOf(frameRef)?.scrollTo({ top: 0 });

  return (
    <>
      <Opening
        // A draw's result after a sign-up here: an opening of its own.
        key={moment === "draw" ? "draw" : "claim"}
        frameRef={frameRef}
        resultRef={resultRef}
        // From the command box the page is behind it: nothing to see yet.
        waiting={
          !opened &&
          !reduced &&
          hongbao.sealState === "pending" &&
          !hongbao.drawing &&
          delay < 0.5
        }
        play={gold}
        won={won}
        king={mine?.titles.includes("highest") ?? false}
        since={began?.at ?? 0}
        delay={delay}
      />
      <motion.div
        ref={frameRef}
        layout
        layoutRoot
        layoutDependency={state}
        className={cn(
          "hb-cover-frame z-10",
          pinned ? "sticky top-0" : "relative",
          phase === "ended" && !hongbao.drawing && "hb-ended",
          // 代码判定红包: 黑漆描金 (05 §14).
          activity.mode === "code" && "hb-code",
          red && "hb-from-red",
        )}
        style={{ marginBottom: comp }}
        data-cover={state}
        data-hb-part="hero"
      >
        <motion.div
          ref={faceRef}
          className="hb-cover relative"
          style={{ height }}
          data-hb-part="cover"
        >
          <div
            ref={innerRef}
            className={cn(
              "relative flex flex-col items-center",
              state === "big"
                ? "max-h-[max(100cqh,var(--hb-cover-least,0px))] min-h-(--hb-cover) gap-6 pt-[calc(var(--bar-h)+1rem)] pb-[calc(var(--seal)/2+1rem)]"
                : "gap-3 pt-[calc(var(--bar-h)+0.875rem)] pb-[calc(var(--hb-curve)*0.55+0.75rem)]",
            )}
          >
            <CoverHead
              activity={activity}
              ended={phase === "ended" && !hongbao.drawing}
              drawing={hongbao.drawing}
              motions={motions}
              onExpand={expand}
              onOpenNote={hongbao.openNote}
            />
            <CoverData
              activity={activity}
              view={hongbao.view}
              roster={hongbao.roster}
              onOpenRoster={hongbao.openRoster}
              motions={motions}
              raise={raise}
              aside={compact && paged}
            />
          </div>
          <span
            aria-hidden="true"
            className="hb-cover-sweep"
            data-play={play || undefined}
            style={{ "--sweep-delay": `${delay + 0.18}s` } as CSSProperties}
          />
        </motion.div>

        <AnimatePresence
          onExitComplete={() => {
            // Focus is wherever the claim left it: <body> (the seal went),
            // the bar (the box closed) or the view (arrived from the start
            // page). Unless the viewer moved on, hand it to the result.
            const active = document.activeElement;
            if (
              active === document.body ||
              // Pressed by key or finger, the seal still has it as it goes.
              active?.closest('[data-hb-part="seal"]') ||
              active === omniboxElements.address ||
              active?.id === "view"
            )
              resultRef.current?.focus({ preventScroll: true });
          }}
        >
          {!opened && (
            <motion.div
              key="seal"
              className="absolute top-full left-1/2 z-10 -translate-x-1/2 -translate-y-1/2"
              exit={{
                // Pressed in, then it bursts (opening-fx.ts).
                scale: [1, 0.88, 1.3],
                opacity: [1, 1, 0],
                transition: {
                  duration: reduced ? 0 : 0.18,
                  delay: reduced ? 0 : delay,
                  times: [0, 0.4, 1],
                },
              }}
              data-hb-part="seal"
            >
              <Seal
                glyph={hongbao.glyph}
                label={hongbao.sealLabel}
                state={hongbao.sealState}
                onPress={hongbao.press}
                describedBy={hintId}
                shortcut={
                  activity.participation !== "direct" &&
                  hongbao.sealState === "idle" &&
                  !hongbao.gate
                    ? isApple
                      ? "Meta+K"
                      : "Control+K"
                    : undefined
                }
              />
            </motion.div>
          )}
        </AnimatePresence>
      </motion.div>

      <AnimatePresence initial={false} mode="popLayout">
        {opened && mine ? (
          <motion.div
            key="result"
            // Clears the content kept under the small cover.
            className="hb-under-cover relative pt-[calc(var(--hb-reserve)-0.5rem)]"
          >
            <MyResult
              ref={resultRef}
              activity={activity}
              mine={mine}
              play={gold}
              arriving={play}
              since={began?.at ?? 0}
              delay={delay}
              deadlineAt={hongbao.view.deadlineAt}
              drawNote={hongbao.drawStep?.note}
            />
          </motion.div>
        ) : (
          <motion.div
            key="hint"
            exit={{ opacity: 0, transition: { duration: reduced ? 0 : 0.15 } }}
          >
            <ActionHint
              activity={activity}
              hongbao={hongbao}
              hintId={hintId}
              action={action}
            />
          </motion.div>
        )}
      </AnimatePresence>
    </>
  );
}
