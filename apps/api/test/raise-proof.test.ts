import { env } from "cloudflare:test";
import {
  type ActivityProofData,
  type LdcActivityInput,
  type LdcMoney,
  queueCommitment,
  raiseCommitment,
  replayQueue,
} from "@hb/contracts";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { endActivity } from "../src/activities/lifecycle";
import { raiseActivity } from "../src/activities/raise-service";
import { getPublicActivity } from "../src/activities/service";
import { type Actor, actor, give } from "./code-fixtures";
import {
  bindings,
  MONEY,
  opened,
  passDeadline,
  type RaiseFields,
  raise,
  request,
  shares,
  switches,
  take,
} from "./raise-fixtures";

// 开奖证明 of a sealed queue with 加注 (docs/raise-design.md §6.2): each is
// public as it is made but for its secret; once it is over, everything the
// whole queue is made again from.

let admin: Actor;
let author: Actor;
let helper: Actor;

type QueueData = Extract<ActivityProofData, { kind: "queue" }>;

async function read(activityId: string) {
  const response = await request(null, `/api/activities/${activityId}/proof`);
  expect(response.status).toBe(200);
  return (await response.json()) as ActivityProofData;
}

async function proof(activityId: string): Promise<QueueData> {
  const data = await read(activityId);
  if (data.kind !== "queue") throw new Error("No queue");
  return data;
}

async function add(user: Actor, activityId: string, input: RaiseFields) {
  expect((await raise(user, activityId, input)).status).toBe(200);
}

/** Over: everything checks, as the page's and the script's checks do. */
async function checks(activityId: string, data: QueueData) {
  expect(data).toMatchObject({ version: 3, stage: "ended" });
  const { secret, raises = [], queue } = data;
  if (!secret) throw new Error("No secret");
  expect(queueCommitment(activityId, secret)).toBe(data.commitment);
  const { money } = data.activity;
  for (const batch of raises.filter((item) => item.kind === "shares"))
    expect(
      raiseCommitment({
        activityId,
        seq: batch.seq,
        secret: batch.secret ?? "",
        amounts: batch.amounts,
      }),
    ).toBe(batch.commitment);
  const redone = replayQueue({ activityId, money, secret, raises });
  expect(redone).toEqual(await shares(activityId));
  expect(queue.map((item) => item.amountMinor)).toEqual(redone);
  for (const { at, claimedBefore = 0 } of raises)
    if (claimedBefore > 0)
      expect(at).toBeGreaterThan(
        Date.parse(queue[claimedBefore - 1]?.claim?.claimedAt ?? ""),
      );
}

const KINDS: [string, LdcMoney, Partial<LdcActivityInput>, RaiseFields][] = [
  [
    "拼手气",
    MONEY.random("12.00", 4),
    {},
    { kind: "shares", count: 3, amount: "20.00" },
  ],
  [
    "自定义金额 in random order",
    MONEY.custom("1.00", "2.00", "3.00", "4.00"),
    { allocation: "random" },
    { kind: "shares", amounts: ["6.00", "2.00", "7.50"] },
  ],
];

beforeEach(async () => {
  [admin, author, helper] = await Promise.all([actor(), actor(), actor()]);
  await switches();
  await give(admin, author, "100.00");
  await give(admin, helper, "60.00");
});
afterEach(() => {
  vi.restoreAllMocks();
});

