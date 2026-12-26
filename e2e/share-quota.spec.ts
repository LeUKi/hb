import { expect, type Page, test } from "@playwright/test";
import {
  type BuySharePackInput,
  type CreateActivityInput,
  encodeActivityEmoji,
  type LimitedShareQuota,
  type Merchant,
  type MerchantList,
  type PublicActivity,
  startOfBeijingWeek,
  type UpdateShareQuotaSettingsInput,
  WEEK_MS,
} from "../packages/contracts/src";
import { csrfToken, mockSession, openApp, viewer } from "./support/app";

// 发放份数额度 (docs/send-quota-design.md §5) against a mocked API that keeps
// its own numbers: 发红包, 账号资料, 加注 and 网站设置.

test.use({ timezoneId: "Asia/Shanghai" });

const DAY = 86_400_000;
const withFish = { ...viewer, balance: true };
const merchant = {
  id: "cccccccc-1111-4222-8333-444444444444",
  label: "默认商户",
  usageStatus: "current",
  publicationEligibility: { allowed: true, reason: null, credentialVersion: 1 },
  clientId: "my_client_2026",
  version: 1,
  credentialVersion: 1,
  pausedReason: null,
  createdAt: new Date().toISOString(),
  updatedAt: new Date().toISOString(),
  credentialVerification: {
    status: "passed",
    credentialVersion: 1,
    checkedAt: new Date().toISOString(),
    nextCheckAt: null,
    reason: null,
  },
  capabilities: { canExecutePayments: true, canSimulate: false },
  mode: "real",
} as Merchant;

const nextMonday = () => startOfBeijingWeek(Date.now()) + WEEK_MS;
/** 12 月 28 日, in Beijing as these pages are. */
const dayOf = (at: number) => {
  const date = new Date(at + 8 * 3_600_000);
  return `${date.getUTCMonth() + 1} 月 ${date.getUTCDate()} 日`;
};

/** 3,000 a week, 2,600 of this one taken: 400 left. */
async function mockQuota(page: Page, extra: Partial<LimitedShareQuota> = {}) {
  const week = startOfBeijingWeek(Date.now());
  const state = {
    quota: {
      limited: true,
      weekly: 3000,
      weeks: Array.from({ length: 6 }, (_, index) => ({
        at: new Date(week + index * WEEK_MS).toISOString(),
        used: index === 0 ? 2600 : 0,
      })),
      packs: [],
      offers: {
        smallShares: 100,
        smallMinor: 1000,
        largeShares: 1000,
        largeMinor: 9000,
        days: 14,
      },
      availableMinor: 12_800,
      ...extra,
    } as LimitedShareQuota,
    bought: [] as BuySharePackInput[],
  };
  await page.route("**/api/me/share-quota", (route) =>
    route.fulfill({ json: { quota: state.quota } }),
  );
  await page.route("**/api/me/share-quota/packs", (route) => {
    const input = route.request().postDataJSON() as BuySharePackInput;
    state.bought.push(input);
    const shares = input.small * 100 + input.large * 1000;
    state.quota = {
      ...state.quota,
      availableMinor: (state.quota.availableMinor ?? 0) - input.amountMinor,
      packs: [
        ...state.quota.packs,
        {
          id: `pack-${state.bought.length}`,
          shares,
          left: shares,
          expiresAt: new Date(Date.now() + 14 * DAY).toISOString(),
        },
      ],
    };
    return route.fulfill({ json: { quota: state.quota } });
  });
  return state;
}

async function mockSender(page: Page) {
  const created: CreateActivityInput[] = [];
  await page.route("**/api/me/balance/hongbao", (route) =>
    route.fulfill({
      json: {
        enabled: true,
        available: true,
        availableMinor: 12_800,
        raise: true,
      },
    }),
  );
  await page.route("**/api/me/merchants", (route) =>
    route.fulfill({
      json: {
        items: [merchant],
        nextCursor: null,
        currentMerchantId: merchant.id,
        canCreate: true,
        canSimulate: false,
      } satisfies MerchantList,
    }),
  );
  await page.route("**/api/activities", (route) => {
    if (route.request().method() !== "POST") return route.fallback();
    created.push(route.request().postDataJSON() as CreateActivityInput);
    return route.fulfill({
      status: 503,
      json: { error: { code: "HTTP_503", message: "" } },
    });
  });
  return created;
}

