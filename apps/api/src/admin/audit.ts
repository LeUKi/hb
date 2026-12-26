import {
  ADMIN_AUDIT_KIND_LABELS,
  ADMIN_JUDGE_MOVES,
  ADMIN_ROADMAP_MOVES,
  ADMIN_SETTING_LABELS,
  type AdminAuditEntry,
  type AdminAuditKind,
  type AdminCursorList,
  type AdminSettingKind,
  adminAuditCursorPattern,
  adminAuditKindsOf,
  type adminAuditQuerySchema,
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
  parseOptionalSafeInt,
} from "./query";

type AuditCursor = Cursor & { type: AdminAuditKind };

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
    type: match[2] as AdminAuditKind,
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
    // 联网 (0045): changes from before it have no such field.
    ...("networkEnabled" in value
      ? { networkEnabled: value.networkEnabled === true }
      : {}),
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

/** SQL a search adds to one source, with what it binds. */
type Search = { sql: string; values: BindValue[] };

/** Nothing of this source can match: it is not read at all. */
const NONE = null;
/** The kind's own name was typed: all of it matches. */
const ALL: Search = { sql: "", values: [] };

const has = (label: string, q: string) =>
  label.toLowerCase().includes(q.toLowerCase());

/** The keys whose names (转出, 开工 …) have the words typed in them. */
const keysNamed = (labels: Record<string, string>, q: string) =>
  Object.keys(labels).filter((key) => has(labels[key] ?? "", q));

/**
 * A change found by what it was done to: words in its own columns
 * (`columns`), its object's full id (`id`), or the move itself by name
 * (`moves`: 撤下, 开工).
 */
function wordSearch(
  q: string,
  columns: string[],
  id: string,
  moves: Record<string, string> = {},
): Search {
  const named = keysNamed(moves, q);
  return {
    sql: `AND (${[
      ...columns.map((column) => `${column} LIKE ? ESCAPE '\\'`),
      `${id}=?`,
      ...(named.length > 0
        ? [`c.action IN (${named.map(() => "?").join(",")})`]
        : []),
    ].join(" OR ")})`,
    values: [...columns.map(() => like(q)), q, ...named],
  };
}

/**
 * A setting found by its name: the changes that moved one of the settings
 * named so. `moved` says it in SQL for one key.
 */
function settingSearch(
  q: string,
  kind: AdminSettingKind,
  moved: (key: string) => string = (key) =>
    `json_extract(c.previous,'$.${key}')<>json_extract(c.next,'$.${key}')`,
): Search | typeof NONE {
  const keys = keysNamed(ADMIN_SETTING_LABELS[kind], q);
  return keys.length === 0
    ? NONE
    : { sql: `AND (${keys.map(moved).join(" OR ")})`, values: [] };
}

/** The 尝试间隔 changes keep their two numbers in columns. */
const INTERVAL_COLUMNS: Record<string, string> = {
  homeIntervalSeconds: "home_interval_seconds",
  activityIntervalSeconds: "activity_interval_seconds",
};

type Row = Record<string, unknown>;

type Source = {
  type: AdminAuditKind;
  /** What it keeps beside its id, who, when and the versions (`c`). */
  columns: string;
  table: string;
  /** More read of the page's rows only, after the limit. */
  more?: string;
  search: (q: string) => Search | typeof NONE;
  /** What changed: the parts of the entry this kind has. */
  values: (
    row: Row,
  ) => Pick<
    AdminAuditEntry,
    "before" | "after" | "activity" | "tipCard" | "points" | "judge" | "roadmap"
  >;
};

const text = (value: unknown) => (value == null ? null : String(value));

/** A settings table that keeps both sides whole, as JSON. */
const settingsSource = (
  type: Exclude<AdminSettingKind, "attempt_rate_limits">,
  table: string,
  read: (json: unknown) => Record<string, boolean | number>,
): Source => ({
  type,
  columns: "c.previous,c.next",
  table,
  search: (q) => settingSearch(q, type),
  values: (row) => ({
    before: read(JSON.parse(String(row.previous))),
    after: read(JSON.parse(String(row.next))),
  }),
});

const NO_VERSIONS = "0 AS previous_version,0 AS next_version";
const nothing = { before: {}, after: {} };

/**
 * Each kind of change from its own table, merged newest first. The four
 * settings tables, 判定器广场 and 施工 go by their time indexes. The three
 * 停用 and 三方积分 have none on when the 站长 did it, so they are read
 * through once a page: a 类型 leaves the others out.
 */
