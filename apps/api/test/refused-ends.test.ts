import { env } from "cloudflare:test";
import type { AdminOverview, AdminPaymentList } from "@hb/contracts";
import { PAYMENT_RESEND_WINDOW_MS } from "@hb/contracts";
import {
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import { getClaimDetail } from "../src/activities/claim-queries";
import { liveWaiting } from "../src/activities/live";
import { payoutSummary } from "../src/activities/payout-summary";
import {
  accountHistorySummary,
  listParticipations,
} from "../src/activities/registration-queries";
import { app } from "../src/app";
import { createDb } from "../src/db/client";
import { sessions } from "../src/db/schema";
import { listSquare } from "../src/discovery/service";
import type { ApiBindings } from "../src/env";
import { listAccountPayments } from "../src/payments/account-queries";
import { listActivityPayments } from "../src/payments/activity-queries";
import {
  readMerchantImpact,
  readMerchantUsage,
} from "../src/payments/configuration";
import {
  endLapsedResends,
  REFUSED_CLAIMS_SQL,
  UNTOLD_REFUSALS_SQL,
} from "../src/payments/resend";
import { rankPage } from "../src/rank/service";
import { sha256Hex } from "../src/security/crypto";
import {
  type Claimed,
  claimed,
  converted,
  id,
  insert,
  now,
  refused,
  run,
  setUpSiteOwner,
  siteOwner,
} from "./claim-convert-fixtures";

// A payment to its claimant refused as 不能转账给自己 or 金额不对 ends 发放失败
// in the payments job's next run (docs/claim-convert-design.md §6.4). Real
// money: one that Credit may have made an order for never does.

const origin = "https://hb.example.com";
const bindings = {
  ...env,
  APP_ORIGIN: origin,
  APP_ENV: "production",
  LDC_NETWORK_MODE: "live",
} as ApiBindings;
const REASONS = ["self_payment", "validation"] as const;
const DAY_MS = 86_400_000;

beforeAll(setUpSiteOwner);
beforeEach(async () => {
  vi.spyOn(console, "info").mockImplementation(() => {});
  // What earlier tests left stopped is no longer the job's.
  await run(
    "UPDATE payment_tasks SET send_block_reason='conflict' WHERE status='attention' AND recovery_policy IS NOT NULL AND first_send_at IS NOT NULL",
  );
});
afterEach(() => vi.restoreAllMocks());

/** One of a 红包 that does not convert: nothing else can become of it. */
const stopped = async (reason: string) => ({
  ...(await claimed({ convert: 0, reason })),
  reason,
});
type Stopped = Awaited<ReturnType<typeof stopped>>;
/** A row as it was written before the guards that refuse it now. */
async function pastGuards(sql: string, taskId: string) {
  const guards = (
    await env.DB.prepare(
      "SELECT name,sql FROM sqlite_master WHERE type='trigger' AND tbl_name='payment_tasks'",
    ).all<{ name: string; sql: string }>()
  ).results;
  await env.DB.batch([
    ...guards.map(({ name }) => env.DB.prepare(`DROP TRIGGER "${name}"`)),
    env.DB.prepare(sql).bind(taskId),
    ...guards.map((guard) => env.DB.prepare(guard.sql)),
  ]);
}
const stateOf = (taskId: string) =>
  env.DB.prepare(
    "SELECT status,reason,next_action AS next FROM payment_tasks WHERE id=?",
  )
    .bind(taskId)
    .first();
const attempt = (
  taskId: string,
  change: Record<string, string | number | null>,
) =>
  insert("payment_attempts", {
    id: id(),
    task_id: taskId,
    token: id(),
    operation: "send",
    outcome: "unknown",
    credential_version: 1,
    started_at: now + 10,
    finished_at: now + 11,
    ...change,
  });
const mails = async (f: Claimed) =>
  (
    await env.DB.prepare(
      "SELECT user_id AS userId,kind,subject,body FROM notifications WHERE user_id IN (?,?)",
    )
      .bind(f.claimant.id, f.sender.id)
      .all<{ userId: string; kind: string; subject: string; body: string }>()
  ).results;
const said = (text: string) => text.replaceAll(/\s+/gu, "");

describe("which payments end", () => {
  it("ends both at once, and leaves every other one to whoever can act", async () => {
    const ended = await Promise.all(REASONS.map((reason) => stopped(reason)));
    const others = await Promise.all(
      ["recipient", "configuration", "conflict"].map((reason) =>
        stopped(reason),
      ),
    );
    expect(await endLapsedResends(bindings, now + 2)).toBe(2);
    for (const [index, f] of ended.entries())
      expect(await stateOf(f.payment.id)).toEqual({
        status: "failed",
        reason: REASONS[index],
        next: "none",
      });
    for (const f of others)
      expect(await stateOf(f.payment.id)).toMatchObject({
        status: "attention",
      });
    expect(await endLapsedResends(bindings, now + 3)).toBe(0);
  });

  it("ends it on a 红包 that converts too: 转入🐟额 is for 找不到收款人", async () => {
    await run("UPDATE balance_settings SET claim_convert_enabled=1");
    const f = await claimed({ reason: "self_payment" });
    expect(await endLapsedResends(bindings, now + 2)).toBe(1);
    expect(await stateOf(f.payment.id)).toMatchObject({ status: "failed" });
    expect(
      await env.DB.prepare("SELECT id FROM claim_conversions WHERE claim_id=?")
        .bind(f.claimId)
        .first(),
    ).toBeNull();
  });

  // Each of these may have been paid, or is not known not to have been.
  it.each([
    ["its result is unknown", (f) => set(f, "unknown_outcome=1")],
    ["an order was seen", (f) => set(f, "order_observed_at=1")],
    ["an order is on it", (f) => set(f, "external_order_id='TRADE-1'")],
    ["Credit took a send", (f) => set(f, "send_acknowledged_at=1")],
    [
      "what an order was known by is on it",
      (f) => set(f, "order_evidence='query'"),
    ],
    [
      "it is being sent",
      (f) =>
        attempt(f.payment.id, {
          outcome: "started",
          started_at: now + 10,
          finished_at: null,
        }),
    ],
    [
      "it is being looked up",
      (f) =>
        attempt(f.payment.id, {
          operation: "query",
          outcome: "started",
          finished_at: null,
        }),
    ],
    [
      "its last send was not that refusal",
      (f) => attempt(f.payment.id, { reason: "timeout" }),
    ],
    [
      "the refusal is not on record as one",
      (f) => attempt(f.payment.id, { outcome: "rejected", reason: f.reason }),
    ],
    [
      "it has no refusal at all",
      (f) => run("DELETE FROM payment_attempts WHERE task_id=?", f.payment.id),
    ],
    // Made before those guards were: not theirs to end, nor to stop the rest.
    [
      "it was made with no policy to go by",
      (f) =>
        pastGuards(
          "UPDATE payment_tasks SET recovery_policy=NULL WHERE id=?",
          f.payment.id,
        ),
    ],
    [
      "its first send is not on it",
      (f) =>
        pastGuards(
          "UPDATE payment_tasks SET first_send_at=NULL WHERE id=?",
          f.payment.id,
        ),
    ],
    [
      "another payment took its place",
      (f) =>
        pastGuards(
          "UPDATE payment_tasks SET superseded_at=1 WHERE id=?",
          f.payment.id,
        ),
    ],
    ["it is on its way again", (f) => set(f, "status='reconciling'")],
  ] satisfies [string, (f: Stopped) => Promise<unknown>][])(
    "leaves one alone when %s",
    async (_, change) => {
      for (const reason of REASONS) {
        const f = await stopped(reason);
        await change(f);
        const before = await stateOf(f.payment.id);
        const other = await stopped(reason);
        expect(await endLapsedResends(bindings, now + 30 * DAY_MS)).toBe(1);
        expect(await stateOf(f.payment.id)).toEqual(before);
        expect(await stateOf(other.payment.id)).toMatchObject({
          status: "failed",
        });
        expect(await mails(f)).toEqual([]);
      }
    },
  );
  const set = (f: Claimed, change: string) =>
    run(`UPDATE payment_tasks SET ${change} WHERE id=?`, f.payment.id);

  it("reads the stopped ones alone, and each one's own attempts", async () => {
    const plan = (
      await env.DB.prepare(`EXPLAIN QUERY PLAN ${REFUSED_CLAIMS_SQL}`)
        .bind(now)
        .all<{ detail: string }>()
    ).results.map((row) => row.detail);
    expect(plan.filter((step) => /^SCAN/.test(step))).toEqual([]);
    const reads = plan.filter((step) => /^SEARCH/.test(step));
    expect(reads.filter((step) => /^SEARCH p /.test(step))).toEqual([
      expect.stringMatching(/\(status=\?/),
    ]);
    for (const step of reads.filter((step) => /^SEARCH [al] /.test(step)))
      expect(step).toMatch(/payment_attempts_\w+ \(task_id=\?|\(id=\?\)/);
  });
});

describe("who hears of it", () => {
  it.each([
    [
      "self_payment",
      "你在《转入测试》领到的 18.80 LDC 没有发出。你的 Credit 账户就是这个红包的付款账户，不能付给自己，本次奖励发放已终止。",
    ],
    [
      "validation",
      "你在《转入测试》领到的 18.80 LDC 没有发出。Credit 站没有接受这笔付款，本次奖励发放已终止。",
    ],
  ])(
    "the claimant, once; its sender reads it in 付款记录 (%s)",
    async (reason, words) => {
      const f = await stopped(reason);
      // Two runs at once: one of them ends it.
      const runs = await Promise.all([
        endLapsedResends(bindings, now + 2),
        endLapsedResends(bindings, now + 2),
      ]);
      expect(runs.sort()).toEqual([0, 1]);
      await endLapsedResends(bindings, now + 3);
      const [mail, ...more] = await mails(f);
      expect(more).toEqual([]);
      expect(mail).toMatchObject({
        userId: f.claimant.id,
        kind: "payout_failed",
        subject: "红包站：《转入测试》的奖励发放失败",
      });
      expect(said(mail?.body ?? "")).toContain(said(words));
      expect(mail?.body).not.toContain("余额不足");
    },
  );

  it("the claimant still, once, when the read for it failed as the payment ended", async () => {
    const f = await stopped("self_payment");
    let failed = 0;
    const DB = new Proxy(env.DB, {
      get(db, key) {
        if (key !== "prepare") {
          const value = Reflect.get(db, key);
          return typeof value === "function" ? value.bind(db) : value;
        }
        return (sql: string) => {
          if (sql.includes("t.amount_minor AS minor")) {
            failed += 1;
            throw new Error("D1_ERROR: overloaded");
          }
          return db.prepare(sql);
        };
      },
    });
    vi.spyOn(console, "error").mockImplementation(() => {});
    expect(await endLapsedResends({ ...bindings, DB }, now + 2)).toBe(1);
    expect(failed).toBe(1);
    expect(await stateOf(f.payment.id)).toMatchObject({ status: "failed" });
    expect(await mails(f)).toEqual([]);
    for (const at of [now + 300_000, now + 600_000])
      expect(await endLapsedResends(bindings, at)).toBe(0);
    expect(await mails(f)).toHaveLength(1);
    const plan = (
      await env.DB.prepare(`EXPLAIN QUERY PLAN ${UNTOLD_REFUSALS_SQL}`)
        .bind(now, now, now)
        .all<{ detail: string }>()
    ).results.map((row) => row.detail);
    expect(plan.filter((step) => /^SCAN/.test(step))).toEqual([]);
    expect(plan.find((step) => /^SEARCH p /.test(step))).toMatch(
      /\(status=\? AND created_at>\?\)/,
    );
  });

  it("the open pages at once, though the read for who was not told fails", async () => {
    const f = await stopped("self_payment");
    const DB = new Proxy(env.DB, {
      get(db, key) {
        if (key !== "prepare") {
          const value = Reflect.get(db, key);
          return typeof value === "function" ? value.bind(db) : value;
        }
        return (sql: string) => {
          if (sql === UNTOLD_REFUSALS_SQL)
            throw new Error("D1_ERROR: overloaded");
          return db.prepare(sql);
        };
      },
    });
    const told = vi.spyOn(console, "info").mockImplementation(() => {});
    await expect(
      endLapsedResends({ ...bindings, DB }, now + 2),
    ).rejects.toThrow("overloaded");
    // Logged as its pages are told, in the same step.
    expect(told.mock.calls.flat().join()).toContain(f.payment.id);
    expect(await stateOf(f.payment.id)).toMatchObject({ status: "failed" });
    expect(await mails(f)).toEqual([]);
    expect(await endLapsedResends(bindings, now + 300_000)).toBe(0);
    expect(await mails(f)).toHaveLength(1);
  });

  it("nobody, when Credit refused it more than 7 days ago", async () => {
    const [lately, longAgo] = [
      await stopped("validation"),
      await stopped("validation"),
    ];
    await run(
      "UPDATE payment_attempts SET finished_at=finished_at-1 WHERE task_id=?",
      longAgo.payment.id,
    );
    // refused() has it answered at now + 1.
    expect(await endLapsedResends(bindings, now + 1 + 7 * DAY_MS)).toBe(2);
    expect(await stateOf(longAgo.payment.id)).toMatchObject({
      status: "failed",
    });
    expect(await mails(longAgo)).toEqual([]);
    expect(await mails(lately)).toHaveLength(1);
  });
});

describe("as read everywhere", () => {
  const cookie = async (userId: string) => {
    const token = id();
    await createDb(env.DB)
      .insert(sessions)
      .values({
        tokenHash: await sha256Hex(`hb.session-token.v1:${token}`),
        userId,
        csrfToken: id(),
        createdAt: new Date(now),
        lastSeenAt: new Date(now),
        expiresAt: new Date(now + DAY_MS),
      });
    return `hb_session=${token}`;
  };
  const admin = async <T>(path: string) => {
    const response = await app.request(
      `${origin}/api/admin/${path}`,
      { headers: { Cookie: await cookie(siteOwner.id) } },
      { ...bindings, ADMIN_LINUX_DO_IDS: siteOwner.externalId },
    );
    expect(response.status, path).toBe(200);
    return (await response.json()) as T;
  };
  /** What its card on 广场 says; this file's 红包 fill more than a page. */
  async function onSquare(activityId: string, viewer: string) {
    let cursor: string | undefined;
    do {
      const page = await listSquare(bindings, "all", viewer, cursor);
      const card = page.items.find((item) => item.id === activityId);
      if (card) return card.myClaim?.paymentState;
      cursor = page.nextCursor ?? undefined;
    } while (cursor);
    return null;
  }
  /** Everything that counts, lists or sums a payment, of this one. */
  async function everywhere(f: Claimed) {
    const { sender, claimant, activityId, shop } = f;
    const listed = async (filter?: "open" | "attention" | "failed") => {
      const list = await listAccountPayments(bindings, sender.id, filter);
      return [list.total, list.items.map((item) => item.status)];
    };
    const list = await listAccountPayments(bindings, sender.id);
    const participations = async (payout?: "waiting") => {
      const page = await listParticipations(
        bindings,
        claimant.id,
        undefined,
        payout ? { payout } : {},
      );
      return [
        page.total,
        page.items.map(
          (item) =>
            "payment" in item && (item.payment as { status: string }).status,
        ),
      ];
    };
    const board = async (of: "sent" | "received", viewer: string) =>
      (await rankPage(bindings, { board: of, range: "all" }, viewer)).me
        ?.amount ?? "0.00";
    const targets = await listActivityPayments(bindings, activityId, sender.id);
    const { payment } = await getClaimDetail(bindings, f.claimId, claimant.id);
    const adminPayments = async (query: string) =>
      (
        await admin<AdminPaymentList>(
          `payments?activityId=${activityId}&${query}`,
        )
      ).total;
    const merchant = await env.DB.prepare(
      "SELECT paused_reason AS paused,active_task_id AS task FROM merchants WHERE id=?",
    )
      .bind(shop.id)
      .first();
    return {
      sender: {
        summary: {
          ...list.summary,
          openMerchantIds: list.summary.openMerchantIds.length,
        },
        ofActivity: { ...list.activities[activityId], id: null },
        all: await listed(),
        open: await listed("open"),
        attention: await listed("attention"),
        failed: await listed("failed"),
        targets: targets.items.map((item) => item.status),
        payouts: await payoutSummary(bindings, activityId, sender.id),
        history: await accountHistorySummary(bindings, sender.id),
        rank: await board("sent", sender.id),
      },
      merchant: {
        ...merchant,
        usage: await readMerchantUsage(bindings, shop.id),
        impact: (
          await readMerchantImpact(bindings, { id: shop.id, version: 1 })
        ).impact,
      },
      claimant: {
        payment: payment?.status,
        resend: payment?.resendUntil,
        convert: payment?.convert,
        listed: await participations(),
        waiting: await participations("waiting"),
        history: await accountHistorySummary(bindings, claimant.id),
        rank: await board("received", claimant.id),
        square: await onSquare(activityId, claimant.id),
      },
      live: (await liveWaiting(bindings, activityId, sender.id)).size,
      admin: {
        waiting: await adminPayments("anomaly=waiting"),
        attention: await adminPayments("status=attention"),
        open: await adminPayments("status=open"),
        failed: await adminPayments("status=failed"),
        payments: (
          await admin<{ activity: { payments: Record<string, number> } }>(
            `activities/${activityId}`,
          )
        ).activity.payments,
      },
    };
  }
  const alarms = async () => {
    const { reminders, waiting } = await admin<AdminOverview>("overview");
    return { reminders, waiting };
  };

  it("counts it as one that ended for 收款人不存在, on every page", async () => {
    const quiet = await alarms();
    const lost = await stopped("recipient");
    const lapsed = PAYMENT_RESEND_WINDOW_MS + 60_000;
    expect(await endLapsedResends(bindings, now + lapsed)).toBe(1);
    const expected = await everywhere(lost);
    expect(expected).toMatchObject({
      sender: {
        summary: {
          openCount: 0,
          attentionCount: 0,
          heldCount: 0,
          failedCount: 1,
        },
        open: [0, []],
        attention: [0, []],
        failed: [1, ["failed"]],
        payouts: {
          confirmed: { count: 0 },
          open: { count: 0 },
          failed: { count: 1, amount: "18.80" },
          moving: 0,
        },
        history: { sentAmount: "0.00" },
        rank: "0.00",
      },
      merchant: {
        paused: null,
        task: null,
        usage: { openPayments: 0, failedPayments: 1, confirmedAmount: "0.00" },
        impact: { pendingPayments: 0 },
      },
      claimant: {
        payment: "failed",
        waiting: [0, []],
        history: { receivedAmount: "0.00", pendingCount: 0 },
        rank: "0.00",
        square: "failed",
      },
      live: 0,
      admin: { waiting: 0, attention: 0, open: 0, failed: 1 },
    });
    for (const reason of REASONS) {
      const f = await stopped(reason);
      expect(await endLapsedResends(bindings, now + 2)).toBe(1);
      expect(await everywhere(f), reason).toEqual(expected);
    }
    expect(await alarms()).toEqual(quiet);
  });

  it("until the job comes, stays 发放异常 to its sender, and asks nothing of the 站长", async () => {
    const quiet = await alarms();
    for (const reason of REASONS) {
      const f = await stopped(reason);
      expect(await everywhere(f)).toMatchObject({
        sender: {
          summary: {
            openCount: 1,
            attentionCount: 1,
            heldCount: 0,
            failedCount: 0,
          },
          attention: [1, ["attention"]],
          payouts: { open: { count: 1 }, moving: 1 },
        },
        merchant: { paused: null, task: null },
        claimant: {
          payment: "attention",
          resend: undefined,
          convert: undefined,
        },
        // Both pages stay on the live channel, and hear the end.
        live: 2,
        admin: { waiting: 0, attention: 1, open: 1 },
      });
    }
    expect((await alarms()).waiting).toEqual(quiet.waiting);
    expect(await endLapsedResends(bindings, now + 2)).toBe(2);

    // One the job may not end is the 站长's to look at, as before.
    const kept = await stopped("self_payment");
    await attempt(kept.payment.id, {
      outcome: "rejected",
      reason: kept.reason,
    });
    expect((await everywhere(kept)).admin).toMatchObject({ waiting: 1 });
    expect((await alarms()).waiting.payments.attention).toBe(
      quiet.waiting.payments.attention + 1,
    );
  });

  it("leaves a conversion's payment, refused so, as it was", async () => {
    const c = await converted();
    await refused(c.second.id, "self_payment");
    expect((await everywhere(c)).sender.summary).toMatchObject({
      attentionCount: 0,
      heldCount: 1,
    });
  });
});
