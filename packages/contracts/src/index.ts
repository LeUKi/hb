import { z } from "zod";
import { formatWholeAmount } from "./amount";
import {
  claimBlockedSchema,
  claimScopeSchema,
  type PublicClaimScope,
} from "./claim-scope";
import {
  JUDGE_LIMITS,
  type JudgeAnnouncement,
  type JudgeNote,
  type JudgeNoticesNeeded,
  type JudgeSource,
  type JudgeView,
  judgeAnswerSchema,
  judgeInputSchema,
  type PublicJudge,
} from "./judge";
import {
  type AttachedPage,
  PAGE_IDENTITY_NONCE,
  PAGE_LINK_PARAM,
  pageUrlProblem,
} from "./page-url";
import {
  amountToMinor,
  formatAmount,
  type LdcOpeningBlockedReason,
  type Merchant,
  type MerchantPayment,
  type MerchantPaymentDetail,
  moneySchema,
  PAYOUT_SAFE_SHARE_MINOR,
  type PaymentLine,
  type PaymentMode,
  type PaymentView,
  payoutShareCap,
} from "./payments";
import { type ActivityPoints, pointsSnapshotSchema } from "./points";
import type { PublicUserProfile } from "./profile";
import type { ActivityRaise, ProofRaise, RaiseEntry } from "./raise";
import type { AttemptCooldown } from "./rate-limits";
import type { RecipientSpeedTitle } from "./recipient-speed";

export * from "./activity-image";
export * from "./admin";
export * from "./amount";
export * from "./balance";
export * from "./claim-scope";
export * from "./draw-proof";
export * from "./ecoji-v2";
export * from "./forum-emoji";
export * from "./judge";
export * from "./mini-app";
export * from "./mini-notices";
export * from "./mini-send";
export * from "./notices";
export * from "./page-url";
export * from "./payments";
export * from "./personal-tokens";
export * from "./points";
export * from "./profile";
export * from "./raise";
export * from "./random";
export * from "./rank";
export * from "./rate-limits";
export * from "./recipient-speed";
export * from "./roadmap";
export * from "./share-quota";
export * from "./share-text";
export * from "./tips";

export const ACTIVITY_LIMITS = {
  titleCharacters: 100,
  /** 口令 a 红包 can have (32 since 2026-10-25; 5 before). */
  passwords: 32,
  /** One 口令: 6–32 汉字, letters or digits (32 since 2026-10-20). */
  passwordMinCharacters: 6,
  passwordMaxCharacters: 32,
  historicalPasswords: 100,
  rewards: 1000,
  infoCharacters: 10000,
  requestBytes: 1024 * 1024,
} as const;

export const DEFAULT_DURATION_MS = 24 * 60 * 60 * 1000;
export const DEFAULT_DRAW_COUNTDOWN_SECONDS = 180;
// Keep countdown arithmetic within the JavaScript Date range. Opening checks
// the sum against the actual database opening time as well.
export const MAX_DRAW_COUNTDOWN_SECONDS = 8_000_000_000_000;
export const ARCHIVE_DELAY_MS = 72 * 60 * 60 * 1000;

export function characterCount(value: string) {
  return Array.from(value).length;
}

export function byteLength(value: string) {
  return new TextEncoder().encode(value).byteLength;
}

export function normalizeTopicLink(value: string): {
  topicId: string;
  postNumber: number;
  topicUrl: string;
} | null {
  if (!value.trim()) return null;
  try {
    const url = new URL(value.trim());
    if (
      !["http:", "https:"].includes(url.protocol) ||
      url.hostname !== "linux.do" ||
      url.port ||
      url.username ||
      url.password
    )
      return null;
    const parts = url.pathname.replace(/\/$/, "").split("/").slice(1);
    if (parts[0] !== "t") return null;
    const numeric = /^\d+$/.test(parts[1] ?? "");
    const idPosition = numeric ? 1 : 2;
    if (!numeric && (!parts[1] || parts[1] === "." || parts[1] === ".."))
      return null;
    if (parts.length !== idPosition + 1 && parts.length !== idPosition + 2)
      return null;
    const rawId = parts[idPosition];
    if (!rawId || !/^[0-9]{1,19}$/.test(rawId) || BigInt(rawId) <= 0n)
      return null;
    const rawPost = parts[idPosition + 1] ?? "1";
    if (!/^[0-9]{1,16}$/.test(rawPost)) return null;
    const postNumber = Number(rawPost);
    if (!Number.isSafeInteger(postNumber) || postNumber <= 0) return null;
    const topicId = BigInt(rawId).toString();
    return {
      topicId,
      postNumber,
      topicUrl: `https://linux.do/t/${topicId}/${postNumber}`,
    };
  } catch {
    return null;
  }
}

export const passwordSchema = z
  .string()
  .trim()
  .refine(
    (value) =>
      characterCount(value) >= ACTIVITY_LIMITS.passwordMinCharacters &&
      characterCount(value) <= ACTIVITY_LIMITS.passwordMaxCharacters &&
      /^[\p{Script=Han}A-Za-z0-9]+$/u.test(value),
    "口令须为 6–32 个字符，仅限汉字、英文字母和数字",
  );

export const deadlineSchema = z.union([
  z.strictObject({ mode: z.literal("duration") }),
  z.strictObject({
    mode: z.literal("duration"),
    value: z.number().int().positive().max(Number.MAX_SAFE_INTEGER),
    unit: z.enum(["minutes", "hours", "days"]),
  }),
  z.strictObject({
    mode: z.literal("at"),
    at: z.iso.datetime({ offset: true }),
  }),
]);

const infoSchema = z
  .string()
  .refine(
    (value) => characterCount(value) <= ACTIVITY_LIMITS.infoCharacters,
    "说明不能超过 10,000 个字符",
  );

const topicUrlSchema = z.string().trim().max(2048, "帖子链接过长");

// Historical creation digests include the original link, even when the old
// parser ignored a /last suffix or extra path segments. New writes stay strict.
function acceptsHistoricalTopicLink(value: string): boolean {
  if (!value) return true;
  try {
    const url = new URL(value);
    if (
      !["http:", "https:"].includes(url.protocol) ||
      url.hostname !== "linux.do" ||
      url.port ||
      url.username ||
      url.password
    )
      return false;
    const parts = url.pathname.split("/").filter(Boolean);
    const rawId = /^\d+$/.test(parts[1] ?? "") ? parts[1] : parts[2];
    return (
      parts[0] === "t" &&
      rawId !== undefined &&
      /^[0-9]{1,19}$/.test(rawId) &&
      BigInt(rawId) > 0n
    );
  } catch {
    return false;
  }
}

/** 代码判定 (docs/programmable-hongbao-design.md): the sender's code judges each submission. */
export const participationModeSchema = z.enum(["password", "direct", "code"]);
export type ParticipationMode = z.infer<typeof participationModeSchema>;

const baseActivitySchema = z.strictObject({
  title: z
    .string()
    .trim()
    .min(1, "请填写红包标题")
    .refine(
      (value) => characterCount(value) <= ACTIVITY_LIMITS.titleCharacters,
      "标题不能超过 100 个字符",
    ),
  topicUrl: topicUrlSchema.refine(
    (value) => !value || normalizeTopicLink(value) !== null,
    "请填写有效的 Linux DO 帖子链接",
  ),
  forceDedicated: z.boolean(),
  joinSquare: z.boolean().default(false),
  /**
   * 允许用令牌领 (docs/personal-token-design.md §8): a 个人令牌 may claim it,
   * get its 附带网页认人 and land a 口令 on it. Changeable once opened too;
   * absent is on.
   */
  allowTokens: z.boolean().optional(),
  /**
   * 允许加注 (docs/raise-design.md): anyone signed in may add 🐟 to it while
   * it runs; its sender may either way. 🐟额红包 with exact numbers only.
   * Changeable once opened too; absent is off.
   */
  allowRaise: z.boolean().optional(),
  /**
   * 对方没有 Credit 账户时，改发到对方的🐟额 (docs/claim-convert-design.md).
   * Only 商户直发 LDC keeps it; once opened it can be turned on, not off.
   * Not defaulted: absent is off in a new 红包, and keeps the one there in a
   * save.
   */
  convertToBalance: z.boolean().optional(),
  deadline: deadlineSchema,
  allocation: z.enum(["sequential", "random"]),
  passwords: z
    .array(passwordSchema)
    .max(ACTIVITY_LIMITS.historicalPasswords, "历史红包最多 100 个口令"),
  quantityVisibility: z.enum(["exact", "fuzzy", "availability", "hidden"]),
  // The roster is always public (redesign 06 §2). Older clients still send
  // these switches; they are accepted and ignored.
  showRecipientList: z.boolean().optional(),
  showRecipientUsername: z.boolean().optional(),
  showRecipientTime: z.boolean().optional(),
  showRecipientAmount: z.boolean().optional(),
  beforeInfo: infoSchema,
  afterClaimInfo: infoSchema,
  afterEndInfo: infoSchema,
  // Preserve the parsed shape of legacy creation requests for idempotency.
  participationMode: participationModeSchema.optional(),
  /**
   * 领取前人机验证: claiming or signing up first passes a human check in a
   * dialog. Optional (not defaulted) for the same reason as above.
   */
  humanCheck: z.boolean().optional(),
  /**
   * How (docs/cap-design.md §3): Cap, or Cloudflare Turnstile. Absent with
   * humanCheck: Turnstile, as before there was a choice.
   */
  humanCheckMethod: z.enum(["cap", "turnstile"]).optional(),
  /**
   * 领取范围 (docs/claim-scope-design.md): who may claim or sign up, by
   * 信任等级 or by name. Absent: everyone. Fixed once opened.
   */
  scope: claimScopeSchema.optional(),
  /**
   * 黑名单 (docs/claim-blocklist-design.md): who may not claim or sign up,
   * whatever the 领取范围 says; only the author reads it. Changeable until
   * the 红包 ends. Not defaulted: a save without it keeps the one there.
   */
  blocked: claimBlockedSchema.optional(),
  /**
   * 附带网页 (docs/attached-page-design.md): an https page shown beside the
   * 红包's own. Absent (or empty): none. Anyone's while its switch is on;
   * fixed once opened.
   */
  pageUrl: z
    .string()
    .trim()
    .max(2048, "地址太长")
    .optional()
    .superRefine((value, ctx) => {
      const problem = value ? pageUrlProblem(value) : null;
      if (problem) ctx.addIssue({ code: "custom", message: problem });
    }),
  /** 附带网页 opens as the 红包 page is entered (§2.7); with a page only. */
  pageAutoOpen: z.boolean().optional(),
});

