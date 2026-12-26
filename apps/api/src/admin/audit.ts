import {
  type AdminAuditEntry,
  type AdminCursorList,
  adminAuditCursorPattern,
  type adminAuditQuerySchema,
  adminAuditTypeSchema,
  adminPageSize,
} from "@hb/contracts";
import type { z } from "zod";
import { ActivityError } from "../activities/errors";
import type { ApiBindings } from "../env";
import {
  asInt,
  type BindValue,
  type Cursor,
  like,
  page,
  parseFilter,
  parseOptionalSafeInt,
  rowsWithTotal,
} from "./query";

type AuditCursor = Cursor & { type: AdminAuditEntry["type"] };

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

export async function audit(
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
