import {
  env,
  runDurableObjectAlarm,
  runInDurableObject,
} from "cloudflare:test";
import {
  type ClaimResult,
  emptyActivityInput,
  type LdcActivityInput,
  type TimedDrawMoney,
} from "@hb/contracts";
import { beforeEach, describe, expect, it } from "vitest";
import { getRegistrationDetail } from "../src/activities/registration-queries";
import {
  admitDrawEntry,
  type DrawEntry,
  writeDrawEntries,
} from "../src/activities/registration-service";
import { createActivity, openActivity } from "../src/activities/service";
import { app } from "../src/app";
import { createDb } from "../src/db/client";
import { sessions, users } from "../src/db/schema";
import type { ApiBindings } from "../src/env";
import { createMerchant } from "../src/payments/merchants";
import { activityObject } from "../src/runtime/objects";
import { sha256Hex } from "../src/security/crypto";
import { resetMerchantHistory } from "./reset-merchant-history";

// 限时开奖's sign-ups in their 红包's line (docs/claim-capacity-design.md §3
// 限时开奖的报名): checked outside it, written together in a turn.

const origin = "https://hb.example.com";
const bindings: ApiBindings = {
  ...env,
  APP_ORIGIN: origin,
  LDC_TIMED_DRAW_ENABLED: "true",
};
type Actor = { id: string; cookie: string };
type Answer = ClaimResult & {
  error?: { code: string };
  attemptCooldown?: { nextAllowedAt: number };
};
let owner: Actor;
let merchantId: string;

