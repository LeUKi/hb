// 布局补间: where the window's width crosses a line its layout changes at
// (640 the narrow layout, 960, 1056 发红包's words), the parts marked
// `data-morph` travel from where they were to where they now are instead
// of jumping there. Every size change of the window measures them, so the
// frame before a crossing is where each one starts from:
//   move    slides there, by its corner (translate);
//   centre  slides there by its centre (a box whose content is centred in
//           it, when the box itself changes height: the cover's head);
//   scale   slides and grows or shrinks there (text whose size changes);
//   fade    slides there and fades in when its size changed (its content
//           did: 登录 → icon), a button's face growing or shrinking;
//   swap    fades in where it is (two ways of writing the same thing: the
//           address with or without its slashes);
//   panel   its width tweens and it slides along, its words rewrapping as
//           it goes (dialogs: the middle of a wide window, the bottom of a
//           narrow one); whichever edge it hangs from.
// `data-morph-children="move"` makes each child of an element a part (the
// sections of a page, rows of a list). A part inside a moving one only
// makes up its own share of the move.
// Heights that follow on their own a frame later (the 红包 cover's) ask
// `crossedAt()` and animate instead of jumping.
//
// While the window's width is being moved (the 附带网页's window opening or
// closing beside it, 520 ms), the window crosses its lines on the way, each
// at its own moment. A part that jumps there does not take its own 420 ms
// from then (it would still be on its way after the window has stopped,
// each part ending at another time): what it has left to go shrinks as the
// window's edge has left to go, so every part, the ones the layout places
// in each frame and the ones moved here, is in place when the edge is
// (`morphTiming`).
import { ease } from "../../lib/motion";

type Mode = "move" | "centre" | "scale" | "fade" | "swap" | "panel";

export const MORPH_MS = 420;
/** The same with the window's edge in the hand: it is not to be waited for. */
const HAND_MS = 180;
const EASING = `cubic-bezier(${ease.join(", ")})`;
/** A measurement older than this is not the frame before (no resize ran). */
const FRESH_MS = 160;

/** Which side of each line the window is on. */
export function layoutKey(width: number) {
  return [640, 960, 1056].map((line) => (width < line ? 0 : 1)).join("");
}

type Box = { left: number; top: number; width: number; height: number };
/** One measurement: the window's own box and each part's, on the screen. */
type Pass = { key: string; at: number; frame: Box; rects: Map<Element, Box> };
let last: Pass | null = null;
let prior: Pass | null = null;
let crossed = Number.NEGATIVE_INFINITY;

/** When the layout crossed a line, if within the last few frames. */
export function crossedAt() {
  return performance.now() - crossed < 200 ? crossed : null;
}

type Bezier = readonly [number, number, number, number];
let move: { start: number; ms: number; bezier: Bezier } | null = null;

/** The window's width starts moving to a new one, in `ms` along `bezier`. */
export function moveBegan(ms: number, bezier: Bezier) {
  move = { start: performance.now(), ms, bezier };
}
export function moveEnded() {
  move = null;
}

let inHand = false;
/** The line between the 红包 window and the 附带网页 is taken, or let go. */
export function dragged(on: boolean) {
  inHand = on;
}

/**
 * The rest of a cubic Bézier easing from `done` of its time on, as an
 * easing of its own (de Casteljau: the later part of a cubic is a cubic);
 * null where nearly nothing is left.
 */
function restOf([x1, y1, x2, y2]: Bezier, done: number): Bezier | null {
  const along = (a: number, b: number, at: number) =>
    3 * (1 - at) * (1 - at) * at * a + 3 * (1 - at) * at * at * b + at ** 3;
  let low = 0;
  let high = 1;
  for (let step = 0; step < 24; step++) {
    const middle = (low + high) / 2;
    if (along(x1, x2, middle) < done) low = middle;
    else high = middle;
  }
  const at = (low + high) / 2;
  const mix = (a: number, b: number) => a + (b - a) * at;
  // The later part's points: where it starts, and its two handles.
  const part = (first: number, second: number) => {
    const a = mix(0, first);
    const b = mix(first, second);
    const c = mix(second, 1);
    const far = mix(b, c);
    return [mix(mix(a, b), far), far, c] as const;
  };
  const [x0, xa, xb] = part(x1, x2);
  const [y0, ya, yb] = part(y1, y2);
  if (1 - x0 < 0.02 || 1 - y0 < 0.002) return null;
  const inTime = (x: number) => Math.min(1, Math.max(0, (x - x0) / (1 - x0)));
  const inWay = (y: number) => (y - y0) / (1 - y0);
  return [inTime(xa), inWay(ya), inTime(xb), inWay(yb)];
}

