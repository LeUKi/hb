import { env } from "cloudflare:test";
import {
  chargedShares,
  type LdcMoney,
  type ShareQuota,
  sharePackChoices,
  startOfBeijingWeek,
  WEEK_MS,
} from "@hb/contracts";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  endActivity,
  refreshActivityLifecycle,
} from "../src/activities/lifecycle";
import { openScheduled, scheduleActivity } from "../src/activities/schedule";
import { getManagedActivity, openActivity } from "../src/activities/service";
import { cancelMembership } from "../src/balance/invites";
import { listRecords } from "../src/balance/ledger";
import type { ApiBindings } from "../src/env";
import {
  type Actor,
  actor,
  give,
  origin,
  plus,
  rejects,
  settings,
} from "./code-fixtures";
import {
  account,
  bindings,
  draft,
  fish,
  MONEY,
  opened,
  passDeadline,
  raise,
  request,
  switches,
  take,
} from "./raise-fixtures";

// 发放份数额度 (docs/send-quota-design.md): 份 a week, 额度包, what a long
// deadline costs, what is held when timed and what comes back at the end.

const DAY = 86_400_000;
let admin: Actor;
let author: Actor;
let on: ApiBindings;

const quotaSettings = async (change: Record<string, number>) => {
  const sets = Object.keys(change)
    .map((key) => `${key}=?`)
    .join(",");
  await env.DB.prepare(
    `UPDATE share_quota_settings SET ${sets},version=version+1 WHERE id='global'`,
  )
    .bind(...Object.values(change))
    .run();
};

async function platform() {
  const owner = await actor();
  const saved = await request(
    owner,
    "/api/admin/balance/platform-app",
    {
      method: "PUT",
      body: JSON.stringify({
        requestId: crypto.randomUUID(),
        label: "🐟额",
        clientId: `hb_quota_${crypto.randomUUID().slice(0, 8)}`,
        secret: "platform-secret-key",
      }),
    },
    { ...bindings, ADMIN_LINUX_DO_IDS: owner.externalId } as ApiBindings,
  );
  expect(saved.status).toBe(200);
  return owner;
}

const quota = async (user = author) => {
  const response = await request(user, "/api/me/share-quota", {}, on);
  expect(response.status).toBe(200);
  const { quota: read } = (await response.json()) as { quota: ShareQuota };
  if (!read.limited) throw new Error("not limited");
  return read;
};
/** 份 taken of the week `ahead` weeks on. */
const used = async (ahead = 0, user = author) =>
  (await quota(user)).weeks[ahead]?.used;

const buy = async (
  body: Record<string, unknown>,
  user = author,
): Promise<{ status: number; code?: string; quota?: ShareQuota }> => {
  const response = await request(
    user,
    "/api/me/share-quota/packs",
    {
      method: "POST",
      body: JSON.stringify({
        requestId: crypto.randomUUID(),
        // As sold: 2 份 and 10 份 ones, good for 14 days.
        shares: Number(body.small) * 2 + Number(body.large) * 10,
        days: 14,
        ...body,
      }),
    },
    on,
  );
  const json = (await response.json()) as {
    quota?: ShareQuota;
    error?: { code: string };
  };
  return { status: response.status, code: json.error?.code, quota: json.quota };
};

const money = (count: number): LdcMoney =>
  MONEY.fixed((count / 100).toFixed(2), count);
const days = (value: number) => ({
  deadline: { mode: "duration" as const, value, unit: "days" as const },
});
/** Wednesday noon in Beijing, `ahead` weeks on. */
const wednesday = (ahead: number) =>
  new Date(
    startOfBeijingWeek(Date.now()) + ahead * WEEK_MS + 2.5 * DAY,
  ).toISOString();
const due = (id: string, at = Date.now() - 1_000) =>
  env.DB.prepare("UPDATE activities SET scheduled_open_at=? WHERE id=?")
    .bind(at, id)
    .run();

