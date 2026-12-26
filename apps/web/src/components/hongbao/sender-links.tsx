import { useNavigate, useRouter } from "@tanstack/react-router";
import { BarChart3, PenLine, ReceiptText, UsersRound } from "lucide-react";
import {
  activityCode,
  type SenderPage,
  senderPagePath,
  senderPages,
} from "../../lib/activity-route";
import type { HongbaoActivity } from "../../lib/hongbao";
import { openOverlay } from "../../lib/overlay";
import { Button } from "../ui/button";
import { ButtonLink } from "../ui/button-link";

// 付款记录 is the receipt everywhere (the account's /payments too); the 名单
// is people, so the two never look alike.
const icons = { edit: PenLine, stats: BarChart3, payments: ReceiptText };

/** Button words: the page names, but 编辑 for 编辑红包 (the 红包 is right there). */
const labels: Record<SenderPage, string> = {
  edit: "编辑",
  stats: "尝试统计",
  payments: "付款记录",
};

/** 代码判定红包's 尝试统计 is its 判定记录 (docs/judge-records-design.md §2). */
const labelOf = (page: SenderPage, activity: HongbaoActivity) =>
  page === "stats" && activity.participation === "code"
    ? "判定记录"
    : labels[page];

/**
 * A draft has only 编辑; every 口令红包 and 代码判定红包 has 尝试统计
 * (07 §7); a 🐟额红包 pays nothing out, so it has no 付款记录
 * (balance-design §14), nor has a 三方积分红包, whose payouts are the
 * issuer's (docs/third-party-points-design.md §15 no. 8).
 */
export function senderPagesOf(activity: HongbaoActivity): SenderPage[] {
  if (activity.draft) return ["edit"];
  const pages: SenderPage[] =
    activity.participation !== "direct" ? ["edit", "stats"] : ["edit"];
  return activity.fish || activity.points ? pages : [...pages, "payments"];
}

/** To one of them, or out of the app when it is opened in a new tab. */
function useSenderPage(activity: HongbaoActivity) {
  const navigate = useNavigate();
  return (page: SenderPage, search?: { filter: string }) => ({
    href: `${senderPagePath(activity.id, page)}${search ? `?${new URLSearchParams(search).toString()}` : ""}`,
    onGo: () =>
      void navigate({
        to: `/🧧/$code/${senderPages[page].emoji}` as "/🧧/$code/📝",
        params: { code: activityCode(activity.id) },
        ...(search ? { search } : {}),
      }),
  });
}

/**
 * The sender's 📝 / 📊 / 🧾 pages of one 红包, labelled, on its page. Real
 * links, so they can open in a new tab (a 红包记录 row has SenderIcons).
 */
export function SenderLinks({
  activity,
  draftFirst = false,
}: {
  activity: HongbaoActivity;
  /** A draft's 继续编辑 is the page's main action. */
  draftFirst?: boolean;
}) {
  const go = useSenderPage(activity);
  return senderPagesOf(activity).map((page) => {
    const Icon = icons[page];
    const primary = draftFirst && page === "edit" && activity.draft;
    return (
      <ButtonLink
        key={page}
        {...go(page)}
        variant={primary ? "primary" : "quiet"}
      >
        <Icon aria-hidden="true" />
        {primary ? "继续编辑" : labelOf(page, activity)}
      </ButtonLink>
    );
  });
}

/** A row's icons, always in this order, each in its own place. */
const slots = ["edit", "stats", "roster", "payments"] as const;

/**
 * The same pages as icons, on a 红包记录 row: with the 名单 (before 付款记录:
 * who took part, then what they were paid), opened in place as the 名单弹窗
 * (the 红包 page has its 名单入口). A page this 红包 has not leaves its place
 * empty, so each icon is in one column down the list.
 */
export function SenderIcons({
  activity,
  openPayments = false,
  packed = false,
}: {
  activity: HongbaoActivity;
  /** Payments are held up: 付款记录 opens on 未完成. */
  openPayments?: boolean;
  /** Only what it has, no empty places (a draft in a narrow window). */
  packed?: boolean;
}) {
  const go = useSenderPage(activity);
  const router = useRouter();
  const pages = senderPagesOf(activity);
  return slots.map((slot) => {
    // A draft has nobody on its 名单 yet.
    const has = slot === "roster" ? !activity.draft : pages.includes(slot);
    if (!has)
      return packed ? null : (
        <span
          key={slot}
          aria-hidden="true"
          className="pointer-events-none! size-9 shrink-0"
        />
      );
    if (slot === "roster")
      return (
        <Button
          key={slot}
          id={`roster-entry-${activity.id}`}
          variant="ghost"
          size="icon-sm"
          aria-haspopup="dialog"
          aria-label={`名单「${activity.title}」`}
          title="名单"
          onClick={() =>
            openOverlay(router, { panel: "roster", panelFor: activity.id })
          }
        >
          <UsersRound aria-hidden="true" />
        </Button>
      );
    const Icon = icons[slot];
    const name =
      slot === "stats" ? labelOf(slot, activity) : senderPages[slot].title;
    return (
      <ButtonLink
        key={slot}
        {...go(
          slot,
          slot === "payments" && openPayments ? { filter: "open" } : undefined,
        )}
        variant="ghost"
        size="icon-sm"
        aria-label={`${name}「${activity.title}」`}
        title={name}
      >
        <Icon aria-hidden="true" />
      </ButtonLink>
    );
  });
}
