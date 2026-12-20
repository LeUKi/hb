import { env } from "cloudflare:test";
import {
  drandRoundAfter,
  drandRoundAt,
  emptyActivityInput,
  type LdcActivityInput,
  type LdcMoney,
} from "@hb/contracts";
import { beforeEach, describe, expect, it } from "vitest";
import { claimActivity } from "../src/activities/claim-service";
import { refreshActivityLifecycle } from "../src/activities/lifecycle";
import { createActivity, openActivity } from "../src/activities/service";
import { adjustBalance } from "../src/balance/ledger";
import { createDb } from "../src/db/client";
import { users } from "../src/db/schema";
import type { ApiBindings } from "../src/env";

// 加注 as the database holds it (docs/raise-design.md §4, migration 0080):
// written past the service, a lock, the 份 and a 红包's totals move only
// with the activity_raises row being added, all of it or nothing.

const bindings: ApiBindings = { ...env, LDC_TIMED_DRAW_ENABLED: "true" };

let admin: string;
let author: string;
let helper: string;
let nextExternalId = 860_000 + Math.floor(Math.random() * 100_000);

async function person(give?: string) {
  const id = crypto.randomUUID();
  const now = new Date();
  await createDb(env.DB)
    .insert(users)
    .values({
      id,
      externalId: String(nextExternalId++),
      username: `raise_${id.slice(0, 8)}`,
      displayName: `Raise ${id.slice(0, 4)}`,
      createdAt: now,
      updatedAt: now,
    });
  if (give)
    await adjustBalance(bindings, admin, id, {
      requestId: crypto.randomUUID(),
      direction: "add",
      amount: give,
      reason: "测试",
    });
  return id;
}

const run = (sql: string, ...values: unknown[]) =>
  env.DB.prepare(sql)
    .bind(...values)
    .run();

const MONEY = {
  fixed: { mode: "fixed", totalAmount: "4.00", count: 4 },
  random: {
    mode: "random",
    algorithm: "double_mean_v1",
    totalAmount: "4.00",
    count: 4,
  },
  custom: { mode: "custom", amounts: ["1.00", "1.00", "1.00", "1.00"] },
  timed_draw: {
    mode: "timed_draw",
    algorithm: "double_mean_v1",
    totalAmount: "4.00",
    count: 4,
    participantLimit: null,
    countdownSeconds: 86400,
    distributeFullPool: true,
  },
} satisfies Record<string, LdcMoney>;
type Mode = keyof typeof MONEY;
const MODES = Object.keys(MONEY) as Mode[];

/** An opened 🐟额红包 of 4.00 in 4 份, 允许加注 on unless said otherwise. */
async function opened(mode: Mode, { open = true, allow = true } = {}) {
  const { rewardType: _t, ...base } = emptyActivityInput();
  const input: LdcActivityInput = {
    ...base,
    title: "加注",
    rewardType: "ldc",
    funding: "balance",
    merchantId: "",
    passwords: ["RaisePassword"],
    allocation:
      mode === "random" || mode === "timed_draw" ? "random" : "sequential",
    money: MONEY[mode],
  };
  const saved = await createActivity(bindings, author, {
    requestId: crypto.randomUUID(),
    activity: input,
  });
  if (open) await openActivity(bindings, saved.id, author, saved.version);
  await run(
    "UPDATE activities SET allow_raise=? WHERE id=?",
    Number(allow),
    saved.id,
  );
  return saved.id;
}

type Row = {
  claimed_count: number;
  total_count: number;
  raise_count: number;
  raise_people: number;
  raised_minor: number;
  raised_shares: number;
  raise_unit_minor: number;
};
const rowOf = async (id: string) =>
  (await env.DB.prepare(
    "SELECT claimed_count,total_count,raise_count,raise_people,raised_minor,raised_shares,raise_unit_minor FROM activities WHERE id=?",
  )
    .bind(id)
    .first<Row>()) as Row;
const lockOf = (id: string) =>
  env.DB.prepare(
    "SELECT id,amount_minor,remaining_minor FROM balance_locks WHERE activity_id=?",
  )
    .bind(id)
    .first<{ id: string; amount_minor: number; remaining_minor: number }>();
