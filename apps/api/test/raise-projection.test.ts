import type {
  AccountHistorySummary,
  ActivitySummary,
  LdcActivityInput,
  LdcMoney,
  MyRaise,
  PublicActivity,
  RaiseEntry,
} from "@hb/contracts";
import { beforeEach, describe, expect, it } from "vitest";
import { endActivity } from "../src/activities/lifecycle";
import { listActivities } from "../src/activities/service";
import { type Actor, actor, give, origin } from "./code-fixtures";
import { miniForum } from "./mini-fixtures";
import {
  bindings,
  draft,
  fish,
  MONEY,
  newToken,
  opened,
  raise,
  request,
  switches,
  take,
} from "./raise-fixtures";

// What every read says of a 红包 once it has 加注 (docs/raise-design.md §7).

let admin: Actor;
let author: Actor;
let helper: Actor;

async function read<T>(
  path: string,
  user: Actor | null = null,
  headers: Record<string, string> = {},
): Promise<T> {
  const response = await request(user, path, { headers });
  expect(response.status, path).toBe(200);
  return (await response.json()) as T;
}

const publicRead = async (
  id: string,
  user: Actor | null = null,
  headers: Record<string, string> = {},
) =>
  (
    await read<{ activity: PublicActivity }>(
      `/api/activities/${id}`,
      user,
      headers,
    )
  ).activity;

const raises = (id: string, user: Actor | null = null, cursor?: string) =>
  read<{ items: RaiseEntry[]; nextCursor: string | null }>(
    `/api/activities/${id}/raises${cursor ? `?cursor=${cursor}` : ""}`,
    user,
  );

/** A 拼手气 one of 4.00 in 4, then 3.00 on them and 2 more with 5.00. */
async function raised(
  extra: Partial<LdcActivityInput> = {},
  money: LdcMoney = MONEY.random(),
) {
  const activity = await opened(author, money, extra);
  const maker = extra.quantityVisibility === "fuzzy" ? author : helper;
  for (const input of [
    { kind: "amount", amount: "3.00" },
    { kind: "shares", count: 2, amount: "5.00" },
  ] as const)
    expect((await raise(maker, activity.id, input)).status).toBe(200);
  return activity;
}

beforeEach(async () => {
  [admin, author, helper] = await Promise.all([actor(), actor(), actor()]);
  await switches();
  await give(admin, author, "100.00");
  await give(admin, helper, "50.00");
});

