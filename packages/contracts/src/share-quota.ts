// 发放份数额度 (docs/send-quota-design.md): how many 份 of the classic 红包
// someone may open in a week, 额度包 bought on top, and how a long deadline
// makes each 份 count for more. The page and the server count alike.
import { z } from "zod";

const DAY_MS = 86_400_000;
const BEIJING_OFFSET_MS = 8 * 3_600_000;
export const WEEK_MS = 7 * DAY_MS;

/** §7: every 红包 ends within 90 days; past 3 it costs 天数 ÷ 3 as many 份. */
export const DEADLINE_MAX_DAYS = 90;
export const DEADLINE_MAX_MS = DEADLINE_MAX_DAYS * DAY_MS;
export const SHARE_BASE_DAYS = 3;
export const SHARE_BASE_MS = SHARE_BASE_DAYS * DAY_MS;

/** The Monday, 0:00 in Beijing, this moment's week began: everyone's alike. */
export function startOfBeijingWeek(at: number) {
  // 1970-01-05 was a Monday.
  const monday = 4 * DAY_MS;
  return (
    Math.floor((at + BEIJING_OFFSET_MS - monday) / WEEK_MS) * WEEK_MS +
    monday -
    BEIJING_OFFSET_MS
  );
}

/** What `shares` count for in a 红包 open this long: up to a whole one. */
export function chargedShares(shares: number, openMs: number) {
  return Math.ceil((shares * Math.max(openMs, SHARE_BASE_MS)) / SHARE_BASE_MS);
}

/** 额度包 as sold: two sizes, one price each, all good for as long. */
export type SharePackOffers = {
  smallShares: number;
  smallMinor: number;
  largeShares: number;
  largeMinor: number;
  days: number;
};

/** Theirs, as the pages read it; `limited` false: nothing to show (§6). */
export type ShareQuota =
  | { limited: false }
  | {
      limited: true;
      /** The free ones of each week. */
      weekly: number;
      /** This week and the ones 定时开放 reaches: what is taken of each. */
      weeks: { at: string; used: number }[];
      /** Not expired and not used up, the first to expire first. */
      packs: { id: string; shares: number; left: number; expiresAt: string }[];
      /** Null while none can be sold (no 站长 to be paid). */
      offers: SharePackOffers | null;
      /** 🐟额 可用, in 分; null for someone without 🐟额. */
      availableMinor: number | null;
    };

export type LimitedShareQuota = Extract<ShareQuota, { limited: true }>;

/** What a 红包 opening at `at` may still take: that week's, then 额度包. */
export function shareRoom(quota: LimitedShareQuota, at: number) {
  const weekAt = startOfBeijingWeek(at);
  const used =
    quota.weeks.find((week) => Date.parse(week.at) === weekAt)?.used ?? 0;
  const weekly = Math.max(0, quota.weekly - used);
  const packs = quota.packs
    .filter((pack) => Date.parse(pack.expiresAt) > at)
    .reduce((sum, pack) => sum + pack.left, 0);
  return { weekAt, weekly, packs, total: weekly + packs };
}

/**
 * The first later week with room for what it `needs` when it opens then, by
 * the time it may be timed to; NaN from `needs`: it cannot open then.
 */
export function nextWeekWithRoom(
  quota: LimitedShareQuota,
  needs: (at: number) => number,
  after: number,
  latest: number,
) {
  for (
    let at = startOfBeijingWeek(after) + WEEK_MS;
    at <= latest;
    at += WEEK_MS
  )
    if (shareRoom(quota, at).total >= needs(at)) return at;
  return null;
}

export type SharePackChoice = {
  small: number;
  large: number;
  shares: number;
  amountMinor: number;
};

export function sharePackChoice(
  offers: SharePackOffers,
  small: number,
  large: number,
): SharePackChoice {
  return {
    small,
    large,
    shares: small * offers.smallShares + large * offers.largeShares,
    amountMinor: small * offers.smallMinor + large * offers.largeMinor,
  };
}

/**
 * What to offer someone `short` 份 short: just enough, made up with small
 * ones, unless that costs no less than one more large one; then large only.
 */
export function sharePackChoices(offers: SharePackOffers, short: number) {
  const large = Math.floor(short / offers.largeShares);
  const small = Math.ceil(
    (short - large * offers.largeShares) / offers.smallShares,
  );
  const all = sharePackChoice(offers, 0, Math.ceil(short / offers.largeShares));
  const exact = sharePackChoice(offers, small, large);
  return small > 0 && exact.amountMinor < all.amountMinor
    ? [exact, all]
    : [all];
}

/** One purchase: how many of each, and what it was shown for them. */
export const buySharePackSchema = z
  .strictObject({
    requestId: z.uuid(),
    small: z.number().int().min(0).max(100),
    large: z.number().int().min(0).max(100),
    shares: z.number().int().positive().max(Number.MAX_SAFE_INTEGER),
    amountMinor: z.number().int().positive().max(Number.MAX_SAFE_INTEGER),
    days: z.number().int().positive().max(365),
  })
  .refine((input) => input.small + input.large > 0, "请选择额度包");
export type BuySharePackInput = z.infer<typeof buySharePackSchema>;

const shares = z.number().int().min(1).max(1_000_000);
const priceMinor = z.number().int().min(1).max(100_000_000);

export const shareQuotaSettingsSchema = z.strictObject({
  /** 限制发放份数. */
  enabled: z.boolean(),
  weeklyShares: shares,
  weeklySharesPlus: shares,
  smallShares: shares,
  smallMinor: priceMinor,
  largeShares: shares,
  largeMinor: priceMinor,
  packDays: z.number().int().min(1).max(365),
});
export type ShareQuotaSettingsInput = z.infer<typeof shareQuotaSettingsSchema>;

export const updateShareQuotaSettingsSchema = shareQuotaSettingsSchema
  .extend({ expectedVersion: z.number().int().positive() })
  .refine(
    (input) => input.largeShares > input.smallShares,
    "大的额度包份数要比小的多",
  );
export type UpdateShareQuotaSettingsInput = z.infer<
  typeof updateShareQuotaSettingsSchema
>;

export type ShareQuotaSettings = ShareQuotaSettingsInput & {
  version: number;
  updatedAt: number;
};

export type ShareQuotaSettingChange = {
  id: string;
  actorUserId: string;
  actorDisplayName: string;
  previousVersion: number;
  nextVersion: number;
  previous: ShareQuotaSettingsInput;
  next: ShareQuotaSettingsInput;
  createdAt: number;
};
