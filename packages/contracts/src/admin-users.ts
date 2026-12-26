// 网站管理 · 用户.
import { z } from "zod";
import { adminCursorSchema } from "./admin-core";
import type { AdminMerchantStop } from "./admin-payments";
import type { ActivityFunding, RegistrationStatus } from "./index";
import type { CredentialVerificationStatus, PaymentView } from "./payments";
import type { PersonalToken } from "./personal-tokens";
import type { ActivityPoints } from "./points";
import type { ShareQuota } from "./share-quota";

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

/**
 * 有🐟额: something available (or owed) or held; 没有🐟额: the rest; 为负: owed
 * (a transfer in or a share taken back after it was spent).
 */
export const adminUserFishSchema = z.enum([
  "all",
  "has",
  "negative",
  "plus",
  "none",
]);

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
  /** Their latest visit on a session still kept, or their last sign-in. */
  lastSeenAt: number | null;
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

/**
 * One 红包 someone took a share of, or a 限时开奖 they signed up for and did
 * not win (a winner's is the claim). Never its 口令: the 站长 has no use for
 * it, so it is not even decrypted.
 */
export type AdminUserJoined = {
  id: string;
  kind: "claim" | "registration";
  at: number;
  activity: {
    id: string;
    title: string;
    authorId: string;
    authorName: string;
    /** Absent: 商户直发. */
    funding?: ActivityFunding;
    points?: ActivityPoints;
  };
  /** Taken with a 个人令牌 (docs/personal-token-design.md §8). */
  byToken: boolean;
  /** A claim's share. */
  amount: string | null;
  /** Where a claim's money is; none for a 🐟额红包 or 自领. */
  payment: PaymentView | null;
  /** 自领: the sender's own share, never paid. */
  self: boolean;
  /** A registration's: signed up, being drawn, or not won. */
  result: Exclude<RegistrationStatus, "won"> | null;
};

export const adminUserJoinedQuerySchema = z.strictObject({
  cursor: adminCursorSchema,
});

/**
 * One of someone's Credit merchants, never its key, and what holds the
 * payments it owes, by 付款's own rule (AdminMerchantStop).
 */
export type AdminUserMerchant = {
  id: string;
  label: string;
  /** The one new 红包 pay from; an old one only finishes what it owes. */
  current: boolean;
  mode: "simulation" | "real";
  createdAt: number;
  credential: CredentialVerificationStatus;
  stop: AdminMerchantStop | null;
};

/** What someone may still send, and what pays for it: 发出 in their detail. */
export type AdminUserSending = {
  quota: ShareQuota;
  merchants: AdminUserMerchant[];
};

/** A 个人令牌 for the 站长: without the address it was last used from. */
export type AdminUserToken = Omit<PersonalToken, "lastUsedIp">;
