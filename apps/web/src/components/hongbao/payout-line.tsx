import type { ActivityPayoutSummary } from "@hb/contracts";
import { formatCount } from "@hb/contracts";
import { useNavigate, useRouter } from "@tanstack/react-router";
import { ChevronRight } from "lucide-react";
import { senderPagePath } from "../../lib/activity-route";
import type { HongbaoActivity, PublicView } from "../../lib/hongbao";
import { openOverlay } from "../../lib/overlay";
import { amountText } from "../../lib/units";
import { Bone } from "../page/page-state";
import { Button } from "../ui/button";
import { MoreLink } from "../ui/button-link";
import { Reveal, Swap } from "../ui/reveal";
import { ShareBar } from "../ui/share-bar";

/** Both only grow: the newer of the sender's own read and 发放情况's. */
export function ownCounts(
  own: NonNullable<HongbaoActivity["own"]>,
  payouts?: ActivityPayoutSummary | null,
) {
  const registered = payouts?.registered ?? null;
  return {
    claimed: Math.max(payouts?.claimed ?? 0, own.claimed),
    registered:
      registered === null && own.registered === null
        ? null
        : Math.max(registered ?? 0, own.registered ?? 0),
  };
}

/** What a 模糊 红包 hides from everyone else, for its sender. */
export function ownNumbers(
  activity: HongbaoActivity,
  view: PublicView,
  payouts?: ActivityPayoutSummary | null,
) {
  const { own } = activity;
  if (!own) return null;
  const { claimed, registered } = ownCounts(own, payouts);
  if (!view.draw)
    return claimed > 0
      ? `已领 ${formatCount(claimed)} / ${formatCount(own.total)} 份`
      : null;
  if (!registered) return null;
  return view.draw.state === "completed"
    ? `${formatCount(registered)} 人报名，${formatCount(claimed)} 人中奖`
    : [
        `已报名 ${formatCount(registered)} 人`,
        ...(own.limit === null ? [] : [`上限 ${formatCount(own.limit)} 人`]),
        `抽 ${formatCount(own.total)} 人`,
      ].join("，");
}

/** 🐟额: a share is there as it is taken, and the rest comes back. */
function fishWords(activity: HongbaoActivity, payouts: ActivityPayoutSummary) {
  const { confirmed, left } = payouts;
  const given = confirmed.count
    ? `已发出 ${amountText(confirmed.amount, activity.unit)}`
    : "没有发出";
  if (!left || Number(left.amount) === 0) return given;
  const rest = amountText(left.amount, activity.unit);
  return left.returned
    ? `${given}，退回🐟额 ${rest}`
    : `${given}，还剩 ${rest}`;
}

/** So many of its payouts, and the way to them. */
function PayoutLink({
  activity,
  filter,
  children,
}: {
  activity: HongbaoActivity;
  filter: "open" | "failed";
  children: string;
}) {
  const navigate = useNavigate();
  const router = useRouter();
  const href = `${senderPagePath(activity.id, "payments")}?filter=${filter}`;
  // 三方积分 payouts are the issuer's: no 付款记录 here, the 名单 has them
  // (docs/third-party-points-design.md §15 no. 8).
  if (activity.points)
    return (
      <Button
        variant="ghost"
        size="xs"
        className="shrink-0 gap-0.5 pr-1.5"
        onClick={() => openOverlay(router, { panel: "roster" })}
      >
        {children}
        <ChevronRight aria-hidden="true" />
      </Button>
    );
  return (
    <MoreLink href={href} onGo={() => void navigate({ href })}>
      {children}
    </MoreLink>
  );
}

/** 商户直发 and 三方积分: how many are out, and the way to those that are not. */
function Payouts({
  activity,
  payouts,
}: {
  activity: HongbaoActivity;
  payouts: ActivityPayoutSummary;
}) {
  const { confirmed, open, failed } = payouts;
  const all = confirmed.count + open.count + failed.count;
  if (confirmed.count === all)
    return (
      <span className="py-0.5">
        已发放 {formatCount(all)} 笔，共{" "}
        {amountText(confirmed.amount, activity.unit)}
      </span>
    );
  return (
    <span className="flex flex-wrap items-center gap-x-3 gap-y-0.5">
      <span className="flex min-w-[15rem] flex-1 items-center gap-3 py-0.5">
        <span className="min-w-16 flex-1">
          <ShareBar part={confirmed.count / all} />
        </span>
        <span className="shrink-0">
          已发放 {formatCount(confirmed.count)} / {formatCount(all)} 笔
        </span>
      </span>
      <span className="-mr-1.5 -ml-2.5 flex shrink-0 flex-wrap">
        {open.count > 0 && (
          <PayoutLink activity={activity} filter="open">
            {`${formatCount(open.count)} 笔未完成`}
          </PayoutLink>
        )}
        {failed.count > 0 && (
          <PayoutLink activity={activity} filter="failed">
            {`${formatCount(failed.count)} 笔发放失败`}
          </PayoutLink>
        )}
      </span>
    </span>
  );
}

/**
 * 发放情况 in the sender's toolbar, under its buttons (05 §3): how much of
 * the 红包 reached people, and for a 模糊 one the numbers only they see.
 * Nothing until somebody took part, or the end gave a 🐟额 one back whole;
 * grey of the same height until read.
 */
export function PayoutLine({
  activity,
  view,
  payouts,
}: {
  activity: HongbaoActivity;
  view: PublicView;
  /** null while it is being read; undefined: nothing to tell. */
  payouts: ActivityPayoutSummary | null | undefined;
}) {
  const own = ownNumbers(activity, view, payouts);
  // Only their own share was taken, or a draw has not drawn yet: none.
  const paid = payouts
    ? payouts.confirmed.count + payouts.open.count + payouts.failed.count > 0 ||
      (payouts.left?.returned === true && Number(payouts.left.amount) > 0)
    : payouts === null && (!view.draw || view.draw.state === "completed");
  return (
    <Reveal show={own !== null || paid}>
      <div className="mt-1.5 grid gap-1.5 border-t border-line px-2.5 pt-2 pb-1 text-sm text-ink-2 tabular-nums">
        {own && (
          <p className="flex flex-wrap items-baseline justify-between gap-x-3">
            {own}
            <span className="text-xs text-ink-3">别人看不到这些数</span>
          </p>
        )}
        {paid && (
          <Swap id={payouts ? "read" : "reading"}>
            {!payouts ? (
              <span aria-hidden="true" className="flex h-6 items-center">
                <Bone className="h-3.5 w-48" />
              </span>
            ) : activity.fish ? (
              <span className="py-0.5">{fishWords(activity, payouts)}</span>
            ) : (
              <Payouts activity={activity} payouts={payouts} />
            )}
          </Swap>
        )}
      </div>
    </Reveal>
  );
}
