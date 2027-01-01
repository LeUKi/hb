import type {
  AdminPaymentDetailResponse,
  AdminPaymentListItem,
  PaymentConversion,
} from "@hb/contracts";
import { formatCount } from "@hb/contracts";
import { useNavigate } from "@tanstack/react-router";
import { AlertTriangle, Clock3 } from "lucide-react";
import type { ReactNode } from "react";
import { useAdminPayment } from "../../../lib/admin";
import { holdNote } from "../../../lib/admin-payments";
import {
  paymentNextAction,
  paymentOrderEvidence,
  payoutLabel,
  refusedUnread,
} from "../../../lib/payment-display";
import { lineWords } from "../../../lib/payment-line";
import { paymentSteps } from "../../../lib/payments";
import { clockSeconds } from "../../../lib/roster-time";
import { fullAmount, fullAmountText } from "../../../lib/units";
import { Callout } from "../../page/page";
import { MoreLink } from "../../ui/button-link";
import { CopyButton } from "../../ui/copy-button";
import { StatusChip } from "../../ui/status-chip";
import { Attempts, StateNote, Timeline } from "../payment-view";
import { WithdrawalButton } from "./admin-balance";
import { DetailPart, DetailRows } from "./admin-frame";
import { ActivityLink, AdminLink, UserLink } from "./admin-links";

// 付款's detail (redesign/07 §10), beside the list or over it.

/** What became of a send, in 上次发送. */
const sendOutcome: Record<string, string> = {
  succeeded: "成功",
  rejected: "被拒绝",
  unknown: "结果不明",
};

/** The LINUX DO ID a payment goes to (a simulated one carries a prefix). */
const linuxDoId = (recipientId: string) =>
  recipientId.replace(/^simulation:/, "");

/** How a 转入🐟额 began, and where it stands, in 转入记录. */
const conversionStarts: Record<PaymentConversion["triggeredBy"], string> = {
  claimant: "领取者选择",
  lapse: "到期自动",
  refused: "重新发送后仍未找到账户",
};
const conversionStates: Record<PaymentConversion["status"], string> = {
  sending: "正在转入",
  done: "已转入",
  failed: "转入失败",
};

/**
 * The payment to the 站长's Credit account: its name and face are the
 * claimant's, its LINUX DO ID and order name the 站长's.
 */
export const paysPlatform = (payment: AdminPaymentListItem) =>
  payment.conversion?.role === "payment";

export function recipientName(payment: AdminPaymentListItem) {
  return (
    payment.recipientDisplayName ??
    payment.currentRecipientUsername ??
    payment.recipientUsername ??
    `LINUX DO ID ${linuxDoId(payment.recipientId)}`
  );
}

/**
 * The name of the 红包 a payment is for. The payments of the launch's own
 * acceptance test (source "acceptance") were for none.
 */
export const activityName = (payment: AdminPaymentListItem) =>
  payment.activityTitle ??
  (payment.source === "acceptance" ? "上线验收时发的" : "没有标题的红包");

/**
 * 转入记录: the 🐟 a refused reward became, beside either of the claim's two
 * payments, and the way to the other one, opened over the list's filters.
 */
function Conversion({
  amount,
  conversion,
  onOpen,
}: {
  amount: string;
  conversion: PaymentConversion;
  onOpen: (id: string) => void;
}) {
  const other = conversion.otherId;
  return (
    <div className="grid gap-2">
      <h3 className="text-sm font-medium text-ink">转入记录</h3>
      <DetailRows
        rows={[
          { label: "面额", value: fullAmountText(amount) },
          { label: "费率", value: `${conversion.feePercent}%` },
          { label: "记入的🐟", value: `${fullAmount(conversion.credit)} 🐟` },
          {
            label: "怎么开始的",
            value: conversionStarts[conversion.triggeredBy],
          },
          { label: "状态", value: conversionStates[conversion.status] },
        ]}
      />
      {other && (
        <MoreLink
          className="-ml-2 justify-self-start"
          href={`/admin/payments?id=${other}`}
          onGo={() => onOpen(other)}
        >
          {conversion.role === "payment" ? "原来的付款" : "转入的付款"}
        </MoreLink>
      )}
    </div>
  );
}

/** A payment kept back by another, or by its merchant: why, until when. */
function HeldNote({
  payment,
  onOpen,
}: {
  payment: AdminPaymentDetailResponse["payment"];
  onOpen: (id: string) => void;
}) {
  const { hold } = payment;
  if (!hold) return null;
  const { title, text } = holdNote(
    hold,
    payment.source,
    payment.status === "reconciling",
  );
  const place = lineWords(payment.ahead ?? 0, false);
  const front = hold.paymentId;
  return (
    <Callout
      tone={hold.by === "line" ? "neutral" : "warning"}
      icon={Clock3}
      title={title}
    >
      <span className="grid justify-items-start gap-1">
        <span>
          {text}
          {place && `${place.text}。`}
        </span>
        {front && (
          <MoreLink
            className="-mb-1 -ml-2"
            href={`/admin/payments?id=${front}`}
            onGo={() => onOpen(front)}
          >
            最前面那笔
          </MoreLink>
        )}
      </span>
    </Callout>
  );
}

