import {
  type ActivitySummary,
  ADMIN_DIAGNOSTIC_THRESHOLDS,
  type AdminActivityDetail,
  type AdminActivityListItem,
  type AdminAuditEntry,
  type AdminCursorList,
  type AdminOverview,
  type AdminPaymentAttempt,
  type AdminPaymentDetailResponse,
  type AdminPaymentListItem,
  type AdminUserDetail,
  type AdminUserListItem,
  type AdminUserSort,
  type AttemptRateLimitChange,
  type AttemptRateLimits,
  type AttemptRateLimitsResponse,
  adminActivitiesQuerySchema,
  adminActivityStatusSchema,
  adminAuditCursorPattern,
  adminAuditQuerySchema,
  adminAuditTypeSchema,
  adminPageSize,
  adminPaymentDetailQuerySchema,
  adminPaymentModeSchema,
  adminPaymentStatusSchema,
  adminPaymentsQuerySchema,
  adminRewardTypeSchema,
  adminStopTipCardSchema,
  adminUsersQuerySchema,
  decodeActivityEmoji,
  formatAmount,
  fromForumEmoji,
  normalizeActivityUuid,
  normalizeTopicLink,
  updateAttemptRateLimitsSchema,
} from "@hb/contracts";
import { inArray } from "drizzle-orm";
import { Hono } from "hono";
import { validator } from "hono/validator";
import type { z } from "zod";
import { stopAttachedPage } from "../activities/attached-page";
import { ActivityError } from "../activities/errors";
import {
  activityListFields,
  activityListStatusCaseSql,
} from "../activities/history-query";
import { databaseNow } from "../activities/lifecycle";
import { accountHistorySummary } from "../activities/registration-queries";
import { ActivityValidationError } from "../activities/routes";
import { activityStatus, projectActivitySummary } from "../activities/service";
import type { ActivityRow } from "../activities/storage";
import { assertCsrf, requireAdmin } from "../auth/session";
import { balanceAttentionCounts } from "../balance/admin";
import { createDb } from "../db/client";
import { activities } from "../db/schema";
import type { ApiBindings, ApiContext } from "../env";
import { withPoolLeft } from "../judge/ledger";
import {
  type ClaimConversion,
  conversionsOfClaims,
  listedPaymentSql,
  listedStateSql,
  originalPaymentSql,
  paymentConversion,
  refusedLatelySql,
} from "../payments/current";
import { latestSendOf, merchantPaymentDetail } from "../payments/queries";
import { paymentStandings, standingRow } from "../payments/standing";
import {
  allowsRealClaim,
  allowsRealOpening,
  allowsRealSending,
  readPlatformControls,
} from "../runtime/controls";
import { adminStopCard, adminTipsOf } from "../tips/cards";
import { isAdministrator } from "./authorization";
import { ADMIN_RUNTIME_BLOCKERS, isAdminMaintenanceStale } from "./diagnostics";

type BindValue = string | number | null;
type Cursor = { createdAt: number; id: string };
type AuditCursor = Cursor & { type: AdminAuditEntry["type"] };

function asInt(value: unknown) {
  return typeof value === "number" && Number.isFinite(value)
    ? Math.trunc(value)
    : 0;
}

function firstBatchRow(
  result: { results?: unknown[] } | undefined,
  name: string,
): Record<string, unknown> {
  const row = result?.results?.[0];
  if (!row || typeof row !== "object")
    throw new Error(`Missing admin overview response: ${name}`);
  return row as Record<string, unknown>;
}

function encodeCursor(row: Cursor | undefined) {
  return row ? `${row.createdAt}:${row.id}` : null;
}

function parseCursor(value: string | undefined): Cursor | null {
  if (!value) return null;
  const match =
    /^(\d{1,16}):([A-Za-z0-9_-][A-Za-z0-9_-]{0,100}|[a-f0-9-]{36})$/i.exec(
      value,
    );
  if (!match) throw new ActivityError(400, "INVALID_CURSOR", "分页游标无效。");
  const createdAt = Number(match[1]);
  if (!Number.isSafeInteger(createdAt))
    throw new ActivityError(400, "INVALID_CURSOR", "分页游标无效。");
  return { createdAt, id: match[2] ?? "" };
}

function encodeAuditCursor(row: AuditCursor | undefined) {
  return row ? `${row.createdAt}:${row.type}:${row.id}` : null;
}

function parseAuditCursor(value: string | undefined): AuditCursor | null {
  if (!value) return null;
  const match = adminAuditCursorPattern.exec(value);
  if (!match) throw new ActivityError(400, "INVALID_CURSOR", "分页游标无效。");
  const createdAt = Number(match[1]);
  if (!Number.isSafeInteger(createdAt))
    throw new ActivityError(400, "INVALID_CURSOR", "分页游标无效。");
  return {
    createdAt,
    type: match[2] as AdminAuditEntry["type"],
    id: match[3] ?? "",
  };
}

function parseAdminQuery<T extends z.ZodType>(
  schema: T,
  query: unknown,
): z.infer<T> {
  const parsed = schema.safeParse(query);
  if (parsed.success) return parsed.data;
  throw new ActivityValidationError(
    parsed.error.issues.map((issue) => ({
      path: issue.path.join("."),
      message: issue.message,
    })),
  );
}

function parseFilter<T extends z.ZodType>(
  schema: T,
  value: unknown,
  path: string,
): z.infer<T> {
  const parsed = schema.safeParse(value);
  if (parsed.success) return parsed.data;
  throw new ActivityValidationError([
    { path, message: parsed.error.issues[0]?.message ?? "筛选条件无效" },
  ]);
}

function parseOptionalSafeInt(
  value: string | number | undefined,
  path: string,
) {
  if (value === undefined) return null;
  const number = Number(value);
  if (!Number.isSafeInteger(number))
    throw new ActivityValidationError([{ path, message: "日期筛选无效" }]);
  return number;
}

function like(value: string) {
  return `%${value.replaceAll("\\", "\\\\").replaceAll("%", "\\%").replaceAll("_", "\\_")}%`;
}

function parseActivitySearch(
  value: string,
  origin?: string,
): ReturnType<typeof parseActivityText> {
  // A link copied from a forum post, each emoji a :name: (fromForumEmoji).
  const forum = fromForumEmoji(value);
  if (forum !== value) {
    const found = parseActivityText(forum, origin);
    if (found.kind === "activity") return found;
  }
  return parseActivityText(value, origin);
}

function parseActivityText(value: string, origin?: string) {
  const q = value.trim();
  if (!q) return { kind: "empty" as const };
  const uuid = normalizeActivityUuid(q) ?? decodeActivityEmoji(q);
  if (uuid) return { kind: "activity" as const, id: uuid };
  const topic = normalizeTopicLink(q);
  if (topic) return { kind: "topic" as const, ...topic };
  try {
    const url = new URL(q);
    if (
      origin &&
      url.origin === new URL(origin).origin &&
      !url.username &&
      !url.password
    ) {
      const parts = url.pathname
        .split("/")
        .filter(Boolean)
        .map((part) => {
          try {
            return decodeURIComponent(part);
          } catch {
            return part;
          }
        });
      // /🧧/<表情码>, and its sender pages (📝 📊 🧾).
      if (parts[0] === "🧧" && parts.length >= 2 && parts.length <= 3) {
        const id = decodeActivityEmoji(parts[1] ?? "");
        if (id) return { kind: "activity" as const, id };
      }
      if (parts[0] === "activities" && parts.length === 2) {
        const id = normalizeActivityUuid(parts[1] ?? "");
        if (id) return { kind: "activity" as const, id };
      }
      if (parts[0] === "e" && parts.length === 2) {
        const id = decodeActivityEmoji(parts[1] ?? "");
        if (id) return { kind: "activity" as const, id };
      }
    }
  } catch {
    // Plain names fall through to substring search.
  }
  return { kind: "title" as const, title: q };
}

function appendCursor(
  where: string[],
  values: BindValue[],
  cursor: Cursor | null,
  alias = "",
) {
  if (!cursor) return;
  const prefix = alias ? `${alias}.` : "";
  where.push(
    `(${prefix}created_at < ? OR (${prefix}created_at = ? AND ${prefix}id < ?))`,
  );
  values.push(cursor.createdAt, cursor.createdAt, cursor.id);
}

function nextCursor<T extends Cursor>(items: T[]) {
  return items.length > adminPageSize
    ? encodeCursor(items[adminPageSize - 1])
    : null;
}

function page<T>(items: T[]) {
  return items.slice(0, adminPageSize);
}

/**
 * A list page's rows, and on the first page (no cursor) how many match the
 * filters: `count` is the same query without the cursor, counted.
 */
async function rowsWithTotal(
  env: ApiBindings,
  list: D1PreparedStatement,
  count: D1PreparedStatement | null,
) {
  if (!count)
    return {
      rows: (await list.all<Record<string, unknown>>()).results,
      total: undefined,
    };
  const [rows, total] = await env.DB.batch<Record<string, unknown>>([
    list,
    count,
  ]);
  return {
    rows: rows?.results ?? [],
    total: asInt(total?.results[0]?.count),
  };
}

