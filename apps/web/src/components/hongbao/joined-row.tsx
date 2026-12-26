import { ChevronRight } from "lucide-react";
import { cn } from "../../lib/cn";
import { onLinkClick } from "../../lib/link-click";
import { payoutLabel } from "../../lib/payment-display";
import { payoutWait } from "../../lib/payout-wait";
import type { JoinedRecord } from "../../lib/record-shapes";
import { clockLabel, openingLabel } from "../../lib/roster-time";
import { shownAmount } from "../../lib/units";
import { useBefore } from "../../lib/use-before";
import { useWindowInfo } from "../shell/window-info";
import { FishMark } from "../ui/fish";
import { MiniEnvelope } from "../ui/mini-envelope";
import { radius, Squircle } from "../ui/squircle";
import { type ChipTone, StatusChip } from "../ui/status-chip";

/** One of 我参与的, pressed whole: 红包记录, and the 社区小程序's home. */
export function JoinedRowButton({
  item,
  href,
  onOpen,
  dense = false,
}: {
  item: JoinedRecord;
  /** The 红包's address here: the row is a real link then. */
  href?: string;
  /** With a dense row: its envelope grows into the page (card-flight.ts). */
  onOpen: (row?: HTMLElement) => void;
  /** Two lines, for a short list among others (the 社区小程序's home). */
  dense?: boolean;
}) {
  const { compact } = useWindowInfo();
  const { outcome, payment, verb } = item;
  // Signed up: when to come back for the result, until then.
  const drawing = useBefore(item.drawAt ?? 0);
  const wait = payoutWait(payment, { points: item.points });
  // The two at the right; in a narrow window the amount is beside the title
  // and the state beside the time, so the line between has the whole width.
  const amount = outcome.amount && (
    <span
      className={cn(
        "shrink-0 text-base font-semibold whitespace-nowrap tabular-nums",
        item.unsettled
          ? "text-ink"
          : payment?.status === "failed"
            ? "text-ink-3"
            : "text-success",
      )}
    >
      {!item.unsettled && "+"}
      {shownAmount(outcome.amount, item.unit).text}
      <span className="ml-0.5 text-xs font-medium">{item.unit.unit}</span>
      {item.fish && <FishMark />}
    </span>
  );
  const status: { text: string; tone: ChipTone } | null | undefined =
    outcome.amount && item.unsettled
      ? { text: outcome.label, tone: outcome.tone }
      : outcome.amount && item.fish
        ? { text: "在🐟额", tone: "success" }
        : outcome.amount && item.self
          ? // 自领 (docs/self-claim-design.md): no payment to follow.
            { text: "自领", tone: "neutral" }
          : payment && payoutLabel(payment);
  const state = !outcome.amount ? (
    <StatusChip tone={outcome.tone}>{outcome.label}</StatusChip>
  ) : (
    status && (
      <StatusChip tone={status.tone} dot>
        {status.text}
      </StatusChip>
    )
  );
  // A running 红包's 口令 stays off the list: a screenshot of it would give
  // the 口令 away (05 §9). It is public once the 红包 ended.
  const how = item.code
    ? // Played, nothing claimed: 代码判定 alone.
      `代码判定${verb === "开始玩" ? "" : verb}`
    : !item.password
      ? `直接${verb}`
      : item.ended
        ? `用口令 ${item.password} ${verb}`
        : `用口令${verb}`;
  if (dense)
    return (
      <Squircle radius={radius.row}>
        <button
          type="button"
          onClick={(event) => onOpen(event.currentTarget)}
          className="press flex h-16 w-full items-center gap-3 px-2 text-left hover:bg-fill-2"
          data-fly-card={item.activityId}
        >
          <span
            className="flex shrink-0"
            data-fly="red"
            data-ended={item.ended || undefined}
          >
            <MiniEnvelope ended={item.ended} code={item.code} size="sm" />
          </span>
          <span className="grid min-w-0 flex-1 gap-0.5">
            <span
              className="truncate text-base font-medium text-ink"
              data-fly="title"
            >
              {item.title}
            </span>
            <span className="truncate text-xs text-ink-3">
              {clockLabel(item.at)} · {item.author}
            </span>
          </span>
          <span className="grid shrink-0 justify-items-end gap-0.5">
            {amount || (
              <StatusChip tone={outcome.tone}>{outcome.label}</StatusChip>
            )}
            {status && (
              // Words alone: only what is not done yet stands out.
              <span
                className={`text-xs ${status.tone === "warning" ? "text-warning" : status.tone === "danger" ? "text-danger" : "text-ink-3"}`}
              >
                {status.text}
              </span>
            )}
          </span>
          <ChevronRight
            className="size-4 shrink-0 text-ink-3"
            aria-hidden="true"
          />
        </button>
      </Squircle>
    );
  const className = "press grid w-full gap-1 p-3 text-left hover:bg-fill-2";
  const inside = (
    <>
      <span className="flex min-w-0 items-center gap-3.5">
        <MiniEnvelope ended={item.ended} code={item.code} />
        <span className="grid min-w-0 flex-1 gap-0.5">
          <span className="flex min-w-0 items-center justify-between gap-3">
            <span className="truncate text-base font-medium text-ink">
              {item.title}
            </span>
            {compact && amount}
          </span>
          <span className="line-clamp-2 text-sm text-ink-2 [overflow-wrap:anywhere]">
            {item.author}的红包 ·{" "}
            <span className={item.password ? undefined : "inline-block"}>
              {how}
            </span>
          </span>
          {/* The date whole on its line; a state with no room beside one of
              another year goes under it. */}
          <span className="flex min-w-0 flex-wrap items-center justify-between gap-x-2 gap-y-1">
            <span className="text-xs whitespace-nowrap text-ink-3 tabular-nums">
              {drawing && item.drawAt !== undefined
                ? openingLabel(item.drawAt)
                : clockLabel(item.at)}{" "}
              {drawing ? "开奖" : verb}
            </span>
            {compact && state && <span className="ml-auto">{state}</span>}
          </span>
        </span>
        {!compact && (
          <span className="grid shrink-0 justify-items-end gap-1">
            {amount}
            {state}
          </span>
        )}
        <ChevronRight
          className="size-5 shrink-0 text-ink-3"
          aria-hidden="true"
        />
      </span>
      {/* Why it has not arrived: whole, from the title's edge to the end. */}
      {wait && (
        <span
          className={cn(
            // Broken between its phrases, a date never in two.
            "pl-14.5 text-xs text-pretty break-keep tabular-nums [overflow-wrap:anywhere]",
            wait.tone === "warning" ? "text-warning" : "text-ink-3",
          )}
        >
          {wait.text}
        </span>
      )}
    </>
  );
  return (
    <Squircle radius={radius.row}>
      {href ? (
        <a
          href={href}
          onClick={(event) => onLinkClick(event, () => onOpen())}
          className={className}
        >
          {inside}
        </a>
      ) : (
        <button type="button" onClick={() => onOpen()} className={className}>
          {inside}
        </button>
      )}
    </Squircle>
  );
}
