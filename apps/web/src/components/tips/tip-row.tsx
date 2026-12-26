import type { Tip, TipMethod, TipStatus } from "@hb/contracts";
import { formatWholeAmount } from "@hb/contracts";
import { useNavigate } from "@tanstack/react-router";
import { useId } from "react";
import { cn } from "../../lib/cn";
import { MoneyRow } from "../page/money-row";
import { Avatar } from "../ui/avatar";
import { Button } from "../ui/button";
import { PersonName } from "../ui/person";
import { Reveal } from "../ui/reveal";
import { type ChipTone, StatusChip } from "../ui/status-chip";

// One tip in 我的打赏 (docs/tip-design.md §7), as the site's other records
// of money (07 §1): who, how it was paid and through which 打赏卡, when, how
// much, and its 留言 in full under them.

export const tipMethodName: Record<TipMethod, string> = {
  checkout: "Credit 站",
  merchant: "我的商户",
  balance: "🐟额",
};

/** “10 LDC”; what is paid from 🐟额 is in 🐟. */
export function tipAmount(minor: number, method: TipMethod | null) {
  return `${formatWholeAmount(minor)} ${method === "balance" ? "🐟" : "LDC"}`;
}

/** Where a tip stands, on its row and its own page; done needs no word. */
export const tipStatus: Record<
  Exclude<TipStatus, "done">,
  { text: string; tone: ChipTone }
> = {
  pending: { text: "等付款", tone: "warning" },
  unpaid: { text: "未付款", tone: "neutral" },
  // 我的商户 only, which is not built (tip-design §12): never seen today.
  sending: { text: "发放中", tone: "warning" },
  not_sent: { text: "发放失败", tone: "danger" },
};

/** A 留言 its card's owner hid: who still reads it. */
export function hiddenMessageNote(tip: Pick<Tip, "direction" | "counterpart">) {
  if (tip.direction === "out")
    return "作者隐藏了这条留言，只有你和作者看得到。";
  return tip.counterpart
    ? "已隐藏，只有你和对方看得到。"
    : "已隐藏，只有你看得到。";
}

export function TipRow({
  tip,
  onHide,
  busy,
  hiding,
  failure,
}: {
  tip: Tip;
  /** 收到的 only: 隐藏留言, or 显示留言. */
  onHide?: () => void;
  /** A 隐藏留言 is on its way (this row's or another's): one at a time. */
  busy: boolean;
  /** This row's. */
  hiding: boolean;
  /** Why this row's 隐藏留言 or 显示留言 did not go through (E6). */
  failure: string | null;
}) {
  const navigate = useNavigate();
  const messageId = useId();
  const out = tip.direction === "out";
  const who = tip.counterpart;
  const came = !out && tip.status === "done";
  const { code } = tip.card;
  // 我打赏的 opens the tip's own page: what became of it, and what to do
  // about one not paid. 收到的 has nothing more to see there.
  const going = out
    ? {
        href: `/☕/${code}/🧾/${tip.id}`,
        onGo: () =>
          void navigate({
            to: "/☕/$code/🧾/$tipId",
            params: { code, tipId: tip.id },
          }),
      }
    : {};
  return (
    <MoneyRow
      lead={
        <Avatar
          name={who?.displayName ?? "游"}
          src={who?.avatarUrl ?? null}
          size={36}
        />
      }
      title={
        !who ? (
          "游客"
        ) : out ? (
          who.displayName
        ) : (
          <PersonName
            name={who.displayName}
            username={who.username}
            avatarUrl={who.avatarUrl}
          />
        )
      }
      mark={!who && <StatusChip tone="neutral">没登录</StatusChip>}
      line={[tipMethodName[tip.method], tip.card.name]
        .filter(Boolean)
        .join(" · ")}
      // When it was made: what the list is in order of, and what 今天 and
      // 近 7 天 go by. Its own page has when it was paid as well.
      at={tip.createdAt}
      amount={`${came ? "+" : ""}${tipAmount(tip.amountMinor, tip.method)}`}
      amountTone={
        came
          ? "success"
          : tip.status === "unpaid" || tip.status === "not_sent"
            ? "quiet"
            : "ink"
      }
      status={tip.status === "done" ? null : tipStatus[tip.status]}
      below={
        tip.message && (
          <div className="flex flex-col gap-1 text-sm">
            <div className="flex items-start gap-3">
              <p
                id={messageId}
                className={cn(
                  "min-w-0 flex-1 transition-colors [overflow-wrap:anywhere]",
                  tip.messageHidden ? "text-ink-3" : "text-ink",
                )}
              >
                “{tip.message}”
              </p>
              {onHide && (
                <Button
                  size="xs"
                  variant="ghost"
                  // Centred on the 留言's first line, its words at the edge.
                  className="-my-1.5 -mr-2.5 shrink-0"
                  aria-disabled={busy || undefined}
                  aria-describedby={messageId}
                  onClick={onHide}
                >
                  {hiding
                    ? tip.messageHidden
                      ? "正在显示…"
                      : "正在隐藏…"
                    : tip.messageHidden
                      ? "显示留言"
                      : "隐藏留言"}
                </Button>
              )}
            </div>
            <Reveal show={tip.messageHidden}>
              <p className="text-xs text-ink-3">{hiddenMessageNote(tip)}</p>
            </Reveal>
            <Reveal show={failure !== null}>
              <p role="alert" className="text-danger">
                {failure}
              </p>
            </Reveal>
          </div>
        )
      }
      {...going}
    />
  );
}
