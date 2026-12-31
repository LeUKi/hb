import {
  type ActivitySummary,
  ADMIN_ACTIVITY_COUNT_LIMIT,
  type AdminActivitiesQuery,
  type AdminActivityDetail,
  type AdminActivityList,
  type AdminActivityListItem,
  adminActivityFrom,
  adminDayRange,
  adminPageSize,
} from "@hb/contracts";
import { inArray } from "drizzle-orm";
import { ActivityError } from "../activities/errors";
import {
  activityListFields,
  activityListStatusCaseSql,
} from "../activities/history-query";
import { databaseNow } from "../activities/lifecycle";
import { activityStatus, projectActivitySummary } from "../activities/service";
import type { ActivityRow } from "../activities/storage";
import { createDb } from "../db/client";
import { activities } from "../db/schema";
import type { ApiBindings } from "../env";
import { endWaitsSql } from "../judge/ending";
import { withPoolLeft } from "../judge/ledger";
import { pausedByWakeSql } from "../judge/pause";
import { listedPaymentSql, listedStateSql } from "../payments/current";
import {
  activityAuthor,
  asInt,
  type BindValue,
  contains,
  encodeCursor,
  page,
  parseActivitySearch,
  parseCursor,
  rowsWithTotal,
} from "./query";
import { drawOverdueBefore, drawOverdueSql } from "./waiting";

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

/** SQL: a 红包's whole amount in 分, its 加注 in it, as its list row says. */
const AMOUNT_SQL = `(CASE json_extract(a.config,'$.money.mode')
    WHEN 'custom' THEN (SELECT COALESCE(SUM(CAST(ROUND(m.value*100) AS INTEGER)),0)
      FROM json_each(a.config,'$.money.amounts') m)
    ELSE COALESCE(CAST(ROUND(json_extract(a.config,'$.money.totalAmount')*100) AS INTEGER),0)
  END + a.raised_minor)`;

/** SQL: 红包 opened and not ended yet. */
const RUNNING_SQL = `SELECT id FROM activities INDEXED BY activities_running_idx WHERE reward_type='ldc'
  AND deleted_at IS NULL AND opened_at IS NOT NULL AND ended_at IS NULL`;

/**
 * SQL: the few 红包 a filter can only match among, each set found by an
 * index over open rows, so that a filter with a handful of matches does not
 * read every 红包 ever sent looking for them. None: newest first over all.
 * The indexes are named: with no statistics SQLite reads the table instead.
 */
const AMONG = {
  // Draws are 进行中 until their result is out, ended or not.
  active: `${RUNNING_SQL} UNION SELECT id FROM activities INDEXED BY activities_unfinished_draw_idx
    WHERE deleted_at IS NULL AND opened_at IS NOT NULL AND draw_state IN ('waiting','settling')`,
  // Past its deadline but not swept yet counts as ended too.
  ended: `${RUNNING_SQL} UNION SELECT id FROM activities INDEXED BY activities_unarchived_idx WHERE reward_type='ldc'
    AND deleted_at IS NULL AND opened_at IS NOT NULL AND ended_at IS NOT NULL AND archived_at IS NULL`,
  draw: `SELECT a.id FROM activities a WHERE ${drawOverdueSql}`,
  // 付款's own 发放异常 filter, and 三方积分's 结果不明.
  failed: `SELECT id,COUNT(*) AS failing FROM (
      SELECT c.activity_id AS id FROM payment_tasks p CROSS JOIN claims c ON c.id=p.claim_id
        WHERE p.status='attention'
      UNION ALL SELECT activity_id FROM points_payments WHERE status='unknown'
    ) GROUP BY id`,
  sender: `SELECT id FROM activities WHERE author_id IN (
    SELECT id FROM users WHERE lower(username)=lower(?))`,
};

