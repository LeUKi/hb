// 网站管理 · 三方积分 (docs/third-party-points-design.md §7), laid out as
// the other admin lists (redesign 07 §10): what waits for the 站长 first (a
// kind under review, a payout with no known result, words changed and not
// seen — together the tab's number), each a way to the list filtered to it;
// then the systems as a list with a detail beside it (admin-points-detail,
// a dialog on a narrow window); the site's switch last. Read on 刷新. The
// chosen row and the filters are read live from the address (?id=,
// ?status=, ?anomaly=, ?sort=), so a link from 概览 or a card here really
// changes the list. ?hongbao= goes on to that 红包's 发放记录.
import { formatCount } from "@hb/contracts";
import { useQueryClient } from "@tanstack/react-query";
import { Link, useNavigate } from "@tanstack/react-router";
import { AlertTriangle, ChevronRight, Clock } from "lucide-react";
import { useEffect, useState } from "react";
import { ActivityRequestError } from "../../../lib/activities";
import { usePointsSystemOfHongbao } from "../../../lib/admin-points";
import { cn } from "../../../lib/cn";
import {
  type AdminPointsRow,
  failedShare,
  pointsKeys,
  statusWords,
  useAdminPoints,
  useAdminPointsActions,
  useAdminPointsUsage,
} from "../../../lib/points";
import type { AdminSearch } from "../../../router";
import type { LazyList } from "../../page/lazy-list";
import { EmptyNote, Panel } from "../../page/page";
import {
  type Loadable,
  PageLoad,
  queryLoad,
  resultOf,
} from "../../page/page-state";
import { useSearchStep } from "../../shell/use-search-choice";
import { useWindowInfo } from "../../shell/window-info";
import { ButtonLink } from "../../ui/button-link";
import { Segmented, Switch } from "../../ui/field";
import { MorphLabel, RollingNumber } from "../../ui/morph-label";
import { PointsCapsule } from "../../ui/points-mark";
import { radius, Squircle } from "../../ui/squircle";
import { StatusChip } from "../../ui/status-chip";
import { statusTones } from "../points-view";
import { FilterGroup, type FilterTag, ListFilters } from "./admin-filters";
import {
  AdminFrame,
  FilterChip,
  ListDetail,
  listLoad,
  ToggleChip,
} from "./admin-frame";
import { PointsDetail, percent, resting } from "./admin-points-detail";

const statuses = ["reviewing", "online", "paused", "draft", "retired"] as const;
type StatusFilter = "all" | (typeof statuses)[number];

const ownerPaused = (row: AdminPointsRow) =>
  row.status === "paused" && row.pausedBy !== "admin";

/** What a row can be narrowed to besides its state. */
const anomalies = {
  payouts: { label: "结果不明的发放", match: (row) => row.attention > 0 },
  changes: { label: "没看过的文案改动", match: (row) => row.unseenChanges > 0 },
  breaker: { label: "接口没回复，已暂停", match: resting },
  owner_paused: { label: "添加的人暂停的", match: ownerPaused },
  failing: { label: "失败率高", match: (row) => row.failing },
} as const satisfies Record<
  string,
  { label: string; match: (row: AdminPointsRow) => boolean }
>;
type Anomaly = keyof typeof anomalies;

/** Worth a look (§17), with nothing here for the 站长 to settle. */
const worthALook = ["breaker", "failing", "owner_paused"] as const;

const sorts = ["volume", "failed", "online"] as const;
const sortLabels = {
  waiting: "要处理的在前",
  volume: "发放最多",
  failed: "失败率最高",
  online: "最近上线",
} as const satisfies Record<SortOrder, string>;
type SortOrder = "waiting" | (typeof sorts)[number];

const waits = (row: AdminPointsRow) =>
  row.status === "reviewing" || row.attention > 0 || row.unseenChanges > 0;

/** The list's order: what waits first, then by state as sent; or a number. */
function sortRows(rows: AdminPointsRow[], sort: SortOrder) {
  const ended = (row: AdminPointsRow) =>
    row.week.confirmed +
    row.week.noRecipient +
    row.week.notAllowed +
    row.week.otherFailed;
  const key = (row: AdminPointsRow) =>
    sort === "waiting"
      ? Number(waits(row))
      : sort === "volume"
        ? ended(row)
        : sort === "failed"
          ? (failedShare(row.week) ?? -1)
          : (row.onlineAt ?? -1);
  return [...rows].sort((a, b) => key(b) - key(a));
}

/** A short list, read at once: nothing more to load. */
const whole: LazyList = {
  shown: Number.POSITIVE_INFINITY,
  endRef: () => {},
  state: "done",
  retry: () => {},
  paged: false,
};

