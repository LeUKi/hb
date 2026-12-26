import { scopeTag } from "@hb/contracts";
import { Braces, Globe } from "lucide-react";
import { cn } from "../../lib/cn";
import type { HongbaoActivity } from "../../lib/hongbao";
import { endLabels, type PublicView } from "../../lib/hongbao";
import { clockLabel, openingLabel } from "../../lib/roster-time";
import { sealGlyphs } from "../../lib/seal";
import { amountText } from "../../lib/units";
import { Avatar } from "../ui/avatar";
import { EmojiText } from "../ui/emoji-text";
import { LinuxDoMark } from "../ui/linux-do-mark";
import { PointsCapsule } from "../ui/points-mark";
import { radius, Squircle } from "../ui/squircle";
import { type ChipTone, StatusChip } from "../ui/status-chip";
import { coverCells } from "./cover-cells";

/** One line for how much is left, the way the cover's quantity cell says it. */
export function quantityLine(activity: HongbaoActivity, view: PublicView) {
  // Protocol 5: "奖池还剩 17.92 LDC（30%）".
  if (view.quantity.kind === "pool")
    return `奖池还剩 ${amountText(view.quantity.left, activity.unit)}${view.quantity.share ? `（${view.quantity.share}）` : ""}`;
  const cell = coverCells(activity, view)[1];
  // "已领 3 / 10 份", but "余量有限": a space only before a number.
  return `${cell.label}${/^\d/.test(cell.value) ? " " : ""}${cell.value}${cell.unit ? ` ${cell.unit}` : ""}`;
}

/**
 * A 红包's status tag, the same in every list: 草稿, 进行中, 开奖中 (still
 * running: its result is to come), 已归档, or why it ended.
 */
export function statusOf(
  view: PublicView,
  {
    draft = false,
    archived = false,
    scheduled = false,
  }: { draft?: boolean; archived?: boolean; scheduled?: boolean } = {},
) {
  // 定时开放 (scheduled-opening §1): a draft timed to open.
  if (draft && scheduled) return { text: "待开放", tone: "warning" as const };
  if (draft) return { text: "草稿", tone: "neutral" as const };
  if (!view.endReason) return { text: "进行中", tone: "success" as const };
  if (view.endReason === "settling")
    return { text: "开奖中", tone: "warning" as const };
  if (view.endReason === "settle")
    return { text: "结算中", tone: "warning" as const };
  if (archived) return { text: "已归档", tone: "neutral" as const };
  return { text: endLabels[view.endReason], tone: "neutral" as const };
}

/** What a card's seal says, and whether its red is grey. */
export function cardSeal(activity: HongbaoActivity, view: PublicView) {
  const ended = view.ended && view.endReason !== "settling";
  const glyph = ended
    ? sealGlyphs.ended
    : view.endReason === "settling"
      ? sealGlyphs.drawing
      : activity.mode === "timed_draw"
        ? sealGlyphs.draw
        : sealGlyphs.open;
  return { ended, glyph };
}

/**
 * A 红包 as a card (红包广场): a small red cover with the sender and the
 * title, its seal on the curved edge, then the reward, what is left, the
 * deadline and the status on the paper.
 */
