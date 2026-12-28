// 微通知 (docs/mini-app-design.md §11): the 社区 sends one private message
// for the mini app each time someone agrees there. What they agreed to is a
// permit (1 条): kept sealed here, free (可用) or set aside for one thing
// (已预留), and spent by the outbox (outbox.ts) before any mail. The two
// reminders people ask for (开放时通知我, 有新红包时通知我) set one aside as
// they are asked for and go no other way; the other kinds fall back on mail.
// The 站长 turns all of it on, kind by kind, and writes the app's 公告
// (网站管理 → 设置).

import {
  FORUM_ORIGIN,
  MINI_NOTICE_KINDS,
  MINI_NOTICE_TEMPLATE,
  MINI_PERMIT_MAX,
  type MiniBoardEntry,
  type MiniBoardItem,
  type MiniBoardPlace,
  type MiniNoticeAsk,
  type MiniNoticeKind,
  type MiniNotices,
  type MiniPermitCount,
  type MiniPermitInput,
  type MiniPool,
  type MiniReservedFor,
  type MiniSettings,
  miniPermitForKey,
  miniVersionAtLeast,
} from "@hb/contracts";
import { ActivityError } from "../activities/errors";
import type { ApiBindings } from "../env";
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

/**
 * One condition on `p`, for every count of someone's 微通知 (`?1` them, `?2`
 * now): not lapsed, not a free one about to, and not spent already
 * ("square:<红包>": on its way out).
 */
const COUNTED = `p.user_id=?1 AND p.state='ready' AND p.expires_at>?2
  AND (p.reserved_for<>'any' OR p.expires_at>?2+${LAPSING_MS})
  AND substr(p.reserved_for,1,7)<>'square:'`;

/** The 社区 found nothing wrong with it when it last had it. */
const SOUND = `COALESCE(last_code IN ('NOTIFICATIONS_DISABLED','NOTIFICATIONS_UNAVAILABLE','HTTP_429'),1)`;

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

/** How many are set aside for this, and how many 可用 last past `until`. */
export async function setAside(
  env: ApiBindings,
  userId: string,
  label: string,
  until: number,
  now = Date.now(),
) {
  const row = await env.DB.prepare(
    `SELECT COALESCE(SUM(p.reserved_for=?3),0) AS reserved,
      COALESCE(SUM(p.reserved_for='any'),0) AS free,
      COALESCE(SUM(p.reserved_for='any' AND p.expires_at>?4),0) AS fit
     FROM mini_permits p WHERE ${COUNTED}`,
  )
    .bind(userId, now, label, until)
    .first<{ reserved: number; free: number; fit: number }>();
  return row ?? { reserved: 0, free: 0, fit: 0 };
}

/**
 * 预留: `count` of theirs set aside for this in all, the soonest to lapse
 * first (one the 社区 would not take, last), of those that last past `until`. All that are missing or none: one
 * statement counts and takes, so two at once never take one twice.
 */
export const reservePermits = (
  env: ApiBindings,
  userId: string,
  label: string,
  count: number,
  until: number,
  now = Date.now(),
) =>
  env.DB.prepare(
    `WITH counted AS (SELECT p.id, p.reserved_for, p.expires_at, p.last_code FROM mini_permits p WHERE ${COUNTED}),
      need AS (SELECT MAX(0,?4-(SELECT COUNT(*) FROM counted WHERE reserved_for=?3)) AS n),
      fit AS (SELECT id, ROW_NUMBER() OVER (ORDER BY NOT ${SOUND}, expires_at, id) AS turn
        FROM counted WHERE reserved_for='any' AND expires_at>?5)
     UPDATE mini_permits SET reserved_for=?3, updated_at=?2
     WHERE id IN (SELECT id FROM fit, need WHERE fit.turn<=need.n AND (SELECT COUNT(*) FROM fit)>=need.n)`,
  ).bind(userId, now, label, count, until);

/** 取消预留: what was set aside for this is good for anything again. */
export const releasePermits = (
  env: ApiBindings,
  userId: string,
  label: string,
) =>
  env.DB.prepare(
    "UPDATE mini_permits SET reserved_for='any', updated_at=? WHERE user_id=? AND reserved_for=? AND state='ready'",
  ).bind(Date.now(), userId, label);

/** Whether one would tell this: set aside for it, or good for anything. */
async function hasPermitFor(
  env: ApiBindings,
  userId: string,
  label: string,
  now = Date.now(),
) {
  const row = await env.DB.prepare(
    "SELECT 1 AS yes FROM mini_permits WHERE user_id=? AND state='ready' AND expires_at>? AND reserved_for IN (?,'any') LIMIT 1",
  )
    .bind(userId, now, label)
    .first();
  return row !== null;
}

