// 网站管理 · 🐟额 (redesign/07 §10; docs/balance-design.md §7).
import { z } from "zod";
import type { TopupFlag } from "./balance";

/** What everyone has in 🐟额, and what is on its way in or out. */
export type AdminBalanceOverview = {
  /**
   * 代存合计: what the platform account must keep. Its three parts add up to
   * it: 可用 (nobody's below zero taken off), in 🐟额红包 not taken yet, and
   * being sent out.
   */
  heldMinor: number;
  availableMinor: number;
  hongbaoMinor: number;
  sending: { count: number; minor: number };
  /** Of it, the 站长's own; null with no platform app. */
  ownerMinor: number | null;
  negative: { count: number; minor: number };
  /** 转入 that can still be paid at Credit's cashier right now. */
  paying: { count: number; minor: number };
  /** 到账 in the last 14 days: Credit may not have settled it yet. */
  recentTopupMinor: number;
  attention: { topups: number; withdrawals: number };
  platformApp: {
    status: "unverified" | "checking" | "passed" | "rejected" | "unavailable";
  } | null;
};

/** One kind of move in one day: how many, and how much. */
export type AdminBalanceMoves = { count: number; minor: number };

/** One day in Beijing of 🐟额 coming in and going out. */
export type AdminBalanceDay = {
  /** Midnight in Beijing. */
  day: number;
  /** LDC in: 转入 credited, and rewards paid to the platform account. */
  topups: AdminBalanceMoves;
  conversions: AdminBalanceMoves;
  /** LDC out: 转出 sent, without the 0.01 that verify a Credit account. */
  withdrawals: AdminBalanceMoves;
  /** From one 🐟额 to another: nothing in or out. */
  transfers: AdminBalanceMoves;
  /** The 站长's 补加 and 扣回. */
  added: AdminBalanceMoves;
  deducted: AdminBalanceMoves;
};

/** Where the ledger disagrees with itself (none, normally), by what. */
export const LEDGER_PARTS = [
  "account",
  "withdrawal",
  "hongbao",
  "raise",
  "claim",
  "transfer",
  "conversion",
] as const;
export type LedgerPart = (typeof LEDGER_PARTS)[number];

export type AdminLedgerCheck = {
  checkedAt: number;
  count: number;
  /** Only those that do not add up, at most 10 of each kind named. */
  parts: {
    kind: LedgerPart;
    count: number;
    /** The person, 转出, 红包, 转账 or payment it is about. */
    items: { id: string; label: string }[];
  }[];
};

/** The end of a 转入's 业务号, enough to tell it by in a sentence. */
export const topupTail = (businessNo: string) => businessNo.slice(-6);

/**
 * The reason 扣回 has when a 转入 was refunded at Credit: the person reads
 * it, and by the tail in it the 转入's detail knows it was taken back.
 */
export const refundedReason = (businessNo: string) =>
  `转入 …${topupTail(businessNo)} 在 Credit 站退款了，扣回`;

/** What a 转入 that needs a look is held by: its flag, or a refused key. */
export type TopupTrouble = TopupFlag | "credentials";

/** 处理好了: what the 站长 saw, so a newer trouble is not cleared unseen. */
export const settleTopupSchema = z.strictObject({
  trouble: z.enum(["mismatch", "reversed", "credentials"]),
});
export type SettleTopupInput = z.infer<typeof settleTopupSchema>;

const search = {
  q: z.string().trim().max(200).optional(),
  /** One row, whatever the filters: a link to it from another page. */
  id: z.string().max(100).optional(),
  cursor: z.string().max(512).optional(),
};
const attention = z.enum(["attention"]).optional();

/** The four lists: what each can be searched and narrowed by. */
export const adminTopupsQuerySchema = z.strictObject({
  ...search,
  anomaly: attention,
  state: z.enum(["pending", "unpaid", "credited"]).optional(),
});
export type AdminTopupsQuery = z.infer<typeof adminTopupsQuerySchema>;

export const adminWithdrawalsQuerySchema = z.strictObject({
  ...search,
  anomaly: attention,
  state: z.enum(["sending", "sent", "failed"]).optional(),
  /** One's own 转出, a 转账 to a Credit account, or a 0.01 that verifies one. */
  type: z.enum(["own", "transfer", "verify"]).optional(),
});
export type AdminWithdrawalsQuery = z.infer<typeof adminWithdrawalsQuerySchema>;

export const adminTransfersQuerySchema = z.strictObject({
  ...search,
  /** Where to. */
  state: z.enum(["balance", "credit"]).optional(),
  /** From the page, or through an 开放接口密钥. */
  type: z.enum(["web", "key"]).optional(),
});
export type AdminTransfersQuery = z.infer<typeof adminTransfersQuerySchema>;

export const adminAdjustmentsQuerySchema = z.strictObject({
  ...search,
  state: z.enum(["add", "deduct"]).optional(),
});
export type AdminAdjustmentsQuery = z.infer<typeof adminAdjustmentsQuerySchema>;

/** One person's 明细, by kind. */
export const adminBalanceRecordsQuerySchema = z.strictObject({
  filter: z
    .enum(["all", "topup", "withdrawal", "hongbao", "transfer", "adjustment"])
    .optional(),
  cursor: z.string().max(512).optional(),
});

/** 开通的人: by name, by the 通用链接 they came through, or by who invited. */
export const adminMembersQuerySchema = z.strictObject({
  q: search.q,
  invite: z.string().max(100).optional(),
  inviter: z.string().max(100).optional(),
  cursor: search.cursor,
});
export type AdminMembersQuery = z.infer<typeof adminMembersQuerySchema>;

/** A 转出 still queued after this long is one to look at (要处理). */
export const ADMIN_WITHDRAWAL_SLOW_MS = 30 * 60_000;