async function actor(index: number): Promise<Actor> {
  const id = crypto.randomUUID();
  const token = crypto.randomUUID();
  const now = new Date();
  const db = createDb(env.DB);
  await db.insert(users).values({
    id,
    externalId: String(9000 + index),
    username: `Entrant${index}`,
    displayName: `成员 ${index}`,
    avatarUrl: `https://avatar.example.com/${index}.png`,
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

const actors = (count: number) =>
  Promise.all(Array.from({ length: count }, (_, index) => actor(index + 1)));

async function create(
  mode: "password" | "direct",
  money: Partial<TimedDrawMoney> = {},
  extra: Partial<LdcActivityInput> = {},
  open = true,
) {
  const { rewardType: _rewardType, ...base } = emptyActivityInput();
  const saved = await createActivity(bindings, owner.id, {
    requestId: crypto.randomUUID(),
    activity: {
      ...base,
      title: "限时开奖",
      participationMode: mode,
      passwords: mode === "password" ? ["entrykey"] : [],
      rewardType: "ldc",
      allocation: "random",
      merchantId,
      money: {
        mode: "timed_draw",
        algorithm: "double_mean_v1",
        totalAmount: "1.00",
        count: 2,
        participantLimit: null,
        countdownSeconds: 86400,
        distributeFullPool: true,
        ...money,
      },
      ...extra,
    } as LdcActivityInput,
  });
  return open
    ? openActivity(bindings, saved.id, owner.id, saved.version)
    : saved;
}

const direct = () => ({
  submissionId: crypto.randomUUID(),
  participationMode: "direct" as const,
});
const typed = (password = "entrykey") => ({
  submissionId: crypto.randomUUID(),
  password,
});

type Line = {
  send(
    person: Actor,
    input: ReturnType<typeof direct> | ReturnType<typeof typed>,
    via?: string,
  ): Promise<Answer>;
  refresh(): Promise<Response>;
  /** Lets the line go on. */
  release(): void;
  /** How many turns have been asked for since it was held. */
  turns(): number;
};

/** `run` with the 红包's line held until it lets go. */
function held<T>(id: string, run: (line: Line) => Promise<T>) {
  return runInDurableObject(activityObject(bindings, id), async (instance) => {
    const object = instance as unknown as {
      fetch(request: Request): Promise<Response>;
      serialize<R>(action: () => Promise<R>): Promise<R>;
    };
    const serialize = object.serialize.bind(object);
    let release = () => {};
    const letGo = new Promise<void>((resolve) => {
      release = resolve;
    });
    const waiting = serialize(() => letGo);
    let turns = 0;
    object.serialize = (action) => {
      turns += 1;
      return serialize(action);
    };
    const path = `https://activity.internal/internal/activities/${id}`;
    try {
      return await run({
        send: async (person, input, via) =>
          (await (
            await object.fetch(
              new Request(`${path}/claim`, {
                method: "POST",
                headers: {
                  "Content-Type": "application/json",
                  ...(via ? { "X-Hb-Via": via } : {}),
                },
                body: JSON.stringify({ userId: person.id, ...input }),
              }),
            )
          ).json()) as Answer,
        refresh: () =>
          object.fetch(new Request(`${path}/refresh`, { method: "POST" })),
        release: () => release(),
        turns: () => turns,
      });
    } finally {
      release();
      await waiting;
      object.serialize = serialize;
    }
  });
}

const settle = (ms = 400) => new Promise((resolve) => setTimeout(resolve, ms));

/** What this 红包's 名单 has, in the order it is shown. */
async function roster(id: string) {
  const { results } = await env.DB.prepare(
    `SELECT user_id AS userId, ordinal, via FROM activity_registrations
      WHERE activity_id=? ORDER BY registered_at, id`,
  )
    .bind(id)
    .all<{ userId: string; ordinal: number; via: string | null }>();
  return results;
}

const state = (id: string) =>
  env.DB.prepare(
    `SELECT registered_count AS registered, draw_state AS drawState, draw_reason AS reason,
      (SELECT COUNT(*) FROM redemption_submissions WHERE activity_id=activities.id AND outcome='pending') AS pending
      FROM activities WHERE id=?`,
  )
    .bind(id)
    .first();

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
  owner = await actor(0);
  merchantId = (
    await createMerchant(bindings, owner.id, {
      requestId: crypto.randomUUID(),
      clientId: "line_app",
      label: "虚拟商户",
      secret: "fake-only",
    })
  ).id;
});

describe("限时开奖 sign-ups in the line", () => {
  it.each(["direct", "password"] as const)(
    "writes those waiting together, in line order (%s)",
    async (mode) => {
      const activity = await create(mode);
      const people = await actors(25);
      const { answers, turns } = await held(activity.id, async (line) => {
        const sent: Promise<Answer>[] = [];
        for (const [index, person] of people.entries()) {
          sent.push(
            line.send(
              person,
              mode === "direct" ? direct() : typed(),
              index === 3 ? "mini" : undefined,
            ),
          );
          await settle(5);
        }
        await settle();
        line.release();
        return { answers: await Promise.all(sent), turns: line.turns() };
      });
      // 20 in one turn, the rest in the next.
      expect(turns).toBe(2);
      for (const [index, answer] of answers.entries()) {
        expect(answer.result).toBe("registered");
        if (answer.result !== "registered") continue;
        expect(answer.passwordMatched).toBe(mode === "direct" ? null : true);
        expect(answer.attemptCooldown?.nextAllowedAt).toBeGreaterThan(0);
        // The same answer as one read alone.
        expect(answer.registration).toEqual(
          await getRegistrationDetail(
            bindings,
            answer.registration.id,
            (people[index] as Actor).id,
          ),
        );
      }
      const rows = await roster(activity.id);
      expect(rows.map((row) => row.ordinal)).toEqual(
        Array.from({ length: 25 }, (_, index) => index + 1),
      );
      expect(new Set(rows.map((row) => row.userId)).size).toBe(25);
      expect(rows.filter((row) => row.via === "mini")).toEqual([
        expect.objectContaining({ userId: people[3]?.id }),
      ]);
      expect(await state(activity.id)).toMatchObject({
        registered: 25,
        drawState: "waiting",
        pending: 0,
      });
      const events = await env.DB.prepare(
        "SELECT COUNT(*) AS n FROM attempt_events WHERE activity_id=? AND matched=1",
      )
        .bind(activity.id)
        .first<number>("n");
      expect(events).toBe(mode === "direct" ? 0 : 25);
    },
    30_000,
  );

  it("takes no more than the 人数上限 in a turn and tells the rest it is over", async () => {
    const activity = await create("direct", { participantLimit: 3 });
    const people = await actors(5);
    const answers = await held(activity.id, async (line) => {
      const sent = people.map((person) => line.send(person, direct()));
      await settle();
      line.release();
      return Promise.all(sent);
    });
    expect(answers.map((answer) => answer.result).sort()).toEqual([
      "ended",
      "ended",
      "registered",
      "registered",
      "registered",
    ]);
    // Its alarm may have drawn it by now.
    expect(await state(activity.id)).toMatchObject({
      registered: 3,
      reason: "full",
      pending: 0,
    });
    await runInDurableObject(
      activityObject(bindings, activity.id),
      async (_, context) =>
        expect(await context.storage.get("drawActivityId")).toBe(activity.id),
    );
  });

  it("answers what the checks decide while the line is held", async () => {
    const activity = await create("password", {}, { blocked: [] });
    const [first, second, third] = (await actors(3)) as [Actor, Actor, Actor];
    const sent = typed();
    await held(activity.id, async (line) => {
      line.release();
      expect((await line.send(first, sent)).result).toBe("registered");
    });
    await env.DB.prepare(
      "UPDATE activities SET config=json_set(config,'$.blocked',json(?)) WHERE id=?",
    )
      .bind(
        JSON.stringify([{ linuxDoId: "9003", username: "Entrant3" }]),
        activity.id,
      )
      .run();
    await held(activity.id, async (line) => {
      // The same one again, another of theirs, a wrong 口令, one kept out.
      expect((await line.send(first, sent)).result).toBe("registered");
      expect((await line.send(first, typed())).result).toBe(
        "already_registered",
      );
      expect(await line.send(second, typed("wrongkey"))).toMatchObject({
        result: "incorrect",
        passwordMatched: false,
      });
      expect((await line.send(second, typed())).error?.code).toBe(
        "CLAIM_RATE_LIMITED",
      );
      expect((await line.send(third, typed())).error?.code).toBe(
        "CLAIM_BLOCKED",
      );
      expect(line.turns()).toBe(0);
    });
    expect(await state(activity.id)).toMatchObject({
      registered: 1,
      pending: 0,
    });
  });

  it("writes each alone when one of them cannot go along, and only that one fails", async () => {
    const activity = await create("direct");
    const people = await actors(4);
    const refused = people[1] as Actor;
    await env.DB.prepare(`CREATE TRIGGER fixture_entry_refused BEFORE INSERT ON activity_registrations
      WHEN NEW.user_id='${refused.id}' BEGIN SELECT RAISE(ABORT,'fixture entry refused'); END`).run();
    try {
      const answers = await held(activity.id, async (line) => {
        const sent = people.map((person) => line.send(person, direct()));
        await settle();
        line.release();
        return Promise.all(sent);
      });
      expect(answers.map((answer) => answer.result)).toEqual([
        "registered",
        undefined,
        "registered",
        "registered",
      ]);
      expect(answers[1]?.error?.code).toBe("INTERNAL_SERVER_ERROR");
    } finally {
      await env.DB.prepare("DROP TRIGGER fixture_entry_refused").run();
    }
    const rows = await roster(activity.id);
    expect(rows.map((row) => row.ordinal)).toEqual([1, 2, 3]);
    expect(rows.some((row) => row.userId === refused.id)).toBe(false);
    // Nothing of theirs is left, so the same press goes through later.
    expect(await state(activity.id)).toMatchObject({
      registered: 3,
      pending: 0,
    });
  });

  it("checks one again when the 红包 changed while it waited", async () => {
    const activity = await create("direct");
    const [first, second] = (await actors(2)) as [Actor, Actor];
    const answers = await held(activity.id, async (line) => {
      const sent = [first, second].map((person) => line.send(person, direct()));
      await settle();
      await env.DB.prepare(
        "UPDATE activities SET config=json_set(config,'$.blocked',json(?)),version=version+1 WHERE id=?",
      )
        .bind(
          JSON.stringify([{ linuxDoId: "9002", username: "Entrant2" }]),
          activity.id,
        )
        .run();
      line.release();
      return Promise.all(sent);
    });
    expect(answers[0]?.result).toBe("registered");
    expect(answers[1]?.error?.code).toBe("CLAIM_BLOCKED");
    expect(await roster(activity.id)).toHaveLength(1);
  });

  it("tells nobody already in that they are not, when a read fails after a batch", async () => {
    const activity = await create("direct");
    const people = await actors(4);
    const entries: DrawEntry[] = [];
    for (const person of people) {
      const admitted = await admitDrawEntry(
        bindings,
        activity.id,
        person.id,
        direct(),
      );
      if ("entry" in admitted) entries.push(admitted.entry);
    }
    expect(entries).toHaveLength(4);
    // The four together fail, then the second alone, and the read after it.
    let batches = 0;
    let failRead = false;
    const DB = new Proxy(env.DB, {
      get(target, name) {
        if (name === "batch")
          return (statements: D1PreparedStatement[]) => {
            batches += 1;
            failRead = batches === 3;
            return batches === 1 || batches === 3
              ? Promise.reject(new Error("fixture: D1 is unwell"))
              : target.batch(statements);
          };
        if (name === "prepare")
          return (sql: string) => {
            if (failRead && /^select /.test(sql)) {
              failRead = false;
              throw new Error("fixture: D1 is unwell");
            }
            return target.prepare(sql);
          };
        const value = Reflect.get(target, name);
        return typeof value === "function" ? value.bind(target) : value;
      },
    });
    const written = await writeDrawEntries({ ...bindings, DB }, entries);
    expect(written).toEqual([
      { written: expect.any(String) },
      { failed: expect.any(Error), version: expect.any(Number) },
      "again",
      { written: expect.any(String) },
    ]);
    expect((await roster(activity.id)).map((row) => row.userId)).toEqual([
      people[0]?.id,
      people[3]?.id,
    ]);
  });

  it("closes a draw ended early whose object was never told, at the next sign-up", async () => {
    const activity = await create("direct");
    const [person] = (await actors(1)) as [Actor];
    await env.DB.prepare(
      "UPDATE activities SET ended_at=?,end_reason='funds',version=version+1 WHERE id=?",
    )
      .bind(Date.now() - 1000, activity.id)
      .run();
    const object = activityObject(bindings, activity.id);
    await held(activity.id, async (line) => {
      expect((await line.send(person, direct())).result).toBe("ended");
    });
    await settle();
    // Its alarm is for now, not for the deadline a day away, or has run.
    const alarm = await runInDurableObject(object, (_, context) =>
      context.storage.getAlarm(),
    );
    expect(alarm ?? 0).toBeLessThan(Date.now() + 5_000);
    await runDurableObjectAlarm(object);
    expect(await state(activity.id)).toMatchObject({ drawState: "empty" });
  });

  it("opens a timed one for the first to try, who signs up as the rest do", async () => {
    const draft = await create("direct", {}, {}, false);
    await env.DB.prepare("UPDATE activities SET scheduled_open_at=? WHERE id=?")
      .bind(Date.now() - 1000, draft.id)
      .run();
    const people = await actors(3);
    const answers = await held(draft.id, async (line) => {
      const sent = people.map((person) => line.send(person, direct()));
      await settle();
      line.release();
      return Promise.all(sent);
    });
    expect(answers.map((answer) => answer.result)).toEqual([
      "registered",
      "registered",
      "registered",
    ]);
    expect(await state(draft.id)).toMatchObject({ registered: 3 });
  });

  it("reads one's part of a timed draft past its time without a turn", async () => {
    const draft = await create("direct", {}, {}, false);
    await env.DB.prepare("UPDATE activities SET scheduled_open_at=? WHERE id=?")
      .bind(Date.now() - 1000, draft.id)
      .run();
    const [person] = (await actors(1)) as [Actor];
    await held(draft.id, async (line) => {
      const page = await app.request(
        `${origin}/api/activities/${draft.id}/participation`,
        { headers: { Cookie: person.cookie } },
        bindings,
      );
      expect(page.status).toBe(200);
      expect(line.turns()).toBe(0);
    });
  });

  it("shares one refresh among all who wait for it, and a page of an open draw waits for none", async () => {
    const activity = await create("direct");
    const [person] = (await actors(1)) as [Actor];
    await held(activity.id, async (line) => {
      const page = await app.request(
        `${origin}/api/activities/${activity.id}/participation`,
        { headers: { Cookie: person.cookie } },
        bindings,
      );
      expect(page.status).toBe(200);
      expect(line.turns()).toBe(0);
      const asked = [line.refresh(), line.refresh(), line.refresh()];
      await settle(50);
      expect(line.turns()).toBe(1);
      line.release();
      for (const answer of await Promise.all(asked))
        expect(await answer.json()).toEqual({ status: "ok" });
      // One asked after it began is another's.
      expect((await line.refresh()).status).toBe(200);
      expect(line.turns()).toBe(2);
    });
  });
});