/** A 红包 as the sender's own lists read it (status, reward, draw). */
function adminSummary(row: ActivityRow): ActivitySummary {
  try {
    const summary = projectActivitySummary(row);
    return { ...summary, ...activityListFields(row, summary.status) };
  } catch {
    // A saved config this version cannot read: what the columns say, so
    // one odd row does not take the whole list down.
    const iso = (value: number | null) =>
      value === null ? null : new Date(value).toISOString();
    return {
      id: row.id,
      title: row.title,
      rewardType: "ldc",
      participationMode: row.participationMode,
      forceDedicated: row.forceDedicated,
      status:
        row.openedAt !== null &&
        row.archivedAt === null &&
        (row.drawState === "waiting" || row.drawState === "settling")
          ? "active"
          : activityStatus(row),
      version: row.version,
      createdAt: new Date(row.createdAt).toISOString(),
      openedAt: iso(row.openedAt),
      deadlineAt: iso(row.deadline),
      topicUrl: null,
      totalCount: row.totalCount,
      claimedCount: row.claimedCount,
    };
  }
}

async function activitySummaries(env: ApiBindings, ids: string[]) {
  if (ids.length === 0) return new Map<string, ActivitySummary>();
  const rows = await createDb(env.DB)
    .select()
    .from(activities)
    .where(inArray(activities.id, ids));
  // Protocol 5 has no shares: 奖池还剩 instead (multi-prize §4.5).
  const summaries = await withPoolLeft(env, rows.map(adminSummary));
  return new Map(summaries.map((summary) => [summary.id, summary] as const));
}

function activityAuthor(row: Record<string, unknown>) {
  return {
    id: String(row.author_id),
    username: String(row.authorUsername ?? ""),
    displayName: String(row.authorDisplayName ?? ""),
    avatarUrl: row.authorAvatarUrl == null ? null : String(row.authorAvatarUrl),
  };
}

function readConfig(env: ApiBindings): Promise<AttemptRateLimitsResponse> {
  return env.DB.batch([
    env.DB.prepare(`SELECT version, home_interval_seconds AS homeIntervalSeconds,
      activity_interval_seconds AS activityIntervalSeconds, updated_at AS updatedAt,
      updated_by_user_id AS updatedByUserId FROM attempt_rate_limits WHERE id='global'`),
    env.DB.prepare(`SELECT c.id, c.actor_user_id AS actorUserId,
      COALESCE(u.display_name,c.actor_user_id) AS actorDisplayName,
      c.previous_version AS previousVersion, c.next_version AS nextVersion,
      c.previous_home_interval_seconds AS previousHomeIntervalSeconds,
      c.home_interval_seconds AS homeIntervalSeconds,
      c.previous_activity_interval_seconds AS previousActivityIntervalSeconds,
      c.activity_interval_seconds AS activityIntervalSeconds, c.created_at AS createdAt
      FROM attempt_rate_limit_changes c LEFT JOIN users u ON u.id=c.actor_user_id
      ORDER BY c.created_at DESC,c.id DESC LIMIT 20`),
  ]).then(([configResult, changesResult]) => {
    if (!configResult || !changesResult)
      throw new Error("Missing rate configuration response");
    const config = configResult.results[0] as AttemptRateLimits | undefined;
    if (!config) throw new Error("Missing attempt rate configuration");
    return {
      config,
      recentChanges: changesResult.results as AttemptRateLimitChange[],
    };
  });
}

async function overview(env: ApiBindings): Promise<AdminOverview> {
  const now = Date.now();
  const [controls, balance] = await Promise.all([
    readPlatformControls(env),
    balanceAttentionCounts(env),
  ]);
  const [
    counts,
    stalePayments,
    unknownPayments,
    attentionPayments,
    drawBacklog,
    outboxOverdue,
    outboxTotal,
    byMode,
    maintenance,
  ] = await env.DB.batch([
    env.DB.prepare(`SELECT
      (SELECT COUNT(*) FROM users) AS users,
      (SELECT COUNT(*) FROM activities WHERE reward_type='ldc' AND deleted_at IS NULL) AS activities,
      (SELECT COUNT(*) FROM activities WHERE reward_type='ldc' AND deleted_at IS NULL AND opened_at IS NULL) AS drafts,
      (SELECT COUNT(*) FROM payment_tasks) AS payments,
      (SELECT COUNT(*) FROM payment_tasks WHERE status NOT IN ('confirmed','failed')) AS unconfirmedPayments`),
    env.DB.prepare(
      "SELECT COUNT(*) AS count FROM payment_tasks WHERE status NOT IN ('confirmed','failed') AND created_at<=?",
    ).bind(now - ADMIN_DIAGNOSTIC_THRESHOLDS.paymentWaitMs - 1),
    env.DB.prepare(
      "SELECT COUNT(*) AS count FROM payment_tasks WHERE unknown_outcome=1",
    ),
    env.DB.prepare(
      "SELECT COUNT(*) AS count FROM payment_tasks WHERE status='attention'",
    ),
    env.DB.prepare(`SELECT COUNT(*) AS count FROM activities
      WHERE reward_type='ldc' AND deleted_at IS NULL AND draw_state IN ('waiting','settling')
        AND COALESCE(draw_closed_at,deadline,created_at)<=?`).bind(
      now - ADMIN_DIAGNOSTIC_THRESHOLDS.drawWaitMs - 1,
    ),
    env.DB.prepare(
      "SELECT COUNT(*) AS count FROM payment_outbox WHERE delivered_at IS NULL AND created_at<=?",
    ).bind(now - ADMIN_DIAGNOSTIC_THRESHOLDS.outboxWaitMs - 1),
    env.DB.prepare(
      "SELECT COUNT(*) AS count FROM payment_outbox WHERE delivered_at IS NULL",
    ),
    env.DB.prepare(`SELECT mode,status,COUNT(*) AS count,
      MAX(CAST((? - created_at)/1000 AS INTEGER)) AS oldestAgeSeconds
      FROM payment_tasks WHERE status NOT IN ('confirmed','failed')
      GROUP BY mode,status ORDER BY mode,status`).bind(now),
    env.DB.prepare(
      "SELECT job,scheduled_at,started_at,finished_at,status,reason FROM maintenance_runs ORDER BY job",
    ),
  ]);
  const countRow = firstBatchRow(counts, "counts");
  const stalePaymentRow = firstBatchRow(stalePayments, "stalePayments");
  const unknownPaymentRow = firstBatchRow(unknownPayments, "unknownPayments");
  const attentionPaymentRow = firstBatchRow(
    attentionPayments,
    "attentionPayments",
  );
  const drawBacklogRow = firstBatchRow(drawBacklog, "drawBacklog");
  const outboxOverdueRow = firstBatchRow(outboxOverdue, "outboxOverdue");
  const outboxTotalRow = firstBatchRow(outboxTotal, "outboxTotal");
  const maintenanceRows = (maintenance?.results ?? []) as Array<{
    job: string;
    scheduled_at: number;
    started_at: number;
    finished_at: number | null;
    status: "running" | "succeeded" | "failed";
    reason: string | null;
  }>;
  const staleMaintenance = maintenanceRows.filter((row) =>
    isAdminMaintenanceStale(row, now),
  ).length;
  const liveBlockers = [
    ...(env.APP_ENV === "production" ? [] : [ADMIN_RUNTIME_BLOCKERS.appEnv]),
    ...(env.LDC_NETWORK_MODE === "live"
      ? []
      : [ADMIN_RUNTIME_BLOCKERS.ldcNetworkMode]),
  ];
  const sendBlockers = [
    ...liveBlockers,
    ...(env.LDC_STOP_SENDS === "true"
      ? [ADMIN_RUNTIME_BLOCKERS.stopSends]
      : []),
    ...(controls.allowRealSend ? [] : [ADMIN_RUNTIME_BLOCKERS.platformControl]),
  ];
  const openBlockers = [
    ...liveBlockers,
    ...(env.LDC_STOP_NEW_OPENINGS === "true"
      ? [ADMIN_RUNTIME_BLOCKERS.stopOpenings]
      : []),
    ...(controls.allowRealOpen ? [] : [ADMIN_RUNTIME_BLOCKERS.platformControl]),
  ];
  const claimBlockers = [
    ...liveBlockers,
    ...(env.LDC_STOP_NEW_CLAIMS === "true"
      ? [ADMIN_RUNTIME_BLOCKERS.stopClaims]
      : []),
    ...(controls.allowRealClaim
      ? []
      : [ADMIN_RUNTIME_BLOCKERS.platformControl]),
  ];
  const drawBlockers =
    env.LDC_TIMED_DRAW_ENABLED === "true"
      ? []
      : [ADMIN_RUNTIME_BLOCKERS.timedDraw];
  return {
    readAt: now,
    counts: {
      users: asInt(countRow?.users),
      activities: asInt(countRow?.activities),
      drafts: asInt(countRow?.drafts),
      payments: {
        total: asInt(countRow?.payments),
        unconfirmed: asInt(countRow?.unconfirmedPayments),
      },
    },
    runtime: {
      environment: env.APP_ENV ?? "unknown",
      realPayments: {
        allowed: allowsRealSending(env, controls),
        blockers: sendBlockers,
      },
      realActivityOpening: {
        allowed: allowsRealOpening(env, controls),
        blockers: openBlockers,
      },
      realClaims: {
        allowed: allowsRealClaim(env, controls),
        blockers: claimBlockers,
      },
      timedDraw: { allowed: !drawBlockers.length, blockers: drawBlockers },
    },
    paymentQueue: {
      backlog: "未接入",
      note: "首版未接入 Cloudflare 队列指标。",
    },
    warnings: {
      stalePayments: asInt(stalePaymentRow.count),
      unknownPayments: asInt(unknownPaymentRow.count),
      attentionPayments: asInt(attentionPaymentRow.count),
      drawBacklog: asInt(drawBacklogRow.count),
      undeliveredPaymentTasks: asInt(outboxTotalRow.count),
      undeliveredPaymentTasksOverdue: asInt(outboxOverdueRow.count),
      staleMaintenance,
      balanceTopups: balance.topups,
      balanceWithdrawals: balance.withdrawals,
      balanceConversions: balance.conversions,
    },
    paymentsByMode: (
      (byMode?.results ?? []) as Array<Record<string, unknown>>
    ).map((row) => ({
      mode: row.mode as "simulation" | "real",
      status: String(row.status),
      count: asInt(row.count),
      oldestAgeSeconds:
        row.oldestAgeSeconds === null ? null : asInt(row.oldestAgeSeconds),
    })),
    maintenance: maintenanceRows.map((row) => ({
      job: row.job,
      scheduledAt: row.scheduled_at,
      startedAt: row.started_at,
      finishedAt: row.finished_at,
      status: row.status,
      reason: row.reason,
      stale: isAdminMaintenanceStale(row, now),
    })),
  };
}