/**
 * 每人上限 (docs/payout-cap-design.md §1) as saved: the most one share of
 * a 拼手气 or 限时开奖 can be, or one person can get from a 代码判定红包.
 * Written by the server from funding and 「单份可以超过 800 LDC」
 * (withShareCap); absent on everything saved before it, and on 🐟额 and
 * 三方积分 红包, which nothing caps. The split reads it, so 开奖证明 does.
 */
const maxEachSchema = moneySchema.optional();

export const ldcMoneySchema = z.discriminatedUnion("mode", [
  z
    .strictObject({
      mode: z.literal("fixed"),
      totalAmount: moneySchema,
      count: z.number().int().min(1).max(ACTIVITY_LIMITS.rewards),
    })
    .superRefine((value, ctx) => {
      if (!moneySchema.safeParse(value.totalAmount).success) return;
      if (
        amountToMinor(value.totalAmount) % value.count !== 0 ||
        amountToMinor(value.totalAmount) < value.count
      )
        ctx.addIssue({
          code: "custom",
          path: ["totalAmount"],
          message: "总金额必须能精确均分，每份至少 0.01",
        });
    }),
  z
    .strictObject({
      mode: z.literal("custom"),
      amounts: z.array(moneySchema).min(1).max(ACTIVITY_LIMITS.rewards),
    })
    .superRefine((value, ctx) => {
      if (
        value.amounts.some((amount) => !moneySchema.safeParse(amount).success)
      )
        return;
      const sum = value.amounts.reduce(
        (total, amount) => total + BigInt(amountToMinor(amount)),
        0n,
      );
      if (sum > BigInt(Number.MAX_SAFE_INTEGER))
        ctx.addIssue({
          code: "custom",
          path: ["amounts"],
          message: "总金额太大了",
        });
    }),
  z
    .strictObject({
      mode: z.literal("random"),
      algorithm: z.enum(["double_mean_v1", "bounded_mean_v1"]),
      totalAmount: moneySchema,
      count: z.number().int().min(1).max(ACTIVITY_LIMITS.rewards),
      maxEach: maxEachSchema,
    })
    .superRefine((value, ctx) => {
      if (!moneySchema.safeParse(value.totalAmount).success) return;
      if (amountToMinor(value.totalAmount) < value.count)
        ctx.addIssue({
          code: "custom",
          path: ["totalAmount"],
          message: "总金额不足，每份至少需要 0.01",
        });
    }),
  z
    .strictObject({
      mode: z.literal("timed_draw"),
      algorithm: z.enum(["double_mean_v1", "bounded_mean_v1"]),
      totalAmount: moneySchema,
      count: z.number().int().min(1).max(ACTIVITY_LIMITS.rewards),
      participantLimit: z
        .number()
        .int()
        .positive()
        .max(Number.MAX_SAFE_INTEGER)
        .nullable(),
      countdownSeconds: z
        .number()
        .int()
        .positive()
        .max(MAX_DRAW_COUNTDOWN_SECONDS)
        .optional(),
      distributeFullPool: z.boolean(),
      maxEach: maxEachSchema,
    })
    .superRefine((value, ctx) => {
      if (!moneySchema.safeParse(value.totalAmount).success) return;
      if (amountToMinor(value.totalAmount) < value.count)
        ctx.addIssue({
          code: "custom",
          path: ["totalAmount"],
          message: "总奖池不足，每个获奖名额至少需要 0.01",
        });
    }),
  /**
   * 代码判定: a pool only (docs/multi-prize-design.md §2, protocol 5): each
   * person's pending is the code's to say, settled once. A draft from
   * before still carries a number of shares and 每份至少; they no longer
   * count.
   */
  z.strictObject({
    mode: z.literal("code"),
    totalAmount: moneySchema,
    count: z.number().int().min(1).max(ACTIVITY_LIMITS.rewards).optional(),
    minEach: moneySchema.optional(),
    maxEach: maxEachSchema,
  }),
]);
export type LdcMoney = z.infer<typeof ldcMoneySchema>;
export type RandomLdcMoney = Extract<LdcMoney, { mode: "random" }>;
export type TimedDrawMoney = Extract<LdcMoney, { mode: "timed_draw" }>;
export type CodeMoney = Extract<LdcMoney, { mode: "code" }>;
/**
 * Where a 红包's LDC comes from (docs/balance-design.md §14): the author's
 * Credit merchant app paying each claim (商户直发), or their 🐟额, locked
 * when it opens and credited to each claimant's 🐟额 on the spot.
 */
export const activityFundingSchema = z.enum(["merchant", "balance", "points"]);
export type ActivityFunding = z.infer<typeof activityFundingSchema>;
/** Absent on everything saved before 🐟额红包: 商户直发. */
export function fundingOf(value: { funding?: ActivityFunding | null }) {
  return value.funding ?? "merchant";
}

const ldcActivitySchema = baseActivitySchema.extend({
  rewardType: z.literal("ldc"),
  // Optional (not defaulted) for the same reason as participationMode.
  funding: activityFundingSchema.optional(),
  /**
   * The paying merchant; empty for a 🐟额红包 and a 三方积分红包, and for a
   * 商户直发 draft saved before its sender has a merchant.
   */
  merchantId: z.union([z.uuid(), z.literal("")]),
  /**
   * 三方积分 (docs/third-party-points-design.md): the points system paying
   * each claim, from the sender's key for it; only with funding "points".
   */
  pointsSystemId: z.uuid().optional(),
  /** Its system's name, unit, 最小单位 and host, written by the server. */
  points: pointsSnapshotSchema.optional(),
  /**
   * 「单份可以超过 800 LDC」 (docs/payout-cap-design.md §1): a 商户直发
   * 红包's 每人上限 is 2000 LDC instead of 800. Absent: off.
   */
  largeShares: z.boolean().optional(),
  money: ldcMoneySchema,
  /** 代码判定 only: stored apart and encrypted, like the passwords. */
  judge: judgeInputSchema.optional(),
});

