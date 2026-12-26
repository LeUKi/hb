import { env } from "cloudflare:test";
import type { AdminOverview } from "@hb/contracts";
import { ADMIN_DAYS, ADMIN_DIAGNOSTIC_THRESHOLDS } from "@hb/contracts";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ActivityError } from "../src/activities/errors";
import { adminDays, daysQueries } from "../src/admin/days";
import { overview } from "../src/admin/overview";
import type { ApiBindings } from "../src/env";
import { runScheduledJobs } from "../src/scheduled";

// 网站管理 · 概览 (redesign/07 §10): what it reads and how it says it.

const DAY = 86_400_000;
const HOUR = 3_600_000;
/** 2027-01-15, 12:00 in Beijing. */
const NOON = Date.UTC(2027, 0, 15, 4);

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

async function person(createdAt: number) {
  const id = crypto.randomUUID();
  await env.DB.prepare(
    "INSERT INTO users(id,external_id,username,display_name,created_at,updated_at) VALUES(?,?,?,?,?,?)",
  )
    .bind(
      id,
      BigInt(`0x${id.replaceAll("-", "").slice(0, 12)}`).toString(),
      `day_${id.slice(0, 8)}`,
      "day",
      createdAt,
      createdAt,
    )
    .run();
  return id;
}

async function hongbao(authorId: string, openedAt: number, endedAt?: number) {
  const id = crypto.randomUUID();
  const merchantId = crypto.randomUUID();
  await env.DB.batch([
    env.DB.prepare(`INSERT INTO merchants
      (id,author_id,request_id,request_digest,client_id,label,mode,created_at,updated_at,usage_status)
      VALUES (?,?,?,'digest',?,'Days','simulation',?,?,'legacy')`).bind(
      merchantId,
      authorId,
      merchantId,
      merchantId,
      openedAt,
      openedAt,
    ),
    env.DB.prepare(`INSERT INTO activities
      (id,author_id,creation_request_id,creation_digest,title,force_dedicated,participation_mode,join_square,
       allocation,config,total_count,claimed_count,registered_count,reward_type,payment_mode,merchant_id,
       created_at,updated_at,opened_at,ended_at)
      VALUES (?,?,?,'digest','Days',0,'password',0,'sequential','{}',9,0,0,'ldc','simulation',?,?,?,?,?)`).bind(
      id,
      authorId,
      id,
      merchantId,
      openedAt,
      openedAt,
      openedAt,
      endedAt ?? null,
    ),
  ]);
  return { id, merchantId };
}

async function take(
  of: { id: string; merchantId: string },
  userId: string,
  at: number,
  amountMinor: number,
  status = "confirmed",
) {
  const inventoryId = crypto.randomUUID();
  const claimId = crypto.randomUUID();
  const paymentId = crypto.randomUUID();
  const passwordId = crypto.randomUUID();
  const position = await env.DB.prepare(
    "SELECT COUNT(*) AS n FROM reward_inventory WHERE activity_id=?",
  )
    .bind(of.id)
    .first<number>("n");
  await env.DB.batch([
    env.DB.prepare(
      "INSERT INTO reward_inventory(id,activity_id,position,kind,amount_minor,created_at) VALUES(?,?,?,'ldc',?,?)",
    ).bind(inventoryId, of.id, position ?? 0, amountMinor, at),
    env.DB.prepare(
      "INSERT INTO activity_passwords(id,activity_id,digest,ciphertext,position,created_at) VALUES(?,?,?,'x',?,?)",
    ).bind(passwordId, of.id, passwordId, position ?? 0, at),
    env.DB.prepare(
      "INSERT INTO claims(id,activity_id,user_id,inventory_id,password_id,claimed_at) VALUES(?,?,?,?,?,?)",
    ).bind(claimId, of.id, userId, inventoryId, passwordId, at),
    env.DB.prepare(`INSERT INTO payment_tasks
      (id,claim_id,source,merchant_id,client_id,business_no,recipient_id,recipient_username,amount_minor,mode,status,
       next_run_at,created_at,updated_at)
      VALUES (?,?,'claim',?,?,?,?,'day',?,'simulation',?,?,?,?)`).bind(
      paymentId,
      claimId,
      of.merchantId,
      of.merchantId,
      paymentId,
      `simulation:${userId}`,
      amountMinor,
      status,
      at,
      at,
      at,
    ),
  ]);
  return paymentId;
}

const forget = () =>
  env.DB.prepare("DELETE FROM rank_snapshots WHERE board='site'").run();

