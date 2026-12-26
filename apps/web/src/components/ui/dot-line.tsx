import type { ReactNode } from "react";
import { cn } from "../../lib/cn";

/**
 * “A · B · C” in small text. Too long for its line, it breaks between the
 * parts, and inside one only when that part is longer than a line. Each “·”
 * stands before its part, in a place cut off at the start of a line: no line
 * begins or ends with one.
 */
export function DotLine({
  parts,
  className,
}: {
  parts: ReactNode[];
  className?: string;
}) {
  return (
    <span className={cn("block overflow-hidden", className)}>
      <span className="-ml-3 flex flex-wrap">
        {parts.map((part, index) => (
          // biome-ignore lint/suspicious/noArrayIndexKey: parts of one line, always in this order
          <span key={index} className="flex max-w-full min-w-0">
            <span className="w-3 shrink-0 text-center">
              {index > 0 && " · "}
            </span>
            <span className="min-w-0 [overflow-wrap:anywhere]">{part}</span>
          </span>
        ))}
      </span>
    </span>
  );
}
