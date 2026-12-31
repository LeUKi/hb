import { env, runInDurableObject } from "cloudflare:test";
import type { ActivityInput } from "@hb/contracts";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createActivity, openActivity } from "../src/activities/service";
import { app } from "../src/app";
import { readAccount } from "../src/balance/ledger";
import type { ApiBindings } from "../src/env";
import { createMerchant } from "../src/payments/merchants";
import { advanceAttemptCooldown } from "./advance-attempt-cooldown";
import {
  type Actor,
  actor,
  bindings,
  check,
  coded,
  give,
  judgeSettings,
  origin,
  plus,
  settings,
} from "./code-fixtures";

// 结算中 (docs/multi-prize-design.md §2) with more people than one call
// settles (judge/ledger.ts settleEnded, 200): whatever ended the 红包, its
// Durable Object goes on until everyone is, without waiting for the sweep.

const GAME = `export function judge(s) {
  const [verb, arg] = s.input.split(" ");
  if (verb === "add") return { add: Number(arg) };
  if (verb === "cash") return { add: Number(arg), settle: true };
  if (verb === "over") return { end: true };
  return {};
}`;
const TESTS = JSON.stringify({
  tests: [{ name: "加", input: "add 10", expect: { pending: 10 } }],
});

let admin: Actor;
let author: Actor;

beforeEach(async () => {
  admin = await actor();
  author = await actor();
  await settings({ hongbao_enabled: 1 });
  await judgeSettings({ enabled: 1 });
  await plus(author);
  await give(admin, author, "20.00");
});

afterEach(() => {
  vi.restoreAllMocks();
});

async function open(
  extra: Partial<ActivityInput> = {},
  on: ApiBindings = bindings,
) {
  const input = {
    ...coded({ totalAmount: "10.00" }, { code: GAME, tests: TESTS }),
    ...extra,
  };
  await check(author, input.judge?.code, input.judge?.tests);
  const saved = await createActivity(on, author.id, {
    requestId: crypto.randomUUID(),
    activity: input,
  });
  return openActivity(on, saved.id, author.id, saved.version);
}

/** So many people judged here, 0.01 LDC pending each (or none). */
async function players(activityId: string, count: number, pending = 1) {
  const now = Date.now();
  const prefix = crypto.randomUUID();
  const numbers = `WITH RECURSIVE n(i) AS (SELECT 0 UNION ALL SELECT i + 1 FROM n WHERE i + 1 < ${count})`;
  await env.DB.batch([
    env.DB.prepare(`${numbers}
      INSERT INTO users (id, external_id, username, display_name, trust_level, created_at, updated_at)
      SELECT ?1 || '-' || i, ?1 || '-' || i, 'p' || i || '_' || substr(?1, 1, 8), 'P' || i, 2, ?2, ?2 FROM n`).bind(
      prefix,
      now,
    ),
    env.DB.prepare(`${numbers}
      INSERT INTO code_judge_people (activity_id, user_id, judged, claimed, first_at, last_at, pending_minor)
      SELECT ?3, ?1 || '-' || i, 1, 0, ?2 + i, ?2 + i, ?4 FROM n`).bind(
      prefix,
      now - 600_000,
      activityId,
      pending,
    ),
  ]);
}

const object = (activityId: string) =>
  env.ACTIVITY_DO.get(env.ACTIVITY_DO.idFromName(activityId));

/** A page on its live channel, so its object wakes at the deadline. */
async function watch(activityId: string, user: Actor) {
  const response = await app.request(
    `${origin}/api/activities/${activityId}/live`,
    { headers: { Upgrade: "websocket", Origin: origin, Cookie: user.cookie } },
    bindings,
  );
  expect(response.status).toBe(101);
  response.webSocket?.accept();
}

/** Asked of its object, as the routes and the sweep ask it. */
async function ask(
  activityId: string,
  operation: string,
  body: object = {},
  status = 200,
) {
  const response = await object(activityId).fetch(
    `https://activity.internal/internal/activities/${activityId}/${operation}`,
    { method: "POST", body: JSON.stringify(body) },
  );
  expect(response.status).toBe(status);
  return response.json();
}

const endsIn = (activityId: string, ms: number) =>
  env.DB.prepare("UPDATE activities SET deadline = ? WHERE id = ?")
    .bind(Date.now() + ms, activityId)
    .run();