/** What each day has more than before `act`: other tests leave rows too. */
async function added(now: number, act: () => Promise<unknown>) {
  await forget();
  const before = await adminDays(env, now);
  await act();
  await forget();
  const after = await adminDays(env, now);
  return {
    before,
    after,
    day(back: number) {
      const [was, is] = [before, after].map((read) => read.days.at(-1 - back));
      if (!was || !is) throw new Error("no such day");
      expect(was.day).toBe(is.day);
      return {
        day: is.day,
        opened: is.opened - was.opened,
        claims: is.claims - was.claims,
        people: is.people - was.people,
        amount: Math.round(Number(is.amount) * 100 - Number(was.amount) * 100),
        failed: is.failed - was.failed,
        users: is.users - was.users,
      };
    },
  };
}

describe("概览 · the last 30 days", () => {
  it("counts each day in Beijing's hours: others' shares, what they came to, less what failed", async () => {
    const read = await added(NOON, async () => {
      const author = await person(NOON - 20 * DAY);
      const [first, second] = [
        await person(NOON - 2 * HOUR),
        await person(NOON - DAY),
      ];
      const of = await hongbao(author, NOON - DAY);
      // 00:30 in Beijing is today though the day in UTC is yesterday's.
      await take(of, first, NOON - 11.5 * HOUR, 120);
      // 23:30 the evening before.
      await take(of, second, NOON - 12.5 * HOUR, 300);
      const other = await hongbao(author, NOON - HOUR);
      await take(other, first, NOON - HOUR / 2, 80);
      await take(other, second, NOON - HOUR / 2, 1000, "failed");
      // 自领 is no share given out.
      await take(other, author, NOON - HOUR / 2, 5000);
    });
    expect(read.after.days).toHaveLength(ADMIN_DAYS);
    expect(read.day(0)).toEqual({
      day: "2027-01-15",
      opened: 1,
      claims: 3,
      people: 2,
      amount: 200,
      failed: 1,
      users: 1,
    });
    expect(read.day(1)).toEqual({
      day: "2027-01-14",
      opened: 1,
      claims: 1,
      people: 1,
      amount: 300,
      failed: 0,
      users: 1,
    });
    expect(read.after.totals.users - read.before.totals.users).toBe(3);
    expect(read.after.totals.opened - read.before.totals.opened).toBe(2);
    expect(read.after.totals.payments - read.before.totals.payments).toBe(5);
  });

  it("keeps a day that is over, reads today again after five minutes, and takes off what fails later", async () => {
    await forget();
    const author = await person(NOON - 20 * DAY);
    const of = await hongbao(author, NOON - 2 * DAY);
    const failing = await take(
      of,
      await person(NOON - 9 * DAY),
      NOON - 2 * DAY,
      700,
      "waiting",
    );
    const first = await adminDays(env, NOON);
    // A page read again at once is the same reading.
    await take(of, await person(NOON), NOON, 100);
    expect(await adminDays(env, NOON + 60_000)).toEqual(first);
    const again = await adminDays(env, NOON + 6 * 60_000);
    expect(again.readAt).toBe(NOON + 6 * 60_000);
    expect(again.days.at(-1)?.claims).toBe(
      (first.days.at(-1)?.claims ?? 0) + 1,
    );
    // The totals are an hour's.
    expect(again.totals).toEqual(first.totals);

    // Three days on its sender still has no balance: 发放失败, on the day
    // it was taken; the shares of that day stay as they were kept.
    await env.DB.prepare("UPDATE payment_tasks SET status='failed' WHERE id=?")
      .bind(failing)
      .run();
    const later = NOON + DAY;
    const next = await adminDays(env, later);
    const of2027 = (read: typeof next, day: string) =>
      read.days.find((item) => item.day === day);
    const was = of2027(first, "2027-01-13");
    const is = of2027(next, "2027-01-13");
    expect(is?.failed).toBe((was?.failed ?? 0) + 1);
    expect(is?.claims).toBe(was?.claims);
    expect(Math.round((Number(was?.amount) - Number(is?.amount)) * 100)).toBe(
      700,
    );
    expect(next.days.at(-1)?.day).toBe("2027-01-16");
    expect(next.days).toHaveLength(ADMIN_DAYS);

    // Lost, the row is worked out again to the same numbers.
    await forget();
    const rebuilt = await adminDays(env, later);
    expect(rebuilt.days).toEqual(next.days);
  });

  it("takes off what failed while nobody looked: the days before the last reading are counted again too", async () => {
    await forget();
    const author = await person(NOON - 20 * DAY);
    const of = await hongbao(author, NOON - 2 * DAY);
    const failing = await take(
      of,
      await person(NOON - 9 * DAY),
      NOON - DAY,
      900,
      "waiting",
    );
    const read = async (now: number) =>
      (await adminDays(env, now)).days.find(
        (item) => item.day === "2027-01-14",
      );
    const was = await read(NOON);
    // It ends two days on; 概览 is not opened again for ten.
    await env.DB.prepare("UPDATE payment_tasks SET status='failed' WHERE id=?")
      .bind(failing)
      .run();
    const is = await read(NOON + 10 * DAY);
    expect(is?.failed).toBe((was?.failed ?? 0) + 1);
    expect(Math.round((Number(was?.amount) - Number(is?.amount)) * 100)).toBe(
      900,
    );
    // As when it is all worked out anew.
    await forget();
    expect(await read(NOON + 10 * DAY)).toEqual(is);
  });

  it("takes off one that ends weeks after its day: Credit refused it, or its key was mended late", async () => {
    await forget();
    const author = await person(NOON - 40 * DAY);
    const of = await hongbao(author, NOON - 26 * DAY);
    const refused = await take(
      of,
      await person(NOON - 27 * DAY),
      NOON - 25 * DAY,
      1880,
      "attention",
    );
    const read = async (now: number) =>
      (await adminDays(env, now)).days.find(
        (item) => item.day === "2026-12-21",
      );
    const was = await read(NOON);
    await env.DB.prepare("UPDATE payment_tasks SET status='failed' WHERE id=?")
      .bind(refused)
      .run();
    // 概览 is open all the while: the next reading, five minutes on.
    const is = await read(NOON + 6 * 60_000);
    expect(is?.failed).toBe((was?.failed ?? 0) + 1);
    expect(is?.claims).toBe(was?.claims);
    expect(Math.round((Number(was?.amount) - Number(is?.amount)) * 100)).toBe(
      1880,
    );
  });

  it("comes to the same from the few 红包 since yesterday as from all of them", async () => {
    await forget();
    const author = await person(NOON - 20 * DAY);
    // Ended long ago, ended yesterday, still open.
    const long = await hongbao(author, NOON - 9 * DAY, NOON - 8 * DAY);
    await take(long, await person(NOON - 9 * DAY), NOON - 9 * DAY, 10);
    const ended = await hongbao(author, NOON - 2 * DAY, NOON - DAY);
    await take(ended, await person(NOON - DAY), NOON - DAY - HOUR, 20);
    const open = await hongbao(author, NOON - 2 * DAY);
    await take(open, await person(NOON - DAY), NOON - DAY + HOUR, 30);
    await take(open, await person(NOON - HOUR), NOON - HOUR, 40);
    const whole = await adminDays(env, NOON);
    // Kept as of before the day turned: yesterday and today are read anew.
    await env.DB.prepare(
      "UPDATE rank_snapshots SET computed_at=? WHERE board='site'",
    )
      .bind(NOON - DAY)
      .run();
    expect((await adminDays(env, NOON)).days).toEqual(whole.days);
  });
});