function validateActivity(
  activity: z.infer<typeof ldcActivitySchema>,
  context: z.RefinementCtx,
) {
  const funding = fundingOf(activity);
  // 商户直发 with no merchant yet is still a draft: opening asks for one
  // (MERCHANT_NEEDED, docs/redesign/07-pages.md 发多少).
  if (funding !== "merchant" && activity.merchantId !== "")
    context.addIssue({
      code: "custom",
      path: ["merchantId"],
      message:
        funding === "balance" ? "🐟额红包不用商户" : "三方积分红包不用商户",
    });
  if ((funding === "points") !== (activity.pointsSystemId !== undefined))
    context.addIssue({
      code: "custom",
      path: ["pointsSystemId"],
      message:
        funding === "points"
          ? "请选择一种三方积分"
          : "只有三方积分红包选三方积分",
    });
  if (activity.allowRaise) {
    // 每份加多少 tells how many are left (docs/raise-design.md §2).
    if (activity.quantityVisibility !== "exact")
      context.addIssue({
        code: "custom",
        path: ["allowRaise"],
        message: "允许加注和模糊数量不能同时开。",
      });
    if (funding !== "balance")
      context.addIssue({
        code: "custom",
        path: ["allowRaise"],
        message: "只有🐟额红包能允许加注。",
      });
  }
  // 首页领取 off: it is found in 红包广场 (docs/redesign/07 §6).
  if (activity.forceDedicated && !activity.joinSquare)
    context.addIssue({
      code: "custom",
      path: ["joinSquare"],
      message: "关闭了首页领取的红包要加入红包广场",
    });
  const coded = activity.money.mode === "code";
  if (coded !== (activity.participationMode === "code"))
    context.addIssue({
      code: "custom",
      path: ["participationMode"],
      message: coded
        ? "代码判定红包由判定器判定，不用口令"
        : "只有代码判定红包由判定器判定",
    });
  if (coded) {
    if (!activity.forceDedicated)
      context.addIssue({
        code: "custom",
        path: ["forceDedicated"],
        message: "代码判定红包只能在红包页领",
      });
    if (!activity.judge)
      context.addIssue({
        code: "custom",
        path: ["judge"],
        message: "先挑一个判定器",
      });
  } else if (activity.judge)
    context.addIssue({
      code: "custom",
      path: ["judge"],
      message: "只有代码判定红包有判定器",
    });
  if (activity.participationMode === "direct") {
    if (activity.passwords.length > 0)
      context.addIssue({
        code: "custom",
        path: ["passwords"],
        message: "无需口令的红包不能设置口令",
      });
    if (activity.forceDedicated)
      context.addIssue({
        code: "custom",
        path: ["forceDedicated"],
        message: "无需口令的红包不能关闭首页领取",
      });
  } else if (activity.participationMode === "code") {
    if (activity.passwords.length > 0)
      context.addIssue({
        code: "custom",
        path: ["passwords"],
        message: "代码判定红包不能设置口令",
      });
  } else if (activity.passwords.length === 0)
    context.addIssue({
      code: "custom",
      path: ["passwords"],
      message: "至少填写一个口令",
    });
  if (
    (activity.money.mode === "random" ||
      activity.money.mode === "timed_draw") &&
    activity.allocation !== "random"
  )
    context.addIssue({
      code: "custom",
      path: ["allocation"],
      message: "随机金额模式须采用不放回随机领取",
    });
  if (coded && activity.allocation !== "sequential")
    context.addIssue({
      code: "custom",
      path: ["allocation"],
      message: "代码判定红包的金额由判定器定，不预先排序",
    });
  if (activity.money.mode === "timed_draw") {
    if (
      activity.deadline.mode === "duration" &&
      activity.money.countdownSeconds === undefined
    )
      context.addIssue({
        code: "custom",
        path: ["money", "countdownSeconds"],
        message: "请填写最晚开奖倒计时（秒）",
      });
    if (
      activity.deadline.mode === "at" &&
      activity.money.countdownSeconds !== undefined
    )
      context.addIssue({
        code: "custom",
        path: ["money", "countdownSeconds"],
        message: "指定开奖时间不能同时设置倒计时",
      });
  }
  const passwords = new Set<string>();
  activity.passwords.forEach((password, index) => {
    if (passwords.has(password))
      context.addIssue({
        code: "custom",
        path: ["passwords", index],
        message: "口令重复，请移除重复项",
      });
    passwords.add(password);
  });
}

export const activityInputSchema =
  ldcActivitySchema.superRefine(validateActivity);

type ShareCapInput = Pick<
  LdcActivityInput,
  "funding" | "largeShares" | "money"
>;

/**
 * 每人上限 (docs/payout-cap-design.md §1): the most one person can get from
 * a 商户直发 红包, in 分; null for 🐟额 and 三方积分, which nothing caps.
 */
export function shareCapOf(
  input: Pick<ShareCapInput, "funding" | "largeShares">,
) {
  return fundingOf(input) === "merchant"
    ? payoutShareCap(input.largeShares)
    : null;
}

/**
 * The input with 每人上限 written into its money as saved (maxEach): the
 * split of a 拼手气 or 限时开奖 and a 代码判定红包's pool read it from there.
 */
export function withShareCap<T extends ShareCapInput>(input: T): T {
  const money = input.money;
  if (money.mode === "fixed" || money.mode === "custom") return input;
  const { maxEach: _saved, ...rest } = money;
  const cap = shareCapOf(input);
  return {
    ...input,
    money: cap === null ? rest : { ...rest, maxEach: formatAmount(cap) },
  };
}

/** `money` with the 每人上限 `saved` has (an opened 红包 keeps its own). */
export function keepMaxEach(money: LdcMoney, saved: LdcMoney): LdcMoney {
  if (money.mode === "fixed" || money.mode === "custom") return money;
  const { maxEach: _sent, ...rest } = money;
  const cap = maxEachOf(saved);
  return cap === null ? rest : { ...rest, maxEach: formatAmount(cap) };
}

/** The most one share may be as saved (分), or none. */
export function maxEachOf(money: LdcMoney) {
  return "maxEach" in money && money.maxEach !== undefined
    ? amountToMinor(money.maxEach)
    : null;
}

/**
 * Where a 红包's shares go over 每人上限: which field, the cap, and for a
 * split the most its total can be. Null when they do not, or nothing caps
 * them. A 代码判定红包 has no shares: its people are capped as they play.
 */
export function shareCapProblem(input: ShareCapInput): {
  path: (string | number)[];
  cap: number;
  maxTotal: number | null;
} | null {
  const cap = shareCapOf(input);
  if (cap === null) return null;
  const money = input.money;
  if (!moneyIsValid(money)) return null;
  if (money.mode === "fixed")
    return amountToMinor(money.totalAmount) > cap * money.count
      ? { path: ["money", "totalAmount"], cap, maxTotal: null }
      : null;
  if (money.mode === "custom") {
    const index = money.amounts.findIndex(
      (amount) => amountToMinor(amount) > cap,
    );
    return index < 0
      ? null
      : { path: ["money", "amounts", index], cap, maxTotal: null };
  }
  if (money.mode === "random" || money.mode === "timed_draw")
    return amountToMinor(money.totalAmount) > cap * money.count
      ? {
          path: ["money", "totalAmount"],
          cap,
          maxTotal: cap * money.count,
        }
      : null;
  return null;
}

function moneyIsValid(money: LdcMoney) {
  if (money.mode === "custom")
    return money.amounts.every(
      (amount) => moneySchema.safeParse(amount).success,
    );
  return moneySchema.safeParse(money.totalAmount).success;
}

/** 每人上限 in words, for a 红包 whose shares go over it (API errors). */
export function shareCapMessage(problem: {
  cap: number;
  maxTotal: number | null;
}) {
  const cap = formatWholeAmount(problem.cap);
  const total =
    problem.maxTotal === null
      ? ""
      : `，这样分总额最多 ${formatWholeAmount(problem.maxTotal)} LDC`;
  return problem.cap > PAYOUT_SAFE_SHARE_MINOR
    ? `每份最多 ${cap} LDC${total}。Credit 站每天最多只能发出这么多。`
    : `每份最多 ${cap} LDC${total}。要发更多，打开“单份可以超过 800 LDC”。`;
}
/**
 * A saved 红包's settings as they read back: the shape only. The rules
 * check what is written; one added later must not lock out a 红包 saved
 * before it (07 §5, 加入红包广场).
 */
export const storedActivitySchema = ldcActivitySchema;
/** Only the creation envelope accepts old links before the idempotency lookup. */
export const historicalActivityInputSchema = ldcActivitySchema
  .extend({
    topicUrl: topicUrlSchema.refine(
      acceptsHistoricalTopicLink,
      "请填写有效的 Linux DO 帖子链接",
    ),
  })
  .superRefine(validateActivity);
/** Apply only after resolving a new create request's idempotency key. */
export const newActivityInputSchema = activityInputSchema.superRefine(
  (value, context) => {
    // 每人上限 (docs/payout-cap-design.md §1): new 红包 only, so one saved
    // before it still opens and edits as it was.
    const capped = shareCapProblem(value);
    if (capped)
      context.addIssue({
        code: "custom",
        path: capped.path,
        message: shareCapMessage(capped),
      });
    if (value.passwords.length > ACTIVITY_LIMITS.passwords)
      context.addIssue({
        code: "custom",
        path: ["passwords"],
        message: `最多 ${ACTIVITY_LIMITS.passwords} 条有效口令`,
      });
    if (
      value.quantityVisibility !== "exact" &&
      value.quantityVisibility !== "fuzzy"
    )
      context.addIssue({
        code: "custom",
        path: ["quantityVisibility"],
        message: "数量展示仅支持精确或模糊",
      });
  },
);
export type ActivityInput = z.infer<typeof activityInputSchema>;
export type LdcActivityInput = ActivityInput;
export function ldcAmounts(input: LdcActivityInput): number[] {
  if (input.money.mode === "random" || input.money.mode === "timed_draw")
    throw new Error("Random amounts must come from saved server inventory");
  if (input.money.mode === "code")
    throw new Error("A code-judged share is made when it is claimed");
  return input.money.mode === "fixed"
    ? Array<number>(input.money.count).fill(
        amountToMinor(input.money.totalAmount) / input.money.count,
      )
    : input.money.amounts.map(amountToMinor);
}

