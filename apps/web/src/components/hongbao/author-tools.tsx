import {
  type ActivityPayoutSummary,
  type ActivityPoints,
  formatCount,
  PAYOUT_FUNDS_WAIT_DAYS,
} from "@hb/contracts";
import { useNavigate } from "@tanstack/react-router";
import { useAtom } from "jotai";
import {
  AlertTriangle,
  ArrowUpRight,
  CalendarClock,
  Download,
  Eye,
  KeyRound,
  PauseCircle,
  Share2,
} from "lucide-react";
import { useEffect, useState } from "react";
import { activityCode, senderPagePath } from "../../lib/activity-route";
import type { HongbaoActivity, PublicView } from "../../lib/hongbao";
import { judgeRecordsUrl, useCodeFailures } from "../../lib/judge";
import { runLabel } from "../../lib/judge-runs";
import { CREDIT_MERCHANT_URL } from "../../lib/payment-display";
import { useRefusedMerchant } from "../../lib/payouts";
import { usePointsDetail } from "../../lib/points";
import { clockLabel, openingLabel } from "../../lib/roster-time";
import { useIdentity, useSessionUser } from "../../lib/session";
import { savedDraftAtom } from "../../lib/store";
import { amountText } from "../../lib/units";
import { CancelScheduleDialog } from "../hongbao-form/cancel-schedule-dialog";
import { JudgeNoticeCallout } from "../judges/judge-notice";
import { Callout, Panel } from "../page/page";
import { Button, buttonVariants } from "../ui/button";
import { ButtonLink, MoreLink } from "../ui/button-link";
import { PersonName } from "../ui/person";
import { Reveal, Swap } from "../ui/reveal";
import { PayoutLine } from "./payout-line";
import { SenderLinks } from "./sender-links";

const failureKinds = {
  threw: "代码报错",
  timeout: "超时",
  invalid: "结果不合规定",
  memory: "内存超了",
} as const;

/** 判定记录's 出错: every failure and why. */
const failedRecordsPath = (id: string) =>
  `${senderPagePath(id, "stats")}?filter=failed`;

/**
 * 出错记录 (07 §6): the latest three failures and whose submission each was,
 * how near the pause is while it runs, and the way to all of them in 判定记录
 * (which has what was submitted before and after, so it stays with three).
 */
function CodeFailures({
  activity,
  ended,
}: {
  activity: HongbaoActivity;
  ended: boolean;
}) {
  const navigate = useNavigate();
  const user = useSessionUser();
  const failures = useCodeFailures(user?.id ?? "", activity.id, true).data;
  if (!failures || failures.items.length === 0) return null;
  const { failuresInRow, failuresToPause } = failures;
  const all = failedRecordsPath(activity.id);
  return (
    <Panel className="grid gap-2 p-4">
      <div className="flex flex-wrap items-baseline justify-between gap-x-3">
        <h3 className="text-sm font-medium text-ink">出错记录</h3>
        {!ended && failuresInRow > 0 && !activity.judge?.pausedByWake && (
          <span className="text-xs text-ink-3 tabular-nums">
            {activity.judge?.paused
              ? `已连续出错 ${failuresInRow} 次`
              : `已连续出错 ${failuresInRow} 次，满 ${failuresToPause} 次会自动暂停`}
          </span>
        )}
      </div>
      <ul className="grid gap-2">
        {failures.items.slice(0, 3).map((item) => (
          <li
            key={`${item.at}:${item.user?.username ?? item.hook}:${item.detail}`}
            className="grid min-w-0 gap-0.5"
          >
            <span className="flex min-w-0 items-baseline gap-1 text-sm text-ink-2">
              <span className="shrink-0 tabular-nums">
                {clockLabel(Date.parse(item.at))} ·
              </span>
              {item.user ? (
                <PersonName
                  name={item.user.displayName || item.user.username}
                  username={item.user.username}
                  avatarUrl={item.user.avatarUrl}
                  className="min-w-0"
                />
              ) : (
                <span className="truncate">{runLabel(item, true)}</span>
              )}
              <span className="shrink-0">· {failureKinds[item.kind]}</span>
            </span>
            <span className="line-clamp-2 font-mono text-xs break-all text-ink-3">
              {item.detail}
            </span>
          </li>
        ))}
      </ul>
      <span className="-mr-1.5 -mb-1 justify-self-end">
        <MoreLink href={all} onGo={() => void navigate({ href: all })}>
          看全部出错记录
        </MoreLink>
      </span>
    </Panel>
  );
}

