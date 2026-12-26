// 三方积分's 发放记录 (docs/third-party-points-design.md §7), the same page
// for the 站长 (/admin/points/:id/records) and the issuer (/points/:id/
// records), laid out as the site's other lists (redesign 07 §1): the sums
// on top, a search that runs once typing pauses, then 要处理的 (没到账的 to
// the issuer) / 按红包 / 红包作者 / 调用记录. The tab is in the address
// (?tab=), and so are why a payout stopped (?why=) and a 红包 opened from
// 按红包 (?hongbao=, a step of its own: Back returns to the list), with its
// state filter (?filter=). Lists load 20 at a time as their end comes near.
// Only the 站长 may settle a payout with no known result.
import type { AmountUnit } from "@hb/contracts";
import { useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { ChevronLeft, ChevronRight } from "lucide-react";
import { Children, type ReactNode, useRef, useState } from "react";
import { ActivityRequestError } from "../../lib/activities";
import { activityPath } from "../../lib/activity-route";
import { cn } from "../../lib/cn";
import { onLinkClick } from "../../lib/link-click";
import { scrollBehavior } from "../../lib/motion";
import {
  type CallRecord,
  type HongbaoRecord,
  type PayoutCause,
  type PayoutFilter,
  payoutCauseOf,
  pointsKeys,
  RECORDS_MAX,
  type RecordsScope,
  useAdminPointsDetail,
  useCallRecords,
  useHongbaoPayouts,
  useHongbaoRecords,
  useOwnPoints,
  useRecordsOverview,
  useSearchPayouts,
  useSenderRecords,
} from "../../lib/points";
import { clockLabel } from "../../lib/roster-time";
import { useSessionUser } from "../../lib/session";
import { amountText } from "../../lib/units";
import {
  type LazyList,
  LazyListEnd,
  useQueryLazyList,
} from "../page/lazy-list";
import { EmptyNote, Page, PageHeader, Panel } from "../page/page";
import {
  Bone,
  ListSkeleton,
  type Loadable,
  PageLoad,
  ResultLoad,
  readFailed,
  resultOf,
} from "../page/page-state";
import { ListCap, PayoutRows, type PayoutSide } from "../points/payout-rows";
import { OwnTrend, PayoutTotalsPanel } from "../points/payout-totals";
import { useSearchChoice, useSearchStep } from "../shell/use-search-choice";
import { Button } from "../ui/button";
import { PersonName } from "../ui/person";
import { PointsCapsule } from "../ui/points-mark";
import { Swap } from "../ui/reveal";
import { Segmented } from "../ui/segmented";
import { radius, Squircle } from "../ui/squircle";
import { StatusChip } from "../ui/status-chip";
import { SearchBox, useSettled } from "./admin/admin-frame";
import { MessageView } from "./message-view";

const callKinds: Record<CallRecord["kind"], string> = {
  balance: "查余额",
  transfer: "发放",
  query: "查单",
};

const callResults: Record<string, string> = {
  ok: "成功",
  insufficient: "余额不够",
  no_recipient: "找不到收款人",
  not_allowed: "不允许",
  key_invalid: "密钥无效",
  bad_request: "参数不对",
  conflict: "单号冲突",
  not_found: "没有这一笔",
  "missed:timeout": "10 秒没回复",
  "missed:network": "连不上",
  "missed:redirect": "回了跳转（不跟）",
  "missed:too_large": "回复超过 64 KB",
  "missed:invalid": "回复看不懂",
};

type Tab = "attention" | "hongbao" | "senders" | "calls";
type Why = PayoutCause | "all";
type Props = {
  scope: RecordsScope;
  systemId: string;
  unit: AmountUnit;
  side: PayoutSide;
};

/** The page: the system read for its name and unit, then the records. */
export function PointsRecordsView({
  scope,
  id,
}: {
  scope: RecordsScope;
  id: string;
}) {
  const user = useSessionUser();
  const queryClient = useQueryClient();
  const own = useOwnPoints(scope === "own" ? (user?.id ?? "") : "", id);
  const admin = useAdminPointsDetail(scope === "admin" ? id : "");
  const query = scope === "admin" ? admin : own;
  const system = query.data?.system;
  const overview = useRecordsOverview(scope, system?.id ?? "");
  if (query.error instanceof ActivityRequestError && query.error.status === 404)
    return (
      <MessageView
        title="没有找到这种积分"
        text={
          scope === "admin"
            ? "地址不对，或者它已经不在了。"
            : "地址不对，或者它不是你添加的。"
        }
      />
    );
  // 刷新 reads the system again, and the records shown (not the 走势, which
  // is read once as the page opens, unless that failed).
  const load: Loadable = {
    hasData: query.data !== undefined,
    isError:
      readFailed(query) || (overview.data !== undefined && overview.isError),
    isFetching: query.isFetching || overview.isFetching,
    refetch: async () => {
      const shown = {
        queryKey: pointsKeys.records(scope, id),
        type: "active",
      } as const;
      const [read] = await Promise.all([
        query.refetch(),
        queryClient.refetchQueries(shown),
        queryClient.refetchQueries({
          queryKey: pointsKeys.trend(user?.id ?? "", id),
          type: "active",
          predicate: (trend) => trend.state.status === "error",
        }),
      ]);
      return (
        !read.isError &&
        queryClient
          .getQueryCache()
          .findAll(shown)
          .every((records) => records.state.status !== "error")
      );
    },
  };
  return (
    <PageLoad load={load}>
      {system && (
        <Page>
          <PageHeader
            refreshable
            back={
              scope === "admin"
                ? {
                    label: "三方积分",
                    href: `/admin/points?id=${encodeURIComponent(id)}`,
                  }
                : { label: "三方积分", href: "/points" }
            }
            title={
              <span className="inline-flex flex-wrap items-center gap-2">
                <PointsCapsule name={system.name} />
                发放记录
              </span>
            }
            description={
              scope === "admin"
                ? system.issuerName
                : "红包站每一次给领取者发你的积分、每一次调用你的接口，都在这里。"
            }
          />
          <Records
            scope={scope}
            systemId={system.id}
            unit={{ unit: system.unit, step: system.step }}
            side={{
              scope,
              host: system.host,
              paused: system.status === "paused",
            }}
            overview={overview}
            trend={
              scope === "own" && user ? (
                <OwnTrend userId={user.id} systemId={system.id} />
              ) : undefined
            }
          />
        </Page>
      )}
    </PageLoad>
  );
}

function Records({
  overview,
  trend,
  ...props
}: Props & {
  overview: ReturnType<typeof useRecordsOverview>;
  trend?: ReactNode;
}) {
  const [tab, setTab] = useSearchChoice<Tab>("tab", "attention", [
    "attention",
    "hongbao",
    "senders",
    "calls",
  ]);
  const [why, setWhy] = useSearchChoice<Why>("why", "all", [
    "all",
    ...causes.map((cause) => cause.value),
  ]);
  const [typed, setTyped] = useState("");
  const q = useSettled(typed.trim());
  const lists = useRef<HTMLDivElement>(null);
  return (
    <div className="flex flex-col gap-4">
      <PayoutTotalsPanel
        overview={overview}
        unit={props.unit}
        listShown={!q && tab === "attention"}
        onFailed={() => {
          setTyped("");
          setWhy("all");
          setTab("attention");
          // Under the sums and the 走势: on a phone it is out of sight.
          lists.current?.scrollIntoView({ behavior: scrollBehavior() });
          lists.current?.focus({ preventScroll: true });
        }}
        trend={trend}
      />
      <div ref={lists} tabIndex={-1} className="flex scroll-mt-4 outline-none">
        <SearchBox
          label="找一笔发放"
          value={typed}
          onChange={setTyped}
          maxLength={128}
          placeholder="找一笔：用户名、LINUX DO ID 或单号"
        />
      </div>
      <Swap id={q ? "search" : "tabs"}>
        {q ? (
          <SearchResults {...props} q={q} />
        ) : (
          <div className="flex flex-col gap-3">
            <Segmented
              label="看哪一部分"
              value={tab}
              onChange={setTab}
              options={[
                {
                  value: "attention",
                  // The issuer can only look: most of these have ended.
                  label: props.scope === "own" ? "没到账的" : "要处理的",
                  count: overview.data?.attention.length,
                },
                { value: "hongbao", label: "按红包" },
                { value: "senders", label: "红包作者" },
                { value: "calls", label: "调用记录" },
              ]}
            />
            <Swap id={tab}>
              {tab === "attention" ? (
                <Attention
                  {...props}
                  overview={overview}
                  why={why}
                  onWhy={setWhy}
                />
              ) : tab === "hongbao" ? (
                <ByHongbao {...props} />
              ) : tab === "senders" ? (
                <Senders {...props} />
              ) : (
                <Calls scope={props.scope} systemId={props.systemId} />
              )}
            </Swap>
          </div>
        )}
      </Swap>
    </div>
  );
}

/** Rows in a panel, and the end of a list that loads as it is scrolled. */
function RowsPanel({
  children,
  list,
  done,
  end,
}: {
  children: ReactNode;
  list?: LazyList;
  done?: string;
  /** For one that is read at once. */
  end?: ReactNode;
}) {
  return (
    <Panel className="grid px-1.5 py-1.5">
      <ul className="grid">{children}</ul>
      {list && <LazyListEnd list={list} done={done ?? "已全部加载"} />}
      {end}
    </Panel>
  );
}

const bars = <ListSkeleton rows={3} />;

function SearchResults({
  scope,
  systemId,
  unit,
  side,
  q,
}: Props & { q: string }) {
  const query = useSearchPayouts(scope, systemId, q);
  const items = query.data?.items ?? [];
  return (
    <ResultLoad id={q} load={resultOf(query)} skeleton={bars}>
      {items.length === 0 ? (
        <EmptyNote
          title="没找到"
          text="用户名、ID 和单号都要写全；用户名按现在的写，改名前的找不到。"
        />
      ) : (
        <PayoutRows
          payouts={items}
          unit={unit}
          side={side}
          withHongbao
          q={q}
          end={
            items.length >= RECORDS_MAX.search && (
              <ListCap>只列最近 {RECORDS_MAX.search} 笔</ListCap>
            )
          }
        />
      )}
    </ResultLoad>
  );
}

const causes: { value: PayoutCause; label: string }[] = [
  { value: "no_recipient", label: "找不到收款人" },
  { value: "not_allowed", label: "不允许" },
  { value: "issuer", label: "接口出错" },
  { value: "other", label: "其他" },
];

/** 要处理的, by why each stopped: of the rows at hand, no read of its own. */
function Attention({
  scope,
  unit,
  side,
  overview,
  why,
  onWhy,
}: Props & {
  overview: ReturnType<typeof useRecordsOverview>;
  why: Why;
  onWhy: (why: Why) => void;
}) {
  const items = overview.data?.attention ?? [];
  const of = (cause: PayoutCause) =>
    items.filter((payout) => payoutCauseOf(payout) === cause);
  const shown = why === "all" ? items : of(why);
  return (
    <ResultLoad
      id="attention"
      load={resultOf(overview)}
      skeleton={bars}
      className="flex flex-col gap-3 @wide/window:gap-3"
    >
      {items.length === 0 ? (
        <EmptyNote
          title={scope === "own" ? "没有需要留意的发放" : "没有要处理的发放"}
          text="结果不明的、等待领取者开户的、近 7 天发放失败的会列在这里。"
        />
      ) : (
        <>
          <Segmented
            label="按原因看"
            size="sm"
            value={why}
            onChange={onWhy}
            options={[
              { value: "all", label: "全部", count: items.length },
              ...causes.map((cause) => ({
                ...cause,
                count: of(cause.value).length,
              })),
            ]}
          />
          <Swap id={why}>
            {shown.length === 0 ? (
              <EmptyNote title="没有符合条件的发放" text="换个筛选看看。" />
            ) : (
              <PayoutRows
                payouts={shown}
                unit={unit}
                side={side}
                withHongbao
                end={
                  items.length >= RECORDS_MAX.attention && (
                    <ListCap>
                      {why === "all"
                        ? `只列最近 ${RECORDS_MAX.attention} 笔`
                        : `从最近 ${RECORDS_MAX.attention} 笔里筛选`}
                    </ListCap>
                  )
                }
              />
            )}
          </Swap>
        </>
      )}
    </ResultLoad>
  );
}

/** 按红包: the list, or the 红包 opened from it (a step in the address). */
function ByHongbao(props: Props) {
  const step = useSearchStep("hongbao");
  return (
    <Swap id={step.value ?? "list"}>
      {step.value ? (
        <HongbaoPayouts {...props} hongbaoId={step.value} onBack={step.close} />
      ) : (
        <HongbaoList {...props} onOpen={step.open} />
      )}
    </Swap>
  );
}

function HongbaoList({
  scope,
  systemId,
  unit,
  onOpen,
}: Props & { onOpen: (id: string) => void }) {
  const query = useHongbaoRecords(scope, systemId);
  const list = useQueryLazyList({
    hasNextPage: query.hasNextPage,
    isFetchingNextPage: query.isFetchingNextPage,
    isFetchNextPageError: query.isFetchNextPageError,
    fetchNextPage: query.fetchNextPage,
    pageCount: query.data?.pages.length ?? 0,
  });
  const items = (query.data?.pages ?? []).flatMap((page) => page.items);
  return (
    <ResultLoad id="hongbao" load={resultOf(query)} skeleton={bars}>
      {items.length === 0 ? (
        <EmptyNote
          title="还没有用它发的红包"
          text="有人用这种积分开放红包以后，会按开放时间列在这里。"
        />
      ) : (
        <RowsPanel list={list} done={`共 ${items.length} 个`}>
          {items.map((hongbao) => (
            <li key={hongbao.id}>
              <Squircle radius={radius.row}>
                <button
                  type="button"
                  onClick={() => onOpen(hongbao.id)}
                  className="flex w-full items-center gap-3 p-3 text-left text-sm transition-colors hover:bg-fill-2"
                >
                  <HongbaoSummary hongbao={hongbao} unit={unit} />
                  <ChevronRight
                    className="size-5 shrink-0 text-ink-3"
                    aria-hidden="true"
                  />
                </button>
              </Squircle>
            </li>
          ))}
        </RowsPanel>
      )}
    </ResultLoad>
  );
}

/**
 * 红包作者 (§17 第二批): who sends 红包 with it, the most in the last 7
 * days first — their 红包, what went out, and whether their key works now.
 */
function Senders({ scope, systemId, unit }: Props) {
  const query = useSenderRecords(scope, systemId);
  const items = query.data?.items ?? [];
  return (
    <ResultLoad id="senders" load={resultOf(query)} skeleton={bars}>
      {items.length === 0 ? (
        <EmptyNote
          title="还没有人用它发红包"
          text="有人用这种积分开放红包以后，会按近 7 天发出的数量列在这里。"
        />
      ) : (
        <RowsPanel
          end={
            items.length >= RECORDS_MAX.senders && (
              <ListCap>只列近 7 天发得最多的 {RECORDS_MAX.senders} 人</ListCap>
            )
          }
        >
          {items.map((sender) => (
            <li
              key={sender.username}
              className="grid gap-0.5 border-line border-b px-3 py-2.5 text-sm last:border-b-0"
            >
              <span className="flex min-w-0 flex-wrap items-center gap-2">
                <PersonName
                  name={`@${sender.username}`}
                  username={sender.username}
                  className="font-medium text-ink"
                />
                {sender.key === "invalid" ? (
                  <StatusChip tone="danger">密钥失效</StatusChip>
                ) : sender.key === "none" ? (
                  <StatusChip tone="neutral">没有密钥</StatusChip>
                ) : null}
              </span>
              <Parts className="text-ink-3">
                {`${sender.hongbao} 个红包${sender.open > 0 ? `（${sender.open} 个进行中）` : ""}`}
                {`最近一次 ${clockLabel(sender.lastOpenedAt)} 开放`}
              </Parts>
              <Parts className="text-ink-2">
                {`近 7 天发出 ${amountText(sender.weekAmountMinor, unit)}`}
                {`一共 ${amountText(sender.all.amountMinor, unit)}（${sender.all.count} 笔）`}
              </Parts>
            </li>
          ))}
        </RowsPanel>
      )}
    </ResultLoad>
  );
}

/**
 * Facts on a line, each kept whole where it wraps. Each has its · before
 * it, and the first of a line has its own out of sight.
 */
function Parts({
  children,
  className,
}: {
  children: ReactNode;
  className: string;
}) {
  return (
    <span className={cn("overflow-x-clip", className)}>
      <span className="-ml-3 flex flex-wrap">
        {Children.map(
          children,
          (part) =>
            part && (
              <span className="max-w-full pl-3 before:-ml-3 before:inline-block before:w-3 before:text-center before:content-['·']">
                {part}
              </span>
            ),
        )}
      </span>
    </span>
  );
}

function HongbaoState({ hongbao }: { hongbao: HongbaoRecord }) {
  return hongbao.deleted ? (
    <StatusChip tone="neutral">已删除</StatusChip>
  ) : hongbao.endedAt ? (
    <StatusChip tone="neutral">已结束</StatusChip>
  ) : (
    <StatusChip tone="success">进行中</StatusChip>
  );
}

function HongbaoSummary({
  hongbao,
  unit,
  title,
}: {
  hongbao: HongbaoRecord;
  unit: AmountUnit;
  /** The title as a link (the opened 红包's header), else plain. */
  title?: ReactNode;
}) {
  return (
    <span className="grid min-w-0 flex-1 gap-0.5">
      <span className="flex min-w-0 items-center gap-2">
        {title ?? (
          <b className="truncate font-medium text-ink">{hongbao.title}</b>
        )}
        <HongbaoState hongbao={hongbao} />
      </span>
      <Parts className="text-ink-3">
        {`@${hongbao.authorUsername} 发的`}
        {`${clockLabel(hongbao.openedAt)} 开放`}
        {`领了 ${hongbao.claimedCount} 份`}
      </Parts>
      <Parts className="text-ink-2">
        {`已发放 ${hongbao.confirmed.count} 笔，共 ${amountText(hongbao.confirmed.amountMinor, unit)}`}
        {hongbao.waiting.count > 0 && `处理中 ${hongbao.waiting.count} 笔`}
        {hongbao.failed.count > 0 && (
          <span className="text-danger">
            发放失败 {hongbao.failed.count} 笔
          </span>
        )}
      </Parts>
    </span>
  );
}

/** One 红包's payouts, by state, 20 at a time. */
function HongbaoPayouts({
  scope,
  systemId,
  unit,
  side,
  hongbaoId,
  onBack,
}: Props & { hongbaoId: string; onBack: () => void }) {
  const navigate = useNavigate();
  const [filter, setFilter] = useSearchChoice<PayoutFilter>("filter", "all", [
    "all",
    "confirmed",
    "waiting",
    "failed",
  ]);
  const query = useHongbaoPayouts(scope, systemId, hongbaoId, filter);
  const list = useQueryLazyList({
    hasNextPage: query.hasNextPage,
    isFetchingNextPage: query.isFetchingNextPage,
    isFetchNextPageError: query.isFetchNextPageError,
    fetchNextPage: query.fetchNextPage,
    pageCount: query.data?.pages.length ?? 0,
    isPlaceholderData: query.isPlaceholderData,
  });
  const pages = query.data?.pages ?? [];
  const hongbao = pages[0]?.hongbao ?? null;
  const items = pages.flatMap((page) => page.items);
  const href = activityPath(hongbaoId);
  return (
    <div className="flex flex-col gap-3">
      <div>
        <Button variant="quiet" size="sm" className="gap-1" onClick={onBack}>
          <ChevronLeft aria-hidden="true" />
          所有红包
        </Button>
      </div>
      {hongbao ? (
        <Panel className="flex p-4 text-sm">
          <HongbaoSummary
            hongbao={hongbao}
            unit={unit}
            title={
              <a
                href={href}
                onClick={(event) =>
                  onLinkClick(event, () => void navigate({ href }))
                }
                className="truncate text-base font-semibold text-ink underline-offset-2 hover:underline"
              >
                {hongbao.title}
              </a>
            }
          />
        </Panel>
      ) : (
        <Panel className="grid gap-2.5 p-4" aria-hidden="true">
          <Bone className="h-4 w-1/2" />
          <Bone className="h-3.5 w-2/3" />
        </Panel>
      )}
      <Segmented
        label="按状态看"
        size="sm"
        value={filter}
        onChange={setFilter}
        options={[
          { value: "all", label: "全部" },
          { value: "confirmed", label: "已发放" },
          { value: "waiting", label: "处理中" },
          { value: "failed", label: "发放失败" },
        ]}
      />
      <ResultLoad id={filter} load={resultOf(query)} skeleton={bars}>
        {items.length === 0 ? (
          <EmptyNote
            title={filter === "all" ? "还没有发放" : "没有符合条件的发放"}
            text={
              filter === "all"
                ? "有人领取这个红包以后，会列在这里。"
                : "换个筛选看看。"
            }
          />
        ) : (
          <PayoutRows
            payouts={items}
            unit={unit}
            side={side}
            end={<LazyListEnd list={list} done={`共 ${items.length} 笔`} />}
          />
        )}
      </ResultLoad>
    </div>
  );
}

function Calls({ scope, systemId }: { scope: RecordsScope; systemId: string }) {
  const [which, setWhich] = useSearchChoice<"problems" | "all">(
    "calls",
    "problems",
    ["problems", "all"],
  );
  const query = useCallRecords(scope, systemId, which === "problems");
  const list = useQueryLazyList({
    hasNextPage: query.hasNextPage,
    isFetchingNextPage: query.isFetchingNextPage,
    isFetchNextPageError: query.isFetchNextPageError,
    fetchNextPage: query.fetchNextPage,
    pageCount: query.data?.pages.length ?? 0,
    isPlaceholderData: query.isPlaceholderData,
  });
  const items = (query.data?.pages ?? []).flatMap((page) => page.items);
  return (
    <div className="flex flex-col gap-3">
      <Segmented
        label="看哪些调用"
        size="sm"
        value={which}
        onChange={setWhich}
        options={[
          { value: "problems", label: "只看出错的" },
          { value: "all", label: "全部" },
        ]}
      />
      <ResultLoad id={which} load={resultOf(query)} skeleton={bars}>
        {items.length === 0 ? (
          <EmptyNote
            title={
              which === "problems" ? "近 7 天的调用都成功了" : "还没有调用过"
            }
          />
        ) : (
          <RowsPanel list={list} done={`共 ${items.length} 次`}>
            {items.map((call) => (
              <li
                key={call.id}
                className="flex flex-wrap items-center gap-x-2 gap-y-0.5 border-line border-b px-3 py-2.5 text-sm last:border-b-0"
              >
                <span className="text-ink">
                  {callKinds[call.kind] ?? call.kind}
                </span>
                <StatusChip
                  tone={
                    call.result === "ok"
                      ? "success"
                      : call.result.startsWith("missed:")
                        ? "danger"
                        : "warning"
                  }
                >
                  {callResults[call.result] ?? call.result}
                </StatusChip>
                {/* On a phone a line of its own: the time stays at the end
                    of the first in every row. */}
                <span className="order-1 w-full text-ink-2 @wide/window:order-none @wide/window:w-auto">
                  {call.httpStatus ? `HTTP ${call.httpStatus} · ` : ""}
                  {call.ms} ms
                </span>
                <span className="ml-auto text-xs text-ink-3 tabular-nums">
                  {clockLabel(call.at)}
                </span>
                {call.outTradeNo && (
                  <span className="order-1 w-full font-mono text-xs break-all text-ink-3">
                    本站单号 {call.outTradeNo}
                  </span>
                )}
              </li>
            ))}
          </RowsPanel>
        )}
      </ResultLoad>
    </div>
  );
}
