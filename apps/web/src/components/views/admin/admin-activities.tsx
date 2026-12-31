import type { AdminActivityDetail } from "@hb/contracts";
import { adminDayOf, formatCount } from "@hb/contracts";
import {
  Link,
  useLocation,
  useNavigate,
  useRouter,
} from "@tanstack/react-router";
import { ChevronRight, ExternalLink, UsersRound } from "lucide-react";
import { type ReactNode, useEffect, useState } from "react";
import { activityCode } from "../../../lib/activity-route";
import {
  useAdminActivity,
  useAdminUser,
  useStopCode,
  useStopPage,
} from "../../../lib/admin";
import {
  type AdminActivityFilters,
  type AdminActivityRow,
  adminActivityRow,
  anomalyLabels,
  changedCount,
  dayPresets,
  daysText,
  drawDue,
  drawStuckSince,
  endWords,
  filtersOf,
  fundingLabels,
  isOver,
  noFilters,
  playLabels,
  presetOf,
  searchOf,
  sinceOf,
  sortLabels,
  statusLabels,
  takenOf,
  useAdminActivities,
} from "../../../lib/admin-activities";
import { cn } from "../../../lib/cn";
import { openOverlay } from "../../../lib/overlay";
import {
  agoLabel,
  clockLabel,
  fullTime,
  openingLabel,
} from "../../../lib/roster-time";
import { useIdentity } from "../../../lib/session";
import { amountText, fullAmountText, shownAmount } from "../../../lib/units";
import type { AdminSearch } from "../../../router";
import { statusOf } from "../../hongbao/hongbao-card";
import { useOmniboxController } from "../../omnibox/use-omnibox-controller";
import { useQueryLazyList } from "../../page/lazy-list";
import { Callout, EmptyNote } from "../../page/page";
import { Bone, PageLoad, resultOf } from "../../page/page-state";
import { useSearchStep } from "../../shell/use-search-choice";
import { useWindowInfo } from "../../shell/window-info";
import { Button } from "../../ui/button";
import { CopyButton } from "../../ui/copy-button";
import { Segmented, TextInput } from "../../ui/field";
import { MiniEnvelope } from "../../ui/mini-envelope";
import { Reveal, Swap } from "../../ui/reveal";
import { radius, Squircle } from "../../ui/squircle";
import { StatusChip } from "../../ui/status-chip";
import { FilterGroup, type FilterTag, ListFilters } from "./admin-filters";
import {
  AdminFrame,
  DetailRetry,
  DetailRows,
  ListCount,
  ListDetail,
  listLoad,
  SearchBox,
  ToggleChip,
  useSearchText,
} from "./admin-frame";
import { UserLink } from "./admin-links";
import { StopButton } from "./admin-stop";

type Row = AdminActivityRow;

/** As the sender's own lists say it, and when a timed draft opens. */
function statusLine({ record }: Row) {
  const { activity, view, archived } = record;
  const opens = activity.draft ? activity.scheduledOpenAt : undefined;
  const tag = statusOf(view, {
    draft: activity.draft,
    archived,
    scheduled: opens !== undefined,
  });
  return {
    tone: tag.tone,
    text:
      opens === undefined ? tag.text : `${tag.text} · ${openingLabel(opens)}`,
    // 开奖中 is still running (its result is to come).
    ended:
      !activity.draft &&
      Boolean(view.endReason) &&
      view.endReason !== "settling",
  };
}

/** What it is worth in all, 加注 with it. */
function Worth({ row, className }: { row: Row; className?: string }) {
  const { activity } = row.record;
  if (!activity.totalAmount) return null;
  const { text, short } = shownAmount(activity.totalAmount, activity.unit);
  return (
    <span
      className={cn("whitespace-nowrap tabular-nums", className)}
      title={
        short ? fullAmountText(activity.totalAmount, activity.unit) : undefined
      }
    >
      {text}{" "}
      <span className="text-[0.8em] font-normal text-ink-3">
        {activity.unit.unit}
      </span>
    </span>
  );
}

type BarPart = { key: string; of: number; className: string };

