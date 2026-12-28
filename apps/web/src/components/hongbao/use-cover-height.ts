import {
  type AnimationPlaybackControls,
  animate,
  type MotionValue,
  type Transition,
  useMotionValue,
} from "motion/react";
import { type RefObject, useLayoutEffect, useRef } from "react";
import { crossedAt, morphTiming } from "../shell/layout-morph";
import { COVER_RESERVE, type CoverState, scrollerOf } from "./use-cover-state";

/**
 * The red face's height, always in px: a flip animates it from what is on
 * screen to the new content's height (never `auto`, or the old and new
 * heights would read the same). Content changes at rest just follow.
 *
 * The margin that held the body still while the cover was pinned
 * (use-cover-state.ts) is animated away together with the height.
 */
export function useCoverHeight({
  state,
  comp,
  innerRef,
  faceRef,
  frameRef,
  transition,
  onSettled,
  from = null,
}: {
  state: CoverState;
  comp: MotionValue<number>;
  innerRef: RefObject<HTMLDivElement | null>;
  faceRef: RefObject<HTMLDivElement | null>;
  frameRef: RefObject<HTMLDivElement | null>;
  transition: Transition;
  onSettled: () => void;
  /** The skeleton's height, when the page arrived after one. */
  from?: number | null;
}) {
  const height = useMotionValue(0);
  // What a crossing of a layout line (布局补间) left the red taller or
  // shorter than its content: it goes down to nothing while the content's
  // own height, which the window's width keeps changing, is followed.
  const surplus = useMotionValue(0);
  const drain = useRef<AnimationPlaybackControls | null>(null);
  const arrival = useRef(from);
  const previous = useRef<CoverState | null>(null);
  /** The small cover's height, for the scroller's scroll-padding. */
  const smallHeight = useRef(0);
  const latest = useRef({ transition, onSettled });
  useLayoutEffect(() => {
    latest.current = { transition, onSettled };
  });

  useLayoutEffect(() => {
    const inner = innerRef.current;
    if (!inner) return;
    const before = previous.current;
    previous.current = state;
    const to = inner.offsetHeight;
    if (state === "small") smallHeight.current = to;
    if (before === null) {
      // After the skeleton the red goes on from its height to this one.
      const start =
        arrival.current && Math.abs(arrival.current - to) > 1
          ? arrival.current
          : to;
      // First paint: set the DOM too, motion values only reach it next frame.
      height.jump(start);
      if (faceRef.current) faceRef.current.style.height = `${start}px`;
      // Coming back to a 红包 taken part in: small, the page at the reserve.
      const scroller = scrollerOf(frameRef);
      if (state === "small" && scroller) scroller.scrollTop = COVER_RESERVE;
      if (start !== to)
        animate(height, to, {
          ...latest.current.transition,
          onComplete: () => height.jump(inner.offsetHeight),
        });
      return;
    }
    if (before === state) return;
    const { transition, onSettled } = latest.current;
    drain.current?.stop();
    surplus.jump(0);
    if (comp.get() > 0) animate(comp, 0, transition);
    animate(height, to, {
      ...transition,
      onComplete: () => {
        // Content may have changed on the way (a countdown, a new claim).
        height.jump(inner.offsetHeight);
        onSettled();
      },
    });
  }, [state, height, surplus, comp, innerRef, faceRef, frameRef]);

  useLayoutEffect(() => {
    const inner = innerRef.current;
    if (!inner) return;
    let live = inner.offsetHeight;
    let handled = Number.NEGATIVE_INFINITY;
    // Drawn in this very frame: a motion value alone gets there in the
    // next, and the red trailed its content by one as the window moved.
    const draw = (to: number) => {
      height.jump(to);
      if (faceRef.current) faceRef.current.style.height = `${to}px`;
    };
    const follow = surplus.on("change", (left) => {
      if (!height.isAnimating()) height.jump(live + left);
    });
    const observer = new ResizeObserver(() => {
      const before = live;
      live = inner.offsetHeight;
      if (height.isAnimating()) return;
      if (previous.current === "small") smallHeight.current = live;
      // The window crossing a layout line changes the cover's size at
      // once (in a step or two): it grows or shrinks there instead, as
      // the parts in it move, and is there when they are. While the
      // window's width is being moved every step is taken up so (what is
      // left of one goes on the same way); otherwise the first only.
      const at = crossedAt();
      const timing = at === null ? null : morphTiming();
      if (
        at !== null &&
        timing &&
        Math.abs(live - before) > 1 &&
        (timing.tied || at !== handled)
      ) {
        handled = at;
        drain.current?.stop();
        surplus.jump(height.get() - live);
        drain.current = animate(surplus, 0, {
          duration: timing.ms / 1000,
          ease: [...timing.ease] as [number, number, number, number],
        });
        return;
      }
      draw(live + surplus.get());
    });
    observer.observe(inner);
    return () => {
      observer.disconnect();
      follow();
      drain.current?.stop();
    };
  }, [height, surplus, innerRef, faceRef]);

  return { height, smallHeight };
}