beforeEach(async () => {
  vi.spyOn(console, "info").mockImplementation(() => {});
  on = { ...bindings, APP_ORIGIN: origin };
  admin = await actor();
  author = await actor();
  await switches();
  await give(admin, author, "500.00");
  await quotaSettings({
    enabled: 1,
    weekly_shares: 10,
    weekly_shares_plus: 14,
    small_shares: 2,
    small_minor: 100,
    large_shares: 10,
    large_minor: 400,
    pack_days: 14,
  });
});

afterEach(async () => {
  vi.restoreAllMocks();
  await quotaSettings({ enabled: 0 });
  await env.DB.prepare(
    "UPDATE merchants SET usage_status='legacy' WHERE kind='platform'",
  ).run();
});

describe("the numbers", () => {
  it("start each week on Monday 0:00 in Beijing", () => {
    const monday = Date.parse("2026-12-21T00:00:00+08:00");
    expect(startOfBeijingWeek(monday)).toBe(monday);
    expect(startOfBeijingWeek(monday - 1)).toBe(monday - WEEK_MS);
    expect(startOfBeijingWeek(monday + WEEK_MS - 1)).toBe(monday);
  });

  it("charge 天数 ÷ 3, up to a whole 份, one each within 3 days", () => {
    expect(chargedShares(100, 60_000)).toBe(100);
    expect(chargedShares(100, 3 * DAY)).toBe(100);
    expect(chargedShares(100, 3 * DAY + 1)).toBe(101);
    expect(chargedShares(100, 7 * DAY)).toBe(234);
    expect(chargedShares(100, 30 * DAY)).toBe(1000);
    expect(chargedShares(1000, 9 * DAY)).toBe(3000);
    expect(chargedShares(100, 90 * DAY)).toBe(3000);
  });

  it("offer just enough, and the larger one unless it is no dearer", () => {
    const offers = {
      smallShares: 100,
      smallMinor: 1000,
      largeShares: 1000,
      largeMinor: 9000,
      days: 14,
    };
    const shown = (short: number) =>
      sharePackChoices(offers, short).map((c) => [c.shares, c.amountMinor]);
    expect(shown(600)).toEqual([
      [600, 6000],
      [1000, 9000],
    ]);
    expect(shown(650)[0]).toEqual([700, 7000]);
    expect(shown(850)).toEqual([[1000, 9000]]);
    expect(shown(1000)).toEqual([[1000, 9000]]);
    expect(shown(1500)).toEqual([
      [1500, 14000],
      [2000, 18000],
    ]);
  });
});

describe("opening", () => {
  it("takes this week's 份 and refuses what is over, the draft kept", async () => {
    await opened(author, money(8));
    expect(await used()).toBe(8);
    const next = await draft(author, fish(money(3)));
    expect(next.openingBlockedReason).toBe("SHARE_QUOTA_INSUFFICIENT");
    await expect(
      openActivity(bindings, next.id, author.id, next.version),
    ).rejects.toMatchObject({
      code: "SHARE_QUOTA_INSUFFICIENT",
      message: "本周还能发 2 份，这个红包要 3 份，草稿已保存。",
    });
    expect(
      (await getManagedActivity(bindings, next.id, author.id)).status,
    ).toBe("draft");
    await opened(author, money(2));
    expect(await used()).toBe(10);
  });

  it("has more for 🐟额 PLUS, no limit for the 站长 or with the switch off", async () => {
    await plus(author);
    await opened(author, money(14));
    expect((await quota()).weekly).toBe(14);
    const owner = await platform();
    await give(admin, owner, "10.00");
    await opened(owner, money(40));
    const seen = await request(owner, "/api/me/share-quota", {}, on);
    expect(await seen.json()).toEqual({ quota: { limited: false } });
    await quotaSettings({ enabled: 0 });
    await opened(author, money(40));
    await quotaSettings({ enabled: 1 });
    expect(await used()).toBe(14);
  });

  it("counts a long deadline for more, 90 days at most, switch on or off", async () => {
    const long = await draft(author, fish(money(3), days(9)));
    await openActivity(bindings, long.id, author.id, long.version);
    expect(await used()).toBe(9);
    const over = await draft(author, fish(money(1), days(6)));
    expect(over.openingBlockedReason).toBe("SHARE_QUOTA_INSUFFICIENT");
    await quotaSettings({ enabled: 0 });
    const endless = await draft(author, fish(money(1), days(91)));
    expect(endless.openingBlockedReason).toBe("DEADLINE_TOO_LONG");
    await rejects(
      openActivity(bindings, endless.id, author.id, endless.version),
      "DEADLINE_TOO_LONG",
    );
    const most = await draft(author, fish(money(1), days(90)));
    expect(
      (await openActivity(bindings, most.id, author.id, most.version)).status,
    ).toBe("active");
  });

  it("holds when two open at once", async () => {
    const drafts = await Promise.all([
      draft(author, fish(money(6))),
      draft(author, fish(money(6))),
    ]);
    const results = await Promise.allSettled(
      drafts.map((one) =>
        openActivity(bindings, one.id, author.id, one.version),
      ),
    );
    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    expect(await used()).toBe(6);
  });
});