/**
 * Credit no longer takes the key of the merchant this 红包 pays from (its
 * own, maybe a 历史商户): claims go on, their payments wait for a new one.
 */
function KeyNotice({ activity }: { activity: HongbaoActivity }) {
  const navigate = useNavigate();
  const user = useSessionUser();
  const merchant = useRefusedMerchant(user?.id ?? "", activity.merchantId);
  const href =
    merchant?.usageStatus === "legacy"
      ? `/merchant/${merchant.id}`
      : "/merchant";
  return (
    <Reveal show={merchant !== null}>
      <Callout tone="warning" icon={KeyRound} title="商户密钥未通过检查">
        <span className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1">
          <span>
            领取不受影响，但领到的奖励要等密钥更新、检查通过后才发放。
          </span>
          <MoreLink
            href={href}
            onGo={() => void navigate({ href })}
            className="-ml-2.5"
          >
            去更新
          </MoreLink>
        </span>
      </Callout>
    </Reveal>
  );
}

/**
 * 三方积分 (docs/third-party-points-design.md §5 §8): it ended by itself,
 * and why, in the issuer's words when they wrote some; the way to the key.
 */
function PointsStopNotice({ points }: { points: ActivityPoints }) {
  const navigate = useNavigate();
  const detail = usePointsDetail(points.id);
  const copy = detail.data?.system;
  const words =
    points.stop === "insufficient"
      ? copy?.insufficient ||
        `你在 ${points.host} 的余额不足，尚未发放的奖励已终止发放。`
      : points.stop === "key_invalid"
        ? copy?.keyInvalid ||
          `${points.host} 认为你的密钥已失效，尚未发放的奖励已终止发放。`
        : points.stop === "key_removed"
          ? "你删除了这个积分的密钥，尚未发放的奖励已终止发放。"
          : `${points.name}已下架，尚未发放的奖励已终止发放。`;
  return (
    <Callout tone="danger" icon={AlertTriangle} title="红包已提前结束">
      <span className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1">
        <span>{words}</span>
        {points.stop !== "retired" && (
          <MoreLink
            className="-ml-2.5"
            href={`/points/${points.id}`}
            onGo={() => void navigate({ href: `/points/${points.id}` })}
          >
            看我的密钥
          </MoreLink>
        )}
      </span>
    </Callout>
  );
}

/**
 * 商户余额不足 (docs/payout-stop-design.md §4): how many of its payouts wait
 * on it and how much they come to, until when (nobody can say once that time
 * is over: then to top it up soon), and once over that they ended. A 红包
 * 领完 or 过期 before its payouts went through says so too: only claims stop
 * with it, not its payments. The 红包 says that it waits or stopped, its
 * payouts how many: until those are read the words go without.
 */
function FundsNotices({
  activity,
  ended,
  payouts,
}: {
  activity: HongbaoActivity;
  ended: boolean;
  payouts: ActivityPayoutSummary | null | undefined;
}) {
  const navigate = useNavigate();
  const paused = !ended && activity.fundsPaused;
  const held = payouts?.held;
  const stopped = payouts?.stopped;
  const some = (total: { count: number; amount: string }) =>
    `${formatCount(total.count)} 份奖励（共 ${amountText(total.amount, activity.unit)}）`;
  const failed = `${senderPagePath(activity.id, "payments")}?filter=failed`;
  return (
    <>
      <Reveal show={Boolean(paused || (ended && held))}>
        <Callout
          tone="warning"
          icon={PauseCircle}
          title="商户余额不足，奖励发放已暂停"
        >
          <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1">
            {paused ? (
              <Swap id={held ? "counted" : "plain"}>
                {held
                  ? `有 ${some(held)}因你的 Credit 余额不足暂未发放`
                  : "已有奖励因你的 Credit 余额不足暂未发放"}
                ，新领取也已暂停。补足余额后，系统将自动继续发放；未发放的奖励全部发出后，领取自动恢复。
                {paused.stopAt === null
                  ? `已经等了 ${PAYOUT_FUNDS_WAIT_DAYS} 天，请尽快补足，否则未发放的奖励将终止发放，红包也将结束。`
                  : `系统将自动重试至 ${openingLabel(paused.stopAt)}；届时仍未成功，未发放的奖励将终止发放，红包也将结束。`}
              </Swap>
            ) : (
              held && (
                <span>
                  有 {some(held)}因你的 Credit
                  余额不足暂未发放。补足余额后系统会自动继续发放；
                  {held.stopAt === null
                    ? `已经等了 ${PAYOUT_FUNDS_WAIT_DAYS} 天，请尽快补足，否则就终止发放。`
                    : `到 ${openingLabel(Date.parse(held.stopAt))} 仍未成功，就终止发放。`}
                </span>
              )
            )}
            <ButtonLink href={CREDIT_MERCHANT_URL} className="gap-1.5">
              前往 Credit 站
              <ArrowUpRight aria-hidden="true" />
            </ButtonLink>
          </div>
        </Callout>
      </Reveal>
      <Reveal show={Boolean(activity.fundsStopped || stopped)}>
        <Callout
          tone="danger"
          icon={AlertTriangle}
          title={
            activity.fundsStopped
              ? "商户余额不足，红包已结束"
              : "商户余额不足，奖励发放已终止"
          }
        >
          <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1">
            {/* The wait the API stops at, not a copy of it (sweep 2026-11-21). */}
            <Swap id={stopped ? "counted" : "plain"}>
              你的 Credit 余额不足已持续 {PAYOUT_FUNDS_WAIT_DAYS} 天，
              {stopped ? some(stopped) : "未发放的奖励"}已终止发放，不再重试。
            </Swap>
            {(stopped || !payouts) && (
              <MoreLink
                className="-ml-2.5"
                href={failed}
                onGo={() => void navigate({ href: failed })}
              >
                看发放失败的付款
              </MoreLink>
            )}
          </div>
        </Callout>
      </Reveal>
    </>
  );
}

