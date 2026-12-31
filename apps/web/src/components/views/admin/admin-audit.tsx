import {
  ADMIN_AUDIT_GROUPS,
  ADMIN_AUDIT_KIND_LABELS,
  type AdminAuditEntry,
  type AdminAuditGroup,
  type AdminAuditKind,
  adminAuditKindsOf,
  adminDayOf,
  adminDayRange,
  formatCount,
} from "@hb/contracts";
import { Link, useNavigate } from "@tanstack/react-router";
import { ChevronRight } from "lucide-react";
import type { ReactNode } from "react";
import { useAdminList } from "../../../lib/admin";
import { auditWords } from "../../../lib/admin-audit-words";
import { cn } from "../../../lib/cn";
import { fullTime } from "../../../lib/roster-time";
import { useIdentity } from "../../../lib/session";
import type { AdminSearch } from "../../../router";
import { LazyListEnd, useQueryLazyList } from "../../page/lazy-list";
import { EmptyNote, PageSection, Panel } from "../../page/page";
import { PageLoad, ResultLoad, resultOf } from "../../page/page-state";
import { TextInput } from "../../ui/field";
import { useArrivingRows } from "../../ui/first-show";
import { Segmented } from "../../ui/segmented";
import { radius, Squircle } from "../../ui/squircle";
import { StatusChip } from "../../ui/status-chip";
import { FilterGroup, ListFilters } from "./admin-filters";
import {
  AdminFrame,
  listLoad,
  SearchBox,
  ToggleChip,
  useSearchText,
} from "./admin-frame";
import type { AdminListPath } from "./admin-links";

// 网站管理 · 操作记录 (redesign/07 §10): what the 站长 changed, by day, each
// line saying what went from what to what and opening it where it is. Kept
// for good; the 🐟 a 站长 moves is read from 🐟额's own records, so what was
// done before it was listed here shows too.

/** The switch over the list; 设置, 停用 and 🐟额 hold several kinds (筛选). */
const groups: { value: AdminAuditGroup | "all"; label: string }[] = [
  { value: "all", label: "全部" },
  { value: "settings", label: "设置" },
  { value: "stops", label: "停用" },
  { value: "balance", label: "🐟额" },
  { value: "judge_square", label: "判定器广场" },
  { value: "points", label: "三方积分" },
  { value: "roadmap", label: "施工" },
];

const same = (a: readonly string[], b: readonly string[]) =>
  a.length === b.length && a.every((item) => b.includes(item));

/** The group these kinds are the whole of; null for a pick of their own. */
const groupOf = (kinds: AdminAuditKind[]) =>
  (Object.keys(ADMIN_AUDIT_GROUPS) as AdminAuditGroup[]).find((group) =>
    same(ADMIN_AUDIT_GROUPS[group], kinds),
  ) ?? null;

/** Kinds as the address keeps them: a whole group by its name. */
function typeOf(kinds: AdminAuditKind[], all: AdminAuditKind[]) {
  if (kinds.length === 0 || same(kinds, all)) return undefined;
  return groupOf(kinds) ?? kinds.join(",");
}

/** "2026-12-05" as 12月5日, with its year when that is not this one. */
function dayName(day: string, today: string) {
  const [year = "", month, date] = day.split("-");
  return `${today.startsWith(year) ? "" : `${year}年`}${Number(month)}月${Number(date)}日`;
}

/** 🐟额's settings that 网站设置 has in groups of their own. */
const balanceParts: Record<string, string> = {
  hongbaoEnabled: "hongbao",
  raiseEnabled: "hongbao",
  pageEnabled: "hongbao",
  tipEnabled: "hongbao",
  tipPasswordFreeEnabled: "hongbao",
  creditVerifyEnabled: "payout",
  claimConvertEnabled: "payout",
  claimConvertFeePercent: "payout",
};

/** The group a 🐟额 change was in: that of the first setting it moved. */
function balancePart({ before, after }: AdminAuditEntry) {
  const moved = Object.keys(after).find(
    (key) => key in before && before[key] !== after[key],
  );
  return balanceParts[moved ?? ""] ?? "balance";
}