const sharesOf = async (id: string) =>
  (
    await env.DB.prepare(
      "SELECT amount_minor FROM reward_inventory WHERE activity_id=? ORDER BY position",
    )
      .bind(id)
      .all<{ amount_minor: number }>()
  ).results.map((share) => share.amount_minor);
const accountOf = (userId: string) =>
  env.DB.prepare(
    "SELECT available_minor,locked_minor FROM balance_accounts WHERE user_id=?",
  )
    .bind(userId)
    .first<{ available_minor: number; locked_minor: number }>();

type Raise = {
  kind?: "amount" | "shares";
  amount?: number;
  shares?: number;
  unit?: number | null;
  by?: string;
  seq?: number;
  claimedBefore?: number;
  totalBefore?: number;
  createdAt?: number;
  commitment?: string;
};

/** One 加注's writes, in the batch's order, each under its own name. */
async function parts(id: string, raise: Raise = {}) {
  const row = await rowOf(id);
  // A draft holds no 🐟.
  const lock = (await lockOf(id)) ?? { id: "none" };
  const kind = raise.kind ?? "amount";
  const amount = raise.amount ?? 400;
  const shares = kind === "shares" ? (raise.shares ?? 2) : 0;
  const unit = raise.unit ?? null;
  const by = raise.by ?? helper;
  const raiseId = crypto.randomUUID();
  const mode = await env.DB.prepare(
    "SELECT json_extract(config,'$.money.mode') AS mode FROM activities WHERE id=?",
  )
    .bind(id)
    .first<Mode>("mode");
  const others = await env.DB.prepare(
    "SELECT COUNT(*) AS n FROM activity_raises WHERE activity_id=? AND user_id=?",
  )
    .bind(id, by)
    .first<number>("n");
  const createdAt =
    raise.createdAt ??
    Math.max(
      Date.now(),
      ((await env.DB.prepare(
        "SELECT MAX(claimed_at) AS at FROM claims WHERE activity_id=?",
      )
        .bind(id)
        .first<number | null>("at")) ?? 0) + 1,
    );
  const entry = (entryKind: "raise" | "raise_lock") =>
    env.DB.prepare(
      `INSERT INTO balance_entries(id,user_id,kind,available_delta_minor,locked_delta_minor,lock_id,raise_id,created_at)
        VALUES(?,?,?,?,?,?,?,?)`,
    ).bind(
      crypto.randomUUID(),
      entryKind === "raise" ? by : author,
      entryKind,
      entryKind === "raise" ? -amount : 0,
      entryKind === "raise" ? 0 : amount,
      lock.id,
      raiseId,
      createdAt,
    );
  const left = row.total_count - row.claimed_count;
  return {
    raiseId,
    record: env.DB.prepare(
      `INSERT INTO activity_raises(id,activity_id,user_id,seq,kind,amount_minor,share_count,unit_minor,claimed_before,total_before,
        commitment,secret_ciphertext,request_id,request_digest,created_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,'digest',?)`,
    ).bind(
      raiseId,
      id,
      by,
      raise.seq ?? row.raise_count + 1,
      kind,
      amount,
      shares,
      unit,
      raise.claimedBefore ?? row.claimed_count,
      raise.totalBefore ?? row.total_count,
      raise.commitment ?? null,
      raise.commitment ? "sealed" : null,
      crypto.randomUUID(),
      createdAt,
    ),
    out: entry("raise"),
    into: entry("raise_lock"),
    grow: env.DB.prepare(
      "UPDATE balance_locks SET amount_minor=amount_minor+?,remaining_minor=remaining_minor+? WHERE id=?",
    ).bind(amount, amount, lock.id),
    // A 限时开奖 has no 份 until it is drawn.
    shares:
      mode === "timed_draw"
        ? env.DB.prepare("SELECT 1")
        : kind === "amount"
          ? env.DB.prepare(
              `UPDATE reward_inventory SET amount_minor=amount_minor+? WHERE activity_id=?
                AND NOT EXISTS(SELECT 1 FROM claims c WHERE c.activity_id=reward_inventory.activity_id AND c.inventory_id=reward_inventory.id)`,
            ).bind(amount / left, id)
          : env.DB.prepare(
              `INSERT INTO reward_inventory(id,activity_id,position,kind,amount_minor,created_at)
                SELECT lower(hex(randomblob(16))),?,?+key,'ldc',?,? FROM json_each(?)`,
            ).bind(
              id,
              row.total_count,
              amount / shares,
              createdAt,
              JSON.stringify(Array(shares).fill(0)),
            ),
    totals: env.DB.prepare(
      `UPDATE activities SET raise_count=raise_count+1,raise_people=raise_people+?,raised_minor=raised_minor+?,
        raised_shares=raised_shares+?,raise_unit_minor=raise_unit_minor+?,total_count=total_count+? WHERE id=?`,
    ).bind(Number(others === 0), amount, shares, unit ?? 0, shares, id),
  };
}