/**
 * On the sender's own 红包: the way to its 📝 / 📊 / 🧾 pages (production's
 * 管理活动 menu), and for a 草稿 the note that this is only a preview; while
 * a 红包 with 首页领取 off runs, how to share it (it is shared from here).
 * Under the buttons, how much of it reached people (payout-line.tsx).
 * A 代码判定红包 adds what its code did (07 §6): its failures, the pause
 * they bring, and once over its full records to replay.
 */
export function AuthorTools({
  activity,
  view,
  payouts,
}: {
  activity: HongbaoActivity;
  view: PublicView;
  payouts: ActivityPayoutSummary | null | undefined;
}) {
  const { ended } = view;
  const navigate = useNavigate();
  const draft = Boolean(activity.draft);
  const code = activity.participation === "code";
  const user = useSessionUser();
  const { csrfToken } = useIdentity();
  const [cancelling, setCancelling] = useState(false);
  // 定时开放 (docs/scheduled-opening-design.md §5, §6).
  const scheduled = draft ? activity.scheduledOpenAt : undefined;
  const verb = activity.mode === "timed_draw" ? "报名" : "领取";
  const credential =
    scheduled !== undefined
      ? activity.openingBlocked === "MERCHANT_CREDENTIALS_REJECTED"
        ? "rejected"
        : activity.openingBlocked === "MERCHANT_CREDENTIALS_UNAVAILABLE"
          ? "unavailable"
          : null
      : null;
  // Saved from /new a moment ago: said once, here where saving landed.
  const [savedDraft, setSavedDraft] = useAtom(savedDraftAtom);
  const [justSaved] = useState(() =>
    savedDraft?.id === activity.id ? savedDraft : null,
  );
  useEffect(() => {
    if (justSaved) setSavedDraft(null);
  }, [justSaved, setSavedDraft]);
  return (
    <section
      aria-label="管理这个红包"
      className="flex flex-col gap-2"
      data-hb-part="author"
    >
      {scheduled !== undefined && (
        <Callout
          tone="warning"
          icon={CalendarClock}
          title={justSaved?.scheduled ? "已定时" : "待开放"}
        >
          <span className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1">
            <span>
              {openingLabel(scheduled)}{" "}
              自动开放。开放前，拿到链接的人能看到这一页，到点才能{verb}。
            </span>
            <Button
              variant="quiet"
              size="sm"
              onClick={() => setCancelling(true)}
            >
              取消定时
            </Button>
          </span>
        </Callout>
      )}
      {credential && (
        <Callout tone="warning" icon={AlertTriangle}>
          <span className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1">
            {/* Not reachable is tried again at its time by itself (schedule.ts
                PASSING): nothing to update then. */}
            <span>
              {credential === "rejected"
                ? "商户的 Client ID 或密钥没通过检查。到点前换好，还能按时开放。"
                : "暂时查不了商户的密钥，到点时会再查。"}
            </span>
            {credential === "rejected" && (
              <MoreLink
                className="-ml-2.5"
                href="/merchant"
                onGo={() => void navigate({ to: "/merchant" })}
              >
                去更新密钥
              </MoreLink>
            )}
          </span>
        </Callout>
      )}
      {draft && scheduled === undefined && activity.scheduleFailure && (
        <Callout tone="danger" icon={AlertTriangle} title="定时开放没有成功">
          {activity.scheduleFailure.reason}
          。已退回草稿，可以重新定时，或者直接开放。
        </Callout>
      )}
      {activity.points?.stop && <PointsStopNotice points={activity.points} />}
      <FundsNotices activity={activity} ended={ended} payouts={payouts} />
      {activity.merchantId && !draft && !ended && (
        <KeyNotice activity={activity} />
      )}
      {draft && scheduled === undefined && (
        <Callout
          tone="warning"
          icon={Eye}
          title={justSaved ? "草稿已保存" : "草稿预览"}
        >
          还没开放：拿到链接的人能看到这一页，开放后才能
          {activity.mode === "timed_draw" ? "报名" : "领取"}。
        </Callout>
      )}
      {activity.pageOnly && !code && !draft && !ended && (
        <Callout tone="warning" icon={Share2} title="关闭了首页领取">
          领取者只能在红包页输入口令。请通过“分享”复制文案，文案中带有红包入口。
        </Callout>
      )}
      {/* 过时 and 公告 (judge-square §20): another's 判定器 it runs on. */}
      {code &&
        !ended &&
        activity.judge?.judge &&
        activity.judge.judge.author.username !== user?.username && (
          <JudgeNoticeCallout
            whose="判定器作者"
            outdated={activity.judge.judge.outdated}
            notice={activity.judge.judge.notice}
          />
        )}
      {code && activity.judge?.paused && !ended && (
        <Callout
          tone="warning"
          icon={PauseCircle}
          title={
            activity.judge.pausedByWake
              ? "判定器定时更新红包时出错，已暂停领取"
              : "判定器连续出错，已暂停领取"
          }
        >
          <span className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1">
            <span>
              {activity.fish
                ? "开放后判定器不能换。提前结束后，待结算的照常发放，剩下的退回你的🐟额。"
                : "开放后判定器不能换。提前结束后，待结算的照常发放，未领取的部分不再发放。"}
            </span>
            <span className="-ml-2.5 flex flex-wrap items-center gap-x-1">
              {/* 出错记录 below has the judgments': a 到点执行 is nobody's,
                  and only 判定记录 says why it failed. */}
              {activity.judge.pausedByWake && (
                <MoreLink
                  href={failedRecordsPath(activity.id)}
                  onGo={() =>
                    void navigate({ href: failedRecordsPath(activity.id) })
                  }
                >
                  看原因
                </MoreLink>
              )}
              <MoreLink
                href={senderPagePath(activity.id, "edit")}
                onGo={() =>
                  void navigate({
                    to: "/🧧/$code/📝",
                    params: { code: activityCode(activity.id) },
                    hash: "end-early",
                  })
                }
              >
                提前结束
              </MoreLink>
            </span>
          </span>
        </Callout>
      )}
      <Panel className="flex flex-col p-1.5">
        <div className="flex flex-wrap items-center justify-between gap-1">
          {/* The hint above already says so on a narrow window. */}
          <span
            className="hidden px-2.5 text-sm text-ink-3 @wide/window:inline"
            data-morph="fade"
          >
            你发的红包
          </span>
          <span
            className="flex flex-1 flex-wrap justify-around gap-1 @wide/window:flex-none @wide/window:justify-end"
            data-morph-children="move"
          >
            <SenderLinks activity={activity} draftFirst />
          </span>
        </div>
        <PayoutLine activity={activity} view={view} payouts={payouts} />
      </Panel>
      {code && !draft && <CodeFailures activity={activity} ended={ended} />}
      {code && ended && (
        <Panel className="flex flex-wrap items-center justify-between gap-3 p-4">
          <p className="min-w-0 flex-1 text-sm text-ink-2">
            每次判定时交给判定器的数据，包括输入和状态。下载后可以用开发包在自己电脑上重放。
          </p>
          <a
            href={judgeRecordsUrl(activity.id)}
            download
            className={buttonVariants({ variant: "secondary", size: "sm" })}
          >
            <Download />
            下载完整记录
          </a>
        </Panel>
      )}
      {scheduled !== undefined && user && activity.version !== undefined && (
        <CancelScheduleDialog
          userId={user.id}
          csrfToken={csrfToken ?? ""}
          activityId={activity.id}
          version={activity.version}
          fish={activity.fish}
          open={cancelling}
          onClose={() => setCancelling(false)}
        />
      )}
    </section>
  );
}
