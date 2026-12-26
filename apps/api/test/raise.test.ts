import { env, runInDurableObject } from "cloudflare:test";
import { type LdcMoney, raiseCommitment, raiseSplit } from "@hb/contracts";
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  endActivity,
  refreshActivityLifecycle,
} from "../src/activities/lifecycle";
import {
  checkRaise,
  raiseActivity,
  raiseSecretData,
} from "../src/activities/raise-service";
import { registerForDraw } from "../src/activities/registration-service";
import { scheduleActivity } from "../src/activities/schedule";
import {
  getManagedActivity,
  getPublicActivity,
  updateActivity,
} from "../src/activities/service";
import { listRecords } from "../src/balance/ledger";
import { activityObject } from "../src/runtime/objects";
import { decryptString } from "../src/security/crypto";
import { type Actor, actor, coded, give, rejects } from "./code-fixtures";
import {
  account,
  bindings,
  draft,
  fish,
  lock,
  MONEY,
  newToken,
  opened,
  passDeadline,
  type RaiseFields,
  raise,
  request,
  shares,
  switches,
  take,
  totals,
} from "./raise-fixtures";

// 加注 (docs/raise-design.md): what each of the four kinds takes and adds,
// when none is taken, and that one confirmation is only ever one.

let admin: Actor;
let author: Actor;
let helper: Actor;

const run = (sql: string, ...values: unknown[]) =>
  env.DB.prepare(sql)
    .bind(...values)
    .run();

/** Refused with this code, and not a 分 moved. */
async function refused(
  user: Actor,
  activityId: string,
  input: RaiseFields,
  status: number,
  code: string,
  message?: string,
  on = bindings,
) {
  const before = [
    await account(user),
    await totals(activityId),
    await shares(activityId),
    await lock(activityId),
  ];
  const answer = await raise(user, activityId, input, on);
  expect([answer.status, answer.code]).toEqual([status, code]);
  if (message) expect(answer.message).toBe(`${message}没有扣款。`);
  else expect(answer.message).toMatch(/没有扣款。$/);
  expect([
    await account(user),
    await totals(activityId),
    await shares(activityId),
    await lock(activityId),
  ]).toEqual(before);
}

/** The lock has what the shares nobody took come to (§4.5). */
async function balanced(activityId: string, authorId = author.id) {
  const row = await env.DB.prepare(
    `SELECT COALESCE(SUM(i.amount_minor),0) AS left_ FROM reward_inventory i WHERE i.activity_id=?1
      AND NOT EXISTS(SELECT 1 FROM claims c WHERE c.activity_id=?1 AND c.inventory_id=i.id)`,
  )
    .bind(activityId)
    .first<{ left_: number }>();
  expect(await lock(activityId)).toMatchObject({
    user_id: authorId,
    remaining_minor: row?.left_,
  });
}

/**
 * While `work` runs, 加注's read of this 红包 has these columns: what was
 * written once as it opened cannot be changed here.
 */
async function rowReads(
  activityId: string,
  columns: Record<string, unknown>,
  work: () => Promise<void>,
) {
  const real = env.DB.batch.bind(env.DB);
  let changed = 0;
  const spy = vi.spyOn(env.DB, "batch").mockImplementation(async (list) => {
    const results = await real(list);
    for (const result of results)
      for (const row of result.results as Record<string, unknown>[])
        if (row.id === activityId && "raise_count" in row) {
          Object.assign(row, columns);
          changed++;
        }
    return results as never;
  });
  try {
    await work();
  } finally {
    spy.mockRestore();
  }
  expect(changed).toBeGreaterThan(0);
}

const entriesOf = async (raiseId: string) =>
  (
    await env.DB.prepare(
      "SELECT user_id,kind,available_delta_minor AS available,locked_delta_minor AS locked FROM balance_entries WHERE raise_id=? ORDER BY kind",
    )
      .bind(raiseId)
      .all()
  ).results;

beforeEach(async () => {
  admin = await actor();
  author = await actor();
  helper = await actor();
  await switches();
  await give(admin, author, "100.00");
  await give(admin, helper, "50.00");
});