describe("a sealed queue somebody raised", () => {
  it.each(KINDS)(
    "%s: made again from its 加注, with nothing secret before the end",
    async (_name, money, extra, batch) => {
      const { id } = await opened(author, money, extra);
      const taken = [await take(id, await actor())];
      await add(helper, id, { kind: "amount", amount: "3.21" });
      taken.push(await take(id, await actor()));
      await add(author, id, batch);
      await add(helper, id, { kind: "amount", amount: "1.07" });
      taken.push(await take(id, await actor()));

      const running = await proof(id);
      expect(running).toMatchObject({
        version: 3,
        stage: "running",
        secret: null,
        activity: { money },
        raises: [
          {
            seq: 1,
            kind: "amount",
            user: { id: helper.id },
            amountMinor: 321,
            shares: 0,
            claimedBefore: 1,
            totalBefore: 4,
          },
          {
            seq: 2,
            kind: "shares",
            user: { id: author.id },
            shares: 3,
            claimedBefore: 2,
            totalBefore: 4,
            commitment: expect.stringMatching(/^[0-9a-f]{64}$/),
          },
          { seq: 3, amountMinor: 107, claimedBefore: 2, totalBefore: 7 },
        ],
      });
      for (const item of running.raises ?? []) {
        expect(item).not.toHaveProperty("secret");
        expect(item).not.toHaveProperty("amounts");
      }
      expect(running.queue).toHaveLength(3);

      await passDeadline(id);
      const over = await proof(id);
      await checks(id, over);
      expect(
        over.queue
          .slice(0, 3)
          .map((item) => (item.amountMinor / 100).toFixed(2)),
      ).toEqual(taken);
      expect(over.raises?.[1]).toMatchObject(
        batch.amounts
          ? { amounts: batch.amounts.map((amount) => Number(amount) * 100) }
          : { amountMinor: 2000 },
      );
      expect(over.commitment).toBe(running.commitment);
      expect(over.raises?.[1]?.commitment).toBe(
        running.raises?.[1]?.commitment,
      );
      // Shown once, then fixed; read again it is the same.
      expect(await proof(id)).toEqual(over);
      await expect(
        env.DB.prepare(
          "UPDATE activity_raises SET secret=? WHERE activity_id=? AND seq=2",
        )
          .bind("0".repeat(64), id)
          .run(),
      ).rejects.toThrow("immutable_raise");
    },
  );

  it("is made again too once it is all claimed, or ended early", async () => {
    const taken = await opened(author, MONEY.random("2.00", 2));
    await add(helper, taken.id, { kind: "shares", count: 1, amount: "1.50" });
    await add(helper, taken.id, { kind: "amount", amount: "1.01" });
    for (let index = 0; index < 3; index++) await take(taken.id, await actor());
    await checks(taken.id, await proof(taken.id));

    const early = await opened(author, MONEY.random("2.00", 2));
    await add(helper, early.id, { kind: "shares", count: 2, amount: "2.50" });
    await add(author, early.id, { kind: "shares", count: 1, amount: "1.50" });
    await endActivity(bindings, early.id, author.id, early.version);
    await checks(early.id, await proof(early.id));
  });

  it("模糊: who, which, when and the 封存值 while it runs; all of it once it is over", async () => {
    const { id } = await opened(author, MONEY.random("4.00", 4), {
      quantityVisibility: "fuzzy",
      allowRaise: undefined,
    });
    await add(author, id, { kind: "amount", amount: "2.00" });
    await add(author, id, { kind: "shares", count: 2, amount: "4.00" });
    const common = {
      id: expect.any(String),
      at: expect.any(Number),
      user: expect.objectContaining({ id: author.id }),
    };
    expect((await proof(id)).raises).toEqual([
      { ...common, seq: 1, kind: "amount" },
      {
        ...common,
        seq: 2,
        kind: "shares",
        commitment: expect.stringMatching(/^[0-9a-f]{64}$/),
      },
    ]);
    await passDeadline(id);
    await checks(id, await proof(id));
  });

  it("shows every secret or none: not by a clock ahead of the database's, nor past a 加注 it had not read", async () => {
    const { id } = await opened(author, MONEY.random("4.00", 4));
    await add(helper, id, { kind: "shares", count: 1, amount: "2.00" });
    // The Worker's clock is past the deadline, the database's is not yet.
    const days = Date.now() + 3 * 86_400_000;
    const clock = vi.spyOn(Date, "now").mockReturnValue(days);
    const early = await proof(id);
    expect(early).toMatchObject({ stage: "running", secret: null });
    expect(early.raises?.[0]).not.toHaveProperty("secret");

    // One more comes in after this read, just before the deadline passes.
    const batch = env.DB.batch.bind(env.DB);
    const spy = vi.spyOn(env.DB, "batch");
    spy.mockImplementationOnce(async (statements) => {
      spy.mockRestore();
      await raiseActivity(bindings, id, helper.id, {
        requestId: crypto.randomUUID(),
        kind: "shares",
        count: 1,
        amount: "3.00",
      });
      await env.DB.prepare("UPDATE activities SET deadline=? WHERE id=?")
        .bind(days - 4 * 86_400_000, id)
        .run();
      return batch(statements) as never;
    });
    const behind = await proof(id);
    expect(behind).toMatchObject({ stage: "running", secret: null });
    expect(behind.raises).toHaveLength(1);
    expect(behind.raises?.[0]).not.toHaveProperty("secret");
    clock.mockRestore();
    const over = await proof(id);
    expect(over.raises).toHaveLength(2);
    await checks(id, over);
  });

  it("leaves one nobody raised, and one with no 开奖证明, as they were", async () => {
    const plain = await opened(author, MONEY.random("4.00", 4));
    const running = await proof(plain.id);
    expect(running.version).toBe(2);
    expect(running).not.toHaveProperty("raises");
    await passDeadline(plain.id);
    const over = await proof(plain.id);
    expect(over).toMatchObject({ version: 2, stage: "ended" });
    expect(over).not.toHaveProperty("raises");
    expect(over.secret).toMatch(/^[0-9a-f]{64}$/);

    const fixed = await opened(author, MONEY.fixed());
    await add(helper, fixed.id, { kind: "shares", count: 2, amount: "2.00" });
    expect(await read(fixed.id)).toEqual({ kind: "none" });
    expect(
      (await getPublicActivity(bindings, fixed.id)).drawProof,
    ).toBeUndefined();
  });
});
