import { type AmountUnit, PAYMENT_RESEND_MINUTES } from "@hb/contracts";
import { useNavigate } from "@tanstack/react-router";
import { X } from "lucide-react";
import { AnimatePresence } from "motion/react";
import { type ReactNode, useId, useRef, useState } from "react";
import { activityPath } from "../../lib/activity-route";
import { cn } from "../../lib/cn";
import { onLinkClick } from "../../lib/link-click";
import { type PayoutRecord, payoutReasonWords } from "../../lib/points";
import { clockSeconds } from "../../lib/roster-time";
import { amountText, fullAmountText } from "../../lib/units";
import { OwnerLink } from "../help/help-doc";
import { MoneyRow } from "../page/money-row";
import { Callout, InfoList, Panel } from "../page/page";
import { WindowDialog } from "../shell/window-dialog";
import { Button } from "../ui/button";
import { CopyButton } from "../ui/copy-button";
import { PersonName } from "../ui/person";
import { type ChipTone, StatusChip } from "../ui/status-chip";

// 三方积分's payouts as rows (docs/third-party-points-design.md §7): who,
// why it did not go, which 红包 and when, with how much and where it stands
// at the right; pressed, everything about it in a dialog. The same in every
// list of the issuer's 发放记录.

/** As every 奖励 is called (docs/payout-stop-design.md §2). */
const payoutStatus: Record<
  PayoutRecord["status"],
  { text: string; tone: ChipTone }
> = {
  pending: { text: "待发放", tone: "warning" },
  sending: { text: "发放中", tone: "warning" },
  held: { text: "等领取者开户", tone: "warning" },
  unknown: { text: "结果不明", tone: "danger" },
  confirmed: { text: "已发放", tone: "success" },
  failed: { text: "发放失败", tone: "danger" },
};

const reasonOf = ({ status, reason }: PayoutRecord) =>
  status === "failed" || status === "held" || status === "unknown"
    ? (payoutReasonWords[reason ?? ""] ?? reason)
    : null;

/** What happened to it and what comes next; none once it went through. */
function payoutNext(payout: PayoutRecord, paused: boolean) {
  const over = "这笔不会再发。";
  switch (payout.status) {
    case "confirmed":
      return null;
    case "pending":
    case "sending":
      if (paused) return "这种积分暂停了，恢复以后会自动接着处理这一笔。";
      // Its last run only asks: nothing is sent again (points/payments.ts).
      if (payout.reason === "final_query")
        return "还要最后查一次单：查到了就是已发放，没有这一笔就是发放失败，还是没有回复就是结果不明。";
      if (payout.misses > 0)
        return "上一次没有收到你的接口的回复，会自动查单。";
      return payout.status === "pending" ? "还没有发出，会自动发放。" : null;
    case "held":
      return `领取者还没在你的网站开户。${PAYMENT_RESEND_MINUTES} 分钟内开好户，领取者可以重新发送一次；过了时间就不再发。`;
    case "unknown":
      return (
        <>
          {payout.reason === "mismatch"
            ? "你的接口说这一笔成功了，但数量或收款人和发放的对不上。"
            : "还不知道你的网站有没有收到这一笔。"}
          请用下面的本站单号在你的网站查一查，再
          <OwnerLink />。
        </>
      );
  }
  switch (payout.reason) {
    case "no_recipient":
      return `你的网站找不到这个领取者，${over}`;
    case "not_allowed":
      return `你的接口回了 not_allowed，${over}`;
    case "bad_request":
    case "conflict":
      return `你的接口回了 ${payout.reason}，请核对接口。${over}`;
    case "insufficient":
      return `红包作者在你网站的余额不够，红包已经结束，${over}`;
    case "key_invalid":
      return `红包作者在你网站的密钥失效了，红包已经结束，${over}`;
    case "key_removed":
      return `红包作者删掉了密钥，红包已经结束，${over}`;
    case "stopped":
      return "这个红包已经提前结束，没发出去的都不会再发。";
    case "retired":
      return `这种积分已经下架，${over}`;
    case "network":
      return `几次都没有收到你的接口的回复，最后查单时也没有这一笔，${over}`;
    case "admin":
      return `站长核对后标为发放失败，${over}`;
    default:
      return over;
  }
}

/** The number or ID typed to find it, named, so why it is here shows. */
function matchOf(payout: PayoutRecord, q: string) {
  const typed = q.trim().replace(/^@/, "");
  return typed === payout.outTradeNo
    ? `本站单号 ${typed}`
    : typed === payout.tradeNo
      ? `${tradeNoLabel} ${typed}`
      : typed === payout.recipientId
        ? `LINUX DO ID ${typed}`
        : null;
}

const tradeNoLabel = "你网站的单号";

/** Under a list that holds only so many: which ones it has. */
export function ListCap({ children }: { children: ReactNode }) {
  return <p className="px-3 py-3 text-center text-sm text-ink-3">{children}</p>;
}