/** A 6px bar, filled by parts of 1 (07 §10's thin bars). */
function Bar({ parts, className }: { parts: BarPart[]; className?: string }) {
  return (
    <Squircle radius={3}>
      <span
        aria-hidden="true"
        className={cn("flex h-1.5 overflow-hidden bg-fill-2", className)}
      >
        {parts.map((part) => (
          <span
            key={part.key}
            className={cn(
              "block h-full shrink-0 transition-[width] duration-300",
              part.className,
            )}
            style={{
              width: `${Math.min(1, Math.max(0, part.of)) * 100}%`,
              // Any at all shows.
              minWidth: part.of > 0 ? 3 : 0,
            }}
          />
        ))}
      </span>
    </Squircle>
  );
}

/** How far it has gone, beside its words; none before it opens. */
function Taken({
  row,
  full = false,
  className,
}: {
  row: Row;
  /** With what its pool still holds (代码判定 has no 份). */
  full?: boolean;
  className?: string;
}) {
  const { part, text, left } = takenOf(row);
  const { ended } = statusLine(row);
  if (part === null)
    return text ? <span className={className}>{text}</span> : null;
  return (
    <span className={cn("flex items-center gap-2.5", className)}>
      <Bar
        className="min-w-0 flex-1"
        parts={[
          {
            key: "taken",
            of: part,
            className: ended ? "bg-ink-3/45" : "bg-success",
          },
        ]}
      />
      <span className="shrink-0 tabular-nums">
        {text}
        {full && left && `，还剩 ${left}`}
      </span>
    </span>
  );
}

function RowBody({
  row,
  filters,
}: {
  row: Row;
  filters: AdminActivityFilters;
}) {
  const { activity, scheduleFailure } = row.record;
  const status = statusLine(row);
  // What the list is sorted by reads a shade darker.
  const sorted = (on: boolean) => (on ? "text-ink-2" : undefined);
  return (
    <>
      <MiniEnvelope
        ended={status.ended}
        draft={activity.draft}
        code={activity.participation === "code"}
      />
      <span className="grid min-w-0 flex-1 gap-0.5">
        <span className="flex min-w-0 items-baseline gap-3">
          <span className="min-w-0 flex-1 truncate text-base font-medium text-ink">
            {activity.title}
          </span>
          <Worth
            row={row}
            className="shrink-0 text-base font-medium text-ink"
          />
        </span>
        <span className="flex min-w-0 items-center gap-3">
          <span className="min-w-0 flex-1 truncate text-xs text-ink-3">
            {activity.author.displayName} · {playLabels[activity.mode]} ·{" "}
            <span className={sorted(filters.sort === "new")}>
              {clockLabel(row.createdAt)}
            </span>
            {/* Last: a phone's row cuts this off before the time. */}
            {activity.fish && ` · ${fundingLabels.balance}`}
          </span>
          <StatusChip tone={status.tone} dot>
            {status.text}
          </StatusChip>
        </span>
        {row.failing ? (
          <span className="text-xs text-danger">
            {formatCount(row.failing)} 笔发放异常
          </span>
        ) : activity.draft && scheduleFailure ? (
          <span className="truncate text-xs text-danger">
            定时开放没有成功：{scheduleFailure.reason}
          </span>
        ) : filters.anomaly === "draw" ? (
          <span className="text-xs text-danger">
            该在 {clockLabel(drawDue(row))} 开奖
          </span>
        ) : (
          <Taken
            row={row}
            className={cn(
              "text-xs text-ink-3",
              sorted(filters.sort === "claimed"),
            )}
          />
        )}
      </span>
    </>
  );
}

/**
 * 停用 (07 §10), the one exception to a read-only 红包 tab, for a running
 * 代码判定红包: it stops claims and gives the rest back to its sender (a
 * 🐟额红包's; a 商户直发's shares nobody took are not sent). `atEnd`: it is
 * over, and only its 判定器's last run is given up.
 */
