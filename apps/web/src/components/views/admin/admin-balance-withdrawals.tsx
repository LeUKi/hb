import { ADMIN_WITHDRAWAL_SLOW_MS, type WithdrawalWait } from "@hb/contracts";
import { AlertTriangle, ChevronRight, Clock, X } from "lucide-react";
import { type ReactNode, useId, useState } from "react";
import {
  type AdminWithdrawalItem,
  useAdminBalanceList,
  useAdminBalanceRow,
  useAdminWithdrawal,
} from "../../../lib/admin-balance";
import { cn } from "../../../lib/cn";
import { clockLabel, clockSeconds } from "../../../lib/roster-time";
import type { AdminSearch } from "../../../router";
import { Callout, EmptyNote } from "../../page/page";
import { WindowDialog } from "../../shell/window-dialog";
import { Avatar } from "../../ui/avatar";
import { Button } from "../../ui/button";
import { CopyButton } from "../../ui/copy-button";
import { Fish, fishText } from "../../ui/fish";
import { StatusChip } from "../../ui/status-chip";
import {
  withdrawalStatusText,
  withdrawalStatusTone,
} from "../balance-withdrawal-view";
import {
  type BalanceFilter,
  BalanceRows,
  BalanceTools,
  chosenOf,
} from "./admin-balance-list";
import { DetailPart, DetailRows } from "./admin-frame";
import { AdminLink, UserLink } from "./admin-links";

/** A 转出 发放中, by what holds it, and whether it goes on by itself. */
const waitTitle: Record<WithdrawalWait, string> = {
  queued: "在排队",
  quota: "等明天的额度，会自己继续",
  funds: "平台账户的 LDC 不够，要补",
  credentials: "密钥被拒，要换",
  checking: "结果还不清楚，正在查",
  attention: "和 Credit 站对不上，要核对",
};

/** The ones that wait for the 站长, not for time to pass. */
const waitIsYours = (wait: WithdrawalWait) =>
  wait === "funds" || wait === "credentials" || wait === "attention";

/** What happens next, and what the 站长 can do about it. */
function WaitText({
  wait,
  resumeAt,
}: {
  wait: WithdrawalWait;
  resumeAt: number | null;
}): ReactNode {
  switch (wait) {
    case "quota":
      return `平台账户今天能发的额度用完了，${resumeAt ? clockLabel(resumeAt) : "明天 0 点"}以后会接着发，不用处理。`;
    case "funds":
      return "平台账户里能用的 LDC 不够，转入的 LDC 要等 Credit 站结算以后才能用。在 Credit 站补足以后，会自己接着发。";
    case "credentials":
      return (
        <>
          Credit 站不认平台应用的密钥了。
          <AdminLink to="/admin/settings" search={{ part: "app" }}>
            去设置
          </AdminLink>
          重新检查或者换一个密钥，通过以后会自己接着发。
        </>
      );
    case "attention":
      return "Credit 站的回复和这笔转出的数量、应用或者订单号对不上。去 Credit 站后台核对。这期间🐟一直锁着，不会重发。";
    case "checking":
      return "还不知道发成功了没有，会一直查，查清楚以前不会重发，不用处理。";
    default:
      return "一般是前面的付款多，会自己接着发。一直没有动，就去付款里看它卡在哪一步。";
  }
}

const failureText = {
  recipient: "Credit 站里找不到这个账户（没登录过 Credit 站，或者改过用户名）",
  self_payment: "不能分发给平台应用自己的账户",
  configuration: "Credit 站说支付配置不存在",
  validation: "Credit 站没有接受这个数量",
} as const;

const attemptText = {
  operation: { send: "发送", query: "查单" } as Record<string, string>,
  outcome: {
    succeeded: "成功",
    rejected: "被拒",
    unknown: "不明",
    started: "进行中",
  } as Record<string, string>,
  reason: {
    quota: "额度用完",
    funds: "余额不足",
    credentials: "凭证",
    recipient: "收款人不存在",
    self_payment: "不能发给自己",
    configuration: "支付配置",
    validation: "参数被拒",
    checking_not_found: "查不到订单",
    upstream_pending: "未完成",
    network: "网络",
    timeout: "超时",
    http: "HTTP 错误",
    conflict: "对不上",
    throttled: "限流",
    interrupted: "中断",
    unknown: "不明",
  } as Record<string, string>,
};

/** What a 转出 is: one's own, a 转账 to Credit, or a 0.01 that verifies. */
function withdrawalWhat(item: AdminWithdrawalItem) {
  if (item.verified) return `验证 @${item.verified.username} 的 Credit 账户`;
  return item.transferId
    ? `转账给 @${item.withdrawal.recipientUsername}`
    : "转出";
}

