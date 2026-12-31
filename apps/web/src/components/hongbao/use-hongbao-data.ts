import type {
  ActivityParticipationResponse,
  PublicActivity,
} from "@hb/contracts";
import { useQueryClient } from "@tanstack/react-query";
import { useLocation } from "@tanstack/react-router";
import { useAtomValue } from "jotai";
import { useEffect, useRef, useState } from "react";
import {
  ActivityRequestError,
  useManagedActivity,
  usePublicActivity,
} from "../../lib/activities";
import { useActivityPasswords } from "../../lib/activity-passwords";
import { useCurrentActivityId } from "../../lib/activity-route";
import { isAwake, onAwakeChange } from "../../lib/awake";
import { useCurrentParticipation } from "../../lib/claims";
import {
  hongbaoOf,
  mayTakeTitle,
  mineOf,
  passwordViewOf,
  publicViewOf,
  rosterOf,
} from "../../lib/hongbao";
import type { LiveWant } from "../../lib/live";
import {
  liveActivityAtom,
  participationOpen,
  pastDeadline,
  paymentMoves,
  publicSettled,
} from "../../lib/live-state";
import { participationKey } from "../../lib/participation-cache";
import { usePayoutSummary } from "../../lib/payouts";
import { useRosterList } from "../../lib/roster";
import { useIdentity } from "../../lib/session";
import { useBefore } from "../../lib/use-before";
import { queriesLoad } from "../page/page-state";
import type { HongbaoData } from "./use-hongbao";

/** Unpushed, a running 红包 is read again this often; its lists slower. */
const POLL_MS = 5_000;
/**
 * ...and this often while nobody is at the page (lib/awake), read once
 * more as they come back: a guest's page left open read it every 5 s for
 * hours (P8, the user agreed: sweep 2026-11-21).
 */
const IDLE_POLL_MS = 30_000;
const LIST_POLL_MS = 15_000;
const DRAWING_POLL_MS = 1_000;

/**
 * A timed draft off the live channel (a guest's) is read this often: it
 * changes when its sender acts, or it opens, which such a page also reads
 * at its time. Hundreds of guests may wait hours on a timed 红包.
 */
const TIMED_POLL_MS = 15_000;
/**
 * Off the live channel, a timed draft past its time is read this often for
 * DUE_POLL_FOR_MS (it opens then, or a little late), then every
 * TIMED_POLL_MS: once every second until it opened, up to ten minutes
 * while 红包站 was paused, was hundreds of reads a second (2026-11-05).
 */
const DUE_POLL_MS = 1_000;
const DUE_POLL_FOR_MS = 30_000;

/** A timed draft just past its time: it should open any moment. */
function dueNow(activity: PublicActivity | undefined) {
  const at = opensBy(activity);
  const now = Date.now();
  return at !== null && now >= at && now < at + DUE_POLL_FOR_MS;
}

/** When a timed draft opens (scheduled-opening §4); null otherwise. */
function opensBy(activity: PublicActivity | undefined) {
  return activity?.status === "draft" && activity.scheduledOpenAt
    ? Date.parse(activity.scheduledOpenAt)
    : null;
}

/** When a draw being drawn should have its result: its round, or its deadline. */
function drawDueAt(activity: PublicActivity | undefined) {
  if (activity?.draw?.state !== "settling") return null;
  const proof = activity.drawProof;
  return proof?.kind === "draw"
    ? Date.parse(proof.roundAt)
    : Date.parse(activity.deadlineAt ?? "");
}

/** A draw in its seconds between closing and its result: off the live channel, read every second until 30 s past its round. */
function drawing(activity: PublicActivity | undefined) {
  const at = drawDueAt(activity);
  return at !== null && Date.now() < at + 30_000;
}

/**
 * At its end a 代码判定红包 settles everyone still in play (结算中): their
 * pages read their own part again within this, not all at once.
 */