/** A draw is out: what was kept for its result is good for anything else. */
export const releaseDraw = (env: ApiBindings, activityId: string) =>
  env.DB.prepare(
    "UPDATE mini_permits SET reserved_for='any', updated_at=? WHERE reserved_for=? AND state='ready'",
  )
    .bind(Date.now(), `draw:${activityId}`)
    .run();

type AskedActivity = {
  id: string;
  authorId: string;
  openedAt: number | null;
  scheduledOpenAt: number | null;
  drawState: string | null;
};

/**
 * What the page they are on could tell them later, and what is set aside:
 * every word of it is 红包站's, so a released version shows it as it is.
 */
export async function miniNoticesOf(
  env: ApiBindings,
  settings: MiniSettings,
  userId: string | null,
  place: MiniBoardPlace,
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
  if (
    place === "home" &&
    settings.kinds.square &&
    count.ready < MINI_PERMIT_LIMIT
  ) {
    // Pressed again, one more: each new 红包 uses one.
    const kept = await reserved("square");
    say({
      for: { kind: "square" },
      reason: "红包广场有新红包时通知你",
      title: `红包广场有新红包时通知你${kept ? `（已预留 ${kept} 条）` : ""}`,
      button: "增加 1 条",
      done: "",
      on: false,
    });
  }
  if (
    place === "home" &&
    count.free < MINI_PERMIT_MAX &&
    count.ready < MINI_PERMIT_LIMIT
  )
    say({
      for: { kind: "any" },
      reason: "你等的红包开放、参加的开奖中奖时通知你",
      title: `可用的微通知（${count.free} 条）`,
      button: "增加 1 条",
      done: "",
      on: false,
    });
  if (place === "hongbao" && activity && activity.authorId !== userId) {
    const id = activity.id;
    if (
      settings.kinds.opening &&
      activity.openedAt === null &&
      activity.scheduledOpenAt !== null
    )
      say({
        for: { kind: "opening", id },
        reason: "这个红包开放时通知你",
        title: "红包开放时通知你",
        button: "开放时通知我",
        done: "已预留 1 条微通知，开放时私信你",
        on: (await reserved(`opening:${id}`)) > 0,
      });
    if (
      settings.kinds.draw &&
      userId &&
      activity.drawState !== null &&
      activity.drawState !== "completed" &&
      activity.drawState !== "empty" &&
      (await env.DB.prepare(
        // Not to one who turned 限时开奖中了 off on 红包站: it would not go.
        `SELECT 1 FROM activity_registrations WHERE activity_id=?1 AND user_id=?2
          AND NOT EXISTS(SELECT 1 FROM notification_settings
            WHERE user_id=?2 AND category='draw_won' AND enabled=0)`,
      )
        .bind(id, userId)
        .first())
    )
      say({
        for: { kind: "draw", id },
        reason: "这个红包开奖后，中奖了就告诉你",
        title: "中奖了就私信你",
        button: "中奖了告诉我",
        done: "中奖了会用微通知私信你",
        on: await hasPermitFor(env, userId, `draw:${id}`),
      });
  }
  return { ...count, asks };
}

const aad = (userId: string) => `mini-permit:${userId}`;

/** Longer than the 社区 gives (30 days): a date past this is cut to it. */
const PERMIT_MS = 31 * 86_400_000;

/**
 * The most one may keep, whatever for; of the free ones, MINI_PERMIT_MAX.
 */
