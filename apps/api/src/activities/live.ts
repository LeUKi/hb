import type {
  ActivityLiveMessage,
  JudgeAnnouncement,
  JudgeView,
  MiniLiveMessage,
  PublicActivity,
  RaiseEntry,
} from "@hb/contracts";
import type { ApiBindings } from "../env";
import {
  originalPaymentSql,
  refusedClaimSql,
  refusedConversionSql,
} from "../payments/current";
import { activityObject } from "../runtime/objects";
import type { ActivityRow } from "./storage";
import { publicViewerStats, type ViewerTally } from "./viewer-stats";

// A 红包's live channel: its ActivityDO (one per 红包) holds the viewers'
// WebSockets, hibernating between changes. It pushes the public read after
// each change, tells a person when only their own part moved (a payment),
// and tells everyone how many people are watching (and, for 代码判定, how
// many times its code has judged, and from protocol 4 what everyone sees
// and the new lines in 动态). Signed-in viewers only;
// everyone else polls. The channel lasts while the 红包 runs, and after
// that for whoever still waits on a payment.

/** Every live socket of a 红包's DO. */
export const LIVE_TAG = "live";
/** One person's sockets (tabs, devices) in that DO. */
export const liveUserTag = (userId: string) => `u:${userId}`;
/** The HTTP route's word for who connected; never a client's. */
export const LIVE_USER_HEADER = "X-HB-Live-User";
/** Enough tabs and devices for one person: a new one replaces the oldest. */
export const MAX_LIVE_PER_USER = 4;
/** Past this the page polls instead, and the DO stays responsive. */
export const MAX_LIVE_SOCKETS = 5_000;
/** At most one push per window: a rush of claims goes out together. */
export const LIVE_COALESCE_MS = 300;
/**
 * 代码判定's 已判定 N 次, its view and 动态: as a claim's, at most one push
 * per window (docs/multi-prize-design.md §4.3; once a second before).
 */
export const LIVE_JUDGED_MS = LIVE_COALESCE_MS;
/**
 * Each waiting person's place in the merchant's line goes out at most once
 * per this (docs/payout-line-design.md): payments leave it seconds apart,
 * and many leaving at once (a stop) are one read.
 */
export const LIVE_LINE_MS = 1_000;
/** Past the deadline by this much, the DO's clock and D1's agree it is. */
export const LIVE_DEADLINE_MARGIN_MS = 250;
/**
 * A socket that connects this soon after the last public read began here,
 * with no change announced since, is handed that read: a page reads the
 * 红包 over HTTP just before it connects, and after a deploy every page
 * reconnects at once, each a whole read in the one object that also runs
 * the claim line (sweep 2026-11-21, L6). A change no push announces (the
 * clock, a 站长 switch) reaches a new socket at most this late.
 */
export const LIVE_READ_REUSE_MS = 1_500;
/** What the browser sends to keep the line open; answered without waking. */
export const LIVE_PING = "ping";
export const LIVE_PONG = "pong";
/**
 * A web page's socket that has not pinged for this long is let go: its
 * page pings every 30 s (once a minute in a background tab), so its peer
 * went without closing — a laptop shut, a phone off the network. Such a
 * socket stayed open for hours and kept its 红包's object awake
 * (docs/redesign/06-production.md §13, 2026-11-20).
 */
export const LIVE_SILENT_MS = 3 * 60_000;
/** Closed for that: not final, so a page that was only asleep comes back. */
export const LIVE_SILENT_CODE = 4002;

/**
 * What says whether the channel is over: the public read has it, and so
 * has the row's summary (service.ts projectActivitySummary), which a
 * payment's move checks rather than the whole read (sweep 2026-11-21, L4).
 */
export type LiveState = Pick<
  PublicActivity,
  "status" | "scheduledOpenAt" | "draw"
>;

/**
 * Nothing more will change for anyone watching: the result is out. A draft
 * is not on the channel, unless it is timed to open: people wait for it
 * (N 人在看) and hear it open (scheduled-opening §6).
 */