describe("what a 加注 takes and adds", () => {
  it("加金额 on 固定均分: the same on each unclaimed share, the claimed ones as they were", async () => {
    const { id, version } = await opened(author, MONEY.fixed());
    expect(await take(id, await actor())).toBe("1.00");
    const made = await raise(helper, id, {
      kind: "amount",
      perShare: "0.50",
      maxAmount: "1.50",
    });
    expect(made.status).toBe(200);
    expect(made.raise).toMatchObject({
      seq: 1,
      kind: "amount",
      user: { id: helper.id },
      amount: "1.50",
      shares: 0,
      unit: "0.50",
      claimedBefore: 1,
    });
    expect(made.raise).not.toHaveProperty("commitment");
    // The answer has the 红包 as it is now.
    expect(made.activity).toMatchObject({
      quantity: { total: 4, claimed: 1, remaining: 3 },
      reward: { totalAmount: "5.50", count: 4, unitAmount: "1.50" },
      raise: {
        on: true,
        everyone: true,
        count: 1,
        people: 1,
        amount: "1.50",
        shares: 0,
      },
    });
    expect(await shares(id)).toEqual([100, 150, 150, 150]);
    expect(await entriesOf(made.raise.id)).toEqual([
      { user_id: helper.id, kind: "raise", available: -150, locked: 0 },
      { user_id: author.id, kind: "raise_lock", available: 0, locked: 150 },
    ]);
    expect(await lock(id)).toMatchObject({
      amount_minor: 550,
      remaining_minor: 450,
    });
    expect((await account(helper)).availableMinor).toBe(4850);
    expect(await account(author)).toMatchObject({
      availableMinor: 9600,
      unclaimedMinor: 450,
    });
    expect(await totals(id)).toMatchObject({
      total_count: 4,
      raise_count: 1,
      raise_people: 1,
      raised_minor: 150,
      raised_shares: 0,
      raise_unit_minor: 50,
      // Not its version: an open 📝 and the claims under way go on (§5).
      version: version,
    });
    await balanced(id);
  });

  it("加金额 on 固定均分 claimed in random order: on every share nobody took, wherever it is", async () => {
    const { id } = await opened(author, MONEY.fixed("8.00", 8), {
      allocation: "random",
    });
    for (let index = 0; index < 3; index++)
      expect(await take(id, await actor())).toBe("1.00");
    const made = await raise(helper, id, {
      kind: "amount",
      perShare: "1.00",
      maxAmount: "5.00",
    });
    expect([made.status, made.raise?.amount]).toEqual([200, "5.00"]);
    expect((await shares(id)).sort((a, b) => a - b)).toEqual([
      100, 100, 100, 200, 200, 200, 200, 200,
    ]);
    await balanced(id);
    expect(await take(id, await actor())).toBe("2.00");
  });

  it("加名额 on 固定均分: as large as an unclaimed share is now, at the end", async () => {
    const { id } = await opened(author, MONEY.fixed());
    await raise(helper, id, {
      kind: "amount",
      perShare: "0.50",
      maxAmount: "2.00",
    });
    // Each share is larger since the dialog counted.
    await refused(
      helper,
      id,
      { kind: "shares", count: 2, amount: "2.00" },
      409,
      "RAISE_CHANGED",
      "红包刚刚有变化，请看过新的数字再确认。",
    );
    const made = await raise(helper, id, {
      kind: "shares",
      count: 2,
      amount: "3.00",
    });
    expect(made.raise).toMatchObject({ seq: 2, amount: "3.00", shares: 2 });
    expect(made.activity.reward).toMatchObject({
      totalAmount: "9.00",
      count: 6,
      unitAmount: "1.50",
    });
    expect(await shares(id)).toEqual([150, 150, 150, 150, 150, 150]);
    expect(await totals(id)).toMatchObject({
      total_count: 6,
      raise_count: 2,
      // The same person twice is one person.
      raise_people: 1,
      raised_shares: 2,
      raised_minor: 500,
    });
    await balanced(id);
  });

  it("加金额 on 拼手气: in proportion to the unclaimed shares, by the public split", async () => {
    const { id } = await opened(author, MONEY.random("20.00", 5));
    const first = await take(id, await actor());
    const before = await shares(id);
    expect(first).toBe(((before[0] ?? 0) / 100).toFixed(2));
    const made = await raise(helper, id, { kind: "amount", amount: "13.00" });
    expect(made.status).toBe(200);
    const after = await shares(id);
    expect(after[0]).toBe(before[0]);
    const plus = raiseSplit(before.slice(1), 1300);
    expect(after.slice(1)).toEqual(
      before.slice(1).map((amount, index) => amount + (plus[index] ?? 0)),
    );
    await balanced(id);
    // The next one takes the second share as it is now.
    expect(await take(id, await actor())).toBe(
      ((after[1] ?? 0) / 100).toFixed(2),
    );
    await balanced(id);
  });

  it("加名额 on 拼手气: a batch of its own, its 封存值 public and its secret kept", async () => {
    const { id } = await opened(author, MONEY.random("20.00", 5));
    const before = await shares(id);
    const made = await raise(helper, id, {
      kind: "shares",
      count: 3,
      amount: "12.50",
    });
    expect(made.status).toBe(200);
    const after = await shares(id);
    expect(after.slice(0, 5)).toEqual(before);
    expect(after).toHaveLength(8);
    expect(after.slice(5).reduce((sum, amount) => sum + amount, 0)).toBe(1250);
    const row = await env.DB.prepare(
      "SELECT commitment,secret_ciphertext,secret,amounts FROM activity_raises WHERE id=?",
    )
      .bind(made.raise.id)
      .first<Record<string, string | null>>();
    expect(row).toMatchObject({ secret: null, amounts: null });
    expect(made.raise.commitment).toBe(row?.commitment);
    const secret = await decryptString(
      row?.secret_ciphertext ?? "",
      bindings,
      raiseSecretData(id, 1),
    );
    expect(raiseCommitment({ activityId: id, seq: 1, secret })).toBe(
      row?.commitment,
    );
    expect(JSON.stringify(made)).not.toContain(secret);
    await balanced(id);
  });

  it("自定义金额: 加金额 in proportion, 加名额 as filled in, or shuffled with a 封存值 in random order", async () => {
    const ordered = await opened(author, MONEY.custom("1.00", "2.00", "3.00"));
    await raise(helper, ordered.id, { kind: "amount", amount: "6.00" });
    expect(await shares(ordered.id)).toEqual([200, 400, 600]);
    const put = await raise(helper, ordered.id, {
      kind: "shares",
      amounts: ["9.00", "4.00"],
    });
    expect(put.raise).toMatchObject({ amount: "13.00", shares: 2 });
    expect(put.raise).not.toHaveProperty("commitment");
    expect(await shares(ordered.id)).toEqual([200, 400, 600, 900, 400]);
    await balanced(ordered.id);

    const shuffled = await opened(
      author,
      MONEY.custom("1.00", "2.00", "3.00"),
      { allocation: "random" },
    );
    const batch = await raise(helper, shuffled.id, {
      kind: "shares",
      amounts: ["4.00", "3.00", "5.00"],
    });
    expect(batch.raise.commitment).toMatch(/^[0-9a-f]{64}$/);
    const after = await shares(shuffled.id);
    expect([...after.slice(0, 3)].sort()).toEqual([100, 200, 300]);
    expect([...after.slice(3)].sort()).toEqual([300, 400, 500]);
    expect(
      await env.DB.prepare("SELECT amounts FROM activity_raises WHERE id=?")
        .bind(batch.raise.id)
        .first("amounts"),
    ).toBe("[400,300,500]");
    await balanced(shuffled.id);
  });

  it("限时开奖: a larger pool, more 中奖名额, no shares yet", async () => {
    const { id } = await opened(author, MONEY.draw("10.00", 3));
    const pool = await raise(helper, id, { kind: "amount", amount: "5.00" });
    expect(pool.raise).toMatchObject({ amount: "5.00", claimedBefore: 0 });
    const places = await raise(helper, id, {
      kind: "shares",
      count: 2,
      amount: "10.00",
    });
    expect(places.status).toBe(200);
    expect(places.activity).toMatchObject({
      quantity: { total: 5 },
      reward: { totalAmount: "25.00", count: 5 },
      raise: { on: true, count: 2, amount: "15.00", shares: 2 },
    });
    expect(places.raise).not.toHaveProperty("commitment");
    expect(await shares(id)).toEqual([]);
    expect(await lock(id)).toMatchObject({
      amount_minor: 2500,
      remaining_minor: 2500,
    });
    expect(await totals(id)).toMatchObject({
      total_count: 5,
      raised_minor: 1500,
      raised_shares: 2,
    });
  });

  it("keeps on past 1000 unclaimed shares' worth of rows", async () => {
    await give(admin, author, "2000.00");
    const { id } = await opened(author, MONEY.random("1000.00", 999));
    const made = await raise(helper, id, { kind: "amount", amount: "10.00" });
    expect(made.status).toBe(200);
    await raise(helper, id, { kind: "shares", count: 1, amount: "2.00" });
    expect(await totals(id)).toMatchObject({ total_count: 1000 });
    await balanced(id);
    await refused(
      helper,
      id,
      { kind: "shares", count: 1, amount: "5.00" },
      400,
      "RAISE_TOO_MANY_SHARES",
      "这个红包已经有 1,000 份，不能再加名额。",
    );
  });
});

