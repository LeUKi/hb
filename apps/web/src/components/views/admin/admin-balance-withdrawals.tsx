import {
  ADMIN_WITHDRAWAL_SLOW_MS,
  ASIDE_MAX,
  releaseWithdrawalSchema,
  type WithdrawalWait,
} from "@hb/contracts";
import { AlertTriangle, ChevronRight, Clock } from "lucide-react";
import { type ReactNode, useId, useRef, useState } from "react";
import {
  type AdminWithdrawalDetail,
  type AdminWithdrawalItem,
  useAdminBalanceList,
  useAdminBalanceRow,
  useAdminWithdrawal,
  useBalanceAdmin,
} from "../../../lib/admin-balance";
import { writeFailureText } from "../../../lib/balance";
import { cn } from "../../../lib/cn";
import { clockLabel, clockSeconds } from "../../../lib/roster-time";
import { useIdentity } from "../../../lib/session";
import type { AdminSearch } from "../../../router";
import { useNow } from "../../hongbao/clock";
import { Callout, EmptyNote } from "../../page/page";
import { ConfirmDialog } from "../../shell/confirm-dialog";
import { Avatar } from "../../ui/avatar";
import { Button } from "../../ui/button";
import { CopyButton } from "../../ui/copy-button";
import { Field, TextInput } from "../../ui/field";
import { Fish, fishText } from "../../ui/fish";
import { Reveal } from "../../ui/reveal";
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
import { DetailDialog, DetailPart, DetailRows } from "./admin-frame";
import { AdminLink, UserLink } from "./admin-links";

/** A 转出 发放中, by what holds it, and whether it goes on by itself. */
const waitTitle: Record<WithdrawalWait, string> = {
  queued: "在排队",
  paused: "真实付款停着，恢复后会自己继续",
  quota: "等明天的额度，会自己继续",
  funds: "平台应用余额不足，要补",
  credentials: "密钥被拒，要换",
  checking: "结果还不清楚，正在查",
  attention: "和 Credit 站对不上，要核对",
};

/** The ones that wait for the 站长, not for time to pass. */
const waitIsYours = (wait: WithdrawalWait) =>
  wait === "funds" || wait === "credentials" || wait === "attention";

/**
 * What holds one 发放中, in a line; null while it only waits its turn. One
 * the site sends no more by itself (`stuck`) is the 站长's, to end here
 * (`endable`) or to look up at Credit.
 */
function holdOf({ withdrawal, stuck, endable }: AdminWithdrawalItem) {
  if (withdrawal.status !== "sending") return null;
  if (stuck)
    return {
      title: endable ? "发不出去，要你来结束" : "发不出去，要你去查",
      yours: true,
    };
  const { wait } = withdrawal;
  if (wait === "queued")
    return Date.now() - withdrawal.createdAt > ADMIN_WITHDRAWAL_SLOW_MS
      ? { title: "排队超过半小时了", yours: false }
      : null;
  return wait && { title: waitTitle[wait], yours: waitIsYours(wait) };
}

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
      return `平台应用今天能发的额度用完了，${resumeAt ? clockLabel(resumeAt) : "明天 0 点"}以后会接着发，不用处理。`;
    case "funds":
      return "平台应用里能用的 LDC 不够，转入的 LDC 要等 Credit 站结算以后才能用。在 Credit 站补足以后，会自己接着发。";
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
    case "paused":
      return (
        <>
          <AdminLink to="/admin">概览</AdminLink>
          里写着怎么恢复。
        </>
      );
    case "checking":
      return "还不知道发成功了没有，会一直查，查清楚以前不会重发，不用处理。";
    default:
      return "可能是前面的付款多，之后会自己接着发。一直没有动，就去付款里看它卡在哪一步。";
  }
}

const failureText = {
  recipient: "Credit 站里找不到这个账户（没登录过 Credit 站，或者改过用户名）",
  self_payment: "不能发给平台应用自己的账户",
  configuration: "Credit 站说支付设置不存在",
  validation: "Credit 站没有接受这个数量",
} as const;
/** Refused in words this site does not know: no reason is kept. */
const unreadText = "Credit 站拒绝了，但它说的话本站看不懂";