export function liveEnded(activity: LiveState) {
  if (activity.status === "draft")
    return activity.scheduledOpenAt === undefined;
  if (activity.draw)
    return (
      activity.draw.state === "completed" || activity.draw.state === "empty"
    );
  return activity.status !== "active";
}

/**
 * Over for 在看人数 (docs/viewer-stats-design.md §3): ended or drawn. A
 * draft whose timing was taken back leaves the channel too, but is not
 * over: it may still open.
 */
export const viewersOver = (activity: LiveState) =>
  activity.status !== "draft" && liveEnded(activity);

// Everything sent to everyone carries the channel's number (`seq`, one
// up each time, kept by the 红包's object): a page that sees one skipped
// reads the 红包 whole again. What goes to one person carries none.

/** `raises`: the 加注 written since the last one sent (raise-design §7). */
export function liveMessage(
  activity: PublicActivity,
  seq: number,
  raises: RaiseEntry[] = [],
) {
  return JSON.stringify({
    type: "activity",
    activity,
    ...(raises.length > 0 ? { raises } : {}),
    seq,
  } satisfies ActivityLiveMessage);
}

/**
 * `payment`: only a payment of theirs moved (the merchant cycle, 三方积分),
 * which changes nothing of the sender's own copy of the 红包: a page may
 * read the claim and the 名单 again and leave that copy, which goes
 * through the claim line (sweep 2026-11-21, L2). A page that does not
 * know the field reads all of its own part, as before.
 */
export const liveMine = (payment = false) =>
  JSON.stringify(
    (payment
      ? { type: "mine", payment: true }
      : { type: "mine" }) satisfies ActivityLiveMessage,
  );

export const liveQueued = (
  ahead: number,
  waiting: { seconds?: number; submissionId?: string } = {},
) =>
  JSON.stringify({
    type: "queued",
    ahead,
    ...waiting,
  } satisfies ActivityLiveMessage);

/** How many go before this person's payment (contracts ActivityLiveMessage). */
export const livePlace = (ahead: number, stalled: boolean) =>
  JSON.stringify({
    type: "place",
    ahead,
    ...(stalled ? { stalled } : {}),
  } satisfies ActivityLiveMessage);

/** How many are watching, with the most at once and everyone so far (viewer-stats §3). */
export const liveViewers = (
  count: number,
  seq: number,
  tally: ViewerTally | null = null,
) =>
  JSON.stringify({
    type: "viewers",
    count,
    ...(tally ? publicViewerStats(tally) : {}),
    seq,
  } satisfies ActivityLiveMessage);

export const liveJudged = (
  count: number,
  seq: number,
  unclaimed: string | undefined,
) =>
  JSON.stringify({
    type: "judged",
    count,
    ...(unclaimed !== undefined ? { unclaimed } : {}),
    seq,
  } satisfies ActivityLiveMessage);

export const liveView = (view: JudgeView, seq: number) =>
  JSON.stringify({ type: "view", view, seq } satisfies ActivityLiveMessage);

export const liveAnnounce = (
  items: JudgeAnnouncement[],
  total: number,
  seq: number,
) =>
  JSON.stringify({
    type: "announce",
    items,
    total,
    seq,
  } satisfies ActivityLiveMessage);

/**
 * 社区小程序 (docs/mini-app-design.md §7): a mini app's socket is on the
 * same channel (counted with the rest), tagged so it hears the lighter read
 * and none of 代码判定's messages. It stays as long as the app keeps it:
 * since 2026-11-08 the 社区 sets no time on a connection and does not end
 * it with its token (before, 300 s, and the object's alarm closed it).
 */
export const LIVE_MINI_TAG = "mini";
/** One whose version reads its person's place in line (MINI_PLACE_VERSION). */
export const LIVE_MINI_PLACE_TAG = "mini-place";
/** The mini route's word that a socket is a mini app's: "1", or "place". */
export const LIVE_MINI_HEADER = "X-HB-Live-Mini";

