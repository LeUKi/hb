// 商户密钥失效's 私信 (docs/notification-design.md §3.1): a merchant's key is
// refused while claims wait on it. Its owner hears once, with the merchant,
// the 红包 and where to put a new key; again only once a key has passed and
// one fails after it.
import { env } from "cloudflare:test";
import { emptyActivityInput } from "@hb/contracts";
import { eq } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { passwordAssociatedData } from "../src/activities/storage";
import { createDb } from "../src/db/client";
import {
  activities,
  activityPasswords,
  claims,
  merchantCredentials,
  merchants,
  paymentTasks,
  rewardInventory,
  users,
} from "../src/db/schema";
import type { ApiBindings } from "../src/env";
import type { AdapterResult, PaymentAdapter } from "../src/payments/adapter";
import { claimPaymentParameterDigest } from "../src/payments/policy";
import {
  REFUSED_KEY_QUERIES,
  sweepRefusedKeys,
} from "../src/payments/refused-keys";
import { runMerchantCycle } from "../src/payments/scheduler";
import { encryptString } from "../src/security/crypto";
import { resetMerchantHistory } from "./reset-merchant-history";

let now: number;
const realFetch = globalThis.fetch;
const bindings = {
  ...env,
  APP_ENV: "production",
  LDC_NETWORK_MODE: "live",
  APP_ORIGIN: "https://hb.example.com",
} as ApiBindings;

beforeEach(async () => {
  await resetMerchantHistory(env.DB);
  vi.restoreAllMocks();
  now = Date.now();
  vi.spyOn(Date, "now").mockImplementation(() => now);
  vi.spyOn(console, "info").mockImplementation(() => {});
  vi.spyOn(globalThis, "fetch").mockImplementation((input, init) => {
    const url = input instanceof Request ? input.url : String(input);
    if (/linux\.do/u.test(url)) throw new Error(`No upstream in tests: ${url}`);
    return realFetch(input, init);
  });
  await env.DB.batch(
    [
      "notifications",
      "payment_outbox",
      "payment_attempts",
      "payment_tasks",
      "claims",
      "activity_passwords",
      "reward_inventory",
      "activities",
      "merchant_credentials",
      "merchants",
      "users",
    ].map((table) => env.DB.prepare(`DELETE FROM ${table}`)),
  );
  await env.DB.prepare(
    "UPDATE platform_controls SET version=version+1,allow_real_send=1,updated_at=? WHERE id='global'",
  )
    .bind(now)
    .run();
});
afterEach(() => vi.restoreAllMocks());

let people = 0;
async function person() {
  const id = crypto.randomUUID();
  people += 1;
  await createDb(env.DB)
    .insert(users)
    .values({
      id,
      externalId: String(1000 + people),
      username: `key_${people}`,
      displayName: "本地隔离用户",
      createdAt: new Date(now),
      updatedAt: new Date(now),
    });
  return id;
}

async function key(merchantId: string, version: number) {
  await createDb(env.DB)
    .insert(merchantCredentials)
    .values({
      id: crypto.randomUUID(),
      merchantId,
      version,
      ciphertext: await encryptString(
        "isolated-test-secret",
        env,
        `merchant:${merchantId}:credential:${version}`,
      ),
      verificationStatus: "passed",
      verificationCheckedAt: now - 1,
      createdAt: now - 1,
    });
}

