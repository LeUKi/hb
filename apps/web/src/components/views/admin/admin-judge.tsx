import type { AdminJudgeUsage, AdminLifecycle } from "@hb/contracts";
import { formatCount, JUDGE_HOOKS_LEVELS } from "@hb/contracts";
import { useIsFetching, useQueryClient } from "@tanstack/react-query";
import { Link, useNavigate } from "@tanstack/react-router";
import { AlertTriangle } from "lucide-react";
import { type ReactNode, useState } from "react";
import {
  adminKey,
  type JudgeSettingsResponse,
  useAdminIdentity,
  useJudgeSettings,
  useJudgeUsage,
  useSaveJudgeSettings,
} from "../../../lib/admin";
import { agoLabel, fullTime } from "../../../lib/roster-time";
import { useIdentity } from "../../../lib/session";
import type { AdminSearch } from "../../../router";
import { Callout, Facts, PageSection, Panel } from "../../page/page";
import { type Loadable, PageLoad, readFailed } from "../../page/page-state";
import { LeaveGuard } from "../../shell/leave-guard";
import { Avatar } from "../../ui/avatar";
import { MoreLink } from "../../ui/button-link";
import { DayColumns } from "../../ui/day-columns";
import { MiniEnvelope } from "../../ui/mini-envelope";
import { RollingText } from "../../ui/morph-label";
import { Swap } from "../../ui/reveal";
import { Segmented } from "../../ui/segmented";
import { radius, Squircle } from "../../ui/squircle";
import { type ChipTone, StatusChip } from "../../ui/status-chip";
import { AdminFrame, DetailPart } from "./admin-frame";
import { JudgeBackends } from "./admin-judge-backends";
import { JudgeCuration } from "./admin-judge-curation";
import {
  RecentChanges,
  SettingChoice,
  type SettingField,
  SettingInput,
  SettingInputs,
  SettingSwitch,
  SettingsFormBody,
  SettingsPartContext,
  useSettingsForm,
} from "./admin-settings-form";

// 网站管理 · 判定器 (redesign/07 §10, docs/programmable-hongbao-design.md
// §5, §7), in four parts by the address (`?part=`): 用量, which has the
// 红包 stopped on errors first, what the Dynamic Workers cost and who uses
// them; 判定器广场, its 精选 and 已撤下 (docs/judge-square-design.md §15.4);
// 后端, the sites in use and 停用 (docs/judge-hooks-design.md §3);
// and 设置, whose draft stays while the others are looked at.

/** "10月25日", from a UTC day ("2026-10-25"). */
function dayLabel(day: string) {
  const [, month, date] = day.split("-").map(Number);
  return `${month}月${date}日`;
}

/** The days of a UTC month ("2026-10"). */
function daysIn(month: string) {
  const [year, index] = month.split("-").map(Number);
  return new Date(Date.UTC(year ?? 1970, index ?? 1, 0)).getUTCDate();
}

/** How far over the tallest column the dashed line is still drawn. */
const LINE_REACH = 10;

/**
 * 最近 30 天: each UTC day's 份. The monthly 上限 spread over the month's
 * days is the dashed line: days kept under it never bring the month to it.
 * A line far over the columns (a 上限 raised well past use) is left out
 * rather than flatten them.
 */
function Days({ usage }: { usage: AdminJudgeUsage }) {
  const { days, monthlyLimit, month } = usage;
  const pace = monthlyLimit / daysIn(month);
  const peak = Math.max(1, ...days.map((day) => day.rows));
  const line = pace <= peak * LINE_REACH;
  return (
    <div className="grid gap-2">
      <h3 className="text-sm text-ink-2">最近 30 天，每天的用量</h3>
      <DayColumns
        label="最近 30 天，每天的用量"
        days={days.map((day) => ({
          key: day.day,
          label: dayLabel(day.day),
          values: [day.rows],
          text: `${formatCount(day.rows)} 份`,
        }))}
        series={[{ key: "rows", label: "份", color: "var(--chart-1)" }]}
        line={line ? pace : undefined}
      />
      {line && (
        <p className="flex items-center gap-2 text-xs text-ink-3">
          <span
            aria-hidden="true"
            className="w-4 shrink-0 border-warning border-t border-dashed"
          />
          本月上限平均到每天，
          {pace < 1 ? "不到 1 份" : `约 ${formatCount(Math.round(pace))} 份`}
        </p>
      )}
    </div>
  );
}

