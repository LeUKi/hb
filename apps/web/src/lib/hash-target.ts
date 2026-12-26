import { useLocation } from "@tanstack/react-router";
import { useEffect } from "react";

/** The entries that have been placed: Back to one finds it as it was left. */
const placed = new Set<string>();

/**
 * A link to a section of a page that reads its data first (/me#me-…,
 * /points/:id#my-key): the router scrolls before the section exists, so
 * this waits for it (a few seconds at most, watching the page, not polling)
 * and places it in view once per arrival. At once, not animated: the page
 * is still arriving, and a hidden tab draws no frames to animate with.
 * `start`: a long section, from its title down (/tips#records). Not again
 * for a dialog's entry, nor back from it (back-layers.ts).
 */
export function useHashTarget(block: "center" | "start" = "center") {
  const { hash, state } = useLocation();
  const still = state.__hashScrollIntoViewOptions === false;
  const id = hash.replace(/^#/, "");
  const key = (state as { __TSR_key?: string }).__TSR_key ?? "";
  useEffect(() => {
    // Back to it: the page keeps its own place (view-stage.tsx).
    if (!id || still || placed.has(key)) return;
    const show = (element: HTMLElement) => {
      if (key) placed.add(key);
      element.scrollIntoView({ block });
    };
    const there = document.getElementById(id);
    if (there) {
      show(there);
      return;
    }
    const observer = new MutationObserver(() => {
      const element = document.getElementById(id);
      if (!element) return;
      observer.disconnect();
      show(element);
    });
    observer.observe(document.body, { childList: true, subtree: true });
    const timer = window.setTimeout(() => observer.disconnect(), 4000);
    return () => {
      observer.disconnect();
      window.clearTimeout(timer);
    };
  }, [id, block, key, still]);
}
