// 网站管理 · 用户.
import { z } from "zod";

export const adminUserStateSchema = z.enum([
  "all",
  "active",
  "disabled",
  "silenced",
]);

export type AdminUserState = z.infer<typeof adminUserStateSchema>;

/** 用户's order: newest sign-up first (the default), or by what is read. */
export const adminUserSortSchema = z.enum([
  "created",
  "login",
  "idle",
  "fish",
  "level",
]);

export type AdminUserSort = z.infer<typeof adminUserSortSchema>;

/** 有🐟额: something available (or owed) or held; 没有🐟额: the rest. */
export const adminUserFishSchema = z.enum(["all", "has", "plus", "none"]);

export type AdminUserFish = z.infer<typeof adminUserFishSchema>;

/** Last seen within 7 or 30 days, or not for more than 30. */
export const adminUserLoginSchema = z.enum(["all", "week", "month", "away"]);

export type AdminUserLogin = z.infer<typeof adminUserLoginSchema>;

/** A 等级 to filter by: 0–4, or never read. */
export type AdminUserLevel = 0 | 1 | 2 | 3 | 4 | "unknown";

export const ADMIN_USER_LEVELS: readonly AdminUserLevel[] = [
  0,
  1,
  2,
  3,
  4,
  "unknown",
];

export type AdminUserListItem = {
  id: string;
  externalId: string;
  username: string;
  displayName: string;
  avatarUrl: string | null;
  active: boolean;
  /** On the deployment's admin list (ADMIN_LINUX_DO_IDS). */
  admin: boolean;
  createdAt: number;
  lastLoginAt: number | null;
  /** LINUX DO 信任等级 as read at a sign-in, and when; null until one did. */
  trustLevel: number | null;
  silenced: boolean;
  profileSeenAt: number | null;
  /** 🐟额: null without an account. */
  fish: { availableMinor: number; lockedMinor: number } | null;
  plus: boolean;
};

export type AdminUserDetail = AdminUserListItem & {
  counts: {
    authoredActivities: number;
    claims: number;
    registrations: number;
    merchants: number;
    paymentTasks: number;
  };
  /** As /me adds them: 大家领到的 of this person's 红包, and what they got. */
  amounts: { sent: string; received: string };
  /** 打赏 (docs/tip-design.md): their cards, tips received and given (done). */
  tips: {
    cards: AdminTipCard[];
    received: { count: number; amountMinor: number };
    given: number;
  };
};

/** One 打赏卡 in 网站管理, with how many tips it took. */
export type AdminTipCard = {
  code: string;
  name: string;
  style: "simple" | "standard";
  active: boolean;
  /** Stopped by the 站长 (its owner cannot start it again), and why. */
  stoppedByAdmin: boolean;
  stopReason: string | null;
  createdAt: number;
  tips: number;
};

/** The 站长 stops a 打赏卡: why, as its owner will read it. */
export const adminStopTipCardSchema = z.strictObject({
  reason: z
    .string()
    .trim()
    .min(1, "写一下停用的原因")
    .max(100, "原因最多 100 个字"),
});

export type AdminUserSummary = AdminUserListItem & {
  provider?: string;
  updatedAt?: number;
};

/** The sort it was made for, its one or two keys, then the id. */
const adminUserCursorSchema = z
  .string()
  .max(512)
  .regex(
    /^(created|login|idle|fish|level)(:-?\d{1,16}){1,2}:([A-Za-z0-9_-][A-Za-z0-9_-]{0,100}|[a-f0-9-]{36})$/i,
  )
  .optional();

export const adminUsersQuerySchema = z.strictObject({
  q: z.string().trim().max(200).optional(),
  cursor: adminUserCursorSchema,
  state: adminUserStateSchema.optional(),
  sort: adminUserSortSchema.optional(),
  /** Comma-separated, any of 0–4 and unknown: "2,3,unknown". */
  level: z
    .string()
    .regex(/^([0-4]|unknown)(,([0-4]|unknown)){0,5}$/)
    .transform((value) =>
      ADMIN_USER_LEVELS.filter((level) =>
        value.split(",").includes(String(level)),
      ),
    )
    .optional(),
  fish: adminUserFishSchema.optional(),
  login: adminUserLoginSchema.optional(),
});