function Part({ title, children }: { title: ReactNode; children: ReactNode }) {
  return (
    <div className="grid gap-2">
      <h3 className="text-sm font-medium text-ink">{title}</h3>
      {children}
    </div>
  );
}

/**
 * 下一步: what the sender does with it next (payments/recovery.ts
 * operationForTask), and when. One never sent has nothing to look up,
 * whatever its row starts out with; a time gone by, while it waits its turn,
 * is not said.
 */
function nextStep(payment: AdminPaymentDetailResponse["payment"]) {
  const { nextAction } = payment;
  const first =
    nextAction !== "none" &&
    payment.attemptCount === 0 &&
    !payment.unknownOutcome &&
    payment.orderEvidence === null;
  const action = first ? "send" : nextAction;
  const at = first
    ? payment.nextRunAt
    : ((action === "send" ? payment.nextSendAt : payment.nextQueryAt) ??
      payment.nextRunAt);
  const words = paymentNextAction(action);
  return action === "none" || at <= Date.now()
    ? words
    : `${words}，${clockSeconds(at)}`;
}

const numeric = (value: string) => (
  <span className="font-mono text-xs">{value}</span>
);

/**
 * In the order it is read for: what it waits for, whose and for what, what
 * happened to it, and last the numbers people quote.
 */
