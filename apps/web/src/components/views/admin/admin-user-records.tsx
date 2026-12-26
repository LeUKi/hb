import {
  type AdminUserJoined,
  type AdminUserMerchant,
  type LimitedShareQuota,
  shareRoom,
} from "@hb/contracts";
import { useNavigate, useRouter } from "@tanstack/react-router";
import type { ReactNode } from "react";
import { useAdminList } from "../../../lib/admin";
import {
  useAdminUserJoined,
  useAdminUserSending,
} from "../../../lib/admin-users";
import { cn } from "../../../lib/cn";
import type { ChipTone } from "../../../lib/hongbao-text";
import { payoutLabel } from "../../../lib/payment-display";
import { sentRecordOf } from "../../../lib/records";
import { clockLabel, fullTime } from "../../../lib/roster-time";
import {
  expiryLabel,
  resetTime,
  shareCount,
} from "../../../lib/share-quota-plan";
import { amountText, unitOf } from "../../../lib/units";
import type { AdminSearch } from "../../../router";
import { statusOf } from "../../hongbao/hongbao-card";
import { LazyListEnd, useQueryLazyList } from "../../page/lazy-list";
import { ShareBar } from "../../quota/share-packs";
import { MoreLink } from "../../ui/button-link";
import { StatusChip } from "../../ui/status-chip";
import { DetailPart } from "./admin-frame";
import { ActivityLink, AdminLink, type AdminListPath } from "./admin-links";
import { NoneYet } from "./admin-user-stops";

// 用户's detail, 领到 and 发出 (redesign/07 §10): where each share they took
// is now, and what they send with. Read only.

/** A tab's own line of numbers, with the page that has the whole list. */
export function TabLine({
  children,
  more,
}: {
  children?: ReactNode;
  more?: { label: string; to: AdminListPath; search: AdminSearch } | null;
}) {
  const router = useRouter();
  const navigate = useNavigate();
  return (
    <div className="flex min-h-7 items-center justify-between gap-3 text-sm text-ink-2">
      <span className="min-w-0">{children}</span>
      {more && (
        <MoreLink
          className="-me-1.5"
          href={router.buildLocation({ to: more.to, search: more.search }).href}
          onGo={() => void navigate({ to: more.to, search: more.search })}
        >
          {more.label}
        </MoreLink>
      )}
    </div>
  );
}

const toneText: Record<ChipTone, string> = {
  neutral: "text-ink-3",
  success: "text-success",
  warning: "text-warning",
  danger: "text-danger",
  gold: "text-ink-2",
};

const resultWords = {
  registered: { text: "已报名", tone: "gold" },
  drawing: { text: "开奖中", tone: "warning" },
  not_won: { text: "未中奖", tone: "neutral" },
} as const;

/** Where a share is, in a word: its payment's, or that none is owed. */
function whereabouts(item: AdminUserJoined): { text: string; tone: ChipTone } {
  if (item.result) return resultWords[item.result];
  if (item.payment) return payoutLabel(item.payment);
  if (item.self) return { text: "自领", tone: "neutral" };
  return { text: "已到🐟额", tone: "success" };
}

/** The page with that payment: 付款's own, or the 三方积分's records. */
function paymentPage(item: AdminUserJoined) {
  if (!item.payment) return null;
  return item.activity.funding === "points"
    ? {
        to: "/admin/points" as const,
        search: { hongbao: item.activity.id },
      }
    : { to: "/admin/payments" as const, search: { id: item.payment.id } };
}

function JoinedRow({ item }: { item: AdminUserJoined }) {
  const { activity } = item;
  const state = whereabouts(item);
  const page = paymentPage(item);
  return (
    <li className="grid grid-cols-[minmax(0,1fr)_auto] items-baseline gap-x-3 gap-y-0.5 text-sm">
      <span className="truncate">
        <ActivityLink id={activity.id} title={activity.title} />
      </span>
      <span className="text-right text-ink tabular-nums">
        {item.amount === null ? "" : amountText(item.amount, unitOf(activity))}
      </span>
      <span className="truncate text-xs text-ink-3">
        <AdminLink
          to="/admin/users"
          search={{ id: activity.authorId }}
          className="text-inherit"
        >
          {activity.authorName}
        </AdminLink>{" "}
        · <span title={fullTime(item.at)}>{clockLabel(item.at)}</span>
        {item.byToken && " · 用令牌领的"}
      </span>
      <span className={cn("text-right text-xs", toneText[state.tone])}>
        {page ? (
          <AdminLink {...page} className="text-inherit">
            {state.text}
          </AdminLink>
        ) : (
          state.text
        )}
      </span>
    </li>
  );
}

