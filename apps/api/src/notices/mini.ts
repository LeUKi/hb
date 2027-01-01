// 微通知 (docs/mini-app-design.md §11): the 社区 sends one private message
// for the mini app each time someone agrees there. What they agreed to is a
// permit (1 条): kept sealed here, free (可用) or set aside for one thing
// (已预留), and spent by the outbox (outbox.ts) before any mail. The two
// reminders people ask for (开放时通知我, 有新红包时通知我) set one aside as
// they are asked for and go no other way, nor does what a 判定器 says at its
// times (wake.ts, judge.ts); a draw's result falls back on mail.
// The 站长 turns all of it on, kind by kind, and writes the app's 公告
// (网站管理 → 设置).

import {
  FORUM_ORIGIN,
  MINI_NOTICE_KINDS,
  type MINI_NOTICE_PAGE,
  MINI_NOTICE_TEMPLATE,
  MINI_PERMIT_MAX,
  MINI_SQUARE_MAX,
  type MiniBoardEntry,
  type MiniBoardItem,
  type MiniBoardPlace,
  type MiniNoticeAsk,
  type MiniNoticeKind,
  type MiniNotices,
  type MiniPermitCount,
  type MiniPermitFor,
  type MiniPermitInput,
  type MiniPool,
  type MiniReservedFor,
  type MiniSettings,
  miniPermitForKey,
  miniVersionAtLeast,
} from "@hb/contracts";
import { ActivityError } from "../activities/errors";
import type { ApiBindings } from "../env";
import { endWaitsSql } from "../judge/ending";
import { decryptString, encryptString, sha256Hex } from "../security/crypto";

/** The 社区's own origin: the only place a permit is ever sent. */
export const forumOriginOf = (env: ApiBindings) =>
  new URL(env.MINI_APP_ISSUER?.trim() || FORUM_ORIGIN).origin;

/** A notice as the 社区 is to say it (notifications.mini). */
export type MiniText = {
  /** What it is of; none for 测试页's, which names its permit. */
  kind: MiniNoticeKind | null;
  /** The permit set aside for just this: "opening:<红包>" and so on. */
  reservedFor: string | null;
  /** Never by mail: told this way or not at all. */
  only?: true;
  /**
   * Only for one set aside for this, never one that is 可用 (takePermit),
   * and only while the notice still waits: a later one may take its place.
   */
  held?: true;
  title: string;
  text: string;
  /** How the mini app opens from it. */
  query: Record<string, string>;
  /** 测试页: this permit and no other, and never by mail. */
  permitId?: string;
};

type SettingsRow = {
  notices_on: number;
  kinds_off: string;
  send_on: number;
  board: string;
  version: number;
  updated_at: number;
};

export async function readMiniSettings(
  env: ApiBindings,
): Promise<MiniSettings> {
  const row = await env.DB.prepare(
    "SELECT notices_on,kinds_off,send_on,board,version,updated_at FROM mini_settings WHERE id='global'",
  ).first<SettingsRow>();
  const off = new Set(JSON.parse(row?.kinds_off ?? "[]") as string[]);
  return {
    version: row?.version ?? 0,
    noticesOn: row?.notices_on === 1,
    kinds: Object.fromEntries(
      MINI_NOTICE_KINDS.map((kind) => [kind, !off.has(kind)]),
    ) as MiniSettings["kinds"],
    sendOn: row?.send_on === 1,
    board: JSON.parse(row?.board ?? "[]") as MiniBoardEntry[],
    updatedAt: new Date(row?.updated_at ?? 0).toISOString(),
  };
}

/** 公告 for one place in the app, for the version asking. */
export function boardOf(
  settings: MiniSettings,
  place: MiniBoardPlace,
  version: string,
): MiniBoardItem[] {
  return settings.board
    .filter(
      (entry) =>
        entry.on &&
        entry.places.includes(place) &&
        (entry.maxVersion === null ||
          miniVersionAtLeast(entry.maxVersion, version)),
    )
    .map(({ id, text, label, to }) => ({
      id,
      text,
      button: label && to ? { label, to } : null,
    }));
}

/** Free (可用), but in its last day: too late to set aside, not counted. */
export const LAPSING_MS = 86_400_000;
/** One added today lapses before `until`: 30 days is all the 社区 gives. */
export const tooFarForNew = (until: number, now: number) =>
  until >= now + 30 * LAPSING_MS;

/**
 * A 微通知 set aside for an opening lasts this long past it: its notice is
 * tried again for a while when the 社区 is busy.
 */
export const OPENING_ROOM_MS = 2 * 3_600_000;

/**
 * One condition on `p`, for every count of someone's 微通知 (`?1` them, `?2`
 * now): not lapsed, not a free one about to, and not spent already
 * ("square:<红包>": on its way out).
 */
const COUNTED = `p.user_id=?1 AND p.state='ready' AND p.expires_at>?2
  AND (p.reserved_for<>'any' OR p.expires_at>?2+${LAPSING_MS})
  AND substr(p.reserved_for,1,7)<>'square:'`;

/** The 社区 found nothing wrong with it when it last had it (meaning). */
const SOUND = `COALESCE(last_code IN ('NOTIFICATIONS_DISABLED','NOTIFICATIONS_UNAVAILABLE') OR substr(last_code,1,5)='HTTP_',1)`;

/** Left at least this long, a permit outlasts the tries after a lost one. */
export const TIME_TO_ASK_MS = 10 * 60_000;

/**
 * Whether a 判定器 has something for `?1` that will take one kept for `?3`
 * and has not yet: queued, the 社区 not asked, or still to be written after
 * its 到点执行 (docs/judge-wake-design.md §4) or the submission it is of
 * (docs/judge-hooks-design.md §7). One at most: a later one takes
 * its place (wake.ts).
 */
const SAID = `(EXISTS(SELECT 1 FROM notifications n
    WHERE n.dedupe_key>=?3||':'||?1||':' AND n.dedupe_key<?3||':'||?1||';' AND +n.status='queued'
      AND NOT EXISTS(SELECT 1 FROM mini_permits h WHERE h.notice_id=n.id AND h.state<>'ready'))
  OR EXISTS(SELECT 1 FROM judge_wakes w JOIN judge_wake_moves m ON m.activity_id=w.activity_id AND m.n=w.n
    WHERE w.activity_id=substr(?3,7) AND w.ran_at IS NOT NULL AND w.notified_at IS NULL
      AND m.user_id=?1 AND m.notify=1
      AND NOT EXISTS(SELECT 1 FROM notifications n WHERE n.dedupe_key=?3||':'||?1||':'||m.n))
  OR EXISTS(SELECT 1 FROM judge_notices_due d JOIN code_judgment_moves m ON m.submission_row_id=d.submission_row_id
    WHERE d.activity_id=substr(?3,7) AND m.user_id=?1 AND m.notify=1
      AND NOT EXISTS(SELECT 1 FROM notifications n WHERE n.dedupe_key=?3||':'||?1||':'||m.submission_row_id)))`;

/** That, and each reminder of theirs on its way out (reminders.ts). */
const SPOKEN_FOR = `(${SAID}+(SELECT COUNT(*) FROM notifications n
    WHERE n.dedupe_key>='remind:'||substr(?3,7)||':'||?1||':' AND n.dedupe_key<'remind:'||substr(?3,7)||':'||?1||';' AND +n.status='queued'
      AND NOT EXISTS(SELECT 1 FROM mini_permits h WHERE h.notice_id=n.id AND h.state<>'ready')))`;