const standing = async (activityId: string) =>
  env.DB.prepare(`SELECT a.end_reason AS reason, c.settled_at IS NOT NULL AS done, c.pending_minor AS pending,
      (SELECT COUNT(*) FROM code_judge_people WHERE activity_id = a.id AND settled_at IS NULL) AS unsettled,
      (SELECT COUNT(*) FROM claims WHERE activity_id = a.id) AS claims,
      (SELECT COUNT(DISTINCT user_id) FROM claims WHERE activity_id = a.id) AS people,
      (SELECT COALESCE(SUM(amount_minor), 0) FROM reward_inventory WHERE activity_id = a.id) AS paid
    FROM activities a JOIN activity_code c ON c.activity_id = a.id WHERE a.id = ?`)
    .bind(activityId)
    .first<{
      reason: string | null;
      done: number;
      pending: number;
      unsettled: number;
      claims: number;
      people: number;
      paid: number;
    }>();

const play = (user: Actor, input: string) => ({
  userId: user.id,
  submissionId: crypto.randomUUID(),
  participationMode: "code",
  input,
});

/** Its claim after so many is refused, and the page it is in; undone by the answer. */
async function failAfter(activityId: string, claims: number) {
  await env.DB.prepare(`CREATE TRIGGER test_settle_fails BEFORE INSERT ON claims
    WHEN NEW.activity_id = '${activityId}' AND (SELECT COUNT(*) FROM claims WHERE activity_id = NEW.activity_id) = ${claims}
    BEGIN SELECT RAISE(ABORT, 'test_settle_fails'); END`).run();
  return () => env.DB.prepare("DROP TRIGGER test_settle_fails").run();
}

/** Everyone settled once, 0.01 each, and the rest back with its sender. */
async function settledOnce(activityId: string, count: number, reason: string) {
  await vi.waitFor(
    async () =>
      expect(await standing(activityId)).toMatchObject({
        done: 1,
        unsettled: 0,
      }),
    { timeout: 15_000, interval: 200 },
  );
  expect(await standing(activityId)).toEqual({
    reason,
    done: 1,
    pending: 0,
    unsettled: 0,
    claims: count,
    people: count,
    paid: count,
  });
  expect(await readAccount(bindings, author.id)).toMatchObject({
    availableMinor: 2000 - count,
    lockedMinor: 0,
  });
}