/** What else the 份 went to, only what there was. */
function others({ thisMonth }: AdminJudgeUsage) {
  return [
    [thisMonth.reruns, "重新跑测试", "次"],
    [thisMonth.fetches, "联网请求", "次"],
    [thisMonth.tries, "检查参数、试一试和定时更新", "次"],
    [thisMonth.fills, "填参数时自动检查", "次"],
    [thisMonth.switches, "超时后换一处运行", "次"],
  ]
    .filter(([count]) => Number(count) > 0)
    .map(
      ([count, what, unit]) => `${what} ${formatCount(Number(count))} ${unit}`,
    )
    .join("、");
}

/** 用量: how far the month is to its 上限, four figures and the 30 days. */
function Usage({ usage }: { usage: AdminJudgeUsage }) {
  const { today, thisMonth, freeRows, monthlyLimit } = usage;
  const past = thisMonth.rows - freeRows;
  const full = thisMonth.rows >= monthlyLimit;
  const share = Math.min(100, (thisMonth.rows / monthlyLimit) * 100);
  const more = others(usage);
  return (
    // Named on the control over it already: one title is shown once.
    <section>
      <h2 className="sr-only">用量</h2>
      <Panel className="grid gap-6 p-5">
        <div className="grid gap-2.5">
          <div className="flex items-baseline justify-between gap-3">
            <p className="flex items-baseline gap-2 text-sm text-ink-3">
              本月
              <span className="text-2xl font-semibold text-ink tabular-nums">
                <RollingText
                  arrive
                  text={`${formatCount(thisMonth.rows)} 份`}
                />
              </span>
            </p>
            <p className="text-sm text-ink-3 tabular-nums">
              上限 {formatCount(monthlyLimit)} 份
            </p>
          </div>
          <p className="text-xs text-ink-3">
            一个判定器一天里用到一次就算一份，北京时间早上 8 点换天。
          </p>
          <span aria-hidden="true" className="relative block">
            <Squircle radius={3}>
              <span className="block h-1.5 overflow-hidden bg-fill-2">
                <span
                  className="block h-full"
                  style={{
                    width: thisMonth.rows > 0 ? `max(3px, ${share}%)` : 0,
                    background: full
                      ? "var(--color-warning)"
                      : "var(--chart-1)",
                  }}
                />
              </span>
            </Squircle>
            {/* Where the free ones end. */}
            {freeRows < monthlyLimit && (
              <span
                className="absolute -top-1 -bottom-1 w-0.5 rounded-full bg-ink-3"
                style={{ left: `${(freeRows / monthlyLimit) * 100}%` }}
              />
            )}
          </span>
          {full ? (
            <p className="flex items-start gap-1.5 text-sm text-warning">
              <AlertTriangle
                className="mt-0.5 size-4 shrink-0"
                aria-hidden="true"
              />
              到上限了，新版本暂时不能部署；已经开放的红包照常领取。
            </p>
          ) : (
            <p className="text-xs text-ink-3">
              {freeRows < monthlyLimit ? "竖线是" : "每月"}免费的{" "}
              {formatCount(freeRows)} 份，
              {past > 0
                ? `已经多用了 ${formatCount(past)} 份。`
                : past === 0
                  ? "刚好用完。"
                  : "还没有用完。"}
            </p>
          )}
        </div>
        <Facts
          items={[
            { label: "今天", value: `${formatCount(today.rows)} 份` },
            {
              label: "本月估算费用",
              value: `约 $${usage.estimatedCost.toFixed(2)}`,
              note:
                past > 0
                  ? `多用的 ${formatCount(past)} 份 × $${usage.pricePerRow}`
                  : "只算超出免费的",
            },
            {
              label: "领取时判定",
              value: `${formatCount(thisMonth.claims)} 次`,
              note:
                thisMonth.timeouts > 0
                  ? `超时 ${formatCount(thisMonth.timeouts)} 次，包括定时更新的`
                  : undefined,
            },
            {
              label: "部署新版本",
              value: `${formatCount(thisMonth.deploys)} 次`,
            },
          ]}
        />
        <Days usage={usage} />
        <div className="grid gap-1 text-xs text-ink-3">
          {more && <p>本月还有：{more}。</p>}
          <p>这里是按本站的记录估算的，账单以 Cloudflare 为准。</p>
        </div>
      </Panel>
    </section>
  );
}

