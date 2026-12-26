import type { MyRaise } from "@hb/contracts";
import { ChevronRight, LayoutGrid, Plus } from "lucide-react";
import { AnimatePresence } from "motion/react";
import { useEffect } from "react";
import { useHistorySummary } from "../../lib/activities";
import { cn } from "../../lib/cn";
import { statusOf as plainStatusOf } from "../../lib/hongbao-text";
import { myRaiseText, raisedText, useMyRaises } from "../../lib/raise";
import {
  type JoinedRecord,
  joinedRecordOf,
  type SentRecord,
  sentCounts,
  sentRecordOf,
  useJoinedPages,
  useSentPages,
} from "../../lib/records";
import { clockLabel, openingLabel } from "../../lib/roster-time";
import { type SessionUser, useSessionUser } from "../../lib/session";
import { amountText } from "../../lib/units";
import { quantityLine, statusOf } from "../hongbao/hongbao-card";
import { JoinedRowButton } from "../hongbao/joined-row";
import { SenderLinks } from "../hongbao/sender-links";
import { useOmniboxController } from "../omnibox/use-omnibox-controller";
import { LazyListEnd, useQueryLazyList } from "../page/lazy-list";
import { EmptyNote, Page, PageHeader, Panel } from "../page/page";
import {
  PageLoad,
  queriesLoad,
  queryLoad,
  ResultLoad,
  resultOf,
} from "../page/page-state";
import { useSearchChoice } from "../shell/use-search-choice";
import { useWindowInfo } from "../shell/window-info";
import { Button } from "../ui/button";
import { Segmented } from "../ui/field";
import { MiniEnvelope } from "../ui/mini-envelope";
import { RollingText } from "../ui/morph-label";
import { ListItem, Reveal } from "../ui/reveal";
import { radius, Squircle } from "../ui/squircle";
import { StatusChip } from "../ui/status-chip";

/** 我加注的 is there once this account has added to one (§3.6). */
type Tab = "sent" | "joined" | "raised";
/** In the address as 已结束 reads; the API calls it finished. */
type SentFilter = "all" | "active" | "draft" | "ended";

/**
 * 草稿 / 进行中 / 开奖中 / 已领完 … for a 红包 this account sent. 已归档 is
 * not said here: how it ended still is, however long ago (07 §3).
 */
function sentStatus({ activity, view }: SentRecord) {
  const tag = statusOf(view, {
    draft: activity.draft,
    scheduled: activity.scheduledOpenAt !== undefined,
  });
  // 开奖中 is still running (its result is to come), as on the square.
  const ended =
    !activity.draft && Boolean(view.endReason) && view.endReason !== "settling";
  return { ...tag, ended };
}

/**
 * What is taken: "已领 1 / 3 份"; 代码判定's pool says who got something
 * and what is left, its whole named just before it (no share needed). Over,
 * what is left went back to its sender (a 🐟额 one's reads 0 by then).
 */
function sentQuantity({ activity, view, claimants }: SentRecord) {
  if (view.quantity.kind !== "pool" || claimants === undefined)
    return quantityLine(activity, view);
  if (view.ended) return `已领 ${claimants} 人`;
  return `已领 ${claimants} 人 · 还剩 ${amountText(view.quantity.left, activity.unit)}`;
}

/** Ended by the system, not by its sender or its clock: why, first. */
function systemEnd({ activity }: SentRecord) {
  if (activity.fundsStopped) return "商户余额不足，系统已结束";
  if (activity.points?.stop) return "三方积分停止发放，系统已结束";
  return null;
}

function SentRow({ record }: { record: SentRecord }) {
  const { leaveTo } = useOmniboxController();
  const { compact } = useWindowInfo();
  const { activity, view, scheduleFailure } = record;
  const status = sentStatus(record);
  const draw = activity.mode === "timed_draw";
  // A draft too: its 红包 page comes first, 继续编辑 is on it (07 §3).
  const open = () => void leaveTo({ to: "activity", id: activity.id });
  return (
    <ListItem
      className={cn(
        "flex items-center gap-2",
        compact ? "flex-wrap gap-y-0" : "pr-2",
      )}
    >
      <Squircle radius={radius.row}>
        <button
          type="button"
          onClick={open}
          className="flex min-w-0 flex-1 items-center gap-3.5 p-3 text-left transition-colors hover:bg-fill-2"
        >
          <MiniEnvelope
            ended={status.ended}
            draft={activity.draft}
            code={activity.participation === "code"}
          />
          <span className="grid min-w-0 flex-1 gap-0.5">
            <span className="flex min-w-0 items-center gap-2">
              <span className="truncate text-base font-medium text-ink">
                {activity.title}
              </span>
              <StatusChip tone={status.tone} dot>
                {status.text}
              </StatusChip>
            </span>
            <span className="truncate text-sm text-ink-2">
              {activity.rewardSummary}
              {record.raise && ` · ${raisedText(record.raise)}`}
              {!activity.draft && ` · ${sentQuantity(record)}`}
            </span>
            <span className="truncate text-xs text-ink-3">
              {activity.draft
                ? activity.scheduledOpenAt !== undefined
                  ? `${openingLabel(activity.scheduledOpenAt)} 开放`
                  : scheduleFailure
                    ? `定时开放没有成功：${scheduleFailure.reason}`
                    : "还没开放，拿到链接的人能看到"
                : view.endReason
                  ? [systemEnd(record), `${clockLabel(view.openedAt)} 开放`]
                      .filter(Boolean)
                      .join(" · ")
                  : `${clockLabel(view.openedAt)} 开放 · ${draw ? "开奖" : "截止"} ${clockLabel(view.deadlineAt)}`}
            </span>
          </span>
        </button>
      </Squircle>
      {/* Narrow windows: labelled, in a line (or two) under the 红包. */}
      <span
        className={cn(
          "flex shrink-0 items-center gap-0.5",
          compact && "basis-full flex-wrap gap-1 pb-2 pl-[4.25rem]",
        )}
      >
        <SenderLinks activity={activity} iconsOnly={!compact} inList />
      </span>
    </ListItem>
  );
}

