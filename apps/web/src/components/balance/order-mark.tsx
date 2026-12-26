import { Check } from "lucide-react";
import { type ReactNode, type Ref, useEffect, useRef, useState } from "react";
import { cn } from "../../lib/cn";
import { goldWhenSeen } from "../../lib/gold";
import { MorphLabel } from "../ui/morph-label";
import { type ChipTone, StatusChip } from "../ui/status-chip";

/** 办成了: a ✓ that draws itself, beside the words that say so. */
export function DoneDisc({ ref }: { ref?: Ref<HTMLSpanElement> }) {
  return (
    <span
      ref={ref}
      aria-hidden="true"
      className="grid size-9 shrink-0 place-items-center rounded-full bg-success-soft text-success"
    >
      <Check className="draw-tick size-5" strokeWidth={2.5} />
    </span>
  );
}

/** How long after it went through one still “comes back to it”. */
const JUST_NOW = 10 * 60_000;

/** The orders gold has fallen for since this page was loaded. */
const celebrated = new Set<string>();

/**
 * Credit 站 brought the payer back to this very order's page: it was loaded
 * at this address, from elsewhere, and not by a reload or Back.
 */
function broughtBack() {
  const [load] = performance.getEntriesByType(
    "navigation",
  ) as PerformanceNavigationTiming[];
  if (load?.type !== "navigate") return false;
  if (new URL(load.name).pathname !== window.location.pathname) return false;
  return (
    !document.referrer ||
    new URL(document.referrer).origin !== window.location.origin
  );
}

/**
 * Where an order of the reader's own stands (转入, a 转账 to 对方的收银台, a
 * 转出, a 打赏): its words change in place, and gone through it has a ✓ for
 * a dot (11-motion §4). The ✓ is drawn, and with `gold` a little gold falls
 * off it, once, when the server says it went through while the page is
 * open, or has just said so to the payer Credit 站 brought back. Never on a
 * reload, on Back, or for an order opened from a list.
 */
export function OrderMark({
  id,
  tone,
  done,
  at,
  gold = false,
  children,
}: {
  id: string;
  tone: ChipTone;
  /** The server says it went through. */
  done: boolean;
  /** When it did. */
  at: number | null;
  gold?: boolean;
  children: ReactNode;
}) {
  const mark = useRef<HTMLSpanElement>(null);
  // Mounted with the order's first answer: what that said decides which.
  const [seen, setSeen] = useState<{ done: boolean; news?: "back" | "now" }>(
    () => ({
      done,
      news:
        done &&
        at !== null &&
        Date.now() - at < JUST_NOW &&
        !celebrated.has(id) &&
        broughtBack()
          ? "back"
          : undefined,
    }),
  );
  if (seen.done !== done)
    setSeen({ done, news: done && !celebrated.has(id) ? "now" : undefined });
  const { news } = seen;
  useEffect(() => {
    if (!news) return;
    if (!gold) {
      celebrated.add(id);
      return;
    }
    return goldWhenSeen(() => mark.current, {
      // Brought back, the page is still coming up (11-motion §2).
      delay: news === "back" ? 480 : 160,
      onDrop: () => celebrated.add(id),
    });
  }, [news, id, gold]);
  return (
    <span ref={mark} className="inline-flex shrink-0">
      <StatusChip tone={tone} dot={!done}>
        {done && (
          <Check
            aria-hidden="true"
            className={cn("-mx-0.5 size-3.5", news && "draw-tick")}
            strokeWidth={2.75}
          />
        )}
        <MorphLabel>{children}</MorphLabel>
      </StatusChip>
    </span>
  );
}
