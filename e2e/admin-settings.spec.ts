import { expect, type Page, test } from "@playwright/test";
import type {
  AdminSettingsSummary,
  BalanceSettings,
  BalanceSettingsInput,
  ClaimConvertStats,
  PersonalTokenAdminView,
  PlatformApp,
} from "../packages/contracts/src";
import {
  admin,
  answer,
  hour,
  list,
  mockAdminBasics,
  mockRateLimits,
} from "./support/admin";
import { mockSession, openApp, shown } from "./support/app";

// 网站管理 · 网站设置 against a mocked admin API (support/admin.ts).

const balance: BalanceSettings = {
  version: 4,
  topupEnabled: true,
  topupOpenEnabled: false,
  withdrawEnabled: true,
  topupFeePercent: 12,
  withdrawFeePercent: 12,
  withdrawMaxMinor: 100_000,
  hongbaoEnabled: true,
  raiseEnabled: false,
  transferEnabled: true,
  pageEnabled: true,
  tipEnabled: true,
  tipPasswordFreeEnabled: true,
  creditVerifyEnabled: false,
  claimConvertEnabled: false,
  claimConvertFeePercent: 15,
  updatedAt: Date.now() - hour,
};

type Sent = BalanceSettingsInput & { expectedVersion: number };

/** 🐟额's settings, saved for real: a save lists itself in recentChanges. */
async function mockBalance(
  page: Page,
  start: Partial<BalanceSettings> = {},
  platformApp: PlatformApp | null = null,
) {
  let saved: BalanceSettings = { ...balance, ...start };
  const recentChanges: unknown[] = [];
  const sent: Sent[] = [];
  let failing = false;
  const save = (next: Partial<BalanceSettings>) => {
    const previous = saved;
    saved = {
      ...saved,
      ...next,
      version: saved.version + 1,
      updatedAt: Date.now(),
    };
    recentChanges.unshift({
      id: `change-${saved.version}`,
      actorUserId: admin.id,
      actorDisplayName: admin.displayName,
      previousVersion: previous.version,
      nextVersion: saved.version,
      previous,
      next: saved,
      createdAt: Date.now(),
    });
  };
  await page.route(
    (url) => url.pathname === "/api/admin/balance/settings",
    (route) => {
      if (failing) return route.fulfill({ status: 500, json: { error: {} } });
      if (route.request().method() === "PATCH") {
        const body = route.request().postDataJSON() as Sent;
        sent.push(body);
        const { expectedVersion, ...next } = body;
        if (expectedVersion !== saved.version)
          return route.fulfill({
            status: 409,
            json: { error: { code: "BALANCE_SETTINGS_CONFLICT", message: "" } },
          });
        save(next);
        return route.fulfill({ json: { settings: saved } });
      }
      return route.fulfill({
        json: {
          settings: saved,
          recentChanges,
          platformApp,
          owner: null,
        },
      });
    },
  );
  return {
    sent,
    saveElsewhere: save,
    fail: (on: boolean) => {
      failing = on;
    },
  };
}

const summary: AdminSettingsSummary = {
  balance: { ...balance, transferEnabled: false, withdrawEnabled: false },
  platformApp: "rejected",
  attempts: { homeIntervalSeconds: 5, activityIntervalSeconds: 2 },
  shareQuota: {
    version: 1,
    enabled: true,
    weeklyShares: 3000,
    weeklySharesPlus: 3800,
    smallShares: 100,
    smallMinor: 1000,
    largeShares: 1000,
    largeMinor: 9000,
    packDays: 14,
    updatedAt: 0,
  },
  noticePace: {
    version: 1,
    anyGapSeconds: 20,
    samePersonGapSeconds: 20,
    linuxDoDailyCap: 50,
    cloudflareMonthlyCap: 3000,
    updatedAt: new Date(0).toISOString(),
  },
  mini: { noticesOn: false, sendOn: false, board: 0 },
  personalTokens: { enabled: false },
  judge: { enabled: true, networkEnabled: false },
  points: { enabled: true },
};

const groups = (page: Page) =>
  page.getByRole("navigation", { name: "设置分组" });
