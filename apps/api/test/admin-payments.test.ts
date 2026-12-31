import { env } from "cloudflare:test";
import {
  type AdminMerchantDetailResponse,
  type AdminMerchantList,
  type AdminPaymentDetailResponse,
  type AdminPaymentList,
  adminDayOf,
  adminWaitingCounts,
  PAYOUT_FUNDS_WAIT_MS,
  QUOTA_MORE_TRIES,
} from "@hb/contracts";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { merchantStates, paymentHold } from "../src/admin/merchant-stops";
import { overview } from "../src/admin/overview";
import { listPayments } from "../src/admin/payments";
import { adminWaiting } from "../src/admin/waiting";
import { app } from "../src/app";
import { createDb } from "../src/db/client";
import { sessions, users } from "../src/db/schema";
import type { ApiBindings } from "../src/env";
import { sha256Hex } from "../src/security/crypto";

// 网站管理 · 付款 (redesign/07 §10): the filters its links use, the search by
// what was typed, why each payment waits, and 商户.

const origin = "https://hb.example.com";
const hour = 3_600_000;
const bindings = {
  ...env,
  APP_ORIGIN: origin,
  APP_ENV: "production",
  LDC_NETWORK_MODE: "live",
} satisfies ApiBindings;

const run = (sql: string, ...values: (string | number | null)[]) =>
  env.DB.prepare(sql)
    .bind(...values)
    .run();
const hex = (id: string) => id.replaceAll("-", "");

let count = 0;
async function person(name = "person") {
  const id = crypto.randomUUID();
  const externalId = String(70_000_000 + ++count * 7);
  const username = `${name}_${count}`;
  const now = new Date();
  await createDb(env.DB)
    .insert(users)
    .values({
      id,
      externalId,
      username,
      displayName: `${name} ${count}`,
      createdAt: now,
      updatedAt: now,
    });
  return { id, externalId, username };
}
type Person = Awaited<ReturnType<typeof person>>;

async function ask<T>(path: string, admin: Person): Promise<T> {
  const token = crypto.randomUUID();
  const now = new Date();
  await createDb(env.DB)
    .insert(sessions)
    .values({
      tokenHash: await sha256Hex(`hb.session-token.v1:${token}`),
      userId: admin.id,
      csrfToken: crypto.randomUUID(),
      createdAt: now,
      lastSeenAt: now,
      expiresAt: new Date(now.getTime() + 60_000),
    });
  const response = await app.request(
    `${origin}/api/admin/${path}`,
    { headers: { Cookie: `hb_session=${token}` } },
    { ...bindings, ADMIN_LINUX_DO_IDS: admin.externalId },
  );
  expect(response.status, path).toBe(200);
  return (await response.json()) as T;
}

async function hongbao(merchantId: string, authorId: string, now: number) {
  const activityId = crypto.randomUUID();
  await run(
    `INSERT INTO activities(id,author_id,creation_request_id,creation_digest,title,force_dedicated,
        participation_mode,join_square,allocation,config,total_count,claimed_count,registered_count,
        reward_type,payment_mode,merchant_id,created_at,updated_at,opened_at)
      VALUES (?,?,?,'digest','周末红包',0,'password',0,'sequential','{}',50,0,0,'ldc','real',?,?,?,?)`,
    activityId,
    authorId,
    activityId,
    merchantId,
    now - 8 * hour,
    now - 8 * hour,
    now - 8 * hour,
  );
  await run(
    "INSERT INTO activity_passwords(id,activity_id,digest,ciphertext,position,created_at) VALUES(?,?,?,'cipher',0,?)",
    `password-${activityId}`,
    activityId,
    `digest-${activityId}`,
    now - 8 * hour,
  );
  return activityId;
}

