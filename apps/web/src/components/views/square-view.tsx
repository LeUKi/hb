import { formatCount, MINI_PERMIT_MAX } from "@hb/contracts";
import { Bell, BellRing } from "lucide-react";
import { motion } from "motion/react";
import { useEffect } from "react";
import { cn } from "../../lib/cn";
import { durations, ease, useReducedMotionPref } from "../../lib/motion";
import {
  useSetSquareWatch,
  useSquareWatch,
  watchWords,
} from "../../lib/notices";
import {
  type SquareFilter,
  squareRecordOf,
  useSquarePages,
} from "../../lib/records";
import { useIdentity } from "../../lib/session";
import { useStillFirst } from "../../lib/still-first";
import { liftCard } from "../hongbao/card-flight";
import { HongbaoCard } from "../hongbao/hongbao-card";
import { WatchResult } from "../hongbao/watch-result";
import { useOmniboxController } from "../omnibox/use-omnibox-controller";
import { LazyListEnd, useQueryLazyList } from "../page/lazy-list";
import { EmptyNote, Page, PageHeader } from "../page/page";
import {
  Bone,
  PageLoad,
  PageSkeleton,
  queryLoad,
  ResultLoad,
  resultOf,
} from "../page/page-state";
import { useSearchChoice } from "../shell/use-search-choice";
import { useWindowInfo } from "../shell/window-info";
import { Button } from "../ui/button";
import { Segmented } from "../ui/field";
import { RollingNumber } from "../ui/morph-label";
import { Reveal, RevealInline, Swap } from "../ui/reveal";
import { radius } from "../ui/squircle";

const filters: readonly SquareFilter[] = ["all", "upcoming", "active", "ended"];

/**
 * /square 红包广场: the 红包 their senders chose to list (加入红包广场),
 * newest first, until 72 hours after they end. Anyone can browse, guests
 * included; a card opens the 红包. Signed in, the cards say which ones you
 * took part in or sent.
 */
export function SquareView() {
  const identity = useIdentity();
  if (!identity.ready) return <PageSkeleton />;
  return <Square userId={identity.user?.id ?? null} />;
}

function Square({ userId }: { userId: string | null }) {
  const { leaveTo } = useOmniboxController();
  const { compact } = useWindowInfo();
  // 全部 first: 进行中 is often empty, and one sent here to find a 红包
  // sees it even if it has just ended (07 §2).
  const [filter, setFilter] = useSearchChoice<SquareFilter>(
    "filter",
    "all",
    filters,
  );
  // The cards come up in turn as the page opens; a filter slides them.
  const opening = useStillFirst(filter);
  // Each filter's first page carries its count; only the shown list polls.
  const lists = {
    upcoming: useSquarePages("upcoming", userId, filter === "upcoming"),
    active: useSquarePages("active", userId, filter === "active"),
    ended: useSquarePages("ended", userId, filter === "ended"),
    all: useSquarePages("all", userId, filter === "all"),
  };
  const query = lists[filter];
  const countOf = (key: SquareFilter) =>
    lists[key].data?.pages[0]?.total ?? undefined;
  const items = query.data?.pages.flatMap((page) => page.items) ?? [];
  const total = query.data?.pages[0]?.total ?? items.length;
  const list = useQueryLazyList({
    hasNextPage: query.hasNextPage,
    isFetchingNextPage: query.isFetchingNextPage,
    isFetchNextPageError: query.isFetchNextPageError,
    fetchNextPage: query.fetchNextPage,
    pageCount: query.data?.pages.length ?? 0,
  });
  // Only the shown list polls: one shown again after a while reads again
  // at once, instead of showing what it had for up to its next poll.
  const { isStale, isFetching, refetch } = query;
  // biome-ignore lint/correctness/useExhaustiveDependencies: on a new filter only
  useEffect(() => {
    if (isStale && !isFetching) void refetch();
  }, [filter]);

  const filterBar = (
    <Segmented
      label="筛选"
      value={filter}
      onChange={setFilter}
      options={[
        { value: "all", label: "全部", count: countOf("all") },
        // 定时开放 before its time (scheduled-opening §7).
        {
          value: "upcoming",
          label: "即将开放",
          count: countOf("upcoming"),
        },
        { value: "active", label: "进行中", count: countOf("active") },
        // Only for 72 hours after the end (archived after): 最近.
        { value: "ended", label: "最近结束", count: countOf("ended") },
      ]}
    />
  );
  return (
    // The title and the filter stay once shown; the cards load in place.
    <PageLoad load={queryLoad(query)} frame>
      <Page width="wide">
        <PageHeader
          refreshable
          title="红包广场"
          description="发红包时选了“加入红包广场”的红包，按开放时间排列；结束 72 小时后不再列出。"
          // Right of the title (07 §2); a phone gives it its own line,
          // where four options and their counts fit (or scroll in place)
          // without widening the page.
          actions={compact ? undefined : filterBar}
        />
        {compact && filterBar}
        <SquareWatch />
        <ResultLoad
          id={`${filter}:${items.length === 0 ? "empty" : "cards"}`}
          load={resultOf(query)}
          place={filters.indexOf(filter)}
          skeleton={<CardsSkeleton />}
        >
          {items.length === 0 ? (
            <EmptyNote
              title={
                filter === "upcoming"
                  ? "现在没有即将开放的红包"
                  : filter === "active"
                    ? "现在没有进行中的红包"
                    : filter === "ended"
                      ? "最近没有结束的红包"
                      : "还没有红包"
              }
              text={
                filter === "ended"
                  ? "结束不到 72 小时的红包会列在这里。"
                  : "发红包时打开“加入红包广场”，红包就会出现在这里。"
              }
            />
          ) : (
            <>
              <ul
                className={cn(
                  "grid grid-cols-[repeat(auto-fill,minmax(15rem,1fr))] gap-3",
                  opening && "arrive-rows",
                )}
              >
                {items.map((card) => {
                  const record = squareRecordOf(card, userId);
                  return (
                    <li key={card.id}>
                      <HongbaoCard
                        activity={record.activity}
                        view={record.view}
                        mine={record.mine}
                        onOpen={(element) => {
                          liftCard(element, record);
                          void leaveTo({ to: "activity", id: card.id });
                        }}
                      />
                    </li>
                  );
                })}
              </ul>
              <LazyListEnd list={list} done={`共 ${formatCount(total)} 个`} />
            </>
          )}
        </ResultLoad>
      </Page>
    </PageLoad>
  );
}

