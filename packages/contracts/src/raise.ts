// 加注 (docs/raise-design.md): 🐟 added to a running 🐟额红包, as money on the
// shares nobody has claimed yet (amount, 加金额) or as more shares (shares,
// 加名额). Its sums and everything its 开奖证明 needs are written once here for
// the API, the browser and the verification script's tests, as in
// draw-proof.ts. Amounts are in 分 unless they are strings.
import { z } from "zod";
import { formatCount } from "./amount";
import { queueAmountsV2, queueSeed, sha256Text } from "./draw-proof";
import {
  ACTIVITY_LIMITS,
  type ActivityAuthor,
  type ActivityStatus,
  type LdcMoney,
  type ParticipationMode,
} from "./index";
import { amountToMinor, formatAmount, moneySchema } from "./payments";
import type { PublicUserProfile } from "./profile";

export const RAISE_LIMITS = {
  /** What one 加注 takes is at least 1 🐟, whatever it adds. */
  minMinor: 100,
  /** 加注 one person can make on one 红包. */
  perPerson: 10,
  /** 加注 one 红包 can have. */
  perActivity: 100,
  /** 红包信息 carries the last so many. */
  info: 20,
} as const;

export const raiseKindSchema = z.enum(["amount", "shares"]);
export type RaiseKind = z.infer<typeof raiseKindSchema>;

/**
 * `POST /api/activities/:id/raises`. What it carries depends on the 红包:
 *
 * - 加金额: `amount`; 固定均分, `perShare` and `maxAmount` instead.
 * - 加名额: `count` and `amount`, the money they bring (固定均分: the total
 *   the dialog showed); 自定义金额, `amounts` alone.
 */
export const raiseInputSchema = z
  .strictObject({
    /** One per confirmation, sent again as it was until an answer comes. */
    requestId: z.uuid(),
    kind: raiseKindSchema,
    amount: moneySchema.optional(),
    /** 固定均分加金额: what each unclaimed share gets. */
    perShare: moneySchema.optional(),
    /** 固定均分加金额: the most it may take, as the dialog said. */
    maxAmount: moneySchema.optional(),
    count: z.number().int().positive().optional(),
    /** 自定义金额加名额: each new share's, in the order filled in. */
    amounts: z.array(moneySchema).min(1, "请填写每份金额").optional(),
  })
  .superRefine((value, context) => {
    const refuse = (path: string, message: string) =>
      context.addIssue({ code: "custom", path: [path], message });
    const { amount, perShare, maxAmount, count, amounts } = value;
    if (value.kind === "amount") {
      if (count !== undefined) refuse("count", "加金额不改名额");
      if (amounts !== undefined) refuse("amounts", "加金额不改名额");
      if (perShare === undefined) {
        if (amount === undefined) refuse("amount", "请填写加多少");
        if (maxAmount !== undefined)
          refuse("maxAmount", "只有每份加多少才有最多扣多少");
      } else {
        if (amount !== undefined)
          refuse("amount", "每份加多少和加多少只能填一个");
        if (maxAmount === undefined) refuse("maxAmount", "缺少最多扣多少");
      }
      return;
    }
    if (perShare !== undefined) refuse("perShare", "加名额不改现在的每份");
    if (maxAmount !== undefined) refuse("maxAmount", "加名额不改现在的每份");
    const shares = amounts === undefined ? count : amounts.length;
    if (shares === undefined) refuse("count", "请填写加几份");
    else if (shares > ACTIVITY_LIMITS.rewards)
      refuse(
        amounts === undefined ? "count" : "amounts",
        `一个红包最多 ${formatCount(ACTIVITY_LIMITS.rewards)} 份`,
      );
    if (amounts === undefined) {
      if (amount === undefined) refuse("amount", "请填写一共多少");
      return;
    }
    if (amount !== undefined) refuse("amount", "已经填了每份金额");
    if (count !== undefined && count !== amounts.length)
      refuse("count", "份数和每份金额对不上");
    if (
      amounts.every((each) => moneySchema.safeParse(each).success) &&
      amounts.reduce((sum, each) => sum + BigInt(amountToMinor(each)), 0n) >
        BigInt(Number.MAX_SAFE_INTEGER)
    )
      refuse("amounts", "总金额超出安全整数范围");
  });
export type RaiseInput = z.infer<typeof raiseInputSchema>;

/** Who made a 加注, as everyone sees them. */
export type RaiseUser = {
  id: string;
  username: string;
  name: string;
  avatar: string | null;
};

