import type { RaiseEntry } from "@hb/contracts";
import { AnimatePresence } from "motion/react";
import { raiseRowText, useRaiseList } from "../../lib/raise";
import { clockLabel, fullTime } from "../../lib/roster-time";
import { LazyListEnd, useQueryLazyList } from "../page/lazy-list";
import { readFailed } from "../page/page-state";
import { Avatar } from "../ui/avatar";
import { PersonName } from "../ui/person";
import { ListItem, Swap } from "../ui/reveal";
import { Squircle } from "../ui/squircle";
import { RosterRetry, RosterSkeleton } from "./roster";

/**
 * 名单弹窗's 加注 (docs/raise-design.md §3.5): who added what, oldest first,
 * a new one at the end. Read as it is shown.
 */
export function RaiseList({
  activityId,
  author,
  count,
  draw,
  viewer,
}: {
  activityId: string;
  /** The sender's own id: their read has a 模糊 红包's numbers. */
  author: string | null;
  /** How many there are, as the 红包 says. */
  count: number;
  draw: boolean;
  /** The viewer's id: their own rows are marked "你". */
  viewer: string | null;
}) {
  const query = useRaiseList(activityId, author, count);
  const list = useQueryLazyList({
    hasNextPage: query.hasNextPage,
    isFetchingNextPage: query.isFetchingNextPage,
    isFetchNextPageError: query.isFetchNextPageError,
    fetchNextPage: query.fetchNextPage,
    pageCount: query.data?.pages.length ?? 0,
  });
  const state = query.data ? "rows" : readFailed(query) ? "error" : "loading";
  return (
    <Swap id={state}>
      {state === "loading" ? (
        <RosterSkeleton />
      ) : state === "error" ? (
        <RosterRetry onRetry={() => void query.refetch()} />
      ) : (
        <>
          <ol
            className="grid px-2 py-1"
            aria-busy={list.state === "loading" || undefined}
          >
            <AnimatePresence initial={false}>
              {query.data?.pages
                .flatMap((page) => page.items)
                .map((item) => (
                  <RaiseRow
                    key={item.id}
                    item={item}
                    draw={draw}
                    you={viewer !== null && item.user.id === viewer}
                  />
                ))}
            </AnimatePresence>
          </ol>
          <LazyListEnd
            list={list}
            done={`共 ${count} 笔`}
            className="min-h-0 px-6 pt-1 pb-4 text-xs"
          />
        </>
      )}
    </Swap>
  );
}

function RaiseRow({
  item,
  draw,
  you,
}: {
  item: RaiseEntry;
  draw: boolean;
  you: boolean;
}) {
  const name = item.user.name || item.user.username;
  const row = (
    <div
      title={fullTime(item.at)}
      className={`grid grid-cols-[1.25rem_1.375rem_minmax(3em,1fr)_auto] items-center gap-x-2 px-4 py-1.5 @wide/window:gap-x-2.5 ${
        you ? "bg-gold-soft" : ""
      }`}
    >
      <span className="text-right font-mono text-xs text-ink-3 tabular-nums">
        <span className="sr-only">第</span>
        {item.seq}
        <span className="sr-only">笔</span>
      </span>
      <Avatar name={name} src={item.user.avatar} size={22} />
      <span className="grid min-w-0 gap-0.5">
        <span className="flex min-w-0 items-center gap-1.5">
          <PersonName
            name={name}
            username={item.user.username}
            avatarUrl={item.user.avatar}
            className="min-w-[2.5em] text-sm text-ink"
          />
          {you && (
            <Squircle radius={7}>
              <span className="chip chip-gold h-5 shrink-0 px-1.5 text-xs">
                你
              </span>
            </Squircle>
          )}
        </span>
        <span className="text-xs text-ink-3 tabular-nums">
          {clockLabel(item.at)}
        </span>
      </span>
      <span className="text-right text-sm text-ink tabular-nums">
        {raiseRowText(item, draw)}
      </span>
    </div>
  );
  return (
    <ListItem>{you ? <Squircle radius={10}>{row}</Squircle> : row}</ListItem>
  );
}
