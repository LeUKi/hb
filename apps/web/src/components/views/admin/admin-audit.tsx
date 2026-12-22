import type { AdminAuditEntry } from "@hb/contracts";
import { useState } from "react";
import { useAdminList } from "../../../lib/admin";
import { pointsEventLine } from "../../../lib/points-words";
import { fullTime } from "../../../lib/roster-time";
import { LazyListEnd, useQueryLazyList } from "../../page/lazy-list";
import { EmptyNote, Panel } from "../../page/page";
import { PageLoad, ResultLoad, resultOf } from "../../page/page-state";
import { Avatar } from "../../ui/avatar";
import { TextInput } from "../../ui/field";
import { fishText } from "../../ui/fish";
import { StatusChip } from "../../ui/status-chip";
import { AdminFrame, listLoad, SearchBox, useSettled } from "./admin-frame";

const intervalLabels = {
  homeIntervalSeconds: "首页",
  activityIntervalSeconds: "红包页",
} as const;

/** 🐟额 settings, each as it reads: on or off, a percent, a count. */
const balanceLabels: Record<
  string,
  [string, (value: boolean | number) => string]
> = {
  topupEnabled: ["转入", (value) => (value ? "开" : "关")],
  topupOpenEnabled: ["转入对所有人开放", (value) => (value ? "开" : "关")],
  withdrawEnabled: ["转出", (value) => (value ? "开" : "关")],
  hongbaoEnabled: ["🐟额红包", (value) => (value ? "开" : "关")],
  raiseEnabled: ["加注", (value) => (value ? "开" : "关")],
  transferEnabled: ["转账", (value) => (value ? "开" : "关")],
  pageEnabled: ["附带网页", (value) => (value ? "开" : "关")],
  tipEnabled: ["打赏", (value) => (value ? "开" : "关")],
  tipPasswordFreeEnabled: ["免密打赏", (value) => (value ? "开" : "关")],
  creditVerifyEnabled: [
    "验证 LINUX DO Credit 账户",
    (value) => (value ? "开" : "关"),
  ],
  claimConvertEnabled: ["发放失败转入🐟额", (value) => (value ? "开" : "关")],
  topupFeePercent: ["流转费率", (value) => `${value}%`],
  // Named as in 网站设置 (sweep 2026-11-21 ADM-10).
  withdrawFeePercent: ["分发费率", (value) => `${value}%`],
  claimConvertFeePercent: ["奖励转入的费率", (value) => `${value}%`],
  withdrawMaxMinor: [
    "单笔转出上限",
    (value) => `${(Number(value) / 100).toFixed(2)} 🐟`,
  ],
  allowlistEnabled: ["白名单", (value) => (value ? "开" : "关")],
  allowlistCount: ["白名单人数", (value) => `${value} 人`],
};

/** 判定器设置 (07 §10): “每月判定器上限 1000 份 → 2000 份”. */
const judgeLabels: Record<
  string,
  [string, (value: boolean | number) => string]
> = {
  enabled: ["代码判定红包", (value) => (value ? "开" : "关")],
  networkEnabled: ["代码判定联网", (value) => (value ? "开" : "关")],
  dailyOpenLimit: ["每人每天最多开放", (value) => `${value} 个`],
  dailyOpenLimitPlus: ["开通 PLUS 的人每天最多开放", (value) => `${value} 个`],
  dailyDeployLimit: ["每人每天部署", (value) => `${value} 次`],
  dailyDeployLimitPlus: ["开通 PLUS 的人每天部署", (value) => `${value} 次`],
  monthlyLimit: ["每月判定器上限", (value) => `${value} 份`],
};

/** 发放份数 (docs/send-quota-design.md §6). */
const shareQuotaLabels: typeof judgeLabels = {
  enabled: ["限制发放份数", (value) => (value ? "开" : "关")],
  weeklyShares: ["每周能发", (value) => `${value} 份`],
  weeklySharesPlus: ["开通 PLUS 的人每周能发", (value) => `${value} 份`],
  smallShares: ["小额度包", (value) => `${value} 份`],
  smallMinor: ["小额度包价格", (value) => `${fishText(Number(value))} 🐟`],
  largeShares: ["大额度包", (value) => `${value} 份`],
  largeMinor: ["大额度包价格", (value) => `${fishText(Number(value))} 🐟`],
  packDays: ["额度包有效期", (value) => `${value} 天`],
};

