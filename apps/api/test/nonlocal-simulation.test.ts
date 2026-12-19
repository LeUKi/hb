import { env } from "cloudflare:test";
import { emptyActivityInput, type LdcActivityInput } from "@hb/contracts";
import { describe, expect, it, vi } from "vitest";
import { getClaimDetail } from "../src/activities/claim-queries";
import {
  claimActivity,
  completeClaimSubmission,
  prepareClaimSubmission,
} from "../src/activities/claim-service";
import {
  createActivity,
  getManagedActivity,
  getPublicActivity,
  openActivity,
  updateActivity,
} from "../src/activities/service";
import { createDb } from "../src/db/client";
import { users } from "../src/db/schema";
import type { ApiBindings } from "../src/env";
import { convertClaimPayment } from "../src/payments/convert";
import { createMerchant } from "../src/payments/merchants";
import { endLapsedResends, resendClaimPayment } from "../src/payments/resend";
import { runMerchantCycle } from "../src/payments/scheduler";

const local = { ...env, APP_ENV: "local" } as ApiBindings;
const externalEnvironments = ["staging", "production", undefined] as const;
function external(APP_ENV: (typeof externalEnvironments)[number]) {
  return { ...env, APP_ENV, LDC_NETWORK_MODE: "live" } as ApiBindings;
}
async function actor() {
  const id = crypto.randomUUID(),
    now = new Date();
  await createDb(env.DB).insert(users).values({
    id,
    externalId: id,
    username: id,
    displayName: "simulation test",
    createdAt: now,
    updatedAt: now,
  });
  return id;
}
async function fixture(open = true) {
  const owner = await actor(),
    recipient = await actor();
  const merchant = await createMerchant(local, owner, {
    requestId: crypto.randomUUID(),
    mode: "simulation",
    clientId: `sim_${crypto.randomUUID()}`,
    label: "isolated simulation",
    secret: "test-only",
  });
  const { rewardType: _type, ...base } = emptyActivityInput();
  const input: LdcActivityInput = {
    ...base,
    title: "historical simulation",
    rewardType: "ldc",
    merchantId: merchant.id,
    passwords: ["Correct123"],
    forceDedicated: true,
    joinSquare: true,
    money: { mode: "fixed", count: 3, totalAmount: "0.30" },
  };
  const draft = await createActivity(local, owner, {
    requestId: crypto.randomUUID(),
    activity: input,
  });
  const activity = open
    ? await openActivity(local, draft.id, owner, draft.version)
    : draft;
  return { owner, recipient, merchant, input, activity };
}
async function counts(id: string) {
  return env.DB.prepare(`SELECT claimed_count AS allocated,
    (SELECT COUNT(*) FROM redemption_submissions WHERE activity_id=?) AS submissions,
    (SELECT COUNT(*) FROM attempt_events WHERE activity_id=?) AS events,
    (SELECT COUNT(*) FROM claims WHERE activity_id=?) AS claims,
    (SELECT COUNT(*) FROM payment_tasks p JOIN claims c ON c.id=p.claim_id WHERE c.activity_id=?) AS tasks
    FROM activities WHERE id=?`)
    .bind(id, id, id, id, id)
    .first();
}
const submit = () => ({
  submissionId: crypto.randomUUID(),
  password: "Correct123",
});