const SETTLED_READ_SPREAD_MS = 3_000;

/** On the live channel, a draw not yet pushed drawn is read this past its round. */
const DRAW_RECHECK_MS = 3_000;

/**
 * 到点执行 (docs/judge-wake-design.md §2): what it wrote comes pushed, but
 * maybe not when it runs next. On the live channel the 红包 is read this past
 * its time, this page's own moment within the spread, then every
 * WAKE_POLL_MS while it has not run.
 */
const WAKE_READ_MS = 2_000 + Math.random() * 6_000;
const WAKE_POLL_MS = 60_000;
/** Someone's own time is only theirs to wait for: looked at so long. */
const OWN_POLL_FOR_MS = 5 * WAKE_POLL_MS;
/**
 * Off it (a guest) that read is how the page hears of it at all: this past
 * its time, then every POLL_MS until DUE_POLL_FOR_MS past, run late or not;
 * after that the poll goes on alone. Watching the clock run down is being
 * idle (lib/awake), so without it a guest saw 揭晓 up to IDLE_POLL_MS late.
 */
const GUEST_WAKE_READ_MS = 1_000 + Math.random() * 2_000;
const DAY_MS = 86_400_000;

/** An open 名单弹窗 reads its lists again at most this often. */
export const ROSTER_FOLLOW_MS = 10_000;
/** At the end, the pages that read it again do so within this, not at once. */
const ROSTER_END_SPREAD_MS = 10_000;

/** The 名单弹窗 is open for this 红包 (its page's, or a list row's). */
function useRosterOpen(id: string) {
  const pageId = useCurrentActivityId();
  const panel = useLocation({
    select: (location) =>
      location.state.panel === "roster"
        ? (location.state.panelFor ?? "")
        : null,
  });
  return panel !== null && (panel || pageId) === id;
}

type FollowedList = {
  dataUpdatedAt: number;
  isFetching: boolean;
  refetch: (options?: { cancelRefetch?: boolean }) => Promise<unknown>;
};

/**
 * The 名单 after a change pushed or polled (someone new among the 名单入口's
 * faces, a draw that moved on, the end): stale, read when its 弹窗 opens.
 * Read again at once only for the sender; in an open 弹窗 at most once per
 * ROSTER_FOLLOW_MS; at the end or a draw's result, by a page whose own title
 * (手气王 / 手气亡 on 我的结果) it may change, within ROSTER_END_SPREAD_MS.
 * Every open page reading it on every claim overloaded D1, and the claims
 * waited behind it (2026-11-04).
 */
