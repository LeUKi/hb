import {
  type MouseEvent,
  type ReactNode,
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import {
  isFlownTo,
  leaveCard,
  stageMoved,
} from "../../web/src/components/hongbao/card-flight";
import { reduced } from "../../web/src/components/hongbao/flight-parts";
import { useWindowInfo } from "../../web/src/components/shell/window-info";
import { lerp, type Part, ramp, SpringMotion } from "../../web/src/lib/spring";

// How one page of the app goes over to another (docs/mini-app-design.md §14).
// They lie one on another, the home at the bottom: what is under stays as it
// was left, out of sight, so Back is there at once and in its place.
//
// - A 红包 pressed on the home: its red grows into the page's cover, and
//   Back shrinks it again (card-flight.ts).
// - Any other page slides in from the right over the one it was opened from,
//   and out again; on a wide frame it only comes up from a little beside.
//
// Either way it is one motion: Back halfway turns it round.
//
// The 社区 sets its frame as tall as this page, a moment after the page
// changed, and it is the 社区's page that scrolls. So for as long as two
// pages are out the stage is as tall as the taller one: it grows before
// anything moves and shrinks once all is still.

type Kept<P> = {
  place: P;
  key: number;
  /** What had the focus on it when the next was opened. */
  pressed?: Element | null;
};
export type Pages<P> = {
  /** The last one is shown. */
  stack: Kept<P>[];
  /** Gone back from, on its way out. */
  leaving: Kept<P> | null;
  /** On the way: opened, or back. */
  way: "in" | "out" | null;
};

/** The pages opened, one from another. */
export function useStage<P>(first: P, home: P) {
  const next = useRef(1);
  const [pages, setPages] = useState<Pages<P>>({
    stack: [{ place: first, key: 0 }],
    leaving: null,
    way: null,
  });
  const open = (place: P) => {
    const key = next.current++;
    const pressed = document.activeElement;
    setPages(({ stack }) => ({
      stack: [
        ...stack.slice(0, -1),
        { ...(stack.at(-1) as Kept<P>), pressed },
        { place, key },
      ],
      leaving: null,
      way: "in",
    }));
  };
  const back = () => {
    const key = next.current++;
    setPages(({ stack }) => ({
      // Opened straight to a page (`?page=send`): the home was not there yet.
      stack: stack.length > 1 ? stack.slice(0, -1) : [{ place: home, key }],
      leaving: stack.at(-1) ?? null,
      way: "out",
    }));
  };
  const settle = useCallback(
    () =>
      setPages((now) => (now.way ? { ...now, leaving: null, way: null } : now)),
    [],
  );
  return { pages, open, back, settle };
}

/** p: how far the upper page is in. The rest is for a 红包 that flies. */
type Key = "p" | "under" | "own" | "page";
type Kind = "flight" | "slide" | "step";

/** On a wide frame a page comes from this far beside its place. */
const STEP = 48;

function partsOf(
  kind: Kind,
  upper: HTMLElement,
  under: HTMLElement | null,
): Part<Key>[] {
  const parts: Part<Key>[] = [];
  if (kind === "flight") {
    if (under) parts.push([under, (v) => ({ opacity: v.under })]);
    // The page's words ride with the red; what is round them (sheet.tsx)
    // comes by itself, and going back all of it goes at once.
    for (const own of upper.querySelectorAll("[data-sheet-own]"))
      parts.push([own, (v) => ({ opacity: v.own })]);
    const sheet = upper.querySelector(".hb-mini-sheet");
    if (sheet) parts.push([sheet, (v) => ({ opacity: v.page })]);
    return parts;
  }
  const slides = kind === "slide";
  parts.push([
    upper,
    slides
      ? (v) => ({ transform: `translateX(${((1 - v.p) * 100).toFixed(3)}%)` })
      : (v) => ({
          transform: `translateX(${((1 - v.p) * STEP).toFixed(2)}px)`,
          opacity: ramp(v.p, 0.15, 0.85),
        }),
  ]);
  if (under)
    parts.push([
      under,
      slides
        ? (v) => ({
            transform: `translateX(${(v.p * -24).toFixed(3)}%)`,
            opacity: lerp(1, 0.4, v.p),
          })
        : (v) => ({
            transform: `translateX(${(v.p * -STEP * 0.4).toFixed(2)}px)`,
            opacity: 1 - ramp(v.p, 0, 0.6),
          }),
    ]);
  return parts;
}

/**
 * What is seen of `element`, in px from its top: the 社区's page scrolls it
 * too, which nothing else here can tell.
 */
function seenOf(element: HTMLElement) {
  return new Promise<{ from: number; to: number }>((resolve) => {
    const observer = new IntersectionObserver(([entry]) => {
      observer.disconnect();
      const { top = 0, bottom = 0 } = entry?.intersectionRect ?? {};
      const start = entry?.boundingClientRect.top ?? 0;
      resolve({ from: Math.max(0, top - start), to: bottom - start });
    });
    observer.observe(element);
  });
}

/** Room for the 社区's own bar, which stays over the frame as it scrolls. */
const BAR = 72;

/**
 * Safari, and every browser on an iPhone: the 社区's page stays where it is,
 * whatever a frame of another site asks (seen on iOS 27).
 */
const OUTER_STAYS = "GestureEvent" in window;

/** A second tap where the first one changed the page is not for the new one. */
const SECOND_TAP_MS = 300;

/**
 * The window's lower edge goes through the frame: its top, though on the
 * screen, may be under the bar. (Seen whole, in a post, it stays.)
 */
const cutAt = (end: number) => end < window.innerHeight - 1;

/** Until `y` of `element` is at that edge of what scrolls it. */
function scrollTo(
  element: HTMLElement,
  y: number,
  block: "start" | "end",
  behavior: ScrollBehavior,
) {
  const mark = document.createElement("span");
  mark.style.cssText = `position:absolute;top:${Math.max(0, y)}px;left:0;width:1px;height:1px`;
  element.append(mark);
  mark.scrollIntoView({ behavior, block, inline: "nearest" });
  mark.remove();
}

/**
 * Another view in the same `page`, mostly a shorter one: up to where it
 * begins. As tall as its frame until then, or there would be nothing to see
 * until the 社区 has shrunk that.
 */
export function toTopOf(page: HTMLElement) {
  page.style.minHeight = `${window.innerHeight}px`;
  void seenOf(page).then(({ from, to }) => {
    if (from > 0 || cutAt(to))
      scrollTo(page, to - from - BAR, "end", "instant");
    requestAnimationFrame(() => page.style.removeProperty("min-height"));
  });
}

/** Once the 社区's frame holds the whole page, or will not. */
function frameFits(done: () => void) {
  const page = document.documentElement;
  const until = performance.now() + 400;
  const look = () => {
    if (
      page.scrollHeight - window.innerHeight <= 2 ||
      performance.now() > until
    )
      done();
    else requestAnimationFrame(look);
  };
  requestAnimationFrame(look);
}

export function Stage<P>({
  pages: { stack, leaving, way },
  settle,
  hongbao,
  isHome,
  children,
}: {
  pages: Pages<P>;
  settle: () => void;
  /** The 红包 a page is of. */
  hongbao: (place: P) => string | null;
  isHome: (place: P) => boolean;
  children: (place: P) => ReactNode;
}) {
  const { compact } = useWindowInfo();
  const host = useRef<HTMLDivElement>(null);
  const layers = useRef(new Map<number, HTMLDivElement>());
  /** How far down each was seen from. */
  const left = useRef(new Map<number, number>());
  const top = useRef<HTMLSpanElement>(null);
  /** Its top is on the screen (only asked where OUTER_STAYS). */
  const topSeen = useRef(true);
  useEffect(() => {
    if (!OUTER_STAYS || !top.current) return;
    const observer = new IntersectionObserver((entries) => {
      topSeen.current = entries.at(-1)?.isIntersecting ?? true;
    });
    observer.observe(top.current);
    return () => observer.disconnect();
  }, []);
  const changedAt = useRef(Number.NEGATIVE_INFINITY);
  const moving = useRef<{
    upper: number;
    kind: Kind;
    motion: SpringMotion<Key>;
  } | null>(null);
  const shown = stack.at(-1) as Kept<P>;
  const under = way === "in" ? stack.at(-2) : way === "out" ? shown : undefined;
  const upper = way === "in" ? shown : leaving;
  const last = useRef(shown.key);

  // biome-ignore lint/correctness/useExhaustiveDependencies: as another page is shown, and only then.
  useLayoutEffect(() => {
    if (last.current === shown.key) return;
    last.current = shown.key;
    const from = way === "in" ? under : leaving;
    const element = host.current;
    if (!element) return;
    const still = reduced();
    const behavior = still ? "instant" : "smooth";
    const id = from ? hongbao(from.place) : null;
    const to = hongbao(shown.place);
    const layer = layers.current.get(shown.key);
    const hold = () => {
      if (!layer?.contains(document.activeElement))
        element.focus({ preventScroll: true });
    };
    // Where nothing can scroll up to it, it would be drawn out of sight: it
    // is there at once, and the frame, soon as low as it is, brings it.
    const below = way === "in" && OUTER_STAYS && !topSeen.current;
    changedAt.current = performance.now();
    if (below && to) leaveCard(to);
    stageMoved(id, { activity: to, square: isHome(shown.place) });

    if (way === "in" && under) {
      const { key } = under;
      left.current.delete(key);
      // Measured a frame from now: as tall as it was until then.
      if (still && !below)
        element.style.minHeight = `${element.offsetHeight}px`;
      void seenOf(element).then(({ from: seen, to: end }) => {
        left.current.set(key, seen);
        // Scrolled down: up to where the new page begins, below the bar. The
        // 社区's page can only be asked to show something in this one, so
        // that is what will be at the window's lower edge then.
        if (!below && (seen > 0 || cutAt(end)))
          scrollTo(element, end - seen - BAR, "end", behavior);
        element.style.removeProperty("min-height");
      });
      hold();
    } else {
      const { pressed } = shown;
      if (pressed instanceof HTMLElement)
        pressed.focus({ preventScroll: true });
      hold();
      const seen = left.current.get(shown.key) ?? 0;
      if (seen)
        frameFits(() => {
          if (last.current === shown.key)
            scrollTo(element, seen, "start", behavior);
        });
    }

    if (still || below || !upper) {
      if (below && !still)
        layer?.animate([{ opacity: 0 }, { opacity: 1 }], {
          duration: 260,
          delay: 100,
          easing: "ease-out",
          fill: "backwards",
        });
      settle();
      return;
    }
    // After the flight has found both its ends, or has not (card-flight.ts).
    queueMicrotask(() => {
      const above = layers.current.get(upper.key);
      const below = under && layers.current.get(under.key);
      if (!above) return;
      const flies = way === "in" ? to : id;
      const kind: Kind =
        flies !== null && isFlownTo(flies)
          ? "flight"
          : compact
            ? "slide"
            : "step";
      const now = moving.current;
      const same = now?.upper === upper.key && now.kind === kind;
      if (!same) now?.motion.clear();
      const start = way === "in" ? 0 : 1;
      const motion = same
        ? now.motion
        : new SpringMotion<Key>({
            p: start,
            under: 1 - start,
            own: start,
            page: 1,
          });
      moving.current = { upper: upper.key, kind, motion };
      element.dataset.moving = kind;
      motion.recast(partsOf(kind, above, below ?? null));
      void motion
        .go(
          kind === "flight"
            ? way === "in"
              ? {
                  p: [1, { duration: 0.56 }],
                  under: [0, { duration: 0.2 }],
                  own: [1, { duration: 0.24, delay: 0.16 }],
                  page: [1, { duration: 0.1 }],
                }
              : {
                  p: [0, { duration: 0.5 }],
                  under: [1, { duration: 0.24, delay: 0.06 }],
                  own: [0, { duration: 0.12 }],
                  page: [0, { duration: 0.18 }],
                }
            : {
                p: [
                  way === "in" ? 1 : 0,
                  { period: kind === "slide" ? 0.46 : 0.4, damping: 1 },
                ],
              },
        )
        .then((landed) => {
          if (landed) settle();
        });
    });
  }, [shown.key]);

  // The one under is out of sight by now, or the upper one gone.
  useLayoutEffect(() => {
    if (way) return;
    moving.current?.motion.clear();
    moving.current = null;
    if (host.current) delete host.current.dataset.moving;
  }, [way]);

  const guard = (event: MouseEvent) => {
    // detail 0: the keyboard's, or a screen reader's.
    if (
      event.detail === 0 ||
      performance.now() - changedAt.current > SECOND_TAP_MS
    )
      return;
    event.preventDefault();
    event.stopPropagation();
  };

  return (
    <div
      ref={host}
      id="view"
      tabIndex={-1}
      data-framed=""
      className="hb-mini-stage"
      onClickCapture={guard}
    >
      {OUTER_STAYS && (
        <span ref={top} aria-hidden="true" className="hb-mini-top" />
      )}
      {[...stack, ...(leaving ? [leaving] : [])].map((page) => (
        <div
          key={page.key}
          ref={(element) => {
            if (element) layers.current.set(page.key, element);
            return () => {
              layers.current.delete(page.key);
            };
          }}
          inert={page !== shown || undefined}
          data-upper={page === upper || undefined}
          data-out={
            (page !== shown && page !== under && page !== leaving) || undefined
          }
          className="hb-mini-layer"
        >
          {children(page.place)}
        </div>
      ))}
    </div>
  );
}
