import {
  ROADMAP_LIMITS,
  type RoadmapAdminAction,
  type RoadmapItem,
  type RoadmapStatus,
} from "@hb/contracts";
import { useNavigate, useRouter } from "@tanstack/react-router";
import {
  Fragment,
  type ReactNode,
  useEffect,
  useId,
  useRef,
  useState,
} from "react";
import { refused } from "../../../lib/activities";
import { cn } from "../../../lib/cn";
import {
  type RoadmapSort,
  useAdminRoadmap,
  useAdminRoadmapAct,
  useAdminRoadmapCreate,
  useAdminRoadmapItem,
  useAdminRoadmapSimilar,
} from "../../../lib/roadmap";
import { agoLabel, clockLabel, fullTime } from "../../../lib/roster-time";
import type { AdminSearch } from "../../../router";
import { counter } from "../../hongbao-form/fields";
import { useQueryLazyList } from "../../page/lazy-list";
import { EmptyNote, Panel } from "../../page/page";
import { Bone, PageLoad, resultOf } from "../../page/page-state";
import { ConfirmDialog } from "../../shell/confirm-dialog";
import { useSearchStep } from "../../shell/use-search-choice";
import { StacksDialogs } from "../../shell/window-dialog";
import { detailCoversNow, useWindowInfo } from "../../shell/window-info";
import { Button } from "../../ui/button";
import { MoreLink } from "../../ui/button-link";
import {
  ChoiceCards,
  Field,
  Segmented,
  TextArea,
  TextInput,
} from "../../ui/field";
import { Reveal, RevealInline } from "../../ui/reveal";
import { type ChipTone, StatusChip } from "../../ui/status-chip";
import {
  AdminFrame,
  DetailRetry,
  DetailRows,
  ListDetail,
  listLoad,
  SearchBox,
  useSearchText,
  useSettled,
} from "./admin-frame";
import { UserLink } from "./admin-links";

// 网站管理 · 施工 (docs/roadmap-design.md §4): the 站长 runs 施工中 here —
// 开工, 写一句进展, 完成, 不做, 合并, 退回, 改, 隐藏 — each kept in 操作记录.
// A list with the chosen one's detail beside it (07 §10), its moves there.
// Those moved to another status stay in the list they were chosen from, each
// with its new status, until that list is changed or read again by 刷新.

const statuses = ["request", "building", "done", "declined"] as const;

const statusText: Record<RoadmapStatus, string> = {
  request: "功能请求",
  building: "施工中",
  done: "已完成",
  declined: "不做",
};

const statusTone: Record<RoadmapStatus, ChipTone> = {
  request: "neutral",
  building: "gold",
  done: "success",
  declined: "neutral",
};

const emptyText: Record<RoadmapStatus, { title: string; text: string }> = {
  request: {
    title: "还没有功能请求",
    text: "大家在施工页提的需求会出现在这里，也可以自己新建一个。",
  },
  building: {
    title: "现在没有在施工的",
    text: "在功能请求里选一个开工，或者直接新建一个。",
  },
  done: {
    title: "还没有已完成的",
    text: "施工中的做完以后，在详情里点“完成”。",
  },
  declined: {
    title: "还没有不做的",
    text: "不打算做的写上原因，提的人会在施工页看到。",
  },
};

type Note = { id: string; text: string };

type Ask = "note" | "decline" | "merge" | "edit";

type Asking =
  | { kind: Ask; item: RoadmapItem }
  | { kind: "noteEdit" | "noteDelete"; item: RoadmapItem; note: Note }
  | { kind: "create" }
  | null;

/** A button in the detail: done at once, or asking first. */
type Move = { label: string; primary?: boolean } & (
  | { action: RoadmapAdminAction; what: string }
  | { ask: Ask }
);

