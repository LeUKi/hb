import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import {
  ACTIVITY_LIMITS,
  activityInputSchema,
  amountToMinor,
  balanceSettingsSchema,
  drawSeed,
  drawSeedV3,
  emptyActivityInput,
  type LdcActivityInput,
  type LdcMoney,
  type ProofRaise,
  queueAmountsV2,
  queueSeed,
  RAISE_LIMITS,
  raiseBatch,
  raiseCommitment,
  raiseHash,
  raiseInputSchema,
  raiseMinimum,
  raiseMinimumShares,
  raiseSeed,
  raiseSplit,
  replayQueue,
} from "../src/index";

// 加注 (docs/raise-design.md).
const sum = (values: number[]) =>
  values.reduce((total, value) => total + value, 0);
const nodeSha256 = (text: string) =>
  createHash("sha256").update(text).digest("hex");

const activityId = "3f1c2d4e-0000-4000-8000-000000000001";
const secretOf = (digit: string) => digit.repeat(64);
const user = { id: "u1", username: "neo", name: "Neo", avatar: null };

describe("加金额 in proportion", () => {
  it("makes 65 with 13 more 78, each share 1.2 times what it was", () => {
    const shares = [500, 1000, 1500, 2000, 1000, 500];
    const plus = raiseSplit(shares, 1300);
    expect(plus).toEqual([100, 200, 300, 400, 200, 100]);
    expect(sum(shares) + sum(plus)).toBe(7800);
  });

  it("gives out exactly what was added, and the larger share more", () => {
    for (let round = 1; round <= 200; round++) {
      const shares = Array.from(
        { length: (round % 17) + 1 },
        (_, index) => ((round * 7919 + index * 104_729) % 5000) + 1,
      );
      const add = round * 37 + 100;
      const plus = raiseSplit(shares, add);
      expect(sum(plus)).toBe(add);
      for (const [index, share] of shares.entries()) {
        const exact = (add * share) / sum(shares);
        expect(Math.abs((plus[index] as number) - exact)).toBeLessThan(1);
        expect(
          shares.every(
            (other, at) =>
              other > share ||
              (plus[at] as number) <= (plus[index] as number) + 1,
          ),
        ).toBe(true);
      }
    }
  });

  it("gives the 分 left to the largest remainders, the earlier one on a tie", () => {
    expect(raiseSplit([100, 100, 100], 101)).toEqual([34, 34, 33]);
    expect(raiseSplit([1, 1, 1], 100)).toEqual([34, 33, 33]);
    // 100 × 1/6 = 16 r4, 100 × 2/6 = 33 r2, 100 × 3/6 = 50 r0.
    expect(raiseSplit([3, 2, 1], 100)).toEqual([50, 33, 17]);
    expect(raiseSplit([7], 123)).toEqual([123]);
  });

  it("loses nothing on large amounts", () => {
    const large = 4_000_000_000_000_001;
    expect(raiseSplit([large, large, 1], 3_000_000_000_000_000)).toEqual([
      1_500_000_000_000_000, 1_500_000_000_000_000, 0,
    ]);
    const shares = [8_999_999_999_999, 1, 7_777_777_777_777, 3];
    const add = 900_719_925_474_099;
    const plus = raiseSplit(shares, add);
    expect(plus.reduce((total, value) => total + BigInt(value), 0n)).toBe(
      BigInt(add),
    );
  });

  it("takes only shares there are", () => {
    expect(() => raiseSplit([], 100)).toThrow();
    expect(() => raiseSplit([0], 100)).toThrow();
    expect(() => raiseSplit([100], -1)).toThrow();
    expect(() => raiseSplit([100], 1.5)).toThrow();
  });
});

describe("the least a 加注 takes", () => {
  it("is the average so far times the new shares, rounded up", () => {
    expect(
      raiseMinimum({ totalMinor: 10_000, totalCount: 10, shares: 2 }),
    ).toBe(2000);
    expect(raiseMinimum({ totalMinor: 10_000, totalCount: 3, shares: 2 })).toBe(
      6667,
    );
    const total = Number.MAX_SAFE_INTEGER;
    expect(
      raiseMinimum({ totalMinor: total, totalCount: 1000, shares: 999 }),
    ).toBe(Number((BigInt(total) * 999n + 999n) / 1000n));
  });

  it("is never under 1 🐟", () => {
    expect(raiseMinimum({ totalMinor: 10, totalCount: 10, shares: 99 })).toBe(
      RAISE_LIMITS.minMinor,
    );
    expect(raiseMinimum({ totalMinor: 10, totalCount: 10, shares: 101 })).toBe(
      101,
    );
  });

  it("asks for 100 shares of 0.01 each", () => {
    expect(raiseMinimumShares(1)).toBe(100);
    expect(raiseMinimumShares(33)).toBe(4);
    expect(raiseMinimumShares(100)).toBe(1);
    expect(raiseMinimumShares(1000)).toBe(1);
  });
});