/**
 * How many claims it can have: its shares; a 代码判定红包, which has none
 * (protocol 5), one per 0.01 of its pool.
 */
export function ldcRewardCount(input: LdcActivityInput): number {
  if (input.money.mode === "custom") return input.money.amounts.length;
  if (input.money.mode === "code")
    return amountToMinor(input.money.totalAmount);
  return input.money.count;
}

export function ldcTotalMinor(input: LdcActivityInput): number {
  if (input.money.mode !== "custom")
    return amountToMinor(input.money.totalAmount);
  const total = input.money.amounts.reduce(
    (sum, value) => sum + BigInt(amountToMinor(value)),
    0n,
  );
  if (total > BigInt(Number.MAX_SAFE_INTEGER))
    throw new Error("Total amount exceeds safe integer range");
  return Number(total);
}

/** Compares reward configuration rather than decimal spelling or object order. */
export function sameLdcMoney(left: LdcMoney, right: LdcMoney): boolean {
  if (left.mode === "custom" && right.mode === "custom")
    return (
      left.amounts.length === right.amounts.length &&
      left.amounts.every(
        (amount, index) =>
          amountToMinor(amount) === amountToMinor(right.amounts[index] ?? "0"),
      )
    );
  if (left.mode === "custom" || right.mode === "custom") return false;
  return (
    left.mode === right.mode &&
    left.count === right.count &&
    amountToMinor(left.totalAmount) === amountToMinor(right.totalAmount) &&
    // 每人上限 changes the split (docs/payout-cap-design.md §1).
    maxEachOf(left) === maxEachOf(right) &&
    (left.mode !== "random" ||
      (right.mode === "random" && left.algorithm === right.algorithm)) &&
    // 代码判定's 每份至少 no longer counts (protocol 5): the pool alone.
    (left.mode !== "code" || right.mode === "code") &&
    (left.mode !== "timed_draw" ||
      (right.mode === "timed_draw" &&
        left.algorithm === right.algorithm &&
        left.participantLimit === right.participantLimit &&
        left.countdownSeconds === right.countdownSeconds &&
        left.distributeFullPool === right.distributeFullPool))
  );
}

/** Integer bounds, tightened only where total conservation makes a bound unreachable. */
export function boundedMeanLimits(
  totalMinor: number,
  count: number,
  /** 每人上限 in the same units, when the split has one. */
  cap: number | null = null,
) {
  if (
    !Number.isSafeInteger(totalMinor) ||
    !Number.isInteger(count) ||
    count < 1 ||
    count > ACTIVITY_LIMITS.rewards ||
    totalMinor < count
  )
    throw new Error("Invalid random reward total or count");
  const total = BigInt(totalMinor);
  const n = BigInt(count);
  const lower = total / (2n * n) > 1n ? total / (2n * n) : 1n;
  const uncapped = (3n * total + 2n * n - 1n) / (2n * n);
  const upper = cap !== null && BigInt(cap) < uncapped ? BigInt(cap) : uncapped;
  const feasibleMin = total - (n - 1n) * upper;
  const feasibleMax = total - (n - 1n) * lower;
  return {
    min: Number(lower > feasibleMin ? lower : feasibleMin),
    max: Number(upper < feasibleMax ? upper : feasibleMax),
  };
}

export function emptyActivityInput(): LdcActivityInput {
  return {
    title: "",
    topicUrl: "",
    forceDedicated: false,
    joinSquare: false,
    deadline: { mode: "duration" },
    allocation: "sequential",
    passwords: [],
    quantityVisibility: "exact",
    beforeInfo: "",
    afterClaimInfo: "",
    afterEndInfo: "",
    rewardType: "ldc",
    merchantId: "",
    money: { mode: "fixed", totalAmount: "1.00", count: 1 },
  };
}

/** 取消排队: the claim still waiting, by its submission. */
export const cancelClaimSchema = z.strictObject({ submissionId: z.uuid() });

export const createActivitySchema = z.strictObject({
  requestId: z.uuid(),
  activity: historicalActivityInputSchema,
});
export const updateActivitySchema = z.strictObject({
  version: z.number().int().positive(),
  activity: activityInputSchema,
});
export const openActivitySchema = z.strictObject({
  version: z.number().int().positive(),
  merchantId: z.uuid().optional(),
  credentialVersion: z.number().int().positive().optional(),
});
export const deleteActivitySchema = z.strictObject({
  version: z.number().int().positive(),
});
export type DeleteActivityInput = z.infer<typeof deleteActivitySchema>;
/**
 * 定时开放 (docs/scheduled-opening-design.md §1): `at` a time 5 minutes to
 * 30 days on; null takes the timing back.
 */
export const scheduleActivitySchema = z.strictObject({
  version: z.number().int().positive(),
  at: z.iso.datetime({ offset: true }).nullable(),
});
export type ScheduleActivityInput = z.infer<typeof scheduleActivitySchema>;
/** 定时开放's window: from 5 minutes on, at most 30 days on (§1). */
export const SCHEDULE_MIN_LEAD_MS = 5 * 60_000;
export const SCHEDULE_MAX_LEAD_MS = 30 * 86_400_000;

export type CreateActivityInput = z.infer<typeof createActivitySchema>;
export type UpdateActivityInput = z.infer<typeof updateActivitySchema>;
export type OpenActivityInput = z.infer<typeof openActivitySchema>;
export type ActivityStatus = "draft" | "active" | "ended" | "archived";
export const activityRewardFilterSchema = z.enum([
  "all",
  "ldc",
  "fixed",
  "custom",
  "random",
  "timed_draw",
]);
export type ActivityRewardFilter = z.infer<typeof activityRewardFilterSchema>;
export type ActivityStatusCounts = Record<ActivityStatus | "all", number>;
export type ActivityHistoryFilters = {
  type?: ActivityRewardFilter;
  /** finished: ended or archived (已结束 includes 已归档). */
  status?: ActivityStatus | "all" | "finished";
  /**
   * Part of a 红包's name (我参与的: or of its 红包作者's), or a pasted link of
   * a 红包 or of the post it is in.
   */
  q?: string;
};
/** 我参与的 only: `waiting` keeps the rewards still on their way (还没到账). */
export type ParticipationFilters = ActivityHistoryFilters & {
  payout?: "waiting";
  /**
   * With the 代码判定红包 one has played and has no claim of (PlayedSummary).
   * Only for who asks: a page or 小程序 from before them breaks on their kind,
   * so its list and its counts stay without them.
   */
  played?: "1";
};
/** A public projection summarizes LDC amounts without exposing custom amount arrays. */
export type ActivityRewardSummary = {
  mode: LdcMoney["mode"];
  totalAmount?: string;
  unitAmount?: string;
  count?: number;
  algorithm?: RandomLdcMoney["algorithm"];
  participantLimit?: number | null;
  distributeFullPool?: boolean;
  /** 代码判定: 每份至少. */
  minEach?: string;
};
export type AccountHistorySummary = {
  initiatedCount: number;
  /** 红包 it has a claim or a sign-up in: 我参与的 without `played`. */
  participatedCount: number;
  /**
   * 代码判定红包 it has played and has no claim of (PlayedSummary), in none of
   * the above: 我参与的 with `played` lists the two together.
   */
  playedCount?: number;
  /** What everyone took from this account's 红包: claims and prizes. */
  sentAmount: string;
  /** What this account took: its claims and prizes. */
  receivedAmount: string;
  /** Its own 加注 (docs/raise-design.md §3.6): 我加注的, shown from the first. */
  raisedCount?: number;
  /**
   * Of receivedAmount, the LDC not in its Credit account yet: paused,
   * queued or being checked. What failed for good is in neither.
   */
  pendingAmount?: string;
  /** Rewards still on their way to it, LDC and 三方积分 (我参与的's 还没到账). */
  pendingCount?: number;
  /** This calendar month's part of sentAmount and receivedAmount (UTC+8). */
  sentThisMonth?: string;
  receivedThisMonth?: string;
};

/**
 * Why a 红包 ended, as stored when it did (activities.end_reason): the pages
 * say it from here instead of guessing from its clock and its shares.
 */