/** An author's app, and one 红包 paid from it. */
async function shop(author: Person, now: number) {
  const id = crypto.randomUUID();
  const clientId = `client-${id}`;
  await run(
    `INSERT INTO merchants(id,author_id,request_id,request_digest,client_id,label,mode,created_at,updated_at)
      VALUES (?,?,?,'digest',?,?,'real',?,?)`,
    id,
    author.id,
    id,
    clientId,
    `商户 ${author.username}`,
    now - 9 * hour,
    now - 9 * hour,
  );
  const activityId = await hongbao(id, author.id, now);
  return {
    id,
    clientId,
    activityId,
    authorId: author.id,
    paid: new Set<string>(),
  };
}
type Shop = Awaited<ReturnType<typeof shop>>;

type Extra = {
  status?: string;
  reason?: string | null;
  createdAt?: number;
  minor?: number;
  unknown?: boolean;
  sentAt?: number | null;
  block?: string | null;
  order?: string | null;
};
async function pay(from: Shop, to: Person, extra: Extra = {}) {
  const now = Date.now();
  const id = crypto.randomUUID();
  const claimId = crypto.randomUUID();
  const createdAt = extra.createdAt ?? now - 1000;
  const inventoryId = crypto.randomUUID();
  // One claim a person in a 红包: the next one is from another.
  const activityId = from.paid.has(to.id)
    ? await hongbao(from.id, from.authorId, now)
    : from.activityId;
  from.paid.add(to.id);
  const position = ++count;
  await run(
    "INSERT INTO reward_inventory(id,activity_id,position,kind,ciphertext,amount_minor,created_at) VALUES (?,?,?,'ldc',NULL,?,?)",
    inventoryId,
    activityId,
    position,
    extra.minor ?? 100,
    createdAt,
  );
  await run(
    "INSERT INTO claims(id,activity_id,user_id,inventory_id,password_id,claimed_at) VALUES (?,?,?,?,?,?)",
    claimId,
    activityId,
    to.id,
    inventoryId,
    `password-${activityId}`,
    createdAt,
  );
  const businessNo = `hb.lafi.sh_${hex(claimId)}`;
  await run(
    `INSERT INTO payment_tasks(id,claim_id,source,merchant_id,client_id,business_no,recipient_id,recipient_username,
        amount_minor,mode,status,reason,external_order_id,attempt_count,reconciliation_count,unknown_outcome,
        send_block_reason,next_run_at,created_at,updated_at,confirmed_at,recovery_policy,parameter_digest)
      VALUES (?,?,'claim',?,?,?,?,?,?,'real',?,?,?,0,0,?,?,?,?,?,?,'claim_same_order_v1',?)`,
    id,
    claimId,
    from.id,
    from.clientId,
    businessNo,
    to.externalId,
    to.username,
    extra.minor ?? 100,
    extra.status ?? "pending",
    extra.reason ?? null,
    extra.order ?? null,
    extra.unknown ? 1 : 0,
    extra.block ?? null,
    createdAt,
    createdAt,
    createdAt,
    extra.status === "confirmed" ? createdAt : null,
    "0".repeat(64),
  );
  // Never sent when it is written (payment_claim_policy_insert).
  if (extra.sentAt)
    await run(
      "UPDATE payment_tasks SET first_send_at=? WHERE id=?",
      extra.sentAt,
      id,
    );
  return { id, claimId, businessNo };
}

beforeEach(() => {
  vi.restoreAllMocks();
});

