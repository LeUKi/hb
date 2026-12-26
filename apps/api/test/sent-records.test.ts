import { env } from "cloudflare:test";
import {
  type ActivityEndReason,
  type ActivityInput,
  emptyActivityInput,
} from "@hb/contracts";
import { beforeEach, describe, expect, it } from "vitest";
import {
  createActivity,
  getPublicActivity,
  listActivities,
  openActivity,
} from "../src/activities/service";
import { createMerchant } from "../src/payments/merchants";
import {
  type Actor,
  actor,
  bindings,
  check,
  coded,
  give,
  judgeSettings,
  plus,
  settings,
} from "./code-fixtures";

// 我发的 (redesign 07 §3): what each row says of its own 红包.

const HOUR = 3_600_000;
let author: Actor;
let merchantId: string;

beforeEach(async () => {
  author = await actor();
  merchantId = (
    await createMerchant(bindings, author.id, {
      requestId: crypto.randomUUID(),
      clientId: `sent_${crypto.randomUUID().replaceAll("-", "")}`,
      label: "本地模拟",
      secret: "virtual-only-secret",
    })
  ).id;
});

async function create(extra: Partial<ActivityInput> = {}, open = true) {
  const { rewardType: _t, ...base } = emptyActivityInput();
  const saved = await createActivity(bindings, author.id, {
    requestId: crypto.randomUUID(),
    activity: {
      ...base,
      title: "红包",
      rewardType: "ldc",
      merchantId,
      passwords: ["FirstPassword"],
      money: { mode: "fixed", totalAmount: "2.00", count: 2 },
      ...extra,
    } as ActivityInput,
  });
  return open
    ? openActivity(bindings, saved.id, author.id, saved.version)
    : saved;
}
const change = (id: string, columns: Record<string, string | number | null>) =>
  env.DB.prepare(
    `UPDATE activities SET ${Object.keys(columns)
      .map((name) => `${name}=?`)
      .join(",")} WHERE id=?`,
  )
    .bind(...Object.values(columns), id)
    .run();
const rowOf = async (id: string) =>
  (await listActivities(bindings, author.id)).items.find(
    (item) => item.id === id,
  );

describe("how a 红包 ended", () => {
  it("is told as it was stored, to its sender's list and to its page", async () => {
    const opened = await create();
    expect(await rowOf(opened.id)).not.toHaveProperty("endReason");
    const reasons: ActivityEndReason[] = [
      "exhausted",
      "expired",
      "manual",
      "judge",
      "stopped",
      "funds",
      "points",
    ];
    for (const endReason of reasons) {
      await change(opened.id, {
        ended_at: Date.now() - HOUR,
        end_reason: endReason,
      });
      expect(await rowOf(opened.id)).toMatchObject({
        status: "ended",
        endReason,
      });
      expect(await getPublicActivity(bindings, opened.id)).toMatchObject({
        endReason,
      });
    }
  });

  it("says 结算中 of a 代码判定 on protocol 5 until everyone is settled", async () => {
    const GAME = `export function judge(s) { return { add: Number(s.input) || 0 }; } // ${crypto.randomUUID()}`;
    const TESTS = JSON.stringify({
      tests: [{ name: "加", input: "10", expect: { pending: 10 } }],
    });
    await settings({ hongbao_enabled: 1 });
    await judgeSettings({ enabled: 1 });
    await plus(author);
    await give(await actor(), author, "5.00");
    expect((await check(author, GAME, TESTS)).body.check).toMatchObject({
      passed: true,
      protocol: 5,
    });
    const opened = await create(coded({}, { code: GAME, tests: TESTS }));
    expect(await rowOf(opened.id)).toMatchObject({ poolLeft: "1.00" });
    expect(await rowOf(opened.id)).not.toHaveProperty("settling");
    await change(opened.id, { ended_at: Date.now(), end_reason: "manual" });
    expect(await rowOf(opened.id)).toMatchObject({
      endReason: "manual",
      settling: true,
    });
    await env.DB.prepare(
      "UPDATE activity_code SET settled_at=? WHERE activity_id=?",
    )
      .bind(Date.now(), opened.id)
      .run();
    expect(await rowOf(opened.id)).not.toHaveProperty("settling");
  });
});