const SOURCES: Source[] = [
  {
    type: "attempt_rate_limits",
    columns: `c.previous_home_interval_seconds,c.home_interval_seconds,
      c.previous_activity_interval_seconds,c.activity_interval_seconds`,
    table: "attempt_rate_limit_changes",
    search: (q) =>
      settingSearch(q, "attempt_rate_limits", (key) => {
        const column = INTERVAL_COLUMNS[key];
        return `c.previous_${column}<>c.${column}`;
      }),
    values: (row) => ({
      before: {
        homeIntervalSeconds: asInt(row.previous_home_interval_seconds),
        activityIntervalSeconds: asInt(row.previous_activity_interval_seconds),
      },
      after: {
        homeIntervalSeconds: asInt(row.home_interval_seconds),
        activityIntervalSeconds: asInt(row.activity_interval_seconds),
      },
    }),
  },
  settingsSource(
    "balance_settings",
    "balance_setting_changes",
    balanceAuditValues,
  ),
  settingsSource("judge_settings", "judge_setting_changes", judgeAuditValues),
  settingsSource(
    "share_quota_settings",
    "share_quota_setting_changes",
    shareQuotaAuditValues,
  ),
  // 停用 of a 代码判定红包 (07 §10): kept on the 红包's own code row.
  {
    type: "code_stop",
    columns: "c.title",
    table: `(SELECT j.activity_id AS id,j.stopped_by_user_id AS actor_user_id,
      j.stopped_at AS created_at,${NO_VERSIONS},a.title
      FROM activity_code j JOIN activities a ON a.id=j.activity_id
      WHERE j.stopped_at IS NOT NULL)`,
    search: (q) => wordSearch(q, ["c.title"], "c.id"),
    values: (row) => ({
      ...nothing,
      activity: { id: String(row.id), title: String(row.title) },
    }),
  },
  // 判定器广场's 撤下, 恢复 and 精选 (judge-square §15.4).
  {
    type: "judge_square",
    columns: "c.judge_id,c.action,c.name,c.reason,c.n",
    table: `(SELECT id,actor_user_id,created_at,${NO_VERSIONS},
      judge_id,action,name,reason,n FROM judge_square_changes)`,
    search: (q) =>
      wordSearch(q, ["c.name", "c.reason"], "c.judge_id", ADMIN_JUDGE_MOVES),
    values: (row) => ({
      ...nothing,
      judge: {
        id: String(row.judge_id),
        name: String(row.name),
        action: String(row.action) as NonNullable<
          AdminAuditEntry["judge"]
        >["action"],
        reason: text(row.reason),
        n: row.n == null ? null : asInt(row.n),
      },
    }),
  },
  // 施工中 (docs/roadmap-design.md §4): the 站长's moves on its items.
  {
    type: "roadmap",
    columns: "c.item_id,c.action,c.title,c.reason",
    table: `(SELECT id,actor_user_id,created_at,${NO_VERSIONS},
      item_id,action,title,reason FROM roadmap_changes)`,
    more: `COALESCE((SELECT i.merged_into FROM roadmap_items i WHERE i.id=c.item_id),
      c.item_id) AS open_id`,
    search: (q) =>
      wordSearch(q, ["c.title", "c.reason"], "c.item_id", ADMIN_ROADMAP_MOVES),
    values: (row) => ({
      ...nothing,
      roadmap: {
        id: String(row.item_id),
        openId: String(row.open_id),
        title: String(row.title),
        action: String(row.action) as NonNullable<
          AdminAuditEntry["roadmap"]
        >["action"],
        reason: text(row.reason),
      },
    }),
  },
  // 三方积分 (docs/third-party-points-design.md §17): the 站长's own moves
  // from its 操作记录.
  {
    type: "points",
    columns: "c.system_id,c.action,c.note,c.name",
    table: `(SELECT e.id,e.actor_id AS actor_user_id,e.at AS created_at,
      ${NO_VERSIONS},e.system_id,e.action,e.note,s.name
      FROM points_events e JOIN points_systems s ON s.id=e.system_id
      WHERE e.actor='admin')`,
    search: (q) => wordSearch(q, ["c.name", "c.note"], "c.system_id"),
    values: (row) => ({
      ...nothing,
      points: {
        id: String(row.system_id),
        name: String(row.name),
        action: String(row.action),
        note: text(row.note),
      },
    }),
  },
  // 站长停用打赏卡 (docs/tip-design.md §12): kept on the card's row.
  {
    type: "tip_stop",
    columns: "c.code,c.name,c.owner_id,c.stop_reason",
    table: `(SELECT id,stopped_by_admin_id AS actor_user_id,stopped_at AS created_at,
      ${NO_VERSIONS},code,name,owner_id,stop_reason
      FROM tip_cards WHERE stopped_by_admin_id IS NOT NULL)`,
    search: (q) => wordSearch(q, ["c.name", "c.stop_reason"], "c.code"),
    values: (row) => ({
      ...nothing,
      tipCard: {
        code: String(row.code),
        name: String(row.name),
        ownerId: String(row.owner_id),
        reason: text(row.stop_reason),
      },
    }),
  },
  // 停用附带网页 (docs/attached-page-design.md): kept on the 红包's row.
  {
    type: "page_stop",
    columns: "c.title",
    table: `(SELECT id,page_stopped_by_user_id AS actor_user_id,
      page_stopped_at AS created_at,${NO_VERSIONS},title
      FROM activities WHERE page_stopped_at IS NOT NULL)`,
    search: (q) => wordSearch(q, ["c.title"], "c.id"),
    values: (row) => ({
      ...nothing,
      activity: { id: String(row.id), title: String(row.title) },
    }),
  },
];