describe("a 加注 that is not taken", () => {
  const amount = (value = "2.00"): RaiseFields => ({
    kind: "amount",
    amount: value,
  });

  it("once it is all claimed, ended early, or past its deadline before anything ended it", async () => {
    const taken = await opened(author, MONEY.random("2.00", 1));
    await take(taken.id, await actor());
    await refused(
      helper,
      taken.id,
      amount(),
      409,
      "RAISE_EXHAUSTED",
      "红包已经领完。",
    );

    const ended = await opened(author, MONEY.random());
    await endActivity(bindings, ended.id, author.id, ended.version);
    await refused(
      helper,
      ended.id,
      amount(),
      409,
      "RAISE_ENDED",
      "红包已经结束。",
    );

    const late = await opened(author, MONEY.random());
    await run(
      "UPDATE activities SET deadline=? WHERE id=?",
      Date.now() - 1000,
      late.id,
    );
    expect(
      await env.DB.prepare("SELECT ended_at FROM activities WHERE id=?")
        .bind(late.id)
        .first("ended_at"),
    ).toBeNull();
    await refused(helper, late.id, amount(), 409, "RAISE_ENDED");
  });

  it("限时开奖: once its sign-ups are over, by its deadline or a full house, and once it is drawn", async () => {
    const closed = async (id: string) => {
      for (const input of [
        amount(),
        { kind: "shares", count: 1, amount: "5.00" } as const,
      ])
        await refused(
          helper,
          id,
          input,
          409,
          "RAISE_DRAW_CLOSED",
          "报名已经截止。",
        );
    };
    const signUp = async (id: string) =>
      registerForDraw(bindings, id, (await actor()).id, {
        submissionId: crypto.randomUUID(),
        password: "RaisePassword",
      });
    const late = await opened(author, MONEY.draw());
    await passDeadline(late.id);
    await closed(late.id);

    const full = await opened(
      author,
      MONEY.draw("4.00", 2, { participantLimit: 2 }),
    );
    for (let index = 0; index < 2; index++) await signUp(full.id);
    expect(
      await env.DB.prepare("SELECT draw_state FROM activities WHERE id=?")
        .bind(full.id)
        .first("draw_state"),
    ).toBe("settling");
    await closed(full.id);
    await refreshActivityLifecycle(bindings, full.id);
    await refused(
      helper,
      full.id,
      amount(),
      409,
      "RAISE_ENDED",
      "红包已经结束。",
    );
  });

  it("固定均分加金额: past its 最多扣, or under 1 🐟 by the time it comes", async () => {
    const { id } = await opened(author, MONEY.fixed());
    const perShare = (each: string, most: string): RaiseFields => ({
      kind: "amount",
      perShare: each,
      maxAmount: most,
    });
    // Counted on 3 shares; there are 4.
    await refused(helper, id, perShare("0.50", "1.50"), 409, "RAISE_CHANGED");
    await refused(
      helper,
      id,
      perShare("0.10", "0.40"),
      400,
      "RAISE_TOO_SMALL",
      "每笔加注至少 1 🐟。",
    );
    await take(id, await actor());
    await take(id, await actor());
    // 0.30 on 4 was 1.20; on the 2 left it is 0.60.
    await refused(
      helper,
      id,
      perShare("0.30", "1.20"),
      400,
      "RAISE_TOO_SMALL",
      "没领的份数变少了，这笔加注不到 1 🐟。",
    );
    // Fewer left, still 1 🐟 and more: it takes less than the 最多扣.
    const made = await raise(helper, id, perShare("0.60", "2.40"));
    expect(made.raise.amount).toBe("1.20");
  });

  it("固定均分加名额 at 0.01 a share: 99 are too few, 100 are enough", async () => {
    const { id } = await opened(author, MONEY.fixed("0.04", 4));
    await refused(
      helper,
      id,
      { kind: "shares", count: 99, amount: "0.99" },
      400,
      "RAISE_TOO_SMALL",
      "每笔加注至少 1 🐟，这个红包至少加 100 份。",
    );
    const made = await raise(helper, id, {
      kind: "shares",
      count: 100,
      amount: "1.00",
    });
    expect(made.raise).toMatchObject({ amount: "1.00", shares: 100 });
  });

  it("加名额 under what a share is on average, under 1 🐟, or past 1000 in all", async () => {
    const { id } = await opened(author, MONEY.random("40.00", 4));
    await refused(
      helper,
      id,
      { kind: "shares", count: 2, amount: "19.99" },
      400,
      "RAISE_SHARES_TOO_SMALL",
      "现在平均每份 10.00 LDC，加 2 份至少要 20.00 🐟。",
    );
    await refused(
      helper,
      id,
      { kind: "amount", amount: "0.99" },
      400,
      "RAISE_TOO_SMALL",
    );
    await refused(
      helper,
      id,
      { kind: "shares", count: 997, amount: "20.00" },
      400,
      "RAISE_TOO_MANY_SHARES",
      "一个红包最多 1,000 份，现在最多还能加 996 份。",
    );
    const draw = await opened(author, MONEY.draw("10.00", 3));
    await refused(
      helper,
      draw.id,
      { kind: "shares", count: 2, amount: "6.66" },
      400,
      "RAISE_SHARES_TOO_SMALL",
      "现在平均每个名额 3.33 LDC，加 2 个至少要 6.67 🐟。",
    );
  });

  it("past 10 from one person, or 100 on one 红包", async () => {
    const { id } = await opened(author, MONEY.random());
    for (let index = 0; index < 10; index++)
      expect((await raise(helper, id, amount("1.00"))).status).toBe(200);
    await refused(
      helper,
      id,
      amount("1.00"),
      409,
      "RAISE_LIMIT_PERSON",
      "你在这个红包里已经加注 10 笔，不能再加。",
    );
    const others = await Promise.all(Array.from({ length: 9 }, actor));
    for (const other of others) {
      await give(admin, other, "20.00");
      for (let index = 0; index < 10; index++)
        await raiseActivity(bindings, id, other.id, {
          requestId: crypto.randomUUID(),
          kind: "amount",
          amount: "1.00",
        });
    }
    expect(await totals(id)).toMatchObject({
      raise_count: 100,
      raise_people: 10,
      raised_minor: 10_000,
    });
    await refused(
      author,
      id,
      amount("1.00"),
      409,
      "RAISE_LIMIT_ACTIVITY",
      "这个红包已经加注 100 笔，不能再加。",
    );
    await balanced(id);
  });

  it("more than is 可用", async () => {
    const { id } = await opened(author, MONEY.random());
    await refused(
      helper,
      id,
      amount("50.01"),
      409,
      "BALANCE_INSUFFICIENT",
      "🐟额可用只有 50.00 🐟，不够这笔加注。",
    );
    const poor = await actor();
    await refused(poor, id, amount(), 409, "BALANCE_INSUFFICIENT");
  });

  it("while either switch is off, or while its claims are paused", async () => {
    const { id } = await opened(author, MONEY.random());
    for (const off of [
      [0, 1],
      [1, 0],
    ] as const) {
      await switches(...off);
      for (const user of [helper, author])
        await refused(
          user,
          id,
          amount(),
          403,
          "RAISE_DISABLED",
          "加注暂时关闭。",
        );
    }
    await switches();
    // 站长 turned claims off: it would only lock 🐟 in there.
    const off = {
      ...bindings,
      APP_ENV: "production",
      LDC_NETWORK_MODE: "live",
    } as typeof bindings;
    const paused = () =>
      expect(
        raiseActivity(off, id, helper.id, {
          requestId: crypto.randomUUID(),
          kind: "amount",
          amount: "2.00",
        }),
      ).rejects.toMatchObject({
        status: 403,
        code: "RAISE_PAUSED",
        message: "红包暂时不能领取，现在不能加注。没有扣款。",
      });
    await paused();
    await rowReads(id, { payment_mode: "real" }, paused);
    expect(await totals(id)).toMatchObject({ raise_count: 0 });
    expect((await account(helper)).availableMinor).toBe(5000);
  });

  it("before it opens, timed to open included", async () => {
    const saved = await draft(author, fish(MONEY.random()));
    await refused(
      author,
      saved.id,
      amount(),
      409,
      "RAISE_NOT_OPEN",
      "红包还没开放，不能加注。",
    );
    await scheduleActivity(bindings, saved.id, author.id, {
      version: saved.version,
      at: new Date(Date.now() + 3600_000).toISOString(),
    });
    await refused(author, saved.id, amount(), 409, "RAISE_NOT_OPEN");
  });

  it("on a random one from before 开奖证明, 代码判定 with no code of its own, 商户直发 and 三方积分, its author's own too", async () => {
    const { id } = await opened(author, MONEY.random());
    // Each as such a row reads to 加注.
    for (const row of [
      { random_version: null },
      { funding: "merchant" },
      { funding: "points" },
      { participation_mode: "code", config: JSON.stringify(coded()) },
    ])
      await rowReads(id, row, async () => {
        const answer = await raise(author, id, amount());
        expect([answer.code, answer.message]).toEqual([
          "RAISE_UNAVAILABLE",
          "这个红包现在不能加注。没有扣款。",
        ]);
      });
    expect(await totals(id)).toMatchObject({ raise_count: 0 });
  });

  it("filled in for another kind, badly formed, or on no 红包 at all", async () => {
    const { id } = await opened(author, MONEY.random());
    const fixed = await opened(author, MONEY.fixed());
    const custom = await opened(author, MONEY.custom("1.00"));
    for (const [on, input] of [
      [id, { kind: "amount", perShare: "1.00", maxAmount: "4.00" }],
      [fixed.id, { kind: "amount", amount: "4.00" }],
      [custom.id, { kind: "shares", count: 1, amount: "4.00" }],
      [id, { kind: "shares", amounts: ["4.00"] }],
      [id, { kind: "amount" }],
      [id, { kind: "amount", amount: "1.005" }],
    ] as [string, RaiseFields][])
      await refused(helper, on, input, 400, "INVALID_REQUEST");
    expect((await raise(helper, crypto.randomUUID(), amount())).status).toBe(
      404,
    );
  });
});

