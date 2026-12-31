import { env } from "cloudflare:test";
import {
  type AccountPaymentDetail,
  type AccountPaymentList,
  type ActivityInput,
  type ActivityList,
  type ActivityPaymentList,
  type ActivityPaymentTargetList,
  type ActivityPayoutSummary,
  ARCHIVE_DELAY_MS,
  type AuthorClaimList,
  type DiscoveryList,
  emptyActivityInput,
  type LdcActivityInput,
  type LdcMoney,
  type ParticipationList,
  type PublicActivity,
  type PublicRecipientList,
  type PublicRegistrationList,
  type RosterPlace,
} from "@hb/contracts";
import { eq } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  publicScopeWithPeople,
  resolveScope,
} from "../src/activities/claim-scope";
import { claimActivity } from "../src/activities/claim-service";
import { refreshTimedDraw } from "../src/activities/draw-service";
import {
  endActivity,
  sweepActivityLifecycle,
} from "../src/activities/lifecycle";
import {
  listActivityRaises,
  listMyRaises,
} from "../src/activities/raise-queries";
import { raiseActivity } from "../src/activities/raise-service";
import { activityProofData } from "../src/activities/random-proof";
import { registerForDraw } from "../src/activities/registration-service";
import {
  createActivity,
  getPublicActivity,
  openActivity,
} from "../src/activities/service";
import { app } from "../src/app";
import { listAdminInvites, listMyInvites } from "../src/balance/invites";
import { listRecords } from "../src/balance/ledger";
import { createDb } from "../src/db/client";
import { activities, sessions, users } from "../src/db/schema";
import type { ApiBindings } from "../src/env";
import { withForumAvatars } from "../src/mini/forum-avatars";
import { createMerchant } from "../src/payments/merchants";
import { sweepPointsPayments } from "../src/points/payments";
import { startOfBeijingMonth } from "../src/runtime/day";
import { sha256Hex } from "../src/security/crypto";
import { findUserByUsername } from "../src/users/find";
import { advanceAttemptCooldown } from "./advance-attempt-cooldown";
import { actor as fishActor, give } from "./code-fixtures";
import * as raises from "./raise-fixtures";
import { resetMerchantHistory } from "./reset-merchant-history";

const origin = "https://hb.example.com";
const bindings: ApiBindings = {
  ...env,
  APP_ORIGIN: origin,
  LDC_TIMED_DRAW_ENABLED: "true",
};
type Actor = { id: string; cookie: string };
let owner: Actor;
let participant: Actor;
let outsider: Actor;
let merchantId: string;

async function actor(): Promise<Actor> {
  const id = crypto.randomUUID();
  const token = crypto.randomUUID();
  const now = new Date();
  const db = createDb(env.DB);
  await db.insert(users).values({
    id,
    externalId: id,
    username: `member_${id}`,
    displayName: `Member ${id}`,
    avatarUrl: `https://avatar.example.com/${id}.png`,
    createdAt: now,
    updatedAt: now,
  });
  await db.insert(sessions).values({
    tokenHash: await sha256Hex(`hb.session-token.v1:${token}`),
    userId: id,
    csrfToken: crypto.randomUUID(),
    createdAt: now,
    lastSeenAt: now,
    expiresAt: new Date(Date.now() + 3600000),
  });
  return { id, cookie: `hb_session=${token}` };
}
function get(path: string, user?: Actor) {
  return app.request(
    `${origin}/api${path}`,
    { headers: user ? { Cookie: user.cookie } : {} },
    bindings,
  );
}
async function data<T>(path: string, user?: Actor): Promise<T> {
  const response = await get(path, user);
  expect(response.status).toBe(200);
  expect(response.headers.get("cache-control")).toBe("no-store");
  return response.json() as Promise<T>;
}
function ldc(
  money: LdcMoney,
  extra: Partial<LdcActivityInput> = {},
): LdcActivityInput {
  const { rewardType: _t, ...base } = emptyActivityInput();
  return {
    ...base,
    title: `LDC ${money.mode}`,
    rewardType: "ldc",
    merchantId,
    passwords: ["FirstPassword", "ActualSource"],
    allocation:
      money.mode === "timed_draw" || money.mode === "random"
        ? "random"
        : "sequential",
    money,
    ...extra,
  };
}
const draw: LdcMoney = {
  mode: "timed_draw",
  algorithm: "double_mean_v1",
  totalAmount: "1.00",
  count: 1,
  participantLimit: null,
  countdownSeconds: 86400,
  distributeFullPool: true,
};
async function create(
  config: ActivityInput = ldc(
    { mode: "fixed", totalAmount: "2.00", count: 2 },
    { title: "LDC fixed", afterClaimInfo: "PRIVATE_CLAIM_NOTE" },
  ),
  open = true,
  author = owner,
) {
  let input = config;
  if (author.id !== owner.id && input.merchantId === merchantId) {
    const merchant = await createMerchant(bindings, author.id, {
      requestId: crypto.randomUUID(),
      clientId: `presentation_${crypto.randomUUID().replaceAll("-", "")}`,
      label: "本地模拟",
      secret: "virtual-only-secret",
    });
    input = { ...input, merchantId: merchant.id };
  }
  const saved = await createActivity(bindings, author.id, {
    requestId: crypto.randomUUID(),
    activity: input,
  });
  return open
    ? openActivity(bindings, saved.id, author.id, saved.version)
    : saved;
}
async function redeem(activityId: string, user = participant) {
  const result = await claimActivity(bindings, activityId, user.id, {
    submissionId: crypto.randomUUID(),
    password: "ActualSource",
  });
  await advanceAttemptCooldown(env.DB, user.id);
  return result;
}
async function register(activityId: string, user = participant) {
  const result = await registerForDraw(bindings, activityId, user.id, {
    submissionId: crypto.randomUUID(),
    password: "ActualSource",
  });
  await advanceAttemptCooldown(env.DB, user.id);
  return result;
}

beforeEach(async () => {
  await resetMerchantHistory(env.DB);
  await env.DB.batch(
    [
      "payment_outbox",
      "payment_attempts",
      "payment_tasks",
      "simulation_orders",
      "simulation_controls",
      "merchant_credentials",
      "global_redemptions",
      "attempt_events",
      "redemption_submissions",
      "activity_draw_plans",
      "activity_registrations",
      "claims",
      "reward_inventory",
      "activity_passwords",
      "activities",
      "merchants",
      "sessions",
      "oauth_attempts",
      "users",
    ].map((table) => env.DB.prepare(`DELETE FROM ${table}`)),
  );
  owner = await actor();
  participant = await actor();
  outsider = await actor();
  merchantId = (
    await createMerchant(bindings, owner.id, {
      requestId: crypto.randomUUID(),
      clientId: `presentation_${crypto.randomUUID()}`,
      label: "Local fixture",
      secret: "fake-only",
    })
  ).id;
});

afterEach(() => vi.restoreAllMocks());