export type ActivityEndReason =
  | "exhausted"
  | "expired"
  | "manual"
  | "judge"
  | "stopped"
  | "funds"
  | "points";

export type ActivityAuthor = PublicUserProfile & {
  id: string;
};

/** Counts are null (and the limit omitted) in public fuzzy projections. */
export type DrawSummary = {
  state: "waiting" | "settling" | "completed" | "empty";
  deadlineAt: string | null;
  closedAt: string | null;
  reason: "full" | "deadline" | "manual" | null;
  registeredCount: number | null;
  winnerCount: number | null;
  participantLimit?: number | null;
};

/**
 * 开奖证明 (docs/draw-proof-design.md): on a v2 红包's public read, what
 * the roster dialog says. A 限时开奖 is drawn from one drand round after
 * closing; a 拼手气 (or 自定义 in random order) hands out a queue sealed at
 * opening. The full data is at GET /api/activities/:id/proof.
 */
export type DrawProof =
  | {
      kind: "draw";
      /** The round after closing; before then, the round after the deadline. */
      round: number;
      roundAt: string;
      /** From closing on: the frozen roster's 名单哈希. */
      rosterHash?: string;
      /** Once the round is fetched: its randomness (payments being made). */
      randomness?: string;
    }
  | { kind: "queue"; commitment: string };

/** One sign-up of a 限时开奖's frozen roster, as anyone can see it. */
export type ProofRosterEntry = {
  ordinal: number;
  registrationId: string;
  registeredAt: string;
  user: PublicUserProfile;
};

/**
 * GET /api/activities/:id/proof: everything a v2 红包's random parts came
 * from, for the 🎲 page, the check in the browser and the verification
 * script (docs/draw-proof-design.md). Whatever is public at its stage is
 * here; the rest is null until it comes. Amounts are in 0.01 LDC.
 *
 * Version 3 (docs/raise-design.md §6): someone raised it (加注), and its
 * `raises` are part of the sum. Its activity's money is always what it
 * opened with.
 */
export type ActivityProofData =
  | {
      kind: "draw";
      version: 2 | 3;
      /**
       * registering: the roster is open; waiting: frozen, the round not
       * fetched yet; drawing: drawn, payments being made; drawn: published;
       * undrawn: ended with no draw (short of funds, its 三方积分 gone).
       */
      stage: "registering" | "waiting" | "drawing" | "drawn" | "undrawn";
      activity: {
        id: string;
        title: string;
        author: PublicUserProfile;
        deadlineAt: string;
        /** Null while the roster is open. */
        closedAt: string | null;
        money: TimedDrawMoney;
        /**
         * 三方积分 (docs/third-party-points-design.md §2): the unit and its
         * 最小单位 in 分 the amounts were split by; absent, LDC and 1.
         */
        unit?: string;
        step?: number;
      };
      drand: {
        chainHash: string;
        /** While the roster is open, the round after the deadline. */
        round: number;
        roundAt: string;
        /** Null until the round is fetched. */
        randomness: string | null;
        signature: string | null;
      };
      /** The sign-ups so far; the hash once closed. */
      roster: { hash: string | null; entries: ProofRosterEntry[] };
      /** Version 3: every 加注 in order; their 加注指纹 once closed. */
      raises?: ProofRaise[];
      raiseHash?: string | null;
      seed: string | null;
      /**
       * Once drawn: the ordinals in the order they were picked, the prize
       * pool by position, and the prize each winner got.
       */
      result: {
        picked: number[];
        amounts: number[];
        winners: { ordinal: number; position: number; amountMinor: number }[];
      } | null;
    }
  | {
      kind: "queue";
      version: 2 | 3;
      stage: "running" | "ended";
      activity: {
        id: string;
        title: string;
        author: PublicUserProfile;
        openedAt: string;
        endedAt: string | null;
        money: Extract<LdcMoney, { mode: "random" | "custom" }>;
        /** 三方积分: as for a draw; absent, LDC and 1. */
        unit?: string;
        step?: number;
      };
      commitment: string;
      /** Null until the 红包 is over. */
      secret: string | null;
      /** The shares claimed so far, in order; once over, all of them. */
      queue: {
        position: number;
        amountMinor: number;
        claim: { user: PublicUserProfile; claimedAt: string } | null;
      }[];
      /** Version 3: every 加注 in order. */
      raises?: ProofRaise[];
    }
  /** Opened before v2, or nothing random about it. */
  | { kind: "none" };

export type ActivitySummary = {
  participationMode?: ParticipationMode;
  id: string;
  title: string;
  rewardType: "ldc";
  /** Absent: 商户直发. */
  funding?: ActivityFunding;
  /** 三方积分红包 (docs/third-party-points-design.md): its system. */
  points?: ActivityPoints;
  forceDedicated: boolean;
  status: ActivityStatus;
  version: number;
  createdAt: string;
  openedAt: string | null;
  deadlineAt: string | null;
  topicUrl: string | null;
  totalCount: number;
  claimedCount: number;
  /**
   * 代码判定, protocol 5 (docs/multi-prize-design.md §4.5): no shares, so
   * 奖池还剩 — totalCount there is the pool in 分, not a count.
   */
  poolLeft?: string;
  reward?: ActivityRewardSummary;
  paymentMode?: PaymentMode;
  draw?: DrawSummary;
  /** 代码判定红包 the 站长 stopped (停用): ended, for that reason. */
  stopped?: true;
  /**
   * Ended because its merchant's Credit balance stayed short for three days
   * (docs/payout-stop-design.md §1).
   */
  fundsStopped?: true;
  /** Once it ended: why. Absent until then, and before the sweep saw it. */
  endReason?: ActivityEndReason;
  /** 代码判定, protocol 5: over, and everyone's share is still being settled. */
  settling?: true;
  /** As PublicActivity's: running, and its claims wait for its merchant. */
  fundsPaused?: { stopAt: string | null };
  /**
   * Running, and its claims wait for another reason: its code failed, or
   * its 三方积分 is paused or gone.
   */
  claimsPaused?: "judge" | "points";
  /** "judge": one 到点执行 did, not five judgments running (judge-wake §2.4). */
  claimsPausedByWake?: true;
  /**
   * Payments of its claims that are held up (no balance, the day's limit, a
   * refused 密钥, or over ten minutes old), for 我发的; absent when none.
   */
  openPayments?: number;
  /** 定时开放 (docs/scheduled-opening-design.md): a draft opening then. */
  scheduledOpenAt?: string;
  /** Its last timing did not open it: when, and why in words. */
  scheduleFailure?: { at: string; reason: string };
  /**
   * 加注 on it so far (docs/raise-design.md), for its sender, 模糊 or not;
   * absent when nobody raised it.
   */
  raise?: { amount: string; people: number; count: number };
};

export type ManagedActivity = ActivitySummary & {
  author: ActivityAuthor;
  config: ActivityInput;
  /** 口令 added after it opened: the last ones of config.passwords. */
  addedPasswords?: string[];
  /** 附带网页 the 站长 stopped: no longer shown on the 红包 page. */
  pageStopped?: true;
  openingBlockedReason?: LdcOpeningBlockedReason;
  /** 代码判定: this code and these tests passed its sender's 部署. */
  judgePassed?: boolean;
  /**
   * 代码判定: its code failed, five judgments running or (ByWake) one
   * 到点执行 (docs/judge-wake-design.md §2.4); it may end early.
   */
  judgePaused?: true;
  judgePausedByWake?: true;
  /**
   * 代码判定: someone has 待结算 and its code runs, so it cannot be ended
   * early (multi-prize §4.2), as once someone claimed.
   */
  judgePending?: true;
  /**
   * 封票 and not over (docs/judge-wake-design.md §5). `held`: someone but
   * its sender was judged and its code runs, so it cannot be ended early.
   */
  judgeSealed?: { held: boolean };
  /** 代码判定 on 🐟额: its 判定器 takes 加注 (docs/raise-design.md §10). */
  judgeRaises?: true;
  /** 代码判定 with another's 判定器 (judge-square §15.4): whose, and how it stands. */
  judgeSource?: JudgeSource;
  /** 密钥 filled (docs/judge-key-design.md §3): their keys, never what. */
  judgeKeys?: string[];
};

export type PublicQuantity =
  | { mode: "hidden" }
  | { mode: "exact"; total: number; claimed: number; remaining: number }
  | { mode: "availability"; available: boolean }
  | { mode: "fuzzy"; level: "plenty" | "limited" | "low" | "empty" }
  /**
   * 代码判定, protocol 5 (docs/multi-prize-design.md §4.5): no shares, so
   * 奖池还剩 — the pool less what was paid and everyone's pending.
   */
  | { mode: "pool"; left: string };

/** One face on the 名单入口. */
export type RosterPreviewPerson = PublicUserProfile & { id: string };