/** 账号资料's own reads; what it shows beside this is not there (404). */
async function mockAccount(page: Page) {
  await page.route("**/api/me/**", (route) =>
    route.fulfill({ status: 404, json: { error: {} } }),
  );
  await page.route("**/api/me", (route) =>
    route.fulfill({
      json: { user: { ...withFish, email: "viewer@example.test" }, csrfToken },
    }),
  );
  await page.route("**/api/me/history-summary", (route) =>
    route.fulfill({
      json: {
        initiatedCount: 12,
        participatedCount: 48,
        sentAmount: "326.00",
        receivedAmount: "57.31",
      },
    }),
  );
}

const line = (page: Page) => page.locator("#hb-shares");
const window = (page: Page, name: string | RegExp) =>
  page.getByRole("dialog", { name });
const next = (page: Page) =>
  page.getByRole("button", { name: "下一步" }).first();

/** /new, 拼手气, on 发多少 with so many 份. */
async function fillShares(page: Page, shares: string) {
  await openApp(page, "/new");
  await page
    .getByRole("button", { name: /拼手气/ })
    .first()
    .click();
  await page.locator("#hb-random-total").fill("500");
  await page.locator("#hb-random-count").fill(shares);
}

async function toLastStep(page: Page) {
  await next(page).click();
  await page.getByLabel("口令 1").fill("年会红包2026");
  await next(page).click();
  await expect(page.locator("#hb-title")).toBeVisible();
}