/**
 * 出错暂停的红包: nobody can claim them, and they do not start again on
 * their own, so they come before every figure; nothing here when there are
 * none.
 */
function Paused({ paused }: { paused: AdminJudgeUsage["paused"] }) {
  if (paused.length === 0) return null;
  return (
    <PageSection
      title="出错暂停的红包"
      description="判定器连续出错，或者更新红包时出错，已经暂停领取，不会自己恢复。作者可以提前结束，你也可以在详情里停用。"
    >
      <Panel as="ul" className="grid gap-0.5 p-1.5">
        {paused.map(({ activity, pausedAt, pausedByWake, claimed, total }) => (
          <BoardRow key={activity.id} to="/admin/activities" id={activity.id}>
            <MiniEnvelope size="sm" code />
            <span className="grid min-w-0 flex-1 gap-0.5">
              <span className="truncate text-sm font-medium text-ink">
                {activity.title}
              </span>
              <span className="truncate text-xs text-ink-3">
                {activity.author.displayName} ·{" "}
                {total === null
                  ? `${formatCount(claimed)} 人领到`
                  : `领了 ${formatCount(claimed)}/${formatCount(total)} 份`}
                {pausedByWake && " · 更新红包时出错"}
              </span>
            </span>
            <span
              className="shrink-0 text-xs text-warning"
              title={fullTime(pausedAt)}
            >
              {agoLabel(pausedAt, Date.now(), { days: true })}暂停
            </span>
          </BoardRow>
        ))}
      </Panel>
    </PageSection>
  );
}

/** One of 谁在用's two lists: up to ten rows, each a way into its tab. */
export function Board({
  title,
  empty,
  children,
}: {
  title: string;
  empty: string;
  children: ReactNode[];
}) {
  return (
    <div className="grid content-start gap-2">
      <h3 className="px-1 text-sm font-medium text-ink-2">{title}</h3>
      {children.length === 0 ? (
        <Panel className="p-5 text-sm text-ink-3">{empty}</Panel>
      ) : (
        <Panel as="ul" className="grid gap-0.5 p-1.5">
          {children}
        </Panel>
      )}
    </div>
  );
}

/** A 谁在用 row: the link is the squircle, so its focus ring follows it. */
export function BoardRow({
  to,
  id,
  children,
}: {
  to: "/admin/users" | "/admin/activities";
  id: string;
  children: ReactNode;
}) {
  return (
    <li>
      <Squircle radius={radius.row}>
        <Link
          to={to}
          // Its detail opens there, read by the id.
          search={{ id }}
          className="press flex w-full items-center gap-3 p-3 text-left hover:bg-fill-2"
        >
          {children}
        </Link>
      </Squircle>
    </li>
  );
}

const lifecycleText: Record<AdminLifecycle, { text: string; tone: ChipTone }> =
  {
    draft: { text: "草稿", tone: "neutral" },
    active: { text: "进行中", tone: "success" },
    ended: { text: "已结束", tone: "neutral" },
    archived: { text: "已归档", tone: "neutral" },
  };

/** 谁在用: this month's 部署最多的人 and 占用最多的红包. */
function Who({ usage }: { usage: AdminJudgeUsage }) {
  return (
    <PageSection title="谁在用" description="本月用得最多的，各列前 10 个。">
      <div className="grid gap-6 @wide/window:grid-cols-2">
        <Board title="部署最多的人" empty="本月还没有人部署新版本。">
          {usage.people.map(({ user, deploys, rows }) => (
            <BoardRow key={user.id} to="/admin/users" id={user.id}>
              <Avatar name={user.displayName} src={user.avatarUrl} size={32} />
              <span className="grid min-w-0 flex-1 gap-0.5">
                <span className="truncate text-sm font-medium text-ink">
                  {user.displayName}
                  <span className="ml-1.5 font-normal text-ink-3">
                    @{user.username}
                  </span>
                </span>
                <span className="truncate text-xs text-ink-3">
                  部署了 {formatCount(deploys)} 个新版本 · 用量{" "}
                  {formatCount(rows)} 份
                </span>
              </span>
            </BoardRow>
          ))}
        </Board>
        <Board title="占用最多的红包" empty="本月还没有红包用到判定器。">
          {usage.hongbao.map(({ activity, rows, judgments }) => {
            const status = activity.stopped
              ? { text: "已停用", tone: "neutral" as const }
              : lifecycleText[activity.status];
            return (
              <BoardRow
                key={activity.id}
                to="/admin/activities"
                id={activity.id}
              >
                <MiniEnvelope
                  size="sm"
                  code
                  draft={activity.status === "draft"}
                  ended={
                    activity.status === "ended" ||
                    activity.status === "archived"
                  }
                />
                <span className="grid min-w-0 flex-1 gap-0.5">
                  <span className="flex min-w-0 items-center gap-2">
                    <span className="truncate text-sm font-medium text-ink">
                      {activity.title}
                    </span>
                    <StatusChip tone={status.tone} dot>
                      {status.text}
                    </StatusChip>
                  </span>
                  <span className="truncate text-xs text-ink-3">
                    {activity.author.displayName} · 用量 {formatCount(rows)} 份
                    · 判定 {formatCount(judgments)} 次
                  </span>
                </span>
              </BoardRow>
            );
          })}
        </Board>
      </div>
    </PageSection>
  );
}