describe("定时开放", () => {
  const time = async (id: string, at: string | null) => {
    const { version } = await getManagedActivity(bindings, id, author.id);
    return scheduleActivity(bindings, id, author.id, { version, at });
  };

  it("holds the week it opens in, moves with it, and gives back", async () => {
    const saved = await draft(author, fish(money(8)));
    await time(saved.id, wednesday(1));
    expect([await used(0), await used(1)]).toEqual([0, 8]);
    // Another for that week has only 2 left; this week still has its 10.
    const other = await draft(author, fish(money(4)));
    await rejects(time(other.id, wednesday(1)), "SHARE_QUOTA_INSUFFICIENT");
    // Within the week it keeps what it has; another week takes its own.
    await time(
      saved.id,
      new Date(Date.parse(wednesday(1)) + DAY).toISOString(),
    );
    expect(await used(1)).toBe(8);
    await time(saved.id, wednesday(2));
    expect([await used(1), await used(2)]).toEqual([0, 8]);
    await time(saved.id, null);
    expect(await used(2)).toBe(0);
  });

  it("opens at its time without asking again, even in the week after", async () => {
    const saved = await draft(author, fish(money(8)));
    await time(saved.id, wednesday(1));
    await quotaSettings({ weekly_shares: 1 });
    await due(saved.id);
    expect(await openScheduled(bindings, saved.id)).toEqual({ kind: "opened" });
    expect([await used(0), await used(1)]).toEqual([0, 8]);
  });

  it("has the ordinary number from when PLUS is cancelled, and what was timed before opens all the same", async () => {
    await plus(author);
    await opened(author, money(12));
    const saved = await draft(author, fish(money(14)));
    await time(saved.id, wednesday(1));
    await cancelMembership(bindings, admin.id, author.id, "测试");
    // What was used under PLUS still counts: this week has none left.
    expect((await quota()).weekly).toBe(10);
    const now = await draft(author, fish(money(1)));
    await expect(
      openActivity(bindings, now.id, author.id, now.version),
    ).rejects.toMatchObject({
      code: "SHARE_QUOTA_INSUFFICIENT",
      message: "本周还能发 0 份，这个红包要 1 份，草稿已保存。",
    });
    await rejects(time(saved.id, wednesday(2)), "SHARE_QUOTA_INSUFFICIENT");
    await due(saved.id);
    expect(await openScheduled(bindings, saved.id)).toEqual({ kind: "opened" });
    expect([await used(0), await used(1)]).toEqual([12, 14]);
  });

  it("opened early counts this week, and frees the other", async () => {
    const saved = await draft(author, fish(money(8)));
    const timed = await time(saved.id, wednesday(1));
    await openActivity(bindings, saved.id, author.id, timed.version);
    expect([await used(0), await used(1)]).toEqual([8, 0]);
  });

  it("gives back when it fails, and leaves alone one timed before the switch", async () => {
    const saved = await draft(author, fish(money(8)));
    await time(saved.id, wednesday(1));
    await due(saved.id);
    await switches(1, 0);
    expect(await openScheduled(bindings, saved.id)).toEqual({ kind: "failed" });
    expect(await used(1)).toBe(0);
    await switches();
    await quotaSettings({ enabled: 0 });
    const before = await draft(author, fish(money(20)));
    await time(before.id, wednesday(1));
    await quotaSettings({ enabled: 1 });
    await due(before.id);
    expect(await openScheduled(bindings, before.id)).toEqual({
      kind: "opened",
    });
    expect(await used(1)).toBe(0);
  });
});

