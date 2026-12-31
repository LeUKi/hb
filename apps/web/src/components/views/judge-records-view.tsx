import {
  type AmountUnit,
  type AttemptStatisticsRow,
  formatCount,
  type JudgeNote,
  type JudgeRecordFacts,
  type JudgeRecordFilter,
  type JudgeRecordOther,
  type JudgeRecordPeopleRow,
  type JudgeRecordPeopleSort,
  type JudgeRecordPerson,
  type JudgeRecordRow,
  LDC_UNIT,
  type ManagedActivity,
} from "@hb/contracts";
import { AlarmClock, BellRing, Coins, Flag, Server, X } from "lucide-react";
import {
  createContext,
  type ReactNode,
  useCallback,
  useContext,
  useEffect,
  useId,
  useRef,
  useState,
} from "react";
import { activityPath } from "../../lib/activity-route";
import { cn } from "../../lib/cn";
import { useStatisticsPages } from "../../lib/discovery";
import {
  moveLabel,
  otherLabel,
  useJudgePeople,
  useJudgePersonRecord,
  useJudgeRecordFacts,
  useJudgeTimeline,
} from "../../lib/judge";
import { runLabel } from "../../lib/judge-runs";
import {
  agoLabel,
  clockLabel,
  clockSeconds,
  fullTime,
} from "../../lib/roster-time";
import { amountText, shownAmount, unitOf } from "../../lib/units";
import { TypedInput } from "../hongbao/typed-input";
import {
  type LazyList,
  LazyListEnd,
  useQueryLazyList,
} from "../page/lazy-list";
import { ListSearch } from "../page/list-search";
import {
  EmptyNote,
  Facts,
  Page,
  PageHeader,
  PageSection,
  Panel,
} from "../page/page";
import {
  Bone,
  PageLoad,
  queryLoad,
  ResultLoad,
  readFailed,
  resultOf,
} from "../page/page-state";
import { useSearchChoice } from "../shell/use-search-choice";
import { useSearchText } from "../shell/use-search-text";
import { WindowDialog } from "../shell/window-dialog";
import { Avatar } from "../ui/avatar";
import { Button } from "../ui/button";
import { Segmented } from "../ui/field";
import { useArrivingRows } from "../ui/first-show";
import { Reveal } from "../ui/reveal";
import { radius, Squircle } from "../ui/squircle";
import { StatusChip } from "../ui/status-chip";

// 判定记录 (docs/judge-records-design.md): a 代码判定红包's 尝试统计 is its
// judgments — along a timeline with the failures among them, person by
// person, and what was typed grouped as before (按内容). Its sender's only.

const tabs = ["timeline", "people", "content"] as const;
type Tab = (typeof tabs)[number];
const filters = [
  "all",
  "claimed",
  "unclaimed",
  "added",
  "deducted",
  "settled",
  "failed",
] as const;
const sorts = ["recent", "most", "claimed"] as const;

/** People there before 按人 has a search: one batch is read at a glance. */
const SEARCHED = 20;

/**
 * 时间线's 筛选 for the rules the 红包 is on. One from an address written
 * for the other rules is the nearest of these: 领到的 is what settled.
 */
function filterFor(five: boolean, filter: JudgeRecordFilter) {
  if (five)
    return filter === "claimed"
      ? "settled"
      : filter === "unclaimed"
        ? "all"
        : filter;
  return filter === "settled"
    ? "claimed"
    : filter === "added" || filter === "deducted"
      ? "all"
      : filter;
}

const filterOptions = (
  five: boolean,
): { value: JudgeRecordFilter; label: string }[] => [
  { value: "all", label: "全部" },
  ...(five
    ? ([
        { value: "added", label: "加了金额" },
        { value: "deducted", label: "扣了金额" },
        { value: "settled", label: "结算" },
      ] as const)
    : ([
        { value: "claimed", label: "领到的" },
        { value: "unclaimed", label: "没领到" },
      ] as const)),
  { value: "failed", label: "出错" },
];

const failureKinds = {
  threw: "代码报错",
  timeout: "超时",
  invalid: "结果不合规定",
  memory: "内存超了",
} as const;

/** 到点执行 this long after its time says when it was meant to be. */
const WAKE_LATE_MS = 60_000;

/** 判定器给 0.80，按上限发 0.50 (名单's words, 07 §6). */
const pulledIn: Record<JudgeNote, string> = {
  cap: "按上限发",
  floor: "按每份至少发",
  last: "最后一份发",
};

/** The 红包's unit (LDC, or its 三方积分's) for every amount below. */
const UnitContext = createContext<AmountUnit>(LDC_UNIT);

/**
 * A face and name, and the @ name: on the timeline only where there is room
 * for it beside the result (`tight`).
 */
