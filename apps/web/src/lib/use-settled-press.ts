import { useCallback, useLayoutEffect, useRef, useState } from "react";

const SETTLE_MS = 600;

/**
 * For the button that agrees in a dialog a 附带网页 can bring up: it takes
 * no press just after the dialog came, nor while presses keep coming. One
 * meant for what was under it (a game of quick taps) must not agree.
 */
export function useSettledPress(shown: boolean) {
  const [settled, setSettled] = useState(false);
  const timer = useRef<number | undefined>(undefined);
  const wait = useCallback(() => {
    setSettled(false);
    window.clearTimeout(timer.current);
    timer.current = window.setTimeout(() => setSettled(true), SETTLE_MS);
  }, []);
  useLayoutEffect(() => {
    if (shown) wait();
    return () => window.clearTimeout(timer.current);
  }, [shown, wait]);
  /** The button's own props, around what pressing it does. */
  return useCallback(
    (press: () => void) => ({
      "aria-disabled": settled ? undefined : true,
      onClick: () => (settled ? press() : wait()),
    }),
    [settled, wait],
  );
}
