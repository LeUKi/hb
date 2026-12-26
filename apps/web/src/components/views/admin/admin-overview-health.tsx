import {
  ADMIN_JOBS,
  type AdminJob,
  type AdminJobRun,
  type AdminOverview,
  formatCount,
  type NoticeAdminStats,
} from "@hb/contracts";
import { AlertTriangle, Check, ChevronDown, Info } from "lucide-react";
import { type ReactNode, useId, useState } from "react";
import { cn } from "../../../lib/cn";
import { useNoticeAdmin } from "../../../lib/notices";
import { clockLabel } from "../../../lib/roster-time";
import { Facts, PageSection, Panel } from "../../page/page";
import { Bone } from "../../page/page-state";
import { Reveal, Swap } from "../../ui/reveal";
import { ShareBar } from "../../ui/share-bar";
import { DetailRetry } from "./admin-frame";
import { PaymentPause, pauseText } from "./admin-overview-pause";

export const HEALTH_ID = "admin-health";

const environments: Record<string, string> = {
  production: "正式环境",
  staging: "预发环境",
  local: "本机环境",
};
export const environmentName = (name: string) =>
  environments[name] ?? `${name} 环境`;

/** Why real money may not move (production's runtime blockers). */
const blockerLabels: Record<string, string> = {
  APP_ENV: "当前不是正式环境",
  LDC_NETWORK_MODE: "没有连到真的 LINUX DO Credit",
  LDC_STOP_NEW_OPENINGS: "部署里设了停止开放",
  LDC_STOP_NEW_CLAIMS: "部署里设了停止领取",
  LDC_STOP_SENDS: "部署里设了停止发送",
  PLATFORM_CONTROL: "数据库里的总开关没有打开",
  LDC_TIMED_DRAW_ENABLED: "部署里没有打开限时开奖",
};

const permissions = [
  { key: "realPayments", name: "真实付款" },
  { key: "realClaims", name: "真实领取" },
  { key: "realActivityOpening", name: "真实红包开放" },
  { key: "timedDraw", name: "限时开奖" },
] as const;

/** What of real money does not move though it should: in production only. */
export function stoppedPermissions({ runtime }: AdminOverview) {
  if (runtime.environment !== "production") return [];
  // 暂停付款's own words, in place of the switch it turned off.
  const paused = runtime.sendControl && pauseText(runtime.sendControl);
  return permissions
    .filter(({ key }) => !runtime[key].allowed)
    .map(({ key, name }) => ({
      key,
      name,
      why: runtime[key].blockers
        .map((reason) =>
          paused && key === "realPayments" && reason === "PLATFORM_CONTROL"
            ? paused
            : (blockerLabels[reason] ?? reason),
        )
        .join("、"),
    }));
}

const jobName = (job: string) => ADMIN_JOBS[job as AdminJob] ?? job;

/** Kinds of failure (job-reason.ts); the rest are this site's own codes. */
const causes: Record<string, string> = {
  database: "读写数据库出错",
  timeout: "等了太久没有回应",
  other: "程序出错",
};
const causeText = (cause: string) => causes[cause] ?? `错误代码 ${cause}`;

function jobLine(run: AdminJobRun): string {
  const since = run.since === null ? null : clockLabel(run.since);
  const why = run.failure ? `：${causeText(run.failure.cause)}` : "";
  switch (run.state) {
    case "failed":
      return `${since ?? "上一次"} 运行失败${why}`;
    case "unfinished":
      return since ? `从 ${since} 起没有一次跑完` : "一直没有跑完";
    case "late":
      // The run it stopped after may have failed: `since` is its end.
      return `${since ? `${since} 之后` : ""}没有再跑${
        run.failure && run.failure.at === run.since
          ? `，那一次运行失败${why}`
          : ""
      }`;
    default:
      return run.failure
        ? `${run.failure.at === null ? "早先" : clockLabel(run.failure.at)} 失败过${why}，后来好了`
        : `${clockLabel(run.finishedAt ?? run.startedAt)} 跑过`;
  }
}

/** The jobs in trouble, and whether that is all of them at once. */
export function jobTrouble({ jobs, waiting }: AdminOverview) {
  return {
    troubled: jobs.filter((run) => run.state !== "ok"),
    /** None has run: the timer itself, not each job's own trouble. */
    stoppedSince: waiting.maintenance?.stoppedSince ?? null,
  };
}

function Line({
  tone,
  title,
  children,
}: {
  tone: "ok" | "danger" | "neutral";
  title: ReactNode;
  children?: ReactNode;
}) {
  const Icon = tone === "danger" ? AlertTriangle : tone === "ok" ? Check : Info;
  return (
    <div className="flex gap-2.5">
      <Icon
        aria-hidden="true"
        className={cn(
          "mt-0.5 size-4 shrink-0",
          tone === "danger"
            ? "text-danger"
            : tone === "ok"
              ? "text-success"
              : "text-ink-3",
        )}
      />
      <div className="grid min-w-0 flex-1 gap-0.5">
        <p
          className={cn(
            "text-sm font-medium",
            tone === "danger" ? "text-danger" : "text-ink",
          )}
        >
          {title}
        </p>
        {children}
      </div>
    </div>
  );
}

