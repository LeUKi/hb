import type {
  ActivityLiveMessage,
  ClaimResult,
  PublicActivity,
} from "@hb/contracts";
import {
  type InfiniteData,
  type Mutation,
  type QueryClient,
  useQueryClient,
} from "@tanstack/react-query";
import { useSetAtom } from "jotai";
import { useEffect, useRef } from "react";
import {
  activityKeys,
  nextPublicActivityReadGeneration,
  type PublicActivityDetail,
} from "./activities";
import { claimMutationKey } from "./claims";
import { myJudgmentsKey } from "./judge";
import {
  ANNOUNCEMENTS_KEPT,
  liveActivityAtom,
  liveAnnouncementsAtom,
  liveJudgedAtom,
  liveMovedAtom,
  livePlaceAtom,
  liveQueuedAtom,
  liveRaisesAtom,
  liveViewAtom,
  liveViewersAtom,
  mergeAnnouncements,
  participationOpen,
  paymentMoves,
} from "./live-state";
import {
  type ParticipationCache,
  participationKey,
} from "./participation-cache";
import { raiseNews, takeRaises } from "./raise";

// A 红包's live channel (api: activities/live.ts). While a signed-in viewer
// has its page open, the 红包's own Durable Object pushes its public read
// after each change, and says `mine` when only the viewer's own part moved
// (a payment; for the sender, their 名单 or their own edit elsewhere). The
// page then polls nothing; guests, and anyone the channel turns away, poll.
// A `mine` while this tab's own claim there waits for its answer waits with
// it: the answer writes the same (lib/claims.ts).

/**
 * Under Cloudflare's idle timeout; answered by the runtime, not the DO.
 * Well under the 3 minutes after which the DO lets a silent socket go
 * (api activities/live.ts LIVE_SILENT_MS), a background tab's once a
 * minute included.
 */
const HEARTBEAT_MS = 30_000;
const PONG_WAIT_MS = 10_000;
/** Back on the page: a line that does not answer by then is gone. */
const PROBE_WAIT_MS = 5_000;
const RETRY_FIRST_MS = 1_000;
const RETRY_LAST_MS = 30_000;
/** A connection that lasted this long starts the next wait over. */
const SETTLED_MS = 30_000;
/** After a reconnect, one's own part is read within this, not all at once. */
const RECONNECT_READ_SPREAD_MS = 3_000;
/** The channel's own ends: the 红包 is over, push only, another tab took over. */
const FINAL_CODES = new Set([1000, 1008, 4001]);
/**
 * A payment's `mine`s while the 红包 runs: one read at once, then at most
 * one more per this, once the last has finished (sweep 2026-11-21, L2).
 */
const PAYMENT_READ_MS = 500;

/**
 * `running`: the 红包 runs, so its public read can change. `waiting`: it is
 * over, but a payment this person sees is still on its way.
 */
export type LiveWant = "running" | "waiting" | null;

type RosterPages = InfiniteData<{
  items: { payment?: { status: string } | null }[];
}>;

/** The viewer's own reads on the page: what `mine` reads again. */
function ownKeys(id: string, userId: string) {
  return {
    participation: participationKey(userId, id),
    roster: ["activity-roster", id, userId, "author"] as const,
    managed: activityKeys.detail(userId, id),
    // 代码判定: a judgment sent from another tab or device of theirs.
    judgments: myJudgmentsKey(userId, id),
  };
}

/**
 * Reads the viewer's own part again. `onlyOpen`: just what can still move
 * (a payment on its way), for the gap between the page's reads and the
 * first connection.
 */
