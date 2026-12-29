import {
  ADMIN_DIAGNOSTIC_THRESHOLDS,
  ADMIN_STUCK_PAYMENT_MS,
  adminThresholdText,
  formatCount,
  type AdminOverview as Overview,
} from "@hb/contracts";
import { useQueryClient } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import {
  AlertTriangle,
  Check,
  ChevronRight,
  Clock,
  type LucideIcon,
  MessageSquarePlus,
  Undo2,
} from "lucide-react";
import { AnimatePresence } from "motion/react";
import {
  adminKey,
  useAdminIdentity,
  useAdminOverview,
} from "../../../lib/admin";
import { cn } from "../../../lib/cn";
import { useReducedMotionPref } from "../../../lib/motion";
import { useNoticeAdmin } from "../../../lib/notices";
import { clockLabel } from "../../../lib/roster-time";
import type { AdminSearch } from "../../../router";
import { PageSection, Panel } from "../../page/page";
import { PageLoad } from "../../page/page-state";
import { ListItem, Reveal, Swap } from "../../ui/reveal";
import { radius, Squircle } from "../../ui/squircle";
import { AdminFrame, listLoad } from "./admin-frame";
import type { AdminListPath } from "./admin-links";
import { AdminDaysSection } from "./admin-overview-days";
import {
  AdminHealth,
  AdminNotices,
  environmentName,
  HEALTH_ID,
  jobTrouble,
  stoppedPermissions,
} from "./admin-overview-health";

/** One line of 要处理的 or 不用马上处理: what, how many, since when. */
type Matter = {
  key: string;
  title: string;
  note: string;
  icon?: LucideIcon;
  /** Amber: slow, though it goes on by itself. */
  slow?: boolean;
  /** The list it opens, filtered to these; none: 运行情况, further down. */
  to?: AdminListPath;
  search?: AdminSearch;
};

/** A threshold in words: 一小时, 十分钟. */
const thresholdText = (key: keyof typeof ADMIN_DIAGNOSTIC_THRESHOLDS) =>
  adminThresholdText(ADMIN_DIAGNOSTIC_THRESHOLDS[key]);

/** "2 笔转入，1 笔转出": the parts that are not zero. */
const parts = (...items: [amount: number | undefined, text: string][]) =>
  items
    .filter(([amount]) => amount)
    .map(([amount, text]) => `${formatCount(amount ?? 0)} ${text}`)
    .join("，");

const sentence = (...clauses: (string | false | null | undefined)[]) =>
  `${clauses.filter(Boolean).join("，")}。`;

/** Since when the oldest of them. */
const oldest = (since: number | null | undefined) =>
  since ? `从 ${clockLabel(since)} 起` : null;

/**
 * What only the 站长 can see to. One line for each page whose tab has a
 * number, with that very number (AdminWaiting), then the site's own: 🐟额's
 * ledger, real money switched off, the platform app's key, the maintenance
 * jobs.
 */
