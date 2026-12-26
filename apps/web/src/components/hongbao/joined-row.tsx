import { ChevronRight } from "lucide-react";
import { cn } from "../../lib/cn";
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
import { StatusChip } from "../ui/status-chip";

/** One of 我参与的, whole a button: 红包记录, and the 社区小程序's home. */
export function JoinedRowButton({
  item,
  onOpen,
}: {
  item: JoinedRecord;
  onOpen: () => void;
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
        payment?.status === "failed" ? "text-ink-3" : "text-success",
      )}
    >
      +{shownAmount(outcome.amount, item.unit).text}
      <span className="ml-0.5 text-xs font-medium">{item.unit.unit}</span>
      {item.fish && <FishMark />}
    </span>
  );
  const paid = payment && payoutLabel(payment);
  const state = !outcome.amount ? (
    <StatusChip tone={outcome.tone}>{outcome.label}</StatusChip>
  ) : item.fish ? (
    <StatusChip tone="success" dot>
      在🐟额
    </StatusChip>
  ) : item.self ? (
    // 自领 (docs/self-claim-design.md): no payment to follow.
    <StatusChip dot>自领</StatusChip>
  ) : (
    paid && (
      <StatusChip tone={paid.tone} dot>
        {paid.text}
      </StatusChip>
    )
  );
  // A running 红包's 口令 stays off the list: a screenshot of it would give
  // the 口令 away (05 §9). It is public once the 红包 ended.
  const how = item.code
    ? `代码判定${verb}`
    : !item.password
      ? `直接${verb}`
      : item.ended
        ? `用口令 ${item.password} ${verb}`
        : `用口令${verb}`;
  return (
    <Squircle radius={radius.row}>
      <button
        type="button"
        onClick={onOpen}
        className="grid w-full gap-1 p-3 text-left transition-colors hover:bg-fill-2"
      >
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
            <span className="flex min-w-0 items-center justify-between gap-2">
              <span className="text-xs text-ink-3 tabular-nums">
                <span className="inline-block">
                  {drawing && item.drawAt !== undefined
                    ? openingLabel(item.drawAt)
                    : clockLabel(item.at)}
                </span>{" "}
                <span className="inline-block">{drawing ? "开奖" : verb}</span>
              </span>
              {compact && state}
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
      </button>
    </Squircle>
  );
}
