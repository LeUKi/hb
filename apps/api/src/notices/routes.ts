// 私信通知's pages (docs/notification-design.md §4): someone's switches and
// what was sent to them, their 微通知, the two reminders that go by those
// alone (开放时通知我 on a timed 红包, 红包广场's 有新红包时通知我), and the
// 站长's count.

import {
  formatCount,
  isNoticeCategory,
  judgeNoticesInputSchema,
  MINI_NOTICE_KINDS,
  type MiniNoticeKind,
  type MiniSettings,
  miniPermitForKey,
  NOTICE_CATEGORIES,
  NOTICE_CLOUDFLARE_CAP_MAX,
  NOTICE_LINUX_DO_CAP_MAX,
  type NoticeAvailability,
  type NoticeCategory,
  type NoticePace,
  type NoticeRecent,
  type NoticeSettingsView,
  type OpeningWatchView,
  openingWatchInputSchema,
  releaseNoticesSchema,
  reminderInputSchema,
  type SquareWatchView,
  squareWatchInputSchema,
  updateMiniSettingsSchema,
  updateNoticePaceSchema,
} from "@hb/contracts";
import { Hono } from "hono";
import { ActivityError } from "../activities/errors";
import { findActivity } from "../activities/storage";
import { isAdministrator } from "../admin/authorization";
import { saveKeptSettings } from "../admin/setting-changes";
import {
  getOptionalSession,
  requireAdmin,
  requireAdminMutation,
  requireAuth,
  requireProtectedMutation,
} from "../auth/session";
import type { ApiBindings, ApiContext } from "../env";
import { activityObject } from "../runtime/objects";
import { judgeNoticesOf } from "./judge";
import {
  LAPSING_MS,
  OPENING_ROOM_MS,
  poolOf,
  readMiniSettings,
  releasedOf,
  releasePermits,
  reservePermits,
  setAside,
  watchOpening,
  watchSquare,
} from "./mini";
import { noticeAdminStats, readNoticePace } from "./outbox";
import {
  myReminders,
  reminderOffStatement,
  remindersOf,
  turnReminder,
} from "./reminders";

const RECENT_MS = 30 * 86_400_000;

type Reachable = {
  provider: string;
  external_id: string;
  has_email: number;
};

/** Whether a 私信通知 can reach this account at all. */
export function availabilityOf(
  env: ApiBindings,
  user: Reachable | null,
): NoticeAvailability {
  if (!user) return "no_email";
  if (isAdministrator(env, user.provider, user.external_id)) return "owner";
  return user.has_email ? "ok" : "no_email";
}

export async function noticeSettingsOf(
  env: ApiBindings,
  userId: string,
  now = Date.now(),
): Promise<NoticeSettingsView> {
  const miniOn = (await readMiniSettings(env)).noticesOn;
  const [mini, reminders] = miniOn
    ? await Promise.all([
        poolOf(env, userId, now),
        myReminders(env, userId, now),
      ])
    : [null, []];
  const [user, settings, recent, groups] = await env.DB.batch([
    env.DB.prepare(
      "SELECT provider, external_id, email_ciphertext IS NOT NULL AS has_email FROM users WHERE id=?",
    ).bind(userId),
    env.DB.prepare(
      "SELECT category, enabled FROM notification_settings WHERE user_id=?",
    ).bind(userId),
    env.DB.prepare(
      `SELECT id, subject, status, created_at, sent_at FROM notifications
       WHERE user_id=? AND created_at>=? AND status IN ('queued','sent','failed')
       ORDER BY created_at DESC LIMIT 50`,
    ).bind(userId, now - RECENT_MS),
    env.DB.prepare(
      `SELECT EXISTS(SELECT 1 FROM judges WHERE author_id=?1) AS judge,
        EXISTS(SELECT 1 FROM points_systems WHERE owner_id=?1) AS points`,
    ).bind(userId),
  ]);
  const switches = Object.fromEntries(
    NOTICE_CATEGORIES.map((category) => [category, true]),
  ) as Record<NoticeCategory, boolean>;
  for (const row of (settings?.results ?? []) as {
    category: string;
    enabled: number;
  }[])
    if (isNoticeCategory(row.category))
      switches[row.category] = row.enabled === 1;
  const seen = groups?.results?.[0] as
    | { judge: number; points: number }
    | undefined;
  return {
    availability: availabilityOf(
      env,
      (user?.results?.[0] as Reachable | undefined) ?? null,
    ),
    switches,
    mini,
    reminders,
    groups: { judge: Boolean(seen?.judge), points: Boolean(seen?.points) },
    recent: (
      (recent?.results ?? []) as {
        id: string;
        subject: string;
        status: NoticeRecent["status"];
        created_at: number;
        sent_at: number | null;
      }[]
    ).map((row) => ({
      id: row.id,
      subject: row.subject,
      status: row.status,
      createdAt: new Date(row.created_at).toISOString(),
      sentAt: row.sent_at === null ? null : new Date(row.sent_at).toISOString(),
    })),
  };
}