export function AdminPoints({ search }: { search: AdminSearch }) {
  return search.hongbao ? (
    <ToHongbaoRecords activityId={search.hongbao} />
  ) : (
    <PointsList search={search} />
  );
}

/** ?hongbao=: on to its 发放记录, in the page of the 三方积分 it pays with. */
function ToHongbaoRecords({ activityId }: { activityId: string }) {
  const navigate = useNavigate();
  const find = usePointsSystemOfHongbao(activityId);
  const systemId = find.data?.systemId;
  useEffect(() => {
    if (systemId)
      void navigate({
        href: `/admin/points/${encodeURIComponent(systemId)}/records?tab=hongbao&hongbao=${encodeURIComponent(activityId)}`,
        replace: true,
      });
  }, [navigate, systemId, activityId]);
  const missing =
    find.error instanceof ActivityRequestError && find.error.status === 404;
  // Nothing to show until it has gone on: found, it still reads as loading.
  const load: Loadable = {
    ...queryLoad(find),
    hasData: missing,
    isError: find.isError && !missing,
  };
  return (
    <PageLoad load={load} area>
      <AdminFrame>
        {missing && (
          <EmptyNote
            title="没有找到这个红包的发放记录"
            text="它没有用三方积分发，或者还没有开放。"
            action={
              <ButtonLink
                href="/admin/points"
                onGo={() => void navigate({ href: "/admin/points" })}
                variant="secondary"
              >
                看全部积分
              </ButtonLink>
            }
          />
        )}
      </AdminFrame>
    </PageLoad>
  );
}