function StopCode({ row, atEnd }: { row: Row; atEnd: boolean }) {
  const { csrfToken } = useIdentity();
  const stop = useStopCode(csrfToken ?? "");
  return (
    <StopButton
      title={`停用「${row.record.activity.title}」？`}
      text={
        atEnd
          ? "红包已经结束，还在等判定器做最后的计算。停用后不再等，每个人按已经算出的金额发放。"
          : row.summary.funding === "balance"
            ? "停用后不能再领，剩下的退回红包作者的🐟额。"
            : "停用后不能再领，未领取的部分不再发放。"
      }
      run={() => stop.mutateAsync(row.id)}
    />
  );
}

/** 停用附带网页 (docs/attached-page-design.md §1): the page goes, for good. */
function StopPage({ row }: { row: Row }) {
  const { csrfToken } = useIdentity();
  const stop = useStopPage(csrfToken ?? "");
  return (
    <StopButton
      title={`停用「${row.record.activity.title}」的附带网页？`}
      text="停用后，这个红包页不再显示附带的网页，不能恢复。"
      run={() => stop.mutateAsync(row.id)}
    >
      停用附带网页
    </StopButton>
  );
}

/**
 * What became of the shares that are sent, each on 付款's own filter, and as
 * many as the list it opens. 发放异常 are among 没发完's.
 */
const payParts = [
  { key: "confirmed", label: "已发放", state: "confirmed", dot: "bg-success" },
  { key: "pending", label: "没发完", state: "open", dot: "bg-ink-3/45" },
  {
    key: "attention",
    label: "其中发放异常",
    state: "attention",
    dot: "bg-warning",
  },
  { key: "failed", label: "发放失败", state: "failed", dot: "bg-danger" },
] as const;

/** The same on a 三方积分's 发放记录, where its payouts are. */
const payoutFilters = {
  confirmed: "confirmed",
  pending: "waiting",
  attention: "waiting",
  failed: "failed",
} as const;

/**
 * 发放: how many of its shares have reached their claimants, as one bar,
 * and each part's own list a tap away. A 🐟额红包 credits its claimants as
 * they claim, so it has none.
 */
function Payments({ row, detail }: { row: Row; detail: AdminActivityDetail }) {
  const { payments } = detail;
  const { funding, points } = row.summary;
  const shown = payParts.filter(({ key }) => payments[key] > 0);
  const className =
    "press flex w-full items-center gap-2.5 px-2 py-1.5 text-sm text-ink hover:bg-fill-2";
  return (
    <section aria-label="发放" className="grid gap-2">
      <h3 className="flex items-baseline justify-between text-sm font-medium text-ink">
        发放
        <span className="font-normal text-ink-3 tabular-nums">
          {formatCount(payments.total)} 笔
        </span>
      </h3>
      <Bar
        parts={shown.map(({ key, dot }) => ({
          key,
          of:
            (payments[key] - (key === "pending" ? payments.attention : 0)) /
            payments.total,
          className: dot,
        }))}
      />
      <ul className="-mx-2 grid">
        {shown.map(({ key, label, state, dot }) => {
          const line = (
            <>
              <span
                aria-hidden="true"
                className={cn(
                  "size-2 shrink-0 rounded-full",
                  dot,
                  key === "attention" && "ms-4.5",
                )}
              />
              <span className="flex-1">{label}</span>
              <span className="tabular-nums">
                {formatCount(payments[key])}
                <span className="sr-only"> 笔</span>
              </span>
              <ChevronRight
                className="size-4 shrink-0 text-ink-3"
                aria-hidden="true"
              />
            </>
          );
          return (
            <li key={key}>
              <Squircle radius={radius.row}>
                {points ? (
                  <Link
                    to="/admin/points/$id/records"
                    params={{ id: points.id }}
                    search={{
                      tab: "hongbao",
                      hongbao: row.id,
                      filter: payoutFilters[key],
                    }}
                    className={className}
                  >
                    {line}
                  </Link>
                ) : funding === "points" ? (
                  // Which one it is, 三方积分's page finds by itself.
                  <Link
                    to="/admin/points"
                    search={{ hongbao: row.id }}
                    className={className}
                  >
                    {line}
                  </Link>
                ) : (
                  <Link
                    to="/admin/payments"
                    search={{ activity: row.id, state }}
                    className={className}
                  >
                    {line}
                  </Link>
                )}
              </Squircle>
            </li>
          );
        })}
      </ul>
    </section>
  );
}