/** Whether 微通知 tells of this kind now. */
async function toldByMini(env: ApiBindings, kind: MiniNoticeKind) {
  const settings = await readMiniSettings(env);
  return settings.noticesOn && settings.kinds[kind];
}

type TimedActivity = {
  id: string;
  authorId: string;
  openedAt: number | null;
  scheduledOpenAt: number | null;
};

/**
 * 开放时通知我 as a timed 红包's page shows it: to a signed-in viewer other
 * than its sender, while 微通知 tells of it, or the mail does (set before
 * 微通知). With it off, what is set aside shows on /notifications alone.
 */
export async function openingWatchOf(
  env: ApiBindings,
  activity: TimedActivity,
  viewerId: string | undefined,
): Promise<OpeningWatchView["openingWatch"]> {
  if (
    !viewerId ||
    viewerId === activity.authorId ||
    activity.openedAt !== null ||
    activity.scheduledOpenAt === null
  )
    return null;
  const [on, row, { reserved, free, fit }] = await Promise.all([
    toldByMini(env, "opening"),
    env.DB.prepare(
      "SELECT mail FROM opening_watchers WHERE activity_id=? AND user_id=?",
    )
      .bind(activity.id, viewerId)
      .first<{ mail: number }>(),
    setAside(
      env,
      viewerId,
      `opening:${activity.id}`,
      activity.scheduledOpenAt + OPENING_ROOM_MS,
    ),
  ]);
  const watching = row !== null && (row.mail === 1 || reserved > 0);
  // One got today would lapse before it opens: not yet.
  const reachable =
    activity.scheduledOpenAt + OPENING_ROOM_MS < Date.now() + 30 * LAPSING_MS;
  return row?.mail === 1 || (on && (watching || reachable))
    ? { watching, reserved, free, fit }
    : null;
}

/**
 * How many will be told as this timed 红包 opens: a number only, never who.
 * One row a person, whether a 微通知 or (set before those) a mail tells them.
 */
async function openingWaiting(env: ApiBindings, activity: TimedActivity) {
  if (activity.openedAt !== null || activity.scheduledOpenAt === null) return 0;
  const on = await toldByMini(env, "opening");
  const row = await env.DB.prepare(
    "SELECT COUNT(*) AS waiting FROM opening_watchers WHERE activity_id=? AND (? OR mail=1)",
  )
    .bind(activity.id, Number(on))
    .first<{ waiting: number }>();
  return row?.waiting ?? 0;
}

/** 有新红包时通知我 in 红包广场, the same way. */
async function squareWatchOf(
  env: ApiBindings,
  userId: string,
): Promise<SquareWatchView["squareWatch"]> {
  const [on, row, { reserved, free }] = await Promise.all([
    toldByMini(env, "square"),
    env.DB.prepare("SELECT mail FROM square_watchers WHERE user_id=?")
      .bind(userId)
      .first<{ mail: number }>(),
    setAside(env, userId, "square", Date.now()),
  ]);
  const watching = row !== null && (row.mail === 1 || reserved > 0);
  return row?.mail === 1 || on ? { watching, reserved, free } : null;
}

/**
 * How many wait for 红包广场's next 红包 and will hear of it: a number only,
 * never who.
 */
async function squareWaiting(env: ApiBindings) {
  const on = await toldByMini(env, "square");
  const row = await env.DB.prepare(
    "SELECT COUNT(*) AS waiting FROM square_watchers WHERE ? OR mail=1",
  )
    .bind(Number(on))
    .first<{ waiting: number }>();
  return row?.waiting ?? 0;
}

const unwatchSquare = (env: ApiBindings, userId: string) =>
  env.DB.prepare("DELETE FROM square_watchers WHERE user_id=?").bind(userId);
const unwatchOpening = (env: ApiBindings, userId: string, activityId: string) =>
  env.DB.prepare(
    "DELETE FROM opening_watchers WHERE activity_id=? AND user_id=?",
  ).bind(activityId, userId);

