import { type ReactNode, useEffect, useId, useState } from "react";
import { cn } from "../../lib/cn";
import { Reveal } from "../ui/reveal";
import { WindowDialog } from "./window-dialog";

/**
 * A question in a window dialog, laid out one way everywhere: the title,
 * what will happen, anything more to weigh, the last try's error, then the
 * answers (going back first, the action last). Taller than the window, what
 * is above the error scrolls and the rest stays in sight at the foot.
 */
export function ConfirmDialog({
  open,
  onClose,
  onClosed,
  busy,
  firm,
  back,
  nested,
  title,
  text,
  children,
  error,
  actions,
}: {
  open: boolean;
  onClose: () => void;
  onClosed?: () => void;
  /** Working: Esc and the scrim do not close it. */
  busy?: boolean;
  /** See WindowDialog. */
  firm?: boolean;
  /** See WindowDialog. */
  back?: "layer" | "none";
  /** See WindowDialog. */
  nested?: boolean;
  title: ReactNode;
  /** What will happen, in a sentence or two. */
  text: ReactNode;
  /** More to weigh before answering (a table, a warning). */
  children?: ReactNode;
  error?: string | null;
  actions: ReactNode;
}) {
  const titleId = useId();
  const [scroller, setScroller] = useState<HTMLDivElement | null>(null);
  const scrolls = useScrolls(scroller);
  return (
    <WindowDialog
      open={open}
      onClose={onClose}
      onClosed={onClosed}
      labelledBy={titleId}
      busy={busy}
      firm={firm}
      back={back}
      nested={nested}
    >
      {/* The gap to the answers is half here, half in the foot: a box at
          the end keeps its focus ring. */}
      <div
        ref={setScroller}
        className="view-scroll min-h-0 flex-1 overflow-y-auto overscroll-contain px-5 pt-5 pb-2"
      >
        <div className="flex flex-col gap-4">
          <div className="grid gap-1">
            <h2 id={titleId} className="text-lg font-semibold text-ink">
              {title}
            </h2>
            <p className="text-sm text-ink-2">{text}</p>
          </div>
          {children}
        </div>
      </div>
      <div
        className={cn(
          "flex shrink-0 flex-col gap-4 border-t px-5 pb-5 transition-[border-color,padding] duration-200",
          scrolls ? "border-line pt-3" : "border-transparent pt-[7px]",
        )}
      >
        {/* The line opens and closes in place: a failed try, and a retry
            clearing it, no longer jump the dialog (sweep 2026-11-21). */}
        <Reveal show={Boolean(error)}>
          <p role="alert" className="text-sm text-danger">
            {error}
          </p>
        </Reveal>
        <div className="flex flex-wrap justify-end gap-2">{actions}</div>
      </div>
    </WindowDialog>
  );
}

/** Whether there is more in it than it shows, as either changes size. */
function useScrolls(scroller: HTMLElement | null) {
  const [scrolls, setScrolls] = useState(false);
  useEffect(() => {
    if (!scroller) return;
    const read = () =>
      setScrolls(scroller.scrollHeight > scroller.clientHeight + 1);
    const watch = new ResizeObserver(read);
    watch.observe(scroller);
    for (const child of scroller.children) watch.observe(child);
    return () => watch.disconnect();
  }, [scroller]);
  return scrolls;
}