describe("who may 加注", () => {
  const amount: RaiseFields = { kind: "amount", amount: "1.00" };

  it("anyone signed in while 允许加注 is on, outside its 领取范围 too; its author either way", async () => {
    const { id } = await opened(author, MONEY.random("4.00", 4), {
      scope: { levels: [4] },
      allowRaise: undefined,
    });
    await refused(
      helper,
      id,
      amount,
      403,
      "RAISE_NOT_ALLOWED",
      "红包作者没有打开“允许加注”。",
    );
    expect((await raise(author, id, amount)).status).toBe(200);
    // Turned on once opened, then off again.
    const change = async (allowRaise: boolean) => {
      const { config, version } = await getManagedActivity(
        bindings,
        id,
        author.id,
      );
      return updateActivity(bindings, id, author.id, {
        version,
        activity: { ...config, allowRaise } as never,
      });
    };
    expect((await change(true)).config.allowRaise).toBe(true);
    expect(await take(id, helper).catch((error) => error.code)).not.toMatch(
      /^\d/,
    );
    expect((await raise(helper, id, amount)).status).toBe(200);
    await change(false);
    await refused(helper, id, amount, 403, "RAISE_NOT_ALLOWED");
    const last = (await raise(author, id, amount)).activity.raise;
    expect(last).toMatchObject({
      on: true,
      everyone: false,
      count: 3,
      people: 2,
    });
    // The 加注名单入口's faces: one each, the latest first (§3.1).
    expect(last?.faces?.map((person) => person.id)).toEqual([
      author.id,
      helper.id,
    ]);
  });

  it("only its author on a 模糊 one", async () => {
    const { id } = await opened(author, MONEY.random(), {
      quantityVisibility: "fuzzy",
      allowRaise: undefined,
    });
    await refused(helper, id, amount, 403, "RAISE_NOT_ALLOWED");
    expect((await raise(author, id, amount)).status).toBe(200);
  });

  it("with a page's session and its CSRF token, not with a 个人令牌", async () => {
    const { id } = await opened(author, MONEY.random());
    const body = JSON.stringify({ requestId: crypto.randomUUID(), ...amount });
    const path = `/api/activities/${id}/raises`;
    const guest = await request(null, path, { method: "POST", body });
    expect(guest.status).toBe(401);
    const forged = await request(helper, path, {
      method: "POST",
      body,
      headers: { "X-CSRF-Token": "wrong" },
    });
    expect(forged.status).toBe(403);
    const { token } = await newToken(helper);
    for (const [target, method] of [
      [path, "POST"],
      ["/api/me/raises", "GET"],
    ] as const)
      expect(
        (
          await request(null, target, {
            method,
            ...(method === "POST" ? { body } : {}),
            headers: { Authorization: `Bearer ${token}` },
          })
        ).status,
      ).toBe(401);
    expect(await totals(id)).toMatchObject({ raise_count: 0 });
  });
});

