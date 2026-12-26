import {
  useEffect,
  useLayoutEffect,
  useState,
  useSyncExternalStore,
} from "react";

type BootStage = "script" | "identity" | "frame";

type BootApi = {
  done: boolean;
  /** The loader has left the screen: its hand-over is over. */
  gone?: boolean;
  mark(stage: BootStage): void;
  fail(reason?: string): void;
  onDone(callback: () => void): void;
  onGone?(callback: () => void): void;
};

declare global {
  interface Window {
    hbBoot?: BootApi;
    /** An embedded 打赏卡's stand-in for the loader's failure (index.html). */
    hbEmbedFail?: () => void;
  }
}

/** Reports a milestone to the inline loader in index.html (no-op without it). */
export function markBoot(stage: BootStage) {
  window.hbBoot?.mark(stage);
}

export function failBoot(reason: string) {
  window.hbBoot?.fail(reason);
}

/**
 * An embedded 打赏卡 stopped by an error: React has emptied the root, and
 * index.html puts one line and 重新加载 there, not an empty hole in the
 * host's page (sweep 2026-11-21, EMBED-BLANK-FAILURE).
 */
export function failEmbed() {
  window.hbEmbedFail?.();
}

let bootDone = window.hbBoot?.done ?? true;
const listeners = new Set<() => void>();
window.hbBoot?.onDone(() => {
  bootDone = true;
  for (const listener of listeners) listener();
});

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** True once the loader hands over; drives the window launch animation. */
export function useBootDone() {
  return useSyncExternalStore(subscribe, () => bootDone);
}

let bootGone = window.hbBoot ? (window.hbBoot.gone ?? false) : true;
const goneListeners = new Set<() => void>();
const markGone = () => {
  bootGone = true;
  for (const listener of goneListeners) listener();
};
if (window.hbBoot?.onGone) window.hbBoot.onGone(markGone);
// A loader without the signal (an older page kept open over a new bundle).
else window.hbBoot?.onDone(() => setTimeout(markGone, 2400));

function subscribeGone(listener: () => void) {
  goneListeners.add(listener);
  return () => goneListeners.delete(listener);
}

/**
 * True once the loader has left the screen, its hand-over over (02 §8):
 * what would move the window under the hand-over waits for it (the
 * 附带网页's window, docs/attached-page-design.md §2.2).
 */
export function useBootGone() {
  return useSyncExternalStore(subscribeGone, () => bootGone);
}

/** Whether the loader has left the screen, now. */
export const isBootGone = () => bootGone;

/** The longest the loader waits for the identity check (02 §8). */
const identityWait = 8000;

/**
 * Feeds the loader's last two milestones: the identity check settling (a
 * failure counts: the bar then offers its own retry), then the first frame
 * after it. A check that takes longer than 8 seconds stops holding the
 * loader; the bar says it is still checking.
 */
export function useBootMilestones(identitySettled: boolean) {
  const [waitedOut, setWaitedOut] = useState(false);
  useEffect(() => {
    const timer = setTimeout(() => setWaitedOut(true), identityWait);
    return () => clearTimeout(timer);
  }, []);
  const settled = identitySettled || waitedOut;
  useEffect(() => {
    if (settled) markBoot("identity");
  }, [settled]);
  useLayoutEffect(() => {
    if (!settled) return;
    // Two frames after the first commit; a timer covers tabs that do not paint.
    let second = 0;
    const first = requestAnimationFrame(() => {
      second = requestAnimationFrame(() => markBoot("frame"));
    });
    const fallback = setTimeout(() => markBoot("frame"), 300);
    return () => {
      cancelAnimationFrame(first);
      cancelAnimationFrame(second);
      clearTimeout(fallback);
    };
  }, [settled]);
}
