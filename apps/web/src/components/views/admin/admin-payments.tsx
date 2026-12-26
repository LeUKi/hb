import {
  ADMIN_DIAGNOSTIC_THRESHOLDS,
  ADMIN_STUCK_PAYMENT_MS,
  type AdminPaymentListItem,
  type AdminPaymentType,
  adminDayOf,
  adminDayStart,
  adminPaymentTypeSchema,
  adminThresholdText,
  normalizeActivityUuid,
  PAYMENT_LABELS,
  type PaymentState,
} from "@hb/contracts";
import { useNavigate } from "@tanstack/react-router";
import type { ReactNode } from "react";
import {
  useAdminActivity,
  useAdminPayment,
  useAdminUser,
  useAdminWaiting,
} from "../../../lib/admin";
import {
  useAdminMerchant,
  useAdminPayments,
  useChosenRow,
  useOpenPayment,
  waitLine,
} from "../../../lib/admin-payments";
import { payoutLabel } from "../../../lib/payment-display";
import { clockLabel } from "../../../lib/roster-time";
import { fullAmountText } from "../../../lib/units";
import type { AdminSearch } from "../../../router";
import { useQueryLazyList } from "../../page/lazy-list";
import { EmptyNote } from "../../page/page";
import { PageLoad, resultOf } from "../../page/page-state";
import { Avatar } from "../../ui/avatar";
import { Segmented, TextInput } from "../../ui/field";
import { StatusChip } from "../../ui/status-chip";
import { FilterGroup, type FilterTag, ListFilters } from "./admin-filters";
import {
  AdminFrame,
  ListCount,
  ListDetail,
  listLoad,
  SearchBox,
  ToggleChip,
  useSearchText,
} from "./admin-frame";
import { AdminMerchants } from "./admin-merchants";
import {
  activityName,
  PaymentDetail,
  paysPlatform,
  recipientName,
} from "./admin-payment-detail";

// /admin/payments 付款 (redesign/07 §10). Its address, for the pages that
// link here; anything else in it is left out of the filters:
//   part=merchants         商户: who has payments waiting, and for what
//                          (with it: id= a merchant, filter=all)
//   id=                    a payment's full id: its detail, listed or not
//   q=                     本站业务号, any full id, a Client ID, a whole
//                          username or LINUX DO ID, a 红包 link, 订单号
//   state=                 open (没发完), or pending, sending, reconciling,
//                          waiting, attention, confirmed, failed; `status=`
//                          is read the same
//   anomaly=               waiting (要处理: the tab's number), stuck
//                          (结果不明 over three hours), unknown, overdue
//                          (over an hour, neither 发放异常 nor 结果不明),
//                          undelivered, conversion_refused (7 days);
//                          attention and conversion are the state and the
//                          type
//   type=                  claim, withdrawal, conversion
//   from=, to=             days, 2026-12-01, both included
//   merchant=, activity=, recipient=   full ids (recipient: a 本站 ID)
//   sort=oldest, mode=real|simulation

type StateFilter = "all" | "open" | PaymentState;

