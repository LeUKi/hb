import { Fragment } from "react";
import { activityPath } from "../../lib/activity-route";
import { cn } from "../../lib/cn";
import { onLinkClick } from "../../lib/link-click";
import type { SentRecord } from "../../lib/record-shapes";
import {
  sentLine,
  sentNote,
  sentOver,
  sentPaused,
  sentQuantity,
} from "../../lib/sent-words";
import { useOmniboxController } from "../omnibox/use-omnibox-controller";
import { useWindowInfo } from "../shell/window-info";
import { MiniEnvelope } from "../ui/mini-envelope";
import { ListItem } from "../ui/reveal";
import { ShareBar } from "../ui/share-bar";
import { radius, Squircle } from "../ui/squircle";
import { type ChipTone, StatusChip } from "../ui/status-chip";
import { statusOf } from "./hongbao-card";
import { SenderIcons } from "./sender-links";

/**
 * 草稿 / 进行中 / 开奖中 / 已领完 … for a 红包 this account sent. 已归档 is
 * not said here: how it ended still is, however long ago (07 §3).
 */
function sentStatus(record: SentRecord): { text: string; tone: ChipTone } {
  const { activity, view, scheduleFailure } = record;
  if (activity.draft && scheduleFailure)
    return { text: "定时开放没有成功", tone: "danger" };
  if (sentPaused(record))
    return {
      text: activity.mode === "timed_draw" ? "报名已暂停" : "领取已暂停",
      tone: "warning",
    };
  return statusOf(view, {
    draft: activity.draft,
    scheduled: activity.scheduledOpenAt !== undefined,
  });
}

const noteTones = {
  quiet: "text-ink-3",
  warning: "text-warning",
  danger: "text-danger",
} as const;

/** "A · B · C", broken between its parts before inside one. */
function Parts({ text }: { text: string }) {
  return text.split(" · ").map((part, index) => (
    // biome-ignore lint/suspicious/noArrayIndexKey: a line of words
    <Fragment key={index}>
      {index > 0 && " · "}
      <span className="inline-block">{part}</span>
    </Fragment>
  ));
}

/** How far along it is: one number over a thin bar, the number alone once over. */
function Quantity({
  record,
  className,
}: {
  record: SentRecord;
  className?: string;
}) {
  const quantity = sentQuantity(record);
  if (!quantity) return null;
  return (
    <span
      className={cn(
        "grid w-34 shrink-0 content-start gap-1.5 text-sm text-ink-2 tabular-nums",
        className,
      )}
    >
      <span className="whitespace-nowrap">{quantity.text}</span>
      {quantity.part !== undefined && <ShareBar part={quantity.part} />}
    </span>
  );
}

/**
 * One of 我发的: the 红包, how far along it is, and the sender's pages of
 * it. The whole row is a link to the 红包 (a draft's too: 继续编辑 is on its
 * page, 07 §3), the icons over it. In a narrow window the number and the
 * icons share one last line; a draft, which has only 编辑, needs none.
 */
export function SentRow({ record }: { record: SentRecord }) {
  const { leaveTo } = useOmniboxController();
  const { compact } = useWindowInfo();
  const { activity } = record;
  const status = sentStatus(record);
  const note = sentNote(record);
  const underneath = compact && !activity.draft;
  // A draft's 编辑 in a narrow window: under the title and its chip, which
  // take the whole line, right of the two lines below.
  const besideIcon = compact && activity.draft && "pr-9";
  return (
    <ListItem className="relative">
      <Squircle radius={radius.row}>
        <a
          href={activityPath(activity.id)}
          onClick={(event) =>
            onLinkClick(
              event,
              () => void leaveTo({ to: "activity", id: activity.id }),
            )
          }
          className={cn(
            "grid gap-1 p-3 text-left transition-colors hover:bg-fill-2",
            !compact && "pr-40",
          )}
        >
          <span className="flex min-w-0 items-center gap-3.5">
            <MiniEnvelope
              ended={sentOver(record)}
              draft={activity.draft}
              code={activity.participation === "code"}
            />
            <span className="grid min-w-0 flex-1 gap-0.5">
              <span className="flex min-w-0 items-center gap-2">
                <span className="truncate text-base font-medium text-ink">
                  {activity.title}
                </span>
                <StatusChip tone={status.tone} dot>
                  {status.text}
                </StatusChip>
              </span>
              {/* The number beside these two lines only: the title has the
                  whole width up to the icons. */}
              <span className="flex min-w-0 gap-3.5">
                <span className="grid min-w-0 flex-1 gap-0.5">
                  <span
                    className={cn(
                      "line-clamp-2 text-sm text-ink-2 [overflow-wrap:anywhere]",
                      besideIcon,
                    )}
                  >
                    <Parts text={sentLine(record)} />
                  </span>
                  <span
                    className={cn(
                      // Broken between its phrases, a date never in two.
                      "line-clamp-3 text-xs break-keep tabular-nums [overflow-wrap:anywhere]",
                      besideIcon,
                      noteTones[note.tone],
                    )}
                    title={note.title}
                  >
                    {note.lead && (
                      <span className="text-warning">
                        <Parts text={note.lead} /> ·{" "}
                      </span>
                    )}
                    <Parts text={note.text} />
                  </span>
                </span>
                {!compact && (
                  <Quantity record={record} className="text-right" />
                )}
              </span>
            </span>
          </span>
          {underneath && (
            <span className="flex h-9 items-center">
              <Quantity record={record} />
            </span>
          )}
        </a>
      </Squircle>
      <span
        className={cn(
          "pointer-events-none absolute flex *:pointer-events-auto",
          compact ? "right-1.5 bottom-3" : "inset-y-0 right-2 items-center",
        )}
      >
        <SenderIcons
          activity={activity}
          openPayments={Boolean(record.openPayments)}
          packed={compact && activity.draft}
        />
      </span>
    </ListItem>
  );
}
