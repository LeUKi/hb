// 三方积分's 发放记录 (docs/third-party-points-design.md §7), the same page
// for the 站长 (/admin/points/:id/records) and the issuer (/points/:id/
// records), laid out as the site's other lists (redesign 07 §1): the sums
// on top, a search that runs once typing pauses, then the lists. All of its
// place is in the address (usePlace): the list (?tab=), a 红包 opened from
// 按红包 (?hongbao=, a step of its own: Back returns to the list), a list's
// filter (?filter=) and the search (?q=). Lists load 20 at a time as their
// end comes near.
//
// The 站长's differs: 要处理的 has only the payouts with no known result,
// which nobody else can settle (as the tab's number counts them), the rest
// that did not go are in 近 7 天没发出, and the names go to 网站管理's own
// pages of the person or 红包.
import type { AmountUnit } from "@hb/contracts";
import { useNavigate, useRouter, useRouterState } from "@tanstack/react-router";
import { ChevronLeft, ChevronRight } from "lucide-react";
import {
  createContext,
  type ReactNode,
  useContext,
  useRef,
  useState,
} from "react";
import { ActivityRequestError, failureText } from "../../lib/activities";
import { activityPath } from "../../lib/activity-route";
import {
  type SettledPayout,
  useOnePress,
  useReloadRecords,
  useSettledPayouts,
  useUnsentPayouts,
  withSettled,
} from "../../lib/admin-points";
import { cn } from "../../lib/cn";
import {
  type CallRecord,
  type HongbaoRecord,
  type PayoutFilter,
  type PayoutRecord,
  type PayoutTotals,
  payoutReasonWords,
  type RecordsScope,
  useAdminPointsActions,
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
  queryLoad,
  ResultError,
} from "../page/page-state";
import { ConfirmDialog } from "../shell/confirm-dialog";
import { Button } from "../ui/button";
import { MorphLabel } from "../ui/morph-label";
import { PersonName } from "../ui/person";
import { PointsCapsule } from "../ui/points-mark";
import { Reveal, Swap } from "../ui/reveal";
import { Segmented } from "../ui/segmented";
import { radius, Squircle } from "../ui/squircle";
import { StatusChip } from "../ui/status-chip";
import { SearchBox, useSearchText } from "./admin/admin-frame";
import { AdminLink } from "./admin/admin-links";
import { MessageView } from "./message-view";

const payoutStatus: Record<
  PayoutRecord["status"],
  { text: string; tone: "success" | "warning" | "danger" | "neutral" }
> = {
  pending: { text: "等待发放", tone: "neutral" },
  sending: { text: "发放中", tone: "neutral" },
  held: { text: "等领取者开户", tone: "warning" },
  unknown: { text: "结果不明", tone: "danger" },
  confirmed: { text: "已到账", tone: "success" },
  failed: { text: "发放失败", tone: "danger" },
};

const callKinds: Record<CallRecord["kind"], string> = {
  balance: "查余额",
  transfer: "发放",
  query: "查单",
};

const callResults: Record<string, string> = {
  ok: "成功",
  insufficient: "余额不够",
  no_recipient: "找不到收款人",
  not_allowed: "对方不让发",
  key_invalid: "密钥无效",
  bad_request: "参数不对",
  conflict: "单号冲突",
  not_found: "没有这一笔",
  "missed:timeout": "10 秒没回复",
  "missed:network": "连不上",
  "missed:redirect": "接口跳转到了别的地址",
  "missed:too_large": "回复超过 64 KB",
  "missed:invalid": "回复的格式不对",
};

type Tab = "attention" | "unsent" | "hongbao" | "senders" | "calls";
type Props = { scope: RecordsScope; systemId: string; unit: AmountUnit };

type Place = {
  tab: Tab;
  /** The 红包 opened from 按红包. */
  hongbao: string | null;
  /** The shown list's own filter (each list says which it knows). */
  filter: string | null;
  q: string;
};

/**
 * Where one is in 发放记录, read live from the address, so a link to this
 * page, Back and Forward all move it. A page being left keeps the place it
 * had: the address is already the next page's while this one fades out.
 */
