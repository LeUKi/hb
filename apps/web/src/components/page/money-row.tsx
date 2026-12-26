import { ChevronRight } from "lucide-react";
import type { ComponentType, ReactNode } from "react";
import { cn } from "../../lib/cn";
import { onLinkClick } from "../../lib/link-click";
import { clockLabel, fullTime } from "../../lib/roster-time";
import { ListItem } from "../ui/reveal";
import { radius, Squircle } from "../ui/squircle";
import { type ChipTone, StatusChip } from "../ui/status-chip";

/** What kind of record it is, where no person stands for it: a grey line icon. */
export function RowIcon({
  icon: Icon,
}: {
  icon: ComponentType<{ className?: string }>;
}) {
  return (
    <Squircle radius={11}>
      <span
        aria-hidden="true"
        className="grid size-9 shrink-0 place-items-center bg-fill-2 text-ink-3"
      >
        <Icon className="size-[18px]" />
      </span>
    </Squircle>
  );
}

const amountTones = {
  ink: "text-ink",
  /** Money that came in. */
  success: "text-success",
  /** Money that did not move: failed, or never paid. */
  quiet: "text-ink-3",
} as const;

type Going =
  /** To another page: a real link. */
  | { href: string; onGo: () => void; onOpen?: undefined }
  /** A dialog on this page: a button. */
  | { onOpen: () => void; href?: undefined; onGo?: undefined }
  /** Nothing more to see: only text, with no arrow. */
  | { href?: undefined; onGo?: undefined; onOpen?: undefined };

/**
 * One record of money, the same on every list of them (07 §1): who or what
 * it was, what is known about it, when, and at the right how much and where
 * it stands. The whole row opens it, when there is something to open.
 */
export function MoneyRow({
  lead,
  title,
  mark,
  line,
  lineInFull = false,
  at,
  when,
  amount,
  amountTone = "ink",
  status,
  below,
  ...going
}: {
  /**
   * An Avatar of 36, a MiniEnvelope or a RowIcon; none where every row would
   * have the same one (三方积分's 发放记录: names only, no faces).
   */
  lead?: ReactNode;
  title: ReactNode;
  /** Beside the title: a small tag (没登录). */
  mark?: ReactNode;
  /** What tells it from the others: wraps to two lines, never cut in one. */
  line?: ReactNode;
  /** All of `line`, however long: a reason someone is owed (站长扣回). */
  lineInFull?: boolean;
  /** When, in ms: to the minute here, to the second on hover. */
  at?: number;
  /** Instead of the time alone: what happens next, or the time and more. */
  when?: ReactNode;
  /** With its unit. */
  amount?: ReactNode;
  amountTone?: keyof typeof amountTones;
  status?: { text: string; tone: ChipTone } | null;
  /** Under the row, outside what opens it (a message and its own button). */
  below?: ReactNode;
} & Going) {
  const opens = Boolean(going.href || going.onOpen);
  const body = (
    <>
      {lead && (
        <span className="flex shrink-0 self-start pt-0.5">{lead}</span>
      )}
      <span className="grid min-w-0 flex-1 gap-0.5">
        <span className="flex min-w-0 items-center gap-1.5">
          <span className="truncate text-base text-ink">{title}</span>
          {mark}
        </span>
        {line && (
          <span
            className={cn(
              "text-sm text-ink-2 [overflow-wrap:anywhere]",
              !lineInFull && "line-clamp-2",
            )}
          >
            {line}
          </span>
        )}
        {(when || at !== undefined) && (
          <span
            className="text-xs text-ink-3 tabular-nums"
            title={at === undefined ? undefined : fullTime(at)}
          >
            {when ?? (at === undefined ? null : clockLabel(at))}
          </span>
        )}
      </span>
      {(amount || status) && (
        <span className="grid shrink-0 justify-items-end gap-1">
          {amount && (
            <span
              className={cn(
                "text-base font-semibold whitespace-nowrap tabular-nums",
                amountTones[amountTone],
              )}
            >
              {amount}
            </span>
          )}
          {status && (
            <StatusChip tone={status.tone} dot>
              {status.text}
            </StatusChip>
          )}
        </span>
      )}
      {opens && (
        <ChevronRight
          className="size-5 shrink-0 text-ink-3"
          aria-hidden="true"
        />
      )}
    </>
  );
  const shape = "flex w-full items-center gap-3 p-3 text-left";
  const { href, onGo, onOpen } = going;
  return (
    <ListItem>
      {href ? (
        <Squircle radius={radius.row}>
          <a
            href={href}
            onClick={(event) => onLinkClick(event, onGo)}
            className={cn(shape, "transition-colors hover:bg-fill-2")}
          >
            {body}
          </a>
        </Squircle>
      ) : onOpen ? (
        <Squircle radius={radius.row}>
          <button
            type="button"
            onClick={onOpen}
            className={cn(shape, "transition-colors hover:bg-fill-2")}
          >
            {body}
          </button>
        </Squircle>
      ) : (
        <div className={shape}>{body}</div>
      )}
      {below && (
        <div className={cn("pr-3 pb-3", lead ? "pl-15" : "pl-3")}>{below}</div>
      )}
    </ListItem>
  );
}