function useRosterFollow(
  id: string,
  activity: PublicActivity | undefined,
  {
    claims,
    registrations,
    author,
    open,
    titled,
  }: {
    claims: FollowedList | null;
    registrations: FollowedList | null;
    author: boolean;
    open: boolean;
    titled: boolean;
  },
) {
  const client = useQueryClient();
  // A 代码判定 红包 with many people is settled for a while after its end:
  // 手气王 is known once that is done.
  const stage = activity
    ? `${activity.status}|${activity.draw?.state ?? ""}|${activity.judge?.settling ? "settling" : ""}`
    : null;
  const signature =
    activity && stage !== null
      ? `${stage}|${(activity.rosterPreview ?? [])
          .map((person) => person.id)
          .join(",")}`
      : null;
  const seen = useRef({ signature, stage });
  // Since when the lists are behind, and (the end) when to read them.
  const [behind, setBehind] = useState<{
    since: number;
    endAt: number | null;
  } | null>(null);
  useEffect(() => {
    if (signature === null) return;
    const before = seen.current;
    seen.current = { signature, stage };
    if (before.signature === null || before.signature === signature) return;
    void client.invalidateQueries({
      queryKey: ["activity-roster", id],
      refetchType: "none",
    });
    const now = Date.now();
    setBehind((current) => ({
      since: now,
      endAt:
        current?.endAt ??
        (before.stage !== stage
          ? now + Math.random() * ROSTER_END_SPREAD_MS
          : null),
    }));
  }, [client, id, signature, stage]);

  const lastRead = Math.max(
    claims?.dataUpdatedAt ?? 0,
    registrations?.dataUpdatedAt ?? 0,
  );
  const fetching = Boolean(claims?.isFetching || registrations?.isFetching);
  const refetchClaims = claims?.refetch;
  const refetchRegistrations = registrations?.refetch;
  useEffect(() => {
    if (!behind || fetching || (!refetchClaims && !refetchRegistrations))
      return;
    // Read since (the 弹窗 opening reads a stale list): nothing to follow.
    if (behind.endAt === null && lastRead > behind.since) {
      setBehind(null);
      return;
    }
    const at = author
      ? 0
      : open
        ? lastRead + ROSTER_FOLLOW_MS
        : behind.endAt !== null && titled
          ? behind.endAt
          : null;
    if (at === null) return;
    const timer = window.setTimeout(
      () => {
        setBehind(null);
        // The page and its 弹窗 ask together: one read.
        void refetchClaims?.({ cancelRefetch: false });
        void refetchRegistrations?.({ cancelRefetch: false });
      },
      Math.max(0, at - Date.now()),
    );
    return () => window.clearTimeout(timer);
  }, [
    behind,
    fetching,
    lastRead,
    author,
    open,
    titled,
    refetchClaims,
    refetchRegistrations,
  ]);
}

/**
 * One 红包's data for its page and its dialogs (名单, 说明): the public read,
 * the sender's own read, the viewer's claim or sign-up, their 口令 and the
 * roster. Every reader shares the same queries.
 *
 * While the live channel is open (lib/live.ts) nothing here polls: the
 * public read arrives pushed, and the rest is read again when a push says
 * it moved. Without it (guests, or turned away) the running 红包 polls,
 * slower while nobody is at the page. Once it is over nothing does, but a
 * payment still on its way. The 名单 is read only where it shows
 * (useRosterFollow).
 */
/** 自领: the 口令 the sender took their own share (or place) with. */
function usedBySender(
  participation: Partial<ActivityParticipationResponse> | undefined,
) {
  const registration = participation?.registration;
  if (registration?.sourcePassword)
    return { text: registration.sourcePassword, label: "registered" as const };
  const claim = participation?.claim;
  return claim?.sourcePassword
    ? { text: claim.sourcePassword, label: "claimed" as const }
    : null;
}

/** How often its public read is read again; false: pushed, or done. */
function publicPoll(
  activity: PublicActivity | undefined,
  live: boolean,
  awake: boolean,
): number | false {
  // Ended, still settling everyone (many people, a batch at a time): off
  // the live channel by now, so it asks, slowly, until that is done.
  if (activity?.judge?.settling) return awake ? TIMED_POLL_MS : IDLE_POLL_MS;
  return publicSettled(activity)
    ? false
    : // A timed draft's opening, or its going back to a draft, is pushed
      // (scheduled-opening §4): no polling for it while live.
      opensBy(activity) !== null
      ? live
        ? false
        : dueNow(activity)
          ? DUE_POLL_MS
          : TIMED_POLL_MS
      : // Being drawn (开奖证明): each step is pushed (closed, its random
        // number, drawn); off the live channel, read every second.
        !live && drawing(activity)
        ? DRAWING_POLL_MS
        : // Past the deadline the push should say so; until it has, ask.
          live && !pastDeadline(activity)
          ? false
          : awake
            ? POLL_MS
            : IDLE_POLL_MS;
}