function readOwn(
  client: QueryClient,
  id: string,
  userId: string,
  onlyOpen: boolean,
) {
  const keys = ownKeys(id, userId);
  if (
    !onlyOpen ||
    participationOpen(
      client.getQueryData<ParticipationCache>(keys.participation),
    )
  )
    void client.invalidateQueries({
      queryKey: keys.participation,
      exact: true,
    });
  if (
    !onlyOpen ||
    client
      .getQueriesData<RosterPages>({ queryKey: keys.roster })
      .some(([, data]) =>
        data?.pages.some((page) =>
          page.items.some((item) => paymentMoves(item.payment)),
        ),
      )
  )
    void client.invalidateQueries({ queryKey: keys.roster });
  if (!onlyOpen) {
    void client.invalidateQueries({ queryKey: keys.managed, exact: true });
    void client.invalidateQueries({ queryKey: keys.judgments });
  }
}

/**
 * Only a payment moved (a `mine` with `payment`): the claim and the
 * sender's 名单. Their own copy of the 红包 has no payment in it, and its
 * read goes through the claim line everyone waits in; their judgments did
 * not move (sweep 2026-11-21, L2). Settles when both reads have.
 */
function readPayment(client: QueryClient, id: string, userId: string) {
  const keys = ownKeys(id, userId);
  return Promise.all([
    client.invalidateQueries({ queryKey: keys.participation, exact: true }),
    client.invalidateQueries({ queryKey: keys.roster }),
  ]);
}

/**
 * A draft as pushed, with what only its sender reads of its code kept from
 * their own read: the push is the public one, without the fingerprint and
 * the 联网 addresses until it opens (api: publicJudgeOf). The same object
 * back when there is nothing to keep.
 */
function withSendersOwn(
  pushed: PublicActivity,
  read: PublicActivity | null | undefined,
): PublicActivity {
  const own = read?.judge;
  if (pushed.status !== "draft" || !pushed.judge || !own) return pushed;
  const { fingerprint, network } = own;
  if (fingerprint === undefined && network === undefined) return pushed;
  return {
    ...pushed,
    judge: {
      ...pushed.judge,
      ...(fingerprint !== undefined ? { fingerprint } : {}),
      ...(network !== undefined ? { network } : {}),
    },
  };
}

/**
 * Keeps the 红包's live channel open while `want`: reconnects after a drop
 * (a deploy drops everyone at once, so the waits are spread out), checks
 * the line on coming back to the page, pauses while the page sits in the
 * back-forward cache.
 */