/** Grey cards where the 红包 cards go, while a filter is read first. */
function CardsSkeleton() {
  return (
    <div
      aria-hidden="true"
      className="grid grid-cols-[repeat(auto-fill,minmax(15rem,1fr))] gap-3"
    >
      {[0, 1, 2].map((card) => (
        <Bone key={card} className="h-56 w-full" radius={radius.card} />
      ))}
    </div>
  );
}

/**
 * 有新红包时通知我 (docs/notification-design.md §3.1): 微通知 set aside for
 * the 广场, one used by each new 红包 here, until they run out. How many
 * wait is for everyone; the button for whoever is signed in.
 */
function SquareWatch() {
  // Read again on coming back: new 红包 use them up meanwhile.
  const watch = useSquareWatch(true, "back");
  const save = useSetSquareWatch();
  const mine = watch.data?.squareWatch ?? null;
  const waiting = watch.data?.waiting ?? 0;
  const reserved = mine?.reserved ?? 0;
  const busy = save.isPending ? save.variables : null;
  const set = (count: number | "more") => busy === null && save.mutate(count);
  const off = busy !== null || undefined;
  const reduced = useReducedMotionPref();
  // A tap answers in place: its words say it is on its way, then the button
  // and the sentence cross-fade, the count (raised by the same tap) grows in
  // and slides to where the new control ends, and what came of it opens on
  // its own line, as on the 红包 page.
  return (
    <Reveal show={mine !== null || waiting > 0}>
      <div className="flex flex-col gap-1 px-1">
        <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
          {mine && (
            <Swap id={mine.watching ? "on" : "off"}>
              {mine.watching ? (
                <span className="flex flex-wrap items-center gap-x-1 gap-y-1.5">
                  <span className="inline-flex items-center gap-1.5 text-sm text-ink tabular-nums">
                    <BellRing
                      aria-hidden="true"
                      className="size-4 shrink-0 text-gold-ink"
                    />
                    {reserved
                      ? watchWords.squareOn(reserved)
                      : watchWords.squareOnce}
                  </span>
                  {/* Together, on a line of their own on a phone. */}
                  <span className="flex items-center">
                    {reserved > 0 && reserved < MINI_PERMIT_MAX && (
                      <Button
                        size="xs"
                        variant="ghost"
                        aria-disabled={off}
                        onClick={() => set("more")}
                      >
                        {busy === "more"
                          ? watchWords.saving
                          : watchWords.squareMore}
                      </Button>
                    )}
                    <Button
                      size="xs"
                      variant="ghost"
                      aria-disabled={off}
                      onClick={() => set(0)}
                    >
                      {busy === 0
                        ? watchWords.releasing
                        : reserved
                          ? watchWords.release
                          : watchWords.cancel}
                    </Button>
                  </span>
                </span>
              ) : (
                <Button
                  size="sm"
                  variant="quiet"
                  aria-disabled={off}
                  onClick={() => set(1)}
                >
                  <Bell aria-hidden="true" />
                  {busy === null ? watchWords.square : watchWords.saving}
                </Button>
              )}
            </Swap>
          )}
          <RevealInline show={waiting > 0}>
            <motion.span
              layout={reduced ? false : "position"}
              transition={{ duration: durations.slide, ease }}
              className="text-sm whitespace-nowrap text-ink-3 tabular-nums"
            >
              <RollingNumber value={formatCount(waiting)} />{" "}
              {watchWords.waiting}
            </motion.span>
          </RevealInline>
        </div>
        <WatchResult save={save} off={save.variables === 0} />
      </div>
    </Reveal>
  );
}
