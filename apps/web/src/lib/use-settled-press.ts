import {
  type MouseEvent,
  useCallback,
  useLayoutEffect,
  useRef,
  useState,
} from "react";

const SETTLE_MS = 600;

/**
 * For the button that agrees in a dialog a 附带网页 can bring up. One of a
 * row of quick taps meant for what was under it (a game) must not agree:
 *
 * - none until it has stayed where it is for a moment. Counted from its last
 *   move, not from the dialog's opening: on a slow phone it is still on its
 *   way by then, and comes under the finger ready (2026-12-29);
 * - nor one right after another press, wherever that one was. By the times
 *   they were made: a busy phone hands them over late, together.
 */
export function useSettledPress(shown: boolean) {
  const ref = useRef<HTMLButtonElement>(null);
  const [still, setStill] = useState(false);
  const hurried = useRef(false);
  useLayoutEffect(() => {
    if (!shown) return;
    setStill(false);
    let place: string | null = null;
    let since = performance.now();
    let frame = requestAnimationFrame(function look(time) {
      const box = ref.current?.getBoundingClientRect();
      const now = box ? `${Math.round(box.x)} ${Math.round(box.y)}` : "";
      if (now !== place) since = Math.max(since, time);
      place = now;
      if (time - since >= SETTLE_MS) setStill(true);
      else frame = requestAnimationFrame(look);
    });
    let last = Number.NEGATIVE_INFINITY;
    const pressed = ({ timeStamp }: PointerEvent) => {
      hurried.current = timeStamp - last < SETTLE_MS;
      last = timeStamp;
    };
    window.addEventListener("pointerdown", pressed, true);
    return () => {
      cancelAnimationFrame(frame);
      window.removeEventListener("pointerdown", pressed, true);
      hurried.current = false;
    };
  }, [shown]);
  /** The button's own props, around what pressing it does. */
  const settled = useCallback(
    (press: () => void) => ({
      "aria-disabled": still ? undefined : true,
      onClick: ({ detail }: MouseEvent) => {
        // From the keyboard (0), no finger was tapping.
        if (still && !(detail > 0 && hurried.current)) press();
      },
    }),
    [still],
  );
  return [ref, settled] as const;
}