function Who({
  user,
  tight = false,
}: {
  user: { displayName: string; username: string; avatarUrl: string | null };
  tight?: boolean;
}) {
  return (
    <>
      <Avatar name={user.displayName} src={user.avatarUrl} size={20} />
      <span className="truncate text-ink">{user.displayName}</span>
      <span
        className={cn(
          "truncate text-ink-3",
          tight && "hidden @wide/window:inline",
        )}
      >
        @{user.username}
      </span>
    </>
  );
}

/**
 * 到点执行 that only told people something: no one's amount moved, nothing
 * was shown or ended. It is not a judgment that came to nothing (2026-12-29:
 * “20:50 为什么会有一次判定？”), so it says what it did: on the timeline how
 * many it told by 微通知, in one person's record that they were told.
 */
function isNews(row: JudgeRecordRow, inTimeline: boolean) {
  if (row.kind !== "wake" || row.failure || row.moved || row.amount)
    return false;
  if (!inTimeline) return Boolean(row.message);
  return (
    row.notified > 0 && row.people === 0 && !row.ends && !row.reveal?.length
  );
}

/**
 * What a row came to, in few words at its right end: green is money that
 * went out, grey is nothing changed (multi-prize §4.2, 05 §3).
 */
function Result({
  row,
  inTimeline,
}: {
  row: JudgeRecordRow;
  inTimeline: boolean;
}) {
  const unit = useContext(UnitContext);
  if (isNews(row, inTimeline)) return null;
  if (row.kind === "failed")
    return (
      <span className="text-ink-3">出错 · {failureKinds[row.failure]}</span>
    );
  if (row.kind === "wake" && (row.failure || !row.moved))
    return (
      <span
        className={cn(
          "tabular-nums",
          !row.failure && row.people > 0 && inTimeline
            ? "text-ink-2"
            : "text-ink-3",
        )}
      >
        {row.failure
          ? `出错 · ${failureKinds[row.failure]}`
          : row.people > 0 && inTimeline
            ? `改了 ${formatCount(row.people)} 人的金额`
            : "金额没变"}
      </span>
    );
  const label = row.moved
    ? moveLabel(row.moved, row.amount, false, unit)
    : row.amount
      ? `领到 ${amountText(row.amount, unit)}`
      : "没领到";
  if (row.amount) return <StatusChip tone="success">{label}</StatusChip>;
  const changed =
    row.moved && !row.moved.settled && Number(row.moved.added) !== 0;
  return (
    <span className={cn("tabular-nums", changed ? "text-ink-2" : "text-ink-3")}>
      {label}
    </span>
  );
}

/** Whom a row moved or settled besides, with what: the first three. */
function Others({
  others,
  count,
  settled,
}: {
  others: JudgeRecordOther[];
  /** How many in all: 到点执行 lists its first ten. */
  count: number;
  /** All of them were settled: said before, not at each name. */
  settled: boolean;
}) {
  const unit = useContext(UnitContext);
  return others.slice(0, 3).map((other, index, shown) => (
    // Breaks between people; a long name is cut, not its amount.
    <span
      // Two may have one name; the order is the judgment's.
      // biome-ignore lint/suspicious/noArrayIndexKey: see above
      key={index}
      className="inline-flex max-w-full align-bottom"
    >
      <span className="truncate">{other.name}</span>
      <span className="shrink-0 whitespace-pre">
        {` ${otherLabel(other, unit, settled)}`}
        {index < shown.length - 1 ? "、" : count > shown.length && " 等"}
      </span>
    </span>
  ));
}

/**
 * 到点执行 (docs/judge-wake-design.md §3): whom it moved, how many it told,
 * whether it ended the 红包; or why it failed, which paused it. In one
 * person's record, what it told them.
 */
function WakeBody({
  row,
  inTimeline,
}: {
  row: Extract<JudgeRecordRow, { kind: "wake" }>;
  inTimeline: boolean;
}) {
  const others = row.others ?? [];
  if (row.failure)
    return (
      <>
        {row.detail && (
          <p className="font-mono text-sm whitespace-pre-wrap [overflow-wrap:anywhere] text-ink-3">
            {row.detail}
          </p>
        )}
        <p className="text-sm text-ink-2">
          {row.paused === false
            ? row.hook === "onHongbaoEnd"
              ? "这次什么都没有改，待结算的按当时的金额发。"
              : "这次什么都没有改。"
            : "这次什么都没有改，红包暂停了领取。"}
        </p>
      </>
    );
  return (
    <>
      {row.message && (
        <p className="text-sm break-words text-ink-2">{row.message}</p>
      )}
      {others.length > 0 && (
        <p className="text-xs break-words text-ink-3 tabular-nums">
          <Others others={others} count={row.people} settled={false} />
        </p>
      )}
      {inTimeline && row.notified > 0 && !isNews(row, true) && (
        <p className="text-xs text-ink-3 tabular-nums">
          微通知发给 {formatCount(row.notified)} 人
        </p>
      )}
      {row.reveal?.map(({ label, rows }) => (
        <p key={label} className="text-xs text-ink-3 tabular-nums">
          {label}已公开前 {formatCount(rows)} 项
        </p>
      ))}
      {row.ends && <p className="text-sm text-ink-2">判定器结束了这个红包</p>}
    </>
  );
}

