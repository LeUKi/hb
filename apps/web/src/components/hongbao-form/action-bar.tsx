import { useAtomValue } from "jotai";
import { type ReactNode, useLayoutEffect, useRef } from "react";
import { cn } from "../../lib/cn";
import { keyboardInsetAtom } from "../shell/keyboard";
import { Button } from "../ui/button";
import { SplitButton } from "../ui/split-button";
import { radius, Squircle, SquirclePlate } from "../ui/squircle";
import { phaseLabels, type useSubmit } from "./use-submit";

type Submit = ReturnType<typeof useSubmit>;

/**
 * Where the bottom bar sits (its bottom edge above the window's), and how
 * much room a focused field keeps above it (scroll padding, from the
 * window's edge): the bar's height, about 3.9rem in one row, and 0.5rem.
 */
const place = {
  bottom: "max(0.75rem, env(safe-area-inset-bottom))",
  clear: (height: number) =>
    `calc(max(0.75rem, env(safe-area-inset-bottom)) + ${height}px + 0.5rem)`,
};

/**
 * With its keyboard up, iOS Safari shows the page behind its address pill
 * and the keyboard's own bar, about 100px that take no tap: one there only
 * puts the keyboard away. Up to this far down, some of the bar shows in
 * that strip (the strip, the bar and what is under it).
 */
const STRIP_REACH = 180;

/** How far the bar rises to stay where a finger reaches it. */
function useLift() {
  const inset = useAtomValue(keyboardInsetAtom);
  // Zoomed in, what is below the view is not under a keyboard.
  const zoomed = Math.abs((window.visualViewport?.scale ?? 1) - 1) >= 0.01;
  return zoomed || inset >= STRIP_REACH ? 0 : inset;
}

/**
 * Narrow windows: the flow's actions in a glass bar stuck to the bottom of
 * the window, so they are never a long scroll away. What is on the left
 * takes a row of its own where it does not fit beside them (a 320px phone,
 * a sentence saying what went wrong). While it does not `float` it stays
 * where the form ends, over nothing.
 */
