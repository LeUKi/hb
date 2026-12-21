import { useEffect, useRef, useSyncExternalStore } from "react";

/**
 * The browser's own full screen (the Fullscreen API) for the 附带网页
 * (docs/attached-page-design.md §2.2, §2.3): the whole document goes full
 * screen, so the 红包 window's dialogs still come over it; who asked for it
 * is kept, and only that one takes it back. An iPhone has none (only its
 * videos go full screen), nor has a page in a frame that does not allow it.
 */

type Who = "side" | "sheet";

type WebkitDocument = Document & {
  webkitFullscreenEnabled?: boolean;
  webkitFullscreenElement?: Element | null;
  webkitExitFullscreen?: () => Promise<void> | undefined;
};

type WebkitElement = HTMLElement & {
  webkitRequestFullscreen?: () => Promise<void> | undefined;
};

let owner: Who | null = null;

const current = () => {
  const doc = document as WebkitDocument;
  return doc.fullscreenElement ?? doc.webkitFullscreenElement ?? null;
};

export function canFullscreen(): boolean {
  if (typeof document === "undefined") return false;
  const doc = document as WebkitDocument;
  return doc.fullscreenEnabled === true || doc.webkitFullscreenEnabled === true;
}

/** From a click (the browser asks for one): refused, nothing changes. */
export function enterFullscreen(who: Who) {
  if (!canFullscreen()) return;
  const root = document.documentElement as WebkitElement;
  owner = who;
  try {
    const asked = root.requestFullscreen
      ? root.requestFullscreen({ navigationUI: "hide" })
      : root.webkitRequestFullscreen?.();
    Promise.resolve(asked).catch(() => {
      if (owner === who) owner = null;
    });
  } catch {
    owner = null;
  }
}

/** Only its own: one the other asked for, or the viewer's, stays. */
export function exitFullscreen(who: Who) {
  if (owner !== who) return;
  owner = null;
  if (current() !== document.documentElement) return;
  const doc = document as WebkitDocument;
  try {
    const left = doc.exitFullscreen
      ? doc.exitFullscreen()
      : doc.webkitExitFullscreen?.();
    Promise.resolve(left).catch(() => {});
  } catch {
    // Already out.
  }
}

function subscribe(onChange: () => void) {
  const changed = () => {
    // Left by the browser (Esc, the back gesture): no one's any more.
    if (current() === null) owner = null;
    onChange();
  };
  document.addEventListener("fullscreenchange", changed);
  document.addEventListener("webkitfullscreenchange", changed);
  return () => {
    document.removeEventListener("fullscreenchange", changed);
    document.removeEventListener("webkitfullscreenchange", changed);
  };
}

/**
 * While `watching`, the browser's full screen left by the viewer (Esc, the
 * browser's own way out, the back gesture): from the event itself, not a
 * change of state seen in a render (one in, one out between two renders
 * was missed).
 */
export function useFullscreenLeft(watching: boolean, onLeft: () => void) {
  const latest = useRef(onLeft);
  latest.current = onLeft;
  useEffect(() => {
    if (!watching) return;
    const changed = () => {
      if (current() === null) latest.current();
    };
    document.addEventListener("fullscreenchange", changed);
    document.addEventListener("webkitfullscreenchange", changed);
    return () => {
      document.removeEventListener("fullscreenchange", changed);
      document.removeEventListener("webkitfullscreenchange", changed);
    };
  }, [watching]);
}

/** The page is full screen, asked for by this one. */
export function useFullscreen(who: Who): boolean {
  return useSyncExternalStore(
    subscribe,
    () => owner === who && current() === document.documentElement,
    () => false,
  );
}