/** What was typed and what the code said to it, or why it failed. */
function RecordBody({
  row,
  inTimeline,
}: {
  row: JudgeRecordRow;
  inTimeline: boolean;
}) {
  const unit = useContext(UnitContext);
  if (row.kind === "wake")
    return <WakeBody row={row} inTimeline={inTimeline} />;
  if (row.kind === "failed")
    return (
      <p className="font-mono text-sm whitespace-pre-wrap [overflow-wrap:anywhere] text-ink-3">
        {row.detail}
      </p>
    );
  const others = row.kind === "judged" ? (row.others ?? []) : [];
  // A table's last hand: nobody's amount changed, all are paid out.
  const allSettled = others.every((other) => other.moved.settled);
  return (
    <>
      {row.kind === "judged" &&
        (row.input === undefined ? (
          // Another's, of a 封票 one (docs/judge-wake-design.md §5).
          <p className="text-sm text-ink-3">结束后才看得到</p>
        ) : row.join ? null : (
          <TypedInput text={row.input} className="text-sm text-ink" />
        ))}
      {row.message && (
        <p className="text-sm break-words text-ink-2">回复：{row.message}</p>
      )}
      {row.kind === "judged" && (
        <>
          {row.announce && (
            <p className="text-sm break-words text-ink-2">
              动态：{row.announce}
            </p>
          )}
          {row.asked && row.note && (
            <p className="text-xs text-ink-3 tabular-nums">
              判定器给 {shownAmount(row.asked, unit).text}，{pulledIn[row.note]}{" "}
              {shownAmount(row.amount ?? "0.00", unit).text}
            </p>
          )}
          {others.length > 0 && (
            <p className="text-xs break-words text-ink-3 tabular-nums">
              {allSettled
                ? `还结算了 ${formatCount(others.length)} 个人：`
                : `还改了 ${formatCount(others.length)} 个人的金额：`}
              <Others
                others={others}
                count={others.length}
                settled={allSettled}
              />
            </p>
          )}
          {row.ends && (
            <p className="text-sm text-ink-2">判定器结束了这个红包</p>
          )}
        </>
      )}
    </>
  );
}

/**
 * One judgment or failure (§1.1), its words as the 红包 page says them. On
 * the timeline: who and what it came to, what was typed, and last, small,
 * which of theirs and when (beside the name where there is room). In one
 * person's record the dialog says who, so a row begins with when.
 */