/** 领到: every share and 报名, newest first, 20 at a time. */
export function UserJoined({
  userId,
  counts,
}: {
  userId: string;
  /** From the detail, once it is in. */
  counts: {
    claims: number;
    registrations: number;
    paymentTasks: number;
  } | null;
}) {
  const query = useAdminUserJoined(userId);
  const pages = query.data?.pages ?? [];
  const list = useQueryLazyList({
    hasNextPage: query.hasNextPage,
    isFetchingNextPage: query.isFetchingNextPage,
    isFetchNextPageError: query.isFetchNextPageError,
    fetchNextPage: query.fetchNextPage,
    pageCount: pages.length,
  });
  const seen = new Set<string>();
  const items = pages
    .flatMap((page) => page.items)
    .filter((item) => !seen.has(item.id) && Boolean(seen.add(item.id)));
  return (
    <div className="grid gap-3">
      <TabLine
        more={
          counts?.paymentTasks
            ? {
                label: `收到的付款 ${counts.paymentTasks} 笔`,
                to: "/admin/payments",
                search: { recipient: userId },
              }
            : null
        }
      >
        {counts
          ? `领取 ${counts.claims} 次${counts.registrations ? ` · 报名 ${counts.registrations} 次` : ""}`
          : ""}
      </TabLine>
      <DetailPart query={query} lines={6} what="领取记录">
        {() =>
          items.length === 0 ? (
            <NoneYet>还没有领过红包。</NoneYet>
          ) : (
            <div>
              <ul className="grid gap-3">
                {items.map((item) => (
                  <JoinedRow key={item.id} item={item} />
                ))}
              </ul>
              <LazyListEnd list={list} done="已全部加载" />
            </div>
          )
        }
      </DetailPart>
    </div>
  );
}

/**
 * This week's 份 as /me shows its owner, without 额度包 to buy: what is
 * left, and when it starts over (docs/send-quota-design.md §5).
 */
function WeekQuota({ quota }: { quota: LimitedShareQuota }) {
  const now = Date.now();
  const { weekly, total } = shareRoom(quota, now);
  const { day, time } = resetTime(now);
  return (
    <div className="grid gap-2">
      <p className="text-sm text-ink-3">
        本周还能发{" "}
        <span className="font-semibold text-ink tabular-nums">
          {shareCount(total)} 份
        </span>
      </p>
      <ShareBar part={quota.weekly ? 1 - weekly / quota.weekly : 1} />
      <p className="flex items-center justify-between gap-3 text-xs text-ink-3 tabular-nums">
        <span>
          每周 {shareCount(quota.weekly)} 份，已用{" "}
          {shareCount(quota.weekly - weekly)} 份
        </span>
        <span>
          {day} {time} 重置
        </span>
      </p>
      {quota.packs.map((pack) => (
        <p
          key={pack.id}
          className="flex items-center justify-between gap-3 text-xs text-ink-3 tabular-nums"
        >
          <span>
            额度包还剩 {shareCount(pack.left)} / {shareCount(pack.shares)} 份
          </span>
          <span>{expiryLabel(pack.expiresAt)} 到期</span>
        </p>
      ))}
    </div>
  );
}

/** What holds a merchant's payments, in a chip's few words. */
const stopChips: Record<
  NonNullable<AdminUserMerchant["stop"]>["by"],
  { text: string; tone: ChipTone }
> = {
  unknown: { text: "付款结果不明", tone: "warning" },
  credentials: { text: "密钥未通过", tone: "danger" },
  funds: { text: "余额不足", tone: "danger" },
  quota: { text: "今日额度用完", tone: "warning" },
  idle: { text: "付款没有动静", tone: "warning" },
};

function merchantChip(merchant: AdminUserMerchant) {
  if (merchant.stop) return stopChips[merchant.stop.by];
  // An old one only finishes what it owes: how its key stands says nothing.
  if (!merchant.current) return null;
  if (merchant.credential === "rejected") return stopChips.credentials;
  if (merchant.credential === "passed")
    return { text: "凭证检查通过", tone: "success" as const };
  return { text: "凭证未检查", tone: "neutral" as const };
}

