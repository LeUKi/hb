import { useAtom } from "jotai";
import { ChevronRight } from "lucide-react";
import { motion } from "motion/react";
import { type ReactNode, useEffect } from "react";
import type { HongbaoActivity } from "../../lib/hongbao";
import { liveRaisesAtom } from "../../lib/live-state";
import { raisedText, raiseNewsText } from "../../lib/raise";
import { Reveal, Swap } from "../ui/reveal";
import { Squircle } from "../ui/squircle";
import type { CoverMotion } from "./cover-motion";

/** How long a 加注 just made is said in the line's place. */
const NEWS_MS = 4_000;

/**
 * 加注 under the 名单入口 (docs/raise-design.md §3.1): what was added on the
 * left, which opens the 加注名单; on the right, adding. Each keeps its end
 * whether or not the other is there. One just made is said in its place for
 * four seconds. Only the 红包 page passes it to the cover: the 社区 mini app
 * has no 加注.
 */
export function RaiseLine({
  activity,
  mayRaise,
  onList,
  onRaise,
  motions,
}: {
  activity: HongbaoActivity;
  /** This viewer may add now (a guest is asked to sign in). */
  mayRaise: boolean;
  onList: () => void;
  onRaise: () => void;
  motions: CoverMotion;
}) {
  const [news, setNews] = useAtom(liveRaisesAtom);
  const { raise } = activity;
  const added = raise && raise.count > 0 ? raise : null;
  const said = news?.id === activity.id ? news : null;
  useEffect(() => {
    if (!said) return;
    const timer = window.setTimeout(
      () => setNews((current) => (current === said ? null : current)),
      NEWS_MS,
    );
    return () => window.clearTimeout(timer);
  }, [said, setNews]);
  const text = said
    ? raiseNewsText(said.items, activity.mode === "timed_draw")
    : "";
  return (
    <Reveal show={mayRaise || added !== null} className="w-full basis-full">
      <motion.div
        layout="position"
        layoutDependency={motions.state}
        transition={motions.leaf.transition}
        className="mx-auto w-full max-w-[34rem] px-2.5 @wide/window:px-0"
        data-hb-part="raise"
        data-morph="move"
      >
        <p role="status" className="sr-only">
          {text}
        </p>
        <Swap id={said ? `news:${said.items.at(-1)?.id}` : "line"}>
          {said ? (
            <p
              aria-hidden="true"
              className="flex h-8 items-center justify-center text-sm text-cream"
            >
              <span className="truncate">{text}</span>
            </p>
          ) : (
            <div className="flex h-8 items-center justify-between gap-3">
              {added ? (
                <LineButton onClick={onList}>
                  <span className="hb-roster-label truncate tabular-nums">
                    {raisedText(added)}
                  </span>
                  <ChevronRight
                    className="size-4 shrink-0 opacity-70"
                    aria-hidden="true"
                  />
                </LineButton>
              ) : (
                <span />
              )}
              {mayRaise && (
                <LineButton id="raise-entry" onClick={onRaise}>
                  <span className="hb-roster-label">加注</span>
                </LineButton>
              )}
            </div>
          )}
        </Swap>
      </motion.div>
    </Reveal>
  );
}

/** As the 名单入口 beside it is drawn, a size smaller. */
function LineButton({
  id,
  onClick,
  children,
}: {
  id?: string;
  onClick: () => void;
  children: ReactNode;
}) {
  return (
    <Squircle radius={11}>
      <button
        id={id}
        type="button"
        aria-haspopup="dialog"
        onClick={onClick}
        className="hb-roster-entry flex h-8 min-w-0 items-center gap-1 px-1.5 text-sm font-medium"
      >
        {children}
      </button>
    </Squircle>
  );
}