export function ActionBar({
  left,
  children,
  floats = true,
}: {
  left: ReactNode;
  children: ReactNode;
  floats?: boolean;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const lift = useLift();
  // A field reached with Tab (or 跳到) stops above the bar, not under it:
  // focus reveals the caret, so this is the scroller's padding, not a margin
  // on the fields.
  useLayoutEffect(() => {
    const bar = ref.current;
    const scroller = bar?.closest<HTMLElement>(".view-scroll");
    if (!bar || !scroller || !floats) return;
    const before = scroller.style.scrollPaddingBottom;
    const clear = () => {
      scroller.style.scrollPaddingBottom = place.clear(bar.offsetHeight);
    };
    clear();
    const observer = new ResizeObserver(clear);
    observer.observe(bar);
    return () => {
      observer.disconnect();
      scroller.style.scrollPaddingBottom = before;
    };
  }, [floats]);
  // Coming up from under the window's edge, or going back there, it fades
  // in where it is now; already in view there, it has not moved.
  const floated = useRef(floats);
  useLayoutEffect(() => {
    const bar = ref.current;
    if (!bar || floated.current === floats) return;
    floated.current = floats;
    const now = bar.getBoundingClientRect().top;
    bar.style.position = floats ? "static" : "sticky";
    const before = bar.getBoundingClientRect().top;
    bar.style.position = "";
    if (Math.abs(now - before) > 1)
      bar.animate([{ opacity: 0 }, { opacity: 1 }], {
        duration: 200,
        easing: "ease-out",
      });
  }, [floats]);
  return (
    <div
      ref={ref}
      data-submit-bar
      className={cn(
        "z-20 transition-[translate] duration-150 ease-out reduce-motion:transition-none",
        floats && "sticky",
      )}
      style={{
        bottom: place.bottom,
        translate: floats && lift ? `0 ${-lift}px` : undefined,
      }}
    >
      <div className="relative">
        <SquirclePlate className="pop-plate" radius={radius.pop} />
        <Squircle radius={radius.pop}>
          <div className="glass-pop relative flex flex-wrap items-center gap-2 py-2 pr-2 pl-4">
            <div className="min-w-0 grow">{left}</div>
            <div className="ml-auto flex shrink-0 items-center gap-2">
              {children}
            </div>
          </div>
        </Squircle>
      </div>
    </div>
  );
}

/**
 * 存草稿 and 保存并开放 (保存修改 once opened), saying what is happening
 * on the pressed one; with a result unknown it reads 重试原提交 and the
 * other one waits.
 */
export function SaveButtons({
  submit,
  opened,
  scheduled = false,
  checking = null,
  settling = false,
  onSave,
  onSchedule,
  onUnschedule,
  small = false,
}: {
  submit: Submit;
  /** Opened, or timed to open: only 保存修改 (scheduled-opening §2). */
  opened: boolean;
  /** A time chosen: the primary press times it, 保存并定时 (§1). */
  scheduled?: boolean;
  /** What is asked before opening (its params, its 份): on 保存并开放. */
  checking?: string | null;
  /** 存草稿 pressed, and what is typed in the 判定器's page still coming. */
  settling?: boolean;
  onSave: (open: boolean) => void;
  /**
   * 保存并开放 ▾ (scheduled-opening §1): the time's dialog, and dropping a
   * time chosen but not saved yet. Without them, no arrow.
   */
  onSchedule?: () => void;
  onUnschedule?: () => void;
  small?: boolean;
}) {
  const {
    busy: saving,
    opening,
    phase,
    uncertain,
    waits,
    nothingToSave,
  } = submit;
  const busy = saving || settling || checking !== null;
  // What is checked is left out in the bottom bar: with it, the button was
  // wider than a phone's bar and pushed the whole form past the right edge.
  const openLabel =
    (small && checking !== null ? "正在检查…" : checking) ??
    (busy && opening && phase !== "idle"
      ? small && phase === "checking"
        ? "正在检查…"
        : phaseLabels[phase]
      : uncertain?.open
        ? "重试原提交"
        : scheduled
          ? "保存并定时"
          : "保存并开放");
  if (opened)
    return (
      <Button
        variant="primary"
        size={small ? "sm" : "md"}
        aria-disabled={busy || nothingToSave || undefined}
        data-disabled={nothingToSave || undefined}
        onClick={() => onSave(false)}
      >
        {busy ? "正在保存…" : uncertain ? "重试原提交" : "保存修改"}
      </Button>
    );
  return (
    <>
      <Button
        size={small ? "sm" : "md"}
        aria-disabled={busy || waits(false) || undefined}
        data-disabled={waits(false) || undefined}
        onClick={() => onSave(false)}
      >
        {settling || (saving && !opening)
          ? "正在保存…"
          : uncertain && !uncertain.open
            ? "重试原提交"
            : "存草稿"}
      </Button>
      {onSchedule && !uncertain ? (
        <SplitButton
          size={small ? "sm" : "md"}
          disabled={waits(true)}
          paused={busy}
          onClick={() => onSave(true)}
          menuLabel="更多开放方式"
          menuSide="above"
          items={
            scheduled
              ? [
                  { label: "改开放时间…", onSelect: onSchedule },
                  { label: "不定时了", onSelect: () => onUnschedule?.() },
                ]
              : [{ label: "定时开放…", onSelect: onSchedule }]
          }
        >
          {openLabel}
        </SplitButton>
      ) : (
        <Button
          variant="primary"
          size={small ? "sm" : "md"}
          aria-disabled={busy || waits(true) || undefined}
          data-disabled={waits(true) || undefined}
          onClick={() => onSave(true)}
        >
          {openLabel}
        </Button>
      )}
    </>
  );
}
