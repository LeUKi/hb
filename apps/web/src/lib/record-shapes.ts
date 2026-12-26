import type {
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

// Rows of 红包广场 and 我参与的 as the lists draw them: no reads here, so the
// 社区小程序's home draws them too (docs/mini-app-design.md §12).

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

/** A claim or sign-up of this account, as 我参与的 lists it. */
export type JoinedRecord = {
  key: string;
  activityId: string;
  title: string;
  author: string;
  verb: "领取" | "报名";
  password: string | null;
  at: number;
  /** The amount taken, or how a sign-up went. */
  outcome: { label: string; tone: ChipTone; amount?: string };
  /** The payment of a claimed or won share; null for a sign-up. */
  payment: PaymentView | null;
  /** A 🐟额红包's: what was taken is in 🐟额 (在🐟额), no payment. */
  fish: boolean;
  /** Its amounts' unit: LDC, or its 三方积分's. */
  unit: AmountUnit;
  /** 自领: the sender's own share, unpaid (docs/self-claim-design.md). */
  self: boolean;
  /** 代码判定红包: its code judged the claim (代码判定领取). */
  code: boolean;
  ended: boolean;
};

export function joinedRecordOf(item: Participation): JoinedRecord {
  const record = item.kind === "claim" ? item.claim : item.registration;
  const activity = record.activity;
  const base = {
    key: `${item.kind}:${record.id}`,
    activityId: activity.id,
    title: activity.title,
    author:
      activity.author?.displayName || activity.author?.username || "红包作者",
    password: record.sourcePassword ?? null,
    fish: activity.funding === "balance",
    unit: unitOf(activity),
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
    outcome,
    payment:
      registration.status === "won"
        ? (registration.claim?.payment ?? null)
        : null,
    self: registration.status === "won" && registration.claim?.self === true,
  };
}