// The checks that are not a state of their own, named from the thresholds
// the server filters by.
const anomalies = [
  { key: "unknown", label: "结果不明" },
  {
    key: "stuck",
    label: `结果不明超过${adminThresholdText(ADMIN_STUCK_PAYMENT_MS)}`,
  },
  {
    key: "overdue",
    label: `等了超过${adminThresholdText(ADMIN_DIAGNOSTIC_THRESHOLDS.paymentWaitMs)}`,
  },
  {
    key: "undelivered",
    label: `${adminThresholdText(ADMIN_DIAGNOSTIC_THRESHOLDS.outboxWaitMs)}还没开始处理`,
  },
  // A reward paid into 🐟额 instead (docs/claim-convert-design.md §8.6).
  { key: "conversion_refused", label: "没能转入🐟额" },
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

const typeLabels: Record<"all" | AdminPaymentType, string> = {
  all: "全部",
  claim: "奖励",
  withdrawal: "🐟额转出",
  conversion: "奖励转入🐟额",
};

const modes = { real: "真实", simulation: "模拟" } as const;

/** The address's filters, each a value the server takes. */
function filtersOf(search: AdminSearch) {
  const asked = search.state ?? search.status;
  const state: StateFilter =
    search.anomaly === "attention"
      ? "attention"
      : asked === "open"
        ? "open"
        : (states.find((item) => item === asked) ?? "all");
  const type =
    search.anomaly === "conversion"
      ? ("conversion" as const)
      : adminPaymentTypeSchema.safeParse(search.type).data;
  return {
    state,
    type,
    anomaly:
      search.anomaly === "waiting"
        ? ("waiting" as const)
        : anomalies.find((item) => item.key === search.anomaly)?.key,
    from: adminDayStart(search.from) === null ? undefined : search.from,
    to: adminDayStart(search.to) === null ? undefined : search.to,
    oldest: search.sort === "oldest",
    mode: (["real", "simulation"] as const).find(
      (item) => item === search.mode,
    ),
  };
}

/**
 * Out of the 筛选 dialog: everything it sets, back to the default. The strip
 * over the list (没发完, 要处理) is no part of it and stays.
 */
const defaults: Partial<AdminSearch> = {
  state: undefined,
  status: undefined,
  anomaly: undefined,
  type: undefined,
  from: undefined,
  to: undefined,
  sort: undefined,
  mode: undefined,
};

/** "12月1日", and with its year when it is not this one. */
function dayName(day: string, today: string) {
  if (day === today) return "今天";
  const [year, month, date] = day.split("-").map(Number);
  return `${year === Number(today.slice(0, 4)) ? "" : `${year}年`}${month}月${date}日`;
}

function daysTag(from: string | undefined, to: string | undefined) {
  const today = adminDayOf(Date.now());
  if (from && to)
    return from === to
      ? dayName(from, today)
      : `${dayName(from, today)}到${dayName(to, today)}`;
  if (from) return `${dayName(from, today)}起`;
  return to ? `到${dayName(to, today)}为止` : "";
}

/** What it is for: the 红包, or the other things payments are made for. */
const purpose = (payment: AdminPaymentListItem) =>
  payment.source === "withdrawal" ? "🐟额转出" : activityName(payment);

/** Whom it goes to and how much; for what, and when; and what it waits for. */
function RowBody({ payment }: { payment: AdminPaymentListItem }) {
  const label = payoutLabel(payment);
  const waits = waitLine(payment);
  return (
    <>
      <Avatar
        name={recipientName(payment)}
        src={payment.recipientAvatarUrl}
        size={36}
      />
      <span className="grid min-w-0 flex-1 gap-0.5">
        <span className="flex min-w-0 items-center gap-2">
          <span className="truncate text-base text-ink">
            {recipientName(payment)}
          </span>
          {/* Its state says so too, except once it has failed. */}
          {paysPlatform(payment) && <StatusChip>转入🐟额</StatusChip>}
        </span>
        <span className="truncate text-xs text-ink-3">
          {purpose(payment)} · {clockLabel(payment.createdAt)}
          {payment.mode === "simulation" ? " · 模拟" : ""}
        </span>
        {/* Whole, on a narrow window over two lines: why is what it is for. */}
        {waits && (
          <span className="text-xs text-ink-2 [overflow-wrap:anywhere]">
            {waits}
          </span>
        )}
      </span>
      <span className="grid shrink-0 justify-items-end gap-1 self-start">
        <span className="text-sm font-semibold text-ink tabular-nums">
          {fullAmountText(payment.amount)}
        </span>
        <StatusChip tone={label.tone} dot>
          {label.text}
        </StatusChip>
      </span>
    </>
  );
}

type View = "all" | "open" | "waiting" | "merchants";

/**
 * /admin/payments 付款: every payment on the site, and 商户, who has payments
 * waiting. Nothing here pays, stops or retries: that runs by itself
 * (production keeps recovery grants in a CLI).
 */
export function AdminPayments({ search }: { search: AdminSearch }) {
  const navigate = useNavigate({ from: "/admin/payments" });
  const waiting = useAdminWaiting();
  const merchants = search.part === "merchants";
  const { state, anomaly } = filtersOf(search);
  const view: View = merchants
    ? "merchants"
    : anomaly === "waiting"
      ? "waiting"
      : state === "open"
        ? "open"
        : "all";
  // Each view opens as itself: the last one's state and row stay behind.
  const go = (next: View) =>
    void navigate({
      search: (prev) =>
        next === "merchants"
          ? { part: "merchants" }
          : {
              ...prev,
              part: undefined,
              filter: undefined,
              id: undefined,
              status: undefined,
              state: next === "open" ? "open" : undefined,
              anomaly: next === "waiting" ? "waiting" : undefined,
            },
      replace: true,
    });
  const strip = (
    <Segmented
      size="sm"
      label="看哪些付款"
      value={view}
      onChange={go}
      options={[
        { value: "all", label: "全部" },
        { value: "open", label: "没发完" },
        {
          value: "waiting",
          label: "要处理",
          count: waiting?.payments || undefined,
        },
        { value: "merchants", label: "商户" },
      ]}
    />
  );
  return merchants ? (
    <AdminMerchants search={search} strip={strip} />
  ) : (
    <Payments search={search} strip={strip} />
  );
}

function Payments({
  search,
  strip,
}: {
  search: AdminSearch;
  strip: ReactNode;
}) {
  const navigate = useNavigate({ from: "/admin/payments" });
  const write = (patch: Partial<AdminSearch>) =>
    void navigate({
      search: (prev) => ({ ...prev, ...patch }),
      replace: true,
      // Kept: whether the chosen row was a step (useSearchStep).
      state: true,
    });
  const text = useSearchText(search.q, (q) => write({ q }));
  const filters = filtersOf(search);
  const { state, anomaly, type, from, to, oldest, mode } = filters;
  // The chosen row, in the address: a reload, a link from another page or
  // the way back finds it open, listed here or not.
  const selected = useChosenRow();
  // Filters from another page; one the server would refuse (a cut-off
  // link) is shown as such and not sent.
  const uuidOf = (value: string | undefined) =>
    value ? normalizeActivityUuid(value) : null;
  const activityId = uuidOf(search.activity);
  const merchantId = uuidOf(search.merchant);
  const recipientId =
    search.recipient && search.recipient.length <= 128
      ? search.recipient
      : null;
  const listQuery = useAdminPayments({
    q: text.q || undefined,
    status: state === "all" ? undefined : state,
    anomaly,
    type,
    from,
    to,
    sort: oldest ? "oldest" : undefined,
    mode,
    activityId: activityId ?? undefined,
    merchantId: merchantId ?? undefined,
    recipientUserId: recipientId ?? undefined,
  });
  const detail = useAdminPayment(selected.value);
  const open = useOpenPayment(selected.value, selected.select);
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
  // Counted to two thousand: "2000 笔以上" past it.
  const over = pages[0]?.totalOver;
  const seen = new Set<string>();
  const payments = pages
    .flatMap((page) => page.items)
    .filter((item) => !seen.has(item.id) && Boolean(seen.add(item.id)));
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
  const merchantTitle = payments.find(
    (item) => merchantId && item.merchantId === merchantId,
  )?.merchantLabel;
  const merchant = useAdminMerchant(merchantId, listed && !merchantTitle);
  const nameOf = (
    id: string | null,
    name: string | null | undefined,
    failed: boolean,
  ) => (id === null ? "编号无效" : (name ?? (failed ? id : "…")));
  const tag = (
    key: string,
    label: string | undefined | false,
    clear: Partial<AdminSearch>,
  ): FilterTag => ({
    key,
    label: label || "",
    onClear: () => write(clear),
  });
  const noState = { state: undefined, status: undefined };
  // 没发完 and 要处理 are lit in the strip above, not tagged here.
  const stateTag = state !== "all" && state !== "open" && PAYMENT_LABELS[state];
  const anomalyTag = anomalies.find((item) => item.key === anomaly)?.label;
  const dated = daysTag(from, to);
  const tags = [
    tag("state", stateTag, {
      ...noState,
      ...(search.anomaly === "attention" ? { anomaly: undefined } : {}),
    }),
    tag("anomaly", anomalyTag, { anomaly: undefined }),
    tag("type", type && typeLabels[type], {
      type: undefined,
      ...(search.anomaly === "conversion" ? { anomaly: undefined } : {}),
    }),
    tag("days", dated, { from: undefined, to: undefined }),
    tag("sort", oldest && "最早的在前", { sort: undefined }),
    tag("mode", mode && `${modes[mode]}付款`, { mode: undefined }),
    tag(
      "activity",
      search.activity &&
        `红包：${nameOf(activityId, activityTitle ?? activity.data?.activity.title, activity.isError)}`,
      { activity: undefined },
    ),
    tag(
      "recipient",
      search.recipient &&
        `收款人：${nameOf(recipientId, recipientTitle ?? recipient.data?.user.displayName, recipient.isError)}`,
      { recipient: undefined },
    ),
    tag(
      "merchant",
      search.merchant &&
        `商户：${nameOf(merchantId, merchantTitle ?? merchant.data?.merchant.label, merchant.isError)}`,
      { merchant: undefined },
    ),
  ];
  const changed = [stateTag, anomalyTag, type, dated, oldest, mode].filter(
    Boolean,
  ).length;
  const today = adminDayOf(Date.now());

  return (
    // The search and filters stay once shown; the list loads in place.
    <PageLoad
      load={listLoad(listQuery, selected.value ? detail : null)}
      area
      frame
    >
      <AdminFrame>
        <div className="grid gap-3">
          {strip}
          <div className="flex flex-wrap items-center gap-2">
            <SearchBox
              label="搜索付款"
              value={text.value}
              onChange={text.onChange}
              maxLength={2048}
              placeholder="用户名、本站业务号、Client ID 或红包链接"
            />
            <ListFilters
              title="筛选付款"
              changed={changed}
              onClear={() =>
                write({
                  ...defaults,
                  ...(state === "open" ? { state } : {}),
                  ...(anomaly === "waiting" ? { anomaly } : {}),
                })
              }
              total={over ?? total}
              unit="笔"
              over={over !== undefined}
              busy={busy}
              tags={tags}
              width="34rem"
            >
              <FilterGroup title="状态">
                <div className="flex flex-wrap gap-2">
                  {states.map((value) => (
                    <ToggleChip
                      key={value}
                      pressed={state === value}
                      onChange={(pressed) =>
                        write({
                          status: undefined,
                          state: pressed ? value : undefined,
                          anomaly: undefined,
                        })
                      }
                    >
                      {PAYMENT_LABELS[value]}
                    </ToggleChip>
                  ))}
                </div>
              </FilterGroup>
              <FilterGroup title="要留意的">
                <div className="flex flex-wrap gap-2">
                  {anomalies.map((item) => (
                    <ToggleChip
                      key={item.key}
                      pressed={anomaly === item.key}
                      onChange={(pressed) =>
                        write({
                          ...noState,
                          anomaly: pressed ? item.key : undefined,
                        })
                      }
                    >
                      {item.label}
                    </ToggleChip>
                  ))}
                </div>
              </FilterGroup>
              <FilterGroup title="类型">
                <Segmented
                  size="sm"
                  label="付款类型"
                  value={type ?? "all"}
                  onChange={(value) =>
                    write({
                      type: value === "all" ? undefined : value,
                      ...(search.anomaly === "conversion"
                        ? { anomaly: undefined }
                        : {}),
                    })
                  }
                  options={(
                    Object.keys(typeLabels) as (keyof typeof typeLabels)[]
                  ).map((value) => ({ value, label: typeLabels[value] }))}
                />
              </FilterGroup>
              <FilterGroup title="日期">
                <div className="flex flex-wrap items-center gap-2">
                  <TextInput
                    type="date"
                    aria-label="开始日期"
                    className="w-fit"
                    max={to ?? today}
                    value={from ?? ""}
                    onChange={(event) =>
                      write({ from: event.target.value || undefined })
                    }
                  />
                  <span className="text-sm text-ink-3">到</span>
                  <TextInput
                    type="date"
                    aria-label="结束日期"
                    className="w-fit"
                    min={from}
                    max={today}
                    value={to ?? ""}
                    onChange={(event) =>
                      write({ to: event.target.value || undefined })
                    }
                  />
                </div>
              </FilterGroup>
              <FilterGroup title="排序" inline>
                <Segmented
                  size="sm"
                  label="排序"
                  value={oldest ? "oldest" : "newest"}
                  onChange={(value) =>
                    write({ sort: value === "oldest" ? value : undefined })
                  }
                  options={[
                    { value: "newest", label: "最新的在前" },
                    { value: "oldest", label: "最早的在前" },
                  ]}
                />
              </FilterGroup>
              {/* Only where payments may be simulated: never in production. */}
              {pages[0]?.simulates && (
                <FilterGroup title="付款模式" inline>
                  <Segmented
                    size="sm"
                    label="付款模式"
                    value={mode ?? "all"}
                    onChange={(value) =>
                      write({ mode: value === "all" ? undefined : value })
                    }
                    options={[
                      { value: "all", label: "全部" },
                      { value: "real", label: "真实" },
                      { value: "simulation", label: "模拟" },
                    ]}
                  />
                </FilterGroup>
              )}
            </ListFilters>
            <ListCount
              total={over ?? total}
              unit="笔"
              over={over !== undefined}
              busy={busy}
            />
          </div>
        </div>
        <ListDetail
          items={payments}
          list={list}
          listKey={JSON.stringify([
            text.q,
            filters,
            activityId,
            merchantId,
            recipientId,
          ])}
          total={total}
          load={resultOf(listQuery)}
          selectedId={selected.value}
          onSelect={selected.select}
          chosen={detail.data?.payment}
          chosenRead={detail}
          placeholder="点一笔付款看详情。"
          unit="笔"
          noun="付款"
          empty={
            text.q ? (
              <EmptyNote title="没有找到付款" text="用户名和编号要写完整。" />
            ) : anomaly === "waiting" ? (
              <EmptyNote
                title="没有要处理的付款"
                text="没发完的由系统接着发。"
              />
            ) : (
              <EmptyNote title="没有符合条件的付款" text="换个筛选看看。" />
            )
          }
          row={(payment) => <RowBody payment={payment} />}
          detail={(payment) => <PaymentDetail item={payment} onOpen={open} />}
        />
      </AdminFrame>
    </PageLoad>
  );
}
