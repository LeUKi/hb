import {
  createContext,
  type RefObject,
  useContext,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { flushSync } from "react-dom";

/**
 * What the layout goes by: it changes only as the window crosses a line, so
 * whoever reads it renders again then, not in each frame the window is being
 * resized (the 附带网页 opening beside it takes 0.52 s of them). The size
 * itself is `useWindowSize`.
 */
export type WindowInfo = {
  compact: boolean;
  roomy: boolean;
  /** Corner radius of the window's squircle; 0 when it fills the screen. */
  radius: number;
};

const WindowInfoContext = createContext<WindowInfo>({
  compact: false,
  roomy: true,
  radius: 0,
});

export const WindowInfoProvider = WindowInfoContext;

/** The app window's layout: it reacts to the window, not the viewport. */
export function useWindowInfo() {
  return useContext(WindowInfoContext);
}

type WindowSize = { width: number; height: number };
let size: WindowSize = { width: 1200, height: 800 };
const sizeListeners = new Set<(next: WindowSize) => void>();

function setWindowSize(width: number, height: number) {
  if (size.width === width && size.height === height) return;
  size = { width, height };
  for (const listener of sizeListeners) listener(size);
}

/** Its size in this frame, for what is to keep it (held-frame.tsx). */
export const windowSizeNow = () => size;

/**
 * The window's exact size, new in every frame it is being resized: for the
 * layers shaped by it (WindowClip) alone.
 */
export function useWindowSize() {
  return useSizePart(whole);
}

/** Its height alone: a window whose width moves renders nothing again. */
export function useWindowHeight() {
  return useSizePart(heightOf);
}

const whole = (current: WindowSize) => current;
const heightOf = (current: WindowSize) => current.height;

function useSizePart<T>(part: (current: WindowSize) => T) {
  const [current, setCurrent] = useState(() => part(size));
  // Listening before the window's own layout effect measures it (a child's
  // come first): the first paint has the right shape.
  useLayoutEffect(() => {
    const listener = (next: WindowSize) => setCurrent(part(next));
    listener(size);
    sizeListeners.add(listener);
    return () => {
      sizeListeners.delete(listener);
    };
  }, [part]);
  return current;
}

/**
 * A phone, as far as the 指令框 goes: a narrow window, or one that fills the
 * screen (a phone turned sideways is wide, but still full-screen).
 */
export function isPhoneLike(info: WindowInfo) {
  return info.compact || info.radius === 0;
}

let latest: WindowInfo | null = null;

/** The latest measurement, for decisions made outside rendering. */
export function phoneLikeNow() {
  return latest !== null && isPhoneLike(latest);
}

/** The window fills the screen: a phone, upright or sideways. */
export function onPhoneNow() {
  return latest !== null && latest.radius === 0;
}

/**
 * On a phone, and a list's detail opens over it, in a dialog. A short window
 * on a computer fills the screen as well, but has the detail beside the list.
 */
export function detailCoversNow() {
  return onPhoneNow() && latest?.roomy === false;
}

/**
 * Measures the window's border box in fractional px, so every layer's
 * squircle clip matches the glass exactly; resizes commit before the next
 * paint. `onMeasured` runs once each new size has been committed, in the
 * same frame.
 */
export function useMeasuredWindow(
  ref: RefObject<HTMLElement | null>,
  radius: number,
  onMeasured: (width: number) => void,
): WindowInfo {
  const [lines, setLines] = useState({ compact: false, roomy: true });
  const measured = useRef(onMeasured);
  // The observer below runs it itself, after its commit.
  const observing = useRef(false);
  useLayoutEffect(() => {
    measured.current = onMeasured;
  }, [onMeasured]);
  useLayoutEffect(() => {
    const element = ref.current;
    if (!element) return;
    const apply = (width: number, height: number) => {
      setWindowSize(width, height);
      const compact = width < 640;
      // Room for a page beside a side column (list + detail); below it
      // those pages go to one column.
      const roomy = width >= 960;
      setLines((current) =>
        current.compact === compact && current.roomy === roomy
          ? current
          : { compact, roomy },
      );
    };
    const box = element.getBoundingClientRect();
    apply(box.width, box.height);
    const observer = new ResizeObserver(([entry]) => {
      const next = entry?.borderBoxSize?.[0];
      if (!next) return;
      const resized = size.width !== next.inlineSize;
      observing.current = true;
      flushSync(() => apply(next.inlineSize, next.blockSize));
      observing.current = false;
      if (resized) flushSync(() => measured.current(next.inlineSize));
    });
    observer.observe(element);
    return () => observer.disconnect();
  }, [ref]);
  // biome-ignore lint/correctness/useExhaustiveDependencies: measured again once the first size's layout is in place.
  useLayoutEffect(() => {
    if (!observing.current) measured.current(size.width);
  }, [lines]);
  const info = useMemo(() => ({ ...lines, radius }), [lines, radius]);
  useLayoutEffect(() => {
    latest = info;
  }, [info]);
  return info;
}