export function WithdrawalRowBody({ item }: { item: AdminWithdrawalItem }) {
  const { withdrawal, user } = item;
  const wait = withdrawal.status === "sending" ? withdrawal.wait : null;
  const slow =
    wait === "queued" &&
    Date.now() - withdrawal.createdAt > ADMIN_WITHDRAWAL_SLOW_MS;
  return (
    <>
      <Avatar name={user.displayName} src={user.avatarUrl} size={36} />
      <span className="grid min-w-0 flex-1 gap-0.5">
        <span className="truncate text-base text-ink">{user.displayName}</span>
        <span className="truncate text-xs text-ink-3">
          {withdrawalWhat(item)} · {clockLabel(withdrawal.createdAt)}
        </span>
        {wait && (wait !== "queued" || slow) && (
          <span
            className={cn(
              "truncate text-xs",
              waitIsYours(wait) ? "text-warning" : "text-ink-2",
            )}
          >
            {slow ? "排队超过半小时了" : waitTitle[wait]}
          </span>
        )}
      </span>
      <span className="grid shrink-0 justify-items-end gap-1">
        <Fish
          minor={-withdrawal.debitMinor}
          signed
          className="text-sm font-semibold"
        />
        <StatusChip tone={withdrawalStatusTone[withdrawal.status]} dot>
          {withdrawalStatusText[withdrawal.status]}
        </StatusChip>
      </span>
    </>
  );
}

/**
 * One 转出: only to read; the payment queue does the rest. `paymentLink`:
 * the way to its payment, left out where that payment is already open.
 */
export function WithdrawalDetail({
  id,
  paymentLink = true,
}: {
  id: string;
  paymentLink?: boolean;
}) {
  const detail = useAdminWithdrawal(id);
  return (
    <DetailPart query={detail} lines={6}>
      {(data) => {
        const { withdrawal } = data;
        const wait = withdrawal.status === "sending" ? withdrawal.wait : null;
        const slow =
          wait === "queued" &&
          Date.now() - withdrawal.createdAt > ADMIN_WITHDRAWAL_SLOW_MS;
        return (
          <div className="grid gap-4">
            {wait && (wait !== "queued" || slow) && (
              <Callout
                tone={waitIsYours(wait) ? "warning" : "neutral"}
                icon={waitIsYours(wait) ? AlertTriangle : Clock}
                title={slow ? "排队超过半小时了" : waitTitle[wait]}
              >
                <WaitText wait={wait} resumeAt={withdrawal.resumeAt} />
              </Callout>
            )}
            <DetailRows
              rows={[
                {
                  label: "用户",
                  value: (
                    <UserLink
                      id={data.user.id}
                      name={data.user.displayName}
                      username={data.user.username}
                    />
                  ),
                },
                ...(data.verified || data.transferId
                  ? [
                      {
                        label: "为什么转",
                        value: data.verified ? (
                          "验证收款人的 LINUX DO Credit 账户能不能收到"
                        ) : (
                          <AdminLink
                            to="/admin/balance"
                            search={{
                              status: "transfers",
                              id: data.transferId ?? undefined,
                            }}
                          >
                            转账给别人的 Credit 账户
                          </AdminLink>
                        ),
                      },
                    ]
                  : []),
                {
                  label: "收款账户",
                  value: (
                    <>
                      <UserLink
                        id={data.recipientUserId}
                        name={`@${withdrawal.recipientUsername}`}
                      />
                      ，LINUX DO ID {data.recipientId}
                    </>
                  ),
                },
                {
                  label: "扣除",
                  value: <Fish minor={withdrawal.debitMinor} />,
                },
                {
                  label: "分发费",
                  value: `${fishText(withdrawal.feeMinor)} LDC（${withdrawal.feePercent}%）`,
                },
                {
                  label: "预计到账",
                  value: `${fishText(withdrawal.creditMinor)} LDC`,
                },
                {
                  label: "本站业务号",
                  value: (
                    <span className="flex items-center gap-1">
                      <span className="min-w-0 font-mono text-xs">
                        {withdrawal.businessNo}
                      </span>
                      <CopyButton
                        value={withdrawal.businessNo}
                        label="本站业务号"
                      />
                    </span>
                  ),
                },
                {
                  label: "Credit 订单号",
                  value: withdrawal.externalOrderId ?? "尚未收到",
                },
                { label: "平台应用", value: data.clientId },
                {
                  label: "申请时间",
                  value: clockSeconds(withdrawal.createdAt),
                },
                ...(withdrawal.sentAt !== null
                  ? [
                      {
                        label: "发放时间",
                        value: clockSeconds(withdrawal.sentAt),
                      },
                    ]
                  : []),
                ...(withdrawal.failedAt !== null
                  ? [
                      {
                        label: "转出失败",
                        value: `${clockSeconds(withdrawal.failedAt)}，${withdrawal.failure ? failureText[withdrawal.failure] : "Credit 站拒绝了"}；🐟 已退回`,
                      },
                    ]
                  : []),
              ]}
            />
            <section className="grid gap-2">
              <h3 className="text-sm font-medium text-ink">发放记录</h3>
              {data.attempts.length === 0 ? (
                <p className="text-sm text-ink-3">还没发送。</p>
              ) : (
                <ul className="grid gap-1 text-sm">
                  {data.attempts.map((attempt) => (
                    <li
                      key={`${attempt.startedAt}:${attempt.operation}`}
                      className="flex flex-wrap gap-x-2 text-ink-2"
                    >
                      <span className="text-ink-3 tabular-nums">
                        {clockSeconds(attempt.startedAt)}
                      </span>
                      <span>
                        {attemptText.operation[attempt.operation] ??
                          attempt.operation}
                      </span>
                      <span className="text-ink">
                        {attemptText.outcome[attempt.outcome] ??
                          attempt.outcome}
                      </span>
                      {attempt.reason && (
                        <span>
                          {attemptText.reason[attempt.reason] ?? attempt.reason}
                        </span>
                      )}
                      {attempt.httpStatus !== null && (
                        <span className="text-ink-3">
                          HTTP {attempt.httpStatus}
                        </span>
                      )}
                    </li>
                  ))}
                </ul>
              )}
            </section>
            {paymentLink && data.payment && (
              <div>
                <AdminLink
                  to="/admin/payments"
                  search={{ id: data.payment.id }}
                  className="text-sm"
                >
                  在付款里看
                </AdminLink>
              </div>
            )}
          </div>
        );
      }}
    </DetailPart>
  );
}