/** What one can do to it, as its status allows. */
function movesOf(item: RoadmapItem): Move[] {
  const edit: Move = { label: "改", ask: "edit" };
  const hide: Move = item.hidden
    ? { label: "取消隐藏", action: { action: "unhide" }, what: "取消隐藏" }
    : { label: "隐藏", action: { action: "hide" }, what: "隐藏" };
  switch (item.status) {
    case "request":
      return [
        {
          label: "开工",
          action: { action: "start" },
          what: "开工",
          primary: true,
        },
        { label: "不做", ask: "decline" },
        { label: "标为重复…", ask: "merge" },
        edit,
        hide,
      ];
    case "building":
      return [
        { label: "写一句进展", ask: "note", primary: true },
        { label: "完成", action: { action: "done" }, what: "标为已完成" },
        { label: "不做", ask: "decline" },
        {
          label: "退回功能请求",
          action: { action: "back" },
          what: "退回功能请求",
        },
        edit,
        hide,
      ];
    case "done":
      return [
        {
          label: "撤回到施工中",
          action: { action: "back" },
          what: "撤回到施工中",
        },
        edit,
        hide,
      ];
    default:
      return [
        {
          label: "恢复成功能请求",
          action: { action: "back" },
          what: "恢复成功能请求",
        },
        edit,
        hide,
      ];
  }
}

const failed = (what: string, failure: unknown) =>
  refused(failure)
    ? failure.message
    : `${what}没有完成：网络或服务出了问题。可以再试一次。`;

const whoOf = (item: RoadmapItem) =>
  item.byOwner ? "站长" : `@${item.author.username}`;

/** When it came to where it is: 3 天前, 3 天前开工, 3 天前完成. */
function whenOf(item: RoadmapItem) {
  const [at, what] =
    item.status === "done" && item.doneAt
      ? [item.doneAt, "完成"]
      : item.status === "building" && item.startedAt
        ? [item.startedAt, "开工"]
        : [item.createdAt, ""];
  return `${agoLabel(Date.parse(at), Date.now(), { days: true })}${what}`;
}

/**
 * A row: the title, who asked, its votes and when (§4). `moved`: it is no
 * longer of this list, and says where it is now.
 */
function RowBody({ item, moved }: { item: RoadmapItem; moved: boolean }) {
  return (
    <span
      className={cn("grid min-w-0 flex-1 gap-0.5", item.hidden && "opacity-60")}
    >
      <span className="flex min-w-0 items-center gap-2">
        <span className="truncate text-base font-medium text-ink">
          {item.title}
        </span>
        <RevealInline show={moved}>
          <StatusChip tone={statusTone[item.status]}>
            {statusText[item.status]}
          </StatusChip>
        </RevealInline>
        {item.hidden && <StatusChip>隐藏</StatusChip>}
      </span>
      <span className="truncate text-xs text-ink-3">
        {whoOf(item)} · {item.votes} 赞 · {whenOf(item)}
      </span>
    </span>
  );
}

/** Its 进展, the newest first, each to be put right or taken away. */
function Notes({
  notes,
  busy,
  onEdit,
  onDelete,
}: {
  notes: { id: string; text: string; at: string }[];
  busy: boolean;
  onEdit: (note: Note) => void;
  onDelete: (note: Note) => void;
}) {
  return (
    <div className="grid gap-1.5">
      <h3 className="text-sm text-ink-3">进展</h3>
      <ol className="grid gap-3">
        {notes.map((note) => (
          <li key={note.id} className="grid gap-0.5">
            <p className="text-sm text-ink [overflow-wrap:anywhere]">
              {note.text}
            </p>
            <div className="flex items-center gap-1 text-xs text-ink-3">
              <time
                className="me-auto"
                dateTime={note.at}
                title={fullTime(Date.parse(note.at))}
              >
                {agoLabel(Date.parse(note.at), Date.now(), { days: true })}
              </time>
              <Button
                size="xs"
                variant="quiet"
                aria-haspopup="dialog"
                aria-label={`改这句进展：${note.text}`}
                aria-disabled={busy || undefined}
                onClick={() => {
                  if (!busy) onEdit(note);
                }}
              >
                改
              </Button>
              <Button
                size="xs"
                variant="quiet"
                aria-haspopup="dialog"
                aria-label={`删掉这句进展：${note.text}`}
                aria-disabled={busy || undefined}
                onClick={() => {
                  if (!busy) onDelete(note);
                }}
              >
                删掉
              </Button>
            </div>
          </li>
        ))}
      </ol>
    </div>
  );
}

/**
 * The chosen one: what it is, then its moves, a move's failure under them,
 * and its 进展 last: read on its own, it comes later and moves nothing.
 */
