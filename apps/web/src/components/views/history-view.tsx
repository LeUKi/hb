import type { MyRaise } from "@hb/contracts";
import { formatCount } from "@hb/contracts";
import { LayoutGrid, Plus } from "lucide-react";
import { AnimatePresence } from "motion/react";
import { useEffect, useRef, useState } from "react";
import { joinedCountOf, useHistorySummary } from "../../lib/activities";
import { activityPath } from "../../lib/activity-route";
import { cn } from "../../lib/cn";
import { statusOf as plainStatusOf } from "../../lib/hongbao-text";
import { myRaiseText, useMyRaises } from "../../lib/raise";
import {
  type JoinedRecord,
  joinedRecordOf,
  listCounts,
  sentRecordOf,
  useJoinedPages,
  useSentPages,
} from "../../lib/records";
import { type SessionUser, useSessionUser } from "../../lib/session";
import { amountText, minorOf } from "../../lib/units";
import { JoinedRowButton } from "../hongbao/joined-row";
import { SentRow } from "../hongbao/sent-row";
import { useOmniboxController } from "../omnibox/use-omnibox-controller";
import { LazyListEnd, useQueryLazyList } from "../page/lazy-list";
import { ListSearch } from "../page/list-search";
import { MoneyRow } from "../page/money-row";
import { EmptyNote, Page, PageHeader, Panel } from "../page/page";
import {
  PageLoad,
  queriesLoad,
  queryLoad,
  ResultLoad,
  resultOf,
} from "../page/page-state";
import { useSearchChoice } from "../shell/use-search-choice";
import { useSearchText } from "../shell/use-search-text";
import { Button } from "../ui/button";
import { Segmented } from "../ui/field";
import { useArrivingRows } from "../ui/first-show";
import { Fish } from "../ui/fish";
import { MiniEnvelope } from "../ui/mini-envelope";
import { RollingText } from "../ui/morph-label";
import { ListItem, Reveal } from "../ui/reveal";
import { Term } from "../ui/term";

/** 我加注的 is there once this account has added to one (§3.6). */
const tabs = ["sent", "joined", "raised"] as const;
type Tab = (typeof tabs)[number];
/**
 * One in the address for both lists: 已结束 as it reads (the API calls it
 * finished), 还没到账 as waiting. One that a list has not is its 全部.
 */
const states = ["all", "active", "draft", "ended", "waiting"] as const;
type Filter = (typeof states)[number];
type SentFilter = Exclude<Filter, "waiting">;
type JoinedFilter = Exclude<Filter, "draft">;

const asked = <F extends string>(filter: F) =>
  filter === "ended" ? ("finished" as const) : (filter as Exclude<F, "ended">);

/** What a list is read by; off screen, what it last was: not read anew. */
function useWhileShown<T extends string>(value: T, shown: boolean) {
  const [last, setLast] = useState(value);
  if (shown && last !== value) setLast(value);
  return shown ? value : last;
}

/** Past one batch, looking through a list takes a search. */
const SEARCH_ABOVE = 20;
/** As long as the server takes: a link's emoji are twelve letters each. */
const SEARCH_MAX = 500;

function JoinedRow({ item }: { item: JoinedRecord }) {
  const { leaveTo } = useOmniboxController();
  return (
    <ListItem>
      <JoinedRowButton
        item={item}
        href={activityPath(item.activityId)}
        onOpen={() => void leaveTo({ to: "activity", id: item.activityId })}
      />
    </ListItem>
  );
}

/** One of one's own 加注 (raise-design §3.6): the 红包, what was added, its 🐟. */
function RaisedRow({ item }: { item: MyRaise }) {
  const { leaveTo } = useOmniboxController();
  const { activity } = item;
  const { ended } = plainStatusOf({
    status: activity.status,
    deadlineAt: null,
  });
  return (
    <MoneyRow
      lead={
        <MiniEnvelope
          ended={ended}
          code={activity.participationMode === "code"}
        />
      }
      title={activity.title}
      line={myRaiseText(item)}
      at={item.at}
      amount={<Fish minor={minorOf(item.amount) ?? 0} />}
      status={
        ended
          ? { text: "已结束", tone: "neutral" }
          : { text: "进行中", tone: "success" }
      }
      href={activityPath(activity.id)}
      onGo={() => void leaveTo({ to: "activity", id: activity.id })}
    />
  );
}

function NothingFound({ filtered }: { filtered: boolean }) {
  return (
    <EmptyNote
      title="没有找到相关的红包"
      text={filtered ? "换个词，或者换个筛选看看。" : "换个词再搜。"}
    />
  );
}

