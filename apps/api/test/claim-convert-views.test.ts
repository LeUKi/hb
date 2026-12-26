import { env } from "cloudflare:test";
import type {
  AdminCursorList,
  AdminOverview,
  AdminPaymentDetailResponse,
  AdminPaymentListItem,
  AdminUserDetail,
  PaymentView,
} from "@hb/contracts";
import { encodeActivityEmoji, PAYMENT_RESEND_WINDOW_MS } from "@hb/contracts";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import {
  claimSummariesBatch,
  getClaimDetail,
} from "../src/activities/claim-queries";
import { liveWaiting } from "../src/activities/live";
import { accountHistorySummary } from "../src/activities/registration-queries";
import { findActivity } from "../src/activities/storage";
import { app } from "../src/app";
import { createDb } from "../src/db/client";
import { claims, sessions } from "../src/db/schema";
import { listSquare } from "../src/discovery/service";
import type { ApiBindings } from "../src/env";
import {
  noticePayoutOverLimit,
  noticePayoutStopped,
} from "../src/notices/events";
import {
  accountPaymentDetail,
  listAccountPayments,
} from "../src/payments/account-queries";
import { listActivityPayments } from "../src/payments/activity-queries";
import { readMerchantUsage } from "../src/payments/configuration";
import { listMerchantPayments } from "../src/payments/queries";
import { rankPage } from "../src/rank/service";
import { sha256Hex } from "../src/security/crypto";
import {
  type Claimed,
  claimed,
  confirm,
  conversionOf,
  converted,
  credit,
  finish,
  insert,
  now,
  person,
  refused,
  run,
  setUpSiteOwner,
  siteOwner,
  supersede,
} from "./claim-convert-fixtures";

// Once converted a claim has two payments (docs/claim-convert-design.md §4):
// each page that reads payment_tasks shows one of them, and says of it what
// §9 says, older pages included.

const origin = "https://hb.example.com";
const bindings = {
  ...env,
  APP_ORIGIN: origin,
} as ApiBindings;

const iso = (value: number) => new Date(value).toISOString();
const later = (ms: number) =>
  vi.spyOn(Date, "now").mockImplementation(() => now + ms);
/** Past the 15 minutes the claimant had to choose in. */
const lapse = () => later(PAYMENT_RESEND_WINDOW_MS + 60_000);

beforeAll(async () => {
  await setUpSiteOwner();
  await run(
    "UPDATE balance_settings SET claim_convert_enabled=1,version=version+1 WHERE id='global'",
  );
});
afterEach(async () => {
  vi.restoreAllMocks();
  await run(
    "UPDATE balance_settings SET claim_convert_enabled=1,claim_convert_fee_percent=15 WHERE id='global'",
  );
});

/** The 站长's own 红包: credited at once, with no second payment. */
async function credited() {
  const f = await claimed({ author: siteOwner });
  const conversion = conversionOf(f, {
    via: "direct",
    triggered_by: "lapse",
    status: "done",
    credited_at: now + 5,
  });
  await insert("claim_conversions", conversion);
  await supersede(f);
  await credit(conversion);
  return { ...f, conversion };
}
/** Credit confirmed the conversion's payment, and its 🐟 are in. */
async function paid() {
  const c = await converted();
  await confirm(c.second.id);
  await finish(c.conversion.id);
  await credit(c.conversion);
  return c;
}

const mine = async (f: Claimed) =>
  (await getClaimDetail(bindings, f.claimId, f.claimant.id))
    .payment as PaymentView;

/** Every page of a list: this file's 红包 fill more than one. */
async function everyPage<T>(
  load: (cursor?: string) => Promise<{ items: T[]; nextCursor: string | null }>,
) {
  const items: T[] = [];
  let cursor: string | undefined;
  do {
    const part = await load(cursor);
    items.push(...part.items);
    cursor = part.nextCursor ?? undefined;
  } while (cursor);
  return items;
}

async function statementsDuring(work: () => Promise<unknown>) {
  const statements: { sql: string; params: unknown[] }[] = [];
  const prepare = env.DB.prepare.bind(env.DB);
  vi.spyOn(env.DB, "prepare").mockImplementation((sql: string) => {
    const entry = { sql, params: [] as unknown[] };
    statements.push(entry);
    const statement = prepare(sql);
    const bind = statement.bind.bind(statement);
    statement.bind = (...values: unknown[]) => {
      entry.params = values;
      return bind(...values);
    };
    return statement;
  });
  try {
    await work();
  } finally {
    vi.restoreAllMocks();
  }
  return statements;
}