/**
 * 运行情况: whether real money may move, and the jobs the server runs by
 * itself. All well, each is one line; what is not is spelled out, and every
 * job can be looked at.
 */
export function AdminHealth({ overview }: { overview: AdminOverview }) {
  const [open, setOpen] = useState(false);
  const listId = useId();
  const { runtime, jobs } = overview;
  const live = runtime.environment === "production";
  const stopped = stoppedPermissions(overview);
  const { troubled, stoppedSince } = jobTrouble(overview);
  const last = Math.max(
    0,
    ...jobs.map((run) => run.finishedAt ?? run.startedAt),
  );
  const recovered = jobs.filter((run) => run.state === "ok" && run.failure);
  // In ADMIN_JOBS' order, then one it does not know.
  const order = Object.keys(ADMIN_JOBS);
  const rank = (job: string) =>
    order.includes(job) ? order.indexOf(job) : order.length;
  const listed = [...jobs].sort((a, b) => rank(a.job) - rank(b.job));
  const title =
    // 要处理的 over it says 定时维护停了; here is since when, and what of it.
    stoppedSince !== null
      ? `维护在 ${clockLabel(stoppedSince)} 之后没有再跑`
      : troubled.length
        ? `${jobs.length} 项维护里有 ${troubled.length} 项出了问题`
        : jobs.length
          ? `${jobs.length} 项维护都正常`
          : "维护还没有运行过";
  return (
    <PageSection title="运行情况" id={HEALTH_ID}>
      <Panel className="flex flex-col gap-4 p-5">
        <div className="flex flex-col gap-3">
          <Swap id={!live ? "elsewhere" : stopped.length ? "stopped" : "on"}>
            {!live ? (
              <Line
                tone="neutral"
                title={`这里是${environmentName(runtime.environment)}，不会发出真的 LDC`}
              />
            ) : stopped.length ? (
              <Line
                tone="danger"
                title={`${stopped.map(({ name }) => name).join("、")}停着`}
              >
                <ul className="grid gap-0.5 text-sm text-ink-2 [overflow-wrap:anywhere]">
                  {stopped.map(({ key, name, why }) => (
                    <li key={key}>
                      {name}：{why}
                    </li>
                  ))}
                </ul>
              </Line>
            ) : (
              <Line
                tone="ok"
                title="真实红包的开放、领取、付款和限时开奖都开着"
              />
            )}
          </Swap>
          {live && runtime.sendControl && (
            <PaymentPause control={runtime.sendControl} />
          )}
        </div>
        <div className="flex flex-col gap-3 border-line border-t pt-4">
          <Line
            tone={troubled.length ? "danger" : jobs.length ? "ok" : "neutral"}
            title={title}
          >
            {stoppedSince !== null ? (
              <p className="text-sm text-ink-2">
                到点结束、开奖和付款的重试都会停下来。
              </p>
            ) : troubled.length ? (
              <ul className="grid gap-0.5 text-sm text-ink-2 tabular-nums">
                {troubled.map((run) => (
                  <li key={run.job}>
                    {jobName(run.job)}：{jobLine(run)}
                  </li>
                ))}
              </ul>
            ) : (
              jobs.length > 0 && (
                <p className="text-sm text-ink-3 tabular-nums">
                  最近一次 {clockLabel(last)}
                  {recovered.length > 0 &&
                    `，其中 ${recovered.length} 项一天内失败过，后来好了`}
                </p>
              )
            )}
          </Line>
          {jobs.length > 0 && (
            <button
              type="button"
              aria-expanded={open}
              aria-controls={listId}
              onClick={() => setOpen((current) => !current)}
              className="ml-6 inline-flex items-center gap-0.5 self-start text-sm text-ink-3 transition-colors hover:text-ink-2"
            >
              每一项
              <ChevronDown
                aria-hidden="true"
                className={cn(
                  "size-4 transition-transform",
                  open && "rotate-180",
                )}
              />
            </button>
          )}
          <Reveal show={open}>
            <ul id={listId} className="ml-6 grid gap-2 text-sm">
              {listed.map((run) => (
                <li
                  key={run.job}
                  className="grid gap-x-4 @wide/window:grid-cols-[13rem_minmax(0,1fr)]"
                >
                  <span className="text-ink">{jobName(run.job)}</span>
                  <span
                    className={cn(
                      "tabular-nums",
                      run.state === "ok" ? "text-ink-3" : "text-danger",
                    )}
                  >
                    {jobLine(run)}
                  </span>
                </li>
              ))}
            </ul>
          </Reveal>
        </div>
      </Panel>
    </PageSection>
  );
}

const WEEK_MS = 7 * 86_400_000;
/** How many failures are listed before the rest is asked for. */
const FIRST_FAILURES = 3;