function PointsList({ search }: { search: AdminSearch }) {
  const navigate = useNavigate({ from: "/admin/points" });
  const { compact } = useWindowInfo();
  const query = useAdminPoints();
  const selectedId = search.id ?? null;
  const selected = useSearchStep("id");
  // The open detail's 用量 reads again on 刷新 too (sweep 2026-11-21 ADM-8).
  const usage = useAdminPointsUsage(selectedId ?? "");
  const status: StatusFilter =
    statuses.find((one) => one === search.status) ?? "all";
  const sort: SortOrder = sorts.find((one) => one === search.sort) ?? "waiting";
  const anomaly =
    search.anomaly && Object.hasOwn(anomalies, search.anomaly)
      ? (search.anomaly as Anomaly)
      : null;
  const setSearch = (patch: AdminSearch) =>
    void navigate({
      search: (prev) => ({ ...prev, ...patch }),
      replace: true,
      // Kept: whether the chosen row was a step (useSearchStep).
      state: true,
    });
  const data = query.data;
  const systems = data?.systems ?? [];
  const rows = sortRows(
    systems.filter(
      (row) =>
        (status === "all" || row.status === status) &&
        (anomaly === null || anomalies[anomaly].match(row)),
    ),
    sort,
  );
  const inState = (one: StatusFilter) =>
    data &&
    (one === "all"
      ? systems.length
      : systems.filter((row) => row.status === one).length);
  // One filter at a time from here: another card is another list. Picked
  // again, it goes back to all of them.
  const only = (filter: {
    status?: string;
    anomaly?: string;
  }): AdminSearch => ({
    sort: search.sort,
    ...filter,
  });
  const byStatus = (
    <Segmented
      size="sm"
      label="状态"
      value={status}
      onChange={(next) =>
        setSearch({
          status: next === "all" ? undefined : next,
          id: undefined,
        })
      }
      options={(["all", ...statuses] as const).map((one) => ({
        value: one,
        label: one === "all" ? "全部" : statusWords[one],
        count: inState(one),
      }))}
    />
  );
  const bySort = (
    <Segmented
      size="sm"
      label="排序"
      value={sort}
      onChange={(next) =>
        setSearch({ sort: next === "waiting" ? undefined : next })
      }
      options={(["waiting", ...sorts] as const).map((one) => ({
        value: one,
        label: sortLabels[one],
      }))}
    />
  );
  // Mostly none: then there is nothing to narrow to.
  const looks = worthALook.flatMap((one) => {
    const count = systems.filter(anomalies[one].match).length;
    if (count === 0 && anomaly !== one) return [];
    return [
      <ToggleChip
        key={one}
        pressed={anomaly === one}
        onChange={(pressed) =>
          setSearch({ anomaly: pressed ? one : undefined, id: undefined })
        }
      >
        {anomalies[one].label}
        <span className="ml-1 text-warning tabular-nums">{count}</span>
      </ToggleChip>,
    ];
  });
  /** What the phone's 筛选 has in force. */
  const tags: FilterTag[] = [
    {
      key: "status",
      label: status === "all" ? "" : statusWords[status],
      onClear: () => setSearch({ status: undefined, id: undefined }),
    },
    {
      key: "anomaly",
      label: anomaly ? anomalies[anomaly].label : "",
      onClear: () => setSearch({ anomaly: undefined, id: undefined }),
    },
    {
      key: "sort",
      label: sort === "waiting" ? "" : sortLabels[sort],
      onClear: () => setSearch({ sort: undefined }),
    },
  ];
  return (
    <PageLoad load={listLoad(query, selectedId ? usage : null)} area frame>
      <AdminFrame>
        <ul className="arrive-rows grid grid-cols-3 gap-2 @wide/window:gap-3">
          <WaitingCard
            label="待审核"
            count={inState("reviewing")}
            chosen={status === "reviewing"}
            to={only(status === "reviewing" ? {} : { status: "reviewing" })}
          />
          <WaitingCard
            label="结果不明"
            count={data && systems.reduce((sum, row) => sum + row.attention, 0)}
            severe
            chosen={anomaly === "payouts"}
            to={only(anomaly === "payouts" ? {} : { anomaly: "payouts" })}
          />
          <WaitingCard
            label="没看过的改动"
            count={
              data && systems.reduce((sum, row) => sum + row.unseenChanges, 0)
            }
            chosen={anomaly === "changes"}
            to={only(anomaly === "changes" ? {} : { anomaly: "changes" })}
          />
        </ul>
        <div className="grid grid-cols-[minmax(0,1fr)] gap-3">
          <div className="flex flex-wrap items-center gap-2">
            {compact ? (
              // On a phone they took two lines and more of the first screen.
              <ListFilters
                alone
                title="筛选积分"
                changed={tags.filter((tag) => tag.label !== "").length}
                onClear={() => setSearch({ id: search.id })}
                total={data && rows.length}
                unit="种"
                busy={false}
                tags={tags}
              >
                <FilterGroup title="状态">{byStatus}</FilterGroup>
                {looks.length > 0 && (
                  <FilterGroup title="要留意的">
                    <div className="flex flex-wrap gap-2">{looks}</div>
                  </FilterGroup>
                )}
                <FilterGroup title="排序">{bySort}</FilterGroup>
              </ListFilters>
            ) : (
              <>
                {byStatus}
                {bySort}
                {looks}
                {(anomaly === "payouts" || anomaly === "changes") && (
                  <FilterChip
                    label={anomalies[anomaly].label}
                    onClear={() =>
                      setSearch({ anomaly: undefined, id: undefined })
                    }
                  />
                )}
              </>
            )}
          </div>
          <ListDetail
            items={rows}
            list={whole}
            listKey={`${status} ${anomaly ?? ""} ${sort}`}
            total={rows.length}
            load={resultOf(query)}
            selectedId={selectedId}
            onSelect={selected.select}
            // Approved, it leaves 待审核 but not the pane it was opened in.
            chosen={systems.find((row) => row.id === selectedId) ?? null}
            placeholder="点一种积分看详情。"
            unit="种"
            noun="积分"
            empty={
              <EmptyNote
                title={
                  systems.length ? "没有符合条件的积分" : "还没有人添加积分"
                }
                text={
                  systems.length
                    ? "换个筛选看看。"
                    : "开通🐟额 PLUS 的人可以在“三方积分”里添加，提交后在这里审核。"
                }
              />
            }
            row={(row) => <RowBody row={row} />}
            detail={(row) => <PointsDetail row={row} />}
          />
        </div>
        {data && (
          <Panel className="p-4">
            <SiteSwitch settings={data.settings} />
          </Panel>
        )}
      </AdminFrame>
    </PageLoad>
  );
}

type SiteSettings = NonNullable<
  ReturnType<typeof useAdminPoints>["data"]
>["settings"];

/**
 * 三方积分红包, the site's switch, as the other instant switches (私信通知,
 * 排行榜): the knob moves at once, goes back if the save fails and says so
 * under it. The saved settings, with their new version, go straight into
 * the list's read, so a second tap neither waits for the reload nor meets
 * a 409 over its own first one; a 409 from elsewhere reads the latest
 * (sweep 2026-11-21 ADM-3).
 */