async function listActivities(
  env: ApiBindings,
  query: Record<string, string | undefined>,
): Promise<AdminCursorList<AdminActivityListItem>> {
  const status = parseFilter(
    adminActivityStatusSchema,
    query.status ?? "all",
    "status",
  );
  parseFilter(adminRewardTypeSchema, query.rewardType ?? "all", "rewardType");
  const drawException = query.drawException === "1";
  const cursor = parseCursor(query.cursor);
  const values: BindValue[] = [];
  const where = ["a.reward_type='ldc'", "a.deleted_at IS NULL"];
  const lifecycleSql = activityListStatusCaseSql(Date.now(), "a");
  const search = parseActivitySearch(query.q ?? "", env.APP_ORIGIN);
  if (search.kind === "activity") {
    where.push("a.id=?");
    values.push(search.id);
  } else if (search.kind === "topic") {
    where.push("a.topic_id=? AND a.post_number=?");
    values.push(search.topicId, search.postNumber);
  } else if (search.kind === "title") {
    where.push("a.title LIKE ? ESCAPE '\\'");
    values.push(like(search.title));
  }
  const authorId = (query.authorId ?? "").trim();
  if (authorId) {
    where.push("a.author_id=?");
    values.push(authorId);
  }
  if (status !== "all") {
    where.push(`(${lifecycleSql})=?`);
    values.push(status);
  }
  if (drawException)
    where.push(
      "a.draw_state IN ('waiting','settling') AND COALESCE(a.draw_closed_at,a.deadline,a.created_at)<=?",
    );
  if (drawException)
    values.push(Date.now() - ADMIN_DIAGNOSTIC_THRESHOLDS.drawWaitMs - 1);
  const count = cursor
    ? null
    : env.DB.prepare(`SELECT COUNT(*) AS count FROM activities a
      WHERE ${where.join(" AND ")}`).bind(...values);
  appendCursor(where, values, cursor, "a");
  const { rows, total } = await rowsWithTotal(
    env,
    env.DB.prepare(`SELECT a.id,a.title,a.author_id,u.display_name AS authorDisplayName,
    u.username AS authorUsername,u.avatar_url AS authorAvatarUrl,
    a.participation_mode,a.reward_type,a.payment_mode,a.total_count,a.claimed_count,a.registered_count,
    a.draw_state,a.topic_id,a.post_number,a.created_at,a.opened_at,a.ended_at,a.archived_at,
    ${lifecycleSql} AS lifecycle
    FROM activities a JOIN users u ON u.id=a.author_id
    WHERE ${where.join(" AND ")}
    ORDER BY a.created_at DESC,a.id DESC LIMIT ${adminPageSize + 1}`).bind(
      ...values,
    ),
    count,
  );
  const summaries = await activitySummaries(
    env,
    page(rows).map((row) => String(row.id)),
  );
  const items = rows.map((row) => ({
    id: String(row.id),
    title: String(row.title),
    authorId: String(row.author_id),
    authorDisplayName: String(row.authorDisplayName),
    participationMode:
      row.participation_mode as AdminActivityListItem["participationMode"],
    rewardType: row.reward_type as AdminActivityListItem["rewardType"],
    paymentMode: row.payment_mode as "simulation" | "real" | null,
    lifecycle: row.lifecycle as AdminActivityListItem["lifecycle"],
    totalCount: asInt(row.total_count),
    claimedCount: asInt(row.claimed_count),
    registeredCount: asInt(row.registered_count),
    drawState: row.draw_state as AdminActivityListItem["drawState"],
    topicId: row.topic_id === null ? null : String(row.topic_id),
    postNumber: asInt(row.post_number),
    createdAt: asInt(row.created_at),
    openedAt: row.opened_at === null ? null : asInt(row.opened_at),
    endedAt: row.ended_at === null ? null : asInt(row.ended_at),
    archivedAt: row.archived_at === null ? null : asInt(row.archived_at),
    author: activityAuthor(row),
  }));
  return {
    items: page(items).flatMap((item) => {
      // Deleted between the two reads: left out.
      const summary = summaries.get(item.id);
      return summary ? [{ ...item, summary }] : [];
    }),
    nextCursor: nextCursor(items),
    readAt: Date.now(),
    ...(total === undefined ? {} : { total }),
  };
}

async function activityDetail(
  env: ApiBindings,
  id: string,
): Promise<{ activity: AdminActivityDetail }> {
  const lifecycleSql = activityListStatusCaseSql(Date.now(), "a");
  const state = listedStateSql("p");
  const [activity, payments] = await env.DB.batch([
    env.DB.prepare(`SELECT a.id,a.title,a.author_id,u.display_name AS authorDisplayName,
      u.username AS authorUsername,u.avatar_url AS authorAvatarUrl,
      a.participation_mode,a.reward_type,a.payment_mode,a.total_count,a.claimed_count,a.registered_count,
      a.draw_state,a.topic_id,a.post_number,a.created_at,a.updated_at,a.opened_at,a.deadline,
      a.ended_at,a.end_reason,a.archived_at,a.draw_closed_at,a.draw_published_at,
      (SELECT COUNT(*) FROM activity_passwords p WHERE p.activity_id=a.id) AS password_count,
      ${lifecycleSql} AS lifecycle,
      c.fingerprint AS code_fingerprint, c.failures_in_row AS code_failures, c.paused_at AS code_paused_at,
      c.stopped_at AS code_stopped_at, s.display_name AS code_stopped_by,
      json_extract(a.config,'$.pageUrl') AS page_url, a.page_stopped_at,
      ps.display_name AS page_stopped_by
      FROM activities a JOIN users u ON u.id=a.author_id
      LEFT JOIN activity_code c ON c.activity_id=a.id AND a.participation_mode='code'
      LEFT JOIN users s ON s.id=c.stopped_by_user_id
      LEFT JOIN users ps ON ps.id=a.page_stopped_by_user_id
      WHERE a.id=? AND a.reward_type='ldc' AND a.deleted_at IS NULL`).bind(id),
    env.DB.prepare(`SELECT COUNT(*) AS total,
      SUM(CASE WHEN ${state}!='confirmed' THEN 1 ELSE 0 END) AS pending,
      SUM(CASE WHEN ${state}='confirmed' THEN 1 ELSE 0 END) AS confirmed,
      SUM(CASE WHEN ${state}='attention' THEN 1 ELSE 0 END) AS attention,
      SUM(CASE WHEN p.unknown_outcome=1 THEN 1 ELSE 0 END) AS unknown
      FROM payment_tasks p WHERE p.claim_id IN (SELECT id FROM claims WHERE activity_id=?)
        AND ${listedPaymentSql("p")}`).bind(id),
  ]);
  const row = activity?.results[0] as Record<string, unknown> | undefined;
  const summary = row
    ? (await activitySummaries(env, [String(row.id)])).get(String(row.id))
    : undefined;
  if (!row || !summary)
    throw new ActivityError(404, "ADMIN_ACTIVITY_NOT_FOUND", "未找到红包。");
  const pay = payments?.results[0] as Record<string, unknown> | undefined;
  return {
    activity: {
      id: String(row.id),
      title: String(row.title),
      authorId: String(row.author_id),
      authorDisplayName: String(row.authorDisplayName),
      participationMode:
        row.participation_mode as AdminActivityDetail["participationMode"],
      rewardType: row.reward_type as AdminActivityDetail["rewardType"],
      paymentMode: row.payment_mode as "simulation" | "real" | null,
      lifecycle: row.lifecycle as AdminActivityListItem["lifecycle"],
      totalCount: asInt(row.total_count),
      claimedCount: asInt(row.claimed_count),
      registeredCount: asInt(row.registered_count),
      drawState: row.draw_state as AdminActivityDetail["drawState"],
      topicId: row.topic_id === null ? null : String(row.topic_id),
      postNumber: asInt(row.post_number),
      createdAt: asInt(row.created_at),
      updatedAt: asInt(row.updated_at),
      openedAt: row.opened_at === null ? null : asInt(row.opened_at),
      deadline: row.deadline === null ? null : asInt(row.deadline),
      endedAt: row.ended_at === null ? null : asInt(row.ended_at),
      endReason: row.end_reason === null ? null : String(row.end_reason),
      archivedAt: row.archived_at === null ? null : asInt(row.archived_at),
      drawClosedAt:
        row.draw_closed_at === null ? null : asInt(row.draw_closed_at),
      drawPublishedAt:
        row.draw_published_at === null ? null : asInt(row.draw_published_at),
      summary,
      author: activityAuthor(row),
      passwordCount: asInt(row.password_count),
      ...(row.code_fingerprint
        ? {
            code: {
              fingerprint: String(row.code_fingerprint),
              failuresInRow: asInt(row.code_failures),
              pausedAt:
                row.code_paused_at === null ? null : asInt(row.code_paused_at),
              stoppedAt:
                row.code_stopped_at === null
                  ? null
                  : asInt(row.code_stopped_at),
              stoppedBy:
                row.code_stopped_by === null
                  ? null
                  : String(row.code_stopped_by),
            },
          }
        : {}),
      ...(row.page_url
        ? {
            page: {
              url: String(row.page_url),
              stoppedAt:
                row.page_stopped_at === null
                  ? null
                  : asInt(row.page_stopped_at),
              stoppedBy:
                row.page_stopped_by === null
                  ? null
                  : String(row.page_stopped_by),
            },
          }
        : {}),
      payments: {
        total: asInt(pay?.total),
        pending: asInt(pay?.pending),
        confirmed: asInt(pay?.confirmed),
        attention: asInt(pay?.attention),
        unknown: asInt(pay?.unknown),
      },
    },
  };
}