const kinds = {
  attempt_rate_limits: "尝试间隔",
  balance_settings: "🐟额设置",
  code_stop: "停用红包",
  page_stop: "停用附带网页",
  judge_settings: "判定器设置",
  share_quota_settings: "发放份数",
  judge_square: "判定器广场",
  roadmap: "施工",
  tip_stop: "停用打赏卡",
  points: "三方积分",
} as const;

/** 施工中 (roadmap-design §4): the 站长's move, in the tab's words. */
const roadmapMoves = {
  create: "新建",
  start: "开工",
  note: "写进展",
  done: "完成",
  decline: "不做",
  back: "退回",
  merge: "标为重复",
  hide: "隐藏",
  unhide: "取消隐藏",
  edit: "改",
} as const;

/** Only what changed, in words: "首页 8 秒 → 5 秒", "转入 关 → 开". */
function changesOf(entry: AdminAuditEntry) {
  if (entry.type === "code_stop")
    return [`停用代码判定红包「${entry.activity?.title ?? ""}」`];
  if (entry.type === "page_stop")
    return [`停用红包「${entry.activity?.title ?? ""}」的附带网页`];
  if (entry.type === "points" && entry.points)
    return [
      `「${entry.points.name}」${pointsEventLine(entry.points.action, entry.points.note)}`,
    ];
  if (entry.type === "tip_stop")
    return [
      `停用打赏卡「${entry.tipCard?.name ?? ""}」：${entry.tipCard?.reason ?? ""}`,
    ];
  // 判定器广场 (judge-square §15.4): what the 站长 did, to which.
  if (entry.type === "judge_square" && entry.judge) {
    const { name, action, reason, n } = entry.judge;
    return [
      action === "take_down"
        ? `撤下判定器「${name}」：${reason ?? ""}`
        : action === "restore"
          ? `恢复判定器「${name}」`
          : action === "feature"
            ? `选入精选：判定器「${name}」第 ${n ?? ""} 版`
            : action === "unfeature"
              ? `移出精选：判定器「${name}」`
              : action === "move"
                ? `精选排序：判定器「${name}」`
                : `精选换成第 ${n ?? ""} 版：判定器「${name}」`,
    ];
  }
  if (entry.type === "roadmap" && entry.roadmap) {
    const { title, action, reason } = entry.roadmap;
    return [
      action === "merge"
        ? `施工：「${title}」标为「${reason ?? ""}」的重复`
        : `施工：${roadmapMoves[action]}「${title}」${reason ? `：${reason}` : ""}`,
    ];
  }
  const labels =
    entry.type === "balance_settings"
      ? balanceLabels
      : entry.type === "judge_settings"
        ? judgeLabels
        : entry.type === "share_quota_settings"
          ? shareQuotaLabels
          : null;
  const changes = labels
    ? Object.entries(labels)
        // Only what both sides have: the allowlist left with invitations.
        .filter(
          ([key]) =>
            key in entry.before &&
            key in entry.after &&
            entry.before[key] !== entry.after[key],
        )
        .map(
          ([key, [label, text]]) =>
            `${label} ${text(entry.before[key] ?? 0)} → ${text(entry.after[key] ?? 0)}`,
        )
    : (Object.keys(intervalLabels) as (keyof typeof intervalLabels)[])
        .filter((key) => entry.before[key] !== entry.after[key])
        .map(
          (key) =>
            `${intervalLabels[key]} ${entry.before[key]} 秒 → ${entry.after[key]} 秒`,
        );
  return changes.length > 0 ? changes.join("；") : "没有改动";
}