describe("nonlocal historical simulation isolation", () => {
  it.each(externalEnvironments)(
    "does not validate or allocate new simulation claims in %s",
    async (mode) => {
      const f = await fixture();
      await expect(
        claimActivity(external(mode), f.activity.id, f.recipient, submit()),
      ).rejects.toMatchObject({ code: "SIMULATION_NOT_AVAILABLE" });
      expect(await counts(f.activity.id)).toEqual({
        allocated: 0,
        submissions: 0,
        events: 0,
        claims: 0,
        tasks: 0,
      });
    },
  );
  it("does not resume a locally validated simulation submission outside local", async () => {
    const f = await fixture(),
      input = submit();
    const pending = await prepareClaimSubmission(
      local,
      f.activity.id,
      f.recipient,
      input,
    );
    for (const mode of externalEnvironments)
      await expect(
        completeClaimSubmission(external(mode), pending),
      ).rejects.toMatchObject({ code: "SIMULATION_NOT_AVAILABLE" });
    expect(await counts(f.activity.id)).toEqual({
      allocated: 0,
      submissions: 1,
      events: 1,
      claims: 0,
      tasks: 0,
    });
    const result = await completeClaimSubmission(local, pending);
    expect(result.result).toBe("claimed");
    expect(await counts(f.activity.id)).toEqual({
      allocated: 1,
      submissions: 1,
      events: 1,
      claims: 1,
      tasks: 1,
    });
  });
  it("preserves reward reads and submission replay after moving out of local", async () => {
    const f = await fixture(),
      input = submit();
    const original = await claimActivity(
      local,
      f.activity.id,
      f.recipient,
      input,
    );
    for (const mode of externalEnvironments) {
      expect(
        await claimActivity(external(mode), f.activity.id, f.recipient, input),
      ).toEqual(original);
      const again = await claimActivity(
        external(mode),
        f.activity.id,
        f.recipient,
        submit(),
      );
      expect(again.result).toBe("already_claimed");
      if ("claim" in original && "claim" in again)
        expect(again.claim.id).toBe(original.claim.id);
      expect(
        await getPublicActivity(external(mode), f.activity.id),
      ).toMatchObject({ id: f.activity.id, paymentMode: "simulation" });
    }
    const saved = (await counts(f.activity.id)) as {
      allocated: number;
      events: number;
      claims: number;
      tasks: number;
    };
    expect(saved).toMatchObject({
      allocated: 1,
      events: 1,
      claims: 1,
      tasks: 1,
    });
  });
  it.each(externalEnvironments)(
    "rejects new simulation drafts and rebindings in %s",
    async (mode) => {
      const f = await fixture(false),
        runtime = external(mode);
      await expect(
        createActivity(runtime, f.owner, {
          requestId: crypto.randomUUID(),
          activity: f.input,
        }),
      ).rejects.toMatchObject({ code: "SIMULATION_NOT_AVAILABLE" });
      await expect(
        updateActivity(runtime, f.activity.id, f.owner, {
          version: f.activity.version,
          activity: { ...f.input, title: "changed" },
        }),
      ).rejects.toMatchObject({ code: "SIMULATION_NOT_AVAILABLE" });
      expect(
        await getManagedActivity(runtime, f.activity.id, f.owner),
      ).toMatchObject({ version: f.activity.version, title: f.input.title });
      const second = await createActivity(local, f.owner, {
        requestId: crypto.randomUUID(),
        activity: { ...f.input, title: "second LDC draft" },
      });
      await expect(
        updateActivity(runtime, second.id, f.owner, {
          version: second.version,
          activity: f.input,
        }),
      ).rejects.toMatchObject({ code: "SIMULATION_NOT_AVAILABLE" });
      expect(
        await getManagedActivity(runtime, second.id, f.owner),
      ).toMatchObject({ version: second.version, rewardType: "ldc" });
    },
  );
});

