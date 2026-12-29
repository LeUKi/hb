import { type RefObject, useLayoutEffect } from "react";
import { ease } from "../../lib/motion";

/**
 * A dialog grows out of what opened it and goes back into it
 * (docs/redesign/11-motion.md §3): its transform-origin is put on that
 * button, wherever it is, so the same small scale also carries it a little
 * way over. Opened by nothing on the page (a command, a link), it grows from
 * its own middle. On a phone it comes up from the bottom instead.
 */
export function useGrowFrom(
  panel: RefObject<HTMLElement | null>,
  open: boolean,
) {
  // Before focus moves into the dialog (that is a passive effect), so
  // focus is still on the opener.
  useLayoutEffect(() => {
    const element = panel.current;
    if (!open || !element) return;
    const opener = document.activeElement;
    element.style.transformOrigin = "";
    if (
      !opener ||
      opener === document.body ||
      element.contains(opener) ||
      opener.matches("input, textarea, [contenteditable]")
    )
      return;
    const from = opener.getBoundingClientRect();
    if (from.width < 1) return;
    // Its middle is where it stays while it is scaled about it.
    const at = element.getBoundingClientRect();
    const x =
      element.offsetWidth / 2 +
      (from.left + from.width / 2 - (at.left + at.width / 2));
    const y =
      element.offsetHeight / 2 +
      (from.top + from.height / 2 - (at.top + at.height / 2));
    element.style.transformOrigin = `${Math.round(x)}px ${Math.round(y)}px`;
  }, [panel, open]);
}

/** How a dialog's panel comes and goes: a phone's from below, others grow. */
export function dialogMotion(compact: boolean, reduced: boolean) {
  return {
    initial: compact ? { y: reduced ? 0 : 48 } : { scale: reduced ? 1 : 0.9 },
    // Both, whichever way it came in: the window turning narrow (a page
    // opening beside it) or wide on the way would leave the other as it was.
    animate: { y: 0, scale: 1 },
    exit: {
      ...(compact ? { y: reduced ? 0 : 28 } : { scale: reduced ? 1 : 0.95 }),
      transition: { duration: reduced ? 0 : 0.14, ease },
    },
    transition: { duration: reduced ? 0 : 0.28, ease },
  };
}

/**
 * How everything small that hangs from what opened it comes and goes (资料卡,
 * a menu, 在看人数, a tag's note, 用户卡片; 11-motion §3): out of its opener
 * and back into it, all in the same time. Its transform-origin is the
 * opener's middle, on the edge that faces it. Without `fade`, only the size:
 * for one whose plate and panel fade themselves.
 */
export function popMotion(reduced: boolean, { fade = true } = {}) {
  const hidden = fade ? { opacity: 0 } : {};
  const shown = fade ? { opacity: 1 } : {};
  return {
    initial: { ...hidden, scale: reduced ? 1 : 0.92 },
    animate: { ...shown, scale: 1 },
    exit: {
      ...hidden,
      scale: reduced ? 1 : 0.96,
      transition: { duration: reduced ? 0 : 0.12, ease },
    },
    transition: { duration: reduced ? 0 : 0.18, ease },
  };
}
