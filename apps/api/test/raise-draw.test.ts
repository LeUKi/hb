import { env } from "cloudflare:test";
import {
  type ActivityProofData,
  type DrawProof,
  drawPlanV2,
  drawSeed,
  drawSeedV3,
  type LdcActivityInput,
  type ProofRaise,
  raiseHash,
  rosterHash,
  type TimedDrawMoney,
} from "@hb/contracts";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { closeDueDraw, saveDrawPlan } from "../src/activities/draw-service";
import { refreshActivityLifecycle } from "../src/activities/lifecycle";
import { drandTime } from "../src/activities/random-proof";
import { registerForDraw } from "../src/activities/registration-service";
import { getPublicActivity } from "../src/activities/service";
import { type Actor, actor, give } from "./code-fixtures";
import {
  account,
  bindings,
  lock,
  MONEY,
  opened,
  passDeadline,
  type RaiseFields,
  raise,
  request,
  shares,
  switches,
  totals,
} from "./raise-fixtures";

// A 限时开奖 with 加注 (docs/raise-design.md §4.7, §6.3): drawn from all of
// its pool and 名额, by a seed its 加注指纹 is part of; what nobody won goes
// back to its author; without any it is drawn as before.

let admin: Actor;
let author: Actor;
let helper: Actor;

type DrawData = Extract<ActivityProofData, { kind: "draw" }>;

async function proof(activityId: string): Promise<DrawData> {
  const response = await request(null, `/api/activities/${activityId}/proof`);
  expect(response.status).toBe(200);
  const data = (await response.json()) as ActivityProofData;
  if (data.kind !== "draw") throw new Error("No draw");
  return data;
}

async function signUp(activityId: string, count: number) {
  const people = await Promise.all(Array.from({ length: count }, actor));
  for (const user of people)
    expect(
      await registerForDraw(bindings, activityId, user.id, {
        submissionId: crypto.randomUUID(),
        password: "RaisePassword",
      }),
    ).toMatchObject({ result: "registered" });
  return people;
}

/** Past its deadline, as its alarm or the sweep finds it. */
async function draw(activityId: string) {
  await passDeadline(activityId);
  await refreshActivityLifecycle(bindings, activityId);
}

async function raised(
  money: ReturnType<typeof MONEY.draw>,
  inputs: RaiseFields[],
  extra: Partial<LdcActivityInput> = {},
) {
  const activity = await opened(author, money, extra);
  for (const input of inputs)
    expect((await raise(helper, activity.id, input)).status).toBe(200);
  return activity;
}

const POOL: RaiseFields = { kind: "amount", amount: "5.00" };
const PLACES: RaiseFields = { kind: "shares", count: 2, amount: "10.00" };

const hashOf = (raises: ProofRaise[] = []) =>
  raiseHash(
    raises.map(({ id, seq, kind, amountMinor = 0, shares: added = 0 }) => ({
      id,
      seq,
      kind,
      amountMinor,
      shares: added,
    })),
  );

const policyOf = (activityId: string) =>
  env.DB.prepare(
    "SELECT json_extract(payload,'$.policy') AS policy FROM activity_draw_plans WHERE activity_id=?",
  )
    .bind(activityId)
    .first("policy");

const sum = (amounts: number[]) =>
  amounts.reduce((total, amount) => total + amount, 0);

/** What these people's 🐟额 have, in 分: each had none. */
const won = async (people: Actor[]) =>
  Promise.all(people.map(async (user) => (await account(user)).availableMinor));

const setupDrandTime = { now: drandTime.now };
beforeEach(async () => {
  setupDrandTime.now = drandTime.now;
  [admin, author, helper] = await Promise.all([actor(), actor(), actor()]);
  await switches();
  await give(admin, author, "100.00");
  await give(admin, helper, "50.00");
});
afterEach(() => {
  drandTime.now = setupDrandTime.now;
});

