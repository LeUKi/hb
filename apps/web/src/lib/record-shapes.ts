import type {
  ActivityAuthor,
  ActivitySummary,
  AmountUnit,
  DiscoveryCard,
  Participation,
  PaymentView,
  PublicActivity,
} from "@hb/contracts";
import {
  type HongbaoActivity,
  hongbaoOf,
  type PublicView,
  publicViewOf,
} from "./hongbao";
import { type ChipTone, mineOf } from "./hongbao-text";
import { unitOf } from "./units";

// Rows of 红包广场, 我发的 and 我参与的 as the lists draw them: no reads here, so
// the 社区小程序's home draws them too (docs/mini-app-design.md §12).

/** A card on the 红包广场, with the viewer's own part in it. */
export type SquareRecord = {
  activity: HongbaoActivity;
  view: PublicView;
  mine: { text: string; tone: ChipTone } | null;
  /** Taken part in: its page has the small cover. */
  joined: boolean;
};

export function squareRecordOf(
  card: DiscoveryCard,
  viewerId: string | null,
): SquareRecord {
  const activity: PublicActivity = { ...card, beforeInfo: "" };
  return {
    activity: hongbaoOf(activity),
    view: publicViewOf(activity),
    mine:
      viewerId && card.author.id === viewerId
        ? { text: "你发的", tone: "gold" }
        : mineOf(card),
    joined: Boolean(card.myClaim || card.myRegistration),
  };
}

/** A 红包 this account sent (drafts included), as its own lists show it. */
export type SentRecord = {
  activity: HongbaoActivity;
  view: PublicView;
  archived: boolean;
  scheduleFailure?: { at: string; reason: string };
  /**
   * 代码判定, protocol 5: how many people got something (one settlement,
   * one claim each). Its pool has no shares to count them by.
   */
  claimants?: number;
  /** 加注 on it so far (docs/raise-design.md §3.6). */
  raise?: ActivitySummary["raise"];
  /** Running, but nobody can claim: its code failed, or its 三方积分 is off. */
  claimsPaused?: ActivitySummary["claimsPaused"];
  claimsPausedByWake?: true;
  /** Payments of its claims that are held up. */
  openPayments?: number;
};

export function sentRecordOf(
  summary: ActivitySummary,
  author: ActivityAuthor,
): SentRecord {
  // The sender always sees exact counts.
  const activity: PublicActivity = {
    participationMode: summary.participationMode,
    id: summary.id,
    title: summary.title,
    rewardType: "ldc",
    // Its money's unit (LDC, 🐟额, a 三方积分) on every line it shows.
    ...(summary.funding ? { funding: summary.funding } : {}),
    ...(summary.points ? { points: summary.points } : {}),
    status: summary.status,
    author,
    forceDedicated: summary.forceDedicated,
    topicUrl: summary.topicUrl,
    openedAt: summary.openedAt,
    deadlineAt: summary.deadlineAt,
    // Protocol 5 has no shares: totalCount is the pool in 分 there.
    quantity:
      summary.poolLeft !== undefined
        ? { mode: "pool", left: summary.poolLeft }
        : {
            mode: "exact",
            total: summary.totalCount,
            claimed: summary.claimedCount,
            remaining: Math.max(0, summary.totalCount - summary.claimedCount),
          },
    reward: summary.reward,
    beforeInfo: "",
    ...(summary.paymentMode ? { paymentMode: summary.paymentMode } : {}),
    ...(summary.draw ? { draw: summary.draw } : {}),
    ...(summary.stopped ? { stopped: true as const } : {}),
    ...(summary.fundsStopped ? { fundsStopped: true as const } : {}),
    ...(summary.fundsPaused ? { fundsPaused: summary.fundsPaused } : {}),
    ...(summary.endReason ? { endReason: summary.endReason } : {}),
    ...(summary.scheduledOpenAt
      ? { scheduledOpenAt: summary.scheduledOpenAt }
      : {}),
  };
  const view = publicViewOf(activity);
  return {
    activity: hongbaoOf(activity),
    // 代码判定 over and still paying everyone (multi-prize §2), as its page.
    view: summary.settling
      ? { ...view, ended: true, endReason: "settle" }
      : view,
    archived: summary.status === "archived",
    ...(summary.poolLeft !== undefined
      ? { claimants: summary.claimedCount }
      : {}),
    ...(summary.raise ? { raise: summary.raise } : {}),
    ...(summary.claimsPaused ? { claimsPaused: summary.claimsPaused } : {}),
    ...(summary.claimsPausedByWake
      ? { claimsPausedByWake: summary.claimsPausedByWake }
      : {}),
    ...(summary.openPayments ? { openPayments: summary.openPayments } : {}),
    // 定时开放 that did not open (scheduled-opening §5): said on its row.
    ...(summary.scheduleFailure
      ? { scheduleFailure: summary.scheduleFailure }
      : {}),
  };
}