/**
 * A 判定器 said it was the last this one hears of (`last`), and has not told
 * them since: read from its runs, or with hooks, whose submissions may say
 * so too, from what is kept of each (code_judge_people.told_last).
 */
export const toldLast = (activity: string, user: string) =>
  `(EXISTS(SELECT 1 FROM code_judge_people q WHERE q.activity_id=${activity} AND q.user_id=${user} AND q.told_last=1)
  OR EXISTS(SELECT 1 FROM judge_wake_moves l JOIN activity_code k ON k.activity_id=l.activity_id
    WHERE l.activity_id=${activity} AND l.user_id=${user} AND l.last=1 AND k.hooks IS NULL
      AND NOT EXISTS(SELECT 1 FROM judge_wake_moves t
        WHERE t.activity_id=l.activity_id AND t.user_id=l.user_id AND t.n>l.n AND t.notify=1)))`;

/**
 * How many kept for `?3` are there at its next time: they last until then,
 * and what is said before (SPOKEN_FOR) leaves them, going by the soonest to
 * lapse that the 社区 would take.
 */
const keptForNext = (until: string) =>
  `(SELECT MAX(0,COALESCE(SUM(p.expires_at>${until}),0)-MAX(0,${SPOKEN_FOR}
      -COALESCE(SUM(p.expires_at<=${until} AND p.expires_at>?2+${TIME_TO_ASK_MS} AND ${SOUND}),0)))
    FROM mini_permits p WHERE ${COUNTED} AND p.reserved_for=?3)`;

/** Someone's 微通知: in all, 可用, and when the first of them lapses. */
export async function permitCount(
  env: ApiBindings,
  userId: string,
  now = Date.now(),
): Promise<MiniPermitCount> {
  const row = await env.DB.prepare(
    `SELECT COUNT(*) AS ready, COALESCE(SUM(p.reserved_for='any'),0) AS free, MIN(p.expires_at) AS soonest
     FROM mini_permits p WHERE ${COUNTED}`,
  )
    .bind(userId, now)
    .first<MiniPermitCount>();
  return row ?? { ready: 0, free: 0, soonest: null };
}

/** The same with what 已预留 is for, as /notifications shows it. */
export async function poolOf(
  env: ApiBindings,
  userId: string,
  now = Date.now(),
): Promise<MiniPool> {
  const [count, rows] = await Promise.all([
    permitCount(env, userId, now),
    env.DB.prepare(
      `SELECT p.reserved_for AS label, COUNT(*) AS count, a.title
       FROM mini_permits p
       LEFT JOIN activities a ON a.id=substr(p.reserved_for,instr(p.reserved_for,':')+1)
       WHERE ${COUNTED} AND p.reserved_for<>'any'
       GROUP BY p.reserved_for ORDER BY p.reserved_for<>'square', MIN(p.created_at)`,
    )
      .bind(userId, now)
      .all<{ label: string; count: number; title: string | null }>(),
  ]);
  return {
    ...count,
    reserved: rows.results.map(({ label, count, title }) => {
      const [kind, id] = label.split(":") as [MiniReservedFor["kind"], string];
      return {
        for: kind === "square" ? { kind } : { kind, id },
        count,
        title,
      };
    }),
  };
}

/** How many are set aside for this and are 可用, and of each, those that last past `until`. */
export async function setAside(
  env: ApiBindings,
  userId: string,
  label: string,
  until: number,
  now = Date.now(),
) {
  const row = await env.DB.prepare(
    `SELECT COALESCE(SUM(p.reserved_for=?3),0) AS reserved,
      COALESCE(SUM(p.reserved_for=?3 AND p.expires_at>?4),0) AS lasting,
      COALESCE(SUM(p.reserved_for='any'),0) AS free,
      COALESCE(SUM(p.reserved_for='any' AND p.expires_at>?4),0) AS fit
     FROM mini_permits p WHERE ${COUNTED}`,
  )
    .bind(userId, now, label, until)
    .first<{ reserved: number; lasting: number; free: number; fit: number }>();
  return row ?? { reserved: 0, lasting: 0, free: 0, fit: 0 };
}

/**
 * The same for a 判定器's times to come: `reserved` as keptForNext has it,
 * `fit` those that last past the next one, `more` past `lasting`, as every one
 * after the first has to.
 */
export async function setAsideForNext(
  env: ApiBindings,
  userId: string,
  label: string,
  { until, lasting }: { until: number; lasting: number },
  now = Date.now(),
) {
  const row = await env.DB.prepare(
    `SELECT ${keptForNext("?4")} AS reserved, COUNT(*) AS free, COALESCE(SUM(p.expires_at>?4),0) AS fit,
       COALESCE(SUM(p.expires_at>?5),0) AS more
     FROM mini_permits p WHERE ${COUNTED} AND p.reserved_for='any'`,
  )
    .bind(userId, now, label, until, lasting)
    .first<{ reserved: number; free: number; fit: number; more: number }>();
  return row ?? { reserved: 0, free: 0, fit: 0, more: 0 };
}

/**
 * Until when each of theirs lasts, the soonest to lapse first: those set
 * aside for this, less those what is said to them now will take (SPOKEN_FOR,
 * the soonest the 社区 would), and those 可用. `all`: how many are set aside
 * for it, those too.
 */
export async function lastingOf(
  env: ApiBindings,
  userId: string,
  label: string,
  now = Date.now(),
) {
  const { results } = await env.DB.prepare(
    `SELECT p.reserved_for=?3 AS kept, p.expires_at AS until, ${SOUND} AS sound, ${SPOKEN_FOR} AS spoken
     FROM mini_permits p WHERE ${COUNTED} AND p.reserved_for IN (?3,'any') ORDER BY p.expires_at,p.id`,
  )
    .bind(userId, now, label)
    .all<{ kept: number; until: number; sound: number; spoken: number }>();
  let spoken = results[0]?.spoken ?? 0;
  const mine = results.filter(({ kept }) => kept);
  return {
    all: mine.length,
    kept: mine
      .filter(({ until, sound }) => {
        const goes = spoken > 0 && sound && until > now + TIME_TO_ASK_MS;
        if (goes) spoken -= 1;
        return !goes;
      })
      .map(({ until }) => until),
    free: results.filter(({ kept }) => !kept).map(({ until }) => until),
  };
}

/**
 * 预留: `count` of theirs set aside for this in all, the soonest to lapse
 * first (one the 社区 would not take, last), of those that last past `until`.
 * All that are missing or none: one statement counts and takes, so two at
 * once never take one twice. `rather`: those that last past this, the 红包's
 * next time, before those that do not. `next`: only those there at that time
 * count as set aside (keptForNext).
 */
export const reservePermits = (
  env: ApiBindings,
  userId: string,
  label: string,
  count: number,
  until: number,
  now = Date.now(),
  { next = false, rather = 0 } = {},
) =>
  env.DB.prepare(
    `WITH counted AS (SELECT p.id, p.reserved_for, p.expires_at, p.last_code FROM mini_permits p WHERE ${COUNTED}),
      need AS (SELECT MAX(0,?4-${next ? keptForNext("?6") : "(SELECT COUNT(*) FROM counted WHERE reserved_for=?3)"}) AS n),
      fit AS (SELECT id, ROW_NUMBER() OVER (ORDER BY expires_at<=?6, NOT ${SOUND}, expires_at, id) AS turn
        FROM counted WHERE reserved_for='any' AND expires_at>?5)
     UPDATE mini_permits SET reserved_for=?3, notice_id=NULL, updated_at=?2
     WHERE id IN (SELECT id FROM fit, need WHERE fit.turn<=need.n AND (SELECT COUNT(*) FROM fit)>=need.n)`,
  ).bind(userId, now, label, count, until, rather);