function usePlace(scope: RecordsScope) {
  const router = useRouter();
  const navigate = useNavigate();
  const [path] = useState(() => router.state.location.pathname);
  const live = useRouterState({
    select: (state) =>
      state.location.pathname === path
        ? (state.location.search as Record<string, unknown>)
        : null,
  });
  const kept = useRef<Record<string, unknown>>(live ?? {});
  if (live) kept.current = live;
  const read = (key: string) => {
    const value = kept.current[key];
    return (typeof value === "string" || typeof value === "number") && value
      ? String(value)
      : null;
  };
  const hongbao = read("hongbao");
  const asked = tabsOf(scope).find((tab) => tab === read("tab"));
  const place: Place = {
    // A link may name only the 红包.
    tab: asked ?? (hongbao ? "hongbao" : "attention"),
    hongbao,
    filter: read("filter"),
    q: read("q") ?? "",
  };
  const go = (
    patch: { [Key in keyof Place]?: string | null },
    /** A step of its own (a 红包 opened): Back undoes it. */
    step = false,
  ) => {
    const next = Object.fromEntries(
      Object.entries(patch).map(([key, value]) => [key, value || undefined]),
    );
    void navigate({
      to: ".",
      search: ((prev: Record<string, unknown>) => ({
        ...prev,
        ...next,
      })) as never,
      replace: !step,
      state: step ? ({ [OPENED_HERE]: true } as never) : true,
    });
  };
  return {
    place,
    go,
    /** Out of the opened 红包: back a step when it was opened here. */
    leaveHongbao: () => {
      const state = router.history.location.state as unknown as
        | Record<string, unknown>
        | undefined;
      if (state?.[OPENED_HERE] === true) router.history.back();
      else go({ tab: "hongbao", hongbao: null, filter: null });
    },
  };
}
/** Marks the history entry of a 红包 opened from the list on this page. */
const OPENED_HERE = "step:hongbao";

const tabsOf = (scope: RecordsScope): readonly Tab[] =>
  scope === "admin"
    ? ["attention", "unsent", "hongbao", "senders", "calls"]
    : ["attention", "hongbao", "senders", "calls"];

type PlaceState = ReturnType<typeof usePlace>;

/** What the 站长 settled on this page (lib/admin-points.ts); null for others. */
const SettledContext = createContext<ReturnType<
  typeof useSettledPayouts
> | null>(null);

/** Someone's name: for the 站长, the way to them in 用户. */
function WhoName({ id, username }: { id?: string; username: string }) {
  return id ? (
    <AdminLink to="/admin/users" search={{ id }}>
      @{username}
    </AdminLink>
  ) : (
    `@${username}`
  );
}