describe("a 加注 and the claims", () => {
  it("leaves its maker their one claim and no more; later claims take the new numbers, and it ends as any", async () => {
    const { id } = await opened(author, MONEY.fixed("2.00", 2));
    expect(await take(id, helper)).toBe("1.00");
    await raise(helper, id, {
      kind: "shares",
      count: 1,
      amount: "1.00",
    });
    await raise(helper, id, {
      kind: "amount",
      perShare: "1.00",
      maxAmount: "2.00",
    });
    expect(await take(id, helper)).toBe("already_claimed");
    expect(await take(id, await actor())).toBe("2.00");
    expect(await take(id, await actor())).toBe("2.00");
    const over = await getManagedActivity(bindings, id, author.id);
    expect(over).toMatchObject({
      status: "ended",
      claimedCount: 3,
      totalCount: 3,
      raise: { amount: "3.00", people: 1, count: 2 },
    });
    expect(await lock(id)).toMatchObject({
      amount_minor: 500,
      remaining_minor: 0,
      status: "spent",
    });
  });

  it("gives what nobody took back to its author at the end, what others added too", async () => {
    for (const end of ["early", "deadline"]) {
      const before = (await account(author)).availableMinor;
      const activity = await opened(author, MONEY.random("4.00", 4));
      await raise(helper, activity.id, { kind: "amount", amount: "3.00" });
      await raise(helper, activity.id, {
        kind: "shares",
        count: 1,
        amount: "2.00",
      });
      if (end === "early")
        await endActivity(bindings, activity.id, author.id, activity.version);
      else {
        await run(
          "UPDATE activities SET deadline=? WHERE id=?",
          Date.now() - 1000,
          activity.id,
        );
        await refreshActivityLifecycle(bindings, activity.id);
      }
      expect((await account(author)).availableMinor).toBe(before + 500);
      const { items } = await listRecords(bindings, author.id, "hongbao");
      expect(items[0]).toMatchObject({
        hongbao: { kind: "refund", amountMinor: 900, activityId: activity.id },
      });
    }
    // Its maker's 明细: what each took; its author's: none for others'.
    const mine = await listRecords(bindings, helper.id, "hongbao");
    expect(
      mine.items.map((item) =>
        item.type === "hongbao"
          ? [item.hongbao.kind, item.hongbao.amountMinor]
          : null,
      ),
    ).toEqual([
      ["raised", -200],
      ["raised", -300],
      ["raised", -200],
      ["raised", -300],
    ]);
    const kinds = async (locked: boolean) =>
      (
        await listRecords(bindings, author.id, "hongbao", undefined, {
          locked,
        })
      ).items.map((item) => item.type === "hongbao" && item.hongbao.kind);
    expect(await kinds(false)).toEqual(["refund", "sent", "refund", "sent"]);
    expect(await kinds(true)).toEqual([
      "refund",
      "raiseLocked",
      "raiseLocked",
      "sent",
      "refund",
      "raiseLocked",
      "raiseLocked",
      "sent",
    ]);
  });

  it("its saves leave the shares 加名额 made it", async () => {
    const { id } = await opened(author, MONEY.fixed());
    await raise(helper, id, { kind: "shares", count: 2, amount: "2.00" });
    const { config, version } = await getManagedActivity(
      bindings,
      id,
      author.id,
    );
    const saved = await updateActivity(bindings, id, author.id, {
      version,
      activity: { ...config, title: "改了标题" } as never,
    });
    expect(saved).toMatchObject({ title: "改了标题", totalCount: 6 });
    // Its config stays what it opened with: 接着玩 copies that.
    expect(saved.config.money).toEqual(MONEY.fixed());
    expect(
      (
        await raise(helper, id, {
          kind: "shares",
          count: 1,
          amount: "1.00",
        })
      ).status,
    ).toBe(200);
    // A draft's still follows its config.
    const unopened = await draft(author, fish(MONEY.fixed()));
    const changed = await updateActivity(bindings, unopened.id, author.id, {
      version: unopened.version,
      activity: fish(MONEY.fixed("5.00", 5)) as never,
    });
    expect(changed.totalCount).toBe(5);
  });
});