/** 最近登录, or the sign-up for someone never seen since. */
const lastSeen = "COALESCE(u.last_login_at,u.created_at)";

/**
 * Each sort's keys, the first deciding: the cursor carries their values
 * and the id. 🐟额 and 等级 tie often, so the latest seen comes first there.
 */
const userOrders: Record<
  AdminUserSort,
  { keys: string[]; ascending?: boolean }
> = {
  created: { keys: ["u.created_at"] },
  login: { keys: [lastSeen] },
  idle: { keys: [lastSeen], ascending: true },
  fish: { keys: ["COALESCE(b.available_minor,0)", lastSeen] },
  level: { keys: ["COALESCE(u.trust_level,-1)", lastSeen] },
};

const USER_COLUMNS = `u.id,u.provider,u.external_id,u.username,u.display_name,u.avatar_url,
  u.active,u.created_at,u.last_login_at,u.trust_level,u.silenced,u.profile_seen_at,
  b.available_minor,b.locked_minor,m.user_id IS NOT NULL AS plus`;
const USER_JOINS = `FROM users u
  LEFT JOIN balance_accounts b ON b.user_id=u.id
  LEFT JOIN balance_members m ON m.user_id=u.id`;
const DAY_MS = 24 * 60 * 60 * 1000;

type UserCursor = { sort: AdminUserSort; keys: number[]; id: string };

function parseUserCursor(
  value: string | undefined,
  sort: AdminUserSort,
): UserCursor | null {
  if (!value) return null;
  const parts = value.split(":");
  const keys = parts.slice(1, -1).map(Number);
  // Made for another sort (or a key count it does not have): not this list's.
  if (
    parts[0] !== sort ||
    keys.length !== userOrders[sort].keys.length ||
    !keys.every(Number.isSafeInteger)
  )
    throw new ActivityError(400, "INVALID_CURSOR", "分页游标无效。");
  return { sort, keys, id: parts.at(-1) ?? "" };
}

/** Rows after the cursor's, in the sort's order: (a, b, id) past (a, b, id). */
function afterUser(columns: string[], ascending: boolean): string {
  const [first, ...rest] = columns;
  const past = `${first}${ascending ? ">" : "<"}?`;
  return rest.length
    ? `(${past} OR (${first}=? AND ${afterUser(rest, ascending)}))`
    : past;
}

async function listUsers(
  env: ApiBindings,
  query: z.infer<typeof adminUsersQuerySchema>,
): Promise<AdminCursorList<AdminUserListItem>> {
  const sort = query.sort ?? "created";
  const order = userOrders[sort];
  const cursor = parseUserCursor(query.cursor, sort);
  const values: BindValue[] = [];
  const where: string[] = [];
  const q = (query.q ?? "").trim();
  if (q) {
    where.push(
      "(u.id=? OR u.external_id=? OR u.username LIKE ? ESCAPE '\\' OR u.display_name LIKE ? ESCAPE '\\')",
    );
    values.push(q, q, like(q), like(q));
  }
  if (query.state === "active") where.push("u.active=1");
  if (query.state === "disabled") where.push("u.active=0");
  if (query.state === "silenced") where.push("u.silenced=1");
  const levels = query.level ?? [];
  if (levels.length) {
    const known = levels.filter((level) => level !== "unknown");
    const either = [
      ...(known.length
        ? [`u.trust_level IN (${known.map(() => "?").join(",")})`]
        : []),
      ...(levels.includes("unknown") ? ["u.trust_level IS NULL"] : []),
    ];
    where.push(`(${either.join(" OR ")})`);
    values.push(...known);
  }
  const holds =
    "(COALESCE(b.available_minor,0)<>0 OR COALESCE(b.locked_minor,0)>0)";
  if (query.fish === "has") where.push(holds);
  if (query.fish === "none") where.push(`NOT ${holds}`);
  if (query.fish === "plus") where.push("m.user_id IS NOT NULL");
  if (query.login && query.login !== "all") {
    const days = query.login === "week" ? 7 : 30;
    where.push(`${lastSeen}${query.login === "away" ? "<" : ">="}?`);
    values.push(Date.now() - days * DAY_MS);
  }
  const count = cursor
    ? null
    : env.DB.prepare(`SELECT COUNT(*) AS count ${USER_JOINS}
      ${where.length ? `WHERE ${where.join(" AND ")}` : ""}`).bind(...values);
  if (cursor) {
    const columns = [...order.keys, "u.id"];
    where.push(afterUser(columns, order.ascending ?? false));
    for (const key of cursor.keys) values.push(key, key);
    values.push(cursor.id);
  }
  const direction = order.ascending ? "ASC" : "DESC";
  const { rows, total } = await rowsWithTotal(
    env,
    env.DB.prepare(`SELECT ${USER_COLUMNS},
    ${order.keys.map((key, index) => `${key} AS k${index}`).join(",")}
    ${USER_JOINS}
    ${where.length ? `WHERE ${where.join(" AND ")}` : ""}
    ORDER BY ${[...order.keys, "u.id"].map((key) => `${key} ${direction}`).join(",")}
    LIMIT ${adminPageSize + 1}`).bind(...values),
    count,
  );
  const items = rows.map((row) => userListItem(env, row));
  const last = rows[adminPageSize - 1];
  return {
    items: page(items),
    nextCursor:
      rows.length > adminPageSize && last
        ? [
            sort,
            ...order.keys.map((_, index) => asInt(last[`k${index}`])),
            String(last.id),
          ].join(":")
        : null,
    readAt: Date.now(),
    ...(total === undefined ? {} : { total }),
  };
}

function userListItem(
  env: ApiBindings,
  row: Record<string, unknown>,
): AdminUserListItem {
  return {
    id: String(row.id),
    externalId: String(row.external_id),
    username: String(row.username),
    displayName: String(row.display_name),
    avatarUrl: row.avatar_url === null ? null : String(row.avatar_url),
    active: row.active === 1 || row.active === true,
    admin: isAdministrator(
      env,
      String(row.provider ?? "linux_do"),
      String(row.external_id),
    ),
    createdAt: asInt(row.created_at),
    lastLoginAt: row.last_login_at === null ? null : asInt(row.last_login_at),
    trustLevel: row.trust_level === null ? null : asInt(row.trust_level),
    silenced: row.silenced === 1 || row.silenced === true,
    profileSeenAt:
      row.profile_seen_at === null ? null : asInt(row.profile_seen_at),
    fish:
      row.available_minor === null
        ? null
        : {
            availableMinor: asInt(row.available_minor),
            lockedMinor: asInt(row.locked_minor),
          },
    plus: row.plus === 1 || row.plus === true,
  };
}