/** What a search adds to a source, or that it cannot match there. */
const searchOf = (source: Source, q: string) =>
  q === "" || has(ADMIN_AUDIT_KIND_LABELS[source.type], q)
    ? ALL
    : source.search(q);

export async function audit(
  env: ApiBindings,
  query: z.infer<typeof adminAuditQuerySchema>,
): Promise<AdminCursorList<AdminAuditEntry>> {
  const kinds = adminAuditKindsOf(query.type) ?? [];
  const q = (query.q ?? "").trim();
  const actor = (query.actorUserId ?? query.actor ?? "").trim();
  const cursor = parseAuditCursor(query.cursor);
  const from = parseOptionalSafeInt(query.from, "from");
  const to = parseOptionalSafeInt(query.to, "to");
  // The filters every source has, each clause with what it binds.
  const common: Search[] = [
    ...(from === null ? [] : [{ sql: "AND c.created_at>=?", values: [from] }]),
    ...(to === null ? [] : [{ sql: "AND c.created_at<=?", values: [to] }]),
    ...(actor === ""
      ? []
      : [
          {
            sql: `AND (c.actor_user_id=? OR EXISTS(SELECT 1 FROM users a
              WHERE a.id=c.actor_user_id AND a.display_name LIKE ? ESCAPE '\\'))`,
            values: [actor, like(actor)],
          },
        ]),
    ...(cursor === null
      ? []
      : [
          {
            sql: "AND (c.created_at<? OR (c.created_at=? AND c.id<?))",
            values: [cursor.createdAt, cursor.createdAt, cursor.id],
          },
        ]),
  ];
  const sources = SOURCES.flatMap((source) => {
    if (!kinds.includes(source.type)) return [];
    const search = searchOf(source, q);
    return search === NONE ? [] : [{ source, search }];
  });
  // One statement a source: the first page counts what matches as it reads
  // it (counting on its own went through 红包 twice).
  const answers =
    sources.length === 0
      ? []
      : await env.DB.batch<Row>(
          sources.map(({ source, search }) => {
            const clauses = [...common, search];
            return env.DB.prepare(`SELECT c.*,u.display_name AS actorDisplayName,
              u.avatar_url AS actorAvatarUrl${source.more ? `,${source.more}` : ""}
              FROM (SELECT c.id,c.actor_user_id,c.previous_version,c.next_version,c.created_at,
                ${source.columns}${cursor ? "" : ",COUNT(*) OVER () AS total"}
                FROM ${source.table} c
                WHERE 1=1 ${clauses.map(({ sql }) => sql).join(" ")}
                ORDER BY c.created_at DESC,c.id DESC LIMIT ${adminPageSize + 1}) c
              LEFT JOIN users u ON u.id=c.actor_user_id
              ORDER BY c.created_at DESC,c.id DESC`).bind(
              ...clauses.flatMap(({ values }) => values),
            );
          }),
        );
  const read = sources.map(({ source }, index) => ({
    source,
    rows: answers[index]?.results ?? [],
  }));
  const items = read
    .flatMap(({ source, rows }) =>
      rows.map((row): AdminAuditEntry & Cursor => ({
        id: String(row.id),
        type: source.type,
        actorUserId: String(row.actor_user_id),
        actorDisplayName:
          text(row.actorDisplayName) ?? String(row.actor_user_id),
        actorAvatarUrl: text(row.actorAvatarUrl),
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
    : read.reduce((sum, { rows }) => sum + asInt(rows[0]?.total), 0);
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