/** Another site's page, in a new tab. */
function OutLink({ href, children }: { href: string; children: ReactNode }) {
  return (
    <a
      href={href}
      target="_blank"
      rel="noreferrer noopener"
      className="rounded-[4px] underline decoration-ink-3/50 underline-offset-3 transition-colors hover:decoration-ink"
    >
      {children}
      <ExternalLink
        aria-hidden="true"
        className="ms-1 inline size-3.5 align-[-0.15em] text-ink-3"
      />
      <span className="sr-only">（在新标签页打开）</span>
    </a>
  );
}

/** A moment on a detail's row, the full time under a resting mouse. */
const Moment = ({ at }: { at: number }) => (
  <time dateTime={new Date(at).toISOString()} title={fullTime(at)}>
    {clockLabel(at)}
  </time>
);

function Detail({ row, onRoster }: { row: Row; onRoster: () => void }) {
  const { leaveTo } = useOmniboxController();
  const query = useAdminActivity(row.id);
  const more: AdminActivityDetail | undefined = query.data?.activity;
  const { activity, view, raise } = row.record;
  const status = statusLine(row);
  const draw = activity.mode === "timed_draw";
  const code = activity.participation === "code";
  // Read with the detail: a short grey bar until it is in.
  const later = (value: (detail: AdminActivityDetail) => ReactNode) =>
    more ? value(more) : query.isError ? "—" : <Bone className="h-3 w-28" />;
  const stuck = more ? drawStuckSince(more) : null;
  const running = !activity.draft && !view.endReason;
  // Its payments are read with the detail; their place is kept from the
  // start, as someone has claimed and the money is sent on.
  const sent = more
    ? more.payments.total > 0
    : row.claimedCount > 0 && !activity.fish && !query.isError;
  const points = row.summary.points;
  const failure = activity.draft ? row.record.scheduleFailure : undefined;
  return (
    // A flex column: a notice that comes in with the detail opens in place.
    <div className="flex flex-col gap-4">
      <div className="grid gap-1">
        <div className="flex items-start justify-between gap-3">
          <p className="min-w-0 text-base font-semibold text-ink [overflow-wrap:anywhere]">
            {activity.title}
          </p>
          <StatusChip tone={status.tone} dot>
            {status.text}
          </StatusChip>
        </div>
        <p className="text-sm text-ink-3">
          <UserLink
            id={row.authorId}
            name={activity.author.displayName}
            username={activity.author.username}
          />{" "}
          · {playLabels[activity.mode]}
        </p>
      </div>
      {failure && (
        <Callout tone="danger" title="定时开放没有成功">
          {failure.reason}
        </Callout>
      )}
      <Reveal show={stuck !== null}>
        <Callout tone="danger" title="开奖卡住了">
          {stuck !== null &&
            `该在 ${clockLabel(stuck)} 开奖（${agoLabel(stuck)}），到现在还没有结果。系统每 5 分钟会再试一次。`}
        </Callout>
      </Reveal>
      <Reveal show={running && Boolean(more?.code?.pausedAt)}>
        <Callout tone="warning" title="已暂停领取">
          {more?.code?.pausedAt &&
            `${more.code.pausedByWake ? "判定器定时更新红包时出错" : `判定器连续出错 ${more.code.failuresInRow} 次`}，${clockLabel(more.code.pausedAt)} 起不能领取。`}
        </Callout>
      </Reveal>
      <div className="grid gap-2">
        <Worth row={row} className="text-xl font-semibold text-ink" />
        <Taken row={row} full className="text-sm text-ink-2" />
      </div>
      <Reveal show={sent}>
        <Swap id={more ? "read" : "reading"}>
          {more ? (
            <Payments row={row} detail={more} />
          ) : (
            <div className="grid gap-3.5 py-1">
              <Bone className="h-3 w-12" />
              <Bone className="h-1.5 w-full" />
              <Bone className="h-3 w-28" />
            </div>
          )}
        </Swap>
      </Reveal>
      <DetailRows
        rows={[
          ...(activity.draft
            ? [{ label: "创建", value: <Moment at={row.createdAt} /> }]
            : [
                {
                  label: "开放",
                  value: <Moment at={row.openedAt ?? row.createdAt} />,
                },
              ]),
          ...(isOver(row)
            ? [
                {
                  label: "结束",
                  value: (
                    <>
                      <Moment at={row.endedAt ?? view.deadlineAt} />
                      {later((detail) => {
                        const why = endWords(detail);
                        return why && <span className="block">{why}</span>;
                      })}
                    </>
                  ),
                },
              ]
            : [
                {
                  label: draw ? "开奖" : "截止",
                  // A draft's duration only starts counting when it opens.
                  value: row.summary.deadlineAt ? (
                    <Moment at={Date.parse(row.summary.deadlineAt)} />
                  ) : (
                    "开放后开始计时"
                  ),
                },
              ]),
          ...(draw && !activity.draft
            ? [
                {
                  label: "中奖",
                  value: later((detail) =>
                    detail.drawPublishedAt ? (
                      detail.drawState === "empty" ? (
                        // Also one stopped before its draw, whoever signed up.
                        detail.registeredCount > 0 ? (
                          "没有开奖"
                        ) : (
                          "没有人报名"
                        )
                      ) : (
                        <>
                          {formatCount(row.claimedCount)} 人，
                          <Moment at={detail.drawPublishedAt} /> 开的奖
                        </>
                      )
                    ) : (
                      `抽 ${formatCount(activity.shares)} 人`
                    ),
                  ),
                },
              ]
            : []),
          {
            label: "从哪发",
            value: points
              ? `三方积分「${points.name}」`
              : `${fundingLabels[row.summary.funding ?? "merchant"]}${row.paymentMode === "simulation" ? "（模拟付款）" : ""}`,
          },
          ...(raise
            ? [
                {
                  label: "加注",
                  value: `${amountText(raise.amount, activity.unit)}（${formatCount(raise.people)} 人，${formatCount(raise.count)} 笔）`,
                },
              ]
            : []),
          {
            label: "参与方式",
            value: code
              ? "代码判定"
              : row.participationMode === "password"
                ? later(
                    (detail) =>
                      `口令 ${detail.passwordCount} 个${activity.pageOnly ? "，已关闭首页领取" : ""}`,
                  )
                : "无需口令",
          },
          ...(row.summary.topicUrl
            ? [
                {
                  label: "关联帖子",
                  value: (
                    <OutLink href={row.summary.topicUrl}>
                      linux.do/t/topic/{row.topicId}/{row.postNumber}
                    </OutLink>
                  ),
                },
              ]
            : []),
          {
            label: "附带网页",
            value: later(({ page }) =>
              page ? (
                <>
                  <OutLink href={page.url}>
                    {page.url.replace(/^https?:\/\//u, "")}
                  </OutLink>
                  {page.stoppedAt && (
                    <span className="block text-ink-3">
                      <Moment at={page.stoppedAt} /> 由{" "}
                      {page.stoppedBy ?? "站长"} 停用
                    </span>
                  )}
                </>
              ) : (
                "没有"
              ),
            ),
          },
          // 代码判定红包: its fingerprint and how its code is doing; never
          // the code or anyone's input.
          ...(code
            ? [
                {
                  label: "判定器",
                  value: later((detail) =>
                    !detail.code ? (
                      "—"
                    ) : (
                      <>
                        {detail.code.stoppedAt ? (
                          <>
                            <Moment at={detail.code.stoppedAt} /> 由{" "}
                            {detail.code.stoppedBy ?? "站长"} 停用
                          </>
                        ) : detail.code.pausedByWake ? (
                          "定时更新时出错"
                        ) : detail.code.failuresInRow > 0 ? (
                          `连续出错 ${detail.code.failuresInRow} 次`
                        ) : (
                          "没有出错"
                        )}
                        <span
                          className="block truncate font-mono text-xs text-ink-3"
                          title={detail.code.fingerprint}
                        >
                          {detail.code.fingerprint}
                        </span>
                      </>
                    ),
                  ),
                },
              ]
            : []),
          {
            label: "红包编号",
            value: (
              <span className="flex items-start gap-1">
                <span className="min-w-0 font-mono text-xs leading-5">
                  {row.id}
                </span>
                <CopyButton value={row.id} label="红包编号" />
              </span>
            ),
          },
          {
            label: "表情码",
            value: (
              <span className="font-emoji text-xs">{activityCode(row.id)}</span>
            ),
          },
        ]}
      />
      <DetailRetry query={query} />
      <div className="flex flex-wrap gap-2">
        {!activity.draft && (
          <Button
            size="sm"
            onClick={() => void leaveTo({ to: "activity", id: row.id })}
          >
            打开红包
          </Button>
        )}
        {!activity.draft && (
          <Button
            id={`roster-entry-${row.id}`}
            size="sm"
            variant="quiet"
            aria-haspopup="dialog"
            onClick={onRoster}
          >
            <UsersRound aria-hidden="true" />
            名单
          </Button>
        )}
        {code &&
          (running || more?.code?.waitsForEnd) &&
          more?.code &&
          !more.code.stoppedAt && (
            <StopCode row={row} atEnd={more.code.waitsForEnd === true} />
          )}
        {more?.page && !more.page.stoppedAt && <StopPage row={row} />}
      </div>
    </div>
  );
}

const optionsOf = <T extends string>(labels: Record<T, string>) =>
  (Object.entries(labels) as [T, string][]).map(([value, label]) => ({
    value,
    label,
  }));
const withAll = <T extends string>(labels: Record<T, string>) => [
  { value: "" as const, label: "全部" },
  ...optionsOf(labels),
];

/** 创建时间: the usual days, or any two. */
function DayFilter({
  filters,
  onChange,
}: {
  filters: AdminActivityFilters;
  onChange: (patch: Partial<AdminActivityFilters>) => void;
}) {
  const today = adminDayOf(Date.now());
  // An order over many starts from its own first day: shown as it is.
  const from = sinceOf(filters);
  const preset = presetOf(from, filters.to);
  return (
    <div className="flex flex-col items-start gap-2.5 @wide/window:items-end">
      <Segmented
        size="sm"
        label="创建时间"
        value={
          preset?.value ?? (from === null && filters.to === null ? "" : "other")
        }
        onChange={(value) => {
          const chosen = dayPresets.find((each) => each.value === value);
          onChange({
            from: chosen ? adminDayOf(Date.now(), chosen.back) : null,
            to: null,
          });
        }}
        options={[
          // The largest is never looked for among all of them.
          ...(filters.sort === "new" ? [{ value: "", label: "全部" }] : []),
          ...dayPresets.map(({ value, label }) => ({ value, label })),
        ]}
      />
      <div className="flex flex-wrap items-center gap-2">
        <TextInput
          type="date"
          aria-label="开始日期"
          className="w-fit"
          max={filters.to ?? today}
          value={from ?? ""}
          onChange={(event) => onChange({ from: event.target.value || null })}
        />
        <span className="text-sm text-ink-3">到</span>
        <TextInput
          type="date"
          aria-label="结束日期"
          className="w-fit"
          min={filters.from ?? undefined}
          max={today}
          value={filters.to ?? ""}
          onChange={(event) => onChange({ to: event.target.value || null })}
        />
      </div>
    </div>
  );
}

/**
 * /admin/activities 红包: every 红包 (drafts too), newest first unless
 * sorted otherwise, searched and narrowed by the server; the detail says
 * how it went, why it ended and what became of its payments. Read-only but
 * for the 站长's two stops: an admin cannot change, end or delete someone
 * else's 红包 (production has no such action).
 */
export function AdminActivities({ search }: { search: AdminSearch }) {
  const navigate = useNavigate({ from: "/admin/activities" });
  const { roomy } = useWindowInfo();
  const write = (patch: Partial<AdminSearch>) =>
    void navigate({
      search: (prev) => ({ ...prev, ...patch }),
      replace: true,
      // Kept: whether the chosen row was a step (useSearchStep).
      state: true,
    });
  const text = useSearchText(search.q, (q) => write({ q }));
  // In the address, so a reload, the way back or a link from another page
  // (概览's 开奖卡住, a day's column) finds them.
  const filters = filtersOf(search);
  const setFilters = (patch: Partial<AdminActivityFilters>) =>
    write(searchOf({ ...filters, ...patch }));
  // The chosen row, in the address too: its detail opens, listed or not.
  const selected = useSearchStep("id");
  // 名单 is drawn under a window dialog (PanelDialog): on a narrow window
  // the detail closes first, and is there again once 名单 has.
  const router = useRouter();
  const roster = useLocation({
    select: (location) => location.state.panel === "roster",
  });
  const [rosterNext, setRosterNext] = useState<string | null>(null);
  const openRoster = (id: string) =>
    roomy
      ? openOverlay(router, { panel: "roster", panelFor: id })
      : setRosterNext(id);
  useEffect(() => {
    if (rosterNext === null) return;
    if (roster) setRosterNext(null);
    else openOverlay(router, { panel: "roster", panelFor: rosterNext });
  }, [rosterNext, roster, router]);
  const aside = !roomy && (roster || rosterNext !== null);
  // From a user's detail; one the server would refuse is shown, not sent.
  const authorId =
    search.author && search.author.length <= 128 ? search.author : null;
  const listQuery = useAdminActivities(filters, { q: text.q, authorId });
  const detail = useAdminActivity(selected.value);
  const busy = listQuery.isPlaceholderData;
  const list = useQueryLazyList({
    hasNextPage: listQuery.hasNextPage && !busy,
    isFetchingNextPage: listQuery.isFetchingNextPage,
    isFetchNextPageError: listQuery.isFetchNextPageError,
    fetchNextPage: listQuery.fetchNextPage,
    pageCount: listQuery.data?.pages.length ?? 0,
  });
  const pages = listQuery.data?.pages ?? [];
  const total = pages[0]?.total;
  // Counted to a thousand: "1000 个以上" past it.
  const over = pages[0]?.totalOver === true;
  const seen = new Set<string>();
  const rows: Row[] = pages
    .flatMap((page) => page.items)
    .filter((item) => !seen.has(item.id) && Boolean(seen.add(item.id)))
    .map(adminActivityRow);
  // The filter's name: from the rows, otherwise read (or cached from the
  // user's detail it came from).
  const authorRow = rows.find((row) => authorId && row.authorId === authorId);
  const author = useAdminUser(
    authorId,
    listQuery.data !== undefined && !busy && !authorRow,
  );
  const authorName =
    authorId === null
      ? "编号无效"
      : (authorRow?.author.displayName ??
        author.data?.user.displayName ??
        (author.isError ? authorId : "…"));
  // Each condition in force, removable on its own.
  const tag = (
    key: string,
    label: string | null,
    clear: Partial<AdminActivityFilters>,
  ): FilterTag => ({
    key,
    label: label ?? "",
    onClear: () => setFilters(clear),
  });
  const since = filters.from === null && filters.to === null;
  const tags: FilterTag[] = [
    {
      key: "author",
      label: search.author ? `红包作者：${authorName}` : "",
      onClear: () => write({ author: undefined }),
    },
    tag("anomaly", filters.anomaly && anomalyLabels[filters.anomaly], {
      anomaly: null,
    }),
    tag(
      "sort",
      filters.sort === "new"
        ? null
        : // The days it goes by, when none were chosen.
          `${sortLabels[filters.sort]}${since ? "，近 30 天" : ""}`,
      { sort: "new" },
    ),
    tag("status", filters.status && statusLabels[filters.status], {
      status: null,
    }),
    tag("play", filters.play && playLabels[filters.play], { play: null }),
    tag("funding", filters.funding && `从${fundingLabels[filters.funding]}发`, {
      funding: null,
    }),
    tag("days", daysText(filters), { from: null, to: null }),
  ];
  const chosen = detail.data?.activity;

  return (
    // The search and filters stay once shown; the list loads in place.
    <PageLoad
      load={listLoad(listQuery, selected.value ? detail : null)}
      area
      frame
    >
      <AdminFrame>
        <div className="flex flex-wrap items-center gap-2">
          <SearchBox
            label="搜索红包"
            value={text.value}
            onChange={text.onChange}
            maxLength={2048}
            placeholder="标题、@用户名、编号、表情码或链接"
          />
          <ListFilters
            title="筛选红包"
            changed={changedCount(filters)}
            onClear={() => setFilters(noFilters)}
            total={total}
            unit="个"
            over={over}
            busy={busy}
            tags={tags}
            width="32rem"
          >
            <FilterGroup title="排序" inline>
              <Segmented
                size="sm"
                label="排序"
                value={filters.sort}
                onChange={(sort) => setFilters({ sort })}
                options={optionsOf(sortLabels)}
              />
            </FilterGroup>
            <FilterGroup title="状态" inline>
              <Segmented
                size="sm"
                label="状态"
                value={filters.status ?? ""}
                onChange={(status) => setFilters({ status: status || null })}
                options={withAll(statusLabels)}
              />
            </FilterGroup>
            <FilterGroup title="要留意的" inline>
              <Segmented
                size="sm"
                label="要留意的"
                value={filters.anomaly ?? ""}
                onChange={(anomaly) => setFilters({ anomaly: anomaly || null })}
                options={withAll(anomalyLabels)}
              />
            </FilterGroup>
            <FilterGroup title="玩法">
              <div className="flex flex-wrap gap-2">
                {optionsOf(playLabels).map(({ value, label }) => (
                  <ToggleChip
                    key={value}
                    pressed={filters.play === value}
                    onChange={(on) => setFilters({ play: on ? value : null })}
                  >
                    {label}
                  </ToggleChip>
                ))}
              </div>
            </FilterGroup>
            <FilterGroup title="从哪发" inline>
              <div className="flex flex-col items-start gap-2 @wide/window:items-end">
                <Segmented
                  size="sm"
                  label="从哪发"
                  value={filters.funding ?? ""}
                  onChange={(funding) =>
                    setFilters({ funding: funding || null })
                  }
                  options={withAll(fundingLabels)}
                />
                <Reveal show={filters.sort === "amount" && !filters.funding}>
                  <p className="text-xs text-ink-3">
                    三方积分的单位不一样，按金额排时没有算进来。
                  </p>
                </Reveal>
              </div>
            </FilterGroup>
            <FilterGroup title="创建时间" inline>
              <DayFilter filters={filters} onChange={setFilters} />
            </FilterGroup>
          </ListFilters>
          <ListCount total={total} unit="个" over={over} busy={busy} />
        </div>
        <ListDetail
          items={rows}
          list={list}
          listKey={JSON.stringify([text.q, filters, authorId])}
          total={over ? undefined : total}
          load={resultOf(listQuery)}
          selectedId={aside ? null : selected.value}
          onSelect={selected.select}
          chosen={chosen ? adminActivityRow(chosen) : null}
          chosenRead={detail}
          placeholder="点一个红包看详情。"
          unit="个"
          noun="红包"
          empty={
            filters.anomaly === "draw" ? (
              <EmptyNote
                title="没有卡住的开奖"
                text="到了开奖时间，过了 10 分钟还没有结果的会列在这里。"
              />
            ) : (
              <EmptyNote title="没有符合条件的红包" text="换个筛选看看。" />
            )
          }
          row={(row) => <RowBody row={row} filters={filters} />}
          detail={(row) => (
            <Detail row={row} onRoster={() => openRoster(row.id)} />
          )}
        />
      </AdminFrame>
    </PageLoad>
  );
}