async function userDetail(
  env: ApiBindings,
  id: string,
): Promise<{ user: AdminUserDetail }> {
  const [[user, counts], amounts, tips] = await Promise.all([
    env.DB.batch([
      env.DB.prepare(`SELECT ${USER_COLUMNS} ${USER_JOINS} WHERE u.id=?`).bind(
        id,
      ),
      env.DB.prepare(`SELECT
      (SELECT COUNT(*) FROM activities WHERE author_id=? AND reward_type='ldc' AND deleted_at IS NULL) AS authoredActivities,
      (SELECT COUNT(*) FROM claims c JOIN activities a ON a.id=c.activity_id AND a.reward_type='ldc' AND a.deleted_at IS NULL WHERE c.user_id=?) AS claims,
      (SELECT COUNT(*) FROM activity_registrations r JOIN activities a ON a.id=r.activity_id AND a.reward_type='ldc' AND a.deleted_at IS NULL WHERE r.user_id=?) AS registrations,
      (SELECT COUNT(*) FROM merchants WHERE author_id=? AND kind='author') AS merchants,
      -- Those made to them: not the conversions the 站长 is paid for.
      (SELECT COUNT(*) FROM payment_tasks p WHERE p.recipient_id IN (
        SELECT external_id FROM users WHERE id=? UNION ALL
        SELECT 'simulation:' || external_id FROM users WHERE id=?
      ) AND ${originalPaymentSql("p")}) AS paymentTasks`).bind(
        id,
        id,
        id,
        id,
        id,
        id,
      ),
    ]),
    accountHistorySummary(env, id),
    adminTipsOf(env, id),
  ]);
  const row = user?.results[0] as Record<string, unknown> | undefined;
  if (!row)
    throw new ActivityError(404, "ADMIN_USER_NOT_FOUND", "未找到用户。");
  const count = counts?.results[0] as Record<string, unknown> | undefined;
  return {
    user: {
      ...userListItem(env, row),
      counts: {
        authoredActivities: asInt(count?.authoredActivities),
        claims: asInt(count?.claims),
        registrations: asInt(count?.registrations),
        merchants: asInt(count?.merchants),
        paymentTasks: asInt(count?.paymentTasks),
      },
      amounts: { sent: amounts.sentAmount, received: amounts.receivedAmount },
      tips,
    },
  };
}

/** 转入🐟额's records of these payments' claims: read only when there are any. */
function conversionsOf(env: ApiBindings, rows: Record<string, unknown>[]) {
  return conversionsOfClaims(
    env,
    rows
      .filter((row) => row.conversion_id !== null || row.superseded_at !== null)
      .map((row) => String(row.claim_id)),
  );
}

/** Those stopped for want of the claimant's Credit account, as their sender sees them. */
function heldOf(env: ApiBindings, rows: Record<string, unknown>[]) {
  return paymentStandings(
    env,
    (rows as Parameters<typeof standingRow>[0][])
      .filter(
        (row) =>
          row.status === "attention" &&
          row.send_block_reason === "recipient" &&
          row.conversion_id === null,
      )
      .map(standingRow),
  );
}

/**
 * SQL: whose name a payment shows. A conversion's LDC goes to the 站长, but
 * it is its claimant's (claim-convert-design §2.2).
 */
const paidUserJoin = `LEFT JOIN users u ON u.provider='linux_do' AND u.external_id=CASE
  WHEN p.conversion_id IS NOT NULL THEN (
    SELECT cu.external_id FROM claims cc JOIN users cu ON cu.id=cc.user_id WHERE cc.id=p.claim_id)
  WHEN p.mode='simulation' AND p.recipient_id LIKE 'simulation:%'
    THEN substr(p.recipient_id,12) ELSE p.recipient_id END`;

function paymentFrom(
  row: Record<string, unknown>,
  conversions: Map<string, ClaimConversion>,
  held: Awaited<ReturnType<typeof paymentStandings>>,
): AdminPaymentListItem {
  const conversion = conversions.get(String(row.claim_id));
  const { resendUntil, convertsAfter } = held.get(String(row.id)) ?? {};
  return {
    id: String(row.id),
    source: row.source as AdminPaymentListItem["source"],
    mode: row.mode as "simulation" | "real",
    status: row.status as AdminPaymentListItem["status"],
    reason: row.reason === null ? null : String(row.reason),
    unknownOutcome: row.unknown_outcome === 1 || row.unknown_outcome === true,
    amount: formatAmount(asInt(row.amount_minor)),
    businessNo: String(row.business_no),
    externalOrderId:
      row.external_order_id === null ? null : String(row.external_order_id),
    activityId: row.activity_id === null ? null : String(row.activity_id),
    activityTitle:
      row.activity_title === null ? null : String(row.activity_title),
    merchantId: String(row.merchant_id),
    merchantLabel:
      row.merchant_label === null ? null : String(row.merchant_label),
    recipientId: String(row.recipient_id),
    recipientUsername:
      row.recipient_username === null ? null : String(row.recipient_username),
    currentRecipientUsername:
      row.current_recipient_username == null
        ? null
        : String(row.current_recipient_username),
    recipientDisplayName:
      row.current_recipient_display_name == null
        ? null
        : String(row.current_recipient_display_name),
    recipientAvatarUrl:
      row.current_recipient_avatar_url == null
        ? null
        : String(row.current_recipient_avatar_url),
    createdAt: asInt(row.created_at),
    nextRunAt: asInt(row.next_run_at),
    ...(conversion
      ? { conversion: paymentConversion(conversion, String(row.id)) }
      : {}),
    ...(resendUntil ? { resendUntil } : {}),
    ...(convertsAfter ? { convertsAfter } : {}),
  };
}