describe("what the claimant's payment reads as (§9)", () => {
  const held = { status: "attention", reason: "recipient", confirmedAt: null };
  const waits = { status: "pending", reason: null, confirmedAt: null };
  const until = iso(now + 1 + PAYMENT_RESEND_WINDOW_MS);
  const sending = {
    status: "sending",
    credit: "15.98",
    feePercent: 15,
    creditedAt: null,
  };

  it("in the 15 minutes: as before, with what 转入🐟额 brings where it can be chosen", async () => {
    const f = await claimed();
    const own = { id: f.payment.id, mode: "real", ...held, resendUntil: until };
    expect(await mine(f)).toEqual({
      ...own,
      convert: { credit: "15.98", fee: "2.82", feePercent: 15 },
    });
    // Not where it cannot: the 红包 does not take it, the site stopped it,
    // it would bring no 🐟, or the claimant is stopped.
    const off = await claimed({ convert: 0 });
    expect(await mine(off)).toEqual({ ...own, id: off.payment.id });
    await run("UPDATE users SET active=0 WHERE id=?", f.claimant.id);
    expect(await mine(f)).toEqual(own);
    await run("UPDATE users SET active=1 WHERE id=?", f.claimant.id);
    await run("UPDATE users SET active=0 WHERE id=?", siteOwner.id);
    expect(await mine(f)).toEqual(own);
    await run("UPDATE users SET active=1 WHERE id=?", siteOwner.id);
    await run("UPDATE balance_settings SET claim_convert_enabled=0");
    expect(await mine(f)).toEqual(own);
  });

  it("after them: waits for the job to convert it, or stands as it did", async () => {
    const [f, off] = [await claimed(), await claimed({ convert: 0 })];
    lapse();
    expect(await mine(f)).toEqual({
      id: f.payment.id,
      mode: "real",
      ...waits,
      conversion: { ...sending, status: "waiting" },
    });
    expect(await mine(off)).toEqual({
      id: off.payment.id,
      mode: "real",
      ...held,
    });
    // Sent again and refused again: no second choice, at once.
    vi.restoreAllMocks();
    const again = await claimed();
    await refused(again.payment.id, "recipient");
    expect(await mine(again)).toMatchObject({
      ...waits,
      conversion: { status: "waiting" },
    });
    // Nothing of the other reasons a payment stops for.
    const short = await claimed({ reason: "configuration" });
    lapse();
    expect(await mine(short)).toEqual({
      id: short.payment.id,
      mode: "real",
      ...held,
      reason: "configuration",
    });
  });

  it("converted: its new payment, with its own state, and no resending", async () => {
    const c = await converted();
    const own = { id: c.second.id, mode: "real" };
    expect(await mine(c)).toEqual({ ...own, ...waits, conversion: sending });

    // The merchant's waits hold it as they hold any reward.
    await run(
      "UPDATE merchants SET funds_wait_since=? WHERE id=?",
      now,
      c.shop.id,
    );
    expect(await mine(c)).toMatchObject({
      status: "waiting",
      reason: "funds",
      fundsStopAt: expect.any(String),
      conversion: sending,
    });
    await run(
      "UPDATE merchants SET funds_wait_since=NULL,quota_until=?,quota_below=1,quota_refusals=1 WHERE id=?",
      now + 3_600_000,
      c.shop.id,
    );
    expect(await mine(c)).toMatchObject({
      status: "waiting",
      reason: "quota",
      quotaResumeAt: iso(now + 3_600_000),
      conversion: sending,
    });
    await run("UPDATE merchants SET quota_until=NULL WHERE id=?", c.shop.id);
    for (const [status, reason] of [
      ["sending", null],
      ["waiting", "credentials"],
      ["reconciling", "timeout"],
    ]) {
      await run(
        "UPDATE payment_tasks SET status=?,reason=?,unknown_outcome=? WHERE id=?",
        status,
        reason,
        // A send that timed out may have gone through.
        Number(reason === "timeout"),
        c.second.id,
      );
      expect(await mine(c)).toEqual({
        ...own,
        status,
        reason,
        confirmedAt: null,
        conversion: sending,
      });
    }
    // Only its author can see to this one.
    await refused(c.second.id, "configuration");
    expect(await mine(c)).toEqual({
      ...own,
      status: "attention",
      reason: "configuration",
      confirmedAt: null,
      conversion: sending,
    });
  });

  it("turned down, or confirmed with its 🐟 not in yet: waits; ended: 发放失败", async () => {
    for (const reason of ["recipient", "self_payment", "validation"]) {
      const c = await converted();
      await refused(c.second.id, reason);
      const own = { id: c.second.id, mode: "real" };
      expect(await mine(c)).toEqual({ ...own, ...waits, conversion: sending });
      await run(
        "UPDATE payment_tasks SET status='failed' WHERE id=?",
        c.second.id,
      );
      await run(
        "UPDATE claim_conversions SET status='failed',failure_reason=?,failed_at=?,updated_at=? WHERE id=?",
        reason,
        now + 5,
        now + 5,
        c.conversion.id,
      );
      expect(await mine(c)).toEqual({
        ...own,
        status: "failed",
        reason: "convert",
        confirmedAt: null,
        conversion: { ...sending, status: "failed" },
      });
    }
    const c = await converted();
    await confirm(c.second.id);
    expect(await mine(c)).toEqual({
      id: c.second.id,
      mode: "real",
      ...waits,
      conversion: sending,
    });
    await finish(c.conversion.id);
    expect(await mine(c)).toEqual({
      id: c.second.id,
      mode: "real",
      status: "confirmed",
      reason: null,
      confirmedAt: iso(now + 5),
      conversion: { ...sending, status: "done", creditedAt: iso(now + 5) },
    });
    // Stopped with the rest of its merchant's, three days short of funds.
    const stopped = await converted();
    await run(
      "UPDATE payment_tasks SET status='failed',reason='funds',send_block_reason='funds' WHERE id=?",
      stopped.second.id,
    );
    expect(await mine(stopped)).toMatchObject({
      status: "failed",
      reason: "funds",
    });
  });

  it("of the 站长's own 红包: the first payment, as paid when the 🐟 came in", async () => {
    const f = await credited();
    expect(await mine(f)).toEqual({
      id: f.payment.id,
      mode: "real",
      status: "confirmed",
      reason: null,
      confirmedAt: iso(now + 5),
      conversion: { ...sending, status: "done", creditedAt: iso(now + 5) },
    });
  });

  it("reads nothing more for a batch with none stopped on a 红包 that takes it", async () => {
    const batch = async (list: Claimed[]) =>
      Promise.all(
        list.map(async (f) => {
          const activity = await findActivity(bindings, f.activityId);
          const claim = (await createDb(env.DB).select().from(claims)).find(
            (row) => row.id === f.claimId,
          );
          if (!activity || !claim) throw new Error("No claim");
          return { claim, activity };
        }),
      );
    const ordinary = await batch([
      await claimed({ convert: 0 }),
      await claimed({ reason: "configuration" }),
    ]);
    // Passwords, payments, and the refusals of the one that is held.
    expect(
      await statementsDuring(() => claimSummariesBatch(bindings, ordinary)),
    ).toHaveLength(3);
    const held = await batch([await claimed(), await claimed()]);
    // The site's terms and who is active, once for them all.
    expect(
      await statementsDuring(() => claimSummariesBatch(bindings, held)),
    ).toHaveLength(5);
  });
});

