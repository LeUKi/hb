import {
  type ActivitySummary,
  ADMIN_DIAGNOSTIC_THRESHOLDS,
  type AdminActivityDetail,
  type AdminActivityListItem,
  type AdminCursorList,
  adminActivityStatusSchema,
  adminPageSize,
  adminRewardTypeSchema,
} from "@hb/contracts";
import { inArray } from "drizzle-orm";
import { ActivityError } from "../activities/errors";
import {
  activityListFields,
  activityListStatusCaseSql,
} from "../activities/history-query";
import { activityStatus, projectActivitySummary } from "../activities/service";
import type { ActivityRow } from "../activities/storage";
import { createDb } from "../db/client";
import { activities } from "../db/schema";
import type { ApiBindings } from "../env";
import { withPoolLeft } from "../judge/ledger";
import { listedPaymentSql, listedStateSql } from "../payments/current";
import {
  activityAuthor,
  appendCursor,
  asInt,
  type BindValue,
  like,
  nextCursor,
  page,
  parseActivitySearch,
  parseCursor,
  parseFilter,
  rowsWithTotal,
} from "./query";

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

export async function listActivities(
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

export async function activityDetail(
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
