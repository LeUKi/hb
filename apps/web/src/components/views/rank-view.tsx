import {
  RANK_LIST_LIMIT,
  type RankBoard,
  type RankEntry,
  type RankMe,
  type RankRange,
} from "@hb/contracts";
import { Crown, Lock } from "lucide-react";
import { AnimatePresence, motion } from "motion/react";
import {
  type CSSProperties,
  type ReactNode,
  useCallback,
  useEffect,
  useRef,
  useState,
} from "react";
import { cn } from "../../lib/cn";
import { durations, ease, useReducedMotionPref } from "../../lib/motion";
import { useRankPages, useSetRankVisibility } from "../../lib/rank";
import { clockLabel } from "../../lib/roster-time";
import { type SessionUser, useIdentity } from "../../lib/session";
import { useStillFirst } from "../../lib/still-first";
import { LazyListEnd, useQueryLazyList } from "../page/lazy-list";
import { EmptyNote, Page, PageHeader, Panel } from "../page/page";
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
import { Avatar } from "../ui/avatar";
import { Segmented, Switch } from "../ui/field";
import { MorphLabel, RollingText } from "../ui/morph-label";
import { PersonName } from "../ui/person";
import { ListItem } from "../ui/reveal";
import { radius, Squircle, SquirclePlate } from "../ui/squircle";
import { StatusChip } from "../ui/status-chip";

// 排行榜 (docs/leaderboard-design.md, 07 §15): 发出 and 领到, over the
// last 7 days or everything. Anyone may look; signed in, one sees where
// they stand and chooses whether others see them.

const boards: readonly RankBoard[] = ["sent", "received"];
const ranges: readonly RankRange[] = ["week", "all"];

const descriptions: Record<RankBoard, string> = {
  sent: "按发出的金额和领取的人数一起算：分数 = √(金额 × 人数)。退回和发放失败的不算。",
  received:
    "按领到的金额和领过几位作者的红包一起算：分数 = √(金额 × 人数)。领取和中奖都算。榜上默认匿名显示。",
};

/** What the switch says, on or off (the same on /me). */
export function rankVisibilityNote(visible: boolean) {
  return visible
    ? "大家看得到你的头像和昵称。"
    : "别人看到的是“匿名”，名次和金额照常。";
}

export const rankSwitchLabel: Record<RankBoard, string> = {
  sent: "在发出榜上显示我",
  received: "在领到榜上显示我",
};

/**
 * What the score is made of: 发出 “123.94 LDC · 发给 22 人 · 3 个红包”,
 * 领到 “… · 来自 2 人 · …”.
 */
function countsOf(
  board: RankBoard,
  entry: { amount: string; people: number; activities: number },
) {
  return [
    `${entry.amount} LDC`,
    board === "sent" ? `发给 ${entry.people} 人` : `来自 ${entry.people} 人`,
    `${entry.activities} 个红包`,
  ];
}

/**
 * The parts in one line, wrapping between parts (never inside one), the “·”
 * with what follows it. `short`: a row of the list on a phone, a line each:
 * without how many 红包, which the score does not count.
 */
function Parts({
  board,
  entry,
  short = false,
}: {
  board: RankBoard;
  entry: { amount: string; people: number; activities: number };
  short?: boolean;
}) {
  return (
    <span className="flex flex-wrap gap-x-1 text-xs text-ink-3">
      {countsOf(board, entry)
        .slice(0, short ? 2 : undefined)
        .map((text, index) => (
          <span key={text} className="whitespace-nowrap">
            {index > 0 ? ` · ${text}` : text}
          </span>
        ))}
    </span>
  );
}

/** “716 分”, the unit a step smaller. */
function Score({
  value,
  className,
  arrive,
}: {
  value: string;
  className?: string;
  /** Its digits come up as it first shows. */
  arrive?: boolean;
}) {
  return (
    <span className={cn("font-semibold text-ink tabular-nums", className)}>
      <RollingText text={value} arrive={arrive} />
      <span className="ml-0.5 text-xs font-medium text-ink-3">分</span>
    </span>
  );
}

