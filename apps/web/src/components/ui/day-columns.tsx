import { useState } from "react";
import { cn } from "../../lib/cn";
import { radius, Squircle, SquirclePlate } from "./squircle";

// Days (or hours) as a row of columns, one or two series stacked, with the
// pointed one's numbers in a bubble over it: 网站管理's charts all read the
// same way (redesign/07 §10). Colours are the dataviz slots --chart-1 and
// --chart-2, checked in light and dark; two series always have a legend, so
// neither is told by colour alone.

export type DaySeries = {
  key: string;
  label: string;
  /** --chart-1 is the main one, at the bottom. */
  color: "var(--chart-1)" | "var(--chart-2)";
};

export type DayColumn = {
  key: string;
  /** "12月26日", under the pointed column and at both ends. */
  label: string;
  /** One number for each series, in its order. */
  values: number[];
  /** What the bubble says after the label: "1,204 份，失败 3 份". */
  text: string;
};

/**
 * The chart. The whole height of a column can be pointed at, tapped or
 * reached with the arrow keys (one tab stop); a screen reader gets the days
 * as a list. It keeps its height with nothing to draw, so an answer that
 * comes late moves nothing below it.
 */
export function DayColumns({
  days,
  series,
  label,
  className = "h-28",
  line,
  max,
  empty = "这段时间没有记录。",
}: {
  days: DayColumn[];
  series: DaySeries[];
  /** What it shows, for a screen reader: "最近 30 天，每天领取几份". */
  label: string;
  /** Its height. */
  className?: string;
  /** A dashed line across, in the columns' unit (a daily limit). */
  line?: number;
  /** The scale goes at least this far: two charts side by side share one. */
  max?: number;
  empty?: string;
}) {
  const [pointed, setPointed] = useState<number | null>(null);
  const totals = days.map((day) =>
    day.values.reduce((sum, value) => sum + value, 0),
  );
  const peak = Math.max(0, ...totals);
  // A little room over the tallest column, or over the line.
  const top = Math.max(peak, line ?? 0, max ?? 0, 1) * 1.12;
  const height = (value: number) => (value / top) * 100;
  const shown = pointed === null ? undefined : days[pointed];
  const move = (step: number) =>
    setPointed((current) =>
      Math.min(
        days.length - 1,
        Math.max(0, (current ?? (step > 0 ? -1 : days.length)) + step),
      ),
    );
  return (
    <figure className="grid gap-1.5">
      {series.length > 1 && (
        <figcaption className="flex flex-wrap justify-end gap-x-3 gap-y-1 text-xs text-ink-3">
          {series.map((item) => (
            <span key={item.key} className="inline-flex items-center gap-1.5">
              <span
                aria-hidden="true"
                className="size-2.5 rounded-[3px]"
                style={{ background: item.color }}
              />
              {item.label}
            </span>
          ))}
        </figcaption>
      )}
      <div
        role="slider"
        tabIndex={0}
        aria-label={label}
        aria-valuemin={1}
        aria-valuemax={Math.max(1, days.length)}
        aria-valuenow={(pointed ?? days.length - 1) + 1}
        aria-valuetext={
          (shown ?? days.at(-1))
            ? `${(shown ?? days.at(-1))?.label} ${(shown ?? days.at(-1))?.text}`
            : empty
        }
        className={cn("relative rounded-[6px]", className)}
        onKeyDown={(event) => {
          if (event.key === "ArrowLeft") move(-1);
          else if (event.key === "ArrowRight") move(1);
          else return;
          event.preventDefault();
        }}
        onBlur={() => setPointed(null)}
        onPointerLeave={(event) => {
          // A tap's pointer leaves as it lifts: the day stays shown.
          if (event.pointerType === "mouse") setPointed(null);
        }}
      >
        <div className="absolute inset-0 flex items-end gap-[2px] border-line border-b">
          {days.map((day, index) => (
            <div
              key={day.key}
              data-day={day.key}
              className="flex h-full min-w-0 flex-1 flex-col-reverse items-stretch"
              onPointerEnter={() => setPointed(index)}
              onPointerDown={() => setPointed(index)}
            >
              {day.values.map((value, at) => {
                if (value <= 0) return null;
                const last = !day.values.slice(at + 1).some((more) => more > 0);
                const item = series[at];
                return (
                  <span
                    key={item?.key ?? at}
                    className={cn(
                      "block w-full shrink-0 transition-opacity duration-150",
                      last && "rounded-t-[3px]",
                      // 1px of surface between two parts.
                      at > 0 && "mb-px",
                      pointed !== null && pointed !== index && "opacity-45",
                    )}
                    style={{
                      height: `max(2px, ${height(value)}%)`,
                      background: item?.color ?? "var(--chart-1)",
                    }}
                  />
                );
              })}
            </div>
          ))}
        </div>
        {line !== undefined && (
          <span
            aria-hidden="true"
            className="pointer-events-none absolute inset-x-0 border-warning border-t border-dashed"
            style={{ bottom: `${height(line)}%` }}
          />
        )}
        {peak === 0 && (
          <p className="absolute inset-0 grid place-items-center text-sm text-ink-3">
            {empty}
          </p>
        )}
        {shown && pointed !== null && (
          <span
            aria-hidden="true"
            className="pointer-events-none absolute z-10 w-max max-w-full"
            style={{
              bottom: `calc(${Math.min(72, height(totals[pointed] ?? 0))}% + 8px)`,
              // In the outer thirds it keeps inside the chart.
              ...(pointed < days.length / 3
                ? { left: `${(pointed / days.length) * 100}%` }
                : pointed >= (days.length * 2) / 3
                  ? {
                      right: `${((days.length - 1 - pointed) / days.length) * 100}%`,
                    }
                  : {
                      left: `${((pointed + 0.5) / days.length) * 100}%`,
                      transform: "translateX(-50%)",
                    }),
            }}
          >
            <SquirclePlate className="pop-plate" radius={radius.row} />
            <Squircle radius={radius.row}>
              <span className="glass-pop relative block px-2.5 py-1.5 text-xs text-ink-2 tabular-nums">
                {shown.label} · {shown.text}
              </span>
            </Squircle>
          </span>
        )}
      </div>
      <div
        aria-hidden="true"
        className="flex justify-between gap-3 text-xs text-ink-3 tabular-nums"
      >
        <span>{days[0]?.label}</span>
        <span>{days.at(-1)?.label}</span>
      </div>
      <ol className="sr-only">
        {days.map((day) => (
          <li key={day.key}>
            {day.label} {day.text}
          </li>
        ))}
      </ol>
    </figure>
  );
}