/** The 红包's alarm for a reminder just turned on; missed, the cron's. */
const armReminders = async (env: ApiBindings, activityId: string) => {
  await activityObject(env, activityId)
    .fetch(
      `https://activity.internal/internal/activities/${encodeURIComponent(activityId)}/remind`,
      { method: "POST" },
    )
    .catch(() => {});
};

/** 私信通知's settings as 操作记录 keeps them, both sides of a save alike. */
const keptPace = (pace: Omit<NoticePace, "version" | "updatedAt">) => ({
  anyGapSeconds: pace.anyGapSeconds,
  samePersonGapSeconds: pace.samePersonGapSeconds,
  linuxDoDailyCap: pace.linuxDoDailyCap,
  cloudflareMonthlyCap: pace.cloudflareMonthlyCap,
});

/** 社区小程序's: each switch by its own name, and every 公告 whole. */
const keptMini = (settings: Omit<MiniSettings, "version" | "updatedAt">) => ({
  noticesOn: settings.noticesOn,
  ...Object.fromEntries(
    MINI_NOTICE_KINDS.map((kind) => [kind, settings.kinds[kind]]),
  ),
  sendOn: settings.sendOn,
  board: settings.board,
});

export const noticeRoutes = new Hono<ApiContext>()
  .get("/me/notifications", async (c) => {
    const session = await requireAuth(c);
    return c.json(await noticeSettingsOf(c.env, session.user.id));
  })
  .put("/me/notifications/:category", async (c) => {
    const session = await requireProtectedMutation(c);
    const category = c.req.param("category");
    const body = (await c.req.json().catch(() => null)) as {
      enabled?: unknown;
    } | null;
    if (!isNoticeCategory(category) || typeof body?.enabled !== "boolean")
      throw new ActivityError(400, "INVALID_NOTICE_SETTING", "设置无效");
    await c.env.DB.prepare(
      `INSERT INTO notification_settings (user_id,category,enabled,updated_at) VALUES (?,?,?,?)
       ON CONFLICT(user_id,category) DO UPDATE SET enabled=excluded.enabled, updated_at=excluded.updated_at`,
    )
      .bind(session.user.id, category, body.enabled ? 1 : 0, Date.now())
      .run();
    return c.json(await noticeSettingsOf(c.env, session.user.id));
  })
  // 取消预留: what was set aside is 可用 again, and what it was for is off.
  .post("/me/notifications/release", async (c) => {
    const session = await requireProtectedMutation(c);
    const input = releaseNoticesSchema.safeParse(
      await c.req.json().catch(() => null),
    );
    if (!input.success)
      throw new ActivityError(400, "INVALID_NOTICE_RELEASE", "提交内容不对。");
    const what = input.data.for;
    const userId = session.user.id;
    const results = await c.env.DB.batch([
      releasePermits(c.env, userId, miniPermitForKey(what)),
      ...(what.kind === "square"
        ? [unwatchSquare(c.env, userId)]
        : what.kind === "opening"
          ? [unwatchOpening(c.env, userId, what.id.toLowerCase())]
          : what.kind === "judge"
            ? [reminderOffStatement(c.env, what.id.toLowerCase(), userId)]
            : []),
    ]);
    return c.json({
      ...(await noticeSettingsOf(c.env, userId)),
      released: releasedOf(results),
    } satisfies NoticeSettingsView);
  })
  // 开放时通知我: whether this viewer can, and has, and how many have.
  .get("/activities/:id/opening-watch", async (c) => {
    const session = await getOptionalSession(c);
    const activity = await findActivity(c.env, c.req.param("id"));
    const [openingWatch, waiting] = activity
      ? await Promise.all([
          openingWatchOf(c.env, activity, session?.user.id),
          openingWaiting(c.env, activity),
        ])
      : [null, 0];
    return c.json({ openingWatch, waiting } satisfies OpeningWatchView);
  })
  // On, a 微通知 set aside for it (none to spare: nothing is set, and the
  // answer says so), or off again and that 微通知 back.
  .put("/activities/:id/opening-watch", async (c) => {
    const session = await requireProtectedMutation(c);
    const input = openingWatchInputSchema.safeParse(
      await c.req.json().catch(() => null),
    );
    if (!input.success)
      throw new ActivityError(400, "INVALID_OPENING_WATCH", "设置无效");
    const { reserved } = input.data;
    const activity = await findActivity(c.env, c.req.param("id"));
    if (!activity)
      throw new ActivityError(404, "ACTIVITY_NOT_FOUND", "红包不存在");
    const userId = session.user.id;
    const current = await openingWatchOf(c.env, activity, userId);
    if (!current)
      throw new ActivityError(
        409,
        "OPENING_WATCH_UNAVAILABLE",
        activity.openedAt !== null
          ? "红包已经开放了。"
          : "这个红包现在不能设通知。",
      );
    const label = `opening:${activity.id}`;
    let released: number | undefined;
    if (!reserved)
      released = releasedOf(
        await c.env.DB.batch([
          releasePermits(c.env, userId, label),
          unwatchOpening(c.env, userId, activity.id),
        ]),
      );
    else if (!current.watching) {
      const now = Date.now();
      await c.env.DB.batch([
        reservePermits(
          c.env,
          userId,
          label,
          1,
          (activity.scheduledOpenAt ?? now) + OPENING_ROOM_MS,
          now,
        ),
        watchOpening(c.env, userId, activity.id, now),
      ]);
    }
    const [openingWatch, waiting] = await Promise.all([
      openingWatchOf(c.env, activity, userId),
      openingWaiting(c.env, activity),
    ]);
    return c.json({
      openingWatch,
      waiting,
      ...(reserved && !openingWatch?.watching ? { short: 1 } : {}),
      released,
    } satisfies OpeningWatchView);
  })
  // 判定器的通知 (docs/judge-wake-design.md §4): what a 红包 asks this viewer
  // to set aside before their first submission, as things stand now.
  .get("/activities/:id/judge-notices", async (c) => {
    const session = await getOptionalSession(c);
    return c.json(
      await judgeNoticesOf(c.env, c.req.param("id"), session?.user.id ?? null),
    );
  })
  // That many set aside for its times to come, for whoever takes part: theirs
  // lapsed, were called off or are used up, or they want to be told more often.
  .put("/activities/:id/judge-notices", async (c) => {
    const session = await requireProtectedMutation(c);
    const input = judgeNoticesInputSchema.safeParse(
      await c.req.json().catch(() => null),
    );
    if (!input.success)
      throw new ActivityError(400, "INVALID_JUDGE_NOTICES", "设置无效");
    const view = await judgeNoticesOf(
      c.env,
      c.req.param("id"),
      session.user.id,
      input.data.reserved,
    );
    if (!view.next)
      throw new ActivityError(
        409,
        "JUDGE_NOTICES_UNAVAILABLE",
        "这个红包现在不用预留微通知。",
      );
    return c.json(view);
  })
  // The reminders a 红包's 判定器 offers this viewer (docs/judge-hooks-design.md
  // §5), and with `?key=` what turning that one on takes.
  .get("/activities/:id/reminders", async (c) => {
    const session = await getOptionalSession(c);
    return c.json(
      await remindersOf(
        c.env,
        c.req.param("id"),
        session?.user.id ?? null,
        c.req.query("key"),
      ),
    );
  })
  // One of them on or off. Its 红包 sends it at its time by its own alarm.
  .put("/activities/:id/reminders/:key", async (c) => {
    const session = await requireProtectedMutation(c);
    const input = reminderInputSchema.safeParse(
      await c.req.json().catch(() => null),
    );
    if (!input.success)
      throw new ActivityError(400, "INVALID_REMINDER", "设置无效");
    const id = c.req.param("id");
    const view = await turnReminder(
      c.env,
      id,
      session.user.id,
      c.req.param("key"),
      input.data,
    );
    if (input.data.on && view.need === undefined)
      c.executionCtx.waitUntil(armReminders(c.env, id));
    return c.json(view);
  })
  // 红包广场's 有新红包时通知我: whether this viewer can, and has.
  .get("/square/watch", async (c) => {
    const session = await getOptionalSession(c);
    const [squareWatch, waiting] = await Promise.all([
      session ? squareWatchOf(c.env, session.user.id) : null,
      squareWaiting(c.env),
    ]);
    return c.json({ squareWatch, waiting } satisfies SquareWatchView);
  })
  // That many 微通知 set aside for it, one for each new 红包 they may claim
  // (too few to spare: nothing changes, and the answer says how many are
  // missing), or none.
  .put("/square/watch", async (c) => {
    const session = await requireProtectedMutation(c);
    const input = squareWatchInputSchema.safeParse(
      await c.req.json().catch(() => null),
    );
    if (!input.success)
      throw new ActivityError(400, "INVALID_SQUARE_WATCH", "设置无效");
    const { reserved } = input.data;
    const userId = session.user.id;
    // With it off, one set before 微通知 can be called off, and that is all.
    if (reserved && !(await toldByMini(c.env, "square")))
      throw new ActivityError(
        409,
        "SQUARE_WATCH_UNAVAILABLE",
        "红包广场的通知暂时关闭。",
      );
    const now = Date.now();
    const results = await c.env.DB.batch(
      reserved
        ? [
            reservePermits(c.env, userId, "square", reserved, now, now),
            watchSquare(c.env, userId, now),
          ]
        : [
            releasePermits(c.env, userId, "square"),
            unwatchSquare(c.env, userId),
          ],
    );
    const [squareWatch, waiting] = await Promise.all([
      squareWatchOf(c.env, userId),
      squareWaiting(c.env),
    ]);
    const missing = reserved - (squareWatch?.reserved ?? 0);
    return c.json({
      squareWatch,
      waiting,
      ...(missing > 0
        ? { short: Math.max(1, missing - (squareWatch?.free ?? 0)) }
        : {}),
      ...(reserved ? {} : { released: releasedOf(results) }),
    } satisfies SquareWatchView);
  })
  .get("/admin/notifications", async (c) => {
    await requireAdmin(c);
    return c.json(await noticeAdminStats(c.env));
  })
  // How far apart mails go (§2.3) and how many each way may send (§2.5),
  // changed by the 站长 at any time.
  .get("/admin/notifications/pace", async (c) => {
    await requireAdmin(c);
    return c.json({ pace: await readNoticePace(c.env) });
  })
  .patch("/admin/notifications/pace", async (c) => {
    const session = await requireAdminMutation(c);
    const input = updateNoticePaceSchema.safeParse(
      await c.req.json().catch(() => null),
    );
    if (!input.success)
      throw new ActivityError(
        400,
        "INVALID_NOTICE_PACE",
        `间隔要填 0 到 600 秒、0 到 3,600 秒的整数，额度要填 0 到 ${formatCount(NOTICE_LINUX_DO_CAP_MAX)} 封、0 到 ${formatCount(NOTICE_CLOUDFLARE_CAP_MAX)} 封的整数`,
      );
    const current = await readNoticePace(c.env);
    const next = keptPace(input.data);
    const saved = await saveKeptSettings(c.env, {
      table: "notice_settings",
      actorUserId: session.user.id,
      version: current.version,
      expectedVersion: input.data.expectedVersion,
      previous: keptPace(current),
      next,
      set: "any_gap_seconds=?,same_person_gap_seconds=?,linux_do_daily_cap=?,cloudflare_monthly_cap=?",
      values: [
        next.anyGapSeconds,
        next.samePersonGapSeconds,
        next.linuxDoDailyCap,
        next.cloudflareMonthlyCap,
      ],
    });
    if (!saved)
      throw new ActivityError(
        409,
        "NOTICE_PACE_CHANGED",
        "设置刚被改过，刷新后再改。",
      );
    return c.json({ pace: await readNoticePace(c.env) });
  })
  // 社区小程序 (docs/mini-app-design.md §11): 微通知 and 公告.
  .get("/admin/mini", async (c) => {
    await requireAdmin(c);
    return c.json({ settings: await readMiniSettings(c.env) });
  })
  .patch("/admin/mini", async (c) => {
    const session = await requireAdminMutation(c);
    const input = updateMiniSettingsSchema.safeParse(
      await c.req.json().catch(() => null),
    );
    if (!input.success)
      throw new ActivityError(
        400,
        "INVALID_MINI_SETTINGS",
        input.error.issues[0]?.message ?? "设置无效",
      );
    const current = await readMiniSettings(c.env);
    const { expectedVersion, noticesOn, board } = input.data;
    const kinds = { ...current.kinds, ...input.data.kinds };
    const sendOn = input.data.sendOn ?? current.sendOn;
    const saved = await saveKeptSettings(c.env, {
      table: "mini_settings",
      actorUserId: session.user.id,
      version: current.version,
      expectedVersion,
      previous: keptMini(current),
      next: keptMini({ noticesOn, kinds, sendOn, board }),
      set: "notices_on=?,kinds_off=?,send_on=?,board=?",
      values: [
        Number(noticesOn),
        JSON.stringify(MINI_NOTICE_KINDS.filter((kind) => !kinds[kind])),
        Number(sendOn),
        JSON.stringify(board),
      ],
    });
    if (!saved)
      throw new ActivityError(
        409,
        "MINI_SETTINGS_CHANGED",
        "设置刚被改过，刷新后再改。",
      );
    return c.json({ settings: await readMiniSettings(c.env) });
  });