/** Where a 匿名 person's avatar would be: grey, with a lock. */
function HiddenAvatar({ size }: { size: number }) {
  return (
    <span
      aria-hidden="true"
      className="inline-grid shrink-0 place-items-center rounded-full bg-fill-2 text-ink-3"
      style={{ width: size, height: size }}
    >
      <Lock style={{ width: size * 0.4, height: size * 0.4 }} />
    </span>
  );
}

/** “大家看得到你” or “别人看到匿名”: how others see the one reading. */
function SeenAs({ visible }: { visible: boolean }) {
  return (
    <StatusChip tone={visible ? "accent" : "neutral"}>
      <MorphLabel>{visible ? "大家看得到你" : "别人看到匿名"}</MorphLabel>
    </StatusChip>
  );
}

type Face = { avatar: (size: number) => ReactNode; name: ReactNode };

/** Who a place is: oneself, someone shown, or 匿名. */
function faceOf(entry: RankEntry, user: SessionUser | null): Face {
  if (entry.me && user)
    return {
      avatar: (size) => (
        <Avatar name={user.displayName} src={user.avatarUrl} size={size} />
      ),
      name: <span className="font-medium text-accent-ink">你</span>,
    };
  if (entry.person) {
    const person = entry.person;
    return {
      avatar: (size) => (
        <Avatar name={person.displayName} src={person.avatarUrl} size={size} />
      ),
      name: (
        <PersonName
          name={person.displayName}
          username={person.username}
          avatarUrl={person.avatarUrl}
          className="text-ink"
        />
      ),
    };
  }
  return {
    avatar: (size) => <HiddenAvatar size={size} />,
    name: <span className="text-ink-3">匿名</span>,
  };
}

/** 第一名 gold with a crown, 第二名 silver, 第三名 bronze. */
const medals = ["text-gold-mark", "text-silver", "text-bronze"];
const heights = ["min-h-[12rem]", "min-h-[11rem]", "min-h-[10.5rem]"];

/** When each place comes up: the third, the second, then the first (ms). */
const risesAt = [180, 110, 40];
/** A row's turn, after the ones above it; from the sixth on, together. */
const rowRisesAt = (index: number) => Math.min(index + 1, 6) * 30;

/** For .arrive-at (styles.css): when this part comes up. */
const arriveAt = (ms: number | undefined) =>
  ({ "--arrive-at": `${ms ?? 0}ms` }) as CSSProperties;

/** The first three, side by side: the first in the middle and tallest. */
function Podium({
  entries,
  board,
  user,
  arrive,
}: {
  entries: RankEntry[];
  board: RankBoard;
  user: SessionUser | null;
  /** The page is opening: they rise in turn, their scores rolling in. */
  arrive: boolean;
}) {
  // Second on the left, third on the right.
  const order = [1, 0, 2].filter((index) => entries[index]);
  return (
    <ol className="grid grid-cols-3 items-end gap-2.5">
      {order.map((index) => {
        const entry = entries[index] as RankEntry;
        const face = faceOf(entry, user);
        const first = index === 0;
        return (
          <li
            key={entry.position}
            className={cn(
              arrive && "arrive-at",
              index === 1 && "col-start-1",
              first && "col-start-2",
              index === 2 && "col-start-3",
            )}
            style={{ gridRow: 1, ...arriveAt(risesAt[index]) }}
          >
            <Squircle radius={radius.card}>
              <div
                className={cn(
                  "panel flex flex-col items-center justify-end gap-1 px-2 pt-3 pb-3 text-center",
                  // The first stands tallest, the second a step above the third.
                  heights[index],
                  entry.me && "bg-accent-soft",
                )}
              >
                <span
                  className={cn(
                    "inline-flex items-center gap-1 text-xs font-semibold",
                    medals[index],
                  )}
                >
                  {first && (
                    <Crown
                      className="podium-crown size-3.5"
                      aria-hidden="true"
                    />
                  )}
                  第 {entry.rank} 名
                </span>
                {face.avatar(first ? 52 : 44)}
                <span className="mt-0.5 max-w-full truncate text-sm">
                  {face.name}
                </span>
                <Score
                  value={entry.score}
                  className="text-base"
                  arrive={arrive}
                />
                {/* A line each: a podium card is narrow on a phone. */}
                <span className="grid text-xs leading-snug text-ink-3">
                  {countsOf(board, entry).map((text) => (
                    <span key={text} className="whitespace-nowrap">
                      {text}
                    </span>
                  ))}
                </span>
              </div>
            </Squircle>
          </li>
        );
      })}
    </ol>
  );
}