/**
 * How a part that jumps now gets to its place: with the window's edge
 * while the window's width is being moved (`tied`: in the time the move
 * has left, along the rest of its easing), else in MORPH_MS (dragged by
 * hand: HAND_MS).
 */
export function morphTiming(now = performance.now()): {
  ms: number;
  ease: Bezier;
  tied: boolean;
} {
  if (move) {
    const left = move.start + move.ms - now;
    const rest = left > 60 ? restOf(move.bezier, 1 - left / move.ms) : null;
    if (rest) return { ms: left, ease: rest, tied: true };
    // Crossed as the window was coming to rest: a short way of its own.
    if (left > -80) return { ms: 160, ease, tied: false };
  }
  return { ms: inHand ? HAND_MS : MORPH_MS, ease, tied: false };
}
const css = (bezier: Bezier) => `cubic-bezier(${bezier.join(", ")})`;

/** One measurement, after each commit of a new window size. */
export function morphPass(root: HTMLElement, key: string, reduced: boolean) {
  const now = performance.now();
  const modes = new Map<HTMLElement, Mode>();
  // A page held to one size (held-frame.tsx) has nothing jumping in it.
  const laidOut = (part: Element) => !part.closest("[data-held]");
  for (const part of root.querySelectorAll<HTMLElement>("[data-morph]"))
    if (laidOut(part)) modes.set(part, part.dataset.morph as Mode);
  for (const list of root.querySelectorAll<HTMLElement>(
    "[data-morph-children]",
  ))
    if (laidOut(list))
      for (const child of list.children)
        if (child instanceof HTMLElement && !modes.has(child))
          modes.set(child, list.dataset.morphChildren as Mode);
  // Document order: a part's ancestors come before it.
  const parts = [...modes.keys()].sort((a, b) =>
    a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING ? -1 : 1,
  );
  const frame: Box = root.getBoundingClientRect();
  const rects = new Map<Element, Box>();
  for (const part of parts) rects.set(part, part.getBoundingClientRect());
  const before = last;
  const earlier = prior;
  prior = last;
  last = { key, at: now, frame, rects };
  if (!before || before.key === key || reduced) return;
  if (now - before.at > FRESH_MS) return;
  // Where a part would be in this frame had the layout not changed. The
  // measurement is a frame old, and the window has gone on since (moved
  // beside the 附带网页 it goes a hundred px in a frame): the part went
  // with it, by as much of the window's change of width as it did over
  // the two frames before (none hung from the left edge, half in the
  // middle, all of it from the right edge). Starting from where it was a
  // frame ago instead would leave it behind the window's edge, cut off.
  const lead =
    earlier &&
    before.at - earlier.at < 80 &&
    Math.abs(before.frame.width - earlier.frame.width) >= 1
      ? earlier
      : null;
  const grown = frame.width - before.frame.width;
  const carried = (part: Element): Box | undefined => {
    const was = before.rects.get(part);
    if (!was) return undefined;
    let alongX = 0;
    let alongY = 0;
    // A part as wide as the window grows with it, and so does its text
    // where the type goes by the window.
    let wider = 0;
    let taller = 0;
    const first = lead?.rects.get(part);
    if (lead && first) {
      const span = before.frame.width - lead.frame.width;
      const x =
        (was.left - before.frame.left - (first.left - lead.frame.left)) / span;
      const y =
        (was.top - before.frame.top - (first.top - lead.frame.top)) / span;
      if (x > -0.05 && x < 1.05) alongX = x;
      if (Math.abs(y) < 1) alongY = y;
      const w = (was.width - first.width) / span;
      const h = (was.height - first.height) / span;
      if (w > -0.05 && w < 1.05) wider = w;
      if (Math.abs(h) < 1) taller = h;
    }
    return {
      left: was.left + frame.left - before.frame.left + alongX * grown,
      top: was.top + frame.top - before.frame.top + alongY * grown,
      width: was.width + wider * grown,
      height: was.height + taller * grown,
    };
  };
  const starts = new Map<Element, Box>();
  for (const part of parts) {
    const from = carried(part);
    if (from) starts.set(part, from);
  }
  crossed = now;
  const timing = morphTiming(now);
  const duration = timing.ms;
  const easing = css(timing.ease);
  // What fades in is there before the part has arrived.
  const fadeMs = (share: number) => Math.min(MORPH_MS * share, duration);

  const moved = new Map<Element, readonly [number, number]>();
  for (const part of parts) {
    const mode = modes.get(part) as Mode;
    const from = starts.get(part);
    const to = rects.get(part);
    if (!to) continue;
    if (!from) {
      if (mode === "fade")
        part.animate(
          { opacity: [0, 1] },
          { duration: fadeMs(0.7), easing: EASING },
        );
      continue;
    }
    if (mode === "panel") {
      morphPanel(part, from, to, duration, easing);
      continue;
    }
    if (mode === "swap") {
      part.animate(
        { opacity: [0.15, 1] },
        { duration: fadeMs(0.8), easing: EASING },
      );
      continue;
    }
    let inherited: readonly [number, number] = [0, 0];
    for (
      let up = part.parentElement;
      up && up !== root;
      up = up.parentElement
    ) {
      const carried = moved.get(up);
      if (carried) {
        inherited = carried;
        break;
      }
    }
    const resized =
      Math.abs(from.width - to.width) > 1 ||
      Math.abs(from.height - to.height) > 1;
    const centred = mode === "centre" || (mode === "fade" && resized);
    const dx =
      (centred
        ? from.left + from.width / 2 - (to.left + to.width / 2)
        : from.left - to.left) - inherited[0];
    const dy =
      (centred
        ? from.top + from.height / 2 - (to.top + to.height / 2)
        : from.top - to.top) - inherited[1];
    moved.set(part, [dx + inherited[0], dy + inherited[1]]);
    if (Math.abs(dx) >= 0.5 || Math.abs(dy) >= 0.5)
      part.animate(
        { translate: [`${dx}px ${dy}px`, "0px 0px"] },
        { duration, easing, composite: "add" },
      );
    // Text whose size changed grows or shrinks from its first letter.
    if (mode === "scale" && to.height > 0) {
      const factor = from.height / to.height;
      if (Math.abs(factor - 1) > 0.01)
        part.animate(
          { scale: [`${factor}`, "1"], transformOrigin: ["0 0", "0 0"] },
          { duration, easing },
        );
    }
    if (mode === "fade" && resized) {
      part.animate(
        { opacity: [0.15, 1] },
        { duration: fadeMs(0.8), easing: EASING },
      );
      // A button's face goes from its old size to its new one while its
      // words or icon fade in.
      const face = part.matches(".sq-fill")
        ? part
        : part.querySelector<HTMLElement>(".sq-fill");
      if (face && to.width > 0 && to.height > 0) {
        const sx = from.width / to.width;
        const sy = from.height / to.height;
        if (Math.abs(sx - 1) > 0.01 || Math.abs(sy - 1) > 0.01) {
          face.animate({ scale: [`${sx} ${sy}`, "1 1"] }, { duration, easing });
          // The button's own drop shadow keeps its new size: it waits
          // until the face has got there.
          face.parentElement?.animate(
            {
              boxShadow: [
                "0 0 #0000",
                "0 0 #0000",
                "var(--btn-drop, 0 0 #0000)",
              ],
              offset: [0, 0.75, 1],
            },
            { duration, easing: "linear" },
          );
        }
      }
    }
  }
  // This frame shows them there: the next one starts from that.
  for (const [part, from] of starts) rects.set(part, from);
}

