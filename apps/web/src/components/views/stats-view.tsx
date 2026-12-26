import type {
  ActivityStatistics,
  AttemptStatisticsFilter,
  AttemptStatisticsRow,
} from "@hb/contracts";
import { formatCount } from "@hb/contracts";
import { ChevronDown } from "lucide-react";
import { useContext, useId, useRef, useState } from "react";
import { useManagedActivity } from "../../lib/activities";
import { activityPath } from "../../lib/activity-route";
import { cn } from "../../lib/cn";
import { useStatisticsPages } from "../../lib/discovery";
import { textWidth } from "../../lib/text-width";
import {
  type LazyList,
  LazyListEnd,
  useQueryLazyList,
} from "../page/lazy-list";
import {
  EmptyNote,
  Facts,
  Page,
  PageHeader,
  PageSection,
  Panel,
  RefreshContext,
} from "../page/page";
import {
  PageLoad,
  queriesLoad,
  queryLoad,
  ResultLoad,
  resultOf,
} from "../page/page-state";
import { useSearchChoice } from "../shell/use-search-choice";
import { Button } from "../ui/button";
import { Segmented } from "../ui/field";
import { useArrivingRows } from "../ui/first-show";
import { Reveal } from "../ui/reveal";
import { Squircle } from "../ui/squircle";
import { StatusChip } from "../ui/status-chip";
import { JudgeRecordsView } from "./judge-records-view";
import { MessageView } from "./message-view";

/**
 * "17%"; "不到 1%" while a few of very many were right, not 0%, and 100%
 * only when every one was.
 */
function rateOf(part: number, whole: number) {
  if (part <= 0 || whole <= 0) return "0%";
  const percent = (part / whole) * 100;
  if (percent < 1) return "不到 1%";
  return part < whole ? `${Math.min(99, Math.round(percent))}%` : "100%";
}

/** How much of a text two lines hold on a phone, in half-width characters. */
const LINES_FIT = { hit: 32, miss: 60 };

/** One text, up to two lines; a longer one opens to the whole on a tap. */
function TypedText({ text, fits }: { text: string; fits: number }) {
  const [open, setOpen] = useState(false);
  const words = (
    <span
      className={cn(
        "min-w-0 font-mono text-base text-ink [overflow-wrap:anywhere]",
        !open && "line-clamp-2",
      )}
    >
      {text}
    </span>
  );
  if (textWidth(text) <= fits) return words;
  return (
    <button
      type="button"
      aria-expanded={open}
      title={open ? "收起" : "展开完整内容"}
      onClick={() => setOpen((value) => !value)}
      className="flex min-w-0 cursor-pointer items-end gap-1 text-left"
    >
      {words}
      <ChevronDown
        aria-hidden="true"
        className={cn(
          "mb-1 size-4 shrink-0 text-gold-ink transition-transform",
          open && "rotate-180",
        )}
      />
    </button>
  );
}

/**
 * What people typed, the most frequent first; 20 more as its end nears.
 * What came of it is at the end of the text's line; under it, how often, on
 * tracks of one length so the bars compare.
 */
function AttemptList({
  rows,
  max,
  draw,
  code,
  list,
  total,
  arriving,
}: {
  rows: AttemptStatisticsRow[];
  max: number;
  draw: boolean;
  /** 代码判定: what the code paid for, not 口令. */
  code: boolean;
  list: LazyList;
  total: string;
  arriving?: string;
}) {
  const verb = draw ? "报名" : "领取";
  return (
    <Panel className="grid gap-0.5 p-1.5">
      <ul
        className={cn("grid", arriving)}
        aria-busy={list.state === "loading" || undefined}
      >
        {rows.map((row) => {
          // 代码判定 on protocol 5: most of what pays only adds to 待结算,
          // so those are its hits; a text that only ever settled (收手)
          // has the times that paid out (judge-records §1.3).
          const five = row.addedAttempts !== undefined;
          const hits = row.addedAttempts || row.matchedAttempts;
          const hit = row.matchedAttempts > 0;
          const green = five
            ? (hits / Math.max(1, row.attempts)) * 100
            : hit
              ? 100
              : 0;
          const came = row.addedAttempts
            ? `加了金额 ${formatCount(row.addedAttempts)} 次`
            : hit
              ? `${verb} ${formatCount(draw ? row.matchedUsers : row.successfulClaims)} 人`
              : five
                ? "没有加过金额"
                : "";
          return (
            <li
              key={row.password}
              className="grid gap-1.5 border-line border-b px-3 py-3 last:border-b-0"
            >
              <div className="flex min-w-0 items-start gap-2">
                <TypedText
                  text={row.password}
                  fits={came ? LINES_FIT.hit : LINES_FIT.miss}
                />
                {hit && !five && (
                  <StatusChip tone="success">
                    {code ? "发了" : "是口令"}
                  </StatusChip>
                )}
                {came && (
                  <span className="ml-auto shrink-0 text-sm leading-6 text-ink-2 tabular-nums">
                    {came}
                  </span>
                )}
              </div>
              <div className="flex items-center gap-3">
                <Squircle radius={3}>
                  <span
                    aria-hidden="true"
                    className="block h-1.5 flex-1 overflow-hidden bg-fill-2"
                  >
                    <span
                      className={cn(
                        "block h-full",
                        green < 100 && "bg-ink-3/45",
                      )}
                      style={{ width: `${(row.attempts / max) * 100}%` }}
                    >
                      <span
                        className="block h-full bg-success"
                        style={{ width: `${green}%` }}
                      />
                    </span>
                  </span>
                </Squircle>
                <span className="min-w-28 shrink-0 text-right text-xs text-ink-3 tabular-nums">
                  {formatCount(row.attempts)} 次 ·{" "}
                  {formatCount(row.uniqueUsers)} 人
                </span>
              </div>
              {/* A 口令 added once it ran, tried before; or a code that
                  judged the same text otherwise another time. Those that
                  only added to 待结算 are the green of the bar. */}
              {hit && !five && row.unmatchedAttempts > 0 && (
                <p className="text-xs text-ink-3 tabular-nums">
                  {code
                    ? `其中 ${formatCount(row.unmatchedAttempts)} 次没有发`
                    : `其中 ${formatCount(row.unmatchedAttempts)} 次是在它成为口令之前`}
                </p>
              )}
            </li>
          );
        })}
      </ul>
      <LazyListEnd list={list} done={total} />
    </Panel>
  );
}