/** The page: the system read for its name and unit, then the records. */
export function PointsRecordsView({
  scope,
  id,
}: {
  scope: RecordsScope;
  id: string;
}) {
  const user = useSessionUser();
  const own = useOwnPoints(scope === "own" ? (user?.id ?? "") : "", id);
  const admin = useAdminPointsDetail(scope === "admin" ? id : "");
  const query = scope === "admin" ? admin : own;
  const system = query.data?.system;
  const reload = useReloadRecords(scope, id);
  const settled = useSettledPayouts(id);
  const base = queryLoad(query);
  const load: Loadable = {
    ...base,
    refetch: async () => {
      const [read, records] = await Promise.all([base.refetch(), reload()]);
      settled.clear();
      return read && records;
    },
  };
  if (query.error instanceof ActivityRequestError && query.error.status === 404)
    return (
      <MessageView
        title="没有找到这个积分"
        text={
          scope === "admin"
            ? "地址不对，或者它已经不在了。"
            : "地址不对，或者它不是你添加的。"
        }
      />
    );
  return (
    <PageLoad load={load}>
      {system && (
        <Page>
          <PageHeader
            back={
              scope === "admin"
                ? {
                    label: "三方积分",
                    href: `/admin/points?id=${encodeURIComponent(id)}`,
                  }
                : { label: "我添加的积分", href: "/points" }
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
            refreshable
          />
          <SettledContext value={scope === "admin" ? settled : null}>
            <Records
              scope={scope}
              systemId={system.id}
              unit={{ unit: system.unit, step: system.step }}
            />
          </SettledContext>
        </Page>
      )}
    </PageLoad>
  );
}

const tabWords: Record<Tab, string> = {
  attention: "要处理的",
  unsent: "近 7 天没发出",
  hongbao: "按红包",
  senders: "发红包的人",
  calls: "调用记录",
};

function Records(props: Props) {
  const overview = useRecordsOverview(props.scope, props.systemId);
  const at = usePlace(props.scope);
  const { place, go } = at;
  const search = useSearchText(place.q || undefined, (q) => go({ q }));
  const { q } = search;
  const attention = overview.data?.attention;
  return (
    <div className="grid gap-4">
      <Totals totals={overview.data?.totals} unit={props.unit} />
      <SearchBox
        label="找一笔发放"
        value={search.value}
        onChange={search.onChange}
        maxLength={128}
        placeholder="找一笔：用户名、LINUX DO ID 或单号"
      />
      <Swap id={q ? `search:${q}` : "tabs"}>
        {q ? (
          <SearchResults {...props} q={q} />
        ) : (
          <div className="grid gap-3">
            <Segmented
              label="看哪一部分"
              value={place.tab}
              // Another list starts from its top, without this one's filter.
              onChange={(tab) =>
                go({
                  tab: tab === "attention" ? null : tab,
                  hongbao: null,
                  filter: null,
                })
              }
              options={tabsOf(props.scope).map((tab) => ({
                value: tab,
                label: tabWords[tab],
                count: tab === "attention" ? attention?.length : undefined,
              }))}
            />
            <Swap id={place.tab}>
              {place.tab === "attention" ? (
                <Attention {...props} />
              ) : place.tab === "unsent" ? (
                <Unsent {...props} />
              ) : place.tab === "hongbao" ? (
                <ByHongbao {...props} at={at} />
              ) : place.tab === "senders" ? (
                <Senders {...props} />
              ) : (
                <Calls scope={props.scope} systemId={props.systemId} at={at} />
              )}
            </Swap>
          </div>
        )}
      </Swap>
    </div>
  );
}

function Totals({
  totals,
  unit,
}: {
  totals: PayoutTotals | undefined;
  unit: AmountUnit;
}) {
  if (!totals)
    return (
      // As tall as its two lines, so what is under them stays put.
      <Panel className="grid gap-1 p-4" aria-hidden="true">
        <span className="flex h-5 items-center">
          <Bone className="h-3.5 w-3/4" />
        </span>
        <span className="flex h-5 items-center">
          <Bone className="h-3.5 w-2/3" />
        </span>
      </Panel>
    );
  // Each part kept whole when the line wraps (a phone).
  const line = (span: PayoutTotals["today"]) => (
    <>
      <span className="whitespace-nowrap">
        到账 {span.confirmed.count} 笔，共{" "}
        {amountText(span.confirmed.amountMinor, unit)}；
      </span>
      <span className="whitespace-nowrap">
        处理中 {span.waiting.count} 笔；
      </span>
      <span
        className={cn(
          "whitespace-nowrap",
          span.failed.count > 0 && "text-danger",
        )}
      >
        发放失败 {span.failed.count} 笔
        {span.failed.count > 0 &&
          `，占 ${Math.round((span.failed.count / (span.failed.count + span.confirmed.count)) * 100)}%`}
      </span>
      {/* §17: why they failed — the recipient's side, or anything else. */}
      {span.failed.count > 0 && (
        <span className="text-ink-3">
          （
          {[
            span.failed.noRecipient
              ? `找不到收款人 ${span.failed.noRecipient} 笔`
              : "",
            span.failed.notAllowed
              ? `对方不让发 ${span.failed.notAllowed} 笔`
              : "",
            span.failed.other ? `其他失败 ${span.failed.other} 笔` : "",
          ]
            .filter(Boolean)
            .join("，")}
          ）
        </span>
      )}
    </>
  );
  return (
    <Panel className="grid gap-1 p-4 text-sm text-ink-2">
      <span>
        <b className="text-ink">今天</b> {line(totals.today)}
      </span>
      <span>
        <b className="text-ink">近 7 天</b> {line(totals.week)}
      </span>
    </Panel>
  );
}

/** A read list's place: bars, 重试, a note when empty, or the rows. */
function ListArea({
  pending,
  failed,
  onRetry,
  empty,
  children,
  list,
  done,
}: {
  pending: boolean;
  failed: boolean;
  onRetry: () => void;
  empty: ReactNode;
  children: ReactNode[];
  list?: LazyList;
  done?: string;
}) {
  if (pending) return <ListSkeleton rows={3} />;
  if (failed && children.length === 0) return <ResultError onRetry={onRetry} />;
  if (children.length === 0) return <>{empty}</>;
  return (
    <Panel className="grid px-1.5 py-1.5">
      <ul className="grid">{children}</ul>
      {list && <LazyListEnd list={list} done={done ?? "已全部加载"} />}
    </Panel>
  );
}

function SearchResults({ scope, systemId, unit, q }: Props & { q: string }) {
  const query = useSearchPayouts(scope, systemId, q);
  const items = query.data?.items ?? [];
  return (
    <ListArea
      pending={query.isPending}
      failed={query.isError}
      onRetry={() => void query.refetch()}
      empty={
        <EmptyNote
          title="没找到"
          text="用户名、ID 和单号都要写全；用户名按现在的写，改名前的找不到。"
        />
      }
    >
      {items.map((payout) => (
        <PayoutRow
          key={payout.id}
          payout={payout}
          unit={unit}
          admin={scope === "admin"}
          withHongbao
        />
      ))}
    </ListArea>
  );
}

function Attention({ scope, systemId, unit }: Props) {
  const query = useRecordsOverview(scope, systemId);
  const settled = useContext(SettledContext);
  const items = withSettled(
    query.data?.attention ?? [],
    settled?.settled ?? [],
  );
  return (
    <ListArea
      pending={query.isPending}
      failed={query.isError}
      onRetry={() => void query.refetch()}
      empty={
        <EmptyNote
          title="没有要处理的发放"
          text={
            scope === "admin"
              ? "结果不明的发放会列在这里，可以再查一次，或者标为发放失败。"
              : "结果不明的、等待领取者开户的、近 7 天发放失败的会列在这里。"
          }
        />
      }
    >
      {items.map((payout, index) => (
        <PayoutRow
          key={payout.id}
          payout={payout}
          unit={unit}
          admin={scope === "admin"}
          index={index}
          withHongbao
        />
      ))}
    </ListArea>
  );
}

/** The 站长's 近 7 天没发出: each says why; nothing to press. */
function Unsent({ systemId, unit }: Props) {
  const query = useUnsentPayouts(systemId);
  const list = useQueryLazyList({
    hasNextPage: query.hasNextPage,
    isFetchingNextPage: query.isFetchingNextPage,
    isFetchNextPageError: query.isFetchNextPageError,
    fetchNextPage: query.fetchNextPage,
    pageCount: query.data?.pages.length ?? 0,
  });
  const items = (query.data?.pages ?? []).flatMap((page) => page.items);
  return (
    <ListArea
      pending={query.isPending}
      failed={query.isError}
      onRetry={() => void query.refetch()}
      empty={
        <EmptyNote
          title="近 7 天没有发放失败"
          text="发放失败的，和等待领取者开户的，会列在这里。"
        />
      }
      list={list}
      done={`共 ${items.length} 笔`}
    >
      {items.map((payout) => (
        <PayoutRow
          key={payout.id}
          payout={payout}
          unit={unit}
          admin
          withHongbao
        />
      ))}
    </ListArea>
  );
}

/** 按红包: the list, or the 红包 opened from it (a step in the address). */
function ByHongbao({ at, ...props }: Props & { at: PlaceState }) {
  const { hongbao } = at.place;
  return (
    <Swap id={hongbao ?? "list"}>
      {hongbao ? (
        <HongbaoPayouts {...props} at={at} hongbaoId={hongbao} />
      ) : (
        <HongbaoList {...props} at={at} />
      )}
    </Swap>
  );
}

function HongbaoList({
  scope,
  systemId,
  unit,
  at,
}: Props & { at: PlaceState }) {
  // 进行中 only (the 站长's: what 下架 would end; 开放中的红包 links here).
  const open = scope === "admin" && at.place.filter === "open";
  const query = useHongbaoRecords(scope, systemId, open);
  const list = useQueryLazyList({
    hasNextPage: query.hasNextPage,
    isFetchingNextPage: query.isFetchingNextPage,
    isFetchNextPageError: query.isFetchNextPageError,
    fetchNextPage: query.fetchNextPage,
    pageCount: query.data?.pages.length ?? 0,
  });
  const items = (query.data?.pages ?? []).flatMap((page) => page.items);
  const area = (
    <ListArea
      pending={query.isPending}
      failed={query.isError}
      onRetry={() => void query.refetch()}
      empty={
        open ? (
          <EmptyNote title="没有进行中的红包" text="换个筛选看看。" />
        ) : (
          <EmptyNote
            title="还没有用它发的红包"
            text="有人用这种积分开放红包以后，会按开放时间列在这里。"
          />
        )
      }
      list={list}
      done={`共 ${items.length} 个`}
    >
      {items.map((hongbao) => (
        <li key={hongbao.id}>
          <Squircle radius={radius.row}>
            <button
              type="button"
              onClick={() =>
                at.go(
                  { tab: "hongbao", hongbao: hongbao.id, filter: null },
                  true,
                )
              }
              className="flex w-full items-center gap-3 p-3 text-left text-sm transition-colors hover:bg-fill-2"
            >
              <HongbaoSummary hongbao={hongbao} unit={unit} />
              <ChevronRight
                className="size-4 shrink-0 text-ink-3"
                aria-hidden="true"
              />
            </button>
          </Squircle>
        </li>
      ))}
    </ListArea>
  );
  if (scope !== "admin") return area;
  return (
    <div className="grid gap-3">
      <Segmented
        label="看哪些红包"
        size="sm"
        value={open ? "open" : "all"}
        onChange={(value) => at.go({ filter: value === "open" ? value : null })}
        options={[
          { value: "all", label: "全部" },
          { value: "open", label: "进行中" },
        ]}
      />
      <Swap id={open ? "open" : "all"}>{area}</Swap>
    </div>
  );
}

/**
 * 发红包的人 (§17 第二批): who sends 红包 with it, the most in the last 7
 * days first — their 红包, what went out, and whether their key works now.
 */
function Senders({ scope, systemId, unit }: Props) {
  const query = useSenderRecords(scope, systemId);
  const items = query.data?.items ?? [];
  return (
    <ListArea
      pending={query.isPending}
      failed={query.isError}
      onRetry={() => void query.refetch()}
      empty={
        <EmptyNote
          title="还没有人用它发红包"
          text="有人用这种积分开放红包以后，会按近 7 天发出的数量列在这里。"
        />
      }
    >
      {items.map((sender) => (
        <li
          key={sender.username}
          className="grid gap-0.5 border-line border-b px-1.5 py-2.5 text-sm last:border-b-0"
        >
          <span className="flex min-w-0 flex-wrap items-center gap-2">
            {sender.userId ? (
              <AdminLink
                to="/admin/users"
                search={{ id: sender.userId }}
                className="font-medium"
              >
                @{sender.username}
              </AdminLink>
            ) : (
              <PersonName
                name={`@${sender.username}`}
                username={sender.username}
                className="font-medium text-ink"
              />
            )}
            {sender.key === "invalid" ? (
              <StatusChip tone="danger">密钥失效</StatusChip>
            ) : sender.key === "none" ? (
              <StatusChip tone="neutral">没有密钥</StatusChip>
            ) : null}
          </span>
          <span className="text-ink-3">
            {sender.hongbao} 个红包
            {sender.open > 0 && `（${sender.open} 个进行中）`} · 最近一次{" "}
            {clockLabel(sender.lastOpenedAt)} 开放
          </span>
          <span className="text-ink-2">
            近 7 天发出 {amountText(sender.weekAmountMinor, unit)} · 一共{" "}
            {amountText(sender.all.amountMinor, unit)}（{sender.all.count} 笔）
          </span>
        </li>
      ))}
    </ListArea>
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
  author,
}: {
  hongbao: HongbaoRecord;
  unit: AmountUnit;
  /** The title and name as links (the opened 红包's header), else plain. */
  title?: ReactNode;
  author?: ReactNode;
}) {
  return (
    <span className="grid min-w-0 flex-1 gap-0.5">
      <span className="flex min-w-0 items-center gap-2">
        {title ?? (
          <b className="truncate font-medium text-ink">{hongbao.title}</b>
        )}
        <HongbaoState hongbao={hongbao} />
      </span>
      <span className="text-ink-3">
        {author ?? `@${hongbao.authorUsername}`} 发的 ·{" "}
        {clockLabel(hongbao.openedAt)} 开放 · 领了 {hongbao.claimedCount} 份
      </span>
      <span className="text-ink-2">
        已到账 {hongbao.confirmed.count} 笔，共{" "}
        {amountText(hongbao.confirmed.amountMinor, unit)}
        {hongbao.waiting.count > 0 && ` · 处理中 ${hongbao.waiting.count} 笔`}
        {hongbao.failed.count > 0 && (
          <span className="text-danger">
            {" "}
            · 发放失败 {hongbao.failed.count} 笔
          </span>
        )}
      </span>
    </span>
  );
}

const payoutFilters = ["confirmed", "waiting", "failed"] as const;

/** One 红包's payouts, by state, 20 at a time. */
function HongbaoPayouts({
  scope,
  systemId,
  unit,
  hongbaoId,
  at,
}: Props & { hongbaoId: string; at: PlaceState }) {
  const filter: PayoutFilter =
    payoutFilters.find((one) => one === at.place.filter) ?? "all";
  const query = useHongbaoPayouts(scope, systemId, hongbaoId, filter);
  const list = useQueryLazyList({
    hasNextPage: query.hasNextPage,
    isFetchingNextPage: query.isFetchingNextPage,
    isFetchNextPageError: query.isFetchNextPageError,
    fetchNextPage: query.fetchNextPage,
    pageCount: query.data?.pages.length ?? 0,
  });
  const pages = query.data?.pages ?? [];
  // What it is stays over the list while another state of it is read.
  const last = useRef<HongbaoRecord | null>(null);
  last.current = pages[0]?.hongbao ?? last.current;
  const hongbao = last.current;
  const items = pages.flatMap((page) => page.items);
  const missing =
    query.error instanceof ActivityRequestError && query.error.status === 404;
  return (
    <div className="grid gap-3">
      <div>
        <Button
          variant="quiet"
          size="sm"
          className="gap-1"
          onClick={at.leaveHongbao}
        >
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
              <HongbaoTitle
                id={hongbao.id}
                title={hongbao.title}
                admin={scope === "admin"}
                deleted={hongbao.deleted}
                className="truncate text-base font-semibold"
              />
            }
            author={
              <WhoName
                id={hongbao.authorId}
                username={hongbao.authorUsername}
              />
            }
          />
        </Panel>
      ) : query.isError ? null : (
        // The same three lines, so 按状态看 is where it will be.
        <Panel className="grid gap-0.5 p-4" aria-hidden="true">
          <span className="flex h-6 items-center">
            <Bone className="h-4 w-1/2" />
          </span>
          <span className="flex h-5 items-center">
            <Bone className="h-3.5 w-2/3" />
          </span>
          <span className="flex h-5 items-center">
            <Bone className="h-3.5 w-1/3" />
          </span>
        </Panel>
      )}
      {missing ? (
        <EmptyNote
          title="没有找到这个红包的发放记录"
          text="地址不对，或者它不是用这种积分发的。"
        />
      ) : (
        <>
          <Segmented
            label="按状态看"
            size="sm"
            value={filter}
            onChange={(value) =>
              at.go({ filter: value === "all" ? null : value })
            }
            options={[
              { value: "all", label: "全部" },
              { value: "confirmed", label: "已到账" },
              { value: "waiting", label: "处理中" },
              { value: "failed", label: "发放失败" },
            ]}
          />
          <ListArea
            pending={query.isPending}
            failed={query.isError}
            onRetry={() => void query.refetch()}
            empty={<EmptyNote title="没有这样的发放" text="换个状态看看。" />}
            list={list}
            done={`共 ${items.length} 笔`}
          >
            {items.map((payout) => (
              <PayoutRow
                key={payout.id}
                payout={payout}
                unit={unit}
                admin={scope === "admin"}
              />
            ))}
          </ListArea>
        </>
      )}
    </div>
  );
}