/** Where a change is now: the setting's group, the 红包, the person … */
function placeOf(entry: AdminAuditEntry): {
  to: AdminListPath | "/admin";
  search: AdminSearch;
} | null {
  const settings = (part: string) => ({
    to: "/admin/settings" as const,
    search: { part },
  });
  // One row in one of 🐟额's lists: the ledger's row is the entry's own id.
  const balance = (status: string) => ({
    to: "/admin/balance" as const,
    search: { status, id: entry.id },
  });
  switch (entry.type) {
    case "attempt_rate_limits":
      return settings("claim");
    case "balance_settings":
      return settings(balancePart(entry));
    case "share_quota_settings":
      return settings("share");
    case "judge_settings":
      return { to: "/admin/judge", search: { part: "settings" } };
    case "platform_app":
      return settings("app");
    case "notice_settings":
      return settings("notice");
    case "mini_settings":
      return settings("mini");
    case "personal_token_settings":
      return settings("tokens");
    case "points_settings":
      return { to: "/admin/points", search: {} };
    case "balance_adjustment":
      return balance("adjustments");
    case "topup_confirm":
      return balance("all");
    case "withdrawal_release":
      return balance("withdrawals");
    case "plus_cancel":
      return entry.balance
        ? {
            to: "/admin/users",
            search: { id: entry.balance.userId, part: "fish" },
          }
        : null;
    case "code_stop":
    case "page_stop":
      return entry.activity
        ? { to: "/admin/activities", search: { id: entry.activity.id } }
        : null;
    case "backend_stop":
      return { to: "/admin/judge", search: { part: "backends" } };
    case "tip_stop":
      return entry.tipCard
        ? { to: "/admin/users", search: { id: entry.tipCard.ownerId } }
        : null;
    case "token_stop":
      return entry.token
        ? {
            to: "/admin/users",
            search: { id: entry.token.ownerId, part: "tokens" },
          }
        : null;
    // 概览 says whether it is still paused.
    case "payment_pause":
      return { to: "/admin", search: {} };
    case "points":
      return entry.points
        ? { to: "/admin/points", search: { id: entry.points.id } }
        : null;
    case "roadmap":
      return entry.roadmap
        ? { to: "/admin/roadmap", search: { id: entry.roadmap.openId } }
        : null;
    default:
      return null;
  }
}

/**
 * One entry, by its kind too: 停用红包 and 停用附带网页 are kept on the 红包
 * itself, so one with both stopped is two entries of one id.
 */
const keyOf = ({ type, id }: AdminAuditEntry) => `${type}:${id}`;

/** One line: a link to what it changed, wherever that is. */
function EntryLink({
  entry,
  children,
}: {
  entry: AdminAuditEntry;
  children: ReactNode;
}) {
  const className = "press flex w-full items-start gap-3 p-3 hover:bg-fill-2";
  const place = placeOf(entry);
  // The link itself is the squircle: its hover fill and focus ring follow it.
  if (entry.judge)
    return (
      <Squircle radius={radius.row}>
        <Link
          to="/judges/$judgeId"
          params={{ judgeId: entry.judge.id }}
          className={className}
        >
          {children}
        </Link>
      </Squircle>
    );
  return place ? (
    <Squircle radius={radius.row}>
      <Link to={place.to} search={place.search} className={className}>
        {children}
      </Link>
    </Squircle>
  ) : (
    <div className="flex w-full items-start gap-3 p-3">{children}</div>
  );
}