function JoinedRow({ item }: { item: JoinedRecord }) {
  const { leaveTo } = useOmniboxController();
  return (
    <ListItem>
      <JoinedRowButton
        item={item}
        onOpen={() => void leaveTo({ to: "activity", id: item.activityId })}
      />
    </ListItem>
  );
}

/** One of one's own 加注 (docs/raise-design.md §3.6); it opens the 红包. */
function RaisedRow({ item }: { item: MyRaise }) {
  const { leaveTo } = useOmniboxController();
  const { activity } = item;
  const status = plainStatusOf({ status: activity.status, deadlineAt: null });
  return (
    <ListItem>
      <Squircle radius={radius.row}>
        <button
          type="button"
          onClick={() => void leaveTo({ to: "activity", id: activity.id })}
          className="flex w-full items-center gap-3.5 p-3 text-left transition-colors hover:bg-fill-2"
        >
          <MiniEnvelope ended={status.ended} />
          <span className="grid min-w-0 flex-1 gap-0.5">
            <span className="flex min-w-0 items-center gap-2">
              <span className="truncate text-base font-medium text-ink">
                {activity.title}
              </span>
              <StatusChip tone={status.tone} dot>
                {status.ended ? "已结束" : status.text}
              </StatusChip>
            </span>
            <span className="truncate text-sm text-ink-2 tabular-nums">
              {myRaiseText(item)}
            </span>
            <span className="truncate text-xs text-ink-3">
              {clockLabel(item.at)}
            </span>
          </span>
          <ChevronRight
            className="size-5 shrink-0 text-ink-3"
            aria-hidden="true"
          />
        </button>
      </Squircle>
    </ListItem>
  );
}

/**
 * /history 红包记录: what this account sent (drafts included; the sender's
 * pages from each row) and what it took part in (claims and sign-ups, with
 * the amount and the payment), and its own 加注. Newest first, 20 at a time.
 */
export function HistoryView() {
  const user = useSessionUser();
  if (!user) return null;
  // Keyed: another account never sees this one's lists while it loads.
  return <History key={user.id} user={user} />;
}

