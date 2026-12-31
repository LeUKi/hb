import { useState } from "react";
import { cn } from "../../lib/cn";

/** Somebody's words have breaks in them; a 附带网页's 凭证 has none. */
const VOUCHER = /[!-~]{60,}/;

/**
 * What was submitted, as it was typed. A 凭证 its 附带网页 handed over, a long
 * run of letters nobody reads, takes one line until it is opened.
 */
export function TypedInput({
  text,
  className,
}: {
  text: string;
  className: string;
}) {
  const [open, setOpen] = useState(false);
  if (!VOUCHER.test(text))
    return (
      <p className={cn("font-mono break-all whitespace-pre-wrap", className)}>
        {text}
      </p>
    );
  return (
    <div className="flex min-w-0 items-baseline gap-2">
      <p
        className={cn(
          "min-w-0 flex-1 font-mono",
          open ? "break-all whitespace-pre-wrap" : "truncate",
          className,
        )}
      >
        {text}
      </p>
      <button
        type="button"
        aria-expanded={open}
        aria-label={open ? "收起提交的内容" : "展开提交的内容"}
        onClick={() => setOpen((value) => !value)}
        className="shrink-0 text-xs text-ink-3 hover:text-ink-2"
      >
        {open ? "收起" : "展开"}
      </button>
    </div>
  );
}