async function listPayments(
  env: ApiBindings,
  query: Record<string, string | undefined>,
): Promise<AdminCursorList<AdminPaymentListItem>> {
  const mode = parseFilter(adminPaymentModeSchema, query.mode ?? "all", "mode");
  const status = parseFilter(
    adminPaymentStatusSchema,
    query.status ?? "all",
    "status",
  );
  const exception = query.exception === "1";
  const cursor = parseCursor(query.cursor);
  const values: BindValue[] = [];
  const where: string[] = [];
  // The count joins only the tables its filters read: unlike the list (a
  // page of 21 rows), it would probe every join for every payment.
  const reads = new Set<"merchant" | "activity" | "user">();
  const q = (query.q ?? "").trim();
  if (q) {
    reads.add("activity");
    reads.add("user");
    const search = parseActivitySearch(q, env.APP_ORIGIN);
    // A raw UUID can identify a payment, merchant, user or activity. Only an
    // activity link/Emoji code unambiguously narrows the search to an activity.
    const uuid = normalizeActivityUuid(q);
    if (search.kind === "activity" && !uuid) {
      where.push("a.id=?");
      values.push(search.id);
    } else {
      where.push(
        "(p.id=? OR p.business_no=? OR p.external_order_id=? OR p.merchant_id=? OR a.id=? OR u.id=? OR p.recipient_id=?)",
      );
      const identifier = uuid ?? q;
      values.push(
        identifier,
        identifier,
        identifier,
        identifier,
        identifier,
        identifier,
        identifier,
      );
    }
  }
  const authorId = (query.authorId ?? "").trim();
  if (authorId) {
    reads.add("merchant");
    where.push("m.author_id=?");
    values.push(authorId);
  }
  const activityId = (query.activityId ?? "").trim();
  if (activityId) {
    reads.add("activity");
    where.push("a.id=?");
    values.push(activityId);
  }
  const merchantId = (query.merchantId ?? "").trim();
  if (merchantId) {
    where.push("p.merchant_id=?");
    values.push(merchantId);
  }
  const recipientId = (query.recipientId ?? "").trim();
  if (recipientId) {
    where.push("p.recipient_id IN (?,?)");
    values.push(
      recipientId,
      recipientId.startsWith("simulation:")
        ? recipientId
        : `simulation:${recipientId}`,
    );
  }
  const recipientUserId = (query.recipientUserId ?? "").trim();
  if (recipientUserId) {
    // The account's LINUX DO ID, as a real or a simulated payment holds it;
    // as userDetail counts them, without the conversions the 站长 is paid for.
    where.push(`p.recipient_id IN (
      SELECT external_id FROM users WHERE id=? AND provider='linux_do'
      UNION ALL SELECT 'simulation:' || external_id FROM users WHERE id=? AND provider='linux_do')
      AND ${originalPaymentSql("p")}`);
    values.push(recipientUserId, recipientUserId);
  }
  if (mode !== "all") {
    where.push("p.mode=?");
    values.push(mode);
  }
  if (status !== "all") {
    where.push("p.status=?");
    values.push(status);
  }
  if (exception) where.push("(p.unknown_outcome=1 OR p.status='attention')");
  if (query.anomaly === "unknown") where.push("p.unknown_outcome=1");
  if (query.anomaly === "attention") where.push("p.status='attention'");
  if (query.anomaly === "overdue") {
    where.push("p.status NOT IN ('confirmed','failed') AND p.created_at<=?");
    values.push(Date.now() - ADMIN_DIAGNOSTIC_THRESHOLDS.paymentWaitMs - 1);
  }
  if (query.anomaly === "undelivered")
    where.push(
      "EXISTS(SELECT 1 FROM payment_outbox o WHERE o.task_id=p.id AND o.delivered_at IS NULL AND o.created_at<=?)",
    );
  if (query.anomaly === "undelivered")
    values.push(Date.now() - ADMIN_DIAGNOSTIC_THRESHOLDS.outboxWaitMs - 1);
  // 转入🐟额 (claim-convert-design §11): found from its records, few beside
  // the payments. `p.conversion_id IS NOT NULL` would walk every payment.
  if (query.anomaly === "conversion")
    where.push(`p.id IN (
      SELECT q.id FROM claim_conversions v JOIN payment_tasks q ON q.conversion_id=v.id
      UNION ALL SELECT v.task_id FROM claim_conversions v WHERE v.via='direct')`);
  if (query.anomaly === "conversion_refused")
    where.push(
      `p.conversion_id IN (SELECT v.id FROM claim_conversions v WHERE ${refusedLatelySql()})`,
    );
  const joins = {
    merchant: "LEFT JOIN merchants m ON m.id=p.merchant_id",
    activity: `LEFT JOIN claims c ON c.id=p.claim_id
    LEFT JOIN activities a ON a.id=c.activity_id AND a.reward_type='ldc' AND a.deleted_at IS NULL`,
    user: paidUserJoin,
  };
  const count = cursor
    ? null
    : env.DB.prepare(`SELECT COUNT(*) AS count FROM payment_tasks p
      ${[...reads].map((table) => joins[table]).join("\n")}
      ${where.length ? `WHERE ${where.join(" AND ")}` : ""}`).bind(...values);
  appendCursor(where, values, cursor, "p");
  const { rows, total } = await rowsWithTotal(
    env,
    env.DB.prepare(`SELECT p.id,p.source,p.mode,p.status,p.reason,p.unknown_outcome,
    p.amount_minor,p.business_no,p.external_order_id,p.merchant_id,m.label AS merchant_label,
    p.recipient_id,p.recipient_username,u.username AS current_recipient_username,
    u.display_name AS current_recipient_display_name,u.avatar_url AS current_recipient_avatar_url,
    p.created_at,p.next_run_at,p.claim_id,p.conversion_id,p.superseded_at,
    p.send_block_reason,p.confirmed_at,
    a.id AS activity_id,a.title AS activity_title
    FROM payment_tasks p
    ${Object.values(joins).join("\n")}
    ${where.length ? `WHERE ${where.join(" AND ")}` : ""}
    ORDER BY p.created_at DESC,p.id DESC LIMIT ${adminPageSize + 1}`).bind(
      ...values,
    ),
    count,
  );
  const [conversions, held] = await Promise.all([
    conversionsOf(env, rows),
    heldOf(env, rows),
  ]);
  const items = rows.map((row) => paymentFrom(row, conversions, held));
  return {
    items: page(items),
    nextCursor: nextCursor(items),
    readAt: Date.now(),
    ...(total === undefined ? {} : { total }),
  };
}

async function paymentDetail(
  env: ApiBindings,
  id: string,
  attemptsCursor: string | undefined,
): Promise<AdminPaymentDetailResponse> {
  const cursor = parseCursor(attemptsCursor);
  const [payment, attempts] = await env.DB.batch([
    env.DB.prepare(`SELECT p.id,p.source,p.claim_id,p.acceptance_id,p.withdrawal_id,p.mode,p.status,p.reason,p.unknown_outcome,
      p.amount_minor,p.business_no,p.external_order_id,p.merchant_id,m.label AS merchant_label,
      m.client_id AS merchant_client_id,
      p.recipient_id,p.recipient_username,u.username AS current_recipient_username,
      u.display_name AS current_recipient_display_name,u.avatar_url AS current_recipient_avatar_url,
      p.created_at,p.next_run_at,
      p.attempt_count,p.reconciliation_count,p.next_action,p.next_send_at,p.next_query_at,p.send_block_reason,
      p.order_observed_at,p.order_evidence,p.send_acknowledged_at,p.confirmed_at,
      p.conversion_id,p.superseded_at,
      a.id AS activity_id,a.title AS activity_title,
      json_extract(a.config,'$.money.mode') AS money_mode
      FROM payment_tasks p
      LEFT JOIN merchants m ON m.id=p.merchant_id
      LEFT JOIN claims c ON c.id=p.claim_id
      LEFT JOIN activities a ON a.id=c.activity_id AND a.reward_type='ldc' AND a.deleted_at IS NULL
      ${paidUserJoin}
      WHERE p.id=?`).bind(id),
    env.DB.prepare(`SELECT id,operation,outcome,reason,http_status,purpose,credential_version,started_at,finished_at
      FROM payment_attempts WHERE task_id=?
      ${cursor ? "AND (started_at < ? OR (started_at = ? AND id < ?))" : ""}
      ORDER BY started_at DESC,id DESC LIMIT ${adminPageSize + 1}`).bind(
      id,
      ...(cursor ? [cursor.createdAt, cursor.createdAt, cursor.id] : []),
    ),
  ]);
  const row = payment?.results[0] as Record<string, unknown> | undefined;
  if (!row)
    throw new ActivityError(404, "ADMIN_PAYMENT_NOT_FOUND", "未找到付款。");
  const attemptItems = (
    (attempts?.results ?? []) as Array<Record<string, unknown>>
  ).map((attempt): AdminPaymentAttempt & Cursor => ({
    id: String(attempt.id),
    operation: attempt.operation as "send" | "query",
    outcome: attempt.outcome as AdminPaymentAttempt["outcome"],
    reason: attempt.reason === null ? null : String(attempt.reason),
    httpStatus:
      attempt.http_status === null ? null : asInt(attempt.http_status),
    purpose: attempt.purpose as "recovery" | "probe",
    credentialVersion: asInt(attempt.credential_version),
    startedAt: asInt(attempt.started_at),
    createdAt: asInt(attempt.started_at),
    finishedAt:
      attempt.finished_at === null ? null : asInt(attempt.finished_at),
  }));
  const base = paymentFrom(
    row,
    await conversionsOf(env, [row]),
    await heldOf(env, [row]),
  );
  // What the 红包's sender sees of it (付款详情): its state in words, its
  // steps and the latest 20 requests, read the same way. A row that view
  // cannot read (an inconsistent source, say) still shows its own fields.
  // A 🐟额 转出 has no sender's view: its own record is in 🐟额.
  const lastSend = await latestSendOf(env, base.id);
  const view =
    base.source === "withdrawal"
      ? null
      : await merchantPaymentDetail(env, base.merchantId, base.id).catch(
          (error: unknown) => {
            console.log("admin.payment_view_failed", {
              taskId: base.id,
              reason: error instanceof Error ? error.message : "unknown",
            });
            return null;
          },
        );
  return {
    draw: row.money_mode === "timed_draw",
    view,
    payment: {
      ...base,
      merchantClientId:
        row.merchant_client_id == null ? null : String(row.merchant_client_id),
      claimId: row.claim_id === null ? null : String(row.claim_id),
      acceptanceId:
        row.acceptance_id === null ? null : String(row.acceptance_id),
      withdrawalId:
        row.withdrawal_id == null ? null : String(row.withdrawal_id),
      attemptCount: asInt(row.attempt_count),
      reconciliationCount: asInt(row.reconciliation_count),
      nextAction: row.next_action as "query" | "send" | "none",
      nextSendAt: row.next_send_at === null ? null : asInt(row.next_send_at),
      nextQueryAt: row.next_query_at === null ? null : asInt(row.next_query_at),
      sendBlockReason:
        row.send_block_reason === null ? null : String(row.send_block_reason),
      orderObservedAt:
        row.order_observed_at === null ? null : asInt(row.order_observed_at),
      orderEvidence: row.order_evidence as
        | "receipt"
        | "query"
        | "duplicate"
        | null,
      sendAcknowledgedAt:
        row.send_acknowledged_at === null
          ? null
          : asInt(row.send_acknowledged_at),
      confirmedAt: row.confirmed_at === null ? null : asInt(row.confirmed_at),
      attempts: page(attemptItems),
      nextAttemptsCursor: nextCursor(attemptItems),
      lastSend,
    },
  };
}

/**
 * 🐟额 settings as the audit lists them: flags and numbers, and (in changes
 * made before invitations replaced it) the allowlist's switch and size.
 */