async function write(id: string, raise: Raise = {}) {
  const one = await parts(id, raise);
  await env.DB.batch([one.record, one.out, one.into, one.shares, one.totals]);
  return one.raiseId;
}

/** Nothing of a refused batch stays. */
async function refused(
  id: string,
  statements: D1PreparedStatement[],
  why: string | RegExp,
) {
  const state = async () => ({
    row: await rowOf(id),
    lock: await lockOf(id),
    shares: await sharesOf(id),
    author: await accountOf(author),
    helper: await accountOf(helper),
    raises: await env.DB.prepare(
      "SELECT COUNT(*) AS n FROM activity_raises WHERE activity_id=?",
    )
      .bind(id)
      .first("n"),
  });
  const before = await state();
  await expect(env.DB.batch(statements)).rejects.toThrow(why);
  expect(await state()).toEqual(before);
}

const claim = (id: string, userId: string) =>
  claimActivity(bindings, id, userId, {
    submissionId: crypto.randomUUID(),
    password: "RaisePassword",
  });

beforeEach(async () => {
  admin = await person();
  author = await person("100.00");
  helper = await person("50.00");
  await run(
    "UPDATE balance_settings SET hongbao_enabled=1,raise_enabled=1,version=version+1 WHERE id='global'",
  );
});