function mattersOf(overview: Overview): Matter[] {
  const { activities, payments, balance, points } = overview.waiting;
  const stopped = stoppedPermissions(overview);
  const { troubled, stoppedSince } = jobTrouble(overview);
  const waiting = payments.stuck + payments.attention;
  const moves = balance.topups + balance.withdrawals;
  return [
    waiting > 0 && {
      key: "payments",
      title: `${formatCount(waiting)} 笔付款要处理`,
      note: sentence(
        parts(
          [
            payments.stuck,
            `笔结果不明超过${adminThresholdText(ADMIN_STUCK_PAYMENT_MS)}`,
          ],
          [payments.attention, "笔发放异常"],
        ),
        oldest(payments.since),
      ),
      to: "/admin/payments" as const,
      search: { anomaly: "waiting" },
    },
    activities.draws > 0 && {
      key: "draws",
      title: `${formatCount(activities.draws)} 个红包到点没有开奖`,
      note: sentence(
        `超过${thresholdText("drawWaitMs")}了`,
        oldest(activities.since),
      ),
      to: "/admin/activities" as const,
      search: { anomaly: "draw" },
    },
    moves > 0 && {
      key: "balance",
      title: `${formatCount(moves)} 笔🐟额进出要处理`,
      note: sentence(
        parts([balance.topups, "笔转入"], [balance.withdrawals, "笔转出"]),
        oldest(balance.since),
      ),
      to: "/admin/balance" as const,
      search: { anomaly: "attention" },
    },
    points.count > 0 && {
      key: "points",
      title: `三方积分有 ${formatCount(points.count)} 项要处理`,
      note: sentence(
        parts(
          [points.reviewing, "种等审核"],
          [points.changes, "处文案改动没看过"],
          [points.payouts, "笔发放结果不明"],
        ),
        oldest(points.since),
      ),
      to: "/admin/points" as const,
    },
    !!overview.ledger && {
      key: "ledger",
      title: `🐟额账目有 ${formatCount(overview.ledger.count)} 处对不上`,
      note: sentence("连着两次对账都没对上", oldest(overview.ledger.since)),
      to: "/admin/balance" as const,
    },
    stopped.length > 0 && {
      key: "stopped",
      title: `${stopped.map(({ name }) => name).join("、")}停着`,
      note: "原因在下面的运行情况里。",
    },
    overview.runtime.platformKeyFailed && {
      key: "platform",
      title: "平台应用的密钥没有通过检查",
      note: "🐟额的转入和转出都要用它。",
      to: "/admin/settings" as const,
      search: { part: "app" },
    },
    stoppedSince !== null
      ? {
          key: "jobs",
          title: "定时维护停了",
          note: sentence(`${clockLabel(stoppedSince)} 之后没有再跑`),
        }
      : troubled.length > 0 && {
          key: "jobs",
          title: `${troubled.length} 项维护出了问题`,
          note: "是哪几项在下面的运行情况里。",
        },
  ].filter((matter) => matter !== false);
}

/** What goes on by itself, or others see to: worth knowing, no number. */
function remindersOf({ reminders }: Overview): Matter[] {
  const { overdue, funds, quota, undelivered } = reminders;
  return [
    overdue.count > 0 && {
      key: "overdue",
      title: `${formatCount(overdue.count)} 笔付款等了超过${thresholdText("paymentWaitMs")}`,
      note: sentence("多数会自己发出去", oldest(overdue.since)),
      slow: true,
      to: "/admin/payments" as const,
      search: { anomaly: "overdue" },
    },
    funds.merchants > 0 && {
      key: "funds",
      title: `${formatCount(funds.merchants)} 个商户余额不足`,
      note: sentence(
        "在等红包作者补足余额",
        `后面排着 ${formatCount(funds.payments)} 笔付款`,
        oldest(funds.since),
      ),
      slow: true,
      to: "/admin/payments" as const,
      search: { part: "merchants" },
    },
    quota.merchants > 0 && {
      key: "quota",
      title: `${formatCount(quota.merchants)} 个商户用完了当天的额度`,
      note: sentence(
        "第二天接着发",
        `后面排着 ${formatCount(quota.payments)} 笔付款`,
      ),
      slow: true,
      to: "/admin/payments" as const,
      search: { part: "merchants" },
    },
    undelivered.count > 0 && {
      key: "undelivered",
      title: `${formatCount(undelivered.count)} 笔付款还没有开始处理`,
      note: sentence(
        `超过${thresholdText("outboxWaitMs")}了`,
        "定时维护会接着处理",
        oldest(undelivered.since),
      ),
      slow: true,
      to: "/admin/payments" as const,
      search: { anomaly: "undelivered" },
    },
    reminders.conversionsRefused > 0 && {
      key: "conversions",
      title: `${formatCount(reminders.conversionsRefused)} 笔奖励没能转入🐟额`,
      note: "最近 7 天里被 Credit 站拒绝的，已经按发放失败结束。",
      icon: Undo2,
      to: "/admin/payments" as const,
      search: { anomaly: "conversion_refused" },
    },
    reminders.requests > 0 && {
      key: "requests",
      title: `${formatCount(reminders.requests)} 个新需求`,
      note: "最近 7 天里大家在施工页提的。",
      icon: MessageSquarePlus,
      to: "/admin/roadmap" as const,
    },
  ].filter((matter) => matter !== false);
}