function MerchantRow({ merchant }: { merchant: AdminUserMerchant }) {
  const chip = merchantChip(merchant);
  return (
    <li className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-3 text-sm">
      <span className="grid min-w-0 gap-0.5">
        <span className="truncate">
          <AdminLink to="/admin/payments" search={{ merchant: merchant.id }}>
            {merchant.label}
          </AdminLink>
        </span>
        <span className="truncate text-xs text-ink-3">
          {merchant.current ? "正在用" : "旧商户"} ·{" "}
          {clockLabel(merchant.createdAt)} 绑定
          {merchant.mode === "simulation" && " · 模拟付款"}
        </span>
      </span>
      {chip && <StatusChip tone={chip.tone}>{chip.text}</StatusChip>}
    </li>
  );
}

/** Their latest 红包: a few here, all of them on 红包. */
const LATEST = 5;

function LatestSent({
  query,
}: {
  query: ReturnType<typeof useAdminList<"activities">>;
}) {
  return (
    <DetailPart query={query} lines={4} what="红包">
      {(data) => {
        const items = data.pages[0]?.items.slice(0, LATEST) ?? [];
        return items.length === 0 ? (
          <NoneYet>还没有发过红包。</NoneYet>
        ) : (
          <ul className="grid gap-3">
            {items.map((item) => {
              const { activity, view, archived } = sentRecordOf(
                item.summary,
                item.author,
              );
              const status = statusOf(view, {
                draft: activity.draft,
                archived,
                scheduled: activity.scheduledOpenAt !== undefined,
              });
              return (
                <li
                  key={item.id}
                  className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-3 text-sm"
                >
                  <span className="grid min-w-0 gap-0.5">
                    <span className="truncate">
                      <ActivityLink id={item.id} title={activity.title} />
                    </span>
                    <span className="truncate text-xs text-ink-3 tabular-nums">
                      {clockLabel(item.createdAt)} 创建 · {item.claimedCount}{" "}
                      人领到
                    </span>
                  </span>
                  <StatusChip tone={status.tone}>{status.text}</StatusChip>
                </li>
              );
            })}
          </ul>
        );
      }}
    </DetailPart>
  );
}

/** 发出: what they may still send, what pays for it, and the latest ones. */
export function UserSending({
  userId,
  authored,
}: {
  userId: string;
  /** From the detail, once it is in. */
  authored: number | null;
}) {
  const query = useAdminUserSending(userId);
  const latest = useAdminList("activities", { authorId: userId });
  // Both reads in before either shows: the later one would push the other.
  if (latest.data === undefined && !latest.isError)
    return (
      <DetailPart query={latest} lines={8}>
        {() => null}
      </DetailPart>
    );
  if (query.data === undefined && !query.isError)
    return (
      <DetailPart query={query} lines={8}>
        {() => null}
      </DetailPart>
    );
  return (
    <div className="grid gap-5">
      <section className="grid gap-3">
        <TabLine
          more={
            authored
              ? {
                  label: `全部 ${authored} 个`,
                  to: "/admin/activities",
                  search: { author: userId },
                }
              : null
          }
        >
          <h3 className="font-medium text-ink">最近的红包</h3>
        </TabLine>
        <LatestSent query={latest} />
      </section>
      <DetailPart query={query} lines={3} what="份数和商户">
        {({ quota, merchants }) => (
          <div className="grid gap-5">
            <section className="grid gap-3">
              <h3 className="text-sm font-medium text-ink">发放份数</h3>
              {quota.limited ? (
                <WeekQuota quota={quota} />
              ) : (
                <NoneYet>发多少份没有限制。</NoneYet>
              )}
            </section>
            <section className="grid gap-3">
              <h3 className="text-sm font-medium text-ink">商户</h3>
              {merchants.length === 0 ? (
                <NoneYet>没有绑定商户，只能用🐟额或三方积分发。</NoneYet>
              ) : (
                <ul className="grid gap-3">
                  {merchants.map((merchant) => (
                    <MerchantRow key={merchant.id} merchant={merchant} />
                  ))}
                </ul>
              )}
            </section>
          </div>
        )}
      </DetailPart>
    </div>
  );
}