/**
 * “看这笔转出 ›”: one 转出 in a dialog over where the 站长 is (a payment's
 * detail, a 转账 to Credit), stacked over a detail shown as a dialog, in
 * place of a jump to the 转出 list to look for it there (sweep 2026-11-21
 * ADM-6).
 */
export function WithdrawalButton({
  id,
  fromPayment = false,
  className,
}: {
  id: string;
  /** Opened from its payment: no way back to that payment inside. */
  fromPayment?: boolean;
  className?: string;
}) {
  const [open, setOpen] = useState(false);
  const titleId = useId();
  return (
    <>
      <Button
        variant="ghost"
        size="xs"
        aria-haspopup="dialog"
        className={cn("shrink-0 gap-0.5 pr-1.5", className)}
        onClick={() => setOpen(true)}
      >
        看这笔转出
        <ChevronRight aria-hidden="true" />
      </Button>
      <WindowDialog
        open={open}
        onClose={() => setOpen(false)}
        labelledBy={titleId}
      >
        <div className="grid gap-4 p-5">
          <div className="flex items-center justify-between gap-3">
            <h2 id={titleId} className="text-lg font-semibold text-ink">
              转出详情
            </h2>
            <Button
              variant="ghost"
              size="icon-sm"
              aria-label="关闭"
              className="-mr-2 shrink-0"
              onClick={() => setOpen(false)}
            >
              <X />
            </Button>
          </div>
          <WithdrawalDetail id={id} paymentLink={!fromPayment} />
        </div>
      </WindowDialog>
    </>
  );
}

const filters: BalanceFilter[] = [
  {
    key: "anomaly",
    title: "要处理的",
    options: [
      { value: undefined, label: "全部" },
      { value: "attention", label: "只看要处理的", tag: "要处理的" },
    ],
  },
  {
    key: "state",
    title: "状态",
    options: [
      { value: undefined, label: "全部" },
      ...(["sending", "sent", "failed"] as const).map((value) => ({
        value,
        label: withdrawalStatusText[value],
      })),
    ],
  },
  {
    key: "type",
    title: "用途",
    options: [
      { value: undefined, label: "全部" },
      { value: "own", label: "转给自己" },
      { value: "transfer", label: "转账给别人" },
      { value: "verify", label: "验证账户" },
    ],
  },
];

/** 转出: every one, or those searched and narrowed to. */
export function Withdrawals({ search }: { search: AdminSearch }) {
  const [, byState, byType] = filters as [
    BalanceFilter,
    BalanceFilter,
    BalanceFilter,
  ];
  const state = chosenOf(search, byState);
  const type = chosenOf(search, byType);
  const query = useAdminBalanceList("withdrawals", {
    q: search.q,
    anomaly: search.anomaly === "attention" ? "attention" : undefined,
    state: state as "sending" | "sent" | "failed" | undefined,
    type: type as "own" | "transfer" | "verify" | undefined,
  });
  const items = (query.data?.pages ?? [])
    .flatMap((page) => page.items)
    .map((item) => ({ ...item, id: item.withdrawal.id }));
  const total = query.data?.pages[0]?.total;
  const id = search.id ?? null;
  const chosen = useAdminBalanceRow(
    "withdrawals",
    id,
    query.data !== undefined && !items.some((item) => item.id === id),
  );
  const narrowed = Boolean(search.q || search.anomaly || state || type);
  return (
    <div className="grid gap-3">
      <BalanceTools
        search={search}
        noun="转出"
        placeholder="用户名、收款人、业务号或者 Credit 订单号"
        filters={filters}
        total={total}
        busy={query.isPlaceholderData}
      />
      <BalanceRows
        query={query}
        items={items}
        total={total}
        chosen={
          chosen.data && { ...chosen.data, id: chosen.data.withdrawal.id }
        }
        noun="转出"
        empty={
          narrowed ? (
            <EmptyNote title="没有符合条件的转出" text="换个词或者筛选看看。" />
          ) : (
            <EmptyNote title="还没有转出" />
          )
        }
        row={(item) => <WithdrawalRowBody item={item} />}
        detail={(item) => <WithdrawalDetail id={item.id} />}
      />
    </div>
  );
}
