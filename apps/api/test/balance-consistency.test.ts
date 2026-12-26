import { env } from "cloudflare:test";
import {
  type ActivityInput,
  emptyActivityInput,
  type LdcMoney,
} from "@hb/contracts";
import { describe, expect, it, vi } from "vitest";
import { claimActivity } from "../src/activities/claim-service";
import { createActivity, openActivity } from "../src/activities/service";
import { ledgerCheck } from "../src/balance/admin-ledger";
import { adjustBalance } from "../src/balance/ledger";
import { createDb } from "../src/db/client";
import { users } from "../src/db/schema";
import type { ApiBindings } from "../src/env";
import { settleConversion } from "../src/payments/convert";
import { advanceAttemptCooldown } from "./advance-attempt-cooldown";
import * as convert from "./claim-convert-fixtures";
import { actor, give } from "./code-fixtures";
import * as raises from "./raise-fixtures";

// 网站管理 · 🐟额's 对账 (balance/admin-ledger.ts): what it reads, and that it
// still finds a 🐟额红包 lock that does not add up. A file
// of its own: the second test breaks the ledger on purpose.

const bindings: ApiBindings = { ...env, APP_ORIGIN: "https://hb.example.com" };

async function person() {
  const id = crypto.randomUUID();
  const now = new Date();
  await createDb(env.DB)
    .insert(users)
    .values({
      id,
      externalId: String(800_000 + Math.floor(Math.random() * 1_000_000)),
      username: `ledger_${id.slice(0, 8)}`,
      displayName: `Ledger ${id.slice(0, 4)}`,
      createdAt: now,
      updatedAt: now,
    });
  return id;
}

function fish(money: LdcMoney): ActivityInput {
  const { rewardType: _t, ...base } = emptyActivityInput();
  return {
    ...base,
    title: "🐟额红包",
    rewardType: "ldc",
    funding: "balance",
    merchantId: "",
    passwords: ["FishPassword"],
    allocation: "sequential",
    money,
  };
}

/** Five 🐟额红包 of three shares, two taken from each. */
async function ledger() {
  const admin = await person();
  const author = await person();
  await env.DB.prepare(
    "UPDATE balance_settings SET hongbao_enabled=1,version=version+1 WHERE id='global'",
  ).run();
  await adjustBalance(bindings, admin, author, {
    requestId: crypto.randomUUID(),
    direction: "add",
    amount: "50.00",
    reason: "测试",
  });
  const takers = [await person(), await person()];
  const opened: string[] = [];
  for (let index = 0; index < 5; index++) {
    const saved = await createActivity(bindings, author, {
      requestId: crypto.randomUUID(),
      activity: fish({ mode: "fixed", totalAmount: "3.00", count: 3 }),
    });
    const activity = await openActivity(
      bindings,
      saved.id,
      author,
      saved.version,
    );
    opened.push(activity.id);
    for (const taker of takers) {
      await claimActivity(bindings, activity.id, taker, {
        submissionId: crypto.randomUUID(),
        password: "FishPassword",
      });
      await advanceAttemptCooldown(env.DB, taker);
    }
  }
  return { author, opened };
}

/** Rows read by 对账: all its statements together. */
async function checkRowsRead() {
  let rows = 0;
  const batch = env.DB.batch.bind(env.DB);
  vi.spyOn(env.DB, "batch").mockImplementation(async (statements) => {
    const results = await batch(statements);
    rows = results.reduce((sum, { meta }) => sum + (meta.rows_read ?? 0), 0);
    return results;
  });
  try {
    await ledgerCheck(bindings);
  } finally {
    vi.restoreAllMocks();
  }
  return rows;
}