function Detail({
  item,
  error,
  elsewhere,
  notes,
  children,
}: {
  item: RoadmapItem;
  error: string | null;
  /** It is of another list than the one shown: the way there. */
  elsewhere: (() => void) | null;
  notes: ReactNode;
  children: ReactNode;
}) {
  const navigate = useNavigate();
  return (
    <div className="flex flex-col gap-4">
      <div className="grid gap-1.5">
        <p className="text-base font-semibold text-ink [overflow-wrap:anywhere]">
          {item.title}
        </p>
        <p className="flex flex-wrap items-center gap-2 text-xs text-ink-3">
          <StatusChip tone={statusTone[item.status]}>
            {statusText[item.status]}
          </StatusChip>
          {item.hidden ? (
            "隐藏中，施工页上看不到"
          ) : (
            <MoreLink
              className="-my-1"
              href={`/roadmap?item=${item.id}`}
              onGo={() =>
                void navigate({ to: "/roadmap", search: { item: item.id } })
              }
            >
              在施工页看
            </MoreLink>
          )}
          {elsewhere && (
            <Button size="xs" variant="quiet" onClick={elsewhere}>
              去“{statusText[item.status]}”里看
            </Button>
          )}
        </p>
      </div>
      {item.detail && (
        <p className="text-sm whitespace-pre-wrap text-ink-2 [overflow-wrap:anywhere]">
          {item.detail}
        </p>
      )}
      <DetailRows
        rows={[
          {
            label: "提的人",
            value: item.byOwner ? (
              "站长"
            ) : (
              <UserLink id={item.authorId} name={whoOf(item)} />
            ),
          },
          { label: "赞", value: `${item.votes} 个` },
          { label: "提出", value: clockLabel(Date.parse(item.createdAt)) },
          ...(item.startedAt
            ? [{ label: "开工", value: clockLabel(Date.parse(item.startedAt)) }]
            : []),
          ...(item.doneAt
            ? [{ label: "完成", value: clockLabel(Date.parse(item.doneAt)) }]
            : []),
          ...(item.reason ? [{ label: "不做的原因", value: item.reason }] : []),
        ]}
      />
      <div className="flex flex-wrap gap-2">{children}</div>
      <Reveal show={Boolean(error)}>
        <p role="alert" className="text-sm text-danger">
          {error}
        </p>
      </Reveal>
      {notes}
    </div>
  );
}

/**
 * A question with fields (写一句进展, 不做, 改, 新建): Enter in a field
 * answers it; 返回 first, the answer last, 再试一次 after a failure.
 */
function AskDialog({
  open,
  title,
  text,
  busy,
  error,
  confirm,
  danger = false,
  onConfirm,
  onClose,
  children,
}: {
  open: boolean;
  title: string;
  text: string;
  busy: boolean;
  error: string | null;
  /** The answering button; none when each row picks (标为重复). */
  confirm?: string;
  danger?: boolean;
  onConfirm?: () => void;
  onClose: () => void;
  children: ReactNode;
}) {
  const formId = useId();
  return (
    <ConfirmDialog
      open={open}
      onClose={onClose}
      busy={busy}
      title={title}
      text={text}
      error={error}
      actions={
        <>
          <Button
            aria-disabled={busy || undefined}
            onClick={() => {
              if (!busy) onClose();
            }}
          >
            返回
          </Button>
          {confirm && (
            <Button
              type="submit"
              form={formId}
              variant={danger ? "danger" : "primary"}
              aria-disabled={busy || undefined}
            >
              {busy ? "正在保存…" : error ? "再试一次" : confirm}
            </Button>
          )}
        </>
      }
    >
      <form
        id={formId}
        className="flex flex-col gap-4"
        onSubmit={(event) => {
          event.preventDefault();
          if (!busy) onConfirm?.();
        }}
      >
        {children}
      </form>
    </ConfirmDialog>
  );
}

/**
 * 标为重复 (§4): the one it duplicates, found by its title once typing
 * pauses; “就是这个” then asks first.
 */