/** One 红包 of the merchant's with this many claims, each a payment to send. */
async function hongbao(
  merchant: { id: string; clientId: string; owner: string },
  title: string,
  count: number,
) {
  const db = createDb(env.DB);
  const activityId = crypto.randomUUID();
  await db.insert(activities).values({
    id: activityId,
    authorId: merchant.owner,
    creationRequestId: crypto.randomUUID(),
    creationDigest: "test",
    title,
    merchantId: merchant.id,
    paymentMode: "real",
    rewardType: "ldc",
    forceDedicated: false,
    allocation: "sequential",
    config: JSON.stringify({
      ...emptyActivityInput(),
      rewardType: "ldc",
      merchantId: merchant.id,
      money: { mode: "fixed", totalAmount: "1.00", count: 10 },
    }),
    totalCount: 10,
    claimedCount: count,
    createdAt: now - 100,
    updatedAt: now - 1,
    openedAt: now - 50,
    deadline: now + 30 * 86_400_000,
  });
  const passwordId = crypto.randomUUID();
  await db.insert(activityPasswords).values({
    id: passwordId,
    activityId,
    digest: "test",
    ciphertext: await encryptString(
      "测试口令一二",
      env,
      passwordAssociatedData(activityId, passwordId),
    ),
    position: 0,
    createdAt: now,
  });
  const tasks: string[] = [];
  for (let index = 0; index < count; index += 1) {
    const inventoryId = crypto.randomUUID(),
      claimId = crypto.randomUUID();
    await db.insert(rewardInventory).values({
      id: inventoryId,
      activityId,
      position: index,
      kind: "ldc",
      amountMinor: 10,
      createdAt: now,
    });
    const claimant = await person();
    await db.insert(claims).values({
      id: claimId,
      activityId,
      userId: claimant,
      inventoryId,
      passwordId,
      claimedAt: now + index,
    });
    const frozen = {
      id: crypto.randomUUID(),
      source: "claim" as const,
      claimId,
      acceptanceId: null,
      merchantId: merchant.id,
      clientId: merchant.clientId,
      businessNo: `hb.lafi.sh_${claimId.replaceAll("-", "")}`,
      recipientId: String(1000 + people),
      recipientUsername: `key_${people}`,
      amountMinor: 10,
      mode: "real" as const,
      recoveryPolicy: "claim_same_order_v1" as const,
    };
    await db.insert(paymentTasks).values({
      ...frozen,
      parameterDigest: await claimPaymentParameterDigest(frozen),
      status: "pending",
      nextRunAt: 0,
      createdAt: now - 10 + index,
      updatedAt: now - 1,
    });
    tasks.push(frozen.id);
  }
  return { activityId, tasks };
}

async function merchant(kind: "author" | "platform" = "author") {
  const owner = await person();
  const id = crypto.randomUUID(),
    clientId = `key_${crypto.randomUUID()}`;
  await createDb(env.DB).insert(merchants).values({
    id,
    authorId: owner,
    kind,
    clientId,
    mode: "real",
    label: "周末发红包",
    requestId: crypto.randomUUID(),
    requestDigest: "test",
    createdAt: now,
    updatedAt: now,
  });
  await key(id, 1);
  return { id, clientId, owner };
}

async function set(
  merchantId: string,
  version: number,
  status: "passed" | "rejected" | "checking" | "unavailable",
) {
  await env.DB.prepare(
    "UPDATE merchant_credentials SET verification_status=?,verification_checked_at=? WHERE merchant_id=? AND version=?",
  )
    .bind(status, now, merchantId, version)
    .run();
}

/** Credit's answer to a key it does not take. */
const refused: AdapterResult = {
  kind: "waiting",
  reason: "credentials",
  httpStatus: 401,
  noOrderEvidence: "protocol_rejection_v1",
};
async function cycle(
  merchantId: string,
  send: AdapterResult,
  query: AdapterResult = { kind: "not_found" },
) {
  const adapter: PaymentAdapter = {
    mode: "real",
    send: vi.fn(async () => send),
    query: vi.fn(async () => query),
  };
  return runMerchantCycle(bindings, merchantId, {
    adapterFactory: () => adapter,
  });
}

async function told() {
  return (
    await env.DB.prepare(
      "SELECT user_id AS userId, kind, subject, body FROM notifications ORDER BY created_at, id",
    ).all<{ userId: string; kind: string; subject: string; body: string }>()
  ).results;
}
/** A notice's words, wherever its lines break. */
const said = (text: string) => text.replace(/\s+/gu, "");