describe("a 限时开奖 somebody raised", () => {
  it("draws the raised pool and 名额, from a seed with its 加注指纹, as anyone can redo", async () => {
    const opening = MONEY.draw("10.00", 3) as TimedDrawMoney;
    const { id } = await raised(opening, [POOL, PLACES]);
    const people = await signUp(id, 7);
    await draw(id);

    const amounts = await shares(id);
    expect(amounts).toHaveLength(5);
    expect(sum(amounts)).toBe(2500);
    expect(await policyOf(id)).toBe("timed_draw_v3");
    expect(await totals(id)).toMatchObject({
      claimed_count: 5,
      total_count: 5,
    });
    const taken = await won(people);
    expect(taken.filter((amount) => amount > 0)).toHaveLength(5);
    expect(sum(taken)).toBe(2500);
    expect(await lock(id)).toMatchObject({
      amount_minor: 2500,
      remaining_minor: 0,
      status: "spent",
    });

    const data = await proof(id);
    expect(data).toMatchObject({ version: 3, stage: "drawn" });
    // The money it opened with; the 加注 say the rest.
    expect(data.activity.money).toMatchObject({
      totalAmount: "10.00",
      count: 3,
    });
    expect(data.raises).toMatchObject([
      {
        seq: 1,
        kind: "amount",
        user: { id: helper.id },
        amountMinor: 500,
        shares: 0,
        claimedBefore: 0,
        totalBefore: 3,
      },
      { seq: 2, kind: "shares", amountMinor: 1000, shares: 2, totalBefore: 3 },
    ]);
    expect(data.raiseHash).toBe(hashOf(data.raises));
    expect(data.roster.hash).toBe(rosterHash(data.roster.entries));
    const seed = drawSeedV3({
      activityId: id,
      rosterHash: data.roster.hash ?? "",
      raiseHash: data.raiseHash ?? "",
      round: data.drand.round,
      randomness: data.drand.randomness ?? "",
    });
    expect(data.seed).toBe(seed);
    const plan = drawPlanV2({
      seed,
      registered: 7,
      money: { ...opening, totalAmount: "25.00", count: 5 },
    });
    expect(data.result).toEqual({
      picked: plan.picked,
      amounts: plan.amounts,
      winners: plan.winners,
    });
    expect(amounts).toEqual(plan.amounts);
    // Its fixed row: v2's, with the 加注指纹 nobody can change.
    expect(
      await env.DB.prepare(
        "SELECT version,raise_hash,raise_count FROM activity_random_proofs WHERE activity_id=?",
      )
        .bind(id)
        .first(),
    ).toEqual({ version: 2, raise_hash: data.raiseHash, raise_count: 2 });
    for (const change of ["raise_hash=NULL", "raise_count=1"])
      await expect(
        env.DB.prepare(
          `UPDATE activity_random_proofs SET ${change} WHERE activity_id=?`,
        )
          .bind(id)
          .run(),
      ).rejects.toThrow("immutable_random_proof");
  });

  it("shows its 加注 as they come, their 加注指纹 once it closes", async () => {
    drandTime.now = () => Date.now();
    const { id } = await raised(MONEY.draw("10.00", 3), [POOL]);
    await signUp(id, 2);
    const open = await proof(id);
    expect(open).toMatchObject({
      version: 3,
      stage: "registering",
      raises: [{ seq: 1, amountMinor: 500 }],
      raiseHash: null,
      seed: null,
    });
    await draw(id);
    const closed = await proof(id);
    expect(closed).toMatchObject({ stage: "waiting", seed: null });
    expect(closed.raiseHash).toBe(hashOf(closed.raises));
    expect(
      (await getPublicActivity(bindings, id)).drawProof as DrawProof,
    ).toMatchObject({ kind: "draw", rosterHash: closed.roster.hash });
  });

  it("模糊: how much only once it closes, for its author too", async () => {
    const { id } = await opened(author, MONEY.draw("10.00", 3), {
      quantityVisibility: "fuzzy",
      allowRaise: undefined,
    });
    expect((await raise(author, id, PLACES)).status).toBe(200);
    await signUp(id, 1);
    const open = await proof(id);
    expect(open).toMatchObject({ version: 3, raiseHash: null });
    expect(open.raises).toEqual([
      {
        id: expect.any(String),
        seq: 1,
        kind: "shares",
        at: expect.any(Number),
        user: expect.objectContaining({ id: author.id }),
      },
    ]);
    await draw(id);
    const drawn = await proof(id);
    expect(drawn.raises).toMatchObject([{ amountMinor: 1000, shares: 2 }]);
    expect(drawn.raiseHash).toBe(hashOf(drawn.raises));
  });

  it("with more 名额 than may sign up: the winners take it all, or the rest goes back to its author", async () => {
    for (const distributeFullPool of [true, false]) {
      const before = (await account(author)).availableMinor;
      const { id } = await raised(
        MONEY.draw("4.00", 2, { participantLimit: 2, distributeFullPool }),
        [{ kind: "shares", count: 2, amount: "6.00" }],
      );
      // The last one the 报名上限 takes closes it.
      const people = await signUp(id, 2);
      await refreshActivityLifecycle(bindings, id);
      const amounts = await shares(id);
      expect(amounts).toHaveLength(distributeFullPool ? 2 : 4);
      expect(sum(amounts)).toBe(1000);
      const taken = sum(await won(people));
      if (distributeFullPool) expect(taken).toBe(1000);
      else expect(taken).toBeLessThan(1000);
      expect((await account(author)).availableMinor).toBe(
        before - 400 + (1000 - taken),
      );
      expect((await account(author)).unclaimedMinor).toBe(0);
    }
  });

  it("gives back what nobody won, what others added too: nobody signed up, or fewer than its 名额", async () => {
    for (const [registered, distributeFullPool] of [
      [0, true],
      [1, false],
      [1, true],
    ] as const) {
      const before = (await account(author)).availableMinor;
      const { id } = await raised(
        MONEY.draw("3.00", 3, { distributeFullPool }),
        [
          { kind: "amount", amount: "2.00" },
          { kind: "shares", count: 1, amount: "2.00" },
        ],
      );
      const people = await signUp(id, registered);
      await draw(id);
      const taken = sum(await won(people));
      if (registered === 0) expect(taken).toBe(0);
      else if (distributeFullPool) expect(taken).toBe(700);
      else expect(taken).toBeGreaterThan(0);
      expect((await account(author)).availableMinor).toBe(
        before - 300 + (700 - taken),
      );
      expect(await lock(id)).toMatchObject({
        amount_minor: 700,
        status: taken === 700 ? "spent" : "released",
      });
      const data = await proof(id);
      expect(data).toMatchObject({ version: 3, stage: "drawn" });
      expect(data.result?.winners).toHaveLength(registered);
    }
  });

  it("cannot be drawn by code that knows no 加注; it waits for code that does", async () => {
    const { id } = await raised(MONEY.draw("10.00", 3), [POOL]);
    await signUp(id, 2);
    await passDeadline(id);
    await closeDueDraw(bindings, id);
    const closedAt = await env.DB.prepare(
      "SELECT draw_closed_at FROM activities WHERE id=?",
    )
      .bind(id)
      .first<number>("draw_closed_at");
    const { drand } = await proof(id);
    expect(closedAt).toBeLessThan(Date.parse(drand.roundAt));
    // Its proof row without the 加注指纹, its plan as v2's.
    await expect(
      env.DB.prepare(`INSERT INTO activity_random_proofs(activity_id,kind,version,round,round_at,roster_hash,roster_count,created_at)
        VALUES (?,'draw',2,?,?,?,2,0)`)
        .bind(id, drand.round, Date.parse(drand.roundAt), "a".repeat(64))
        .run(),
    ).rejects.toThrow("invalid_random_proof");
    for (const policy of ["timed_draw_v2", "timed_draw_v1"])
      await expect(
        env.DB.prepare(
          "INSERT INTO activity_draw_plans(activity_id,participant_count,payload,created_at) VALUES (?,2,?,0)",
        )
          .bind(id, JSON.stringify({ policy, inventory: [], winners: [] }))
          .run(),
      ).rejects.toThrow("invalid_draw_plan");
    expect(await saveDrawPlan(bindings, id)).not.toBeNull();
    await refreshActivityLifecycle(bindings, id);
    expect(await policyOf(id)).toBe("timed_draw_v3");
    expect(sum(await shares(id))).toBe(1500);
  });
});

describe("a 限时开奖 nobody raised", () => {
  it("is drawn and proved as v2, with no word of 加注", async () => {
    const money = MONEY.draw("10.00", 3) as TimedDrawMoney;
    const { id } = await opened(author, money);
    await signUp(id, 5);
    await draw(id);
    const data = await proof(id);
    expect(data.version).toBe(2);
    expect(data).not.toHaveProperty("raises");
    expect(data).not.toHaveProperty("raiseHash");
    const seed = drawSeed({
      activityId: id,
      rosterHash: data.roster.hash ?? "",
      round: data.drand.round,
      randomness: data.drand.randomness ?? "",
    });
    expect(data.seed).toBe(seed);
    const { picked, amounts, winners } = drawPlanV2({
      seed,
      registered: 5,
      money,
    });
    expect(data.result).toEqual({ picked, amounts, winners });
    expect(await policyOf(id)).toBe("timed_draw_v2");
    expect(
      await env.DB.prepare(
        "SELECT raise_hash,raise_count FROM activity_random_proofs WHERE activity_id=?",
      )
        .bind(id)
        .first(),
    ).toEqual({ raise_hash: null, raise_count: null });
  });
});