function MergePicker({
  item,
  busy,
  onPick,
}: {
  item: RoadmapItem;
  busy: boolean;
  onPick: (into: RoadmapItem) => void;
}) {
  const [q, setQ] = useState(item.title);
  const searched = useSettled(q.trim());
  const found = useAdminRoadmapSimilar(searched, item.id);
  // Too short to search: nothing, not the last search's.
  const choices =
    Array.from(searched).length >= 2 ? (found.data?.items ?? []) : [];
  const reading = found.data === undefined && found.isFetching;
  return (
    <div className="flex flex-col gap-3">
      <Field label="搜索需求" htmlFor="roadmap-merge">
        <TextInput
          id="roadmap-merge"
          value={q}
          autoComplete="off"
          placeholder="输入标题搜索"
          onChange={(event) => setQ(event.target.value)}
        />
      </Field>
      <DetailRetry query={found} what="相似的需求" />
      <Panel
        className={cn(
          "flex flex-col gap-0.5 p-1.5 transition-opacity",
          found.isPlaceholderData && "opacity-60",
        )}
      >
        {reading ? (
          <div className="grid gap-3 px-2.5 py-2.5">
            <p role="status" className="sr-only">
              正在读取…
            </p>
            <Bone className="h-3 w-2/3" />
            <Bone className="h-3 w-1/2" />
          </div>
        ) : choices.length === 0 ? (
          <p className="px-2.5 py-2 text-sm text-ink-3">没有找到相似的需求</p>
        ) : (
          choices.map((other) => (
            <div
              key={other.id}
              className="flex items-center justify-between gap-3 px-2.5 py-2"
            >
              <span className="min-w-0 truncate text-sm text-ink">
                {other.status === "building" ? "施工中 · " : ""}
                {other.title}
                <span className="ml-1 text-ink-3">· {other.votes} 赞</span>
              </span>
              <Button
                size="xs"
                aria-haspopup="dialog"
                aria-disabled={busy || undefined}
                onClick={() => {
                  if (!busy) onPick(other);
                }}
              >
                就是这个
              </Button>
            </div>
          ))
        )}
      </Panel>
    </div>
  );
}

/** One moved to another status, and its place in the list it was moved in. */
type Kept = { at: number; item: RoadmapItem };

/** The list with those moved out of it since, each back in its place. */
function withKept(loaded: RoadmapItem[], kept: Kept[]) {
  const rows = [...loaded];
  for (const { at, item } of [...kept].sort((a, b) => a.at - b.at))
    if (!loaded.some((row) => row.id === item.id)) rows.splice(at, 0, item);
  return rows;
}

const statusOf = (value: string | undefined): RoadmapStatus =>
  statuses.find((status) => status === value) ?? "request";