describe("a batch of new shares", () => {
  const secret = secretOf("a");

  it("has a 封存值 and a seed anyone can redo with sha256sum", () => {
    const of = { activityId, seq: 3, secret };
    expect(raiseCommitment(of)).toBe(
      nodeSha256(`hb.lafi.sh/raise/v1\n${activityId}\n3\n${secret}`),
    );
    expect(raiseCommitment({ ...of, amounts: [1500, 1000] })).toBe(
      nodeSha256(`hb.lafi.sh/raise/v1\n${activityId}\n3\n${secret}\n1500,1000`),
    );
    expect(raiseSeed(of)).toBe(
      nodeSha256(`hb.lafi.sh/raise/v1/seed\n${activityId}\n3\n${secret}`),
    );
    // Fixed samples: the verification script keeps its own copy.
    expect(raiseCommitment(of)).toBe(
      "25a4d367b57b404701046e7e457ee0fc13b7e0e6dd8eb3158c8793280495f008",
    );
    expect(raiseCommitment({ ...of, amounts: [1500, 1000] })).toBe(
      "51a2a3d0f061c9237e629e01f0769377e0eb74f70ec97c074afdda9c20973262",
    );
    expect(raiseSeed(of)).toBe(
      "7e65f8d7bf909ed6e637021cca2ccdc084ffd9a2a27750bdfe2ec5eba41972f8",
    );
    expect(() => raiseCommitment({ ...of, secret: "abc" })).toThrow();
    expect(() => raiseSeed({ ...of, secret: "A".repeat(64) })).toThrow();
  });

  it("splits 拼手气's money with the 红包's algorithm", () => {
    for (const algorithm of ["double_mean_v1", "bounded_mean_v1"] as const) {
      const batch = {
        activityId,
        seq: 2,
        secret,
        money: {
          mode: "random",
          algorithm,
          totalAmount: "100.00",
          count: 10,
          // Not for 🐟额: must not be read.
          maxEach: "0.01",
        } as LdcMoney,
        amountMinor: 2000,
        shares: 3,
      };
      const amounts = raiseBatch(batch);
      expect(amounts).toHaveLength(3);
      expect(sum(amounts)).toBe(2000);
      expect(amounts.every((amount) => amount >= 1)).toBe(true);
      expect(raiseBatch(batch)).toEqual(amounts);
      expect(amounts).toEqual(
        queueAmountsV2({
          seed: raiseSeed(batch),
          money: { mode: "random", algorithm, totalAmount: "20.00", count: 3 },
        }),
      );
    }
  });

  it("shuffles 自定义's own amounts", () => {
    const filled = Array.from({ length: 30 }, (_, index) => (index + 1) * 100);
    const batch = {
      activityId,
      seq: 1,
      secret,
      money: { mode: "custom", amounts: ["1.00"] } as LdcMoney,
      amountMinor: sum(filled),
      shares: filled.length,
    };
    const amounts = raiseBatch({ ...batch, amounts: filled });
    expect(amounts).not.toEqual(filled);
    expect([...amounts].sort((a, b) => a - b)).toEqual(filled);
    expect(() => raiseBatch(batch)).toThrow();
  });

  it("is for a sealed queue only", () => {
    expect(() =>
      raiseBatch({
        activityId,
        seq: 1,
        secret,
        money: { mode: "fixed", totalAmount: "10.00", count: 10 },
        amountMinor: 200,
        shares: 2,
      }),
    ).toThrow();
  });
});

