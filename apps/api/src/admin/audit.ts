import {
  ADMIN_AUDIT_KIND_LABELS,
  ADMIN_BACKEND_MOVES,
  ADMIN_BALANCE_MOVES,
  ADMIN_JUDGE_MOVES,
  ADMIN_ROADMAP_MOVES,
  ADMIN_SETTING_LABELS,
  type AdminAuditEntry,
  type AdminAuditKind,
  type AdminAuditValue,
  type AdminCursorList,
  type AdminSettingKind,
  adminAuditCursorPattern,
  adminAuditKindsOf,
  type adminAuditQuerySchema,
  adminPageSize,
  MINI_BOARD_PLACE_LABELS,
  type MiniBoardEntry,
} from "@hb/contracts";
import type { z } from "zod";
import { ActivityError } from "../activities/errors";
import type { ApiBindings } from "../env";
import {
  asInt,
  type BindValue,
  type Cursor,
  contains,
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
    // 新写法 (0103).
    ...("hooksLevel" in value ? { hooksLevel: Number(value.hooksLevel) } : {}),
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
      ...columns.map((column) => contains(column)),
      `${id}=?`,
      ...(named.length > 0
        ? [`c.action IN (${named.map(() => "?").join(",")})`]
        : []),
    ].join(" OR ")})`,
    values: [...columns.map(() => q), q, ...named],
  };
}

/** SQL: whether a change moved one of its settings. */
type Moved = (key: string) => string;

/** A key one side lacks is a setting there was not yet: not a move. */
const movedInJson: Moved = (key) =>
  `json_extract(c.previous,'$.${key}')<>json_extract(c.next,'$.${key}')`;

/**
 * A setting found by its name: the changes that moved one of the settings
 * named so.
 */
function settingSearch(
  q: string,
  kind: AdminSettingKind,
  moved: Moved = movedInJson,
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
    | "before"
    | "after"
    | "activity"
    | "backend"
    | "tipCard"
    | "balance"
    | "token"
    | "pause"
    | "points"
    | "judge"
    | "roadmap"
  >;
};

const text = (value: unknown) => (value == null ? null : String(value));

/** One side of a change from its JSON, the other beside it. */
type ReadValues = (
  json: unknown,
  other: unknown,
) => Record<string, AdminAuditValue>;

/** A settings table that keeps both sides whole, as JSON. */
const settingsSource = (
  type: Exclude<AdminSettingKind, "attempt_rate_limits">,
  table: string,
  read: ReadValues,
  moved?: Moved,
): Source => ({
  type,
  columns: "c.previous,c.next",
  table,
  search: (q) => settingSearch(q, type, moved),
  values: (row) => {
    const previous: unknown = JSON.parse(String(row.previous));
    const next: unknown = JSON.parse(String(row.next));
    return { before: read(previous, next), after: read(next, previous) };
  },
});

/** Kept as it reads: switches, numbers and words. */
const plainValues: ReadValues = (json) =>
  Object.fromEntries(
    Object.entries((json ?? {}) as Record<string, unknown>).filter(
      (entry): entry is [string, AdminAuditValue] =>
        ["boolean", "number", "string"].includes(typeof entry[1]),
    ),
  );

/** A 公告 whole, so a change to any part of it shows. */
function boardEntryWords(entry: MiniBoardEntry) {
  const parts = [
    entry.places.map((place) => MINI_BOARD_PLACE_LABELS[place]).join("、"),
    ...(entry.label ? [`按钮“${entry.label}”打开 ${entry.to}`] : []),
    ...(entry.maxVersion ? [`只给 ${entry.maxVersion} 和更早的小程序看`] : []),
    ...(entry.on ? [] : ["先不显示"]),
  ];
  return `「${entry.text}」（${parts.join("，")}）`;
}

/**
 * 社区小程序's: its switches, and of its 公告 only those this side has and
 * the other does not. The same ones in a new order are all said.
 */
const miniValues: ReadValues = (json, other) => {
  const boardOf = (side: unknown) => {
    const board = (side as { board?: unknown } | null)?.board;
    return Array.isArray(board) ? (board as MiniBoardEntry[]) : [];
  };
  const [mine, theirs] = [boardOf(json), boardOf(other)];
  const apart = (from: MiniBoardEntry[], to: MiniBoardEntry[]) => {
    const kept = new Set(to.map((entry) => JSON.stringify(entry)));
    return from.filter((entry) => !kept.has(JSON.stringify(entry)));
  };
  const own = apart(mine, theirs);
  const more = apart(theirs, mine).length;
  const said = own.length === 0 && more === 0 ? mine : own;
  return {
    ...plainValues(json, other),
    board:
      said.length > 0
        ? said.map(boardEntryWords).join("；")
        : mine.length === 0
          ? "没有"
          : more > 1
            ? "没有这几条"
            : "没有这条",
  };
};

/** The settings whose changes share one table (admin/setting-changes.ts). */
const keptSource = (
  type: Exclude<AdminSettingKind, "attempt_rate_limits">,
  read: ReadValues = plainValues,
  moved?: Moved,
) =>
  settingsSource(
    type,
    `(SELECT id,actor_user_id,previous_version,next_version,previous,next,created_at
      FROM setting_changes WHERE kind='${type}')`,
    read,
    moved,
  );

const NO_VERSIONS = "0 AS previous_version,0 AS next_version";
const nothing = { before: {}, after: {} };

/**
 * What the 站长 did to someone's 🐟额, from the ledger it was written in.
 * `row` is that ledger's part of the SELECT: whose, what, how much, why.
 */
const balanceSource = (
  type:
    | "balance_adjustment"
    | "topup_confirm"
    | "withdrawal_release"
    | "plus_cancel",
  row: string,
  from: string,
  moves: Record<string, string> = {},
): Source => ({
  type,
  columns: "c.user_id,c.action,c.amount_minor,c.reason,c.username,c.name",
  table: `(SELECT ${row},w.username,w.display_name AS name FROM ${from})`,
  search: (q) =>
    wordSearch(q, ["c.name", "c.username", "c.reason"], "c.user_id", moves),
  values: (row) => ({
    ...nothing,
    balance: {
      userId: String(row.user_id),
      name: String(row.name),
      action: String(row.action) as NonNullable<
        AdminAuditEntry["balance"]
      >["action"],
      amountMinor: row.amount_minor == null ? null : asInt(row.amount_minor),
      reason: text(row.reason),
    },
  }),
});

/**
 * Each kind of change from its own table, merged newest first, each by an
 * index on when the 站长 did it: a partial one where the table holds what
 * others did too. Those are used only while the WHERE here says the
 * index's own condition (0089), word for word and not bound.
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
  // Its first save has nothing before it (platform-app.ts), and says all of
  // its values.
  keptSource(
    "platform_app",
    plainValues,
    (key) =>
      `json_extract(c.previous,'$.${key}') IS NOT json_extract(c.next,'$.${key}')`,
  ),
  keptSource("notice_settings"),
  keptSource("mini_settings", miniValues),
  keptSource("personal_token_settings"),
  keptSource("points_settings"),
  // 🐟额 (docs/balance-design.md §7), each from its own ledger.
  balanceSource(
    "balance_adjustment",
    `a.id,a.actor_user_id,a.created_at,${NO_VERSIONS},a.user_id,
      a.direction AS action,a.amount_minor,a.reason`,
    "balance_adjustments a JOIN users w ON w.id=a.user_id",
    ADMIN_BALANCE_MOVES,
  ),
  // What arrived, after the fee.
  balanceSource(
    "topup_confirm",
    `t.id,t.credited_by_user_id AS actor_user_id,t.credited_at AS created_at,${NO_VERSIONS},
      t.user_id,'confirm' AS action,t.credit_minor AS amount_minor,t.credit_reason AS reason`,
    "balance_topups t JOIN users w ON w.id=t.user_id WHERE t.credited_by='admin'",
  ),
  // What went back to them, the fee with it.
  balanceSource(
    "withdrawal_release",
    `r.withdrawal_id AS id,r.actor_user_id,r.created_at,${NO_VERSIONS},
      l.user_id,'release' AS action,l.amount_minor,r.reason`,
    `balance_withdrawal_releases r JOIN balance_locks l ON l.withdrawal_id=r.withdrawal_id
      JOIN users w ON w.id=l.user_id`,
  ),
  balanceSource(
    "plus_cancel",
    `e.id,e.actor_user_id,e.created_at,${NO_VERSIONS},
      e.user_id,'cancel_plus' AS action,NULL AS amount_minor,e.reason`,
    "balance_member_ends e JOIN users w ON w.id=e.user_id",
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
  // 停用后端 (docs/judge-hooks-design.md §3): the 站长's, not an author's for
  // their own 判定器. One row has every move there is of it.
  {
    type: "backend_stop",
    columns: "c.origin,c.action,c.reason",
    table: `(SELECT id,stopped_by_user_id AS actor_user_id,stopped_at AS created_at,${NO_VERSIONS},origin,reason,
        CASE WHEN hongbao_stopped_at=stopped_at THEN 'stop_with_hongbao' ELSE 'stop' END AS action
      FROM judge_backend_stops WHERE judge_id=''
      UNION ALL SELECT id||'_hongbao',hongbao_stopped_by_user_id,hongbao_stopped_at,${NO_VERSIONS},origin,reason,'stop_hongbao'
      FROM judge_backend_stops WHERE hongbao_stopped_at IS NOT NULL AND hongbao_stopped_at>stopped_at
      UNION ALL SELECT id||'_lift',lifted_by_user_id,lifted_at,${NO_VERSIONS},origin,NULL,'lift'
      FROM judge_backend_stops WHERE judge_id='' AND lifted_at IS NOT NULL)`,
    search: (q) =>
      wordSearch(q, ["c.origin", "c.reason"], "c.id", ADMIN_BACKEND_MOVES),
    values: (row) => ({
      ...nothing,
      backend: {
        origin: String(row.origin),
        action: String(row.action) as NonNullable<
          AdminAuditEntry["backend"]
        >["action"],
        reason: text(row.reason),
      },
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
  // 站长停用别人的个人令牌: kept on the token's row; one's own stop is not here.
  {
    type: "token_stop",
    columns: "c.user_id,c.name,c.reason,c.username,c.owner",
    table: `(SELECT k.id,k.revoked_by_user_id AS actor_user_id,k.revoked_at AS created_at,
      ${NO_VERSIONS},k.user_id,k.name,k.revoke_reason AS reason,w.username,w.display_name AS owner
      FROM personal_tokens k JOIN users w ON w.id=k.user_id
      WHERE k.revoked_by_user_id IS NOT NULL)`,
    search: (q) =>
      wordSearch(
        q,
        ["c.owner", "c.username", "c.name", "c.reason"],
        "c.user_id",
      ),
    values: (row) => ({
      ...nothing,
      token: {
        ownerId: String(row.user_id),
        ownerName: String(row.owner),
        name: String(row.name),
        reason: text(row.reason),
      },
    }),
  },
  // 暂停付款 (admin/payment-pause.ts); going on again is a command.
  {
    type: "payment_pause",
    columns: "c.reason",
    table: "platform_control_changes",
    search: (q) => wordSearch(q, ["c.reason"], "c.id"),
    values: (row) => ({ ...nothing, pause: { reason: String(row.reason) } }),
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
              WHERE a.id=c.actor_user_id AND ${contains("a.display_name")}))`,
            values: [actor, actor],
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