/**
 * 取消预留: what was set aside for this is good for anything again. Each
 * answers whether it is 可用 as counted (not in its last day).
 */
export const releasePermits = (
  env: ApiBindings,
  userId: string,
  label: string,
) =>
  env.DB.prepare(
    `UPDATE mini_permits SET reserved_for='any', notice_id=NULL, updated_at=?1 WHERE user_id=?2 AND reserved_for=?3 AND state='ready'
     RETURNING expires_at>?1+${LAPSING_MS} AS free`,
  ).bind(Date.now(), userId, label);

/** How many are 可用 again, of what a batch that begins with it answered. */
export const releasedOf = ([released]: D1Result[]) =>
  (released?.results as { free: number }[] | undefined)?.filter(
    ({ free }) => free,
  ).length ?? 0;

/** Whether one would tell this at `until`: set aside for it, or good for anything. */
export async function hasPermitFor(
  env: ApiBindings,
  userId: string,
  label: string,
  until = Date.now(),
) {
  const row = await env.DB.prepare(
    "SELECT 1 AS yes FROM mini_permits WHERE user_id=? AND state='ready' AND expires_at>? AND reserved_for IN (?,'any') LIMIT 1",
  )
    .bind(userId, until, label)
    .first();
  return row !== null;
}

/** A draw is out: what was kept for its result is good for anything else. */
export const releaseDraw = (env: ApiBindings, activityId: string) =>
  env.DB.prepare(
    "UPDATE mini_permits SET reserved_for='any', notice_id=NULL, updated_at=? WHERE reserved_for=? AND state='ready'",
  )
    .bind(Date.now(), `draw:${activityId}`)
    .run();

/** What the 社区 shows as it asks them, for each thing one is for. */
export const askReasons = {
  square: "红包广场有新红包时通知你",
  any: "你等的红包开放、参加的开奖中奖时通知你",
  opening: "这个红包开放时通知你",
  draw: "这个红包开奖后，中奖了就告诉你",
  judge: "这个红包有新消息时通知你",
} satisfies Record<MiniPermitFor["kind"], string>;

/** Whether they signed up for this 限时开奖, and hear of it (their switch). */
export const drawStanding = (
  env: ApiBindings,
  activityId: string,
  userId: string,
) =>
  env.DB.prepare(
    `SELECT NOT EXISTS(SELECT 1 FROM notification_settings
        WHERE user_id=?2 AND category='draw_won' AND enabled=0) AS told
      FROM activity_registrations WHERE activity_id=?1 AND user_id=?2`,
  )
    .bind(activityId, userId)
    .first<{ told: number }>();

/** Neither out yet nor without one: a draw to wait for. */
export const drawAhead = (state: string | null) =>
  state !== null && state !== "completed" && state !== "empty";

export type AskedActivity = {
  id: string;
  authorId: string;
  openedAt: number | null;
  scheduledOpenAt: number | null;
  deadline: number | null;
  drawState: string | null;
  config: string;
};

/**
 * What tells of its draw has to last until then: past its latest time. When
 * that is further off than one got today lasts, any will do (now) where it
 * is also drawn once it fills up, and none can (null) where it is not.
 */
export function drawUntil(
  { deadline, config }: Pick<AskedActivity, "deadline" | "config">,
  now: number,
) {
  const until = Math.max(deadline ?? now, now) + OPENING_ROOM_MS;
  if (until < now + 30 * LAPSING_MS) return until;
  const { money }: { money?: { participantLimit?: number | null } } =
    JSON.parse(config);
  return money?.participantLimit ? now : null;
}

/**
 * What the page they are on could tell them later, and what is set aside:
 * every word of it is 红包站's, so a released version shows it as it is.
 */
export async function miniNoticesOf(
  env: ApiBindings,
  settings: MiniSettings,
  userId: string | null,
  /** The page that adds them has its own words (mini-page.ts): no asks. */
  place: MiniBoardPlace | typeof MINI_NOTICE_PAGE,
  activity: AskedActivity | null,
): Promise<MiniNotices> {
  const now = Date.now();
  const count = userId
    ? await permitCount(env, userId, now)
    : { ready: 0, free: 0, soonest: null };
  const asks: MiniNoticeAsk[] = [];
  const say = (ask: Omit<MiniNoticeAsk, "template">) =>
    asks.push({ ...ask, template: MINI_NOTICE_TEMPLATE });
  const reserved = async (label: string) =>
    userId ? (await setAside(env, userId, label, now, now)).reserved : 0;
  // With no more to be had, a line stays without its button (`on`) and says
  // so: an app out already draws nothing at all where there are no lines.
  const full = count.ready >= MINI_PERMIT_MAX;
  if (place === "home" && settings.kinds.square) {
    // Pressed again, one more: each new 红包 uses one.
    const kept = await reserved("square");
    const title = `红包广场有新红包时通知你${kept ? `（已预留 ${kept} 条）` : ""}`;
    const most = kept >= MINI_SQUARE_MAX;
    if (!full || kept)
      say({
        for: { kind: "square" },
        reason: askReasons.square,
        title,
        button: "增加 1 条",
        done: most ? `${title}。${fullWords("square")}` : title,
        on: full || most,
      });
  }
  if (place === "home") {
    const title = `可用的微通知（${count.free} 条）`;
    say({
      for: { kind: "any" },
      reason: askReasons.any,
      title,
      button: "增加 1 条",
      done: full ? `${title}。${fullWords("all")}` : title,
      on: full,
    });
  }
  if (place === "hongbao" && activity && activity.authorId !== userId) {
    const id = activity.id;
    if (
      settings.kinds.opening &&
      activity.openedAt === null &&
      activity.scheduledOpenAt !== null
    ) {
      const kept = (await reserved(`opening:${id}`)) > 0;
      say({
        for: { kind: "opening", id },
        reason: askReasons.opening,
        title: "红包开放时通知你",
        button: "开放时通知我",
        done:
          kept || !full
            ? "已预留 1 条微通知，开放时私信你"
            : count.free
              ? `每人最多 ${MINI_PERMIT_MAX} 条微通知，已经加满了。想在开放时收到通知，请到红包站打开这个红包，用可用的条数预留。`
              : fullWords("all"),
        on: kept || full,
      });
    }
    const until = drawAhead(activity.drawState)
      ? drawUntil(activity, now)
      : null;
    if (
      settings.kinds.draw &&
      userId &&
      until !== null &&
      // Not to one who turned 限时开奖中了 off on 红包站: it would not go.
      (await drawStanding(env, id, userId))?.told
    ) {
      const kept = await hasPermitFor(env, userId, `draw:${id}`, until);
      say({
        for: { kind: "draw", id },
        reason: askReasons.draw,
        title: "中奖了就私信你",
        button: "中奖了告诉我",
        done: kept || !full ? "中奖了会用微通知私信你" : fullWords("all"),
        on: kept || full,
      });
    }
  }
  return { ...count, asks };
}

const aad = (userId: string) => `mini-permit:${userId}`;

/** Longer than the 社区 gives (30 days): a date past this is cut to it. */
const PERMIT_MS = 31 * 86_400_000;

