import {
  CLAIM_REFUSALS,
  type JudgeAnnouncement,
  type JudgeView,
  type PaymentLine,
  type PaymentView,
  type PublicActivity,
  type RaiseEntry,
} from "@hb/contracts";
import { atom } from "jotai";
import type { ParticipationCache } from "./participation-cache";

/** The 红包 whose changes arrive pushed right now (lib/live.ts). */
export const liveActivityAtom = atom<string | null>(null);

/**
 * When the channel last said the viewer's own part of that 红包 moved, or
 * may have while it was away: what follows it slower than the page's own
 * reads do (the sender's 发放情况, lib/payouts.ts).
 */
export const liveMovedAtom = atom<{ id: string; at: number } | null>(null);

/**
 * How many people have that 红包's page open on its live channel, each
 * counted once (signed-in viewers only: nobody else is on it), with the
 * most at once and how many different people looked so far
 * (docs/viewer-stats-design.md). Known only while the channel is connected.
 */
export const liveViewersAtom = atom<{
  id: string;
  count: number;
  peak?: number;
  peakAt?: string;
  total?: number;
} | null>(null);

/**
 * 代码判定: how many times that 红包's code has judged, pushed at most once
 * a second. The public read says it too; the page shows the larger.
 */
export const liveJudgedAtom = atom<{ id: string; count: number } | null>(null);

/**
 * 代码判定 (docs/programmable-hongbao-design.md §3 一批一起写): the viewer's
 * submission joined the queue with `ahead` before it, at `at`; the page
 * counts down by 已判定 N 次 from there.
 */
export const liveQueuedAtom = atom<{
  id: string;
  ahead: number;
  at: number;
  /** A direct or 口令 claim: about how long, and its submission. */
  seconds?: number;
  submissionId?: string;
} | null>(null);

/**
 * Where the viewer's own payment stands there, as last pushed, and when that
 * came (docs/payout-line-design.md §3).
 */
export const livePlaceAtom = atom<
  ({ id: string; at: number } & PaymentLine) | null
>(null);

/**
 * 代码判定, protocol 4 (docs/judge-page-design.md §2), pushed with it: what
 * everyone sees (the read's or this, whichever is later), and the lines
 * added to 动态 since the page connected, newest first, the latest
 * ANNOUNCEMENTS_KEPT of them.
 */
export const liveViewAtom = atom<{ id: string; view: JudgeView } | null>(null);
export const liveAnnouncementsAtom = atom<{
  id: string;
  total: number;
  items: JudgeAnnouncement[];
} | null>(null);
/**
 * 加注 just made (docs/raise-design.md §3.4): said on the cover's line for a
 * few seconds, newer ones in place of older.
 */
export const liveRaisesAtom = atom<{
  id: string;
  items: RaiseEntry[];
} | null>(null);
/** 动态 the page holds on to, however long it stays open (§2). */
export const ANNOUNCEMENTS_KEPT = 100;

/** Lines from a read and from pushes as one list: each once, newest first. */
export function mergeAnnouncements(
  ...lists: (readonly JudgeAnnouncement[] | undefined)[]
) {
  const byNumber = new Map<number, JudgeAnnouncement>();
  for (const list of lists)
    for (const item of list ?? []) byNumber.set(item.n, item);
  return [...byNumber.values()].sort((a, b) => b.n - a.n);
}

/**
 * Nothing public about this 红包 will change anymore (api: live.ts
 * liveEnded), so its page stops reading it. A 草稿 still may: it opens.
 */
export function publicSettled(activity: PublicActivity | undefined) {
  if (!activity || activity.status === "draft") return false;
  if (activity.draw)
    return (
      activity.draw.state === "completed" || activity.draw.state === "empty"
    );
  return activity.status !== "active";
}

/** Past its deadline by the clock, before a read has said it ended. */
export function pastDeadline(activity: PublicActivity | undefined) {
  return Boolean(
    activity &&
      !activity.draw &&
      activity.status === "active" &&
      activity.deadlineAt &&
      Date.parse(activity.deadlineAt) <= Date.now(),
  );
}

/**
 * A payment on its way. `confirmed` and `failed` (未发出) are done;
 * `attention` waits on a person (its claimant sending it again,
 * payments/resend.ts), not on the system.
 */
export const paymentOpen = (payment?: { status: string } | null) =>
  Boolean(
    payment &&
      payment.status !== "confirmed" &&
      payment.status !== "attention" &&
      payment.status !== "failed",
  );

/**
 * A payment that moves with nobody doing anything: one on its way, one held
 * for its claimant that 转入🐟额 follows by itself, or one refused for good
 * that the payments job ends in minutes (api: live.ts liveWaiting). Worth
 * the live channel; the last two are no reason to poll.
 */
export const paymentMoves = (
  payment?: {
    status: string;
    reason?: string | null;
    convert?: PaymentView["convert"];
  } | null,
) =>
  paymentOpen(payment) ||
  Boolean(
    payment?.status === "attention" &&
      (payment.convert || CLAIM_REFUSALS.includes(payment.reason ?? "")),
  );

/** This person's part of a 红包 that can still move: a payment, a draw. */
export function participationOpen(data: ParticipationCache | undefined) {
  const registration = data?.registration;
  return (
    paymentMoves(data?.claim?.payment) ||
    paymentMoves(registration?.claim?.payment) ||
    registration?.status === "registered" ||
    registration?.status === "drawing"
  );
}