/**
 * One 加注 in a 红包's 加注名单, oldest first. A 模糊 红包's carry no numbers
 * for anyone but its sender.
 */
export type RaiseEntry = {
  id: string;
  /** 第几笔, from 1. */
  seq: number;
  kind: RaiseKind;
  /** When (ms). */
  at: number;
  user: RaiseUser;
  /** What it took; absent when 模糊, as are the next three. */
  amount?: string;
  /** 加名额: how many shares; 加金额: 0. */
  shares?: number;
  /** 固定均分加金额: what each unclaimed share got. */
  unit?: string;
  /** Shares claimed before it; 限时开奖: 0. */
  claimedBefore?: number;
  /** 加名额 on a 红包 with a sealed queue: its batch's 封存值. */
  commitment?: string;
};

/** One of one's own 加注, in 红包记录 · 我加注的, newest first. */
export type MyRaise = {
  id: string;
  seq: number;
  kind: RaiseKind;
  at: number;
  amount: string;
  shares: number;
  activity: {
    id: string;
    title: string;
    status: ActivityStatus;
    /** Absent from an older answer. A 代码判定红包 is drawn as one. */
    participationMode?: ParticipationMode;
    author: ActivityAuthor;
  };
};

/** The 加注 on a 红包's public read: the same for whoever looks. */
export type ActivityRaise = {
  /** The site takes 加注 on it now: both switches on, and it is running. */
  on: boolean;
  /** 允许加注: anyone signed in may; off, its sender alone. */
  everyone: boolean;
  /** How many 加注, and by how many people. */
  count: number;
  people: number;
  /** What they added in all; absent when 模糊. */
  amount?: string;
  shares?: number;
  /**
   * Up to three who added lately, newest first, for the 加注名单入口
   * (docs/raise-design.md §3.1); absent while nobody has.
   */
  faces?: (PublicUserProfile & { id: string })[];
};

/** One 加注 in GET /api/activities/:id/proof, as its check needs it. */
export type ProofRaise = {
  id: string;
  seq: number;
  kind: RaiseKind;
  at: number;
  user: RaiseUser;
  /** The numbers are absent while a 模糊 红包 runs. */
  amountMinor?: number;
  shares?: number;
  claimedBefore?: number;
  totalBefore?: number;
  /** 加名额 on a sealed queue. */
  commitment?: string;
  /** Its batch's secret, once the 红包 is over. */
  secret?: string;
  /** 自定义金额加名额: each new share's as filled in, once it is over. */
  amounts?: number[];
};

/**
 * The least 加名额 must bring, in 分: new shares are on average no smaller
 * than the 红包's are now (its total and shares counting earlier 加注), and
 * any 加注 is at least 1 🐟.
 */
export function raiseMinimum(input: {
  totalMinor: number;
  totalCount: number;
  shares: number;
}) {
  const count = BigInt(input.totalCount);
  const needed =
    (BigInt(input.totalMinor) * BigInt(input.shares) + count - 1n) / count;
  return Math.max(RAISE_LIMITS.minMinor, Number(needed));
}

/** 固定均分加名额: the fewest shares that come to 1 🐟, each `unitMinor`. */
export function raiseMinimumShares(unitMinor: number) {
  return Math.ceil(RAISE_LIMITS.minMinor / unitMinor);
}

/**
 * 加金额 in proportion (§6.1): what each unclaimed share gets of `addMinor`,
 * in queue order. Each first gets its part rounded down; the 分 left go one
 * each to the largest remainders, the earlier share first when they tie.
 */
export function raiseSplit(amounts: number[], addMinor: number): number[] {
  const total = amounts.reduce((sum, amount) => sum + BigInt(amount), 0n);
  if (
    total <= 0n ||
    !Number.isSafeInteger(addMinor) ||
    addMinor < 0 ||
    amounts.some((amount) => amount < 0)
  )
    throw new Error("Invalid raise");
  const parts = amounts.map((amount, index) => {
    const share = BigInt(addMinor) * BigInt(amount);
    return { index, plus: Number(share / total), rest: share % total };
  });
  const left = addMinor - parts.reduce((sum, part) => sum + part.plus, 0);
  const plus = parts.map((part) => part.plus);
  parts.sort((a, b) =>
    a.rest === b.rest ? a.index - b.index : a.rest > b.rest ? -1 : 1,
  );
  for (const part of parts.slice(0, left))
    plus[part.index] = (plus[part.index] as number) + 1;
  return plus;
}

type BatchSecret = {
  activityId: string;
  /** 第几笔. */
  seq: number;
  secret: string;
};