function MatterRow({ matter, urgent }: { matter: Matter; urgent: boolean }) {
  const reduced = useReducedMotionPref();
  const Icon = matter.icon ?? (urgent ? AlertTriangle : Clock);
  const className =
    "press flex w-full items-center gap-3 p-3 text-left hover:bg-fill-2";
  const body = (
    <>
      <Icon
        aria-hidden="true"
        className={cn(
          "size-5 shrink-0",
          urgent ? "text-danger" : matter.slow ? "text-warning" : "text-ink-3",
        )}
      />
      <span className="grid min-w-0 flex-1 gap-0.5">
        <span
          className={cn(
            "text-sm font-medium tabular-nums",
            urgent ? "text-danger" : "text-ink",
          )}
        >
          {matter.title}
        </span>
        <span className="text-xs text-pretty text-ink-3 tabular-nums">
          {matter.note}
        </span>
      </span>
      <ChevronRight
        aria-hidden="true"
        className={cn("size-4 shrink-0 text-ink-3", !matter.to && "rotate-90")}
      />
    </>
  );
  return (
    <Squircle radius={radius.row}>
      {matter.to ? (
        <Link to={matter.to} search={matter.search ?? {}} className={className}>
          {body}
        </Link>
      ) : (
        <button
          type="button"
          className={className}
          onClick={() =>
            document.getElementById(HEALTH_ID)?.scrollIntoView({
              behavior: reduced ? "auto" : "smooth",
            })
          }
        >
          {body}
        </button>
      )}
    </Squircle>
  );
}

function Matters({
  matters,
  urgent = false,
}: {
  matters: Matter[];
  urgent?: boolean;
}) {
  return (
    <Panel as="ul" className="flex flex-col gap-0.5 p-1.5">
      <AnimatePresence initial={false}>
        {matters.map((matter) => (
          <ListItem key={matter.key}>
            <MatterRow matter={matter} urgent={urgent} />
          </ListItem>
        ))}
      </AnimatePresence>
    </Panel>
  );
}

function OverviewPage({ overview }: { overview: Overview }) {
  const matters = mattersOf(overview);
  const reminders = remindersOf(overview);
  const { environment } = overview.runtime;
  return (
    <AdminFrame
      description={`${environment === "production" ? "" : `${environmentName(environment)}，`}每 30 秒自动刷新。`}
    >
      {/* One column of its own: a section that opens moves its gap too. */}
      <div className="flex flex-col gap-6 @wide/window:gap-8">
        <PageSection title="要处理的">
          <Swap id={matters.length ? "matters" : "none"}>
            {matters.length ? (
              <Matters matters={matters} urgent />
            ) : (
              <Panel className="flex items-center gap-3 px-4.5 py-4 text-sm text-ink-2">
                <Check
                  className="size-5 shrink-0 text-success"
                  aria-hidden="true"
                />
                现在没有要处理的事。
              </Panel>
            )}
          </Swap>
        </PageSection>
        <Reveal show={reminders.length > 0}>
          <PageSection title="不用马上处理">
            <Matters matters={reminders} />
          </PageSection>
        </Reveal>
        <AdminDaysSection openPayments={overview.openPayments} />
        <AdminHealth overview={overview} />
        <AdminNotices />
      </div>
    </AdminFrame>
  );
}

/**
 * /admin 概览 (redesign/07 §10): what waits for the 站长, each line opening
 * the list of just those; what is only slow; today and the last 30 days;
 * how the site runs. Open rows are read every 30 s; the days and 私信通知
 * have reads of their own, and 刷新 reads all three.
 */
export function AdminOverview() {
  const query = useAdminOverview();
  const identity = useAdminIdentity();
  const queryClient = useQueryClient();
  // The same query 私信通知's part reads.
  const notices = useNoticeAdmin(true);
  const others = {
    refetch: () =>
      Promise.all([
        queryClient.refetchQueries({ queryKey: adminKey(identity, "days") }),
        notices.refetch(),
      ]),
  };
  return (
    <PageLoad load={listLoad(query, others)} area>
      {query.data && <OverviewPage overview={query.data} />}
    </PageLoad>
  );
}