describe("the end", () => {
  it("gives back the 份 nobody took, at the rate they were taken", async () => {
    const saved = await draft(author, fish(money(3), days(9)));
    await openActivity(bindings, saved.id, author.id, saved.version);
    await take(saved.id, await actor());
    await refreshActivityLifecycle(bindings, saved.id);
    expect(await used()).toBe(9);
    await passDeadline(saved.id);
    await refreshActivityLifecycle(bindings, saved.id);
    expect(await used()).toBe(3);
    // Once.
    await refreshActivityLifecycle(bindings, saved.id);
    expect(await used()).toBe(3);
  });

  it("keeps all of one everyone took early, and frees one ended by hand", async () => {
    const saved = await draft(author, fish(money(1), days(9)));
    await openActivity(bindings, saved.id, author.id, saved.version);
    await take(saved.id, await actor());
    await passDeadline(saved.id);
    await refreshActivityLifecycle(bindings, saved.id);
    expect(await used()).toBe(3);
    const ended = await opened(author, money(5));
    expect(await used()).toBe(8);
    await endActivity(bindings, ended.id, author.id, ended.version);
    await refreshActivityLifecycle(bindings, ended.id);
    expect(await used()).toBe(3);
  });

  it("counts a 限时开奖's 名额, and frees those nobody won", async () => {
    const drawn = await opened(author, MONEY.draw("4.00", 4));
    expect(await used()).toBe(4);
    await passDeadline(drawn.id);
    await refreshActivityLifecycle(bindings, drawn.id);
    expect(await used()).toBe(0);
  });

  it("puts nothing into this week for one opened in the last", async () => {
    const saved = await opened(author, money(8));
    const last = startOfBeijingWeek(Date.now()) - WEEK_MS;
    const guard = await env.DB.prepare(
      "SELECT sql FROM sqlite_master WHERE name='share_quota_uses_immutable'",
    ).first<string>("sql");
    await env.DB.batch([
      env.DB.prepare("DROP TRIGGER share_quota_uses_immutable"),
      env.DB.prepare(
        "UPDATE share_quota_uses SET week_at=? WHERE activity_id=?",
      ).bind(last, saved.id),
      env.DB.prepare(guard ?? ""),
    ]);
    await opened(author, money(10));
    await endActivity(bindings, saved.id, author.id, saved.version);
    await refreshActivityLifecycle(bindings, saved.id);
    expect(await used()).toBe(10);
  });
});

