import {
  ADMIN_DIAGNOSTIC_THRESHOLDS,
  type AdminPaymentDetailResponse,
  type AdminPaymentListItem,
  adminThresholdText,
  normalizeActivityUuid,
  PAYMENT_LABELS,
  type PaymentConversion,
  type PaymentState,
} from "@hb/contracts";
import { useNavigate } from "@tanstack/react-router";
import { AlertTriangle } from "lucide-react";
import { useState } from "react";
import {
  useAdminActivity,
  useAdminList,
  useAdminPayment,
  useAdminUser,
} from "../../../lib/admin";
import { cn } from "../../../lib/cn";
import {
  paymentNextAction,
  paymentOrderEvidence,
  payoutLabel,
} from "../../../lib/payment-display";
import { paymentSteps } from "../../../lib/payments";
import { clockLabel, clockSeconds } from "../../../lib/roster-time";
import type { AdminSearch } from "../../../router";
import { useQueryLazyList } from "../../page/lazy-list";
import { Callout, EmptyNote } from "../../page/page";
import { PageLoad, resultOf } from "../../page/page-state";
import { useSearchStep } from "../../shell/use-search-choice";
import { Avatar } from "../../ui/avatar";
import { Button } from "../../ui/button";
import { MoreLink } from "../../ui/button-link";
import { CopyButton } from "../../ui/copy-button";
import { Segmented } from "../../ui/field";
import { StatusChip } from "../../ui/status-chip";
import { Attempts, StateNote, Timeline } from "../payment-view";
import { WithdrawalButton } from "./admin-balance";
import {
  AdminFrame,
  countLine,
  DetailPart,
  DetailRows,
  FilterChip,
  ListDetail,
  listLoad,
  SearchBox,
  ToggleChip,
  useOpenSearched,
  useSettled,
} from "./admin-frame";

type StateFilter = "all" | PaymentState;
type ModeFilter = "all" | "real" | "simulation";

// The overview's checks that are not a state of their own (异常待处理 is:
// the state filter above them), named from the thresholds the server
// filters by.
const anomalies = [
  { key: "unknown", label: "结果未知" },
  {
    key: "overdue",
    label: `等待超过${adminThresholdText(ADMIN_DIAGNOSTIC_THRESHOLDS.paymentWaitMs)}`,
  },
  {
    key: "undelivered",
    label: `未投递超过${adminThresholdText(ADMIN_DIAGNOSTIC_THRESHOLDS.outboxWaitMs)}`,
  },
  // A reward paid into 🐟额 instead (docs/claim-convert-design.md §8.6).
  { key: "conversion", label: "转入🐟额" },
  { key: "conversion_refused", label: "转入🐟额被拒" },
] as const;

const states = [
  "pending",
  "sending",
  "reconciling",
  "waiting",
  "attention",
  "confirmed",
  "failed",
] as const satisfies readonly PaymentState[];

const stateOf = (value: string | undefined): StateFilter =>
  states.find((state) => state === value) ?? "all";
const modeOf = (value: string | undefined): ModeFilter =>
  value === "real" || value === "simulation" ? value : "all";
const anomalyOf = (value: string | undefined) =>
  anomalies.find((item) => item.key === value)?.key;