/**
 * /history 红包记录: what this account sent (drafts included; the sender's
 * pages from each row) and what it took part in (claims, sign-ups and the
 * 代码判定 ones it played, with the amount and the payment), and its own
 * 加注. Newest first, 20 at a time.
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
  const [asking, setTab] = useSearchChoice<Tab | "">("tab", "", tabs);
  const [filter, setFilter] = useSearchChoice<Filter>("filter", "all", states);
  const summary = useHistorySummary(user.id);
  // With none in the address: 我发的, but 我参与的 for who has only taken
  // part. Settled as the counts arrive, once: it does not move by itself.
  const [home, setHome] = useState<Tab | null>(null);
  if (home === null && summary.data)
    setHome(
      summary.data.initiatedCount === 0 && joinedCountOf(summary.data) > 0
        ? "joined"
        : "sent",
    );
  const chosen = asking || home || "sent";
  const raisedCount = summary.data?.raisedCount ?? 0;
  // An address for 我加注的 with none of them: 我发的.
  const tab =
    chosen === "raised" && summary.data && raisedCount === 0 ? "sent" : chosen;
  // The filter and the search as they close over 我加注的: still the last
  // list's.
  const lined = useWhileShown(tab, tab !== "raised");
  const search = useSearchText("q", SEARCH_MAX);
  const sentSearch = useWhileShown(search.q, tab === "sent");
  const joinedSearch = useWhileShown(search.q, tab === "joined");
  const sentFilter = useWhileShown<SentFilter>(
    filter === "waiting" ? "all" : filter,
    tab === "sent",
  );
  const joinedFilter = useWhileShown<JoinedFilter>(
    filter === "draft" ? "all" : filter,
    tab === "joined",
  );
  // Both are read, so either tab shows at once; only the one on screen
  // polls (sweep 2026-11-21).
  const sent = useSentPages(
    user.id,
    asked(sentFilter),
    tab === "sent",
    sentSearch,
  );
  const joined = useJoinedPages(
    user.id,
    asked(joinedFilter),
    tab === "joined",
    joinedSearch,
  );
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
  const sentCounts = listCounts(sent.data?.pages[0]?.statusCounts);
  const joinedCounts = listCounts(joined.data?.pages[0]?.statusCounts);
  const sentTotal = sent.data?.pages[0]?.total ?? sentRecords.length;
  const joinedTotal = joined.data?.pages[0]?.total ?? joinedRecords.length;
  const totals = summary.data;
  const joinedCount = totals && joinedCountOf(totals);
  const moved =
    Number(totals?.sentAmount) > 0 || Number(totals?.receivedAmount) > 0;
  // 还没到账 is offered while something is, and stays while it is chosen:
  // then its list, which is read again as rewards arrive, has the number.
  const waitingCount =
    joinedFilter === "waiting" &&
    !joinedSearch &&
    joined.data &&
    !joined.isPlaceholderData
      ? joinedTotal
      : (totals?.pendingCount ?? 0);

  // 还没到账 N is the summary's, the rows are the list's: one that came
  // through since the list's last read has the numbers read again, and one
  // settled, now in the sums.
  const onTheWay = joinedRecords.filter(
    ({ payment }) =>
      payment && payment.status !== "confirmed" && payment.status !== "failed",
  ).length;
  const unsettled = joinedRecords.filter((record) => record.unsettled).length;
  const joinedRead =
    joined.data && !joined.isPlaceholderData ? joined.dataUpdatedAt : 0;
  const refetchSummary = summary.refetch;
  const lastRead = useRef({ list: "", onTheWay: 0, unsettled: 0 });
  useEffect(() => {
    if (joinedRead === 0) return;
    const listed = `${joinedFilter}:${joinedSearch}`;
    const before = lastRead.current;
    lastRead.current = { list: listed, onTheWay, unsettled };
    if (
      before.list === listed &&
      (onTheWay < before.onTheWay || unsettled < before.unsettled)
    )
      void refetchSummary({ cancelRefetch: false });
  }, [
    joinedRead,
    joinedFilter,
    joinedSearch,
    onTheWay,
    unsettled,
    refetchSummary,
  ]);

  // What the list area shows: which list, and whether it has rows.
  const shown =
    tab === "sent"
      ? `sent:${sentFilter}:${sentSearch}:${sentRecords.length === 0 ? "empty" : "rows"}`
      : tab === "joined"
        ? `joined:${joinedFilter}:${joinedSearch}:${joinedRecords.length === 0 ? "empty" : "rows"}`
        : "raised";
  const place =
    10 * tabs.indexOf(tab) +
    states.indexOf(tab === "sent" ? sentFilter : joinedFilter);
  // The first rows come up in turn; another tab's slide in (11-motion §2, §3).
  const arriving = useArrivingRows(query.data !== undefined);

  return (
    // The title and the switchers stay once shown; the list loads in place.
    <PageLoad load={queriesLoad(summary, query)} frame={queryLoad(summary)}>
      <Page>
        <PageHeader
          refreshable
          title="红包记录"
          description={
            // The counts are the tabs'; nothing yet, nothing to add up.
            totals && moved ? (
              <>
                <span className="inline-block">
                  <Term term="发出合计">发出</Term>{" "}
                  <RollingText text={amountText(totals.sentAmount)} />
                </span>
                {" · "}
                <span className="inline-block">
                  <Term term="领到合计">领到</Term>{" "}
                  <RollingText text={amountText(totals.receivedAmount)} />
                </span>
              </>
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
                count: joinedCount,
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
          {/* 我加注的 has no states: the line opens and closes with the tab. */}
          <Reveal
            show={
              tab === "sent"
                ? (totals?.initiatedCount ?? 0) > 0
                : tab === "joined" && (joinedCount ?? 0) > 0
            }
          >
            {lined === "joined" ? (
              <Segmented<JoinedFilter>
                size="sm"
                label="状态筛选"
                value={joinedFilter}
                onChange={setFilter}
                options={[
                  { value: "all", label: "全部", count: joinedCounts.all },
                  {
                    value: "active",
                    label: "进行中",
                    count: joinedCounts.active,
                  },
                  {
                    value: "ended",
                    label: "已结束",
                    count: joinedCounts.finished,
                  },
                  ...(waitingCount > 0 || joinedFilter === "waiting"
                    ? [
                        {
                          value: "waiting" as const,
                          label: "还没到账",
                          // Of them all, not of what a search found.
                          count: joinedSearch ? undefined : waitingCount,
                        },
                      ]
                    : []),
                ]}
              />
            ) : (
              <Segmented<SentFilter>
                size="sm"
                label="状态筛选"
                value={sentFilter}
                onChange={setFilter}
                options={[
                  { value: "all", label: "全部", count: sentCounts.all },
                  {
                    value: "active",
                    label: "进行中",
                    count: sentCounts.active,
                  },
                  { value: "draft", label: "草稿", count: sentCounts.draft },
                  {
                    value: "ended",
                    label: "已结束",
                    count: sentCounts.finished,
                  },
                ]}
              />
            )}
          </Reveal>
          <Reveal
            show={
              tab !== "raised" &&
              (search.came ||
                ((tab === "sent" ? totals?.initiatedCount : joinedCount) ?? 0) >
                  SEARCH_ABOVE)
            }
          >
            <ListSearch
              search={search}
              label="搜索红包记录"
              placeholder={
                lined === "joined"
                  ? "搜索标题、红包作者或红包链接"
                  : "搜索标题或红包链接"
              }
              found={
                query.data && !query.isPlaceholderData
                  ? tab === "sent"
                    ? sentTotal
                    : joinedTotal
                  : null
              }
            />
          </Reveal>
        </div>
        <ResultLoad id={shown} place={place} load={resultOf(query)}>
          {tab === "sent" ? (
            sentRecords.length === 0 && sentSearch ? (
              <NothingFound filtered={sentFilter !== "all"} />
            ) : sentRecords.length === 0 ? (
              <EmptyNote
                title={
                  sentCounts.all === 0 ? "还没有发过红包" : "没有符合条件的红包"
                }
                text={
                  sentCounts.all === 0
                    ? "发一个试试：填好奖励和口令，开放后把链接发到帖子里。"
                    : "换个筛选看看。"
                }
                action={
                  sentCounts.all === 0 ? (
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
                <Panel
                  as="ul"
                  className={cn("flex flex-col gap-0.5 p-1.5", arriving)}
                >
                  <AnimatePresence initial={false}>
                    {sentRecords.map((record) => (
                      <SentRow key={record.activity.id} record={record} />
                    ))}
                  </AnimatePresence>
                </Panel>
                <LazyListEnd
                  // A search always says how many it found.
                  list={sentSearch ? { ...list, paged: true } : list}
                  done={`${sentSearch ? "找到" : "共"} ${formatCount(sentTotal)} 个`}
                />
              </>
            )
          ) : tab === "raised" ? (
            <>
              <Panel
                as="ul"
                className={cn("flex flex-col gap-0.5 p-1.5", arriving)}
              >
                <AnimatePresence initial={false}>
                  {raises.map((item) => (
                    <RaisedRow key={item.id} item={item} />
                  ))}
                </AnimatePresence>
              </Panel>
              <LazyListEnd
                list={list}
                done={`共 ${formatCount(raisedCount)} 笔`}
              />
            </>
          ) : joinedRecords.length === 0 && joinedSearch ? (
            <NothingFound filtered={joinedFilter !== "all"} />
          ) : joinedRecords.length === 0 && joinedCounts.all > 0 ? (
            <EmptyNote
              title={
                joinedFilter === "waiting" ? "都已到账" : "没有符合条件的红包"
              }
              text="换个筛选看看。"
            />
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
              <Panel
                as="ul"
                className={cn("flex flex-col gap-0.5 p-1.5", arriving)}
              >
                <AnimatePresence initial={false}>
                  {joinedRecords.map((item) => (
                    <JoinedRow key={item.key} item={item} />
                  ))}
                </AnimatePresence>
              </Panel>
              <LazyListEnd
                list={joinedSearch ? { ...list, paged: true } : list}
                done={`${joinedSearch ? "找到" : "共"} ${formatCount(joinedTotal)} 个`}
              />
            </>
          )}
        </ResultLoad>
      </Page>
    </PageLoad>
  );
}