/** Who may use the 新写法 at each level (docs/judge-hooks-design.md §9). */
const HOOKS_LEVELS = [
  "新写法的判定器不能部署、不能开放",
  "只有站长能部署、能开放",
  "站长能部署，所有人都能用它开放红包",
  "所有人都能部署、能开放",
];

/** 设置's fields, named as 操作记录 names them. */
const FIELDS = [
  { kind: "switch", key: "enabled", label: "代码判定红包" },
  { kind: "switch", key: "networkEnabled", label: "代码判定联网" },
  {
    kind: "choice",
    key: "hooksLevel",
    label: "判定器新写法",
    options: JUDGE_HOOKS_LEVELS.map((title, level) => ({
      title,
      description: HOOKS_LEVELS[level] ?? "",
    })),
  },
  {
    kind: "whole",
    key: "dailyOpenLimit",
    label: "每人每天最多开放",
    suffix: "个",
    min: 1,
    max: 1000,
    hint: "按北京时间算一天",
  },
  {
    kind: "whole",
    key: "dailyOpenLimitPlus",
    label: "开通 PLUS 的人每天最多开放",
    suffix: "个",
    min: 1,
    max: 1000,
    hint: "开通🐟额 PLUS 的人和站长用这个数",
  },
  {
    kind: "whole",
    key: "dailyDeployLimit",
    label: "每人每天部署",
    suffix: "次",
    min: 1,
    max: 1000,
    hint: "只算部署新版本；重新跑测试、换回部署过的版本不算",
  },
  {
    kind: "whole",
    key: "dailyDeployLimitPlus",
    label: "开通 PLUS 的人每天部署",
    suffix: "次",
    min: 1,
    max: 1000,
    hint: "开通🐟额 PLUS 的人和站长用这个数",
  },
  {
    kind: "whole",
    key: "monthlyLimit",
    label: "每月判定器上限",
    suffix: "份",
    min: 1,
    max: 1_000_000,
    hint: "到了上限，新版本暂时不能部署；已经开放的红包照常领取",
  },
] as const satisfies readonly SettingField<string>[];

/**
 * 设置: 代码判定红包's and 联网's switches, how far the 新写法 is open,
 * 每人每天最多开放几个, 每人每天部署几次 (each with PLUS's) and
 * 每月判定器上限, saved as 网站设置's groups
 * are: against the version typing started from, so a save made elsewhere
 * meanwhile comes back as a conflict, keeping what was typed.
 */
function JudgeSettingsSection({ data }: { data: JudgeSettingsResponse }) {
  const identity = useIdentity();
  const write = useSaveJudgeSettings(identity.csrfToken ?? "");
  const form = useSettingsForm({
    saved: data.settings,
    fields: FIELDS,
    save: ({ version, updatedAt: _at, ...input }) =>
      write.run({ expectedVersion: version, ...input }),
    reread: async () => {
      const fresh = await write.check();
      if (fresh) await write.adopt(fresh);
      return fresh?.settings ?? null;
    },
  });
  return (
    <div className="grid gap-3">
      <SettingsFormBody form={form}>
        <SettingSwitch
          form={form}
          name="enabled"
          description="关着时不能新建、不能开放；已经开放的照常领、照常退回。"
        />
        <SettingSwitch
          form={form}
          name="networkEnabled"
          description="关着时联网的判定器不能部署、不能开放；已经开放的照常领。"
          waiting={!form.now("enabled") && "代码判定红包关着，现在用不到。"}
        />
        <SettingChoice form={form} name="hooksLevel" />
        <SettingInputs>
          {FIELDS.slice(3).map(({ key }) => (
            <SettingInput key={key} form={form} name={key} />
          ))}
        </SettingInputs>
      </SettingsFormBody>
      <RecentChanges
        fields={FIELDS}
        changes={data.recentChanges}
        type="judge_settings"
      />
    </div>
  );
}