/**
 * A 红包's title: to its page, or for the 站长 to 网站管理's 红包 with its
 * detail open (a deleted one has none there, so it is only a title).
 */
function HongbaoTitle({
  id,
  title,
  admin,
  deleted = false,
  className,
}: {
  id: string;
  title: string;
  admin: boolean;
  deleted?: boolean;
  className?: string;
}) {
  const navigate = useNavigate();
  const href = activityPath(id);
  if (admin)
    return deleted ? (
      <span className={cn("text-ink", className)}>{title}</span>
    ) : (
      <AdminLink to="/admin/activities" search={{ id }} className={className}>
        {title}
      </AdminLink>
    );
  return (
    <a
      href={href}
      onClick={(event) => {
        if (event.metaKey || event.ctrlKey || event.shiftKey) return;
        event.preventDefault();
        void navigate({ href });
      }}
      className={cn("text-ink underline-offset-2 hover:underline", className)}
    >
      {title}
    </a>
  );
}

function PayoutRow({
  payout: listed,
  unit,
  admin,
  index = null,
  withHongbao = false,
}: {
  payout: PayoutRecord;
  unit: AmountUnit;
  admin: boolean;
  /** Its place in 要处理的 (it stays there once settled). */
  index?: number | null;
  /** In 要处理的 and a search: which 红包, and whose. */
  withHongbao?: boolean;
}) {
  const settled = useContext(SettledContext);
  const one = settled?.settled.find(({ payout }) => payout.id === listed.id);
  const payout = one?.payout ?? listed;
  const status =
    one?.state === "asking"
      ? ({ text: "正在查单…", tone: "neutral" } as const)
      : payoutStatus[payout.status];
  const why =
    payout.status === "failed" ||
    payout.status === "held" ||
    payout.status === "unknown"
      ? (payoutReasonWords[payout.reason ?? ""] ?? payout.reason)
      : null;
  return (
    <li className="flex flex-col gap-0.5 border-line border-b px-3 py-2.5 text-sm last:border-b-0">
      <span className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-ink">
        <b className="tabular-nums">{amountText(payout.amountMinor, unit)}</b>
        <span className="min-w-0">
          <WhoName
            id={payout.recipientUserId}
            username={payout.recipientUsername}
          />
          <span className="text-ink-3">（ID {payout.recipientId}）</span>
        </span>
        <StatusChip tone={status.tone}>
          <MorphLabel>{status.text}</MorphLabel>
        </StatusChip>
        {why && <span className="text-ink-2">{why}</span>}
        {payout.resent && <span className="text-ink-3">重新发送过</span>}
        <span className="ml-auto text-xs text-ink-3 tabular-nums">
          {clockLabel(payout.updatedAt)}
        </span>
      </span>
      {withHongbao && (
        <span className="text-ink-2">
          <HongbaoTitle
            id={payout.activityId}
            title={payout.title}
            admin={admin}
            deleted={payout.activityDeleted}
            className="font-medium"
          />
          {payout.activityDeleted && "（已删除）"} ·{" "}
          <WhoName id={payout.authorId} username={payout.authorUsername} /> 发的
        </span>
      )}
      <span className="font-mono text-xs break-all text-ink-3">
        本站单号 {payout.outTradeNo}
        {payout.tradeNo ? ` · 对方单号 ${payout.tradeNo}` : ""}
        {payout.attempts > 1 ? ` · 调用了 ${payout.attempts} 次` : ""}
      </span>
      {admin && (listed.status === "unknown" || one) && (
        <>
          {/* What 再查一次 found, said in place: the row does not leave. */}
          <div role="status" className="contents">
            <Reveal show={one !== undefined && settledWords(one) !== ""}>
              <span className="block pt-0.5 text-ink-2">
                <MorphLabel fit={false}>
                  {one ? settledWords(one) : ""}
                </MorphLabel>
              </span>
            </Reveal>
          </div>
          <Reveal show={payout.status === "unknown"}>
            <SettleButtons payout={payout} unit={unit} index={index} />
          </Reveal>
        </>
      )}
    </li>
  );
}