/** /admin/roadmap 施工: the four lists, 新建, and every move. */
export function AdminRoadmap({ search }: { search: AdminSearch }) {
  const navigate = useNavigate({ from: "/admin/roadmap" });
  const router = useRouter();
  const write = (next: AdminSearch) =>
    void navigate({
      search: (current) => ({ ...current, ...next }),
      replace: true,
      // Kept: whether the one opened was a step (useSearchStep).
      state: true,
    });
  const status = statusOf(search.status);
  // 最热 is by votes, which only 功能请求 still takes.
  const sort: RoadmapSort =
    status === "request" && search.sort === "hot" ? "hot" : "new";
  const box = useSearchText(search.q, (q) => write({ q }));
  const selectedId = search.id ?? null;
  const selected = useSearchStep("id");
  const query = useAdminRoadmap(status, sort, box.q);
  const opened = useAdminRoadmapItem(selectedId);
  const act = useAdminRoadmapAct();
  const create = useAdminRoadmapCreate();
  const list = useQueryLazyList({
    hasNextPage: query.hasNextPage,
    isFetchingNextPage: query.isFetchingNextPage,
    isFetchNextPageError: query.isFetchNextPageError,
    fetchNextPage: query.fetchNextPage,
    pageCount: query.data?.pages.length ?? 0,
    isPlaceholderData: query.isPlaceholderData,
  });
  const counts = query.data?.pages[0]?.counts;
  const loaded = query.data?.pages.flatMap((page) => page.items) ?? [];
  // Those moved to another status, each where it stood in this list: they
  // would slip away from under the 站长 as the list is read again. Another
  // list starts with none, this one too when it is come back to.
  const listKey = `${status} ${sort} ${box.q}`;
  const [kept, setKept] = useState<Kept[]>([]);
  const [keptOf, setKeptOf] = useState(listKey);
  if (keptOf !== listKey) {
    setKeptOf(listKey);
    setKept([]);
  }
  const items = withKept(loaded, kept);
  const [asking, setAsking] = useState<Asking>(null);
  // Kept while its dialog closes, so its words stay.
  const lastAsked = useRef<Asking>(null);
  if (asking) lastAsked.current = asking;
  const shown = asking ?? lastAsked.current;
  const [error, setError] = useState<string | null>(null);
  const [moveError, setMoveError] = useState<{
    id: string;
    text: string;
  } | null>(null);
  const [text, setText] = useState("");
  const [title, setTitle] = useState("");
  const [detail, setDetail] = useState("");
  const [place, setPlace] = useState<"request" | "building">("building");
  const [mergeInto, setMergeInto] = useState<RoadmapItem | null>(null);
  // 新建: what is like it already, once typing pauses.
  const typed = useSettled(asking?.kind === "create" ? title.trim() : "");
  const similar = useAdminRoadmapSimilar(typed);
  const like = Array.from(typed).length >= 2 ? (similar.data?.items ?? []) : [];
  const busy = act.isPending || create.isPending;
  // Set before the press is drawn: a second click in the same moment
  // would send it twice.
  const sent = useRef(false);
  // Narrower windows show the detail in a dialog: what it opens stacks
  // over it.
  const { roomy } = useWindowInfo();
  const Layer = roomy ? Fragment : StacksDialogs;

  /** Which one was opened here, not by the address (a link from elsewhere). */
  const own = useRef<string | null>(null);
  const open = (id: string | null, of: RoadmapStatus = status) => {
    own.current = id;
    setMoveError(null);
    if (of === status) return selected.select(id);
    const place = { status: of === "request" ? undefined : of };
    const go = (next: AdminSearch, step: boolean) =>
      void navigate({
        search: (current) => ({ ...current, ...next }),
        replace: !step,
        state: (last) => ({ ...last, "step:id": step }),
      });
    // On a phone opening one is a step back undoes, onto the list it is in:
    // the list turns to that section first, then it opens.
    if (id !== null && selectedId === null && detailCoversNow()) {
      go({ ...place, id: undefined }, false);
      router.history.flush();
      go({ ...place, id }, true);
      return;
    }
    // One already open, its section turned to under it: closed, it leaves
    // the address in place, and the list stays in that section.
    go({ ...place, id: id ?? undefined }, false);
  };
  // One a link opened: its own list is shown behind it, and one merged
  // since is the one it went into (the server answers with that).
  const arrived = opened.data?.item;
  const writer = useRef(write);
  writer.current = write;
  useEffect(() => {
    if (!arrived || selectedId === null || own.current === selectedId) return;
    if (opened.isPlaceholderData) return;
    own.current = arrived.id;
    if (arrived.id !== selectedId || arrived.status !== status)
      writer.current({
        id: arrived.id,
        status: arrived.status === "request" ? undefined : arrived.status,
      });
  }, [arrived, selectedId, status, opened.isPlaceholderData]);

  /** Opening a question starts it from what it changes. */
  const ask = (next: NonNullable<Asking>) => {
    setError(null);
    setText(next.kind === "noteEdit" ? next.note.text : "");
    setMergeInto(null);
    if (next.kind === "edit") {
      setTitle(next.item.title);
      setDetail(next.item.detail);
    } else if (next.kind === "create") {
      setTitle("");
      setDetail("");
      setPlace("building");
    }
    setAsking(next);
  };
  const close = () => {
    if (!busy) setAsking(null);
  };
  const send = (
    item: RoadmapItem,
    action: RoadmapAdminAction,
    then: { done?: () => void; failed: (failure: unknown) => void },
  ) => {
    if (sent.current || busy) return;
    sent.current = true;
    const at = items.findIndex((row) => row.id === item.id);
    const others = (current: Kept[]) =>
      current.filter((one) => one.item.id !== item.id);
    if (at >= 0) setKept((current) => [...others(current), { at, item }]);
    act.mutate(
      { id: item.id, action },
      {
        onSuccess: (answer) => {
          // Where it is now, on the row kept for it; merged, it is nowhere.
          setKept((current) =>
            action.action === "merge"
              ? others(current)
              : current.map((one) =>
                  one.item.id === item.id ? { ...one, item: answer.item } : one,
                ),
          );
          then.done?.();
        },
        onError: then.failed,
        onSettled: () => {
          sent.current = false;
        },
      },
    );
  };
  /** A move asked in a dialog: its failure stays in the dialog. */
  const answer = (
    item: RoadmapItem,
    action: RoadmapAdminAction,
    what: string,
    done?: () => void,
  ) => {
    if (!busy) setError(null);
    send(item, action, {
      done: () => {
        setMergeInto(null);
        setAsking(null);
        done?.();
      },
      failed: (failure) => setError(failed(what, failure)),
    });
  };
  const asked = shown && shown.kind !== "create" ? shown.item : null;

  const moveButtons = (item: RoadmapItem) =>
    movesOf(item).map((move) => {
      const pending =
        "action" in move &&
        act.isPending &&
        act.variables?.id === item.id &&
        act.variables.action.action === move.action.action;
      return (
        <Button
          key={move.label}
          size="sm"
          variant={move.primary ? "primary" : "quiet"}
          aria-haspopup={"ask" in move ? "dialog" : undefined}
          aria-disabled={busy || undefined}
          onClick={() => {
            if (busy) return;
            setMoveError(null);
            if ("ask" in move) return ask({ kind: move.ask, item });
            send(item, move.action, {
              failed: (failure) =>
                setMoveError({
                  id: item.id,
                  text: failed(move.what, failure),
                }),
            });
          }}
        >
          {pending ? "正在保存…" : move.label}
        </Button>
      );
    });

  /** The 进展 of the one opened; none to show for one never begun. */
  const notesOf = (item: RoadmapItem) => {
    const notes = opened.data?.item.id === item.id ? opened.data.notes : [];
    if (item.status !== "building" && item.status !== "done") return null;
    if (opened.data === undefined && opened.isError)
      return <DetailRetry query={opened} what="进展" />;
    return notes.length === 0 ? null : (
      <Notes
        notes={notes}
        busy={busy}
        onEdit={(note) => ask({ kind: "noteEdit", item, note })}
        onDelete={(note) => ask({ kind: "noteDelete", item, note })}
      />
    );
  };
  const load = listLoad(query, opened);
  const note =
    shown && (shown.kind === "noteEdit" || shown.kind === "noteDelete")
      ? shown.note
      : null;

  return (
    <PageLoad
      load={{
        ...load,
        // Read again by 刷新: the list as it is, one moved away gone.
        refetch: () => {
          setKept([]);
          return load.refetch();
        },
      }}
      area
      frame
    >
      <AdminFrame>
        <div className="flex flex-col gap-3">
          <div className="flex">
            <Segmented
              size="sm"
              label="施工分类"
              value={status}
              onChange={(next) => open(null, next)}
              options={[
                { value: "request", label: "功能请求", count: counts?.request },
                { value: "building", label: "施工中", count: counts?.building },
                { value: "done", label: "已完成", count: counts?.done },
                { value: "declined", label: "不做的", count: counts?.declined },
              ]}
            />
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <SearchBox
              label="搜索需求"
              value={box.value}
              onChange={box.onChange}
              maxLength={100}
              placeholder="搜索标题或说明"
              // One line with 排序 and 新建, on a 360px phone too.
              className="basis-36"
            />
            <RevealInline show={status === "request"}>
              <Segmented
                size="sm"
                label="排序"
                value={sort}
                onChange={(next) =>
                  write({ sort: next === "hot" ? next : undefined })
                }
                options={[
                  { value: "new", label: "最新" },
                  { value: "hot", label: "最热" },
                ]}
              />
            </RevealInline>
            <Button
              className="ml-auto"
              variant="primary"
              size="sm"
              aria-haspopup="dialog"
              onClick={() => ask({ kind: "create" })}
            >
              新建
            </Button>
          </div>
        </div>
        <ListDetail
          items={items}
          list={list}
          listKey={listKey}
          total={counts?.[status]}
          load={resultOf(query)}
          selectedId={selectedId}
          onSelect={open}
          chosen={opened.data?.item.id === selectedId ? opened.data.item : null}
          chosenRead={opened}
          placeholder="点一个看详情。"
          unit="个"
          noun="需求"
          // Narrow windows: a question stacked over the detail dialog
          // leaves it waiting, its × included (sweep 2026-11-21).
          covered={asking !== null}
          empty={
            box.q ? (
              <EmptyNote
                title={`“${statusText[status]}”里没有找到`}
                text="换个词搜搜看，或者看看别的分类。"
              />
            ) : (
              <EmptyNote {...emptyText[status]} />
            )
          }
          row={(item) => <RowBody item={item} moved={item.status !== status} />}
          detail={(item) => (
            <Detail
              item={item}
              error={moveError?.id === item.id ? moveError.text : null}
              elsewhere={
                item.status === status ? null : () => open(item.id, item.status)
              }
              notes={notesOf(item)}
            >
              {moveButtons(item)}
            </Detail>
          )}
        />
        <Layer>
          <AskDialog
            open={asking?.kind === "note" || asking?.kind === "noteEdit"}
            title={note ? "改这句进展" : "写一句进展"}
            text={
              note
                ? "施工页上马上换成新的，时间还是写的时候。"
                : `会显示在施工页上「${asked?.title ?? ""}」的卡片里，点开能看到写过的每一句。`
            }
            busy={busy}
            error={error}
            confirm="保存"
            onClose={close}
            onConfirm={() => {
              if (asked)
                answer(
                  asked,
                  note
                    ? { action: "note_edit", note: note.id, text: text.trim() }
                    : { action: "note", text: text.trim() },
                  "保存进展",
                );
            }}
          >
            <Field
              label="进展"
              htmlFor="roadmap-note"
              aside={counter(text.trim(), ROADMAP_LIMITS.note)}
            >
              <TextInput
                id="roadmap-note"
                value={text}
                autoComplete="off"
                placeholder="比如：在写按人的列表"
                onChange={(event) => setText(event.target.value)}
              />
            </Field>
          </AskDialog>
          <ConfirmDialog
            open={asking?.kind === "noteDelete"}
            onClose={close}
            busy={busy}
            title="删掉这句进展？"
            text={`“${note?.text ?? ""}”会从施工页上消失。原来的话留在操作记录里。`}
            error={asking?.kind === "noteDelete" ? error : null}
            actions={
              <>
                <Button aria-disabled={busy || undefined} onClick={close}>
                  返回
                </Button>
                <Button
                  variant="danger"
                  aria-disabled={busy || undefined}
                  onClick={() => {
                    if (asked && note)
                      answer(
                        asked,
                        { action: "note_delete", note: note.id },
                        "删掉进展",
                      );
                  }}
                >
                  {busy ? "正在保存…" : error ? "再试一次" : "删掉"}
                </Button>
              </>
            }
          />
          <AskDialog
            open={asking?.kind === "decline"}
            title={`不做「${asked?.title ?? ""}」？`}
            text="它会移到施工页的“不做的”里，以后可以恢复成功能请求。"
            busy={busy}
            error={error}
            confirm="不做"
            onClose={close}
            onConfirm={() => {
              if (asked)
                answer(
                  asked,
                  { action: "decline", reason: text.trim() },
                  "不做",
                );
            }}
          >
            <Field
              label="原因"
              htmlFor="roadmap-reason"
              hint="会显示在施工页上这个需求的下面"
              aside={counter(text.trim(), ROADMAP_LIMITS.reason)}
            >
              <TextInput
                id="roadmap-reason"
                value={text}
                autoComplete="off"
                onChange={(event) => setText(event.target.value)}
              />
            </Field>
          </AskDialog>
          <AskDialog
            open={asking?.kind === "merge"}
            title={`「${asked?.title ?? ""}」和哪个需求重复？`}
            text="找到它重复的那一个，点“就是这个”，确认以后合并。"
            busy={busy}
            error={null}
            onClose={close}
          >
            {asked && (
              <MergePicker
                key={asked.id}
                item={asked}
                busy={busy}
                onPick={setMergeInto}
              />
            )}
            {/* Over the picker: merging cannot be undone. */}
            <ConfirmDialog
              open={mergeInto !== null && asking?.kind === "merge"}
              onClose={() => {
                if (busy) return;
                setMergeInto(null);
                setError(null);
              }}
              busy={busy}
              title={`把「${asked?.title ?? ""}」标为「${mergeInto?.title ?? ""}」的重复？`}
              text={`「${asked?.title ?? ""}」不再显示，它收到的赞加到「${mergeInto?.title ?? ""}」上；两个都点过赞的人只算一个赞。合并以后不能撤销。`}
              error={error}
              actions={
                <>
                  <Button
                    aria-disabled={busy || undefined}
                    onClick={() => {
                      if (busy) return;
                      setMergeInto(null);
                      setError(null);
                    }}
                  >
                    返回
                  </Button>
                  <Button
                    variant="danger"
                    aria-disabled={busy || undefined}
                    onClick={() => {
                      if (asked && mergeInto)
                        answer(
                          asked,
                          { action: "merge", into: mergeInto.id },
                          "标为重复",
                          // On to the one it went into.
                          () => open(mergeInto.id, mergeInto.status),
                        );
                    }}
                  >
                    {busy ? "正在合并…" : error ? "再试一次" : "标为重复"}
                  </Button>
                </>
              }
            />
          </AskDialog>
          <AskDialog
            open={asking?.kind === "edit" || asking?.kind === "create"}
            title={
              shown?.kind === "create" ? "新建" : `改「${asked?.title ?? ""}」`
            }
            text={
              shown?.kind === "create"
                ? "新建一个站长自己提的需求。"
                : "改的是施工页上显示的标题和说明。"
            }
            busy={busy}
            error={error}
            confirm={shown?.kind === "create" ? "新建" : "保存"}
            onClose={close}
            onConfirm={() => {
              if (busy) return;
              if (asking?.kind === "create") {
                if (sent.current) return;
                sent.current = true;
                setError(null);
                create.mutate(
                  { title: title.trim(), detail: detail.trim(), status: place },
                  {
                    onSuccess: ({ item }) => {
                      setAsking(null);
                      open(item.id, item.status);
                    },
                    onError: (failure) => setError(failed("新建", failure)),
                    onSettled: () => {
                      sent.current = false;
                    },
                  },
                );
              } else if (asked)
                answer(
                  asked,
                  {
                    action: "edit",
                    title: title.trim(),
                    detail: detail.trim(),
                  },
                  "保存修改",
                );
            }}
          >
            <Field
              label="标题"
              htmlFor="roadmap-admin-title"
              aside={counter(title.trim(), ROADMAP_LIMITS.title)}
            >
              <TextInput
                id="roadmap-admin-title"
                value={title}
                autoComplete="off"
                onChange={(event) => setTitle(event.target.value)}
              />
            </Field>
            <Reveal show={asking?.kind === "create" && like.length > 0}>
              <div className="grid gap-2">
                <p className="px-1 text-xs text-ink-3">可能已经有了</p>
                <Panel className="grid gap-0.5 p-1.5">
                  {like.slice(0, 3).map((item) => (
                    <div
                      key={item.id}
                      className="flex items-center justify-between gap-3 px-2.5 py-2"
                    >
                      <span className="min-w-0 truncate text-sm text-ink">
                        {item.status === "building" ? "施工中 · " : ""}
                        {item.title}
                        <span className="ml-1 text-ink-3">
                          · {item.votes} 赞
                        </span>
                      </span>
                      <Button
                        size="xs"
                        aria-disabled={busy || undefined}
                        onClick={() => {
                          if (busy) return;
                          setAsking(null);
                          open(item.id, item.status);
                        }}
                      >
                        打开
                      </Button>
                    </div>
                  ))}
                </Panel>
              </div>
            </Reveal>
            <Field
              label="说明"
              optional
              htmlFor="roadmap-admin-detail"
              aside={counter(detail.trim(), ROADMAP_LIMITS.detail)}
            >
              <TextArea
                id="roadmap-admin-detail"
                value={detail}
                rows={4}
                onChange={(event) => setDetail(event.target.value)}
              />
            </Field>
            {shown?.kind === "create" && (
              <Field label="放进">
                <ChoiceCards
                  label="放进"
                  value={place}
                  onChange={setPlace}
                  options={[
                    {
                      value: "building",
                      title: "施工中",
                      description: "已经在做，显示在“正在施工”里",
                    },
                    {
                      value: "request",
                      title: "功能请求",
                      description: "还没开始，和大家提的放在一起，可以点赞",
                    },
                  ]}
                />
              </Field>
            )}
          </AskDialog>
        </Layer>
      </AdminFrame>
    </PageLoad>
  );
}