/** Rows shown before 展开全部, as the 红包 page's 口令区 has. */
const FOLDED = 5;

type ValidPassword = ActivityStatistics["validPasswords"][number];

/**
 * What each 口令 brought. Up to 32 of them (05 §2): past FOLDED the used
 * ones come first and the rest wait under 展开全部. The order is of when the
 * page opened, or 刷新 was last pressed: the reads in between move the
 * numbers, never the rows.
 */
function ValidPasswords({
  items,
  draw,
}: {
  items: ValidPassword[];
  draw: boolean;
}) {
  const countOf = (item: ValidPassword) =>
    draw ? item.registrations : item.successfulClaims;
  const ranked = () =>
    [...items]
      .sort((a, b) => countOf(b) - countOf(a))
      .map((item) => item.password);
  const [order, setOrder] = useState(ranked);
  const refreshing = useContext(RefreshContext)?.retrying ?? false;
  const [wasRefreshing, setWasRefreshing] = useState(refreshing);
  if (wasRefreshing !== refreshing) {
    setWasRefreshing(refreshing);
    if (!refreshing) setOrder(ranked());
  }
  const [expanded, setExpanded] = useState(false);
  const moreId = useId();
  const folds = items.length > FOLDED;
  // One added since is not in the order yet: it comes last.
  const place = (item: ValidPassword) => {
    const index = order.indexOf(item.password);
    return index < 0 ? order.length : index;
  };
  const rows = folds ? [...items].sort((a, b) => place(a) - place(b)) : items;
  const used = items.filter((item) => countOf(item) > 0).length;
  const row = (item: ValidPassword) => (
    <li
      key={item.password}
      className="flex items-baseline justify-between gap-3 border-line border-b py-3 last:border-b-0"
    >
      <span className="min-w-0 break-all font-mono text-base text-ink">
        {item.password}
      </span>
      <span className="shrink-0 text-sm text-ink-2 tabular-nums">
        {formatCount(countOf(item))} {draw ? "人" : "份"}
      </span>
    </li>
  );
  return (
    <PageSection
      title={`每个口令${draw ? "报名" : "领取"}了多少`}
      description={
        folds
          ? `${formatCount(items.length)} 个口令里有 ${formatCount(used)} 个${draw ? "用来报过名" : "领过"}。`
          : undefined
      }
    >
      <Panel className="flex flex-col px-4">
        <ul>{rows.slice(0, FOLDED).map(row)}</ul>
        {folds && (
          <Reveal show={expanded}>
            <ul id={moreId} className="border-line border-t">
              {rows.slice(FOLDED).map(row)}
            </ul>
          </Reveal>
        )}
      </Panel>
      {folds && (
        <Button
          variant="quiet"
          size="sm"
          className="justify-self-center"
          aria-expanded={expanded}
          aria-controls={moreId}
          onClick={() => setExpanded((current) => !current)}
        >
          {expanded ? "收起" : `展开全部 ${formatCount(items.length)} 个`}
        </Button>
      )}
    </PageSection>
  );
}

const filters = ["all", "hit", "miss"] as const;

/**
 * /🧧/<码>/📊 尝试统计: what people submitted on the 红包 page, grouped by
 * what they typed — how many times, by how many people, whether it was one
 * of the 口令. Never who typed what. For every 口令红包 once it opened.
 */