const MINI_PERMIT_LIMIT = 2 * MINI_PERMIT_MAX;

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
  const reservedFor = miniPermitForKey(input.for);
  const { ready, free } = await permitCount(env, userId, now);
  if (ready >= MINI_PERMIT_LIMIT)
    throw new ActivityError(
      409,
      "PERMITS_FULL",
      `最多有 ${MINI_PERMIT_LIMIT} 条微通知，用掉一些再增加。`,
    );
  if (input.for.kind === "any" && free >= MINI_PERMIT_MAX)
    throw new ActivityError(
      409,
      "PERMITS_FULL",
      `最多有 ${MINI_PERMIT_MAX} 条可用的微通知，用掉一些再增加。`,
    );
  const statements: D1PreparedStatement[] = [
    env.DB.prepare(
      `INSERT INTO mini_permits (id,user_id,token_hash,token_ciphertext,delivery_url,template,reserved_for,state,created_at,expires_at,updated_at)
       VALUES (?,?,?,?,?,?,?,'ready',?,?,?) ON CONFLICT(token_hash) DO NOTHING`,
    ).bind(
      `mp_${crypto.randomUUID()}`,
      userId,
      await sha256Hex(input.token),
      await encryptString(input.token, env, aad(userId)),
      url.href,
      input.template,
      reservedFor,
      now,
      Math.min(input.expiresAt, now + PERMIT_MS),
      now,
    ),
  ];
  // The same wish the button on 红包站 writes: it makes the notice.
  if (input.for.kind === "square")
    statements.push(watchSquare(env, userId, now));
  if (input.for.kind === "opening")
    statements.push(watchOpening(env, userId, input.for.id.toLowerCase(), now));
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
  const [spent, gone] = await env.DB.batch<{ user_id: string; mail?: number }>([
    env.DB.prepare(
      `UPDATE mini_permits SET reserved_for='square:'||?1, updated_at=?2 WHERE id IN (
        SELECT id FROM (
          SELECT p.id, ROW_NUMBER() OVER (PARTITION BY p.user_id ORDER BY NOT ${SOUND}, p.expires_at, p.id) AS turn
          FROM mini_permits p WHERE p.user_id IN (SELECT value FROM json_each(?3))
            AND p.reserved_for='square' AND p.state='ready' AND p.expires_at>?4)
        WHERE turn=1) RETURNING user_id`,
    ).bind(activityId, now, ids, now + TIME_TO_ASK_MS),
    env.DB.prepare(
      `DELETE FROM square_watchers WHERE user_id IN (SELECT value FROM json_each(?1))
        AND (mail=1 OR NOT EXISTS(SELECT 1 FROM mini_permits p WHERE p.user_id=square_watchers.user_id
          AND p.reserved_for='square' AND p.state IN ('ready','sending') AND p.expires_at>?2))
       RETURNING user_id, mail`,
    ).bind(ids, now + TIME_TO_ASK_MS),
  ]);
  const left = new Map(gone?.results.map((row) => [row.user_id, row.mail]));
  const told = new Set(spent?.results.map((row) => row.user_id));
  for (const [userId, mail] of left) if (mail) told.add(userId);
  return [...told].map((userId) => ({
    userId,
    /** By mail if need be. */
    mail: left.get(userId) === 1,
    /** Theirs is off now, until they ask again. */
    last: left.has(userId),
  }));
}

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

/**
 * The words as the template takes them, and how many are left after this
 * one: with the one it stands in for, if it does.
 */