describe("结算中 with more than one call settles", () => {
  it("leaves one waiting on paused claims to the sweep, not to an alarm every moment", async () => {
    const stage = {
      ...bindings,
      APP_ENV: "staging",
      LDC_NETWORK_MODE: "disabled",
      LDC_STOP_NEW_CLAIMS: "true",
    } as const;
    const opened = await open({}, stage);
    await players(opened.id, 3);
    await endsIn(opened.id, -1000);
    const on = (APP_ENV: "production" | "staging") =>
      runInDurableObject(object(opened.id), (instance) => {
        Object.assign(instance, { env: { ...stage, APP_ENV } });
      });
    await on("production");
    await ask(opened.id, "refresh");
    expect(await standing(opened.id)).toMatchObject({
      reason: "expired",
      unsettled: 3,
      claims: 0,
    });
    expect(
      await runInDurableObject(object(opened.id), (_, state) =>
        state.storage.getAlarm(),
      ),
    ).toBeNull();
    // Claims again (here Stage's rule for its own): the next sweep's call.
    await on("staging");
    await ask(opened.id, "refresh");
    await settledOnce(opened.id, 3, "expired");

    // Nobody with anything pending: nothing to pause, all settled at once.
    const empty = await open({}, stage);
    await players(empty.id, 450, 0);
    await endsIn(empty.id, -1000);
    await runInDurableObject(object(empty.id), (instance) => {
      Object.assign(instance, { env: { ...stage, APP_ENV: "production" } });
    });
    await ask(empty.id, "refresh");
    await vi.waitFor(
      async () =>
        expect(await standing(empty.id)).toMatchObject({
          done: 1,
          unsettled: 0,
          claims: 0,
        }),
      { timeout: 15_000, interval: 200 },
    );
  }, 40_000);

  it.each([205, 450])(
    "settles all %i at the deadline",
    async (count) => {
      const opened = await open();
      await players(opened.id, count);
      await endsIn(opened.id, 500);
      await watch(opened.id, await actor());
      await settledOnce(opened.id, count, "expired");
    },
    40_000,
  );

  it("goes on when a judgment ends it", async () => {
    const opened = await open();
    await players(opened.id, 450);
    expect(
      await ask(opened.id, "claim", play(await actor(), "over")),
    ).toMatchObject({ result: "judged" });
    await settledOnce(opened.id, 450, "judge");
  }, 40_000);

  it("goes on when the 站长 stops it", async () => {
    const opened = await open();
    await players(opened.id, 450);
    await ask(opened.id, "stop", { adminId: admin.id });
    await settledOnce(opened.id, 450, "stopped");
  }, 40_000);

  it("goes on when a late submission ends it, nobody watching, whatever its answer", async () => {
    const opened = await open();
    // Settled before the end: told so, not that it is over.
    const settled = await actor();
    await ask(opened.id, "claim", play(settled, "cash 1"));
    await advanceAttemptCooldown(env.DB, settled.id);
    await players(opened.id, 449);
    await endsIn(opened.id, -1000);
    expect(await ask(opened.id, "claim", play(settled, "add 1"))).toMatchObject(
      { result: "already_claimed" },
    );
    await settledOnce(opened.id, 450, "expired");
  }, 40_000);

  // The 251st claim: a page in the second call; the 51st: in the first.
  it.each([
    ["at the deadline, in its second call", 250, "expired"],
    ["at the deadline", 50, "expired"],
    ["when a judgment ends it", 50, "judge"],
    ["when the 站长 stops it", 50, "stopped"],
  ])(
    "goes on after a page fails %s, paying nobody twice",
    async (_, after, reason) => {
      const opened = await open();
      await players(opened.id, 450);
      const mend = await failAfter(opened.id, after);
      try {
        if (reason === "expired") {
          await endsIn(opened.id, 500);
          await watch(opened.id, await actor());
        } else if (reason === "judge")
          await ask(opened.id, "claim", play(await actor(), "over"), 500);
        else await ask(opened.id, "stop", { adminId: admin.id }, 500);
        // The whole page is refused, and those before it stay.
        await vi.waitFor(
          async () =>
            expect(await standing(opened.id)).toMatchObject({
              claims: after - (after % 20),
            }),
          { timeout: 15_000, interval: 200 },
        );
      } finally {
        await mend();
      }
      await settledOnce(opened.id, 450, reason);
    },
    40_000,
  );

  it("makes one payment each for a 商户's, and wakes it without a message for each", async () => {
    const send = vi.spyOn(env.PAYMENT_QUEUE, "send").mockResolvedValue({
      metadata: { metrics: { backlogCount: 0, backlogBytes: 0 } },
    });
    const merchant = await createMerchant(bindings, author.id, {
      requestId: crypto.randomUUID(),
      clientId: `settle_${crypto.randomUUID().replaceAll("-", "")}`,
      label: "结算商户",
      secret: "virtual-only-secret",
    });
    const opened = await open({ funding: "merchant", merchantId: merchant.id });
    await players(opened.id, 205);
    const prepare = vi.spyOn(env.DB, "prepare");
    await endsIn(opened.id, 500);
    await watch(opened.id, await actor());
    await vi.waitFor(
      async () => expect(await standing(opened.id)).toMatchObject({ done: 1 }),
      { timeout: 15_000, interval: 200 },
    );
    // Whom a page pays is read once for all of it: one at a time, 180 people
    // took 17 s where the database is far (2026-12-31).
    const read = prepare.mock.calls.filter(([sql]) =>
      /external_id[^(]* FROM users\b/.test(sql),
    ).length;
    prepare.mockRestore();
    expect(read).toBeGreaterThan(0);
    expect(read).toBeLessThan(30);
    expect(
      await env.DB.prepare(`SELECT COUNT(*) AS payments, COUNT(DISTINCT t.claim_id) AS claims,
          COUNT(DISTINCT t.recipient_id) AS people, SUM(t.amount_minor) AS amount
        FROM payment_tasks t JOIN claims c ON c.id = t.claim_id WHERE c.activity_id = ?`)
        .bind(opened.id)
        .first(),
    ).toEqual({ payments: 205, claims: 205, people: 205, amount: 205 });
    // One of each page's and what an alarm flushes, none twice: the
    // merchant goes on to the rest itself.
    const woken = send.mock.calls.map(
      ([body]) => (body as { taskId: string }).taskId,
    );
    expect(woken.length).toBeGreaterThan(0);
    expect(woken.length).toBeLessThan(50);
    expect(new Set(woken).size).toBe(woken.length);
  }, 40_000);
});
