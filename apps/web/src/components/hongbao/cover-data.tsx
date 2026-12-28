import { formatCount } from "@hb/contracts";
import { useAtomValue } from "jotai";
import { ChevronRight } from "lucide-react";
import { AnimatePresence, motion } from "motion/react";
import type { ReactNode } from "react";
import { cn } from "../../lib/cn";
import type { HongbaoActivity, PublicView, Roster } from "../../lib/hongbao";
import { liveJudgedAtom } from "../../lib/live-state";
import { useReducedMotionPref } from "../../lib/motion";
import { RollingNumber, RollingText } from "../ui/morph-label";
import { Squircle } from "../ui/squircle";
import { countdown, useNow } from "./clock";
import { type CoverCell, coverCells } from "./cover-cells";
import type { CoverMotion } from "./cover-motion";
import { Faces } from "./faces";

/** Ticks on its own, so the page around it does not re-render every second. */
export function Countdown({ to }: { to: number }) {
  const now = useNow(1000);
  return <span className="font-mono tabular-nums">{countdown(to - now)}</span>;
}

/** The bar the owner likes: cream track, gold fill, on the red. */
function Meter({ share, label }: { share: number; label: string }) {
  return (
    <Squircle radius={3}>
      <span
        role="progressbar"
        aria-label={label}
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={Math.round(share * 100)}
        className="hb-data-meter block h-1.5 w-full overflow-hidden"
      >
        <span
          className="hb-data-fill block h-full"
          style={{ width: `${Math.min(1, share) * 100}%` }}
        />
      </span>
    </Squircle>
  );
}

/** Four steps for a fuzzy level; no numbers. */
function Steps({ filled }: { filled: number }) {
  return (
    <span aria-hidden="true" className="flex w-full gap-1">
      {[0, 1, 2, 3].map((step) => (
        <Squircle key={step} radius={2}>
          <span
            className={`hb-data-step h-1.5 flex-1 ${step < filled ? "hb-data-step-on" : ""}`}
          />
        </Squircle>
      ))}
    </span>
  );
}

/** “920 / 1,200 份”: beside a pool of five figures it would be cut. */
function longCount(value: string) {
  return value.includes(" / ") && value.length >= 12;
}

/**
 * A value, its unit (LDC, or a 三方积分's) set smaller after the figure so
 * a big pool fits its cell; a figure of five characters or more before the
 * point a step smaller still, from 100,000 up another. A shortened one
 * (1.2亿) says itself in full in its hint and to screen readers.
 */
function Amount({
  value,
  unit,
  full,
}: {
  value: string;
  unit?: string;
  full?: string;
}) {
  if (!unit)
    return (
      <span className={cn(longCount(value) && "hb-data-value-longer")}>
        <RollingText text={value} />
      </span>
    );
  const digits = value.split(".")[0]?.length ?? 0;
  return (
    <span
      className={cn(
        digits >= 5 && "hb-data-value-long",
        digits >= 7 && "hb-data-value-longer",
      )}
      {...(full ? { title: full, "aria-label": full } : {})}
    >
      <RollingText text={value} />
      {/* The space inside: read and found as “1000.00 LDC”. */}
      <span className="hb-data-unit"> {unit}</span>
    </span>
  );
}

/**
 * A cell from coverCells(). Big: label, value, and a third row (a note, the
 * bar or the four steps). Small: label and value on one line, the third row
 * shrunk away. Label and value are the same elements in both, so they move
 * and scale instead of swapping.
 */
function DataCell({
  cell,
  motions,
}: {
  cell: CoverCell;
  motions: CoverMotion;
}) {
  const small = motions.state === "small";
  return (
    <div
      data-morph="move"
      className={cn(
        "relative min-w-0",
        small
          ? "flex items-baseline gap-1.5"
          : "grid content-start justify-items-start gap-1",
      )}
    >
      <motion.dt
        {...motions.leaf}
        className="hb-data-label w-fit max-w-full truncate"
      >
        {cell.label}
      </motion.dt>
      <motion.dd
        {...motions.leaf}
        className="hb-data-value w-fit max-w-full truncate"
        data-morph="scale"
      >
        {/* A pushed figure (已领 2 / 3 份) rolls to its new value. */}
        {cell.until !== undefined ? (
          <Countdown to={cell.until} />
        ) : (
          <Amount value={cell.value} unit={cell.unit} full={cell.full} />
        )}
      </motion.dd>
      <AnimatePresence mode="popLayout" initial={false}>
        {!small && (
          <motion.dd
            key="third"
            className="hb-data-note flex w-full items-center truncate"
            data-morph="scale"
            style={{ transformOrigin: "left center" }}
            {...motions.shrink}
          >
            {cell.judged !== undefined ? (
              <span>
                已判定 <RollingNumber value={formatCount(cell.judged)} /> 次
              </span>
            ) : cell.bar ? (
              <Meter share={cell.bar.share} label={cell.bar.label} />
            ) : cell.steps !== undefined ? (
              <Steps filled={cell.steps} />
            ) : (
              <>
                <span className={cn(cell.noteWide && "@wide/window:hidden")}>
                  {cell.note}
                </span>
                {cell.noteWide && (
                  <span className="hidden @wide/window:inline">
                    {cell.noteWide}
                  </span>
                )}
              </>
            )}
          </motion.dd>
        )}
      </AnimatePresence>
    </div>
  );
}

/**
 * Who took part lately (the biggest prizes, once drawn), and the way into
 * the 名单弹窗. The faces come with the numbers above them, in one read.
 */