describe("a merchant whose key is refused", () => {
  it("tells its owner which merchant, which 红包 and where to change it, once", async () => {
    const m = await merchant();
    await hongbao(m, "周五摸鱼", 2);
    await hongbao(m, "早安红包", 1);
    await sweepRefusedKeys(bindings);
    expect(await told()).toEqual([]);

    // The first send is turned down for the key, and looked up a moment
    // later: no order. The sweep comes after both.
    await cycle(m.id, refused);
    now += 10_000;
    await cycle(m.id, refused);
    const looked = await env.DB.prepare(
      "SELECT status, send_block_reason AS block, unknown_outcome AS unknown FROM payment_tasks WHERE attempt_count>0",
    ).all();
    expect(looked.results).toEqual([
      { status: "reconciling", block: "credentials", unknown: 0 },
    ]);
    await sweepRefusedKeys(bindings);
    const [notice, ...rest] = await told();
    expect(rest).toEqual([]);
    expect(notice).toMatchObject({
      userId: m.owner,
      kind: "payout_key",
      subject: "红包站：奖励发放暂停：商户密钥失效",
    });
    expect(said(notice?.body ?? "")).toContain(
      said(
        "你的 LDC 商户“周末发红包”的密钥没有通过 Credit 站的检查，《周五摸鱼》《早安红包》有 3 笔奖励（共 0.30 LDC）暂未发放。",
      ),
    );
    expect(notice?.body).toContain(`https://hb.example.com/merchant/${m.id}`);
    expect(notice?.body).toContain("https://hb.example.com/notifications");

    // It goes on failing, is checked again, and another bad key is put in.
    for (const status of ["checking", "unavailable", "rejected"] as const) {
      now += 60_000;
      await set(m.id, 1, status);
      await sweepRefusedKeys(bindings);
    }
    await key(m.id, 2);
    await set(m.id, 2, "rejected");
    await env.DB.prepare("UPDATE merchants SET credential_version=2 WHERE id=?")
      .bind(m.id)
      .run();
    await sweepRefusedKeys(bindings);
    expect(await told()).toHaveLength(1);
  });

  it("tells again only when a key has passed and one fails after it", async () => {
    const m = await merchant();
    await hongbao(m, "周五摸鱼", 1);
    await set(m.id, 1, "rejected");
    await sweepRefusedKeys(bindings);
    expect(await told()).toHaveLength(1);

    now += 60_000;
    await set(m.id, 1, "passed");
    await sweepRefusedKeys(bindings);
    await sweepRefusedKeys(bindings);
    expect(await told()).toHaveLength(1);

    now += 60_000;
    await set(m.id, 1, "rejected");
    await sweepRefusedKeys(bindings);
    await sweepRefusedKeys(bindings);
    expect(await told()).toHaveLength(2);
  });

  it("says nothing while no payment is held up by it", async () => {
    const m = await merchant();
    const { tasks } = await hongbao(m, "周五摸鱼", 1);
    await set(m.id, 1, "rejected");
    // Sent, and being looked up: it may have been paid.
    await env.DB.prepare(
      "UPDATE payment_tasks SET status='reconciling',unknown_outcome=1 WHERE id=?",
    )
      .bind(tasks[0] ?? "")
      .run();
    await sweepRefusedKeys(bindings);
    expect(await told()).toEqual([]);

    // Someone claims later: told then.
    await hongbao(m, "早安红包", 1);
    await sweepRefusedKeys(bindings);
    const [notice] = await told();
    expect(said(notice?.body ?? "")).toContain(
      said("《早安红包》有 1 笔奖励（共 0.10 LDC）暂未发放"),
    );
  });

  for (const reason of ["funds", "quota"] as const)
    it(`counts one stopped for ${reason} before, whose lookup finds the key refused`, async () => {
      const m = await merchant();
      await hongbao(m, "周五摸鱼", 1);
      await cycle(m.id, {
        kind: "waiting",
        reason,
        httpStatus: 400,
        noOrderEvidence: "protocol_rejection_v1",
      });
      await sweepRefusedKeys(bindings);
      expect(await told()).toEqual([]);

      // Its key is reset at Credit meanwhile; the lookup before the next
      // send is what hears of it.
      now += 2 * 86_400_000;
      await cycle(m.id, refused, {
        kind: "unknown",
        reason: "credentials",
        httpStatus: 400,
      });
      const looked = await env.DB.prepare(
        "SELECT status, send_block_reason AS block, unknown_outcome AS unknown FROM payment_tasks",
      ).all();
      expect(looked.results).toEqual([
        { status: "reconciling", block: reason, unknown: 0 },
      ]);
      await sweepRefusedKeys(bindings);
      const [notice] = await told();
      expect(notice?.kind).toBe("payout_key");
      expect(said(notice?.body ?? "")).toContain(
        said("《周五摸鱼》有 1 笔奖励（共 0.10 LDC）暂未发放"),
      );
    });

  it("names three 红包 and counts the rest", async () => {
    const m = await merchant();
    for (const [title, count] of [
      ["一号", 1],
      ["二号", 4],
      ["三号", 3],
      ["四号", 2],
    ] as const)
      await hongbao(m, title, count);
    await set(m.id, 1, "rejected");
    await sweepRefusedKeys(bindings);
    const [notice] = await told();
    expect(said(notice?.body ?? "")).toContain(
      said(
        "《二号》《三号》《四号》等 4 个红包有 10 笔奖励（共 1.00 LDC）暂未发放",
      ),
    );
  });

  it("leaves the 🐟额 app to the 站长", async () => {
    const m = await merchant("platform");
    await hongbao(m, "周五摸鱼", 1);
    await set(m.id, 1, "rejected");
    await sweepRefusedKeys(bindings);
    expect(await told()).toEqual([]);
  });

  it("does not touch the payments or the key", async () => {
    const m = await merchant();
    const { tasks } = await hongbao(m, "周五摸鱼", 1);
    await set(m.id, 1, "rejected");
    const read = () =>
      Promise.all([
        createDb(env.DB)
          .select()
          .from(paymentTasks)
          .where(eq(paymentTasks.id, tasks[0] ?? "")),
        createDb(env.DB)
          .select()
          .from(merchantCredentials)
          .where(eq(merchantCredentials.merchantId, m.id)),
        createDb(env.DB).select().from(merchants).where(eq(merchants.id, m.id)),
      ]);
    const before = await read();
    await sweepRefusedKeys(bindings);
    expect(await told()).toHaveLength(1);
    expect(await read()).toEqual(before);
  });

  it("reads only the payments in line, by their index", async () => {
    const m = await merchant();
    await hongbao(m, "周五摸鱼", 1);
    await set(m.id, 1, "rejected");
    const asked: string[] = [];
    await sweepRefusedKeys({
      ...bindings,
      DB: {
        prepare: (sql: string) => {
          asked.push(sql);
          return env.DB.prepare(sql);
        },
      } as unknown as D1Database,
    });
    expect(await told()).toHaveLength(1);
    const reads = asked.filter((sql) => !sql.includes("INSERT INTO"));
    expect(reads).toHaveLength(3);
    expect(reads).toEqual(
      expect.arrayContaining(Object.values(REFUSED_KEY_QUERIES)),
    );
    for (const sql of reads) {
      const { results } = await env.DB.prepare(`EXPLAIN QUERY PLAN ${sql}`)
        .bind(...(sql.includes("m.id=?") ? [m.id] : []))
        .all<{ detail: string }>();
      for (const { detail } of results) {
        // A merchant's finished payments are never walked.
        if (/^(SCAN|SEARCH) [pt] /u.test(detail))
          expect(detail).toContain("payment_tasks_merchant_active_order_idx");
        else if (detail.startsWith("SCAN"))
          expect(detail).toMatch(/^SCAN q\b/u);
      }
    }
  });
});
