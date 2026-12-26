import type { ReactNode } from "react";
import { inputAmount } from "../../lib/units";
import { fishText } from "../ui/fish";

/**
 * Under an amount box: what there is to move, and a press that writes the
 * most of it into the box (nothing is sent). `most` is null when there is
 * nothing to write in.
 */
export function AvailableLine({
  children,
  availableMinor,
  most,
  onFill,
}: {
  children: ReactNode;
  availableMinor: number;
  most: number | null;
  onFill: (amount: string) => void;
}) {
  return (
    <p className="flex min-h-5 flex-wrap items-center gap-x-2 text-xs text-ink-3 tabular-nums">
      <span>{children}</span>
      {most !== null && (
        // In the line, and taller to press than it looks.
        <button
          type="button"
          className="-my-1.5 py-1.5 font-medium text-accent-ink hover:underline"
          onClick={() => onFill(inputAmount(most))}
        >
          {most < availableMinor ? `填 ${fishText(most)}` : "全部"}
        </button>
      )}
    </p>
  );
}