describe("production presentation queries", () => {
  it("filters the square before its 20-row page and reports its complete matching total", async () => {
    const retiredText = await create(
      ldc(
        { mode: "fixed", totalAmount: "1.00", count: 1 },
        { title: "LDC square", passwords: ["ActualSource"], joinSquare: true },
      ),
    );
    const stored = await createDb(env.DB)
      .select()
      .from(activities)
      .where(eq(activities.id, retiredText.id))
      .get();
    if (!stored) throw new Error("Missing fixture");
    await env.DB.prepare("UPDATE activities SET reward_type='text' WHERE id=?")
      .bind(retiredText.id)
      .run();
    for (let index = 0; index < 22; index++)
      await createDb(env.DB)
        .insert(activities)
        .values({
          ...stored,
          id: crypto.randomUUID(),
          creationRequestId: crypto.randomUUID(),
          createdAt: stored.createdAt + index,
          openedAt: (stored.openedAt ?? 0) + index,
          rewardType: "text",
        });
    const fixed = await create(
      ldc(
        { mode: "fixed", totalAmount: "10.00", count: 10 },
        { joinSquare: true, quantityVisibility: "fuzzy" },
      ),
    );
    const fixedPage = await data<DiscoveryList>(
      "/discovery/activities?type=fixed&status=active",
    );
    expect(fixedPage).toMatchObject({ total: 1, nextCursor: null });
    expect(fixedPage.items[0]).toMatchObject({
      id: fixed.id,
      reward: { mode: "fixed", unitAmount: "1.00" },
    });
    expect(fixedPage.items[0]?.reward).not.toHaveProperty("totalAmount");
    expect(fixedPage.items[0]?.reward).not.toHaveProperty("count");
    expect(JSON.stringify(fixedPage)).not.toMatch(
      /FirstPassword|ActualSource|PRIVATE|afterClaimInfo/,
    );
    const square = await data<DiscoveryList>(
      "/discovery/activities?status=active",
    );
    expect(square.total).toBe(1);
    expect(square.items.map((row) => row.id)).toEqual([fixed.id]);
    expect((await get("/discovery/activities?type=text")).status).toBe(400);
    expect((await get("/discovery/activities?type=unknown")).status).toBe(400);
  });

  it("projects public reward schemes without text rewards or custom amount arrays", async () => {
    for (const money of [
      { mode: "fixed", totalAmount: "3.00", count: 3 },
      { mode: "custom", amounts: ["1.00", "2.00"] },
      {
        mode: "random",
        algorithm: "bounded_mean_v1",
        totalAmount: "3.00",
        count: 3,
      },
      draw,
    ] satisfies LdcMoney[]) {
      const activity = await create(ldc(money));
      const detail = await data<{ activity: PublicActivity }>(
        `/activities/${activity.id}`,
      );
      expect(detail.activity.reward?.mode).toBe(money.mode);
      expect(detail.activity.reward).not.toHaveProperty("amounts");
      expect(detail.activity.reward).toHaveProperty("totalAmount");
      if (money.mode === "timed_draw")
        expect(detail.activity.reward).toMatchObject({
          participantLimit: null,
          distributeFullPool: true,
        });
    }
  });

  it.each(["waiting", "settling"] as const)(
    "keeps an expired %s draw active in list filters until real result publication",
    async (state) => {
      const timed = await create(
        ldc(draw, { joinSquare: true, afterEndInfo: "ACTUAL_END_NOTE" }),
      );
      await register(timed.id);
      const deadline = Date.parse(timed.deadlineAt ?? "");
      expect(Number.isSafeInteger(deadline)).toBe(true);
      // Open draw deadlines are immutable. Advance the list's clock instead of changing it.
      vi.spyOn(Date, "now").mockReturnValue(deadline + 10000);
      if (state === "settling")
        await env.DB.prepare(
          "UPDATE activities SET draw_state='settling',draw_closed_at=deadline,ended_at=deadline WHERE id=?",
        )
          .bind(timed.id)
          .run();
      const beforeReads = await createDb(env.DB)
        .select()
        .from(activities)
        .where(eq(activities.id, timed.id))
        .get();
      const square = await data<DiscoveryList>(
        "/discovery/activities?status=active&type=timed_draw",
      );
      expect(square).toMatchObject({ total: 1, nextCursor: null });
      expect(square.items[0]).toMatchObject({
        id: timed.id,
        status: "active",
        draw: { state, winnerCount: null },
      });
      expect(
        (await data<DiscoveryList>("/discovery/activities?status=ended")).items,
      ).toEqual([]);
      const activeCounts = {
        all: 1,
        draft: 0,
        active: 1,
        ended: 0,
        archived: 0,
      };
      const initiated = await data<ActivityList>(
        "/me/activities?status=active&type=timed_draw",
        owner,
      );
      expect(initiated).toMatchObject({ total: 1, statusCounts: activeCounts });
      expect(initiated.items[0]).toMatchObject({
        id: timed.id,
        status: "active",
        draw: { state },
      });
      const participated = await data<ParticipationList>(
        "/me/participations?status=active&type=timed_draw",
        participant,
      );
      expect(participated).toMatchObject({
        total: 1,
        statusCounts: activeCounts,
      });
      expect(participated.items[0]).toMatchObject({
        kind: "registration",
        registration: {
          claim: null,
          activity: {
            id: timed.id,
            status: "active",
            draw: { state },
            createdAt: timed.createdAt,
            author: { id: owner.id },
          },
        },
      });
      const activePaymentActivities = await data<ActivityPaymentList>(
        "/me/payment-activities?status=active",
        owner,
      );
      expect(activePaymentActivities).toMatchObject({
        total: 1,
        items: [{ id: timed.id, status: "active", draw: { state } }],
      });
      expect(
        await data<ActivityPaymentList>(
          "/me/payment-activities?status=ended",
          owner,
        ),
      ).toMatchObject({ total: 0, items: [] });
      // Business detail and its ended-note permission keep their original semantics.
      const detail = await data<{ activity: PublicActivity }>(
        `/activities/${timed.id}`,
      );
      expect(detail.activity.status).toBe("ended");
      expect(detail.activity.afterEndInfo).toBe("ACTUAL_END_NOTE");
      expect(
        await createDb(env.DB)
          .select()
          .from(activities)
          .where(eq(activities.id, timed.id))
          .get(),
      ).toEqual(beforeReads);
      // The real settlement service consumes a persisted close, independently of the list clock.
      if (state === "waiting")
        await env.DB.prepare(
          "UPDATE activities SET ended_at=deadline WHERE id=?",
        )
          .bind(timed.id)
          .run();
      expect(await refreshTimedDraw(bindings, timed.id)).toBe(true);
      const published = await createDb(env.DB)
        .select()
        .from(activities)
        .where(eq(activities.id, timed.id))
        .get();
      expect(published?.drawState).toBe("completed");
      expect(published?.drawPublishedAt).toEqual(expect.any(Number));
      expect(
        (
          await data<{ activity: { status: string } }>(
            `/me/activities/${timed.id}`,
            owner,
          )
        ).activity.status,
      ).toBe("ended");
      expect(
        (await data<DiscoveryList>("/discovery/activities?status=active"))
          .total,
      ).toBe(0);
      const endedSquare = await data<DiscoveryList>(
        "/discovery/activities?status=ended&type=timed_draw",
      );
      expect(endedSquare.total).toBe(1);
      expect(endedSquare.items[0]).toMatchObject({
        id: timed.id,
        status: "ended",
        draw: { state: "completed", winnerCount: 1 },
      });
      const endedCounts = { ...activeCounts, active: 0, ended: 1 };
      const endedInitiated = await data<ActivityList>(
        "/me/activities?status=ended&type=timed_draw",
        owner,
      );
      expect(endedInitiated).toMatchObject({
        total: 1,
        statusCounts: endedCounts,
      });
      expect(endedInitiated.items[0]).toMatchObject({
        id: timed.id,
        status: "ended",
        draw: { state: "completed" },
      });
      const endedParticipated = await data<ParticipationList>(
        "/me/participations?status=ended&type=timed_draw",
        participant,
      );
      expect(endedParticipated).toMatchObject({
        total: 1,
        statusCounts: endedCounts,
      });
      const endedPaymentActivities = await data<ActivityPaymentList>(
        "/me/payment-activities?status=ended",
        owner,
      );
      expect(endedPaymentActivities).toMatchObject({
        total: 1,
        items: [
          { id: timed.id, status: "ended", draw: { state: "completed" } },
        ],
      });
      expect(endedParticipated.items).toHaveLength(1);
      expect(endedParticipated.items[0]).toMatchObject({
        kind: "registration",
        registration: {
          status: "won",
          activity: {
            id: timed.id,
            status: "ended",
            draw: { state: "completed" },
          },
          claim: { rewardType: "ldc", amount: "1.00" },
        },
      });
    },
  );

  it("keeps an old settling draw discoverable until it is explicitly archived", async () => {
    const timed = await create(ldc(draw, { joinSquare: true }));
    await register(timed.id);
    const deadline = Date.parse(timed.deadlineAt ?? "");
    vi.spyOn(Date, "now").mockReturnValue(deadline + ARCHIVE_DELAY_MS + 10000);
    await env.DB.prepare(
      "UPDATE activities SET ended_at=deadline,draw_closed_at=deadline,draw_state='settling' WHERE id=?",
    )
      .bind(timed.id)
      .run();
    const square = await data<DiscoveryList>(
      "/discovery/activities?status=active",
    );
    expect(square.total).toBe(1);
    expect(square.items[0]).toMatchObject({
      id: timed.id,
      status: "active",
      draw: { state: "settling" },
    });
    for (const [path, user] of [
      ["/me/activities?status=active", owner],
      ["/me/participations?status=active", participant],
    ] as const) {
      expect(
        await data<ActivityList | ParticipationList>(path, user),
      ).toMatchObject({
        total: 1,
        statusCounts: { all: 1, active: 1, ended: 0, archived: 0 },
      });
    }
    await env.DB.prepare("UPDATE activities SET archived_at=? WHERE id=?")
      .bind(Date.now(), timed.id)
      .run();
    expect((await data<DiscoveryList>("/discovery/activities")).total).toBe(0);
    expect(
      await data<ActivityList>("/me/activities?status=archived", owner),
    ).toMatchObject({
      total: 1,
      statusCounts: { all: 1, active: 0, ended: 0, archived: 1 },
      items: [{ id: timed.id, status: "archived" }],
    });
  });

  it("keeps an ordinary immediate activity ended after its deadline without a lifecycle sweep", async () => {
    const immediate = await create(
      ldc(
        { mode: "fixed", totalAmount: "2.00", count: 2 },
        { joinSquare: true, afterEndInfo: "ORDINARY_END_NOTE" },
      ),
    );
    await redeem(immediate.id);
    await env.DB.prepare("UPDATE activities SET deadline=? WHERE id=?")
      .bind(Date.now() - 10000, immediate.id)
      .run();
    expect(
      (await data<DiscoveryList>("/discovery/activities?status=active")).total,
    ).toBe(0);
    const square = await data<DiscoveryList>(
      "/discovery/activities?status=ended&type=fixed",
    );
    expect(square.total).toBe(1);
    expect(square.items[0]).toMatchObject({
      id: immediate.id,
      status: "ended",
    });
    expect(square.items[0]).not.toHaveProperty("draw");
    for (const [path, user] of [
      ["/me/activities?status=ended&type=fixed", owner],
      ["/me/participations?status=ended&type=fixed", participant],
    ] as const) {
      expect(
        await data<ActivityList | ParticipationList>(path, user),
      ).toMatchObject({
        total: 1,
        statusCounts: { all: 1, active: 0, ended: 1, archived: 0 },
      });
    }
    const detail = await data<{ activity: PublicActivity }>(
      `/activities/${immediate.id}`,
    );
    expect(detail.activity.status).toBe("ended");
    expect(detail.activity.afterEndInfo).toBe("ORDINARY_END_NOTE");
  });

  it("counts complete author lifecycles and distinct participations independently of filters", async () => {
    await create(undefined, false);
    const active = await create();
    await redeem(active.id);
    const ended = await create();
    await env.DB.prepare(
      "UPDATE activities SET ended_at=?,deadline=? WHERE id=?",
    )
      .bind(Date.now() - 10, Date.now() - 10, ended.id)
      .run();
    const archived = await create();
    await redeem(archived.id);
    await env.DB.prepare("UPDATE activities SET ended_at=? WHERE id=?")
      .bind(Date.now() - ARCHIVE_DELAY_MS - 10000, archived.id)
      .run();
    const timed = await create(ldc({ ...draw, participantLimit: 1 }));
    await register(timed.id);
    await refreshTimedDraw(bindings, timed.id);
    const other = await create(undefined, true, outsider);
    expect(other.id).toBeTruthy();
    const mine = await data<ActivityList>(
      "/me/activities?type=ldc&status=active",
      owner,
    );
    expect(mine.items.map((row) => row.id)).toEqual([active.id]);
    expect(mine.total).toBe(1);
    expect(mine.statusCounts).toEqual({
      all: 5,
      draft: 1,
      active: 1,
      ended: 2,
      archived: 1,
    });
    // 已结束 includes 已归档 (redesign 07 §3).
    const finished = await data<ActivityList>(
      "/me/activities?status=finished",
      owner,
    );
    expect(finished.total).toBe(3);
    expect(new Set(finished.items.map((row) => row.id))).toEqual(
      new Set([ended.id, archived.id, timed.id]),
    );
    // Amounts count every claim and prize, paid or not: two claims and the
    // drawn prize, 1.00 each.
    expect(await data("/me/history-summary", owner)).toEqual({
      initiatedCount: 5,
      participatedCount: 0,
      playedCount: 0,
      sentAmount: "3.00",
      receivedAmount: "0.00",
      raisedCount: 0,
      pendingAmount: "0.00",
      pendingCount: 0,
      sentThisMonth: "3.00",
      receivedThisMonth: "0.00",
    });
    expect(await data("/me/history-summary", participant)).toEqual({
      initiatedCount: 0,
      participatedCount: 3,
      playedCount: 0,
      sentAmount: "0.00",
      receivedAmount: "3.00",
      raisedCount: 0,
      // None of the three is paid yet.
      pendingAmount: "3.00",
      pendingCount: 3,
      sentThisMonth: "0.00",
      receivedThisMonth: "3.00",
    });
    const history = await data<ParticipationList>(
      "/me/participations",
      participant,
    );
    expect(history.total).toBe(3);
    expect(history.items).toHaveLength(3);
    // 还没到账: claims and a won sign-up alike, whose payment is neither
    // done nor failed for good.
    const waiting = (more = "") =>
      data<ParticipationList>(
        `/me/participations?payout=waiting${more}`,
        participant,
      );
    const all = await waiting();
    expect(all).toMatchObject({ total: 3, statusCounts: { all: 3 } });
    expect(all.items.map((item) => item.kind).sort()).toEqual([
      "claim",
      "claim",
      "registration",
    ]);
    expect((await waiting("&status=active")).total).toBe(1);
    const pay = (activityId: string, status: string) =>
      env.DB.prepare(
        "UPDATE payment_tasks SET status=? WHERE claim_id=(SELECT id FROM claims WHERE activity_id=? AND user_id=?)",
      )
        .bind(status, activityId, participant.id)
        .run();
    await pay(active.id, "confirmed");
    await pay(archived.id, "attention");
    expect(await waiting()).toMatchObject({ total: 2 });
    // This calendar month in Beijing: 23:59 of the last day is the month
    // before, 0:00 of the first is this one.
    const month = startOfBeijingMonth();
    const took = (activityId: string, at: number) =>
      env.DB.prepare(
        "UPDATE claims SET claimed_at=? WHERE activity_id=? AND user_id=?",
      )
        .bind(at, activityId, participant.id)
        .run();
    await took(active.id, month - 1);
    await took(archived.id, month);
    expect(await data("/me/history-summary", participant)).toMatchObject({
      receivedAmount: "3.00",
      receivedThisMonth: "2.00",
      pendingAmount: "2.00",
      pendingCount: 2,
    });
    expect(await data("/me/history-summary", owner)).toMatchObject({
      sentAmount: "3.00",
      sentThisMonth: "2.00",
    });
    // Failed for good: received by nobody, and nothing left to wait for.
    await pay(archived.id, "failed");
    expect(await data("/me/history-summary", participant)).toMatchObject({
      receivedAmount: "2.00",
      receivedThisMonth: "1.00",
      pendingAmount: "1.00",
      pendingCount: 1,
    });
    expect((await waiting()).items).toMatchObject([
      { kind: "registration", registration: { status: "won" } },
    ]);
    expect(
      (await get("/me/participations?payout=done", participant)).status,
    ).toBe(400);
    const timedHistory = await data<ParticipationList>(
      "/me/participations?type=timed_draw",
      participant,
    );
    expect(timedHistory.items).toHaveLength(1);
    expect(timedHistory.items[0]).toMatchObject({
      kind: "registration",
      registration: {
        sourcePassword: "ActualSource",
        status: "won",
        claim: { amount: "1.00", payment: { confirmedAt: null } },
      },
    });
    expect(
      (await data<ParticipationList>("/me/participations", outsider)).items,
    ).toEqual([]);
    expect((await get("/me/history-summary")).status).toBe(401);
  });

  it("projects current safe author profiles and activity creation times across participation authors", async () => {
    const first = await create();
    const second = await create(undefined, true, outsider);
    await redeem(first.id);
    await redeem(second.id);
    await createDb(env.DB)
      .update(users)
      .set({ username: "renamed_author", displayName: "Renamed Author" })
      .where(eq(users.id, outsider.id));
    const history = await data<ParticipationList>(
      "/me/participations",
      participant,
    );
    expect(history.items).toHaveLength(2);
    for (const item of history.items) {
      if (item.kind !== "claim") throw new Error("Expected ordinary claim");
      const activity = item.claim.activity;
      const saved = activity.id === first.id ? first : second;
      const authorId = activity.id === first.id ? owner.id : outsider.id;
      expect(activity.createdAt).toBe(saved.createdAt);
      expect(activity.author).toMatchObject({ id: authorId });
      expect(Object.keys(activity.author ?? {}).sort()).toEqual([
        "avatarUrl",
        "displayName",
        "id",
        "username",
      ]);
      if (activity.id === second.id)
        expect(activity.author).toMatchObject({
          username: "renamed_author",
          displayName: "Renamed Author",
        });
    }
  });

  it("returns actual successful passwords and LDC summaries without decrypting private text", async () => {
    const text = await create();
    await redeem(text.id);
    const money = await create(
      ldc(
        { mode: "fixed", totalAmount: "2.00", count: 2 },
        { quantityVisibility: "fuzzy" },
      ),
    );
    await redeem(money.id);

    const history = await data<ParticipationList>(
      "/me/participations",
      participant,
    );
    expect(history.total).toBe(2);
    for (const item of history.items) {
      if (item.kind !== "claim") throw new Error("Expected ordinary claim");
      expect(item.claim.sourcePassword).toBe("ActualSource");
      expect(item.claim.activity.deadlineAt).toMatch(/^\d{4}-/);
      expect(item.claim).not.toHaveProperty("text");
      expect(item.claim).not.toHaveProperty("afterClaimInfo");
      if (item.claim.rewardType === "ldc") {
        expect(item.claim).toMatchObject({
          amount: "1.00",
          payment: { status: "pending", confirmedAt: null },
        });
      }
    }
    expect(JSON.stringify(history)).not.toMatch(
      /PRIVATE_TEXT_REWARD|PRIVATE_CLAIM_NOTE|FirstPassword/,
    );
  });

  it("lists the account's payments grouped by 红包, latest first, across pages and filters", async () => {
    const earlier = await create(
      ldc({ mode: "fixed", totalAmount: "4.00", count: 4 }),
    );
    const later = await create(
      ldc({ mode: "fixed", totalAmount: "22.00", count: 22 }),
    );
    const entrants = await Promise.all(Array.from({ length: 22 }, actor));
    for (const user of entrants.slice(0, 4)) await redeem(earlier.id, user);
    for (const user of entrants) await redeem(later.id, user);
    await create(undefined, true, outsider);
    // One confirmed and one paused payment in the earlier 红包.
    await env.DB.prepare(
      `UPDATE payment_tasks SET status=CASE WHEN id=(SELECT MIN(p.id) FROM payment_tasks p JOIN claims c ON c.id=p.claim_id WHERE c.activity_id=?1) THEN 'confirmed' ELSE 'attention' END,
        confirmed_at=CASE WHEN id=(SELECT MIN(p.id) FROM payment_tasks p JOIN claims c ON c.id=p.claim_id WHERE c.activity_id=?1) THEN created_at+100 END
        WHERE id IN (SELECT p.id FROM payment_tasks p JOIN claims c ON c.id=p.claim_id WHERE c.activity_id=?1 ORDER BY p.id LIMIT 2)`,
    )
      .bind(earlier.id)
      .run();

    const first = await data<AccountPaymentList>("/me/payments", owner);
    expect(first.total).toBe(26);
    expect(first.summary).toEqual({
      confirmedAmount: "1.00",
      confirmedCount: 1,
      openAmount: "25.00",
      openCount: 25,
      attentionCount: 1,
      heldCount: 0,
      failedCount: 0,
      repairableCount: 0,
      firstRepairableId: null,
      openMerchantIds: [merchantId],
    });
    expect(first.items).toHaveLength(20);
    // The 红包 paid most recently comes first, its payments together.
    expect(first.items.every((item) => item.activityId === later.id)).toBe(
      true,
    );
    expect(first.items[0]?.recipientProfile.username).toBeTruthy();
    expect(Object.keys(first.activities)).toEqual([later.id]);
    const second = await data<AccountPaymentList>(
      `/me/payments?cursor=${encodeURIComponent(first.nextCursor ?? "")}`,
      owner,
    );
    expect(second.items.map((item) => item.activityId)).toEqual([
      later.id,
      later.id,
      ...Array<string>(4).fill(earlier.id),
    ]);
    expect(second.nextCursor).toBeNull();
    expect(
      new Set([...first.items, ...second.items].map((item) => item.id)).size,
    ).toBe(26);
    // How far the 红包 is, whatever part of it this page holds.
    expect(second.activities[earlier.id]).toMatchObject({
      id: earlier.id,
      confirmedAmount: "1.00",
      confirmedCount: 1,
      openCount: 3,
      failedCount: 0,
    });

    const confirmed = await data<AccountPaymentList>(
      "/me/payments?status=confirmed",
      owner,
    );
    expect(confirmed.total).toBe(1);
    expect(confirmed.items.map((item) => item.status)).toEqual(["confirmed"]);
    const one = await data<AccountPaymentList>(
      `/me/payments?activity=${earlier.id}&status=open`,
      owner,
    );
    expect(one.total).toBe(3);
    expect(one.summary).toMatchObject({ confirmedCount: 1, openCount: 3 });
    const stopped = await data<AccountPaymentList>(
      "/me/payments?status=attention",
      owner,
    );
    expect(stopped.total).toBe(1);
    expect(stopped.items.map((item) => item.status)).toEqual(["attention"]);
    expect(
      (await data<AccountPaymentList>("/me/payments", outsider)).total,
    ).toBe(0);
    expect((await get("/me/payments?status=pending", owner)).status).toBe(400);
    expect(
      (
        await get(
          `/me/payments?cursor=${encodeURIComponent(first.nextCursor ?? "")}&status=open`,
          owner,
        )
      ).status,
    ).toBe(400);

    // The merchant page's numbers: both 红包 are sold out, so none runs.
    expect(await data(`/me/merchants/${merchantId}/usage`, owner)).toEqual({
      activities: 2,
      activeActivities: 0,
      payments: 26,
      openPayments: 25,
      openAmount: "25.00",
      failedPayments: 0,
      confirmedAmount: "1.00",
    });
    expect(
      (await get(`/me/merchants/${merchantId}/usage`, outsider)).status,
    ).toBe(404);

    const paused = one.items.find((item) => item.status === "attention");
    const detail = await data<AccountPaymentDetail>(
      `/me/payments/${paused?.id}`,
      owner,
    );
    expect(detail.payment).toMatchObject({
      id: paused?.id,
      status: "attention",
    });
    expect(detail.merchant.id).toBe(paused?.merchantId);
    expect(detail.activity).toEqual({
      id: earlier.id,
      title: earlier.title,
      draw: false,
    });
    expect((await get(`/me/payments/${paused?.id}`, outsider)).status).toBe(
      404,
    );
    expect((await get(`/me/payments/${paused?.id}`)).status).toBe(401);
  });

  it("finds the account's payments by the claimant's name or the 本站业务号, within a filter and a 红包", async () => {
    const small = await create(
      ldc({ mode: "fixed", totalAmount: "3.00", count: 3 }),
    );
    const large = await create(
      ldc({ mode: "fixed", totalAmount: "21.00", count: 21 }),
    );
    const entrants = await Promise.all(Array.from({ length: 21 }, actor));
    const tag = crypto.randomUUID().slice(0, 8);
    // 21 of one name; one of them has a _ in theirs, and 小满 a name of her own.
    await env.DB.batch(
      entrants.map((user, index) =>
        env.DB.prepare(
          "UPDATE users SET username=?,display_name=? WHERE id=?",
        ).bind(
          index === 0 ? `Li_n${tag}` : `lixn${tag}${index}`,
          index === 1 ? `小满${tag}` : `momo${tag}`,
          user.id,
        ),
      ),
    );
    for (const user of entrants.slice(0, 3)) await redeem(small.id, user);
    for (const user of entrants) await redeem(large.id, user);
    const find = (q: string, more = "") =>
      data<AccountPaymentList>(
        `/me/payments?q=${encodeURIComponent(q)}${more}`,
        owner,
      );
    // By @用户名, in any case, a _ being itself; still grouped by 红包, the
    // latest first, and the figures over the list are all of the account's.
    const one = await find(` @li_n${tag} `);
    expect(one.items.map((item) => item.activityId)).toEqual([
      large.id,
      small.id,
    ]);
    expect(one).toMatchObject({
      total: 2,
      nextCursor: null,
      summary: { openCount: 24 },
    });
    expect((await find(`小满${tag}`)).total).toBe(2);
    // Longer than D1's LIKE takes.
    expect((await find("啊".repeat(60))).items).toEqual([]);
    // More than a batch: counted, and gone on from where it stopped.
    const all = await find(tag);
    expect(all).toMatchObject({ total: 24 });
    expect(all.items).toHaveLength(20);
    const rest = await find(
      tag,
      `&cursor=${encodeURIComponent(all.nextCursor ?? "")}`,
    );
    expect(rest).toMatchObject({ total: 24, nextCursor: null });
    expect(
      new Set([...all.items, ...rest.items].map((item) => item.id)).size,
    ).toBe(24);
    // Another search's place in the list is not this one's.
    expect(
      (
        await get(
          `/me/payments?q=momo&cursor=${encodeURIComponent(all.nextCursor ?? "")}`,
          owner,
        )
      ).status,
    ).toBe(400);
    // The 本站业务号, whole; only the account's own.
    const [target] = all.items;
    const byNumber = await find(target?.businessNo ?? "");
    expect(byNumber.items.map((item) => item.id)).toEqual([target?.id]);
    expect((await find(target?.businessNo.slice(0, -1) ?? "")).total).toBe(0);
    expect(
      (
        await data<AccountPaymentList>(
          `/me/payments?q=${target?.businessNo}`,
          outsider,
        )
      ).total,
    ).toBe(0);
    // With a filter, and within one 红包.
    expect((await find(tag, "&status=confirmed")).total).toBe(0);
    expect((await find(tag, `&status=open&activity=${small.id}`)).total).toBe(
      3,
    );
    expect((await get(`/me/payments?q=${"a".repeat(129)}`, owner)).status).toBe(
      400,
    );
  }, 60_000);

  it("keeps zero-target activities and whole-activity totals across filtered target pages", async () => {
    const selected = await create(
      ldc({
        mode: "custom",
        amounts: Array.from({ length: 24 }, (_, index) => `${index + 1}.00`),
      }),
    );
    const zero = await create(
      ldc({ mode: "fixed", totalAmount: "2.00", count: 2 }),
    );
    await create(ldc({ mode: "fixed", totalAmount: "1.00", count: 1 }), false);
    await create(undefined, true, outsider);
    const entrants = await Promise.all(Array.from({ length: 23 }, actor));
    for (const user of entrants) await redeem(selected.id, user);
    await env.DB.prepare(
      "UPDATE payment_tasks SET status='confirmed',confirmed_at=created_at+100 WHERE id IN (SELECT p.id FROM payment_tasks p JOIN claims c ON c.id=p.claim_id WHERE c.activity_id=? ORDER BY p.amount_minor DESC LIMIT 2)",
    )
      .bind(selected.id)
      .run();
    const activityList = await data<ActivityPaymentList>(
      "/me/payment-activities",
      owner,
    );
    expect(activityList.total).toBe(2);
    expect(new Set(activityList.items.map((row) => row.id))).toEqual(
      new Set([selected.id, zero.id]),
    );
    for (const row of activityList.items)
      expect(row).not.toHaveProperty("summary");
    const first = await data<ActivityPaymentTargetList>(
      `/me/activities/${selected.id}/payments?status=pending`,
      owner,
    );
    expect(first.total).toBe(21);
    expect(first.items).toHaveLength(20);
    expect(first.summary).toEqual({
      totalCount: 23,
      pendingCount: 21,
      confirmedCount: 2,
      pendingAmount: "231.00",
      confirmedAmount: "45.00",
      totalAmount: "276.00",
    });
    expect(first.items[0]?.recipientProfile).toMatchObject({
      username: expect.stringMatching(/^member_/),
    });
    const second = await data<ActivityPaymentTargetList>(
      `/me/activities/${selected.id}/payments?status=pending&cursor=${encodeURIComponent(first.nextCursor ?? "")}`,
      owner,
    );
    expect(second.items).toHaveLength(1);
    expect(second.summary).toEqual(first.summary);
    expect(second.total).toBe(21);
    const confirmed = await data<ActivityPaymentTargetList>(
      `/me/activities/${selected.id}/payments?status=confirmed`,
      owner,
    );
    expect(confirmed.items).toHaveLength(2);
    expect(confirmed.summary).toEqual(first.summary);
    expect(confirmed.items.every((row) => row.confirmedAt !== null)).toBe(true);
    const empty = await data<ActivityPaymentTargetList>(
      `/me/activities/${zero.id}/payments`,
      owner,
    );
    expect(empty.items).toEqual([]);
    expect(empty.total).toBe(0);
    expect(empty.summary.totalAmount).toBe("0.00");
    expect(
      (await get(`/me/activities/${selected.id}/payments`, outsider)).status,
    ).toBe(404);
    expect(
      (
        await get(
          `/me/activities/${zero.id}/payments?status=pending&cursor=${encodeURIComponent(first.nextCursor ?? "")}`,
          owner,
        )
      ).status,
    ).toBe(400);
  });

  it("computes full-roster ties before pagination, oldest first, whatever the retired switches say", async () => {
    const activity = await create(
      ldc({
        mode: "custom",
        amounts: [
          ...Array<string>(21).fill("1.00"),
          "9.00",
          "9.00",
          "5.00",
          "9.00",
        ],
      }),
    );
    const entrants = await Promise.all(Array.from({ length: 24 }, actor));
    for (const user of entrants) await redeem(activity.id, user);
    const first = await data<PublicRecipientList>(
      `/activities/${activity.id}/recipients`,
    );
    expect(first.items).toHaveLength(20);
    expect(first.titles?.highestClaimIds).toHaveLength(2);
    expect(first.titles?.lowestClaimIds).toEqual([]);
    expect(first.items.every((row) => row.title === undefined)).toBe(true);
    const second = await data<PublicRecipientList>(
      `/activities/${activity.id}/recipients?cursor=${encodeURIComponent(first.nextCursor ?? "")}`,
    );
    expect(second.titles).toEqual(first.titles);
    expect(second.items.map((row) => row.amount)).toEqual([
      "1.00",
      "9.00",
      "9.00",
      "5.00",
    ]);
    expect(second.items.filter((row) => row.title === "highest")).toHaveLength(
      2,
    );
    // The sender's own 名单 carries the same titles, row for row.
    const own = await data<AuthorClaimList>(
      `/me/activities/${activity.id}/claims`,
      owner,
    );
    const ownNext = await data<AuthorClaimList>(
      `/me/activities/${activity.id}/claims?cursor=${encodeURIComponent(own.nextCursor ?? "")}`,
      owner,
    );
    const titled = (rows: { id: string; title?: string }[]) =>
      rows.flatMap((row) => (row.title ? [[row.id, row.title]] : []));
    expect(titled([...own.items, ...ownNext.items])).toEqual(
      titled([...first.items, ...second.items]),
    );
    expect(titled([...own.items, ...ownNext.items])).toHaveLength(2);
    await redeem(activity.id, await actor());
    expect(
      (await data<PublicRecipientList>(`/activities/${activity.id}/recipients`))
        .titles?.highestClaimIds,
    ).toEqual([]);
    // Old 红包 may still store the retired switches: they change nothing.
    await env.DB.prepare(
      "UPDATE activities SET config=json_set(config,'$.showRecipientList',json('false'),'$.showRecipientUsername',json('false'),'$.showRecipientTime',json('false'),'$.showRecipientAmount',json('false')) WHERE id=?",
    )
      .bind(activity.id)
      .run();
    const legacy = await data<PublicRecipientList>(
      `/activities/${activity.id}/recipients`,
    );
    expect(legacy.items).toEqual(first.items);
    for (const row of legacy.items) {
      expect(row.username).toMatch(/\S/);
      expect(row).toHaveProperty("amount");
      expect(row).toHaveProperty("claimedAt");
    }
    const detail = await data<{ activity: PublicActivity }>(
      `/activities/${activity.id}`,
    );
    for (const key of [
      "showRecipientList",
      "showRecipientUsername",
      "showRecipientTime",
      "showRecipientAmount",
    ])
      expect(detail.activity).not.toHaveProperty(key);
  });

  it("reads the 名单入口's five people with the 红包, in the 名单's own order", async () => {
    type Detail = { activity: PublicActivity };
    // Claims: the latest five, newest first (the 领取名单 reversed).
    const instant = await create(
      ldc({ mode: "fixed", totalAmount: "0.70", count: 7 }),
    );
    for (let index = 0; index < 7; index++)
      await redeem(instant.id, await actor());
    const recipients = await data<PublicRecipientList>(
      `/activities/${instant.id}/recipients`,
    );
    const claimed = (await data<Detail>(`/activities/${instant.id}`)).activity
      .rosterPreview;
    expect(claimed?.map((person) => person.id)).toEqual(
      recipients.items
        .map((row) => row.id)
        .reverse()
        .slice(0, 5),
    );
    expect(claimed?.[0]?.avatarUrl).toMatch(
      /^https:\/\/avatar\.example\.com\//,
    );
    // A draft has nobody yet, and no preview.
    const draft = await create(undefined, false);
    expect(
      (await data<Detail>(`/activities/${draft.id}`, owner)).activity,
    ).not.toHaveProperty("rosterPreview");

    // An open draw: the latest sign-ups (the 报名名单 reversed).
    const timed = await create(ldc({ ...draw, count: 2 }));
    for (let index = 0; index < 3; index++)
      await register(timed.id, await actor());
    const signUps = await data<PublicRegistrationList>(
      `/activities/${timed.id}/registrations`,
    );
    expect(
      (
        await data<Detail>(`/activities/${timed.id}`)
      ).activity.rosterPreview?.map((person) => person.id),
    ).toEqual(signUps.items.map((row) => row.id).reverse());

    // Drawn: the biggest prizes first, as the 中奖名单 lists them.
    vi.spyOn(Date, "now").mockReturnValue(
      Date.parse(timed.deadlineAt ?? "") + 10000,
    );
    await env.DB.prepare("UPDATE activities SET ended_at=deadline WHERE id=?")
      .bind(timed.id)
      .run();
    expect(await refreshTimedDraw(bindings, timed.id)).toBe(true);
    const winners = await data<PublicRecipientList>(
      `/activities/${timed.id}/recipients`,
    );
    expect(winners.items).toHaveLength(2);
    expect(
      (
        await data<Detail>(`/activities/${timed.id}`)
      ).activity.rosterPreview?.map((person) => person.id),
    ).toEqual(
      [...winners.items]
        .sort((a, b) => Number(b.amount) - Number(a.amount))
        .map((row) => row.id),
    );
  });

  it("gives 手气亡 only once a third person claims; of two, only 手气王", async () => {
    const activity = await create(
      ldc({ mode: "custom", amounts: ["3.00", "1.00", "2.00"] }),
    );
    const best = await actor();
    const worst = await actor();
    const middle = await actor();
    const titles = async () =>
      (await data<PublicRecipientList>(`/activities/${activity.id}/recipients`))
        .titles;
    const claimOf = async (user: Actor) => {
      const result = await redeem(activity.id, user);
      if (!("claim" in result)) throw new Error("Expected a claim");
      return result.claim.id;
    };
    const top = await claimOf(best);
    expect(await titles()).toEqual({ highestClaimIds: [], lowestClaimIds: [] });
    const bottom = await claimOf(worst);
    expect(await titles()).toEqual({
      highestClaimIds: [top],
      lowestClaimIds: [],
    });
    await claimOf(middle);
    expect(await titles()).toEqual({
      highestClaimIds: [top],
      lowestClaimIds: [bottom],
    });
  });

  it("computes speed titles over the whole roster, whatever the retired switches say", async () => {
    const activity = await create(
      ldc({ mode: "fixed", totalAmount: "22.00", count: 22 }),
    );
    if (activity.openedAt === null) throw new Error("Expected opened activity");
    const openedAt = new Date(activity.openedAt).getTime();
    const entrants = await Promise.all(Array.from({ length: 22 }, actor));
    const claimIds: string[] = [];
    for (const user of entrants) {
      const result = await redeem(activity.id, user);
      if (!("claim" in result)) throw new Error("Expected claim");
      claimIds.push(result.claim.id);
    }
    const times = claimIds.map((id, index) => ({
      id,
      time: openedAt + (index < 2 ? 10_000 : 20_000 + index),
    }));
    await env.DB.batch(
      times.map(({ id, time }) =>
        env.DB.prepare("UPDATE claims SET claimed_at=? WHERE id=?").bind(
          time,
          id,
        ),
      ),
    );

    const first = await data<PublicRecipientList>(
      `/activities/${activity.id}/recipients`,
    );
    expect(first.items).toHaveLength(20);
    expect(first.items.map((row) => row.speedTitle)).toEqual([
      "flash",
      "flash",
      ...Array<undefined>(18).fill(undefined),
    ]);
    const second = await data<PublicRecipientList>(
      `/activities/${activity.id}/recipients?cursor=${encodeURIComponent(first.nextCursor ?? "")}`,
    );
    expect(second.items.map((row) => row.speedTitle)).toEqual([
      undefined,
      undefined,
    ]);

    await env.DB.batch(
      claimIds
        .slice(0, 2)
        .map((id) =>
          env.DB.prepare("UPDATE claims SET claimed_at=? WHERE id=?").bind(
            openedAt + 10_001,
            id,
          ),
        ),
    );
    const afterThreshold = await data<PublicRecipientList>(
      `/activities/${activity.id}/recipients`,
    );
    expect(
      afterThreshold.items.slice(0, 3).map((row) => row.speedTitle),
    ).toEqual(["fastest", "fastest", undefined]);

    // Old 红包 may still store the retired switches: they change nothing.
    await env.DB.prepare(
      "UPDATE activities SET config=json_set(config,'$.showRecipientTime',json('false'),'$.showRecipientAmount',json('false')) WHERE id=?",
    )
      .bind(activity.id)
      .run();
    const legacy = await data<PublicRecipientList>(
      `/activities/${activity.id}/recipients`,
    );
    expect(legacy.items).toEqual(afterThreshold.items);
    for (const row of legacy.items) {
      expect(row).toHaveProperty("amount");
      expect(row).toHaveProperty("claimedAt");
    }
    const author = await data<AuthorClaimList>(
      `/me/activities/${activity.id}/claims`,
      owner,
    );
    expect(author.items.slice(0, 3).map((row) => row.speedTitle)).toEqual([
      "fastest",
      "fastest",
      undefined,
    ]);

    await env.DB.prepare("UPDATE claims SET claimed_at=? WHERE id=?")
      .bind(openedAt - 1, claimIds[0])
      .run();
    const preopenIgnored = await data<AuthorClaimList>(
      `/me/activities/${activity.id}/claims`,
      owner,
    );
    expect(preopenIgnored.items[0]?.id).toBe(claimIds[0]);
    expect(
      preopenIgnored.items.slice(0, 2).map((row) => row.speedTitle),
    ).toEqual([undefined, "fastest"]);
  });

  it("does not assign speed titles to automated draw winners", async () => {
    const timed = await create(ldc({ ...draw, participantLimit: 1 }));
    await register(timed.id, await actor());
    await refreshTimedDraw(bindings, timed.id);
    const recipients = await data<PublicRecipientList>(
      `/activities/${timed.id}/recipients`,
    );
    expect(recipients.items).toHaveLength(1);
    expect(recipients.items[0]).not.toHaveProperty("speedTitle");
  });

  it("pages a drawn 限时开奖's winners best prize first, the same for its sender, and tells each their place", async () => {
    // Read by time and sorted 20 at a time in the browser, the first page's
    // best was 第 1 名 until a bigger prize came with the next page.
    const timed = await create(
      ldc({
        ...draw,
        totalAmount: "25.00",
        count: 25,
        participantLimit: 25,
      }),
    );
    const entrants = await Promise.all(Array.from({ length: 25 }, actor));
    for (const user of entrants) await register(timed.id, user);
    expect(
      await data<RosterPlace>(`/activities/${timed.id}/place`, entrants[24]),
    ).toEqual({ registrations: 25 });
    await refreshTimedDraw(bindings, timed.id);
    const pages = async <T extends { nextCursor: string | null }>(
      path: string,
      user?: Actor,
    ) => {
      const first = await data<T>(path, user);
      expect(first.nextCursor).not.toBeNull();
      const second = await data<T>(
        `${path}?cursor=${encodeURIComponent(first.nextCursor ?? "")}`,
        user,
      );
      expect(second.nextCursor).toBeNull();
      return [first, second] as const;
    };
    const shown = await pages<PublicRecipientList>(
      `/activities/${timed.id}/recipients`,
    );
    const winners = shown.flatMap((page) => page.items);
    expect(shown.map((page) => page.items.length)).toEqual([20, 5]);
    expect(new Set(winners.map((row) => row.id)).size).toBe(25);
    const order = (rows: { id: string; amount?: string }[]) =>
      rows.map((row) => [row.id, row.amount]);
    expect(order(winners)).toEqual(
      order(
        [...winners].sort(
          (a, b) =>
            Number(b.amount) - Number(a.amount) ||
            Date.parse(a.claimedAt) - Date.parse(b.claimedAt) ||
            (a.id < b.id ? -1 : 1),
        ),
      ),
    );
    const managed = await pages<AuthorClaimList>(
      `/me/activities/${timed.id}/claims`,
      owner,
    );
    expect(order(managed.flatMap((page) => page.items))).toEqual(
      order(winners),
    );
    const last = entrants.find(
      (user) => `member_${user.id}` === winners[24]?.username,
    );
    expect(
      await data<RosterPlace>(`/activities/${timed.id}/place`, last),
    ).toMatchObject({ claims: 25 });
    expect(
      await data<RosterPlace>(`/activities/${timed.id}/place`, outsider),
    ).toEqual({});
    // A cursor of the other order is refused, not read as this one's.
    const byTime = btoa(
      JSON.stringify({ time: Date.now(), id: crypto.randomUUID() }),
    );
    expect(
      (
        await get(
          `/me/activities/${timed.id}/claims?cursor=${encodeURIComponent(byTime)}`,
          owner,
        )
      ).status,
    ).toBe(400);
  }, 60_000);

  it("tells the sender what a 红包 has paid out, the numbers its 付款记录 has", async () => {
    const activity = await create(
      ldc({ mode: "custom", amounts: ["1.00", "2.00", "4.00", "8.00"] }),
    );
    const path = `/me/activities/${activity.id}/payout-summary`;
    expect(await data<ActivityPayoutSummary>(path, owner)).toEqual({
      confirmed: { count: 0, amount: "0.00" },
      open: { count: 0, amount: "0.00" },
      failed: { count: 0, amount: "0.00" },
      moving: 0,
      claimed: 0,
      registered: null,
    });
    const people = [participant, outsider, await actor()];
    for (const user of people) await redeem(activity.id, user);
    // Their own share is sent to nobody.
    await redeem(activity.id, owner);
    const set = (amount: number, fields: string) =>
      env.DB.prepare(
        `UPDATE payment_tasks SET ${fields} WHERE amount_minor=? AND claim_id IN (SELECT id FROM claims WHERE activity_id=?)`,
      )
        .bind(amount, activity.id)
        .run();
    await set(100, "status='confirmed',confirmed_at=created_at+1");
    await set(200, "status='attention',reason='validation'");
    const summary = await data<ActivityPayoutSummary>(path, owner);
    expect(summary).toEqual({
      confirmed: { count: 1, amount: "1.00" },
      open: { count: 2, amount: "6.00" },
      failed: { count: 0, amount: "0.00" },
      // The one stopped for its sender to look at waits on nobody.
      moving: 1,
      claimed: 4,
      registered: null,
    });
    const { summary: records } = await data<AccountPaymentList>(
      `/me/payments?activity=${activity.id}`,
      owner,
    );
    expect(records).toMatchObject({
      confirmedCount: summary.confirmed.count,
      confirmedAmount: summary.confirmed.amount,
      openCount: summary.open.count,
      openAmount: summary.open.amount,
      failedCount: summary.failed.count,
    });
    expect((await get(path, participant)).status).toBe(404);
    expect((await get(path)).status).toBe(401);
  });

  it("offers a separate public registration roster with 20-row protected cursors", async () => {
    const timed = await create(ldc(draw));
    const entrants = await Promise.all(Array.from({ length: 21 }, actor));
    for (const user of entrants) await register(timed.id, user);
    const first = await data<PublicRegistrationList>(
      `/activities/${timed.id}/registrations`,
    );
    expect(first.items).toHaveLength(20);
    const registeredTimes = first.items.map((row) =>
      Date.parse(row.registeredAt),
    );
    expect(registeredTimes).toEqual([...registeredTimes].sort((a, b) => a - b));
    expect(JSON.stringify(first)).not.toMatch(
      /ActualSource|FirstPassword|passwordId|userId|afterClaimInfo|PRIVATE|claim/,
    );
    const second = await data<PublicRegistrationList>(
      `/activities/${timed.id}/registrations?cursor=${encodeURIComponent(first.nextCursor ?? "")}`,
    );
    expect(second.items).toHaveLength(1);
    const waiting = await data<PublicRecipientList>(
      `/activities/${timed.id}/recipients`,
    );
    expect(waiting.items).toEqual([]);
    expect(waiting.titles).toEqual({ highestClaimIds: [], lowestClaimIds: [] });
    const other = await create(ldc(draw));
    expect(
      (
        await get(
          `/activities/${other.id}/registrations?cursor=${encodeURIComponent(first.nextCursor ?? "")}`,
        )
      ).status,
    ).toBe(400);
    expect(
      (await get(`/me/activities/${timed.id}/registrations`, outsider)).status,
    ).toBe(404);
    await env.DB.prepare(
      "UPDATE activities SET config=json_set(config,'$.showRecipientList',json('false')) WHERE id=?",
    )
      .bind(timed.id)
      .run();
    const stillPublic = await data<PublicRegistrationList>(
      `/activities/${timed.id}/registrations`,
    );
    expect(stillPublic.items).toEqual(first.items);
    expect(stillPublic).not.toHaveProperty("enabled");
    // A draft's is there for whoever has its link (05 §5), and empty.
    const draft = await create(ldc(draw), false);
    const unopened = await get(`/activities/${draft.id}/registrations`);
    expect(unopened.status).toBe(200);
    expect(((await unopened.json()) as { items: unknown[] }).items).toEqual([]);
  });
});