export function StatsView({ id, userId }: { id: string; userId: string }) {
  const managed = useManagedActivity(userId, id);
  const activity = managed.data?.activity;
  const available = Boolean(
    activity &&
      activity.status !== "draft" &&
      activity.participationMode !== "direct",
  );
  const [filter, setFilter] = useSearchChoice<AttemptStatisticsFilter>(
    "filter",
    "all",
    filters,
  );
  const stats = useStatisticsPages(
    userId,
    id,
    available && activity?.participationMode !== "code",
    { filter },
  );
  const list = useQueryLazyList({
    hasNextPage: stats.hasNextPage,
    isFetchingNextPage: stats.isFetchingNextPage,
    isFetchNextPageError: stats.isFetchNextPageError,
    fetchNextPage: stats.fetchNextPage,
    pageCount: stats.data?.pages.length ?? 0,
    isPlaceholderData: stats.isPlaceholderData,
  });
  // The numbers over the list are the whole 红包's, whatever the filter:
  // they stay when another filter's list could not be read.
  const fresh = stats.data?.pages[0];
  const kept = useRef(fresh);
  if (fresh) kept.current = fresh;
  const first = fresh ?? kept.current;
  // The first rows come up in turn; another filter's slide in (11-motion §2, §3).
  const arriving = useArrivingRows(stats.data !== undefined);
  const rows = stats.data?.pages.flatMap((page) => page.items) ?? [];
  // Under a page of texts there is nothing to pick from. Once offered the
  // filter stays: the answer to a choice, fewer texts, must not take it away
  // from under the finger that made it.
  const [filterable, setFilterable] = useState(false);
  if (!filterable && (filter !== "all" || rows.length >= 20))
    setFilterable(true);
  // What the rows on show answer: the last choice, until this one is read.
  const [shown, setShown] = useState(filter);
  if (shown !== filter && !stats.isPlaceholderData) setShown(filter);
  if (activity && !available)
    return (
      <MessageView
        title="没有尝试统计"
        text={
          activity.status === "draft"
            ? activity.participationMode === "code"
              ? "红包开放之后才有人提交。"
              : "红包开放之后才有人提交口令。"
            : "无需口令的红包没有口令尝试。"
        }
      />
    );
  // 代码判定: 判定记录 in its place (docs/judge-records-design.md).
  if (activity?.participationMode === "code" && available)
    return (
      <JudgeRecordsView
        userId={userId}
        activity={activity}
        attemptList={(props) => <AttemptList {...props} draw={false} code />}
      />
    );
  const draw = activity?.config.money.mode === "timed_draw";
  const verb = draw ? "报名" : "领取";
  const max = Math.max(1, ...rows.map((row) => row.attempts));

  const load = activity ? queriesLoad(managed, stats) : queryLoad(managed);
  return (
    <PageLoad
      load={load}
      frame={{
        ...load,
        hasData: managed.data !== undefined && first !== undefined,
      }}
    >
      {activity && first && (
        <Page>
          <PageHeader
            refreshable
            back={{ label: activity.title, href: activityPath(activity.id) }}
            title="尝试统计"
            description="大家在红包页提交的口令，按内容匿名汇总。"
          />
          <Panel className="p-5">
            <Facts
              items={[
                {
                  label: "提交次数",
                  value: `${formatCount(first.totalAttempts)} 次`,
                },
                {
                  label: "提交的人",
                  value: `${formatCount(first.uniqueUsers)} 人`,
                },
                {
                  label: `成功${verb}`,
                  value: `${formatCount(draw ? (first.registeredParticipants ?? 0) : first.successfulClaims)} 人`,
                },
                {
                  label: "猜中的比例",
                  value: rateOf(first.matchedAttempts, first.totalAttempts),
                  note: "按次数算",
                },
              ]}
            />
          </Panel>

          <ValidPasswords items={first.validPasswords} draw={draw} />

          <PageSection
            title="提交的内容"
            description="按次数从多到少。是否猜中按提交那一刻的口令判断。"
          >
            <div className="flex min-w-0 flex-col gap-3">
              <Reveal show={filterable}>
                <Segmented
                  label="提交的内容"
                  size="sm"
                  value={filter}
                  onChange={setFilter}
                  options={[
                    { value: "all", label: "全部" },
                    { value: "hit", label: "是口令" },
                    { value: "miss", label: "不是口令" },
                  ]}
                />
              </Reveal>
              <ResultLoad
                id={`${filter}:${rows.length === 0 ? "empty" : "rows"}`}
                place={filters.indexOf(filter)}
                load={resultOf(stats)}
              >
                {rows.length === 0 ? (
                  shown === "all" ? (
                    <EmptyNote title="还没有人提交口令" />
                  ) : (
                    <EmptyNote
                      title={
                        shown === "hit" ? "还没有人猜中" : "提交的都是口令"
                      }
                      text="换个筛选看看。"
                    />
                  )
                ) : (
                  <AttemptList
                    rows={rows}
                    max={max}
                    draw={draw}
                    code={false}
                    arriving={arriving}
                    list={list}
                    total={
                      list.state === "done"
                        ? `共 ${formatCount(rows.length)} 条`
                        : ""
                    }
                  />
                )}
              </ResultLoad>
            </div>
          </PageSection>
        </Page>
      )}
    </PageLoad>
  );
}