function DetailBody({
  detail,
  onOpen,
}: {
  detail: AdminPaymentDetailResponse;
  onOpen: (id: string) => void;
}) {
  const navigate = useNavigate({ from: "/admin/payments" });
  const { payment, view, draw } = detail;
  // The order's Client ID, and whether the merchant has changed it since.
  const orderClientId =
    view?.config?.effectiveClientId ??
    view?.config?.originalClientId ??
    payment.merchantClientId;
  const previousApp =
    orderClientId !== null &&
    payment.merchantClientId !== null &&
    orderClientId !== payment.merchantClientId;
  const current = payment.currentRecipientUsername;
  const ordered = payment.recipientUsername;
  const conversion = payment.conversion;
  const toPlatform = paysPlatform(payment);
  const over = payment.status === "confirmed" || payment.status === "failed";
  // Held by its own unknown result: the sender's note says it better.
  const heldByOther =
    payment.hold && !(payment.hold.by === "unknown" && !payment.hold.paymentId);
  const person = (
    <UserLink
      id={payment.recipientUserId}
      name={recipientName(payment)}
      username={current}
    />
  );
  const last = payment.lastSend;
  return (
    <>
      {heldByOther ? (
        <HeldNote payment={payment} onOpen={onOpen} />
      ) : (
        view &&
        (payment.status !== "confirmed" || conversion) && (
          <StateNote payment={view} admin />
        )
      )}
      {payment.source === "withdrawal" ? (
        <Callout title="🐟额转出">
          <span className="grid justify-items-start gap-1">
            <span>转回这个人自己的 Credit 账户，结果以这笔转出为准。</span>
            {/* That 转出 itself, over this detail; the list only when the
                payment does not name it (sweep 2026-11-21 ADM-6). */}
            {payment.withdrawalId ? (
              <WithdrawalButton
                id={payment.withdrawalId}
                fromPayment
                className="-mb-1 -ml-2"
              />
            ) : (
              <MoreLink
                className="-mb-1 -ml-2"
                href="/admin/balance?status=withdrawals"
                onGo={() =>
                  void navigate({
                    to: "/admin/balance",
                    search: { status: "withdrawals" },
                  })
                }
              >
                在🐟额里看
              </MoreLink>
            )}
          </span>
        </Callout>
      ) : (
        !view && (
          <Callout
            tone="warning"
            icon={AlertTriangle}
            title="读不出这笔付款的经过"
          >
            它的记录对不上，日志里有原因。下面只列本站记下的内容。
          </Callout>
        )
      )}
      {conversion && (
        <Conversion
          amount={payment.amount}
          conversion={conversion}
          onOpen={onOpen}
        />
      )}
      <DetailRows
        rows={[
          ...(toPlatform
            ? [
                { label: "领取者", value: person },
                { label: "收款人", value: "站长的 Credit 账户" },
              ]
            : [{ label: "收款人", value: person }]),
          ...(payment.source === "withdrawal"
            ? []
            : [
                {
                  label: payment.source === "acceptance" ? "用途" : "红包",
                  value: (
                    <ActivityLink
                      id={payment.activityId}
                      title={activityName(payment)}
                    />
                  ),
                },
                ...(payment.author
                  ? [
                      {
                        label: "红包作者",
                        value: (
                          <UserLink
                            id={payment.author.id}
                            name={payment.author.displayName}
                            username={payment.author.username}
                          />
                        ),
                      },
                    ]
                  : []),
              ]),
          {
            label: "商户",
            value: (
              <AdminLink
                to="/admin/payments"
                search={{ part: "merchants", id: payment.merchantId }}
              >
                {payment.merchantLabel ?? "没有名称的商户"}
              </AdminLink>
            ),
          },
          ...(payment.mode === "simulation"
            ? [{ label: "付款模式", value: "模拟，没有真的付款" }]
            : []),
        ]}
      />
      {view && (
        <Part title="经过">
          <Timeline
            steps={paymentSteps(view, {
              draw,
              recipient: recipientName(payment),
              admin: true,
            })}
          />
        </Part>
      )}
      <Part
        title={
          <>
            处理记录
            {view?.nextAttemptsCursor && (
              <span className="ml-2 font-normal text-ink-3">最近 20 条</span>
            )}
          </>
        }
      >
        <DetailRows
          rows={[
            ...(over
              ? []
              : [
                  {
                    label: "下一步",
                    value: nextStep(payment),
                  },
                ]),
            {
              label: "发送和查单",
              value: `发送 ${formatCount(payment.attemptCount)} 次，查单 ${formatCount(payment.reconciliationCount)} 次`,
            },
            {
              // However far back: the records under it are only the latest 20.
              label: "上次发送",
              value: last ? (
                <span className="grid">
                  <span>
                    {clockSeconds(last.at)} ·{" "}
                    {refusedUnread({ operation: "send", ...last })
                      ? sendOutcome.rejected
                      : (sendOutcome[last.outcome] ?? last.outcome)}
                    {last.httpStatus !== null && ` · HTTP ${last.httpStatus}`}
                  </span>
                  {last.message && (
                    <span className="text-ink-2">
                      Credit 站说：{last.message}
                    </span>
                  )}
                </span>
              ) : (
                "还没发过"
              ),
            },
          ]}
        />
        {view && <Attempts payment={view} stacked admin />}
      </Part>
      <Part title="编号">
        <DetailRows
          rows={[
            {
              label: "本站业务号",
              value: (
                <span className="flex items-center gap-1">
                  <span className="min-w-0">{numeric(payment.businessNo)}</span>
                  <CopyButton value={payment.businessNo} label="本站业务号" />
                </span>
              ),
            },
            {
              label: "付款编号",
              value: (
                <span className="flex items-center gap-1">
                  <span className="min-w-0">{numeric(payment.id)}</span>
                  <CopyButton value={payment.id} label="付款编号" />
                </span>
              ),
            },
            {
              label: "Credit 订单号",
              value: payment.externalOrderId
                ? numeric(payment.externalOrderId)
                : "还没收到",
            },
            {
              label: "订单",
              value: paymentOrderEvidence(payment.orderEvidence),
            },
            {
              label: "Client ID",
              value: orderClientId ? (
                <>
                  {numeric(orderClientId)}
                  {previousApp && "（更换前的应用）"}
                </>
              ) : (
                "没有记录"
              ),
            },
            { label: "LINUX DO ID", value: linuxDoId(payment.recipientId) },
            // Only where the order's name is not the one shown above.
            ...(ordered && (toPlatform || ordered !== current)
              ? [
                  {
                    label: "订单用户名",
                    value: `@${ordered}${!toPlatform && current ? `（现在是 @${current}）` : ""}`,
                  },
                ]
              : []),
          ]}
        />
      </Part>
    </>
  );
}

export function PaymentDetail({
  item,
  onOpen,
}: {
  item: AdminPaymentListItem;
  onOpen: (id: string) => void;
}) {
  const query = useAdminPayment(item.id);
  // The newer of the two reads: a detail opened again reads on its own.
  const payment = query.data?.payment ?? item;
  const label = payoutLabel(payment);
  return (
    <>
      <div className="flex items-center justify-between gap-3">
        <p className="text-xl font-semibold text-ink tabular-nums">
          {fullAmount(payment.amount)}
          <span className="ml-1 text-sm font-medium text-ink-3">LDC</span>
        </p>
        <StatusChip tone={label.tone} dot>
          {label.text}
        </StatusChip>
      </div>
      <DetailPart query={query} lines={8}>
        {(detail) => <DetailBody detail={detail} onOpen={onOpen} />}
      </DetailPart>
    </>
  );
}