describe("one confirmation is one 加注", () => {
  const input = () => ({
    requestId: crypto.randomUUID(),
    kind: "amount" as const,
    amount: "2.00",
  });

  it("sent again, it says what the first one did, whatever has happened since", async () => {
    const meanwhile: Record<string, (id: string) => Promise<unknown>> = {
      "spent the rest": (id) =>
        raise(helper, id, { kind: "amount", amount: "48.00" }),
      "all claimed": async (id) => {
        for (const user of await Promise.all([actor(), actor()]))
          await take(id, user);
      },
      "ten in all": async (id) => {
        for (let index = 0; index < 9; index++)
          await raise(helper, id, { kind: "amount", amount: "1.00" });
      },
      "switched off": () => switches(0),
    };
    for (const [name, happens] of Object.entries(meanwhile)) {
      helper = await actor();
      await give(admin, helper, "50.00");
      await switches();
      const { id } = await opened(author, MONEY.random("2.00", 2));
      const sent = input();
      const first = await raise(helper, id, sent);
      expect(first.status, name).toBe(200);
      await happens(id);
      const before = await account(helper);
      const again = await raise(helper, id, { ...sent, amount: "2" });
      expect(again.status, name).toBe(200);
      expect(again.raise, name).toEqual(first.raise);
      expect(await account(helper), name).toEqual(before);
      expect(
        (await raiseActivity(bindings, id, helper.id, sent)).added,
        name,
      ).toBe(false);
    }
  });

  it("with anything else in it, it is refused and takes nothing", async () => {
    const { id } = await opened(author, MONEY.random());
    const other = await opened(author, MONEY.random());
    const sent = input();
    await raise(helper, id, sent);
    await refused(
      helper,
      id,
      { ...sent, amount: "3.00" },
      409,
      "RAISE_REQUEST_REUSED",
      "这次加注的内容变了，请重新填写。",
    );
    await refused(helper, other.id, sent, 409, "RAISE_REQUEST_REUSED");
    // The same number from somebody else is theirs.
    expect((await raise(author, id, sent)).status).toBe(200);
  });

  it("two at once are one; its answer lost after it was written, it is found", async () => {
    const { id } = await opened(author, MONEY.random());
    const sent = input();
    const both = await Promise.all([
      raise(helper, id, sent),
      raise(helper, id, sent),
    ]);
    expect(both.map((answer) => answer.status)).toEqual([200, 200]);
    expect(both[0]?.raise).toEqual(both[1]?.raise);
    expect(await totals(id)).toMatchObject({ raise_count: 1 });

    const lost = input();
    const real = env.DB.batch.bind(env.DB);
    let writes = 0;
    vi.spyOn(env.DB, "batch").mockImplementation(async (statements) => {
      const results = await real(statements);
      if (statements.length > 6 && writes++ === 0)
        throw new Error("D1_ERROR: Network connection lost.");
      return results as never;
    });
    const found = await raiseActivity(bindings, id, helper.id, lost);
    vi.restoreAllMocks();
    expect(writes).toBe(1);
    expect(found.added).toBe(true);
    expect(await totals(id)).toMatchObject({ raise_count: 2 });
    expect((await account(helper)).availableMinor).toBe(4600);
  });

  it("refused outside its 红包's line only for what never turns back: its first sending may be waiting there", async () => {
    const asked = (id: string, fields: RaiseFields, user = helper) =>
      checkRaise(bindings, id, user.id, {
        requestId: crypto.randomUUID(),
        ...fields,
      });
    const fixed = await opened(author, MONEY.fixed());
    // Counted on 3 shares, under 1 🐟, or more than is 可用.
    for (const [perShare, maxAmount] of [
      ["1.00", "3.00"],
      ["0.10", "0.40"],
      ["20.00", "80.00"],
    ] as const)
      expect(
        await asked(fixed.id, { kind: "amount", perShare, maxAmount }),
      ).toBeNull();
    const random = await opened(author, MONEY.random("2.00", 2), {
      allowRaise: undefined,
    });
    const amount: RaiseFields = { kind: "amount", amount: "1.00" };
    expect(
      await asked(random.id, { kind: "shares", count: 2, amount: "1.00" }),
    ).toBeNull();
    // 允许加注 and the switches go on and off, and a draft opens.
    expect(await asked(random.id, amount)).toBeNull();
    const saved = await draft(author, fish(MONEY.random()));
    expect(await asked(saved.id, amount, author)).toBeNull();
    await switches(0);
    expect(await asked(random.id, amount, author)).toBeNull();

    await passDeadline(fixed.id);
    await rejects(
      asked(fixed.id, { kind: "amount", perShare: "1.00", maxAmount: "4.00" }),
      "RAISE_ENDED",
    );
    for (const user of await Promise.all([actor(), actor()]))
      await take(random.id, user);
    await rejects(asked(random.id, amount), "RAISE_EXHAUSTED");
  });

  it("takes nothing when the 红包 moves between the read and the write", async () => {
    const { id } = await opened(author, MONEY.fixed());
    const taker = await actor();
    const real = env.DB.batch.bind(env.DB);
    let moved = false;
    vi.spyOn(env.DB, "batch").mockImplementation(async (statements) => {
      // The write: somebody claims just before it.
      if (statements.length > 6 && !moved) {
        moved = true;
        await run("UPDATE activities SET deadline=deadline+1 WHERE id=?", id);
        await real([
          env.DB.prepare(
            "UPDATE balance_settings SET raise_enabled=0 WHERE id='global'",
          ),
        ]);
      }
      return (await real(statements)) as never;
    });
    await rejects(
      raiseActivity(bindings, id, helper.id, {
        requestId: crypto.randomUUID(),
        kind: "amount",
        perShare: "1.00",
        maxAmount: "4.00",
      }),
      "RAISE_DISABLED",
    );
    vi.restoreAllMocks();
    expect(moved).toBe(true);
    expect(await totals(id)).toMatchObject({ raise_count: 0 });
    expect((await account(helper)).availableMinor).toBe(5000);
    expect(await take(id, taker)).toBe("1.00");
  });
});

