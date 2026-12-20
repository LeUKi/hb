import { env } from "cloudflare:test";
import type { ActivityInput } from "@hb/contracts";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { submissionsOf } from "../../../kit/runtime/index.mjs";
import { claimActivity } from "../src/activities/claim-service";
import { hongbaoInfo } from "../src/activities/hongbao-info";
import { refreshActivityLifecycle } from "../src/activities/lifecycle";
import { checkRaise } from "../src/activities/raise-service";
import {
  createActivity,
  getPublicActivity,
  openActivity,
  updateActivity,
} from "../src/activities/service";
import { judgeRecords } from "../src/judge/records";
import { advanceAttemptCooldown } from "./advance-attempt-cooldown";
import {
  type Actor,
  actor,
  check,
  coded,
  give,
  judgeSettings,
  plus,
  rejects,
} from "./code-fixtures";
import {
  account,
  bindings,
  lock,
  passDeadline,
  raise,
  shares,
  switches,
  totals,
} from "./raise-fixtures";

// 加注 on 代码判定 (docs/raise-design.md §10): only where its 判定器
// declares meta.raise, only money, and every judgment from then on counts
// by the larger pool.

const game = (meta: string) => `export const meta = { name: "攒钱", ${meta} };
export function judge(s) {
  const [verb, arg] = s.input.split(" ");
  if (verb === "add") return { add: Number(arg) };
  if (verb === "cash") return { settle: true };
  if (verb === "boom") throw new Error("炸了");
  return { message: [s.hongbao.total, s.hongbao.raised, s.hongbao.unclaimed].join("/") };
}`;
const RAISES = game("raise: true");
const TESTS = JSON.stringify({
  tests: [{ name: "加", input: "add 10", expect: { pending: 10 } }],
});

let admin: Actor;
let author: Actor;
let helper: Actor;

beforeEach(async () => {
  admin = await actor();
  author = await actor();
  helper = await actor();
  await switches();
  await judgeSettings({ enabled: 1 });
  await plus(author);
  await give(admin, author, "100.00");
  await give(admin, helper, "100.00");
});

async function input(
  code = RAISES,
  extra: Partial<ActivityInput> = {},
): Promise<ActivityInput> {
  const { body } = await check(author, code, TESTS, { name: "攒钱" });
  expect(body.check.passed).toBe(true);
  return {
    ...coded(
      { totalAmount: "10.00" },
      {
        code,
        tests: TESTS,
        judgeId: body.check.judge?.id,
        version: body.check.judge?.version,
      },
    ),
    allowRaise: true,
    ...extra,
  } as ActivityInput;
}

async function opened(code = RAISES, extra: Partial<ActivityInput> = {}) {
  const saved = await createActivity(bindings, author.id, {
    requestId: crypto.randomUUID(),
    activity: await input(code, extra),
  });
  return openActivity(bindings, saved.id, author.id, saved.version);
}

async function play(activityId: string, user: Actor, text: string) {
  const result = await claimActivity(bindings, activityId, user.id, {
    submissionId: crypto.randomUUID(),
    participationMode: "code",
    input: text,
  });
  await advanceAttemptCooldown(env.DB, user.id);
  return result as Record<string, unknown> & { message?: string };
}

const amount = (value = "5.00") => ({ kind: "amount" as const, amount: value });