/** What became of a send, in 上次发送. */
const sendOutcome: Record<string, string> = {
  succeeded: "成功",
  rejected: "被拒绝",
  unknown: "结果未知",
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
const paysPlatform = (payment: AdminPaymentListItem) =>
  payment.conversion?.role === "payment";

function recipientName(payment: AdminPaymentListItem) {
  return (
    payment.recipientDisplayName ??
    payment.currentRecipientUsername ??
    payment.recipientUsername ??
    `LINUX DO ID ${linuxDoId(payment.recipientId)}`
  );
}

function RowBody({ payment }: { payment: AdminPaymentListItem }) {
  const label = payoutLabel(payment);
  return (
    <>
      <Avatar
        name={recipientName(payment)}
        src={payment.recipientAvatarUrl}
        size={36}
      />
      <span className="grid min-w-0 flex-1 gap-0.5">
        <span className="flex min-w-0 items-baseline gap-2">
          <span className="truncate text-base text-ink">
            {recipientName(payment)}
          </span>
          {/* Its state says so too, except once it has failed. */}
          {paysPlatform(payment) && (
            <StatusChip className="self-center">转入🐟额</StatusChip>
          )}
          <span className="truncate text-xs text-ink-3">
            {payment.source === "withdrawal"
              ? "🐟额转出"
              : (payment.activityTitle ?? "恢复付款")}
          </span>
        </span>
        <span className="truncate font-mono text-xs text-ink-3">
          {payment.businessNo.slice(0, 15)}… ·{" "}
          <span className="font-sans">
            {clockLabel(payment.createdAt)}
            {payment.mode === "simulation" ? " · 模拟" : ""}
          </span>
        </span>
      </span>
      <span className="grid shrink-0 justify-items-end gap-1">
        <span className="text-sm font-semibold text-ink tabular-nums">
          {payment.amount} LDC
        </span>
        <StatusChip tone={label.tone} dot>
          {label.text}
        </StatusChip>
      </span>
    </>
  );
}

/**
 * 转入记录: the 🐟 a refused reward became, beside either of the claim's two
 * payments, and the way to the other one, opened over the list's filters.
 */
function Conversion({
  amount,
  conversion,
  onOther,
}: {
  amount: string;
  conversion: PaymentConversion;
  onOther: (id: string) => void;
}) {
  const other = conversion.otherId;
  return (
    <div className="grid gap-2">
      <h3 className="text-sm font-medium text-ink">转入记录</h3>
      <DetailRows
        rows={[
          { label: "面额", value: `${amount} LDC` },
          { label: "费率", value: `${conversion.feePercent}%` },
          { label: "记入的🐟", value: `${conversion.credit} 🐟` },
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
          href={`/admin/payments?q=${other}`}
          onGo={() => onOther(other)}
        >
          {conversion.role === "payment" ? "原来的付款" : "转入的付款"}
        </MoreLink>
      )}
    </div>
  );
}

/** The fields only an admin needs, and the sender's own 付款详情 under them. */
function DetailBody({
  item,
  detail,
  onOther,
}: {
  item: AdminPaymentListItem;
  detail: AdminPaymentDetailResponse;
  onOther: (id: string) => void;
}) {
  const navigate = useNavigate({ from: "/admin/payments" });
  const { payment, view, draw } = detail;
  // The order's Client ID, and whether the merchant has changed it since.
  const orderClientId =
    view?.config?.effectiveClientId ?? view?.config?.originalClientId ?? null;
  const previousApp =
    orderClientId !== null &&
    payment.merchantClientId !== null &&
    orderClientId !== payment.merchantClientId;
  const current = payment.currentRecipientUsername;
  const conversion = payment.conversion;
  const toPlatform = paysPlatform(payment);
  return (
    <>
      {payment.source === "withdrawal" ? (
        <Callout title="🐟额转出">
          <span className="flex flex-wrap items-center gap-x-3 gap-y-1">
            <span>
              平台应用把🐟额转回这个人自己的 Credit
              账户。发放中、已发放或转出失败，以🐟额里的这笔转出为准。
            </span>
            {/* That 转出 itself, over this detail; the list only when the
                payment does not name it (sweep 2026-11-21 ADM-6). */}
            {payment.withdrawalId ? (
              <WithdrawalButton
                id={payment.withdrawalId}
                fromPayment
                className="-my-1"
              />
            ) : (
              <MoreLink
                className="-my-1"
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
      ) : !view ? (
        <Callout
          tone="warning"
          icon={AlertTriangle}
          title="红包作者视角读不出来"
        >
          这笔付款的记录对不上（日志里有原因），下面只列本站记下的字段。
        </Callout>
      ) : (
        (payment.status !== "confirmed" || conversion) && (
          <StateNote payment={view} admin />
        )
      )}
      {conversion && (
        <Conversion
          amount={payment.amount}
          conversion={conversion}
          onOther={onOther}
        />
      )}
      <DetailRows
        rows={[
          ...(toPlatform
            ? [
                {
                  label: "领取者",
                  value: `${recipientName(item)}${current ? ` @${current}` : ""}`,
                },
                {
                  label: "收款人",
                  value: `站长的 Credit 账户 · LINUX DO ID ${linuxDoId(payment.recipientId)}`,
                },
              ]
            : [
                {
                  label: "收款人",
                  value: `${recipientName(item)}${current ? ` @${current}` : ""} · LINUX DO ID ${linuxDoId(payment.recipientId)}`,
                },
              ]),
          {
            label: "订单用户名",
            value: payment.recipientUsername
              ? `@${payment.recipientUsername}${!toPlatform && current && current !== payment.recipientUsername ? `（现在是 @${current}）` : ""}`
              : "—",
          },
          {
            label: "红包",
            value:
              payment.source === "withdrawal"
                ? "—（🐟额转出）"
                : (payment.activityTitle ?? "—（恢复付款）"),
          },
          {
            label: "付款商户",
            value: `${payment.merchantLabel ?? "商户"} · ${orderClientId ?? payment.merchantId}${previousApp ? "（更换前的应用）" : ""}`,
          },
          {
            label: "付款模式",
            value: payment.mode === "real" ? "真实" : "模拟",
          },
          {
            label: "本站业务号",
            value: (
              <span className="flex items-center gap-1">
                <span className="min-w-0 font-mono text-xs">
                  {payment.businessNo}
                </span>
                <CopyButton value={payment.businessNo} label="本站业务号" />
              </span>
            ),
          },
          {
            label: "任务 ID",
            value: <span className="font-mono text-xs">{payment.id}</span>,
          },
          {
            label: "Credit 订单号",
            value: payment.externalOrderId ? (
              <span className="font-mono text-xs">
                {payment.externalOrderId}
              </span>
            ) : (
              "尚未收到"
            ),
          },
          {
            label: "订单证据",
            value: paymentOrderEvidence(payment.orderEvidence),
          },
          { label: "结果未知", value: payment.unknownOutcome ? "是" : "否" },
          { label: "下一步", value: paymentNextAction(payment.nextAction) },
          {
            label: "下次处理",
            value:
              payment.nextAction === "none"
                ? "—"
                : clockSeconds(
                    payment.nextSendAt ??
                      payment.nextQueryAt ??
                      payment.nextRunAt,
                  ),
          },
          {
            label: "发送 / 查单",
            value: `${payment.attemptCount} 次 / ${payment.reconciliationCount} 次`,
          },
          {
            // However far back: 处理记录 keeps only the latest 20.
            label: "上次发送",
            value: payment.lastSend ? (
              <span className="grid">
                <span>
                  {clockSeconds(payment.lastSend.at)} ·{" "}
                  {sendOutcome[payment.lastSend.outcome] ??
                    payment.lastSend.outcome}
                  {payment.lastSend.httpStatus !== null &&
                    ` · HTTP ${payment.lastSend.httpStatus}`}
                </span>
                {payment.lastSend.message && (
                  <span className="text-ink-2">
                    对方说：{payment.lastSend.message}
                  </span>
                )}
              </span>
            ) : (
              "还没发过"
            ),
          },
          { label: "创建", value: clockSeconds(payment.createdAt) },
          {
            label: "确认发放",
            value: payment.confirmedAt
              ? clockSeconds(payment.confirmedAt)
              : "尚未确认",
          },
        ]}
      />
      {view && (
        <>
          <div className="grid gap-2">
            <h3 className="text-sm font-medium text-ink">经过</h3>
            <Timeline
              steps={paymentSteps(view, {
                draw,
                recipient: recipientName(item),
                admin: true,
              })}
            />
          </div>
          <div className="grid gap-2">
            <h3 className="text-sm font-medium text-ink">
              处理记录
              {view.nextAttemptsCursor && (
                <span className="ml-2 font-normal text-ink-3">最近 20 条</span>
              )}
            </h3>
            <Attempts payment={view} stacked admin />
          </div>
        </>
      )}
      {payment.activityId && (
        <Button
          size="sm"
          variant="quiet"
          className="justify-self-start"
          onClick={() =>
            void navigate({
              to: "/admin/activities",
              search: { q: payment.activityId ?? undefined },
            })
          }
        >
          查看这个红包
        </Button>
      )}
    </>
  );
}

function Detail({
  item,
  onOther,
}: {
  item: AdminPaymentListItem;
  onOther: (id: string) => void;
}) {
  const query = useAdminPayment(item.id);
  const label = payoutLabel(item);
  return (
    <>
      <div className="flex items-center justify-between gap-3">
        <p className="text-xl font-semibold text-ink tabular-nums">
          {item.amount}
          <span className="ml-1 text-sm font-medium text-ink-3">LDC</span>
        </p>
        <StatusChip tone={label.tone} dot>
          {label.text}
        </StatusChip>
      </div>
      <DetailPart query={query} lines={8}>
        {(detail) => (
          <DetailBody item={item} detail={detail} onOther={onOther} />
        )}
      </DetailPart>
    </>
  );
}

/**
 * /admin/payments 付款: every payment on the site. Search by the numbers
 * people quote (本站业务号, 任务 ID, Credit 订单号); narrow by state, by mode or
 * by one of the overview's checks. The detail is the sender's 付款详情 plus
 * the fields only an admin needs. No actions: retries and checks run by
 * themselves (production keeps recovery grants in a CLI).
 */
export function AdminPayments({ search }: { search: AdminSearch }) {
  const navigate = useNavigate({ from: "/admin/payments" });
  const [query, setQuery] = useState(search.q ?? "");
  const q = useSettled(query.trim());
  // In the address, so the overview can link to 异常待处理.
  const state = stateOf(search.state);
  const mode = modeOf(search.mode);
  const anomaly = anomalyOf(search.anomaly);
  // The chosen row, in the address: a reload, or the way back from its
  // pages, finds it open. Without one, the row the address searches for.
  const selected = useSearchStep("id");
  const openAt = selected.value === null ? search.q : undefined;
  const setSearch = (patch: Partial<AdminSearch>) =>
    void navigate({
      search: (prev) => ({ ...prev, ...patch }),
      replace: true,
    });
  // Filters from another page; one the server would refuse (a cut-off
  // link) is shown as such and not sent.
  const activityId = search.activity
    ? normalizeActivityUuid(search.activity)
    : null;
  const recipientId =
    search.recipient && search.recipient.length <= 128
      ? search.recipient
      : null;
  const listQuery = useAdminList("payments", {
    q: q || undefined,
    status: state === "all" ? undefined : state,
    mode: mode === "all" ? undefined : mode,
    anomaly,
    activityId: activityId ?? undefined,
    recipientUserId: recipientId ?? undefined,
  });
  const detail = useAdminPayment(selected.value);
  const busy = listQuery.isPlaceholderData;
  const list = useQueryLazyList({
    hasNextPage: listQuery.hasNextPage && !busy,
    isFetchingNextPage: listQuery.isFetchingNextPage,
    isFetchNextPageError: listQuery.isFetchNextPageError,
    fetchNextPage: listQuery.fetchNextPage,
    pageCount: listQuery.data?.pages.length ?? 0,
  });
  const pages = listQuery.data?.pages ?? [];
  const total = pages[0]?.total;
  const seen = new Set<string>();
  const payments = pages
    .flatMap((page) => page.items)
    .filter((item) => !seen.has(item.id) && Boolean(seen.add(item.id)));
  // A payment named in the address (在付款里看 from a 转出) opens its
  // detail once the list has it, as 红包 and 用户 do (sweep 2026-11-21
  // ADM-6).
  useOpenSearched(
    openAt,
    q,
    listQuery.data && !busy ? payments : undefined,
    selected.choose,
  );
  // The other payment of a 转入🐟额: selected where the list has it, else
  // searched for by its 任务 ID, with no filter left to keep it out.
  const openOther = (id: string) => {
    if (payments.some((item) => item.id === id)) return selected.choose(id);
    setQuery(id);
    setSearch({
      id,
      state: undefined,
      mode: undefined,
      anomaly: undefined,
      activity: undefined,
      recipient: undefined,
    });
  };
  // The filters' names: from the rows when they have them, otherwise read
  // (or cached from the page the filter came from).
  const listed = listQuery.data !== undefined && !busy;
  const activityTitle = payments.find(
    (item) => activityId && item.activityId === activityId,
  )?.activityTitle;
  const activity = useAdminActivity(activityId, listed && !activityTitle);
  const recipientTitle = listed
    ? (payments[0]?.recipientDisplayName ??
      payments[0]?.currentRecipientUsername)
    : undefined;
  const recipient = useAdminUser(recipientId, listed && !recipientTitle);
  const nameOf = (
    id: string | null,
    name: string | null | undefined,
    failed: boolean,
  ) => (id === null ? "编号无效" : (name ?? (failed ? id : "…")));

  return (
    // The search and filters stay once shown; the list loads in place.
    <PageLoad
      load={listLoad(listQuery, selected.value ? detail : null)}
      area
      frame
    >
      <AdminFrame>
        <div className="grid gap-3">
          <div className="flex flex-wrap items-center gap-2">
            <SearchBox
              label="搜索付款"
              value={query}
              onChange={setQuery}
              maxLength={2048}
              placeholder="本站业务号、任务 ID、Credit 订单号、红包或商户 ID"
            />
          </div>
          <Segmented
            size="sm"
            label="付款状态"
            value={state}
            onChange={(value) =>
              setSearch({ state: value === "all" ? undefined : value })
            }
            options={[
              { value: "all", label: "全部" },
              ...states.map((value) => ({
                value,
                label: PAYMENT_LABELS[value],
              })),
            ]}
          />
          <div className="flex flex-wrap items-center gap-2">
            <Segmented
              size="sm"
              label="付款模式"
              value={mode}
              onChange={(value) =>
                setSearch({ mode: value === "all" ? undefined : value })
              }
              options={[
                { value: "all", label: "全部模式" },
                { value: "real", label: "真实" },
                { value: "simulation", label: "模拟" },
              ]}
            />
            {anomalies.map((item) => (
              <ToggleChip
                key={item.key}
                pressed={anomaly === item.key}
                onChange={(pressed) =>
                  setSearch({ anomaly: pressed ? item.key : undefined })
                }
              >
                {item.label}
              </ToggleChip>
            ))}
            {search.activity && (
              <FilterChip
                label={`红包：${nameOf(activityId, activityTitle ?? activity.data?.activity.title, activity.isError)}`}
                onClear={() => setSearch({ activity: undefined })}
              />
            )}
            {search.recipient && (
              <FilterChip
                label={`收款人：${nameOf(recipientId, recipientTitle ?? recipient.data?.user.displayName, recipient.isError)}`}
                onClear={() => setSearch({ recipient: undefined })}
              />
            )}
            <span
              className={cn(
                "ml-auto text-sm text-ink-3 transition-opacity",
                busy && "opacity-60",
              )}
            >
              {countLine(total, "笔")}
            </span>
          </div>
        </div>
        <ListDetail
          items={payments}
          list={list}
          total={total}
          load={resultOf(listQuery)}
          selectedId={selected.value}
          onSelect={selected.choose}
          placeholder="点一笔付款看详情。"
          unit="笔"
          noun="付款"
          empty={<EmptyNote title="没有符合条件的付款" text="换个筛选看看。" />}
          row={(payment) => <RowBody payment={payment} />}
          detail={(payment) => <Detail item={payment} onOther={openOther} />}
        />
      </AdminFrame>
    </PageLoad>
  );
}