export function useActivityLive(
  id: string,
  userId: string | null,
  want: LiveWant,
) {
  const client = useQueryClient();
  const setLive = useSetAtom(liveActivityAtom);
  const setViewers = useSetAtom(liveViewersAtom);
  const setJudged = useSetAtom(liveJudgedAtom);
  const setQueued = useSetAtom(liveQueuedAtom);
  const setPlace = useSetAtom(livePlaceAtom);
  const setView = useSetAtom(liveViewAtom);
  const setAnnounced = useSetAtom(liveAnnouncementsAtom);
  const setRaises = useSetAtom(liveRaisesAtom);
  const setMoved = useSetAtom(liveMovedAtom);
  const wantNow = useRef(want);
  wantNow.current = want;
  const on = want !== null;
  useEffect(() => {
    if (!on || !userId || typeof WebSocket === "undefined") return;
    const url = `${location.protocol === "https:" ? "wss" : "ws"}://${location.host}/api/activities/${encodeURIComponent(id)}/live`;
    const key = activityKeys.public(id, userId);
    let socket: WebSocket | null = null;
    let stopped = false;
    let paused = false;
    /** The channel ended it (FINAL_CODES): nothing more to connect for. */
    let finished = false;
    let attempts = 0;
    let opens = 0;
    /**
     * The last number heard from the channel (to everyone), kept across
     * reconnects: one skipped means a push was missed (multi-prize §4.3).
     */
    let seq: number | null = null;
    /** When the current line opened. */
    let since = 0;
    let retry: number | undefined;
    let heartbeat: number | undefined;
    let pongWait: number | undefined;
    let ownRead: number | undefined;
    // A payment read under way, or its window still open: a payment `mine`
    // now sets `paidAgain`, read once both are done, so one read always
    // starts after the last `mine` (the final 已到账 is never lost).
    let paidBusy = false;
    let paidAgain = false;
    let paidGap: number | undefined;
    const readPaid = () => {
      paidBusy = true;
      paidAgain = false;
      const gap = new Promise<void>((done) => {
        paidGap = window.setTimeout(done, PAYMENT_READ_MS);
      });
      void Promise.all([readPayment(client, id, userId), gap]).then(() => {
        paidBusy = false;
        if (paidAgain && !stopped) readPaid();
      });
    };
    const onPayment = () => {
      // Over: a funds stop or the end moved the sender's own copy too
      // (its version, for edits after the end), and only the payments'
      // `mine`s follow it.
      if (wantNow.current !== "running") readOwn(client, id, userId, false);
      else if (paidBusy) paidAgain = true;
      else readPaid();
    };
    // This tab's claim here, waiting for its answer (sweep 2026-11-21, L3).
    // Its turn tells all of the claimant's sockets before the answer goes
    // out, this one too, and the answer writes the same: the claim, the
    // standing (read again after a protocol 5 judgment), the judgments, the
    // 红包. So a `mine` meanwhile is held, and read once the claim settles
    // only if it says more: the answer was lost (a dropped line, a 5xx: the
    // page still learns what came of it), a payment moved, or someone
    // else's judgment moved their standing and their own answer did not
    // read it again.
    const claimHere = (mutation: Mutation<unknown, unknown, unknown>) =>
      (mutation.state.variables as { id?: unknown } | undefined)?.id === id;
    const claiming = () =>
      client.isMutating({
        mutationKey: claimMutationKey,
        predicate: claimHere,
      }) > 0;
    let held: {
      bare: boolean;
      payment: boolean;
      failed: boolean;
      /** Its answer read the standing again (participation-cache.ts). */
      reread: boolean;
    } | null = null;
    let unwatchClaims: (() => void) | undefined;
    const releaseHeld = () => {
      unwatchClaims?.();
      unwatchClaims = undefined;
      const was = held;
      held = null;
      if (!was || stopped) return;
      if (was.failed) return readOwn(client, id, userId, false);
      if (was.payment) onPayment();
      if (
        was.bare &&
        !was.reread &&
        client.getQueryData<ParticipationCache>(participationKey(userId, id))
          ?.standing
      )
        void client.invalidateQueries({
          queryKey: participationKey(userId, id),
          exact: true,
        });
    };
    const hold = (payment: boolean) => {
      held ??= { bare: false, payment: false, failed: false, reread: false };
      if (payment) held.payment = true;
      else held.bare = true;
      unwatchClaims ??= client.getMutationCache().subscribe((event) => {
        if (event.type !== "updated" || !held || !claimHere(event.mutation))
          return;
        if (event.action.type === "error") held.failed = true;
        else if (event.action.type === "success")
          held.reread =
            (event.action.data as ClaimResult | undefined)?.result === "judged";
        // Settled only after its own onSuccess or onError has run.
        if (!claiming()) releaseHeld();
      });
    };
    const settle = () => {
      window.clearInterval(heartbeat);
      window.clearTimeout(pongWait);
      setLive((current) => (current === id ? null : current));
      setViewers((current) => (current?.id === id ? null : current));
    };
    const retryLater = () => {
      if (since && Date.now() - since > SETTLED_MS) attempts = 0;
      const wait =
        Math.min(RETRY_LAST_MS, RETRY_FIRST_MS * 2 ** attempts) *
        (0.5 + Math.random());
      attempts += 1;
      retry = window.setTimeout(connect, wait);
    };
    /** A line that stopped answering: let it go now, not when the browser does. */
    const drop = (ws: WebSocket) => {
      ws.onopen = ws.onmessage = ws.onclose = null;
      try {
        ws.close();
      } catch {
        // Already closed.
      }
      if (socket !== ws) return;
      socket = null;
      settle();
      if (!stopped && !paused) retryLater();
    };
    const expectPong = (ws: WebSocket, wait: number) => {
      ws.send("ping");
      window.clearTimeout(pongWait);
      pongWait = window.setTimeout(() => drop(ws), wait);
    };
    const connect = () => {
      if (stopped || paused || finished) return;
      const ws = new WebSocket(url);
      socket = ws;
      since = 0;
      ws.onopen = () => {
        since = Date.now();
        setLive(id);
        // A reconnect may have missed a `mine`; the first connection, one
        // sent while the page read its own part. A deploy reconnects every
        // page at once: theirs are spread over RECONNECT_READ_SPREAD_MS.
        if (opens === 0) readOwn(client, id, userId, true);
        else
          ownRead = window.setTimeout(() => {
            setMoved({ id, at: Date.now() });
            readOwn(client, id, userId, false);
          }, Math.random() * RECONNECT_READ_SPREAD_MS);
        opens += 1;
        heartbeat = window.setInterval(
          () => expectPong(ws, PONG_WAIT_MS),
          HEARTBEAT_MS,
        );
      };
      ws.onmessage = (event) => {
        if (event.data === "pong") {
          window.clearTimeout(pongWait);
          return;
        }
        let message: ActivityLiveMessage;
        try {
          message = JSON.parse(String(event.data));
        } catch {
          return;
        }
        if (message?.type === "mine") {
          // Their claim has its answer (or left the line): no longer waiting.
          setQueued((current) => (current?.id === id ? null : current));
          setMoved({ id, at: Date.now() });
          const payment = message.payment === true;
          if (claiming()) hold(payment);
          else if (payment) onPayment();
          else readOwn(client, id, userId, false);
          return;
        }
        if (message?.type === "queued") {
          setQueued({
            id,
            ahead: message.ahead,
            at: Date.now(),
            ...(message.seconds !== undefined
              ? { seconds: message.seconds }
              : {}),
            ...(message.submissionId
              ? { submissionId: message.submissionId }
              : {}),
          });
          return;
        }
        if (message?.type === "place") {
          const { ahead, stalled } = message;
          setPlace({
            id,
            at: Date.now(),
            ahead,
            ...(stalled ? { stalled } : {}),
          });
          return;
        }
        if (typeof message?.seq === "number") {
          // Missed one: its 动态 whole again, and the 红包 too unless this
          // message is its whole read (as a new connection's first is:
          // after a deploy every page here would read it again at once).
          if (seq !== null && message.seq > seq + 1) {
            if (message.type !== "activity")
              void client.invalidateQueries({ queryKey: key, exact: true });
            void client.invalidateQueries({
              queryKey: ["activity-announcements", id],
            });
          }
          seq = Math.max(seq ?? 0, message.seq);
        }
        if (message?.type === "viewers") {
          const { count, peak, peakAt, total } = message;
          setViewers({ id, count, peak, peakAt, total });
          return;
        }
        if (message?.type === "judged") {
          setJudged({ id, count: message.count });
          // Protocol 5: the pool moved with it (multi-prize §4.3), as the
          // cover and the 附带网页 read it.
          const { unclaimed } = message;
          if (unclaimed !== undefined)
            client.setQueryData<PublicActivityDetail>(key, (previous) => {
              const activity = previous?.activity;
              if (!previous || !activity?.judge) return previous;
              return {
                ...previous,
                activity: {
                  ...activity,
                  judge: { ...activity.judge, unclaimed },
                  ...(activity.quantity.mode === "pool"
                    ? { quantity: { ...activity.quantity, left: unclaimed } }
                    : {}),
                },
              };
            });
          return;
        }
        if (message?.type === "view") {
          setView({ id, view: message.view });
          return;
        }
        if (message?.type === "announce") {
          setAnnounced((current) => ({
            id,
            total: Math.max(
              message.total,
              current?.id === id ? current.total : 0,
            ),
            items: mergeAnnouncements(
              current?.id === id ? current.items : [],
              message.items,
            ).slice(0, ANNOUNCEMENTS_KEPT),
          }));
          return;
        }
        if (message?.type !== "activity" || !message.activity) return;
        // 加注 made since the last push (docs/raise-design.md §3.4).
        if (message.raises && message.raises.length > 0) {
          takeRaises(client, userId, message.raises, message.activity);
          const { raises } = message;
          setRaises((current) => raiseNews(current, id, raises));
        }
        // A poll already on its way could land after this, with older data.
        void client.cancelQueries({ queryKey: key, exact: true }).then(() => {
          let own = false;
          client.setQueryData<PublicActivityDetail>(key, (previous) => {
            const activity = withSendersOwn(
              message.activity,
              previous?.activity,
            );
            own = activity !== message.activity;
            return {
              activity,
              readAt: Date.now(),
              readGeneration: nextPublicActivityReadGeneration(
                previous?.readGeneration ?? 0,
              ),
            };
          });
          // The draft may have been changed in another window: its sender's
          // part is read again, the one kept shown meanwhile.
          if (own)
            void client.invalidateQueries({ queryKey: key, exact: true });
        });
      };
      ws.onclose = (event) => {
        if (socket === ws) socket = null;
        settle();
        if (stopped || paused) return;
        if (FINAL_CODES.has(event.code)) {
          finished = true;
          return;
        }
        // Over, and turned away: nothing it waited for is left. The page
        // reads its own part once instead.
        if (!since && wantNow.current === "waiting") {
          finished = true;
          setMoved({ id, at: Date.now() });
          readOwn(client, id, userId, false);
          return;
        }
        retryLater();
      };
    };
    const reconnectNow = () => {
      if (socket || stopped || paused || finished) return;
      window.clearTimeout(retry);
      attempts = 0;
      connect();
    };
    // Back on the page: the line may have died unnoticed while it was away.
    const onVisible = () => {
      if (document.visibilityState !== "visible") return;
      if (!socket) return reconnectNow();
      if (socket.readyState === WebSocket.OPEN)
        expectPong(socket, PROBE_WAIT_MS);
    };
    // An open socket keeps a page out of some browsers' back-forward cache.
    const onPageHide = () => {
      paused = true;
      window.clearTimeout(retry);
      socket?.close(1000);
    };
    const onPageShow = (event: PageTransitionEvent) => {
      if (!event.persisted) return;
      paused = false;
      reconnectNow();
    };
    window.addEventListener("online", reconnectNow);
    window.addEventListener("pagehide", onPageHide);
    window.addEventListener("pageshow", onPageShow);
    document.addEventListener("visibilitychange", onVisible);
    connect();
    return () => {
      stopped = true;
      window.clearTimeout(ownRead);
      window.clearTimeout(paidGap);
      unwatchClaims?.();
      window.removeEventListener("online", reconnectNow);
      window.removeEventListener("pagehide", onPageHide);
      window.removeEventListener("pageshow", onPageShow);
      document.removeEventListener("visibilitychange", onVisible);
      window.clearTimeout(retry);
      socket?.close(1000);
      settle();
      // Kept across a dropped line: a pushed count is never above the truth,
      // and the read alone may be older (a turn-down pushes nothing else).
      // So are the view and 动态 pushed with it.
      setJudged((current) => (current?.id === id ? null : current));
      setQueued((current) => (current?.id === id ? null : current));
      setPlace((current) => (current?.id === id ? null : current));
      setView((current) => (current?.id === id ? null : current));
      setAnnounced((current) => (current?.id === id ? null : current));
      setRaises((current) => (current?.id === id ? null : current));
    };
  }, [
    id,
    userId,
    on,
    client,
    setLive,
    setViewers,
    setJudged,
    setQueued,
    setPlace,
    setView,
    setAnnounced,
    setRaises,
    setMoved,
  ]);
}