export type PublicActivity = {
  participationMode?: ParticipationMode;
  id: string;
  title: string;
  rewardType: "ldc";
  /** Absent: 商户直发. */
  funding?: ActivityFunding;
  /** 三方积分红包 (docs/third-party-points-design.md): its system. */
  points?: ActivityPoints;
  status: ActivityStatus;
  author: ActivityAuthor;
  forceDedicated: boolean;
  topicUrl: string | null;
  openedAt: string | null;
  deadlineAt: string | null;
  quantity: PublicQuantity;
  reward?: ActivityRewardSummary;
  beforeInfo: string;
  afterEndInfo?: string;
  paymentMode?: PaymentMode;
  openingBlockedReason?: LdcOpeningBlockedReason;
  draw?: DrawSummary;
  drawProof?: DrawProof;
  /** Claiming or signing up first passes a human check. */
  humanCheck?: true;
  /** With humanCheck: which one. */
  humanCheckMethod?: HumanCheckMethod;
  /** 领取范围: absent for everyone. */
  scope?: PublicClaimScope;
  /** 代码判定: the prompt, fingerprints, and the code once it is over. */
  judge?: PublicJudge;
  /** 代码判定红包 the 站长 stopped (停用): ended, for that reason. */
  stopped?: true;
  /**
   * Ended because its merchant's Credit balance stayed short for three days
   * (docs/payout-stop-design.md §1).
   */
  fundsStopped?: true;
  /** Once it ended: why. Absent until then, and before the sweep saw it. */
  endReason?: ActivityEndReason;
  /**
   * Open, and its merchant's Credit balance ran short: claims and sign-ups
   * wait; at stopAt (ISO) it ends if still short (payout-stop §6). Null:
   * that time is over and it waits still (Merchant's fundsStopAt).
   */
  fundsPaused?: { stopAt: string | null };
  /**
   * 附带网页: absent when none, the switch is off or the 站长 stopped it
   * (docs/attached-page-design.md §1).
   */
  page?: AttachedPage;
  /**
   * A draft's deadline as set, for its 未开放 page (05 §13): counted from
   * opening, or a fixed time; a timed draw's countdown too, when it has one.
   */
  draftDeadline?: ActivityInput["deadline"];
  draftCountdownSeconds?: number;
  /** 定时开放: a draft its ActivityDO opens then (scheduled-opening-design §6). */
  scheduledOpenAt?: string;
  /**
   * Up to five people for the 名单入口, read with the rest so they match the
   * numbers: the latest claims; while a draw is open, the latest sign-ups;
   * once it is drawn, the biggest prizes. Only on a single 红包's read.
   */
  rosterPreview?: RosterPreviewPerson[];
  /**
   * 在看人数 once it is over (docs/viewer-stats-design.md), for everyone:
   * the most signed-in people on its page at once, and how many different
   * ones looked. Missing when nobody was counted (over before 2026-11-19).
   */
  viewers?: ViewerStats;
  /**
   * 加注 (docs/raise-design.md §3.1): only while it can be raised, or once
   * somebody did. The totals and shares above already count them.
   */
  raise?: ActivityRaise;
};

/**
 * 在看人数 (docs/viewer-stats-design.md): of the people on a 红包's live
 * channel (signed in, each once however many tabs), the most at once and
 * since when (`peakAt`), and how many different ones were ever on it.
 */
export type ViewerStats = {
  peak: number;
  peakAt: string;
  total: number;
};

/**
 * Its curve: from `start`, one point every `stepSeconds`, each the most
 * people on the page in that stretch; after the last point, `last` (how
 * many were on it then) until now, or until `end` once it is over.
 */
export type ViewerCurve = {
  start: string;
  stepSeconds: number;
  values: number[];
  last: number;
  end?: string;
};

/** `GET /api/activities/:id/viewers`: the numbers and the curve. */
export type ActivityViewersDetail = {
  viewers: ViewerStats | null;
  curve: ViewerCurve | null;
};

/**
 * What a 红包's live channel pushes (`GET /api/activities/:id/live`,
 * signed-in viewers only). `activity`: its public read, the same for
 * everyone, as it is now; sent on connecting and after each change, a
 * burst as one. `mine`: something only this person sees there changed (a
 * payment of theirs; for the sender, one in their 名单, or their own edit
 * elsewhere), so the page reads its own part again. `viewers`: how many
 * people have its page open on the channel, each counted once however many
 * tabs; sent on connecting and whenever it changes, with the most at once
 * and how many different people looked so far (viewer-stats §3).
 */
export type ActivityLiveMessage =
  | {
      type: "mine";
      /**
       * Only a payment of theirs moved (the merchant cycle, 三方积分): the
       * page reads the claim and the 名单 again, not the sender's own copy
       * (sweep 2026-11-21, L2). Absent: all of their own part. A client
       * that does not know it (the 社区小程序) reads all, as before.
       */
      payment?: true;
    }
  /**
   * To the one who sent it, while their claim waits. 代码判定
   * (docs/programmable-hongbao-design.md §3 一批一起写): how many are judged
   * before their submission, once, as it joins the queue; the page counts
   * down by 已判定 N 次. A direct or 口令 claim
   * (docs/claim-capacity-design.md §3 第 1 期): how many are before it and
   * about how many seconds that is, as it joins and after each turn; its
   * submission, to leave the line by (取消排队).
   */
  | { type: "queued"; ahead: number; seconds?: number; submissionId?: string }
  /**
   * To one whose reward waits its turn to be paid: how many go before it
   * now, as a payment leaves the line (PaymentLine,
   * docs/payout-line-design.md). The whole number each time, so one missed
   * is put right by the next. Not to the 社区小程序.
   */
  | ({ type: "place" } & PaymentLine)
  | ((
      | {
          type: "activity";
          activity: PublicActivity;
          /** The 加注 written since the last one sent (raise-design §7). */
          raises?: RaiseEntry[];
        }
      | {
          type: "viewers";
          count: number;
          peak?: number;
          peakAt?: string;
          total?: number;
        }
      /**
       * 代码判定: how many verdicts its code has given (PublicJudge.judged);
       * protocol 5, what the pool has left with it (PublicJudge.unclaimed),
       * the whole 红包 coming only when someone settles or it ends
       * (docs/multi-prize-design.md §4.3).
       */
      | { type: "judged"; count: number; unclaimed?: string }
      /** 代码判定, protocol 4: what everyone sees changed (PublicJudge.view). */
      | { type: "view"; view: JudgeView }
      /**
       * 代码判定, protocol 4: lines added to 动态 (newest first, at most
       * twenty) and how many in all (PublicJudge.announcements).
       */
      | { type: "announce"; items: JudgeAnnouncement[]; total: number }
    ) & {
      /**
       * Sent to everyone: one up each time on this 红包's channel; a
       * connection's first messages carry the number it stands at
       * (docs/multi-prize-design.md §4.3). A page that sees one skipped
       * reads the 红包 whole again.
       */
      seq: number;
    });

export type ActivityList = {
  items: ActivitySummary[];
  nextCursor: string | null;
  total?: number;
  statusCounts?: ActivityStatusCounts;
};
export type ActivityPaymentSummary = {
  pendingAmount: string;
  confirmedAmount: string;
  totalAmount: string;
  pendingCount: number;
  confirmedCount: number;
  totalCount: number;
};
export type ActivityPaymentActivity = ActivitySummary & {
  merchantId: string;
};
export type ActivityPaymentList = {
  items: ActivityPaymentActivity[];
  total: number;
  nextCursor: string | null;
};
export type ActivityPaymentTarget = Extract<
  MerchantPayment,
  { source: "claim" }
> & {
  recipientProfile: PublicUserProfile;
};
export type ActivityPaymentTargetList = {
  activityId: string;
  merchantId: string;
  items: ActivityPaymentTarget[];
  total: number;
  summary: ActivityPaymentSummary;
  nextCursor: string | null;
};
/** One payment of the account's 红包, across all of them (/payments). */
export type AccountPayment = ActivityPaymentTarget & { merchantId: string };
/**
 * A 红包 heading its payments: what it is, and how far its payments are,
 * whatever the filter or the search.
 */
export type AccountPaymentGroup = ActivitySummary & {
  confirmedAmount: string;
  confirmedCount: number;
  openCount: number;
  failedCount: number;
};
export type AccountPaymentSummary = {
  confirmedAmount: string;
  confirmedCount: number;
  /** Not confirmed yet (attention included, 未发出 not: it is over). */
  openAmount: string;
  openCount: number;
  /** Sending paused (异常待处理), not counting the held ones. */
  attentionCount: number;
  /**
   * Stopped for want of the claimant's Credit account: theirs to send again
   * or turn into 🐟, then the system's to end or convert. In openCount too.
   */
  heldCount: number;
  /** 未发出: the recipient had no Credit account, and it was not sent again. */
  failedCount: number;
  /** Waiting for its sender to update the original order's key. */
  repairableCount: number;
  firstRepairableId: string | null;
  /** Whose the open payments are: one of these paused holds them back. */
  openMerchantIds: string[];
};
/** attention: those `attentionCount` counts (发放异常). */
export type AccountPaymentFilter =
  | "all"
  | "open"
  | "attention"
  | "confirmed"
  | "failed";