describe("one payment for each claim, wherever they are listed or summed (§11)", () => {
  const words = async (f: Claimed) =>
    (await listAccountPayments(bindings, f.sender.id)).items.map((item) => ({
      id: item.id,
      status: item.status,
      reason: item.reason,
    }));

  it("lists the second to its sender, sums it once, and opens the first from it", async () => {
    const c = await paid();
    const list = await listAccountPayments(bindings, c.sender.id);
    const shown = {
      id: c.second.id,
      status: "confirmed",
      reason: null,
      confirmedAt: iso(now + 5),
      amount: "18.80",
      recipientProfile: { username: c.claimant.username },
      conversion: {
        role: "payment",
        via: "payment",
        status: "done",
        credit: "15.98",
        feePercent: 15,
        triggeredBy: "claimant",
        creditedAt: iso(now + 5),
        otherId: c.payment.id,
      },
    };
    expect(list.items).toHaveLength(1);
    expect(list.items[0]).toMatchObject(shown);
    expect(list.total).toBe(1);
    expect(list.summary).toMatchObject({
      confirmedAmount: "18.80",
      confirmedCount: 1,
      openCount: 0,
      failedCount: 0,
    });
    expect(list.activities[c.activityId]?.confirmedAmount).toBe("18.80");
    for (const [filter, count] of [
      ["confirmed", 1],
      ["open", 0],
      ["failed", 0],
    ] as const) {
      const part = await listAccountPayments(bindings, c.sender.id, filter);
      expect(part.items).toHaveLength(count);
      expect(part.total).toBe(count);
    }
    const one = await listActivityPayments(
      bindings,
      c.activityId,
      c.sender.id,
      "confirmed",
    );
    expect(one.items).toHaveLength(1);
    expect(one.items[0]).toMatchObject(shown);
    expect(one.summary).toMatchObject({
      confirmedAmount: "18.80",
      totalCount: 1,
      pendingCount: 0,
    });
    const ofMerchant = await listMerchantPayments(bindings, c.shop.id);
    expect(ofMerchant.items.map((item) => item.id)).toEqual([c.second.id]);
    expect(await readMerchantUsage(bindings, c.shop.id)).toMatchObject({
      payments: 1,
      openPayments: 0,
      openAmount: "0.00",
      confirmedAmount: "18.80",
    });
    const first = await accountPaymentDetail(
      bindings,
      c.sender.id,
      c.payment.id,
    );
    expect(first.payment).toMatchObject({
      status: "failed",
      reason: "converted",
      endedAt: iso(now),
      conversion: { role: "original", status: "done", otherId: c.second.id },
    });
    const second = await accountPaymentDetail(
      bindings,
      c.sender.id,
      c.second.id,
    );
    expect(second.payment).toMatchObject({
      status: "confirmed",
      recipientProfile: { username: c.claimant.username },
      conversion: { role: "payment", otherId: c.payment.id },
    });
  });

  it("counts 发放失败 apart from what is still to be paid", async () => {
    const f = await claimed();
    await run(
      "UPDATE payment_tasks SET status='failed' WHERE id=?",
      f.payment.id,
    );
    expect(await readMerchantUsage(bindings, f.shop.id)).toMatchObject({
      payments: 1,
      openPayments: 0,
      openAmount: "0.00",
      failedPayments: 1,
      confirmedAmount: "0.00",
    });
    const list = await listAccountPayments(bindings, f.sender.id);
    expect(list.summary.openMerchantIds).toEqual([]);
    expect(list.activities[f.activityId]).toMatchObject({
      confirmedCount: 0,
      openCount: 0,
      failedCount: 1,
    });
  });

  it("keeps the 站长's own in their list, as paid, in every sum", async () => {
    const { shop } = await credited();
    const before = await readMerchantUsage(bindings, shop.id);
    const f = await credited();
    const usage = await readMerchantUsage(bindings, shop.id);
    expect(usage.payments).toBe(before.payments + 1);
    expect(usage.openPayments).toBe(0);
    expect(Number(usage.confirmedAmount)).toBeCloseTo(
      Number(before.confirmedAmount) + 18.8,
    );
    for (const filter of ["all", "confirmed"] as const) {
      const list = await listAccountPayments(
        bindings,
        siteOwner.id,
        filter,
        f.activityId,
      );
      expect(list.items).toHaveLength(1);
      expect(list.items[0]).toMatchObject({
        id: f.payment.id,
        status: "confirmed",
        reason: null,
        confirmedAt: iso(now + 5),
        conversion: {
          role: "original",
          via: "direct",
          triggeredBy: "lapse",
          otherId: null,
        },
      });
      expect(list.summary).toMatchObject({
        confirmedAmount: "18.80",
        confirmedCount: 1,
        failedCount: 0,
      });
      expect(list.activities[f.activityId]?.confirmedAmount).toBe("18.80");
    }
    const one = await listActivityPayments(
      bindings,
      f.activityId,
      siteOwner.id,
      "confirmed",
    );
    expect(one.items.map((item) => [item.id, item.status])).toEqual([
      [f.payment.id, "confirmed"],
    ]);
    expect(one.summary.confirmedAmount).toBe("18.80");
    expect(
      (await accountPaymentDetail(bindings, siteOwner.id, f.payment.id))
        .payment,
    ).toMatchObject({ status: "confirmed", endedAt: null });
  });

  it("tells the sender of one stopped until when it may be sent again, and that it converts", async () => {
    const f = await claimed();
    const held = { id: f.payment.id, status: "attention", reason: "recipient" };
    const items = async () =>
      (await listAccountPayments(bindings, f.sender.id)).items;
    expect(await items()).toMatchObject([
      {
        ...held,
        resendUntil: iso(now + 1 + PAYMENT_RESEND_WINDOW_MS),
        convertsAfter: true,
      },
    ]);
    const off = await claimed({ convert: 0 });
    const [plain] = (await listAccountPayments(bindings, off.sender.id)).items;
    expect(plain?.resendUntil).toBe(iso(now + 1 + PAYMENT_RESEND_WINDOW_MS));
    expect(plain).not.toHaveProperty("convertsAfter");
    lapse();
    const [waiting] = await items();
    expect(waiting).toMatchObject({
      id: f.payment.id,
      status: "pending",
      reason: null,
      convertsAfter: true,
    });
    expect(waiting).not.toHaveProperty("resendUntil");
    expect(await words(off)).toEqual([{ ...held, id: off.payment.id }]);
  });

  it("counts as 发放异常 only what its sender has to see to", async () => {
    const sums = async (f: Claimed) =>
      (await listAccountPayments(bindings, f.sender.id)).summary;
    const waits = { openCount: 1, attentionCount: 0, heldCount: 1 };
    const [f, off] = [await claimed(), await claimed({ convert: 0 })];
    expect(await sums(f)).toMatchObject(waits);
    expect(await sums(off)).toMatchObject(waits);
    lapse();
    expect(await sums(f)).toMatchObject(waits);
    // Its payment to the 站长 refused: the job ends it, nobody else.
    const c = await converted();
    expect(await sums(c)).toMatchObject({
      openCount: 1,
      attentionCount: 0,
      heldCount: 0,
    });
    await refused(c.second.id, "self_payment");
    expect(await sums(c)).toMatchObject(waits);
    const stopped = { openCount: 1, attentionCount: 1, heldCount: 0 };
    const broken = await converted();
    await refused(broken.second.id, "configuration");
    expect(await sums(broken)).toMatchObject(stopped);
    // Its filter lists those it counts, and no other.
    const listed = async (f: Claimed) => {
      const part = await listAccountPayments(
        bindings,
        f.sender.id,
        "attention",
      );
      return [part.total, part.items.map((item) => item.id)];
    };
    expect(await listed(broken)).toEqual([1, [broken.second.id]]);
    expect(await listed(off)).toEqual([0, []]);
    expect(await listed(c)).toEqual([0, []]);
    expect(
      await sums(await claimed({ reason: "configuration" })),
    ).toMatchObject(stopped);
  });

  it("counts it once in the 排行榜 and 我的, and not at all once it failed", async () => {
    const c = await paid();
    const own = await credited();
    const before = await accountHistorySummary(bindings, siteOwner.id);
    const lost = await converted();
    await refused(lost.second.id, "recipient");
    await run(
      "UPDATE payment_tasks SET status='failed' WHERE id=?",
      lost.second.id,
    );
    for (const [f, amount] of [
      [c, "18.80"],
      [own, "18.80"],
      [lost, "0.00"],
    ] as const) {
      const received = await accountHistorySummary(bindings, f.claimant.id);
      expect(received.receivedAmount).toBe(amount);
      const page = await rankPage(
        bindings,
        { board: "received", range: "all" },
        f.claimant.id,
      );
      expect(page.me?.amount ?? "0.00").toBe(amount);
    }
    expect(
      (await accountHistorySummary(bindings, c.sender.id)).sentAmount,
    ).toBe("18.80");
    expect(
      (await accountHistorySummary(bindings, lost.sender.id)).sentAmount,
    ).toBe("0.00");
    // The 站长 is paid for others' conversions, and received none of them.
    expect(before.receivedAmount).toBe("0.00");
  });

  async function cookieOf(userId: string) {
    const token = crypto.randomUUID();
    await createDb(env.DB)
      .insert(sessions)
      .values({
        tokenHash: await sha256Hex(`hb.session-token.v1:${token}`),
        userId,
        csrfToken: crypto.randomUUID(),
        createdAt: new Date(now),
        lastSeenAt: new Date(now),
        expiresAt: new Date(now + 3_600_000),
      });
    return `hb_session=${token}`;
  }

  it("says 已发放 on the share image and the square, whichever way it went", async () => {
    for (const f of [await paid(), await credited()]) {
      const card = (
        await everyPage((cursor) =>
          listSquare(bindings, "all", f.claimant.id, cursor),
        )
      ).filter((item) => item.id === f.activityId);
      expect(card).toMatchObject([
        { myClaim: { id: f.claimId, paymentState: "confirmed" } },
      ]);
      expect(card).toHaveLength(1);
      const image = await app.request(
        `${origin}/api/${encodeURIComponent("🧧")}/${encodeURIComponent(encodeActivityEmoji(f.activityId))}/${encodeURIComponent("🖼️.svg")}`,
        { headers: { Cookie: await cookieOf(f.claimant.id) } },
        bindings,
      );
      expect(image.status).toBe(200);
      expect(await image.text()).toContain("已发放");
    }
  });

  it("counts as waiting those the payments job is to move, not one only its claimant can", async () => {
    const f = await claimed();
    expect(await liveWaiting(bindings, f.activityId, f.sender.id)).toEqual(
      new Set([f.claimant.id, f.sender.id]),
    );
    const off = await claimed({ convert: 0 });
    expect(await liveWaiting(bindings, off.activityId, off.sender.id)).toEqual(
      new Set(),
    );
    const c = await converted();
    await refused(c.second.id, "self_payment");
    expect((await liveWaiting(bindings, c.activityId, c.sender.id)).size).toBe(
      2,
    );
    const done = await paid();
    expect(
      (await liveWaiting(bindings, done.activityId, done.sender.id)).size,
    ).toBe(0);
  });

  it("tells of 发放失败 only for the payment that counts, and names the claimant, not the 站长", async () => {
    const mails = async (f: Claimed) =>
      (
        await env.DB.prepare(
          "SELECT user_id,kind,body FROM notifications WHERE user_id IN (?,?) ORDER BY kind",
        )
          .bind(f.claimant.id, f.sender.id)
          .all<{ user_id: string; kind: string; body: string }>()
      ).results;
    const c = await paid();
    await noticePayoutStopped(bindings, c.shop.id, now, [c.payment.id]);
    expect(await mails(c)).toEqual([]);

    const lost = await converted();
    await run(
      "UPDATE payment_tasks SET status='failed',reason='quota',send_block_reason='funds' WHERE id=?",
      lost.second.id,
    );
    await noticePayoutStopped(bindings, lost.shop.id, now, [
      lost.payment.id,
      lost.second.id,
    ]);
    expect(await mails(lost)).toMatchObject([
      { user_id: lost.claimant.id, kind: "payout_failed" },
      { user_id: lost.sender.id, kind: "payout_stopped" },
    ]);
    await run("DELETE FROM notifications WHERE user_id=?", lost.sender.id);
    await noticePayoutOverLimit(bindings, lost.second.id);
    const toSender = (await mails(lost)).find(
      (mail) => mail.user_id === lost.sender.id,
    );
    expect(toSender?.body).toContain(lost.claimant.username);
    expect(toSender?.body).not.toContain(siteOwner.username);
  });

  describe("on 网站管理", () => {
    const admin = async <T>(path: string) => {
      const response = await app.request(
        `${origin}${path}`,
        { headers: { Cookie: await cookieOf(siteOwner.id) } },
        {
          ...bindings,
          ADMIN_LINUX_DO_IDS: siteOwner.externalId,
        } satisfies ApiBindings,
      );
      expect(response.status).toBe(200);
      return (await response.json()) as T;
    };
    const payments = (query: string) =>
      admin<AdminCursorList<AdminPaymentListItem>>(
        `/api/admin/payments?${query}`,
      );

    it("lists both payments, each with its own state and the other's link", async () => {
      const c = await paid();
      const { items, total } = await payments(`activityId=${c.activityId}`);
      expect(total).toBe(2);
      expect(
        Object.fromEntries(
          items.map((item) => [item.id, [item.status, item.conversion]]),
        ),
      ).toMatchObject({
        [c.payment.id]: [
          "failed",
          { role: "original", status: "done", otherId: c.second.id },
        ],
        [c.second.id]: [
          "confirmed",
          { role: "payment", status: "done", otherId: c.payment.id },
        ],
      });
      const detail = await admin<AdminPaymentDetailResponse>(
        `/api/admin/payments/${c.payment.id}`,
      );
      expect(detail.payment).toMatchObject({
        status: "failed",
        reason: "converted",
        conversion: { credit: "15.98", triggeredBy: "claimant" },
      });
      expect(detail.view).toMatchObject({ conversion: { role: "original" } });
      const { activity } = await admin<{
        activity: { payments: Record<string, number> };
      }>(`/api/admin/activities/${c.activityId}`);
      expect(activity.payments).toMatchObject({
        total: 1,
        pending: 0,
        confirmed: 1,
      });
      const own = await credited();
      expect(
        (
          await admin<{ activity: { payments: Record<string, number> } }>(
            `/api/admin/activities/${own.activityId}`,
          )
        ).activity.payments,
      ).toMatchObject({ total: 1, confirmed: 1 });
    });

    it("says until when one stopped may be sent again, and that it converts, as its sender's list does", async () => {
      const f = await claimed();
      const held = {
        status: "attention",
        reason: "recipient",
        resendUntil: iso(now + 1 + PAYMENT_RESEND_WINDOW_MS),
        convertsAfter: true,
      };
      const [item] = (await payments(`activityId=${f.activityId}`)).items;
      expect(item).toMatchObject(held);
      const detail = await admin<AdminPaymentDetailResponse>(
        `/api/admin/payments/${f.payment.id}`,
      );
      expect(detail.payment).toMatchObject(held);
      const other = await claimed({ reason: "configuration" });
      const [plain] = (await payments(`activityId=${other.activityId}`)).items;
      expect(plain).toMatchObject({ status: "attention" });
      expect(plain).not.toHaveProperty("resendUntil");
      expect(plain).not.toHaveProperty("convertsAfter");
    });

    it("finds conversions, and those Credit refused lately as 概览 counts them", async () => {
      const count = async () =>
        (await admin<AdminOverview>("/api/admin/overview")).reminders
          .conversionsRefused;
      const before = await count();
      const [c, own, plain] = [
        await converted(),
        await credited(),
        await claimed(),
      ];
      const end = async (reason: string, at: number) => {
        const lost = await converted();
        await refused(lost.second.id, reason);
        await run(
          "UPDATE payment_tasks SET status='failed' WHERE id=?",
          lost.second.id,
        );
        await run(
          "UPDATE claim_conversions SET status='failed',failure_reason=?1,failed_at=?2,updated_at=?2 WHERE id=?3",
          reason,
          at,
          lost.conversion.id,
        );
        return lost;
      };
      const lately = await end("self_payment", now);
      const longAgo = await end("recipient", now - 8 * 86_400_000);

      const all = (
        await everyPage((cursor) =>
          payments(
            `anomaly=conversion${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ""}`,
          ),
        )
      ).map((item) => item.id);
      expect(all).toEqual(
        expect.arrayContaining([c.second.id, own.payment.id, lately.second.id]),
      );
      for (const other of [c.payment.id, plain.payment.id])
        expect(all).not.toContain(other);
      const refusedOnes = await payments("anomaly=conversion_refused");
      expect(refusedOnes.items.map((item) => item.id)).toContain(
        lately.second.id,
      );
      expect(refusedOnes.items.map((item) => item.id)).not.toContain(
        longAgo.second.id,
      );
      expect(await count()).toBe(before + 1);
      expect(refusedOnes.total).toBe(before + 1);
    });

    it("counts on a person's page the payments made to them, not the 站长's of conversions", async () => {
      const c = await paid();
      const owner = await admin<{ user: AdminUserDetail }>(
        `/api/admin/users/${siteOwner.id}`,
      );
      expect(owner.user.counts.paymentTasks).toBe(0);
      expect((await payments(`recipientUserId=${siteOwner.id}`)).items).toEqual(
        [],
      );
      const claimant = await admin<{ user: AdminUserDetail }>(
        `/api/admin/users/${c.claimant.id}`,
      );
      expect(claimant.user.counts.paymentTasks).toBe(1);
      expect(
        (await payments(`recipientUserId=${c.claimant.id}`)).items,
      ).toMatchObject([{ id: c.payment.id, conversion: { role: "original" } }]);
    });
  });
});

