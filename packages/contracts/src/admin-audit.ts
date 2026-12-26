// 网站管理 · 操作记录.
import { z } from "zod";

export const adminAuditTypeSchema = z.enum([
  "all",
  "attempt_rate_limits",
  "balance_settings",
  /** 站长 stopped a 代码判定红包 (docs/programmable-hongbao-design.md §1). */
  "code_stop",
  /** 站长 stopped a 红包's 附带网页 (docs/attached-page-design.md). */
  "page_stop",
  /** 判定器设置 (redesign/07 §10). */
  "judge_settings",
  /** 发放份数's settings (docs/send-quota-design.md §6). */
  "share_quota_settings",
  /** 判定器广场's 精选 and 撤下 (docs/judge-square-design.md §15.4). */
  "judge_square",
  /** 施工中's moves by the 站长 (docs/roadmap-design.md §4). */
  "roadmap",
  /** 站长 stopped a 打赏卡 (docs/tip-design.md §12). */
  "tip_stop",
  /** The 站长's moves on a 三方积分 (docs/third-party-points-design.md §17). */
  "points",
]);

export type AdminAuditType = z.infer<typeof adminAuditTypeSchema>;

/** A kind of change, not 全部. */
export type AdminAuditKind = Exclude<AdminAuditType, "all">;

const auditKinds = adminAuditTypeSchema.options.filter(
  (type): type is AdminAuditKind => type !== "all",
);

/**
 * 操作记录's kinds by what the 站长 looks for (redesign/07 §10): 设置 is
 * four of them, 停用 three. A group and a kind of its own name are the same.
 */
export const ADMIN_AUDIT_GROUPS = {
  settings: [
    "attempt_rate_limits",
    "share_quota_settings",
    "balance_settings",
    "judge_settings",
  ],
  stops: ["code_stop", "page_stop", "tip_stop"],
  judge_square: ["judge_square"],
  points: ["points"],
  roadmap: ["roadmap"],
} as const satisfies Record<string, readonly AdminAuditKind[]>;

export type AdminAuditGroup = keyof typeof ADMIN_AUDIT_GROUPS;

/**
 * The kinds a `type` names: groups and kinds, commas between ("settings",
 * "code_stop,points"), in the order they are kept. "all", or none, is
 * every kind; null when one of the words is neither.
 */
export function adminAuditKindsOf(type: string | undefined) {
  if (!type || type === "all") return auditKinds;
  const wanted = new Set<AdminAuditKind>();
  for (const word of type.split(",")) {
    const group = Object.hasOwn(ADMIN_AUDIT_GROUPS, word)
      ? ADMIN_AUDIT_GROUPS[word as AdminAuditGroup]
      : auditKinds.filter((kind) => kind === word);
    if (group.length === 0) return null;
    for (const kind of group) wanted.add(kind);
  }
  return auditKinds.filter((kind) => wanted.has(kind));
}

export type AdminAuditEntry = {
  id: string;
  type: AdminAuditKind;
  actorUserId: string;
  actorDisplayName: string;
  actorAvatarUrl: string | null;
  createdAt: number;
  previousVersion: number;
  nextVersion: number;
  before: Record<string, boolean | number>;
  after: Record<string, boolean | number>;
  /** code_stop, page_stop: the 红包 stopped. */
  activity?: { id: string; title: string };
  /** tip_stop: the 打赏卡 stopped (its name), whose it is, and why. */
  tipCard?: {
    code: string;
    name: string;
    ownerId: string;
    reason: string | null;
  };
  /** points: what the 站长 did to which 三方积分 (its name now), and why. */
  points?: { id: string; name: string; action: string; note: string | null };
  /** judge_square: what was done to which 判定器 (its name then). */
  judge?: {
    id: string;
    name: string;
    action:
      | "take_down"
      | "restore"
      | "feature"
      | "unfeature"
      | "move"
      | "version";
    reason: string | null;
    /** feature, version: which 版; move: which place it moved to. */
    n: number | null;
  };
  /** roadmap: what was done to which 施工中 item (its title then). */
  roadmap?: {
    id: string;
    /** The item to open: the one it went into, when it was merged since. */
    openId: string;
    title: string;
    action:
      | "create"
      | "start"
      | "note"
      | "note_edit"
      | "note_delete"
      | "done"
      | "decline"
      | "back"
      | "merge"
      | "hide"
      | "unhide"
      | "edit";
    /** 不做's reason, the line written or taken away, or the title it went into. */
    reason: string | null;
  };
};

/** When, which kind of change, and its id: the last row of a page. */
export const adminAuditCursorPattern = new RegExp(
  `^(\\d{1,16}):(${adminAuditTypeSchema.options
    .filter((type) => type !== "all")
    .join("|")}):([A-Za-z0-9_-]{1,101})$`,
);

const adminAuditCursorValueSchema = z
  .string()
  .max(512)
  .regex(adminAuditCursorPattern)
  .refine((value) => Number.isSafeInteger(Number(value.split(":", 1)[0])));

export const adminAuditCursorSchema = adminAuditCursorValueSchema.optional();

export const adminAuditQuerySchema = z.strictObject({
  cursor: adminAuditCursorSchema,
  /** Kinds and groups, commas between (adminAuditKindsOf). */
  type: z
    .string()
    .max(200)
    .refine((value) => adminAuditKindsOf(value) !== null, "类型筛选无效")
    .optional(),
  /** What it was done to: a title, a name, a reason, a setting or an id. */
  q: z.string().trim().min(1).max(100).optional(),
  actor: z.string().trim().min(1).max(128).optional(),
  actorUserId: z.string().trim().min(1).max(128).optional(),
  from: z.coerce.number().int().safe().optional(),
  to: z.coerce.number().int().safe().optional(),
});