/** Said when they have the most: in all, or for 红包广场. */
export const fullWords = (what: "all" | "square") =>
  what === "square"
    ? `红包广场最多预留 ${MINI_SQUARE_MAX} 条，用掉一些后才能再加。`
    : `每人最多 ${MINI_PERMIT_MAX} 条微通知，已经加满了，收到通知用掉一些后才能再增加。`;

/**
 * Keeps what the 社区 gave the app when they agreed. The address must be
 * the 社区's own: 红包站 posts the token there.
 */
export async function keepPermit(
  env: ApiBindings,
  userId: string,
  input: MiniPermitInput,
  now = Date.now(),
) {
  const url = new URL(input.deliveryUrl);
  if (
    url.origin !== forumOriginOf(env) ||
    !url.pathname.startsWith("/mini-app-api/") ||
    url.username ||
    url.password
  )
    throw new ActivityError(400, "INVALID_PERMIT", "通知的投递地址不对。");
  // Every notice is written for this one template.
  if (input.template !== MINI_NOTICE_TEMPLATE)
    throw new ActivityError(400, "INVALID_PERMIT", "还不支持这种通知。");
  if (input.expiresAt <= now)
    throw new ActivityError(400, "INVALID_PERMIT", "这次同意已经过期了。");
  await keep(
    env,
    userId,
    input.for,
    {
      hash: await sha256Hex(input.token),
      ciphertext: await encryptString(input.token, env, aad(userId)),
      url: url.href,
      expiresAt: Math.min(input.expiresAt, now + PERMIT_MS),
    },
    now,
  );
}

/** What one to practise with holds: no token, sealed, reads so. */
const PRACTICE = "practice";

/**
 * Whether 微通知 to practise with are made and used here: on Stage and one's
 * own machine, never on the published site, whatever a request says or a row
 * holds (there one would be a token that cannot be read).
 */
export const practisesHere = (env: ApiBindings) =>
  env.APP_ENV !== "production" && env.MINI_APP_CHANNEL?.trim() !== "production";

/**
 * One to practise with, on Stage alone (practisesHere; the caller sees to
 * that): counted, set aside and spent like any other, but posted nowhere
 * (postPermit).
 */
export const keepPractice = async (
  env: ApiBindings,
  userId: string,
  what: MiniPermitFor,
  now = Date.now(),
) =>
  keep(
    env,
    userId,
    what,
    {
      hash: await sha256Hex(`practice:${crypto.randomUUID()}`),
      ciphertext: PRACTICE,
      url: `${forumOriginOf(env)}/mini-app-api/practice`,
      expiresAt: now + 30 * LAPSING_MS,
    },
    now,
  );

async function keep(
  env: ApiBindings,
  userId: string,
  what: MiniPermitFor,
  permit: { hash: string; ciphertext: string; url: string; expiresAt: number },
  now: number,
) {
  const { ready } = await permitCount(env, userId, now);
  if (ready >= MINI_PERMIT_MAX)
    throw new ActivityError(409, "PERMITS_FULL", fullWords("all"));
  if (
    what.kind === "square" &&
    (await setAside(env, userId, "square", now, now)).reserved >=
      MINI_SQUARE_MAX
  )
    throw new ActivityError(409, "PERMITS_FULL", fullWords("square"));
  const statements: D1PreparedStatement[] = [
    env.DB.prepare(
      `INSERT INTO mini_permits (id,user_id,token_hash,token_ciphertext,delivery_url,template,reserved_for,state,created_at,expires_at,updated_at)
       VALUES (?,?,?,?,?,?,?,'ready',?,?,?) ON CONFLICT(token_hash) DO NOTHING`,
    ).bind(
      `mp_${crypto.randomUUID()}`,
      userId,
      permit.hash,
      permit.ciphertext,
      permit.url,
      MINI_NOTICE_TEMPLATE,
      miniPermitForKey(what),
      now,
      permit.expiresAt,
      now,
    ),
  ];
  // The same wish the button on 红包站 writes: it makes the notice.
  if (what.kind === "square") statements.push(watchSquare(env, userId, now));
  if (what.kind === "opening")
    statements.push(watchOpening(env, userId, what.id.toLowerCase(), now));
  await env.DB.batch(statements);
}

/** 有新红包时通知我, if there is a 微通知 set aside for it. */
export const watchSquare = (env: ApiBindings, userId: string, now: number) =>
  env.DB.prepare(
    `INSERT INTO square_watchers (user_id,created_at,mail)
     SELECT ?1,?2,0 WHERE EXISTS(SELECT 1 FROM mini_permits p WHERE ${COUNTED} AND p.reserved_for='square')
     ON CONFLICT(user_id) DO UPDATE SET mail=0`,
  ).bind(userId, now);

/** 开放时通知我, the same way, while it has yet to open. */
export const watchOpening = (
  env: ApiBindings,
  userId: string,
  activityId: string,
  now: number,
) =>
  env.DB.prepare(
    `INSERT INTO opening_watchers (activity_id,user_id,created_at,mail)
     SELECT a.id,?1,?2,0 FROM activities a
     WHERE a.id=?3 AND a.opened_at IS NULL AND a.scheduled_open_at IS NOT NULL
       AND EXISTS(SELECT 1 FROM mini_permits p WHERE ${COUNTED} AND p.reserved_for='opening:'||?3)
     ON CONFLICT(activity_id,user_id) DO UPDATE SET mail=0`,
  ).bind(userId, now, activityId);

/**
 * A new 红包 in 红包广场, told to these: each who has 微通知 set aside for it
 * spends the soonest to lapse, and whoever has none left after that waits no
 * more. One batch, so two openings at once never spend one twice. Those set
 * before 微通知 (`mail`) are told once, with one or without.
 */
export async function spendSquare(
  env: ApiBindings,
  activityId: string,
  userIds: string[],
  now = Date.now(),
) {
  const ids = JSON.stringify(userIds);
  const kept = `p.reserved_for='square' AND p.expires_at>?2`;
  const [spent, gone, left] = await env.DB.batch<{
    user_id: string;
    mail?: number;
  }>([
    env.DB.prepare(
      `UPDATE mini_permits SET reserved_for='square:'||?3, notice_id=NULL, updated_at=?4 WHERE id IN (
        SELECT id FROM (
          SELECT p.id, ROW_NUMBER() OVER (PARTITION BY p.user_id ORDER BY NOT ${SOUND}, p.expires_at, p.id) AS turn
          FROM mini_permits p WHERE p.user_id IN (SELECT value FROM json_each(?1)) AND ${kept} AND p.state='ready')
        WHERE turn=1) RETURNING user_id`,
    ).bind(ids, now + TIME_TO_ASK_MS, activityId, now),
    // One on its way for the 红包 before may yet come back: still waiting.
    env.DB.prepare(
      `DELETE FROM square_watchers WHERE user_id IN (SELECT value FROM json_each(?1))
        AND (mail=1 OR NOT EXISTS(SELECT 1 FROM mini_permits p WHERE p.user_id=square_watchers.user_id
          AND ${kept} AND p.state IN ('ready','sending')))
       RETURNING user_id, mail`,
    ).bind(ids, now + TIME_TO_ASK_MS),
    env.DB.prepare(
      `SELECT DISTINCT p.user_id FROM mini_permits p
       WHERE p.user_id IN (SELECT value FROM json_each(?1)) AND ${kept} AND p.state='ready'`,
    ).bind(ids, now + TIME_TO_ASK_MS),
  ]);
  const told = new Set(spent?.results.map((row) => row.user_id));
  const more = new Set(left?.results.map((row) => row.user_id));
  const byMail = new Set(
    gone?.results.filter((row) => row.mail).map((row) => row.user_id),
  );
  return [...new Set([...told, ...byMail])].map((userId) => ({
    userId,
    /** By mail if need be. */
    mail: byMail.has(userId),
    /** None is left for the next one, until they ask again. */
    last: byMail.has(userId) || !more.has(userId),
  }));
}

