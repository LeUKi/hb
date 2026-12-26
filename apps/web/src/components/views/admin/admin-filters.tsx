import { SlidersHorizontal, X } from "lucide-react";
import { type ReactNode, useId, useState } from "react";
import { cn } from "../../../lib/cn";
import { WindowDialog } from "../../shell/window-dialog";
import { useWindowInfo } from "../../shell/window-info";
import { Button } from "../../ui/button";
import { MorphLabel } from "../../ui/morph-label";
import { RevealInline } from "../../ui/reveal";
import { countLine, FilterChip } from "./admin-frame";

// A 网站管理 list's 筛选 (redesign/07 §10): one button beside the search, a
// dialog with every filter, and each one in force as a tag that can be taken
// off on its own. 用户, 红包 and 付款 all have it.

/**
 * One group of the 筛选 dialog: a title over its control, or beside it
 * for a one-line switcher (under it again where the line is too short).
 */
export function FilterGroup({
  title,
  inline = false,
  children,
}: {
  title: string;
  inline?: boolean;
  children: ReactNode;
}) {
  return (
    <section
      aria-label={title}
      className={cn(
        "py-3.5 first:pt-1",
        inline
          ? "flex flex-wrap items-center justify-between gap-x-4 gap-y-2.5"
          : "grid gap-2.5",
      )}
    >
      <h3 className="text-sm font-medium text-ink">{title}</h3>
      {children}
    </section>
  );
}

/** A condition in force: its words (empty for none), and how to drop it. */
export type FilterTag = { key: string; label: string; onClear: () => void };

/**
 * The 筛选 button, its dialog and the tags, for a list's row of tools. A
 * choice applies at once and the list behind follows; 完成, Esc or the
 * 压暗层 close it. On a phone the button beside a search is its icon and how
 * many are in force, so the two share a line.
 */
export function ListFilters({
  title,
  changed,
  onClear,
  total,
  unit,
  over = false,
  busy,
  tags,
  children,
  width = "30rem",
  alone = false,
}: {
  /** "筛选用户". */
  title: string;
  /** How many of the filters are not the default. */
  changed: number;
  /** Back to the defaults. */
  onClear: () => void;
  total: number | undefined;
  unit: string;
  /** More match than `total` (countLine). */
  over?: boolean;
  /** The list is still the last filter's. */
  busy: boolean;
  tags: FilterTag[];
  /** FilterGroups. */
  children: ReactNode;
  width?: string;
  /** No search beside it: it says 筛选 on a phone too. */
  alone?: boolean;
}) {
  const titleId = useId();
  const { compact } = useWindowInfo();
  const icon = compact && !alone;
  const [open, setOpen] = useState(false);
  const close = () => setOpen(false);
  return (
    <>
      <Button
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-label={icon ? (changed ? `筛选 · ${changed}` : "筛选") : undefined}
        className={cn("shrink-0", icon && "min-w-11 px-3")}
        onClick={() => setOpen(true)}
      >
        <SlidersHorizontal aria-hidden="true" />
        {icon ? (
          <RevealInline show={changed > 0}>
            <MorphLabel>{String(changed || "")}</MorphLabel>
          </RevealInline>
        ) : (
          <MorphLabel>{changed ? `筛选 · ${changed}` : "筛选"}</MorphLabel>
        )}
      </Button>
      {tags.map((tag) => (
        <RevealInline key={tag.key} show={tag.label !== ""}>
          <FilterChip label={tag.label} onClear={tag.onClear} />
        </RevealInline>
      ))}
      <WindowDialog
        open={open}
        onClose={close}
        labelledBy={titleId}
        width={width}
      >
        <div className="flex max-h-[min(44rem,85cqh)] min-h-0 flex-col">
          <header className="flex items-center justify-between gap-3 px-5 pt-4 pb-2">
            <h2 id={titleId} className="text-lg font-semibold text-ink">
              {title}
            </h2>
            <Button
              size="icon-sm"
              variant="ghost"
              aria-label="关闭"
              onClick={close}
            >
              <X />
            </Button>
          </header>
          <div className="view-scroll grid min-h-0 flex-1 grid-cols-1 content-start divide-y divide-line overflow-y-auto overscroll-contain px-5 pb-2">
            {children}
          </div>
          <footer className="flex items-center gap-2 px-5 pt-2 pb-4">
            <span
              className={cn(
                "me-auto text-sm text-ink-3 transition-opacity",
                busy && "opacity-60",
              )}
            >
              {countLine(total, unit, over)}
            </span>
            <RevealInline show={changed > 0}>
              <Button variant="quiet" onClick={onClear}>
                清除
              </Button>
            </RevealInline>
            <Button variant="primary" onClick={close}>
              完成
            </Button>
          </footer>
        </div>
      </WindowDialog>
    </>
  );
}
