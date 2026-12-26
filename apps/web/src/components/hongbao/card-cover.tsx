import { type CSSProperties, useLayoutEffect, useRef } from "react";
import { cn } from "../../lib/cn";
import { rosterOf } from "../../lib/hongbao";
import type { SquareRecord } from "../../lib/records";
import { Bone } from "../page/page-state";
import { useWindowInfo } from "../shell/window-info";
import { pageArrived } from "./card-flight";
import { CoverData } from "./cover-data";
import { CoverHead } from "./cover-head";
import { coverMotion } from "./cover-motion";
import { sizeVars } from "./hero";
import { cardSeal } from "./hongbao-card";
import { Seal } from "./parts";

const nothing = () => {};

/**
 * The 红包 page opened from its card, before its own read arrives: the
 * cover as the card already knows it (sender, title, labels, 公开数据),
 * laid out as the page will be, so the card's red grows into it
 * (card-flight.ts) and no skeleton comes between. Only looked at: nothing
 * in it can be pressed or read out until the page is there.
 */
export function CardCover({
  record,
  sizes,
}: {
  record: SquareRecord;
  /** The cover's sizes, unless they are 红包站's own (the 社区小程序's). */
  sizes?: CSSProperties;
}) {
  const { activity, view, joined } = record;
  const { compact } = useWindowInfo();
  const article = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    if (article.current) pageArrived(activity.id, article.current);
  }, [activity.id]);
  const { ended, glyph } = cardSeal(activity, view);
  const motions = coverMotion(
    joined ? "small" : "big",
    { duration: 0 },
    false,
    true,
  );
  return (
    <>
      <p role="status" className="sr-only">
        正在读取…
      </p>
      <div
        ref={article}
        inert
        aria-hidden="true"
        className="relative flex min-h-full flex-col"
        style={sizes ?? sizeVars(compact)}
        data-fly-page={activity.id}
        data-stand-in=""
      >
        <div
          className={cn(
            "hb-cover-frame relative z-10",
            ended && !joined && "hb-ended",
            // 代码判定红包: 黑漆描金 (05 §14).
            activity.mode === "code" && "hb-code",
          )}
          data-cover={joined ? "small" : "big"}
          data-hb-part="hero"
        >
          <div className="hb-cover relative" data-hb-part="cover">
            <div
              className={cn(
                "relative flex flex-col items-center",
                joined
                  ? "gap-3 pt-[calc(var(--bar-h)+0.875rem)] pb-[calc(var(--hb-curve)*0.55+0.75rem)]"
                  : "max-h-[max(100cqh,var(--hb-cover-least,0px))] min-h-(--hb-cover) gap-6 pt-[calc(var(--bar-h)+1rem)] pb-[calc(var(--seal)/2+1rem)]",
              )}
            >
              <CoverHead
                activity={activity}
                ended={ended && !joined}
                drawing={view.endReason === "settling"}
                motions={motions}
                onExpand={nothing}
                onOpenNote={nothing}
              />
              <CoverData
                activity={activity}
                view={view}
                roster={rosterOf(view, [], [])}
                onOpenRoster={nothing}
                motions={motions}
              />
            </div>
          </div>
          {!joined && (
            <div
              className="absolute top-full left-1/2 z-10 -translate-x-1/2 -translate-y-1/2"
              data-hb-part="seal"
            >
              <Seal
                glyph={glyph}
                label=""
                state={ended ? "muted" : activity.draft ? "disabled" : "idle"}
                onPress={nothing}
              />
            </div>
          )}
        </div>
        {/* A slow read only: the hint's bar where the hint will be. */}
        <div
          className="hb-late grid justify-items-center px-6"
          style={{ paddingTop: "calc(var(--seal) / 2 + 0.875rem)" }}
        >
          <Bone className="h-5 w-48" radius={6} />
        </div>
      </div>
    </>
  );
}