describe("a 红包 with 加注, as read", () => {
  it("has the new totals everywhere, and its 加注 where they are told", async () => {
    const { id } = await raised();
    await take(id, await actor());
    const activity = await publicRead(id);
    expect(activity).toMatchObject({
      quantity: { mode: "exact", total: 6, claimed: 1, remaining: 5 },
      reward: { totalAmount: "12.00", count: 6 },
      raise: {
        on: true,
        everyone: true,
        count: 2,
        people: 1,
        amount: "8.00",
        shares: 2,
      },
    });
    // The same for whoever looks.
    for (const user of [author, helper])
      expect((await publicRead(id, user)).raise).toEqual(activity.raise);

    const { token } = await newToken(helper);
    const script = await publicRead(id, null, {
      Authorization: `Bearer ${token}`,
    });
    expect(script.reward).toEqual(activity.reward);
    expect(script.quantity).toEqual(activity.quantity);

    expect(await read(`/api/hongbao/${id}`)).toMatchObject({
      pool: "12.00",
      units: { pool: 1200 },
    });

    const forum = await miniForum(bindings, origin);
    const mini = await request(
      null,
      `/api/mini/hongbao?id=${id}`,
      {
        headers: {
          Authorization: `Bearer ${await forum.token("/api/mini/hongbao", {
            query_keys: ["id"],
          })}`,
        },
      },
      forum.bindings,
    );
    expect(mini.status).toBe(200);
    const seen = JSON.stringify(await mini.json());
    expect(seen).toContain('"totalAmount":"12.00"');
    expect(seen).toContain('"total":6');

    const { items } = await listActivities(bindings, author.id);
    const own = items.find((item) => item.id === id) as ActivitySummary;
    expect(own).toMatchObject({
      totalCount: 6,
      reward: { totalAmount: "12.00", count: 6 },
      raise: { amount: "8.00", people: 1, count: 2 },
    });
  });

  it("says 每份 of a 固定均分 one as an unclaimed share is now", async () => {
    const { id } = await opened(author, MONEY.fixed());
    await take(id, await actor());
    await raise(helper, id, {
      kind: "amount",
      perShare: "0.50",
      maxAmount: "1.50",
    });
    expect((await publicRead(id)).reward).toMatchObject({
      totalAmount: "5.50",
      count: 4,
      unitAmount: "1.50",
    });
  });

  it("raise.on follows its two switches and where it stands; with no 加注 it is gone with them", async () => {
    const of = async (id: string) => (await publicRead(id)).raise;
    const plain = await opened(author, MONEY.random(), {
      allowRaise: undefined,
    });
    expect(await of(plain.id)).toEqual({
      on: true,
      everyone: false,
      count: 0,
      people: 0,
      amount: "0.00",
      shares: 0,
    });
    const had = await raised();
    for (const off of [
      [0, 1],
      [1, 0],
    ] as const) {
      await switches(...off);
      expect(await of(plain.id)).toBeUndefined();
      expect(await of(had.id)).toMatchObject({ on: false, count: 2 });
    }
    await switches();
    expect(await of(had.id)).toMatchObject({ on: true });
    await endActivity(bindings, had.id, author.id, had.version);
    await endActivity(bindings, plain.id, author.id, plain.version);
    expect(await of(had.id)).toMatchObject({ on: false, count: 2 });
    expect(await of(plain.id)).toBeUndefined();

    const taken = await opened(author, MONEY.random("1.00", 1));
    await take(taken.id, await actor());
    expect(await of(taken.id)).toBeUndefined();
    const unopened = await draft(author, fish(MONEY.random()));
    expect(await of(unopened.id)).toBeUndefined();
    const draw = await opened(author, MONEY.draw());
    expect(await of(draw.id)).toMatchObject({ on: true, everyone: true });
  });

  it("模糊: who, which and when for others, all of it for its sender", async () => {
    const { id } = await raised({
      quantityVisibility: "fuzzy",
      allowRaise: undefined,
    });
    const activity = await publicRead(id);
    expect(activity.raise).toEqual({
      on: true,
      everyone: false,
      count: 2,
      people: 1,
      // Who added (its sender, here) is public, as on the 加注名单.
      faces: [expect.objectContaining({ id: author.id })],
    });
    // The total is public, as it was; what was added, and how many, is not.
    expect(activity.quantity).toEqual({ mode: "fuzzy", level: "plenty" });
    expect(activity.reward).toMatchObject({ totalAmount: "12.00" });
    expect(activity.reward).not.toHaveProperty("count");
    for (const user of [null, helper]) {
      const { items } = await raises(id, user);
      expect(items.map(({ seq, kind }) => [seq, kind])).toEqual([
        [1, "amount"],
        [2, "shares"],
      ]);
      for (const item of items) {
        expect(item.user.username).toBe(
          (await read<{ user: { username: string } }>("/api/session", author))
            .user.username,
        );
        for (const hidden of ["amount", "shares", "unit", "claimedBefore"])
          expect(item).not.toHaveProperty(hidden);
      }
    }
    expect((await raises(id, author)).items).toMatchObject([
      { amount: "3.00", shares: 0, claimedBefore: 0 },
      { amount: "5.00", shares: 2, claimedBefore: 0 },
    ]);
    const { items } = await listActivities(bindings, author.id);
    expect(items.find((item) => item.id === id)?.raise).toEqual({
      amount: "8.00",
      people: 1,
      count: 2,
    });
  });
});

describe("a 模糊 固定均分 one's 红包信息", () => {
  it("leaves its 加注 out of the pool, which over 每份 would tell how many are left", async () => {
    const { id } = await opened(author, MONEY.fixed("6.00", 6), {
      quantityVisibility: "fuzzy",
      allowRaise: undefined,
    });
    await take(id, await actor());
    const info = () =>
      read<{ pool: string; units: { pool: number } }>(`/api/hongbao/${id}`);
    const before = await info();
    expect(before).toMatchObject({
      pool: "6.00",
      units: { pool: 600 },
      raises: [],
    });
    expect(
      (
        await raise(author, id, {
          kind: "amount",
          perShare: "0.50",
          maxAmount: "2.50",
        })
      ).status,
    ).toBe(200);
    const { reward } = await publicRead(id);
    expect(reward).toMatchObject({ unitAmount: "1.50" });
    expect(reward).not.toHaveProperty("totalAmount");
    // Who, and no number of it.
    const entry = (n: number) => ({
      n,
      username: expect.any(String),
      amount: null,
      units: null,
      at: expect.any(String),
    });
    expect(await info()).toEqual({ ...before, raises: [entry(1)] });
    await raise(author, id, { kind: "shares", count: 2, amount: "3.00" });
    expect(await info()).toEqual({ ...before, raises: [entry(1), entry(2)] });
  });
});

