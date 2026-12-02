import { useEffect, useRef } from "react";

// A click outside the dialogs open now, where their 压暗层 does not reach:
// the 附带网页 beside the 红包 window waits, out of reach, while one is
// open, and looked as if it simply did nothing (2026-12-02). Such a click is
// the top dialog's, as a click on its 压暗层 is: it closes, or shows it
// cannot yet. The 红包's own panels (名单, 说明, 用户卡片) close through
// their history entry, so the one clicked there closes them when no window
// dialog is open over them.

type Entry = { outside: () => void };
const open: Entry[] = [];

/** While `active`, a click outside goes to `onOutside` (the latest one). */
export function useOutsideClick(active: boolean, onOutside: () => void) {
  const latest = useRef(onOutside);
  latest.current = onOutside;
  useEffect(() => {
    if (!active) return;
    const entry: Entry = { outside: () => latest.current() };
    open.push(entry);
    return () => {
      const at = open.indexOf(entry);
      if (at >= 0) open.splice(at, 1);
    };
  }, [active]);
}

/** Hands a click outside to the top dialog; false when none took it. */
export function clickOutsideDialogs() {
  const top = open.at(-1);
  top?.outside();
  return Boolean(top);
}

/**
 * Shows a dialog that cannot close yet (busy): a short shake, or for less
 * motion a short dim (styles.css .hb-dialog-nudge). Started again on each
 * click.
 */
export function nudge(element: HTMLElement | null) {
  if (!element) return;
  element.classList.remove("hb-dialog-nudge");
  // One read so the class coming back starts the animation over.
  void element.offsetWidth;
  element.classList.add("hb-dialog-nudge");
}