const attemptText = {
  operation: { send: "发送", query: "查单" } as Record<string, string>,
  outcome: {
    succeeded: "成功",
    rejected: "被拒绝",
    unknown: "结果不明",
    started: "进行中",
  } as Record<string, string>,
  reason: {
    quota: "额度用完",
    funds: "余额不足",
    credentials: "密钥没有通过",
    recipient: "找不到收款人的账户",
    self_payment: "收款人就是付款的账号",
    configuration: "支付设置有问题",
    validation: "订单内容没被接受",
    checking_not_found: "查不到订单",
    upstream_pending: "Credit 站还没处理完",
    network: "连不上 Credit 站",
    timeout: "Credit 站没有回应",
    http: "Credit 站出错",
    conflict: "订单内容对不上",
    throttled: "请求太频繁",
    interrupted: "中途断开",
    unknown: "结果不明",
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
  const hold = holdOf(item);
  return (
    <>
      <Avatar name={user.displayName} src={user.avatarUrl} size={36} />
      <span className="grid min-w-0 flex-1 gap-0.5">
        <span className="truncate text-base text-ink">{user.displayName}</span>
        <span className="truncate text-xs text-ink-3">
          {withdrawalWhat(item)} · {clockLabel(withdrawal.createdAt)}
        </span>
        {hold && (
          <span
            className={cn(
              "truncate text-xs",
              hold.yours ? "text-warning" : "text-ink-2",
            )}
          >
            {hold.title}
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

/** Why it does not go out, and the way to end it once that is possible. */
function StuckText({
  release,
  aside,
  asideFull,
  onEnd,
}: Pick<AdminWithdrawalDetail, "release" | "aside" | "asideFull"> & {
  onEnd: () => void;
}) {
  // Told by the clock itself, not by the last tick: anything that draws this
  // again just after `readyAt` stops the ticks before the one that would say so.
  const early = release !== null && Date.now() < release.readyAt;
  useNow(early ? 1000 : null);
  const behind = aside ? "后面的转出不用等它" : "后面的转出也都在等它";
  // Why this one holds up the rest, and others like it do not.
  const full = asideFull
    ? `已经有 ${ASIDE_MAX} 笔结果不明的转出在查，再多一笔就先停下。其中一笔有了结果，或者被你结束了，后面的就会接着发。`
    : "";
  if (!release)
    return `Credit 站的回复本站看不懂，本站不会自己再发，${behind}。${full}去 Credit 站后台查收款人的订单，对照时间和到账数量。`;
  return (
    <>
      <p>
        {release.refusal === "http"
          ? unreadText
          : `第一次发送没有收到结果，后来 Credit 站拒绝了：${failureText[release.refusal]}`}
        。本站一直查不到这笔订单，🐟还锁着，{behind}。{full}
      </p>
      <div className="mt-2.5 flex flex-wrap items-center gap-x-3 gap-y-1.5">
        <Button
          size="sm"
          aria-haspopup="dialog"
          disabled={early}
          onClick={onEnd}
        >
          结束这笔转出
        </Button>
        {early && (
          <p className="text-xs text-pretty">
            离上次发送满一小时才能结束，{clockLabel(release.readyAt)} 以后再来。
          </p>
        )}
      </div>
    </>
  );
}

/**
 * 结束这笔转出: the site looks it up once more and gives the 🐟 back
 * (api: balance/withdrawal-release.ts). What only the 站长 can see is
 * whether Credit's own back office has the order, so the tick is asked for.
 * That one is searched by user, not by 业务号.
 */
function ReleaseDialog({
  item: { withdrawal, user, release },
  open,
  onClose,
  onClosed,
}: {
  item: AdminWithdrawalDetail;
  open: boolean;
  onClose: () => void;
  onClosed: () => void;
}) {
  const { csrfToken } = useIdentity();
  const actions = useBalanceAdmin(csrfToken ?? "");
  const reasonId = useId();
  const [reason, setReason] = useState("");
  const [checked, setChecked] = useState(false);
  const [tried, setTried] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const read = releaseWithdrawalSchema.safeParse({ reason, checked });
  const problemOf = (part: "reason" | "checked") =>
    read.error?.issues.find(({ path }) => path[0] === part)?.message;
  const problem = tried || reason !== "" ? problemOf("reason") : undefined;
  const unchecked = tried ? problemOf("checked") : undefined;
  // Set before the press is drawn: a second click in the same moment would
  // send it twice.
  const sent = useRef(false);
  const end = async () => {
    if (sent.current) return;
    setTried(true);
    if (!read.success) return;
    sent.current = true;
    setBusy(true);
    setError(null);
    try {
      await actions.releaseWithdrawal(withdrawal.id, user.id, read.data);
      onClose();
    } catch (failure) {
      setError(
        writeFailureText(
          failure,
          "结束没有完成：网络或服务出了问题，结果还没确认。可以再试一次。",
        ),
      );
    } finally {
      sent.current = false;
      setBusy(false);
    }
  };
  return (
    <ConfirmDialog
      open={open}
      onClose={onClose}
      onClosed={() => {
        setReason("");
        setChecked(false);
        setTried(false);
        setError(null);
        onClosed();
      }}
      busy={busy}
      title="结束这笔转出？"
      text={`${fishText(withdrawal.debitMinor)} 🐟会退回 @${user.username} 的🐟额，这笔转出不会再发，也不能撤销。`}
      error={error}
      actions={
        <>
          <Button
            aria-disabled={busy || undefined}
            onClick={() => {
              if (!busy) onClose();
            }}
          >
            返回
          </Button>
          <Button
            variant="danger"
            aria-disabled={busy || !read.success || undefined}
            data-disabled={!read.success || undefined}
            onClick={() => void end()}
          >
            {busy ? "正在查单…" : "结束并退回🐟"}
          </Button>
        </>
      }
    >
      <p className="text-sm text-ink">
        先去 Credit
        站后台查收款人的订单，对照时间和到账数量，确认没有这一笔。要是其实已经付了，结束以后就等于付了两次，本站也不会再查它。
      </p>
      <DetailRows
        rows={[
          {
            label: "收款人",
            value: (
              <span className="flex items-center gap-1">
                <span className="min-w-0 [overflow-wrap:anywhere]">
                  {withdrawal.recipientUsername}
                </span>
                <CopyButton
                  value={withdrawal.recipientUsername}
                  label="收款人的用户名"
                />
              </span>
            ),
          },
          ...(release
            ? [
                {
                  label: "第一次发送",
                  value: clockSeconds(release.firstSentAt),
                },
              ]
            : []),
          {
            label: "预计到账",
            value: `${fishText(withdrawal.creditMinor)} LDC`,
          },
        ]}
      />
      <div className="flex flex-col gap-1.5">
        <label className="flex items-center gap-2 text-sm text-ink">
          <input
            type="checkbox"
            checked={checked}
            onChange={(event) => setChecked(event.target.checked)}
          />
          我在 Credit 站查过，没有这笔订单
        </label>
        <Reveal show={Boolean(unchecked)}>
          <p role="alert" className="text-xs text-danger">
            {unchecked}
          </p>
        </Reveal>
      </div>
      <Field label="原因" htmlFor={reasonId} error={problem} live>
        <TextInput
          id={reasonId}
          value={reason}
          invalid={Boolean(problem)}
          autoComplete="off"
          onChange={(event) => setReason(event.target.value)}
        />
      </Field>
    </ConfirmDialog>
  );
}

/**
 * One 转出: the payment queue does the sending, and the one thing to do
 * here is to end one that can never be sent. `paymentLink`: the way to its
 * payment, left out where that payment is already open.
 */
export function WithdrawalDetail({
  id,
  paymentLink = true,
}: {
  id: string;
  paymentLink?: boolean;
}) {
  const detail = useAdminWithdrawal(id);
  const [ending, setEnding] = useState(false);
  const shown = useRef<HTMLDivElement>(null);
  return (
    <DetailPart query={detail} lines={6}>
      {(data) => {
        const { withdrawal } = data;
        const hold = holdOf(data);
        return (
          <div ref={shown} tabIndex={-1} className="grid gap-4 outline-none">
            {hold && (
              <Callout
                tone={hold.yours ? "warning" : "neutral"}
                icon={hold.yours ? AlertTriangle : Clock}
                title={hold.title}
              >
                {data.stuck ? (
                  <StuckText
                    release={data.release}
                    aside={data.aside}
                    asideFull={data.asideFull}
                    onEnd={() => setEnding(true)}
                  />
                ) : (
                  withdrawal.wait && (
                    <WaitText
                      wait={withdrawal.wait}
                      resumeAt={withdrawal.resumeAt}
                    />
                  )
                )}
              </Callout>
            )}
            {/* Beside the note, not in it: the lookup may have found the
                order, and then the note goes while this says so. */}
            <ReleaseDialog
              item={data}
              open={ending}
              onClose={() => setEnding(false)}
              onClosed={() => {
                // The button that opened it is gone with the note.
                if (document.activeElement === document.body)
                  shown.current?.focus({ preventScroll: true });
              }}
            />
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
                  value: withdrawal.externalOrderId ?? "还没收到",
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
                        value: `${clockSeconds(withdrawal.failedAt)}，${withdrawal.failure ? failureText[withdrawal.failure] : unreadText}；🐟 已退回`,
                      },
                    ]
                  : []),
                ...(data.released
                  ? [
                      {
                        label: "结束",
                        value: `${clockSeconds(data.released.at)} 由 @${data.released.username} 结束，原因：${data.released.reason}`,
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
      <DetailDialog open={open} onClose={() => setOpen(false)} title="转出详情">
        <WithdrawalDetail id={id} paymentLink={!fromPayment} />
      </DetailDialog>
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
        status="withdrawals"
        search={search}
        noun="转出"
        placeholder="用户名、收款人、本站业务号或 Credit 订单号"
        filters={filters}
        total={total}
        busy={query.isPlaceholderData}
      />
      <BalanceRows
        query={query}
        items={items}
        total={total}
        listKey={JSON.stringify([search.q, search.anomaly, state, type])}
        chosen={
          chosen.data && { ...chosen.data, id: chosen.data.withdrawal.id }
        }
        chosenRead={chosen}
        noun="转出"
        empty={
          narrowed ? (
            <EmptyNote title="没有符合条件的转出" text="换个词或者筛选看看。" />
          ) : (
            <EmptyNote title="还没有转出" />
          )
        }
        row={(item) => <WithdrawalRowBody item={item} />}
        detail={(item) => <WithdrawalDetail key={item.id} id={item.id} />}
      />
    </div>
  );
}
