import type { adminWaitingCounts } from "@hb/contracts";
import { formatCount } from "@hb/contracts";
import { type UseQueryResult, useQueryClient } from "@tanstack/react-query";
import { useMatches } from "@tanstack/react-router";
import { RotateCw, Search, X } from "lucide-react";
import { AnimatePresence, motion, useIsPresent } from "motion/react";
import {
  createContext,
  type ReactNode,
  useCallback,
  useContext,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { failureText } from "../../../lib/activities";
import { useAdminWaiting } from "../../../lib/admin";
import { sessionQueryKey } from "../../../lib/auth";
import { cn } from "../../../lib/cn";
import { durations } from "../../../lib/motion";
import { type LazyList, LazyListEnd } from "../../page/lazy-list";
import { Page, PageHeader, Panel, RefreshContext } from "../../page/page";
import {
  Bone,
  ListSkeleton,
  type Loadable,
  ResultError,
  readFailed,
  type resultOf,
} from "../../page/page-state";
import { useWriteBeforeStep } from "../../shell/use-search-choice";
import { WindowDialog } from "../../shell/window-dialog";
import { useWindowInfo } from "../../shell/window-info";
import { Button } from "../../ui/button";
import { TextInput } from "../../ui/field";
import { useArrivingRows } from "../../ui/first-show";
import { RollingText } from "../../ui/morph-label";
import { ListItem, RevealInline, Swap } from "../../ui/reveal";
import { SegmentedNav } from "../../ui/segmented";
import { radius, Squircle } from "../../ui/squircle";

// 网站管理: one header and one row of tabs over its pages, which stay while
// the pages below them change (ViewStage keeps one frame for all of /admin).
// Production's admin area is read-only except the 尝试间隔 settings; this one
// also changes 🐟额, 判定器设置 and a 代码判定红包's 停用 (07 §10).

type Tab = {
  to: string;
  label: string;
  /**
   * Under the title while this tab shows (概览 puts its own once read): one
   * short line on every tab, so the strip below stays where it is under a
   * finger as the tabs change.
   */
  description: string;
  /** Read from the server: 刷新 in the header. */
  refreshable: boolean;
  /** Whose number of things to handle the tab shows (AdminWaiting). */
  waiting?: keyof ReturnType<typeof adminWaitingCounts>;
};

const tabs: Tab[] = [
  {
    to: "/admin",
    label: "概览",
    description: "正在读取…",
    refreshable: true,
  },
  {
    to: "/admin/activities",
    label: "红包",
    description: "全站的红包，草稿也在内。",
    refreshable: true,
    waiting: "activities",
  },
  {
    to: "/admin/users",
    label: "用户",
    description: "登录过本站的人。",
    refreshable: true,
  },
  {
    to: "/admin/payments",
    label: "付款",
    description: "全站的付款，重试和查单由系统自己做。",
    refreshable: true,
    waiting: "payments",
  },
  {
    to: "/admin/balance",
    label: "🐟额",
    description: "替大家存着的🐟，和每一笔进出。",
    refreshable: true,
    waiting: "balance",
  },
  {
    to: "/admin/judge",
    label: "判定器",
    description: "代码判定红包的用量、判定器广场、后端和设置。",
    refreshable: true,
  },
  {
    to: "/admin/points",
    label: "三方积分",
    description: "大家添加的积分，在这里审核和暂停。",
    refreshable: true,
    waiting: "points",
  },
  {
    to: "/admin/roadmap",
    label: "施工",
    description: "施工页上的需求，改了马上生效。",
    refreshable: true,
  },
  {
    to: "/admin/settings",
    label: "网站设置",
    description: "保存后马上生效。",
    refreshable: false,
  },
  {
    to: "/admin/audit",
    label: "操作记录",
    description: "你在后台做过的改动。",
    refreshable: true,
  },
];

function AdminTabs() {
  const current = useMatches({
    select: (matches) => matches.at(-1)?.routeId ?? "",
  });
  const waiting = useAdminWaiting();
  const items = tabs.map((tab) => ({
    to: tab.to,
    label: tab.label,
    waiting: tab.waiting && waiting?.[tab.waiting],
  }));
  return <SegmentedNav label="管理入口" items={items} current={current} />;
}

/** What the page below tells the header: its state of reading. */
type HeaderState = {
  routeId: string;
  description?: string;
  stale: boolean;
  retrying: boolean;
};

const AdminHeaderContext = createContext<{
  register: (state: HeaderState) => void;
  /** The shown page's 刷新 and 重试 (kept current by AdminFrame). */
  actions: { current: { retry: () => void; reload: () => void } };
} | null>(null);
/** Which tab's page this is (a leaving page keeps its own). */
const AdminRouteContext = createContext("");

/**
 * 网站管理's frame, kept across its pages: the title, its line and 刷新 (the
 * shown page's), the tabs, then the page itself, which fades in over the
 * one before as it changes (each page loads in place, PageLoad area).
 */
export function AdminArea({
  routeId,
  children,
}: {
  routeId: string;
  children: ReactNode;
}) {
  const tab = tabs.find((item) => item.to === routeId) ?? tabs[0];
  const [header, setHeader] = useState<HeaderState | null>(null);
  const actions = useRef({ retry: () => {}, reload: () => {} });
  const register = useCallback(
    (next: HeaderState) =>
      setHeader((current) =>
        current &&
        current.routeId === next.routeId &&
        current.description === next.description &&
        current.stale === next.stale &&
        current.retrying === next.retrying
          ? current
          : next,
      ),
    [],
  );
  const shown = header?.routeId === routeId ? header : null;
  const context = useMemo(() => ({ register, actions }), [register]);
  const queryClient = useQueryClient();
  // The tabs' numbers come with the session: read again with the page, or a
  // list just read would hold fewer than its own tab says. 概览 has them in
  // its own read (useAdminWaiting).
  const recount = () => {
    if (routeId !== "/admin")
      void queryClient.invalidateQueries(
        { queryKey: sessionQueryKey },
        { cancelRefetch: false },
      );
  };
  return (
    <AdminHeaderContext.Provider value={context}>
      <Page width="wide">
        <div className="flex flex-col gap-4">
          {/* Until the page below has read once, 刷新 turns as it reads. */}
          <RefreshContext.Provider
            value={{
              stale: shown?.stale ?? false,
              retrying: shown ? shown.retrying : true,
              retry: () => {
                actions.current.retry();
                recount();
              },
              reload: () => {
                actions.current.reload();
                recount();
              },
            }}
          >
            <PageHeader
              title="网站管理"
              description={shown?.description ?? tab?.description}
              refreshable={tab?.refreshable}
            />
          </RefreshContext.Provider>
          <AdminTabs />
        </div>
        <Swap
          id={routeId}
          place={tabs.findIndex((item) => item.to === routeId)}
        >
          <AdminRouteContext.Provider value={routeId}>
            {children}
          </AdminRouteContext.Provider>
        </Swap>
      </Page>
    </AdminHeaderContext.Provider>
  );
}

/**
 * A 网站管理 page's content, inside its PageLoad: tells the frame's header
 * how its reading goes (and, on 概览, the line under the title).
 */
export function AdminFrame({
  description,
  children,
}: {
  description?: string;
  children: ReactNode;
}) {
  const header = useContext(AdminHeaderContext);
  const refresh = useContext(RefreshContext);
  const routeId = useContext(AdminRouteContext);
  const present = useIsPresent();
  if (header && refresh && present)
    header.actions.current = { retry: refresh.retry, reload: refresh.reload };
  const stale = refresh?.stale ?? false;
  const retrying = refresh?.retrying ?? false;
  useLayoutEffect(() => {
    if (present) header?.register({ routeId, description, stale, retrying });
  }, [header, routeId, description, stale, retrying, present]);
  return <div className="grid gap-6 @wide/window:gap-8">{children}</div>;
}

type Readable = {
  data: unknown;
  isError: boolean;
  isFetchNextPageError?: boolean;
  isFetching: boolean;
  refetch: () => Promise<{ isError: boolean }>;
};

/**
 * A list page's data: the list (its loaded pages), and the selected row's
 * detail, read again with it by 刷新.
 */
export function listLoad(
  list: Readable,
  detail?: { refetch: () => Promise<unknown> } | null,
): Loadable {
  return {
    hasData: list.data !== undefined,
    isError: readFailed(list),
    isFetching: list.isFetching,
    refetch: async () => {
      const [read] = await Promise.all([list.refetch(), detail?.refetch()]);
      return !read.isError;
    },
  };
}

/** What was typed, once typing pauses: one read per search, not per key. */
export function useSettled(value: string, delay = 300) {
  const [settled, setSettled] = useState(value);
  useEffect(() => {
    const timer = window.setTimeout(() => setSettled(value), delay);
    return () => window.clearTimeout(timer);
  }, [value, delay]);
  return settled;
}

/**
 * A list's search box, kept in the address (`?q=`): what was typed goes in
 * once typing pauses, on the same history entry, so the way back finds it;
 * and a link to this same page with another `q` fills the box. `write` is
 * the page's own navigate (replace), not called by a page that is leaving.
 */
export function useSearchText(
  address: string | undefined,
  write: (q: string | undefined) => void,
) {
  const present = useIsPresent();
  const [value, setValue] = useState(address ?? "");
  const q = useSettled(value.trim());
  // The `q` the address and the box last agreed on.
  const agreed = useRef(address ?? "");
  const writer = useRef(write);
  writer.current = write;
  useEffect(() => {
    if (!present || q === agreed.current) return;
    agreed.current = q;
    writer.current(q || undefined);
  }, [q, present]);
  useEffect(() => {
    const next = address ?? "";
    if (!present || next === agreed.current) return;
    agreed.current = next;
    setValue(next);
  }, [address, present]);
  useWriteBeforeStep(() => {
    const now = value.trim();
    if (!present || now === agreed.current) return;
    agreed.current = now;
    write(now || undefined);
  });
  return { value, onChange: setValue, q };
}

/**
 * The search box over a list: searches as you type (the server's search).
 * Its × is the site's own, a finger wide; the browser's (type="search") is
 * a few pixels of its own colour.
 */
export function SearchBox({
  value,
  onChange,
  placeholder,
  label,
  maxLength,
  className,
}: {
  value: string;
  onChange: (value: string) => void;
  placeholder: string;
  label: string;
  /** As long as the server takes. */
  maxLength: number;
  className?: string;
}) {
  const id = useId();
  return (
    <TextInput
      id={id}
      aria-label={label}
      type="search"
      // Beside 筛选 on a phone's line too; words too long for it end in ….
      className={cn(
        "min-w-0 flex-1 basis-48 [&_input]:text-ellipsis [&_input::-webkit-search-cancel-button]:hidden",
        className,
      )}
      prefix={<Search className="size-4" aria-hidden="true" />}
      suffix={
        <RevealInline show={value !== ""}>
          <button
            type="button"
            aria-label="清除搜索"
            onClick={() => {
              onChange("");
              // The × goes with the words: back to typing.
              document.getElementById(id)?.focus();
            }}
            className="-mr-2.5 grid size-9 place-items-center rounded-full text-ink-3 hover:bg-fill-2 hover:text-ink"
          >
            <X className="size-4" aria-hidden="true" />
          </button>
        </RevealInline>
      }
      placeholder={placeholder}
      maxLength={maxLength}
      value={value}
      onChange={(event) => onChange(event.target.value)}
    />
  );
}

/** A filter that came with the address (from another page): removable. */
export function FilterChip({
  label,
  onClear,
}: {
  label: ReactNode;
  onClear: () => void;
}) {
  return (
    <Squircle radius={11}>
      <span className="inline-flex h-8 min-w-0 items-center bg-accent-soft pl-3 text-sm text-accent-ink">
        <span className="truncate">{label}</span>
        {/* Pressed anywhere on the tag's end, not only on the lit spot. */}
        <button
          type="button"
          onClick={onClear}
          aria-label="清除这个筛选"
          className="group/clear grid h-8 w-9 shrink-0 place-items-center"
        >
          {/* A lit spot on the tint: in dark the raised white tint, not the
              dark --color-white's grey (sweep 2026-11-21). */}
          <span className="grid size-6 place-items-center rounded-full group-hover/clear:bg-raised/60">
            <X className="size-3.5" aria-hidden="true" />
          </span>
        </button>
      </span>
    </Squircle>
  );
}

/** A toggle that narrows a list (开奖异常, 结果不明 …). */
export function ToggleChip({
  pressed,
  onChange,
  children,
}: {
  pressed: boolean;
  onChange: (pressed: boolean) => void;
  children: ReactNode;
}) {
  return (
    <Squircle radius={11}>
      <button
        type="button"
        aria-pressed={pressed}
        onClick={() => onChange(!pressed)}
        className={cn(
          // The raised face eases in and out with its colour.
          "inline-flex h-8 items-center px-3 text-sm transition-[color,background-color,box-shadow] duration-200",
          // Segmented's raised face, but with no track under it: its
          // neighbours are bare fill-2 chips, so it takes a tenth more
          // white (white in light; about white 21% in dark, where the
          // face alone sat at the chips' own colour; sweep 2026-11-21).
          pressed
            ? "bg-[color-mix(in_srgb,var(--color-raised),#fff_10%)] font-medium text-ink raised"
            : "bg-fill-2 text-ink-2 hover:text-ink",
        )}
      >
        {children}
      </button>
    </Squircle>
  );
}

/**
 * "63 笔" once the count is known (its figure rolls); until then, nothing.
 * `over`: more than the server counts, "2,000 笔以上".
 */
export function countLine(
  total: number | undefined,
  unit: string,
  over = false,
) {
  return total === undefined ? null : (
    <RollingText text={`${formatCount(total)} ${unit}${over ? "以上" : ""}`} />
  );
}

/**
 * How many match, at the end of a list's row of tools; dimmed while it is
 * still the last filter's. Not on a phone, where it took a line of its own:
 * 筛选 has it at its foot, and the list at its end.
 */
export function ListCount({
  total,
  unit,
  over,
  busy,
}: {
  total: number | undefined;
  unit: string;
  over?: boolean;
  busy: boolean;
}) {
  const { compact } = useWindowInfo();
  return compact ? null : (
    <span
      className={cn(
        "ml-auto text-sm text-ink-3 transition-opacity",
        busy && "opacity-60",
      )}
    >
      {countLine(total, unit, over)}
    </span>
  );
}

/**
 * A row that can be chosen: the chosen one's face, or the hover's. White 80%
 * in light; in dark a step over the hover's fill-2, not the dark
 * --color-white, which came out darker than a hovered row (as ToggleChip's
 * face; sweep 2026-11-21). On that lighter face its grey words (ink-3) read
 * too faint in dark: they go a shade darker.
 */
export const rowFace = (chosen: boolean) =>
  chosen
    ? "bg-[color-mix(in_srgb,var(--color-raised),#fff_10%)]/80 [&_.text-ink-3]:text-ink-2"
    : "hover:bg-fill-2";

/**
 * A list with a detail beside it (wide windows) or over it (narrow ones,
 * in a dialog). Selecting a row shows its detail; the list stays put. The
 * rows come from the server 20 at a time (`list`).
 */
export function ListDetail<T extends { id: string }>({
  items,
  list,
  total,
  load,
  selectedId,
  onSelect,
  row,
  detail,
  empty,
  placeholder,
  unit,
  noun,
  listKey = "",
  covered = false,
  chosen,
  chosenRead,
}: {
  items: T[];
  list: LazyList;
  /** How many match, when the server said. */
  total: number | undefined;
  /**
   * The list's read (resultOf): a new filter's rows on their way keep the
   * old ones, dimmed; a list not read yet shows bars, a failed one 重试.
   */
  load: ReturnType<typeof resultOf>;
  selectedId: string | null;
  onSelect: (id: string | null) => void;
  row: (item: T, selected: boolean) => ReactNode;
  detail: (item: T) => ReactNode;
  empty: ReactNode;
  placeholder: string;
  /** What the list counts by, as its header does: 个 / 人 / 笔. */
  unit: string;
  /**
   * What one row is, for the dialog's title: 红包 / 用户 / 付款, or by the
   * row where the list holds two kinds.
   */
  noun: string | ((item: T) => string);
  /**
   * What the rows are narrowed and ordered by. Another one is another list,
   * which fades in over the last; within one, a row a poll brings or takes
   * away opens and closes in its place.
   */
  listKey?: string;
  /**
   * A dialog opened beside the detail dialog is over it: the detail waits
   * (narrow windows; sweep 2026-11-21).
   */
  covered?: boolean;
  /**
   * The chosen row read on its own (from its detail), for one that is not
   * among the rows loaded: a link from another page, or an old row found by
   * a search since cleared. Its detail opens all the same.
   */
  chosen?: T | null;
  /**
   * That read itself: until it is in, or when there is no such one (deleted,
   * a link cut short), it is said instead of nothing opening.
   */
  chosenRead?: Pick<UseQueryResult, "isError" | "error">;
}) {
  const { roomy } = useWindowInfo();
  // The first rows come up in turn (11-motion §2).
  const arriving = useArrivingRows(load.hasData);
  const selected =
    items.find((item) => item.id === selectedId) ??
    (chosen && chosen.id === selectedId ? chosen : null);
  // The compact dialog keeps showing the last item while it animates out.
  const last = useRef<T | null>(null);
  if (selected) last.current = selected;
  const dialogItem = selected ?? last.current;
  // The one in the address, neither listed nor read.
  const missing = selectedId !== null && !selected ? chosenRead : undefined;
  const unread = missing?.isError
    ? failureText(missing.error, "没有读到详情，刷新后再试一次。")
    : null;
  // Its words stay while the dialog that says it closes.
  const lastUnread = useRef<string | null>(null);
  if (unread !== null) lastUnread.current = unread;
  else if (selected) lastUnread.current = null;
  const busy = load.placeholder;
  // The rows on screen are still the last list's until the new ones are in.
  const shownKey = useRef(listKey);
  if (!busy) shownKey.current = listKey;
  const nothing = load.hasData && items.length === 0;
  // Another row's detail starts from its top.
  const pane = useRef<HTMLDivElement>(null);
  const paneId = selected?.id;
  // biome-ignore lint/correctness/useExhaustiveDependencies: as the row changes
  useLayoutEffect(() => {
    if (pane.current) pane.current.scrollTop = 0;
  }, [paneId]);
  const content = !load.hasData ? (
    load.isError ? (
      <ResultError onRetry={load.retry} />
    ) : (
      <ListSkeleton />
    )
  ) : items.length === 0 ? (
    <div className={cn("transition-opacity", busy && "opacity-60")}>
      {empty}
    </div>
  ) : (
    <Panel className="grid gap-0.5 p-1.5">
      <ul
        className={cn(
          "flex flex-col gap-0.5 transition-opacity",
          busy && "opacity-60",
          arriving,
        )}
        aria-busy={busy || list.state === "loading" || undefined}
      >
        <AnimatePresence initial={false}>
          {items.map((item) => (
            <ListItem key={item.id}>
              <Squircle radius={radius.row}>
                <button
                  type="button"
                  aria-current={item.id === selectedId ? "true" : undefined}
                  onClick={() =>
                    onSelect(item.id === selectedId ? null : item.id)
                  }
                  className={cn(
                    "press flex w-full items-center gap-3 p-3 text-left",
                    rowFace(item.id === selectedId),
                  )}
                >
                  {row(item, item.id === selectedId)}
                </button>
              </Squircle>
            </ListItem>
          ))}
        </AnimatePresence>
      </ul>
      <LazyListEnd
        list={list}
        done={
          total === undefined
            ? "已全部加载"
            : `共 ${formatCount(total)} ${unit}`
        }
      />
    </Panel>
  );

  // Bars, an error, nothing found or the rows: each fades in place.
  const shownContent = (
    <Swap
      id={
        !load.hasData
          ? load.isError
            ? "error"
            : "loading"
          : nothing
            ? "empty"
            : `rows ${shownKey.current}`
      }
    >
      {content}
    </Swap>
  );

  if (!roomy) {
    const name =
      typeof noun === "string" ? noun : dialogItem && noun(dialogItem);
    return (
      <>
        {shownContent}
        {/* One that could not be read says so here as well: over the list, it
            would come late and push the rows down. */}
        <DetailDialog
          open={selected !== null || unread !== null}
          onClose={() => onSelect(null)}
          title={name ? `${name}详情` : "详情"}
          inert={covered}
          // The row is in the address, on a phone as a step of its own.
          back="none"
        >
          {lastUnread.current !== null ? (
            <p className="text-sm text-ink-2">{lastUnread.current}</p>
          ) : (
            dialogItem && detail(dialogItem)
          )}
        </DetailDialog>
      </>
    );
  }

  // Nothing listed and nothing chosen: no pane beside it with a line about
  // pressing a row.
  const beside = !nothing || selectedId !== null;
  return (
    <div
      className={cn(
        "relative grid items-start gap-6",
        beside
          ? "grid-cols-[minmax(0,1fr)_22rem]"
          : "grid-cols-[minmax(0,1fr)]",
      )}
    >
      <div className="min-w-0">{shownContent}</div>
      <AnimatePresence initial={false} mode="popLayout">
        {beside && (
          // Sticky offsets count from the scroller's content box, which
          // already starts under the 顶栏.
          <motion.aside
            key="detail"
            aria-label="详情"
            className="sticky top-4"
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            transition={{ duration: durations.crossFade }}
          >
            {/* The panel itself scrolls, so its corners stay round; at its
                end the page goes on from there. */}
            <Squircle radius={radius.card}>
              <div
                ref={pane}
                className="panel max-h-[calc(100cqh-var(--bar-h)-2rem)] overflow-y-auto"
              >
                {/* Another row's detail fades in over the last one's. */}
                <Swap id={selected?.id ?? "none"}>
                  {selected ? (
                    <div className="grid gap-4 p-4">{detail(selected)}</div>
                  ) : (
                    <div className="grid min-h-40 place-items-center p-6 text-center">
                      <p className="text-sm text-ink-3">
                        {unread ?? (missing ? "正在读取…" : placeholder)}
                      </p>
                    </div>
                  )}
                </Swap>
              </div>
            </Squircle>
          </motion.aside>
        )}
      </AnimatePresence>
    </div>
  );
}

/**
 * A detail in a dialog: its title and × stay at the top while what is under
 * them scrolls, so a long one can be closed from anywhere in it.
 */
export function DetailDialog({
  open,
  onClose,
  title,
  inert,
  back,
  children,
}: {
  open: boolean;
  onClose: () => void;
  title: string;
  inert?: boolean;
  /** See WindowDialog. */
  back?: "layer" | "none";
  children: ReactNode;
}) {
  const titleId = useId();
  return (
    <WindowDialog
      open={open}
      onClose={onClose}
      labelledBy={titleId}
      inert={inert}
      back={back}
    >
      <div className="flex max-h-[min(42rem,85cqh)] min-h-0 flex-col">
        <header className="flex items-center justify-between gap-3 px-5 pt-4 pb-2">
          <h2 id={titleId} className="text-lg font-semibold text-ink">
            {title}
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
        </header>
        <div className="view-scroll grid min-h-0 flex-1 grid-cols-1 content-start gap-4 overflow-y-auto overscroll-contain px-5 pt-1 pb-5">
          {children}
        </div>
      </div>
    </WindowDialog>
  );
}

/**
 * A detail's own read failed: say so, with 重试 (the rest stays). `what`
 * names the part when it is not a detail (用量).
 */
export function DetailRetry({
  query,
  what = "详情",
}: {
  query: UseQueryResult<unknown>;
  what?: string;
}) {
  if (!query.isError || query.data !== undefined) return null;
  return (
    <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-sm text-ink-2">
      <span role="alert">{what}读取失败。</span>
      <Button
        size="sm"
        variant="quiet"
        className="-my-1"
        aria-disabled={query.isFetching || undefined}
        onClick={() => {
          if (!query.isFetching) void query.refetch();
        }}
      >
        <RotateCw
          className={query.isFetching ? "motion-safe:animate-spin" : undefined}
          aria-hidden="true"
        />
        {query.isFetching ? "正在读取…" : "重试"}
      </Button>
    </div>
  );
}

/**
 * The part of a detail read on its own (the list row already gave the
 * rest): grey bars while it reads, a line and 重试 if that failed.
 */
export function DetailPart<T>({
  query,
  lines = 4,
  what,
  children,
}: {
  query: UseQueryResult<T>;
  lines?: number;
  /** What failed to read, if not 详情 (DetailRetry). */
  what?: string;
  children: (data: T) => ReactNode;
}) {
  if (query.data !== undefined) return children(query.data);
  if (query.isError) return <DetailRetry query={query} what={what} />;
  return (
    <div className="grid gap-3">
      <p role="status" className="sr-only">
        正在读取…
      </p>
      {Array.from({ length: lines }, (_, index) => index).map((index) => (
        <div
          key={index}
          aria-hidden="true"
          className="grid grid-cols-[6.5rem_minmax(0,1fr)] items-center gap-3"
        >
          <Bone className="h-3 w-14" />
          <Bone className={cn("h-3", index % 2 ? "w-2/3" : "w-5/6")} />
        </div>
      ))}
    </div>
  );
}

/** Label–value rows for a detail pane (narrower than InfoList). */
export function DetailRows({
  rows,
}: {
  rows: { label: string; value: ReactNode }[];
}) {
  return (
    <dl className="grid gap-2.5 text-sm">
      {rows.map((row) => (
        <div
          key={row.label}
          className="grid grid-cols-[6.5rem_minmax(0,1fr)] gap-3"
        >
          <dt className="text-ink-3">{row.label}</dt>
          <dd className="min-w-0 text-ink [overflow-wrap:anywhere]">
            {row.value}
          </dd>
        </div>
      ))}
    </dl>
  );
}