describe("概览 · reads (06 §12)", () => {
  /** Every statement `act` runs, with what is bound to it. */
  async function plansOf(act: (bindings: ApiBindings) => Promise<unknown>) {
    const statements: { sql: string; values: unknown[] }[] = [];
    const DB = new Proxy(env.DB, {
      get(target, property) {
        if (property === "prepare")
          return (sql: string) => {
            const statement = target.prepare(sql);
            const seen = { sql, values: [] as unknown[] };
            statements.push(seen);
            const bind = statement.bind.bind(statement);
            statement.bind = (...values: unknown[]) => {
              seen.values = values;
              return bind(...values);
            };
            return statement;
          };
        const value = Reflect.get(target, property, target);
        return typeof value === "function" ? value.bind(target) : value;
      },
    });
    await act({ ...env, DB } as ApiBindings);
    const found: { sql: string; detail: string }[] = [];
    for (const { sql, values } of statements) {
      const plan = await env.DB.prepare(`EXPLAIN QUERY PLAN ${sql}`)
        .bind(...values)
        .all<{ detail: string }>();
      for (const { detail } of plan.results)
        found.push({ sql: sql.replace(/\s+/g, " ").slice(0, 90), detail });
    }
    return found;
  }

  it("polls open rows only: no payment that is over, no 红包, no person is read for it", async () => {
    const plans = await plansOf((bindings) => overview(bindings));
    expect(plans.length).toBeGreaterThan(10);
    const scans = plans.filter(
      ({ detail }) =>
        /^SCAN /.test(detail) &&
        // Indexes of open rows alone (and of the 转入 with a mark, whose
        // condition is topupNeedsLook's), and rows a query has just made.
        !/USING (COVERING )?INDEX (payment_tasks_merchant_active_order_idx|points_copy_changes_unseen_idx|activities_unfinished_draw_idx|balance_topups_attention_idx)/.test(
          detail,
        ) &&
        !/^SCAN (q|\(subquery-\d+\)|CONSTANT ROW|maintenance_runs)\b/.test(
          detail,
        ) &&
        !/^SCAN \(/.test(detail),
    );
    expect(scans).toEqual([]);
    for (const { sql, detail } of plans)
      expect(detail, sql).not.toMatch(
        /^SCAN (payment_tasks|activities|users|claims)$/,
      );
  });

  it("reads today from the 红包 that can still be taken, not every one there was", async () => {
    const queries = daysQueries(NOON - 12 * HOUR, NOON - 30 * DAY, NOON);
    for (const sql of Object.values(queries)) {
      const plan = await env.DB.prepare(`EXPLAIN QUERY PLAN ${sql}`).all<{
        detail: string;
      }>();
      for (const { detail } of plan.results) {
        expect(detail, sql).not.toMatch(
          /^SCAN (activities|claims|c|p|users|payment_tasks|i)$/,
        );
        // By time within a 红包: not everyone who ever took of it.
        if (/^SEARCH c\b/.test(detail) && sql.includes("COUNT(DISTINCT"))
          expect(detail).toContain("claims_activity_time_idx");
        // The failed ones alone, of these 30 days: no other payment.
        if (/^SEARCH p\b/.test(detail) && sql.includes("p.status='failed'"))
          expect(detail).toContain(
            "payment_tasks_admin_status_time_idx (status=? AND created_at>?)",
          );
      }
    }
  });
});

describe("概览 · 维护任务", () => {
  const jobsOf = async (job: string) =>
    ((await overview(env)) as AdminOverview).jobs.find(
      (row) => row.job === job,
    );

  it("tells a failed run, one that never ends and one that never comes apart", async () => {
    const job = `kinds-${crypto.randomUUID()}`;
    const log = vi.spyOn(console, "log").mockImplementation(() => undefined);
    let now = NOON;
    vi.spyOn(Date, "now").mockImplementation(() => now);
    const run = (work: () => Promise<unknown>) =>
      runScheduledJobs(env.DB, now, [{ name: job, run: work }]);

    await run(async () => undefined);
    expect(await jobsOf(job)).toMatchObject({
      state: "ok",
      since: null,
      failure: null,
    });

    now += 60_000;
    const failedAt = now;
    await run(async () => {
      throw new Error("Authorization: secret-key", {
        cause: new ActivityError(503, "PAYMENT_UNAVAILABLE", "private words"),
      });
    });
    expect(await jobsOf(job)).toMatchObject({
      state: "failed",
      since: failedAt,
      failure: { at: failedAt, cause: "PAYMENT_UNAVAILABLE" },
    });
    const reason = await env.DB.prepare(
      "SELECT reason FROM maintenance_runs WHERE job=?",
    )
      .bind(job)
      .first<string>("reason");
    expect(reason).toBe(`job_failed:${failedAt}:PAYMENT_UNAVAILABLE`);
    expect(JSON.stringify(log.mock.calls)).not.toMatch(/secret|private/);

    // Well again: the failure is told of for a day more.
    now += 60_000;
    await run(async () => undefined);
    expect(await jobsOf(job)).toMatchObject({
      state: "ok",
      failure: { at: failedAt },
    });
    now = failedAt + DAY + 60_000;
    await run(async () => undefined);
    expect(await jobsOf(job)).toMatchObject({ state: "ok", failure: null });

    // Runs that outlast the next one's start never say they ended.
    const pending: (() => void)[] = [];
    const slow: Promise<unknown>[] = [];
    now += 60_000;
    const stuckAt = now;
    for (let index = 0; index < 5; index += 1) {
      let begun: (() => void) | undefined;
      const started = new Promise<void>((resolve) => {
        begun = resolve;
      });
      slow.push(
        run(() => {
          begun?.();
          return new Promise<void>((resolve) => pending.push(resolve));
        }),
      );
      await started;
      expect((await jobsOf(job))?.state).toBe(index < 4 ? "ok" : "unfinished");
      now += 5 * 60_000;
    }
    expect(await jobsOf(job)).toMatchObject({
      state: "unfinished",
      since: stuckAt,
    });
    for (const finish of pending.slice(0, -1)) finish();
    await Promise.all(slow.slice(0, -1));
    expect((await jobsOf(job))?.state).toBe("unfinished");
    pending.at(-1)?.();
    await slow.at(-1);
    expect((await jobsOf(job))?.state).toBe("ok");

    const last = now;
    now += 16 * 60_000;
    expect(await jobsOf(job)).toMatchObject({ state: "late", since: last });
  });

  it("does not call a failed job well while it runs again, only once it has", async () => {
    const job = `again-${crypto.randomUUID()}`;
    vi.spyOn(console, "log").mockImplementation(() => undefined);
    let now = NOON;
    vi.spyOn(Date, "now").mockImplementation(() => now);
    const run = (work: () => Promise<unknown>) =>
      runScheduledJobs(env.DB, now, [{ name: job, run: work }]);
    const failedAt = now;
    await run(async () => {
      throw new Error("no");
    });
    now += 5 * 60_000;
    // While the next one runs, and when it has ended well.
    let during: Awaited<ReturnType<typeof jobsOf>>;
    await run(async () => {
      during = await jobsOf(job);
    });
    expect(during).toMatchObject({
      state: "failed",
      since: failedAt,
      finishedAt: null,
      failure: { at: failedAt, cause: "other" },
    });
    expect(await jobsOf(job)).toMatchObject({
      state: "ok",
      failure: { at: failedAt, cause: "other" },
    });
    // Well again, and running once more: still well.
    now += 5 * 60_000;
    await run(async () => {
      during = await jobsOf(job);
    });
    expect(during).toMatchObject({ state: "ok", failure: { at: failedAt } });
  });

  it("says a job that no longer comes has stopped, whatever its last run came to", async () => {
    const job = `stopped-${crypto.randomUUID()}`;
    vi.spyOn(console, "log").mockImplementation(() => undefined);
    let now = NOON;
    vi.spyOn(Date, "now").mockImplementation(() => now);
    await runScheduledJobs(env.DB, now, [
      {
        name: job,
        run: async () => {
          throw new Error("no");
        },
      },
    ]);
    now += 16 * 60_000;
    expect(await jobsOf(job)).toMatchObject({
      state: "late",
      since: NOON,
      failure: { at: NOON, cause: "other" },
    });
  });

  it("reads a failure written before its cause was kept", async () => {
    const job = `old-${crypto.randomUUID()}`;
    const now = Date.now();
    await env.DB.prepare(
      "INSERT INTO maintenance_runs(job,scheduled_at,started_at,finished_at,status,reason) VALUES(?,?,?,?,'failed','job_failed')",
    )
      .bind(job, now, now, now)
      .run();
    expect(await jobsOf(job)).toMatchObject({
      state: "failed",
      since: now,
      failure: { at: null, cause: "other" },
    });
  });

  it("says the timer has stopped once the newest sign of any job is too old", async () => {
    const late = ADMIN_DIAGNOSTIC_THRESHOLDS.maintenanceStaleMs;
    vi.spyOn(Date, "now").mockReturnValue(NOON);
    await env.DB.prepare("DELETE FROM maintenance_runs").run();
    const seen = (job: string, startedAt: number, finishedAt: number | null) =>
      env.DB.prepare(
        "INSERT OR REPLACE INTO maintenance_runs(job,scheduled_at,started_at,finished_at,status) VALUES(?1,?2,?2,?3,?4)",
      )
        .bind(
          job,
          startedAt,
          finishedAt,
          finishedAt === null ? "running" : "succeeded",
        )
        .run();
    const read = async () => {
      const { waiting, jobs } = await overview(env);
      return {
        since: waiting.maintenance?.stoppedSince,
        states: jobs.map((run) => run.state),
      };
    };
    // None yet, and one alone: nothing to tell a stopped timer by.
    expect(await read()).toEqual({ since: null, states: [] });
    await seen("activities", NOON - 3 * late, NOON - 3 * late);
    expect(await read()).toEqual({ since: null, states: ["late"] });

    await seen("payments", NOON - 2 * late, NOON - 2 * late);
    expect(await read()).toEqual({
      since: NOON - 2 * late,
      states: ["late", "late"],
    });
    // One that never said it ended was last seen when it began.
    await seen("payments", NOON - late - 1, null);
    expect(await read()).toEqual({
      since: NOON - late - 1,
      states: ["late", "late"],
    });
    // Just as long is not too long, and one that comes is enough.
    await seen("payments", NOON - late - 60_000, NOON - late);
    expect(await read()).toEqual({ since: null, states: ["late", "ok"] });
  });
});