/** A place from the fourth on: 名次, who, what the score is made of, the score. */
function Row({
  entry,
  board,
  user,
  visible,
}: {
  entry: RankEntry;
  board: RankBoard;
  user: SessionUser | null;
  visible: boolean;
}) {
  const { compact } = useWindowInfo();
  const face = faceOf(entry, user);
  const row = (
    <div
      className={cn(
        "flex items-center py-2.5",
        // The amount and the people stay on one line at 360 as well.
        compact ? "gap-2 px-1.5" : "gap-3 px-3",
        entry.me && "bg-accent-soft",
      )}
    >
      <span
        className={cn(
          "shrink-0 text-right text-sm tabular-nums",
          compact ? "w-7" : "w-8",
          entry.me ? "font-semibold text-accent-ink" : "text-ink-3",
        )}
      >
        {entry.rank}
      </span>
      {face.avatar(36)}
      <span className="grid min-w-0 flex-1 gap-0.5">
        <span className="flex min-w-0 items-center gap-2 text-base">
          <span className="min-w-0 truncate">{face.name}</span>
          {entry.me && <SeenAs visible={visible} />}
        </span>
        <Parts board={board} entry={entry} short={compact} />
      </span>
      <Score value={entry.score} className="shrink-0 text-base" />
    </div>
  );
  // One's own row is tinted: a list row's squircle (04 §8).
  return entry.me ? <Squircle radius={radius.row}>{row}</Squircle> : row;
}

/**
 * 你的排名: one's place (or 还没上榜), how others see one, and the switch
 * for this board.
 */
function MyRank({
  me,
  board,
  user,
  csrfToken,
  arrive,
}: {
  me: RankMe;
  board: RankBoard;
  user: SessionUser;
  csrfToken: string;
  /** The page is opening: one's place rolls in. */
  arrive: boolean;
}) {
  const save = useSetRankVisibility(user.id, csrfToken);
  return (
    <Panel className="grid gap-3 p-4">
      <div className="flex items-center gap-3">
        <Avatar name={user.displayName} src={user.avatarUrl} size={44} />
        <div className="grid min-w-0 flex-1 gap-0.5">
          <p className="flex flex-wrap items-center gap-x-2 gap-y-1 text-sm text-ink-3">
            <span className="whitespace-nowrap">你的排名</span>
            <SeenAs visible={me.visible} />
          </p>
          <p className="flex flex-wrap items-baseline gap-x-2">
            <span className="text-xl font-semibold text-ink tabular-nums">
              {me.rank === null ? (
                "还没上榜"
              ) : (
                <RollingText text={`第 ${me.rank} 名`} arrive={arrive} />
              )}
            </span>
            {me.rank === null && (
              <span className="text-sm text-ink-3">
                {board === "sent"
                  ? "你发的红包被领取后就会上榜。"
                  : "领到红包后就会上榜。"}
              </span>
            )}
          </p>
          {/* Under the place, not beside the score: there is no room on
              a phone for both. */}
          {me.rank !== null && <Parts board={board} entry={me} />}
        </div>
        {me.rank !== null && (
          <Score value={me.score} className="shrink-0 text-base" />
        )}
      </div>
      <div className="border-t border-line pt-3">
        <Switch
          checked={me.visible}
          onChange={(visible) => save.mutate({ board, visible })}
          label={rankSwitchLabel[board]}
          description={
            <MorphLabel fit={false}>
              {save.isError
                ? "没有保存，请稍后再试。"
                : rankVisibilityNote(me.visible)}
            </MorphLabel>
          }
        />
      </div>
    </Panel>
  );
}

/** Tells whether any of what it holds is in the window. */
function InView({
  onChange,
  children,
}: {
  /** A setState: the same one each time. */
  onChange: (inView: boolean) => void;
  children: ReactNode;
}) {
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const element = box.current;
    if (!element) return;
    const observer = new IntersectionObserver(
      ([entry]) => entry && onChange(entry.isIntersecting),
      { root: element.closest(".view-scroll") },
    );
    observer.observe(element);
    return () => observer.disconnect();
  }, [onChange]);
  return <div ref={box}>{children}</div>;
}