/** The longest search the payments take. */
export const ACCOUNT_PAYMENT_SEARCH_MAX = 128;
/**
 * Payments grouped by 红包: the 红包 with the latest payment first, each
 * one's payments newest first, 20 at a time (a group may go on in the next
 * page). The summary covers every payment in scope, whatever the filter or
 * the search; `total` counts what the list holds.
 */
export type AccountPaymentList = {
  items: AccountPayment[];
  activities: Record<string, AccountPaymentGroup>;
  summary: AccountPaymentSummary;
  total: number;
  nextCursor: string | null;
};
export type AccountPaymentDetail = {
  payment: MerchantPaymentDetail;
  merchant: Merchant;
  activity: { id: string; title: string; draw: boolean };
};
export type ActivityIssue = { path: string; message: string };
/** 领取前人机验证's two ways (docs/cap-design.md). */
export type HumanCheckMethod = "cap" | "turnstile";
/** What the page needs for a 红包 that asks for a human check. */
export type HumanCheckChallenge = {
  /** Absent: Turnstile (what pages before Cap know). */
  method?: "cap";
  /** Turnstile's site key, or Cap's site. */
  siteKey: string;
  /** Turnstile `action`: what the token is for. */
  action: "claim" | "register";
  /** Turnstile `cData`: the 红包 it is for. */
  cData: string;
  /** Cap: where to ask for a challenge, on this site (`/api/cap/<scope>/`). */
  endpoint?: string;
};
/**
 * 人机验证测试 (/api/site/human-check, 领红包 help): each kind this site
 * has, bound to no 红包 and never verified, or null where it has none.
 */
export type HumanCheckTest = {
  turnstile: { siteKey: string; action: "test" } | null;
  cap: { endpoint: string } | null;
};
export type ActivityError = {
  error: { code: string; message: string; issues?: ActivityIssue[] };
  attemptCooldown?: AttemptCooldown;
  /** HUMAN_CHECK_REQUIRED: pass it, then send the same submission again. */
  humanCheck?: HumanCheckChallenge;
  /** JUDGE_NOTICES: the same submission again, with `notices` they agree to. */
  judgeNotices?: JudgeNoticesNeeded;
};

export const passwordSolveSchema = z.strictObject({
  submissionId: z.uuid(),
  password: passwordSchema,
  discoveryId: z.uuid().optional(),
  participationMode: z.literal("password").optional(),
});
export type PasswordClaimInput = z.infer<typeof passwordSolveSchema>;
/** A Turnstile or Cap token, sent once the 红包 asked for it (HUMAN_CHECK_REQUIRED). */
const humanTokenSchema = z.string().min(1).max(2048).optional();
/** 附带网页认人 (docs/page-identity-design.md §2): asking for a token. */
export const pageIdentityRequestSchema = z
  .object({
    nonce: z
      .string()
      .regex(PAGE_IDENTITY_NONCE, "nonce 要是 8–128 个字母、数字或 -_.~")
      .optional(),
  })
  .strict();

export const claimActivitySchema = z.union([
  z.strictObject({
    ...passwordSolveSchema.shape,
    humanToken: humanTokenSchema,
  }),
  z.strictObject({
    submissionId: z.uuid(),
    participationMode: z.literal("direct"),
    humanToken: humanTokenSchema,
  }),
  z
    .strictObject({
      submissionId: z.uuid(),
      participationMode: z.literal("code"),
      input: judgeAnswerSchema.or(z.literal("")).default(""),
      /**
       * 参加 (docs/judge-hooks-design.md §2): taking part in a 红包 whose
       * code exports onUserJoin, with nothing typed.
       */
      join: z.literal(true).optional(),
      /**
       * 链接参数 (docs/liebian-design.md §1): the ?p= of the 红包 page it was
       * sent from, for the code as submission.param.
       */
      link: z.string().regex(PAGE_LINK_PARAM).optional(),
      /**
       * 微通知 they agreed to set aside for this 红包 (docs/judge-wake-design.md
       * §4), with their first submission; no part of what is submitted.
       */
      notices: z.number().int().min(1).max(JUDGE_LIMITS.notices).optional(),
      humanToken: humanTokenSchema,
    })
    .refine(({ input, join }) => (input === "") === (join === true), {
      path: ["input"],
      message: `请输入 1–${JUDGE_LIMITS.inputCharacters} 个字`,
    }),
]);
export const endActivitySchema = z.strictObject({
  version: z.number().int().positive(),
});
export type ClaimActivityInput = z.infer<typeof claimActivitySchema>;
export type EndActivityInput = z.infer<typeof endActivitySchema>;

export type ActivityPasswords = {
  passwords: {
    text: string;
    isClaimPassword: boolean;
    isSolved: boolean;
    isRegistrationPassword?: boolean;
    /** Added after the 红包 opened (business-spec 开放后修改). */
    addedAfterOpening?: true;
  }[];
  hiddenCount: number;
  canSolve: boolean;
};
export type SolveResult = {
  outcome: "solved" | "incorrect" | "ended" | "archived";
  passwordMatched?: boolean | null;
  attemptCooldown?: AttemptCooldown;
};

export type ClaimSummary = {
  id: string;
  activity: ParticipationActivity;
  rewardType: "ldc";
  claimedAt: string;
  sourcePassword?: string;
  amount?: string;
  /** None for a 🐟额红包: the amount is in the claimant's 🐟额 already. */
  payment?: PaymentView;
  /**
   * 自领: the sender's own share, never paid (a 🐟额红包's goes back to
   * their 🐟额) (docs/self-claim-design.md).
   */
  self?: true;
};
export type ParticipationActivity = {
  participationMode?: ParticipationMode;
  id: string;
  title: string;
  /** Absent: 商户直发. */
  funding?: ActivityFunding;
  /** 三方积分红包 (docs/third-party-points-design.md): its system. */
  points?: ActivityPoints;
  status: ActivityStatus;
  deadlineAt?: string | null;
  createdAt?: string;
  author?: ActivityAuthor;
  reward?: ActivityRewardSummary;
  draw?: DrawSummary;
};
export type ClaimDetail = Omit<ClaimSummary, "rewardType"> & {
  afterClaimInfo: string;
} & {
  rewardType: "ldc";
  amount: string;
  payment?: PaymentView;
  /**
   * 代码判定: what the claimant typed, the code's reply (protocol 5: what
   * it said to them last, maybe with another's judgment), why the amount is
   * not what the code asked (按上限发, 按每份至少发, 最后一份), and on
   * which of their judged submissions it came (第 N 次领到, from 1).
   */
  judge?: {
    input: string;
    message?: string;
    note?: JudgeNote;
    attempt: number;
    /** Protocol 5: no judgment settled them, the 红包's end did (§9). */
    atEnd?: true;
  };
};
export type ClaimResult = (
  | { result: "claimed" | "already_claimed"; claim: ClaimDetail }
  | {
      result: "registered" | "already_registered";
      registration: RegistrationDetail;
    }
  /**
   * Nothing taken. cancelled: 取消排队 (docs/claim-capacity-design.md §3
   * 第 1 期), it left the line before its share was written.
   */
  | { result: "incorrect" | "draft" | "ended" | "archived" | "cancelled" }
  /** 代码判定 said no; its reply, if any. */
  | { result: "rejected"; message?: string }
  /**
   * 代码判定, protocol 5 (docs/multi-prize-design.md §4.1): judged — its
   * reply, what it moved (signed, as added) and the pending after; and
   * `settled` when this judgment settled them: the claim when it paid,
   * null for nothing (结算 0). `view`: what only they see after it, as
   * MyStanding's, so the page has it without reading their part again
   * (§4.4).
   */
  | {
      result: "judged";
      message?: string;
      moved: { added: string; pending: string };
      settled?: { claim: ClaimDetail | null };
      view: MyStanding["view"];
      /** Their 链接参数 after it, as MyStanding's (docs/liebian-design.md §1). */
      link?: MyStanding["link"];
      /** Their own times to come after it, when it changed them. */
      timers?: NonNullable<MyStanding["timers"]>;
    }
) & { attemptCooldown?: AttemptCooldown; passwordMatched?: boolean | null };
export type ClaimList = { items: ClaimSummary[]; nextCursor: string | null };
export type RegistrationStatus = "registered" | "drawing" | "won" | "not_won";
export type RegistrationDetail = {
  id: string;
  activity: ParticipationActivity;
  registeredAt: string;
  status: RegistrationStatus;
  drawAt: string | null;
  claim: ClaimDetail | null;
  sourcePassword?: string;
};
export type ActivityParticipationResponse = {
  claim: ClaimDetail | null;
  registration: RegistrationDetail | null;
  /** They are in this 红包's 黑名单 (docs/claim-blocklist-design.md §6); absent: not. */
  blocked?: true;
  /**
   * A direct or 口令 claim of theirs checked and waiting for its share
   * (docs/claim-capacity-design.md §3 第 1 期): a page opened or reloaded
   * meanwhile shows 领取中 and can leave the line.
   */
  waiting?: { submissionId: string };
  /**
   * 代码判定, protocol 5 (docs/multi-prize-design.md §3.4, §4.1): their own
   * part once judged — 待结算, whether settled, and what only they see.
   */
  standing?: MyStanding;
};
/** One's own part in a protocol 5 代码判定红包 (§4.1). */
export type MyStanding = {
  /** 待结算, as "1.20"; "0.00" once settled. */
  pending: string;
  /** Settled: what with is the claim's (none: 没有领到). */
  settled: boolean;
  /** What only they see (player.view), null when the code wrote none. */
  view: { summary?: string; data?: unknown } | null;
  /**
   * 链接参数 the code wrote for them (player.param, docs/liebian-design.md
   * §1): 分享 puts it after their link as ?p=; null for none.
   */
  link: string | null;
  /**
   * What the last 到点执行 that spoke to them said (docs/judge-wake-design.md
   * §3), while it is newer than their last submission: `view` is then what
   * that submission was told, which a 到点执行 cannot change.
   */
  said?: string;
  /**
   * Their own times to come (docs/judge-hooks-design.md §5): what the code
   * named each and when onUserTimer runs for it, the soonest first; absent
   * for none.
   */
  timers?: { key: string; at: number }[];
};
/**
 * One's own part in a 代码判定红包 of protocol 5 on, with no claim of theirs
 * (docs/multi-prize-design.md §4.1): not settled yet, or settled with nothing.
 * On an earlier protocol who never passed has no part, as after a wrong 口令.
 */