function RecordRow({
  row,
  onOpen,
}: {
  row: JudgeRecordRow;
  onOpen?: (person: JudgeRecordPerson) => void;
}) {
  const at = Date.parse(row.at);
  const inTimeline = onOpen !== undefined;
  const wake = row.kind === "wake" ? row : null;
  const news = isNews(row, inTimeline);
  const byHost =
    row.kind !== "wake" && row.kind !== "moved" ? row.host : undefined;
  const RunIcon =
    wake?.hook === "onBackendEvent"
      ? Server
      : wake?.hook === "onHongbaoRaise"
        ? Coins
        : wake?.hook === "onHongbaoEnd"
          ? Flag
          : AlarmClock;
  // It ran late (paused, or the site was down): when it was meant to.
  const due = wake ? Date.parse(wake.dueAt) : at;
  const when = (
    <>
      {row.kind === "moved"
        ? `${row.user.displayName}的第 ${row.attempt} 次 · `
        : row.kind === "judged"
          ? `${row.join ? "参加" : `第 ${row.attempt} 次`} · `
          : wake && !inTimeline
            ? `${news ? "新消息" : runLabel(wake)} · `
            : ""}
      {byHost && (
        <span className="[overflow-wrap:anywhere]">由 {byHost} 提交 · </span>
      )}
      <span title={fullTime(at)}>{clockSeconds(at)}</span>
      {wake && at - due >= WAKE_LATE_MS && (
        <>
          {" · "}
          <span title={fullTime(due)} className="whitespace-nowrap">
            原定 {clockLabel(due, at)}
          </span>
        </>
      )}
    </>
  );
  return (
    <li className="grid grid-cols-[minmax(0,1fr)_auto] gap-x-3 gap-y-1 border-line border-b px-3 py-3 text-sm last:border-b-0 @wide/window:grid-cols-[minmax(0,auto)_auto_minmax(auto,1fr)]">
      {onOpen && row.kind === "wake" ? (
        <span className="flex min-h-6 min-w-0 items-center gap-2 text-ink">
          <span className="grid size-5 shrink-0 place-items-center text-ink-3">
            {news ? (
              <BellRing aria-hidden="true" className="size-4" />
            ) : (
              <RunIcon aria-hidden="true" className="size-4" />
            )}
          </span>
          <span className="min-w-0 [overflow-wrap:anywhere]">
            {news
              ? `给 ${formatCount(row.notified)} 人发了微通知`
              : runLabel(row, true)}
          </span>
        </span>
      ) : onOpen && row.kind !== "wake" ? (
        <button
          type="button"
          onClick={() => onOpen(row.user)}
          className="flex min-h-6 max-w-full min-w-0 items-center gap-2 justify-self-start hover:underline"
        >
          <Who user={row.user} tight />
        </button>
      ) : (
        <span className="flex min-h-6 min-w-0 items-center text-xs break-words text-ink-3 tabular-nums @wide/window:col-span-2">
          <span className="min-w-0">{when}</span>
        </span>
      )}
      <span className="col-start-2 row-start-1 flex min-h-6 items-center justify-self-end whitespace-nowrap @wide/window:col-start-3">
        <Result row={row} inTimeline={inTimeline} />
      </span>
      <div className="col-span-full grid min-w-0 grid-cols-[minmax(0,1fr)] gap-1">
        <RecordBody row={row} inTimeline={inTimeline} />
      </div>
      {onOpen && (
        <span
          className={cn(
            "col-span-full flex items-center text-xs text-ink-3 tabular-nums",
            // Beside the name, unless a site's address would leave the name
            // no room.
            !byHost &&
              "@wide/window:col-span-1 @wide/window:col-start-2 @wide/window:row-start-1 @wide/window:whitespace-nowrap",
          )}
        >
          <span>
            {when}
            {row.kind !== "wake" &&
              row.user.level !== null &&
              ` · 等级 ${row.user.level}`}
          </span>
        </span>
      )}
    </li>
  );
}

function RecordList({
  rows,
  list,
  onOpen,
  arriving,
}: {
  rows: JudgeRecordRow[];
  list: LazyList;
  onOpen?: (person: JudgeRecordPerson) => void;
  arriving?: string;
}) {
  return (
    <Panel className="grid gap-0.5 p-1.5">
      <ul
        className={cn("grid", arriving)}
        aria-busy={list.state === "loading" || undefined}
      >
        {rows.map((row) => (
          <RecordRow
            key={
              row.kind === "wake"
                ? `wake-${row.id ?? row.n}`
                : `${row.kind}-${row.user.id}-${row.at}-${row.kind === "failed" ? row.detail : row.attempt}`
            }
            row={row}
            onOpen={onOpen}
          />
        ))}
      </ul>
      <LazyListEnd list={list} done={`共 ${formatCount(rows.length)} 条`} />
    </Panel>
  );
}

/**
 * How one stands (按人, and their record's title): 待结算 until settled
 * (multi-prize §4.2), then with what; on the old rules their share.
 */
function standingLabel(
  row: JudgeRecordPeopleRow,
  five: boolean,
  unit: AmountUnit,
) {
  if (row.settled)
    return row.amount
      ? `已结算 ${amountText(row.amount, unit)}`
      : "已结算，没有领到";
  if (five) return `待结算 ${amountText(row.pending ?? "0.00", unit)}`;
  return row.amount ? `领到 ${amountText(row.amount, unit)}` : "没领到";
}

/** Whose record is open; from 按人 with how they stand, until it is read. */
type Opened = { user: JudgeRecordPerson; row?: JudgeRecordPeopleRow };

