// 附带网页 (docs/attached-page-design.md): on a 红包 page, the page its
// sender gave it, in a second window. On a wide screen the 红包 window
// narrows to the left — its layout follows the window, so it turns to the
// narrow one by itself — and the page opens on the right, in a window of
// the same make; it narrows, widens or is put away (收起: still loaded, a
// small dock at the screen's edge says so and closes it for good). On a
// narrow one it is a sheet pulled up from the bottom. The layout changes
// behind a passing blur, the windows' widths moving. Full screen, the
// page's window covers the whole page, the 红包 window still under it.

import { type AttachedPage, withLinkParam } from "@hb/contracts";
import { useLocation, useRouter } from "@tanstack/react-router";
import { atom, useAtom, useAtomValue, useSetAtom, useStore } from "jotai";
import {
  ArrowUpRight,
  ChevronsLeft,
  ChevronsRight,
  ChevronUp,
  LoaderCircle,
  Maximize2,
  Minimize2,
  PanelRightClose,
  PanelRightOpen,
  RotateCw,
  X,
} from "lucide-react";
import {
  AnimatePresence,
  animate,
  type MotionValue,
  motion,
  useDragControls,
  useIsPresent,
  useMotionValue,
} from "motion/react";
import {
  type CSSProperties,
  createContext,
  type HTMLAttributes,
  type ReactNode,
  type PointerEvent as ReactPointerEvent,
  useContext,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { flushSync } from "react-dom";
import { activityKeys, type PublicActivityDetail } from "../../lib/activities";
import {
  activityPath,
  useCurrentActivityId,
  useLinkParam,
} from "../../lib/activity-route";
import { useBootGone } from "../../lib/boot";
import {
  useCachedQueryData,
  useCachedQueryFailed,
} from "../../lib/cached-query";
import {
  canFullscreen,
  enterFullscreen,
  exitFullscreen,
  useFullscreen,
  useFullscreenLeft,
} from "../../lib/fullscreen";
import { judgeNoticesAtom } from "../../lib/judge-notices";
import { ease, useReducedMotionPref } from "../../lib/motion";
import { closeOverlay } from "../../lib/overlay";
import { acceptSite, siteAccepted } from "../../lib/page-risk";
import { useIdentity } from "../../lib/session";
import { windowDialogsAtom } from "../../lib/store";
import { liftedCard, whenLanded } from "../hongbao/card-flight";
import { useOmniboxMode } from "../omnibox/state";
import { Button } from "../ui/button";
import { radius, Squircle, SquirclePlate, SquircleTop } from "../ui/squircle";
import {
  heldAtom,
  pageSilentAtom,
  requestAtom,
  type Stop,
  sheetStopAtom,
  useAttachedPageOpener,
  useMedia,
  WIDE,
} from "./attached-page-state";
import { WindowToProvider } from "./held-frame";
import { dragged, moveBegan, moveEnded } from "./layout-morph";
import { clickOutsideDialogs } from "./outside-click";
import { usePageBridge } from "./page-bridge";
import { PageMark, RiskWords } from "./page-frame";

export { useAttachedPageOpener };

/** Bumped to reload the page (刷新). */
const reloadAtom = atom(0);
/**
 * The page's window covers the whole page (wide screens, open beside the
 * 红包 window only): nothing of the 背景 shows.
 */
export const pageFullAtom = atom(false);

/**
 * The 红包 whose page this browser left open beside it, newest last (the
 * page opens there again on the next visit, docs/attached-page-design.md
 * §2.2). Only this browser's: nothing is sent anywhere.
 */
const REMEMBERED = "hb.attached-page";
const REMEMBERED_MAX = 50;

const rememberedOpen = () => rememberedIds(REMEMBERED);

/**
 * The 红包 whose page the viewer closed (beside it, the sheet pulled back,
 * or 收起 at 打开附带网页？): one that opens by itself does not again
 * (§2.7) until opened by hand.
 */
const CLOSED = "hb.attached-page-closed";

function rememberedIds(key: string): string[] {
  try {
    const saved: unknown = JSON.parse(localStorage.getItem(key) ?? "[]");
    return Array.isArray(saved)
      ? saved.filter((id): id is string => typeof id === "string")
      : [];
  } catch {
    return [];
  }
}

const rememberedClosed = () => rememberedIds(CLOSED);

function rememberOpen(activityId: string, open: boolean) {
  try {
    const keep = (key: string, on: boolean) => {
      const rest = rememberedIds(key).filter((id) => id !== activityId);
      localStorage.setItem(
        key,
        JSON.stringify(
          on ? [...rest, activityId].slice(-REMEMBERED_MAX) : rest,
        ),
      );
    };
    keep(REMEMBERED, open);
    keep(CLOSED, !open);
  } catch {
    // Not kept (a private window): next time it starts hidden.
  }
}

/** Both windows with the line between them: wider than one, not endless. */
const SPLIT_MAX = 1680;
const MAIN_MIN = 380;
const SIDE_MIN = 360;
const GAP = 16;
/** The 红包 window's width when the page beside it is wide. */
const MAIN_BESIDE = 460;
/**
 * The page's window put away: a strip beside the 红包 window's upper right
 * corner, as long as what it holds and no longer than this.
 */
const RAIL = 56;
const RAIL_MAX = 360;
/**
 * Its corners, at every width of the browser (the user, 2026-12-19): the
 * medium window's. The wide window's, on a strip this narrow, came out as
 * half circles.
 */
const RAIL_RADIUS = radius.windowMid;
/** Dragged this far past its end, the line closes the page on letting go. */
const PULL_CLOSE = 96;
/** How much of a pull past the end the windows give (rubber). */
const pullGive = (pull: number) => Math.min(pull, 240) * 0.35;
const MOVE_MS = 520;
/** The page's window is placed by now even where no frame was drawn. */
const PLACE_LATE_MS = 400;
const MOVE_BEZIER = [0.2, 0, 0, 1] as const;
const MOVE = `${MOVE_MS}ms cubic-bezier(${MOVE_BEZIER.join(", ")})`;

function useViewport() {
  return useSyncExternalStore(
    (onChange) => {
      window.addEventListener("resize", onChange);
      return () => window.removeEventListener("resize", onChange);
    },
    () => `${window.innerWidth}x${window.innerHeight}`,
  )
    .split("x")
    .map(Number) as [number, number];
}

/**
 * How far the page reaches under the notch (--safe-top, on narrow screens
 * only), read again as the screen changes.
 */
function useSafeTop(height: number) {
  const [top, setTop] = useState(0);
  // biome-ignore lint/correctness/useExhaustiveDependencies: read again as the screen changes.
  useLayoutEffect(() => {
    const probe = document.createElement("div");
    probe.style.cssText =
      "position:fixed;top:0;visibility:hidden;pointer-events:none;height:var(--safe-top)";
    document.body.append(probe);
    setTop(probe.getBoundingClientRect().height);
    probe.remove();
  }, [height]);
  return top;
}

const hostOf = (url: string) => new URL(url).hostname;

type PageHere = {
  url: string;
  author: string;
  title: string;
  autoOpen: boolean;
  /** The 红包 is played in it alone (meta.pageOnly). */
  only: boolean;
};

/** A page with the SDK says hello as it starts: this long is no answer. */
const GREET_MS = 10_000;

const pageHereOf = (activity: {
  page?: AttachedPage;
  author: { username: string };
  title: string;
  judge?: { pageOnly?: true };
}): PageHere | null =>
  activity.page
    ? {
        url: activity.page.url,
        author: activity.author.username,
        title: activity.title,
        autoOpen: activity.page.autoOpen === true,
        only: activity.judge?.pageOnly === true,
      }
    : null;

/**
 * The 附带网页 of a 红包, from what its page has read (no read of its own):
 * null without one, undefined until the 红包 has been read. `failed`: it
 * could not be.
 */
function useReadPage(activityId: string | null) {
  const userId = useIdentity().user?.id ?? null;
  const key = activityId ? activityKeys.public(activityId, userId) : null;
  // Not as one of its readers: their options become the query's.
  const activity = useCachedQueryData<PublicActivityDetail>(key)?.activity;
  const failed = useCachedQueryFailed(key);
  return { page: activity && pageHereOf(activity), failed };
}

/**
 * The same as its card in 红包广场 says, for the time the 红包 is being
 * read: the window goes to its place as the card grows into the page
 * (card-flight.ts), not once it has.
 */
function pageOnCard(activityId: string) {
  const activity = liftedCard(activityId)?.activity;
  return activity && pageHereOf(activity);
}

/** Opens by itself as its 红包 page is entered (§2.7), unless closed before. */
const opensByItself = (activityId: string, autoOpen: boolean) =>
  autoOpen && !rememberedClosed().includes(activityId);

/** Whose page this is, said wherever it is named. */
const fromLine = (author: string | null) =>
  author ? `来自 @${author} 的红包` : "红包作者附带的网页";

/**
 * Full screen, the title bar is one thin line (2026-12-21, the user chose
 * 甲 over a floating pill: a page's own layout is its own, a pill would
 * cover some of it): whose 红包 and the address.
 */
const thinLine = (author: string | null, host: string) =>
  author ? `@${author} · ${host}` : host;

/** The thin bar's height; and the title bar's, beside the 红包 window. */
const BAR_THIN = 32;

/** The 红包 window's frame as the layout sets it (AppWindow reads it). */
type Frame = {
  /** Its width beside the page; null: the frame's own (app-window-frame). */
  width: number | null;
  /** Its height above the sheet (narrow screens); null: the frame's own. */
  height: string | null;
  /** Moves on at each change of layout: the passing blur. */
  tick: number;
  /** While the widths move (not while dragged). */
  moving: boolean;
  /** While the 红包 window's height moves (the sheet came or went). */
  lifting: boolean;
  /** While the line between the windows is dragged: both stay blurred. */
  holding: boolean;
  /** Under the page's window gone full screen: where it was, out of reach. */
  covered: boolean;
};
const FrameContext = createContext<Frame>({
  width: null,
  height: null,
  tick: 0,
  moving: false,
  lifting: false,
  holding: false,
  covered: false,
});
export const useAttachedFrame = () => useContext(FrameContext);

/** The 红包 window frame's inline style. */
export function attachedFrameStyle(frame: Frame): CSSProperties {
  return {
    width: frame.width ?? undefined,
    height: frame.height ?? undefined,
    // Only what this change moves: a browser window dragged past 900 must
    // not leave the window's width trailing behind.
    transition:
      [frame.moving && `width ${MOVE}`, frame.lifting && `height ${MOVE}`]
        .filter(Boolean)
        .join(", ") || undefined,
  };
}

/**
 * A passing blur each time `tick` moves on (the layout changed), and one
 * held while `hold` (the line between the windows dragged), let go slowly:
 * a veil over the window whose backdrop-filter blurs what lies under it. A
 * filter on the window itself would fade its edges into the transparent
 * beyond them, a pale ring; a backdrop blur mirrors its edges instead. The
 * veil is only there while it blurs. A change of layout that comes as a
 * hold is let go (the line dragged past its end and released, closing the
 * page) carries the held blur on: it stays until the windows are in place,
 * never clearing and blurring again on the way.
 */
export function MorphVeil({
  tick,
  hold = false,
  style,
  ...rest
}: { tick: number; hold?: boolean } & Omit<
  HTMLAttributes<HTMLDivElement>,
  "children"
>) {
  const reduced = useReducedMotionPref();
  const [pulse, setPulse] = useState({ n: 0, carried: false });
  const [releasing, setReleasing] = useState(false);
  // From tick 0: mounted after a change (the page window coming with the
  // layout), it still passes.
  const [seen, setSeen] = useState({ tick: 0, hold });
  if (seen.tick !== tick || seen.hold !== hold) {
    setSeen({ tick, hold });
    if (tick !== seen.tick && tick > 0 && !hold) {
      setPulse({ n: tick, carried: seen.hold || releasing });
      setReleasing(false);
    } else if (seen.hold && !hold) setReleasing(true);
  }
  if (reduced) return null;
  const veil = {
    "aria-hidden": true,
    "data-morph-veil": "",
    ...(rest as object),
    className: "pointer-events-none absolute inset-0 z-[100]",
    style,
  };
  if (hold || releasing)
    return (
      <motion.div
        key="held"
        {...veil}
        initial={{ backdropFilter: "blur(0px)" }}
        animate={{ backdropFilter: hold ? "blur(10px)" : "blur(0px)" }}
        transition={{ duration: hold ? 0.22 : 0.45, ease }}
        onAnimationComplete={() => {
          if (!hold) setReleasing(false);
        }}
      />
    );
  if (pulse.n === 0) return null;
  const from = pulse.carried ? "blur(10px)" : "blur(0px)";
  return (
    <motion.div
      key={`pulse-${pulse.n}`}
      {...veil}
      initial={{ backdropFilter: from }}
      animate={{
        backdropFilter: [from, "blur(12px)", "blur(12px)", "blur(0px)"],
      }}
      transition={{
        duration: 0.68,
        times: [0, 0.22, 0.7, 1],
        ease: "easeInOut",
      }}
      onAnimationComplete={() => setPulse({ n: 0, carried: false })}
    />
  );
}

/**
 * What the page may do (§3, as freely as is safe, for those who build
 * on it): run, send forms, open windows (to log in), show its own
 * dialogs, download, lock the pointer and the screen's turn, go full
 * screen, write the clipboard, play sound and video, read how the phone
 * is tilted and moved (games steer by it; an iPhone asks first, on a tap in
 * the page), and ask (on a click) for its own cookies (the Storage Access
 * API). Never move this page away,
 * nor use the camera, the microphone, the place or payments (their prompts
 * would bear this site's name). It is told which 红包 page it is on.
 */
export const PAGE_SANDBOX = [
  "allow-scripts",
  "allow-forms",
  "allow-same-origin",
  "allow-popups",
  "allow-popups-to-escape-sandbox",
  "allow-modals",
  "allow-downloads",
  "allow-pointer-lock",
  "allow-orientation-lock",
  "allow-presentation",
  "allow-storage-access-by-user-activation",
].join(" ");
export const PAGE_FEATURES = [
  "fullscreen",
  "clipboard-write",
  "autoplay",
  "encrypted-media",
  "picture-in-picture",
  "web-share",
  "screen-wake-lock",
  "gamepad",
  // deviceorientation needs all three in Safari, the first two in Chrome.
  // An iPhone's prompt names this site (Safari names only the top one), but
  // all it gives is how the phone is tilted and moved.
  "accelerometer",
  "gyroscope",
  "magnetometer",
  "storage-access",
].join("; ");

/**
 * The page itself: its own origin, never this site's; only what the SDK
 * asks is heard from it (page-bridge.ts). It loads the first time it is
 * opened (beside the 红包, or the sheet pulled up), not before: only then
 * does its site learn of the visit (the title bar says so), and then it
 * stays. A site not yet accepted in this browser waits for 打开 in its
 * window first (§2.5).
 */
function Page({ url, active }: { url: string; active: boolean }) {
  const reload = useAtomValue(reloadAtom);
  const [held, setHeld] = useAtom(heldAtom);
  const { forId, author, param } = held;
  // What ran is the page last written down: on the way to another 红包's,
  // `url` is already that one's, not yet opened.
  const loaded = held.loaded && held.url === url;
  const store = useStore();
  const request = useSetAtom(requestAtom);
  const site = hostOf(url);
  const accepted = siteAccepted(site);
  // Its window may be there on its card's word alone (pageOnCard); the site
  // is only asked once the 红包 itself has said so.
  const said = useReadPage(forId).page?.url === url;
  useEffect(() => {
    if (active && said && !loaded && accepted)
      setHeld((current) => ({ ...current, loaded: true }));
  }, [active, said, loaded, accepted, setHeld]);
  // Another 链接参数 is another start: the page reads it once, as it loads.
  if (loaded)
    return <PageFrame key={`${url}-${reload}-${param ?? ""}`} url={url} />;
  if (accepted) return null;
  return (
    <PageRisk
      site={site}
      author={author}
      shown={active}
      onOpen={() => {
        acceptSite(site);
        // Pressed before the 红包 has been read: loaded once it has (above).
        setHeld((current) => ({ ...current, loaded: said }));
      }}
      onHide={() => {
        // The viewer closing it (§2.7).
        const forId = store.get(heldAtom).forId;
        if (forId !== null) rememberOpen(forId, false);
        request((current) => ({ n: current.n + 1, open: false }));
      }}
    />
  );
}

/**
 * 打开附带网页？ (§2.5), where the page will be: what it is, before it
 * loads. Closed (or closing), it stays as it was, out of reach.
 */
function PageRisk({
  site,
  author,
  shown,
  onOpen,
  onHide,
}: {
  site: string;
  author: string | null;
  shown: boolean;
  onOpen: () => void;
  onHide: () => void;
}) {
  const titleId = useId();
  return (
    <section
      aria-labelledby={titleId}
      aria-hidden={!shown}
      inert={!shown}
      className="absolute inset-0 overflow-y-auto"
    >
      <div className="grid min-h-full place-items-center px-6 py-8">
        <RiskWords
          titleId={titleId}
          title="打开附带网页？"
          what={`${site} 不是红包站的网页${author ? `，是 @${author} 附带的` : ""}。它能看到你的 IP 和浏览器信息；你登录了的话，还能认出你是哪个 LINUX DO 用户。`}
        >
          <Button onClick={onHide}>收起</Button>
          <Button variant="primary" onClick={onOpen}>
            打开
          </Button>
        </RiskWords>
      </div>
    </section>
  );
}

/**
 * The frame, clear until its page has loaded (a spinner under it), then
 * white under the page in 深色 too: a page made before 深色 may draw dark
 * words on no background of its own.
 */
function PageFrame({ url }: { url: string }) {
  const [ready, setReady] = useState(false);
  const host = hostOf(url);
  const frame = useRef<HTMLIFrameElement>(null);
  const { forId, param } = useAtomValue(heldAtom);
  const greeted = usePageBridge(frame, url, forId, param);
  const setReload = useSetAtom(reloadAtom);
  // Played in it alone (meta.pageOnly): said when it does nothing, as there
  // is no box to go on with instead (docs/judge-hooks-design.md §3).
  const needed = useReadPage(forId).page?.only === true;
  const [late, setLate] = useState(false);
  useEffect(() => {
    if (greeted) return;
    const timer = window.setTimeout(() => setLate(true), GREET_MS);
    return () => window.clearTimeout(timer);
  }, [greeted]);
  const silent = needed && late && !greeted;
  const setSilent = useSetAtom(pageSilentAtom);
  useEffect(() => {
    setSilent(silent);
    return () => setSilent(false);
  }, [silent, setSilent]);
  return (
    <>
      {!ready && (
        <div className="absolute inset-0 grid place-items-center text-ink-3">
          <LoaderCircle
            className="size-5 motion-safe:animate-spin"
            aria-label="正在加载"
          />
        </div>
      )}
      <iframe
        ref={frame}
        data-attached-frame=""
        title={`${host} 的网页`}
        className={`absolute inset-0 size-full border-0 ${ready ? "bg-[#fff]" : ""}`}
        src={url}
        onLoad={() => setReady(true)}
        referrerPolicy="no-referrer-when-downgrade"
        allow={PAGE_FEATURES}
        sandbox={PAGE_SANDBOX}
      />
      <Silent show={silent} onReload={() => setReload((count) => count + 1)} />
    </>
  );
}

/**
 * 这个网页没有反应, over the page's head: it may yet come (this goes by
 * itself then), or be one that says nothing to this page and works all the
 * same, so what is under it stays in reach.
 */
function Silent({ show, onReload }: { show: boolean; onReload: () => void }) {
  const reduced = useReducedMotionPref();
  return (
    <AnimatePresence>
      {show && (
        <motion.div
          className="pointer-events-none absolute inset-x-0 top-0 grid justify-items-center p-4"
          initial={{ opacity: 0, y: reduced ? 0 : -12 }}
          animate={{ opacity: 1, y: 0 }}
          exit={{ opacity: 0, y: reduced ? 0 : -12 }}
          transition={{ duration: 0.26, ease }}
        >
          <Squircle radius={radius.card}>
            <div className="pointer-events-auto flex items-center gap-4 bg-raised py-3 pr-3 pl-5 raised">
              <p role="status" className="text-base text-ink">
                这个网页没有反应
              </p>
              <Button size="sm" variant="primary" onClick={onReload}>
                刷新
              </Button>
            </div>
          </Squircle>
        </motion.div>
      )}
    </AnimatePresence>
  );
}

/**
 * The title bar's buttons: as large as the 顶栏's beside the 红包 window;
 * in the thin bar (full screen), 28.
 */
const BarSize = createContext<"icon-xs" | "icon-sm" | "thin">("icon-xs");

function BarButton({
  label,
  onClick,
  disabled,
  children,
}: {
  label: string;
  onClick: () => void;
  disabled?: boolean;
  children: ReactNode;
}) {
  const size = useContext(BarSize);
  return (
    <Button
      variant="ghost"
      size={size === "thin" ? "icon-xs" : size}
      className={size === "thin" ? "size-7" : undefined}
      aria-label={label}
      title={label}
      disabled={disabled}
      onClick={onClick}
    >
      {children}
    </Button>
  );
}

/**
 * Beside the 红包 window, its title bar: whose 红包 the page comes from and
 * its address, as tall as the 红包 window's 顶栏, its tops in line. The
 * notice under it says the rest.
 */
/**
 * The 附带网页 window's glass (docs/redesign/09-idle-frames.md): its blur
 * only behind the title bar (4rem: the window's bar, the sheet's handle and
 * header; less as the bar thins), a layer of its own behind the window. A page inside a blurring
 * layer, or over one, blurs it again with each of its frames (a game, 60 a
 * second: a whole window's blur each time, measured 2026-11-11); nothing
 * that moves is in this one or over it, nor in a clip with it (a clip the
 * window's size around it took the page in again: 6.3% of the GPU against
 * 4.1% without, measured on Stage). The window over it keeps the
 * glass's ring and light edge, clear over the bar (.window-glass-split).
 */
function GlassBar({
  radius,
  height = "4rem",
}: {
  radius: number | MotionValue<number>;
  /** As tall as what is over it: the bar, thin full screen. */
  height?: string;
}) {
  return (
    <SquircleTop
      radius={radius}
      className="window-glass-bar pointer-events-none absolute inset-x-0 top-0 transition-[height] duration-[260ms]"
      style={{ height }}
    />
  );
}

/** The window's glass, clear behind its title bar however tall that is. */
const glassUnder = (height: string) =>
  ({
    "--glass-bar": height,
    transition: "--glass-bar 260ms",
  }) as CSSProperties;

/** The title's words: two lines, or one thin one full screen. */
function TitleWords({
  host,
  author,
  thin,
}: {
  host: string;
  author: string | null;
  thin: boolean;
}) {
  const reduced = useReducedMotionPref();
  const turn = { duration: reduced ? 0 : 0.26, ease };
  return (
    <span className="relative grid min-w-0 flex-1 text-left">
      <AnimatePresence initial={false} mode="popLayout">
        {thin ? (
          <motion.span
            key="thin"
            className="truncate text-xs font-medium text-ink"
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            transition={turn}
          >
            {thinLine(author, host)}
          </motion.span>
        ) : (
          <motion.span
            key="two"
            className="grid min-w-0 gap-0.5 leading-tight"
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            transition={turn}
          >
            <span className="truncate text-sm font-semibold text-ink">
              {fromLine(author)}
            </span>
            <span className="truncate font-mono text-xs text-ink-3">
              {host}
            </span>
          </motion.span>
        )}
      </AnimatePresence>
    </span>
  );
}

function TitleBar({
  host,
  author,
  thin,
  children,
}: {
  host: string;
  author: string | null;
  /** Full screen: one thin line. */
  thin: boolean;
  children: ReactNode;
}) {
  return (
    <div
      className={`flex shrink-0 items-center border-line border-b transition-[height,padding,gap] duration-[260ms] ${
        thin ? "h-8 gap-2 pr-1 pl-2" : "h-16 gap-3 pr-3 pl-5"
      }`}
    >
      <PageMark small={thin} />
      <TitleWords host={host} author={author} thin={thin} />
      <BarSize.Provider value={thin ? "thin" : "icon-sm"}>
        {/* Each button 12px after the last (Fold), the first after the text. */}
        <span className="-ml-3 flex shrink-0 items-center">{children}</span>
      </BarSize.Provider>
    </div>
  );
}

/**
 * One of the title bar's buttons (36 wide, 12 after the last; 28 and 4 in
 * the thin bar): one that goes, going full screen, folds away, the rest
 * closing up, not popping out; coming back, it opens again.
 */
function Fold({
  shown = true,
  children,
}: {
  shown?: boolean;
  children: ReactNode;
}) {
  const reduced = useReducedMotionPref();
  const thin = useContext(BarSize) === "thin";
  return (
    <AnimatePresence initial={false}>
      {shown && (
        <motion.span
          className="flex shrink-0 justify-end overflow-hidden"
          initial={{ width: 0, marginLeft: 0, opacity: 0 }}
          animate={{
            width: thin ? 28 : 36,
            marginLeft: thin ? 4 : 12,
            opacity: 1,
          }}
          exit={{ width: 0, marginLeft: 0, opacity: 0 }}
          transition={{ duration: reduced ? 0 : 0.26, ease }}
        >
          {children}
        </motion.span>
      )}
    </AnimatePresence>
  );
}

/** Many sites refuse to be shown in another's page: there it opens whole. */
function OpenElsewhere({ url }: { url: string }) {
  return (
    <BarButton
      label="在新标签页打开"
      onClick={() => window.open(url, "_blank", "noopener,noreferrer")}
    >
      <ArrowUpRight />
    </BarButton>
  );
}

function Reload() {
  const { loaded } = useAtomValue(heldAtom);
  const [, setReload] = useAtom(reloadAtom);
  if (!loaded) return null;
  return (
    <BarButton label="刷新" onClick={() => setReload((count) => count + 1)}>
      <RotateCw />
    </BarButton>
  );
}

/** Wide screens: the window beside the 红包's. */
function SideWindow({
  url,
  author,
  title,
  width,
  height,
  cornerRadius,
  open,
  rail,
  away,
  frame,
  sideIsNarrow,
  closing,
  full,
  veilTick,
  onToggleWidth,
  onToggleFull,
  onHide,
  onOpen,
  onClose,
}: {
  url: string;
  author: string | null;
  /** Its 红包's title: written down the strip. */
  title: string | null;
  width: number;
  height: number;
  cornerRadius: number;
  open: boolean;
  /**
   * 停靠条 (§2.8): loaded and put away, the window is a strip beside the
   * 红包 window, on every page, until it is opened again or closed.
   */
  rail: boolean;
  /** Off its 红包's page: opening it goes back there. */
  away: boolean;
  frame: Frame;
  sideIsNarrow: boolean;
  /** The line is dragged past its end: let go and the page is put away. */
  closing: boolean;
  /** Over the whole page, the 红包 window still where it was under it. */
  full: boolean;
  /** Its own passing blur: each change of layout, and full screen. */
  veilTick: number;
  onToggleWidth: () => void;
  onToggleFull: () => void;
  onHide: () => void;
  /** The strip opened again. */
  onOpen: () => void;
  /** × on the strip: the page is closed. */
  onClose: () => void;
}) {
  const reduced = useReducedMotionPref();
  const { loaded } = useAtomValue(heldAtom);
  const dialogOpen = useWindowDialogOpen();
  const asked = useAtomValue(judgeNoticesAtom) !== null;
  const host = hostOf(url);
  const shown = open || rail;
  const openLabel = away
    ? `回到红包页，展开附带网页：${host}`
    : `展开附带网页：${host}`;
  // The window's own parts and the strip's change places by fading; what
  // is not seen is not drawn (the page inside keeps running).
  const fade = reduced ? undefined : "opacity 200ms, visibility 200ms";
  // The strip is as long as what it holds: down to the end of the title,
  // which is cut short past RAIL_MAX. Measured where the title starts and
  // how long it is written out whole.
  const label = useRef<HTMLSpanElement>(null);
  const railText = title ?? host;
  const [natural, setNatural] = useState(200);
  // biome-ignore lint/correctness/useExhaustiveDependencies: measured again when the words change.
  useLayoutEffect(() => {
    const words = label.current;
    if (!words) return;
    // The words' own length, whatever room their box has just now.
    const range = document.createRange();
    range.selectNodeContents(words);
    const length = range.getBoundingClientRect().height;
    setNatural(Math.ceil(words.offsetTop + length + 20));
  }, [railText, rail]);
  const railHeight = Math.min(natural, RAIL_MAX, height);
  // Tall as the 红包 window while it is open, short as a strip; closed
  // from the strip (×) it goes as it is, and is tall again once gone.
  const [short, setShort] = useState(rail);
  if (rail && !short) setShort(true);
  else if (short && (open || (!rail && !frame.moving))) setShort(false);
  // The page in it keeps the open window's height from the strip until the
  // window has opened again: it is not laid out anew at every step of the
  // way. Otherwise it follows the window (full screen and back).
  const [folded, setFolded] = useState(false);
  if (short && !open && !folded) setFolded(true);
  else if (folded && open && !frame.moving) setFolded(false);
  const router = useRouter();
  // Full screen, the window reaches from its place in the row (kept, so
  // nothing beside it moves) to the page's edges: where that place is,
  // read as it goes (its first frame already starts from there) and again
  // as the browser window changes.
  const place = useRef<HTMLDivElement>(null);
  const [at, setAt] = useState({ x: 0, y: 0 });
  const readPlace = () => {
    const box = place.current?.getBoundingClientRect();
    if (box)
      setAt((current) =>
        current.x === box.left && current.y === box.top
          ? current
          : { x: box.left, y: box.top },
      );
  };
  // Each render while full screen (the layout renders it again as the
  // browser window is resized), before it is painted.
  useLayoutEffect(() => {
    if (full) readPlace();
  });
  // Its corners square off as it reaches the edges, and round again.
  const corner = useMotionValue(cornerRadius);
  const moving = frame.moving;
  const stripped = short && !open;
  useEffect(() => {
    const to = full ? 0 : stripped ? RAIL_RADIUS : cornerRadius;
    if (reduced || !moving) {
      corner.set(to);
      return;
    }
    const controls = animate(corner, to, {
      duration: MOVE_MS / 1000,
      ease: [...MOVE_BEZIER],
    });
    return () => controls.stop();
  }, [full, stripped, cornerRadius, reduced, moving, corner]);
  // Where the window is drawn, in its place or over the whole page.
  const box = {
    ...(full
      ? { left: -at.x, top: -at.y, width: "100vw", height: "100dvh" }
      : { left: 0, top: 0, width: "100%", height: "100%" }),
    transition: moving
      ? `left ${MOVE}, top ${MOVE}, width ${MOVE}, height ${MOVE}`
      : undefined,
  };
  return (
    // Over all of the 红包 window's parts (they stack with the desktop's:
    // the 指令框, its dialogs, its passing blur at 100), which only meet it
    // full screen.
    <div
      ref={place}
      className="relative z-[120] shrink-0 self-start"
      style={{
        height: stripped ? railHeight : height,
        width: open ? width : rail ? RAIL : 0,
        marginLeft: shown ? GAP : 0,
        opacity: shown ? 1 : 0,
        transition: frame.moving
          ? `width ${MOVE}, height ${MOVE}, margin-left ${MOVE}, opacity ${MOVE}`
          : undefined,
      }}
      aria-hidden={!shown}
      inert={!shown}
    >
      <div
        className="absolute"
        style={box}
        // Waiting with the 红包 window's page while one of its dialogs is
        // open.
        inert={dialogOpen}
      >
        <SquirclePlate className="window-plate" radius={corner} />
        <GlassBar radius={corner} height={full ? `${BAR_THIN}px` : "4rem"} />
        <Squircle radius={corner}>
          <div
            className="window-glass window-glass-split absolute inset-0 overflow-hidden"
            style={glassUnder(full ? `${BAR_THIN}px` : "4rem")}
          >
            <div
              className="absolute top-0 left-0 flex w-full flex-col"
              style={{
                minWidth: SIDE_MIN,
                height: folded ? height : "100%",
                opacity: open ? 1 : 0,
                visibility: open ? "visible" : "hidden",
                transition: fade,
              }}
              aria-hidden={!open}
              inert={!open}
            >
              <TitleBar host={host} author={author} thin={full}>
                <Fold shown={loaded}>
                  <Reload />
                </Fold>
                {/* Full screen, only what is for the page itself stays. */}
                <Fold shown={!full}>
                  <OpenElsewhere url={url} />
                </Fold>
                <Fold shown={!full}>
                  <BarButton
                    label={sideIsNarrow ? "放宽" : "收窄"}
                    onClick={onToggleWidth}
                  >
                    {sideIsNarrow ? <PanelRightOpen /> : <PanelRightClose />}
                  </BarButton>
                </Fold>
                <Fold>
                  <BarButton
                    label={full ? "退出全屏" : "全屏"}
                    onClick={() => {
                      if (!full) readPlace();
                      onToggleFull();
                    }}
                  >
                    <motion.span
                      key={full ? "leave" : "enter"}
                      className="grid"
                      initial={{ opacity: 0, scale: reduced ? 1 : 0.6 }}
                      animate={{ opacity: 1, scale: 1 }}
                      transition={{ duration: reduced ? 0 : 0.2, ease }}
                    >
                      {full ? <Minimize2 /> : <Maximize2 />}
                    </motion.span>
                  </BarButton>
                </Fold>
                {/* Put away, not closed: the dock at the screen's edge
                    closes it (§2.8). Nothing loaded, nothing to keep. */}
                <Fold shown={!full}>
                  <BarButton
                    label={loaded ? "收起（网页不会关闭）" : "收起"}
                    onClick={onHide}
                  >
                    <ChevronsRight />
                  </BarButton>
                </Fold>
              </TitleBar>
              {/* While the line is dragged the page takes no pointer: over
                its frame the moves would go to it, not to the line. */}
              <div
                className={`relative min-h-0 flex-1 bg-white/60 ${
                  frame.holding ? "pointer-events-none" : ""
                }`}
              >
                <Page url={url} active={open} />
              </div>
            </div>
            {/* 停靠条, top to bottom (2026-12-19, the user's order): 关闭 in
                line with the 顶栏's buttons, then all the rest opens it:
                展开, the page's mark, and its 红包's title written down
                the strip, cut short where the strip ends. */}
            <div
              data-page-dock=""
              className="absolute inset-0 flex flex-col items-center"
              style={{
                opacity: rail ? 1 : 0,
                visibility: rail ? "visible" : "hidden",
                transition: fade,
              }}
              aria-hidden={!rail}
              inert={!rail}
            >
              <div className="grid h-16 shrink-0 place-items-center">
                <Button
                  variant="ghost"
                  size="icon-sm"
                  aria-label="关闭附带网页"
                  title="关闭附带网页"
                  onClick={onClose}
                >
                  <X />
                </Button>
              </div>
              <button
                type="button"
                aria-label={openLabel}
                title={openLabel}
                onClick={onOpen}
                className="group flex min-h-0 w-full flex-1 flex-col items-center gap-3 pt-3 pb-5"
              >
                <ChevronsLeft
                  aria-hidden="true"
                  className="size-[18px] shrink-0 text-ink-2 transition-[translate,color] duration-150 group-hover:-translate-x-0.5 group-hover:text-accent"
                />
                <PageMark />
                <span
                  ref={label}
                  className="min-h-0 flex-1 truncate text-start text-sm font-semibold tracking-[0.08em] text-ink [writing-mode:vertical-rl]"
                >
                  {railText}
                </span>
              </button>
            </div>
            <MorphVeil tick={veilTick} hold={frame.holding} />
            {/* 预留微通知 is asked in the 红包 window beside it: dimmed, so
                the eye goes there (2026-12-29: they kept pressing here). */}
            <AnimatePresence>
              {asked && (
                <motion.div
                  key="asked"
                  aria-hidden="true"
                  className="pointer-events-none absolute inset-0 z-[105] bg-[rgb(20_8_10/0.45)]"
                  initial={{ opacity: 0 }}
                  animate={{ opacity: 1 }}
                  exit={{ opacity: 0 }}
                  transition={{ duration: reduced ? 0 : 0.22, ease }}
                />
              )}
            </AnimatePresence>
            {/* Dragged past its end: the whole window under a red blur. */}
            <AnimatePresence>
              {closing && (
                <motion.div
                  key="closing"
                  role="status"
                  className="absolute inset-0 z-[110] grid place-items-center bg-[rgb(176_18_40/0.45)] text-[#fff] backdrop-blur-md backdrop-saturate-150 solid:bg-[rgb(150_16_34/0.97)]"
                  initial={{ opacity: 0 }}
                  animate={{ opacity: 1 }}
                  exit={{ opacity: 0 }}
                  transition={{ duration: reduced ? 0 : 0.16, ease }}
                >
                  <span className="grid justify-items-center gap-3 px-6 text-center">
                    <motion.span
                      className="grid size-14 place-items-center rounded-full bg-white/20 ring-1 ring-white/50"
                      initial={{ scale: reduced ? 1 : 0.6 }}
                      animate={{ scale: 1 }}
                      transition={
                        reduced
                          ? { duration: 0 }
                          : { type: "spring", stiffness: 520, damping: 22 }
                      }
                    >
                      <ChevronsRight className="size-7" aria-hidden="true" />
                    </motion.span>
                    <span className="text-base font-semibold">
                      松手收起网页
                    </span>
                    <span className="text-xs text-[rgb(255_255_255/0.8)]">
                      往回拖可以取消
                    </span>
                  </span>
                </motion.div>
              )}
            </AnimatePresence>
          </div>
        </Squircle>
      </div>
      {/* Over it while a dialog is open, unseen: a click here is the
          dialog's, as one on its 压暗层 is (outside-click.ts), rather than
          nothing at all (2026-12-02). */}
      {open && dialogOpen && (
        <div
          aria-hidden="true"
          className="absolute z-[999] cursor-default"
          style={box}
          onClick={() => {
            if (!clickOutsideDialogs()) closeOverlay(router);
          }}
        />
      )}
    </div>
  );
}

/** Between the two windows: drag (or arrow keys) to move the line. */
function Divider({
  value,
  min,
  max,
  armed,
  onChange,
  onDragging,
}: {
  value: number;
  min: number;
  max: number;
  /** Dragged past its end: the page closes on letting go. */
  armed: boolean;
  /** The width asked for, not held to min and max. */
  onChange: (width: number) => void;
  onDragging: (dragging: boolean) => void;
}) {
  const start = useRef<{ x: number; width: number } | null>(null);
  // Fading out, the drag it was in is over (Back pressed meanwhile).
  const present = useIsPresent();
  const end = () => {
    if (!start.current) return;
    start.current = null;
    if (present) onDragging(false);
  };
  return (
    // biome-ignore lint/a11y/useSemanticElements: a window splitter (WAI-ARIA) is a focusable separator; <hr> can't be one
    <div
      role="separator"
      tabIndex={0}
      aria-orientation="vertical"
      aria-label="拖动调整两个窗口的宽度"
      aria-valuenow={Math.round(Math.min(value, max))}
      aria-valuemin={min}
      aria-valuemax={max}
      className="group absolute top-1/2 z-10 grid h-28 w-4 -translate-x-1/2 -translate-y-1/2 cursor-col-resize touch-none place-items-center outline-none"
      onPointerDown={(event) => {
        start.current = { x: event.clientX, width: value };
        event.currentTarget.setPointerCapture(event.pointerId);
        onDragging(true);
      }}
      onPointerMove={(event) => {
        if (!start.current || !present) return;
        onChange(start.current.width + event.clientX - start.current.x);
      }}
      onPointerUp={end}
      onPointerCancel={end}
      onKeyDown={(event) => {
        const step = event.shiftKey ? 80 : 24;
        if (event.key === "ArrowLeft") onChange(value - step);
        else if (event.key === "ArrowRight") onChange(value + step);
        else return;
        event.preventDefault();
      }}
    >
      {/* White on the desktop's crimson in both themes: bg-white turns
          dark-grey in dark, where the bar (the separator's only focus cue)
          was 1.1:1 (sweep 2026-11-21). */}
      <span
        className={`h-12 w-1 rounded-full shadow-sm transition-[background-color,height] group-hover:h-16 group-focus-visible:h-16 ${armed ? "h-16 bg-danger" : "bg-[rgb(255_255_255/0.45)] group-hover:bg-[#fff] group-focus-visible:bg-[#fff]"}`}
      />
    </div>
  );
}

/** Which lower corner the pill is in: where the viewer last left it. */
const DOCK_SIDE = "hb.attached-page-dock";
type DockSide = "left" | "right";

function rememberedSide(): DockSide {
  try {
    return localStorage.getItem(DOCK_SIDE) === "left" ? "left" : "right";
  } catch {
    return "right";
  }
}

/** Let go faster than this sideways, it goes that way. */
const DOCK_FLICK = 600;

/**
 * 停靠 (§2.8): a page that is loaded but out of sight stays on the screen,
 * and only × there closes it, with whatever it was playing. A page that is
 * not closed is always seen. On a wide screen its window narrows to a strip
 * beside the 红包 window (SideWindow's `rail`); on a narrow one its 红包's
 * page has the sheet's bar, and every other page this pill in a lower
 * corner: its mark goes back to the 红包's page and pulls the sheet up. It
 * can be dragged out of the way (2026-12-21, the user): let go, it goes to
 * the lower corner on that side, and stays in it.
 */
function DockPill({
  host,
  inert,
  onOpen,
  onClose,
}: {
  host: string;
  inert: boolean;
  onOpen: () => void;
  onClose: () => void;
}) {
  const reduced = useReducedMotionPref();
  const open = `回到红包页，展开附带网页：${host}`;
  const [side, setSide] = useState<DockSide>(rememberedSide);
  const out = side === "right" ? "130%" : "-130%";
  const x = useMotionValue(0);
  const y = useMotionValue(0);
  const pill = useRef<HTMLDivElement>(null);
  // A drag ends in a click too: that click is not a tap.
  const dragged = useRef(false);
  const tap = (action: () => void) => () => {
    if (!dragged.current) action();
  };
  const land = (velocity: number) => {
    const box = pill.current?.getBoundingClientRect();
    if (!box) return;
    let to: DockSide =
      box.left + box.width / 2 < window.innerWidth / 2 ? "left" : "right";
    if (velocity > DOCK_FLICK) to = "right";
    if (velocity < -DOCK_FLICK) to = "left";
    if (to !== side) {
      // Held in its corner on the other side, from where it was let go.
      flushSync(() => setSide(to));
      const moved = pill.current?.getBoundingClientRect();
      if (moved) x.set(x.get() + box.left - moved.left);
      try {
        localStorage.setItem(DOCK_SIDE, to);
      } catch {
        // Not kept (a private window): next time it is on the right.
      }
    }
    const home = reduced
      ? { duration: 0 }
      : { type: "spring" as const, stiffness: 420, damping: 34 };
    animate(x, 0, home);
    animate(y, 0, home);
  };
  return (
    <motion.div
      data-page-dock=""
      data-side={side}
      className={`fixed bottom-[max(0.75rem,var(--safe-bottom))] z-40 ${
        side === "right"
          ? "right-[calc(0.75rem+var(--safe-right))]"
          : "left-[calc(0.75rem+var(--safe-left))]"
      }`}
      // In from the edge as the sheet goes, out to it again.
      initial={{ x: out, opacity: 0 }}
      animate={{
        x: 0,
        opacity: 1,
        transition: {
          duration: reduced ? 0 : 0.36,
          ease,
          delay: reduced ? 0 : 0.24,
        },
      }}
      exit={{
        x: out,
        opacity: 0,
        transition: { duration: reduced ? 0 : 0.2, ease },
      }}
      inert={inert}
    >
      <motion.div
        ref={pill}
        className="relative touch-none"
        style={{ x, y }}
        drag
        dragMomentum={false}
        onPointerDown={() => {
          dragged.current = false;
        }}
        onDragStart={() => {
          dragged.current = true;
        }}
        onDragEnd={(_, info) => land(info.velocity.x)}
      >
        <SquirclePlate className="pop-plate" radius={radius.pop} />
        <Squircle radius={radius.pop}>
          <div className="glass-pop relative flex items-center gap-1 p-1.5">
            <button
              type="button"
              aria-label={open}
              title={open}
              onClick={tap(onOpen)}
              className="flex items-center rounded-full"
            >
              <PageMark />
            </button>
            <Button
              variant="ghost"
              size="icon-xs"
              aria-label="关闭附带网页"
              title="关闭附带网页"
              onClick={tap(onClose)}
            >
              <X />
            </Button>
          </div>
        </Squircle>
      </motion.div>
    </motion.div>
  );
}

const SHEET_PEEK = 68;
/**
 * Pulled up, the sheet leaves half the 顶栏 in sight above it (the 顶栏's
 * 64, under the notch: 2026-12-21, the user, for more of the page).
 */
const SHEET_GAP = 32;
/**
 * The sheet has stepped aside for the 红包 window's dialog: it is below the
 * screen, and the window reaches the screen's bottom until it is back.
 */
const sheetAwayAtom = atom(false);

/**
 * The sheet's head, the same down and up (2026-10-26, the user: the icon
 * shrank, the address jumped, the buttons popped in and the colours
 * snapped): the mark and the address stay where they are; only the line
 * above the address changes, sliding (上拉查看附带网页 ↔ whose 红包 it comes
 * from); the arrow turns over; 刷新 and 在新标签页打开 open beside it; the
 * line under the head fades in. Down, all of it pulls the sheet up; up, it
 * lets it down. Down with its page loaded, the bar is the page's dock
 * (§2.8): × opens where 刷新 was, before the arrow (which stays at the
 * edge), and closes the page.
 */
function SheetHeader({
  url,
  host,
  author,
  up,
  thin,
  loaded,
  canFull,
  onToggle,
  onToggleFull,
  onClose,
  onPointerDown,
}: {
  url: string;
  host: string;
  author: string | null;
  up: boolean;
  /** Full screen: the thin bar, only 刷新 and 退出全屏 on it. */
  thin: boolean;
  /** Its page is loaded (and running, down or up). */
  loaded: boolean;
  /** The browser has a full screen of its own (not an iPhone's). */
  canFull: boolean;
  onToggle: () => void;
  onToggleFull: () => void;
  onClose: () => void;
  onPointerDown: (event: ReactPointerEvent) => void;
}) {
  const reduced = useReducedMotionPref();
  const shift = reduced ? 0 : 10;
  const turn = { duration: reduced ? 0 : 0.26, ease };
  // A button up only: it opens from nothing beside the arrow.
  const grow = {
    className: "flex shrink-0 justify-center overflow-hidden",
    initial: { width: 0, opacity: 0 },
    animate: { width: thin ? 28 : 32, opacity: 1 },
    exit: { width: 0, opacity: 0 },
    transition: turn,
  };
  return (
    <div
      className={`flex shrink-0 touch-none items-center gap-1 transition-[box-shadow,height,padding] duration-[260ms] ${
        thin ? "pr-1 pl-2" : "pr-2 pl-4"
      } ${
        up
          ? "shadow-[inset_0_-1px_0_var(--color-line)]"
          : "shadow-[inset_0_-1px_0_transparent]"
      }`}
      // Full screen the notch's strip is the bar's too.
      style={
        thin
          ? {
              height: `calc(${BAR_THIN}px + var(--safe-top))`,
              paddingTop: "var(--safe-top)",
            }
          : { height: 48 }
      }
      onPointerDown={thin ? undefined : onPointerDown}
    >
      <button
        type="button"
        onClick={onToggle}
        disabled={thin}
        aria-expanded={thin ? undefined : up}
        aria-label={
          thin
            ? thinLine(author, host)
            : up
              ? "收起"
              : `上拉查看附带网页：${host}`
        }
        className={`flex min-w-0 flex-1 items-center self-stretch text-left transition-[gap] duration-[260ms] ${
          thin ? "gap-2" : "gap-3"
        }`}
      >
        <PageMark small={thin} />
        <span className="relative grid min-w-0 flex-1">
          <AnimatePresence initial={false} mode="popLayout">
            {thin ? (
              <motion.span
                key="thin"
                className="truncate text-xs font-medium text-ink"
                initial={{ opacity: 0 }}
                animate={{ opacity: 1 }}
                exit={{ opacity: 0 }}
                transition={turn}
              >
                {thinLine(author, host)}
              </motion.span>
            ) : (
              <motion.span
                key="two"
                className="grid min-w-0 leading-tight"
                initial={{ opacity: 0 }}
                animate={{ opacity: 1 }}
                exit={{ opacity: 0 }}
                transition={turn}
              >
                <span className="relative grid h-5 overflow-hidden">
                  <AnimatePresence initial={false} mode="popLayout">
                    <motion.span
                      key={up ? "from" : "pull"}
                      className="truncate text-sm font-semibold text-ink"
                      initial={{ opacity: 0, y: up ? shift : -shift }}
                      animate={{ opacity: 1, y: 0 }}
                      exit={{ opacity: 0, y: up ? -shift : shift }}
                      transition={turn}
                    >
                      {up ? fromLine(author) : "上拉查看附带网页"}
                    </motion.span>
                  </AnimatePresence>
                </span>
                <span className="truncate font-mono text-xs text-ink-3">
                  {host}
                </span>
              </motion.span>
            )}
          </AnimatePresence>
        </span>
      </button>
      {/* Up: 刷新, 在新标签页打开, 全屏, then the arrow, in the wide title
          bar's order; full screen, 刷新 and 退出全屏. */}
      <BarSize.Provider value={thin ? "thin" : "icon-xs"}>
        <AnimatePresence initial={false}>
          {up && (
            <motion.span key="reload" {...grow}>
              <Reload />
            </motion.span>
          )}
          {up && !thin && (
            <motion.span key="open" {...grow}>
              <OpenElsewhere url={url} />
            </motion.span>
          )}
          {up && canFull && (
            <motion.span key="full" {...grow}>
              <BarButton
                label={thin ? "退出全屏" : "全屏"}
                onClick={onToggleFull}
              >
                <motion.span
                  key={thin ? "leave" : "enter"}
                  className="grid"
                  initial={{ opacity: 0, scale: reduced ? 1 : 0.6 }}
                  animate={{ opacity: 1, scale: 1 }}
                  transition={turn}
                >
                  {thin ? <Minimize2 /> : <Maximize2 />}
                </motion.span>
              </BarButton>
            </motion.span>
          )}
          {!up && loaded && (
            <motion.span key="close" {...grow}>
              <BarButton label="关闭附带网页" onClick={onClose}>
                <X />
              </BarButton>
            </motion.span>
          )}
        </AnimatePresence>
      </BarSize.Provider>
      {/* The same toggle, for a thumb at the edge; the head says it. Full
          screen there is nothing to let down: it folds away. */}
      <AnimatePresence initial={false}>
        {!thin && (
          <motion.span key="toggle" {...grow}>
            <button
              type="button"
              tabIndex={-1}
              aria-hidden="true"
              onClick={onToggle}
              className="grid size-8 shrink-0 place-items-center text-accent"
            >
              {/* Down, it nods up: a CSS animation, on the compositor
                  (driven from script it ran a frame of work for as long
                  as it showed). */}
              <span className={`grid ${up ? "" : "hb-nudge-up"}`}>
                <motion.span
                  className="grid"
                  animate={{ rotate: up ? 180 : 0 }}
                  transition={turn}
                >
                  <ChevronUp className="size-5" />
                </motion.span>
              </span>
            </button>
          </motion.span>
        )}
      </AnimatePresence>
    </div>
  );
}

/**
 * One of the 红包 window's dialogs is open (名单弹窗, 用户卡片, a
 * confirmation): its page is out of reach meanwhile (AppWindow), and so is
 * the page's window beside it (sweep 2026-11-21: Tab from such a dialog
 * went on into it). Not for the expanded 指令框, which leaves the page
 * within reach too.
 */
function useWindowDialogOpen() {
  const panel = useLocation({
    select: (location) => Boolean(location.state.panel),
  });
  const dialogs = useAtomValue(windowDialogsAtom) > 0;
  return panel || dialogs;
}

/**
 * Something of the 红包 window's dims the whole screen: one of its dialogs
 * (名单弹窗, 用户卡片, a confirmation) or its expanded 指令框.
 */
function useWindowCovered() {
  const dialogOpen = useWindowDialogOpen();
  const omnibox = useOmniboxMode() === "expanded";
  return dialogOpen || omnibox;
}

/**
 * Phones: the page in a sheet pulled up from the bottom. It comes up from
 * below with a bounce and, once, nods up as if pulled, until touched. Off
 * a 红包 page it goes below the screen, still loaded. While the 红包
 * window's dialog is open it steps aside, below the screen, and comes back
 * where it was after; the window reaches the bottom meanwhile: the dialog's 压暗层 alone covers the screen, one blur
 * (a 压暗层 of the sheet's own blurred only the sheet, a block of its own).
 * The window grows and shrinks under the sheet, out of sight.
 */
function Sheet({
  url,
  author,
  shown,
  inset,
  onClose,
}: {
  url: string;
  author: string | null;
  shown: boolean;
  inset: number;
  /** × on the bar: the page is closed, the bar as before it was loaded. */
  onClose: () => void;
}) {
  const [, height] = useViewport();
  const safeTop = useSafeTop(height);
  const reduced = useReducedMotionPref();
  const drag = useDragControls();
  const host = hostOf(url);
  const [stop, go] = useAtom(sheetStopAtom);
  const { forId, loaded } = useAtomValue(heldAtom);
  // The viewer's own moves: pulled back is closed, for a 红包 that opens
  // by itself (§2.7); pulled up, open again.
  const settle = (next: Stop) => {
    if (forId !== null && next !== stop) rememberOpen(forId, next === "full");
    if (next === "peek") exitFullscreen("sheet");
    go(next);
  };
  const covered = useWindowCovered() && shown;
  const setAway = useSetAtom(sheetAwayAtom);
  // Until it is touched (or a dialog has come over it), it nods up once
  // after coming in.
  const [touched, setTouched] = useState(false);
  // Where it was when covered: what comes over a pulled-up sheet is the
  // page's own (its hb.submit()'s dialogs, the box its hb.fill() opens),
  // so it goes back up after.
  // Read when it is covered, not followed: asked up meanwhile (the 说明弹窗's
  // button), it stays up.
  const coveredFrom = useRef<Stop | null>(null);
  const stopNow = useRef(stop);
  stopNow.current = stop;
  // Before the frame is painted: the window reaches down while the sheet
  // still covers the bottom.
  useLayoutEffect(() => {
    if (!covered) {
      if (shown && coveredFrom.current === "full") go("full");
      coveredFrom.current = null;
      return;
    }
    coveredFrom.current = stopNow.current;
    go("peek");
    setAway(true);
    setTouched(true);
  }, [covered, shown, go, setAway]);
  const hidden = !shown || covered;
  const up = !hidden && stop !== "peek";
  // Full screen (the browser's own, §2.3): the sheet is the whole screen,
  // its corners square, its bar the thin one. A dialog of the 红包
  // window's comes as ever (the whole document is full screen): the sheet
  // steps aside for it and comes back whole.
  const canFull = canFullscreen();
  const whole = useFullscreen("sheet") && up;
  useEffect(() => {
    if (!shown) exitFullscreen("sheet");
  }, [shown]);
  // How tall it is pulled up: to half the 顶栏, or the whole screen.
  const reach = whole ? height : height - SHEET_GAP - safeTop;
  const offsetOf = (at: Stop) =>
    hidden ? reach + 24 : at === "full" ? 0 : reach - SHEET_PEEK;
  const target = offsetOf(stop);
  const corner = useMotionValue<number>(radius.window);
  useEffect(() => {
    const to = whole ? 0 : radius.window;
    if (reduced) {
      corner.set(to);
      return;
    }
    const controls = animate(corner, to, { duration: 0.26, ease });
    return () => controls.stop();
  }, [whole, reduced, corner]);
  // Behind the bar: the handle and the head down, the head up, the thin
  // bar full screen.
  const bar = whole
    ? `calc(${BAR_THIN}px + var(--safe-top))`
    : up
      ? "3rem"
      : "4rem";
  // Only coming onto the 红包 page bounces: back from a dialog, pulled or
  // let go, a bounce would show the screen's edge under the sheet.
  const [lastShown, setLastShown] = useState(shown);
  const [rising, setRising] = useState(shown);
  if (lastShown !== shown) {
    setLastShown(shown);
    setRising(shown);
  }
  // A drag ends in a click too: that click is not a tap.
  const dragged = useRef(false);
  const nod = !hidden && stop === "peek" && !touched && !reduced;
  return (
    <>
      <AnimatePresence>
        {up && (
          <motion.div
            key="sheet-scrim"
            aria-hidden="true"
            className="fixed inset-0 z-30 bg-[rgb(30_0_6/0.28)] backdrop-blur-[3px] solid:bg-[rgb(30_0_6/0.42)]"
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            transition={{ duration: reduced ? 0 : 0.28, ease }}
            onClick={() => settle("peek")}
          />
        )}
      </AnimatePresence>
      <motion.div
        // A sheet sits on the screen's bottom edge: its lower corners
        // reach past it, out of sight, so only the top ones round.
        className="fixed z-40"
        style={{
          height: reach + radius.window,
          bottom: -radius.window,
          left: whole ? 0 : inset,
          right: whole ? 0 : inset,
          transition: reduced
            ? undefined
            : "height 260ms var(--ease-snappy), left 260ms var(--ease-snappy), right 260ms var(--ease-snappy)",
        }}
        initial={{ y: reach + 24 }}
        animate={{ y: target }}
        transition={
          reduced
            ? { duration: 0 }
            : rising
              ? { type: "spring", damping: 14, stiffness: 260 }
              : { type: "spring", damping: 34, stiffness: 340 }
        }
        onAnimationComplete={() => {
          setRising(false);
          // Back in place: the window ends above it again, under it.
          if (!covered) setAway(false);
        }}
        aria-hidden={hidden}
        inert={hidden}
        drag="y"
        dragListener={false}
        dragControls={drag}
        dragConstraints={{ top: 0, bottom: reach - SHEET_PEEK }}
        dragElastic={0.08}
        dragMomentum={false}
        onDragStart={() => {
          dragged.current = true;
          setTouched(true);
          setRising(false);
        }}
        onDragEnd={(_, info) => {
          // Past halfway, or flicked, it goes the rest of the way.
          const at = offsetOf(stop) + info.offset.y;
          let next: Stop = at < (reach - SHEET_PEEK) / 2 ? "full" : "peek";
          if (info.velocity.y > 500) next = "peek";
          if (info.velocity.y < -500) next = "full";
          settle(next);
        }}
      >
        <motion.div
          className="absolute inset-0"
          animate={nod ? { y: [0, -18, 0, -8, 0] } : { y: 0 }}
          transition={
            nod
              ? {
                  duration: 1.2,
                  delay: 1.1,
                  times: [0, 0.3, 0.55, 0.75, 1],
                  ease: "easeInOut",
                }
              : { duration: 0.2 }
          }
        >
          <SquirclePlate className="window-plate" radius={corner} />
          <GlassBar radius={corner} height={bar} />
          <Squircle radius={corner}>
            <div
              className="window-glass window-glass-split absolute inset-0 overflow-hidden select-none"
              style={glassUnder(bar)}
            >
              {/* Over the glass's light, not under it. */}
              <div className="absolute inset-0 flex flex-col">
                {/* Down only: up, the head is its handle, and the page has
                    the room. */}
                <div
                  aria-hidden="true"
                  className={`grid shrink-0 cursor-grab touch-none place-items-center overflow-hidden transition-[height,opacity] duration-[260ms] ${
                    up ? "h-0 opacity-0" : "h-4"
                  }`}
                  onPointerDown={(event) => drag.start(event)}
                >
                  <span className="h-1 w-10 rounded-full bg-ink-3/40" />
                </div>
                <SheetHeader
                  url={url}
                  host={host}
                  author={author}
                  up={up}
                  thin={whole}
                  loaded={loaded}
                  canFull={canFull}
                  onClose={onClose}
                  onToggleFull={() =>
                    whole ? exitFullscreen("sheet") : enterFullscreen("sheet")
                  }
                  onPointerDown={(event) => {
                    dragged.current = false;
                    drag.start(event);
                  }}
                  onToggle={() => {
                    setTouched(true);
                    if (!dragged.current && !whole)
                      settle(up ? "peek" : "full");
                  }}
                />
                <div className="relative min-h-0 flex-1 bg-white/60 select-text">
                  <Page url={url} active={up} />
                </div>
                {/* Below the screen's edge (its lower corners): nothing. */}
                <div className="shrink-0" style={{ height: radius.window }} />
              </div>
            </div>
          </Squircle>
        </motion.div>
      </motion.div>
    </>
  );
}

/**
 * The 红包 window and, on a 红包 page with a 附带网页, the page beside it
 * (wide screens) or under it (narrow ones). Elsewhere the 红包 window is
 * as always; the page, once loaded, stays loaded, in its dock (§2.8),
 * until it is closed there or another 红包's page is come to.
 */
export function AttachedPageLayout({ children }: { children: ReactNode }) {
  const activityId = useCurrentActivityId();
  const param = useLinkParam(activityId);
  const [kept, setHeld] = useAtom(heldAtom);
  const reduced = useReducedMotionPref();
  const wide = useMedia(WIDE);
  const mid = useMedia("(min-width: 640px) and (min-height: 560px)");
  const roomy = useMedia("(min-width: 1024px) and (min-height: 560px)");
  const [vw, vh] = useViewport();
  const { page: read, failed } = useReadPage(activityId);
  const card =
    read === undefined && activityId !== null && kept.forId !== activityId
      ? pageOnCard(activityId)
      : undefined;
  // One that could not be read has none, but for one still running.
  const page = read !== undefined ? read : failed && !kept.loaded ? null : card;
  const store = useStore();
  const pullSheet = useSetAtom(sheetStopAtom);
  // A 红包's page takes its own (or none); other pages keep what is held.
  // Its own 红包's page, come back to (from the dock) before the 红包 has
  // been read again: what is held stays, still running. A link with another
  // 链接参数 loads it again; one without leaves a page that runs as it is,
  // and is what one not running starts with.
  let held = kept;
  let byItself = false;
  if (
    activityId !== null &&
    (kept.forId !== activityId ||
      (page !== undefined && kept.url !== (page?.url ?? null)))
  ) {
    // 打开红包页时自动打开 (§2.7): beside it, or the sheet pulled up. On a
    // wide screen it opens again where this browser left it open.
    byItself = page ? opensByItself(activityId, page.autoOpen) : false;
    held = {
      forId: activityId,
      url: page?.url ?? null,
      param,
      author: page?.author ?? null,
      title: page?.title ?? null,
      open:
        Boolean(page) &&
        wide &&
        (rememberedOpen().includes(activityId) || byItself),
      loaded: false,
      mainWidth: kept.mainWidth,
    };
  } else if (
    activityId !== null &&
    param !== kept.param &&
    (param !== null || !kept.loaded)
  )
    held = { ...kept, param };
  // In force from this very frame (the page coming is laid out by it), and
  // written down before it is painted.
  // Another 红包 on a phone starts with its bar alone (§2.2).
  useLayoutEffect(() => {
    if (held === kept) return;
    if (held.forId !== kept.forId) pullSheet("peek");
    setHeld(held);
  });
  // The sheet is pulled up once the 红包 itself has been read, not over the
  // card on its way there. Left before that, it is when come back to.
  const pulls = useRef<string | null>(null);
  useLayoutEffect(() => {
    if (byItself && !wide) pulls.current = activityId;
    if (pulls.current === null || activityId === null) return;
    if (pulls.current !== activityId) pulls.current = null;
    else if (read !== undefined) {
      pulls.current = null;
      if (read) pullSheet("full");
    }
  }, [byItself, wide, activityId, read, pullSheet]);
  const url = held.url;
  const onPage =
    url !== null && activityId !== null && held.forId === activityId;
  // The loader and its hand-over (02 §8) come first, whichever of the 红包
  // and the bundle was read first: until the loader has left, nothing of
  // the page shows or moves the 红包 window (a page read early stood alone
  // beside the loader; one read late jumped in). Then it comes as it does
  // when opened by hand.
  const bootGone = useBootGone();
  const here = onPage && bootGone;
  // The page's window is put in its place closed, and opens two frames
  // later: its width, and the 红包 window's, move from there. Put there
  // already open (a 红包 that opens its page by itself, or one this browser
  // left open) it was whole in one frame, the row too wide for the screen
  // and the 红包 window thrown to its left edge (filmed 2026-12-19).
  const [placed, setPlaced] = useState<string | null>(null);
  // Learnt of only now, while the card is still growing into the 红包 page
  // (the card did not say): the way there was measured without it, so it
  // opens once the card is down.
  const [waits, setWaits] = useState(false);
  const learnt = held !== kept && url !== null && kept.forId === activityId;
  useLayoutEffect(() => {
    if (!learnt) return;
    setWaits(true);
    whenLanded(() => setWaits(false));
  }, [learnt]);
  useEffect(() => {
    if (!wide || url === null) {
      setPlaced(null);
      return;
    }
    const place = () => setPlaced(url);
    let second = 0;
    const first = requestAnimationFrame(() => {
      second = requestAnimationFrame(place);
    });
    // A tab that is not being drawn (loaded or left in the background)
    // gets no frames: without this its window stayed out, 附带网页 pressed
    // in beside nothing, until frames came again (seen 2026-12-19).
    const late = window.setTimeout(place, PLACE_LATE_MS);
    return () => {
      cancelAnimationFrame(first);
      cancelAnimationFrame(second);
      window.clearTimeout(late);
    };
  }, [wide, url]);
  // Open beside the 红包 window, or about to be.
  const beside = here && wide && held.open && !waits;
  const split = beside && placed === url;
  // A window whose page is let go while open (on to another 红包's page)
  // closes as any other does, then leaves; its page is gone at once.
  const [side, setSide] = useState({ url, author: held.author });
  if (url !== null && (side.url !== url || side.author !== held.author))
    setSide({ url, author: held.author });
  const sideUrl = url ?? side.url;
  useEffect(() => {
    if (url !== null || sideUrl === null) return;
    const timer = window.setTimeout(
      () => setSide({ url: null, author: null }),
      MOVE_MS + 80,
    );
    return () => window.clearTimeout(timer);
  }, [url, sideUrl]);
  // 停靠条 (§2.8): the page loaded and out of sight, on a wide screen its
  // window narrowed to a strip beside the 红包 window, on every page.
  const rail = url !== null && held.loaded && bootGone && wide && !split;
  // Opened or closed beside the 红包 window (not the phone's sheet): kept
  // for the next visit.
  const forId = held.forId;
  useEffect(() => {
    if (onPage && wide && forId !== null) rememberOpen(forId, held.open);
  }, [onPage, wide, forId, held.open]);
  // The same sizes as app-window-frame; beside the page, the two windows
  // take the desktop's width, up to SPLIT_MAX.
  const frameHeight = roomy ? Math.min(940, vh - 64) : vh - 32;
  const cornerRadius = roomy ? radius.window : radius.windowMid;
  const desk = vw - (roomy ? 64 : 32);
  const both = Math.min(SPLIT_MAX, desk);
  // Beside the strip the 红包 window keeps its own width where the desktop
  // has room for both, and gives the strip its place where it has not.
  const railMain = Math.min(roomy ? 1200 : desk, desk - GAP - RAIL);
  const maxMain = both - GAP - SIDE_MIN;
  // Dragged past the end, the line gives a little and, far enough, closes
  // the page on letting go (dragged back, it does not).
  const [pull, setPull] = useState(0);
  const dragFrom = useRef(MAIN_BESIDE);
  const armed = pull >= PULL_CLOSE;
  const mainWidth =
    Math.max(MAIN_MIN, Math.min(held.mainWidth, maxMain)) + pullGive(pull);
  const sideWidth = both - GAP - mainWidth;
  const sideIsNarrow = sideWidth < SIDE_MIN + 40;

  // Each change of layout moves the widths behind a blur: the page's window
  // (tick), and the 红包 window (blurs) where its page stands there and is
  // laid out anew all the way.
  const [tick, setTick] = useState(0);
  const [blurs, setBlurs] = useState(0);
  const [moving, setMoving] = useState(false);
  const [lifting, setLifting] = useState(false);
  const [dragging, setDragging] = useState(false);
  // On a narrow screen the 红包 window ends where the sheet begins; it
  // grows back, not jumps, when the sheet goes (leaving the 红包 page).
  const sheetBelow = here && !wide;
  // Stepped aside for a dialog: the window reaches the bottom at once (the
  // sheet still covers it), not moving.
  const away = useAtomValue(sheetAwayAtom);
  const above = sheetBelow && !away;
  // Full screen, beside the 红包 window only: closed (leaving the 红包
  // page, the browser window narrowed to the sheet), it is over. It is the
  // browser's own too where there is one (2026-12-21, the user: as on a
  // phone); left there (Esc, the browser's own way out), it is over too.
  const [fullAsked, setFullAsked] = useState(false);
  useFullscreenLeft(fullAsked, () => setFullAsked(false));
  useEffect(() => {
    if (!fullAsked) exitFullscreen("side");
  }, [fullAsked]);
  // A dialog of the 红包 window's comes over it (the SDK's 让这个网页替你提交,
  // a human check, the login card): out of full screen until it closes.
  const windowCovered = useWindowCovered();
  // The page shown draws by itself, a game 60 times a second: until it is
  // out of sight (the sheet steps aside for a dialog) the site is not drawn
  // whole each time (index.html, docs/redesign/09-idle-frames.md §7).
  const pageShown = held.loaded && (split || (sheetBelow && !windowCovered));
  useLayoutEffect(() => {
    const root = document.documentElement;
    root.toggleAttribute("data-page-shown", pageShown);
    return () => root.removeAttribute("data-page-shown");
  }, [pageShown]);
  // The line between the windows waits with the page's window too.
  const windowDialogOpen = useWindowDialogOpen();
  const full = split && fullAsked && !windowCovered;
  const [fullTick, setFullTick] = useState(0);
  const setPageFull = useSetAtom(pageFullAtom);
  useEffect(() => setPageFull(full), [full, setPageFull]);
  const still = beside === split && !moving && !lifting;
  // The page shown came as the window set off, or while it was moving: it
  // has the size it will have (held-frame.tsx), and what grows into it is
  // there to be seen.
  const [came, setCame] = useState(false);
  const [last, setLast] = useState({
    activityId,
    split,
    sheetBelow,
    full,
    rail,
  });
  const comes = last.activityId !== activityId;
  if (comes !== came && (comes || still)) setCame(comes);
  if (
    comes ||
    last.split !== split ||
    last.sheetBelow !== sheetBelow ||
    last.full !== full ||
    last.rail !== rail
  ) {
    setLast({ activityId, split, sheetBelow, full, rail });
    if (!split && fullAsked) setFullAsked(false);
    // Left while the line is dragged (Back): nobody lets go of it any more.
    if (!split && dragging) {
      setDragging(false);
      setPull(0);
    }
    if (!reduced) {
      if (last.split !== split) {
        setTick((count) => count + 1);
        if (!comes && !came) setBlurs((count) => count + 1);
        setMoving(true);
      } else if (last.rail !== rail) {
        // The strip alone coming or going (closed with ×): the 红包 window
        // moves by the strip's width at most, with no blur over it.
        setMoving(true);
      } else if (last.full !== full) {
        setFullTick((count) => count + 1);
        setMoving(true);
      }
      if (last.sheetBelow !== sheetBelow) setLifting(true);
    }
  }
  // Turned round halfway (Back as the page is still opening), the way back
  // has its whole time too: cut short, the width would jump to its end.
  // biome-ignore lint/correctness/useExhaustiveDependencies: each change of layout starts the wait anew.
  useEffect(() => {
    if (!moving && !lifting) return;
    const timer = window.setTimeout(() => {
      setMoving(false);
      setLifting(false);
    }, MOVE_MS + 80);
    return () => window.clearTimeout(timer);
  }, [moving, lifting, last, tick]);
  // 布局补间 goes with the move: what jumps in the 红包 window as its width
  // crosses a layout line is in place when its edge is (layout-morph.ts).
  // biome-ignore lint/correctness/useExhaustiveDependencies: each new width the window is sent to starts the move anew.
  useLayoutEffect(() => {
    if (!moving) return;
    moveBegan(MOVE_MS, MOVE_BEZIER);
    return moveEnded;
  }, [moving, split, rail]);
  useLayoutEffect(() => {
    dragged(dragging);
    return () => dragged(false);
  }, [dragging]);
  const change = (update: () => void) => {
    if (!reduced) {
      setTick((count) => count + 1);
      setBlurs((count) => count + 1);
      setMoving(true);
    }
    update();
  };
  const setOpen = (open: boolean) =>
    change(() => setHeld((current) => ({ ...current, open })));
  // Going full screen or back, only the page's window moves, under its
  // own blur; the 红包 window stays as it is.
  useEffect(() => {
    if (!full) return;
    const leave = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.defaultPrevented) return;
      event.preventDefault();
      setFullAsked(false);
    };
    window.addEventListener("keydown", leave);
    return () => window.removeEventListener("keydown", leave);
  }, [full]);
  // Asked from the 红包 page (附带网页 under 分享, the cover's tag, a
  // note's button).
  const request = useAtomValue(requestAtom);
  const answered = useRef(request.n);
  const setSheetStop = useSetAtom(sheetStopAtom);
  const router = useRouter();
  useEffect(() => {
    if (answered.current === request.n) return;
    answered.current = request.n;
    if (!onPage) return;
    if (!wide) {
      if (!request.open) setSheetStop("peek");
      else {
        // Asked from a dialog (the 说明弹窗): over it the sheet could not
        // come up, so the dialog closes first.
        closeOverlay(router);
        setSheetStop("full");
      }
    } else if (held.open !== request.open) {
      if (!reduced) {
        setTick((count) => count + 1);
        setBlurs((count) => count + 1);
        setMoving(true);
      }
      setHeld((current) => ({ ...current, open: request.open }));
    } else if (request.open)
      // There already, beside the 红包: on to it.
      document.querySelector<HTMLElement>("[data-attached-frame]")?.focus();
  }, [
    request,
    onPage,
    wide,
    held.open,
    reduced,
    router,
    setHeld,
    setSheetStop,
  ]);

  // On a narrow screen the page loaded and out of sight has the sheet's
  // bar on its 红包's page and a pill on every other, which waits while
  // something of the window's covers the screen (it would lie over the
  // 压暗层).
  const pill =
    url !== null &&
    held.loaded &&
    bootGone &&
    !wide &&
    !onPage &&
    !windowCovered;
  // × on the strip, the pill or the sheet's bar: the page is gone, and
  // whatever it was playing; opened again, it loads anew.
  const close = () => {
    const current = store.get(heldAtom);
    if (current.forId !== null) rememberOpen(current.forId, false);
    pullSheet("peek");
    setHeld((now) => ({ ...now, open: false, loaded: false }));
  };
  const openDocked = () => {
    if (onPage) {
      if (wide) setOpen(true);
      else pullSheet("full");
      return;
    }
    // Back on its 红包's page it opens: beside it, or the sheet pulled up.
    setHeld((now) => ({ ...now, open: true }));
    if (!wide) pullSheet("full");
    if (held.forId !== null)
      router.history.push(withLinkParam(activityPath(held.forId), held.param));
  };

  const height = !above
    ? null
    : mid
      ? `calc(100dvh - ${16 + SHEET_PEEK + 8}px)`
      : `calc(100dvh - ${SHEET_PEEK - 20}px)`;
  // Where the window is going (held-frame.tsx), its own size as
  // app-window-frame has it.
  const width = beside ? mainWidth : rail ? railMain : null;
  const [ownWidth, ownHeight, ownPx] = roomy
    ? [
        "min(1200px, calc(100vw - 64px))",
        "min(940px, calc(100dvh - 64px))",
        Math.min(1200, desk),
      ]
    : mid
      ? ["calc(100vw - 32px)", "calc(100dvh - 32px)", desk]
      : ["100vw", "100dvh", vw];
  const frame: Frame = {
    width: split ? mainWidth : rail ? railMain : null,
    height,
    tick: blurs,
    moving: moving && !dragging,
    lifting,
    holding: dragging,
    covered: full,
  };
  return (
    <FrameContext.Provider value={frame}>
      <div
        className={`relative flex items-center justify-center ${above ? (mid ? "mt-4 self-start" : "self-start") : ""}`}
      >
        <WindowToProvider
          still={still}
          width={width ?? ownWidth}
          height={height ?? ownHeight}
          px={width ?? ownPx}
        >
          {children}
        </WindowToProvider>
        {wide && sideUrl !== null && (
          <SideWindow
            url={sideUrl}
            author={url === null ? side.author : held.author}
            title={held.title}
            rail={rail}
            away={!onPage}
            onOpen={openDocked}
            onClose={close}
            width={sideWidth}
            height={frameHeight}
            cornerRadius={cornerRadius}
            open={split}
            frame={frame}
            sideIsNarrow={sideIsNarrow}
            closing={armed}
            full={full}
            veilTick={tick + fullTick}
            onToggleFull={() => {
              // From the click itself: the browser asks for one.
              if (!full) enterFullscreen("side");
              setFullAsked(!full);
            }}
            onToggleWidth={() =>
              change(() =>
                setHeld((current) => ({
                  ...current,
                  mainWidth: sideIsNarrow ? MAIN_BESIDE : maxMain,
                })),
              )
            }
            onHide={() => setOpen(false)}
          />
        )}
        {/* The handle comes once both windows are in place, growing from
            its middle, and goes first (full screen too); it follows the
            line when 收窄 or 放宽 moves it. */}
        <AnimatePresence>
          {split && !full && (
            <div
              key="divider"
              className="absolute inset-y-0"
              style={{
                left: mainWidth + GAP / 2,
                transition: frame.moving ? `left ${MOVE}` : undefined,
              }}
              inert={windowDialogOpen}
            >
              <motion.div
                className="absolute inset-y-0 left-0"
                initial={{ opacity: 0, scaleY: 0.3 }}
                animate={{
                  opacity: 1,
                  scaleY: 1,
                  transition: {
                    delay: reduced ? 0 : (MOVE_MS - 80) / 1000,
                    duration: reduced ? 0 : 0.28,
                    ease,
                  },
                }}
                exit={{
                  opacity: 0,
                  scaleY: 0.3,
                  transition: { duration: reduced ? 0 : 0.12 },
                }}
              >
                <Divider
                  value={mainWidth}
                  min={MAIN_MIN}
                  max={maxMain}
                  armed={armed}
                  onChange={(width) => {
                    if (dragging) setPull(Math.max(0, width - maxMain));
                    setHeld((current) => ({
                      ...current,
                      mainWidth: Math.max(MAIN_MIN, Math.min(width, maxMain)),
                    }));
                  }}
                  onDragging={(on) => {
                    setDragging(on);
                    if (on) {
                      dragFrom.current = Math.min(held.mainWidth, maxMain);
                      return;
                    }
                    setPull(0);
                    // Let go past the end: the page is put away, and opens
                    // again at the width it had before the drag.
                    if (armed)
                      change(() =>
                        setHeld((current) => ({
                          ...current,
                          open: false,
                          mainWidth: dragFrom.current,
                        })),
                      );
                  }}
                />
              </motion.div>
            </div>
          )}
        </AnimatePresence>
      </div>
      {!wide && url !== null && (
        <Sheet
          url={url}
          author={held.author}
          shown={here}
          inset={mid ? 16 : 0}
          onClose={close}
        />
      )}
      <AnimatePresence>
        {pill && url !== null && (
          <DockPill
            key="dock"
            host={hostOf(url)}
            inert={windowDialogOpen}
            onOpen={openDocked}
            onClose={close}
          />
        )}
      </AnimatePresence>
    </FrameContext.Provider>
  );
}
