import { useSetAtom } from "jotai";
import { AnimatePresence, motion } from "motion/react";
import {
  createContext,
  type ReactNode,
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { createPortal } from "react-dom";
import { useBackLayer } from "../../lib/back-layers";
import { ease, useReducedMotionPref } from "../../lib/motion";
import { SMOOTHING } from "../../lib/squircle-path";
import { windowDialogsAtom } from "../../lib/store";
import { radius, Squircle, SquirclePlate } from "../ui/squircle";
import { dialogMotion, useGrowFrom } from "./grow-from";
import { nudge, useOutsideClick } from "./outside-click";
import { WindowClip } from "./window-clip";
import { useWindowInfo } from "./window-info";

/**
 * How many dialogs this content is inside: a dialog opened here stacks
 * over them all, with its own 压暗层 over the one below (a detail shown as
 * a dialog → its picker → a confirm: three levels). `cover`, from the
 * window dialog it is in: a dialog opened there calls it while it is open,
 * and the one it was opened from waits underneath, out of reach, until it
 * closes (sweep 2026-11-21: Shift+Tab from 确认转账 went back into the 转账
 * form under its 压暗层).
 */
type Inside = { depth: number; cover?: () => () => void };
const InsideDialog = createContext<Inside>({ depth: 0 });
/** In a 红包's panel, which is not a window dialog: nothing to cover. */
const inPanel: Inside = { depth: 1 };

/** Each level's 压暗层 and frame, over the level below. */
const layers = [
  { scrim: "z-40", frame: "z-50" },
  { scrim: "z-[60]", frame: "z-[70]" },
  { scrim: "z-[80]", frame: "z-[90]" },
] as const;

/** A sheet's lower corners past the screen's edge: all a smoothed one spans. */
const past = Math.ceil(radius.window * (1 + SMOOTHING));

/**
 * Another kind of dialog's content (a 红包's panel): a window dialog opened
 * in it stacks over it, its own 压暗层 covering it, as over a window dialog.
 */
export function StacksDialogs({ children }: { children: ReactNode }) {
  return (
    <InsideDialog.Provider value={inPanel}>{children}</InsideDialog.Provider>
  );
}

/**
 * A page's own dialog (a confirmation, a short form): the same frame as the
 * 红包's panels, laid over the whole window. On a phone back closes the top
 * one and only then leaves the page (lib/back-layers.ts); elsewhere it has
 * no history entry — it belongs to what the page is doing, so back still
 * leaves the page. Esc or the 压暗层 cancel (unless busy); the rest of the
 * window is inert meanwhile, and focus returns to where it was.
 */
export function WindowDialog({
  open,
  onClose,
  onClosed,
  labelledBy,
  busy = false,
  firm = false,
  width = "28rem",
  initialFocus,
  nested = false,
  inert = false,
  back = "layer",
  page = false,
  children,
}: {
  open: boolean;
  onClose: () => void;
  /**
   * After the exit animation, once focus is back. For a dialog whose
   * opener went away meanwhile (say 提前结束): put focus somewhere useful.
   */
  onClosed?: () => void;
  labelledBy: string;
  busy?: boolean;
  /**
   * It wants one of its answers: a click outside does not close it but shows
   * so, as while busy. Esc, and back on a phone, still say no.
   */
  firm?: boolean;
  width?: string;
  /**
   * Where focus goes on opening, instead of the dialog itself (this runs
   * after the children's own effects, so they cannot set it themselves).
   */
  initialFocus?: () => HTMLElement | null | undefined;
  /** Opened from another dialog: drawn over it, its own 压暗层 covering it. */
  nested?: boolean;
  /**
   * Another dialog is open over this one: this one waits. Only for one
   * opened beside it (`nested`); one opened from inside it does this by
   * itself.
   */
  inert?: boolean;
  /**
   * `none`: back does nothing of its own to it on a phone either. For one
   * open by the address or by its own history entry (that is already the
   * step back undoes), and for one nobody pressed to open.
   */
  back?: "layer" | "none";
  /**
   * Somebody else's page is in it (an iframe), which scrolls by itself: as
   * large as the window lets it be, on a phone up from the bottom to half
   * the 顶栏, as the 附带网页's sheet. Once opened, what is in it stays when
   * it closes, out of sight and reach: dropped, the page would load anew.
   */
  page?: boolean;
  children: ReactNode;
}) {
  // Opened from inside another dialog (a detail pane shown as one): drawn
  // over it, never beside it at the same level.
  const inside = useContext(InsideDialog);
  const depth = Math.min(
    Math.max(inside.depth, nested ? 1 : 0),
    layers.length - 1,
  );
  const layer = layers[depth] ?? layers[0];
  // Dialogs opened from this one and open now: while there are any, this
  // one waits under their 压暗层, as AppWindow keeps the page under its
  // own, so Tab from them never comes back into it.
  const [covers, setCovers] = useState(0);
  const cover = useCallback(() => {
    setCovers((count) => count + 1);
    return () => setCovers((count) => count - 1);
  }, []);
  const within = useMemo<Inside>(
    () => ({ depth: depth + 1, cover }),
    [depth, cover],
  );
  const latestCover = useRef(inside.cover);
  latestCover.current = inside.cover;
  const latestClosed = useRef(onClosed);
  latestClosed.current = onClosed;
  const latestFocus = useRef(initialFocus);
  latestFocus.current = initialFocus;
  const [host, setHost] = useState<HTMLElement | null>(null);
  const { compact, radius: corner } = useWindowInfo();
  const reduced = useReducedMotionPref();
  // A page's own: a phone's sheet; and there while closed, once opened.
  const sheet = page && corner === 0;
  const [kept, setKept] = useState(false);
  if (page && open && !kept) setKept(true);
  const away = page && !open;
  const latestAway = useRef(away);
  latestAway.current = away;
  const panelRef = useRef<HTMLDivElement>(null);
  const scrimRef = useRef<HTMLDivElement>(null);
  const frameRef = useRef<HTMLDivElement>(null);
  const returnTo = useRef<HTMLElement | null>(null);
  useGrowFrom(panelRef, open && host !== null);

  useLayoutEffect(() => {
    setHost(document.querySelector<HTMLElement>("[data-window-layer]"));
  }, []);

  /** Without its way out: a phone's swipe has already slid it away. */
  const setHidden = useCallback((hidden: boolean) => {
    for (const part of [scrimRef.current, frameRef.current])
      if (part) part.style.visibility = hidden ? "hidden" : "";
  }, []);

  const setOpenCount = useSetAtom(windowDialogsAtom);
  const release = useRef<(() => void) | null>(null);
  useEffect(() => {
    if (!open) return;
    // Opened again before it was gone, it is the same one.
    setHidden(false);
    returnTo.current = document.activeElement as HTMLElement | null;
    // AppWindow makes the stage inert while any page dialog is open.
    setOpenCount((count) => count + 1);
    (latestFocus.current?.() ?? panelRef.current)?.focus({
      preventScroll: true,
    });
    // Over the dialog it was opened from, that one waits meanwhile: only
    // now, once where focus returns to is read and focus is here.
    const uncover = latestCover.current?.();
    let held = true;
    const give = () => {
      if (!held) return;
      held = false;
      setOpenCount((count) => count - 1);
      uncover?.();
    };
    release.current = give;
    return give;
  }, [open, setHidden, setOpenCount]);
  // What it kept out of reach comes back in the commit that closes it, not
  // a frame later: for less motion the exit ends at once, and focus can
  // only return into what is within reach again (sweep 2026-11-21: it fell
  // to the page's body).
  useLayoutEffect(() => {
    if (!open) return;
    return () => release.current?.();
  }, [open]);

  // Busy, it cannot close: a click on its 压暗层 or outside it shows so
  // rather than doing nothing (2026-12-02).
  const cancel = () => {
    if (busy) nudge(panelRef.current);
    else onClose();
  };
  const outside = () => {
    if (firm) nudge(panelRef.current);
    else cancel();
  };
  useOutsideClick(open, outside);
  useBackLayer(open && back === "layer", {
    busy,
    refuse: () => nudge(panelRef.current),
    onBack: (swiped) => {
      if (swiped) setHidden(true);
      onClose();
    },
  });
  const faded = { opacity: 0, transition: { duration: reduced ? 0 : 0.12 } };
  const fade = {
    initial: { opacity: 0 },
    animate: away ? faded : { opacity: 1 },
    exit: faded,
    transition: { duration: reduced ? 0 : 0.18, ease },
  };
  const moves = dialogMotion(compact || sheet, reduced);
  const gone = () => {
    const target = returnTo.current;
    if (target?.isConnected) target.focus({ preventScroll: true });
    // What opened it is gone: focus is still in here, about to go too.
    // Let go of it, so onClosed can tell.
    const focused = document.activeElement;
    if (focused instanceof HTMLElement && panelRef.current?.contains(focused))
      focused.blur();
    latestClosed.current?.();
  };

  if (!host) return null;
  return createPortal(
    <AnimatePresence onExitComplete={gone}>
      {(open || kept) && (
        <>
          <WindowClip key="scrim">
            <motion.div
              ref={scrimRef}
              aria-hidden="true"
              className={`scrim absolute inset-0 ${layer.scrim}`}
              initial={{ opacity: 0 }}
              animate={{ opacity: away ? 0 : 1 }}
              exit={{ opacity: 0 }}
              transition={{ duration: reduced ? 0 : 0.22, ease }}
              // The last of it to go: a page's stays, hidden.
              onAnimationComplete={() => {
                if (!latestAway.current) return;
                setHidden(true);
                gone();
              }}
              onClick={outside}
            />
          </WindowClip>
          <div
            ref={frameRef}
            key="frame"
            className={`pointer-events-none absolute inset-0 flex ${layer.frame} ${
              sheet
                ? "items-end pt-[calc(var(--safe-top)+min(2rem,4cqh))]"
                : compact
                  ? "items-end p-2 pr-[max(0.5rem,var(--safe-right))] pb-[max(0.5rem,var(--safe-bottom))] pl-[max(0.5rem,var(--safe-left))]"
                  : "items-center justify-center p-6 pr-[max(1.5rem,var(--safe-right))] pl-[max(1.5rem,var(--safe-left))]"
            }`}
          >
            <motion.div
              ref={panelRef}
              role="dialog"
              aria-modal="true"
              aria-labelledby={labelledBy}
              tabIndex={-1}
              inert={inert || covers > 0 || away}
              onAnimationEnd={(event) => {
                if (event.animationName.startsWith("hb-dialog-nudge"))
                  event.currentTarget.classList.remove("hb-dialog-nudge");
              }}
              onKeyDown={(event) => {
                if (event.key === "Escape") {
                  // This dialog only, not one it was opened from.
                  event.preventDefault();
                  event.stopPropagation();
                  cancel();
                }
              }}
              className={`pointer-events-auto relative flex w-full flex-col outline-none ${
                page
                  ? "h-full"
                  : compact
                    ? "max-h-[85%]"
                    : "max-h-[min(42rem,100%)]"
              }`}
              style={
                sheet
                  ? { height: `calc(100% + ${past}px)`, marginBottom: -past }
                  : compact
                    ? undefined
                    : { maxWidth: width }
              }
              {...moves}
              animate={away ? moves.exit : moves.animate}
              // The window turning narrow or wide while it is open: from the
              // middle to the bottom (or back), its width tweened, its words
              // rewrapping, never stretched (布局补间).
              data-morph="panel"
            >
              <SquirclePlate
                className="pop-plate"
                radius={sheet ? radius.window : radius.pop}
                {...fade}
              />
              <Squircle radius={sheet ? radius.window : radius.pop}>
                <motion.div
                  className={`glass-pop relative flex min-h-0 flex-1 flex-col ${
                    page
                      ? "overflow-hidden bg-white backdrop-filter-none"
                      : "overflow-y-auto"
                  }`}
                  style={
                    sheet
                      ? {
                          paddingLeft: "var(--safe-left)",
                          paddingRight: "var(--safe-right)",
                          paddingBottom: `calc(var(--safe-bottom) + ${past}px)`,
                        }
                      : undefined
                  }
                  {...fade}
                >
                  <InsideDialog.Provider value={within}>
                    {children}
                  </InsideDialog.Provider>
                </motion.div>
              </Squircle>
            </motion.div>
          </div>
        </>
      )}
    </AnimatePresence>,
    host,
  );
}