describe("a raised queue made again", () => {
  const secret = secretOf("1");
  const money: LdcMoney = {
    mode: "random",
    algorithm: "double_mean_v1",
    totalAmount: "100.00",
    count: 10,
  };
  const opened = queueAmountsV2({ seed: queueSeed(activityId, secret), money });
  const raise = (
    seq: number,
    rest: Partial<ProofRaise> & Pick<ProofRaise, "kind">,
  ): ProofRaise => ({ id: `r${seq}`, seq, at: seq, user, ...rest });
  const raises = [
    raise(1, {
      kind: "amount",
      amountMinor: 1300,
      shares: 0,
      claimedBefore: 4,
      totalBefore: 10,
    }),
    raise(2, {
      kind: "shares",
      amountMinor: 3000,
      shares: 2,
      claimedBefore: 5,
      totalBefore: 10,
      secret: secretOf("2"),
    }),
    raise(3, {
      kind: "amount",
      amountMinor: 700,
      shares: 0,
      claimedBefore: 9,
      totalBefore: 12,
    }),
  ];
  const replay = (change: ProofRaise[]) =>
    replayQueue({ activityId, money, secret, raises: change });

  it("is the sealed one when nobody raised it", () => {
    expect(replay([])).toEqual(opened);
  });

  it("keeps the shares claimed before each 加注 and puts new ones last", () => {
    const queue = replay(raises);
    if (!queue) throw new Error("No queue");
    expect(queue).toHaveLength(12);
    expect(sum(queue)).toBe(10_000 + 1300 + 3000 + 700);
    expect(queue.slice(0, 4)).toEqual(opened.slice(0, 4));
    const first = raiseSplit(opened.slice(4), 1300);
    const raised = opened
      .slice(4)
      .map((amount, index) => amount + (first[index] as number));
    expect(queue.slice(4, 9)).toEqual(raised.slice(0, 5));
    const batch = raiseBatch({
      activityId,
      seq: 2,
      secret: secretOf("2"),
      money,
      amountMinor: 3000,
      shares: 2,
    });
    const tail = [raised[5] as number, ...batch];
    const third = raiseSplit(tail, 700);
    expect(queue.slice(9)).toEqual(
      tail.map((amount, index) => amount + (third[index] as number)),
    );
    expect(replay([...raises].reverse())).toEqual(queue);
  });

  it("puts a 自定义's new amounts last, shuffled", () => {
    const custom: LdcMoney = {
      mode: "custom",
      amounts: ["5.00", "10.00", "15.00"],
    };
    const added = raise(1, {
      kind: "shares",
      amountMinor: 2500,
      shares: 2,
      claimedBefore: 1,
      totalBefore: 3,
      secret: secretOf("3"),
      amounts: [1500, 1000],
    });
    const of = { activityId, money: custom, secret };
    const queue = replayQueue({ ...of, raises: [added] });
    expect(queue?.slice(0, 3).sort((a, b) => a - b)).toEqual([500, 1000, 1500]);
    expect(queue?.slice(3).sort((a, b) => a - b)).toEqual([1000, 1500]);
    expect(
      replayQueue({ ...of, raises: [{ ...added, amounts: [1500, 1001] }] }),
    ).toBeNull();
    expect(
      replayQueue({ ...of, raises: [{ ...added, amounts: undefined }] }),
    ).toBeNull();
  });

  it("says null when the records do not fit together", () => {
    const [first, second, third] = raises as [
      ProofRaise,
      ProofRaise,
      ProofRaise,
    ];
    // One left out, or twice.
    expect(replay([first, third])).toBeNull();
    expect(replay([first, first])).toBeNull();
    // Its secret not out yet, or its numbers (模糊, running).
    expect(replay([first, { ...second, secret: undefined }])).toBeNull();
    expect(replay([{ ...first, amountMinor: undefined }])).toBeNull();
    // Nothing unclaimed, and shares that were not there.
    expect(replay([{ ...first, claimedBefore: 10 }])).toBeNull();
    expect(replay([{ ...first, totalBefore: 11 }])).toBeNull();
    expect(replay([first, { ...second, shares: 0 }])).toBeNull();
  });
});

describe("限时开奖 v3", () => {
  const raises = [
    { id: "r-1", seq: 1, kind: "amount", amountMinor: 1300, shares: 0 },
    { id: "r-2", seq: 2, kind: "shares", amountMinor: 7000, shares: 2 },
    { id: "r-10", seq: 10, kind: "amount", amountMinor: 100, shares: 0 },
  ] as const;

  it("has a 加注指纹 over each 加注, in their order", () => {
    const hash = raiseHash([...raises]);
    expect(hash).toBe(
      nodeSha256(
        "1:amount:1300:0:r-1\n2:shares:7000:2:r-2\n10:amount:100:0:r-10",
      ),
    );
    expect(hash).toBe(
      "ed9abb9b621d08e75dcb51c77a697138420a3f441e5715f5f6bea65ab3ee90f1",
    );
    expect(raiseHash([...raises].reverse())).toBe(hash);
    expect(raiseHash([{ ...raises[0], amountMinor: 1301 }])).not.toBe(
      raiseHash([raises[0]]),
    );
  });

  it("draws from a seed with that in it", () => {
    const of = {
      activityId,
      rosterHash: secretOf("b"),
      round: 20_000_000,
      randomness: secretOf("c"),
    };
    const hash = raiseHash([...raises]);
    const seed = drawSeedV3({ ...of, raiseHash: hash });
    expect(seed).toBe(
      nodeSha256(
        `hb.lafi.sh/draw/v3\n${activityId}\n${of.rosterHash}\n${hash}\n20000000\n${of.randomness}`,
      ),
    );
    expect(seed).toBe(
      "26001e3974e5656ca34bd0a65909782105b0c04f83cc4dc5fa67f466ff1d3294",
    );
    expect(seed).not.toBe(drawSeed(of));
  });
});

