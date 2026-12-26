import { ChevronRight } from "lucide-react";
import { payoutLabel } from "../../lib/payment-display";
import type { JoinedRecord } from "../../lib/record-shapes";
import { clockLabel } from "../../lib/roster-time";
import { shownAmount } from "../../lib/units";
import { FishMark } from "../ui/fish";
import { MiniEnvelope } from "../ui/mini-envelope";
import { radius, Squircle } from "../ui/squircle";
import { type ChipTone, StatusChip } from "../ui/status-chip";

/** One of 我参与的, whole a button: 红包记录, and the 社区小程序's home. */
export function JoinedRowButton({
  item,
  onOpen,
  dense = false,
}: {
  item: JoinedRecord;
  /** With the row pressed: its envelope grows into the page (card-flight.ts). */
  onOpen: (row: HTMLElement) => void;
  /** Two lines, for a short list among others (the 社区小程序's home). */
  dense?: boolean;
}) {
  const { outcome, payment, verb } = item;
  const state = payment && payoutLabel(payment);
  // A running 红包's 口令 stays off the list: a screenshot of it would give
  // the 口令 away (05 §9). It is public once the 红包 ended.
  const how = item.code
    ? `代码判定${verb}`
    : !item.password
      ? `直接${verb}`
      : item.ended
        ? `用口令 ${item.password} ${verb}`
        : `用口令${verb}`;
  const amount = outcome.amount && (
    <span
      className={`text-base font-semibold tabular-nums ${payment?.status === "failed" ? "text-ink-3" : "text-success"}`}
    >
      +{shownAmount(outcome.amount, item.unit).text}
      <span className="ml-0.5 text-xs font-medium">{item.unit.unit}</span>
      {item.fish && <FishMark />}
    </span>
  );
  const status: { text: string; tone: ChipTone } | null | undefined =
    outcome.amount && item.fish
      ? { text: "在🐟额", tone: "success" }
      : outcome.amount && item.self
        ? // 自领 (docs/self-claim-design.md): no payment to follow.
          { text: "自领", tone: "neutral" }
        : state;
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
  return (
    <Squircle radius={radius.row}>
      <button
        type="button"
        onClick={(event) => onOpen(event.currentTarget)}
        className="flex w-full items-center gap-3.5 p-3 text-left transition-colors hover:bg-fill-2"
      >
        <MiniEnvelope ended={item.ended} code={item.code} />
        <span className="grid min-w-0 flex-1 gap-0.5">
          <span className="truncate text-base font-medium text-ink">
            {item.title}
          </span>
          <span className="truncate text-sm text-ink-2">
            {item.author}的红包 · {how}
          </span>
          <span className="truncate text-xs text-ink-3">
            {clockLabel(item.at)} {verb}
          </span>
        </span>
        <span className="grid shrink-0 justify-items-end gap-1">
          {amount || (
            <StatusChip tone={outcome.tone}>{outcome.label}</StatusChip>
          )}
          {status && (
            <StatusChip tone={status.tone} dot>
              {status.text}
            </StatusChip>
          )}
        </span>
        <ChevronRight
          className="size-5 shrink-0 text-ink-3"
          aria-hidden="true"
        />
      </button>
    </Squircle>
  );
}