test.describe("发放份数额度", () => {
  test("发多少：够就什么都不显示，不够多一行；补上以后收起，表单原样还在", async ({
    page,
  }) => {
    await mockSession(page, withFish);
    await mockSender(page);
    const quota = await mockQuota(page);
    await fillShares(page, "400");
    await expect(page.getByText("总额").first()).toBeVisible();
    await expect(line(page)).toHaveCount(0);
    await page.locator("#hb-random-count").fill("1000");
    await expect(line(page)).toContainText("本周还能发 400 份，周一重置");
    await line(page).getByRole("button", { name: "补 600 份" }).click();
    const dialog = window(page, "还差 600 份");
    await expect(dialog).toContainText(
      "另外买的份数，每周的 3,000 份用完才会用到。买后 14 天有效。",
    );
    await expect(dialog.getByRole("button", { name: /^600 份/ })).toContainText(
      "60.00 🐟 · 刚好够",
    );
    await expect(
      dialog.getByRole("button", { name: /^1,000 份/ }),
    ).toContainText("90.00 🐟 · 多出 400 份");
    await dialog.getByRole("button", { name: "付 60.00 🐟" }).click();
    await expect(dialog).toHaveCount(0);
    await expect(line(page)).toHaveCount(0);
    expect(quota.bought).toEqual([
      {
        requestId: expect.any(String),
        small: 6,
        large: 0,
        amountMinor: 6000,
        shares: 600,
        days: 14,
      },
    ]);
    await expect(page.locator("#hb-random-count")).toHaveValue("1000");
  });

  test("付款时窗口关不掉，也换不了选项；没付成就留在窗口里，再付还是同一笔", async ({
    page,
  }) => {
    await mockSession(page, withFish);
    await mockSender(page);
    await mockQuota(page);
    const asked: BuySharePackInput[] = [];
    let answer = () => {};
    await page.route("**/api/me/share-quota/packs", async (route) => {
      asked.push(route.request().postDataJSON() as BuySharePackInput);
      if (asked.length > 1) return route.fallback();
      await new Promise<void>((resolve) => {
        answer = resolve;
      });
      return route.fulfill({
        status: 503,
        json: { error: { code: "HTTP_503", message: "" } },
      });
    });
    await fillShares(page, "1000");
    await line(page).getByRole("button", { name: "补 600 份" }).click();
    const dialog = window(page, "还差 600 份");
    await dialog.getByRole("button", { name: "付 60.00 🐟" }).click();
    await expect(
      dialog.getByRole("button", { name: "正在付款…" }),
    ).toBeVisible();
    await expect.poll(() => asked.length).toBe(1);
    await page.keyboard.press("Escape");
    await dialog.getByRole("button", { name: /^1,000 份/ }).click();
    await expect(
      dialog.getByRole("button", { name: /^600 份/ }),
    ).toHaveAttribute("aria-pressed", "true");
    answer();
    const pay = dialog.getByRole("button", { name: "付 60.00 🐟" });
    await expect(pay).toBeEnabled();
    // Opened again it still says so: the next press is the same purchase.
    const unsure = dialog.getByText("没有收到结果，可能已经买好了。");
    await expect(unsure).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(dialog).toHaveCount(0);
    await line(page).getByRole("button", { name: "补 600 份" }).click();
    await expect(unsure).toBeVisible();
    await pay.click();
    await expect(dialog).toHaveCount(0);
    expect(asked).toHaveLength(2);
    expect(asked[1]).toEqual(asked[0]);
    await expect(page.locator("#hb-random-count")).toBeFocused();
  });

  test("结果没收到，还差的份数和价钱又变了：再付还是原来那一笔", async ({
    page,
  }) => {
    await mockSession(page, withFish);
    await mockSender(page);
    const state = await mockQuota(page);
    const asked: BuySharePackInput[] = [];
    await page.route("**/api/me/share-quota/packs", async (route) => {
      asked.push(route.request().postDataJSON() as BuySharePackInput);
      if (asked.length > 1) return route.fallback();
      // Meanwhile 200 份 more are gone and a small one costs more.
      state.quota = {
        ...state.quota,
        weeks: state.quota.weeks.map((week) => ({
          ...week,
          used: week.used + 200,
        })),
        offers: state.quota.offers && {
          ...state.quota.offers,
          smallMinor: 1200,
        },
      };
      return route.fulfill({ status: 502, body: "bad gateway" });
    });
    await fillShares(page, "1000");
    await line(page).getByRole("button", { name: "补 600 份" }).click();
    const dialog = window(page, /^还差/);
    const pay = dialog.getByRole("button", { name: "付 60.00 🐟" });
    await pay.click();
    await expect(dialog).toContainText("还差 800 份");
    await expect(
      dialog.getByText("没有收到结果，可能已经买好了。"),
    ).toBeVisible();
    await expect(
      dialog.getByRole("button", { name: /^600 份/ }),
    ).toHaveAttribute("aria-pressed", "true");
    await pay.click();
    await expect.poll(() => asked.length).toBe(2);
    expect(asked[1]).toEqual(asked[0]);
  });

  test("额度包刚刚变了：说明留在窗口里，换一张卡片才收起", async ({ page }) => {
    await mockSession(page, withFish);
    await mockSender(page);
    const state = await mockQuota(page);
    await page.route("**/api/me/share-quota/packs", (route) => {
      state.quota = {
        ...state.quota,
        offers: {
          smallShares: 200,
          smallMinor: 2000,
          largeShares: 1000,
          largeMinor: 9000,
          days: 14,
        },
      };
      return route.fulfill({
        status: 409,
        json: {
          error: { code: "SHARE_PACK_CHANGED", message: "额度包刚刚变了。" },
        },
      });
    });
    await fillShares(page, "1000");
    await line(page).getByRole("button", { name: "补 600 份" }).click();
    const dialog = window(page, "还差 600 份");
    await dialog.getByRole("button", { name: "付 60.00 🐟" }).click();
    await expect(dialog.getByRole("alert")).toHaveText("额度包刚刚变了。");
    await dialog.getByRole("button", { name: /^1,000 份/ }).click();
    await expect(dialog.getByRole("alert")).toHaveCount(0);
  });

  test("保存并开放前再读一次额度：等的时候按钮写着，这时改了份数就不接着开放", async ({
    page,
  }) => {
    await mockSession(page, withFish);
    const created = await mockSender(page);
    const state = await mockQuota(page);
    await fillShares(page, "1000");
    await toLastStep(page);
    await expect(line(page)).toBeVisible();
    // Another tab has freed some; the read takes its time.
    let answer = () => {};
    await page.route("**/api/me/share-quota", async (route) => {
      await new Promise<void>((resolve) => {
        answer = resolve;
      });
      await route.fulfill({
        json: {
          quota: {
            ...state.quota,
            weeks: state.quota.weeks.map((week) => ({ ...week, used: 0 })),
          },
        },
      });
    });
    const open = () =>
      page.getByRole("button", { name: "保存并开放" }).first().click();
    const reading = page.getByRole("button", { name: "正在核对份数…" }).first();
    await open();
    await expect(reading).toBeVisible();
    await expect(
      page.getByRole("button", { name: "存草稿" }).first(),
    ).toHaveAttribute("aria-disabled", "true");
    await page.locator("#hb-title").fill("改了标题");
    answer();
    await expect(line(page)).toHaveCount(0);
    await expect(reading).toHaveCount(0);
    expect(created).toHaveLength(0);
    await open();
    await expect.poll(() => created.length).toBe(1);
  });

  test("22 天后才开放的：额度包那时已经过期，只有换一周和把份数改小", async ({
    page,
  }) => {
    await mockSession(page, withFish);
    await mockSender(page);
    const opening = Date.now() + 22 * DAY;
    const week = startOfBeijingWeek(Date.now());
    await mockQuota(page, {
      weeks: Array.from({ length: 6 }, (_, index) => ({
        at: new Date(week + index * WEEK_MS).toISOString(),
        used: week + index * WEEK_MS <= opening ? 2600 : 0,
      })),
    });
    await fillShares(page, "1000");
    await toLastStep(page);
    await page.getByRole("button", { name: "更多开放方式" }).first().click();
    await page.getByRole("menuitem", { name: /定时开放/ }).click();
    const at = new Date(opening + 8 * 3_600_000);
    await page.locator("#hb-schedule-at").fill(at.toISOString().slice(0, 16));
    await window(page, "定时开放")
      .getByRole("button", { name: "好", exact: true })
      .click();
    await expect(line(page)).toContainText("那周还能发 400 份");
    await line(page).getByRole("button", { name: "补 600 份" }).click();
    const dialog = window(page, "还差 600 份");
    await expect(
      dialog.getByRole("button", { name: /^\d+ 月 \d+ 日再开放/ }),
    ).toBeVisible();
    await expect(dialog).not.toContainText("额度包");
    await expect(dialog.getByRole("button", { name: /^付/ })).toHaveCount(0);
  });

  test("最后一步：拦住保存并开放，焦点落到那一行；存草稿不拦；改到下周一就够了", async ({
    page,
  }) => {
    await mockSession(page, withFish);
    const created = await mockSender(page);
    await mockQuota(page);
    await fillShares(page, "1000");
    await toLastStep(page);
    await page.getByRole("button", { name: "保存并开放" }).first().click();
    await expect(line(page)).toBeFocused();
    expect(created).toHaveLength(0);

    await line(page).getByRole("button", { name: "补 600 份" }).click();
    const later = window(page, "还差 600 份").getByRole("button", {
      name: /^下周一再开放/,
    });
    await expect(later).toContainText(
      `${dayOf(nextMonday())} 0:00 重置，不花🐟额`,
    );
    await later.click();
    await page.getByRole("button", { name: "选时间" }).click();
    const monday = new Date(nextMonday() + 8 * 3_600_000).toISOString();
    await expect(page.locator("#hb-schedule-at")).toHaveValue(
      monday.slice(0, 16),
    );
    await window(page, "定时开放")
      .getByRole("button", { name: "好", exact: true })
      .click();
    await expect(line(page)).toHaveCount(0);
    await expect(
      page.getByRole("button", { name: "保存并定时" }).first(),
    ).toBeVisible();

    await page.getByRole("button", { name: "更多开放方式" }).first().click();
    await page.getByRole("menuitem", { name: "不定时了" }).click();
    await expect(line(page)).toBeVisible();
    await page.getByRole("button", { name: "存草稿" }).first().click();
    await expect.poll(() => created.length).toBe(1);
  });

  test("截止时间：换单位换算成一样长；超过 3 天写按多少份算，超过 90 天标红", async ({
    page,
  }) => {
    await mockSession(page, withFish);
    await mockSender(page);
    await mockQuota(page);
    await fillShares(page, "100");
    await next(page).click();
    await page.locator("#hb-quiet-timing").click();
    const sheet = page.getByRole("dialog");
    const value = page.locator("#hb-timing-value");
    await expect(value).toHaveValue("24");
    const unit = (name: string) =>
      sheet.getByRole("group", { name: "时长单位" }).getByText(name);
    await unit("天").click();
    await expect(value).toHaveValue("1");
    await unit("小时").click();
    await expect(value).toHaveValue("24");
    await value.fill("30");
    await unit("天").click();
    await expect(value).toHaveValue("30");
    await expect(sheet).toContainText("超过 3 天，100 份按 1,000 份算。");
    await value.fill("91");
    await expect(sheet).toContainText("最长 90 天");
    await value.fill("3");
    await expect(sheet).not.toContainText("超过 3 天");
    await value.fill("30");
    await page.keyboard.press("Escape");
    await page.getByLabel("口令 1").fill("年会红包2026");
    await next(page).click();
    await expect(line(page)).toContainText(
      "100 份按 1,000 份算，本周还能发 400 份，周一重置",
    );
    await expect(
      line(page).getByRole("button", { name: "补 600 份" }),
    ).toBeVisible();
  });

  test("还不能用🐟额的人只有等重置；开关关着时哪里都不写", async ({ page }) => {
    await mockSession(page, viewer);
    await mockSender(page);
    const quota = await mockQuota(page, { availableMinor: null });
    await fillShares(page, "1000");
    await line(page).getByRole("button", { name: "补 600 份" }).click();
    const dialog = window(page, "还差 600 份");
    await expect(
      dialog.getByRole("button", { name: /^下周一再开放/ }),
    ).toHaveAttribute("aria-pressed", "true");
    await expect(dialog).not.toContainText("额度包");
    await expect(dialog.getByRole("button", { name: "选时间" })).toBeVisible();

    quota.quota = { limited: false } as unknown as LimitedShareQuota;
    await fillShares(page, "1000");
    await toLastStep(page);
    await expect(line(page)).toHaveCount(0);
    await page.locator("#hb-quiet-more").click();
    await page.locator("#hb-timing-value").fill("48");
    await page
      .getByRole("group", { name: "时长单位" })
      .getByText("分钟")
      .click();
    await expect(page.locator("#hb-timing-value")).toHaveValue("2880");
    await page.locator("#hb-timing-value").fill("14400");
    await expect(page.getByRole("dialog")).not.toContainText("份算");
  });

  test("账号资料：本周还能发多少、什么时候重置，额度包在窗口里买", async ({
    page,
  }) => {
    await mockSession(page, withFish);
    await mockAccount(page);
    const quota = await mockQuota(page, {
      packs: [
        {
          id: "pack-0",
          shares: 1000,
          left: 400,
          expiresAt: new Date(Date.now() + 9 * DAY).toISOString(),
        },
      ],
    });
    await openApp(page, "/me");
    const panel = page.getByRole("region", { name: "红包", exact: true });
    await expect(panel).toContainText("本周还能发 800 份");
    await expect(panel).toContainText("每周 3,000 份，额度包还剩 400 份");
    await expect(panel).toContainText("周一 0:00 重置");
    await panel.getByRole("button", { name: "额度包" }).click();
    const dialog = window(page, "额度包");
    await expect(dialog.getByRole("listitem")).toContainText("还剩 400 份");
    await dialog.getByRole("button", { name: /^1,000 份/ }).click();
    await dialog.getByRole("button", { name: "付 90.00 🐟" }).click();
    // It stays, the new one on it, and 可用 is what is left.
    await expect(dialog.getByRole("listitem")).toHaveCount(2);
    await expect(dialog).toContainText("可用 38.00 🐟");
    expect(quota.bought[0]).toMatchObject({ small: 0, large: 1 });
    await expect(panel).toContainText("本周还能发 1,800 份");
  });

  test("账号资料：额度包 3 天内到期，写出哪天和多少份", async ({ page }) => {
    await mockSession(page, withFish);
    await mockAccount(page);
    const pack = (id: string, left: number, days: number) => ({
      id,
      shares: 1000,
      left,
      expiresAt: new Date(Date.now() + days * DAY).toISOString(),
    });
    const quota = await mockQuota(page, {
      packs: [pack("a", 300, 2), pack("b", 100, 2), pack("c", 100, 11)],
    });
    const day = new Date(Date.now() + 2 * DAY);
    const date = `${day.getMonth() + 1} 月 ${day.getDate()} 日`;
    const panel = page.getByRole("region", { name: "红包", exact: true });
    await openApp(page, "/me");
    await expect(panel).toContainText(
      `每周 3,000 份，额度包还剩 500 份，其中 400 份 ${date}到期`,
    );
    quota.quota = { ...quota.quota, packs: [pack("a", 300, 2)] };
    await openApp(page, "/me");
    await expect(panel).toContainText(`额度包还剩 300 份，${date}到期`);
  });

  test("加注加名额算自己的份数：不够时同一行、同一个窗口，没有“下周一再开放”", async ({
    page,
  }) => {
    const id = "55555555-6666-4777-8888-999999999999";
    await mockSession(page, withFish);
    await mockSender(page);
    await mockQuota(page, {
      weeks: [
        {
          at: new Date(startOfBeijingWeek(Date.now())).toISOString(),
          used: 2998,
        },
      ],
    });
    const activity = {
      id,
      title: "周末红包",
      rewardType: "ldc",
      funding: "balance",
      participationMode: "direct",
      status: "active",
      author: {
        id: "author-e2e",
        username: "author",
        displayName: "小满",
        avatarUrl: null,
      },
      forceDedicated: false,
      topicUrl: null,
      openedAt: new Date(Date.now() - 300_000).toISOString(),
      deadlineAt: new Date(Date.now() + 3_600_000).toISOString(),
      quantity: { mode: "exact", total: 10, claimed: 4, remaining: 6 },
      reward: {
        mode: "fixed",
        totalAmount: "100.00",
        unitAmount: "10.00",
        count: 10,
      },
      beforeInfo: "",
      raise: { on: true, everyone: true, count: 0, people: 0 },
    } as PublicActivity;
    await page.route(`**/api/activities/${id}**`, (route) => {
      const rest = new URL(route.request().url()).pathname.slice(
        `/api/activities/${id}`.length,
      );
      if (rest === "") return route.fulfill({ json: { activity } });
      if (rest.startsWith("/participation"))
        return route.fulfill({ json: { claim: null, registration: null } });
      return route.fulfill({
        json: {
          items: [],
          nextCursor: null,
          titles: { highestClaimIds: [], lowestClaimIds: [] },
        },
      });
    });
    await openApp(page, `/🧧/${encodeActivityEmoji(id)}`);
    await page.locator("#raise-list-entry").click();
    const dialog = window(page, "加注");
    await dialog.getByRole("button", { name: /^加名额/ }).click();
    await dialog.getByLabel("加几份").fill("2");
    const add = dialog.getByRole("button", { name: "加注", exact: true });
    await expect(add).not.toHaveAttribute("aria-disabled", "true");
    await dialog.getByLabel("加几份").fill("5");
    await expect(dialog).toContainText("本周还能发 2 份，周一重置");
    await expect(add).toHaveAttribute("aria-disabled", "true");
    await dialog.getByRole("button", { name: "补 3 份" }).click();
    const short = window(page, "还差 3 份");
    await expect(short).not.toContainText("再开放");
    await expect(short.getByRole("button", { name: /^100 份/ })).toContainText(
      "10.00 🐟 · 多出 97 份",
    );
    await short.getByRole("button", { name: "付 10.00 🐟" }).click();
    await expect(short).toHaveCount(0);
    await expect(add).not.toHaveAttribute("aria-disabled", "true");
  });

  test("网站设置：打开限制、改数字，一起保存", async ({ page }) => {
    const admin = { ...viewer, id: "admin-e2e", isAdmin: true };
    await mockSession(page, admin);
    const sent: UpdateShareQuotaSettingsInput[] = [];
    let settings = {
      version: 1,
      enabled: false,
      weeklyShares: 3000,
      weeklySharesPlus: 3800,
      smallShares: 100,
      smallMinor: 1000,
      largeShares: 1000,
      largeMinor: 9000,
      packDays: 14,
      updatedAt: 0,
    };
    await page.route("**/api/admin/**", (route) =>
      route.fulfill({ status: 404, json: { error: {} } }),
    );
    await page.route("**/api/admin/rate-limits", (route) =>
      route.fulfill({
        json: {
          config: {
            version: 1,
            homeIntervalSeconds: 5,
            activityIntervalSeconds: 5,
            updatedAt: 0,
            updatedByUserId: null,
          },
          recentChanges: [],
        },
      }),
    );
    await page.route("**/api/admin/share-quota/settings", (route) => {
      if (route.request().method() === "PUT") {
        const input = route
          .request()
          .postDataJSON() as UpdateShareQuotaSettingsInput;
        sent.push(input);
        const { expectedVersion, ...values } = input;
        settings = { ...values, version: expectedVersion + 1, updatedAt: 1 };
        return route.fulfill({ json: { settings } });
      }
      return route.fulfill({ json: { settings, recentChanges: [] } });
    });
    await openApp(page, "/admin/settings?part=share");
    const section = page.getByRole("region", { name: "发放份数" });
    const save = section.getByRole("button", { name: "保存设置" });
    await expect(save).toHaveAttribute("aria-disabled", "true");
    await section.getByRole("switch", { name: "限制发放份数" }).click();
    await section
      .getByRole("textbox", { name: "大额度包", exact: true })
      .fill("50");
    await expect(section).toContainText("要比小额度包多");
    await expect(save).toHaveAttribute("aria-disabled", "true");
    await section
      .getByRole("textbox", { name: "大额度包", exact: true })
      .fill("1000");
    await section.getByRole("textbox", { name: "小额度包价格" }).fill("12.5");
    await save.click();
    await expect(section.getByText("已保存，马上生效")).toBeVisible();
    expect(sent).toEqual([
      {
        expectedVersion: 1,
        enabled: true,
        weeklyShares: 3000,
        weeklySharesPlus: 3800,
        smallShares: 100,
        smallMinor: 1250,
        largeShares: 1000,
        largeMinor: 9000,
        packDays: 14,
      },
    ]);
    // As it is saved now: nothing to save again.
    await expect(save).toHaveAttribute("aria-disabled", "true");
    await expect(
      section.getByRole("textbox", { name: "小额度包价格" }),
    ).toHaveValue("12.50");
  });
});

test.describe("别的时区", () => {
  test.use({ timezoneId: "Europe/Berlin" });
  test("重置时间按这台设备的时间写", async ({ page }) => {
    await mockSession(page, withFish);
    await mockAccount(page);
    await mockQuota(page);
    await openApp(page, "/me");
    // Monday 0:00 in Beijing is Sunday 17:00 there, 18:00 in summer.
    await expect(
      page.getByRole("region", { name: "红包", exact: true }),
    ).toContainText(/周日 1[78]:00 重置/);
  });
});
