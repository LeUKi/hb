import type { RaiseEntry } from "@hb/contracts";
import { formatCount } from "@hb/contracts";
import { Plus, X } from "lucide-react";
import { AnimatePresence } from "motion/react";
import { cn } from "../../lib/cn";
import { raiseListWords, raiseRowText, useRaiseList } from "../../lib/raise";
import { clockLabel, fullTime } from "../../lib/roster-time";
import { LazyListEnd, useQueryLazyList } from "../page/lazy-list";
import { readFailed } from "../page/page-state";
import { PanelDialog } from "../shell/panel-dialog";
import { Avatar } from "../ui/avatar";
import { Button } from "../ui/button";
import { useArrivingRows } from "../ui/first-show";
import { PersonName } from "../ui/person";
import { ListItem, Swap } from "../ui/reveal";
import { Squircle } from "../ui/squircle";
import { PanelWait } from "./panel-wait";
import { useRaiseAccess } from "./raise-entry";
import { RosterRetry, RosterSkeleton } from "./roster";
import type { HongbaoData } from "./use-hongbao";
import { useHongbaoPageData } from "./use-hongbao-data";

/**
 * 加注名单 (docs/raise-design.md §3.5): a dialog of its own, opened from
 * its entry beside the 名单入口; the 名单弹窗 is only who took part. Focus
 * returns to the entry.
 */
export function RaiseListDialog() {
  return (
    <PanelDialog
      panel="raises"
      triggerId="raise-list-entry"
      labelledBy="raise-list-title"
    >
      {(activityId, close) => (
        <RaiseListBody activityId={activityId} onClose={close} />
      )}
    </PanelDialog>
  );
}

function RaiseListBody({
  activityId,
  onClose,
}: {
  activityId: string;
  onClose: () => void;
}) {
  const page = useHongbaoPageData(activityId);
  if (!page.data)
    return (
      <PanelWait
        titleId="raise-list-title"
        title="加注名单"
        page={page}
        onClose={onClose}
      />
    );
  return (
    <RaiseListContent
      data={page.data}
      viewer={page.identity.user?.id ?? null}
      onClose={onClose}
    />
  );
}

/**
 * The 红包 named as the 名单弹窗 names it, how many 加注 and how much, and
 * on that line's end 加注 itself: the 加注 window opens over this one.
 */
function RaiseListContent({
  data,
  viewer,
  onClose,
}: {
  data: Pick<HongbaoData, "activity" | "author">;
  viewer: string | null;
  onClose: () => void;
}) {
  const { activity } = data;
  const { raise } = activity;
  const access = useRaiseAccess(activity, data.author);
  const count = raise?.count ?? 0;
  const words = raise
    ? raiseListWords(raise)
    : { title: "加注名单", meta: "还没有人加注" };
  const author = activity.author.displayName;
  return (
    <>
      <header className="grid gap-1 px-5 pt-4 pb-3">
        <div className="flex items-center justify-between gap-3">
          <h2 id="raise-list-title" className="text-lg font-semibold text-ink">
            {words.title}
          </h2>
          <Button
            variant="ghost"
            size="icon-sm"
            aria-label="关闭"
            className="-mr-2 shrink-0"
            onClick={onClose}
          >
            <X />
          </Button>
        </div>
        <p className="flex min-w-0 items-center gap-1.5 text-sm text-ink-2">
          <Avatar name={author} src={activity.author.avatarUrl} size={18} />
          <span className="truncate">
            {author}的红包 · {activity.title}
          </span>
        </p>
        <div className="flex min-h-8 items-center justify-between gap-3">
          <p className="text-xs text-ink-3">{words.meta}</p>
          {access.mayRaise && (
            <Button
              id="raise-list-add"
              size="xs"
              className="-mr-1 shrink-0"
              aria-haspopup="dialog"
              onClick={access.open}
            >
              <Plus />
              加注
            </Button>
          )}
        </div>
      </header>
      {/* The list's own scroller: its end row is watched in it. */}
      <div className="view-scroll relative min-h-0 flex-1 overflow-y-auto overscroll-contain">
        {count > 0 ? (
          <RaiseList
            activityId={activity.id}
            author={data.author ? viewer : null}
            count={count}
            draw={activity.mode === "timed_draw"}
            viewer={viewer}
          />
        ) : (
          <p className="px-6 pt-6 pb-8 text-center text-sm text-ink-3">
            还没有人加注
          </p>
        )}
      </div>
    </>
  );
}

/**
 * 加注名单's rows (§3.5): who added what, oldest first, a new one at the
 * end. Read as it is shown.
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
  const arriving = useArrivingRows(query.data !== undefined);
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
            className={cn("grid px-2 py-1", arriving)}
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
            done={`共 ${formatCount(count)} 笔`}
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