function balanceAuditValues(json: unknown): Record<string, boolean | number> {
  const value = (json ?? {}) as Record<string, unknown>;
  return {
    topupEnabled: value.topupEnabled === true,
    withdrawEnabled: value.withdrawEnabled === true,
    topupFeePercent: Number(value.topupFeePercent ?? 0),
    withdrawFeePercent: Number(value.withdrawFeePercent ?? 0),
    withdrawMaxMinor: Number(value.withdrawMaxMinor ?? 0),
    // 🐟额红包 (0033): changes from before it have no such field.
    ...("hongbaoEnabled" in value
      ? { hongbaoEnabled: value.hongbaoEnabled === true }
      : {}),
    ...("transferEnabled" in value
      ? { transferEnabled: value.transferEnabled === true }
      : {}),
    // 附带网页 (0046): the same.
    ...("pageEnabled" in value
      ? { pageEnabled: value.pageEnabled === true }
      : {}),
    // 打赏 (0059): the same.
    ...("tipEnabled" in value ? { tipEnabled: value.tipEnabled === true } : {}),
    ...("tipPasswordFreeEnabled" in value
      ? { tipPasswordFreeEnabled: value.tipPasswordFreeEnabled === true }
      : {}),
    // 验证 LINUX DO Credit 账户 (0078): the same.
    ...("creditVerifyEnabled" in value
      ? { creditVerifyEnabled: value.creditVerifyEnabled === true }
      : {}),
    // 转入对所有人开放 (0079): the same.
    ...("topupOpenEnabled" in value
      ? { topupOpenEnabled: value.topupOpenEnabled === true }
      : {}),
    // 加注 (0080): the same.
    ...("raiseEnabled" in value
      ? { raiseEnabled: value.raiseEnabled === true }
      : {}),
    // 发放失败转入🐟额 (0081) and its rate: the same.
    ...("claimConvertEnabled" in value
      ? { claimConvertEnabled: value.claimConvertEnabled === true }
      : {}),
    ...("claimConvertFeePercent" in value
      ? { claimConvertFeePercent: Number(value.claimConvertFeePercent) }
      : {}),
    ...("allowlistEnabled" in value
      ? {
          allowlistEnabled: value.allowlistEnabled === true,
          allowlistCount: Array.isArray(value.allowlist)
            ? value.allowlist.length
            : 0,
        }
      : {}),
  };
}

/** 判定器设置 as the audit lists them (redesign/07 §10). */
function judgeAuditValues(json: unknown): Record<string, boolean | number> {
  const value = (json ?? {}) as Record<string, unknown>;
  return {
    enabled: value.enabled === true,
    dailyOpenLimit: Number(value.dailyOpenLimit ?? 0),
    // One number for everyone, PLUS too, before 2026-11-07.
    dailyOpenLimitPlus: Number(
      value.dailyOpenLimitPlus ?? value.dailyOpenLimit ?? 0,
    ),
    dailyDeployLimit: Number(value.dailyDeployLimit ?? 0),
    // One number for everyone, PLUS too, before 2026-10-28.
    dailyDeployLimitPlus: Number(
      value.dailyDeployLimitPlus ?? value.dailyDeployLimit ?? 0,
    ),
    monthlyLimit: Number(value.monthlyLimit ?? 0),
  };
}

/** 发放份数's settings as the audit lists them (docs/send-quota-design.md §6). */
function shareQuotaAuditValues(
  json: unknown,
): Record<string, boolean | number> {
  const value = (json ?? {}) as Record<string, unknown>;
  return {
    enabled: value.enabled === true,
    ...Object.fromEntries(
      [
        "weeklyShares",
        "weeklySharesPlus",
        "smallShares",
        "smallMinor",
        "largeShares",
        "largeMinor",
        "packDays",
      ].map((key) => [key, Number(value[key] ?? 0)]),
    ),
  };
}

async function audit(
  env: ApiBindings,
  query: z.infer<typeof adminAuditQuerySchema>,
): Promise<AdminCursorList<AdminAuditEntry>> {
  const type = parseFilter(adminAuditTypeSchema, query.type ?? "all", "type");
  const actor = (query.actorUserId ?? query.actor ?? "").trim();
  const cursor = parseAuditCursor(query.cursor);
  const actorWhere = actor
    ? "AND (c.actor_user_id=? OR u.display_name LIKE ? ESCAPE '\\')"
    : "";
  const actorValues = actor ? [actor, like(actor)] : [];
  const from = parseOptionalSafeInt(query.from, "from");
  const to = parseOptionalSafeInt(query.to, "to");
  const dateWhere = [
    from === null ? "" : "AND c.created_at>=?",
    to === null ? "" : "AND c.created_at<=?",
  ]
    .filter(Boolean)
    .join(" ");
  const dateValues = [
    ...(from === null ? [] : [from]),
    ...(to === null ? [] : [to]),
  ];
  const cursorSql = cursor
    ? "AND (c.created_at<? OR (c.created_at=? AND c.id<?))"
    : "";
  const cursorValues: BindValue[] = cursor
    ? [cursor.createdAt, cursor.createdAt, cursor.id]
    : [];
  // Each kind of change from its own table, merged newest first.
  const sources = [
    {
      type: "attempt_rate_limits" as const,
      columns: `c.previous_home_interval_seconds,c.home_interval_seconds,
        c.previous_activity_interval_seconds,c.activity_interval_seconds`,
      table: "attempt_rate_limit_changes",
      values: (row: Record<string, unknown>) => ({
        before: {
          homeIntervalSeconds: asInt(row.previous_home_interval_seconds),
          activityIntervalSeconds: asInt(
            row.previous_activity_interval_seconds,
          ),
        },
        after: {
          homeIntervalSeconds: asInt(row.home_interval_seconds),
          activityIntervalSeconds: asInt(row.activity_interval_seconds),
        },
      }),
    },
    {
      type: "balance_settings" as const,
      columns: "c.previous,c.next",
      table: "balance_setting_changes",
      values: (row: Record<string, unknown>) => ({
        before: balanceAuditValues(JSON.parse(String(row.previous))),
        after: balanceAuditValues(JSON.parse(String(row.next))),
      }),
    },
    {
      type: "judge_settings" as const,
      columns: "c.previous,c.next",
      table: "judge_setting_changes",
      values: (row: Record<string, unknown>) => ({
        before: judgeAuditValues(JSON.parse(String(row.previous))),
        after: judgeAuditValues(JSON.parse(String(row.next))),
      }),
    },
    {
      type: "share_quota_settings" as const,
      columns: "c.previous,c.next",
      table: "share_quota_setting_changes",
      values: (row: Record<string, unknown>) => ({
        before: shareQuotaAuditValues(JSON.parse(String(row.previous))),
        after: shareQuotaAuditValues(JSON.parse(String(row.next))),
      }),
    },
    // 停用 of a 代码判定红包 (07 §10): kept on the 红包's own code row.
    {
      type: "code_stop" as const,
      columns: "c.title",
      table: `(SELECT j.activity_id AS id, j.stopped_by_user_id AS actor_user_id,
        j.stopped_at AS created_at, 0 AS previous_version, 0 AS next_version, a.title
        FROM activity_code j JOIN activities a ON a.id = j.activity_id
        WHERE j.stopped_at IS NOT NULL)`,
      values: (row: Record<string, unknown>) => ({
        before: {},
        after: {},
        activity: { id: String(row.id), title: String(row.title) },
      }),
    },
    // 判定器广场's 撤下, 恢复 and 精选 (judge-square §15.4).
    {
      type: "judge_square" as const,
      columns: "c.judge_id, c.action, c.name, c.reason, c.n",
      table: `(SELECT id, actor_user_id, created_at, 0 AS previous_version, 0 AS next_version,
        judge_id, action, name, reason, n FROM judge_square_changes)`,
      values: (row: Record<string, unknown>) => ({
        before: {},
        after: {},
        judge: {
          id: String(row.judge_id),
          name: String(row.name),
          action: String(row.action) as NonNullable<
            AdminAuditEntry["judge"]
          >["action"],
          reason: row.reason == null ? null : String(row.reason),
          n: row.n == null ? null : asInt(row.n),
        },
      }),
    },
    // 施工中 (docs/roadmap-design.md §4): the 站长's moves on its items.
    {
      type: "roadmap" as const,
      columns: "c.item_id, c.action, c.title, c.reason",
      table: `(SELECT id, actor_user_id, created_at, 0 AS previous_version, 0 AS next_version,
        item_id, action, title, reason FROM roadmap_changes)`,
      values: (row: Record<string, unknown>) => ({
        before: {},
        after: {},
        roadmap: {
          id: String(row.item_id),
          title: String(row.title),
          action: String(row.action) as NonNullable<
            AdminAuditEntry["roadmap"]
          >["action"],
          reason: row.reason == null ? null : String(row.reason),
        },
      }),
    },
    // 三方积分 (docs/third-party-points-design.md §17): the 站长's own moves
    // from its 操作记录.
    {
      type: "points" as const,
      columns: "c.system_id, c.action, c.note, c.name",
      table: `(SELECT e.id, e.actor_id AS actor_user_id, e.at AS created_at,
        0 AS previous_version, 0 AS next_version, e.system_id, e.action, e.note, s.name
        FROM points_events e JOIN points_systems s ON s.id = e.system_id
        WHERE e.actor = 'admin')`,
      values: (row: Record<string, unknown>) => ({
        before: {},
        after: {},
        points: {
          id: String(row.system_id),
          name: String(row.name),
          action: String(row.action),
          note: row.note == null ? null : String(row.note),
        },
      }),
    },
    // 站长停用打赏卡 (docs/tip-design.md §12): kept on the card's row.
    {
      type: "tip_stop" as const,
      columns: "c.code,c.name,c.stop_reason",
      table: `(SELECT id, stopped_by_admin_id AS actor_user_id, stopped_at AS created_at,
        0 AS previous_version, 0 AS next_version, code, name, stop_reason
        FROM tip_cards WHERE stopped_by_admin_id IS NOT NULL)`,
      values: (row: Record<string, unknown>) => ({
        before: {},
        after: {},
        tipCard: {
          code: String(row.code),
          name: String(row.name),
          reason: row.stop_reason == null ? null : String(row.stop_reason),
        },
      }),
    },
    // 停用附带网页 (docs/attached-page-design.md): kept on the 红包's row.
    {
      type: "page_stop" as const,
      columns: "c.title",
      table: `(SELECT id, page_stopped_by_user_id AS actor_user_id,
        page_stopped_at AS created_at, 0 AS previous_version, 0 AS next_version, title
        FROM activities WHERE page_stopped_at IS NOT NULL)`,
      values: (row: Record<string, unknown>) => ({
        before: {},
        after: {},
        activity: { id: String(row.id), title: String(row.title) },
      }),
    },
  ].filter((source) => type === "all" || source.type === type);
  const read = await Promise.all(
    sources.map((source) =>
      rowsWithTotal(
        env,
        env.DB.prepare(`SELECT c.id,c.actor_user_id,u.display_name AS actorDisplayName,
        u.avatar_url AS actorAvatarUrl,c.previous_version,c.next_version,c.created_at,
        ${source.columns}
        FROM ${source.table} c LEFT JOIN users u ON u.id=c.actor_user_id
        WHERE 1=1 ${dateWhere} ${actorWhere} ${cursorSql}
        ORDER BY c.created_at DESC,c.id DESC LIMIT ${adminPageSize + 1}`).bind(
          ...dateValues,
          ...actorValues,
          ...cursorValues,
        ),
        cursor
          ? null
          : env.DB.prepare(`SELECT COUNT(*) AS count
            FROM ${source.table} c LEFT JOIN users u ON u.id=c.actor_user_id
            WHERE 1=1 ${dateWhere} ${actorWhere}`).bind(
              ...dateValues,
              ...actorValues,
            ),
      ).then(({ rows, total }) => ({ source, rows, total })),
    ),
  );
  const items = read
    .flatMap(({ source, rows }) =>
      rows.map((row): AdminAuditEntry & Cursor => ({
        id: String(row.id),
        type: source.type,
        actorUserId: String(row.actor_user_id),
        actorDisplayName:
          row.actorDisplayName === null
            ? String(row.actor_user_id)
            : String(row.actorDisplayName),
        actorAvatarUrl:
          row.actorAvatarUrl == null ? null : String(row.actorAvatarUrl),
        previousVersion: asInt(row.previous_version),
        nextVersion: asInt(row.next_version),
        ...source.values(row),
        createdAt: asInt(row.created_at),
      })),
    )
    // As SQLite orders them: newest first, then id by its bytes.
    .sort((left, right) =>
      right.createdAt !== left.createdAt
        ? right.createdAt - left.createdAt
        : right.id > left.id
          ? 1
          : right.id < left.id
            ? -1
            : 0,
    );
  const total = cursor
    ? undefined
    : read.reduce((sum, { total }) => sum + (total ?? 0), 0);
  const pageItems = page(items);
  const last = pageItems.at(-1);
  return {
    items: pageItems,
    nextCursor:
      items.length > adminPageSize && last
        ? encodeAuditCursor({
            createdAt: last.createdAt,
            type: last.type,
            id: last.id,
          })
        : null,
    readAt: Date.now(),
    ...(total === undefined ? {} : { total }),
  };
}