export type PlayedSummary = {
  /** The 红包's: one a person. */
  id: string;
  activity: ParticipationActivity;
  /** Their first submission judged (开始玩). */
  startedAt: string;
  /** 待结算, as "1.20": not theirs yet, a later judgment may take it off. */
  pending: string;
  /** Settled, then with nothing (没有领到). */
  settled: boolean;
};
export type Participation =
  | { kind: "claim"; claim: ClaimSummary }
  | { kind: "registration"; registration: RegistrationDetail }
  | { kind: "played"; played: PlayedSummary };
export type ParticipationList = {
  items: Participation[];
  nextCursor: string | null;
  total?: number;
  statusCounts?: ActivityStatusCounts;
};
export type AuthorRegistration = RegistrationDetail & {
  participant: ActivityAuthor;
};
export type AuthorRegistrationList = {
  items: AuthorRegistration[];
  nextCursor: string | null;
};
/** So many payouts, and what they come to. */
export type PayoutTotal = { count: number; amount: string };
/**
 * 发放情况: what a 红包 has paid out so far, on its sender's own page
 * (docs/redesign/05-hongbao.md §3). 自领 is in none of it: nothing is sent.
 */
export type ActivityPayoutSummary = {
  /** Reached the claimant; a 🐟额红包's shares do as they are taken. */
  confirmed: PayoutTotal;
  /** 未完成, as 付款记录 counts them: on their way, held or stopped. */
  open: PayoutTotal;
  failed: PayoutTotal;
  /** Of the open ones, how many still move by themselves (live.ts). */
  moving: number;
  /**
   * Of the open ones: held as the merchant's Credit balance is short, until
   * when (null as fundsPaused's).
   */
  held?: PayoutTotal & { stopAt: string | null };
  /** Of the failed ones: ended after three days short (payout-stop §1). */
  stopped?: PayoutTotal;
  /**
   * A 🐟额红包: what was not given to anyone else. Once over it is all back
   * in the sender's 🐟额 (returned), the share they took themselves too.
   */
  left?: { amount: string; returned: boolean };
  /** People so far, for a 模糊 红包's sender: nobody else reads them. */
  claimed: number;
  registered: number | null;
};
export type AuthorClaim = Omit<ClaimDetail, "afterClaimInfo" | "judge"> & {
  /**
   * 代码判定: as the claimant's, with what the code asked when it was pulled
   * in. No input (nor message) while its 红包 is 封票 and has not ended
   * (docs/judge-wake-design.md §5).
   */
  judge?: Omit<NonNullable<ClaimDetail["judge"]>, "input"> & {
    input?: string;
    asked?: string;
  };
  claimant: ActivityAuthor;
  speedTitle?: RecipientSpeedTitle;
  /** Taken with a 个人令牌 (docs/personal-token-design.md §8). */
  token?: true;
  /** 手气王 / 手气亡, over the whole roster, as the public list has them. */
  title?: "highest" | "lowest";
} & { rewardType: "ldc"; amount: string; payment?: PaymentView };
export type AuthorClaimList = {
  items: AuthorClaim[];
  nextCursor: string | null;
  /** First page: how many took theirs with a 个人令牌. */
  tokens?: number;
};
export type PublicRecipient = PublicUserProfile & {
  id: string;
  claimedAt: string;
  amount?: string;
  title?: "highest" | "lowest";
  speedTitle?: RecipientSpeedTitle;
  /** 代码判定: 第 N 次领到, from 1 (05 §7). */
  attempt?: number;
  /** 自领: the sender's own share; its title is 自领的屑, none other. */
  self?: true;
  /** Taken with a 个人令牌 (docs/personal-token-design.md §8). */
  token?: true;
};
/**
 * Always public (redesign 06 §2), oldest first (06 §3); a drawn 限时开奖's
 * winners best prize first (05 §7).
 */
export type PublicRecipientList = {
  items: PublicRecipient[];
  nextCursor: string | null;
  /** First page: how many took theirs with a 个人令牌. */
  tokens?: number;
  /** 手气王 / 手气亡 over the whole roster, on every page. */
  titles?: { highestClaimIds: string[]; lowestClaimIds: string[] };
};
/**
 * The viewer's own place in the 名单 (from 1), whose row may be pages down:
 * among those who claimed (or won), and among a draw's sign-ups.
 */
export type RosterPlace = { claims?: number; registrations?: number };
export type PublicRegistration = PublicUserProfile & {
  id: string;
  registeredAt: string;
};
/** Always public (redesign 06 §2), oldest first (06 §3). */
export type PublicRegistrationList = {
  items: PublicRegistration[];
  nextCursor: string | null;
};

export type DiscoveryCard = Omit<
  PublicActivity,
  "beforeInfo" | "afterEndInfo"
> & {
  myClaim: { id: string; paymentState?: string } | null;
  myRegistration?: { id: string; status: RegistrationStatus } | null;
};
export type DiscoveryList = {
  items: DiscoveryCard[];
  nextCursor: string | null;
  total?: number;
};
export const globalRedemptionSchema = z.strictObject({
  submissionId: z.uuid(),
  password: passwordSchema,
});
export type GlobalRedemptionInput = z.infer<typeof globalRedemptionSchema>;
export type GlobalRedemptionResult = DiscoveryList & {
  id: string;
  claimSubmissionId: string;
  attemptCooldown?: AttemptCooldown;
  result: "none" | "single" | "multiple";
  selectedActivityId?: string;
  claimResult?: ClaimResult;
};
export type AttemptStatisticsRow = {
  password: string;
  attempts: number;
  uniqueUsers: number;
  matchedAttempts: number;
  /** People whose attempt with this text matched (a draw's sign-ups). */
  matchedUsers: number;
  unmatchedAttempts: number;
  successfulClaims: number;
  /** 代码判定 on protocol 5: those of the attempts that added to 待结算. */
  addedAttempts?: number;
};
/** 按内容's filter (07 §7): texts that matched a 口令, and those none did. */
export type AttemptStatisticsFilter = "all" | "hit" | "miss";
export type ActivityStatistics = {
  totalAttempts: number;
  uniqueUsers: number;
  /** Attempts that matched a 口令 when they were made. */
  matchedAttempts: number;
  successfulClaims: number;
  registeredParticipants?: number;
  items: AttemptStatisticsRow[];
  /** 封票 and not over (docs/judge-wake-design.md §5): items wait till then. */
  sealed?: true;
  validPasswords: {
    password: string;
    successfulClaims: number;
    /** Sign-ups with this 口令 (timed draws). */
    registrations: number;
  }[];
  nextCursor: string | null;
};
