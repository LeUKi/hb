// 退回 (docs/balance-design.md §16, 2026-12-27): whoever received a 转账
// sends it back to the one who made it, PLUS or not, and all of it together
// never comes to more than the 转账 was; what the API refuses, and what the
// database does whatever the API lets through (migration 0097).
import {
  applyD1Migrations,
  createExecutionContext,
  type D1Migration,
  env,
  waitOnExecutionContext,
} from "cloudflare:test";
import {
  BALANCE_LIMITS,
  type BalanceTransfer,
  type BalanceTransferDetail,
} from "@hb/contracts";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { app } from "../src/app";
import { ledgerCheck } from "../src/balance/admin-ledger";
import {
  type Actor,
  actor,
  bindings,
  give,
  origin,
  plus,
  settings,
} from "./code-fixtures";

type Answer = {
  transfer: BalanceTransfer;
  error?: { code: string; message: string };
};

async function send(
  method: string,
  path: string,
  headers: Record<string, string>,
  body?: unknown,
) {
  const ctx = createExecutionContext();
  const response = await app.request(
    `${origin}/api${path}`,
    {
      method,
      headers: {
        ...(body === undefined ? {} : { "Content-Type": "application/json" }),
        ...headers,
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    },
    bindings,
    ctx,
  );
  await waitOnExecutionContext(ctx);
  return { status: response.status, json: (await response.json()) as unknown };
}

const call = (method: string, path: string, who: Actor, body?: unknown) =>
  send(
    method,
    path,
    {
      Cookie: who.cookie,
      "X-CSRF-Token": who.csrf,
      ...(method === "GET" ? {} : { Origin: origin }),
    },
    body,
  );

const nameOf = (who: Actor) =>
  env.DB.prepare("SELECT username FROM users WHERE id=?")
    .bind(who.id)
    .first<string>("username");

const available = async (who: Actor) =>
  (await env.DB.prepare(
    "SELECT available_minor FROM balance_accounts WHERE user_id=?",
  )
    .bind(who.id)
    .first<number>("available_minor")) ?? 0;

/** Every 转账 and entry there is: what a refusal must leave as it was. */
const written = () =>
  env.DB.prepare(
    "SELECT (SELECT COUNT(*) FROM balance_transfers) AS transfers,(SELECT COUNT(*) FROM balance_entries) AS entries",
  ).first();

async function pay(from: Actor, to: Actor, amount: string, remark?: string) {
  const made = await call("POST", "/me/balance/transfers", from, {
    requestId: crypto.randomUUID(),
    toUserId: to.externalId,
    toUsername: await nameOf(to),
    destination: "balance",
    amount,
    ...(remark ? { remark } : {}),
  });
  expect(made.status).toBe(200);
  return (made.json as Answer).transfer;
}

async function giveBack(
  who: Actor,
  id: string,
  amount: string,
  extra: Record<string, unknown> = {},
) {
  const made = await call("POST", `/me/balance/transfers/${id}/returns`, who, {
    requestId: crypto.randomUUID(),
    amount,
    ...extra,
  });
  return { status: made.status, ...(made.json as Answer) };
}

const read = async (who: Actor, id: string) =>
  (
    (await call("GET", `/me/balance/transfers/${id}`, who)).json as {
      transfer: BalanceTransferDetail;
    }
  ).transfer;

/** A PLUS sender with 50 🐟, and someone without it who got 10 of them. */
async function received(amount = "10.00") {
  const [admin, sender, friend] = [await actor(), await actor(), await actor()];
  await plus(sender);
  await give(admin, sender, "50.00");
  const paid = await pay(sender, friend, amount, "午饭钱");
  return { admin, sender, friend, paid };
}

/** A 退回 as a bug might write it, past every check of the API's. */
async function insertReturn(
  from: Actor,
  to: Actor,
  returnOf: string,
  amountMinor: number,
  change: Record<string, unknown> = {},
) {
  const row: Record<string, unknown> = {
    id: crypto.randomUUID(),
    from_user_id: from.id,
    to_user_id: to.id,
    destination: "balance",
    amount_minor: amountMinor,
    request_id: crypto.randomUUID(),
    request_digest: "test",
    recipient_external_id: to.externalId,
    recipient_username: await nameOf(to),
    created_at: Date.now(),
    return_of: returnOf,
    ...change,
  };
  const names = Object.keys(row);
  await env.DB.prepare(
    `INSERT INTO balance_transfers (${names.join(",")}) VALUES (${names.map(() => "?").join(",")})`,
  )
    .bind(...Object.values(row))
    .run();
  return String(row.id);
}

beforeEach(async () => {
  vi.spyOn(console, "info").mockImplementation(() => {});
  await settings({ transfer_enabled: 1 });
});

describe("退回", () => {
  it("sends a 转账 back in parts, without PLUS, and both sides read which 转账 it was", async () => {
    const { sender, friend, paid } = await received();
    expect(await read(friend, paid.id)).toMatchObject({
      returnOf: null,
      original: null,
      returned: null,
      returnableMinor: 1000,
    });
    // Its sender has nothing to 退回, whatever is left of it.
    expect(await read(sender, paid.id)).toMatchObject({ returnableMinor: 0 });

    const first = await giveBack(friend, paid.id, "4.00", {
      remark: "多转了",
    });
    expect(first.status).toBe(200);
    expect(first.transfer).toMatchObject({
      direction: "out",
      purpose: "transfer",
      destination: "balance",
      amountMinor: 400,
      remark: "多转了",
      status: "sent",
      returnOf: paid.id,
      counterpart: { userId: sender.externalId },
    });
    expect([await available(sender), await available(friend)]).toEqual([
      4400, 600,
    ]);
    // 6 are left of it: 1 分 more is refused, and says how many.
    const before = await written();
    expect(await giveBack(friend, paid.id, "6.01")).toMatchObject({
      status: 409,
      error: { code: "RETURN_OVER_LEFT", message: "最多还能退 6.00 🐟。" },
    });
    expect(await written()).toEqual(before);
    const rest = await giveBack(friend, paid.id, "6.00");
    expect(rest.status).toBe(200);
    expect(await giveBack(friend, paid.id, "0.01")).toMatchObject({
      status: 409,
      error: {
        code: "NOTHING_TO_RETURN",
        message: "这笔转账已经全部退回。",
      },
    });
    expect([await available(sender), await available(friend)]).toEqual([
      5000, 0,
    ]);

    const { createdAt: at } = rest.transfer;
    for (const who of [sender, friend]) {
      const opened = await read(who, paid.id);
      expect(opened).toMatchObject({
        returnableMinor: 0,
        returned: { totalMinor: 1000 },
      });
      expect(
        [...(opened.returned?.items ?? [])].sort(
          (a, b) => a.amountMinor - b.amountMinor,
        ),
      ).toEqual([
        {
          id: first.transfer.id,
          amountMinor: 400,
          createdAt: first.transfer.createdAt,
        },
        { id: rest.transfer.id, amountMinor: 600, createdAt: at },
      ]);
      // The 退回 names its 转账; it is not one to 退回 itself.
      expect(await read(who, rest.transfer.id)).toMatchObject({
        returnOf: paid.id,
        original: {
          id: paid.id,
          amountMinor: 1000,
          createdAt: paid.createdAt,
        },
        returned: null,
        returnableMinor: 0,
      });
      const lines = (await call("GET", "/me/balance?filter=transfer", who))
        .json as { items: { transfer: BalanceTransfer }[] };
      expect(lines.items.map(({ transfer }) => transfer.returnOf)).toEqual(
        expect.arrayContaining([null, paid.id, paid.id]),
      );
    }
    expect((await ledgerCheck(bindings)).count).toBe(0);
  });

  it("is once for one request, however often it is sent, and never two at once over the amount", async () => {
    const { admin, sender, friend, paid } = await received();
    // 可用 is no bound here: only the 转账 is.
    await give(admin, friend, "50.00");
    const requestId = crypto.randomUUID();
    const twice = await Promise.all(
      [1, 2].map(() => giveBack(friend, paid.id, "3.00", { requestId })),
    );
    expect(twice.map((one) => one.status)).toEqual([200, 200]);
    expect(twice[0]?.transfer.id).toBe(twice[1]?.transfer.id);
    const again = await giveBack(friend, paid.id, "3.00", { requestId });
    expect(again.transfer.id).toBe(twice[0]?.transfer.id);
    expect(await available(friend)).toBe(5700);
    // The same number for anything else is refused: another amount, or a 转账.
    expect(
      await giveBack(friend, paid.id, "2.00", { requestId }),
    ).toMatchObject({
      status: 409,
      error: { code: "TRANSFER_REQUEST_REUSED" },
    });
    // Or the same amount of another 转账: never that one's answer for this.
    const other = await pay(sender, friend, "10.00");
    expect(
      await giveBack(friend, other.id, "3.00", { requestId }),
    ).toMatchObject({
      status: 409,
      error: { code: "TRANSFER_REQUEST_REUSED" },
    });
    expect((await read(friend, other.id)).returned).toBeNull();
    await plus(friend);
    expect(
      (
        await call("POST", "/me/balance/transfers", friend, {
          requestId,
          toUserId: sender.externalId,
          toUsername: await nameOf(sender),
          destination: "balance",
          amount: "3.00",
        })
      ).status,
    ).toBe(409);

    // 7 are left; four 退回 of 5 at once: one gets in, the rest are told.
    const before = await written();
    const raced = await Promise.all(
      [1, 2, 3, 4].map(() => giveBack(friend, paid.id, "5.00")),
    );
    expect(raced.map((one) => one.status).sort()).toEqual([200, 409, 409, 409]);
    for (const one of raced.filter(({ status }) => status === 409))
      expect(one.error).toMatchObject({
        code: "RETURN_OVER_LEFT",
        message: "最多还能退 2.00 🐟。",
      });
    expect(await written()).toEqual({
      transfers: Number(before?.transfers) + 1,
      entries: Number(before?.entries) + 2,
    });
    expect((await read(friend, paid.id)).returned?.totalMinor).toBe(800);
    expect(await available(friend)).toBe(6200);
    expect((await ledgerCheck(bindings)).count).toBe(0);
  });

  it("rechecks in the write what changed since it was read", async () => {
    const { sender, friend, paid } = await received();
    const change = (sql: string, id: string) => () =>
      env.DB.prepare(sql).bind(id).run();
    // Each after the checks and before the write.
    for (const [meanwhile, after, status, error] of [
      [
        () => settings({ transfer_enabled: 0 }),
        () => settings({ transfer_enabled: 1 }),
        403,
        { code: "TRANSFER_DISABLED", message: "转账暂时关闭" },
      ],
      [
        change("UPDATE users SET active=0 WHERE id=?", friend.id),
        change("UPDATE users SET active=1 WHERE id=?", friend.id),
        403,
        { code: "ACCOUNT_INACTIVE", message: "这个账号已经停用。" },
      ],
      [
        change("UPDATE users SET active=0 WHERE id=?", sender.id),
        change("UPDATE users SET active=1 WHERE id=?", sender.id),
        409,
        { code: "RECIPIENT_INACTIVE" },
      ],
      [
        change(
          "UPDATE balance_accounts SET available_minor=99 WHERE user_id=?",
          friend.id,
        ),
        change(
          "UPDATE balance_accounts SET available_minor=1000 WHERE user_id=?",
          friend.id,
        ),
        409,
        { code: "BALANCE_INSUFFICIENT", message: "可用不足" },
      ],
    ] as const) {
      const batch = env.DB.batch.bind(env.DB);
      const spy = vi
        .spyOn(env.DB, "batch")
        .mockImplementationOnce(async (statements) => {
          await meanwhile();
          return batch(statements);
        });
      const before = await written();
      try {
        expect(await giveBack(friend, paid.id, "1.00")).toMatchObject({
          status,
          error,
        });
        expect(spy).toHaveBeenCalled();
      } finally {
        spy.mockRestore();
        await after();
      }
      expect(await written()).toEqual(before);
    }
    expect((await giveBack(friend, paid.id, "1.00")).status).toBe(200);
  });

  it("takes no more than 可用, which can be below zero, and leaves nothing behind", async () => {
    const { admin, friend, paid } = await received();
    // Spent since: 2 of the 10 are still there.
    await plus(friend);
    await pay(friend, admin, "8.00");
    const before = await written();
    expect(await giveBack(friend, paid.id, "2.01")).toMatchObject({
      status: 409,
      error: { code: "BALANCE_INSUFFICIENT", message: "可用不足" },
    });
    await env.DB.prepare(
      "UPDATE balance_accounts SET available_minor=-500 WHERE user_id=?",
    )
      .bind(friend.id)
      .run();
    expect(await giveBack(friend, paid.id, "0.01")).toMatchObject({
      status: 409,
      error: { code: "BALANCE_INSUFFICIENT" },
    });
    expect(await written()).toEqual(before);
    await env.DB.prepare(
      "UPDATE balance_accounts SET available_minor=200 WHERE user_id=?",
    )
      .bind(friend.id)
      .run();
    expect((await giveBack(friend, paid.id, "2.00")).status).toBe(200);
  });

  it("is only of a 转账 one received, to an account in use, while 转账 is on", async () => {
    const { sender, friend, paid } = await received();
    const back = await giveBack(friend, paid.id, "1.00");
    const stranger = await actor();
    const before = await written();
    for (const [who, id, status, code] of [
      [stranger, paid.id, 404, "TRANSFER_NOT_FOUND"],
      [friend, crypto.randomUUID(), 404, "TRANSFER_NOT_FOUND"],
      [sender, paid.id, 409, "TRANSFER_NOT_RETURNABLE"],
      // A 退回 is not sent back in turn.
      [sender, back.transfer.id, 409, "TRANSFER_NOT_RETURNABLE"],
    ] as const)
      expect(await giveBack(who, id, "0.50")).toMatchObject({
        status,
        error: { code },
      });
    for (const body of [{ amount: "0" }, { amount: "1.001" }, { to: "x" }])
      expect(await giveBack(friend, paid.id, "1.00", body)).toMatchObject({
        status: 400,
        error: { code: "INVALID_TRANSFER" },
      });
    // As every write from a page: with its Origin and CSRF token.
    const headers = { Cookie: friend.cookie, "X-CSRF-Token": friend.csrf };
    const body = { requestId: crypto.randomUUID(), amount: "1.00" };
    const path = `/me/balance/transfers/${paid.id}/returns`;
    expect((await send("POST", path, headers, body)).status).toBe(403);
    expect(
      (
        await send(
          "POST",
          path,
          { Cookie: friend.cookie, Origin: origin },
          body,
        )
      ).status,
    ).toBe(403);

    await settings({ transfer_enabled: 0 });
    expect(await giveBack(friend, paid.id, "1.00")).toMatchObject({
      status: 403,
      error: { code: "TRANSFER_DISABLED" },
    });
    await settings({ transfer_enabled: 1 });
    const active = (value: number) =>
      env.DB.prepare("UPDATE users SET active=? WHERE id=?")
        .bind(value, sender.id)
        .run();
    await active(0);
    expect(await giveBack(friend, paid.id, "1.00")).toMatchObject({
      status: 409,
      error: {
        code: "RECIPIENT_INACTIVE",
        message: "对方的账号已经停用，不能退回。",
      },
    });
    await active(1);
    expect(await written()).toEqual(before);
    // Whoever made it has another username by now: it is still theirs.
    await env.DB.prepare("UPDATE users SET username=? WHERE id=?")
      .bind(`renamed_${sender.id.slice(0, 8)}`, sender.id)
      .run();
    expect((await giveBack(friend, paid.id, "1.00")).status).toBe(200);
  });

  it("opens no other way to send 🐟 to someone without PLUS", async () => {
    const { sender, friend, paid } = await received();
    expect((await giveBack(friend, paid.id, "1.00")).status).toBe(200);
    const to = {
      toUserId: sender.externalId,
      toUsername: await nameOf(sender),
      amount: "1.00",
    };
    for (const [method, path, body] of [
      ["GET", `/me/balance/recipients?username=${to.toUsername}`, undefined],
      [
        "POST",
        "/me/balance/transfers",
        { ...to, requestId: crypto.randomUUID(), destination: "balance" },
      ],
      [
        "POST",
        "/me/balance/checkouts",
        { ...to, requestId: crypto.randomUUID() },
      ],
      ["POST", "/me/balance/api-keys", { name: "网站", dailyLimit: null }],
    ] as const)
      expect((await call(method, path, friend, body)).status, path).toBe(403);
    expect(await available(friend)).toBe(900);
  });

  it(`takes at most ${BALANCE_LIMITS.returnsPerTransfer} 退回 of one 转账, read by their index`, async () => {
    const { friend, paid } = await received();
    for (let index = 1; index < BALANCE_LIMITS.returnsPerTransfer; index++)
      expect((await giveBack(friend, paid.id, "0.01")).status).toBe(200);
    // The last one, asked for twice at once.
    const last = await Promise.all(
      [1, 2].map(() => giveBack(friend, paid.id, "0.01")),
    );
    expect(last.map((one) => one.status).sort()).toEqual([200, 409]);
    expect(await giveBack(friend, paid.id, "0.01")).toMatchObject({
      status: 409,
      error: { code: "NOTHING_TO_RETURN" },
    });
    expect(await read(friend, paid.id)).toMatchObject({
      returnableMinor: 0,
      returned: { totalMinor: BALANCE_LIMITS.returnsPerTransfer },
    });
    for (const sql of [
      "SELECT id FROM balance_transfers WHERE return_of=? ORDER BY created_at DESC,id DESC",
      "SELECT SUM(amount_minor) FROM balance_transfers WHERE return_of=?",
      "SELECT COUNT(*) FROM balance_transfers WHERE return_of=?",
    ]) {
      const plan = await env.DB.prepare(`EXPLAIN QUERY PLAN ${sql}`)
        .bind(paid.id)
        .all<{ detail: string }>();
      expect(plan.results[0]?.detail).toMatch(
        /^SEARCH balance_transfers USING (COVERING )?INDEX balance_transfers_return_idx/,
      );
    }
    // What the insert trigger asks, which no plan shows: taken from its text.
    const trigger = await env.DB.prepare(
      "SELECT sql FROM sqlite_master WHERE type='trigger' AND name='balance_transfers_insert_valid'",
    ).first<string>("sql");
    const asked = trigger
      ?.match(/SELECT 1 FROM balance_transfers o[\s\S]*?<=o\.amount_minor/)?.[0]
      .replace(/NEW\.\w+/g, "?");
    const { results } = await env.DB.prepare(`EXPLAIN QUERY PLAN ${asked}`)
      .bind("a", "b", "c", 1)
      .all<{ detail: string }>();
    expect(
      results
        .map(({ detail }) => detail)
        .filter((detail) => /^(SCAN|SEARCH)/.test(detail)),
    ).toEqual([
      expect.stringMatching(/^SEARCH o USING INDEX \S+ \(id=\?\)/),
      expect.stringMatching(/^SEARCH r USING INDEX balance_transfers_return/),
    ]);
  });

  it("tells whoever gets it back that it is a 退回, and of which 转账", async () => {
    const { sender, friend, paid } = await received();
    const back = await giveBack(friend, paid.id, "4.00", { remark: "多转了" });
    const kept = await env.DB.prepare(
      "SELECT user_id,kind,subject,body FROM notifications WHERE dedupe_key=?",
    )
      .bind(`transfer_received:${back.transfer.id}`)
      .first<{
        user_id: string;
        kind: string;
        subject: string;
        body: string;
      }>();
    const name = await nameOf(friend);
    expect(kept).toMatchObject({
      user_id: sender.id,
      kind: "transfer_received",
      subject: `红包站：@${name} 退回给你 4.00 🐟`,
    });
    const said = kept?.body.replace(/\s+/gu, "") ?? "";
    expect(said).toContain(`@${name}退回给你4.00🐟：“多转了”`);
    expect(said).toMatch(
      /已经存进你的🐟额。退的是你\d+月\d+日\d\d:\d\d转给对方的10\.00🐟。/,
    );
    expect(said).toContain(`/balance?transfer=${back.transfer.id}`);
  });
});

describe("the open API and a 退回", () => {
  it("shows one as a received 转账, and leaves the key's own as it was", async () => {
    const [admin, site, friend] = [await actor(), await actor(), await actor()];
    await plus(site);
    await give(admin, site, "50.00");
    const { token, key } = (
      await call("POST", "/me/balance/api-keys", site, {
        name: "网站",
        dailyLimit: "10.00",
      })
    ).json as { token: string; key: { id: string } };
    const open = (method: string, path: string, body?: unknown) =>
      send(method, `/open${path}`, { Authorization: `Bearer ${token}` }, body);
    const order = {
      outTransferNo: "order-1",
      toUserId: friend.externalId,
      toUsername: await nameOf(friend),
      amount: "8.00",
    };
    const sent = (await open("POST", "/balance/transfers", order)).json as {
      transfer: Record<string, unknown>;
    };
    const paid = await env.DB.prepare(
      "SELECT id FROM balance_transfers WHERE out_transfer_no='order-1' AND from_user_id=?",
    )
      .bind(site.id)
      .first<string>("id");
    // Made by a key: returned from the page like any other.
    const back = await giveBack(friend, paid ?? "", "8.00", { remark: "退款" });
    expect(back.status).toBe(200);
    const again = (await open("POST", "/balance/transfers", order)).json as {
      transfer: Record<string, unknown>;
    };
    expect(again.transfer).toEqual(sent.transfer);
    const listed = (await open("GET", "/balance/transfers")).json as {
      items: Record<string, unknown>[];
    };
    expect(listed.items).toHaveLength(2);
    // The same fields on both lines, none of them new.
    for (const item of listed.items)
      expect(Object.keys(item).sort()).toEqual(
        Object.keys(sent.transfer).sort(),
      );
    expect(listed.items).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          direction: "in",
          outTransferNo: null,
          amount: "8.00",
          remark: "退款",
          status: "sent",
        }),
        expect.objectContaining({
          direction: "out",
          outTransferNo: "order-1",
          status: "sent",
        }),
      ]),
    );
    // What came back does not open the key's 每日上限 again.
    expect(
      (
        await open("POST", "/balance/transfers", {
          ...order,
          outTransferNo: "order-2",
        })
      ).json,
    ).toMatchObject({ error: { code: "DAILY_LIMIT_EXCEEDED" } });
    expect(
      await env.DB.prepare(
        "SELECT transfer_count,transfer_total_minor FROM balance_api_keys WHERE id=?",
      )
        .bind(key.id)
        .first(),
    ).toEqual({ transfer_count: 1, transfer_total_minor: 800 });
  });
});