/**
 * The read a mini app's socket hears: the public read without what does
 * not move while it runs. Its sender and 领取范围 (up to 100 named people)
 * are left out too: the app keeps its own, with the 社区's pictures. Whole
 * every time: the 社区's 4 KiB cap on a message is gone (2026-11-08), and
 * past it every mini app used to read the 红包 again at once.
 */
export function liveMiniMessage(activity: PublicActivity, seq: number) {
  const {
    beforeInfo: _before,
    afterEndInfo: _after,
    rosterPreview: _roster,
    judge: _judge,
    page: _page,
    drawProof: _proof,
    author: _author,
    scope: _scope,
    ...light
  } = activity;
  return JSON.stringify({
    type: "activity",
    activity: light,
    seq,
  } satisfies MiniLiveMessage);
}

/** What a refresh may have moved: pushed only when something did. */
export function liveFingerprint(row: ActivityRow | null | undefined) {
  return row
    ? [
        row.version,
        row.drawState,
        row.deadline,
        row.endedAt,
        row.archivedAt,
        row.claimedCount,
        row.registeredCount,
      ].join("|")
    : "";
}

/**
 * SQL: payment `p` of 红包 `a` is still on its way, or the payments job is
 * to move it: one a claimant alone moves again is not.
 */
export function movingPaymentSql(p: string, a: string) {
  return `(${p}.status IN ('pending','sending','reconciling','waiting')
    OR (${originalPaymentSql(p)} AND ${p}.status = 'attention'
      AND ${p}.send_block_reason = 'recipient' AND ${a}.convert_to_balance = 1)
    OR (${refusedClaimSql(p)}) OR (${refusedConversionSql(p)}))`;
}

/**
 * Who still waits on this 红包 once it is over: each person whose payment
 * is on its way (a 三方积分 one too), and the sender while any is. One stopped in attention
 * waits on nobody: only its claimant moves it again (payments/resend.ts),
 * unless the payments job is to: one 转入🐟额 follows by itself, or one
 * refused for good, which it ends (docs/claim-convert-design.md §6.4).
 */
export async function liveWaiting(
  env: ApiBindings,
  activityId: string,
  authorId: string,
) {
  const rows = await env.DB.prepare(
    `SELECT DISTINCT c.user_id AS userId FROM payment_tasks p
      JOIN claims c ON c.id = p.claim_id
      JOIN activities a ON a.id = c.activity_id
      WHERE c.activity_id = ?1 AND p.source = 'claim'
        AND ${movingPaymentSql("p", "a")}
      UNION SELECT recipient_user_id FROM points_payments
        WHERE activity_id = ?1 AND status IN ('pending','sending')`,
  )
    .bind(activityId)
    .all<{ userId: string }>();
  const waiting = new Set(rows.results.map((row) => row.userId));
  if (waiting.size > 0) waiting.add(authorId);
  return waiting;
}

/**
 * A claim's payment moved (the merchant cycle): its claimant and the
 * sender hear of it, if they have the 红包's page open. Once it left its
 * merchant's line, or came to wait in it, so do those behind it: where they
 * stand now (docs/payout-line-design.md). Being sent or looked up moves
 * nobody.
 */
export async function tellPaymentWatchers(env: ApiBindings, taskId: string) {
  const row = await env.DB.prepare(
    `SELECT c.activity_id AS activityId, c.user_id AS userId, a.author_id AS authorId,
        p.status NOT IN ('sending','reconciling') AS line
      FROM payment_tasks p JOIN claims c ON c.id = p.claim_id
      JOIN activities a ON a.id = c.activity_id
      WHERE p.id = ? AND p.source = 'claim'`,
  )
    .bind(taskId)
    .first<{
      activityId: string;
      userId: string;
      authorId: string;
      line: number;
    }>();
  if (!row) return;
  const stub = activityObject(env, row.activityId);
  const response = await stub.fetch(
    `https://activity.internal/internal/activities/${encodeURIComponent(row.activityId)}/live/mine`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        userIds: [row.userId, row.authorId],
        ...(row.line ? { line: true } : {}),
      }),
    },
  );
  await response.arrayBuffer();
}