describe("加注 on 代码判定", () => {
  it("grows the pool its code counts by, and says what of it came in", async () => {
    const { id } = await opened();
    expect((await play(id, author, "看")).message).toBe("1000/0/1000");
    expect(await getPublicActivity(bindings, id)).toMatchObject({
      raise: { on: true, count: 0, amount: "0.00" },
    });
    await play(id, helper, "add 200");
    const done = await raise(helper, id, amount());
    expect(done.status).toBe(200);
    expect(done.raise).toMatchObject({ kind: "amount", amount: "5.00" });
    expect(done.activity).toMatchObject({
      reward: { totalAmount: "15.00" },
      quantity: { mode: "pool", left: "13.00" },
      raise: { on: true, count: 1, people: 1, amount: "5.00" },
    });
    expect((await play(id, author, "看")).message).toBe("1500/500/1300");
    expect(await totals(id)).toMatchObject({
      total_count: 1500,
      raised_minor: 500,
      raised_shares: 0,
    });
    expect(await account(helper)).toMatchObject({ availableMinor: 9500 });
    expect(await account(author)).toMatchObject({
      availableMinor: 9000,
      lockedMinor: 1500,
    });
    expect(await hongbaoInfo(bindings, id)).toMatchObject({
      pool: "15.00",
      raised: "5.00",
      unclaimed: "13.00",
      units: { pool: 1500, raised: 500, unclaimed: 1300 },
      raises: [
        {
          n: 1,
          username: expect.any(String),
          amount: "5.00",
          units: 500,
          at: expect.stringMatching(/^20\d\d-.*Z$/),
        },
      ],
    });
  });

  it("gives more than it opened with, and what nobody took back to its author", async () => {
    const { id } = await opened();
    await raise(author, id, amount("3.00"));
    await play(id, helper, "add 1200");
    expect(await play(id, helper, "cash")).toMatchObject({
      settled: { claim: { amount: "12.00" } },
    });
    expect(await shares(id)).toEqual([1200]);
    expect(await lock(id)).toMatchObject({
      amount_minor: 1300,
      remaining_minor: 100,
    });
    await raise(helper, id, amount("2.00"));
    expect(await lock(id)).toMatchObject({
      amount_minor: 1500,
      remaining_minor: 300,
    });
    await passDeadline(id);
    await refreshActivityLifecycle(bindings, id);
    expect(await account(author)).toMatchObject({
      availableMinor: 10000 - 1300 + 300,
      lockedMinor: 0,
    });
  });

  it("is replayed with each 加注 from the judgment it came before", async () => {
    const { id } = await opened();
    await play(id, helper, "看");
    await raise(helper, id, amount("1.00"));
    await raise(author, id, amount("2.00"));
    await play(id, helper, "add 100");
    await raise(helper, id, amount("4.00"));
    await play(id, helper, "看");
    const records = await judgeRecords(bindings, id, author.id);
    expect(records.hongbao.total).toBe(1000);
    expect(records.raises?.map((one) => one.amount)).toEqual([100, 200, 400]);
    expect(
      submissionsOf(records).map(({ hongbao }) => [
        hongbao.total,
        hongbao.raised,
        hongbao.unclaimed,
      ]),
    ).toEqual([
      [1000, 0, 1000],
      [1300, 300, 1300],
      [1700, 700, 1600],
    ]);
    expect(records.judgments.at(-1)?.verdict).toMatchObject({
      message: "1700/700/1600",
    });
  });

  it("is judged after a 加注 whatever the clock says", async () => {
    const { id } = await opened();
    await raise(helper, id, amount("1.00"));
    const at = await env.DB.prepare(
      "SELECT created_at FROM activity_raises WHERE activity_id=?",
    )
      .bind(id)
      .first<number>("created_at");
    const now = vi.spyOn(Date, "now").mockReturnValue(Number(at) - 5);
    try {
      await play(id, helper, "看");
    } finally {
      now.mockRestore();
    }
    const records = await judgeRecords(bindings, id, author.id);
    expect(submissionsOf(records)[0]?.hongbao.raised).toBe(100);
  });

  it("takes no 份, whoever asks", async () => {
    const { id } = await opened();
    const answer = await raise(author, id, {
      kind: "shares",
      amount: "1.00",
      count: 1,
    });
    expect(answer).toMatchObject({ status: 400, code: "INVALID_REQUEST" });
    expect(await totals(id)).toMatchObject({ raise_count: 0 });
  });

  it("takes none where its 判定器 does not declare it, its author's own too", async () => {
    const { id } = await opened(game(""), { allowRaise: false } as never);
    expect((await getPublicActivity(bindings, id)).raise).toBeUndefined();
    const answer = await raise(author, id, amount());
    expect(answer.code).toBe("RAISE_UNAVAILABLE");
    await rejects(
      checkRaise(bindings, id, author.id, {
        requestId: crypto.randomUUID(),
        ...amount(),
      }),
      "RAISE_UNAVAILABLE",
    );
  });

  it("takes none while its claims are paused", async () => {
    const { id } = await opened();
    for (let one = 0; one < 5; one += 1)
      await play(id, helper, "boom").catch(() => undefined);
    expect(
      await env.DB.prepare(
        "SELECT paused_at IS NOT NULL AS paused FROM activity_code WHERE activity_id=?",
      )
        .bind(id)
        .first("paused"),
    ).toBe(1);
    expect((await getPublicActivity(bindings, id)).raise).toBeUndefined();
    expect((await raise(helper, id, amount())).code).toBe("RAISE_PAUSED");
  });

  it("is for a 判定器 that declares it, when saved and when it is changed", async () => {
    const plain = await input(game(""));
    await rejects(
      createActivity(bindings, author.id, {
        requestId: crypto.randomUUID(),
        activity: plain,
      }),
      "JUDGE_NOT_FOR_RAISES",
    );
    const saved = await createActivity(bindings, author.id, {
      requestId: crypto.randomUUID(),
      activity: await input(),
    });
    await rejects(
      updateActivity(bindings, saved.id, author.id, {
        version: saved.version,
        activity: plain,
      }),
      "JUDGE_NOT_FOR_RAISES",
    );
    expect(
      await updateActivity(bindings, saved.id, author.id, {
        version: saved.version,
        activity: { ...plain, allowRaise: false } as ActivityInput,
      }),
    ).toMatchObject({ config: { allowRaise: false } });
  });
});