export function PayoutRows({
  payouts,
  unit,
  paused,
  withHongbao = false,
  q = "",
  end,
  arriving,
}: {
  payouts: PayoutRecord[];
  unit: AmountUnit;
  /** The points are paused: what is not sent yet waits for that. */
  paused: boolean;
  /** In 要留意的 and a search: which 红包, and whose. */
  withHongbao?: boolean;
  /** The search these answer. */
  q?: string;
  /** Under the last row: LazyListEnd, or how many are listed. */
  end?: ReactNode;
  /** While the page first shows (useArrivingRows): they come up in turn. */
  arriving?: string;
}) {
  const [openId, setOpenId] = useState<string | null>(null);
  const open = payouts.find((payout) => payout.id === openId) ?? null;
  return (
    <>
      <Panel className="p-1.5">
        <ul className={cn("flex flex-col gap-0.5", arriving)}>
          <AnimatePresence initial={false}>
            {payouts.map((payout) => {
              // One line each, cut rather than wrapped, so the same thing is
              // at the same place in every row; the dialog has it whole.
              const lines = [
                matchOf(payout, q),
                reasonOf(payout),
                withHongbao &&
                  `${payout.title} · @${payout.authorUsername} 发的`,
              ].filter((text) => typeof text === "string");
              return (
                <MoneyRow
                  key={payout.id}
                  title={`@${payout.recipientUsername}`}
                  line={
                    lines.length > 0
                      ? lines.map((text) => (
                          <span key={text} className="block truncate">
                            {text}
                          </span>
                        ))
                      : undefined
                  }
                  at={payout.updatedAt}
                  amount={amountText(payout.amountMinor, unit)}
                  amountTone={payout.status === "failed" ? "quiet" : "ink"}
                  status={payoutStatus[payout.status]}
                  onOpen={() => setOpenId(payout.id)}
                />
              );
            })}
          </AnimatePresence>
        </ul>
        {end}
      </Panel>
      <PayoutDialog
        payout={open}
        unit={unit}
        paused={paused}
        onClose={() => setOpenId(null)}
      />
    </>
  );
}

function PayoutDialog({
  payout: opened,
  unit,
  paused,
  onClose,
}: {
  payout: PayoutRecord | null;
  unit: AmountUnit;
  /** The points are paused: what is not sent yet waits for that. */
  paused: boolean;
  onClose: () => void;
}) {
  const navigate = useNavigate();
  const titleId = useId();
  // Kept while it closes, and if a read takes the row away meanwhile.
  const kept = useRef<PayoutRecord | null>(null);
  if (opened) kept.current = opened;
  const payout = opened ?? kept.current;
  return (
    <WindowDialog
      open={opened !== null}
      onClose={onClose}
      labelledBy={titleId}
      width="32rem"
    >
      {payout && (
        <div className="grid gap-3 p-5">
          <header className="flex items-center justify-between gap-3">
            <h2 id={titleId} className="text-lg font-semibold text-ink">
              发放详情
            </h2>
            <Button
              variant="ghost"
              size="icon-sm"
              aria-label="关闭"
              className="-mr-2 shrink-0"
              onClick={onClose}
            >
              <X />
            </Button>
          </header>
          <PayoutNote payout={payout} paused={paused} />
          <InfoList
            items={[
              {
                label: "领取者",
                value: (
                  <PersonName
                    name={`@${payout.recipientUsername}`}
                    username={payout.recipientUsername}
                  />
                ),
              },
              {
                label: "LINUX DO ID",
                value: payout.recipientId,
                action: (
                  <CopyButton value={payout.recipientId} label="LINUX DO ID" />
                ),
              },
              {
                label: "数量",
                value: fullAmountText(payout.amountMinor, unit),
              },
              {
                label: "状态",
                value: (
                  <span className="flex flex-wrap items-center gap-x-2 gap-y-1">
                    <StatusChip tone={payoutStatus[payout.status].tone} dot>
                      {payoutStatus[payout.status].text}
                    </StatusChip>
                    {reasonOf(payout)}
                  </span>
                ),
              },
              {
                label: "本站单号",
                value: (
                  <span className="font-mono text-xs">{payout.outTradeNo}</span>
                ),
                action: (
                  <CopyButton value={payout.outTradeNo} label="本站单号" />
                ),
              },
              ...(payout.tradeNo
                ? [
                    {
                      label: tradeNoLabel,
                      value: (
                        <span className="font-mono text-xs">
                          {payout.tradeNo}
                        </span>
                      ),
                      action: (
                        <CopyButton
                          value={payout.tradeNo}
                          label={tradeNoLabel}
                        />
                      ),
                    },
                  ]
                : []),
              { label: "时间", value: clockSeconds(payout.updatedAt) },
              {
                label: "红包",
                value: (
                  <a
                    href={activityPath(payout.activityId)}
                    onClick={(event) =>
                      onLinkClick(
                        event,
                        () =>
                          void navigate({
                            href: activityPath(payout.activityId),
                          }),
                      )
                    }
                    className="underline decoration-line-strong underline-offset-4 hover:decoration-current"
                  >
                    {payout.title}
                  </a>
                ),
                note: `@${payout.authorUsername} 发的`,
              },
              {
                label: "调用次数",
                value: `${payout.attempts} 次`,
                note: payout.resent ? "领取者重新发送过一次。" : undefined,
              },
            ]}
          />
        </div>
      )}
    </WindowDialog>
  );
}

function PayoutNote({
  payout,
  paused,
}: {
  payout: PayoutRecord;
  /** The points are paused: what is not sent yet waits for that. */
  paused: boolean;
}) {
  const next = payoutNext(payout, paused);
  if (!next) return null;
  return (
    <Callout
      tone={
        payout.status === "held" || payout.status === "unknown"
          ? "warning"
          : "neutral"
      }
    >
      {next}
    </Callout>
  );
}