describe("额度包", () => {
  it("are paid to the 站长, used after the week's own and given back first", async () => {
    const owner = await platform();
    const bought = await buy({ small: 1, large: 1, amountMinor: 500 });
    expect(bought.status).toBe(200);
    expect((await quota()).packs).toMatchObject([{ shares: 12, left: 12 }]);
    expect((await account(author)).availableMinor).toBe(49_500);
    expect((await account(owner)).availableMinor).toBe(500);
    const records = await listRecords(bindings, author.id, "transfer");
    expect(JSON.stringify(records)).toContain("发红包的额度包 12 份");
    // Known for one by the 额度包 itself, on either side of it.
    for (const [who, direction] of [
      [author.id, "out"],
      [owner.id, "in"],
    ] as const)
      expect((await listRecords(bindings, who, "transfer")).items).toEqual([
        expect.objectContaining({
          transfer: expect.objectContaining({
            direction,
            purpose: "share_pack",
            shares: 12,
          }),
        }),
      ]);
    // Bought, so not one to 退回 (balance-design §16), the 站长's or not.
    const paid = await env.DB.prepare(
      "SELECT transfer_id FROM share_quota_packs WHERE user_id=?",
    )
      .bind(author.id)
      .first<string>("transfer_id");
    await settings({ transfer_enabled: 1 });
    const refused = await request(
      owner,
      `/api/me/balance/transfers/${paid}/returns`,
      {
        method: "POST",
        body: JSON.stringify({
          requestId: crypto.randomUUID(),
          amount: "1.00",
        }),
      },
    );
    expect(await refused.json()).toMatchObject({
      error: { code: "TRANSFER_NOT_RETURNABLE" },
    });
    const big = await opened(author, money(18));
    const after = await quota();
    // The weeks one can time a 红包 for: 5, or 6 late in a week.
    expect(after.weeks[0]).toMatchObject({ used: 10 });
    expect(after.packs).toMatchObject([{ left: 4 }]);
    await take(big.id, await actor());
    await passDeadline(big.id);
    await refreshActivityLifecycle(bindings, big.id);
    // 17 back: 8 to the 额度包, 9 to the week.
    expect(await used()).toBe(1);
    expect((await quota()).packs).toMatchObject([{ left: 12 }]);
  });

  it("take the first to expire first, and none that expires before it opens", async () => {
    await platform();
    await quotaSettings({ pack_days: 3 });
    await buy({ small: 1, large: 0, amountMinor: 100, days: 3 });
    await quotaSettings({ pack_days: 60 });
    await buy({ small: 2, large: 0, amountMinor: 200, days: 60 });
    const saved = await draft(author, fish(money(15)));
    const { version } = saved;
    // Two weeks on only the later one is still good: 10 + 4.
    await rejects(
      scheduleActivity(bindings, saved.id, author.id, {
        version,
        at: wednesday(2),
      }),
      "SHARE_QUOTA_INSUFFICIENT",
    );
    await openActivity(bindings, saved.id, author.id, version);
    expect((await quota()).packs).toMatchObject([{ shares: 4, left: 1 }]);
  });

  it("charge once for one request, and nothing when it was shown another or 可用 is short", async () => {
    await platform();
    const requestId = crypto.randomUUID();
    const twice = await Promise.all([
      buy({ requestId, small: 1, large: 0, amountMinor: 100 }),
      buy({ requestId, small: 1, large: 0, amountMinor: 100 }),
    ]);
    expect(twice.map((one) => one.status)).toEqual([200, 200]);
    expect((await quota()).packs).toHaveLength(1);
    expect(
      await buy({ requestId, small: 2, large: 0, amountMinor: 200 }),
    ).toMatchObject({ status: 409, code: "REQUEST_REUSED" });
    for (const shown of [{ amountMinor: 90 }, { shares: 3 }, { days: 30 }])
      expect(
        await buy({ small: 1, large: 0, amountMinor: 100, ...shown }),
      ).toMatchObject({ status: 409, code: "SHARE_PACK_CHANGED" });
    const poor = await actor();
    expect(
      await buy({ small: 1, large: 0, amountMinor: 100 }, poor),
    ).toMatchObject({ status: 409, code: "BALANCE_INSUFFICIENT" });
    expect((await account(author)).availableMinor).toBe(49_900);
  });

  it("cover one of two taken at once, asked again (never called too few)", async () => {
    await platform();
    await buy({ small: 0, large: 1, amountMinor: 400 });
    const drafts = await Promise.all([
      draft(author, fish(money(8))),
      draft(author, fish(money(8))),
    ]);
    const open = (one: (typeof drafts)[number]) =>
      openActivity(bindings, one.id, author.id, one.version);
    const results = await Promise.allSettled(drafts.map(open));
    // Both read the week as free; the one that lost it is told to go again.
    for (const [index, result] of results.entries())
      if (result.status === "rejected") {
        expect(result.reason).toMatchObject({ code: "SHARE_QUOTA_CHANGED" });
        const one = drafts[index];
        if (one) await open(one);
      }
    expect(await used()).toBe(10);
    expect((await quota()).packs).toMatchObject([{ left: 4 }]);
  });

  it("are not sold without a 站长 to pay, nor while the switch is off", async () => {
    expect((await quota()).offers).toBeNull();
    expect(await buy({ small: 1, large: 0, amountMinor: 100 })).toMatchObject({
      status: 409,
      code: "SHARE_PACK_UNAVAILABLE",
    });
    await platform();
    await quotaSettings({ enabled: 0 });
    expect(await buy({ small: 1, large: 0, amountMinor: 100 })).toMatchObject({
      status: 409,
      code: "SHARE_PACK_UNAVAILABLE",
    });
  });
});