describe("the reads of §11, by index", () => {
  it("finds a claim's payments from the claim, never through every payment", async () => {
    const c = await paid();
    const stranger = await person();
    const admin = { ...bindings, ADMIN_LINUX_DO_IDS: siteOwner.externalId };
    const token = crypto.randomUUID();
    await createDb(env.DB)
      .insert(sessions)
      .values({
        tokenHash: await sha256Hex(`hb.session-token.v1:${token}`),
        userId: siteOwner.id,
        csrfToken: crypto.randomUUID(),
        createdAt: new Date(now),
        lastSeenAt: new Date(now),
        expiresAt: new Date(now + 3_600_000),
      });
    const ask = async (path: string) => {
      const response = await app.request(
        `${origin}${path}`,
        { headers: { Cookie: `hb_session=${token}` } },
        admin,
      );
      expect(response.status).toBe(200);
      await response.arrayBuffer();
    };
    const groups: Record<string, () => Promise<unknown>> = {
      claim: () => getClaimDetail(bindings, c.claimId, c.claimant.id),
      account: () => listAccountPayments(bindings, c.sender.id),
      activity: () => listActivityPayments(bindings, c.activityId, c.sender.id),
      detail: () => accountPaymentDetail(bindings, c.sender.id, c.payment.id),
      merchant: () => listMerchantPayments(bindings, c.shop.id),
      usage: () => readMerchantUsage(bindings, c.shop.id),
      sums: () => accountHistorySummary(bindings, c.claimant.id),
      square: () => listSquare(bindings, "all", stranger.id),
      image: () =>
        ask(
          `/api/${encodeURIComponent("🧧")}/${encodeURIComponent(encodeActivityEmoji(c.activityId))}/${encodeURIComponent("🖼️.svg")}`,
        ),
      live: () => liveWaiting(bindings, c.activityId, c.sender.id),
      adminActivity: () => ask(`/api/admin/activities/${c.activityId}`),
      adminUser: () => ask(`/api/admin/users/${c.claimant.id}`),
      adminRecipient: () =>
        ask(`/api/admin/payments?recipientUserId=${c.claimant.id}`),
      adminConversions: () => ask("/api/admin/payments?anomaly=conversion"),
      adminRefused: () => ask("/api/admin/payments?anomaly=conversion_refused"),
    };
    const plans: Record<string, { sql: string; plan: string[] }[]> = {};
    for (const [name, work] of Object.entries(groups)) {
      const list = (await statementsDuring(work)).filter(
        ({ sql }) =>
          /^\s*(select|with)/i.test(sql) && /\bpayment_tasks\b/.test(sql),
      );
      expect(list.length, name).toBeGreaterThan(0);
      plans[name] = [];
      for (const { sql, params } of list) {
        const { results } = await env.DB.prepare(`EXPLAIN QUERY PLAN ${sql}`)
          .bind(...params)
          .all<{ detail: string }>();
        const plan = results.map((row) => row.detail);
        plans[name].push({ sql, plan });
        // conversion_unique holds the conversions' payments alone.
        expect(
          plan.filter(
            (step) =>
              /^SCAN (p|q|payment_tasks)\b/.test(step) &&
              !step.endsWith("payment_tasks_conversion_unique"),
          ),
          `${name}: ${sql}`,
        ).toEqual([]);
      }
    }
    const of = (name: string) =>
      (plans[name] ?? []).map(({ plan }) => plan.join("\n")).join("\n");
    expect(of("sums")).toMatch(
      /SEARCH p USING INDEX payment_tasks_claim_current_unique/,
    );
    // Author, 红包, claim, then payment: never a merchant's every payment.
    for (const name of ["account", "activity"])
      for (const { sql, plan } of plans[name] ?? []) {
        if (/FROM claim_conversions v/.test(sql)) continue;
        const steps = plan.filter((step) => /^SEARCH/.test(step));
        const at = (pattern: RegExp) =>
          steps.findIndex((step) => pattern.test(step));
        const payment = at(/^SEARCH (p|payment_tasks) .*\(claim_id=\?\)/);
        expect(payment, sql).toBeGreaterThan(at(/^SEARCH (c|claims) /));
        expect(at(/^SEARCH (c|claims) /), sql).toBeGreaterThanOrEqual(0);
      }
  });
});