/**
 * What D1 reads while `work` runs, from each statement's and batch's meta
 * (first() is read through all(), which returns the same row with meta).
 */
/** Every statement prepared while the work runs, with what it was bound to. */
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

async function rowsReadDuring(work: () => Promise<unknown>) {
  let rows = 0;
  const statement = Object.getPrototypeOf(env.DB.prepare("SELECT 1"));
  const all = statement.all as D1PreparedStatement["all"];
  const run = statement.run as D1PreparedStatement["run"];
  const batch = env.DB.batch.bind(env.DB);
  vi.spyOn(statement, "all").mockImplementation(async function (
    this: D1PreparedStatement,
  ) {
    const result = await all.call(this);
    rows += result.meta.rows_read ?? 0;
    return result;
  });
  vi.spyOn(statement, "first").mockImplementation(async function (
    this: D1PreparedStatement,
    ...args: unknown[]
  ) {
    const column = args[0] as string | undefined;
    const result = await all.call(this);
    rows += result.meta.rows_read ?? 0;
    const row = (result.results[0] ?? null) as Record<string, unknown> | null;
    return column === undefined ? row : (row?.[column] ?? null);
  });
  vi.spyOn(statement, "run").mockImplementation(async function (
    this: D1PreparedStatement,
  ) {
    const result = await run.call(this);
    rows += result.meta.rows_read ?? 0;
    return result;
  });
  vi.spyOn(env.DB, "batch").mockImplementation(async (statements) => {
    const results = await batch(statements);
    for (const result of results) rows += result.meta.rows_read ?? 0;
    return results;
  });
  try {
    await work();
  } finally {
    vi.restoreAllMocks();
  }
  return rows;
}