export function HongbaoCard({
  activity,
  view,
  onOpen,
  mine,
}: {
  activity: HongbaoActivity;
  view: PublicView;
  /** With the card pressed: its red goes on to the page (card-flight.ts). */
  onOpen: (card: HTMLElement) => void;
  /** The viewer's part in it: 已领取 / 已报名 / 未中奖 / 你发的. */
  mine?: { text: string; tone: ChipTone } | null;
}) {
  const { ended, glyph } = cardSeal(activity, view);
  // 即将开放 (scheduled-opening §7): a draft timed to open.
  const upcoming = activity.draft ? activity.scheduledOpenAt : undefined;
  const status =
    upcoming !== undefined
      ? { text: "即将开放", tone: "warning" as const }
      : statusOf(view);
  const draw = activity.mode === "timed_draw";
  return (
    <Squircle radius={radius.card + 4}>
      <button
        type="button"
        onClick={(event) => onOpen(event.currentTarget)}
        data-fly-card={activity.id}
        className="panel group grid h-full w-full content-start text-left transition-colors hover:bg-white/80"
      >
        <span
          className={cn(
            "hb-card-cover relative grid content-start gap-1.5 px-4 pt-3.5 pb-7",
            ended && "hb-ended",
            // 代码判定红包: 黑漆描金 here too (05 §14).
            activity.mode === "code" && "hb-code",
          )}
        >
          <span className="flex min-w-0 items-center gap-1.5 text-xs text-cream-2">
            <span className="inline-flex shrink-0" data-fly="avatar">
              <Avatar
                name={activity.author.displayName}
                src={activity.author.avatarUrl}
                size={18}
              />
            </span>
            <span className="truncate" data-fly="name">
              {activity.author.displayName}的红包
            </span>
          </span>
          <span
            className="hb-cover-title line-clamp-2 text-lg leading-snug font-semibold text-cream"
            data-fly="title"
          >
            <EmojiText text={activity.title} />
          </span>
          <span
            aria-hidden="true"
            className={cn(
              "hb-card-seal absolute top-full left-1/2 grid size-9 -translate-x-1/2 -translate-y-1/2 place-items-center rounded-full font-bold",
              // Words (开奖中) small enough for the coin.
              Array.from(glyph).length > 1 ? "text-[9px]" : "text-sm",
              ended && "hb-seal-muted",
            )}
          >
            {glyph}
          </span>
        </span>
        <span className="grid gap-1 px-4 pt-6 pb-4">
          <span className="truncate text-sm text-ink-2">
            {activity.rewardSummary}
          </span>
          <span className="truncate text-xs text-ink-3">
            {quantityLine(activity, view)}
            {upcoming !== undefined
              ? ` · ${openingLabel(upcoming)} 开放`
              : !view.endReason &&
                ` · ${draw ? "开奖" : "截止"} ${clockLabel(view.deadlineAt)}`}
          </span>
          <span className="mt-2 flex flex-wrap items-center gap-1.5">
            <StatusChip tone={status.tone} dot>
              {status.text}
            </StatusChip>
            {activity.mode === "code" ? (
              <Squircle radius={radius.tag}>
                <span className="hb-lacquer-chip inline-flex h-6 items-center gap-1 px-2 text-xs font-medium">
                  <Braces className="size-3.5" aria-hidden="true" />
                  代码判定
                </span>
              </Squircle>
            ) : (
              <StatusChip tone="neutral">
                {activity.participation === "password"
                  ? "口令红包"
                  : "无需口令"}
              </StatusChip>
            )}
            {activity.scope && (
              <StatusChip tone="neutral">{scopeTag(activity.scope)}</StatusChip>
            )}
            {activity.fish && <StatusChip tone="neutral">🐟额</StatusChip>}
            {activity.points && (
              <PointsCapsule name={activity.points.name} small />
            )}
            {/* Its 口令 only on its own page: this card is the way in. */}
            {activity.pageOnly && activity.mode !== "code" && (
              <StatusChip tone="neutral">关闭首页领取</StatusChip>
            )}
            {/* Its post's link is on its page: the whole card is one button. */}
            {activity.topic && (
              <StatusChip tone="neutral" className="gap-1">
                <LinuxDoMark className="size-3.5" />
                来自帖子
              </StatusChip>
            )}
            {/* Its 附带网页 opens on its page, as the post's link does. */}
            {activity.page && (
              <StatusChip tone="neutral" className="gap-1">
                <Globe className="size-3.5" aria-hidden="true" />
                附带网页
              </StatusChip>
            )}
            {mine && <StatusChip tone={mine.tone}>{mine.text}</StatusChip>}
          </span>
        </span>
      </button>
    </Squircle>
  );
}
