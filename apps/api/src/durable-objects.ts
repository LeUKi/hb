import { DurableObject } from "cloudflare:workers";
import {
  ACTIVITY_LIMITS,
  type AttemptCooldown,
  type ClaimActivityInput,
  claimActivitySchema,
  createActivitySchema,
  deleteActivitySchema,
  endActivitySchema,
  globalRedemptionSchema,
  type ManagedActivity,
  openActivitySchema,
  PAYMENT_LINE_MAX,
  type PublicActivity,
  passwordSolveSchema,
  type RaiseEntry,
  raiseInputSchema,
  scheduleActivitySchema,
  updateActivitySchema,
} from "@hb/contracts";
import { eq } from "drizzle-orm";
import { NETWORK_REASONS } from "../../../kit/runtime/index.mjs";
import {
  admitActivityClaim,
  allocateClaimBatch,
  type BatchAllocation,
  CLAIM_BATCH,
  type ClaimAnswer,
  type ClaimVia,
  cancelPendingClaims,
  claimActivity,
  claimAnswer,
  claimAnswers,
  claimDecided,
  claimViaOf,
  pendingClaimsOf,
  resultOfSubmission,
  resumePendingActivityClaims,
  type SubmissionRow,
  VIA_WRITTEN_HEADER,
} from "./activities/claim-service";
import { drawAskAgainAt } from "./activities/draw-service";
import { ActivityError, activityNotFound } from "./activities/errors";
import { HumanCheckRequiredError } from "./activities/human-check";
import { endActivity, refreshActivityLifecycle } from "./activities/lifecycle";
import {
  LIVE_COALESCE_MS,
  LIVE_DEADLINE_MARGIN_MS,
  LIVE_JUDGED_MS,
  LIVE_LINE_MS,
  LIVE_MINI_HEADER,
  LIVE_MINI_PLACE_TAG,
  LIVE_MINI_TAG,
  LIVE_PING,
  LIVE_PONG,
  LIVE_READ_REUSE_MS,
  LIVE_SILENT_CODE,
  LIVE_SILENT_MS,
  LIVE_TAG,
  LIVE_USER_HEADER,
  liveAnnounce,
  liveEnded,
  liveFingerprint,
  liveJudged,
  liveMessage,
  liveMine,
  liveMiniMessage,
  livePlace,
  liveQueued,
  liveUserTag,
  liveView,
  liveViewers,
  liveWaiting,
  MAX_LIVE_PER_USER,
  MAX_LIVE_SOCKETS,
  tellPaymentWatchers,
  viewersOver,
} from "./activities/live";
import { solveActivityPassword } from "./activities/password-service";
import { withoutNumbers } from "./activities/raise-queries";
import { raiseActivity } from "./activities/raise-service";
import {
  drawRandomness,
  drawRetryAt,
  RANDOM_VERSION,
} from "./activities/random-proof";
import {
  admitDrawEntry,
  type DrawEntry,
  ENTRY_TRIES,
  type EntryAnswer,
  type EntryFailure,
  type EntryWritten,
  entryAnswer,
  entryAnswers,
  entryBusy,
  writeDrawEntries,
} from "./activities/registration-service";
import {
  openScheduled,
  precheckScheduled,
  SCHEDULE_PRECHECK_MS,
  SCHEDULE_RETRY_MS,
  scheduleActivity,
} from "./activities/schedule";
import {
  createActivity,
  deleteActivity,
  getManagedActivity,
  getPublicActivity,
  openActivity,
  prepareActivityOpening,
  projectActivitySummary,
  tellOpened,
  updateActivity,
} from "./activities/service";
import { type ActivityRow, findActivity } from "./activities/storage";
import {
  publicViewerStats,
  type ViewerMinute,
  type ViewerTally,
  viewerCurve,
  viewerMinute,
  writeViewerStats,
} from "./activities/viewer-stats";
import { TOKEN_REQUEST_HEADER } from "./auth/personal-token";
import { createDb } from "./db/client";
import { merchants } from "./db/schema";
import {
  discoverGlobalRedemption,
  redeemGlobally,
  refreshGlobalResult,
} from "./discovery/service";
import type { ApiBindings } from "./env";
import { judgedNews } from "./judge/announcements";
import {
  type BatchOutcome,
  JUDGE_BATCH,
  judgeBatch,
  type QueuedJudgment,
  type SentJudgment,
} from "./judge/batch";
import { admitCodeClaim } from "./judge/claims";
import { waitsForEnd } from "./judge/ending";
import {
  EVENT_LIMITS,
  EventBusyError,
  type EventOutcome,
  finishPush,
  foundItem,
  loadPush,
  mayRun,
  noteItem,
  type Push,
  type PushedItem,
  queuedItem,
  receiveEvent,
  savePush,
  waitingPush,
} from "./judge/events";
import { forgetTries, type LostRuns } from "./judge/hook-end";
import { isSettling, pendingTotal, settlingPaused } from "./judge/ledger";
import type { WakeOutcome } from "./judge/run-outcome";
import {
  type FetchRecord,
  type JudgeHooks,
  NetworkSession,
} from "./judge/session";
import { stopCodeActivity } from "./judge/stop";
import { runWake, type WaitingWake, waitingWake } from "./judge/wake";
import { noticeJudgePaused, noticePayoutStuck } from "./notices/events";
import { JudgeNoticesError } from "./notices/judge";
import { nextReminder, sendReminders } from "./notices/reminders";
import { sendSubmissionNotices } from "./notices/wake";
import { linePlaces } from "./payments/line";
import { flushPaymentOutbox, runMerchantCycle } from "./payments/scheduler";
import {
  isPointsPaymentId,
  wakePointsPayment,
  wakePointsPayments,
} from "./points/payments";
import {
  AttemptCooldownError,
  readAttemptCooldown,
} from "./runtime/attempt-cooldown";
import {
  inMaintenanceMode,
  MAINTENANCE_ALARM_DELAY_MS,
} from "./runtime/maintenance-mode";
import { objectNames } from "./runtime/objects";
import { runMaintenance } from "./scheduled";

type HealthResponse = {
  status: "ok";
  object: "activity" | "merchant";
  storage: "ok";
};

function json(data: HealthResponse, init?: ResponseInit) {
  return Response.json(data, init);
}

async function readActivityJson(request: Request): Promise<unknown> {
  const reader = request.body?.getReader();
  if (!reader)
    throw new ActivityError(400, "INVALID_ACTIVITY", "提交内容必须为有效 JSON");
  const chunks: Uint8Array<ArrayBuffer>[] = [];
  let bytes = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      bytes += value.byteLength;
      if (bytes > ACTIVITY_LIMITS.requestBytes) {
        await reader.cancel();
        throw new ActivityError(
          413,
          "PAYLOAD_TOO_LARGE",
          "提交内容不能超过 1 MiB",
        );
      }
      chunks.push(new Uint8Array(value));
    }
  } finally {
    reader.releaseLock();
  }
  try {
    return JSON.parse(await new Blob(chunks).text());
  } catch {
    throw new ActivityError(400, "INVALID_ACTIVITY", "提交内容必须为有效 JSON");
  }
}

type LiveAttachment = {
  since?: number;
  userId?: string;
};

/**
 * The 红包's own alarm time (a deadline, a draw, a timed opening, a retry):
 * 0 for none, missing before this was kept (an alarm then was the 红包's
 * own). Until 2026-11-08 社区小程序 sockets' closing times shared the one
 * alarm; one set for them before then may still wake the object early.
 */
const ACTIVITY_ALARM = "activityAlarm";
/**
 * Held while the 红包's own turn runs (its time is 0 by then): cut short by
 * a restart, the runtime's second try of the alarm takes that turn again.
 */
const ACTIVITY_TURN = "activityTurn";

/**
 * A draw's recovery that throws is tried again 5 s on, then twice as long
 * each time up to five minutes; a success starts over. Its failures in a
 * row are kept here (sweep 2026-11-21, B10): an error that stays used to
 * wake the object every 5 s for ever.
 */
const DRAW_FAILURES = "drawFailures";
const DRAW_RETRY_MS = 5_000;
const DRAW_RETRY_MAX_MS = 5 * 60_000;

/** How long after this many failures in a row the recovery runs again. */
function drawRetryDelay(failures: number) {
  return Math.min(
    DRAW_RETRY_MAX_MS,
    DRAW_RETRY_MS * 2 ** Math.min(Math.max(failures - 1, 0), 16),
  );
}

/** When a live socket joined, to find a person's oldest one. */
function liveSince(socket: WebSocket) {
  return (socket.deserializeAttachment() as LiveAttachment | null)?.since ?? 0;
}

/** Whose live socket this is. */
function liveViewer(socket: WebSocket) {
  return (socket.deserializeAttachment() as LiveAttachment | null)?.userId;
}

/** How many people these sockets are, counting only the open ones. */
function livePeople(sockets: WebSocket[]) {
  const people = new Set<string>();
  for (const socket of sockets) {
    const viewer = liveViewer(socket);
    if (viewer && socket.readyState === WebSocket.OPEN) people.add(viewer);
  }
  return people.size;
}

/**
 * A request to an ActivityDO still unanswered after this long is logged,
 * and again when it ends (docs/redesign/06-production.md §13). None was
 * in the 24 hours to 2026-11-20 while four objects stayed awake for hours:
 * not a request, most likely sockets whose pages vanished (dropSilent).
 */
const SLOW_REQUEST_MS = 60_000;

/** A viewer as the logs name them: enough to follow one, not who. */
const viewerKey = (userId: string | undefined) => userId?.slice(0, 8) ?? null;

/** At most this many waiting on one 红包 (§3); more are asked to try later. */
const CODE_QUEUE = 500;

/**
 * 到点执行 (docs/judge-wake-design.md §2): the 红包 whose wake() the alarm
 * runs, and how many times running it failed for no fault of its code (or
 * timed out), kept so that a restart loses neither.
 */
const WAKE_ACTIVITY = "wakeActivityId";
const WAKE_FAILURES = "wakeFailures";
/** 维护模式 kept it from running meanwhile (judge/hook-end.ts). */
const WAKE_HELD = "wakeHeld";
/**
 * The runs of onHongbaoEnd in a row that began and never came to an end
 * (LostRuns): the object itself fell, as past its 128 MB, and no code of its
 * own was told.
 */
const WAKE_LOST = "wakeLostRuns";
/** The 红包 whose reminders the alarm sends (notices/reminders.ts). */
const REMIND_ACTIVITY = "remindActivityId";
/** Reminders that could not be sent are tried again this long after. */
const REMIND_AGAIN_MS = 60_000;
/** One that may not run now is looked at again after this (§2.3). */
const WAKE_AGAIN_MS = 60_000;
/**
 * With hooks several may be due before one submission: so many runs come
 * first at most (docs/judge-hooks-design.md §5), 500 people's timers each.
 */
const WAKE_RUNS_FIRST = 20;
/** The last look at one that waits, this long before the deadline. */
const WAKE_LAST_LOOK_MS = 10_000;
/** Those who came before its time and are still let in: waited for so long (§2.2). */
const WAKE_ARRIVALS_MS = 3_000;

/**
 * 后端推送 (docs/judge-hooks-design.md §3): the 红包 one is under way in, kept
 * so that a restart goes on with it; looked after by the alarm so often.
 */
const EVENT_ACTIVITY = "eventActivityId";
const EVENT_LOOK_MS = 30_000;
/** Places of a batch kept for what a backend pushed, however many wait. */
const PUSHED_PLACES = 2;
/** A 到点执行 waits so long for what was pushed before its time. */
const WAKE_PUSHED_MS = 3 * 60_000;
/** And a submission after that time so long for both, then comes again. */
const WAKE_PATIENCE_MS = 10_000;