describe("the claims beside it", () => {
  it("never find more than one 加注 of a person ahead of them in the line", async () => {
    const { id } = await opened(author, MONEY.fixed());
    const poor = await actor();
    let most = 0;
    await runInDurableObject(activityObject(bindings, id), (instance) => {
      const line = instance as unknown as {
        serialize<T>(turn: () => Promise<T>): Promise<T>;
      };
      const serialize = line.serialize.bind(instance);
      let inLine = 0;
      line.serialize = async (turn) => {
        most = Math.max(most, ++inLine);
        try {
          return await serialize(turn);
        } finally {
          inLine--;
        }
      };
    });
    const answers = await Promise.all(
      Array.from({ length: 30 }, () =>
        raise(poor, id, {
          kind: "amount",
          perShare: "1.00",
          maxAmount: "4.00",
        }),
      ),
    );
    expect(new Set(answers.map(({ status }) => status))).toEqual(
      new Set([409]),
    );
    expect(await totals(id)).toMatchObject({ raise_count: 0 });
    expect(most).toBe(1);
  });
});

it("answers 400 to a body its object cannot read", async () => {
  const { id } = await opened(author, MONEY.fixed());
  for (const body of ["{oops", "", "null", "[]", "{}"]) {
    const response = await activityObject(bindings, id).fetch(
      `https://activity.internal/internal/activities/${id}/raise`,
      { method: "POST", body },
    );
    expect([body, response.status]).toEqual([body, 400]);
    await response.text();
  }
});