describe("自领 (docs/self-claim-design.md)", () => {
  const payments = (activityId: string) =>
    env.DB.prepare(
      "SELECT COUNT(*) AS n FROM payment_tasks p JOIN claims c ON c.id=p.claim_id WHERE c.activity_id=?",
    )
      .bind(activityId)
      .first<number>("n");

  it("gives the sender a share unpaid: 自领的屑 and no other title, in 我参与的, out of the sums and the 排行榜", async () => {
    // In order: the sender takes the biggest share, then three others.
    const activity = await create(
      ldc({ mode: "custom", amounts: ["4.00", "1.00", "3.00", "2.00"] }),
    );
    const own = await redeem(activity.id, owner);
    expect(own).toMatchObject({
      result: "claimed",
      claim: { self: true, amount: "4.00" },
    });
    expect("claim" in own && own.claim.payment).toBeFalsy();
    const others = [await actor(), await actor(), await actor()];
    for (const user of others) await redeem(activity.id, user);
    expect(await payments(activity.id)).toBe(3);
    // 手气王, 手气亡 and the speed title go among the others.
    const list = await data<PublicRecipientList>(
      `/activities/${activity.id}/recipients`,
    );
    expect(
      list.items.map((item) => [
        item.amount,
        item.self ?? false,
        item.title ?? null,
        Boolean(item.speedTitle),
      ]),
    ).toEqual([
      ["4.00", true, null, false],
      ["1.00", false, "lowest", true],
      ["3.00", false, "highest", false],
      ["2.00", false, null, false],
    ]);
    // The sender's own view of the roster says the same.
    const mine = await data<AuthorClaimList>(
      `/me/activities/${activity.id}/claims`,
      owner,
    );
    expect(mine.items.map((item) => item.self ?? false)).toEqual([
      true,
      false,
      false,
      false,
    ]);
    // 我参与的 lists it; the sums and the 排行榜 leave it out.
    const participated = await data<ParticipationList>(
      "/me/participations",
      owner,
    );
    expect(participated.items).toEqual([
      expect.objectContaining({
        kind: "claim",
        claim: expect.objectContaining({ self: true, amount: "4.00" }),
      }),
    ]);
    expect(await data("/me/history-summary", owner)).toMatchObject({
      sentAmount: "6.00",
      receivedAmount: "0.00",
    });
    const sent = (await (
      await get("/rank?board=sent&range=week", owner)
    ).json()) as { items: { me: boolean; amount: string; claims: number }[] };
    expect(sent.items.find((item) => item.me)).toMatchObject({
      amount: "6.00",
      claims: 3,
    });
  }, 60_000);

  it("lets the sender sign up for their own 限时开奖; a prize they draw is not paid", async () => {
    const timed = await create(
      ldc({ ...draw, totalAmount: "2.00", count: 2, participantLimit: 2 }),
    );
    expect(await register(timed.id, owner)).toMatchObject({
      result: "registered",
    });
    await register(timed.id, participant);
    await refreshTimedDraw(bindings, timed.id);
    const winners = await data<PublicRecipientList>(
      `/activities/${timed.id}/recipients`,
    );
    expect(winners.items).toHaveLength(2);
    expect(winners.items.filter((item) => item.self)).toHaveLength(1);
    expect(await payments(timed.id)).toBe(1);
  }, 60_000);

  it("leaves the sender no early end once they took a share, as anyone's would", async () => {
    const activity = await create();
    await redeem(activity.id, owner);
    const version = await env.DB.prepare(
      "SELECT version FROM activities WHERE id=?",
    )
      .bind(activity.id)
      .first<number>("version");
    await expect(
      endActivity(bindings, activity.id, owner.id, version ?? 0),
    ).rejects.toMatchObject({
      code: "INVALID_ACTIVITY",
      message: "已有人领取或报名，不能提前结束",
    });
  });
});

