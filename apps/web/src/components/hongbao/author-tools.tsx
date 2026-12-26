import { type ActivityPoints, PAYOUT_FUNDS_WAIT_DAYS } from "@hb/contracts";
import { useNavigate } from "@tanstack/react-router";
import { useAtom } from "jotai";
import {
  AlertTriangle,
  ArrowUpRight,
  CalendarClock,
  Download,
  Eye,
  PauseCircle,
  Share2,
} from "lucide-react";
import { useEffect, useState } from "react";
import { activityCode, senderPagePath } from "../../lib/activity-route";
import type { HongbaoActivity } from "../../lib/hongbao";
import { judgeRecordsUrl, useCodeFailures } from "../../lib/judge";
import { CREDIT_MERCHANT_URL } from "../../lib/payment-display";
import { usePointsDetail } from "../../lib/points";
import { clockLabel, openingLabel } from "../../lib/roster-time";
import { useIdentity, useSessionUser } from "../../lib/session";
import { savedDraftAtom } from "../../lib/store";
import { CancelScheduleDialog } from "../hongbao-form/cancel-schedule-dialog";
import { JudgeNoticeCallout } from "../judges/judge-notice";
import { Callout, Panel } from "../page/page";
import { Button, buttonVariants } from "../ui/button";
import { ButtonLink, MoreLink } from "../ui/button-link";
import { SenderLinks } from "./sender-links";

const failureKinds = {
  threw: "抛错",
  timeout: "超时",
  invalid: "返回不对",
  memory: "内存超了",
} as const;

/** How many failures the 红包 page lists; the rest are in 判定记录. */
const FAILURES_SHOWN = 3;

/**
 * 出错记录 (07 §6): the latest failures and whose, the way to all of them,
 * and while the 红包 runs, how many in a row now.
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
  const all = `${senderPagePath(activity.id, "stats")}?filter=failed`;
  return (
    <Panel className="grid gap-2 p-4">
      <div className="flex flex-wrap items-baseline justify-between gap-x-3">
        <h3 className="text-sm font-medium text-ink">出错记录</h3>
        {!ended && failures.failuresInRow > 0 && (
          <span className="text-xs text-ink-3">
            现在连续出错 {failures.failuresInRow} 次
          </span>
        )}
      </div>
      <ul className="grid gap-2">
        {failures.items.slice(0, FAILURES_SHOWN).map((item) => (
          <li
            key={`${item.at}:${item.user.username}:${item.detail}`}
            className="grid gap-0.5"
          >
            <span className="text-sm break-words text-ink-2">
              {clockLabel(Date.parse(item.at))} · {item.user.displayName} ·{" "}
              {failureKinds[item.kind]}
            </span>
            <span className="font-mono text-xs break-all text-ink-3">
              {item.detail}
            </span>
          </li>
        ))}
      </ul>
      {failures.items.length > FAILURES_SHOWN && (
        <MoreLink
          href={all}
          onGo={() => void navigate({ href: all })}
          className="-ml-2 justify-self-start"
        >
          全部出错记录
        </MoreLink>
      )}
    </Panel>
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
 * On the sender's own 红包: the way to its 📝 / 📊 / 🧾 pages (production's
 * 管理活动 menu), and for a 草稿 the note that this is only a preview; while
 * a 红包 with 首页领取 off runs, how to share it (it is shared from here).
 * A 代码判定红包 adds what its code did (07 §6): its failures, the pause
 * they bring, and once over its full records to replay.
 */
export function AuthorTools({
  activity,
  ended,
}: {
  activity: HongbaoActivity;
  ended: boolean;
}) {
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
      className="grid gap-2"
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
      {/* 商户余额不足 (docs/payout-stop-design.md §4). */}
      {activity.fundsPaused && !ended && (
        <Callout
          tone="warning"
          icon={PauseCircle}
          title="商户余额不足，奖励发放已暂停"
        >
          <span className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1">
            <span>
              已有奖励因你的 Credit
              余额不足暂未发放，新领取也已暂停。补足余额后，系统将自动继续发放；未发放的奖励全部发出后，领取自动恢复。系统将自动重试至{" "}
              {openingLabel(activity.fundsPaused.stopAt)}
              ；届时仍未成功，未发放的奖励将终止发放，红包也将结束。
            </span>
            <ButtonLink href={CREDIT_MERCHANT_URL} className="gap-1.5">
              前往 Credit 站
              <ArrowUpRight aria-hidden="true" />
            </ButtonLink>
          </span>
        </Callout>
      )}
      {activity.fundsStopped && (
        <Callout
          tone="danger"
          icon={AlertTriangle}
          title="商户余额不足，红包已结束"
        >
          <span className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1">
            {/* The wait the API stops at, not a copy of it (sweep 2026-11-21). */}
            <span>
              你的 Credit 余额不足已持续 {PAYOUT_FUNDS_WAIT_DAYS}{" "}
              天，未发放的奖励已终止发放，不再重试。
            </span>
            <MoreLink
              href="/payments"
              onGo={() => void navigate({ to: "/payments" })}
            >
              付款记录
            </MoreLink>
          </span>
        </Callout>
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
          title="判定器连续出错，已暂停领取"
        >
          <span className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1">
            <span>
              {activity.fish
                ? "开放后判定器不能换。提前结束后，剩下的退回你的🐟额。"
                : "开放后判定器不能换。提前结束后，未领取的部分不再发放。"}
            </span>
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
        </Callout>
      )}
      <Panel className="flex flex-wrap items-center justify-between gap-1 p-1.5">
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