describe("网站管理 · 🐟额's consistency check", () => {
  let made: Awaited<ReturnType<typeof ledger>>;

  it("reads the entries in one pass, not again for every 🐟额红包", async () => {
    made = await ledger();
    expect((await ledgerCheck(bindings)).count).toBe(0);
    expect(
      await env.DB.prepare(
        "SELECT COUNT(*) AS count FROM balance_entries",
      ).first<number>("count"),
    ).toBe(26);
    // Each account sums its own entries by index and the locks' sums take
    // one pass: 180 rows here. Three sums over every entry for each 红包's
    // lock read 430, growing with 红包 times entries (2026-10-25, 06 §12).
    expect(await checkRowsRead()).toBeLessThan(250);
  }, 60_000);

  it("reads as much for each 🐟额红包 of one author, however many they have", async () => {
    const open = async (count: number) => {
      for (let index = 0; index < count; index++) {
        const saved = await createActivity(bindings, made.author, {
          requestId: crypto.randomUUID(),
          activity: fish({ mode: "fixed", totalAmount: "0.10", count: 1 }),
        });
        await openActivity(bindings, saved.id, made.author, saved.version);
      }
    };
    const few = await checkRowsRead();
    await open(20);
    const more = await checkRowsRead();
    await open(20);
    const most = await checkRowsRead();
    // Twenty more cost what the twenty before them did. Asked of each 红包,
    // its author's locks (no index by 红包 since 0048) made the second
    // twenty read 20 × 20 more than the first: half a million rows for one
    // person with 700.
    expect(most - more).toBeLessThan((more - few) * 1.2);
    expect((more - few) / 20).toBeLessThan(25);
    expect((await ledgerCheck(bindings)).count).toBe(0);
  }, 60_000);

  it("still counts a 🐟额红包 whose lock gave out a share no claim took", async () => {
    // Past the trigger that refuses it: a share out of the lock, no claim.
    const guard = await env.DB.prepare(
      "SELECT sql FROM sqlite_master WHERE type='trigger' AND name='balance_entries_lock_guard'",
    ).first<string>("sql");
    expect(guard).toBeTruthy();
    const lock = await env.DB.prepare(
      "SELECT id FROM balance_locks WHERE activity_id=?",
    )
      .bind(made.opened[2])
      .first<string>("id");
    await env.DB.prepare("DROP TRIGGER balance_entries_lock_guard").run();
    try {
      await env.DB.prepare(
        "INSERT INTO balance_entries (id,user_id,kind,available_delta_minor,locked_delta_minor,lock_id,claim_id,created_at) VALUES (?,?,'deduct',0,-100,?,NULL,?)",
      )
        .bind(crypto.randomUUID(), made.author, lock, Date.now())
        .run();
    } finally {
      await env.DB.prepare(guard ?? "").run();
    }
    const checked = await ledgerCheck(bindings);
    expect(checked.count).toBe(
      checked.parts.reduce((sum, part) => sum + part.count, 0),
    );
    // It names the 红包, for a link to it.
    expect(checked.parts).toContainEqual({
      kind: "hongbao",
      count: 1,
      items: [{ id: made.opened[2], label: "🐟额红包" }],
    });
  }, 60_000);

  it("names the person whose 🐟额 is off, and a 转账 with nothing behind it", async () => {
    const before = (await ledgerCheck(bindings)).count;
    const to = await env.DB.prepare(
      "SELECT id,external_id,username FROM users WHERE id=?",
    )
      .bind(await person())
      .first<{ id: string; external_id: string; username: string }>();
    const name = await env.DB.prepare("SELECT username FROM users WHERE id=?")
      .bind(made.author)
      .first<string>("username");
    // Off by one either way, or a 🐟 moved between 可用 and 锁定.
    for (const change of [
      "available_minor=available_minor+1",
      "locked_minor=locked_minor+1",
      "available_minor=available_minor-1,locked_minor=locked_minor+1",
    ]) {
      await env.DB.prepare(
        `UPDATE balance_accounts SET ${change} WHERE user_id=?`,
      )
        .bind(made.author)
        .run();
      const { count, parts } = await ledgerCheck(bindings);
      expect(count).toBe(before + 1);
      expect(parts).toContainEqual({
        kind: "account",
        count: 1,
        items: [{ id: made.author, label: `@${name}` }],
      });
      const back = change.replace(/([+-])1/g, (_, sign) =>
        sign === "+" ? "-1" : "+1",
      );
      await env.DB.prepare(
        `UPDATE balance_accounts SET ${back} WHERE user_id=?`,
      )
        .bind(made.author)
        .run();
    }
    expect((await ledgerCheck(bindings)).count).toBe(before);

    const id = crypto.randomUUID();
    await env.DB.prepare(
      `INSERT INTO balance_transfers (id,from_user_id,to_user_id,destination,amount_minor,request_id,request_digest,recipient_external_id,recipient_username,created_at)
      VALUES (?,?,?,'balance',100,?,'digest',?,?,?)`,
    )
      .bind(
        id,
        made.author,
        to?.id,
        crypto.randomUUID(),
        to?.external_id,
        to?.username,
        Date.now(),
      )
      .run();
    const { count, parts } = await ledgerCheck(bindings);
    expect(count).toBe(before + 1);
    expect(parts).toContainEqual({
      kind: "transfer",
      count: 1,
      items: [{ id, label: `@${to?.username}` }],
    });
  }, 60_000);

  it("counts a 加注 short of an entry, a lock or a total off by one, and none when they add up (raise-design §4.4)", async () => {
    const before = (await ledgerCheck(bindings)).count;
    await raises.switches();
    const [admin, author, helper] = await Promise.all([
      actor(),
      actor(),
      actor(),
    ]);
    await give(admin, author, "50.00");
    await give(admin, helper, "50.00");
    const { id } = await raises.opened(author, raises.MONEY.random());
    const ended = await raises.opened(author, raises.MONEY.fixed("1.00", 1));
    await raises.raise(helper, ended.id, {
      kind: "shares",
      count: 1,
      amount: "1.00",
    });
    await raises.take(ended.id, helper);
    await raises.take(ended.id, author);
    const made = await raises.raise(helper, id, {
      kind: "amount",
      amount: "3.00",
    });
    await raises.raise(author, id, {
      kind: "shares",
      count: 2,
      amount: "4.00",
    });
    await raises.take(id, helper);
    const mismatches = async () => (await ledgerCheck(bindings)).count - before;
    expect(await mismatches()).toBe(0);

    // Each broken past the triggers that refuse it, then put right again.
    const broken = async (table: string, breaks: string, mends: string) => {
      const guards = (
        await env.DB.prepare(
          "SELECT name,sql FROM sqlite_master WHERE type='trigger' AND tbl_name=?",
        )
          .bind(table)
          .all<{ name: string; sql: string }>()
      ).results;
      await env.DB.batch([
        ...guards.map(({ name }) => env.DB.prepare(`DROP TRIGGER ${name}`)),
        env.DB.prepare(breaks),
      ]);
      const count = await mismatches();
      await env.DB.batch([
        env.DB.prepare(mends),
        ...guards.map(({ sql }) => env.DB.prepare(sql)),
      ]);
      expect(await mismatches()).toBe(0);
      return count;
    };
    expect(
      await broken(
        "activities",
        `UPDATE activities SET raised_minor=raised_minor+1 WHERE id='${id}'`,
        `UPDATE activities SET raised_minor=raised_minor-1 WHERE id='${id}'`,
      ),
    ).toBe(1);
    // More than its opening and its 加注 put in, and than its account says.
    expect(
      await broken(
        "balance_locks",
        `UPDATE balance_locks SET amount_minor=amount_minor+1,remaining_minor=remaining_minor+1 WHERE activity_id='${id}'`,
        `UPDATE balance_locks SET amount_minor=amount_minor-1,remaining_minor=remaining_minor-1 WHERE activity_id='${id}'`,
      ),
    ).toBe(2);
    // One whose entries are somebody else's.
    expect(
      await broken(
        "activity_raises",
        `UPDATE activity_raises SET user_id='${admin.id}' WHERE id='${made.raise.id}'`,
        `UPDATE activity_raises SET user_id='${helper.id}' WHERE id='${made.raise.id}'`,
      ),
    ).toBe(1);
  }, 60_000);

  it("counts a 转入🐟额 without its 🐟, its 🐟 before it is done, and one left unsettled (claim-convert-design §8.6)", async () => {
    await convert.setUpSiteOwner();
    const before = (await ledgerCheck(bindings)).count;
    const mismatches = async () => (await ledgerCheck(bindings)).count - before;

    // Done, and nothing came in.
    const bare = await convert.converted();
    expect(await mismatches()).toBe(0);
    await convert.confirm(bare.second.id);
    await convert.finish(bare.conversion.id);
    expect(await mismatches()).toBe(1);
    await convert.credit(bare.conversion);
    expect(await mismatches()).toBe(0);

    // 🐟 in before it is done: past the trigger that refuses it.
    const early = await convert.converted();
    const guard = await env.DB.prepare(
      "SELECT sql FROM sqlite_master WHERE type='trigger' AND name='balance_entries_hongbao_guard'",
    ).first<string>("sql");
    await env.DB.prepare("DROP TRIGGER balance_entries_hongbao_guard").run();
    try {
      await convert.credit(early.conversion);
    } finally {
      await env.DB.prepare(guard ?? "").run();
    }
    expect(await mismatches()).toBe(1);
    await convert.confirm(early.second.id);
    await convert.finish(early.conversion.id);
    expect(await mismatches()).toBe(0);

    // Paid ten minutes ago, and not settled.
    const late = await convert.converted();
    await convert.confirm(late.second.id);
    expect(await mismatches()).toBe(0);
    await convert.run(
      "UPDATE payment_tasks SET updated_at=? WHERE id=?",
      Date.now() - 660_000,
      late.second.id,
    );
    expect(await mismatches()).toBe(1);
    await settleConversion(bindings, late.second.id);
    expect(await mismatches()).toBe(0);
  }, 60_000);
});