describe("加注", () => {
  it("counts 加名额 as its maker's, each as one, and frees those left", async () => {
    const helper = await actor();
    await give(admin, helper, "100.00");
    const saved = await draft(author, fish(MONEY.fixed("2.00", 2), days(9)));
    await openActivity(bindings, saved.id, author.id, saved.version);
    expect(await used()).toBe(6);
    const more = await raise(helper, saved.id, {
      kind: "shares",
      amount: "8.00",
      count: 8,
    });
    expect(more.status).toBe(200);
    expect([await used(), await used(0, helper)]).toEqual([6, 8]);
    const over = await raise(helper, saved.id, {
      kind: "shares",
      amount: "3.00",
      count: 3,
    });
    expect(over).toMatchObject({
      status: 409,
      code: "SHARE_QUOTA_INSUFFICIENT",
      message: "你本周还能发 2 份，不够加 3 份。没有扣款。",
    });
    for (let index = 0; index < 3; index++) await take(saved.id, await actor());
    await passDeadline(saved.id);
    await refreshActivityLifecycle(bindings, saved.id);
    // Three taken: the author's two, and one of the eight added.
    expect([await used(), await used(0, helper)]).toEqual([6, 1]);
  });
});

describe("its settings", () => {
  it("are the 站长's to change, one version at a time", async () => {
    const as = {
      ...bindings,
      ADMIN_LINUX_DO_IDS: admin.externalId,
    } as ApiBindings;
    const path = "/api/admin/share-quota/settings";
    expect((await request(author, path, {}, as)).status).toBe(403);
    const read = (await (await request(admin, path, {}, as)).json()) as {
      settings: { version: number; updatedAt: number };
    };
    const { version, updatedAt: _at, ...now } = read.settings;
    const put = (expectedVersion: number, change = {}) =>
      request(
        admin,
        path,
        {
          method: "PUT",
          body: JSON.stringify({ ...now, ...change, expectedVersion }),
        },
        as,
      );
    expect((await put(version, { weeklyShares: 3000 })).status).toBe(200);
    expect((await put(version, { weeklyShares: 5 })).status).toBe(409);
    expect((await put(version + 1, { smallShares: 10 })).status).toBe(400);
    const after = (await (await request(admin, path, {}, as)).json()) as {
      settings: { weeklyShares: number };
      recentChanges: { next: { weeklyShares: number } }[];
    };
    expect(after.settings.weeklyShares).toBe(3000);
    expect(after.recentChanges[0]?.next.weeklyShares).toBe(3000);
    // 操作记录 has it, before and after.
    const audit = await request(
      admin,
      "/api/admin/audit?type=share_quota_settings",
      {},
      as,
    );
    const { items } = (await audit.json()) as {
      items: { type: string; before: object; after: object }[];
    };
    expect(items[0]).toMatchObject({
      type: "share_quota_settings",
      before: now,
      after: { ...now, weeklyShares: 3000 },
    });
  });
});