function RosterEntry({
  roster,
  code,
  people,
  onOpen,
  motions,
}: {
  roster: Roster;
  people: PublicView["rosterPreview"];
  onOpen: () => void;
  motions: CoverMotion;
  /** 代码判定: 参与名单, those who took a share and those who tried (05 §7). */
  code?: boolean;
}) {
  const label = code
    ? "参与名单"
    : roster.kind === "claims"
      ? "领取名单"
      : roster.kind === "draw"
        ? "中奖名单"
        : "报名名单";
  return (
    // A squircle like every other control: the hover tint and the focus
    // ring follow it.
    <Squircle radius={11}>
      <motion.button
        id="roster-entry"
        type="button"
        aria-haspopup="dialog"
        onClick={onOpen}
        layout="position"
        layoutDependency={motions.state}
        transition={motions.leaf.transition}
        className="hb-roster-entry flex h-8 shrink-0 items-center gap-2 px-1.5"
        data-morph="move"
      >
        <Faces people={people} />
        <span className="hb-roster-label text-[15px] font-medium">{label}</span>
        <ChevronRight className="size-4 opacity-70" aria-hidden="true" />
      </motion.button>
    </Squircle>
  );
}

/** 加注 on the cover: 加注名单's entry, and what was just added. */
export type CoverRaise = {
  /** Beside the 名单入口; null while there is nothing to show or do. */
  entry: ((motions: CoverMotion) => ReactNode) | null;
  /** Said over the entries for four seconds. */
  news: { key: string; text: string } | null;
};

/**
 * The 名单入口 and 加注名单's beside it. A 加注 just made is said over them
 * for four seconds: they keep their place meanwhile, so nothing around
 * them moves, and a longer line overflows them both ways.
 */
function Entries({
  news,
  children,
}: {
  news: CoverRaise["news"];
  children: ReactNode;
}) {
  const reduced = useReducedMotionPref();
  const fade = { duration: reduced ? 0 : 0.2, ease: "easeOut" } as const;
  return (
    <div className="relative flex justify-center">
      <p role="status" className="sr-only">
        {news?.text ?? ""}
      </p>
      <motion.div
        className="flex items-center justify-center gap-x-4"
        animate={{ opacity: news ? 0 : 1 }}
        transition={fade}
        inert={news !== null}
      >
        {children}
      </motion.div>
      <AnimatePresence initial={false}>
        {news && (
          <motion.p
            key={news.key}
            aria-hidden="true"
            className="pointer-events-none absolute inset-y-0 left-1/2 flex w-max max-w-[min(34rem,90vw)] -translate-x-1/2 items-center text-sm text-cream"
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            transition={fade}
          >
            <span className="truncate">{news.text}</span>
          </motion.p>
        )}
      </AnimatePresence>
    </div>
  );
}

/**
 * 公开数据 on the red cover (no card): amount, quantity and time, then the
 * roster entry. Fuzzy quantity hides counts the way production does. On the
 * small cover the three cells share one line, and on a wide window the
 * roster entry joins them, and 加注名单's beside it.
 */
export function CoverData({
  activity,
  view,
  roster,
  onOpenRoster,
  motions,
  raise,
  aside,
}: {
  activity: HongbaoActivity;
  view: PublicView;
  roster: Roster;
  onOpenRoster: () => void;
  motions: CoverMotion;
  /** Two 页面操作 hang down beside the small cover's line: it wraps clear of them. */
  aside?: boolean;
  /** 加注 (docs/raise-design.md §3.1): the 红包 page's alone. */
  raise?: CoverRaise;
}) {
  const small = motions.state === "small";
  // 已判定 N 次: the read and the push each know a count; the later one is
  // the larger (05 §4).
  const pushed = useAtomValue(liveJudgedAtom);
  const judged = activity.judge
    ? Math.max(
        activity.judge.judged,
        pushed?.id === activity.id ? pushed.count : 0,
      )
    : undefined;
  return (
    <div
      className={cn(
        "relative flex w-full",
        small
          ? cn(
              "flex-wrap items-center justify-center gap-x-6 gap-y-1",
              aside ? "px-13" : "px-4",
            )
          : "flex-col items-center gap-3 @wide/window:gap-4",
      )}
      data-hb-part="stats"
      data-morph="move"
    >
      <dl
        className={cn(
          small
            ? "flex w-full flex-wrap items-baseline justify-center gap-x-5 gap-y-0.5 @wide/window:w-auto"
            : "grid w-full max-w-[34rem] grid-cols-[repeat(3,minmax(0,auto))] justify-between gap-x-3 px-4 @wide/window:gap-x-8 @wide/window:px-0",
        )}
      >
        {coverCells(activity, view, judged).map((cell) => (
          <DataCell key={cell.label} cell={cell} motions={motions} />
        ))}
      </dl>
      {raise ? (
        <Entries news={raise.news}>
          <RosterEntry
            roster={roster}
            code={Boolean(activity.judge)}
            // Two entries in a line: fewer faces each, so both fit a phone.
            people={
              raise.entry ? view.rosterPreview.slice(0, 3) : view.rosterPreview
            }
            onOpen={onOpenRoster}
            motions={motions}
          />
          {raise.entry?.(motions)}
        </Entries>
      ) : (
        <RosterEntry
          roster={roster}
          code={Boolean(activity.judge)}
          people={view.rosterPreview}
          onOpen={onOpenRoster}
          motions={motions}
        />
      )}
    </div>
  );
}