/**
 * A panel's width goes from the old to the new; where the layout puts it
 * at its old width, against where it was, is the slide that fades out as
 * it widens or narrows, so its corner travels straight whichever edge (or
 * middle) it hangs from.
 */
function morphPanel(
  part: HTMLElement,
  from: Box,
  to: Box,
  duration: number,
  easing: string,
) {
  if (Math.abs(from.width - to.width) < 1 && Math.abs(from.top - to.top) < 1)
    return;
  const { width, maxWidth } = part.style;
  part.style.width = `${from.width}px`;
  part.style.maxWidth = "none";
  const atOldWidth = part.getBoundingClientRect();
  part.style.width = width;
  part.style.maxWidth = maxWidth;
  // From the old width to wherever the layout has it in each frame (the
  // window may still be growing): one keyframe, the end the live value. A
  // width the layout leaves to its insets (auto) needs interpolate-size.
  const limited = getComputedStyle(part).maxWidth !== "none";
  part.style.setProperty("interpolate-size", "allow-keywords");
  const tween = part.animate(
    [
      {
        width: `${from.width}px`,
        maxWidth: limited ? `${from.width}px` : "none",
        offset: 0,
      },
    ],
    { duration, easing },
  );
  void tween.finished
    .catch(() => {})
    .finally(() => part.style.removeProperty("interpolate-size"));
  part.animate(
    {
      translate: [
        `${from.left - atOldWidth.left}px ${from.top - atOldWidth.top}px`,
        "0px 0px",
      ],
    },
    { duration, easing, composite: "add" },
  );
}