/**
 * One's own row, held at the bottom of the window while one's place is
 * further down (or not loaded yet); gone once the place itself is in view.
 */
function useOwnRowAway(element: HTMLElement | null, loaded: boolean) {
  const [away, setAway] = useState(true);
  useEffect(() => {
    if (!loaded || !element) {
      setAway(true);
      return;
    }
    const root = element.closest(".view-scroll");
    const observer = new IntersectionObserver(
      ([entry]) => {
        if (!entry) return;
        // Below the window: still on its way. In view or passed: home.
        setAway(
          !entry.isIntersecting &&
            entry.boundingClientRect.top >
              (entry.rootBounds?.bottom ?? window.innerHeight),
        );
      },
      { root },
    );
    observer.observe(element);
    return () => observer.disconnect();
  }, [element, loaded]);
  return away;
}

/** Bars where the places go, while a board is read first. */
function RankSkeleton() {
  return (
    <div aria-hidden="true" className="grid gap-3">
      <div className="grid grid-cols-3 items-end gap-2.5">
        <Bone className="h-36 w-full" radius={radius.card} />
        <Bone className="h-40 w-full" radius={radius.card} />
        <Bone className="h-32 w-full" radius={radius.card} />
      </div>
      <Bone className="h-64 w-full" radius={radius.card} />
    </div>
  );
}

export function RankView() {
  const identity = useIdentity();
  if (!identity.ready) return <PageSkeleton />;
  return <Rank user={identity.user} csrfToken={identity.csrfToken} />;
}