it("is neither offered nor taken once its author's account is stopped", async () => {
  const { id } = await opened(author, MONEY.fixed());
  await env.DB.prepare("UPDATE users SET active=0 WHERE id=?")
    .bind(author.id)
    .run();
  expect((await getPublicActivity(bindings, id, helper.id)).raise).toBe(
    undefined,
  );
  const before = (await account(helper)).availableMinor;
  expect(
    await raise(helper, id, {
      kind: "amount",
      perShare: "1.00",
      maxAmount: "4.00",
    }),
  ).toMatchObject({ status: 409 });
  expect((await account(helper)).availableMinor).toBe(before);
});

describe("允许加注", () => {
  it("is kept in its column alone: the version before refuses a key it does not know", async () => {
    const keys = async (id: string) =>
      Object.keys(
        JSON.parse(
          (await env.DB.prepare("SELECT config FROM activities WHERE id=?")
            .bind(id)
            .first<string>("config")) ?? "{}",
        ),
      );
    const saved = await draft(author, fish(MONEY.random()));
    const { id } = await opened(author, MONEY.random());
    const changed = await updateActivity(bindings, saved.id, author.id, {
      version: saved.version,
      activity: fish(MONEY.random(), { title: "改过" }) as never,
    });
    expect(changed.config).toMatchObject({ allowRaise: true });
    for (const one of [saved.id, id])
      for (const key of ["allowRaise", "convertToBalance"])
        expect(await keys(one)).not.toContain(key);
  });

  it("is turned on only while 加注's switch is on; one already on is kept", async () => {
    const saved = await draft(author, fish(MONEY.random()));
    expect(saved.config.allowRaise).toBe(true);
    const plain = await draft(
      author,
      fish(MONEY.random(), { allowRaise: undefined }),
    );
    expect(plain.config.allowRaise).toBe(false);
    await switches(0);
    await expect(draft(author, fish(MONEY.random()))).rejects.toMatchObject({
      code: "RAISE_DISABLED",
      message: "加注暂时关闭，现在不能打开“允许加注”。",
    });
    await rejects(
      updateActivity(bindings, plain.id, author.id, {
        version: plain.version,
        activity: fish(MONEY.random()) as never,
      }),
      "RAISE_DISABLED",
    );
    const kept = await updateActivity(bindings, saved.id, author.id, {
      version: saved.version,
      activity: fish(MONEY.random(), { title: "还开着" }) as never,
    });
    expect(kept.config).toMatchObject({ title: "还开着", allowRaise: true });
  });

  it("is not for 模糊, nor for any other source", async () => {
    const invalid = async (
      money: LdcMoney,
      extra: Parameters<typeof fish>[1],
    ) => {
      const response = await request(author, "/api/activities", {
        method: "POST",
        body: JSON.stringify({
          requestId: crypto.randomUUID(),
          activity: fish(money, extra),
        }),
      });
      expect(response.status).toBe(400);
      return (
        (await response.json()) as {
          error: { issues: { path: string; message: string }[] };
        }
      ).error.issues.filter((issue) => issue.path.endsWith("allowRaise"));
    };
    expect(
      await invalid(MONEY.random(), { quantityVisibility: "fuzzy" }),
    ).toMatchObject([{ message: "允许加注和模糊数量不能同时开。" }]);
    expect(
      await invalid(MONEY.random(), {
        funding: "merchant",
        merchantId: crypto.randomUUID(),
      }),
    ).toMatchObject([{ message: "只有🐟额红包能允许加注。" }]);
  });
});