async function payloadOf(
  env: ApiBindings,
  mini: MiniText,
  permit: Permit,
  standsFor: Permit | undefined,
) {
  const lines = [mini.text];
  if (!mini.permitId) {
    const now = Date.now();
    const { ready } = await permitCount(env, permit.user_id, now);
    const counted =
      standsFor &&
      (permit.reserved_for !== "any" ||
        standsFor.expires_at > now + LAPSING_MS);
    const left = ready + Number(Boolean(counted));
    // The one spent on this 红包 (spendSquare) was no good, and this takes the
    // last kept for the ones after it.
    if (
      (standsFor ?? permit).reserved_for === "square" &&
      !(await setAside(env, permit.user_id, "square", now, now)).reserved
    )
      lines.push(SQUARE_USED_UP);
    lines.push(
      `已使用 1 条微通知，剩余 ${left} 条${left ? "。" : "，打开小程序可以增加。"}`,
    );
  }
  return JSON.stringify({
    params: { title: mini.title, text: lines.join("\n\n") },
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

/** Left at least this long, a permit outlasts the tries after a lost one. */
export const TIME_TO_ASK_MS = 10 * 60_000;

/** The tries of a notice that is never mailed take this long in all. */
const ASKING_MS = 90 * 60_000;

/**
 * The permits to try next, held for this notice, soonest to lapse first. One
 * that fits it: kept for it, or good for anything, or, for a 红包 in the
 * 广场, kept for the ones after it; those the 社区 would not take before,
 * last. At first (`standIn`) the soonest to lapse of all they have goes
 * before it, whatever that was kept for: sent, the one that fits takes its
 * place there (spent), which so keeps as many; refused, that one is next.
 */
async function takePermits(
  env: ApiBindings,
  noticeId: string,
  userId: string,
  mini: MiniText,
  tried: string[],
  standIn: boolean,
  now: number,
) {
  const own = mini.reservedFor ?? "any";
  const usable = `user_id=?1 AND state='ready' AND expires_at>?2
    AND id NOT IN (SELECT value FROM json_each(?3))`;
  const { results } = await env.DB.prepare(
    `WITH fit AS (SELECT id AS fit_id, expires_at AS fit_until, ${SOUND} AS fit_sound
        FROM mini_permits WHERE ${usable}
        AND (CASE WHEN ?4 IS NULL THEN reserved_for IN (?5,?6,'any') ELSE id=?4 END)
        ORDER BY reserved_for<>?5, NOT ${SOUND}, reserved_for<>'any', expires_at LIMIT 1),
      stand AS (SELECT id FROM mini_permits, fit
        WHERE ?7 AND ${usable} AND expires_at<fit_until AND expires_at>?9+${ASKING_MS}
          AND substr(reserved_for,1,7)<>'square:'
          AND ${SOUND} AND (fit_sound OR reserved_for='any')
        ORDER BY expires_at LIMIT 1)
     UPDATE mini_permits SET state='sending',notice_id=?8,updated_at=?9
     WHERE id IN (SELECT fit_id FROM fit UNION ALL SELECT id FROM stand)
     RETURNING ${PERMIT}`,
  )
    .bind(
      userId,
      mini.permitId ? now : now + TIME_TO_ASK_MS,
      JSON.stringify(tried),
      mini.permitId ?? null,
      own,
      own.startsWith("square:") ? "square" : own,
      Number(standIn && !mini.permitId),
      noticeId,
      now,
    )
    .all<Permit>();
  return results.sort((one, other) => one.expires_at - other.expires_at);
}

/** Those held for this notice and not sent are as they were. */
const letGo = (env: ApiBindings, noticeId: string) =>
  env.DB.prepare(
    `UPDATE mini_permits SET state='ready',params=NULL,notice_id=NULL,updated_at=?
     WHERE notice_id=? AND state='sending'`,
  )
    .bind(Date.now(), noticeId)
    .run();

/** This one went, or may have: the one it stood in for takes its place. */
const spent = (env: ApiBindings, noticeId: string, permitId: string) =>
  env.DB.prepare(
    `UPDATE mini_permits SET state='ready',notice_id=NULL,updated_at=?1,
      reserved_for=(SELECT reserved_for FROM mini_permits WHERE id=?3)
     WHERE notice_id=?2 AND state='sending' AND id<>?3`,
  ).bind(Date.now(), noticeId, permitId);

/** This one is no good: what it was kept for has a free one instead. */
const passOn = (env: ApiBindings, permit: Permit) =>
  env.DB.prepare(
    `UPDATE mini_permits SET reserved_for=?2,updated_at=?4
     WHERE id=(SELECT id FROM mini_permits WHERE user_id=?1 AND state='ready' AND reserved_for='any'
       AND expires_at>?3 AND ${SOUND} ORDER BY expires_at LIMIT 1)
       AND EXISTS(SELECT 1 FROM mini_permits WHERE id=?5 AND state='sending')`,
  ).bind(
    permit.user_id,
    permit.reserved_for,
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
 */
export async function sendByMini(
  env: ApiBindings,
  notice: {
    id: string;
    userId: string;
    mini: MiniText;
    last?: boolean;
    heldOnly?: boolean;
  },
  fetcher: typeof fetch = fetch,
): Promise<MiniOutcome> {
  const { id, userId, mini } = notice;
  let answer: MiniAnswer | null = null;
  // Held by an earlier try: those first, the one posted before the one it
  // stands in for. Taken by the 社区 in a run that stopped before it wrote
  // the notice down: done. Given up on without knowing: the mail's from then
  // on, never another permit's.
  const { results: earlier } = await env.DB.prepare(
    `SELECT ${PERMIT},state FROM mini_permits WHERE notice_id=?1
        AND (state IN ('sending','used') OR (state='dead' AND substr(last_code,1,${LOST.length})='${LOST}'))
      ORDER BY CASE state WHEN 'used' THEN 0 WHEN 'dead' THEN 1 ELSE 2 END, params IS NULL, expires_at`,
  )
    .bind(id)
    .all<Permit & { state: string }>();
  const first = earlier[0];
  if (first?.state === "used")
    return { sent: true, answer: { status: 202, code: null } };
  if (first?.state === "dead") return { sent: false, answer: null };
  // Posted, and never heard what of it: only this can already have gone.
  const mayHaveGone = Boolean(first?.params) && first?.last_code === null;
  if (notice.heldOnly && !mayHaveGone) {
    if (first) await letGo(env, id);
    return { sent: false, answer: null };
  }
  let held: Permit[] = earlier;
  const tried: string[] = [];
  while (tried.length < TRIES) {
    if (!held.length)
      held = await takePermits(
        env,
        id,
        userId,
        mini,
        tried,
        !tried.length,
        Date.now(),
      );
    const permit = held.shift();
    if (!permit) break;
    // Only the first may be one an earlier try posted without an answer.
    const gone = mayHaveGone && !tried.length;
    tried.push(permit.id);
    // Written first: asked again, it must be the same words, and until the
    // answer is written too, it may have gone.
    const payload =
      permit.params ?? (await payloadOf(env, mini, permit, held[0]));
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
      await settle(env, permit.id, "used", null, spent(env, id, permit.id));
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
        spent(env, id, permit.id),
      );
      return { sent, answer };
    }
    if (gone || means === "lost") {
      // Whatever it says now, an earlier post of it may have gone.
      const over = spent(env, id, permit.id);
      if (notice.last)
        await settle(env, permit.id, "dead", `${LOST}${code}`, over);
      else await over.run();
      return notice.last ? { sent: false, answer } : { again: true, answer };
    }
    if (means === "bad") {
      const over =
        held.length && permit.reserved_for !== "any"
          ? [passOn(env, permit)]
          : [];
      await settle(env, permit.id, "dead", code, ...over);
      continue;
    }
    await settle(env, permit.id, "ready", code);
    if (means === "odd") continue;
    // Busy, or turned off: no other would go now. A later try takes anew.
    await letGo(env, id);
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
  const lasting = `EXISTS(SELECT 1 FROM mini_permits l WHERE l.user_id=w.user_id
    AND l.reserved_for='square' AND l.state='ready' AND l.expires_at>?1+${LAPSING_MS})`;
  const [, spent] = await env.DB.batch<{ id: string; user_id: string }>([
    env.DB.prepare(
      `UPDATE mini_permits SET reserved_for=swap.label,updated_at=?1 FROM (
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
      `UPDATE mini_permits SET reserved_for='square:'||id,updated_at=?1 WHERE id IN (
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
 * Permits a month past their time go. One held for a notice that ended
 * another way is let go of, unless it may have gone. One kept for what will
 * not come any more (its 红包 was deleted, not timed again, or put off until
 * after it lapses; it was drawn; its reminder is gone) is good for anything
 * else, and whoever is left with none for a reminder waits no more.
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
      `UPDATE mini_permits SET reserved_for='any',updated_at=?1 WHERE id IN (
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
      `UPDATE mini_permits SET reserved_for='any',updated_at=?1 WHERE id IN (
        SELECT p.id FROM mini_permits p LEFT JOIN activities a ON a.id=substr(p.reserved_for,6)
        WHERE p.reserved_for>='draw:' AND p.reserved_for<'draw;'
          AND p.state='ready' AND p.expires_at>?1
          AND (a.id IS NULL OR a.deleted_at IS NOT NULL OR a.draw_state IN ('completed','empty'))
        LIMIT 500)`,
    ).bind(now),
    env.DB.prepare(
      `UPDATE mini_permits SET reserved_for='any',updated_at=?1 WHERE id IN (
        SELECT p.id FROM mini_permits p WHERE p.reserved_for='square' AND p.state='ready'
          AND p.expires_at>?1 AND p.created_at<?2
          AND NOT EXISTS(SELECT 1 FROM square_watchers w WHERE w.user_id=p.user_id)
        LIMIT 500)`,
    ).bind(now, now - 60_000),
    // Spent on a 红包 in 红包广场 (spendSquare), and its notice did without.
    env.DB.prepare(
      `UPDATE mini_permits SET reserved_for='any',updated_at=?1 WHERE id IN (
        SELECT p.id FROM mini_permits p WHERE p.reserved_for>='square:' AND p.reserved_for<'square;'
          AND p.state='ready' AND p.expires_at>?1 AND p.updated_at<?2
          AND NOT EXISTS(SELECT 1 FROM notifications n
            WHERE n.dedupe_key='square_watch:'||substr(p.reserved_for,8)||':'||p.user_id AND n.status='queued')
        LIMIT 500)`,
    ).bind(now, now - 600_000),
    env.DB.prepare(
      `DELETE FROM opening_watchers WHERE mail=0 AND NOT EXISTS(SELECT 1 FROM mini_permits p
        WHERE p.user_id=opening_watchers.user_id AND p.reserved_for='opening:'||opening_watchers.activity_id
          AND p.state IN ('ready','sending') AND p.expires_at>?)`,
    ).bind(now),
    env.DB.prepare(
      `DELETE FROM square_watchers WHERE mail=0 AND NOT EXISTS(SELECT 1 FROM mini_permits p
        WHERE p.user_id=square_watchers.user_id AND p.reserved_for='square' AND p.state IN ('ready','sending') AND p.expires_at>?)`,
    ).bind(now),
  ]);
}