function Entry({ entry, viewer }: { entry: AdminAuditEntry; viewer: string }) {
  const { changes, text, note } = auditWords(entry);
  // The day is over the group, so a line has its clock, by the same
  // Beijing day the 日期 filter goes by.
  const clock = new Date(entry.createdAt + 8 * 3_600_000)
    .toISOString()
    .slice(11, 16);
  return (
    <EntryLink entry={entry}>
      <span className="flex min-w-0 flex-1 flex-col gap-1.5 @wide/window:flex-row @wide/window:gap-3">
        <span className="flex shrink-0 items-center gap-3 @wide/window:w-44">
          <time
            dateTime={new Date(entry.createdAt).toISOString()}
            title={
              entry.nextVersion > 0
                ? `${fullTime(entry.createdAt)}，保存成第 ${entry.nextVersion} 版`
                : fullTime(entry.createdAt)
            }
            className="w-10 text-sm text-ink-3 tabular-nums"
          >
            {clock}
          </time>
          <StatusChip>{ADMIN_AUDIT_KIND_LABELS[entry.type]}</StatusChip>
        </span>
        <span className="grid min-w-0 flex-1 gap-1 text-sm leading-6 text-ink [overflow-wrap:anywhere]">
          {changes.map((change) => (
            <span key={change.label}>
              {change.label}{" "}
              <span className="text-ink-3">{change.before} →</span>{" "}
              <span className="font-medium">{change.after}</span>
            </span>
          ))}
          {text && <span>{text}</span>}
          {note && <span className="text-ink-2">{note}</span>}
          {/* One 站长: said only when it was another account. */}
          {entry.actorUserId !== viewer && (
            <span className="text-xs text-ink-3">
              由 {entry.actorDisplayName} 操作
            </span>
          )}
        </span>
      </span>
      {(entry.judge || placeOf(entry)) && (
        <ChevronRight
          className="mt-1 size-4 shrink-0 text-ink-3"
          aria-hidden="true"
        />
      )}
    </EntryLink>
  );
}