/** The start of a day picked in a date box, in this browser's time. */
function dayStart(value: string) {
  return value ? new Date(`${value}T00:00`).getTime() : null;
}

/**
 * /admin/audit 操作记录: every change to the site settings — who, when,
 * from which version to which, and what changed, in words (production
 * printed the raw keys). Kept for good: 尝试间隔, 🐟额设置 and 判定器设置,
 * and a 代码判定红包's 停用 (the 🐟额 tab keeps its own 调整 and 确认到账).
 */
export function AdminAudit() {
  const [query, setQuery] = useState("");
  const actor = useSettled(query.trim());
  const [from, setFrom] = useState("");
  const [to, setTo] = useState("");
  const start = dayStart(from);
  const end = dayStart(to);
  const listQuery = useAdminList("audit", {
    actor: actor || undefined,
    from: start === null ? undefined : String(start),
    // The whole of the last day.
    to: end === null ? undefined : String(end + 86_400_000 - 1),
  });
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
  const seen = new Set<string>();
  const entries = pages
    .flatMap((page) => page.items)
    .filter((item) => !seen.has(item.id) && Boolean(seen.add(item.id)));

  return (
    // The search and dates stay once shown; the list loads in place.
    <PageLoad load={listLoad(listQuery)} area frame>
      <AdminFrame>
        <div className="flex flex-wrap items-center gap-2">
          <SearchBox
            label="搜索操作者"
            value={query}
            onChange={setQuery}
            maxLength={128}
            placeholder="操作者昵称或本站 ID"
          />
          <TextInput
            type="date"
            aria-label="开始日期"
            className="w-fit"
            value={from}
            onChange={(event) => setFrom(event.target.value)}
          />
          <span className="text-sm text-ink-3">到</span>
          <TextInput
            type="date"
            aria-label="结束日期"
            className="w-fit"
            value={to}
            onChange={(event) => setTo(event.target.value)}
          />
        </div>
        <ResultLoad
          id={entries.length === 0 ? "empty" : "rows"}
          load={resultOf(listQuery)}
        >
          {entries.length === 0 ? (
            <EmptyNote title="没有符合条件的记录" text="换个筛选看看。" />
          ) : (
            <div className="grid gap-0">
              <Panel as="ul" className="grid px-4">
                {entries.map((entry) => (
                  <li
                    key={entry.id}
                    className="grid gap-2 border-line border-b py-4 last:border-b-0 @wide/window:grid-cols-[11rem_minmax(0,1fr)_auto] @wide/window:items-center @wide/window:gap-4"
                  >
                    <time
                      dateTime={new Date(entry.createdAt).toISOString()}
                      className="text-sm text-ink-2 tabular-nums"
                    >
                      {fullTime(entry.createdAt)}
                    </time>
                    <div className="grid gap-1">
                      <p className="flex flex-wrap items-center gap-2">
                        <StatusChip>{kinds[entry.type]}</StatusChip>
                        <span className="text-sm text-ink">
                          {changesOf(entry)}
                        </span>
                      </p>
                      {/* A 停用 changes a 红包, not a numbered setting. */}
                      {entry.type !== "code_stop" &&
                        entry.type !== "page_stop" &&
                        entry.type !== "tip_stop" &&
                        entry.type !== "points" &&
                        entry.type !== "judge_square" &&
                        entry.type !== "roadmap" && (
                          <p className="text-xs text-ink-3">
                            第 {entry.previousVersion} 版 → 第{" "}
                            {entry.nextVersion} 版
                          </p>
                        )}
                    </div>
                    <span className="flex items-center gap-2 text-sm text-ink-2">
                      <Avatar
                        name={entry.actorDisplayName}
                        src={entry.actorAvatarUrl}
                        size={22}
                      />
                      {entry.actorDisplayName}
                    </span>
                  </li>
                ))}
              </Panel>
              <LazyListEnd
                list={list}
                done={total === undefined ? "已全部加载" : `共 ${total} 条`}
              />
            </div>
          )}
        </ResultLoad>
      </AdminFrame>
    </PageLoad>
  );
}