/** One person's whole record (§1.2), the oldest first, over the page. */
function PersonDialog({
  userId,
  activityId,
  five,
  person,
  onClose,
}: {
  userId: string;
  activityId: string;
  five: boolean;
  person: Opened | null;
  onClose: () => void;
}) {
  const unit = useContext(UnitContext);
  const titleId = useId();
  // Kept while it closes.
  const [shown, setShown] = useState(person);
  if (person && person !== shown) setShown(person);
  const record = useJudgePersonRecord(
    userId,
    activityId,
    shown?.user.id ?? null,
    person !== null,
  );
  const rows = record.data?.pages.flatMap((page) => page.items) ?? [];
  const list = useQueryLazyList({
    hasNextPage: record.hasNextPage,
    isFetchingNextPage: record.isFetchingNextPage,
    isFetchNextPageError: record.isFetchNextPageError,
    fetchNextPage: record.fetchNextPage,
    pageCount: record.data?.pages.length ?? 0,
  });
  const row = record.data?.pages[0]?.person ?? shown?.row;
  const level = row?.user.level ?? shown?.user.level ?? null;
  return (
    <WindowDialog
      open={person !== null}
      onClose={onClose}
      labelledBy={titleId}
      width="36rem"
    >
      <div className="flex max-h-[min(44rem,85dvh)] flex-col">
        <header className="flex items-start justify-between gap-3 px-5 pt-4 pb-3">
          <div className="grid min-w-0 gap-0.5">
            {/* Whole, both of them: a row on a phone may have cut the one
                and left out the other. */}
            <h2
              id={titleId}
              className="text-lg font-semibold break-words text-ink"
            >
              {shown?.user.displayName}{" "}
              <span className="inline-block max-w-full text-sm font-normal text-ink-3">
                @{shown?.user.username}
              </span>
            </h2>
            <p className="flex min-h-5 items-center text-sm text-ink-3 tabular-nums">
              {row ? (
                `提交 ${formatCount(row.judged)} 次 · ${standingLabel(row, five, unit)}${level === null ? "" : ` · 等级 ${level}`}`
              ) : record.isPending ? (
                <Bone className="h-3.5 w-44" />
              ) : null}
            </p>
          </div>
          <Button
            variant="ghost"
            size="icon-sm"
            aria-label="关闭"
            className="-mr-2"
            onClick={onClose}
          >
            <X />
          </Button>
        </header>
        <div className="view-scroll min-h-0 flex-1 overflow-y-auto px-5 pb-5">
          <ResultLoad id={shown?.user.id ?? ""} load={resultOf(record)}>
            {rows.length === 0 ? (
              <EmptyNote title="没有记录" />
            ) : (
              <RecordList rows={rows} list={list} />
            )}
          </ResultLoad>
        </div>
      </div>
    </WindowDialog>
  );
}

function PeopleList({
  rows,
  list,
  five,
  onOpen,
  arriving,
}: {
  rows: JudgeRecordPeopleRow[];
  list: LazyList;
  five: boolean;
  onOpen: (row: JudgeRecordPeopleRow) => void;
  arriving?: string;
}) {
  const unit = useContext(UnitContext);
  return (
    <Panel className="grid gap-0.5 p-1.5">
      <ul
        className={cn("grid", arriving)}
        aria-busy={list.state === "loading" || undefined}
      >
        {rows.map((row) => (
          <li key={row.user.id}>
            <Squircle radius={radius.row}>
              <button
                type="button"
                onClick={() => onOpen(row)}
                className="press grid w-full gap-1 px-3 py-3 text-left text-sm hover:bg-fill-2"
              >
                <span className="flex min-w-0 items-center gap-2">
                  <Who user={row.user} />
                  <span
                    title={fullTime(Date.parse(row.lastAt))}
                    className="ml-auto shrink-0 text-xs text-ink-3 tabular-nums"
                  >
                    {agoLabel(Date.parse(row.lastAt))}
                  </span>
                </span>
                <span className="flex items-center gap-2 text-ink-2 tabular-nums">
                  提交 {formatCount(row.judged)} 次
                  {row.amount ? (
                    <StatusChip tone="success">
                      {standingLabel(row, five, unit)}
                    </StatusChip>
                  ) : (
                    <span className={row.pending ? undefined : "text-ink-3"}>
                      {standingLabel(row, five, unit)}
                    </span>
                  )}
                </span>
              </button>
            </Squircle>
          </li>
        ))}
      </ul>
      <LazyListEnd list={list} done={`共 ${formatCount(rows.length)} 人`} />
    </Panel>
  );
}

/** A list's query, as far as knowing when it was read goes. */
type Read = {
  dataUpdatedAt: number;
  data: { pages: unknown[] } | undefined;
  refetch: () => Promise<unknown>;
};

/** What a list may gain: 提交, 出错 and 到点执行. */
type Counted = "judged" | "failed" | "wakes";

/**
 * 有 N 次新的提交 (§1.1): what came since the list was read, told over it
 * and put in when pressed. Counted from the facts, read every 15 s, as
 * they were when the list was read; its next batch coming in is no new
 * reading, and each 筛选 keeps its own. Over a list with nothing in it yet
 * there is no place to keep: what comes is read at once.
 */
