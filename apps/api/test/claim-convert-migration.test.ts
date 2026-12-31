import { applyD1Migrations, type D1Migration, env } from "cloudflare:test";
import { emptyActivityInput } from "@hb/contracts";
import { beforeAll, describe, expect, it } from "vitest";
import {
  claimed,
  confirm,
  conversionOf,
  converted,
  credit,
  finish,
  id,
  insert,
  newPerson,
  now,
  passwordRow,
  paymentOf,
  person,
  personRow,
  type Row,
  refused,
  rows,
  run,
  setUpSiteOwner,
  siteOwner,
  statement,
  supersede,
} from "./claim-convert-fixtures";

// 发放失败转入🐟额 as the database holds it (docs/claim-convert-design.md §5,
// migration 0081), with every migration applied: one that writes these
// triggers again and loses a condition fails here too.

beforeAll(setUpSiteOwner);

/** Each EXISTS(…) of a trigger, without what is around it. */
function lookupsOf(sql: string) {
  const found: string[] = [];
  let at = 0;
  for (;;) {
    const start = sql.slice(at).search(/EXISTS\s*\(/);
    if (start < 0) return found;
    const open = sql.indexOf("(", at + start);
    let end = open;
    for (let depth = 0; end < sql.length; end++) {
      if (sql[end] === "(") depth += 1;
      if (sql[end] === ")" && --depth === 0) break;
    }
    found.push(sql.slice(open + 1, end));
    at = end;
  }
}

const INVALID = /claim conversion is invalid/;
const INCONSISTENT = /payment task is inconsistent/;
/** Both guards turn it down; which one speaks first is SQLite's to say. */
const UNAUTHORIZED =
  /payment task is inconsistent|ordinary payment authorization mismatch/;
const SUPERSESSION = /payment task supersession is invalid/;

describe("the migration itself", () => {
  it("keeps every payment as it was, and swaps the index on claims", async () => {
    const { TEST_LEGACY_DB: db, TEST_MIGRATIONS: all } = env as typeof env & {
      TEST_LEGACY_DB: D1Database;
      TEST_MIGRATIONS: D1Migration[];
    };
    await applyD1Migrations(
      db,
      all.filter((migration) => migration.name < "0081"),
    );
    const [sender, claimant] = [newPerson(), newPerson()];
    const shop = id();
    const activityId = id();
    const claims = [id(), id()];
    const claimants = [claimant, newPerson()];
    await db.batch([
      ...[sender, ...claimants].map((who) =>
        statement(db, "users", personRow(who)),
      ),
      statement(db, "merchants", {
        id: shop,
        author_id: sender.id,
        request_id: id(),
        request_digest: "test",
        client_id: "legacy-convert",
        label: "旧商户",
        mode: "simulation",
        created_at: now,
        updated_at: now,
      }),
      statement(db, "activities", {
        id: activityId,
        author_id: sender.id,
        creation_request_id: id(),
        creation_digest: "test",
        title: "旧红包",
        merchant_id: shop,
        payment_mode: "simulation",
        reward_type: "ldc",
        force_dedicated: 0,
        allocation: "sequential",
        config: JSON.stringify(emptyActivityInput()),
        total_count: 2,
        claimed_count: 2,
        created_at: now,
        updated_at: now,
        opened_at: now,
        deadline: now + 1000,
      }),
      statement(db, "activity_passwords", passwordRow(activityId)),
      ...claims.flatMap((claimId, position) => [
        statement(db, "reward_inventory", {
          id: `share-${position}`,
          activity_id: activityId,
          position,
          kind: "ldc",
          amount_minor: 100,
          created_at: now,
        }),
        statement(db, "claims", {
          id: claimId,
          activity_id: activityId,
          user_id: claimants[position]?.id ?? "",
          inventory_id: `share-${position}`,
          password_id: `password-${activityId}`,
          claimed_at: now,
        }),
        statement(db, "payment_tasks", {
          id: `task-${position}`,
          claim_id: claimId,
          merchant_id: shop,
          client_id: "legacy-convert",
          business_no: `hb_${position}`,
          recipient_id: `simulation:${claimants[position]?.externalId}`,
          recipient_username: "旧用户",
          amount_minor: 100,
          mode: "simulation",
          status: position === 0 ? "confirmed" : "attention",
          next_run_at: 0,
          created_at: now,
          updated_at: now,
        }),
      ]),
    ]);
    const payments = async () =>
      (
        await db
          .prepare("SELECT * FROM payment_tasks ORDER BY id")
          .all<Record<string, unknown>>()
      ).results;
    const before = await payments();
    expect(before).toHaveLength(2);

    await applyD1Migrations(db, all);

    expect(await payments()).toEqual(
      before.map((row) => ({
        ...row,
        conversion_id: null,
        superseded_at: null,
        set_aside_at: null,
      })),
    );
    expect(
      (await db.prepare("PRAGMA foreign_key_check").all()).results,
    ).toEqual([]);
    const indexes = (
      await db
        .prepare("SELECT name FROM pragma_index_list('payment_tasks')")
        .all<{ name: string }>()
    ).results.map((row) => row.name);
    expect(indexes).toEqual(
      expect.arrayContaining([
        "payment_tasks_claim_current_unique",
        "payment_tasks_claim_idx",
        "payment_tasks_conversion_unique",
      ]),
    );
    expect(indexes).not.toContain("payment_tasks_claim_unique");
    const settings = await db
      .prepare(
        "SELECT claim_convert_enabled,claim_convert_fee_percent FROM balance_settings",
      )
      .first();
    expect(settings).toEqual({
      claim_convert_enabled: 0,
      claim_convert_fee_percent: 15,
    });
  });

  it("holds the percent to 0–50", async () => {
    for (const percent of [60, 51, -1])
      await expect(
        run("UPDATE balance_settings SET claim_convert_fee_percent=?", percent),
      ).rejects.toThrow(/CHECK/);
    await run("UPDATE balance_settings SET claim_convert_fee_percent=15");
  });

  it("finds a claim's and a conversion's payments by index", async () => {
    const plan = async (sql: string, values: unknown[]) =>
      (
        await env.DB.prepare(`EXPLAIN QUERY PLAN ${sql}`)
          .bind(...values)
          .all<{ detail: string }>()
      ).results.map((row) => row.detail);
    const of = async (where: string) =>
      (await plan(`SELECT * FROM payment_tasks p WHERE ${where}`, ["x"])).join(
        "\n",
      );
    expect(await of("p.claim_id=?")).toContain("payment_tasks_claim_idx");
    expect(await of("p.claim_id=? AND p.superseded_at IS NULL")).toContain(
      "payment_tasks_claim_current_unique",
    );
    expect(await of("p.conversion_id=?")).toContain(
      "payment_tasks_conversion_unique",
    );
    // What the triggers ask on each write: a plan does not show it, so each
    // lookup is taken from their text and asked by itself.
    const triggers = await env.DB.prepare(
      `SELECT name,sql FROM sqlite_master WHERE type='trigger' AND name IN (
        'claim_conversions_insert_valid','claim_conversions_status_final','payment_tasks_no_replace',
        'payment_tasks_insert_consistency','payment_claim_policy_insert','payment_tasks_real_evidence_sticky',
        'payment_tasks_superseded_guard','balance_entries_hongbao_guard')`,
    ).all<{ name: string; sql: string }>();
    expect(triggers.results).toHaveLength(8);
    for (const trigger of triggers.results) {
      const lookups = lookupsOf(trigger.sql);
      expect(lookups.length).toBeGreaterThan(0);
      for (const lookup of lookups) {
        const sql = lookup.replace(/\b(NEW|OLD)\.\w+/g, "?");
        const details = await plan(
          sql,
          Array(sql.split("?").length - 1).fill("x"),
        );
        expect(
          details.filter((detail) => /^SCAN/.test(detail)),
          `${trigger.name}: ${lookup}`,
        ).toEqual([]);
        if (trigger.name === "payment_tasks_no_replace")
          expect(details.join("\n")).toContain(
            "payment_tasks_conversion_unique",
          );
      }
    }
  });
});

describe("a claim's second payment", () => {
  it("is only a conversion's: never another to the claimant", async () => {
    const f = await claimed();
    await expect(
      insert("payment_tasks", {
        ...f.payment,
        id: id(),
        business_no: `hb_${id()}`,
      }),
    ).rejects.toThrow(/payment task cannot be replaced/);
    const c = await converted();
    // Nor once the first was superseded, and one for each conversion.
    await expect(
      insert("payment_tasks", {
        ...c.payment,
        id: id(),
        business_no: `hb_${id()}`,
      }),
    ).rejects.toThrow(/payment task cannot be replaced/);
    await expect(
      insert("payment_tasks", {
        ...c.second,
        id: id(),
      }),
    ).rejects.toThrow(/payment task cannot be replaced/);
  });

  it("is refused without its record, before the first is superseded, and when it differs from the record", async () => {
    const f = await claimed();
    const conversion = conversionOf(f);
    await expect(
      insert("payment_tasks", paymentOf(f, conversion)),
    ).rejects.toThrow(UNAUTHORIZED);
    await insert("claim_conversions", conversion);
    await expect(
      insert("payment_tasks", paymentOf(f, conversion)),
    ).rejects.toThrow(INCONSISTENT);
    await supersede(f);
    for (const change of rows(
      { recipient_id: f.claimant.externalId },
      { recipient_username: f.claimant.username },
    ))
      await expect(
        insert("payment_tasks", paymentOf(f, conversion, change)),
      ).rejects.toThrow(UNAUTHORIZED);
    for (const change of rows(
      { business_no: `hb_${id()}` },
      { superseded_at: now },
      { status: "confirmed" },
    ))
      await expect(
        insert("payment_tasks", paymentOf(f, conversion, change)),
      ).rejects.toThrow(INCONSISTENT);
    for (const change of rows(
      { parameter_digest: null },
      { recovery_policy: null },
      { first_send_at: now },
    ))
      await expect(
        insert("payment_tasks", paymentOf(f, conversion, change)),
      ).rejects.toThrow(/ordinary payment authorization mismatch/);

    const payment = paymentOf(f, conversion);
    await insert("payment_tasks", payment);
    await expect(
      run("UPDATE payment_tasks SET conversion_id=NULL WHERE id=?", payment.id),
    ).rejects.toThrow(/payment task identity is immutable/);
    expect(
      (
        await env.DB.prepare(
          "SELECT id FROM payment_tasks WHERE claim_id=? AND superseded_at IS NULL",
        )
          .bind(f.claimId)
          .all()
      ).results,
    ).toEqual([{ id: payment.id }]);
  });

  it("supersedes the first once, as it ends, with the record there", async () => {
    const f = await claimed();
    await expect(supersede(f)).rejects.toThrow(SUPERSESSION);
    await insert("claim_conversions", conversionOf(f));
    await expect(
      run(
        "UPDATE payment_tasks SET superseded_at=? WHERE id=?",
        now,
        f.payment.id,
      ),
    ).rejects.toThrow(SUPERSESSION);
    await supersede(f);
    for (const at of [null, now + 1])
      await expect(
        run(
          "UPDATE payment_tasks SET superseded_at=? WHERE id=?",
          at,
          f.payment.id,
        ),
      ).rejects.toThrow(SUPERSESSION);
    const c = await converted();
    await refused(c.second.id, "recipient");
    await expect(
      run(
        "UPDATE payment_tasks SET status='failed',superseded_at=? WHERE id=?",
        now,
        c.second.id,
      ),
    ).rejects.toThrow(SUPERSESSION);
  });

  // The first ends on these two since 0096 (refused-ends-migration.test.ts).
  it("ends failed on 不能转账给自己 and 金额不对 too, as the first does", async () => {
    const end = (taskId: string) =>
      run("UPDATE payment_tasks SET status='failed' WHERE id=?", taskId);
    for (const reason of ["self_payment", "validation", "recipient"]) {
      const c = await converted();
      await refused(c.second.id, reason);
      await end(c.second.id);
    }
    for (const reason of ["self_payment", "validation"]) {
      const f = await claimed({ reason });
      await end(f.payment.id);
    }
    // The 支付配置不存在 one waits for its author; none ends without a refusal.
    const author = await claimed({ reason: "configuration" });
    await expect(end(author.payment.id)).rejects.toThrow(/cannot be cleared/);
    const waits = await converted();
    await refused(waits.second.id, "configuration");
    await expect(end(waits.second.id)).rejects.toThrow(/cannot be cleared/);
    const unsent = await converted();
    await run(
      "UPDATE payment_tasks SET status='attention',send_block_reason='validation' WHERE id=?",
      unsent.second.id,
    );
    await expect(end(unsent.second.id)).rejects.toThrow(/cannot be cleared/);
  });

  it("is no longer unclear once its last send was refused so, on record", async () => {
    const settle = (taskId: string, change = "status='attention'") =>
      run(
        `UPDATE payment_tasks SET unknown_outcome=0,${change} WHERE id=?`,
        taskId,
      );
    const unclear = async (taskId: string, reason: string) => {
      await refused(taskId, reason);
      await run(
        "UPDATE payment_tasks SET status='reconciling',unknown_outcome=1 WHERE id=?",
        taskId,
      );
      return taskId;
    };
    for (const reason of ["recipient", "self_payment", "validation"]) {
      await settle(
        await unclear((await claimed({ reason })).payment.id, reason),
      );
      await settle(await unclear((await converted()).second.id, reason));
    }

    const kept = /cannot be cleared/;
    // Another refusal, another state, or an order seen: it stays unclear.
    await expect(
      settle(
        await unclear(
          (await claimed({ reason: "configuration" })).payment.id,
          "configuration",
        ),
      ),
    ).rejects.toThrow(kept);
    await expect(
      settle(await unclear((await converted()).second.id, "configuration")),
    ).rejects.toThrow(kept);
    const open = await unclear((await claimed()).payment.id, "recipient");
    await expect(settle(open, "status='waiting'")).rejects.toThrow(kept);
    await expect(
      settle(open, "status='attention',order_observed_at=1"),
    ).rejects.toThrow(kept);
    // Sent once more since, and no answer to that one.
    await insert("payment_attempts", {
      id: id(),
      task_id: open,
      token: id(),
      operation: "send",
      outcome: "unknown",
      reason: "timeout",
      credential_version: 1,
      started_at: now + 10,
      finished_at: now + 11,
    });
    await expect(settle(open)).rejects.toThrow(kept);
  });
});

describe("a conversion's record", () => {
  it("starts only from a payment stopped at 找不到收款人, with nothing sent", async () => {
    for (const reason of ["funds", "quota", "configuration", "self_payment"]) {
      const f = await claimed({ reason });
      await expect(
        insert("claim_conversions", conversionOf(f)),
      ).rejects.toThrow(INVALID);
    }
    const ended = await claimed({ status: "failed" });
    await expect(
      insert("claim_conversions", conversionOf(ended)),
    ).rejects.toThrow(INVALID);
    const unclear = await claimed();
    await run(
      "UPDATE payment_tasks SET unknown_outcome=1 WHERE id=?",
      unclear.payment.id,
    );
    await expect(
      insert("claim_conversions", conversionOf(unclear)),
    ).rejects.toThrow(INVALID);
    const inFlight = await claimed();
    await insert("payment_attempts", {
      id: id(),
      task_id: inFlight.payment.id,
      token: id(),
      operation: "send",
      outcome: "started",
      credential_version: 1,
      started_at: now,
    });
    await expect(
      insert("claim_conversions", conversionOf(inFlight)),
    ).rejects.toThrow(INVALID);
  });

  it("is for a 红包 that takes it, its claimant, and the 站长 as they are now", async () => {
    const off = await claimed({ convert: 0 });
    await expect(
      insert("claim_conversions", conversionOf(off)),
    ).rejects.toThrow(INVALID);
    const f = await claimed();
    for (const change of rows(
      { user_id: f.sender.id },
      { amount_minor: 1881, credit_minor: 1599 },
      { recipient_user_id: f.sender.id },
      { recipient_id: f.claimant.externalId },
      { recipient_username: "someone_else" },
      { status: "done", credited_at: now },
      // Only the 站长's own 红包 goes without a payment.
      { via: "direct", status: "done", credited_at: now },
    ))
      await expect(
        insert("claim_conversions", conversionOf(f, change)),
      ).rejects.toThrow(INVALID);
    for (const change of rows(
      { credit_minor: 1600 },
      { credit_minor: 0, fee_minor: 1880 },
      { fee_percent: 51 },
      { triggered_by: "someone" },
    ))
      await expect(
        insert("claim_conversions", conversionOf(f, change)),
      ).rejects.toThrow(/CHECK/);
    await insert("claim_conversions", conversionOf(f));
    await expect(insert("claim_conversions", conversionOf(f))).rejects.toThrow(
      /UNIQUE/,
    );

    const own = await claimed({ author: siteOwner });
    await expect(
      insert("claim_conversions", conversionOf(own)),
    ).rejects.toThrow(INVALID);
    const direct = conversionOf(own, {
      via: "direct",
      status: "done",
      credited_at: now + 5,
    });
    await insert("claim_conversions", direct);
    await supersede(own);
    await credit(direct);
    await expect(
      insert("payment_tasks", paymentOf(own, direct)),
    ).rejects.toThrow(UNAUTHORIZED);
  });

  it("ends once, as its payment did, and stays", async () => {
    const c = await converted();
    const fail = () =>
      run(
        "UPDATE claim_conversions SET status='failed',failure_reason='recipient',failed_at=?1,updated_at=?1 WHERE id=?2",
        now + 5,
        c.conversion.id,
      );
    const refusal = /claim conversion is immutable/;
    await expect(finish(c.conversion.id)).rejects.toThrow(refusal);
    await expect(fail()).rejects.toThrow(refusal);
    await expect(
      run(
        "UPDATE claim_conversions SET credit_minor=1599,fee_minor=281 WHERE id=?",
        c.conversion.id,
      ),
    ).rejects.toThrow(refusal);
    // To the end of the job's line.
    await run(
      "UPDATE claim_conversions SET updated_at=? WHERE id=?",
      now + 1,
      c.conversion.id,
    );
    await confirm(c.second.id);
    await expect(fail()).rejects.toThrow(refusal);
    await finish(c.conversion.id);
    await expect(finish(c.conversion.id, now + 9)).rejects.toThrow(refusal);
    await expect(
      run("DELETE FROM claim_conversions WHERE id=?", c.conversion.id),
    ).rejects.toThrow(/claim conversions are permanent/);

    const lost = await converted();
    await refused(lost.second.id, "recipient");
    await run(
      "UPDATE payment_tasks SET status='failed' WHERE id=?",
      lost.second.id,
    );
    await expect(finish(lost.conversion.id)).rejects.toThrow(refusal);
    await run(
      "UPDATE claim_conversions SET status='failed',failure_reason='recipient',failed_at=?1,updated_at=?1 WHERE id=?2",
      now + 5,
      lost.conversion.id,
    );
  });
});

describe("the 🐟 it brings", () => {
  const REFUSED = /hongbao entry needs its deduct/;

  it("is credited once, when the conversion is done, as it says", async () => {
    const c = await converted();
    await expect(credit(c.conversion)).rejects.toThrow(REFUSED);
    await confirm(c.second.id);
    await expect(credit(c.conversion)).rejects.toThrow(REFUSED);
    await finish(c.conversion.id);
    for (const change of rows(
      { available_delta_minor: 1880 },
      { user_id: c.sender.id },
      { claim_id: (await claimed()).claimId },
      { created_at: now + 6 },
      { lock_id: id() },
    ))
      await expect(credit(c.conversion, change)).rejects.toThrow(REFUSED);
    await credit(c.conversion);
    await expect(credit(c.conversion)).rejects.toThrow(/UNIQUE/);
    expect(
      await env.DB.prepare(
        "SELECT available_minor,locked_minor FROM balance_accounts WHERE user_id=?",
      )
        .bind(c.claimant.id)
        .first(),
    ).toEqual({ available_minor: 1598, locked_minor: 0 });
  });

  it("leaves a 🐟额红包's share as it was: with its own deduct, and only then", async () => {
    const [sender, claimant] = [await person(), await person()];
    const [activityId, claimId, lockId] = [id(), id(), id()];
    await insert("balance_adjustments", {
      id: lockId,
      user_id: sender.id,
      direction: "add",
      amount_minor: 1000,
      reason: "测试",
      request_id: id(),
      request_digest: "test",
      actor_user_id: siteOwner.id,
      created_at: now,
    });
    await insert("balance_entries", {
      id: id(),
      user_id: sender.id,
      kind: "adjustment",
      available_delta_minor: 1000,
      adjustment_id: lockId,
      created_at: now,
    });
    await insert("activities", {
      id: activityId,
      author_id: sender.id,
      creation_request_id: id(),
      creation_digest: "test",
      title: "🐟额红包",
      payment_mode: "real",
      funding: "balance",
      reward_type: "ldc",
      force_dedicated: 0,
      allocation: "sequential",
      config: JSON.stringify({
        ...emptyActivityInput(),
        funding: "balance",
        money: { mode: "fixed", totalAmount: "2.00", count: 2 },
      }),
      total_count: 2,
      created_at: now,
      updated_at: now,
      deadline: now + 86_400_000,
    });
    await insert("reward_inventory", {
      id: claimId,
      activity_id: activityId,
      position: 0,
      kind: "ldc",
      amount_minor: 100,
      created_at: now,
    });
    await insert("activity_passwords", passwordRow(activityId));
    await run(
      "UPDATE activities SET opened_at=?,claimed_count=1 WHERE id=?",
      now,
      activityId,
    );
    await insert("balance_locks", {
      id: lockId,
      user_id: sender.id,
      purpose: "activity",
      activity_id: activityId,
      amount_minor: 200,
      remaining_minor: 200,
      status: "active",
      created_at: now,
      updated_at: now,
    });
    const entry = (row: Row) =>
      insert("balance_entries", {
        id: id(),
        lock_id: lockId,
        created_at: now + 1,
        ...row,
      });
    await entry({
      user_id: sender.id,
      kind: "lock",
      available_delta_minor: -200,
      locked_delta_minor: 200,
    });
    await insert("claims", {
      id: claimId,
      activity_id: activityId,
      user_id: claimant.id,
      inventory_id: claimId,
      password_id: `password-${activityId}`,
      claimed_at: now,
    });
    const received = {
      user_id: claimant.id,
      kind: "hongbao",
      available_delta_minor: 100,
      locked_delta_minor: 0,
      claim_id: claimId,
    };
    await expect(entry(received)).rejects.toThrow(REFUSED);
    await entry({
      user_id: sender.id,
      kind: "deduct",
      available_delta_minor: 0,
      locked_delta_minor: -100,
      claim_id: claimId,
    });
    await entry(received);
  });
});