describe("what a 加注 sends", () => {
  const requestId = "3f1c2d4e-0000-4000-8000-00000000000a";
  const ok = (value: object) =>
    raiseInputSchema.safeParse({ requestId, ...value }).success;

  it("takes each way of raising", () => {
    expect(ok({ kind: "amount", amount: "13" })).toBe(true);
    expect(ok({ kind: "amount", perShare: "1.00", maxAmount: "6.00" })).toBe(
      true,
    );
    expect(ok({ kind: "shares", count: 2, amount: "20.00" })).toBe(true);
    expect(ok({ kind: "shares", amounts: ["15.00", "10.00"] })).toBe(true);
    expect(ok({ kind: "shares", count: 2, amounts: ["15.00", "10"] })).toBe(
      true,
    );
  });

  it("refuses what does not go together", () => {
    for (const value of [
      { kind: "amount" },
      { kind: "amount", amount: "0" },
      { kind: "amount", amount: "1.001" },
      { kind: "amount", amount: "13", count: 2 },
      { kind: "amount", amounts: ["1.00"] },
      { kind: "amount", perShare: "1.00" },
      { kind: "amount", amount: "6.00", perShare: "1.00", maxAmount: "6.00" },
      { kind: "amount", amount: "6.00", maxAmount: "6.00" },
      { kind: "shares" },
      { kind: "shares", count: 2 },
      { kind: "shares", amount: "20.00" },
      { kind: "shares", count: 0, amount: "20.00" },
      { kind: "shares", count: 1.5, amount: "20.00" },
      { kind: "shares", count: ACTIVITY_LIMITS.rewards + 1, amount: "20.00" },
      { kind: "shares", count: 2, amount: "20.00", perShare: "10.00" },
      { kind: "shares", amounts: [] },
      { kind: "shares", amounts: ["1.00", "x"] },
      { kind: "shares", count: 3, amounts: ["1.00", "1.00"] },
      { kind: "shares", amount: "2.00", amounts: ["1.00", "1.00"] },
      { kind: "shares", amounts: Array(1001).fill("1.00") },
      { kind: "shares", amounts: Array(2).fill("90071992547409.91") },
      { kind: "other", amount: "13" },
      { kind: "amount", amount: "13", note: "hi" },
    ])
      expect(ok(value), JSON.stringify(value)).toBe(false);
    expect(
      raiseInputSchema.safeParse({ kind: "amount", amount: "13" }).success,
    ).toBe(false);
  });
});

describe("允许加注", () => {
  const input = (change: Partial<LdcActivityInput>) => ({
    ...emptyActivityInput(),
    title: "t",
    participationMode: "direct" as const,
    funding: "balance" as const,
    allowRaise: true,
    ...change,
  });
  const messages = (change: Partial<LdcActivityInput>) => {
    const parsed = activityInputSchema.safeParse(input(change));
    return parsed.success
      ? []
      : parsed.error.issues
          .filter((issue) => issue.path[0] === "allowRaise")
          .map((issue) => issue.message);
  };

  it("is for an exact 🐟额红包 with shares or a draw", () => {
    const parsed = activityInputSchema.safeParse(input({}));
    expect(parsed.success && parsed.data.allowRaise).toBe(true);
    expect(messages({ quantityVisibility: "fuzzy" })).toEqual([
      "允许加注和模糊数量不能同时开。",
    ]);
    expect(messages({ funding: "merchant" })).toEqual([
      "只有🐟额红包能允许加注。",
    ]);
    expect(messages({ funding: undefined })).toEqual([
      "只有🐟额红包能允许加注。",
    ]);
    expect(messages({ funding: "points" })).toEqual([
      "只有🐟额红包能允许加注。",
    ]);
  });

  it("leaves a 代码判定 one to its 判定器's version, which only the server has", () => {
    expect(messages({ money: { mode: "code", totalAmount: "10.00" } })).toEqual(
      [],
    );
  });

  it("asks nothing of a 红包 without it", () => {
    for (const allowRaise of [false, undefined]) {
      expect(messages({ allowRaise, quantityVisibility: "fuzzy" })).toEqual([]);
      expect(messages({ allowRaise, funding: "merchant" })).toEqual([]);
    }
    expect("allowRaise" in emptyActivityInput()).toBe(false);
  });
});

it("leaves the site's 加注 switch as it is when a change does not say", () => {
  const settings = {
    topupEnabled: true,
    withdrawEnabled: true,
    topupFeePercent: 0,
    withdrawFeePercent: 0,
    withdrawMaxMinor: amountToMinor("1000.00"),
  };
  expect(balanceSettingsSchema.parse(settings).raiseEnabled).toBeUndefined();
  expect(
    balanceSettingsSchema.parse({ ...settings, raiseEnabled: true })
      .raiseEnabled,
  ).toBe(true);
});