function FreshNotice({
  id,
  query,
  facts,
  labelOf,
  empty,
}: {
  /** The list as its query knows it: the 筛选 with the tab. */
  id: string;
  query: Read;
  facts: { data: JudgeRecordFacts | undefined; refetch: Read["refetch"] };
  /** What the new ones are here; null: none that this list would have. */
  labelOf: (more: Record<Counted, number>) => string | null;
  /** Nobody has submitted, as this list was read. */
  empty: boolean;
}) {
  const [reading, setReading] = useState(false);
  const reads = useRef(
    new Map<string, { at: number; pages: number } & Record<Counted, number>>(),
  );
  const now = facts.data && {
    judged: facts.data.judged,
    failed: facts.data.failed,
    // Absent from a server of before it.
    wakes: facts.data.wakes ?? 0,
  };
  const at = query.dataUpdatedAt;
  const pages = query.data?.pages.length ?? 0;
  const last = reads.current.get(id);
  if (now && at > 0 && last?.at !== at)
    reads.current.set(
      id,
      last && pages > last.pages
        ? { ...last, at, pages }
        : { at, pages, ...now },
    );
  const read = reads.current.get(id);
  const label =
    now && read && at > 0
      ? labelOf({
          judged: now.judged - read.judged,
          failed: now.failed - read.failed,
          wakes: now.wakes - read.wakes,
        })
      : null;
  const { refetch } = query;
  const { refetch: refetchFacts } = facts;
  const reread = useCallback(() => {
    setReading(true);
    // The count first, so what is read after it is not told of again.
    void refetchFacts()
      .then(() => refetch())
      .finally(() => setReading(false));
  }, [refetch, refetchFacts]);
  const first = empty && label !== null;
  useEffect(() => {
    if (first) reread();
  }, [first, reread]);
  return (
    <Reveal show={label !== null && !empty}>
      <Button
        variant="quiet"
        size="sm"
        className="w-fit"
        aria-disabled={reading || undefined}
        onClick={() => {
          if (!reading) reread();
        }}
      >
        {reading ? "正在读取…" : label}
      </Button>
    </Reveal>
  );
}

const submissions = ({ judged }: { judged: number }) =>
  judged > 0 ? `有 ${formatCount(judged)} 次新的提交` : null;
const anyNew = ({ judged }: { judged: number }) =>
  judged > 0 ? "有新的提交" : null;
/** 到点执行 is a row of 时间线 and moves 按人's amounts, as nobody's 提交. */
const orWakes = (wakes: number, label: string | null) =>
  wakes > 0 ? "有新的记录" : label;

/** 按内容 (§1.3): what was typed, grouped and anonymous, as before. */
function ContentList({
  stats,
  five,
  facts,
  attemptList,
}: {
  stats: ReturnType<typeof useStatisticsPages>;
  five: boolean;
  facts: Parameters<typeof FreshNotice>[0]["facts"];
  attemptList: (props: {
    rows: AttemptStatisticsRow[];
    max: number;
    list: LazyList;
    total: string;
  }) => ReactNode;
}) {
  const rows = stats.data?.pages.flatMap((page) => page.items) ?? [];
  const list = useQueryLazyList({
    hasNextPage: stats.hasNextPage,
    isFetchingNextPage: stats.isFetchingNextPage,
    isFetchNextPageError: stats.isFetchNextPageError,
    fetchNextPage: stats.fetchNextPage,
    pageCount: stats.data?.pages.length ?? 0,
  });
  const max = Math.max(1, ...rows.map((row) => row.attempts));
  return (
    <PageSection
      title="提交的内容"
      description={
        five
          ? "同样的内容合成一行，按提交次数从多到少排。绿色是加了金额或者发出奖励的次数。"
          : "同样的内容合成一行，按提交次数从多到少排。每一次提交发没发，看的是判定器那一次的判定。"
      }
    >
      <div className="flex flex-col gap-3">
        <FreshNotice
          id="content"
          query={stats}
          facts={facts}
          labelOf={submissions}
          empty={
            stats.isSuccess && rows.length === 0 && !stats.data.pages[0]?.sealed
          }
        />
        <ResultLoad
          id="content"
          load={resultOf({ ...stats, isPlaceholderData: false })}
        >
          {stats.data?.pages[0]?.sealed ? (
            <EmptyNote
              title="结束后才看得到"
              text="红包结束前，红包站不给你看大家提交了什么。"
            />
          ) : rows.length === 0 ? (
            <EmptyNote title="还没有人提交" />
          ) : (
            attemptList({
              rows,
              max,
              list,
              total:
                list.state === "done"
                  ? `共 ${formatCount(rows.length)} 条`
                  : "",
            })
          )}
        </ResultLoad>
      </div>
    </PageSection>
  );
}

/**
 * /🧧/<码>/📊 for a 代码判定红包: 判定记录. `attemptList` draws 按内容 as
 * the 尝试统计 page draws its list.
 */