/** Which 红包 match, as SQL: where they are looked for, and what keeps one. */
function matching(env: ApiBindings, query: AdminActivitiesQuery) {
  const where = ["a.reward_type='ldc'", "a.deleted_at IS NULL"];
  const values: BindValue[] = [];
  const keep = (condition: string, ...bound: BindValue[]) => {
    where.push(condition);
    values.push(...bound);
  };
  // Bound before the conditions': it is written first.
  let among: { sql: string; values: BindValue[] } | null = null;
  const status = query.status ?? "all";
  if (query.anomaly === "failed") among = { sql: AMONG.failed, values: [] };
  else if (query.anomaly === "draw")
    among = { sql: AMONG.draw, values: [drawOverdueBefore()] };
  else if (status === "active" || status === "ended")
    among = { sql: AMONG[status], values: [] };

  const search = parseActivitySearch(query.q ?? "", env.APP_ORIGIN);
  if (search.kind === "activity") keep("a.id=?", search.id);
  else if (search.kind === "topic")
    keep("a.topic_id=? AND a.post_number=?", search.topicId, search.postNumber);
  else if (search.kind === "title") {
    // "@name" is its sender, by index; plain words may be either's, and a
    // title holding them is only found by reading the titles.
    const name = search.title.replace(/^@/u, "");
    if (search.title.startsWith("@") && name) {
      if (among)
        keep(
          "a.author_id IN (SELECT id FROM users WHERE lower(username)=lower(?))",
          name,
        );
      else among = { sql: AMONG.sender, values: [name] };
    } else
      keep(
        `(${contains("a.title")} OR a.author_id IN (SELECT id FROM users WHERE lower(username)=lower(?)))`,
        search.title,
        name,
      );
  }
  if (query.authorId) keep("a.author_id=?", query.authorId);
  if (status !== "all")
    keep(`(${activityListStatusCaseSql(Date.now(), "a")})=?`, status);
  if (query.funding) keep("a.funding=?", query.funding);
  if (query.play === "code") keep("a.participation_mode='code'");
  else if (query.play)
    keep("json_extract(a.config,'$.money.mode')=?", query.play);
  const sort = query.sort ?? "new";
  const days = adminDayRange(
    adminActivityFrom(sort, query.from, query.to),
    query.to,
  );
  if (days.from !== null) keep("a.created_at>=?", days.from);
  if (days.before !== null) keep("a.created_at<?", days.before);
  // Every 三方积分 counts in its own unit: none compares with LDC.
  if (sort === "amount" && !query.funding) keep("a.funding!='points'");
  return {
    from: among
      ? `(${among.sql}) k CROSS JOIN activities a ON a.id=k.id`
      : "activities a",
    where: where.join(" AND "),
    values: [...(among?.values ?? []), ...values],
    failing: query.anomaly === "failed" ? "k.failing" : "NULL",
  };
}

export async function listActivities(
  env: ApiBindings,
  query: AdminActivitiesQuery,
): Promise<AdminActivityList> {
  const cursor = parseCursor(query.cursor);
  const { from, where, values, failing } = matching(env, query);
  // What the page is in the order of, then the id: the cursor's two parts.
  const order =
    query.sort === "amount"
      ? AMOUNT_SQL
      : query.sort === "claimed"
        ? "a.claimed_count"
        : "a.created_at";
  const newest = order === "a.created_at";
  const matches = `SELECT a.id AS id,${order} AS value,${failing} AS failing FROM ${from} WHERE ${where}`;
  // By time the index is read from the cursor on; the other two orders
  // work their value out for each match (adminActivityFrom keeps them few).
  const picked = newest
    ? `${matches}${cursor ? " AND (a.created_at,a.id)<(?,?)" : ""}
      ORDER BY a.created_at DESC,a.id DESC LIMIT ${adminPageSize + 1}`
    : `SELECT id,value,failing FROM (${matches})${cursor ? " WHERE (value,id)<(?,?)" : ""}
      ORDER BY value DESC,id DESC LIMIT ${adminPageSize + 1}`;
  const { rows, total } = await rowsWithTotal(
    env,
    env.DB.prepare(`SELECT picked.value AS sortValue,picked.failing,
    a.id,a.title,a.author_id,u.display_name AS authorDisplayName,
    u.username AS authorUsername,u.avatar_url AS authorAvatarUrl,
    a.participation_mode,a.reward_type,a.payment_mode,a.total_count,a.claimed_count,a.registered_count,
    a.draw_state,a.topic_id,a.post_number,a.created_at,a.opened_at,a.ended_at,a.archived_at,
    ${activityListStatusCaseSql(Date.now(), "a")} AS lifecycle
    FROM (${picked}) picked CROSS JOIN activities a ON a.id=picked.id JOIN users u ON u.id=a.author_id
    ORDER BY picked.value DESC,picked.id DESC`).bind(
      ...values,
      ...(cursor ? [cursor.createdAt, cursor.id] : []),
    ),
    // Counted only so far: how many exactly past that helps nobody, and
    // the count would grow with every 红包 ever sent.
    cursor
      ? null
      : env.DB.prepare(`SELECT COUNT(*) AS count FROM (SELECT 1 FROM ${from}
      WHERE ${where} LIMIT ${ADMIN_ACTIVITY_COUNT_LIMIT + 1})`).bind(...values),
  );
  const shown = page(rows);
  const summaries = await activitySummaries(
    env,
    shown.map((row) => String(row.id)),
  );
  const items = shown.map((row) => ({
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
    ...(row.failing === null ? {} : { failing: asInt(row.failing) }),
  }));
  const last = shown.at(-1);
  return {
    items: items.flatMap((item) => {
      // Deleted between the two reads: left out.
      const summary = summaries.get(item.id);
      return summary ? [{ ...item, summary }] : [];
    }),
    nextCursor:
      rows.length > adminPageSize && last
        ? encodeCursor({
            createdAt: asInt(last.sortValue),
            id: String(last.id),
          })
        : null,
    readAt: Date.now(),
    ...(total === undefined
      ? {}
      : total > ADMIN_ACTIVITY_COUNT_LIMIT
        ? { total: ADMIN_ACTIVITY_COUNT_LIMIT, totalOver: true as const }
        : { total }),
  };
}