const group = (page: Page, name: string) =>
  groups(page).getByRole("button", { name });

test.describe("网站管理", () => {
  test.beforeEach(({ page }) => mockAdminBasics(page));

  test("网站设置：分组随地址变，左边写着每组现在怎样，后退回到上一页", async ({
    page,
  }) => {
    await mockSession(page, admin);
    await mockRateLimits(page);
    await mockBalance(page);
    await answer(page, "settings", () => summary);
    await openApp(page, "/admin/settings");
    // The first group, without writing it in the address.
    await expect(page.getByRole("region", { name: "🐟额" })).toBeVisible();
    await expect(group(page, "🐟额")).toHaveAttribute("aria-current", "true");
    await expect(group(page, "🐟额")).toContainText("关着：转出、转账");
    await expect(group(page, "红包和打赏")).toContainText("关着：加注");
    await expect(group(page, "收款账户")).toContainText("都关着");
    await expect(group(page, "平台应用")).toContainText("凭证被拒");
    await expect(group(page, "口令尝试间隔")).toContainText(
      "首页 5 秒，红包页 2 秒",
    );
    await expect(group(page, "发放份数")).toContainText("每周 3,000 份");
    await expect(group(page, "私信通知")).toContainText("两封之间隔 20 秒");
    await expect(group(page, "社区小程序")).toContainText("通知关着");
    await expect(group(page, "个人令牌")).toContainText("关着");
    await group(page, "口令尝试间隔").click();
    await expect(page).toHaveURL(/\/admin\/settings\?part=claim$/);
    await expect(page.getByRole("region", { name: "🐟额" })).toBeHidden();
    await expect(page.getByRole("textbox", { name: "首页" })).toBeVisible();
    // One bar at a time.
    await expect(page.getByRole("button", { name: /^保存/ })).toHaveCount(1);
    // The switches on other pages, and how they stand.
    const judge = groups(page).getByRole("link", { name: /判定器/ });
    await expect(judge).toContainText("关着：联网");
    await expect(judge).toHaveAttribute("href", "/admin/judge?part=settings");
    await expect(
      groups(page).getByRole("link", { name: /三方积分/ }),
    ).toHaveAttribute("href", "/admin/points");
  });

  test("网站设置：切到别的组，没保存的改动还在；离开时一起问", async ({
    page,
  }) => {
    await mockSession(page, admin);
    await mockRateLimits(page);
    await mockBalance(page);
    await answer(page, "audit", () => list([]));
    await openApp(page, "/admin/settings");
    const fish = page.getByRole("region", { name: "🐟额" });
    // In a field, without a separator.
    await expect(
      fish.getByRole("textbox", { name: "单笔转出上限" }),
    ).toHaveValue("1000.00");
    await fish.getByRole("switch", { name: "转出" }).click();
    await expect(shown(page, "改了 1 项：转出 开 → 关")).toBeVisible();
    await expect(group(page, "🐟额")).toContainText("没保存");
    await group(page, "口令尝试间隔").click();
    await page.getByRole("textbox", { name: "首页" }).fill("8");
    await expect(shown(page, "改了 1 项：首页 5 秒 → 8 秒")).toBeVisible();
    await group(page, "🐟额").click();
    await expect(fish.getByRole("switch", { name: "转出" })).toHaveAttribute(
      "aria-checked",
      "false",
    );
    await page
      .getByRole("navigation", { name: "管理入口" })
      .getByRole("link", { name: "操作记录" })
      .click();
    const ask = page.getByRole("dialog", { name: "还有没保存的修改" });
    await expect(ask).toContainText(
      "🐟额、口令尝试间隔改过还没有保存，离开后会丢失。",
    );
    await ask.getByRole("button", { name: "继续编辑" }).click();
    // Put back as it was, by hand: nothing to save, nothing to lose.
    await fish.getByRole("switch", { name: "转出" }).click();
    await expect(shown(page, "没有改动")).toBeVisible();
    await expect(
      page.getByRole("button", { name: "保存🐟额设置" }),
    ).toHaveAttribute("aria-disabled", "true");
    await expect(group(page, "🐟额")).not.toContainText("没保存");
    await group(page, "口令尝试间隔").click();
    await page.getByRole("button", { name: "撤销修改" }).click();
    await expect(page.getByRole("textbox", { name: "首页" })).toHaveValue("5");
    await page
      .getByRole("navigation", { name: "管理入口" })
      .getByRole("link", { name: "操作记录" })
      .click();
    await expect(page).toHaveURL(/\/admin\/audit$/);
  });

  test("网站设置：一组读不出来，别的组照常；重试只读这一组", async ({
    page,
  }) => {
    await mockSession(page, admin);
    await mockRateLimits(page);
    const settings = await mockBalance(page);
    settings.fail(true);
    await answer(page, "settings", () => ({}), 500);
    await openApp(page, "/admin/settings");
    await expect(page.getByText("读取失败", { exact: true })).toBeVisible();
    await group(page, "口令尝试间隔").click();
    await expect(page.getByRole("textbox", { name: "首页" })).toHaveValue("5");
    await group(page, "🐟额").click();
    settings.fail(false);
    await page.getByRole("button", { name: "重试" }).click();
    await expect(page.getByRole("switch", { name: "转出" })).toBeVisible();
  });

  test("网站设置：手机上先是一列分组，点开一组，后退回到这一列", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await mockSession(page, admin);
    await mockRateLimits(page);
    await mockBalance(page);
    await answer(page, "settings", () => summary);
    await openApp(page, "/admin/settings");
    await expect(group(page, "🐟额")).toContainText("关着：转出、转账");
    await expect(page.getByRole("switch")).toHaveCount(0);
    await group(page, "红包和打赏").click();
    await expect(page).toHaveURL(/part=hongbao$/);
    await expect(groups(page)).toHaveCount(0);
    await expect(
      page.getByRole("heading", { name: "红包和打赏" }),
    ).toBeVisible();
    await page.getByRole("switch", { name: "附带网页" }).click();
    await expect(shown(page, "附带网页 开 → 关")).toBeVisible();
    await page.getByRole("button", { name: "所有设置" }).click();
    await expect(page).toHaveURL(/\/admin\/settings$/);
    await expect(group(page, "红包和打赏")).toContainText("没保存");
    await group(page, "红包和打赏").click();
    await expect(
      page.getByRole("switch", { name: "附带网页" }),
    ).toHaveAttribute("aria-checked", "false");
    await page.goBack();
    await expect(group(page, "🐟额")).toBeVisible();
    // Opened from a link: there is no step to go back to, the list opens.
    await openApp(page, "/admin/settings?part=claim");
    await expect(page.getByRole("textbox", { name: "首页" })).toBeVisible();
    await page.getByRole("button", { name: "所有设置" }).click();
    await expect(group(page, "口令尝试间隔")).toBeVisible();
  });

  test("网站设置：别人先存了，改过的那一项保留，其余跟着新版本", async ({
    page,
  }) => {
    await mockSession(page, admin);
    const settings = await mockRateLimits(page);
    await answer(page, "audit", () => list([]));
    await openApp(page, "/admin/settings?part=claim");
    await expect(shown(page, "首页 4 秒 → 5 秒")).toBeVisible();
    await page.getByRole("textbox", { name: "首页" }).fill("8");
    // Saved elsewhere (another window) as version 3 just before.
    settings.saveElsewhere(5, 3);
    await page.getByRole("button", { name: "保存设置" }).click();
    await expect(
      shown(
        page,
        "保存没有完成：这里刚在别处改过，现在是红包页 3 秒。你的输入还在，确认后再保存一次。",
      ),
    ).toBeVisible();
    await expect(page.getByRole("textbox", { name: "首页" })).toHaveValue("8");
    await expect(page.getByRole("textbox", { name: "红包页" })).toHaveValue(
      "3",
    );
    await page.getByRole("button", { name: "保存设置" }).click();
    await expect(shown(page, "已保存，马上生效")).toBeVisible();
    expect(settings.sent[1]).toEqual({
      expectedVersion: 3,
      homeIntervalSeconds: 8,
      activityIntervalSeconds: 3,
    });
    // Its own kind, chosen already.
    await page
      .getByRole("link", { name: "操作记录", exact: true })
      .last()
      .click();
    await expect(page).toHaveURL(/\/admin\/audit\?type=attempt_rate_limits$/);
  });

  test("网站设置：输入后切走再回来，读到的新版本不会被悄悄盖掉", async ({
    page,
  }) => {
    await mockSession(page, admin);
    const settings = await mockRateLimits(page);
    await openApp(page, "/admin/settings?part=claim");
    await page.getByRole("textbox", { name: "首页" }).fill("8");
    // Meanwhile it is saved elsewhere; coming back to the window reads it.
    settings.saveElsewhere(10, 2);
    const reads = settings.reads();
    await page.evaluate(() =>
      document.dispatchEvent(new Event("visibilitychange", { bubbles: true })),
    );
    await expect.poll(() => settings.reads()).toBeGreaterThan(reads);
    await page.getByRole("button", { name: "保存设置" }).click();
    // Checked against the version the typing started from: a conflict.
    await expect(
      page.getByText(/^保存没有完成：这里刚在别处改过，现在是首页 10 秒。/),
    ).toBeVisible();
    expect(settings.sent[0]).toMatchObject({ expectedVersion: 2 });
    await expect(page.getByRole("textbox", { name: "首页" })).toHaveValue("8");
  });

  test("网站设置：正在保存时又改的那一项还在，接着能存", async ({ page }) => {
    await mockSession(page, admin);
    const settings = await mockRateLimits(page);
    let answerSave = () => {};
    const held = new Promise<void>((resolve) => {
      answerSave = resolve;
    });
    await page.route(
      (url) => url.pathname === "/api/admin/rate-limits",
      async (route) => {
        if (route.request().method() === "PATCH") await held;
        await route.fallback();
      },
    );
    await openApp(page, "/admin/settings?part=claim");
    const home = page.getByRole("textbox", { name: "首页" });
    const hongbao = page.getByRole("textbox", { name: "红包页" });
    await home.fill("8");
    await page.getByRole("button", { name: "保存设置" }).click();
    await expect(page.getByRole("button", { name: "正在保存…" })).toBeVisible();
    await hongbao.fill("3");
    answerSave();
    await expect(shown(page, "改了 1 项：红包页 2 秒 → 3 秒")).toBeVisible();
    await expect(home).toHaveValue("8");
    await expect(group(page, "口令尝试间隔")).toContainText("没保存");
    await page.getByRole("button", { name: "保存设置" }).click();
    await expect(shown(page, "已保存，马上生效")).toBeVisible();
    expect(settings.sent).toEqual([
      {
        expectedVersion: 2,
        homeIntervalSeconds: 8,
        activityIntervalSeconds: 2,
      },
      {
        expectedVersion: 3,
        homeIntervalSeconds: 8,
        activityIntervalSeconds: 3,
      },
    ]);
  });

  test("网站设置：改回原样以后跟着别处存的走；别处已经改成一样的，不用再存一次", async ({
    page,
  }) => {
    await mockSession(page, admin);
    const settings = await mockRateLimits(page);
    await openApp(page, "/admin/settings?part=claim");
    const home = page.getByRole("textbox", { name: "首页" });
    await home.fill("8");
    await home.fill("5");
    await expect(shown(page, "没有改动")).toBeVisible();
    settings.saveElsewhere(10, 2);
    await page.evaluate(() =>
      document.dispatchEvent(new Event("visibilitychange", { bubbles: true })),
    );
    // What is saved now, not what it was when typing began.
    await expect(home).toHaveValue("10");
    await expect(shown(page, "没有改动")).toBeVisible();
    // The same change made elsewhere first, with another beside it.
    await home.fill("8");
    settings.saveElsewhere(8, 3);
    await page.getByRole("button", { name: "保存设置" }).click();
    await expect(shown(page, "已保存，马上生效")).toBeVisible();
    await expect(page.getByRole("textbox", { name: "红包页" })).toHaveValue(
      "3",
    );
    expect(settings.sent).toHaveLength(1);
  });

  test("网站设置：平台应用填错的写在框下，存不下的写明真正的原因", async ({
    page,
  }) => {
    await mockSession(page, admin);
    await mockRateLimits(page);
    await mockBalance(
      page,
      {},
      {
        id: "app-1",
        label: "🐟额",
        clientId: "app_client_1",
        version: 2,
        credentialVersion: 1,
        credentialVerification: {
          status: "passed",
          credentialVersion: 1,
          checkedAt: new Date().toISOString(),
          nextCheckAt: null,
          reason: null,
        },
        updatedAt: new Date().toISOString(),
      },
    );
    const busy = "还有转出没发完，发完再换 Client ID。当前输入已保留。";
    await page.route(
      (url) => url.pathname === "/api/admin/balance/platform-app",
      (route) =>
        route.fulfill({
          status: 409,
          json: { error: { code: "PLATFORM_APP_BUSY", message: busy } },
        }),
    );
    await openApp(page, "/admin/settings?part=app");
    const part = page.getByRole("region", { name: "平台应用" });
    const save = part.getByRole("button", { name: "保存平台应用" });
    const client = part.getByRole("textbox", { name: "Client ID" });
    await client.fill("别的 应用");
    await expect(
      shown(page, "Client ID 只能有字母、数字、下划线和短横线"),
    ).toBeVisible();
    await client.fill("app_client_2");
    // A new Client ID takes its own key.
    await expect(
      shown(page, "改了 Client ID，请同时填写这个应用的密钥"),
    ).toBeVisible();
    await expect(save).toHaveAttribute("aria-disabled", "true");
    await part.getByLabel("密钥", { exact: true }).fill("fixture-key");
    await save.click();
    // Nobody changed it meanwhile: the server's own reason, not a conflict.
    await expect(shown(page, busy)).toBeVisible();
    await expect(client).toHaveValue("app_client_2");
  });

  test("网站设置：个人令牌用同一条保存，左边的状态跟着变", async ({ page }) => {
    await mockSession(page, admin);
    await mockRateLimits(page);
    let saved = {
      enabled: false,
      version: 3,
      updatedAt: new Date().toISOString(),
    };
    const sent: unknown[] = [];
    await answer(page, "settings", () => ({
      ...summary,
      personalTokens: { enabled: saved.enabled },
    }));
    await answer(
      page,
      "personal-tokens",
      () =>
        ({
          settings: saved,
          limits: { read: 60, square: 20, claim: 20, identity: 20, judge: 20 },
          usage: { available: false, hours: [], days: [] },
          topUsers: [],
        }) satisfies PersonalTokenAdminView,
    );
    await page.route(
      (url) => url.pathname === "/api/admin/personal-tokens/settings",
      (route) => {
        const body = route.request().postDataJSON() as { enabled: boolean };
        sent.push(body);
        saved = { ...saved, enabled: body.enabled, version: 4 };
        return route.fulfill({ json: { settings: saved } });
      },
    );
    await openApp(page, "/admin/settings?part=tokens");
    await expect(group(page, "个人令牌")).toContainText("关着");
    await page.getByRole("switch", { name: "允许用个人令牌" }).click();
    await expect(
      shown(page, "改了 1 项：允许用个人令牌 关 → 开"),
    ).toBeVisible();
    await expect(group(page, "个人令牌")).toContainText("没保存");
    await page.getByRole("button", { name: "保存设置" }).click();
    await expect(shown(page, "已保存，马上生效")).toBeVisible();
    await expect(group(page, "个人令牌")).toContainText("开着");
    await expect(group(page, "个人令牌")).not.toContainText("没保存");
    expect(sent).toEqual([{ expectedVersion: 3, enabled: true }]);
  });

  // 🐟额's row is three groups: another group's save is no conflict here.
  test("网站设置：别的组刚保存过，这一组照样存得下，也不盖掉它", async ({
    page,
  }) => {
    await mockSession(page, admin);
    await mockRateLimits(page);
    const settings = await mockBalance(page);
    await openApp(page, "/admin/settings?part=hongbao");
    await page.getByRole("switch", { name: "加注" }).click();
    settings.saveElsewhere({ withdrawEnabled: false });
    await page.getByRole("button", { name: "保存设置" }).click();
    await expect(shown(page, "已保存，马上生效")).toBeVisible();
    expect(settings.sent).toEqual([
      expect.objectContaining({ expectedVersion: 4, raiseEnabled: true }),
      expect.objectContaining({
        expectedVersion: 5,
        raiseEnabled: true,
        withdrawEnabled: false,
      }),
    ]);
    // Only this group's changes are listed here.
    const part = page.getByRole("region", { name: "红包和打赏" });
    await expect(part.getByRole("listitem")).toHaveCount(1);
    await expect(part.getByRole("listitem")).toContainText("加注 关 → 开");
  });

  test("网站设置：靠别的开关的那几项，写明现在起不起作用", async ({ page }) => {
    await mockSession(page, admin);
    await mockRateLimits(page);
    await mockBalance(page, {
      topupOpenEnabled: true,
      transferEnabled: false,
      withdrawEnabled: false,
      creditVerifyEnabled: true,
    });
    await openApp(page, "/admin/settings");
    const fish = page.getByRole("region", { name: "🐟额" });
    await expect(fish.getByText(/现在不起作用/)).toHaveCount(0);
    await fish.getByRole("switch", { name: "转入", exact: true }).click();
    await expect(fish.getByText("转入关着，现在不起作用。")).toBeVisible();
    await group(page, "红包和打赏").click();
    const hongbao = page.getByRole("region", { name: "红包和打赏" });
    await expect(hongbao.getByText("转账关着，现在不起作用。")).toBeVisible();
    await hongbao.getByRole("switch", { name: "打赏", exact: true }).click();
    await expect(hongbao.getByText("打赏关着，现在不起作用。")).toBeVisible();
    await group(page, "收款账户").click();
    const payout = page.getByRole("region", { name: "收款账户" });
    await expect(payout.getByText("转出关着，现在不起作用。")).toBeVisible();
    // Off, there is nothing to say; turned on, it says so before it is saved.
    const app = payout.getByText("还没有平台应用，现在不起作用。");
    await expect(app).toHaveCount(0);
    await payout.getByRole("switch", { name: "发放失败转入🐟额" }).click();
    await expect(app).toBeVisible();
  });

  // 发放失败转入🐟额 (docs/claim-convert-design.md §8.6).
  test("网站设置：发放失败转入🐟额的开关、数字和费率，保存后发出去的带这两项，操作记录写得出来", async ({
    page,
  }) => {
    await mockSession(page, admin);
    await mockRateLimits(page);
    await answer(page, "audit", () =>
      list([
        {
          id: "change-5",
          type: "balance_settings",
          actorUserId: admin.id,
          actorDisplayName: admin.displayName,
          actorAvatarUrl: null,
          previousVersion: 4,
          nextVersion: 5,
          before: { claimConvertEnabled: false, claimConvertFeePercent: 15 },
          after: { claimConvertEnabled: true, claimConvertFeePercent: 12 },
          createdAt: Date.now(),
        },
      ]),
    );
    const stats: ClaimConvertStats = {
      paid: { count: 10, amount: "82.00", credit: "69.70" },
      direct: { count: 2, credit: "3.74" },
      sending: 3,
    };
    await answer(page, "claim-conversions", () => ({ stats }));
    const settings = await mockBalance(page);
    await openApp(page, "/admin/settings?part=payout");
    const part = page.getByRole("region", { name: "收款账户" });
    const toggle = part.getByRole("switch", { name: "发放失败转入🐟额" });
    await expect(toggle).toHaveAttribute("aria-checked", "false");
    await expect(toggle).toHaveAccessibleDescription(
      "开着时，作者用自己的商户发 LDC 红包，可以打开“对方没有 Credit 账户时，改发到对方的🐟额”：这一份改付给平台应用，确认后给领取者记🐟。关掉后不再新转入，已经在转入的照常完成。",
    );
    await expect(part.getByText("82.00 LDC，记入 69.70 🐟")).toBeVisible();
    await expect(part.getByText("记入 3.74 🐟", { exact: true })).toBeVisible();
    const fee = part.getByRole("textbox", { name: "奖励转入的费率" });
    await expect(fee).toHaveValue("15");
    await expect(
      part.getByText(
        "填 Credit 站最高一档的分发费率，0–50。领取者到账的🐟 = 面额 − 面额 × 费率。",
      ),
    ).toBeVisible();
    // Over Credit's highest: not saved.
    const save = part.getByRole("button", { name: "保存设置" });
    await fee.fill("60");
    await expect(shown(page, "请填 0–50 的整数")).toBeVisible();
    await expect(save).toHaveAttribute("aria-disabled", "true");
    await fee.fill("12");
    await toggle.click();
    await save.click();
    await expect(shown(page, "已保存，马上生效")).toBeVisible();
    expect(settings.sent).toEqual([
      expect.objectContaining({
        claimConvertEnabled: true,
        claimConvertFeePercent: 12,
      }),
    ]);
    await expect(toggle).toHaveAttribute("aria-checked", "true");
    await openApp(page, "/admin/audit");
    // One line a setting.
    for (const line of ["发放失败转入🐟额 关 → 开", "奖励转入的费率 15% → 12%"])
      await expect(page.getByText(line, { exact: true })).toBeVisible();
  });

  // 转入对所有人开放 (docs/topup-open-design.md §3.1).
  test("网站设置：🐟额里有“转入对所有人开放”和它的说明，打开后保存，发出去的带 topupOpenEnabled", async ({
    page,
  }) => {
    await mockSession(page, admin);
    await mockRateLimits(page);
    await answer(page, "audit", () => list([]));
    const settings = await mockBalance(page);
    await openApp(page, "/admin/settings");
    const fish = page.getByRole("region", { name: "🐟额" });
    // Right under 转入, which keeps its own name.
    await expect(fish.getByRole("switch").nth(1)).toHaveAccessibleName(
      "转入对所有人开放",
    );
    const toggle = fish.getByRole("switch", { name: "转入对所有人开放" });
    await expect(toggle).toHaveAttribute("aria-checked", "false");
    await expect(toggle).toHaveAccessibleDescription(
      "关着时只有开通🐟额 PLUS 的人能转入。打开后，登录的人都能转入。",
    );
    await toggle.click();
    await fish.getByRole("button", { name: "保存🐟额设置" }).click();
    await expect(shown(page, "已保存，马上生效")).toBeVisible();
    expect(settings.sent).toEqual([
      expect.objectContaining({
        expectedVersion: 4,
        topupEnabled: true,
        topupOpenEnabled: true,
      }),
    ]);
    await expect(toggle).toHaveAttribute("aria-checked", "true");
    await expect(
      fish
        .getByRole("listitem")
        .filter({ hasText: "转入对所有人开放 关 → 开" }),
    ).toBeVisible();
  });

  test("网站设置：私信通知的用量画在上限下面，发满了写明", async ({ page }) => {
    await mockSession(page, admin);
    await mockRateLimits(page);
    await answer(page, "notifications/pace", () => ({
      pace: summary.noticePace,
    }));
    await answer(page, "notifications", () => ({
      today: { sent: 0, skipped: 0, failed: 0, queued: 0 },
      configured: true,
      usage: {
        linuxDo: { used: 32, cap: 50, configured: true },
        cloudflare: { used: 0, cap: 3000, configured: false },
      },
      failures: [],
    }));
    await openApp(page, "/admin/settings?part=notice");
    await expect(shown(page, "过去 24 小时已发 32 封")).toBeVisible();
    await expect(shown(page, "还没有设置好，不会用它发。")).toBeVisible();
    await expect(
      page.getByText(
        "默认 3,000 封，按北京时间的自然月算，3,000 封以内不另收费",
      ),
    ).toBeVisible();
    // Under what is already sent: said before it is saved.
    await page
      .getByRole("textbox", { name: "社区邮箱 24 小时内最多发" })
      .fill("30");
    await expect(
      shown(page, "过去 24 小时已发 32 封，保存后先改用 Cloudflare 发。"),
    ).toBeVisible();
  });
});