function Rank({
  user,
  csrfToken,
}: {
  user: SessionUser | null;
  csrfToken: string | null;
}) {
  const reduced = useReducedMotionPref();
  const [board, setBoard] = useSearchChoice<RankBoard>("board", "sent", boards);
  const [range, setRange] = useSearchChoice<RankRange>("range", "week", ranges);
  // As the page opens the podium and the rows rise; another board or range
  // only slides over (11-motion §3).
  const opening = useStillFirst(`${board}:${range}`);
  const query = useRankPages(board, range, user?.id ?? null);
  const list = useQueryLazyList({
    hasNextPage: query.hasNextPage,
    isFetchingNextPage: query.isFetchingNextPage,
    isFetchNextPageError: query.isFetchNextPageError,
    fetchNextPage: query.fetchNextPage,
    pageCount: query.data?.pages.length ?? 0,
  });
  const pages = query.data?.pages ?? [];
  const first = pages[0];
  // A board read again between batches can repeat a place: once each.
  const seen = new Set<number>();
  const entries = pages
    .flatMap((page) => page.items)
    .filter(
      (entry) => !seen.has(entry.position) && Boolean(seen.add(entry.position)),
    );
  const me = first?.me ?? null;
  const total = first?.total ?? 0;
  const [ownRow, setOwnRow] = useState<HTMLElement | null>(null);
  // Its own row leaves with the board before it, after the new one's is in:
  // it must not take that away.
  const keepOwnRow = useCallback((element: HTMLElement | null) => {
    if (!element) return;
    setOwnRow(element);
    return () => setOwnRow((current) => (current === element ? null : current));
  }, []);
  const ownLoaded =
    me?.position !== null &&
    me?.position !== undefined &&
    seen.has(me.position) &&
    me.position >= 3;
  const away = useOwnRowAway(ownRow, ownLoaded);
  // Taken as in view until told: the held row does not flash in at first.
  const [mineInView, setMineInView] = useState(true);
  const ownEntry: RankEntry | null =
    me && me.rank !== null && me.position !== null
      ? {
          position: me.position,
          rank: me.rank,
          person: null,
          me: true,
          score: me.score,
          amount: me.amount,
          people: me.people,
          activities: me.activities,
          claims: me.claims,
        }
      : null;
  // On the podium it is in view already; below it, held until reached. Not
  // while 你的排名 at the top says the same: it covered the list then.
  const holdOwnRow =
    ownEntry !== null &&
    ownEntry.position >= 3 &&
    away &&
    !mineInView &&
    entries.length > 0;

  return (
    // The title and the switchers stay once shown; the board loads in place.
    <PageLoad load={queryLoad(query)} frame>
      <Page>
        <PageHeader
          refreshable
          title="排行榜"
          description={descriptions[board]}
          actions={
            <Segmented
              size="sm"
              label="时间范围"
              value={range}
              onChange={setRange}
              options={[
                { value: "week", label: "近 7 天" },
                { value: "all", label: "全部" },
              ]}
            />
          }
        />
        <Segmented
          label="榜单"
          value={board}
          onChange={setBoard}
          options={[
            { value: "sent", label: "发出" },
            { value: "received", label: "领到" },
          ]}
        />
        <ResultLoad
          id={`${board}:${range}:${entries.length === 0 ? "empty" : "rows"}`}
          load={resultOf(query)}
          // Which way it slides: 领到 is right of 发出, 全部 of 近 7 天.
          place={boards.indexOf(board) * 2 + ranges.indexOf(range)}
          skeleton={<RankSkeleton />}
        >
          <div className="flex flex-col gap-3">
            {user && csrfToken && me && (
              <InView onChange={setMineInView}>
                <MyRank
                  me={me}
                  board={board}
                  user={user}
                  csrfToken={csrfToken}
                  arrive={opening}
                />
              </InView>
            )}
            {entries.length === 0 ? (
              <EmptyNote
                title={
                  range === "week" ? "近 7 天还没有人上榜" : "还没有人上榜"
                }
                text={range === "week" ? "换到“全部”看看。" : undefined}
              />
            ) : (
              <>
                <Podium
                  entries={entries.slice(0, 3)}
                  board={board}
                  user={user}
                  arrive={opening}
                />
                {entries.length > 3 && (
                  <Panel as="ul" className="flex flex-col gap-0.5 p-1.5">
                    <AnimatePresence initial={false}>
                      {entries.slice(3).map((entry, index) => (
                        <ListItem key={entry.position}>
                          {/* Only the rows of the first batch, which
                              ListItem leaves still; later ones open. */}
                          <div
                            ref={entry.me ? keepOwnRow : undefined}
                            className={
                              opening && index + 3 < (first?.items.length ?? 0)
                                ? "arrive-at"
                                : undefined
                            }
                            style={arriveAt(rowRisesAt(index))}
                          >
                            <Row
                              entry={entry}
                              board={board}
                              user={user}
                              visible={me?.visible ?? false}
                            />
                          </div>
                        </ListItem>
                      ))}
                    </AnimatePresence>
                  </Panel>
                )}
                <LazyListEnd
                  list={list}
                  done={
                    total > RANK_LIST_LIMIT
                      ? `只列前 ${RANK_LIST_LIMIT} 名`
                      : "已全部加载"
                  }
                />
              </>
            )}
          </div>
        </ResultLoad>
        <AnimatePresence>
          {holdOwnRow && ownEntry && (
            <motion.div
              key="own"
              // Clear of the home bar where the window fills the screen
              // (02 §11), as the 发红包 action bar's max() does; 12px on a
              // floating window (sweep 2026-11-21).
              // Motion alone brings it in and out: not a part of the page
              // coming up (Page's .arrive), it answers the scrolling at once.
              className="sticky bottom-[max(0.75rem,var(--safe-bottom))] z-10 animate-none"
              initial={{ opacity: 0, y: reduced ? 0 : 8 }}
              animate={{ opacity: 1, y: 0 }}
              exit={{ opacity: 0, y: reduced ? 0 : 8 }}
              transition={{ duration: reduced ? 0 : durations.fadeOut, ease }}
            >
              {/* Floating over the list: the menus' glass, opaque enough
                  that the rows beneath do not read through. */}
              <div className="relative">
                <SquirclePlate className="pop-plate" radius={radius.card} />
                <Squircle radius={radius.card}>
                  <div className="glass-pop p-1.5">
                    <Row
                      entry={ownEntry}
                      board={board}
                      user={user}
                      visible={me?.visible ?? false}
                    />
                  </div>
                </Squircle>
              </div>
            </motion.div>
          )}
        </AnimatePresence>
        {/* After one's held row: outside the first 100, it comes to rest
            at the end of the list, above this. */}
        {first && (
          <p className="-mt-3 px-1 text-center text-xs text-ink-3 @wide/window:-mt-5">
            每 5 分钟更新一次 · 更新于 {clockLabel(first.computedAt)}
          </p>
        )}
      </Page>
    </PageLoad>
  );
}
