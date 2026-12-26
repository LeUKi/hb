import type { MiniSendOptions } from "@hb/contracts";
import {
  Braces,
  Equal,
  ExternalLink,
  Gift,
  ListOrdered,
  type LucideIcon,
  Shuffle,
  Timer,
} from "lucide-react";
import { type ReactNode, useId, useState } from "react";
import { BrandMark } from "../../web/src/components/shell/brand-mark";
import { radius, Squircle } from "../../web/src/components/ui/squircle";
import { cn } from "../../web/src/lib/cn";
import { haptic } from "../../web/src/lib/haptics";
import { type Filled, fullLink, openOnSite } from "./open-link";
import type { MiniSdk } from "./sdk";
import type { SendForm } from "./send-state";

// 玩法 (docs/mini-app-design.md §13), first on the form as on 红包站's: the
// two sent from here to choose from, and under them, in 帮助中心's gold, what
// 红包站 alone sends. It names those itself, and each leads there with that
// 玩法 picked.

/** As 红包站's own form has them (hongbao-form/fields.tsx). */
const here: {
  mode: SendForm["mode"];
  icon: LucideIcon;
  title: string;
  text: string;
}[] = [
  { mode: "fixed", icon: Equal, title: "固定均分", text: "每人金额一样" },
  { mode: "random", icon: Shuffle, title: "拼手气", text: "总额随机分成几份" },
];

/** By the names 红包站 gives; one a version does not know shows a gift. */
const icons: Record<string, { icon: LucideIcon; chip: string }> = {
  timer: { icon: Timer, chip: "bg-accent-soft text-accent-ink" },
  list: { icon: ListOrdered, chip: "bg-gold-soft text-gold-ink" },
  code: { icon: Braces, chip: "hb-lacquer-chip" },
};
const unknown = { icon: Gift, chip: "bg-fill-2 text-ink-2" };

const Chip = ({
  icon: Icon,
  className,
}: {
  icon: LucideIcon;
  className: string;
}) => (
  <Squircle radius={10}>
    <span className={cn("grid size-8 shrink-0 place-items-center", className)}>
      <Icon aria-hidden="true" className="size-[18px]" />
    </span>
  </Squircle>
);

const Words = ({ title, children }: { title: string; children: ReactNode }) => (
  <span className="grid min-w-0 gap-0.5">
    <span className="text-sm font-semibold text-ink">{title}</span>
    {children}
  </span>
);

export function Ways({
  sdk,
  mode,
  onChange,
  more,
  filled,
}: {
  sdk: MiniSdk;
  mode: SendForm["mode"];
  onChange: (mode: SendForm["mode"]) => void;
  more: MiniSendOptions["more"];
  filled: Filled;
}) {
  const id = useId();
  return (
    <div className="grid gap-2.5">
      <fieldset aria-labelledby={id} className="flex min-w-0 flex-col gap-1.5">
        <p id={id} className="text-sm font-medium text-ink">
          玩法
        </p>
        <div className="grid grid-cols-2 gap-2">
          {here.map(({ mode: way, icon, title, text }) => {
            const chosen = way === mode;
            return (
              <Squircle key={way} radius={radius.choice}>
                <button
                  type="button"
                  aria-pressed={chosen}
                  onClick={() => {
                    if (!chosen) haptic("selection");
                    onChange(way);
                  }}
                  className="choice flex items-start gap-2 px-2.5 py-2.5 text-left @min-[24rem]/window:items-center @wide/window:gap-3 @wide/window:px-3.5"
                >
                  <Chip
                    icon={icon}
                    className={cn(
                      "choice-icon",
                      chosen ? "bg-accent-soft" : "bg-fill-2 text-ink-2",
                    )}
                  />
                  <Words title={title}>
                    <span className="text-xs text-balance text-ink-2">
                      {text}
                    </span>
                  </Words>
                </button>
              </Squircle>
            );
          })}
        </div>
      </fieldset>
      <OnSite sdk={sdk} more={more} filled={filled} />
    </div>
  );
}

/** What 红包站 alone sends, and the way to all of its 发红包. */
function OnSite({
  sdk,
  more,
  filled,
}: {
  sdk: MiniSdk;
  more: MiniSendOptions["more"];
  filled: Filled;
}) {
  /** The one pressed last, by its place: under way, or not opened. */
  const [pressed, setPressed] = useState<{
    key: string;
    to: string;
    failed: boolean;
  } | null>(null);
  const open = (key: string, to: string) => {
    if (pressed && !pressed.failed) return;
    setPressed({ key, to, failed: false });
    void openOnSite(sdk, filled(to)).then((opened) =>
      setPressed(opened === "failed" ? { key, to, failed: true } : null),
    );
  };
  const opening = (key: string) => pressed?.key === key && !pressed.failed;
  return (
    <Squircle radius={radius.choice + 6}>
      <section
        aria-label={more.title}
        className="hb-on-site grid gap-2 p-1.5 @min-[24rem]/window:p-2"
      >
        {/* Not a Squircle, which would cut the mark's glow. */}
        <button
          type="button"
          title="在红包站打开"
          aria-disabled={opening("all") || undefined}
          onClick={() => open("all", more.link.to)}
          className={cn(
            "press flex w-full rounded-[14px] items-center gap-2.5 px-1.5 py-1 text-left disabled:cursor-not-allowed disabled:opacity-45 not-disabled:hover:bg-gold-soft @wide/window:px-2",
            opening("all") && "loading-sheen",
          )}
        >
          <BrandMark size={28} />
          {/* On the narrowest phone broken after a comma, not in a word. */}
          <span className="min-w-0 flex-1 text-sm font-semibold break-keep wrap-anywhere text-ink">
            {more.title}
          </span>
          <span className="flex shrink-0 items-center gap-2 text-sm font-medium text-gold-ink">
            <span className="sr-only @wide/window:not-sr-only">
              {more.link.label}
            </span>
            <ExternalLink aria-hidden="true" className="size-4" />
          </span>
        </button>
        <div className="grid grid-cols-3 gap-1.5 @wide/window:gap-2">
          {more.modes.map(({ icon, title, text, to }) => {
            const face = icons[icon] ?? unknown;
            return (
              <Squircle key={to} radius={radius.choice}>
                <button
                  type="button"
                  title="在红包站打开"
                  aria-disabled={opening(to) || undefined}
                  onClick={() => open(to, to)}
                  className={cn(
                    "choice flex flex-col items-start gap-2 px-1.5 py-2.5 text-left @min-[24rem]/window:px-2.5 @wide/window:p-3",
                    opening(to) && "loading-sheen",
                  )}
                >
                  <span className="flex w-full items-start justify-between">
                    <Chip icon={face.icon} className={face.chip} />
                    <ExternalLink
                      aria-hidden="true"
                      className="size-3.5 text-ink-3"
                    />
                  </span>
                  <Words title={title}>
                    {/* In two lines on a phone, all three. */}
                    <span className="max-w-[6em] text-xs text-balance text-ink-2 @wide/window:max-w-none">
                      {text}
                    </span>
                  </Words>
                </button>
              </Squircle>
            );
          })}
        </div>
        {pressed?.failed && (
          <div role="alert" className="px-1.5 text-sm text-ink-2">
            <p>没能打开，请手动复制链接。</p>
            <p className="break-all select-all">{fullLink(pressed.to)}</p>
          </div>
        )}
        <p className="px-1.5 pb-1 text-xs break-keep wrap-anywhere text-ink-2 @wide/window:px-2">
          {more.text}
        </p>
      </section>
    </Squircle>
  );
}