/** One way of sending: how much of its allowance is used. */
function Allowance({
  name,
  way,
}: {
  name: string;
  way: { used: number; cap: number; configured: boolean };
}) {
  return (
    <div className="grid content-start gap-1.5">
      <div className="flex items-baseline justify-between gap-3 text-sm">
        <span className="text-ink-3">{name}</span>
        <span className="text-ink tabular-nums">
          {way.configured
            ? `${formatCount(way.used)} / ${formatCount(way.cap)}`
            : "还没有设置"}
        </span>
      </div>
      <ShareBar part={way.configured && way.cap ? way.used / way.cap : 0} />
    </div>
  );
}

function Failure({ item }: { item: NoticeAdminStats["failures"][number] }) {
  return (
    <li className="grid gap-0.5">
      <span className="text-ink">{item.subject.replace(/^红包站：/u, "")}</span>
      <span className="text-xs text-ink-3">
        {clockLabel(Date.parse(item.createdAt))} · {item.reason ?? "没有原因"}
      </span>
    </li>
  );
}

/**
 * 私信通知 (docs/notification-design.md §2.3, §2.5): today's, how much of
 * each way's allowance is used, and what never reached the 社区 in the last
 * week, with why. Read with the page and on 刷新, not with the 30 s poll;
 * its place is kept meanwhile.
 */
export function AdminNotices() {
  const query = useNoticeAdmin(true);
  const [more, setMore] = useState(false);
  const stats = query.data;
  const week = (stats?.failures ?? []).filter(
    (item) => Date.parse(item.createdAt) > Date.now() - WEEK_MS,
  );
  const value = (read: (today: NoticeAdminStats["today"]) => number) =>
    stats ? (
      formatCount(read(stats.today))
    ) : (
      <Bone className="my-1.5 h-4 w-10" />
    );
  return (
    <PageSection
      title="私信通知"
      description="今天发出的，社区隐私邮箱和小程序通知都算。对方关了这类通知，或者没有隐私邮箱，就算跳过。"
    >
      <Panel className="flex flex-col gap-4 p-5">
        {query.isError && !stats ? (
          <DetailRetry query={query} what="私信通知的统计" />
        ) : (
          <>
            {stats &&
              !stats.configured &&
              !stats.usage.cloudflare.configured && (
                <Line tone="danger" title="还没有设置发信，私信都发不出去">
                  <p className="text-sm text-ink-2">
                    部署时要设置 NOTICE_SMTP_USER 和 NOTICE_SMTP_TOKEN
                    这两个密钥。
                  </p>
                </Line>
              )}
            <Facts
              items={[
                // 私信's words, as 我的 · 私信通知 says them: 发放 is for
                // rewards (payout-stop-design §5; sweep 2026-11-21 ADM-10).
                { label: "发出", value: value((today) => today.sent) },
                { label: "发送中", value: value((today) => today.queued) },
                { label: "跳过", value: value((today) => today.skipped) },
                { label: "发送失败", value: value((today) => today.failed) },
              ]}
            />
            <div className="grid gap-4 @wide/window:grid-cols-2 @wide/window:gap-6">
              {(
                [
                  ["Cloudflare 这个月", stats?.usage.cloudflare],
                  ["社区邮箱 24 小时内", stats?.usage.linuxDo],
                ] as const
              ).map(([name, way]) =>
                way ? (
                  <Allowance key={name} name={name} way={way} />
                ) : (
                  <div key={name} className="grid gap-1.5">
                    <div className="flex h-5.5 items-center">
                      <Bone className="h-3 w-40" />
                    </div>
                    <ShareBar part={0} />
                  </div>
                ),
              )}
            </div>
            <div className="flex flex-col gap-2 border-line border-t pt-4 text-sm">
              {!stats ? (
                <div className="flex h-5.5 items-center">
                  <Bone className="h-3 w-44" />
                </div>
              ) : week.length === 0 ? (
                <p className="text-ink-3">最近 7 天没有发送失败的。</p>
              ) : (
                <>
                  <h3 className="text-ink-3">最近 7 天没发出去的</h3>
                  <ul className="grid gap-2">
                    {week.slice(0, FIRST_FAILURES).map((item) => (
                      <Failure key={item.id} item={item} />
                    ))}
                  </ul>
                  <Reveal show={more}>
                    <ul className="grid gap-2">
                      {week.slice(FIRST_FAILURES).map((item) => (
                        <Failure key={item.id} item={item} />
                      ))}
                    </ul>
                  </Reveal>
                  {week.length > FIRST_FAILURES && (
                    <button
                      type="button"
                      aria-expanded={more}
                      onClick={() => setMore((current) => !current)}
                      className="self-start text-ink-3 transition-colors hover:text-ink-2"
                    >
                      {more
                        ? "收起"
                        : `另外 ${week.length - FIRST_FAILURES} 条`}
                    </button>
                  )}
                </>
              )}
            </div>
          </>
        )}
      </Panel>
    </PageSection>
  );
}