export function JudgeRecordsView({
  userId,
  activity,
  attemptList,
}: {
  userId: string;
  activity: ManagedActivity;
  attemptList: (props: {
    rows: AttemptStatisticsRow[];
    max: number;
    list: LazyList;
    total: string;
  }) => ReactNode;
}) {
  const id = activity.id;
  const unit = unitOf(activity);
  const [tab, setTab] = useSearchChoice<Tab>("tab", "timeline", tabs);
  const [chosen, setFilter] = useSearchChoice<JudgeRecordFilter>(
    "filter",
    "all",
    filters,
  );
  const [sort, setSort] = useSearchChoice<JudgeRecordPeopleSort>(
    "sort",
    "recent",
    sorts,
  );
  const search = useSearchText("q", 64);
  const facts = useJudgeRecordFacts(userId, id);
  // Protocol 5 is known by its 待结算. Which 筛选 there are waits for it;
  // 全部 and 出错 are the same on both rules and read at once.
  const five = facts.data?.pending !== undefined;
  const filter = filterFor(five, chosen);
  const timeline = useJudgeTimeline(
    userId,
    id,
    filter,
    tab === "timeline" &&
      (facts.data !== undefined || chosen === "all" || chosen === "failed"),
  );
  const people = useJudgePeople(userId, id, sort, search.q, tab === "people");
  const stats = useStatisticsPages(userId, id, tab === "content", {
    polls: false,
  });
  const [person, setPerson] = useState<Opened | null>(null);
  const switcher = useRef<HTMLDivElement>(null);
  // The first rows come up in turn; another tab's slide in (11-motion §2, §3).
  const arriving = useArrivingRows(
    (tab === "people" ? people : timeline).data !== undefined,
  );
  const timelineList = useQueryLazyList({
    hasNextPage: timeline.hasNextPage,
    isFetchingNextPage: timeline.isFetchingNextPage,
    isFetchNextPageError: timeline.isFetchNextPageError,
    fetchNextPage: timeline.fetchNextPage,
    pageCount: timeline.data?.pages.length ?? 0,
    isPlaceholderData: timeline.isPlaceholderData,
  });
  const peopleList = useQueryLazyList({
    hasNextPage: people.hasNextPage,
    isFetchingNextPage: people.isFetchingNextPage,
    isFetchNextPageError: people.isFetchNextPageError,
    fetchNextPage: people.fetchNextPage,
    pageCount: people.data?.pages.length ?? 0,
    isPlaceholderData: people.isPlaceholderData,
  });
  const rows = timeline.data?.pages.flatMap((page) => page.items) ?? [];
  const peopleRows = people.data?.pages.flatMap((page) => page.items) ?? [];
  const load = queryLoad(facts);
  const list =
    tab === "timeline" ? timeline : tab === "people" ? people : stats;
  return (
    <UnitContext.Provider value={unit}>
      <PageLoad
        load={{
          ...load,
          isError:
            load.isError || (list.data !== undefined && readFailed(list)),
          // 刷新 reads the list on screen too: the numbers first, so what
          // the list then has is not told of as new.
          refetch: async () => {
            const read = await load.refetch();
            return !(await list.refetch()).isError && read;
          },
        }}
      >
        {facts.data && (
          <Page>
            <PageHeader
              refreshable
              back={{ label: activity.title, href: activityPath(activity.id) }}
              title="判定记录"
              description={
                activity.judgeSealed
                  ? "每一次提交和判定器的判定，只有你看得到。别人提交了什么、判定器怎么回复，结束后才看得到。"
                  : "每一次提交和判定器的判定，只有你看得到。"
              }
            />
            <Panel className="p-5">
              <Facts
                // Five of them: three and two, not four and one.
                className={
                  facts.data.pending !== undefined
                    ? "@wide/window:grid-cols-3"
                    : undefined
                }
                items={[
                  {
                    label: "提交",
                    value: `${formatCount(facts.data.judged)} 次`,
                  },
                  {
                    label: "提交的人",
                    value: `${formatCount(facts.data.people)} 人`,
                  },
                  {
                    label: "领到的人",
                    value: `${formatCount(facts.data.claimedPeople)} 人`,
                    note: `发出 ${amountText(facts.data.paid, unit)}${facts.data.selfClaimed ? "，不含你自领的" : ""}`,
                  },
                  // Protocol 5: everyone's pending together (§4.2).
                  ...(facts.data.pending !== undefined
                    ? [
                        {
                          label: "待结算",
                          value: amountText(facts.data.pending, unit),
                        },
                      ]
                    : []),
                  {
                    label: "出错",
                    value: `${formatCount(facts.data.failed)} 次`,
                  },
                ]}
              />
            </Panel>
            <div className="flex flex-col gap-3">
              <div ref={switcher}>
                <Segmented
                  label="判定记录分类"
                  value={tab}
                  onChange={setTab}
                  options={[
                    { value: "timeline", label: "时间线" },
                    { value: "people", label: "按人" },
                    { value: "content", label: "按内容" },
                  ]}
                />
              </div>
              <Reveal show={tab === "timeline"}>
                <Segmented
                  size="sm"
                  label="结果筛选"
                  value={filter}
                  onChange={setFilter}
                  options={filterOptions(five)}
                />
              </Reveal>
              <Reveal show={tab === "people"}>
                <div className="flex flex-wrap items-center gap-2">
                  {(facts.data.people > SEARCHED || search.came) && (
                    <ListSearch
                      search={search}
                      label="搜昵称或用户名"
                      found={
                        people.isPlaceholderData || people.hasNextPage
                          ? null
                          : people.data && peopleRows.length
                      }
                    />
                  )}
                  <Segmented
                    size="sm"
                    label="排序"
                    value={sort}
                    onChange={setSort}
                    options={[
                      { value: "recent", label: "最近" },
                      { value: "most", label: "提交多的" },
                      { value: "claimed", label: "领到的在前" },
                    ]}
                  />
                </div>
              </Reveal>
            </div>
            {tab === "timeline" ? (
              <div className="flex flex-col gap-3">
                <FreshNotice
                  id={`timeline-${filter}`}
                  query={timeline}
                  facts={facts}
                  labelOf={({ judged, failed, wakes }) =>
                    filter === "failed"
                      ? failed > 0
                        ? `有 ${formatCount(failed)} 条新的出错记录`
                        : null
                      : filter === "all"
                        ? orWakes(
                            wakes,
                            submissions({ judged: judged + failed }),
                          )
                        : // How many of them this 筛选 would keep is unknown.
                          anyNew({ judged })
                  }
                  empty={
                    timeline.isSuccess && rows.length === 0 && filter === "all"
                  }
                />
                {/* Those the end settled are no judgment's (§1.1). */}
                <Reveal
                  show={filter === "settled" && activity.status !== "active"}
                >
                  <p className="px-1 text-sm text-ink-3">
                    红包结束时统一结算的人不在这里，每个人领到多少看
                    <button
                      type="button"
                      onClick={() => {
                        setSort("claimed");
                        setTab("people");
                        // The button goes with 时间线: on to 按人.
                        switcher.current
                          ?.querySelectorAll<HTMLElement>("[data-segment]")[1]
                          ?.focus();
                      }}
                      className="text-accent-ink hover:underline"
                    >
                      “按人”
                    </button>
                    。
                  </p>
                </Reveal>
                <ResultLoad
                  id={`timeline-${filter}`}
                  place={filters.indexOf(filter)}
                  load={resultOf(timeline)}
                >
                  {rows.length === 0 ? (
                    filter === "all" ? (
                      <EmptyNote title="还没有人提交" />
                    ) : (
                      <EmptyNote
                        title="没有符合条件的记录"
                        text={
                          filter === "settled" && activity.status !== "active"
                            ? undefined
                            : "换个筛选看看。"
                        }
                      />
                    )
                  ) : (
                    <RecordList
                      rows={rows}
                      arriving={arriving}
                      list={timelineList}
                      onOpen={(user) => setPerson({ user })}
                    />
                  )}
                </ResultLoad>
              </div>
            ) : tab === "people" ? (
              <div className="flex flex-col gap-3">
                <FreshNotice
                  id={`people-${sort}-${search.q}`}
                  query={people}
                  facts={facts}
                  labelOf={(more) =>
                    orWakes(
                      more.wakes,
                      // Whether any is of those found is not known.
                      search.q ? anyNew(more) : submissions(more),
                    )
                  }
                  empty={
                    people.isSuccess && peopleRows.length === 0 && !search.q
                  }
                />
                <ResultLoad
                  id={`people-${sort}-${search.q}`}
                  place={sorts.indexOf(sort)}
                  load={resultOf(people)}
                >
                  {peopleRows.length > 0 ? (
                    <PeopleList
                      rows={peopleRows}
                      arriving={arriving}
                      list={peopleList}
                      five={five}
                      onOpen={(row) => setPerson({ user: row.user, row })}
                    />
                  ) : search.q ? (
                    <EmptyNote
                      title={`没有找到“${search.q}”`}
                      text="换昵称或用户名里的其他字再搜一次。"
                    />
                  ) : (
                    <EmptyNote title="还没有人提交" />
                  )}
                </ResultLoad>
              </div>
            ) : (
              <ContentList
                stats={stats}
                five={five}
                facts={facts}
                attemptList={attemptList}
              />
            )}
            <PersonDialog
              userId={userId}
              activityId={id}
              five={five}
              person={person}
              onClose={() => setPerson(null)}
            />
          </Page>
        )}
      </PageLoad>
    </UnitContext.Provider>
  );
}
