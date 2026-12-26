import { forumHref, MINI_HOP_PATH } from "@hb/contracts";
import { ExternalLink } from "lucide-react";
import { useState } from "react";
import { Button, type ButtonProps } from "@/components/ui/button";
import { MorphLabel } from "@/components/ui/morph-label";
import { cn } from "@/lib/cn";
import { activityShareUrl } from "@/lib/emoji-links";
import { hop } from "./api";
import type { MiniSdk } from "./sdk";

/** 红包站's origin, for its links: Stage for the sandbox (vite.config.ts). */
export const SITE = __HB_ORIGIN__;

/** The one address the 社区 opens for this app (manifest.json `links`). */
const GO = `${SITE}${MINI_HOP_PATH}`;

/**
 * A 红包's link on 红包站 to copy: likely pasted into a post here, so as
 * 分享 writes links into posts, no emoji in it (forumHref; a community iOS
 * client crashed on them). 红包站 reads either form.
 */
export const siteLink = (id: string) => forumHref(activityShareUrl(id, SITE));

/** The same 红包's page as a path on 红包站, for 中转. */
export const sitePath = (id: string) => new URL(siteLink(id)).pathname;

export type Opened = "opened" | "cancelled" | "failed";

/**
 * An address with what is filled in here (send-state.ts withFilled), made as
 * it is opened. Never shown: it has their 口令 in it.
 */
export type Filled = (to: string) => string;

/** `to` as one can copy it: a path is on 红包站. */
export const fullLink = (to: string) =>
  to.startsWith("/") ? `${SITE}${to}` : to;

/**
 * Opens `to` — a path on 红包站, or a Credit 站 address — through 中转
 * (docs/mini-app-design.md §8). The 社区 opens only the exact addresses a
 * version declares (its kit of 2026-11-08), so 红包站 is told first where
 * this goes, then the 社区 opens /magic, shows where and asks; /magic leads on.
 * Told first and only then opened: a /magic opened sooner would find the last
 * place asked instead.
 */
export async function openOnSite(sdk: MiniSdk, to: string): Promise<Opened> {
  try {
    await hop(sdk, to);
  } catch {
    return "failed";
  }
  return sdk.links.open(GO).then(
    () => "opened" as const,
    (error: { code?: string } | undefined) =>
      error?.code === "USER_CANCELLED"
        ? ("cancelled" as const)
        : ("failed" as const),
  );
}

/** Opening `to` from one button: under way, or not opened. */
export function useSiteLink(sdk: MiniSdk, to: string, filled?: Filled) {
  const [failed, setFailed] = useState(false);
  const [opening, setOpening] = useState(false);
  const open = () => {
    if (opening) return;
    setOpening(true);
    void openOnSite(sdk, filled?.(to) ?? to).then((opened) => {
      setOpening(false);
      setFailed(opened === "failed");
    });
  };
  return { failed, opening, open };
}

/**
 * A page of 红包站 (`to`, a path), opened through 中转. Not opened (the
 * browser or the 社区 would not; a cancel is the person's own choice): the
 * link shows to select.
 */
export function OpenLink({
  sdk,
  to,
  filled,
  label = "在红包站打开",
  aside = false,
  variant = aside ? "ghost" : "secondary",
  size = aside ? "xs" : "sm",
}: {
  sdk: MiniSdk;
  to: string;
  filled?: Filled;
  label?: string;
  /**
   * Across from a block's title (block.tsx): lighter than what it belongs
   * to, its icon last, the link to select on a line under both.
   */
  aside?: boolean;
  /** Primary where going there is all one can do. */
  variant?: ButtonProps["variant"];
  size?: ButtonProps["size"];
}) {
  const { failed, opening, open } = useSiteLink(sdk, to, filled);
  const icon = <ExternalLink aria-hidden="true" />;
  return (
    <>
      {failed && (
        <p
          className={cn(
            "text-sm break-all text-ink-2 select-all",
            aside && "order-last basis-full",
          )}
        >
          {fullLink(to)}
        </p>
      )}
      <Button
        variant={variant}
        size={size}
        className={
          aside
            ? size === "sm"
              ? "-mr-3.5 ml-auto"
              : "-mr-2.5"
            : "justify-self-start"
        }
        title={aside ? "在红包站打开" : undefined}
        aria-disabled={opening || undefined}
        onClick={open}
      >
        {!aside && icon}
        <MorphLabel fit={false}>
          {failed ? "没能打开，请手动复制链接" : label}
        </MorphLabel>
        {aside && icon}
      </Button>
    </>
  );
}