/** What `promise` comes to, or `late` once `ms` have gone by. */
async function within<T, L>(promise: Promise<T>, ms: number, late: L) {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      promise,
      new Promise<L>((resolve) => {
        timer = setTimeout(() => resolve(late), Math.max(0, ms));
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}

/** A 代码判定 submission in the queue, and once judged, its outcome. */
type CodeTurn = {
  /** Its person's own: what a backend pushed waits elsewhere (Push). */
  item: SentJudgment;
  taken: boolean;
  outcome?: BatchOutcome;
  answered: Promise<void>;
  answer: () => void;
};

/** A mutation's failure, as its answer: never provider errors, SQL or private text. */
function mutationError(error: unknown) {
  if (error instanceof ActivityError) {
    return Response.json(
      {
        error: { code: error.code, message: error.message },
        ...(error instanceof AttemptCooldownError
          ? { attemptCooldown: error.attemptCooldown }
          : {}),
        ...(error instanceof HumanCheckRequiredError
          ? { humanCheck: error.humanCheck }
          : {}),
        ...(error instanceof JudgeNoticesError
          ? { judgeNotices: error.judgeNotices }
          : {}),
        ...(error instanceof EventBusyError ? { waiting: error.waiting } : {}),
      },
      {
        status: error.status,
        headers: {
          "Cache-Control": "no-store",
          ...(error instanceof AttemptCooldownError ||
          error instanceof EventBusyError
            ? { "Retry-After": String(error.retryAfter) }
            : {}),
        },
      },
    );
  }
  // Never serialize provider errors, SQL parameters or private reward text.
  console.error("activity_mutation_error", {
    errorName: error instanceof Error ? error.name : typeof error,
  });
  return Response.json(
    {
      error: {
        code: "INTERNAL_SERVER_ERROR",
        message: "红包保存失败，请重试",
      },
    },
    { status: 500, headers: { "Cache-Control": "no-store" } },
  );
}

/**
 * A claim that goes the whole way in the line (not open yet): its answer,
 * its error, decided while it waited (null), or a 限时开奖 opened by then,
 * whose sign-ups go their own way ("draw").
 */
type ClaimTurn = { response: Response } | { error: unknown } | "draw" | null;

/**
 * How a waiting share ended: as its turn's batch made it (one written with
 * others carries the answers read for them after the turn), or cancelled.
 */
type Allocated =
  | BatchAllocation
  | "cancelled"
  | { written: string; answered: Promise<Map<string, ClaimAnswer> | null> };

/**
 * How a waiting sign-up's turn left it, one that is in with the answers read
 * for its turn's; `error`: the turn could not be made at all.
 */
type Entered =
  | Exclude<EntryWritten, { written: string }>
  | { written: string; answered: Promise<Map<string, EntryAnswer> | null> }
  | { error: unknown };

/** A draft whose time to open has come (docs/scheduled-opening-design.md §4). */
const openingDue = (row: ActivityRow | undefined) =>
  row !== undefined &&
  row.openedAt === null &&
  row.scheduledOpenAt !== null &&
  row.scheduledOpenAt <= Date.now();

export class ActivityDO extends DurableObject<ApiBindings> {
  private mutationTail: Promise<void> = Promise.resolve();
  /** 代码判定联网: the judgment under way's requests (judge/session.ts). */
  private judging: NetworkSession | null = null;
  /** The 到点执行 that waits, as last read (null: none); read when asked. */
  private waking: Promise<WaitingWake | null> | null = null;
  /** The one under way, for the alarm and all who came after its time. */
  private wakeRun: Promise<WakeOutcome> | null = null;
  /** The alarm looks no sooner; after a failure (`failed`) nobody does. */
  private wakeAgain = { at: 0, failed: false };
  /** The alarm looks at the reminders no sooner: they could not be sent. */
  private remindAgain = 0;
  /** 代码判定 submissions being let in, each by when it came. */
  private arriving = new Set<{ at: number; in: Promise<void> }>();
  /** Claims waiting their turn here, the one being judged among them. */
  private claimsWaiting = 0;
  /** A direct or 口令 claimant's latest request (claimInLine). */
  private claimants = new Map<string, Promise<Response>>();
  /** Likewise, whoever is adding 加注 (raiseInLine). */
  private raisers = new Map<string, Promise<Response>>();
  /** Checked direct and 口令 submissions waiting for their shares (allocate). */
  private allocations: {
    submission: SubmissionRow;
    settle: (written: Allocated) => void;
    /** Sent from the 社区小程序: its claim says so (claims.via). */
    via?: "mini";
  }[] = [];
  /** A turn for them is in the line already. */
  private allocationTurn = false;
  /** About how long a turn takes, for the waiting's estimate. */
  private allocationMs = 800;
  /** 限时开奖's checked sign-ups waiting to be written (enter), in order. */
  private entries: {
    entry: DrawEntry;
    settle: (written: Entered) => void;
  }[] = [];
  /** A turn for them is in the line already. */
  private entryTurn = false;
  /** A refresh waiting its turn, for all who ask before it (refreshInLine). */
  private refreshWaiting: Promise<void> | null = null;
  /**
   * 一批一起写 (docs/programmable-hongbao-design.md §3): protocol 5
   * submissions let in and waiting, in order; each one's turn judges it
   * and those behind it (judge/batch.ts).
   */
  private codeQueue: CodeTurn[] = [];
  /** 后端推送: the people's items under way here, and the loop on them. */
  private push: Push | null = null;
  private pushing: Promise<void> | null = null;
  private pushAgain = false;
  /** What is due and waits for those pushed `before` it (pushedBefore). */
  private waitsForPush: { before: number; go: () => void } | null = null;
  /** One being taken in: a submission come after it sees it first. */
  private receiving: Promise<void> = Promise.resolve();
  /** A change waiting to go out on the live channel (live.ts). */
  private liveTimer: ReturnType<typeof setTimeout> | null = null;
  private livePushedAt = 0;
  /** How many are watching, on its way out the same way. */
  private viewersTimer: ReturnType<typeof setTimeout> | null = null;
  private viewersPushedAt = 0;
  /** The number last sent; unknown again after hibernating. */
  private viewersSent = -1;
  /** Places in the merchant's line, on their way out (announceLine). */
  private lineBusy = false;
  private lineAgain = false;
  /** Who just claimed: told also when they are past the last place counted. */
  private lineNew = new Set<string>();
  private linePushedAt = 0;
  /** 代码判定's 已判定 N 次, the same way, once a second. */
  private judgedTimer: ReturnType<typeof setTimeout> | null = null;
  private judgedPushedAt = 0;
  private judgedSent = -1;
  /** 加注 written since the last whole push, which takes them along. */
  private raisesToTell: RaiseEntry[] = [];
  /** With it (protocol 4): the view's time and 动态's count last sent. */
  private viewSent: string | null = null;
  private announcedSent = -1;
  /**
   * Protocol 5: how many paid and whether it ended, as last pushed whole.
   * Kept in storage, read back with liveSeq: lost on each sleep, the first
   * judgment after every wake pushed the whole 红包 (about 23 KB a viewer
   * for 矿洞夺宝) with nobody paid (sweep 2026-11-21, L5).
   */
  private claimsSent: string | null = null;
  /** The deadline alarm this instance already set (one write per deadline). */
  private liveDeadline = 0;
  /**
   * When this instance began (a deploy, a wake): a socket the runtime has
   * no ping time for is given its 3 minutes from here (dropSilent).
   */
  private readonly startedAt = Date.now();
  /** 在看人数's tables made (viewer-stats §3): once per instance. */
  private viewerTables = false;
  /** The channel's number (live.ts), read back once after hibernating. */
  private liveSeq = 0;
  private liveSeqRead: Promise<void> | null = null;
  /**
   * Changes announced so far (announce, announceJudged): a public read
   * begun before the latest is not handed to a new socket (publicRead).
   */
  private liveChanges = 0;
  /** The last public read begun here, with when and after which change. */
  private liveRead: {
    at: number;
    changes: number;
    read: Promise<PublicActivity>;
  } | null = null;

  constructor(ctx: DurableObjectState, env: ApiBindings) {
    super(ctx, env);
    // The browser's keep-alive, answered without waking the object.
    ctx.setWebSocketAutoResponse(
      new WebSocketRequestResponsePair(LIVE_PING, LIVE_PONG),
    );
  }

  /**
   * Where the channel's numbering stands, read once per wake, and with it
   * what protocol 5 last pushed whole (claimsSent).
   */
  private async liveSeqNow() {
    this.liveSeqRead ??= this.ctx.storage
      .get<unknown>(["liveSeq", "liveClaimsSent"])
      .then((kept) => {
        const seq = kept.get("liveSeq");
        this.liveSeq = Math.max(
          this.liveSeq,
          typeof seq === "number" ? seq : 0,
        );
        const claims = kept.get("liveClaimsSent");
        if (this.claimsSent === null && typeof claims === "string")
          this.claimsSent = claims;
      });
    await this.liveSeqRead;
    return this.liveSeq;
  }

  /**
   * The 红包's public read for the channel. `reuse` (a socket connecting):
   * the last one begun here, finished or still on its way, if no change
   * was announced since it began and it began under LIVE_READ_REUSE_MS
   * ago, so sockets close together share one read (sweep 2026-11-21, L6).
   * A push (broadcast) always reads anew, and later sockets may share it.
   */
  private publicRead(id: string, reuse: boolean) {
    const kept = this.liveRead;
    if (
      reuse &&
      kept &&
      kept.changes === this.liveChanges &&
      Date.now() - kept.at < LIVE_READ_REUSE_MS
    )
      return { read: kept.read, shared: true };
    const entry = {
      at: Date.now(),
      changes: this.liveChanges,
      read: getPublicActivity(this.env, id),
    };
    this.liveRead = entry;
    // Failed (gone, D1 down): the next one reads again.
    entry.read.catch(() => {
      if (this.liveRead === entry) this.liveRead = null;
    });
    return { read: entry.read, shared: false };
  }

  /** The next number for a message to everyone, kept for the next wake. */
  private async nextLiveSeq() {
    await this.liveSeqNow();
    // After the read: each caller its own number.
    this.liveSeq += 1;
    void this.ctx.storage.put("liveSeq", this.liveSeq);
    return this.liveSeq;
  }

  /** A signed-in viewer of this running 红包 joins its live channel. */
  private async acceptLive(id: string, request: Request) {
    if (request.headers.get("Upgrade")?.toLowerCase() !== "websocket")
      return new Response("Expected a WebSocket", { status: 426 });
    const userId = request.headers.get(LIVE_USER_HEADER);
    const miniWord = request.headers.get(LIVE_MINI_HEADER);
    const mini = miniWord !== null;
    if (!userId || !this.ctx.id.equals(this.env.ACTIVITY_DO.idFromName(id)))
      return Response.json(
        { error: { code: "INVALID_OBJECT", message: "红包标识不匹配" } },
        { status: 400 },
      );
    // Full: turned away before reading anything (sweep 2026-11-21, L6).
    this.dropSilent();
    if (this.ctx.getWebSockets(LIVE_TAG).length >= MAX_LIVE_SOCKETS)
      return Response.json(
        { error: { code: "LIVE_BUSY", message: "实时更新人数已满" } },
        { status: 503 },
      );
    let activity: PublicActivity;
    let { read, shared } = this.publicRead(id, true);
    try {
      activity = await read;
      // Over (a payer's page, rare now): its own read, as before, with
      // the 在看 numbers D1 has by now.
      if (shared && viewersOver(activity)) {
        ({ read, shared } = this.publicRead(id, false));
        activity = await read;
      }
    } catch {
      return Response.json(
        { error: { code: "ACTIVITY_NOT_FOUND", message: "未找到红包" } },
        { status: 404 },
      );
    }
    // 在看人数: over, the last of it goes to D1 (a page reconnecting after
    // a restart may be the first to tell this object).
    if (viewersOver(activity)) await this.endViewers();
    // Over: the page has the result. Only a payment of this person's
    // (or, for the sender, any) can still move.
    if (
      liveEnded(activity) &&
      !(await liveWaiting(this.env, id, activity.author.id)).has(userId)
    )
      return Response.json(
        { error: { code: "ACTIVITY_ENDED", message: "红包已结束" } },
        { status: 410 },
      );
    // Again, as others may have joined while this one read.
    if (this.ctx.getWebSockets(LIVE_TAG).length >= MAX_LIVE_SOCKETS)
      return Response.json(
        { error: { code: "LIVE_BUSY", message: "实时更新人数已满" } },
        { status: 503 },
      );
    const mine = this.ctx.getWebSockets(liveUserTag(userId));
    if (mine.length >= MAX_LIVE_PER_USER)
      this.closeLive(
        mine.reduce((oldest, socket) =>
          liveSince(socket) < liveSince(oldest) ? socket : oldest,
        ),
        4001,
        "replaced",
      );
    const { 0: client, 1: server } = new WebSocketPair();
    this.ctx.acceptWebSocket(
      server,
      mini
        ? [
            LIVE_TAG,
            liveUserTag(userId),
            LIVE_MINI_TAG,
            ...(miniWord === "place" ? [LIVE_MINI_PLACE_TAG] : []),
          ]
        : [LIVE_TAG, liveUserTag(userId)],
    );
    server.serializeAttachment({
      since: Date.now(),
      userId,
    } satisfies LiveAttachment);
    this.logLive("activity_live_open", server, {
      activityId: id,
      ended: liveEnded(activity),
      sender: userId === activity.author.id,
      sockets: this.ctx.getWebSockets(LIVE_TAG).length,
      // Handed a read begun for another (L6): how often that saves one.
      shared,
    });
    // What changed between the page's own read and now, and who is here,
    // at the number the channel stands at.
    const seq = await this.liveSeqNow();
    server.send(
      mini ? liveMiniMessage(activity, seq) : liveMessage(activity, seq),
    );
    const people = livePeople(this.ctx.getWebSockets(LIVE_TAG));
    // Counted while it runs or waits to open; not a payment's wait after.
    if (!liveEnded(activity)) {
      this.noteViewer(id, userId);
      await this.noteViewers(people);
    }
    server.send(liveViewers(people, seq, this.viewerTally()));
    // Its share still waiting (a page reloaded meanwhile): where it is.
    // One left pending outside the line (a restart, an error midway) goes
    // back in line; its person hears of it as any other (mine).
    const waiting = this.allocations.findIndex(
      (item) => item.submission.userId === userId,
    );
    if (waiting >= 0) this.tellPlace(waiting);
    else if (activity.status === "active")
      await this.adoptLeftClaims(id, userId);
    if (people !== this.viewersSent) this.announceViewers();
    if (!activity.draw && activity.status === "active" && activity.deadlineAt)
      await this.watchDeadline(id, Date.parse(activity.deadlineAt));
    return new Response(null, { status: 101, webSocket: client });
  }

  /**
   * Nothing marks a 红包 running out of time but the clock: while it has
   * live viewers, an alarm at its deadline pushes the end. (A draw's own
   * alarm does this for a draw.)
   */
  private async watchDeadline(id: string, deadline: number) {
    const due = deadline + LIVE_DEADLINE_MARGIN_MS;
    if (due === this.liveDeadline) return;
    this.liveDeadline = due;
    // Set already, before it hibernated: nothing to write again.
    const kept = await this.ctx.storage.get<unknown>([
      "liveActivityId",
      ACTIVITY_ALARM,
    ]);
    const own = kept.get(ACTIVITY_ALARM);
    if (
      kept.get("liveActivityId") === id &&
      typeof own === "number" &&
      own > 0 &&
      own <= due
    )
      return;
    await this.ctx.storage.put("liveActivityId", id);
    await this.syncAlarm(due);
  }

  private async deadlinePassed() {
    const id = await this.ctx.storage.get<string>("liveActivityId");
    if (!id) return;
    await this.serialize(async () => {
      const row = await findActivity(this.env, id);
      // Moved later since (an edit): wait for the new one.
      if (row?.deadline && row.endedAt === null && row.deadline > Date.now()) {
        this.liveDeadline = row.deadline + LIVE_DEADLINE_MARGIN_MS;
        await this.syncAlarm(this.liveDeadline);
        return;
      }
      this.liveDeadline = 0;
      await this.ctx.storage.delete("liveActivityId");
      if (!row) return;
      try {
        await refreshActivityLifecycle(this.env, id);
      } catch {
        // The read below still tells the time; the end is written later.
        console.error("activity_live_deadline_refresh_failed", {
          activityId: id,
        });
      }
      await this.settleOn(id);
      this.announce(id);
    });
  }

  /**
   * After what may have ended a 红包 here other than a draw (its deadline, a
   * judgment, 停用): one call settles so many people (judge/ledger.ts
   * settleEnded), so scheduleDraw goes on with the rest, if any are left.
   */
  private async settleOn(id: string) {
    try {
      await this.scheduleDraw(id);
    } catch {
      // The 5-minute sweep goes on with them.
      console.error("activity_settle_on_failed", { activityId: id });
    }
  }

  /**
   * Sends `mine` to these people's sockets; how many heard it. `payment`:
   * only a payment moved (live.ts liveMine).
   */
  private tellMine(userIds: Iterable<string>, payment = false) {
    const message = liveMine(payment);
    let told = 0;
    for (const userId of new Set(userIds))
      for (const socket of this.ctx.getWebSockets(liveUserTag(userId))) {
        try {
          socket.send(message);
          told += 1;
        } catch {
          // Already closing: nothing to tell it.
        }
      }
    return told;
  }

  /**
   * Once the 红包 is over, the channel stays only for whoever still waits
   * on a payment (live.ts liveWaiting); everyone else is let go.
   */
  private async releaseSettled(id: string, authorId: string) {
    const sockets = this.ctx.getWebSockets(LIVE_TAG);
    if (sockets.length === 0) return;
    let waiting = new Set<string>();
    try {
      waiting = await liveWaiting(this.env, id, authorId);
    } catch {
      // Unknown: let everyone go, their pages poll what is left.
    }
    for (const socket of sockets) {
      const viewer = liveViewer(socket);
      if (viewer && waiting.has(viewer)) continue;
      this.closeLive(socket, 1000, "ended");
    }
  }

  /**
   * 在看人数 (docs/viewer-stats-design.md §3): who was ever on the channel,
   * a row for each minute with comings or goings, and the numbers so far.
   * Kept in this object's SQLite; written only while it is awake anyway.
   */
  private viewerSql() {
    const sql = this.ctx.storage.sql;
    if (!this.viewerTables) {
      sql.exec(
        "CREATE TABLE IF NOT EXISTS viewer_people (user_id TEXT PRIMARY KEY) WITHOUT ROWID",
      );
      sql.exec(
        "CREATE TABLE IF NOT EXISTS viewer_minutes (minute INTEGER PRIMARY KEY, top INTEGER NOT NULL, last INTEGER NOT NULL)",
      );
      sql.exec(`CREATE TABLE IF NOT EXISTS viewer_meta (id INTEGER PRIMARY KEY CHECK (id = 1),
        activity_id TEXT NOT NULL, peak INTEGER NOT NULL DEFAULT 0, peak_at INTEGER NOT NULL DEFAULT 0,
        total INTEGER NOT NULL DEFAULT 0, ended_at INTEGER, written TEXT)`);
      this.viewerTables = true;
    }
    return sql;
  }

  private viewerMeta() {
    return (
      this.viewerSql()
        .exec<{
          activityId: string;
          peak: number;
          peakAt: number;
          total: number;
          endedAt: number | null;
          written: string | null;
        }>(
          `SELECT activity_id AS activityId, peak, peak_at AS peakAt, total,
            ended_at AS endedAt, written FROM viewer_meta WHERE id = 1`,
        )
        .toArray()[0] ?? null
    );
  }

  /** The numbers so far, for the channel's message; none before anyone. */
  private viewerTally(): ViewerTally | null {
    const meta = this.viewerMeta();
    return meta && meta.total > 0
      ? { peak: meta.peak, peakAt: meta.peakAt, total: meta.total }
      : null;
  }

  /** Someone on the channel while it runs or waits to open: once ever. */
  private noteViewer(activityId: string, userId: string) {
    const sql = this.viewerSql();
    sql.exec(
      "INSERT INTO viewer_meta (id, activity_id) VALUES (1, ?) ON CONFLICT(id) DO NOTHING",
      activityId,
    );
    if (this.viewerMeta()?.endedAt !== null) return;
    const added = sql
      .exec(
        "INSERT INTO viewer_people (user_id) VALUES (?) ON CONFLICT(user_id) DO NOTHING RETURNING user_id",
        userId,
      )
      .toArray().length;
    if (added > 0)
      sql.exec("UPDATE viewer_meta SET total = total + 1 WHERE id = 1");
  }

  /**
   * How many are on the channel now: this minute's row and the peak; once
   * nobody is, D1 gets it all (nothing moves until someone comes back).
   */
  private async noteViewers(people: number) {
    const meta = this.viewerMeta();
    if (!meta || meta.endedAt !== null) return;
    const now = Date.now();
    const sql = this.viewerSql();
    sql.exec(
      `INSERT INTO viewer_minutes (minute, top, last) VALUES (?, ?, ?)
        ON CONFLICT(minute) DO UPDATE SET top = max(top, excluded.top), last = excluded.last`,
      viewerMinute(now),
      people,
      people,
    );
    if (people > meta.peak)
      sql.exec(
        "UPDATE viewer_meta SET peak = ?, peak_at = ? WHERE id = 1",
        people,
        now,
      );
    if (people === 0) await this.writeViewers();
  }

  /** The 红包 is over: nothing more counts, and D1 has the last of it. */
  private async endViewers() {
    const meta = this.viewerMeta();
    if (!meta) return;
    if (meta.endedAt === null)
      this.viewerSql().exec(
        "UPDATE viewer_meta SET ended_at = ? WHERE id = 1",
        Date.now(),
      );
    await this.writeViewers();
  }

  private viewerMinutes() {
    return this.viewerSql()
      .exec<ViewerMinute>(
        "SELECT minute, top, last FROM viewer_minutes ORDER BY minute",
      )
      .toArray();
  }

  /** Into D1, unless it has this already; a failure is tried next time. */
  private async writeViewers() {
    const meta = this.viewerMeta();
    if (!meta || meta.total === 0) return;
    // Only the latest minute's row moves; earlier ones are done.
    const final = this.viewerSql()
      .exec<ViewerMinute>(
        "SELECT minute, top, last FROM viewer_minutes ORDER BY minute DESC LIMIT 1",
      )
      .toArray()[0];
    const key = [
      meta.peak,
      meta.peakAt,
      meta.total,
      meta.endedAt,
      final?.minute,
      final?.top,
      final?.last,
    ].join("|");
    if (meta.written === key) return;
    try {
      await writeViewerStats(
        this.env,
        meta.activityId,
        meta,
        viewerCurve(this.viewerMinutes(), meta.endedAt),
      );
      this.viewerSql().exec(
        "UPDATE viewer_meta SET written = ? WHERE id = 1",
        key,
      );
    } catch {
      console.error("activity_viewers_write_failed", {
        object: this.ctx.id.toString(),
      });
    }
  }

  /** The numbers and curve now, for the card while it runs. */
  private viewersNow(id: string) {
    if (!this.ctx.id.equals(this.env.ACTIVITY_DO.idFromName(id)))
      return Response.json(
        { error: { code: "INVALID_OBJECT", message: "红包标识不匹配" } },
        { status: 400 },
      );
    const tally = this.viewerTally();
    return Response.json(
      tally
        ? {
            viewers: publicViewerStats(tally),
            curve: viewerCurve(this.viewerMinutes()),
          }
        : { viewers: null, curve: null },
    );
  }

  /**
   * Web pages' sockets that stopped pinging, let go (LIVE_SILENT_MS): looked
   * at only while this object is awake anyway — a socket comes or goes, a
   * push — never on a timer of its own, which would keep it awake. The
   * runtime answers the pings and keeps when each last did, without waking
   * this. The 社区小程序's sockets send none (the 社区's own server holds
   * them, and a hidden page closes its own): left alone. Whether any went.
   */
  private dropSilent() {
    const now = Date.now();
    let dropped = false;
    for (const socket of this.ctx.getWebSockets(LIVE_TAG)) {
      if (socket.readyState !== WebSocket.OPEN || this.isMini(socket)) continue;
      // No ping time: since it joined, or since this instance began, should
      // a deploy or a wake have left the runtime without one (2026-11-20).
      const last =
        this.ctx.getWebSocketAutoResponseTimestamp(socket)?.getTime() ??
        Math.max(liveSince(socket), this.startedAt);
      if (now - last < LIVE_SILENT_MS) continue;
      this.closeLive(socket, LIVE_SILENT_CODE, "silent");
      dropped = true;
    }
    return dropped;
  }

  /** A live socket let go from this side, logged (§13). */
  private closeLive(socket: WebSocket, code: number, reason: string) {
    this.logLive("activity_live_close", socket, { code, reason });
    try {
      socket.close(code, reason);
    } catch {
      // Already closing.
    }
  }

  /**
   * A live socket's comings and goings, by this object's id as Cloudflare's
   * analytics name it (§13).
   */
  private logLive(
    event: string,
    socket: WebSocket,
    fields: Record<string, unknown>,
  ) {
    const since = liveSince(socket);
    console.log(event, {
      object: this.ctx.id.toString(),
      viewer: viewerKey(liveViewer(socket)),
      mini: this.ctx.getTags(socket).includes(LIVE_MINI_TAG),
      ageS: since > 0 ? Math.round((Date.now() - since) / 1000) : null,
      ...fields,
    });
  }

  /** A payment of this 红包 moved (live.ts tellPaymentWatchers). */
  /**
   * 代码判定联网 (judge/gateway.ts): may a request of the judgment under way
   * go out, and what came of it. Nothing under way: none may.
   */
  private async judgeFetch(id: string, request: Request) {
    if (!this.ctx.id.equals(this.env.ACTIVITY_DO.idFromName(id)))
      return Response.json({ error: "INVALID_OBJECT" }, { status: 400 });
    const body = await request.json<
      | { op: "begin" }
      | { op: "finish"; index: number; record: FetchRecord }
      | { op: "broken"; index: number }
    >();
    const session = this.judging;
    if (body.op === "begin")
      return Response.json(
        session?.begin() ?? { refused: NETWORK_REASONS.ended },
      );
    if (body.op === "finish") session?.finish(body.index, body.record);
    else if (body.op === "broken") session?.fail(body.index);
    return Response.json({ ok: true });
  }

  private async pointsMoved(id: string, request: Request) {
    if (!this.ctx.id.equals(this.env.ACTIVITY_DO.idFromName(id)))
      return Response.json(
        { error: { code: "INVALID_OBJECT", message: "红包标识不匹配" } },
        { status: 400 },
      );
    const { userIds, ended } = (await request.json().catch(() => ({}))) as {
      userIds?: unknown;
      ended?: unknown;
    };
    if (
      !Array.isArray(userIds) ||
      userIds.length > 2 ||
      !userIds.every((userId) => typeof userId === "string")
    )
      return Response.json(
        { error: { code: "INVALID_REQUEST", message: "通知无效" } },
        { status: 400 },
      );
    // Ended by 额度不够 or 密钥无效: everyone's page hears it, and the
    // sender's own copy changed with it (a bare mine).
    if (ended === true) this.announce(id);
    if (this.tellMine(userIds, ended !== true) > 0 && ended !== true)
      await this.releaseIfOver(id);
    return new Response(null, { status: 204 });
  }

  private async paymentMoved(id: string, request: Request) {
    if (!this.ctx.id.equals(this.env.ACTIVITY_DO.idFromName(id)))
      return Response.json(
        { error: { code: "INVALID_OBJECT", message: "红包标识不匹配" } },
        { status: 400 },
      );
    const { userIds, line } = (await request.json().catch(() => ({}))) as {
      userIds?: unknown;
      /** Those behind it in its merchant's line moved up. */
      line?: unknown;
    };
    if (
      !Array.isArray(userIds) ||
      userIds.length > 2 ||
      !userIds.every((userId) => typeof userId === "string")
    )
      return Response.json(
        { error: { code: "INVALID_REQUEST", message: "通知无效" } },
        { status: 400 },
      );
    if (line === true) this.announceLine(id);
    if (this.tellMine(userIds, true) > 0) await this.releaseIfOver(id);
    return new Response(null, { status: 204 });
  }

  /**
   * A payment moved. Over already: that may have been the last one anyone
   * waited on. The 红包's row tells: the whole public read, built here for
   * every payment only to learn it still ran, was 4 to 15 queries each,
   * thrown away (sweep 2026-11-21, L4).
   */
  private async releaseIfOver(id: string) {
    try {
      const row = await findActivity(this.env, id);
      if (!row) return;
      const state = projectActivitySummary(row);
      if (viewersOver(state)) await this.endViewers();
      if (liveEnded(state)) await this.releaseSettled(id, row.authorId);
    } catch {
      // Unread: the next payment's move, or the page's own read, catches up.
    }
  }

  /**
   * After a change: pushed at once, unless one went out in the last
   * LIVE_COALESCE_MS; then once more as that window ends, for all of them.
   */
  private announce(id: string) {
    // A read begun before this is no longer handed to a new socket.
    this.liveChanges += 1;
    if (this.liveTimer || this.ctx.getWebSockets(LIVE_TAG).length === 0) return;
    const wait = Math.max(0, this.livePushedAt + LIVE_COALESCE_MS - Date.now());
    this.liveTimer = setTimeout(() => {
      this.liveTimer = null;
      this.livePushedAt = Date.now();
      void this.broadcast(id);
    }, wait);
  }

  /**
   * A payment left the merchant's line, or a claim's joined it (its answer
   * does not say where): everyone here still waiting in it hears their
   * place, at most once per LIVE_LINE_MS and one read at a time, so an
   * older one never lands last. What leaves during a read is in the next.
   */
  private announceLine(id: string, claimant?: string) {
    if (claimant) this.lineNew.add(claimant);
    this.lineAgain = true;
    if (this.lineBusy) return;
    this.lineBusy = true;
    void (async () => {
      try {
        while (this.lineAgain) {
          const wait = this.linePushedAt + LIVE_LINE_MS - Date.now();
          if (wait > 0)
            await new Promise((resolve) => setTimeout(resolve, wait));
          this.lineAgain = false;
          this.linePushedAt = Date.now();
          await this.tellLine(id);
        }
      } catch {
        // The next payment, or the page's own read, puts it right.
        console.error("activity_live_line_failed", { activityId: id });
      } finally {
        this.lineBusy = false;
      }
    })();
  }

  private async tellLine(id: string) {
    // A 社区小程序 before 0.3.0 takes these for a 红包 (mini-app §12).
    const waiting = () =>
      this.ctx
        .getWebSockets(LIVE_TAG)
        .filter(
          (socket) =>
            socket.readyState === WebSocket.OPEN &&
            (!this.isMini(socket) ||
              this.ctx.getTags(socket).includes(LIVE_MINI_PLACE_TAG)),
        );
    const claimants = this.lineNew;
    this.lineNew = new Set();
    if (waiting().length === 0) return;
    const { places, stalled, full } = await linePlaces(this.env, id);
    if (full)
      for (const userId of claimants)
        if (!places.has(userId)) places.set(userId, PAYMENT_LINE_MAX);
    if (places.size === 0) return;
    for (const socket of waiting()) {
      const ahead = places.get(liveViewer(socket) ?? "");
      if (ahead === undefined) continue;
      try {
        socket.send(livePlace(ahead, stalled));
      } catch {
        // Already closing: nothing to tell it.
      }
    }
  }

  /**
   * Someone came or went: everyone hears how many people are watching now,
   * at most once per LIVE_COALESCE_MS, and only when that number moved.
   */
  private announceViewers() {
    if (this.viewersTimer) return;
    const wait = Math.max(
      0,
      this.viewersPushedAt + LIVE_COALESCE_MS - Date.now(),
    );
    this.viewersTimer = setTimeout(async () => {
      this.viewersTimer = null;
      this.viewersPushedAt = Date.now();
      this.dropSilent();
      const sockets = this.ctx.getWebSockets(LIVE_TAG);
      const people = livePeople(sockets);
      if (people === this.viewersSent) return;
      this.viewersSent = people;
      await this.noteViewers(people);
      const message = liveViewers(
        people,
        await this.nextLiveSeq(),
        this.viewerTally(),
      );
      for (const socket of sockets) {
        if (socket.readyState !== WebSocket.OPEN) continue;
        try {
          socket.send(message);
        } catch {
          // Already closing: nothing to tell it.
        }
      }
    }, wait);
  }

  /**
   * 代码判定: its code judged again (paid or not). Everyone hears how many
   * times so far, at most once per LIVE_JUDGED_MS, and only when it moved;
   * from protocol 4 also what everyone sees, when it changed, and the new
   * lines in 动态 (docs/judge-page-design.md §2). A turn-down changes
   * nothing else public, so nothing else goes out.
   */
  private announceJudged(id: string) {
    // Its count, pool and 动态 are in the public read too (publicRead).
    this.liveChanges += 1;
    if (this.judgedTimer || this.ctx.getWebSockets(LIVE_TAG).length === 0)
      return;
    const wait = Math.max(0, this.judgedPushedAt + LIVE_JUDGED_MS - Date.now());
    this.judgedTimer = setTimeout(() => {
      this.judgedTimer = null;
      this.judgedPushedAt = Date.now();
      void judgedNews(this.env, id, this.announcedSent)
        .then(async ({ count, unclaimed, claims, view, total, items }) => {
          // What was last pushed whole, as kept before a sleep (L5).
          await this.liveSeqNow();
          // Someone paid, or it ended (protocol 5): the 名单 and the rest
          // change, so the whole 红包 goes out; otherwise the pool is all
          // that moved, and it rides with the count.
          if (claims !== undefined && claims !== this.claimsSent) {
            this.claimsSent = claims;
            // Written only when it moves: a payment, or the end.
            void this.ctx.storage.put("liveClaimsSent", claims);
            this.announce(id);
          }
          const messages: string[] = [];
          if (count !== this.judgedSent) {
            this.judgedSent = count;
            messages.push(
              liveJudged(count, await this.nextLiveSeq(), unclaimed),
            );
          }
          if (view && view.at !== this.viewSent) {
            this.viewSent = view.at;
            messages.push(liveView(view, await this.nextLiveSeq()));
          }
          if (total !== undefined && items && total > this.announcedSent) {
            this.announcedSent = total;
            if (items.length > 0)
              messages.push(
                liveAnnounce(items, total, await this.nextLiveSeq()),
              );
          }
          for (const socket of this.ctx.getWebSockets(LIVE_TAG)) {
            if (socket.readyState !== WebSocket.OPEN) continue;
            // A mini app shows 代码判定 elsewhere: none of this for it.
            if (this.isMini(socket)) continue;
            for (const message of messages)
              try {
                socket.send(message);
              } catch {
                // Already closing: nothing to tell it.
              }
          }
        })
        .catch(() => {
          // The next judgment, or the next public read, catches up.
        });
    }, wait);
  }

  /** A 社区小程序's socket (tagged so when it came). */
  private isMini(socket: WebSocket) {
    return this.ctx.getTags(socket).includes(LIVE_MINI_TAG);
  }

  /**
   * The object's alarm: the 红包's own (ACTIVITY_ALARM; `due` adds one, the
   * earliest wins). Written only when it moves.
   */
  private async syncAlarm(due?: number) {
    await this.ctx.storage.transaction(async (txn) => {
      const kept = await txn.get<number>(ACTIVITY_ALARM);
      // None kept yet: an alarm set before is the 红包's own.
      let own = kept ?? (await txn.getAlarm()) ?? 0;
      if (due !== undefined && (own === 0 || due < own)) own = due;
      if (own !== kept) await txn.put(ACTIVITY_ALARM, own);
      // 维护模式: the 红包's own comes back once it is over.
      const at =
        own > 0 && inMaintenanceMode(this.env)
          ? Math.max(own, Date.now() + MAINTENANCE_ALARM_DELAY_MS)
          : own;
      const next = at > 0 ? at : null;
      const current = await txn.getAlarm();
      if (next === null) {
        if (current !== null) await txn.deleteAlarm();
      } else if (next !== current) await txn.setAlarm(next);
    });
  }

  private async broadcast(id: string) {
    if (this.dropSilent()) this.announceViewers();
    const sockets = this.ctx.getWebSockets(LIVE_TAG);
    // Taken before the read, which then counts every one of them.
    const raises = this.raisesToTell.splice(0);
    if (sockets.length === 0) return;
    let activity: PublicActivity;
    try {
      activity = await this.publicRead(id, false).read;
    } catch {
      this.raisesToTell.unshift(...raises);
      // The next change, or the page's slower polling, catches up.
      return;
    }
    // Over: 在看人数 stops here, and the end goes out with its numbers
    // (D1 had them only as of the last time nobody was watching).
    if (viewersOver(activity)) {
      await this.endViewers();
      const tally = this.viewerTally();
      if (tally) activity = { ...activity, viewers: publicViewerStats(tally) };
    }
    const seq = await this.nextLiveSeq();
    const message = liveMessage(
      activity,
      seq,
      activity.quantity.mode === "fuzzy" ? raises.map(withoutNumbers) : raises,
    );
    const mini =
      this.ctx.getWebSockets(LIVE_MINI_TAG).length > 0
        ? liveMiniMessage(activity, seq)
        : message;
    for (const socket of this.ctx.getWebSockets(LIVE_TAG)) {
      try {
        socket.send(this.isMini(socket) ? mini : message);
      } catch {
        // Already closing: nothing to tell it.
      }
    }
    if (liveEnded(activity)) await this.releaseSettled(id, activity.author.id);
  }

  /** Push only: a ping (answered by the runtime) is all a viewer sends. */
  async webSocketMessage(socket: WebSocket, message: string | ArrayBuffer) {
    if (message === LIVE_PING) socket.send(LIVE_PONG);
    else this.closeLive(socket, 1008, "push only");
  }

  /** A viewer left (a closed tab, a lost line): the others hear the number. */
  async webSocketClose(
    socket: WebSocket,
    code: number,
    _: string,
    clean: boolean,
  ) {
    this.logLive("activity_live_closed", socket, { code, clean });
    this.announceViewers();
  }

  async webSocketError(socket: WebSocket) {
    this.logLive("activity_live_error", socket, {});
    this.announceViewers();
  }

  /**
   * A 代码判定 submission (§3 一批一起写): its own checks first, outside the
   * line, so several make theirs at once; then its place in the queue, told
   * to whoever sent it; its turn judges it with up to JUDGE_BATCH behind it.
   * One the batch could not take, an earlier protocol's, or a 联网 one is
   * judged on its own, in line as before. One that came after the time a
   * 到点执行 waits for has it run first (docs/judge-wake-design.md §2.2).
   */
  private async claimCode(
    id: string,
    userId: string,
    input: Extract<ClaimActivityInput, { participationMode: "code" }>,
    humanVerified: boolean,
    source?: "token",
  ) {
    // When it came, before anything is read: how long it waits is told
    // from this (§3, 热点).
    const arrivedAt = Date.now();
    const alone = () =>
      this.serialize(
        () =>
          claimActivity(this.env, id, userId, input, undefined, humanVerified, {
            ...this.claimHooks(id),
            arrivedAt,
            source,
          }),
        // Past its deadline this may be what ended it, before the alarm,
        // whatever its own answer.
      ).finally(() => this.ctx.waitUntil(this.settleOn(id)));
    let place: { turn: CodeTurn; again: boolean } | null = null;
    // Counted as on its way in until it has its place (wakeNow waits).
    const letIn = this.arrive(arrivedAt);
    try {
      // Its time has come and the alarm is not in yet: opened now, so the
      // first to try is not told it is not open (§4).
      if (openingDue(await findActivity(this.env, id)))
        await this.serialize(() => this.openDue(id));
      const admitted = await admitCodeClaim(
        this.env,
        id,
        userId,
        input,
        humanVerified,
        arrivedAt,
        source,
      );
      if (!("answered" in admitted)) await this.wakeFirst(id, arrivedAt);
      if ("item" in admitted) place = this.queueTurn(admitted.item);
    } finally {
      letIn();
    }
    if (!place) return this.claimed(id, userId, input, await alone());
    const { turn } = place;
    if (place.again) {
      // Written by then: read back as any answered one sent again is.
      await turn.answered;
      if (turn.outcome && "error" in turn.outcome) throw turn.outcome.error;
      return this.claimed(id, userId, input, await alone());
    }
    // Judged already, in the batch of one ahead of it: nothing left to do.
    await this.serialize(async () => {
      if (!turn.taken) await this.judgeTurn(id, turn);
    });
    await turn.answered;
    const outcome = turn.outcome;
    if (outcome && "result" in outcome)
      return this.claimed(id, userId, input, outcome.result);
    if (outcome && "error" in outcome) throw outcome.error;
    throw new Error("A turn was answered without an outcome");
  }

  /**
   * One batch, in the line: `first` and those behind it, then what a backend
   * pushed in the places left, at least PUSHED_PLACES of them (docs/judge-
   * hooks-design.md §3). One person once a batch: a second turn, or a second
   * item, waits for the next.
   */
  private async judgeTurn(id: string, first: CodeTurn | null) {
    const push = this.push;
    const admission = push?.admission ?? null;
    // Those that ask online go one at a time, with nobody else's.
    const alone = first === null && push?.networked === true;
    const pushes =
      push && admission && push.todo.length > 0 && (alone || !push.networked);
    const turns: CodeTurn[] = [];
    const pushed: PushedItem[] = [];
    const people = new Set<string>();
    if (!alone)
      for (const turn of first ? [first, ...this.codeQueue] : this.codeQueue) {
        if (turns.length >= JUDGE_BATCH - (pushes ? PUSHED_PLACES : 0)) break;
        if (turn.taken || people.has(turn.item.userId)) continue;
        turn.taken = true;
        people.add(turn.item.userId);
        turns.push(turn);
      }
    if (push && pushes) {
      for (const item of push.todo) {
        if (turns.length + pushed.length >= (alone ? 1 : JUDGE_BATCH)) break;
        if (people.has(item.userId)) continue;
        people.add(item.userId);
        pushed.push(item);
      }
      push.todo = push.todo.filter((item) => !pushed.includes(item));
    }
    if (turns.length + pushed.length === 0) return;
    const items = [
      ...turns.map(({ item }) => item),
      ...(push && admission
        ? pushed.map((item) => queuedItem(push, item, admission))
        : []),
    ];
    let outcomes: BatchOutcome[];
    try {
      outcomes = await judgeBatch(
        this.env,
        id,
        items,
        this.claimHooks(id),
        alone ? { single: true } : {},
      );
    } catch (error) {
      outcomes = items.map(() => ({ error }));
    }
    const settled = (each: CodeTurn, outcome: BatchOutcome) => {
      each.outcome = outcome;
      each.answer();
      this.codeQueue = this.codeQueue.filter((other) => other !== each);
    };
    const rest: CodeTurn[] = [];
    for (const [index, each] of turns.entries()) {
      const outcome = outcomes[index];
      if (outcome && !("alone" in outcome)) settled(each, outcome);
      else rest.push(each);
    }
    for (const each of rest) settled(each, await this.judgeLeft(id, each.item));
    if (push && pushed.length > 0)
      try {
        await this.pushedOn(
          id,
          push,
          pushed.map((item, index) => ({
            item,
            queued: items[turns.length + index] as QueuedJudgment,
            outcome: outcomes[turns.length + index] ?? { alone: true },
          })),
        );
      } catch (error) {
        // Whether they were judged could not be asked: no submission's answer
        // fails for that, and the push is read anew (allOf).
        console.error("judge_event_items_lost", {
          activityId: id,
          errorName: error instanceof Error ? error.name : typeof error,
        });
      }
    // As after one judged alone.
    if (rest.length > 0) this.ctx.waitUntil(this.settleOn(id));
  }

  /**
   * One its batch left (`alone`): still in the batch's turn, never at the
   * end of the line, where a 到点执行 come due meanwhile would run before
   * someone who was here before its time (docs/judge-wake-design.md §2.2).
   */
  private async judgeLeft(
    id: string,
    item: CodeTurn["item"],
  ): Promise<BatchOutcome> {
    try {
      const result = await claimActivity(
        this.env,
        id,
        item.userId,
        item.input,
        undefined,
        item.humanVerified,
        {
          ...this.claimHooks(id),
          arrivedAt: item.arrivedAt,
          source: item.source,
        },
      );
      return { result } as BatchOutcome;
    } catch (error) {
      return { error };
    }
  }

  /** What a backend pushed was judged: noted, and told as claimed() tells. */
  private async pushedOn(
    id: string,
    push: Push,
    judged: {
      item: PushedItem;
      queued: QueuedJudgment;
      outcome: BatchOutcome;
    }[],
  ) {
    const people: string[] = [];
    let paymentId: string | undefined;
    for (const { item, queued, outcome: together } of judged) {
      let outcome = together;
      // Its batch left it: on its own, as judgeLeft has a submission, unless
      // that was written and only its answer lost.
      if ("alone" in outcome) {
        if (await foundItem(this.env, push, item)) {
          people.push(item.userId);
          continue;
        }
        [outcome = together] = await judgeBatch(
          this.env,
          id,
          [queued],
          this.claimHooks(id),
          { single: true },
        ).catch((error): BatchOutcome[] => [{ error }]);
      }
      if (await noteItem(this.env, push, item, outcome))
        people.push(item.userId);
      if (!("result" in outcome) || outcome.paymentId === undefined) continue;
      paymentId ??= outcome.paymentId;
      this.announceLine(id, item.userId);
    }
    if (people.length > 0) {
      this.announceJudged(id);
      this.tellMine(people);
    }
    // One wakes its 商户, which goes on to the rest itself.
    if (paymentId !== undefined)
      this.ctx.waitUntil(
        flushPaymentOutbox(this.env, paymentId).catch(() => {
          console.error("payment_claim_wake_failed", { activityId: id });
        }),
      );
  }

  /**
   * Takes in what a 红包's backend pushed (judge/events.ts receiveEvent), one
   * at a time: it has the time it came at, so what was due or submitted
   * before that goes first. Kept for the alarm before it is written, so that
   * a restart right after goes on with it.
   */
  private async receive(id: string, event: Parameters<typeof receiveEvent>[2]) {
    const arrivedAt = Date.now();
    const letIn = this.arrive(arrivedAt);
    const before = this.receiving;
    const received = (async () => {
      await before;
      await this.ctx.storage.put(EVENT_ACTIVITY, id);
      await this.syncAlarm(Date.now() + EVENT_LOOK_MS);
      const { known } = await receiveEvent(this.env, id, event, arrivedAt);
      // Read again with it in: whoever submits from here on waits for it.
      this.waking = null;
      return known;
    })();
    this.receiving = received.then(
      () => {},
      () => {},
    );
    try {
      if (await received) return;
    } finally {
      letIn();
    }
    this.ctx.waitUntil(
      event.kind === "users"
        ? this.drive(id)
        : this.armWake(id).then(async () => {
            await this.wakeNow(id);
          }),
    );
  }

  /** Goes on with what a backend pushed, one loop however often it is asked. */
  private drive(id: string): Promise<void> {
    this.pushAgain = true;
    this.pushing ??= (async () => {
      try {
        while (this.pushAgain) {
          this.pushAgain = false;
          await this.runPushes(id);
        }
      } catch (error) {
        console.error("judge_event_failed", {
          activityId: id,
          errorName: error instanceof Error ? error.name : typeof error,
        });
        await this.syncAlarm(Date.now() + DRAW_RETRY_MS);
      } finally {
        this.pushing = null;
      }
    })();
    return this.pushing;
  }

  /** Every push of people's items there is, until one has to wait. */
  private async runPushes(id: string) {
    for (;;) {
      this.push ??= await loadPush(this.env, id);
      if (!this.push) break;
      const again = await this.runPush(id, this.push);
      if (again !== null) return this.syncAlarm(again);
      this.push = null;
    }
    // Read before it goes: most alarms find none.
    if ((await this.ctx.storage.get<string>(EVENT_ACTIVITY)) !== undefined)
      await this.ctx.storage.delete(EVENT_ACTIVITY);
    // A 到点执行 whose time came meanwhile waited for this.
    await this.armWake(id);
  }

  /**
   * Judges a push a batch at a time, each its own turn in the line, asking
   * before each whether it still may. Null once it is over and told so;
   * else when to go on with it.
   */
  private async runPush(id: string, push: Push): Promise<number | null> {
    await this.ctx.storage.put(EVENT_ACTIVITY, id);
    // Come after what waits for those before it: that goes first, not this.
    if (this.waitsForPush && push.arrivedAt >= this.waitsForPush.before)
      this.waitsForPush.go();
    if (!push.over)
      try {
        await this.wakeFirst(id, push.arrivedAt, Number.POSITIVE_INFINITY);
      } catch {
        return Math.max(this.wakeAgain.at, Date.now() + DRAW_RETRY_MS);
      }
    let outcome: EventOutcome = push.over ? "ended" : "done";
    try {
      while (!push.over && push.todo.length > 0) {
        if (push.failedInRow >= EVENT_LIMITS.failuresInRow) {
          outcome = "failed";
          break;
        }
        const going = await mayRun(this.env, push);
        if (going.go === "wait") return Date.now() + WAKE_AGAIN_MS;
        if (going.go === "over") {
          outcome = going.outcome;
          break;
        }
        push.admission = going.admission;
        const { stalls } = push;
        await this.syncAlarm(Date.now() + EVENT_LOOK_MS);
        const whole = await this.serialize(async () => {
          await this.judgeTurn(id, null);
          return this.allOf(push);
        });
        if (!whole) return Date.now() + DRAW_RETRY_MS;
        await savePush(this.env, push);
        if (push.stalls > stalls)
          return Date.now() + drawRetryDelay(push.stalls);
      }
    } finally {
      // Submissions' own batches take none of it from here on.
      push.admission = null;
    }
    // Behind the last of them that did.
    return this.serialize(async () => {
      if (!this.allOf(push)) return Date.now() + DRAW_RETRY_MS;
      if (outcome === "done" && push.todo.length > 0) return Date.now();
      await finishPush(this.env, push, outcome);
      return null;
    });
  }

  /**
   * Whether every item of a push is noted or still to be judged; asked in the
   * line, where none is on its way from one to the other. Some are neither
   * when the database could not say what became of them (judgeTurn): then it
   * is dropped here, to be read anew (loadPush), which finds those written.
   */
  private allOf(push: Push) {
    if (push.results.length + push.todo.length === push.total) return true;
    push.admission = null;
    if (this.push === push) this.push = null;
    return false;
  }

  /**
   * A submission's place in the queue, told to whoever sent it. One person
   * has one waiting at a time (docs/judge-wake-design.md §2.2): the same
   * one sent again (`again`) shares it, another is asked to come later.
   */
  private queueTurn(item: SentJudgment) {
    const theirs = this.codeQueue.filter(
      (turn) => turn.item.userId === item.userId,
    );
    const same = theirs.find(
      (turn) => turn.item.input.submissionId === item.input.submissionId,
    );
    if (same) return { turn: same, again: true };
    if (theirs.some((turn) => !turn.taken))
      throw new ActivityError(429, "CODE_BUSY", "太快了，请稍后再试。");
    const ahead = this.codeQueue.filter((turn) => !turn.taken).length;
    if (ahead >= CODE_QUEUE)
      throw new ActivityError(
        429,
        "CODE_BUSY",
        "这个红包同时提交的人太多，请稍后再试。",
      );
    let answered: () => void = () => {};
    const turn: CodeTurn = {
      item,
      taken: false,
      answered: new Promise<void>((resolve) => {
        answered = resolve;
      }),
      answer: () => answered(),
    };
    this.codeQueue.push(turn);
    if (ahead > 0) this.tellQueued(item.userId, ahead);
    return { turn, again: false };
  }

  /** Notes a submission on its way in, come at `at`; called once it is. */
  private arrive(at: number) {
    let letIn: () => void = () => {};
    const arrival = {
      at,
      in: new Promise<void>((resolve) => {
        letIn = resolve;
      }),
    };
    this.arriving.add(arrival);
    return () => {
      this.arriving.delete(arrival);
      letIn();
    };
  }

  /** The 到点执行 this 红包 waits for, read once until something moves it. */
  private wakeDue(id: string) {
    if (this.waking) return this.waking;
    const read = waitingWake(this.env, id);
    this.waking = read;
    read.catch(() => {
      if (this.waking === read) this.waking = null;
    });
    return read;
  }

  /**
   * A submission that came at or after the time a 到点执行 waits for: that
   * runs first (docs/judge-wake-design.md §2.2). It could not: this one is
   * asked to come again, not kept waiting; it paused the 红包: this one is
   * told so where it is judged. With hooks several may be due by then.
   */
  private async wakeFirst(
    id: string,
    arrivedAt: number,
    /** How long one held up by a push is waited for. */
    patience = WAKE_PATIENCE_MS,
  ) {
    await this.receiving;
    for (let run = 0; run < WAKE_RUNS_FIRST; run += 1) {
      const wake = await this.wakeDue(id);
      // Over, it is told so at once: onHongbaoEnd comes in its own time.
      if (
        !wake ||
        wake.dueAt > arrivedAt ||
        wake.over === 1 ||
        arrivedAt >= wake.deadline
      )
        return;
      const running = this.wakeNow(id);
      const { kind } = await (this.pushing && Number.isFinite(patience)
        ? within(running, patience, { kind: "wait" as const })
        : running);
      if (kind === "wait" || kind === "retry")
        throw new ActivityError(
          503,
          "JUDGE_WAKING",
          "时间到了，红包正在更新，请稍后再提交。",
        );
      if (kind !== "ran" && kind !== "failed") return;
    }
  }

  /** Runs what is due, once for everyone who asks meanwhile. */
  private wakeNow(id: string) {
    this.wakeRun ??= this.runDueWake(id).finally(() => {
      this.wakeRun = null;
    });
    return this.wakeRun;
  }

  /**
   * The 到点执行 itself (§2.2–§2.5): those who came before its time get
   * their place first, then it takes its own in the line. Not run, it is
   * tried again: a failure as a draw's is (drawRetryDelay), one that may
   * not run now in a minute, and either just before the deadline rather
   * than past it, when it never would (onHongbaoEnd alone is past it:
   * judge/hook-end.ts). Whatever came of it, the alarm is set for the next.
   */
  private async runDueWake(id: string): Promise<WakeOutcome> {
    const wake = await this.wakeDue(id);
    if (wake) {
      if (Date.now() < wake.dueAt) {
        await this.syncAlarm(wake.dueAt);
        return { kind: "early", at: wake.dueAt };
      }
      if (this.wakeAgain.failed && Date.now() < this.wakeAgain.at) {
        await this.syncAlarm(this.wakeAgain.at);
        return { kind: "retry" };
      }
      const before = [...this.arriving]
        .filter((arrival) => arrival.at < wake.dueAt)
        .map((arrival) => arrival.in);
      if (before.length > 0)
        await within(Promise.all(before), WAKE_ARRIVALS_MS, null);
      if (this.pushing) await this.pushedBefore(id, wake);
    }
    const after = (delay: number) => {
      const now = Date.now();
      const last = wake ? wake.deadline - WAKE_LAST_LOOK_MS : 0;
      return now < last ? Math.min(now + delay, last) : now + delay;
    };
    return this.serialize(async () => {
      const held = (await this.ctx.storage.get(WAKE_HELD)) === true;
      const ends = wake?.over === 1;
      if (held && !ends) await this.ctx.storage.delete(WAKE_HELD);
      // Those before a 维护 say nothing of what comes after it.
      const lost =
        ends && !held
          ? await this.ctx.storage.get<LostRuns>(WAKE_LOST)
          : undefined;
      // Kept for good before anything of the run goes out.
      if (ends)
        await this.ctx.storage.put<LostRuns>(WAKE_LOST, {
          runs: (lost?.runs ?? 0) + 1,
          lastAt: Date.now(),
        });
      const hooks = this.claimHooks(id);
      const run = async () => {
        // Its time starts over too: known to be held until that is written.
        if (held && ends) {
          await forgetTries(this.env, id);
          await this.ctx.storage.delete(WAKE_HELD);
        }
        return runWake(this.env, id, hooks, { lost });
      };
      const outcome: WakeOutcome = wake
        ? await run().catch((error) => {
            console.error("activity_wake_failed", {
              activityId: id,
              errorName: error instanceof Error ? error.name : typeof error,
            });
            return { kind: "retry" as const };
          })
        : { kind: "none" };
      if (ends) await this.ctx.storage.delete(WAKE_LOST);
      if (outcome.kind === "retry") {
        const failures =
          ((await this.ctx.storage.get<number>(WAKE_FAILURES)) ?? 0) + 1;
        await this.ctx.storage.put(WAKE_FAILURES, failures);
        this.wakeAgain = {
          at: after(drawRetryDelay(failures)),
          failed: true,
        };
      } else {
        // `none` too: whatever still waits then is not asked over and over.
        const later = outcome.kind === "wait" || outcome.kind === "none";
        this.wakeAgain = {
          at: later ? after(WAKE_AGAIN_MS) : 0,
          failed: false,
        };
        if ((await this.ctx.storage.get<number>(WAKE_FAILURES)) !== undefined)
          await this.ctx.storage.delete(WAKE_FAILURES);
      }
      await this.armWake(id);
      return outcome;
    });
  }

  /** What a backend pushed before `wake`'s time is judged first (§3). */
  private async pushedBefore(id: string, wake: WaitingWake) {
    let go = () => {};
    const later = new Promise<void>((resolve) => {
      go = resolve;
    });
    this.waitsForPush = { before: wake.dueAt, go };
    try {
      const push = await waitingPush(this.env, id).catch(() => null);
      if (!push || push.arrivedAt >= wake.dueAt || !this.pushing) return;
      const until = Math.min(
        wake.dueAt + WAKE_PUSHED_MS,
        wake.deadline - WAKE_LAST_LOOK_MS,
      );
      await within(
        Promise.race([this.pushing, later]),
        until - Date.now(),
        null,
      );
    } finally {
      this.waitsForPush = null;
    }
  }

  /**
   * The alarm for what waits (§2.5): at its time, or when it is looked at
   * again (wakeAgain). Every way it can come to wait goes through here:
   * the opening, a run before it, a restart (scheduleDraw), the 5-minute
   * sweep (refresh); and any other alarm that goes off sets it again. The
   * same goes for its reminders.
   */
  private async armWake(id: string) {
    await Promise.all([this.armRun(id), this.armReminder(id)]);
  }

  private async armRun(id: string) {
    this.waking = null;
    let wake: WaitingWake | null;
    try {
      wake = await this.wakeDue(id);
    } catch {
      // Not known: looked at again soon.
      await this.ctx.storage.put(WAKE_ACTIVITY, id);
      return this.syncAlarm(Date.now() + DRAW_RETRY_MS);
    }
    const armed = await this.ctx.storage.get<string>(WAKE_ACTIVITY);
    if (!wake) {
      if (armed !== undefined)
        await this.ctx.storage.delete([WAKE_ACTIVITY, WAKE_FAILURES]);
      return;
    }
    if (armed !== id) await this.ctx.storage.put(WAKE_ACTIVITY, id);
    // 0: at once (waitingWake), which to syncAlarm is no alarm at all.
    await this.syncAlarm(Math.max(wake.dueAt || Date.now(), this.wakeAgain.at));
  }

  /**
   * The alarm for the next reminder someone turned on (judge-hooks §5):
   * beside what waits to run, whose turn in the line it never takes.
   */
  private async armReminder(id: string) {
    const at = await nextReminder(this.env, id).catch(
      // Not known: looked at again soon.
      () => Date.now() + DRAW_RETRY_MS,
    );
    if (at !== null) {
      await this.ctx.storage.put(REMIND_ACTIVITY, id);
      await this.syncAlarm(Math.max(at, this.remindAgain));
    } else if ((await this.ctx.storage.get(REMIND_ACTIVITY)) !== undefined)
      await this.ctx.storage.delete(REMIND_ACTIVITY);
  }

  /** Sends those that are due; one that cannot go now is tried again. */
  private async remind(id: string) {
    try {
      await sendReminders(this.env, id);
      this.remindAgain = 0;
    } catch (error) {
      console.error("notice.reminder_failed", {
        activityId: id,
        error: String(error),
      });
      this.remindAgain = Date.now() + REMIND_AGAIN_MS;
    }
    await this.armReminder(id);
  }

  /** Where a submission joined the queue, to whoever sent it (§3). */
  private tellQueued(
    userId: string,
    ahead: number,
    waiting?: Parameters<typeof liveQueued>[1],
  ) {
    const message = liveQueued(ahead, waiting);
    for (const socket of this.ctx.getWebSockets(liveUserTag(userId))) {
      // The 社区小程序 does not read these (docs/mini-app-design.md §7).
      if (this.isMini(socket)) continue;
      try {
        socket.send(message);
      } catch {
        // Already closing: nothing to tell it.
      }
    }
  }

  /**
   * 代码判定: its code failed five times running, claims wait; a 联网 红包's
   * judgment goes out through the gateway; protocol 5: the others it moved
   * read their part again, those it settled in 三方积分 are paid, and a
   * 到点执行 is everyone's to see.
   */
  private claimHooks(id: string): JudgeHooks {
    return {
      paused: () => {
        this.announce(id);
        this.ctx.waitUntil(noticeJudgePaused(this.env, id));
      },
      ended: () => {
        this.announce(id);
        this.ctx.waitUntil(this.settleOn(id));
      },
      moved: (userIds) => this.tellMine(userIds),
      paid: (paymentIds) =>
        this.ctx.waitUntil(
          wakePointsPayments(this.env, paymentIds).catch(() => {
            // The 5-minute sweep sends them when the wake fails.
            console.error("points_settle_wake_failed", { activityId: id });
          }),
        ),
      woke: () => this.announce(id),
      timed: (shown) => {
        this.ctx.waitUntil(this.armWake(id));
        if (shown) this.announce(id);
      },
      told: (submissionRowIds) =>
        this.ctx.waitUntil(sendSubmissionNotices(this.env, submissionRowIds)),
      network: {
        start: () => {
          this.judging = new NetworkSession();
          return this.judging;
        },
        end: () => {
          this.judging = null;
        },
        outbound: (activityId, network) =>
          this.ctx.exports.JudgeGateway({
            props: { activityId, network },
          }),
        waiting: () => this.claimsWaiting,
      },
    };
  }

  /**
   * A direct or 口令 claim. One person's requests go one after another: a
   * second waits for their first, and is then mostly decided.
   */
  private claimInLine(
    id: string,
    userId: string,
    input: ClaimActivityInput,
    humanVerified: boolean,
    /** Sent from the 社区小程序 or with a 个人令牌 (VIA_HEADER). */
    via?: ClaimVia,
  ) {
    return this.afterOwn(this.claimants, userId, () =>
      this.claimOne(id, userId, input, humanVerified, via),
    );
  }

  /** `run` once this person's previous one in `latest` is answered. */
  private afterOwn(
    latest: Map<string, Promise<Response>>,
    userId: string,
    run: () => Promise<Response>,
  ) {
    const before = latest.get(userId) ?? Promise.resolve();
    const request = before.then(run, run);
    latest.set(userId, request);
    const forget = () => {
      if (latest.get(userId) === request) latest.delete(userId);
    };
    void request.then(forget, forget);
    return request;
  }

  /**
   * 加注 (docs/raise-design.md §5): its turn among the claims. One person's
   * go one after another, so however many are sent, a round of claims waits
   * for one at most.
   */
  private raiseInLine(id: string, input: Record<string, unknown>) {
    const { userId, ...fields } = input;
    const parsed = raiseInputSchema.safeParse(fields);
    if (!parsed.success || typeof userId !== "string")
      throw new ActivityError(400, "INVALID_REQUEST", "加注请求无效");
    const raised = (waits: boolean) =>
      this.serialize(async () => {
        // One whose turn comes after a 到点执行's time goes after it: written
        // before, those who came in time and wait behind it would be judged
        // as past the time (docs/judge-wake-design.md §2.2).
        if (waits) {
          const wake = await this.wakeDue(id).catch(() => null);
          if (wake && wake.dueAt <= Date.now()) return null;
        }
        const { raise, added, told, authorId } = await raiseActivity(
          this.env,
          id,
          userId,
          parsed.data,
        );
        if (added) {
          if (this.ctx.getWebSockets(LIVE_TAG).length > 0)
            this.raisesToTell.push(raise);
          this.announce(id);
          // The sender's own copy has what it came to (我发的, 📝).
          if (authorId && authorId !== userId) this.tellMine([authorId]);
          // onHongbaoRaise hears of it within the minute.
          if (told) await this.armWake(id);
        }
        return Response.json(
          { raise },
          { headers: { "Cache-Control": "no-store" } },
        );
      });
    return this.afterOwn(this.raisers, userId, async () => {
      const response = await raised(true);
      if (response) return response;
      // It cannot run: the 加注 does not wait for it.
      await this.wakeNow(id).catch(() => {});
      return (await raised(false)) as Response;
    });
  }

  /**
   * Claims take their turns in the line one at a time, and only for their
   * share: one whose answer is decided by its checks (a share already, the
   * 红包 over, a wrong 口令) is answered outside it, and the checks
   * (admitActivityClaim) are made outside it too. On 2026-11-04 decided
   * requests were two thirds of the line in two popular 红包, a claim held
   * it about 3 s, of which 1 s was its share, and people waited minutes.
   */
  private async claimOne(
    id: string,
    userId: string,
    input: ClaimActivityInput,
    humanVerified: boolean,
    sentVia?: ClaimVia,
  ) {
    // A claim's share says 小程序 here; 令牌 its route writes after.
    const via = sentVia === "mini" ? sentVia : undefined;
    const answer = async () =>
      this.claimed(
        id,
        userId,
        input,
        await claimActivity(
          this.env,
          id,
          userId,
          input,
          undefined,
          humanVerified,
          this.claimHooks(id),
          sentVia,
        ),
      );
    const startedAt = Date.now();
    const submission = await admitActivityClaim(
      this.env,
      id,
      userId,
      input,
      humanVerified,
    );
    if (submission === "draw")
      return this.signUp(id, userId, input, humanVerified, sentVia);
    const checkedAt = Date.now();
    // Decided by its checks: its row says how, with no turn.
    if (submission && submission.outcome !== "pending")
      return this.claimed(
        id,
        userId,
        input,
        await resultOfSubmission(this.env, submission),
      );
    if (submission) {
      const written = await this.allocate(id, submission, via);
      // 压测 and production alike (docs/claim-capacity-design.md §3 第 0
      // 期): how long its checks took and how long it waited for its share.
      console.log("claim_timing", {
        activityId: id,
        checkMs: checkedAt - startedAt,
        lineMs: Date.now() - checkedAt,
        outcome:
          typeof written === "string"
            ? written
            : "error" in written
              ? "error"
              : "written" in written
                ? "allocated"
                : written.result,
      });
      if (written === "cancelled")
        return this.claimed(id, userId, input, { result: "cancelled" });
      if (typeof written === "object" && "error" in written)
        return mutationError(written.error);
      // Written with others: answered from what was read for them all.
      if (typeof written === "object" && "written" in written) {
        const known =
          "answered" in written
            ? (await written.answered)?.get(submission.id)
            : undefined;
        if (known)
          return this.claimed(id, userId, input, known.result, {
            cooldown: known.cooldown,
            via,
          });
      }
      // Its share written ("allocated", alone): the answer is read after
      // the turn. Otherwise its turn answered it (finished meanwhile).
      const share = typeof written === "string" || "written" in written;
      return this.claimed(
        id,
        userId,
        input,
        share ? await claimAnswer(this.env, submission) : written,
        share ? { via } : {},
      );
    }
    const outcome = await this.serialize(async (): Promise<ClaimTurn> => {
      try {
        // Not checked outside (not open yet): all of it here.
        if (await claimDecided(this.env, id, userId)) return null;
        // Its time has come and the alarm is not in yet: opened now, so
        // the first to try is not told it is not open (§4).
        await this.openDue(id);
        const row = await findActivity(this.env, id);
        if (row?.openedAt && row.drawState !== null) return "draw";
        return { response: await answer() };
      } catch (error) {
        return { error };
      }
    });
    if (outcome === null) return answer();
    if (outcome === "draw")
      return this.signUp(id, userId, input, humanVerified, sentVia);
    if ("error" in outcome) return mutationError(outcome.error);
    return outcome.response;
  }

  /**
   * A 限时开奖's sign-up (docs/claim-capacity-design.md §3 限时开奖的报名):
   * checked outside the line and answered there when that decides it; let
   * in, it waits for a turn that writes it with the others waiting (enter).
   * One whose write lost to a change since (the 红包 over or edited, their
   * own attempt elsewhere) is checked again, which says so.
   */
  private async signUp(
    id: string,
    userId: string,
    input: ClaimActivityInput,
    humanVerified: boolean,
    via?: ClaimVia,
  ) {
    const startedAt = Date.now();
    let lineMs = 0;
    let failure: EntryFailure | undefined;
    for (let tries = 0; tries < ENTRY_TRIES; tries += 1) {
      const admitted = await admitDrawEntry(this.env, id, userId, input, {
        humanVerified,
        via,
        failure,
      });
      if ("answer" in admitted) {
        // Past its close, the alarm not in yet: set for now.
        if (admitted.behind) this.ctx.waitUntil(this.armDraw(id));
        return this.claimed(id, userId, input, admitted.answer);
      }
      const { entry } = admitted;
      const checkedAt = Date.now();
      const made = await this.enter(id, entry);
      lineMs += Date.now() - checkedAt;
      if (made === "again") {
        failure = undefined;
        continue;
      }
      if ("error" in made) throw made.error;
      if ("failed" in made) {
        failure = made;
        continue;
      }
      // As a claim's: how long its checks took and how long it waited.
      console.log("claim_timing", {
        activityId: id,
        checkMs: Date.now() - startedAt - lineMs,
        lineMs,
        outcome: "registered",
      });
      const known = (await made.answered)?.get(made.written);
      return this.claimed(
        id,
        userId,
        input,
        known?.result ?? (await entryAnswer(this.env, entry, made.written)),
        { cooldown: known?.cooldown, drawArmed: true },
      );
    }
    throw entryBusy();
  }

  /** A checked sign-up's place: written with up to CLAIM_BATCH others. */
  private enter(id: string, entry: DrawEntry) {
    return new Promise<Entered>((settle) => {
      this.entries.push({ entry, settle });
      this.takeEntryTurn(id);
    });
  }

  /** One turn of the line for the waiting sign-ups, then the next if any. */
  private takeEntryTurn(id: string) {
    if (this.entryTurn) return;
    this.entryTurn = true;
    void this.serialize(async () => {
      this.entryTurn = false;
      const batch = this.entries.splice(0, CLAIM_BATCH);
      if (batch.length === 0) return;
      let made: (EntryWritten | { error: unknown })[];
      try {
        made = await writeDrawEntries(
          this.env,
          batch.map((item) => item.entry),
        );
      } catch (error) {
        made = batch.map(() => ({ error }));
      }
      const written = batch.flatMap(({ entry }, index) => {
        const one = made[index];
        return typeof one === "object" && "written" in one
          ? [{ entry, registrationId: one.written }]
          : [];
      });
      // After the turn, the line going on meanwhile: the answers in one
      // read for them all (failed, each reads its own), and the draw's
      // alarm, now if these filled it.
      const answered =
        written.length > 0
          ? Promise.all([
              entryAnswers(this.env, written).catch(() => null),
              this.armDraw(id),
            ]).then(([answers]) => answers)
          : Promise.resolve(null);
      batch.forEach((item, index) => {
        const one = made[index] ?? "again";
        item.settle(
          typeof one === "object" && "written" in one
            ? { written: one.written, answered }
            : one,
        );
      });
      if (this.entries.length > 0) this.takeEntryTurn(id);
    });
  }

  /** scheduleDraw where nothing waits on it: the 5-minute sweep makes up. */
  private async armDraw(id: string) {
    try {
      await this.scheduleDraw(id);
    } catch {
      console.error("activity_draw_schedule_failed", { activityId: id });
    }
  }

  /**
   * A checked submission's share: written with up to CLAIM_BATCH others in
   * one turn of the line (allocateClaimBatch, docs/claim-capacity-design.md
   * §3 第 1 期). Its person's pages hear where it is (queued) as it joins
   * and after each turn.
   */
  private allocate(id: string, submission: SubmissionRow, via?: "mini") {
    return new Promise<Allocated>((settle) => {
      this.allocations.push({ submission, settle, via });
      this.tellPlace(this.allocations.length - 1);
      this.takeAllocationTurn(id);
    });
  }

  /** One turn of the line for the waiting shares, then the next if any. */
  private takeAllocationTurn(id: string) {
    if (this.allocationTurn) return;
    this.allocationTurn = true;
    void this.serialize(async () => {
      this.allocationTurn = false;
      const batch = this.allocations.splice(0, CLAIM_BATCH);
      if (batch.length === 0) return;
      const started = Date.now();
      let answers: BatchAllocation[];
      try {
        answers = await allocateClaimBatch(
          this.env,
          batch.map((item) => item.submission),
          new Set(
            batch
              .filter((item) => item.via === "mini")
              .map((item) => item.submission.id),
          ),
        );
      } catch (error) {
        answers = batch.map(() => ({ error }));
      }
      // A turn's length, smoothed: what the waiting are told to expect.
      this.allocationMs = Math.round(
        this.allocationMs * 0.7 + (Date.now() - started) * 0.3,
      );
      // Those written together are answered from one read for them all,
      // made after the turn: the line goes on meanwhile. Failed, each
      // reads its own (claimAnswer).
      const written = batch.flatMap((item, index) => {
        const made = answers[index];
        return typeof made === "object" && "written" in made
          ? [{ submission: item.submission, claimId: made.written }]
          : [];
      });
      const answered =
        written.length > 0
          ? claimAnswers(this.env, written).catch(() => null)
          : null;
      batch.forEach((item, index) => {
        const made = answers[index] ?? { error: new Error("No answer") };
        item.settle(
          answered && typeof made === "object" && "written" in made
            ? { ...made, answered }
            : made,
        );
      });
      // Their other tabs, and a page reloaded while it waited, read their
      // part now, whatever came of it.
      this.tellMine(batch.map((item) => item.submission.userId));
      for (let index = 0; index < this.allocations.length; index += 1)
        this.tellPlace(index);
      if (this.allocations.length > 0) this.takeAllocationTurn(id);
    });
  }

  /**
   * A person's direct or 口令 claims left pending outside this instance's
   * line (a restart, an error after their check): back in line, with no one
   * waiting on the answer but their pages (mine after the turn).
   */
  private async adoptLeftClaims(id: string, userId: string) {
    const inLine = this.inLine();
    for (const submission of await pendingClaimsOf(this.env, id, userId)) {
      if (inLine.has(submission.id)) continue;
      this.allocations.push({ submission, settle: () => {} });
      this.tellPlace(this.allocations.length - 1);
      this.takeAllocationTurn(id);
    }
  }

  /** Submissions waiting here for their shares: their turn writes them. */
  private inLine() {
    return new Set(this.allocations.map((item) => item.submission.id));
  }

  /** Where a waiting share stands, to its person's pages. */
  private tellPlace(index: number) {
    const item = this.allocations[index];
    if (!item) return;
    this.tellQueued(item.submission.userId, index, {
      seconds: Math.ceil(
        ((Math.floor(index / CLAIM_BATCH) + 1) * this.allocationMs) / 1000,
      ),
      submissionId: item.submission.submissionId,
    });
  }

  /**
   * 取消排队: this person's claims of this 红包 still waiting for their
   * shares are finished as cancelled; nothing is taken. Outside the line,
   * so it does not wait behind the turns it would leave: theirs leave this
   * instance's line first, then every pending one of theirs is finished in
   * D1, one a restart left behind too. A recovery skips what is in the line
   * (inLine), and one written meanwhile is not pending, so the write tells
   * which: none finished, their answers stand.
   */
  private async cancelWaiting(id: string, userId: string) {
    const mine = this.allocations.filter(
      (item) => item.submission.userId === userId,
    );
    this.allocations = this.allocations.filter(
      (item) => item.submission.userId !== userId,
    );
    let cancelled: number;
    try {
      cancelled = await cancelPendingClaims(this.env, id, userId);
    } catch (error) {
      // Not written: they keep their turn, ahead of those after them.
      this.allocations = [...mine, ...this.allocations];
      throw error;
    }
    if (cancelled > 0) {
      for (const item of mine) item.settle("cancelled");
      for (let place = 0; place < this.allocations.length; place += 1)
        this.tellPlace(place);
      this.tellMine([userId]);
      return Response.json(
        { result: "cancelled" },
        { headers: { "Cache-Control": "no-store" } },
      );
    }
    for (const item of mine)
      try {
        item.settle(await claimAnswer(this.env, item.submission));
      } catch (error) {
        item.settle({ error });
      }
    return Response.json(
      {
        error: {
          code: "NOT_WAITING",
          message: "现在取消不了：这次领取已经有结果。",
        },
      },
      { status: 409, headers: { "Cache-Control": "no-store" } },
    );
  }

  /** After a claim: who hears of it, a payment woken, the answer. */
  private async claimed(
    id: string,
    userId: string,
    input: ClaimActivityInput,
    result: Awaited<ReturnType<typeof claimActivity>>,
    written: {
      /** Their attempt interval, read with the answer already. */
      cooldown?: AttemptCooldown;
      /**
       * Its share written here for the 社区小程序, saying so (claims.via):
       * its route need not mark it after (VIA_WRITTEN_HEADER).
       */
      via?: "mini";
      /** A sign-up whose turn has set the draw's alarm already. */
      drawArmed?: boolean;
    } = {},
  ) {
    if ("registration" in result && !written.drawArmed)
      await this.scheduleDraw(id);
    // Protocol 5's judgments go out with the count (announceJudged): the
    // pool with it, the whole 红包 when someone was paid or it ended.
    if (result.result === "claimed" || result.result === "registered")
      this.announce(id);
    if (
      input.participationMode === "code" &&
      (result.result === "claimed" ||
        result.result === "rejected" ||
        result.result === "judged")
    ) {
      this.announceJudged(id);
      // Their other tabs and devices read their own part again
      // (§4.3); the one that sent it has the answer already.
      this.tellMine([userId]);
    }
    // A 🐟额红包's claim has no payment: its 🐟 is in already.
    const payment =
      "claim" in result
        ? result.claim.payment
        : result.result === "judged"
          ? result.settled?.claim?.payment
          : undefined;
    // 三方积分's payout goes from the queue (points/payments.ts).
    if (payment && isPointsPaymentId(payment.id)) {
      this.ctx.waitUntil(
        wakePointsPayment(this.env, payment.id).catch(() => {
          // The 5-minute sweep sends it when the wake fails.
          console.error("points_claim_wake_failed", { activityId: id });
        }),
      );
    } else if (payment) {
      this.announceLine(id, userId);
      this.ctx.waitUntil(
        flushPaymentOutbox(this.env, payment.id).catch(() => {
          // The committed Outbox and Cron retain responsibility if this wake fails.
          console.error("payment_claim_wake_failed", {
            activityId: id,
          });
        }),
      );
    }
    return Response.json(
      {
        ...result,
        attemptCooldown:
          written.cooldown ?? (await readAttemptCooldown(this.env, userId)),
      },
      {
        headers: {
          "Cache-Control": "no-store",
          ...(written.via ? { [VIA_WRITTEN_HEADER]: written.via } : {}),
        },
      },
    );
  }

  /**
   * Brings the 红包 up to date in its turn of the line (refreshNow). Those
   * who ask while one waits for its turn share it: a draw's pages all ask
   * at its close, and each its own turn held up whatever came after them.
   */
  private refreshInLine(id: string) {
    this.refreshWaiting ??= this.serialize(() => {
      this.refreshWaiting = null;
      return this.refreshNow(id);
    });
    return this.refreshWaiting;
  }

  /** Its lifecycle, claims left pending, alarm and pages. */
  private async refreshNow(id: string) {
    const activity = await findActivity(this.env, id);
    if (!activity) activityNotFound();
    await refreshActivityLifecycle(this.env, id);
    await resumePendingActivityClaims(this.env, id, this.inLine(), (userId) =>
      this.tellMine([userId]),
    );
    await this.scheduleDraw(id);
    // A push whose alarm was lost, or that its end cut short.
    if (
      activity.participationMode === "code" &&
      !this.pushing &&
      (await waitingPush(this.env, id))
    )
      this.ctx.waitUntil(this.drive(id));
    // A timed draft whose alarm was given up on (sweepActivityLifecycle),
    // or is still of a later time it had before; not one about to be
    // tried again.
    if (activity.openedAt === null && activity.scheduledOpenAt !== null) {
      const alarm = await this.ctx.storage.getAlarm();
      if (
        alarm === null ||
        (openingDue(activity) && alarm > Date.now() + 60_000)
      )
        await this.armSchedule(id);
    }
    // Asked by every poll of a draw: pushed only if it moved it.
    if (
      this.ctx.getWebSockets(LIVE_TAG).length > 0 &&
      liveFingerprint(await findActivity(this.env, id)) !==
        liveFingerprint(activity)
    )
      this.announce(id);
    this.ctx.waitUntil(
      flushPaymentOutbox(this.env).catch(() => {
        console.error("activity_draw_outbox_wake_failed", {
          activityId: id,
        });
      }),
    );
  }

  private async serialize<T>(action: () => Promise<T>) {
    const previous = this.mutationTail;
    let release: () => void = () => {};
    this.mutationTail = new Promise<void>((resolve) => {
      release = resolve;
    });
    await previous;
    try {
      return await action();
    } finally {
      release();
    }
  }

  private async scheduleDraw(activityId: string) {
    const row = await findActivity(this.env, activityId);
    // 结算中 (docs/multi-prize-design.md §2): a protocol 5 红包 that has
    // ended settles a few pages a wake, until everyone is. While claims are
    // paused nobody with some pending is: left to the 5-minute sweep, not
    // woken every moment.
    if (
      row?.participationMode === "code" &&
      row.endedAt !== null &&
      (await isSettling(this.env, activityId))
    ) {
      // onHongbaoEnd comes first (docs/judge-hooks-design.md §8).
      if (await waitsForEnd(this.env, activityId))
        return this.armWake(activityId);
      if (
        (await pendingTotal(this.env, activityId)) > 0 &&
        (await settlingPaused(this.env, row))
      )
        return;
      await this.ctx.storage.put("drawActivityId", activityId);
      const due = Date.now() + 100;
      await this.syncAlarm(due);
      return;
    }
    // 代码判定 has no draw: only a 到点执行 to wait for.
    if (
      row?.participationMode === "code" &&
      row.openedAt !== null &&
      row.endedAt === null
    )
      return this.armWake(activityId);
    if (
      !row ||
      row.openedAt === null ||
      (row.drawState !== "waiting" && row.drawState !== "settling")
    )
      return;
    await this.ctx.storage.put("drawActivityId", activityId);
    // A v2 draw waits for its drand round (activities/random-proof.ts).
    const roundRetry = await drawRetryAt(this.env, row);
    const due =
      row.drawState === "settling"
        ? Math.max(
            Date.now() + 100,
            roundRetry ?? 0,
            // A 三方积分 one, for its turn to ask 额度 (activities/draw-service.ts).
            drawAskAgainAt(activityId) ?? 0,
          )
        : Math.max(
            Date.now() + 100,
            Math.min(
              // Ended before it (its merchant, its 三方积分): closed now.
              row.endedAt ?? row.deadline ?? Date.now(),
              Date.now() + 86_400_000,
            ),
          );
    await this.syncAlarm(due);
  }

  /**
   * 定时开放 (docs/scheduled-opening-design.md §3, §4): its alarm, a few
   * minutes early for a merchant's credential check, then at its time.
   */
  private async armSchedule(id: string) {
    const row = await findActivity(this.env, id);
    if (!row || row.openedAt !== null || row.scheduledOpenAt === null) {
      await this.ctx.storage.delete("scheduledOpenId");
      return;
    }
    await this.ctx.storage.put("scheduledOpenId", id);
    const at = row.scheduledOpenAt;
    const precheck =
      row.paymentMode === "real" &&
      row.merchantId !== null &&
      Date.now() < at - SCHEDULE_PRECHECK_MS;
    await this.syncAlarm(precheck ? at - SCHEDULE_PRECHECK_MS : at);
  }

  /** No sooner than this is an opening that did not come off tried again. */
  private openAgainAt = 0;

  /**
   * A submission came at its time, before the alarm: opened now. Not by
   * each of those behind it, nor again while it waits to be tried again:
   * a try may take seconds, and they all wait in this line. Run inside
   * `serialize`.
   */
  private async openDue(id: string) {
    if (Date.now() < this.openAgainAt) return;
    if (openingDue(await findActivity(this.env, id)))
      await this.runSchedule(id);
  }

  /**
   * A timed draft's moment: its credential checked a few minutes before,
   * then opened; a pause tried again, anything else ends its timing (§5).
   * Run inside `serialize`, as every other write of this 红包.
   */
  private async runSchedule(id: string) {
    const row = await findActivity(this.env, id);
    if (!row || row.openedAt !== null || row.scheduledOpenAt === null) {
      // Opened by a run cut short before it got this far: what waits for the
      // opening hears it from this one.
      if (row && row.openedAt !== null) {
        await this.scheduleDraw(id);
        this.announce(id);
        // The 广场 is told of a new 红包, not of one hours old by now.
        if (Date.now() - row.openedAt < SCHEDULE_RETRY_MS)
          await tellOpened(this.env, id);
      }
      await this.ctx.storage.delete("scheduledOpenId");
      return;
    }
    const now = Date.now();
    if (now < row.scheduledOpenAt) {
      if (now < row.scheduledOpenAt - SCHEDULE_PRECHECK_MS)
        return this.armSchedule(id);
      try {
        await precheckScheduled(this.env, id);
      } catch {
        console.error("activity_schedule_precheck_failed", { activityId: id });
      }
      return this.syncAlarm(row.scheduledOpenAt);
    }
    const outcome = await openScheduled(this.env, id);
    this.openAgainAt = outcome.kind === "retry" ? outcome.at : 0;
    if (outcome.kind === "retry" || outcome.kind === "early")
      return this.syncAlarm(outcome.at);
    if (outcome.kind === "opened") await this.scheduleDraw(id);
    // Last: until then this is what brings the next run back here.
    await this.ctx.storage.delete("scheduledOpenId");
    // Opened, or back to a draft (scheduled-opening §5): pages waiting on
    // its time hear either from here, and do not poll for it.
    if (outcome.kind === "opened" || outcome.kind === "failed")
      this.announce(id);
  }

  /**
   * The alarm (syncAlarm): the 红包's own runs, as it always did on a wake
   * (each part waits for its own time itself), unless it has none. One set
   * for a 社区小程序 socket's closing time before 2026-11-08 may still wake
   * it early: the same, and the alarm goes back to the 红包's own.
   */
  async alarm() {
    const own = await this.ctx.storage.get<number>(ACTIVITY_ALARM);
    // Missing: set before ACTIVITY_ALARM was kept, so the 红包's own.
    const ownTurn =
      own !== 0 || (await this.ctx.storage.get(ACTIVITY_TURN)) === true;
    // 维护模式: a deadline or draw comes back once it is over (syncAlarm).
    if (ownTurn && inMaintenanceMode(this.env)) {
      if (!own) await this.ctx.storage.put(ACTIVITY_ALARM, Date.now());
      if ((await this.ctx.storage.get(WAKE_ACTIVITY)) !== undefined)
        await this.ctx.storage.put(WAKE_HELD, true);
    } else if (ownTurn) {
      await this.ctx.storage.put({
        [ACTIVITY_ALARM]: 0,
        [ACTIVITY_TURN]: true,
      });
      try {
        await this.activityAlarm();
      } catch (error) {
        // Due again for the runtime's retry of an alarm that throws.
        await this.ctx.storage.put(ACTIVITY_ALARM, Date.now());
        throw error;
      }
      await this.ctx.storage.delete(ACTIVITY_TURN);
    }
    await this.syncAlarm();
  }

  /** The 红包's own alarm: a timed opening, a 到点执行, a draw, or its deadline. */
  private async activityAlarm() {
    const scheduled = await this.ctx.storage.get<string>("scheduledOpenId");
    if (scheduled) await this.serialize(() => this.runSchedule(scheduled));
    // What a backend pushed goes on by itself; looked after meanwhile.
    const pushed = await this.ctx.storage.get<string>(EVENT_ACTIVITY);
    if (pushed) {
      this.ctx.waitUntil(this.drive(pushed));
      await this.syncAlarm(Date.now() + EVENT_LOOK_MS);
    }
    // Due or not: this alarm is spent, and what waits sets its own again.
    const reminding = await this.ctx.storage.get<string>(REMIND_ACTIVITY);
    const reminded = reminding ? this.remind(reminding) : null;
    const waking = await this.ctx.storage.get<string>(WAKE_ACTIVITY);
    if (waking) await this.wakeNow(waking);
    await reminded;
    const id = await this.ctx.storage.get<string>("drawActivityId");
    if (!id) return this.deadlinePassed();
    await this.serialize(async () => {
      const activity = await findActivity(this.env, id);
      if (!activity) {
        // Gone: nothing to wake for again (this alarm is spent).
        await this.ctx.storage.delete(["drawActivityId", DRAW_FAILURES]);
        return;
      }
      try {
        // 开奖过程 (draw-proof-design): its random number, once its round is
        // out, told before the draw goes on to its payments, so pages show
        // 已取到随机数 from the push (they no longer read every second).
        if (
          activity.drawState === "settling" &&
          activity.randomVersion === RANDOM_VERSION &&
          (await drawRandomness(this.env, id))
        )
          this.announce(id);
        await refreshActivityLifecycle(this.env, id);
        await resumePendingActivityClaims(
          this.env,
          id,
          this.inLine(),
          (userId) => this.tellMine([userId]),
        );
        await flushPaymentOutbox(this.env);
      } catch {
        const failures =
          ((await this.ctx.storage.get<number>(DRAW_FAILURES)) ?? 0) + 1;
        const retryInMs = drawRetryDelay(failures);
        console.error("activity_draw_recovery_failed", {
          activityId: id,
          failures,
          retryInMs,
        });
        await this.ctx.storage.put(DRAW_FAILURES, failures);
        await this.syncAlarm(Date.now() + retryInMs);
        return;
      }
      // Read first: most wakes have no failures to clear (no write then).
      if ((await this.ctx.storage.get<number>(DRAW_FAILURES)) !== undefined)
        await this.ctx.storage.delete(DRAW_FAILURES);
      await this.scheduleDraw(id);
      // The draw may have run: its result goes out at once.
      this.announce(id);
    });
  }

  /**
   * Every request, timed: one still unanswered after SLOW_REQUEST_MS is
   * logged then, and again when it ends (§13). A request its caller gave
   * up on may never end here, hence the first.
   */
  async fetch(request: Request) {
    const started = Date.now();
    const call = {
      object: this.ctx.id.toString(),
      method: request.method,
      path: new URL(request.url).pathname,
      upgrade: request.headers.get("Upgrade")?.toLowerCase() === "websocket",
      viewer: viewerKey(request.headers.get(LIVE_USER_HEADER) ?? undefined),
    };
    const slow = setTimeout(
      () => console.warn("activity_request_slow", call),
      SLOW_REQUEST_MS,
    );
    let status: number | null = null;
    try {
      const response = await this.answer(request);
      status = response.status;
      return response;
    } finally {
      clearTimeout(slow);
      const ms = Date.now() - started;
      if (ms >= SLOW_REQUEST_MS)
        console.warn("activity_request_slow_done", { ...call, ms, status });
    }
  }

  private async answer(request: Request) {
    const url = new URL(request.url);

    if (url.pathname === "/internal/health") {
      const result = this.ctx.storage.sql
        .exec<{ ok: number }>("SELECT 1 AS ok")
        .one();

      if (result.ok !== 1) {
        throw new Error("ActivityDO SQLite health check failed");
      }

      return json({ status: "ok", object: "activity", storage: "ok" });
    }

    if (url.pathname === "/internal/maintenance" && request.method === "POST") {
      if (
        !this.ctx.id.equals(
          this.env.ACTIVITY_DO.idFromName(objectNames.maintenance(this.env)),
        )
      )
        return Response.json({ error: "INVALID_OBJECT" }, { status: 400 });
      const { scheduledAt } = await request.json<{ scheduledAt: number }>();
      if (!Number.isSafeInteger(scheduledAt) || scheduledAt < 0)
        return Response.json({ error: "INVALID_SCHEDULE" }, { status: 400 });
      const results = await runMaintenance(this.env, scheduledAt);
      const failed = results.some((result) => result.status === "failed");
      return Response.json(
        { status: failed ? "failed" : "ok" },
        { status: failed ? 503 : 200 },
      );
    }

    const live = /^\/internal\/activities\/([a-f0-9-]{36})\/live$/i.exec(
      url.pathname,
    );
    if (live && request.method === "GET")
      return this.acceptLive(live[1] ?? "", request);
    // 在看人数's card while it runs (viewer-stats §3).
    const viewing = /^\/internal\/activities\/([a-f0-9-]{36})\/viewers$/i.exec(
      url.pathname,
    );
    if (viewing && request.method === "GET")
      return this.viewersNow(viewing[1] ?? "");
    const moved = /^\/internal\/activities\/([a-f0-9-]{36})\/live\/mine$/i.exec(
      url.pathname,
    );
    if (moved && request.method === "POST")
      return this.paymentMoved(moved[1] ?? "", request);
    // A 三方积分 payout moved, and maybe ended the 红包 (points/payments.ts).
    const pointsMoved =
      /^\/internal\/activities\/([a-f0-9-]{36})\/live\/points$/i.exec(
        url.pathname,
      );
    if (pointsMoved && request.method === "POST")
      return this.pointsMoved(pointsMoved[1] ?? "", request);
    // What its page shows moved outside its own row (a 商户余额不足 wait
    // beginning or ending, payments/funds-stop.ts): everyone's page hears
    // it (sweep 2026-11-21, F1).
    const announcing =
      /^\/internal\/activities\/([a-f0-9-]{36})\/live\/announce$/i.exec(
        url.pathname,
      );
    if (announcing && request.method === "POST") {
      const id = announcing[1] ?? "";
      if (!this.ctx.id.equals(this.env.ACTIVITY_DO.idFromName(id)))
        return Response.json(
          { error: { code: "INVALID_OBJECT", message: "红包标识不匹配" } },
          { status: 400 },
        );
      this.announce(id);
      return new Response(null, { status: 204 });
    }
    // The gateway, about a judgment under way: never queued behind it,
    // which waits on its requests (judge/gateway.ts).
    const fetching =
      /^\/internal\/activities\/([a-f0-9-]{36})\/judge-fetch$/i.exec(
        url.pathname,
      );
    if (fetching && request.method === "POST")
      return this.judgeFetch(fetching[1] ?? "", request);

    // 后端推送 (judge/events-routes.ts, which checked who): its answer waits
    // for no turn in the line.
    const pushing = /^\/internal\/activities\/([a-f0-9-]{36})\/events$/i.exec(
      url.pathname,
    );
    if (pushing && request.method === "POST") {
      const id = pushing[1] ?? "";
      if (!this.ctx.id.equals(this.env.ACTIVITY_DO.idFromName(id)))
        return Response.json(
          { error: { code: "INVALID_OBJECT", message: "红包标识不匹配" } },
          { status: 400 },
        );
      try {
        await this.receive(id, await request.json());
        return new Response(null, { status: 204 });
      } catch (error) {
        return mutationError(error);
      }
    }

    // Someone turned a reminder on (notices/routes.ts): it is sent from here.
    const reminding = /^\/internal\/activities\/([a-f0-9-]{36})\/remind$/i.exec(
      url.pathname,
    );
    if (reminding && request.method === "POST") {
      const id = reminding[1] ?? "";
      if (!this.ctx.id.equals(this.env.ACTIVITY_DO.idFromName(id)))
        return Response.json(
          { error: { code: "INVALID_OBJECT", message: "红包标识不匹配" } },
          { status: 400 },
        );
      await this.armReminder(id);
      return new Response(null, { status: 204 });
    }

    // 取消排队: outside the line, which it leaves.
    const leaving =
      /^\/internal\/activities\/([a-f0-9-]{36})\/claim\/cancel$/i.exec(
        url.pathname,
      );
    if (leaving && request.method === "POST") {
      const id = leaving[1] ?? "";
      if (!this.ctx.id.equals(this.env.ACTIVITY_DO.idFromName(id)))
        return Response.json(
          { error: { code: "INVALID_OBJECT", message: "红包标识不匹配" } },
          { status: 400 },
        );
      const { userId, submissionId } = (await request
        .json()
        .catch(() => ({}))) as { userId?: unknown; submissionId?: unknown };
      if (typeof userId !== "string" || typeof submissionId !== "string")
        return mutationError(
          new ActivityError(400, "INVALID_ACTIVITY", "取消请求无效"),
        );
      void submissionId;
      return this.cancelWaiting(id, userId).catch(mutationError);
    }
    const isCreation = url.pathname === "/internal/activities/create";
    const isGlobalRedemption =
      url.pathname === "/internal/redemptions/submit" ||
      url.pathname === "/internal/redemptions/discover" ||
      url.pathname === "/internal/redemptions/refresh";
    const route =
      /^\/internal\/activities\/([a-f0-9-]{36})\/(manage|update|open|schedule|claim|solve|raise|delete|end|refresh|stop)$/i.exec(
        url.pathname,
      );
    if (
      request.method === "POST" &&
      (isCreation || isGlobalRedemption || route)
    ) {
      const id = route?.[1] ?? "";
      const operation = isCreation ? "create" : route?.[2];
      if (
        !isCreation &&
        !isGlobalRedemption &&
        !this.ctx.id.equals(this.env.ACTIVITY_DO.idFromName(id))
      ) {
        return Response.json(
          { error: { code: "INVALID_OBJECT", message: "红包标识不匹配" } },
          { status: 400 },
        );
      }
      // Claims count from their arrival: a 联网 红包 turns away more than
      // a few waiting (judge/claims.ts).
      const claiming = operation === "claim";
      if (claiming) this.claimsWaiting += 1;
      const done = () => {
        if (claiming) this.claimsWaiting -= 1;
      };
      // 代码判定 (§3 一批一起写): let in outside the line, then queued.
      let claimBody: unknown;
      if (claiming) {
        try {
          claimBody = await request.json();
        } catch {
          done();
          return mutationError(
            new ActivityError(
              400,
              "INVALID_ACTIVITY",
              "提交内容必须为有效 JSON",
            ),
          );
        }
        const { userId, humanVerified, ...input } = (claimBody ?? {}) as Record<
          string,
          unknown
        >;
        const parsed = claimActivitySchema.safeParse(input);
        if (!parsed.success || typeof userId !== "string") {
          done();
          return mutationError(
            new ActivityError(400, "INVALID_ACTIVITY", "领取请求无效"),
          );
        }
        return (
          parsed.data.participationMode === "code"
            ? this.claimCode(
                id,
                userId,
                parsed.data,
                humanVerified === true,
                claimViaOf(request.headers) === "token" ? "token" : undefined,
              )
            : this.claimInLine(
                id,
                userId,
                parsed.data,
                humanVerified === true,
                // A header, not the body, which an older instance's strict
                // schema would refuse while a release rolls out.
                claimViaOf(request.headers),
              )
        )
          .catch(mutationError)
          .finally(done);
      }
      if (operation === "raise") {
        try {
          // Not JSON, or null: refused as any other body without its fields.
          const body = await request.json().catch(() => null);
          return await this.raiseInLine(
            id,
            (body ?? {}) as Record<string, unknown>,
          );
        } catch (error) {
          return mutationError(error);
        }
      }
      if (operation === "refresh")
        return this.refreshInLine(id)
          .then(() => Response.json({ status: "ok" }))
          .catch(mutationError);
      return this.serialize(async () => {
        try {
          let body: unknown = claimBody;
          try {
            if (!claiming)
              body =
                operation === "create" || operation === "update"
                  ? await readActivityJson(request)
                  : await request.json();
          } catch (error) {
            if (error instanceof ActivityError) throw error;
            throw new ActivityError(
              400,
              "INVALID_ACTIVITY",
              "提交内容必须为有效 JSON",
            );
          }
          // Large create/update bodies stay intact. Identity comes only from
          // the authenticated HTTP route's internal header, never client JSON.
          if (operation === "create" || operation === "update") {
            const authorId = request.headers.get("X-HB-Actor-ID");
            if (!authorId)
              throw new ActivityError(400, "INVALID_ACTIVITY", "红包作者无效");
            if (
              operation === "create" &&
              !this.ctx.id.equals(
                this.env.ACTIVITY_DO.idFromName(
                  objectNames.creation(this.env, authorId),
                ),
              )
            )
              throw new ActivityError(400, "INVALID_OBJECT", "创建账号不匹配");
            const parsed =
              operation === "create"
                ? createActivitySchema.safeParse(body)
                : updateActivitySchema.safeParse(body);
            if (!parsed.success)
              return Response.json(
                {
                  error: {
                    code: "INVALID_ACTIVITY",
                    message: "请检查红包配置",
                    issues: parsed.error.issues.map((issue) => ({
                      path: issue.path.join("."),
                      message: issue.message,
                    })),
                  },
                },
                { status: 400, headers: { "Cache-Control": "no-store" } },
              );
            const activity =
              "requestId" in parsed.data
                ? await createActivity(this.env, authorId, parsed.data)
                : await updateActivity(this.env, id, authorId, parsed.data);
            if (operation === "update") {
              this.announce(id);
              // The sender's other tabs read their own copy again.
              this.tellMine([authorId]);
              if (
                this.ctx.getWebSockets(LIVE_TAG).length > 0 &&
                activity.deadlineAt &&
                !activity.draw
              )
                await this.watchDeadline(id, Date.parse(activity.deadlineAt));
            }
            return Response.json(
              { activity },
              {
                headers: { "Cache-Control": "no-store" },
              },
            );
          }
          if (!body || typeof body !== "object" || Array.isArray(body))
            throw new ActivityError(400, "INVALID_ACTIVITY", "红包请求无效");
          const { authorId, userId, humanVerified, ...input } = body as Record<
            string,
            unknown
          >;
          if (isGlobalRedemption) {
            if (typeof userId !== "string")
              throw new ActivityError(400, "INVALID_ACTIVITY", "领取请求无效");
            if (
              !this.ctx.id.equals(
                this.env.ACTIVITY_DO.idFromName(
                  objectNames.globalRedemption(this.env, userId),
                ),
              )
            )
              throw new ActivityError(400, "INVALID_OBJECT", "领取账号不匹配");
            if (url.pathname === "/internal/redemptions/refresh") {
              if (
                typeof input.id !== "string" ||
                (input.cursor !== undefined && typeof input.cursor !== "string")
              )
                throw new ActivityError(
                  400,
                  "INVALID_ACTIVITY",
                  "领取请求无效",
                );
              return Response.json(
                await refreshGlobalResult(
                  this.env,
                  input.id,
                  userId,
                  input.cursor,
                ),
                { headers: { "Cache-Control": "no-store" } },
              );
            }
            const parsed = globalRedemptionSchema.safeParse(input);
            if (!parsed.success)
              throw new ActivityError(400, "INVALID_ACTIVITY", "领取请求无效");
            // A 个人令牌's: only 红包 that allow it (personal-token.ts).
            const viaToken = request.headers.get(TOKEN_REQUEST_HEADER) === "1";
            if (url.pathname === "/internal/redemptions/discover")
              return Response.json(
                await discoverGlobalRedemption(
                  this.env,
                  userId,
                  parsed.data,
                  viaToken,
                ),
                {
                  headers: { "Cache-Control": "no-store" },
                },
              );
            return Response.json(
              await redeemGlobally(this.env, userId, parsed.data, viaToken),
              {
                headers: { "Cache-Control": "no-store" },
              },
            );
          }
          if (operation === "solve") {
            const parsed = passwordSolveSchema.safeParse(input);
            if (!parsed.success || typeof userId !== "string")
              throw new ActivityError(
                400,
                "INVALID_ACTIVITY",
                "口令验证请求无效",
              );
            return Response.json(
              {
                ...(await solveActivityPassword(
                  this.env,
                  id,
                  userId,
                  parsed.data,
                )),
                attemptCooldown: await readAttemptCooldown(this.env, userId),
              },
              {
                headers: { "Cache-Control": "no-store" },
              },
            );
          }
          // 站长's 停用 of a 代码判定红包 (judge/stop.ts); the route checked who.
          if (operation === "stop") {
            if (typeof input.adminId !== "string")
              throw new ActivityError(400, "INVALID_ACTIVITY", "停用请求无效");
            try {
              await stopCodeActivity(this.env, id, input.adminId);
            } finally {
              await this.settleOn(id);
            }
            await resumePendingActivityClaims(
              this.env,
              id,
              this.inLine(),
              (userId) => this.tellMine([userId]),
            );
            this.announce(id);
            return Response.json(
              { status: "stopped" },
              { headers: { "Cache-Control": "no-store" } },
            );
          }
          if (typeof authorId !== "string")
            throw new ActivityError(400, "INVALID_ACTIVITY", "红包作者无效");
          if (operation === "delete") {
            const parsed = deleteActivitySchema.safeParse(input);
            if (!parsed.success)
              throw new ActivityError(400, "INVALID_ACTIVITY", "删除请求无效");
            return Response.json(
              await deleteActivity(this.env, authorId, id, parsed.data.version),
              {
                headers: { "Cache-Control": "no-store" },
              },
            );
          }
          let activity: ManagedActivity;
          if (operation === "manage") {
            await refreshActivityLifecycle(this.env, id);
            activity = await getManagedActivity(this.env, id, authorId);
          } else if (operation === "end") {
            const parsed = endActivitySchema.safeParse(input);
            if (!parsed.success)
              throw new ActivityError(400, "INVALID_ACTIVITY", "结束请求无效");
            activity = await endActivity(
              this.env,
              id,
              authorId,
              parsed.data.version,
            );
            this.announce(id);
          } else if (operation === "schedule") {
            const parsed = scheduleActivitySchema.safeParse(input);
            if (!parsed.success)
              throw new ActivityError(400, "INVALID_ACTIVITY", "定时请求无效");
            activity = await scheduleActivity(
              this.env,
              id,
              authorId,
              parsed.data,
            );
            await this.armSchedule(id);
            // Its waiters hear the new time, or (taken back) the draft and
            // leave the channel; the sender's other tabs read their own
            // copy again. Nothing pushed this, and pages on the channel do
            // not poll a timed draft (sweep 2026-11-21, L1).
            this.announce(id);
            this.tellMine([authorId]);
          } else {
            const parsed = openActivitySchema.safeParse(input);
            if (!parsed.success)
              throw new ActivityError(400, "INVALID_ACTIVITY", "红包配置无效");
            const check = await prepareActivityOpening(this.env, id, authorId);
            if (check) this.ctx.waitUntil(check());
            activity = await openActivity(
              this.env,
              id,
              authorId,
              parsed.data.version,
              undefined,
              parsed.data,
            );
            // A timed draft opened by hand: its waiters hear it (L1). A
            // plain draft has nobody on the channel: nothing is sent.
            this.announce(id);
            this.tellMine([authorId]);
          }
          await this.scheduleDraw(id);
          return Response.json(
            { activity },
            { headers: { "Cache-Control": "no-store" } },
          );
        } catch (error) {
          return mutationError(error);
        }
      }).finally(done);
    }

    return Response.json(
      {
        error: {
          code: "not_found",
          message: "ActivityDO route not found",
        },
      },
      { status: 404 },
    );
  }
}

export class MerchantDO extends DurableObject<ApiBindings> {
  private async run(merchantId: string) {
    const result = await runMerchantCycle(this.env, merchantId);
    const moved = result.moved;
    // A claim's page hears of it at once; nothing waits on that.
    if (moved) {
      this.ctx.waitUntil(
        tellPaymentWatchers(this.env, moved).catch(() => {
          console.error("payment_live_notify_failed", { taskId: moved });
        }),
      );
      // 红包付不出钱 (docs/notification-design.md §3.1): the sender, once.
      this.ctx.waitUntil(noticePayoutStuck(this.env, moved));
    }
    if (result.nextRunAt !== null) {
      const due = Math.max(Date.now() + 100, result.nextRunAt);
      await this.ctx.storage.transaction(async (txn) => {
        const current = await txn.getAlarm();
        if (current === null || due < current) await txn.setAlarm(due);
      });
    }
    // An overlapping cycle may already have scheduled newly committed work.
    // A stale empty snapshot must not delete or postpone that wake. An unused
    // alarm will fire once and naturally finish without scheduling another.
    return result;
  }

  /**
   * Whether this is the merchant's object under the current names
   * (runtime/objects.ts): any of its Client IDs, old or new, names it.
   */
  private async ownsMerchant(merchantId: string) {
    const aliases = await this.env.DB.prepare(
      "SELECT client_id FROM merchant_client_ids WHERE merchant_id=?",
    )
      .bind(merchantId)
      .all<{ client_id: string }>();
    return aliases.results.some((alias) =>
      this.ctx.id.equals(
        this.env.MERCHANT_DO.idFromName(
          objectNames.merchant(this.env, alias.client_id),
        ),
      ),
    );
  }

  async alarm() {
    // 维护模式: the next cycle comes back once it is over.
    if (inMaintenanceMode(this.env))
      return this.ctx.storage.setAlarm(Date.now() + MAINTENANCE_ALARM_DELAY_MS);
    const merchantId = await this.ctx.storage.get<string>("merchantId");
    if (!merchantId) return;
    // Renamed since: the object under the new name runs this merchant's
    // payments, and this one clears itself and stops.
    if (!(await this.ownsMerchant(merchantId))) {
      await this.ctx.storage.deleteAlarm();
      await this.ctx.storage.deleteAll();
      return;
    }
    await this.run(merchantId);
  }
  async fetch(request: Request) {
    const url = new URL(request.url);

    if (
      url.pathname === "/internal/payments/run" &&
      request.method === "POST"
    ) {
      const { merchantId } = await request.json<{ merchantId: string }>();
      const row = await createDb(this.env.DB)
        .select()
        .from(merchants)
        .where(eq(merchants.id, merchantId))
        .get();
      if (!row || !(await this.ownsMerchant(merchantId)))
        return Response.json(
          { error: "Merchant identity mismatch" },
          { status: 400 },
        );
      await this.ctx.storage.put("merchantId", merchantId);
      try {
        return Response.json(await this.run(merchantId));
      } catch {
        console.error("merchant_cycle_error", { merchantId });
        return Response.json(
          { error: "Merchant cycle failed" },
          { status: 503 },
        );
      }
    }

    if (url.pathname === "/internal/health") {
      const result = this.ctx.storage.sql
        .exec<{ ok: number }>("SELECT 1 AS ok")
        .one();

      if (result.ok !== 1) {
        throw new Error("MerchantDO SQLite health check failed");
      }

      return json({ status: "ok", object: "merchant", storage: "ok" });
    }

    return Response.json(
      {
        error: {
          code: "not_found",
          message: "MerchantDO route not found",
        },
      },
      { status: 404 },
    );
  }
}