/** What became of a payout settled on this page. */
function settledWords({ state, payout }: SettledPayout) {
  if (state === "asking") return "正在向对方查单，结果会写在这里。";
  if (state === "waiting")
    return "还没有查到结果，系统会接着查。稍后刷新再看。";
  if (state === "marked") return "";
  if (payout.status === "confirmed") return "查到了，对方已经给领取者到账。";
  if (payout.status === "unknown") return "又查了一次，对方还是没有给出结果。";
  // The last query found no such order (points/payments.ts: network).
  if (payout.status === "failed" && payout.reason === "network")
    return "查过了，对方没有这一笔，已经记为发放失败。";
  return "";
}

/**
 * The 站长's two answers to a payout with no known result. 标为发放失败
 * cannot be undone (nothing queries or resends it after, and the claimant
 * never gets it), so it asks first, saying which payout; each button says
 * what it is doing while it runs (sweep 2026-11-21 ADM-1).
 */
function SettleButtons({
  payout,
  unit,
  index,
}: {
  payout: PayoutRecord;
  unit: AmountUnit;
  index: number | null;
}) {
  const actions = useAdminPointsActions();
  const settled = useContext(SettledContext);
  const [failing, setFailing] = useState(false);
  const press = useOnePress();
  const busy = actions.payout.isPending;
  // Which of the two is on its way: only that one says so.
  const running = busy ? actions.payout.variables?.action : undefined;
  const error = actions.payout.error;
  const errorText = error
    ? failureText(
        error,
        `${actions.payout.variables?.action === "fail" ? "标记" : "查单"}没有完成：网络或服务出了问题。可以再试一次。`,
      )
    : null;
  return (
    <span className="flex flex-wrap items-center gap-2 pt-1">
      <Button
        size="xs"
        aria-disabled={busy || undefined}
        onClick={() => {
          if (busy) return;
          press((done) =>
            actions.payout.mutate(
              { id: payout.id, action: "requery" },
              {
                onSuccess: () => settled?.asked(payout, index),
                onSettled: done,
              },
            ),
          );
        }}
      >
        {running === "requery" ? "正在查单…" : "再查一次"}
      </Button>
      <Button
        size="xs"
        variant="quiet"
        aria-haspopup="dialog"
        aria-disabled={busy || undefined}
        onClick={() => {
          if (busy) return;
          actions.payout.reset();
          setFailing(true);
        }}
      >
        标为发放失败
      </Button>
      {errorText && !failing && (
        <span role="alert" className="text-xs text-danger">
          {errorText}
        </span>
      )}
      <ConfirmDialog
        open={failing}
        onClose={() => setFailing(false)}
        busy={busy}
        title="标为发放失败？"
        text={`${amountText(payout.amountMinor, unit)} 给 @${payout.recipientUsername}（本站单号 ${payout.outTradeNo}）。标了以后不再查单，也不会重发，领取者拿不到这份；发放记录里写“站长标为发放失败”。不能撤回。`}
        error={failing ? errorText : null}
        actions={
          <>
            <Button
              aria-disabled={busy || undefined}
              onClick={() => {
                if (!busy) setFailing(false);
              }}
            >
              返回
            </Button>
            <Button
              variant="danger"
              aria-disabled={busy || undefined}
              onClick={() => {
                if (busy) return;
                press((done) =>
                  actions.payout.mutate(
                    { id: payout.id, action: "fail" },
                    {
                      onSuccess: () => {
                        setFailing(false);
                        settled?.marked(payout, index);
                      },
                      onSettled: done,
                    },
                  ),
                );
              }}
            >
              {running === "fail" ? "正在标记…" : "标为发放失败"}
            </Button>
          </>
        }
      />
    </span>
  );
}