export const adminRoutes = new Hono<ApiContext>()
  .use("/admin/*", async (c, next) => {
    c.header("Cache-Control", "no-store");
    await requireAdmin(c);
    await next();
  })
  .get("/admin/overview", async (c) => c.json(await overview(c.env)))
  .get("/admin/activities", async (c) =>
    c.json(
      await listActivities(
        c.env,
        parseAdminQuery(adminActivitiesQuerySchema, c.req.query()),
      ),
    ),
  )
  .get("/admin/activities/:id", async (c) =>
    c.json(await activityDetail(c.env, c.req.param("id"))),
  )
  // 停用附带网页 (docs/attached-page-design.md §1): for good.
  // 站长 stops a 打赏卡 (docs/tip-design.md §12): its owner sees why and
  // cannot start it again.
  .post(
    "/admin/tip-cards/:code/stop",
    validator("json", (value) => {
      const parsed = adminStopTipCardSchema.safeParse(value);
      if (!parsed.success)
        throw new ActivityError(
          400,
          "INVALID_STOP_REASON",
          parsed.error.issues[0]?.message ?? "写一下停用的原因",
        );
      return parsed.data;
    }),
    async (c) => {
      const session = await requireAdmin(c);
      assertCsrf(c, session);
      await adminStopCard(
        c.env,
        session.user.id,
        c.req.param("code"),
        c.req.valid("json").reason,
      );
      return c.json({ stopped: true as const });
    },
  )
  .post("/admin/activities/:id/stop-page", async (c) => {
    const session = await requireAdmin(c);
    assertCsrf(c, session);
    return c.json(
      await stopAttachedPage(c.env, c.req.param("id"), session.user.id),
    );
  })
  .get("/admin/users", async (c) =>
    c.json(
      await listUsers(
        c.env,
        parseAdminQuery(adminUsersQuerySchema, c.req.query()),
      ),
    ),
  )
  .get("/admin/users/:id", async (c) =>
    c.json(await userDetail(c.env, c.req.param("id"))),
  )
  .get("/admin/payments", async (c) =>
    c.json(
      await listPayments(
        c.env,
        parseAdminQuery(adminPaymentsQuerySchema, c.req.query()),
      ),
    ),
  )
  .get(
    "/admin/payments/:id",
    validator("query", (query) =>
      parseAdminQuery(adminPaymentDetailQuerySchema, query),
    ),
    async (c) =>
      c.json(
        await paymentDetail(
          c.env,
          c.req.param("id"),
          c.req.valid("query").attemptsCursor,
        ),
      ),
  )
  .get("/admin/audit", async (c) =>
    c.json(
      await audit(c.env, parseAdminQuery(adminAuditQuerySchema, c.req.query())),
    ),
  )
  .get("/admin/rate-limits", async (c) => c.json(await readConfig(c.env)))
  .patch("/admin/rate-limits", async (c) => {
    const session = await requireAdmin(c);
    assertCsrf(c, session);
    const input = updateAttemptRateLimitsSchema.safeParse(
      await c.req.json().catch(() => null),
    );
    if (!input.success)
      throw new ActivityValidationError(
        input.error.issues.map((issue) => ({
          path: issue.path.join("."),
          message: issue.message,
        })),
      );
    const { expectedVersion, homeIntervalSeconds, activityIntervalSeconds } =
      input.data;
    try {
      await c.env.DB.batch([
        c.env.DB.prepare(`SELECT json(CASE WHEN EXISTS(
          SELECT 1 FROM attempt_rate_limits WHERE id='global' AND version=?
        ) THEN '{}' ELSE '' END)`).bind(expectedVersion),
        c.env.DB.prepare(`INSERT INTO attempt_rate_limit_changes
          (id,actor_user_id,previous_version,next_version,previous_home_interval_seconds,
          home_interval_seconds,previous_activity_interval_seconds,activity_interval_seconds,created_at)
          SELECT ?,?,version,version+1,home_interval_seconds,?,activity_interval_seconds,?,${databaseNow}
          FROM attempt_rate_limits WHERE id='global'`).bind(
          crypto.randomUUID(),
          session.user.id,
          homeIntervalSeconds,
          activityIntervalSeconds,
        ),
        c.env.DB.prepare(`UPDATE attempt_rate_limits SET version=version+1,
          home_interval_seconds=?,activity_interval_seconds=?,updated_at=${databaseNow},updated_by_user_id=?
          WHERE id='global' AND version=?`).bind(
          homeIntervalSeconds,
          activityIntervalSeconds,
          session.user.id,
          expectedVersion,
        ),
      ]);
    } catch (error) {
      const current = await readConfig(c.env);
      if (current.config.version !== expectedVersion)
        throw new ActivityError(
          409,
          "RATE_LIMIT_CONFIG_CONFLICT",
          "网站设置已发生变化，请刷新后再试。当前输入已保留。",
        );
      throw error;
    }
    return c.json(await readConfig(c.env));
  });