export async function activityDetail(
  env: ApiBindings,
  id: string,
): Promise<{ activity: AdminActivityDetail }> {
  const lifecycleSql = activityListStatusCaseSql(Date.now(), "a");
  const state = listedStateSql("p");
  const [activity, payments, payouts] = await env.DB.batch([
    env.DB.prepare(`SELECT a.id,a.title,a.author_id,u.display_name AS authorDisplayName,
      u.username AS authorUsername,u.avatar_url AS authorAvatarUrl,
      a.participation_mode,a.reward_type,a.payment_mode,a.total_count,a.claimed_count,a.registered_count,
      a.draw_state,a.topic_id,a.post_number,a.created_at,a.updated_at,a.opened_at,a.deadline,
      a.ended_at,a.end_reason,a.archived_at,a.draw_closed_at,a.draw_published_at,
      (SELECT COUNT(*) FROM activity_passwords p WHERE p.activity_id=a.id) AS password_count,
      ${lifecycleSql} AS lifecycle,
      c.fingerprint AS code_fingerprint, c.failures_in_row AS code_failures, c.paused_at AS code_paused_at,
      ${pausedByWakeSql("c")} AS code_paused_by_wake,
      ${endWaitsSql("a", "c", databaseNow)} AS code_waits_for_end,
      c.stopped_at AS code_stopped_at, s.display_name AS code_stopped_by,
      json_extract(a.config,'$.pageUrl') AS page_url, a.page_stopped_at,
      ps.display_name AS page_stopped_by
      FROM activities a JOIN users u ON u.id=a.author_id
      LEFT JOIN activity_code c ON c.activity_id=a.id AND a.participation_mode='code'
      LEFT JOIN users s ON s.id=c.stopped_by_user_id
      LEFT JOIN users ps ON ps.id=a.page_stopped_by_user_id
      WHERE a.id=? AND a.reward_type='ldc' AND a.deleted_at IS NULL`).bind(id),
    env.DB.prepare(`SELECT ${state} AS status,p.unknown_outcome AS unknown,COUNT(*) AS count
      FROM payment_tasks p WHERE p.claim_id IN (SELECT id FROM claims WHERE activity_id=?)
        AND ${listedPaymentSql("p")} GROUP BY 1,2`).bind(id),
    // A 三方积分红包's payouts are a table of their own, by the 红包.
    env.DB.prepare(`SELECT CASE status WHEN 'unknown' THEN 'attention' ELSE status END AS status,
      status='unknown' AS unknown,COUNT(*) AS count
      FROM points_payments WHERE activity_id=? GROUP BY status`).bind(id),
  ]);
  const row = activity?.results[0] as Record<string, unknown> | undefined;
  const summary = row
    ? (await activitySummaries(env, [String(row.id)])).get(String(row.id))
    : undefined;
  if (!row || !summary)
    throw new ActivityError(404, "ADMIN_ACTIVITY_NOT_FOUND", "未找到红包。");
  const sent = [
    ...(payments?.results ?? []),
    ...(payouts?.results ?? []),
  ] as Record<string, unknown>[];
  const sum = (keep: (row: Record<string, unknown>) => boolean) =>
    sent.filter(keep).reduce((total, each) => total + asInt(each.count), 0);
  const over = (row: Record<string, unknown>) =>
    row.status === "confirmed" || row.status === "failed";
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
      endReason: row.end_reason as AdminActivityDetail["endReason"],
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
              ...(row.code_paused_by_wake === 1
                ? { pausedByWake: true as const }
                : {}),
              ...(row.code_waits_for_end === 1
                ? { waitsForEnd: true as const }
                : {}),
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
        total: sum(() => true),
        confirmed: sum((each) => each.status === "confirmed"),
        pending: sum((each) => !over(each)),
        attention: sum((each) => each.status === "attention"),
        failed: sum((each) => each.status === "failed"),
        unknown: sum((each) => !over(each) && each.unknown === 1),
      },
    },
  };
}