/** One to practise with, in SQL. */
const PRACTISING = `token_ciphertext='${PRACTICE}'`;

type Permit = {
  id: string;
  user_id: string;
  reserved_for: string;
  token_ciphertext: string;
  delivery_url: string;
  /** The words it was posted with, or is about to be. */
  params: string | null;
  /** What the last post of it came to; null: not known. */
  last_code: string | null;
  expires_at: number;
};
const PERMIT =
  "id,user_id,reserved_for,token_ciphertext,delivery_url,params,last_code,expires_at";

/** The 社区's answer; `code` null when it took it, or said nothing we know. */
export type MiniAnswer = { status: number; code: string | null };

const DELIVERY_TIMEOUT_MS = 10_000;

export async function postPermit(
  env: ApiBindings,
  permit: Permit,
  payload: string,
  fetcher: typeof fetch = fetch,
): Promise<MiniAnswer> {
  // One to practise with: used as if the 社区 had taken it.
  if (permit.token_ciphertext === PRACTICE && practisesHere(env)) {
    const { title } = (JSON.parse(payload) as { params: { title: string } })
      .params;
    console.log("notice.practice", { permit: permit.id, title });
    return { status: 202, code: null };
  }
  // Read again before it leaves: the token goes nowhere but to the 社区.
  if (new URL(permit.delivery_url).origin !== forumOriginOf(env))
    return { status: 0, code: "NOT_FORUM" };
  const token = await decryptString(
    permit.token_ciphertext,
    env,
    aad(permit.user_id),
  ).catch(() => null);
  if (token === null) return { status: 0, code: "UNREADABLE" };
  try {
    const response = await fetcher(permit.delivery_url, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${token}`,
        "Content-Type": "application/json",
      },
      body: payload,
      redirect: "manual",
      signal: AbortSignal.timeout(DELIVERY_TIMEOUT_MS),
    });
    if (response.status === 202) return { status: 202, code: null };
    const body = (await response.json().catch(() => null)) as {
      code?: unknown;
      error?: { code?: unknown } | string;
    } | null;
    const code =
      typeof body?.error === "object" ? body.error?.code : body?.code;
    return {
      status: response.status,
      code: typeof code === "string" ? code.slice(0, 80) : null,
    };
  } catch {
    return { status: 0, code: null };
  }
}

/**
 * What an answer means for the permit:
 * - `taken`: on its way.
 * - `lost`: no answer, or one that does not say: it may have gone, so only
 *   the same token and words may be sent again.
 * - `busy`: not taken, and may be later. A refusal without a code of the
 *   社区's own (a proxy's page) says nothing of the token either.
 * - `off`: they turned the 社区's notices off; the permit stays good.
 * - `bad`: this token will never do.
 * - `odd`: the 社区 will not have this one; another permit may do.
 */
function meaning({ status, code }: MiniAnswer) {
  if (status === 202) return "taken";
  // Too many at once, whatever its code: more of them would not help.
  if (status === 429) return "busy";
  if (code === "NOTIFICATIONS_DISABLED") return "off";
  if (code === "NOTIFICATIONS_UNAVAILABLE") return "busy";
  if (
    code === "NOTIFICATION_TOKEN_INVALID" ||
    code === "NOT_FORUM" ||
    code === "UNREADABLE"
  )
    return "bad";
  if (status === 0 || status === 408 || status >= 500) return "lost";
  return code?.startsWith("NOTIFICATION_") ? "odd" : "busy";
}

/** A permit given up on without knowing: `last_code` begins with it. */
const LOST = "LOST_";

/** Said by the last one kept for the 广场, as it goes. */
export const SQUARE_USED_UP =
  "你为红包广场预留的微通知用完了，想继续收，请回红包广场再预留。";

const WIDE: Record<string, string> = {
  "(": "（",
  ")": "）",
  "[": "［",
  "]": "］",
};
/** A link as far as it goes, brackets in it only in pairs; or a bracket. */
const LINK_OR_BRACKET =
  /https?:\/\/(?:[\x21-\x27\x2a-\x5a\x5c\x5e-\x7e]|\([\x21-\x27\x2a-\x7e]*\)|\[[\x21-\x5a\x5e-\x7e]*\])+|[()[\]]/gu;

/**
 * Half-width brackets made full-width: the 社区 takes what is in them for a
 * formula, and shows it broken. Links stay as they are, but for [ ] in one:
 * escaped, so it cannot be written as another link's words, naming a place
 * it does not lead to.
 */
export const wideBrackets = (text: string) =>
  text.replace(
    LINK_OR_BRACKET,
    (found) =>
      WIDE[found] ?? found.replaceAll("[", "%5B").replaceAll("]", "%5D"),
  );

/** The words as the template takes them, and how many are left after this one. */
async function payloadOf(env: ApiBindings, mini: MiniText, permit: Permit) {
  const lines = [mini.text];
  if (!mini.permitId) {
    const now = Date.now();
    const left = (await permitCount(env, permit.user_id, now)).ready;
    // The one spent on this 红包 (spendSquare) was no good, and this takes the
    // last kept for the ones after it.
    if (
      permit.reserved_for === "square" &&
      !(await setAside(env, permit.user_id, "square", now, now)).reserved
    )
      lines.push(SQUARE_USED_UP);
    lines.push(
      `已使用 1 条微通知，剩余 ${left} 条${left ? "。" : "，打开小程序可以增加。"}`,
    );
  }
  return JSON.stringify({
    params: { title: mini.title, text: wideBrackets(lines.join("\n\n")) },
    query: mini.query,
  });
}

/** Two tries: an answer not written down is one that was lost. */
async function settle(
  env: ApiBindings,
  id: string,
  state: "ready" | "used" | "dead",
  code: string | null,
  ...also: D1PreparedStatement[]
) {
  const write = () =>
    env.DB.batch([
      ...also,
      env.DB.prepare(
        `UPDATE mini_permits SET state=?1,last_code=?2,updated_at=?3,
          params=CASE WHEN ?1='ready' THEN NULL ELSE params END,
          notice_id=CASE WHEN ?1='ready' THEN NULL ELSE notice_id END WHERE id=?4`,
      ).bind(state, code, Date.now(), id),
    ]);
  await write().catch(write);
}

/** The tries of a notice that is never mailed take this long in all. */
const ASKING_MS = 90 * 60_000;

/** The one it goes before: its id, and what it is kept for in its place. */
type Swapped = { id: string; label: string };
/** A permit held for a notice, and the one it goes before, if it does. */
type Taken = { permit: Permit; swapped: Swapped | null };

/**
 * The permit to try next, held for this notice: one that fits it (kept for
 * it, or good for anything, or, for a 红包 in the 广场, kept for the ones
 * after it; for a 判定器's, `held`, one kept for it alone); those the 社区
 * would not take before, last. At first
 * (`soonest`) the soonest to lapse of all they have goes instead, whatever
 * that was kept for, and the two trade places in the same statement: each
 * thing has as many kept for it at every moment.
 */
async function takePermit(
  env: ApiBindings,
  noticeId: string,
  userId: string,
  mini: MiniText,
  tried: string[],
  soonest: boolean,
  now: number,
  practice: boolean,
): Promise<Taken | null> {
  const own = mini.reservedFor ?? "any";
  const usable = `user_id=?1 AND state='ready' AND expires_at>?2
    AND id NOT IN (SELECT value FROM json_each(?3))${practice ? ` AND ${PRACTISING}` : ""}`;
  const { results } = await env.DB.prepare(
    `WITH fit AS (SELECT id AS fit_id, reserved_for AS fit_label, expires_at AS fit_until, ${SOUND} AS fit_sound
        FROM mini_permits WHERE ${usable}
        AND (CASE WHEN ?4 IS NOT NULL THEN id=?4
          WHEN ?10 THEN reserved_for=?5 AND EXISTS(SELECT 1 FROM notifications WHERE id=?8 AND status='queued')
          ELSE reserved_for IN (?5,?6,'any') END)
        ORDER BY reserved_for<>?5, NOT ${SOUND}, reserved_for<>'any', expires_at LIMIT 1),
      soon AS (SELECT id AS soon_id, reserved_for AS soon_label FROM mini_permits, fit
        WHERE ?7 AND ${usable} AND expires_at<fit_until AND expires_at>?9+${ASKING_MS}
          AND substr(reserved_for,1,7)<>'square:'
          AND ${SOUND} AND (fit_sound OR reserved_for='any')
        ORDER BY expires_at LIMIT 1)
     UPDATE mini_permits SET state=took.state,reserved_for=took.label,notice_id=?8,updated_at=?9
     FROM (SELECT COALESCE(soon_id,fit_id) AS id, 'sending' AS state, fit_label AS label FROM fit LEFT JOIN soon
       UNION ALL SELECT fit_id, 'ready', soon_label FROM fit JOIN soon) AS took
     WHERE mini_permits.id=took.id AND mini_permits.user_id=?1 AND mini_permits.state='ready'
     RETURNING ${PERMIT},mini_permits.state`,
  )
    .bind(
      userId,
      mini.permitId ? now : now + TIME_TO_ASK_MS,
      JSON.stringify(tried),
      mini.permitId ?? null,
      own,
      own.startsWith("square:") ? "square" : own,
      Number(soonest && !mini.permitId),
      noticeId,
      now,
      Number(mini.held === true),
    )
    .all<Permit & { state: string }>();
  const permit = results.find((row) => row.state === "sending");
  const other = results.find((row) => row.state === "ready");
  return permit
    ? {
        permit,
        swapped: other ? { id: other.id, label: other.reserved_for } : null,
      }
    : null;
}

/**
 * It did not go: the two trade back, and the one it went before is next, now
 * or in a later try. Used meanwhile for what it stood in for, another kept
 * for that goes in its place, the longest-lasting, never one that lapses
 * before this; called off, there is nothing to trade.
 */
const tradeBack = (env: ApiBindings, permit: Permit, swapped: Swapped) =>
  env.DB.prepare(
    `UPDATE mini_permits SET reserved_for=back.label,updated_at=?6,
       notice_id=CASE id WHEN ?1 THEN notice_id END
     FROM (WITH other AS (SELECT id AS other_id FROM mini_permits
         WHERE user_id=?5 AND state='ready' AND reserved_for=?2 AND expires_at>?6
           AND (id=?3 OR expires_at>=(SELECT expires_at FROM mini_permits WHERE id=?1))
           AND EXISTS(SELECT 1 FROM mini_permits WHERE id=?1 AND state='sending')
         ORDER BY id<>?3, NOT ${SOUND}, expires_at DESC LIMIT 1)
       SELECT ?1 AS back_id, ?2 AS label FROM other UNION ALL SELECT other_id, ?4 FROM other) AS back
     WHERE id=back_id`,
  ).bind(
    permit.id,
    swapped.label,
    swapped.id,
    permit.reserved_for,
    permit.user_id,
    Date.now(),
  );

/**
 * It is no good at all: what it was kept for has a free one instead. Before
 * they trade back, while whatever this notice is to have instead is not
 * free: it is never that one.
 */
const passOn = (env: ApiBindings, permit: Permit, swapped: Swapped) =>
  env.DB.prepare(
    `UPDATE mini_permits SET reserved_for=?2,notice_id=NULL,updated_at=?4
     WHERE id=(SELECT id FROM mini_permits WHERE user_id=?1 AND state='ready' AND reserved_for='any'
       AND expires_at>?3 AND ${SOUND} ORDER BY expires_at LIMIT 1)
       AND EXISTS(SELECT 1 FROM mini_permits WHERE id=?5 AND state='sending')
       AND EXISTS(SELECT 1 FROM mini_permits WHERE user_id=?1 AND state='ready' AND reserved_for=?2 AND expires_at>?4)`,
  ).bind(
    permit.user_id,
    swapped.label,
    permit.expires_at,
    Date.now(),
    permit.id,
  );

export type MiniOutcome =
  | { sent: true; answer: MiniAnswer }
  /** Not known, or not now: the same again later. */
  | { again: true; answer: MiniAnswer }
  /** None fits, or the 社区 took none: the notice's other way. */
  | { sent: false; answer: MiniAnswer | null };

/** Permits tried for one notice when the 社区 will not take one. */
const TRIES = 3;

/**
 * Sends one notice by the mini app, if one of their permits fits it.
 * `last`: no later try, so an answer still lost leaves it to the mail.
 * `heldOnly`: 微通知 was turned off since: only what an earlier try
 * began is seen to its end, as the 社区 may have it already.
 * `practice`: only by one to practise with, which reaches nobody.
 */
export async function sendByMini(
  env: ApiBindings,
  notice: {
    id: string;
    userId: string;
    mini: MiniText;
    last?: boolean;
    heldOnly?: boolean;
    practice?: boolean;
  },
  fetcher: typeof fetch = fetch,
): Promise<MiniOutcome> {
  const { id, userId, mini, practice = false } = notice;
  let answer: MiniAnswer | null = null;
  // Held by an earlier try: that one first. Taken by the 社区 in a run that
  // stopped before it wrote the notice down: done. Given up on without
  // knowing: the mail's from then on, never another permit's.
  const earlier = await env.DB.prepare(
    `SELECT ${PERMIT},state FROM mini_permits WHERE notice_id=?1
        AND (state IN ('sending','used') OR (state='dead' AND substr(last_code,1,${LOST.length})='${LOST}'))
        ${practice ? `AND ${PRACTISING}` : ""}
      ORDER BY CASE state WHEN 'used' THEN 0 WHEN 'dead' THEN 1 ELSE 2 END LIMIT 1`,
  )
    .bind(id)
    .first<Permit & { state: string }>();
  if (earlier?.state === "used")
    return { sent: true, answer: { status: 202, code: null } };
  if (earlier?.state === "dead") return { sent: false, answer: null };
  // Posted, and never heard what of it: only this can already have gone.
  const mayHaveGone = Boolean(earlier?.params) && earlier?.last_code === null;
  // Held and never posted: the one it goes before is marked with the notice,
  // for as long as it is kept for what this one was.
  const before =
    earlier && !mayHaveGone
      ? await env.DB.prepare(
          `SELECT id,reserved_for AS label FROM mini_permits
           WHERE notice_id=? AND state='ready' ORDER BY updated_at DESC LIMIT 1`,
        )
          .bind(id)
          .first<Swapped>()
      : null;
  if (notice.heldOnly && !mayHaveGone) {
    if (earlier)
      await settle(
        env,
        earlier.id,
        "ready",
        earlier.last_code,
        ...(before ? [tradeBack(env, earlier, before)] : []),
      );
    return { sent: false, answer: null };
  }
  let taken: Taken | null = earlier && { permit: earlier, swapped: before };
  const tried: string[] = [];
  while (tried.length < TRIES) {
    taken ??= await takePermit(
      env,
      id,
      userId,
      mini,
      tried,
      !tried.length,
      Date.now(),
      practice,
    );
    if (!taken) break;
    const { permit, swapped } = taken;
    taken = null;
    // Only the first may be one an earlier try posted without an answer.
    const gone = mayHaveGone && !tried.length;
    tried.push(permit.id);
    // Written first: asked again, it must be the same words, and until the
    // answer is written too, it may have gone.
    const payload = permit.params ?? (await payloadOf(env, mini, permit));
    if (!gone)
      await env.DB.prepare(
        "UPDATE mini_permits SET params=?,last_code=NULL WHERE id=?",
      )
        .bind(payload, permit.id)
        .run();
    answer = await postPermit(env, permit, payload, fetcher);
    const means = meaning(answer);
    const code = answer.code ?? `HTTP_${answer.status}`;
    if (means === "taken") {
      await settle(env, permit.id, "used", null);
      return { sent: true, answer };
    }
    console.warn("notice.mini_refused", { id, status: answer.status, code });
    if (gone && means === "bad") {
      // What a token already sent says. One that lapsed meanwhile says it
      // too: not known, and no other permit may say it a second time.
      const sent =
        answer.code === "NOTIFICATION_TOKEN_INVALID" &&
        permit.expires_at > Date.now();
      await settle(
        env,
        permit.id,
        sent ? "used" : "dead",
        sent ? code : `${LOST}${code}`,
      );
      return { sent, answer };
    }
    if (gone || means === "lost") {
      // Whatever it says now, an earlier post of it may have gone.
      if (!notice.last) return { again: true, answer };
      await settle(env, permit.id, "dead", `${LOST}${code}`);
      return { sent: false, answer };
    }
    const back = swapped ? [tradeBack(env, permit, swapped)] : [];
    if (swapped && means === "bad") back.unshift(passOn(env, permit, swapped));
    await settle(
      env,
      permit.id,
      means === "bad" ? "dead" : "ready",
      code,
      ...back,
    );
    if (means === "bad" || means === "odd") continue;
    // Busy, or turned off: no other would go now. A later try takes anew.
    return means === "busy" && !notice.last
      ? { again: true, answer }
      : { sent: false, answer };
  }
  return { sent: false, answer };
}

/** The sweep's turn at the permits: once in this many minutes. */
const SWEEP_MINUTES = 15;
const sweepNow = (now: number) =>
  Math.floor(now / 60_000) % SWEEP_MINUTES === 0;
/** 取消定时 is how a timed 红包 is changed: timed again by then, all stays. */
const RETIME_MS = 3_600_000;

/**
 * 有新红包时通知我 waits as long as there is a 微通知 for it. One in its last
 * day trades places with a free one that lasts longer. With none of those,
 * the wait would end without a word: the soonest is spent on saying so, and
 * it ends. Whoever that is to be said to.
 */
export async function endSquareWaits(env: ApiBindings, now: number) {
  if (!sweepNow(now)) return [];
  const { noticesOn, kinds } = await readMiniSettings(env);
  if (!noticesOn || !kinds.square) return [];
  // One on its way may yet come back: seen to at the next turn.
  const lasting = `EXISTS(SELECT 1 FROM mini_permits l WHERE l.user_id=w.user_id AND l.reserved_for='square'
    AND (l.state='sending' OR l.state='ready' AND l.expires_at>?1+${LAPSING_MS}))`;
  const [, spent] = await env.DB.batch<{ id: string; user_id: string }>([
    env.DB.prepare(
      `UPDATE mini_permits SET reserved_for=swap.label,notice_id=NULL,updated_at=?1 FROM (
         WITH short AS (SELECT id, user_id, ROW_NUMBER() OVER (PARTITION BY user_id ORDER BY expires_at, id) AS turn
             FROM mini_permits WHERE reserved_for='square' AND state='ready'
               AND expires_at>?1 AND expires_at<=?1+${LAPSING_MS}),
           spare AS (SELECT id, user_id, ROW_NUMBER() OVER (PARTITION BY user_id ORDER BY expires_at, id) AS turn
             FROM mini_permits WHERE reserved_for='any' AND state='ready' AND expires_at>?1+${LAPSING_MS}
               AND ${SOUND} AND user_id IN (SELECT user_id FROM short))
         SELECT short.id AS id, 'any' AS label FROM short JOIN spare USING (user_id, turn)
         UNION ALL SELECT spare.id, 'square' FROM short JOIN spare USING (user_id, turn)) AS swap
       WHERE mini_permits.id=swap.id`,
    ).bind(now),
    env.DB.prepare(
      `UPDATE mini_permits SET reserved_for='square:'||id,notice_id=NULL,updated_at=?1 WHERE id IN (
         SELECT id FROM (
           SELECT p.id, ROW_NUMBER() OVER (PARTITION BY p.user_id ORDER BY p.expires_at, p.id) AS turn
           FROM square_watchers w JOIN mini_permits p ON p.user_id=w.user_id
           WHERE w.mail=0 AND NOT ${lasting}
             AND p.reserved_for='square' AND p.state='ready' AND p.expires_at>?1+${TIME_TO_ASK_MS})
         WHERE turn=1) RETURNING id,user_id`,
    ).bind(now),
    env.DB.prepare(
      `DELETE FROM square_watchers AS w WHERE w.mail=0 AND NOT ${lasting}`,
    ).bind(now),
  ]);
  return (spent?.results ?? []).map((row) => ({
    userId: row.user_id,
    permitId: row.id,
  }));
}

/**
 * How many kept for 判定器 go back at a time: a 红包 may have had 500 people
 * set aside a few each, and they may want them for the next one. At 120
 * each it takes three hours.
 */
const JUDGE_SWEEP = 5_000;

/** Spent on a 广场's 红包 ten minutes ago, and no notice of it was written. */
const UNTOLD = `p.reserved_for>='square:' AND p.reserved_for<'square;'
  AND p.state='ready' AND p.expires_at>?1 AND p.updated_at<?2
  AND NOT EXISTS(SELECT 1 FROM notifications n WHERE n.dedupe_key='square_watch:'||substr(p.reserved_for,8)||':'||p.user_id)`;

/**
 * Permits a month past their time go. One held for a notice that ended
 * another way is let go of, unless it may have gone. One kept for what will
 * not come any more (its 红包 was deleted, not timed again, or put off until
 * after it lapses; it was drawn; its reminder is gone; its 红包 is over, or
 * for them) is good for anything else, and whoever is left with none for a
 * reminder waits no more.
 */
export async function sweepPermits(env: ApiBindings, now: number) {
  if (!sweepNow(now)) return;
  await env.DB.batch([
    env.DB.prepare(
      "DELETE FROM mini_permits WHERE id IN (SELECT id FROM mini_permits WHERE expires_at<? LIMIT 500)",
    ).bind(now - 30 * 86_400_000),
    env.DB.prepare(
      `UPDATE mini_permits SET updated_at=?1,
        state=CASE WHEN params IS NULL OR last_code IS NOT NULL THEN 'ready' ELSE 'dead' END,
        notice_id=CASE WHEN params IS NULL OR last_code IS NOT NULL THEN NULL ELSE notice_id END,
        params=CASE WHEN last_code IS NOT NULL THEN NULL ELSE params END
       WHERE id IN (
        SELECT p.id FROM mini_permits p WHERE p.state='sending' AND p.updated_at<?2
          AND NOT EXISTS(SELECT 1 FROM notifications n WHERE n.id=p.notice_id AND n.status='queued')
        LIMIT 500)`,
    ).bind(now, now - 600_000),
    env.DB.prepare(
      `UPDATE mini_permits SET reserved_for='any',notice_id=NULL,updated_at=?1 WHERE id IN (
        SELECT p.id FROM mini_permits p LEFT JOIN activities a ON a.id=substr(p.reserved_for,9)
        WHERE p.reserved_for>='opening:' AND p.reserved_for<'opening;'
          AND p.state='ready' AND p.expires_at>?1 AND p.created_at<?2
          AND (a.id IS NULL OR a.deleted_at IS NOT NULL
            OR (a.opened_at IS NULL AND a.scheduled_open_at IS NULL AND a.updated_at<?3)
            OR (a.opened_at IS NULL AND a.scheduled_open_at>=p.expires_at)
            OR NOT EXISTS(SELECT 1 FROM opening_watchers w
              WHERE w.user_id=p.user_id AND w.activity_id=substr(p.reserved_for,9)))
          AND NOT EXISTS(SELECT 1 FROM notifications n
            WHERE n.dedupe_key='opening_watch:'||substr(p.reserved_for,9)||':'||p.user_id AND n.status='queued')
        LIMIT 500)`,
    ).bind(now, now - 60_000, now - RETIME_MS),
    env.DB.prepare(
      `UPDATE mini_permits SET reserved_for='any',notice_id=NULL,updated_at=?1 WHERE id IN (
        SELECT p.id FROM mini_permits p LEFT JOIN activities a ON a.id=substr(p.reserved_for,6)
        WHERE p.reserved_for>='draw:' AND p.reserved_for<'draw;'
          AND p.state='ready' AND p.expires_at>?1
          AND (a.id IS NULL OR a.deleted_at IS NOT NULL OR a.draw_state IN ('completed','empty'))
        LIMIT 500)`,
    ).bind(now),
    // What a 判定器 says at its times (docs/judge-wake-design.md §4): kept
    // until the last of it is written (notified_at) and out. Paused or
    // stopped, or with no time left to come, it says nothing more; nor to
    // one settled, or told so with no reminder turned on. With hooks anything may still have it say
    // something until the end, unless it is stopped (judge-hooks §7), and
    // so may onHongbaoEnd past it, until it has run (§8).
    // `+`: by each one's keys, not every queued notice for each permit.
    env.DB.prepare(
      `UPDATE mini_permits SET reserved_for='any',notice_id=NULL,updated_at=?1 WHERE id IN (
        SELECT p.id FROM mini_permits p LEFT JOIN activities a ON a.id=substr(p.reserved_for,7)
        WHERE p.reserved_for>='judge:' AND p.reserved_for<'judge;'
          AND p.state='ready' AND p.expires_at>?1
          AND (a.id IS NULL OR a.deleted_at IS NOT NULL
            OR (a.ended_at IS NOT NULL AND NOT EXISTS(SELECT 1 FROM activity_code c
              WHERE c.activity_id=a.id AND ${endWaitsSql("a", "c", "?1")}))
            OR EXISTS(SELECT 1 FROM code_judge_people j
              WHERE j.activity_id=a.id AND j.user_id=p.user_id AND j.settled_at IS NOT NULL)
            OR (${toldLast("a.id", "p.user_id")}
              AND NOT EXISTS(SELECT 1 FROM judge_timers t WHERE t.activity_id=a.id AND t.user_id=p.user_id
                AND t.kind='reminder' AND t.enabled=1))
            OR EXISTS(SELECT 1 FROM activity_code c WHERE c.activity_id=a.id
              AND (c.stopped_at IS NOT NULL
                OR (c.hooks IS NULL AND (c.paused_at IS NOT NULL
                  OR (EXISTS(SELECT 1 FROM judge_wakes w WHERE w.activity_id=a.id)
                    AND NOT EXISTS(SELECT 1 FROM judge_wakes w
                      WHERE w.activity_id=a.id AND w.ran_at IS NULL AND w.failure IS NULL)))))))
          AND NOT EXISTS(SELECT 1 FROM judge_wakes w
            WHERE w.activity_id=a.id AND w.ran_at IS NOT NULL AND w.notified_at IS NULL)
          AND NOT EXISTS(SELECT 1 FROM judge_notices_due d WHERE d.activity_id=a.id)
          AND NOT EXISTS(SELECT 1 FROM notifications n
            WHERE n.dedupe_key>=p.reserved_for||':'||p.user_id||':' AND n.dedupe_key<p.reserved_for||':'||p.user_id||';'
              AND +n.status='queued')
        LIMIT ${JUDGE_SWEEP})`,
    ).bind(now),
    env.DB.prepare(
      `UPDATE mini_permits SET reserved_for='any',notice_id=NULL,updated_at=?1 WHERE id IN (
        SELECT p.id FROM mini_permits p WHERE p.reserved_for='square' AND p.state='ready'
          AND p.expires_at>?1 AND p.created_at<?2
          AND NOT EXISTS(SELECT 1 FROM square_watchers w WHERE w.user_id=p.user_id)
        LIMIT 500)`,
    ).bind(now, now - 60_000),
    // Spent on a 红包 in 红包广场 (spendSquare) whose notice was never
    // written: they wait on for the next, with what was to be spent.
    env.DB.prepare(
      `INSERT OR IGNORE INTO square_watchers (user_id,created_at,mail)
       SELECT p.user_id,?1,0 FROM mini_permits p WHERE ${UNTOLD}`,
    ).bind(now, now - 600_000),
    env.DB.prepare(
      `UPDATE mini_permits SET reserved_for='square',updated_at=?1 WHERE id IN (
        SELECT p.id FROM mini_permits p WHERE ${UNTOLD})`,
    ).bind(now, now - 600_000),
    // Spent on one, and its notice did without.
    env.DB.prepare(
      `UPDATE mini_permits SET reserved_for='any',notice_id=NULL,updated_at=?1 WHERE id IN (
        SELECT p.id FROM mini_permits p WHERE p.reserved_for>='square:' AND p.reserved_for<'square;'
          AND p.state='ready' AND p.expires_at>?1 AND p.updated_at<?2
          AND NOT EXISTS(SELECT 1 FROM notifications n
            WHERE n.dedupe_key='square_watch:'||substr(p.reserved_for,8)||':'||p.user_id AND n.status='queued')
        LIMIT 500)`,
    ).bind(now, now - 600_000),
    env.DB.prepare(
      `DELETE FROM opening_watchers WHERE mail=0 AND NOT EXISTS(SELECT 1 FROM mini_permits p
        WHERE p.user_id=opening_watchers.user_id AND p.reserved_for='opening:'||opening_watchers.activity_id
          AND p.state='ready' AND p.expires_at>?)`,
    ).bind(now),
    env.DB.prepare(
      `DELETE FROM square_watchers WHERE mail=0 AND NOT EXISTS(SELECT 1 FROM mini_permits p
        WHERE p.user_id=square_watchers.user_id AND p.reserved_for='square'
          AND p.state IN ('ready','sending') AND p.expires_at>?)`,
    ).bind(now),
  ]);
}