function History({ user }: { user: SessionUser }) {
  const { leaveTo } = useOmniboxController();
  // In the address: back from a 红包 opened here lands on the same list.
  const [chosen, setTab] = useSearchChoice<Tab>("tab", "sent", [
    "sent",
    "joined",
    "raised",
  ]);
  const [filter, setFilter] = useSearchChoice<SentFilter>("filter", "all", [
    "all",
    "active",
    "draft",
    "ended",
  ]);
  const summary = useHistorySummary(user.id);
  const raisedCount = summary.data?.raisedCount ?? 0;
  // An address for 我加注的 with none of them: 我发的.
  const tab =
    chosen === "raised" && summary.data && raisedCount === 0 ? "sent" : chosen;
  // Both are read, so either tab shows at once; only the one on screen
  // polls (sweep 2026-11-21).
  const sent = useSentPages(
    user.id,
    filter === "ended" ? "finished" : filter,
    tab === "sent",
  );
  const joined = useJoinedPages(user.id, tab === "joined");
  const raised = useMyRaises(user.id, tab === "raised");
  const query = tab === "sent" ? sent : tab === "joined" ? joined : raised;
  const list = useQueryLazyList({
    hasNextPage: query.hasNextPage,
    isFetchingNextPage: query.isFetchingNextPage,
    isFetchNextPageError: query.isFetchNextPageError,
    fetchNextPage: query.fetchNextPage,
    pageCount: query.data?.pages.length ?? 0,
    isPlaceholderData: query.isPlaceholderData,
  });
  // A tab shown again after a while reads again at once, instead of
  // showing what it had until its next poll (as the 红包广场's filters).
  const { isStale, isFetching, refetch } = query;
  // biome-ignore lint/correctness/useExhaustiveDependencies: on a new tab only
  useEffect(() => {
    if (isStale && !isFetching) void refetch();
  }, [tab]);
  const author = {
    id: user.id,
    username: user.username,
    displayName: user.displayName,
    avatarUrl: user.avatarUrl,
  };
  const sentRecords =
    sent.data?.pages.flatMap((page) =>
      page.items.map((item) => sentRecordOf(item, author)),
    ) ?? [];
  const joinedRecords =
    joined.data?.pages.flatMap((page) => page.items.map(joinedRecordOf)) ?? [];
  const raises = raised.data?.pages.flatMap((page) => page.items) ?? [];
  const counts = sentCounts(sent.data?.pages[0]?.statusCounts);
  const sentTotal = sent.data?.pages[0]?.total ?? sentRecords.length;
  const joinedTotal = joined.data?.pages[0]?.total ?? joinedRecords.length;
  const totals = summary.data;

  // What the list area shows: which list, and whether it has rows.
  const shown =
    tab === "sent"
      ? `sent:${filter}:${sentRecords.length === 0 ? "empty" : "rows"}`
      : tab === "joined"
        ? `joined:${joinedRecords.length === 0 ? "empty" : "rows"}`
        : "raised";

  return (
    // The title and the switchers stay once shown; the list loads in place.
    <PageLoad load={queriesLoad(summary, query)} frame={queryLoad(summary)}>
      <Page>
        <PageHeader
          refreshable
          title="红包记录"
          description={
            totals ? (
              <RollingText
                text={`已发 ${totals.initiatedCount} 个，发出 ${totals.sentAmount} LDC · 参与过 ${totals.participatedCount} 个，领到 ${totals.receivedAmount} LDC`}
              />
            ) : undefined
          }
        />
        <div className="flex flex-col gap-3">
          <Segmented
            label="红包记录分类"
            value={tab}
            onChange={setTab}
            options={[
              { value: "sent", label: "我发的", count: totals?.initiatedCount },
              {
                value: "joined",
                label: "我参与的",
                count: totals?.participatedCount,
              },
              ...(raisedCount > 0
                ? [
                    {
                      value: "raised" as const,
                      label: "我加注的",
                      count: raisedCount,
                    },
                  ]
                : []),
            ]}
          />
          {/* Only what this account sent has states: its own line, opening
              and closing with the tab. */}
          <Reveal show={tab === "sent" && counts.all > 0}>
            <Segmented
              size="sm"
              label="状态筛选"
              value={filter}
              onChange={setFilter}
              options={[
                { value: "all", label: "全部", count: counts.all },
                { value: "active", label: "进行中", count: counts.active },
                { value: "draft", label: "草稿", count: counts.draft },
                { value: "ended", label: "已结束", count: counts.finished },
              ]}
            />
          </Reveal>
        </div>
        <ResultLoad id={shown} load={resultOf(query)}>
          {tab === "sent" ? (
            sentRecords.length === 0 ? (
              <EmptyNote
                title={
                  counts.all === 0 ? "还没有发过红包" : "没有符合条件的红包"
                }
                text={
                  counts.all === 0
                    ? "发一个试试：填好奖励和口令，开放后把链接发到帖子里。"
                    : "换个筛选看看。"
                }
                action={
                  counts.all === 0 ? (
                    <Button
                      variant="primary"
                      onClick={() => void leaveTo({ to: "/new" })}
                    >
                      <Plus />
                      发红包
                    </Button>
                  ) : undefined
                }
              />
            ) : (
              <>
                <Panel as="ul" className="flex flex-col gap-0.5 p-1.5">
                  <AnimatePresence initial={false}>
                    {sentRecords.map((record) => (
                      <SentRow key={record.activity.id} record={record} />
                    ))}
                  </AnimatePresence>
                </Panel>
                <LazyListEnd list={list} done={`共 ${sentTotal} 个`} />
              </>
            )
          ) : tab === "raised" ? (
            <>
              <Panel as="ul" className="flex flex-col gap-0.5 p-1.5">
                <AnimatePresence initial={false}>
                  {raises.map((item) => (
                    <RaisedRow key={item.id} item={item} />
                  ))}
                </AnimatePresence>
              </Panel>
              <LazyListEnd list={list} done={`共 ${raisedCount} 笔`} />
            </>
          ) : joinedRecords.length === 0 ? (
            <EmptyNote
              title="还没有参与过红包"
              text="在首页输入口令，或打开红包作者分享的红包链接；红包广场里也有公开的红包。"
              action={
                <Button
                  variant="primary"
                  onClick={() => void leaveTo({ to: "/square" })}
                >
                  <LayoutGrid />
                  逛红包广场
                </Button>
              }
            />
          ) : (
            <>
              <Panel as="ul" className="flex flex-col gap-0.5 p-1.5">
                <AnimatePresence initial={false}>
                  {joinedRecords.map((item) => (
                    <JoinedRow key={item.key} item={item} />
                  ))}
                </AnimatePresence>
              </Panel>
              <LazyListEnd list={list} done={`共 ${joinedTotal} 个`} />
            </>
          )}
        </ResultLoad>
      </Page>
    </PageLoad>
  );
}
