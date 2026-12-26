import type { MiniHome } from "@hb/contracts";
import { ChevronLeft, RotateCcw } from "lucide-react";
import {
  type CSSProperties,
  type ReactNode,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { pageArrived } from "../../web/src/components/hongbao/card-flight";
import { Bone } from "../../web/src/components/page/page-state";
import { useWindowInfo } from "../../web/src/components/shell/window-info";
import {
  Button,
  buttonHeight,
  buttonRadius,
  useButtonShape,
} from "../../web/src/components/ui/button";
import { EmojiText } from "../../web/src/components/ui/emoji-text";
import { SquircleFill } from "../../web/src/components/ui/squircle";
import { cn } from "../../web/src/lib/cn";
import { joinedRecordOf } from "../../web/src/lib/record-shapes";

// What the 红包 page stands in, in the mini app alone (docs/mini-app-design.md
// §4): its sheet, the way back, and the page before its 红包 is read.

/**
 * The 红包 page's sheet: the frame itself in a post and on a phone, a card
 * in a desktop's wide one (.hb-mini-sheet). Opened from another page of the
 * app, the way back is on the strip the cover keeps at its top, before
 * 「N 人在看」 and in one place from the first frame on.
 */
export function Sheet({
  back,
  children,
}: {
  back?: { label: string; onBack: () => void };
  children: ReactNode;
}) {
  const { compact } = useWindowInfo();
  const shape = useButtonShape(buttonRadius.sm, buttonHeight.sm);
  // The room it takes there, a gap after it: icon and label, or on a phone,
  // where the strip is full, the icon alone.
  const room = back && (compact ? 2.625 : 3.125 + back.label.length * 0.875);
  return (
    // Its surface by itself: the red growing into the page goes between
    // the two (stage.tsx).
    <div className="hb-mini-place relative">
      <span aria-hidden="true" className="hb-mini-panel" data-sheet-own="" />
      <div
        className="hb-mini-sheet relative flex flex-col"
        style={{ "--back": room && `${room}rem` } as CSSProperties}
      >
        {back && (
          <div
            className="pointer-events-none sticky top-3 z-20 mt-3 -mb-3 h-0"
            data-hb-part="back"
            data-sheet-own=""
          >
            <button
              type="button"
              className="btn btn-secondary pointer-events-auto absolute top-0 left-3 h-9 gap-1 px-3 text-sm @max-wide/window:w-9 @max-wide/window:px-0 @wide/window:left-5 [&_svg]:size-4"
              style={shape}
              aria-label={`返回${back.label}`}
              title={`返回${back.label}`}
              onClick={back.onBack}
            >
              <SquircleFill radius={buttonRadius.sm} />
              <ChevronLeft aria-hidden="true" className="-ml-0.5" />
              {!compact && back.label}
            </button>
          </div>
        )}
        {children}
      </div>
    </div>
  );
}

/** What is known of a 红包 before it is read: how its cover will look. */
export type CoverGlimpse = { small: boolean; code: boolean; title?: string };

/** From the home's lists, when it was opened there. */
export function glimpseOf(home: MiniHome | undefined, id: string) {
  const joined = home?.joined.items
    .map(joinedRecordOf)
    .find((record) => record.activityId === id);
  const card = home?.square.find((one) => one.id === id);
  return {
    small: joined !== undefined,
    code: joined?.code ?? card?.participationMode === "code",
    title: joined?.title ?? card?.title,
  } satisfies CoverGlimpse;
}

/** On the cover: there once the red is under it (card-flight.ts). */
function CoverBone(bone: { className: string; radius?: number }) {
  return (
    <span className="block" data-fly="bone">
      <Bone red {...bone} />
    </span>
  );
}

/**
 * The page before its 红包 is read: the cover as it will be, cream bars
 * where its words go, grey ones for what is under it (红包站's own,
 * hongbao-skeleton.tsx, is sized for a whole window). The cover that follows
 * goes on from this one's height.
 */
export function CoverSkeleton({
  id,
  glimpse: { small, code, title },
  onMeasure,
}: {
  id: string;
  glimpse: CoverGlimpse;
  onMeasure: (height: number) => void;
}) {
  const page = useRef<HTMLDivElement>(null);
  const cover = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    if (cover.current) onMeasure(cover.current.offsetHeight);
  });
  // Opened from its row on the home: the row's red grows into this one
  // (card-flight.ts), its title to where the page will have it.
  useLayoutEffect(() => {
    if (page.current) pageArrived(id, page.current);
  }, [id]);
  return (
    <>
      <p role="status" className="sr-only">
        正在读取红包…
      </p>
      <div
        ref={page}
        aria-hidden="true"
        className="relative flex flex-col"
        data-fly-page={id}
        data-stand-in=""
      >
        <div
          className={cn("hb-cover-frame relative z-10", code && "hb-code")}
          data-cover={small ? "small" : "big"}
          data-hb-part="hero"
        >
          <div
            ref={cover}
            data-hb-part="cover"
            className={cn(
              "hb-cover relative flex flex-col items-center gap-3 px-4",
              small
                ? "pt-[calc(var(--bar-h)+0.875rem)] pb-[calc(var(--hb-curve)*0.55+0.75rem)]"
                : "pt-[calc(var(--bar-h)+1rem)] pb-[calc(var(--seal)/2+1rem)]",
            )}
          >
            {small ? (
              <>
                <CoverBone className="h-4 w-24" />
                {title ? (
                  // As the page has it (cover-head.tsx), the row's own words.
                  <p
                    className="hb-cover-title -my-1.5 line-clamp-2 w-fit max-w-[16em] text-[clamp(1.0625rem,2.6cqw,1.25rem)] leading-[1.3] font-semibold text-balance text-cream"
                    data-fly="title"
                  >
                    <EmojiText text={title} />
                  </p>
                ) : (
                  <CoverBone className="h-5 w-40" radius={6} />
                )}
                <CoverBone className="h-3.5 w-56" />
                <CoverBone className="mt-3 h-5 w-72" radius={6} />
              </>
            ) : (
              <>
                <CoverBone className="my-1 h-5 w-28" />
                <CoverBone className="h-7 w-52" radius={8} />
                <div className="flex gap-2">
                  <CoverBone className="h-7 w-18" radius={8} />
                  <CoverBone className="h-7 w-18" radius={8} />
                </div>
                <CoverBone className="h-11 w-64" radius={12} />
                <div className="mt-3 flex h-[4.625rem] w-full max-w-[34rem] justify-between">
                  {[0, 1, 2].map((cell) => (
                    <div key={cell} className="grid content-start gap-2 pt-1">
                      <CoverBone className="h-3.5 w-8" />
                      <CoverBone className="h-6 w-22" radius={6} />
                      <CoverBone className="h-3 w-16" />
                    </div>
                  ))}
                </div>
                <CoverBone className="my-1.5 h-5 w-20" />
              </>
            )}
          </div>
        </div>
        <div
          className="mx-auto grid w-full max-w-[36rem] justify-items-center gap-3 px-5 pb-4 @roomy/window:pb-7"
          style={{
            paddingTop: small ? "3rem" : "calc(var(--seal) / 2 + 0.875rem)",
          }}
        >
          {small ? (
            <>
              <Bone className="h-12 w-44" radius={10} />
              <Bone className="h-7 w-20" radius={8} />
              <Bone className="h-26 w-full" radius={16} />
            </>
          ) : (
            <Bone className="h-7 w-48" radius={8} />
          )}
        </div>
      </div>
    </>
  );
}

/** The read failed: why, and once more. */
export function ReadFailed({
  why,
  onRetry,
}: {
  why: string;
  onRetry: () => Promise<void>;
}) {
  const [busy, setBusy] = useState(false);
  return (
    // Below the way back's strip.
    <div className="grid min-h-[20rem] content-center justify-items-center gap-3 px-6 pt-(--bar-h) pb-6 text-center">
      <p role="alert" className="text-lg text-balance text-ink">
        {why}
      </p>
      <Button
        variant="secondary"
        size="sm"
        aria-disabled={busy || undefined}
        onClick={() => {
          if (busy) return;
          setBusy(true);
          void onRetry().finally(() => setBusy(false));
        }}
      >
        <RotateCcw aria-hidden="true" />
        {busy ? "正在读取…" : "再试一次"}
      </Button>
    </div>
  );
}
