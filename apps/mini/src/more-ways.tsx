import type { MiniSendOptions } from "@hb/contracts";
import {
  Braces,
  ExternalLink,
  Gift,
  ListOrdered,
  type LucideIcon,
  Timer,
} from "lucide-react";
import { useState } from "react";
import { radius, Squircle } from "../../web/src/components/ui/squircle";
import { cn } from "../../web/src/lib/cn";
import { type Filled, fullLink, OpenLink, openOnSite } from "./open-link";
import type { MiniSdk } from "./sdk";

// What 红包站 alone can send (docs/mini-app-design.md §13), where the 玩法 is
// chosen: 红包站 says which, and each leads there with that 玩法 picked.

/** The 玩法's icons, as 红包站's form has them; 代码判定 in its lacquer. */
const icons: Record<string, { icon: LucideIcon; chip: string }> = {
  timer: { icon: Timer, chip: "bg-accent-soft text-accent-ink" },
  list: { icon: ListOrdered, chip: "bg-gold-soft text-gold-ink" },
  code: { icon: Braces, chip: "hb-lacquer-chip" },
};
const unknown = { icon: Gift, chip: "bg-fill-2 text-ink-2" };

export function MoreWays({
  sdk,
  more,
  filled,
}: {
  sdk: MiniSdk;
  more: MiniSendOptions["more"];
  filled: Filled;
}) {
  /** The tile pressed last: under way, or not opened. */
  const [pressed, setPressed] = useState<{
    to: string;
    failed: boolean;
  } | null>(null);
  const open = (to: string) => {
    if (pressed && !pressed.failed) return;
    setPressed({ to, failed: false });
    void openOnSite(sdk, filled(to)).then((opened) =>
      setPressed(opened === "failed" ? { to, failed: true } : null),
    );
  };
  return (
    <section
      aria-label={more.title}
      className="grid gap-2 rounded-[16px] bg-fill px-3 pt-1.5 pb-3"
    >
      <div className="flex flex-wrap items-center justify-between gap-x-3">
        <h2 className="text-sm font-semibold text-ink">{more.title}</h2>
        <OpenLink
          sdk={sdk}
          to={more.link.to}
          filled={filled}
          label={more.link.label}
          aside
          size="sm"
        />
      </div>
      <div className="grid grid-cols-3 gap-1.5 @wide/window:gap-2.5">
        {more.modes.map(({ icon, title, text, to }) => {
          const { icon: Icon, chip } = icons[icon] ?? unknown;
          const opening = pressed?.to === to && !pressed.failed;
          return (
            <Squircle key={to} radius={radius.choice}>
              <button
                type="button"
                title="在红包站打开"
                aria-disabled={opening || undefined}
                onClick={() => open(to)}
                className={cn(
                  "choice flex flex-col items-start gap-2 px-1.5 py-2.5 text-left @min-[24rem]/window:px-2.5 @wide/window:p-3",
                  opening && "loading-sheen",
                )}
              >
                <span className="flex w-full items-start justify-between">
                  <Squircle radius={10}>
                    <span
                      className={cn("grid size-8 place-items-center", chip)}
                    >
                      <Icon aria-hidden="true" className="size-[18px]" />
                    </span>
                  </Squircle>
                  <ExternalLink
                    aria-hidden="true"
                    className="size-3.5 text-ink-3"
                  />
                </span>
                <span className="grid gap-0.5">
                  <span className="text-sm font-semibold text-ink">
                    {title}
                  </span>
                  {/* In two lines on a phone, all three. */}
                  <span className="max-w-[6em] text-xs text-balance text-ink-2 @wide/window:max-w-none">
                    {text}
                  </span>
                </span>
              </button>
            </Squircle>
          );
        })}
      </div>
      {pressed?.failed && (
        <div role="alert" className="text-sm text-ink-2">
          <p>没能打开，请手动复制链接。</p>
          <p className="break-all select-all">{fullLink(pressed.to)}</p>
        </div>
      )}
      <p className="mt-0.5 text-xs text-balance text-ink-2">{more.text}</p>
    </section>
  );
}