/** A claim, a sign-up or a 代码判定 one played, as 我参与的 lists it. */
export type JoinedRecord = {
  key: string;
  activityId: string;
  title: string;
  author: string;
  verb: "领取" | "报名" | "开始玩";
  password: string | null;
  at: number;
  /** The amount taken, or how a sign-up or a game went. */
  outcome: { label: string; tone: ChipTone; amount?: string };
  /**
   * 代码判定, played and not settled: its amount is 待结算, not theirs yet
   * (docs/multi-prize-design.md §4.1), so no + and not in 到账's green.
   */
  unsettled?: true;
  /** The payment of a claimed or won share; null for a sign-up. */
  payment: PaymentView | null;
  /** A 🐟额红包's: what was taken is in 🐟额 (在🐟额), no payment. */
  fish: boolean;
  /** Its amounts' unit: LDC, or its 三方积分's. */
  unit: AmountUnit;
  /** A 三方积分红包's: the points' name, whose account the reward goes to. */
  points?: string;
  /** Signed up, its draw to come: when it draws. */
  drawAt?: number;
  /** 自领: the sender's own share, unpaid (docs/self-claim-design.md). */
  self: boolean;
  /** 代码判定红包: its code judged the claim (代码判定领取). */
  code: boolean;
  ended: boolean;
};

export function joinedRecordOf(item: Participation): JoinedRecord {
  const record =
    item.kind === "claim"
      ? item.claim
      : item.kind === "played"
        ? item.played
        : item.registration;
  const activity = record.activity;
  const base = {
    key: `${item.kind}:${record.id}`,
    activityId: activity.id,
    title: activity.title,
    author:
      activity.author?.displayName || activity.author?.username || "红包作者",
    password: ("sourcePassword" in record && record.sourcePassword) || null,
    fish: activity.funding === "balance",
    unit: unitOf(activity),
    ...(activity.points ? { points: activity.points.name } : {}),
    code: activity.participationMode === "code",
    ended: activity.status !== "active",
  };
  if (item.kind === "claim")
    return {
      ...base,
      verb: "领取",
      at: Date.parse(item.claim.claimedAt),
      outcome: { label: "已领取", tone: "success", amount: item.claim.amount },
      payment: item.claim.payment ?? null,
      self: item.claim.self === true,
    };
  if (item.kind === "played") {
    const { pending, settled, startedAt } = item.played;
    return {
      ...base,
      verb: "开始玩",
      at: Date.parse(startedAt),
      outcome: settled
        ? // With a prize it would be a claim.
          { label: "没有领到", tone: "neutral" }
        : Number(pending) > 0
          ? { label: "待结算", tone: "warning", amount: pending }
          : { label: "已参与", tone: "neutral" },
      ...(settled ? {} : { unsettled: true as const }),
      payment: null,
      self: false,
    };
  }
  const registration = item.registration;
  const outcome =
    registration.status === "won"
      ? {
          label: "已中奖",
          tone: "success" as const,
          amount: registration.claim?.amount,
        }
      : registration.status === "not_won"
        ? { label: "未中奖", tone: "neutral" as const }
        : registration.status === "drawing"
          ? { label: "开奖中", tone: "warning" as const }
          : { label: "已报名", tone: "gold" as const };
  return {
    ...base,
    verb: "报名",
    at: Date.parse(registration.registeredAt),
    // Not of one that ended first (its payouts stopped): it never draws.
    ...(registration.status === "registered" &&
    activity.status === "active" &&
    registration.drawAt
      ? { drawAt: Date.parse(registration.drawAt) }
      : {}),
    outcome,
    payment:
      registration.status === "won"
        ? (registration.claim?.payment ?? null)
        : null,
    self: registration.status === "won" && registration.claim?.self === true,
  };
}