export function AdminAudit({ search }: { search: AdminSearch }) {
  const { user } = useIdentity();
  const navigate = useNavigate({ from: "/admin/audit" });
  // Read from the address each time: a link here from a page's own 操作记录
  // changes the filter of a list already open.
  const write = (next: AdminSearch) =>
    void navigate({
      search: (current) => ({ ...current, ...next }),
      replace: true,
    });
  const text = useSearchText(search.q, (q) => write({ q }));
  const every = adminAuditKindsOf(undefined) ?? [];
  const kinds = adminAuditKindsOf(search.type) ?? every;
  const whole = same(kinds, every);
  const group = whole ? null : groupOf(kinds);
  const { from, before } = adminDayRange(search.from, search.to);
  const listQuery = useAdminList("audit", {
    type: typeOf(kinds, every),
    q: text.q || undefined,
    from: from === null ? undefined : String(from),
    to: before === null ? undefined : String(before - 1),
  });
  const busy = listQuery.isPlaceholderData;
  // The first days come up in turn (11-motion §2).
  const arriving = useArrivingRows(listQuery.data !== undefined);
  const list = useQueryLazyList({
    hasNextPage: listQuery.hasNextPage && !busy,
    isFetchingNextPage: listQuery.isFetchingNextPage,
    isFetchNextPageError: listQuery.isFetchNextPageError,
    fetchNextPage: listQuery.fetchNextPage,
    pageCount: listQuery.data?.pages.length ?? 0,
  });
  const pages = listQuery.data?.pages ?? [];
  const total = pages[0]?.total;
  const today = adminDayOf(Date.now());
  const yesterday = adminDayOf(Date.now(), 1);
  const seen = new Set<string>();
  const days: { day: string; entries: AdminAuditEntry[] }[] = [];
  for (const entry of pages.flatMap((page) => page.items)) {
    if (seen.has(keyOf(entry))) continue;
    seen.add(keyOf(entry));
    const day = adminDayOf(entry.createdAt);
    const last = days.at(-1);
    if (last?.day === day) last.entries.push(entry);
    else days.push({ day, entries: [entry] });
  }
  const picked = !whole && group === null;
  const dated = from !== null || before !== null;
  const name = (day: string | undefined) => dayName(day ?? "", today);
  const clear = { type: undefined, from: undefined, to: undefined };
  const toggle = (kind: AdminAuditKind, on: boolean) => {
    const now = whole ? [] : kinds;
    write({
      type: typeOf(
        every.filter((item) => (item === kind ? on : now.includes(item))),
        every,
      ),
    });
  };

  return (
    // The search and the switch stay once shown; the list loads in place.
    <PageLoad load={listLoad(listQuery)} area frame>
      <AdminFrame>
        <div className="flex min-w-0 flex-col gap-3">
          {/* In a row of its own it scrolls in itself on a 360px phone. */}
          <div className="flex">
            <Segmented
              size="sm"
              label="看哪些操作"
              // A pick across groups lights none of them: its tag says it.
              value={
                whole
                  ? "all"
                  : (groups.find(
                      ({ value }) =>
                        value !== "all" &&
                        kinds.every((kind) =>
                          (
                            ADMIN_AUDIT_GROUPS[
                              value
                            ] as readonly AdminAuditKind[]
                          ).includes(kind),
                        ),
                    )?.value ?? ("" as "all"))
              }
              options={groups}
              onChange={(value) =>
                write({ type: value === "all" ? undefined : value })
              }
            />
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <SearchBox
              label="搜索操作记录"
              value={text.value}
              onChange={text.onChange}
              maxLength={100}
              placeholder="搜索标题、名字、原因或设置"
            />
            <ListFilters
              title="筛选操作记录"
              changed={Number(picked) + Number(dated)}
              onClear={() => write(clear)}
              total={total}
              unit="条"
              busy={busy}
              width="34rem"
              tags={[
                {
                  key: "type",
                  label: picked
                    ? kinds.length > 2
                      ? `${kinds.length} 种操作`
                      : kinds
                          .map((kind) => ADMIN_AUDIT_KIND_LABELS[kind])
                          .join("、")
                    : "",
                  onClear: () => write({ type: undefined }),
                },
                {
                  key: "date",
                  label: !dated
                    ? ""
                    : from !== null && before !== null
                      ? search.from === search.to
                        ? name(search.from)
                        : `${name(search.from)}到${name(search.to)}`
                      : from !== null
                        ? `${name(search.from)}起`
                        : `到${name(search.to)}为止`,
                  onClear: () => write({ from: undefined, to: undefined }),
                },
              ]}
            >
              <FilterGroup title="日期">
                <div className="flex flex-wrap items-center gap-2">
                  <TextInput
                    type="date"
                    aria-label="开始日期"
                    className="w-fit"
                    max={search.to ?? today}
                    value={from === null ? "" : (search.from ?? "")}
                    onChange={(event) =>
                      write({ from: event.target.value || undefined })
                    }
                  />
                  <span className="text-sm text-ink-3">到</span>
                  <TextInput
                    type="date"
                    aria-label="结束日期"
                    className="w-fit"
                    min={search.from}
                    max={today}
                    value={before === null ? "" : (search.to ?? "")}
                    onChange={(event) =>
                      write({ to: event.target.value || undefined })
                    }
                  />
                </div>
              </FilterGroup>
              <FilterGroup title="类型">
                <div className="flex flex-wrap gap-2">
                  {every.map((kind) => (
                    <ToggleChip
                      key={kind}
                      pressed={!whole && kinds.includes(kind)}
                      onChange={(on) => toggle(kind, on)}
                    >
                      {ADMIN_AUDIT_KIND_LABELS[kind]}
                    </ToggleChip>
                  ))}
                </div>
              </FilterGroup>
            </ListFilters>
          </div>
        </div>
        <ResultLoad
          id={days.length === 0 ? "empty" : "rows"}
          load={resultOf(listQuery)}
        >
          {days.length === 0 ? (
            whole && !dated && !text.q ? (
              <EmptyNote
                title="还没有操作记录"
                text="停用红包、改网站设置、给人补加或扣回🐟，都会记在这里。"
              />
            ) : (
              <EmptyNote
                title="没有符合条件的记录"
                text="换个筛选，或者换个词搜搜看。"
              />
            )
          ) : (
            <div className={cn("flex flex-col gap-6", arriving)}>
              {days.map(({ day, entries }) => (
                <PageSection
                  key={day}
                  title={
                    day === today
                      ? "今天"
                      : day === yesterday
                        ? "昨天"
                        : dayName(day, today)
                  }
                >
                  <Panel as="ul" className="flex flex-col gap-0.5 p-1.5">
                    {entries.map((entry) => (
                      <li key={keyOf(entry)}>
                        <Entry entry={entry} viewer={user?.id ?? ""} />
                      </li>
                    ))}
                  </Panel>
                </PageSection>
              ))}
              <LazyListEnd
                list={list}
                done={
                  total === undefined
                    ? "已全部加载"
                    : `共 ${formatCount(total)} 条`
                }
              />
            </div>
          )}
        </ResultLoad>
      </AdminFrame>
    </PageLoad>
  );
}