describe("D1 reads that would grow with the data (06 §12)", () => {
  // Four 红包 of eight payments each, all from one merchant.
  async function paid() {
    const made = [];
    for (let index = 0; index < 4; index++)
      made.push(
        await create(ldc({ mode: "fixed", totalAmount: "8.00", count: 8 })),
      );
    const entrants = await Promise.all(Array.from({ length: 8 }, actor));
    for (const activity of made)
      for (const user of entrants) await redeem(activity.id, user);
    return made;
  }

  it("reads the account's payments once each, not once per payment of the 红包", async () => {
    const made = await paid();
    // 32 payments, with the session and the page's 红包: about 560 rows, a
    // claim's payments being found by an index that is not unique (0081).
    // Re-reading each 红包's payments per payment, or the merchant's per
    // 红包, took 1,122.
    const list = await rowsReadDuring(() =>
      data<AccountPaymentList>("/me/payments", owner),
    );
    expect(list).toBeLessThan(650);
    // One 红包's 8: about 106 rows (it was 286).
    const one = await rowsReadDuring(() =>
      data<AccountPaymentList>(`/me/payments?activity=${made[0]?.id}`, owner),
    );
    expect(one).toBeLessThan(180);
    // A search reads each payment's claimant too, by id: one row more each.
    const search = await rowsReadDuring(() =>
      data<AccountPaymentList>("/me/payments?q=nobody-at-all", owner),
    );
    expect(search).toBeLessThan(list + 32);
    // The merchant page's figures, in one pass over its payments.
    const usage = await rowsReadDuring(() =>
      data(`/me/merchants/${merchantId}/usage`, owner),
    );
    expect(usage).toBeLessThan(120);
  }, 60_000);

  it("reads a 红包's 名单, its 统计 and the square by index, not every 红包's rows", async () => {
    // reward_inventory is keyed (activity_id, id): joined by id alone, each
    // 名单 row read every 红包's inventory (2026-10-25: most of D1's reads).
    // The square's guest joins read every claim per 红包 listed (ON 0).
    for (let index = 0; index < 3; index++)
      await create(ldc({ mode: "fixed", totalAmount: "3.00", count: 3 }));
    const shown = await create(
      ldc(
        { mode: "custom", amounts: ["0.10", "0.20", "0.30"] },
        { joinSquare: true },
      ),
    );
    const entrants = await Promise.all(Array.from({ length: 3 }, actor));
    for (const user of entrants) await redeem(shown.id, user);
    const statements = await statementsDuring(async () => {
      await data<PublicRecipientList>(`/activities/${shown.id}/recipients`);
      await data<PublicActivity>(`/activities/${shown.id}`);
      await data<DiscoveryList>("/discovery/activities?status=all");
      await data<DiscoveryList>("/discovery/activities?status=all", owner);
      await data(`/me/activities/${shown.id}/statistics`, owner);
      await data(`/me/activities/${shown.id}/payout-summary`, owner);
      await data(`/activities/${shown.id}/place`, entrants[2]);
      await data<ParticipationList>("/me/participations", entrants[0]);
    });
    // A scan of a table (not of a subquery, or json_each) reads all of it.
    const tables = new Set(
      (
        await env.DB.prepare(
          "SELECT name FROM sqlite_master WHERE type = 'table'",
        ).all<{ name: string }>()
      ).results.map((row) => row.name),
    );
    const scans: string[] = [];
    for (const { sql, params } of statements) {
      if (!/^\s*select/i.test(sql)) continue;
      const aliases = new Map<string, string>();
      for (const [, table, alias] of sql.matchAll(
        /\b(?:FROM|JOIN)\s+"?(\w+)"?\s+(?:AS\s+)?(\w+)/gi,
      ))
        if (table && alias) aliases.set(alias, table);
      const plan = await env.DB.prepare(`EXPLAIN QUERY PLAN ${sql}`)
        .bind(...params)
        .all<{ detail: string }>();
      for (const { detail } of plan.results) {
        const name = /^SCAN (\w+)/.exec(detail)?.[1];
        const table = name && (aliases.get(name) ?? name);
        if (table && tables.has(table))
          scans.push(`${table}: ${detail} in ${sql.slice(0, 80)}`);
      }
    }
    expect(scans).toEqual([]);
    // 发放情况 of a 红包 of three: its three claims, each with its payment
    // and the 红包, whatever else the merchant or the account has.
    const rows = await rowsReadDuring(() =>
      data(`/me/activities/${shown.id}/payout-summary`, owner),
    );
    expect(rows).toBeLessThan(25);
  }, 60_000);

  it("finds people by name through the name's own index, not every user", async () => {
    // With provider='linux_do' beside the name, SQLite took (provider,
    // external_id) for provider=? alone and read every user per lookup
    // (2026-11-10: six of every ten rows the production database read).
    const [first, second] = (await Promise.all(
      Array.from({ length: 2 }, actor),
    )) as [Actor, Actor];
    const name = `member_${first.id}`;
    const scope = {
      users: [
        { username: name, linuxDoId: null },
        { username: "renamed_since", linuxDoId: second.id },
      ],
    };
    const statements = await statementsDuring(async () => {
      await withForumAvatars(bindings, [
        { username: name, avatarUrl: null },
        { username: `member_${second.id}`, avatarUrl: null },
      ]);
      await findUserByUsername(bindings, name.toUpperCase());
      await resolveScope(bindings, scope);
      await publicScopeWithPeople(bindings, scope);
      await listMyInvites(bindings, owner.id);
      await listAdminInvites(bindings, null);
    });
    const everyone: string[] = [];
    for (const { sql, params } of statements) {
      if (!/^\s*select/i.test(sql) || !/\busers\b/.test(sql)) continue;
      const names = new Set(["users"]);
      for (const [, alias] of sql.matchAll(/\busers\s+(?:AS\s+)?(\w+)/gi))
        if (alias && !/^(where|on|left|join|order|union)$/i.test(alias))
          names.add(alias);
      const plan = await env.DB.prepare(`EXPLAIN QUERY PLAN ${sql}`)
        .bind(...params)
        .all<{ detail: string }>();
      for (const { detail } of plan.results) {
        const [, how, table] = /^(SCAN|SEARCH) (\w+)/.exec(detail) ?? [];
        if (
          table &&
          names.has(table) &&
          (how === "SCAN" || detail.endsWith("(provider=?)"))
        )
          everyone.push(
            `${detail} in ${sql.replace(/\s+/g, " ").slice(0, 90)}`,
          );
      }
    }
    expect(everyone).toEqual([]);
  }, 60_000);

  it("reads a draw's five faces and 报名名单 a page at a time, and its winners' users only for the five (sweep 2026-11-21)", async () => {
    // Every read and live push of an open draw sorted all its sign-ups to
    // show five (Q1); a drawn one looked up a user for every winner (Q9).
    const timed = await create(ldc({ ...draw, count: 2 }));
    const entrants = await Promise.all(Array.from({ length: 21 }, actor));
    for (const user of entrants) await register(timed.id, user);
    const plans = async (statements: { sql: string; params: unknown[] }[]) =>
      Promise.all(
        statements.map(async ({ sql, params }) => ({
          sql,
          plan: (
            await env.DB.prepare(`EXPLAIN QUERY PLAN ${sql}`)
              .bind(...params)
              .all<{ id: number; parent: number; detail: string }>()
          ).results,
        })),
      );
    const open = await statementsDuring(async () => {
      await data(`/activities/${timed.id}`);
      const first = await data<PublicRegistrationList>(
        `/activities/${timed.id}/registrations`,
      );
      await data(
        `/activities/${timed.id}/registrations?cursor=${encodeURIComponent(first.nextCursor ?? "")}`,
      );
      await data(`/me/activities/${timed.id}/registrations`, owner);
    });
    const byTime = await plans(
      open.filter(({ sql }) =>
        /order by "activity_registrations"\."registered_at"/.test(sql),
      ),
    );
    // The five faces, both public pages and the sender's.
    expect(byTime).toHaveLength(4);
    for (const { sql, plan } of byTime) {
      const details = plan.map((row) => row.detail).join(" | ");
      expect(details, sql).toMatch(/activity_registrations_activity_time_idx/);
      expect(details, sql).not.toMatch(/TEMP B-TREE/);
    }

    vi.spyOn(Date, "now").mockReturnValue(
      Date.parse(timed.deadlineAt ?? "") + 10000,
    );
    await env.DB.prepare("UPDATE activities SET ended_at=deadline WHERE id=?")
      .bind(timed.id)
      .run();
    expect(await refreshTimedDraw(bindings, timed.id)).toBe(true);
    const drawn = await statementsDuring(() => data(`/activities/${timed.id}`));
    const [preview] = await plans(
      drawn.filter(({ sql }) => /\) "top" inner join "users"/.test(sql)),
    );
    // Users are joined to the five picked, outside the sort of every winner.
    const coroutine = preview?.plan.find((row) =>
      /^CO-ROUTINE top\b/.test(row.detail),
    );
    const userSearch = preview?.plan.find((row) =>
      /^SEARCH users\b/.test(row.detail),
    );
    expect(coroutine).toBeDefined();
    expect(userSearch?.parent).not.toBe(coroutine?.id);
  }, 60_000);

  it("finds 红包 due for the lifecycle sweep without reading every submission", async () => {
    await paid();
    // The four 红包 themselves; not their 32 claims' submissions (it read
    // 39). One more looks for a 到点执行 an ended 红包 left waiting, one for
    // a 定时开放 nothing opened, one for an event a backend pushed that has
    // not run (judge_events_finished_idx).
    const rows = await rowsReadDuring(() => sweepActivityLifecycle(bindings));
    expect(rows).toBeLessThanOrEqual(11);
  }, 60_000);

  it("sweeps from the 红包 and payouts still open, not every one ever made (sweep 2026-11-21)", async () => {
    // Two 红包 running beside more and more archived long ago: the
    // lifecycle sweep walked every one by id, every five minutes (B8). What
    // it reads now stays the same however many are archived.
    await create();
    await create();
    const longAgo = Date.now() - 30 * 86_400_000;
    const archiveMore = async (count: number) => {
      for (let index = 0; index < count; index++) {
        const activity = await create();
        await env.DB.prepare(
          "UPDATE activities SET ended_at=?1,end_reason='expired',archived_at=?1+?2,version=version+1 WHERE id=?3",
        )
          .bind(longAgo, ARCHIVE_DELAY_MS, activity.id)
          .run();
      }
      return rowsReadDuring(() => sweepActivityLifecycle(bindings));
    };
    const few = await archiveMore(4);
    const many = await archiveMore(16);
    expect(many).toBe(few);
    const untouched = await env.DB.prepare(
      "SELECT COUNT(*) AS n FROM activities WHERE ended_at IS NULL",
    ).first<{ n: number }>("n");
    expect(untouched).toBe(2);
    // 三方积分's sweep finds stale leases and lapsed resends by status, not
    // by reading every payout (B5).
    const statements = await statementsDuring(() =>
      sweepPointsPayments(bindings),
    );
    const scans: string[] = [];
    for (const { sql, params } of statements) {
      if (!/\bpoints_payments\b/.test(sql)) continue;
      const plan = await env.DB.prepare(`EXPLAIN QUERY PLAN ${sql}`)
        .bind(...params)
        .all<{ detail: string }>();
      for (const { detail } of plan.results)
        if (/^SCAN points_payments\b/.test(detail))
          scans.push(`${detail} in ${sql.replace(/\s+/g, " ").slice(0, 90)}`);
    }
    expect(statements.some(({ sql }) => /status='held'/.test(sql))).toBe(true);
    expect(scans).toEqual([]);
  }, 60_000);

  // Last: what it leaves in the ledger cannot be deleted before another.
  it("reads and writes a 加注 by index; a 红包 nobody 加注 is claimed as before and read with one row more (raise-design §4.8)", async () => {
    await raises.switches();
    const [admin, author, helper] = await Promise.all([
      fishActor(),
      fishActor(),
      fishActor(),
    ]);
    await give(admin, author, "500.00");
    await give(admin, helper, "500.00");
    const plain = await raises.opened(author, raises.MONEY.random(), {
      allowRaise: undefined,
    });
    const random = await raises.opened(author, raises.MONEY.random());
    const fixed = await raises.opened(author, raises.MONEY.fixed());
    const amount = { kind: "amount", amount: "2.00" } as const;
    const add = (activityId: string, input: raises.RaiseFields) =>
      raiseActivity(raises.bindings, activityId, helper.id, {
        requestId: crypto.randomUUID(),
        ...input,
      });
    // Its 开奖证明 once over: every 加注, and each batch's secret written out.
    const over = await raises.opened(author, raises.MONEY.random());
    await add(over.id, { kind: "shares", count: 2, amount: "4.00" });
    await raises.passDeadline(over.id);
    const statements = await statementsDuring(async () => {
      expect(await activityProofData(raises.bindings, over.id)).toMatchObject({
        version: 3,
        stage: "ended",
      });
      await add(random.id, amount);
      await add(random.id, { kind: "shares", count: 2, amount: "4.00" });
      await add(fixed.id, {
        kind: "amount",
        perShare: "1.00",
        maxAmount: "4.00",
      });
      await listActivityRaises(raises.bindings, random.id);
      await listActivityRaises(raises.bindings, random.id, undefined, "1");
      const mine = await listMyRaises(raises.bindings, helper.id);
      expect(mine.items).toHaveLength(4);
      await listMyRaises(
        raises.bindings,
        helper.id,
        btoa(JSON.stringify({ time: Date.now(), id: random.id })),
      );
      for (const locked of [false, true])
        await listRecords(raises.bindings, author.id, "hongbao", undefined, {
          locked,
        });
    });
    const plans: { sql: string; details: string[] }[] = [];
    for (const { sql, params } of statements) {
      if (!/^\s*(select|with|update|insert)/i.test(sql)) continue;
      const plan = await env.DB.prepare(`EXPLAIN QUERY PLAN ${sql}`)
        .bind(...params)
        .all<{ detail: string }>();
      plans.push({ sql, details: plan.results.map((row) => row.detail) });
    }
    // Only subqueries of its own and the list it brings are walked through.
    const walked = plans.flatMap(({ sql, details }) =>
      details
        .filter(
          (detail) =>
            /^SCAN /.test(detail) &&
            !/^SCAN (json_each|j\b|\(subquery|CONSTANT|\d+ CONSTANT)/.test(
              detail,
            ) &&
            !/VIRTUAL TABLE/.test(detail),
        )
        .map(
          (detail) => `${detail} in ${sql.replace(/\s+/g, " ").slice(0, 90)}`,
        ),
    );
    expect(walked).toEqual([]);
    const used = plans.flatMap(({ details }) => details).join("\n");
    for (const index of [
      "activity_raises_activity_seq_unique",
      "activity_raises_request_unique",
      "activity_raises_activity_user_idx",
      "activity_raises_user_time_idx",
      "balance_entries_raise_idx",
    ])
      expect(used).toContain(index);
    // §4.5: from the list, each share by its key; not the list per share.
    const split =
      plans.find(({ sql }) => /^WITH j\(id, plus\)/.test(sql))?.details ?? [];
    const order = [
      split.findIndex((detail) => /^SCAN j\b/.test(detail)),
      split.findIndex((detail) =>
        /^SEARCH i USING .*\(activity_id=\? AND id=\?\)/.test(detail),
      ),
    ];
    expect(order[0], split.join("\n")).toBeGreaterThanOrEqual(0);
    expect(order[1], split.join("\n")).toBeGreaterThan(order[0] as number);

    // A claim knows nothing of 加注, in either.
    for (const id of [plain.id, random.id]) {
      const taker = await fishActor();
      const during = await statementsDuring(() => raises.take(id, taker));
      expect(during.length).toBeGreaterThan(0);
      expect(
        during.filter(({ sql }) => /activity_raises|raise_enabled/.test(sql)),
      ).toEqual([]);
    }
    // The public read: the settings' one row while it may have one.
    const settingsRows = async (id: string) => {
      const during = await statementsDuring(() =>
        getPublicActivity(raises.bindings, id),
      );
      const rows: number[] = [];
      for (const { sql, params } of during)
        if (/\bbalance_settings\b/.test(sql))
          rows.push(
            (
              await env.DB.prepare(sql)
                .bind(...params)
                .all()
            ).meta.rows_read,
          );
      return rows;
    };
    expect(await settingsRows(plain.id)).toEqual([1]);
    const merchant = await create(
      ldc({ mode: "fixed", totalAmount: "2.00", count: 2 }),
    );
    expect(await settingsRows(merchant.id)).toEqual([]);
    await env.DB.prepare(
      "UPDATE activities SET ended_at=?1,end_reason='expired',version=version+1 WHERE id=?2",
    )
      .bind(Date.now(), plain.id)
      .run();
    expect(await settingsRows(plain.id)).toEqual([]);
  }, 60_000);
});
