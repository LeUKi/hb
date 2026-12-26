import type { ReactNode } from "react";
import { BrandMark } from "../../web/src/components/shell/brand-mark";
import { radius, Squircle } from "../../web/src/components/ui/squircle";
import { cn } from "../../web/src/lib/cn";
import { SITE } from "./open-link";

// What the home is put together from (home.tsx): one kind of surface for
// every block, one kind of row in it.

/** The surface alone: 发红包 has no title but its button. */
export function Surface({
  className,
  children,
}: {
  className?: string;
  children: ReactNode;
}) {
  return (
    <Squircle radius={radius.card + 4}>
      <div className={cn("panel p-4", className)}>{children}</div>
    </Squircle>
  );
}

/** One block of the home: its title, and across from it where the rest is. */
export function Block({
  title,
  aside,
  children,
}: {
  title: string;
  aside?: ReactNode;
  children: ReactNode;
}) {
  return (
    <Surface>
      <section aria-label={title} className="grid gap-2.5">
        {/* As tall without `aside`, which comes with what is read. */}
        <div className="flex min-h-8 flex-wrap items-center justify-between gap-x-3">
          <h2 className="text-base font-bold text-ink">{title}</h2>
          {aside}
        </div>
        {children}
      </section>
    </Surface>
  );
}

/** Rows reach past a block's padding, so their words line up with its title. */
export const rowsClass = "-mx-2 -mb-2 grid";

/** A row still being read, as tall as one that is. */
export function RowSheen({ envelope = false }: { envelope?: boolean }) {
  return (
    <div className="flex h-16 items-center gap-3 px-2">
      {envelope && (
        <span className="loading-sheen h-10 w-8 rounded-[7px] bg-fill-2" />
      )}
      <span className="grid flex-1 gap-2">
        <span className="loading-sheen h-4 w-2/5 rounded-[5px] bg-fill-2" />
        <span className="loading-sheen h-3 w-3/5 rounded-[4px] bg-fill" />
      </span>
    </div>
  );
}

/** What stands here while still being read: as tall as `children` will be. */
export function Sheen({ children }: { children: ReactNode }) {
  return (
    <div aria-hidden="true" className="loading-sheen rounded-[12px] bg-fill">
      <div className="invisible">{children}</div>
    </div>
  );
}

/** A list with nothing in it. Its block is then as tall as 发红包's. */
export const Nothing = ({ children }: { children: string }) => (
  <p className="flex min-h-9 items-center text-sm text-ink-2">{children}</p>
);

/** 红包站's mark and address, at a page's foot. */
export function SiteMark() {
  return (
    <p className="flex items-center justify-center gap-2 text-sm font-medium text-ink-2 select-text">
      <BrandMark size={22} />
      {new URL(SITE).host}
    </p>
  );
}
