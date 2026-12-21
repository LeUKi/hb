import type { ActivityRaise } from "@hb/contracts";
import { useRouter } from "@tanstack/react-router";
import { useAtom, useSetAtom } from "jotai";
import { ChevronRight } from "lucide-react";
import { motion } from "motion/react";
import { useEffect } from "react";
import type { HongbaoActivity } from "../../lib/hongbao";
import { liveRaisesAtom } from "../../lib/live-state";
import { switchOverlay } from "../../lib/overlay";
import { raiseNewsText, raiseOpenAtom } from "../../lib/raise";
import { useSessionUser } from "../../lib/session";
import { useKeptOnceRequest } from "../balance/transfer";
import { Avatar } from "../ui/avatar";
import { Squircle } from "../ui/squircle";
import type { CoverMotion } from "./cover-motion";
import { raiseOnceKey } from "./raise-dialog";

/** How long a 加注 just made is said in the entries' place. */
const NEWS_MS = 4_000;

/**
 * Whether this viewer may add now, and the way to: the 加注 window, or for
 * a guest the account card (docs/raise-design.md §3.1). One whose answer
 * never came can still be asked about, 领完 or not.
 */
export function useRaiseAccess(
  activity: { id: string; raise?: ActivityRaise } | undefined,
  author: boolean,
) {
  const user = useSessionUser();
  const router = useRouter();
  const setOpen = useSetAtom(raiseOpenAtom);
  const unsure = useKeptOnceRequest(
    raiseOnceKey(activity?.id ?? ""),
    user?.id ?? "",
  );
  const raise = activity?.raise;
  const mayRaise =
    activity !== undefined &&
    (Boolean(raise?.on && (raise.everyone || author)) ||
      unsure.kept() !== undefined);
  const open = () => {
    if (!activity) return;
    if (user) setOpen(activity.id);
    else switchOverlay(router, { panel: "account" });
  };
  return { mayRaise, open };
}

export type RaiseNews = { key: string; text: string };

/** A 加注 just made (§3.4): said for four seconds, a newer one in its place. */
export function useRaiseNews(activity: HongbaoActivity): RaiseNews | null {
  const [news, setNews] = useAtom(liveRaisesAtom);
  const said = news?.id === activity.id ? news : null;
  useEffect(() => {
    if (!said) return;
    const timer = window.setTimeout(
      () => setNews((current) => (current === said ? null : current)),
      NEWS_MS,
    );
    return () => window.clearTimeout(timer);
  }, [said, setNews]);
  if (!said) return null;
  return {
    key: said.items.at(-1)?.id ?? "",
    text: raiseNewsText(said.items, activity.mode === "timed_draw"),
  };
}

/**
 * 加注名单's entry, beside the 名单入口 and drawn as it is (§3.1): the
 * latest who added, then its name. Nobody yet: it opens the 加注 window
 * itself, the list having nothing in it. Only the 红包 page passes it to
 * the cover: the 社区 mini app has no 加注.
 */
export function RaiseEntry({
  activity,
  onOpen,
  motions,
}: {
  activity: HongbaoActivity;
  onOpen: () => void;
  motions: CoverMotion;
}) {
  const faces = activity.raise?.faces ?? [];
  return (
    <Squircle radius={11}>
      <motion.button
        id="raise-list-entry"
        type="button"
        aria-haspopup="dialog"
        onClick={onOpen}
        layout="position"
        layoutDependency={motions.state}
        transition={motions.leaf.transition}
        className="hb-roster-entry flex h-8 shrink-0 items-center gap-2 px-1.5"
        data-hb-part="raise"
        data-morph="move"
      >
        {faces.length > 0 && (
          <span aria-hidden="true" className="flex -space-x-1.5">
            {faces.map((person) => (
              <span
                key={person.id}
                className="hb-data-avatar flex rounded-full"
              >
                <Avatar
                  name={person.displayName || person.username}
                  src={person.avatarUrl}
                  size={22}
                />
              </span>
            ))}
          </span>
        )}
        <span className="hb-roster-label text-[15px] font-medium">
          加注名单
        </span>
        <ChevronRight className="size-4 opacity-70" aria-hidden="true" />
      </motion.button>
    </Squircle>
  );
}
