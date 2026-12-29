import { ChevronDown, ChevronRight } from "lucide-react";
import { AnimatePresence } from "motion/react";
import {
  type ReactNode,
  type RefObject,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { createPortal } from "react-dom";
import { cn } from "../../lib/cn";
import { useReducedMotionPref } from "../../lib/motion";
import { StandIn } from "../hongbao/password-text";
import { popMotion } from "../shell/grow-from";
import { PopLayer, tabOut } from "../ui/popover";
import { radius, Squircle, SquirclePlate } from "../ui/squircle";

// 🐟额 PLUS (docs/balance-design.md §13): opened by invitation. Its tag is
// gold for those who have it, grey on the 🐟额 page for those who do not;
// on the page it opens a bubble that sets what everyone has beside what
// PLUS adds (in 乱码 for those without it: the words never reach them).

/** The tag itself: gold PLUS, or grey for one who has not opened it. */
export function PlusChip({
  off = false,
  className,
  children,
}: {
  off?: boolean;
  className?: string;
  /** After the word: the clickable tag's arrow. */
  children?: ReactNode;
}) {
  return (
    <Squircle radius={radius.tag}>
      <span
        className={cn(
          "inline-flex h-5 shrink-0 items-center gap-0.5 px-1.5 text-[11px] leading-none font-semibold tracking-[0.08em]",
          off ? "bg-fill-2 text-ink-3" : "bg-gold-soft text-gold-ink",
          className,
        )}
      >
        PLUS
        {children}
      </span>
    </Squircle>
  );
}

/**
 * 🐟额 PLUS named in a title (the invitation's dialog and page): its PLUS
 * as the gold tag, still read as “PLUS”. In a sentence it stays the word.
 */
export function PlusName() {
  return (
    <>
      🐟额 <PlusChip className="align-middle" />
    </>
  );
}

/**
 * A PLUS feature's own mark (balance-design §13): after its button's words
 * or its title. Smaller than the tag on 🐟额's title and never an arrow,
 * since it opens nothing; for the eye only (its button or title keeps its
 * name), with “🐟额 PLUS 才有” on hover.
 */
export function PlusBadge({
  onAccent = false,
  wideOnly = false,
}: {
  onAccent?: boolean;
  /** In a button: only where the row has room (a phone's would wrap). */
  wideOnly?: boolean;
}) {
  return (
    <span
      aria-hidden="true"
      title="🐟额 PLUS 才有"
      className={cn(
        "h-4 shrink-0 items-center rounded-[5px] px-1 align-middle text-[9px] leading-none font-semibold tracking-[0.08em]",
        wideOnly ? "hidden @wide/window:inline-flex" : "inline-flex",
        onAccent
          ? "bg-on-accent/20 text-on-accent"
          : "bg-gold-soft text-gold-ink",
      )}
    >
      PLUS
    </span>
  );
}

/**
 * The tag on a row that is itself a link (the user card's 🐟额, the
 * command list): no bubble inside a link, only its words on hover.
 */
export function PlusMark() {
  return (
    <span title="🐟额 PLUS：受邀开通" className="inline-flex">
      <PlusChip />
    </span>
  );
}

/** What 🐟额 PLUS adds, as the API tells a member (none for others). */
export type PlusInfo = {
  plus: boolean;
  owner: boolean;
  invitedBy: { username: string } | null;
  since: number | null;
  /** The 站长 cancelled it, and why; null while they have it. */
  ended: { at: number; reason: string } | null;
  features: { name: string; text: string }[] | null;
  featureCount: number;
  /** 转入对所有人开放 is on: 转入 is everyone's, not one of PLUS's. */
  topupOpen: boolean;
};

/**
 * 转入 while 转入对所有人开放 is on (docs/topup-open-design.md §3.3): in the
 * words PLUS 多出 has for it. Never the 站长's, who cannot 转入.
 */
const topupRow = { name: "转入", text: "把 Credit 的 LDC 转进🐟额" };

const everyone = [
  { name: "收", text: "领🐟额红包、收别人的转账" },
  { name: "发红包", text: "用🐟额发红包" },
  topupRow,
  { name: "转出", text: "转回自己的 Credit 账户" },
  { name: "打赏卡", text: "最多 3 张" },
];

/** 10 月 19 日, in Beijing. */
function dayOf(time: number) {
  const parts = new Intl.DateTimeFormat("zh-CN", {
    timeZone: "Asia/Shanghai",
    month: "numeric",
    day: "numeric",
  }).formatToParts(new Date(time));
  const part = (type: string) =>
    parts.find((item) => item.type === type)?.value ?? "";
  return `${part("month")} 月 ${part("day")} 日`;
}

function sinceLine(plus: PlusInfo) {
  if (plus.owner) return "站长";
  if (plus.ended) return `${dayOf(plus.ended.at)}由站长取消`;
  if (!plus.plus) return "还没开通";
  const when = plus.since === null ? null : `${dayOf(plus.since)}开通`;
  if (plus.invitedBy)
    return `由 @${plus.invitedBy.username} 邀请${when ? `，${when}` : ""}`;
  return when ?? "已开通";
}

// 乱码 lengths that have nothing to do with the words they stand for.
const standInLengths = [
  [2, 8],
  [2, 6],
  [4, 9],
  [2, 5],
];

/** Everyone's, then PLUS's (or its 乱码), then the way to invite. */
function PlusPanel({
  plus,
  onInvite,
}: {
  plus: PlusInfo;
  onInvite: () => void;
}) {
  const features = plus.features;
  return (
    <div className="grid w-80 max-w-full gap-3 p-3.5">
      <div className="grid gap-0.5">
        <p className="text-[15px] font-semibold text-ink">🐟额 PLUS</p>
        <p className="text-xs text-ink-3">{sinceLine(plus)}</p>
      </div>
      <dl className="grid grid-cols-[max-content_minmax(0,1fr)] gap-x-3 gap-y-1 text-sm">
        <dt className="col-span-2 text-xs text-ink-3">
          {plus.plus ? "人人都有" : "你现在能"}
        </dt>
        {everyone
          .filter(
            (item) => item !== topupRow || (plus.topupOpen && !plus.owner),
          )
          .map((item) => (
            <Row key={item.name} name={item.name} text={item.text} />
          ))}
        <dt className="col-span-2 mt-2 text-xs font-semibold text-gold-ink">
          {plus.plus ? "PLUS 多出" : "开通后多出"}
        </dt>
        {features
          ? features.map((item) => (
              <Row key={item.name} name={item.name} text={item.text} />
            ))
          : Array.from({ length: plus.featureCount }, (_, index) => {
              const [name, text] = standInLengths[
                index % standInLengths.length
              ] ?? [2, 6];
              return (
                // biome-ignore lint/suspicious/noArrayIndexKey: fixed rows.
                <div key={index} className="contents">
                  <dt>
                    <StandIn seed="plus" index={index * 2} length={name} />
                  </dt>
                  <dd>
                    <StandIn seed="plus" index={index * 2 + 1} length={text} />
                  </dd>
                </div>
              );
            })}
        {!features && <dd className="sr-only">开通后才能看到</dd>}
      </dl>
      <div className="border-line border-t pt-2.5">
        {plus.plus ? (
          // 38px to tap, the line as it was (sweep 2026-11-21): the only way
          // to the invitation is through this bubble.
          <button
            type="button"
            onClick={onInvite}
            className="-my-2 inline-flex items-center gap-0.5 py-2 text-sm font-medium text-accent-ink hover:underline"
          >
            邀请别人开通
            <ChevronRight className="size-4" aria-hidden="true" />
          </button>
        ) : (
          <div className="grid gap-0.5 text-[13px] text-ink-2 [overflow-wrap:anywhere]">
            {plus.ended ? (
              <>
                {/* A line of its own: it ends as the 站长 ended it. */}
                <p>原因：{plus.ended.reason}</p>
                <p>要站长按你的用户名重新邀请才能再开通。</p>
              </>
            ) : (
              <p>要由已经开通的人邀请才能开通。</p>
            )}
          </div>
        )}
      </div>
    </div>
  );
}

function Row({ name, text }: { name: string; text: string }) {
  return (
    <>
      <dt className="font-medium text-ink">{name}</dt>
      <dd className="text-ink-2">{text}</dd>
    </>
  );
}

/**
 * The tag beside 🐟额's title: hover, focus or a tap opens its bubble,
 * which stays while the pointer is on either; a tap keeps it open until
 * Esc, a tap elsewhere, a scroll or focus going elsewhere. Tab out of it
 * goes on from the tag.
 */
export function PlusTag({
  plus,
  onInvite,
}: {
  plus: PlusInfo;
  onInvite: () => void;
}) {
  return (
    <TagPanel
      label={plus.plus ? "🐟额 PLUS" : `🐟额 PLUS，${sinceLine(plus)}`}
      // It opens: an arrow, unlike every other PLUS on the page.
      trigger={(open) => (
        <PlusChip
          off={!plus.plus}
          className={cn(
            "transition-colors",
            plus.plus
              ? "group-hover/plus:bg-gold-soft-strong"
              : "group-hover/plus:bg-line-strong",
          )}
        >
          <ChevronDown
            aria-hidden="true"
            className={cn(
              "size-3 transition-transform duration-150",
              open && "rotate-180",
            )}
            strokeWidth={2.5}
          />
        </PlusChip>
      )}
    >
      {(close) => (
        <PlusPanel
          plus={plus}
          onInvite={() => {
            close();
            onInvite();
          }}
        />
      )}
    </TagPanel>
  );
}

const HOVER_DELAY = 150;
const LEAVE_DELAY = 200;

/** A tag with a bubble one can reach into (a link inside it). */
function TagPanel({
  label,
  trigger,
  children,
}: {
  label: string;
  trigger: (open: boolean) => ReactNode;
  children: (close: () => void) => ReactNode;
}) {
  const [open, setOpen] = useState(false);
  const pinned = useRef(false);
  const anchor = useRef<HTMLButtonElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  const focusPanel = useRef(false);
  const panelId = useId();
  const timer = useRef<number | undefined>(undefined);
  const later = (run: () => void, delay: number) => {
    window.clearTimeout(timer.current);
    timer.current = window.setTimeout(run, delay);
  };
  const cancel = () => window.clearTimeout(timer.current);
  useEffect(() => () => window.clearTimeout(timer.current), []);
  const close = (refocus = false) => {
    cancel();
    pinned.current = false;
    setOpen(false);
    if (refocus) anchor.current?.focus();
  };
  return (
    <>
      <button
        ref={anchor}
        type="button"
        aria-label={label}
        aria-expanded={open}
        aria-controls={open ? panelId : undefined}
        aria-haspopup="dialog"
        // The tag is 20px high and the only way to PLUS's bubble: a finger
        // gets a 44px tall area around it (sweep 2026-11-21); a mouse keeps
        // the tag's own, so hovering near it opens nothing.
        className="group/plus relative inline-flex cursor-pointer rounded-[7px] align-middle pointer-coarse:after:absolute pointer-coarse:after:-inset-x-1.5 pointer-coarse:after:-inset-y-3"
        onPointerEnter={(event) => {
          if (event.pointerType !== "mouse") return;
          later(() => setOpen(true), HOVER_DELAY);
        }}
        onPointerLeave={(event) => {
          if (event.pointerType !== "mouse" || pinned.current) return;
          later(() => setOpen(false), LEAVE_DELAY);
        }}
        onClick={(event) => {
          cancel();
          if (open && pinned.current) return close();
          pinned.current = true;
          // From the keyboard: into the bubble, so its link is next.
          focusPanel.current = event.detail === 0;
          setOpen(true);
        }}
      >
        {trigger(open)}
      </button>
      <Bubble
        open={open}
        anchor={anchor}
        panel={panel}
        id={panelId}
        label={label}
        focus={focusPanel}
        onClose={close}
        onPointerEnter={cancel}
        onPointerLeave={() => {
          if (!pinned.current) later(() => setOpen(false), LEAVE_DELAY);
        }}
      >
        {children(() => close())}
      </Bubble>
    </>
  );
}

function Bubble({
  open,
  anchor,
  panel,
  id,
  label,
  focus,
  onClose,
  onPointerEnter,
  onPointerLeave,
  children,
}: {
  open: boolean;
  anchor: RefObject<HTMLButtonElement | null>;
  panel: RefObject<HTMLDivElement | null>;
  id: string;
  label: string;
  focus: RefObject<boolean>;
  onClose: (refocus?: boolean) => void;
  onPointerEnter: () => void;
  onPointerLeave: () => void;
  children: ReactNode;
}) {
  const reduced = useReducedMotionPref();
  const content = useRef<HTMLDivElement>(null);
  const [host, setHost] = useState<HTMLElement | null>(null);
  const [place, setPlace] = useState<{
    x: number;
    y: number;
    room: number;
    tall: number;
  }>();
  const [left, setLeft] = useState<number>();

  // Under the tag (it sits in a page's title), inside the window.
  useLayoutEffect(() => {
    if (!open) return;
    const layer = document.querySelector<HTMLElement>("[data-window-layer]");
    const target = anchor.current;
    if (!layer || !target) return;
    setHost(layer);
    const box = layer.getBoundingClientRect();
    const at = target.getBoundingClientRect();
    const y = at.bottom - box.top + 8;
    setLeft(undefined);
    setPlace({
      x: at.left - box.left + at.width / 2,
      y,
      room: box.width,
      tall: box.height - y - 8,
    });
  }, [open, anchor]);

  useLayoutEffect(() => {
    if (!place || !panel.current) return;
    const width = panel.current.offsetWidth;
    setLeft(Math.min(Math.max(8, place.x - width / 2), place.room - width - 8));
  }, [place, panel]);

  useEffect(() => {
    if (!open || left === undefined || !focus.current) return;
    focus.current = false;
    // What scrolls, for the arrow keys.
    content.current?.focus();
  }, [open, left, focus]);

  const latestClose = useRef(onClose);
  latestClose.current = onClose;
  useEffect(() => {
    if (!open) return;
    const inside = (target: EventTarget | null) =>
      target instanceof Node &&
      (anchor.current?.contains(target) || panel.current?.contains(target));
    const outside = (event: PointerEvent) => {
      if (!inside(event.target)) latestClose.current();
    };
    // Focus gone elsewhere (the 指令框, a dialog): the bubble goes too, as
    // the 资料卡 does (sweep 2026-11-21).
    const focusMoved = (event: FocusEvent) => {
      if (!inside(event.target)) latestClose.current();
    };
    const key = (event: KeyboardEvent) => {
      // Tab out of the bubble goes on from its tag (popover.tsx), not to
      // what follows the window layer.
      if (tabOut(event, panel.current, anchor.current)) {
        latestClose.current();
        return;
      }
      if (event.key !== "Escape") return;
      event.preventDefault();
      event.stopPropagation();
      latestClose.current(true);
    };
    const scroll = (event: Event) => {
      if (!inside(event.target)) latestClose.current();
    };
    const resize = () => latestClose.current();
    document.addEventListener("pointerdown", outside, true);
    document.addEventListener("focusin", focusMoved, true);
    document.addEventListener("keydown", key, true);
    document.addEventListener("scroll", scroll, true);
    window.addEventListener("resize", resize);
    return () => {
      document.removeEventListener("pointerdown", outside, true);
      document.removeEventListener("focusin", focusMoved, true);
      document.removeEventListener("keydown", key, true);
      document.removeEventListener("scroll", scroll, true);
      window.removeEventListener("resize", resize);
    };
  }, [open, anchor, panel]);

  if (!host) return null;
  return createPortal(
    <AnimatePresence>
      {open && place && (
        <PopLayer
          key="panel"
          ref={panel}
          id={id}
          role="dialog"
          aria-label={label}
          tabIndex={-1}
          className="absolute z-[60] w-max outline-none"
          style={{
            left: left ?? place.x,
            top: place.y,
            maxWidth: place.room - 16,
            visibility: left === undefined ? "hidden" : "visible",
            transformOrigin: `${place.x - (left ?? place.x)}px 0`,
          }}
          onPointerEnter={onPointerEnter}
          onPointerLeave={onPointerLeave}
          {...popMotion(reduced)}
        >
          <SquirclePlate className="pop-plate" radius={radius.card} />
          <Squircle radius={radius.card}>
            {/* Taller than what is left under the tag (a phone, a long
                reason), it scrolls: a scroll of the page closes it. */}
            <div
              ref={content}
              tabIndex={-1}
              className="glass-pop relative overflow-y-auto overscroll-contain outline-none"
              style={{ maxHeight: place.tall }}
            >
              {children}
            </div>
          </Squircle>
        </PopLayer>
      )}
    </AnimatePresence>,
    host,
  );
}