describe("发放失败转入🐟额 with simulated payments, as on Stage (docs/claim-convert-design.md §10)", () => {
  const stage = {
    ...env,
    APP_ENV: "staging",
    STAGE_SIMULATED_PAYMENTS: "true",
  } as ApiBindings;

  /** A 红包 that converts, claimed by one the simulation has no account for. */
  async function claimed() {
    const siteOwner = await actor();
    await env.DB.batch([
      env.DB.prepare(
        "UPDATE merchants SET usage_status='legacy' WHERE kind='platform'",
      ),
      env.DB.prepare(
        `INSERT INTO merchants (id,author_id,request_id,request_digest,client_id,label,mode,kind,created_at,updated_at)
          VALUES (?1,?2,?1,'test','platform_'||?1,'🐟额','real','platform',1,1)`,
      ).bind(crypto.randomUUID(), siteOwner),
      env.DB.prepare(
        "UPDATE balance_settings SET claim_convert_enabled=1,claim_convert_fee_percent=15,version=version+1 WHERE id='global'",
      ),
    ]);
    const f = await fixture(false);
    const saved = await updateActivity(local, f.activity.id, f.owner, {
      version: f.activity.version,
      activity: {
        ...f.input,
        convertToBalance: true,
        money: { mode: "fixed", count: 3, totalAmount: "56.40" },
      },
    });
    await openActivity(local, saved.id, f.owner, saved.version);
    await env.DB.prepare(
      "UPDATE simulation_controls SET scenario='no_recipient' WHERE merchant_id=?",
    )
      .bind(f.merchant.id)
      .run();
    const result = await claimActivity(local, saved.id, f.recipient, submit());
    if (!("claim" in result)) throw new Error("Not claimed");
    return { ...f, siteOwner, claimId: result.claim.id };
  }
  type Claimed = Awaited<ReturnType<typeof claimed>>;
  const payments = async (f: Claimed) =>
    (
      await env.DB.prepare(
        `SELECT status,reason,send_block_reason AS block,recipient_id AS recipient,conversion_id IS NOT NULL AS converted
          FROM payment_tasks WHERE claim_id=? ORDER BY conversion_id IS NOT NULL`,
      )
        .bind(f.claimId)
        .all()
    ).results;
  /** The merchant's rounds, each when it is due, until nothing is to be done. */
  async function settle(f: Claimed) {
    for (let round = 0; round < 8; round++) {
      await env.DB.prepare(
        "UPDATE payment_tasks SET next_run_at=0 WHERE merchant_id=? AND status NOT IN ('attention','confirmed','failed')",
      )
        .bind(f.merchant.id)
        .run();
      if (!(await runMerchantCycle(stage, f.merchant.id)).processed) return;
    }
  }
  const conversion = (f: Claimed) =>
    env.DB.prepare(
      "SELECT status,triggered_by AS trigger,credit_minor AS credit FROM claim_conversions WHERE claim_id=?",
    )
      .bind(f.claimId)
      .first();
  const available = (f: Claimed) =>
    env.DB.prepare(
      "SELECT available_minor AS minor FROM balance_accounts WHERE user_id=?",
    )
      .bind(f.recipient)
      .first<number>("minor");
  const held = {
    status: "attention",
    reason: "recipient",
    block: "recipient",
    converted: 0,
  };

  it("stops the refused payment alone, and credits the 🐟 once the 站长 is paid", async () => {
    const f = await claimed();
    await settle(f);
    expect(await payments(f)).toMatchObject([held]);
    expect(
      await env.DB.prepare(
        "SELECT paused_reason AS paused,active_task_id AS task FROM merchants WHERE id=?",
      )
        .bind(f.merchant.id)
        .first(),
    ).toEqual({ paused: null, task: null });
    expect(
      (await getClaimDetail(stage, f.claimId, f.recipient)).payment,
    ).toMatchObject({
      resendUntil: expect.any(String),
      convert: { credit: "15.98", fee: "2.82", feePercent: 15 },
    });
    await convertClaimPayment(stage, f.recipient, f.claimId, 1598);
    await settle(f);
    expect(await payments(f)).toMatchObject([
      { status: "failed", reason: "converted" },
      {
        status: "confirmed",
        recipient: `simulation:${f.siteOwner}`,
        converted: 1,
      },
    ]);
    expect(await conversion(f)).toEqual({
      status: "done",
      trigger: "claimant",
      credit: 1598,
    });
    expect(await available(f)).toBe(1598);
  });

  it("converts by itself one sent again and refused again", async () => {
    const f = await claimed();
    await settle(f);
    await resendClaimPayment(stage, f.recipient, f.claimId);
    await settle(f);
    expect(await payments(f)).toMatchObject([held]);
    expect(await endLapsedResends(stage)).toBe(1);
    await settle(f);
    expect(await conversion(f)).toMatchObject({
      status: "done",
      trigger: "refused",
    });
    expect(await available(f)).toBe(1598);
  });

  it("has the merchant's own object write the 已转入 letter", async () => {
    const f = await claimed();
    await settle(f);
    await resendClaimPayment(stage, f.recipient, f.claimId);
    await settle(f);
    expect(await endLapsedResends(stage)).toBe(1);
    const merchant = env.MERCHANT_DO.get(
      env.MERCHANT_DO.idFromName(f.merchant.clientId),
    );
    const letters = async () =>
      (
        await env.DB.prepare("SELECT kind FROM notifications WHERE user_id=?")
          .bind(f.recipient)
          .all()
      ).results;
    expect(await letters()).toEqual([]);
    await vi.waitFor(async () => {
      await env.DB.prepare(
        "UPDATE payment_tasks SET next_run_at=0 WHERE merchant_id=? AND status NOT IN ('attention','confirmed','failed')",
      )
        .bind(f.merchant.id)
        .run();
      const response = await merchant.fetch(
        "https://merchant.internal/internal/payments/run",
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ merchantId: f.merchant.id }),
        },
      );
      expect(response.status).toBe(200);
      await response.arrayBuffer();
      expect(await letters()).toEqual([{ kind: "claim_converted" }]);
    }, 10_000);
    expect(await conversion(f)).toMatchObject({ status: "done" });
  });
});
