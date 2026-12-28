import { useIsPresent } from "motion/react";
import {
  createContext,
  type ReactNode,
  useContext,
  useMemo,
  useState,
} from "react";
import {
  useWindowInfo,
  type WindowInfo,
  WindowInfoProvider,
  windowSizeNow,
} from "./window-info";

/** A size a page is laid out at, and which side of the lines it is on. */
type Size = {
  width: number | string;
  height: number | string;
  compact: boolean;
  roomy: boolean;
};

/**
 * Where the window is going while the 附带网页 comes or goes beside it (or
 * its sheet under it): its size once there. null while it stands still.
 */
const WindowToContext = createContext<Size | null>(null);

export function WindowToProvider({
  still,
  width,
  height,
  px,
  children,
}: Pick<Size, "width" | "height"> & {
  still: boolean;
  /** The width in px, for the lines the layout goes by. */
  px: number;
  children: ReactNode;
}) {
  const compact = px < 640;
  const roomy = px >= 960;
  // One value for the whole way: what reads it renders at its two ends.
  const to = useMemo(
    () => (still ? null : { width, height, compact, roomy }),
    [still, width, height, compact, roomy],
  );
  return (
    <WindowToContext.Provider value={to}>{children}</WindowToContext.Provider>
  );
}

/**
 * The size a page keeps while the window moves under it, or null: the
 * window's own, whatever that is. A page that comes as the window sets off
 * has the size the window is going to from its first frame on, and one that
 * goes keeps the size it had. So neither is laid out anew at every step of
 * the way, a list is scrolled to where it was left at the size it was left
 * at, and 点开 (card-flight.ts) finds both its ends where they will be. A
 * page that stands there as the window sets off (附带网页 pressed on it)
 * goes along with the window's edge.
 */
function useHeldSize(present: boolean, info: WindowInfo): Size | null {
  const to = useContext(WindowToContext);
  const [kept, setKept] = useState<{
    present: boolean;
    to: Size | null;
    size: Size | null;
  }>({ present, to, size: to });
  if (kept.present === present && kept.to === to) return kept.size;
  let { size } = kept;
  if (!present) {
    if (kept.present)
      size ??= {
        ...windowSizeNow(),
        compact: info.compact,
        roomy: info.roomy,
      };
  } else if (!kept.present || size) size = to;
  setKept({ present, to, size });
  return size;
}

/**
 * One page of the stage (view-stage.tsx), a window to what is in it: the
 * container its cqw, cqh and @wide/window go by, and its useWindowInfo.
 */
export function HeldFrame({ children }: { children: ReactNode }) {
  const present = useIsPresent();
  const info = useWindowInfo();
  const size = useHeldSize(present, info);
  const compact = size ? size.compact : info.compact;
  const roomy = size ? size.roomy : info.roomy;
  const own = useMemo(
    () => ({ compact, roomy, radius: info.radius }),
    [compact, roomy, info.radius],
  );
  return (
    <div
      data-view-frame=""
      data-held={size ? "" : undefined}
      className="grid min-h-0 grid-cols-[minmax(0,1fr)] grid-rows-[minmax(0,1fr)] [container:window/size] [grid-area:stack]"
      style={{
        // Its upper left corner stays on the window's.
        ...(size && {
          width: size.width,
          height: size.height,
          placeSelf: "start",
        }),
        pointerEvents: present ? undefined : "none",
      }}
    >
      <WindowInfoProvider value={own}>{children}</WindowInfoProvider>
    </div>
  );
}