function requireSecret(secret: string) {
  if (!/^[0-9a-f]{64}$/.test(secret)) throw new Error("Invalid secret");
}

/**
 * A batch of new shares' 封存值, public as it is added; 自定义金额's has each
 * amount as filled in, so they cannot be changed before they come out.
 */
export function raiseCommitment(
  input: BatchSecret & { amounts?: number[] | null },
) {
  requireSecret(input.secret);
  return sha256Text(
    [
      "hb.lafi.sh/raise/v1",
      input.activityId,
      String(input.seq),
      input.secret,
      ...(input.amounts ? [input.amounts.join(",")] : []),
    ].join("\n"),
  );
}

/** The seed a batch is made from: its secret, never shown before the end. */
export function raiseSeed(input: BatchSecret) {
  requireSecret(input.secret);
  return sha256Text(
    [
      "hb.lafi.sh/raise/v1/seed",
      input.activityId,
      String(input.seq),
      input.secret,
    ].join("\n"),
  );
}

/**
 * A batch's shares in queue order: 拼手气's `amountMinor` split by the
 * 红包's own algorithm, or 自定义's `amounts` shuffled. 每人上限 is for
 * 商户直发 alone, so none applies here.
 */
export function raiseBatch(
  input: BatchSecret & {
    /** The 红包's, as it opened. */
    money: LdcMoney;
    amountMinor: number;
    shares: number;
    amounts?: number[] | null;
  },
): number[] {
  const seed = raiseSeed(input);
  if (input.money.mode === "random")
    return queueAmountsV2({
      seed,
      money: {
        mode: "random",
        algorithm: input.money.algorithm,
        totalAmount: formatAmount(input.amountMinor),
        count: input.shares,
      },
    });
  if (input.money.mode === "custom" && input.amounts)
    return queueAmountsV2({
      seed,
      money: { mode: "custom", amounts: input.amounts.map(formatAmount) },
    });
  throw new Error("No batch for this money");
}

/**
 * A sealed queue made again with its 加注 (§6.2): the one its own secret
 * gives, then each 加注 in turn raises the shares not claimed before it, or
 * puts its batch at the end. Null when the records do not fit together or a
 * batch's secret is not out yet.
 */
export function replayQueue(input: {
  activityId: string;
  /** The 红包's, as it opened, and its queue's secret. */
  money: LdcMoney;
  secret: string;
  raises: ProofRaise[];
}): number[] | null {
  const queue = queueAmountsV2({
    seed: queueSeed(input.activityId, input.secret),
    money: input.money,
  });
  const raises = [...input.raises].sort((left, right) => left.seq - right.seq);
  for (const [index, raise] of raises.entries()) {
    const { amountMinor, shares, claimedBefore, totalBefore } = raise;
    if (
      raise.seq !== index + 1 ||
      amountMinor === undefined ||
      amountMinor < 1 ||
      shares === undefined ||
      claimedBefore === undefined ||
      claimedBefore < 0 ||
      claimedBefore >= queue.length ||
      totalBefore !== queue.length
    )
      return null;
    if (raise.kind === "amount") {
      const plus = raiseSplit(queue.slice(claimedBefore), amountMinor);
      for (const [offset, add] of plus.entries())
        queue[claimedBefore + offset] =
          (queue[claimedBefore + offset] as number) + add;
      continue;
    }
    const { secret, amounts } = raise;
    if (!secret || shares < 1 || amountMinor < shares) return null;
    if (
      input.money.mode === "custom" &&
      (amounts?.length !== shares ||
        amounts.reduce((sum, amount) => sum + amount, 0) !== amountMinor)
    )
      return null;
    queue.push(
      ...raiseBatch({
        activityId: input.activityId,
        seq: raise.seq,
        secret,
        money: input.money,
        amountMinor,
        shares,
        amounts,
      }),
    );
  }
  return queue;
}

/**
 * 加注指纹 (§6.3): “第几笔:kind:amount_minor:share_count:加注编号” per line,
 * joined by line breaks; frozen with the roster when a 限时开奖 closes.
 */
export function raiseHash(
  raises: {
    id: string;
    seq: number;
    kind: RaiseKind;
    amountMinor: number;
    shares: number;
  }[],
) {
  return sha256Text(
    [...raises]
      .sort((left, right) => left.seq - right.seq)
      .map(
        (raise) =>
          `${raise.seq}:${raise.kind}:${raise.amountMinor}:${raise.shares}:${raise.id}`,
      )
      .join("\n"),
  );
}