describe("the 加注名单 and one's own", () => {
  it("read 20 at a time, the 名单 oldest first, one's own newest first", async () => {
    const { id } = await opened(author, MONEY.random());
    const third = await actor();
    await give(admin, third, "20.00");
    for (const user of [helper, author, third])
      for (let index = 0; index < (user === third ? 3 : 10); index++)
        expect(
          (await raise(user, id, { kind: "amount", amount: "1.00" })).status,
        ).toBe(200);
    const first = await raises(id);
    expect(first.items.map((item) => item.seq)).toEqual(
      Array.from({ length: 20 }, (_, index) => index + 1),
    );
    const rest = await raises(id, null, first.nextCursor ?? "");
    expect(rest.items.map((item) => item.seq)).toEqual([21, 22, 23]);
    expect(rest.nextCursor).toBeNull();
    for (const cursor of ["x", "0", "1000"])
      expect(
        (await request(null, `/api/activities/${id}/raises?cursor=${cursor}`))
          .status,
      ).toBe(400);
    expect(
      (await request(null, `/api/activities/${crypto.randomUUID()}/raises`))
        .status,
    ).toBe(404);
    // Nobody's yet.
    const other = await opened(author, MONEY.random("2.00", 2));
    expect(await raises(other.id)).toEqual({ items: [], nextCursor: null });

    for (let index = 0; index < 10; index++)
      await raise(helper, other.id, { kind: "amount", amount: "1.00" });
    const last = await opened(author, MONEY.random("2.00", 2));
    await raise(helper, last.id, { kind: "amount", amount: "2.50" });
    const mine = await read<{ items: MyRaise[]; nextCursor: string }>(
      "/api/me/raises",
      helper,
    );
    expect(mine.items).toHaveLength(20);
    expect(mine.items[0]).toMatchObject({
      seq: 1,
      kind: "amount",
      amount: "2.50",
      shares: 0,
      activity: {
        id: last.id,
        title: "加注的红包",
        status: "active",
        participationMode: "password",
        author: { id: author.id },
      },
    });
    const older = await read<{ items: MyRaise[]; nextCursor: string | null }>(
      `/api/me/raises?cursor=${encodeURIComponent(mine.nextCursor)}`,
      helper,
    );
    expect(older.items).toHaveLength(1);
    expect(older.nextCursor).toBeNull();
    expect(
      new Set([...mine.items, ...older.items].map((item) => item.id)).size,
    ).toBe(21);
    expect(
      (await read<AccountHistorySummary>("/api/me/history-summary", helper))
        .raisedCount,
    ).toBe(21);
    expect((await request(null, "/api/me/raises")).status).toBe(401);
  });
});

describe("加注's switch", () => {
  it("is read with one's 🐟额红包 access and changed by 站长 alone, left as it is when not named", async () => {
    const access = () =>
      read<{ raise: boolean }>("/api/me/balance/hongbao", helper);
    expect(await access()).toMatchObject({ raise: true });
    await switches(0);
    expect(await access()).toMatchObject({ raise: false });

    const site = { ...bindings, ADMIN_LINUX_DO_IDS: admin.externalId };
    const path = "/api/admin/balance/settings";
    const settings = async () =>
      (
        (await (await request(admin, path, {}, site)).json()) as {
          settings: Record<string, unknown>;
        }
      ).settings;
    const change = async (body: Record<string, unknown>, user = admin) =>
      (
        await request(
          user,
          path,
          {
            method: "PATCH",
            body: JSON.stringify({
              ...body,
              expectedVersion: (await settings()).version,
            }),
          },
          site,
        )
      ).status;
    const {
      raiseEnabled,
      version: _version,
      updatedAt: _updatedAt,
      ...others
    } = await settings();
    expect(raiseEnabled).toBe(false);
    expect(await change({ ...others, raiseEnabled: true })).toBe(200);
    expect((await settings()).raiseEnabled).toBe(true);
    // An admin page from before it was there sends no word of it.
    expect(await change(others)).toBe(200);
    expect((await settings()).raiseEnabled).toBe(true);
    expect(await change({ ...others, raiseEnabled: false }, helper)).toBe(403);
    const audit = await request(
      admin,
      "/api/admin/audit?type=balance_settings",
      {},
      site,
    );
    expect(audit.status).toBe(200);
    expect(await audit.text()).toContain("raiseEnabled");
  });
});