export function useHongbaoPageData(id: string) {
  const identity = useIdentity();
  const user = identity.user;
  const userId = user?.id ?? null;
  const live = useAtomValue(liveActivityAtom) === id;
  const publicQuery = usePublicActivity(
    id,
    userId,
    identity.ready,
    // Asked as the query sets its timer (each render, each read): going
    // idle slows it from its next read on, without rendering the page.
    (activity) => publicPoll(activity, live, isAwake()),
  );
  const activity = publicQuery.data?.activity;
  const settled = publicSettled(activity);
  // 定时开放 (scheduled-opening §4): a page on the live channel hears it
  // open, or go back to a draft, pushed, and reads nothing. One off it (a
  // guest) reads it right at its time; past it, DUE_POLL_MS for a while
  // (above). Hundreds of pages watch a timed 红包 (2026-11-05).
  const opensAt = opensBy(activity);
  const refetchPublic = publicQuery.refetch;
  // Someone back at a page left idle (P8): read it now rather than up to
  // IDLE_POLL_MS on; that read sets the poll back to POLL_MS.
  const slowed =
    activity !== undefined &&
    publicPoll(activity, live, false) === IDLE_POLL_MS;
  useEffect(() => {
    if (!slowed) return;
    return onAwakeChange(() => {
      if (isAwake()) void refetchPublic();
    });
  }, [slowed, refetchPublic]);
  useEffect(() => {
    if (opensAt === null || live) return;
    const left = opensAt - Date.now();
    if (left <= 0) return;
    const timer = setTimeout(() => void refetchPublic(), left + 50);
    return () => clearTimeout(timer);
  }, [opensAt, live, refetchPublic]);
  // A draw on the live channel: its steps come pushed. Should its result
  // not have come by DRAW_RECHECK_MS past its round, it is read once (the
  // user, 2026-11-05: no longer every second, hundreds of pages at once).
  const drawDue = drawDueAt(activity);
  useEffect(() => {
    if (drawDue === null || !live) return;
    const timer = setTimeout(
      () => void refetchPublic(),
      Math.max(0, drawDue + DRAW_RECHECK_MS - Date.now()),
    );
    return () => clearTimeout(timer);
  }, [drawDue, live, refetchPublic]);
  const wakeDue =
    activity?.judge?.wakeAt &&
    !activity.judge.paused &&
    !activity.judge.stopped &&
    !activity.fundsPaused &&
    !settled
      ? Date.parse(activity.judge.wakeAt)
      : null;
  useEffect(() => {
    if (wakeDue === null) return;
    const past = live ? WAKE_READ_MS : GUEST_WAKE_READ_MS;
    let timer: ReturnType<typeof setTimeout>;
    const wait = () => {
      const now = Date.now();
      if (!live && now > wakeDue + DUE_POLL_FOR_MS) return;
      const left = wakeDue + past - now;
      timer =
        left > DAY_MS
          ? // A timer holds 24 days at most.
            setTimeout(wait, DAY_MS)
          : setTimeout(read, left > 0 ? left : live ? WAKE_POLL_MS : POLL_MS);
    };
    const read = () => {
      // Several parts of one page wait for it: they share the read.
      void refetchPublic();
      wait();
    };
    wait();
    return () => clearTimeout(timer);
  }, [wakeDue, live, refetchPublic]);
  // Only the clock ends a 红包 at its deadline: the page turns over then.
  useBefore(
    activity && !activity.draw && activity.deadlineAt && !settled
      ? Date.parse(activity.deadlineAt)
      : 0,
  );
  const running = Boolean(activity) && !settled;
  // Deleted while it was open here, too: what was read of it stays.
  const missing =
    publicQuery.error instanceof ActivityRequestError &&
    (publicQuery.error.status === 404 || publicQuery.error.status === 403);
  const author = Boolean(activity && user && activity.author.id === user.id);
  const managedQuery = useManagedActivity(
    userId ?? "",
    id,
    author,
    // A 草稿 waits on its merchant to open; the rest changes by its sender.
    activity?.status === "draft" ? LIST_POLL_MS : false,
  );
  // The sender's too: they may take a share of their own (自领,
  // docs/self-claim-design.md). Read beside the public read, not after it:
  // a round trip later, a page already taken part in came with its big
  // cover and folded it. Not where the public read failed (none there).
  const participationQuery = useCurrentParticipation(
    userId ?? "",
    id,
    Boolean(userId && (activity || publicQuery.isPending) && !missing),
    activity?.draw?.state,
    live,
  );
  // The end settles whoever is still in play and names nobody: a page that
  // still has its viewer unsettled reads their own part once more, or it
  // stayed at 待结算 until reloaded (2026-12-22, a 拼车红包 at its deadline;
  // docs/judge-protocol-additions.md §9).
  const client = useQueryClient();
  const unread =
    settled &&
    !activity?.judge?.settling &&
    participationQuery.data?.standing?.settled === false;
  useEffect(() => {
    if (!unread || !userId) return;
    const timer = setTimeout(
      () =>
        void client.invalidateQueries({
          queryKey: participationKey(userId, id),
          exact: true,
        }),
      Math.random() * SETTLED_READ_SPREAD_MS,
    );
    return () => clearTimeout(timer);
  }, [unread, userId, id, client]);
  // Their own times (onUserTimer, docs/judge-hooks-design.md §5): what came of
  // one is pushed to them, and read a while past it, then now and again, in
  // case it was not.
  const ownDue =
    settled || activity?.judge?.paused || activity?.judge?.stopped
      ? undefined
      : participationQuery.data?.standing?.timers?.[0]?.at;
  useEffect(() => {
    if (ownDue === undefined || !userId) return;
    let timer: ReturnType<typeof setTimeout>;
    const read = () => {
      void client.invalidateQueries({
        queryKey: participationKey(userId, id),
        exact: true,
      });
      wait();
    };
    const wait = () => {
      const left = ownDue + WAKE_READ_MS - Date.now();
      if (left > DAY_MS) timer = setTimeout(wait, DAY_MS);
      else if (left > -OWN_POLL_FOR_MS)
        timer = setTimeout(read, left > 0 ? left : WAKE_POLL_MS);
    };
    wait();
    return () => clearTimeout(timer);
  }, [ownDue, userId, id, client]);
  // A draft shows no 口令 to others: they are read once it opens. Only a
  // 口令红包 has any: a 代码判定 or 直接领取 one always answered none, read
  // every 15 s by each guest, after each submission and at the end
  // (sweep 2026-11-21, L7).
  const passwordsEnabled = Boolean(
    activity &&
      !author &&
      activity.status !== "draft" &&
      (activity.participationMode ?? "password") === "password",
  );
  const passwordsQuery = useActivityPasswords(
    userId,
    id,
    passwordsEnabled,
    activity?.participationMode,
    running && !live ? LIST_POLL_MS : false,
  );
  const draw = activity?.reward?.mode === "timed_draw";
  const viewer = user?.username ?? null;
  // The 名单 is read where it shows: its 弹窗, the sender's own (each
  // payment), and the 手气王 / 手气亡 on 我的结果 of whoever took part.
  // The 名单入口's faces come with the public read.
  const rosterOpen = useRosterOpen(id);
  const tookPart = Boolean(
    participationQuery.data?.claim || participationQuery.data?.registration,
  );
  const claimsEnabled = Boolean(
    (author || rosterOpen || tookPart) &&
      activity &&
      activity.status !== "draft" &&
      (!draw || activity.draw?.state === "completed"),
  );
  const registrationsEnabled = Boolean(
    (author || rosterOpen) && activity && activity.status !== "draft" && draw,
  );
  // Unpushed, the sender's 名单 shows each payment until it is through;
  // an open 弹窗 follows the public read (useRosterFollow).
  const listPoll = (paymentsOpen: boolean) =>
    !live && author && (running || paymentsOpen) ? LIST_POLL_MS : false;
  const claims = useRosterList(id, "claims", {
    enabled: claimsEnabled,
    viewer,
    author: author ? userId : null,
    poll: listPoll,
  });
  const registrations = useRosterList(id, "registrations", {
    enabled: registrationsEnabled,
    viewer,
    author: author ? userId : null,
    poll: listPoll,
  });
  useRosterFollow(id, activity, {
    claims: claimsEnabled ? claims.query : null,
    registrations: registrationsEnabled ? registrations.query : null,
    author,
    open: rosterOpen,
    // Theirs may turn 手气王 or 手气亡 at the end, on whichever page of the
    // 名单 it is. Equal shares (固定均分) have neither.
    titled:
      (activity?.reward?.mode !== "fixed" ||
        (activity.raise?.count ?? 0) > 0) &&
      mayTakeTitle(participationQuery.data, claims.rows),
  });
  // 发放情况 for its sender, once somebody took part (05 §3), or once a
  // 🐟额 one ended with nobody: all of it came back.
  const payouts = usePayoutSummary(userId ?? "", id, {
    enabled:
      author &&
      activity?.status !== "draft" &&
      ((activity?.rosterPreview?.length ?? 0) > 0 ||
        (activity?.funding === "balance" && activity.status === "ended")),
    changed: `${activity?.status}|${activity?.draw?.state ?? ""}|${(
      activity?.rosterPreview ?? []
    )
      .map((person) => person.id)
      .join(",")}`,
  });
  // At the end every 口令 shows: read them once more.
  const seenSettled = useRef(settled);
  const refetchPasswords = passwordsQuery.refetch;
  useEffect(() => {
    const before = seenSettled.current;
    seenSettled.current = settled;
    if (!before && settled && passwordsEnabled) void refetchPasswords();
  }, [settled, passwordsEnabled, refetchPasswords]);

  const managed = managedQuery.data?.activity ?? null;
  const ready = Boolean(activity) && (!author || managed !== null);
  let data: HongbaoData | null = null;
  if (activity && ready) {
    const view = publicViewOf(activity);
    const roster = rosterOf(view, claims.rows, registrations.rows, claims.luck);
    data = {
      activity: hongbaoOf(activity, managed),
      view,
      roster,
      passwords: passwordViewOf(
        passwordsQuery.data,
        author && managed
          ? {
              passwords: managed.config.passwords,
              used: usedBySender(participationQuery.data),
              added: managed.addedPasswords,
            }
          : null,
      ),
      mine: mineOf(participationQuery.data, view, roster),
      standing: participationQuery.data?.standing ?? null,
      waiting: participationQuery.data?.waiting ?? null,
      blocked: participationQuery.data?.blocked === true,
      author,
      payouts,
    };
  }
  // What the live channel is for: the 红包 running, or timed to open (its
  // waiters counted, its opening heard: scheduled-opening §6), or after it
  // a payment this person sees (theirs; for the sender, any of the 红包's,
  // on whichever page of the 名单: only the first 20 were looked at, and
  // their page stopped while the rest still waited).
  const timed =
    activity?.status === "draft" && activity.scheduledOpenAt !== undefined;
  const liveWant: LiveWant =
    !user || !activity || (activity.status === "draft" && !timed)
      ? null
      : running || timed
        ? "running"
        : (
              author
                ? (payouts?.moving ?? 0) > 0 ||
                  claims.rows.some((row) => paymentMoves(row.payment))
                : participationOpen(participationQuery.data)
            )
          ? "waiting"
          : null;
  return {
    data,
    missing,
    identity,
    liveWant,
    /** The page waits for the public read (and the sender's own). */
    load: author
      ? queriesLoad(publicQuery, managedQuery)
      : queriesLoad(publicQuery),
    /** The viewer's own part is still being read. */
    partLoading: participationQuery.isLoading,
    rosterLists: { claims, registrations },
  };
}

export type HongbaoPageData = ReturnType<typeof useHongbaoPageData>;