describe("what the database holds about a 退回 (migration 0097)", () => {
  const refused = /transfer is inconsistent/;

  it("refuses one that does not go back the way its 转账 came, or over its amount", async () => {
    const { sender, friend, paid } = await received();
    const stranger = await actor();
    await plus(friend);
    const theirs = await pay(friend, sender, "1.00");
    const { key } = (
      await call("POST", "/me/balance/api-keys", friend, {
        name: "网站",
        dailyLimit: null,
      })
    ).json as { key: { id: string } };
    // From someone else, to someone else, the way it went, of none, over it.
    await expect(insertReturn(stranger, sender, paid.id, 100)).rejects.toThrow(
      refused,
    );
    await expect(insertReturn(friend, stranger, paid.id, 100)).rejects.toThrow(
      refused,
    );
    await expect(insertReturn(sender, friend, paid.id, 100)).rejects.toThrow(
      refused,
    );
    await expect(insertReturn(friend, sender, theirs.id, 100)).rejects.toThrow(
      refused,
    );
    await expect(
      insertReturn(friend, sender, crypto.randomUUID(), 100),
    ).rejects.toThrow(refused);
    await expect(insertReturn(friend, sender, paid.id, 1001)).rejects.toThrow(
      refused,
    );
    // Never by a key.
    await expect(
      insertReturn(friend, sender, paid.id, 100, {
        api_key_id: key.id,
        out_transfer_no: "x-1",
        request_id: null,
      }),
    ).rejects.toThrow(refused);
    const back = await giveBack(friend, paid.id, "4.00");
    await expect(insertReturn(friend, sender, paid.id, 601)).rejects.toThrow(
      refused,
    );
    // Not of a 退回.
    await expect(
      insertReturn(sender, friend, back.transfer.id, 100),
    ).rejects.toThrow(refused);
    // What one returns never changes, nor becomes a 退回 later.
    for (const [id, to] of [
      [back.transfer.id, null],
      [theirs.id, paid.id],
    ])
      await expect(
        env.DB.prepare("UPDATE balance_transfers SET return_of=? WHERE id=?")
          .bind(to, id)
          .run(),
      ).rejects.toThrow(/fixed/);
  });

  it("对账 counts one past what its 转账 was, or not back the way it came", async () => {
    const { admin, sender, friend, paid } = await received();
    const back = await giveBack(friend, paid.id, "8.00");
    await give(admin, friend, "3.00");
    const stranger = await actor();
    await give(admin, stranger, "1.00");
    expect((await ledgerCheck(bindings)).count).toBe(0);
    const guard = await env.DB.prepare(
      "SELECT sql FROM sqlite_master WHERE type='trigger' AND name='balance_transfers_insert_valid'",
    ).first<string>("sql");
    await env.DB.prepare("DROP TRIGGER balance_transfers_insert_valid").run();
    /** One with both its entries: only what it returns is wrong. */
    const insertWhole = async (
      from: Actor,
      to: Actor,
      of: string,
      minor: number,
    ) => {
      const id = await insertReturn(from, to, of, minor);
      for (const [who, kind, delta] of [
        [from, "transfer_out", -minor],
        [to, "transfer_in", minor],
      ] as const)
        await env.DB.prepare(
          `INSERT INTO balance_entries (id,user_id,kind,available_delta_minor,locked_delta_minor,transfer_id,created_at)
          VALUES (?,?,?,?,0,?,?)`,
        )
          .bind(crypto.randomUUID(), who.id, kind, delta, id, Date.now())
          .run();
      return id;
    };
    let extra = "";
    const astray: string[] = [];
    try {
      extra = await insertWhole(friend, sender, paid.id, 300);
      // Of another 转账: back to someone else, by someone else, and of a 退回.
      const other = await pay(sender, friend, "1.00");
      const good = await giveBack(friend, other.id, "0.50");
      astray.push(
        await insertWhole(friend, stranger, other.id, 1),
        await insertWhole(stranger, sender, other.id, 1),
        await insertWhole(sender, friend, good.transfer.id, 1),
      );
    } finally {
      await env.DB.prepare(guard ?? "").run();
    }
    const { parts } = await ledgerCheck(bindings);
    expect(parts.map(({ kind, count }) => ({ kind, count }))).toEqual([
      { kind: "transfer", count: 5 },
    ]);
    expect(parts[0]?.items.map(({ id }) => id).sort()).toEqual(
      [extra, back.transfer.id, ...astray].sort(),
    );
  });

  it("changes no 转账 already there", async () => {
    const { TEST_LEGACY_DB: db, TEST_MIGRATIONS: all } = env as typeof env & {
      TEST_LEGACY_DB: D1Database;
      TEST_MIGRATIONS: D1Migration[];
    };
    await applyD1Migrations(
      db,
      all.filter((migration) => migration.name < "0097"),
    );
    const [from, to] = ["from", "to"];
    await db.batch(
      [from, to].map((id, index) =>
        db
          .prepare(
            "INSERT INTO users (id,external_id,username,display_name,created_at,updated_at) VALUES (?,?,?,?,0,0)",
          )
          .bind(id, String(index + 1), id, id),
      ),
    );
    const insert = (id: string, extra = "") =>
      db
        .prepare(
          `INSERT INTO balance_transfers (id,from_user_id,to_user_id,destination,amount_minor,request_id,request_digest,
            recipient_external_id,recipient_username,created_at${extra && ",return_of"})
          VALUES (?1,?2,?3,'balance',100,?1,'x',?4,?3,1${extra})`,
        )
        .bind(id, ...(extra ? [to, from, "1"] : [from, to, "2"]))
        .run();
    await insert("old");
    const rows = async () =>
      (await db.prepare("SELECT * FROM balance_transfers").all()).results;
    const before = await rows();
    await applyD1Migrations(db, all);
    expect(await rows()).toEqual(
      before.map((row) => ({ ...row, return_of: null })),
    );
    // What code from before it writes still goes in; a 退回 of the old too.
    await insert("new");
    await insert("back", ",'old'");
    await expect(insert("more", ",'old'")).rejects.toThrow(refused);
    expect(
      (await db.prepare("PRAGMA foreign_key_check").all()).results,
    ).toEqual([]);
  });
});
