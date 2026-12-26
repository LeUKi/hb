import type { MouseEvent } from "react";

/**
 * A plain click on a real link goes through the app's own navigation; a
 * modified one (new tab, new window, download) is left to the browser.
 */
export function onLinkClick(event: MouseEvent, go: () => void) {
  if (
    event.metaKey ||
    event.ctrlKey ||
    event.shiftKey ||
    event.altKey ||
    event.button !== 0
  )
    return;
  event.preventDefault();
  go();
}