function Calls({
  scope,
  systemId,
  at,
}: {
  scope: RecordsScope;
  systemId: string;
  at: PlaceState;
}) {
  const which = at.place.filter === "all" ? "all" : "problems";
  const query = useCallRecords(scope, systemId, which === "problems");
  const list = useQueryLazyList({
    hasNextPage: query.hasNextPage,
    isFetchingNextPage: query.isFetchingNextPage,
    isFetchNextPageError: query.isFetchNextPageError,
    fetchNextPage: query.fetchNextPage,
    pageCount: query.data?.pages.length ?? 0,
  });
  const items = (query.data?.pages ?? []).flatMap((page) => page.items);
  return (
    <div className="grid gap-3">
      <Segmented
        label="看哪些调用"
        size="sm"
        value={which}
        onChange={(value) => at.go({ filter: value === "all" ? value : null })}
        options={[
          { value: "problems", label: "只看出错的" },
          { value: "all", label: "全部" },
        ]}
      />
      <ListArea
        pending={query.isPending}
        failed={query.isError}
        onRetry={() => void query.refetch()}
        empty={
          <EmptyNote
            title={
              which === "problems" ? "近 7 天的调用都成功了" : "还没有调用过"
            }
            text={
              which === "problems"
                ? "想看成功的，选“全部”。"
                : "查余额、发放和查单各记一条。"
            }
          />
        }
        list={list}
        done={`共 ${items.length} 次`}
      >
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
            <span className="text-ink-2">
              {call.httpStatus ? `HTTP ${call.httpStatus} · ` : ""}
              {call.ms} 毫秒
            </span>
            <span className="ml-auto text-xs text-ink-3 tabular-nums">
              {clockLabel(call.at)}
            </span>
            {call.outTradeNo && (
              <span className="w-full font-mono text-xs break-all text-ink-3">
                本站单号 {call.outTradeNo}
              </span>
            )}
          </li>
        ))}
      </ListArea>
    </div>
  );
}