describe("加注 in the database", () => {
  it.each(MODES)(
    "takes a whole 加金额 and a whole 加名额 on %s, and gives what is left back to its author",
    async (mode) => {
      const id = await opened(mode);
      const unit = mode === "fixed" ? 100 : null;
      const sealed = await sharesOf(id);
      await write(id, { amount: 400, unit });
      await write(id, {
        kind: "shares",
        amount: 400,
        shares: 2,
        ...(mode === "random" ? { commitment: "a".repeat(64) } : {}),
      });
      // The author's own, with 允许加注 off.
      await run("UPDATE activities SET allow_raise=0 WHERE id=?", id);
      await write(id, {
        amount: 600,
        unit,
        by: author,
      });
      expect(await rowOf(id)).toEqual({
        claimed_count: 0,
        total_count: 6,
        raise_count: 3,
        raise_people: 2,
        raised_minor: 1400,
        raised_shares: 2,
        raise_unit_minor: mode === "fixed" ? 200 : 0,
      });
      expect(await lockOf(id)).toMatchObject({
        amount_minor: 1800,
        remaining_minor: 1800,
      });
      expect(await accountOf(helper)).toEqual({
        available_minor: 5000 - 800,
        locked_minor: 0,
      });
      expect(await accountOf(author)).toEqual({
        available_minor: 10000 - 400 - 600,
        locked_minor: 1800,
      });
      expect(await sharesOf(id)).toEqual(
        mode === "timed_draw"
          ? []
          : [...sealed.map((share) => share + 200), 300, 300],
      );
      // A 限时开奖 is drawn first (raise-draw.test.ts).
      if (mode === "timed_draw") return;
      await run("UPDATE activities SET deadline=1 WHERE id=?", id);
      await refreshActivityLifecycle(bindings, id);
      expect(await accountOf(author)).toEqual({
        available_minor: 10000 - 400 - 600 + 1800,
        locked_minor: 0,
      });
    },
  );

  it.each(MODES)(
    "moves nothing of a %s without its 加注 being added",
    async (mode) => {
      const id = await opened(mode);
      const one = await parts(id, { amount: 400 });
      const more = await parts(id, { kind: "shares" });
      await refused(id, [one.grow], "balance_lock_raise_mismatch");
      await refused(id, [one.out], "raise entry mismatch");
      await refused(id, [one.into], "raise entry mismatch");
      await refused(id, [one.totals], "invalid_activity_raise");
      for (const column of [
        "raise_people",
        "raised_minor",
        "raised_shares",
        "raise_unit_minor",
      ])
        await refused(
          id,
          [
            env.DB.prepare(
              `UPDATE activities SET ${column}=1 WHERE id='${id}'`,
            ),
          ],
          "invalid_activity_raise",
        );
      if (mode === "timed_draw") {
        await refused(
          id,
          [
            env.DB.prepare(
              "UPDATE activities SET total_count=5 WHERE id=?",
            ).bind(id),
          ],
          "immutable_draw_config",
        );
        return;
      }
      await refused(id, [one.shares], "immutable_queue");
      await refused(id, [more.shares], "immutable_queue");
    },
  );

  it.each(MODES)(
    "lets a %s take a 加注 only with both entries, each once",
    async (mode) => {
      const id = await opened(mode);
      const one = await parts(id);
      // The lock grown by hand, with no entry or only the first.
      await refused(
        id,
        [one.record, one.grow, one.shares, one.totals],
        "invalid_activity_raise",
      );
      await refused(
        id,
        [one.record, one.out, one.grow, one.shares, one.totals],
        "invalid_activity_raise",
      );
      await refused(
        id,
        [one.record, one.out, one.shares, one.totals],
        "invalid_activity_raise",
      );
      // The author's before its maker's.
      await refused(id, [one.record, one.into], "raise entry mismatch");
      // Locked twice, by an entry or by hand.
      await refused(
        id,
        [one.record, one.out, one.into, one.into],
        /balance entry exists|UNIQUE/,
      );
      await refused(
        id,
        [one.record, one.out, one.into, one.grow, one.shares, one.totals],
        "invalid_activity_raise",
      );
      // And once it took effect, not again.
      await env.DB.batch([
        one.record,
        one.out,
        one.into,
        one.shares,
        one.totals,
      ]);
      await refused(id, [one.grow], "balance_lock_raise_mismatch");
      await refused(id, [one.totals], "invalid_activity_raise");
    },
  );

  it("takes the entries only as the 加注 is: its maker, its amount, the 红包's own lock", async () => {
    const id = await opened("fixed");
    const other = await opened("fixed");
    const one = await parts(id, { amount: 400, unit: 100 });
    const entry = (change: Record<string, unknown>) => {
      const row = {
        id: crypto.randomUUID(),
        user_id: helper,
        kind: "raise",
        available_delta_minor: -400,
        locked_delta_minor: 0,
        lock_id: null,
        raise_id: one.raiseId,
        created_at: Date.now(),
        ...change,
      };
      return env.DB.prepare(
        `INSERT INTO balance_entries(${Object.keys(row).join(",")}) VALUES(${Object.keys(
          row,
        )
          .map(() => "?")
          .join(",")})`,
      ).bind(...Object.values(row));
    };
    const lock = (await lockOf(id))?.id;
    const otherLock = (await lockOf(other))?.id;
    for (const wrong of [
      { lock_id: lock, user_id: author },
      { lock_id: lock, available_delta_minor: -300 },
      { lock_id: otherLock },
      { lock_id: lock, raise_id: crypto.randomUUID() },
    ])
      await refused(id, [one.record, entry(wrong)], "raise entry mismatch");
    for (const wrong of [
      { user_id: helper },
      { locked_delta_minor: 500 },
      { lock_id: otherLock },
    ])
      await refused(
        id,
        [
          one.record,
          one.out,
          entry({
            kind: "raise_lock",
            user_id: author,
            available_delta_minor: 0,
            locked_delta_minor: 400,
            lock_id: lock,
            ...wrong,
          }),
        ],
        "raise entry mismatch",
      );
    // Only a 加注's own entries name one.
    const adjusted = await env.DB.prepare(
      "SELECT adjustment_id FROM balance_entries WHERE user_id=? AND kind='adjustment'",
    )
      .bind(helper)
      .first<string>("adjustment_id");
    await refused(
      id,
      [
        one.record,
        entry({
          kind: "adjustment",
          adjustment_id: adjusted,
          available_delta_minor: 100,
        }),
      ],
      "balance_entries_shape_valid",
    );
    // More than its maker has.
    const dear = await parts(id, { amount: 6000, unit: 1500 });
    await refused(id, [dear.record, dear.out], "BALANCE_INSUFFICIENT");
  });

  it("adds only to unclaimed 份, and new ones only right after the last", async () => {
    const id = await opened("random");
    await claim(id, await person());
    const [first, second] = (
      await env.DB.prepare(
        "SELECT id FROM reward_inventory WHERE activity_id=? ORDER BY position",
      )
        .bind(id)
        .all<{ id: string }>()
    ).results.map((share) => share.id);
    const one = await parts(id, { amount: 300 });
    const change = (set: string, share: string | undefined) =>
      env.DB.prepare(
        `UPDATE reward_inventory SET ${set} WHERE activity_id=? AND id=?`,
      ).bind(id, share);
    for (const wrong of [
      change("amount_minor=amount_minor+300", first),
      change("amount_minor=amount_minor-1", second),
      change("amount_minor=amount_minor", second),
      change("amount_minor=amount_minor+300,position=9", second),
    ])
      await refused(id, [one.record, wrong], "immutable_queue");
    // An amount brings no 份, new 份 change no amount.
    const more = await parts(id, {
      kind: "shares",
      amount: 200,
      shares: 2,
      commitment: "b".repeat(64),
    });
    await refused(id, [one.record, more.shares], "immutable_queue");
    await refused(
      id,
      [more.record, change("amount_minor=amount_minor+200", second)],
      "immutable_queue",
    );
    const place = (position: number) =>
      env.DB.prepare(
        "INSERT INTO reward_inventory(id,activity_id,position,kind,amount_minor,created_at) VALUES(?,?,?,'ldc',100,1)",
      ).bind(crypto.randomUUID(), id, position);
    await refused(id, [more.record, place(6)], "immutable_queue");
    await refused(id, [more.record, place(3)], /immutable_queue|UNIQUE/);
    await env.DB.batch([
      more.record,
      more.out,
      more.into,
      more.shares,
      more.totals,
    ]);
    expect((await sharesOf(id)).slice(4)).toEqual([100, 100]);
    // Claims go on as before, on the new 份 too, and the last one ends it.
    for (let left = 5; left > 0; left -= 1) await claim(id, await person());
    expect(await rowOf(id)).toMatchObject({ claimed_count: 6, total_count: 6 });
    expect(await lockOf(id)).toMatchObject({
      amount_minor: 600,
      remaining_minor: 0,
    });
  });

  it("moves the totals by exactly the 加注", async () => {
    const id = await opened("fixed");
    await write(id, { amount: 400, unit: 100 });
    const one = await parts(id, { kind: "shares", amount: 400, shares: 2 });
    const totals = (change: string) =>
      env.DB.prepare(
        `UPDATE activities SET raise_count=raise_count+1,raised_minor=raised_minor+400,raised_shares=raised_shares+2,total_count=total_count+2${change} WHERE id=?`,
      ).bind(id);
    for (const wrong of [
      // Added twice by one person, counted once.
      ",raise_people=raise_people+1",
      ",raise_unit_minor=raise_unit_minor+1",
      ",raise_count=raise_count+2",
      ",raised_minor=raised_minor+399",
      ",raised_shares=raised_shares+1",
      ",total_count=total_count+1",
    ])
      await refused(
        id,
        [one.record, one.out, one.into, one.shares, totals(wrong)],
        "invalid_activity_raise",
      );
    // Its 份 stay what they came to: old code saving it would undo them.
    await refused(
      id,
      [
        env.DB.prepare("UPDATE activities SET total_count=3 WHERE id=?").bind(
          id,
        ),
      ],
      "invalid_activity_raise",
    );
    await run(
      "UPDATE activities SET title='改了标题',total_count=4 WHERE id=?",
      id,
    );
    // A draft has none; one nobody added to is not held to its count.
    const draft = await opened("fixed", { open: false });
    await expect(
      run("UPDATE activities SET raised_minor=100 WHERE id=?", draft),
    ).rejects.toThrow("invalid_activity_raise");
    await run("UPDATE activities SET total_count=9 WHERE id=?", draft);
  });

  it("refuses a 加注 the 红包 does not take", async () => {
    const refuse = async (id: string, raise: Raise = {}) =>
      refused(id, [(await parts(id, raise)).record], "invalid_raise");
    const id = await opened("fixed");
    for (const wrong of [
      { seq: 2 },
      { claimedBefore: 1 },
      { totalBefore: 5 },
      { kind: "shares", amount: 99_700, shares: 997 },
    ] satisfies Raise[])
      await refuse(id, wrong);
    // Below 1 🐟 for either kind, and the kinds' own fields.
    for (const wrong of [
      { amount: 99 },
      { kind: "shares", amount: 99, shares: 1 },
      { kind: "shares", amount: 100, shares: 1, unit: 100 },
      { amount: 100, commitment: "a".repeat(64) },
    ] satisfies Raise[])
      await refused(
        id,
        [(await parts(id, wrong)).record],
        "activity_raises_valid",
      );

    // After every claim before it.
    await claim(id, await person());
    const last = await env.DB.prepare(
      "SELECT MAX(claimed_at) AS at FROM claims WHERE activity_id=?",
    )
      .bind(id)
      .first<number>("at");
    await refuse(id, { createdAt: last ?? 0 });

    // 允许加注 off: only its author. The site's switch off: nobody.
    await run("UPDATE activities SET allow_raise=0 WHERE id=?", id);
    await refuse(id);
    await run("UPDATE balance_settings SET raise_enabled=0 WHERE id='global'");
    await refuse(id, { by: author });
    await run("UPDATE balance_settings SET raise_enabled=1 WHERE id='global'");
    await write(id, { amount: 300, unit: 100, by: author });

    // Past its deadline though not yet ended, ended, all claimed, a draft.
    const late = await opened("fixed");
    await run("UPDATE activities SET deadline=1 WHERE id=?", late);
    await refuse(late);
    const over = await opened("fixed");
    await run(
      "UPDATE activities SET ended_at=1,end_reason='manual' WHERE id=?",
      over,
    );
    await refuse(over);
    const empty = await opened("fixed");
    for (let left = 4; left > 0; left -= 1) await claim(empty, await person());
    await refuse(empty);
    await refuse(await opened("fixed", { open: false }));
    // A 限时开奖 whose sign-up closed.
    const closed = await opened("timed_draw");
    await run("UPDATE activities SET draw_state='settling' WHERE id=?", closed);
    await refuse(closed);
  });

  it("takes none on a 代码判定红包 whose 判定器 says nothing of it, one paid by a merchant, or a random one opened before queues were sealed", async () => {
    const raw = async (
      money: { mode: string },
      change: Record<string, unknown> = {},
    ) => {
      const id = crypto.randomUUID();
      const mode = money.mode === "code" ? "code" : "password";
      const row = {
        id,
        author_id: author,
        creation_request_id: id,
        creation_digest: "digest",
        title: "旧的红包",
        reward_type: "ldc",
        participation_mode: mode,
        payment_mode: "simulation",
        funding: "balance",
        force_dedicated: 1,
        join_square: 1,
        allow_raise: 1,
        allocation: "sequential",
        config: JSON.stringify({ participationMode: mode, money }),
        total_count: 4,
        created_at: 1,
        updated_at: 1,
        opened_at: 1,
        deadline: Date.now() + 3_600_000,
        ...change,
      };
      const columns = Object.keys(row);
      await run(
        `INSERT INTO activities(${columns.join(",")}) VALUES(${columns.map(() => "?").join(",")})`,
        ...Object.values(row),
      );
      return id;
    };
    for (const id of [
      await raw({ mode: "code" }),
      await raw({ mode: "fixed" }, { funding: "merchant" }),
      await raw({ mode: "random" }, { allocation: "random" }),
      await raw({ mode: "custom" }, { allocation: "random" }),
      await raw({ mode: "timed_draw" }, { draw_state: "waiting" }),
    ])
      await refused(id, [(await parts(id)).record], "invalid_raise");
    // What goes out in a fixed order never had a queue to seal.
    for (const mode of ["fixed", "custom"])
      await (await parts(await raw({ mode }))).record.run();
  });

  it("takes ten from one person", async () => {
    const id = await opened("random");
    for (let one = 0; one < 10; one += 1) await write(id);
    await refused(id, [(await parts(id)).record], "invalid_raise");
    await write(id, { by: author });
    expect(await rowOf(id)).toMatchObject({
      raise_count: 11,
      raise_people: 2,
      raised_minor: 4400,
    });
  });

  it("keeps a 加注 as written, its secret shown once, when the 红包 is over", async () => {
    const id = await opened("random");
    const raiseId = await write(id, {
      kind: "shares",
      commitment: "c".repeat(64),
    });
    for (const change of [
      "amount_minor=100",
      "user_id=activity_id",
      "seq=2",
      "created_at=1",
      "commitment=NULL,secret_ciphertext=NULL",
    ])
      await expect(
        run(`UPDATE activity_raises SET ${change} WHERE id=?`, raiseId),
      ).rejects.toThrow("immutable_raise");
    await expect(
      run("DELETE FROM activity_raises WHERE id=?", raiseId),
    ).rejects.toThrow("immutable_raise");
    const reveal = (secret: string) =>
      run(
        "UPDATE activity_raises SET secret=?,revealed_at=1 WHERE id=?",
        secret,
        raiseId,
      );
    await expect(reveal("d".repeat(64))).rejects.toThrow("immutable_raise");
    await run(
      "UPDATE activities SET ended_at=1,end_reason='manual' WHERE id=?",
      id,
    );
    await reveal("d".repeat(64));
    await expect(reveal("e".repeat(64))).rejects.toThrow("immutable_raise");
  });

  it("draws a raised 限时开奖 only with all its 加注 named, by code that knows them", async () => {
    const [raised, plain] = [
      await opened("timed_draw"),
      await opened("timed_draw"),
    ];
    await write(raised, { kind: "shares", amount: 400, shares: 2 });
    const closedAt = Date.now();
    const round = drandRoundAfter(closedAt);
    for (const id of [raised, plain])
      await run(
        "UPDATE activities SET draw_state='settling',draw_closed_at=?,draw_reason='manual',ended_at=?,end_reason='manual' WHERE id=?",
        closedAt,
        closedAt,
        id,
      );
    const proof = (id: string, hash: string | null, count: number | null) =>
      run(
        `INSERT INTO activity_random_proofs(activity_id,kind,version,round,round_at,roster_hash,roster_count,raise_hash,raise_count,created_at)
          VALUES(?,'draw',2,?,?,?,0,?,?,1)`,
        id,
        round,
        drandRoundAt(round),
        "0".repeat(64),
        hash,
        count,
      );
    const hash = "f".repeat(64);
    await expect(proof(raised, null, null)).rejects.toThrow(
      "invalid_random_proof",
    );
    await expect(proof(raised, hash, 2)).rejects.toThrow(
      "invalid_random_proof",
    );
    await expect(proof(plain, hash, 1)).rejects.toThrow("invalid_random_proof");
    await proof(raised, hash, 1);
    await proof(plain, null, null);
    await expect(
      run(
        "UPDATE activity_random_proofs SET raise_hash=? WHERE activity_id=?",
        "1".repeat(64),
        raised,
      ),
    ).rejects.toThrow("immutable_random_proof");
    const plan = (id: string, policy: string) =>
      run(
        "INSERT INTO activity_draw_plans(activity_id,participant_count,payload,created_at) VALUES(?,0,?,1)",
        id,
        JSON.stringify({ policy, inventory: [], winners: [] }),
      );
    await expect(plan(raised, "timed_draw_v2")).rejects.toThrow(
      "invalid_draw_plan",
    );
    await plan(raised, "timed_draw_v3");
    await plan(plain, "timed_draw_v2");
  });
});
