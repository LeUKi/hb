import { env } from "cloudflare:test";
import {
  type ActivityEndReason,
  type ActivityInput,
  emptyActivityInput,
  PAYOUT_FUNDS_WAIT_MS,
} from "@hb/contracts";
import { beforeEach, describe, expect, it } from "vitest";
import { claimActivity } from "../src/activities/claim-service";
import { HELD_PAYMENTS_SQL } from "../src/activities/sent-states";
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

describe("the order", () => {
  it("is by when each opened, a draft by when it was made, 20 a page", async () => {
    const now = Date.now();
    // Written first, opened last; and a draft older than both.
    const written = await create({ title: "写了好几天才开" });
    const quick = await create({ title: "写完就开" });
    const draft = await create({ title: "草稿" }, false);
    await change(written.id, { created_at: now - 72 * HOUR, opened_at: now });
    await change(quick.id, {
      created_at: now - 5 * HOUR,
      opened_at: now - 5 * HOUR,
    });
    await change(draft.id, { created_at: now - 24 * HOUR });
    const titles = async (
      cursor?: string,
      status: "all" | "active" | "draft" = "all",
    ) => {
      const page = await listActivities(bindings, author.id, cursor, {
        status,
      });
      return { ...page, titles: page.items.map((item) => item.title) };
    };
    expect((await titles()).titles).toEqual([
      "写了好几天才开",
      "写完就开",
      "草稿",
    ]);
    expect((await titles(undefined, "active")).titles).toEqual([
      "写了好几天才开",
      "写完就开",
    ]);
    // 22 more, opened together an hour ago: the page's end falls in them.
    await env.DB.batch(
      Array.from({ length: 22 }, (_, index) =>
        env.DB.prepare(
          `INSERT INTO activities (id, author_id, creation_request_id, creation_digest, title, reward_type, force_dedicated, allocation, config, total_count, merchant_id, payment_mode, created_at, updated_at, opened_at, deadline)
          SELECT ?, author_id, ?, creation_digest, ?, reward_type, force_dedicated, allocation, config, total_count, merchant_id, payment_mode, ?, ?, ?, deadline FROM activities WHERE id=?`,
        ).bind(
          crypto.randomUUID(),
          crypto.randomUUID(),
          `同时开的 ${index}`,
          now - 90 * HOUR,
          now,
          now - HOUR,
          quick.id,
        ),
      ),
    );
    const first = await titles();
    expect(first.titles[0]).toBe("写了好几天才开");
    expect(first.titles).toHaveLength(20);
    expect(first.total).toBe(25);
    const second = await titles(first.nextCursor ?? "");
    expect(second.titles.slice(-2)).toEqual(["写完就开", "草稿"]);
    expect(second.nextCursor).toBeNull();
    expect(new Set([...first.titles, ...second.titles]).size).toBe(25);
    await expect(
      titles(first.nextCursor ?? "", "active"),
    ).rejects.toMatchObject({ message: "分页标识无效" });
  });
});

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
    // Its code failed five times running: claims wait (05 §13).
    await env.DB.prepare(
      "UPDATE activity_code SET paused_at=?,failures_in_row=5 WHERE activity_id=?",
    )
      .bind(Date.now(), opened.id)
      .run();
    expect(await rowOf(opened.id)).toMatchObject({
      status: "active",
      claimsPaused: "judge",
    });
    expect(await rowOf(opened.id)).not.toHaveProperty("claimsPausedByWake");
    await change(opened.id, { ended_at: Date.now(), end_reason: "manual" });
    expect(await rowOf(opened.id)).not.toHaveProperty("claimsPaused");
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

describe("what a running one waits for", () => {
  const merchant = (columns: Record<string, string | number | null>) =>
    env.DB.prepare(
      `UPDATE merchants SET ${Object.keys(columns)
        .map((name) => `${name}=?`)
        .join(",")} WHERE id=?`,
    )
      .bind(...Object.values(columns), merchantId)
      .run();
  async function take(activityId: string) {
    const user = await actor();
    const { claim } = (await claimActivity(bindings, activityId, user.id, {
      submissionId: crypto.randomUUID(),
      password: "FirstPassword",
    })) as { claim: { id: string } };
    return claim.id;
  }
  const payment = (
    claimId: string,
    columns: Record<string, string | number | null>,
  ) =>
    env.DB.prepare(
      `UPDATE payment_tasks SET ${Object.keys(columns)
        .map((name) => `${name}=?`)
        .join(",")} WHERE claim_id=?`,
    )
      .bind(...Object.values(columns), claimId)
      .run();

  it("is its merchant's balance, until when, and only while it runs", async () => {
    const opened = await create();
    const over = await create();
    await change(over.id, { ended_at: Date.now(), end_reason: "manual" });
    expect(await rowOf(opened.id)).not.toHaveProperty("fundsPaused");
    const since = Date.now() - HOUR;
    await merchant({ funds_wait_since: since });
    expect(await rowOf(opened.id)).toMatchObject({
      status: "active",
      fundsPaused: {
        stopAt: new Date(since + PAYOUT_FUNDS_WAIT_MS).toISOString(),
      },
    });
    expect(await rowOf(over.id)).not.toHaveProperty("fundsPaused");
    await merchant({ funds_wait_since: null });
    expect(await rowOf(opened.id)).not.toHaveProperty("fundsPaused");
  });

  it("counts the payments held up of each 红包: by the balance, the day's limit, a refusal or ten minutes", async () => {
    const one = await create({
      money: { mode: "fixed", totalAmount: "4.00", count: 4 },
    });
    const two = await create();
    const first = await take(one.id);
    const second = await take(one.id);
    await take(two.id);
    const held = async () => [
      (await rowOf(one.id))?.openPayments,
      (await rowOf(two.id))?.openPayments,
    ];
    // On their way, a moment ago: nothing to say.
    expect(await held()).toEqual([undefined, undefined]);
    await payment(first, { status: "waiting", reason: "credentials" });
    expect(await held()).toEqual([1, undefined]);
    await payment(second, { created_at: Date.now() - 11 * 60_000 });
    expect(await held()).toEqual([2, undefined]);
    // Through, or over: neither is open.
    await payment(first, { status: "confirmed", confirmed_at: Date.now() });
    await payment(second, { status: "failed" });
    expect(await held()).toEqual([undefined, undefined]);
    await merchant({ funds_wait_since: Date.now() });
    expect(await held()).toEqual([undefined, 1]);
    // The day's limit refused a payment of this size: this one waits too.
    await merchant({
      funds_wait_since: null,
      quota_until: Date.now() + HOUR,
      quota_below: 100,
      quota_refusals: 1,
    });
    expect(await held()).toEqual([undefined, 1]);
    await merchant({ quota_below: 200 });
    expect(await held()).toEqual([undefined, undefined]);
  });

  it("finds the held payments from the author's own merchants, not every claim", async () => {
    const plan = await env.DB.prepare(
      `EXPLAIN QUERY PLAN ${HELD_PAYMENTS_SQL(Date.now())}`,
    )
      .bind(author.id, Date.now())
      .all<{ detail: string }>();
    const details = plan.results.map((row) => row.detail).join("\n");
    expect(details).not.toContain("SCAN");
    expect(details).toContain("payment_tasks_merchant_open_client_idx");
    expect(details).toMatch(/SEARCH c USING .*\(id=\?\)/);
  });
});