function SiteSwitch({ settings }: { settings: SiteSettings }) {
  const save = useAdminPointsActions().settings;
  const queryClient = useQueryClient();
  const [moving, setMoving] = useState<boolean | null>(null);
  const [problem, setProblem] = useState<"failed" | "conflict" | null>(null);
  return (
    <Switch
      checked={moving ?? settings.enabled}
      label="三方积分红包"
      description={
        <MorphLabel fit={false}>
          {problem === "conflict"
            ? "刚在别处改过，已经按最新的显示，请再看一下。"
            : problem === "failed"
              ? "保存没有完成。可以再试一次。"
              : "关着时不能新建、开放三方积分红包；已经开放的照常领取和发放。"}
        </MorphLabel>
      }
      onChange={(enabled) => {
        if (save.isPending) return;
        setMoving(enabled);
        setProblem(null);
        save.mutate(
          { enabled, version: settings.version },
          {
            onSuccess: (reply) => {
              // PATCH answers { settings } (points/routes.ts).
              const saved = (reply as { settings?: SiteSettings } | null)
                ?.settings;
              if (saved)
                queryClient.setQueryData<{ settings: SiteSettings }>(
                  pointsKeys.admin,
                  (data) => data && { ...data, settings: saved },
                );
              setMoving(null);
            },
            onError: (failure) => {
              setMoving(null);
              const conflict =
                failure instanceof ActivityRequestError &&
                failure.status === 409;
              setProblem(conflict ? "conflict" : "failed");
              if (conflict)
                void queryClient.invalidateQueries({
                  queryKey: pointsKeys.admin,
                  exact: true,
                });
            },
          },
        );
      }}
    />
  );
}

/**
 * What waits, as 概览's cards: grey at zero; red or amber with an icon and
 * the way to the list of them, which it narrows (and clears again). Its
 * place and size are the same before the numbers are read.
 */
function WaitingCard({
  label,
  count,
  severe = false,
  chosen,
  to,
}: {
  label: string;
  count: number | undefined;
  /** Red (a payout is stuck) rather than amber. */
  severe?: boolean;
  chosen: boolean;
  to: AdminSearch;
}) {
  const hot = (count ?? 0) > 0;
  const Icon = severe ? AlertTriangle : Clock;
  const body = (
    <>
      <span className="flex items-center justify-between gap-1 text-sm text-ink-2">
        {label}
        {(hot || chosen) && (
          <ChevronRight
            className="size-3.5 shrink-0 text-ink-3"
            aria-hidden="true"
          />
        )}
      </span>
      <span
        className={cn(
          "flex min-h-8 items-center gap-1.5 text-2xl font-semibold tabular-nums",
          !hot ? "text-ink-3" : severe ? "text-danger" : "text-warning",
        )}
      >
        {hot && <Icon className="size-5" aria-hidden="true" />}
        {count !== undefined && (
          <RollingNumber value={formatCount(count)} arrive />
        )}
      </span>
    </>
  );
  const face = "grid h-full content-start gap-1 p-3 @wide/window:p-4";
  return (
    <li>
      {hot || chosen ? (
        <Squircle radius={radius.card}>
          <Link
            to="/admin/points"
            search={to}
            replace
            aria-current={chosen ? "true" : undefined}
            className={cn(
              "panel press",
              face,
              chosen ? "bg-accent-soft" : "hover:bg-white/80",
            )}
          >
            {body}
          </Link>
        </Squircle>
      ) : (
        <Panel className={face}>{body}</Panel>
      )}
    </li>
  );
}

function RowBody({ row }: { row: AdminPointsRow }) {
  return (
    <span className="grid min-w-0 flex-1 gap-0.5 text-sm">
      <span className="flex min-w-0 flex-wrap items-center gap-2">
        <PointsCapsule name={row.name} small />
        <span className="truncate font-medium text-ink">{row.issuerName}</span>
        <StatusChip tone={statusTones[row.status]}>
          {statusWords[row.status]}
        </StatusChip>
        {row.status === "paused" && (
          <span className="text-xs text-ink-3">
            {row.pausedBy === "admin" ? "站长暂停的" : "添加的人暂停的"}
          </span>
        )}
        {row.attention > 0 && (
          <StatusChip tone="danger" dot>
            {formatCount(row.attention)} 笔结果不明
          </StatusChip>
        )}
        {row.unseenChanges > 0 && (
          <StatusChip tone="warning" dot>
            {formatCount(row.unseenChanges)} 处改动没看过
          </StatusChip>
        )}
        {resting(row) && (
          <StatusChip tone="danger">接口没回复，已暂停</StatusChip>
        )}
        {row.failing && <StatusChip tone="warning">失败率高</StatusChip>}
      </span>
      <span className="truncate text-ink-3">
        {row.host} · @{row.ownerUsername}
        {row.openHongbao > 0 &&
          ` · ${formatCount(row.openHongbao)} 个红包开放中`}
      </span>
      <span className="text-ink-3">
        近 7 天到账 {formatCount(row.week.confirmed)} 笔 · 失败{" "}
        {percent(failedShare(row.week))}
        {row.today.answeredRate !== null &&
          ` · 今天接口回复率 ${percent(row.today.answeredRate)}`}
      </span>
    </span>
  );
}