describe("付款 for the 站长", () => {
  it("finds what was typed by its shape, whole", async () => {
    const now = Date.now();
    const admin = await person("owner");
    const author = await person("author");
    const claimant = await person("Claimant");
    const other = await person("other");
    const from = await shop(author, now);
    const paid = await pay(from, claimant, {
      status: "confirmed",
      order: "724410000123",
    });
    await pay(from, other, { status: "confirmed" });
    const found = async (q: string) =>
      await ask<AdminPaymentList>(`payments?q=${encodeURIComponent(q)}`, admin);
    for (const q of [
      paid.id,
      paid.businessNo,
      paid.claimId,
      claimant.id,
      claimant.externalId,
      claimant.username.toLowerCase(),
      `@${claimant.username.toUpperCase()}`,
      "724410000123",
    ])
      expect(await found(q), q).toMatchObject({
        total: 1,
        items: [{ id: paid.id, recipientUserId: claimant.id }],
      });
    for (const q of [from.id, from.clientId, from.activityId])
      expect((await found(q)).total, q).toBe(2);
    // Half a name, another 红包's link, a number of nothing: none, and no
    // list of everything.
    for (const q of [
      claimant.username.slice(0, 5),
      `${origin}/activities/${crypto.randomUUID()}`,
      "724410000999",
      `hb.lafi.sh_${"0".repeat(32)}`,
    ])
      expect(await found(q), q).toMatchObject({ total: 0, items: [] });
  });

  it("has 要处理 as the tab counts it, 没发完, and 等了超过一小时 without 发放异常 or 结果不明", async () => {
    const now = Date.now();
    const admin = await person("owner");
    const from = await shop(await person("author"), now);
    const to = await person("claimant");
    const before = await adminWaiting(bindings);
    const stuck = await pay(from, to, {
      status: "reconciling",
      unknown: true,
      sentAt: now - 4 * hour,
      createdAt: now - 5 * hour,
    });
    const refused = await pay(from, to, {
      status: "attention",
      reason: "self_payment",
      block: "self_payment",
      createdAt: now - 4 * hour,
    });
    // Stopped with no reason kept: a NULL in the rule must not hide it.
    const silent = await pay(from, to, {
      status: "attention",
      createdAt: now - 3 * hour,
    });
    const queued = await pay(from, to, { createdAt: now - 2 * hour });
    const fresh = await pay(from, to, { createdAt: now - 60_000 });
    await pay(from, to, { status: "confirmed", createdAt: now - 6 * hour });
    const ids = async (query: string) => {
      const list = await ask<AdminPaymentList>(
        `payments?merchantId=${from.id}&${query}`,
        admin,
      );
      expect(list.total, query).toBe(list.items.length);
      return list.items.map((item) => item.id);
    };
    expect(await ids("anomaly=waiting")).toEqual([
      silent.id,
      refused.id,
      stuck.id,
    ]);
    expect(await ids("anomaly=stuck")).toEqual([stuck.id]);
    expect(await ids("anomaly=unknown")).toEqual([stuck.id]);
    expect(await ids("anomaly=overdue")).toEqual([queued.id]);
    expect(await ids("status=open")).toEqual([
      fresh.id,
      queued.id,
      silent.id,
      refused.id,
      stuck.id,
    ]);
    expect(await ids("status=open&sort=oldest")).toEqual([
      stuck.id,
      refused.id,
      silent.id,
      queued.id,
      fresh.id,
    ]);
    // Two filters that leave nothing in common.
    expect(await ids("status=confirmed&anomaly=stuck")).toEqual([]);
    // The tab's number and the list it opens are one rule.
    const { total } = await ask<AdminPaymentList>(
      "payments?anomaly=waiting",
      admin,
    );
    const counts = async (waiting: typeof before) =>
      adminWaitingCounts(waiting).payments;
    expect(total).toBe(await counts(await adminWaiting(bindings)));
    expect(total).toBe((await counts(before)) + 3);
    // And so are 概览's slow ones, and theirs.
    const slow = await ask<AdminPaymentList>("payments?anomaly=overdue", admin);
    const { reminders } = await overview(bindings);
    expect(slow.total).toBe(reminders.overdue.count);
  });

  it("does not call a payment slow while nobody knows whether it went out", async () => {
    const now = Date.now();
    const admin = await person("owner");
    const from = await shop(await person("author"), now);
    const to = await person("claimant");
    const overdue = async () => (await overview(bindings)).reminders.overdue;
    const listed = async (anomaly: string) =>
      (
        await ask<AdminPaymentList>(
          `payments?merchantId=${from.id}&anomaly=${anomaly}`,
          admin,
        )
      ).items.map((item) => item.id);
    const before = await overdue();
    // Not three hours yet: in 结果不明 only.
    const unknown = await pay(from, to, {
      status: "reconciling",
      unknown: true,
      sentAt: now - 2 * hour,
      createdAt: now - 2 * hour,
    });
    expect(await overdue()).toEqual(before);
    expect(await listed("overdue")).toEqual([]);
    expect(await listed("unknown")).toEqual([unknown.id]);

    // 从什么时候起 is the oldest of those it counts: both of these are older
    // than any other here.
    const older = await pay(from, to, {
      status: "reconciling",
      unknown: true,
      sentAt: now - 2 * hour,
      createdAt: now - 500 * hour,
    });
    const queued = await pay(from, to, { createdAt: now - 400 * hour });
    expect(await overdue()).toEqual({
      count: before.count + 1,
      since: now - 400 * hour,
    });
    expect(await listed("overdue")).toEqual([queued.id]);
    expect(await listed("unknown")).toEqual([unknown.id, older.id]);
  });

  it("pages from the oldest without a gap, and keeps to the days and the kind", async () => {
    const now = Date.now();
    const admin = await person("owner");
    const from = await shop(await person("author"), now);
    const to = await person("claimant");
    const made: string[] = [];
    // Two of each time, so an id settles it.
    for (let index = 0; index < 26; index++)
      made.push(
        (
          await pay(from, to, {
            status: "confirmed",
            createdAt: now - 100 * hour + Math.floor(index / 2) * 1000,
          })
        ).id,
      );
    const path = `payments?merchantId=${from.id}&sort=oldest`;
    const first = await ask<AdminPaymentList>(path, admin);
    const second = await ask<AdminPaymentList>(
      `${path}&cursor=${encodeURIComponent(first.nextCursor ?? "")}`,
      admin,
    );
    const ids = [...first.items, ...second.items].map((item) => item.id);
    expect(first.total).toBe(26);
    expect(second.nextCursor).toBeNull();
    expect(new Set(ids)).toEqual(new Set(made));
    expect(ids).toHaveLength(26);
    const day = adminDayOf(now - 100 * hour);
    const total = async (query: string) =>
      (
        await ask<AdminPaymentList>(
          `payments?merchantId=${from.id}&${query}`,
          admin,
        )
      ).total;
    expect(await total(`from=${day}`)).toBe(26);
    expect(await total(`to=${adminDayOf(now - 200 * hour)}`)).toBe(0);
    expect(await total("type=claim")).toBe(26);
    expect(await total("type=withdrawal")).toBe(0);
    expect(await total("type=conversion")).toBe(0);
  });

  it("says why each one waits, and which payment is in front of it", async () => {
    const now = Date.now();
    const admin = await person("owner");
    const to = await person("claimant");
    const holds = async (from: Shop) =>
      Object.fromEntries(
        (
          await ask<AdminPaymentList>(
            `payments?merchantId=${from.id}&status=open`,
            admin,
          )
        ).items.map((item) => [item.id, item.hold]),
      );
    const world = async () => shop(await person("author"), now);

    // The front one's result is not known: the others wait for it.
    const unknown = await world();
    const front = await pay(unknown, to, {
      status: "reconciling",
      unknown: true,
      sentAt: now - hour,
      createdAt: now - 2 * hour,
    });
    const behind = await pay(unknown, to, { createdAt: now - hour });
    const last = await pay(unknown, to);
    await run(
      "UPDATE merchants SET active_task_id=? WHERE id=?",
      front.id,
      unknown.id,
    );
    expect(await holds(unknown)).toEqual({
      [front.id]: { by: "unknown", paymentId: null, until: null },
      [behind.id]: { by: "unknown", paymentId: front.id, until: null },
      [last.id]: { by: "unknown", paymentId: front.id, until: null },
    });
    const detail = await ask<AdminPaymentDetailResponse>(
      `payments/${last.id}`,
      admin,
    );
    expect(detail.payment).toMatchObject({
      ahead: 2,
      recipientUserId: to.id,
      author: { displayName: expect.stringContaining("author") },
    });

    // Short of balance: until when it is retried.
    const short = await world();
    const waits = await pay(short, to, {
      status: "waiting",
      reason: "funds",
      createdAt: now - hour,
    });
    const next = await pay(short, to);
    const since = now - hour;
    await run(
      "UPDATE merchants SET funds_wait_since=? WHERE id=?",
      since,
      short.id,
    );
    const until = since + PAYOUT_FUNDS_WAIT_MS;
    expect(await holds(short)).toEqual({
      [waits.id]: { by: "funds", paymentId: null, until },
      [next.id]: { by: "funds", paymentId: waits.id, until },
    });
    // One that may have gone out, and one going out now, wait for no
    // balance: the first is looked up, and never ended for want of it.
    const sent = await pay(short, to, {
      status: "reconciling",
      reason: "timeout",
      unknown: true,
      sentAt: now - 60_000,
    });
    const going = await pay(short, to, { status: "sending" });
    // Sent again by its claimant: looked up first, but still to be sent.
    const again = await pay(short, to, {
      status: "reconciling",
      reason: "resend",
    });
    const waiting = await holds(short);
    expect(waiting[sent.id]).toBeUndefined();
    expect(waiting[going.id]).toBeUndefined();
    expect(waiting[again.id]).toEqual({
      by: "funds",
      paymentId: waits.id,
      until,
    });

    // The day's limit keeps back only what it is too small for.
    const spent = await world();
    const large = await pay(spent, to, {
      minor: 50_000,
      createdAt: now - hour,
    });
    const small = await pay(spent, to, { minor: 100 });
    const midnight = now + 5 * hour;
    await run(
      "UPDATE merchants SET quota_until=?,quota_below=? WHERE id=?",
      midnight,
      10_000,
      spent.id,
    );
    const held = await holds(spent);
    expect(held[large.id]).toEqual({
      by: "quota",
      paymentId: null,
      until: midnight,
    });
    // Real payments are off here. On, it goes out of turn: it is not said to
    // be behind the large one.
    expect(held[small.id]?.by).toBe("off");
    const state = (await merchantStates(env, [spent.id])).get(spent.id);
    expect(state?.frontId).toBe(large.id);
    expect(
      paymentHold(
        {
          id: small.id,
          status: "pending",
          reason: null,
          unknownOutcome: false,
          aside: false,
          otherApp: false,
          amountMinor: 100,
        },
        state && { ...state, sending: true },
      ),
    ).toBeUndefined();
    await run(
      "UPDATE merchants SET quota_refusals=? WHERE id=?",
      QUOTA_MORE_TRIES + 1,
      spent.id,
    );
    expect((await holds(spent))[small.id]?.by).toBe("quota");
  });

  it("lists the merchants with payments waiting, the stopped ones first, counted as 付款 counts them", async () => {
    const now = Date.now();
    const admin = await person("owner");
    const author = await person("author");
    const stopped = await shop(author, now);
    const moving = await shop(await person("author"), now);
    const done = await shop(await person("author"), now);
    const [a, b] = [await person("claimant"), await person("claimant")];
    const front = await pay(stopped, a, {
      status: "waiting",
      reason: "funds",
      createdAt: now - 3 * hour,
      minor: 250,
    });
    await pay(stopped, b, { createdAt: now - hour, minor: 150 });
    await pay(stopped, b, {
      status: "attention",
      reason: "self_payment",
      block: "self_payment",
      createdAt: now - 2 * hour,
    });
    await pay(stopped, a, { status: "confirmed", minor: 99_900 });
    await run(
      "UPDATE merchants SET funds_wait_since=? WHERE id=?",
      now - 3 * hour,
      stopped.id,
    );
    await pay(moving, a, { createdAt: now - 5 * hour });
    await run("UPDATE merchants SET updated_at=? WHERE id=?", now, moving.id);
    await pay(done, a, { status: "confirmed" });

    const list = await ask<AdminMerchantList>("merchants", admin);
    const at = (id: string) => list.items.findIndex((item) => item.id === id);
    expect(at(done.id)).toBe(-1);
    expect(at(stopped.id)).toBeGreaterThanOrEqual(0);
    expect(at(stopped.id)).toBeLessThan(at(moving.id));
    expect(list.items[at(stopped.id)]).toMatchObject({
      open: 3,
      attention: 1,
      oldestAt: now - 3 * hour,
      author: { id: author.id },
      stop: {
        by: "funds",
        paymentId: front.id,
        since: now - 3 * hour,
        until: now - 3 * hour + PAYOUT_FUNDS_WAIT_MS,
      },
    });
    expect(list.items[at(moving.id)]?.stop).toBeNull();
    for (const merchant of list.items) {
      const { total } = await ask<AdminPaymentList>(
        `payments?merchantId=${merchant.id}&status=open`,
        admin,
      );
      expect(total, merchant.label).toBe(merchant.open);
    }

    // Amounts and people are one merchant's, and only what is not paid yet.
    const { merchant } = await ask<AdminMerchantDetailResponse>(
      `merchants/${stopped.id}`,
      admin,
    );
    expect(merchant).toMatchObject({
      open: 3,
      openAmount: "5.00",
      people: 2,
      activities: [
        { id: stopped.activityId, title: "周末红包", count: 2 },
        { title: "周末红包", count: 1 },
      ],
      activitiesFrom: null,
      stop: { by: "funds", paymentId: front.id },
    });
    // One with nothing left to send opens too: a payment's 商户 leads here.
    expect(
      (await ask<AdminMerchantDetailResponse>(`merchants/${done.id}`, admin))
        .merchant,
    ).toMatchObject({ open: 0, stop: null, activities: [] });
  });

  it("never reads the payments through for a filter or a page", async () => {
    const seen: { sql: string; values: unknown[] }[] = [];
    const watch = {
      prepare(sql: string) {
        const wrap = (statement: D1PreparedStatement, values: unknown[]) =>
          new Proxy(statement, {
            get(target, key) {
              if (key === "bind")
                return (...bound: unknown[]) => {
                  seen.push({ sql, values: bound });
                  return target.bind(...bound);
                };
              const value = Reflect.get(target, key);
              if (typeof value !== "function") return value;
              return (...args: unknown[]) => {
                if (!values.length && key !== "bind")
                  seen.push({ sql, values });
                return value.apply(target, args);
              };
            },
          });
        return wrap(env.DB.prepare(sql), []);
      },
      batch: env.DB.batch.bind(env.DB),
    } as unknown as D1Database;
    const id = crypto.randomUUID();
    for (const query of [
      { status: "open" },
      { status: "attention", sort: "oldest" },
      ...[
        "waiting",
        "stuck",
        "unknown",
        "overdue",
        "undelivered",
        "conversion",
        "conversion_refused",
      ].map((anomaly) => ({ anomaly })),
      { type: "withdrawal" },
      { type: "conversion", status: "open" },
      { merchantId: id, status: "open", sort: "oldest" },
      { merchantId: id, status: "confirmed" },
      { activityId: id, anomaly: "unknown" },
      { recipientUserId: id },
      { authorId: id, status: "open" },
      { from: "2026-12-01", to: "2026-12-02" },
      { cursor: `${Date.now()}:${id}` },
      { cursor: `${Date.now()}:${id}`, sort: "oldest", merchantId: id },
      { q: "somebody" },
      { q: "@SOMEBODY" },
      { q: `hb.lafi.sh_${"1".repeat(32)}` },
      { q: id },
      // Shaped like a Credit 订单号 and nobody's: the last thing looked for.
      { q: "ORDER20261227" },
    ] as Record<string, string>[]) {
      seen.length = 0;
      await listPayments({ ...bindings, DB: watch }, query);
      for (const { sql, values } of seen) {
        if (!/\bpayment_tasks\b/.test(sql)) continue;
        const { results } = await env.DB.prepare(`EXPLAIN QUERY PLAN ${sql}`)
          .bind(...(values as string[]))
          .all<{ detail: string }>();
        expect(
          results
            .map((row) => row.detail)
            .filter(
              (step) =>
                /^SCAN (p|q|payment_tasks)\b/.test(step) &&
                // It holds the conversions' payments alone.
                !step.endsWith("payment_tasks_conversion_unique"),
            ),
          `${JSON.stringify(query)}: ${sql}`,
        ).toEqual([]);
      }
    }
    expect(seen.some(({ sql }) => /external_order_id=\?/.test(sql))).toBe(true);
  });
});