const PARTS = ["usage", "square", "backends", "settings"] as const;
type Part = (typeof PARTS)[number];
const partOf = (value: string | undefined): Part =>
  PARTS.find((part) => part === value) ?? "usage";

/**
 * The page's load is 设置's: the switch is what holds when something goes
 * wrong (programmable-hongbao §1), so the heavier reads never hold it.
 * 刷新 reads again what the part shown has read; one of them failing once
 * shown leaves the page stale, and a first read failing is its own part's
 * to say.
 */
function useJudgeLoad(settings: ReturnType<typeof useJudgeSettings>): Loadable {
  const queryClient = useQueryClient();
  const identity = useAdminIdentity();
  const queryKey = adminKey(identity, "judge");
  const fetching = useIsFetching({ queryKey }) > 0;
  const active = () =>
    queryClient.getQueryCache().findAll({ queryKey, type: "active" });
  return {
    hasData: settings.data !== undefined,
    isError:
      readFailed(settings) ||
      active().some(
        ({ state }) => state.status === "error" && state.data !== undefined,
      ),
    isFetching: fetching,
    refetch: async () => {
      await queryClient.refetchQueries({ queryKey, type: "active" });
      return active().every(({ state }) => state.status !== "error");
    },
  };
}

/** 用量's part: read only while it is the one shown. */
function UsagePart() {
  const usage = useJudgeUsage();
  return (
    <DetailPart query={usage} lines={6} what="用量">
      {(data) => (
        <div className="grid gap-6 @wide/window:gap-8">
          <Paused paused={data.paused} />
          <Usage usage={data} />
          <Who usage={data} />
        </div>
      )}
    </DetailPart>
  );
}

/** /admin/judge 判定器, its part from the address. */
export function AdminJudge({ search }: { search: AdminSearch }) {
  const navigate = useNavigate({ from: "/admin/judge" });
  const settings = useJudgeSettings();
  const load = useJudgeLoad(settings);
  const [unsaved, setUnsaved] = useState(false);
  const part = partOf(search.part);
  const go = (next: Part) =>
    void navigate({
      search: (current) => ({
        ...current,
        part: next === "usage" ? undefined : next,
      }),
      replace: true,
    });
  return (
    <PageLoad load={load} area>
      {settings.data && (
        <AdminFrame>
          <LeaveGuard
            when={unsaved}
            message="判定器设置改过的内容还没保存，离开后会丢失。"
          />
          <Segmented
            label="判定器的内容"
            value={part}
            onChange={go}
            options={[
              { value: "usage", label: "用量" },
              { value: "square", label: "判定器广场" },
              { value: "backends", label: "后端" },
              {
                value: "settings",
                label: unsaved ? "设置（没保存）" : "设置",
              },
            ]}
          />
          {!settings.data.settings.enabled && part !== "settings" && (
            <Callout title="代码判定红包现在关着">
              <span className="flex flex-wrap items-center gap-x-2">
                不能新建，也不能开放；已经开放的照常领取。
                <MoreLink
                  className="-my-1 -ml-2.5"
                  href="/admin/judge?part=settings"
                  onGo={() => go("settings")}
                >
                  去设置
                </MoreLink>
              </span>
            </Callout>
          )}
          {part !== "settings" && (
            <Swap id={part} place={PARTS.indexOf(part)}>
              {part === "usage" ? (
                <UsagePart />
              ) : (
                <div className="grid gap-6 @wide/window:gap-8">
                  {part === "square" ? <JudgeCuration /> : <JudgeBackends />}
                </div>
              )}
            </Swap>
          )}
          {/* Always there, so what was typed stays while the other parts
              are looked at. */}
          <div hidden={part !== "settings"}>
            <SettingsPartContext.Provider
              value={{ shown: part === "settings", unsaved: setUnsaved }}
            >
              <JudgeSettingsSection data={settings.data} />
            </SettingsPartContext.Provider>
          </div>
        </AdminFrame>
      )}
    </PageLoad>
  );
}
