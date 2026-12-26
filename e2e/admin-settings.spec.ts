import { expect, test } from "@playwright/test";
import type { ClaimConvertStats } from "../packages/contracts/src";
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

test.describe("网站管理", () => {
  test.beforeEach(({ page }) => mockAdminBasics(page));

  test("网站设置：别人先存了，改过的那一项保留，其余跟着新版本", async ({
    page,
  }) => {
    await mockSession(page, admin);
    const settings = await mockRateLimits(page);
    await answer(page, "audit", () => list([]));
    await openApp(page, "/admin/settings");
    await expect(
      page.getByText(/第 2 版 · .* 由 测试管理员 修改/),
    ).toBeVisible();
    await page.getByRole("textbox", { name: "首页" }).fill("8");
    // Saved elsewhere (another window) as version 3 just before.
    settings.saveElsewhere(5, 3);
    await page.getByRole("button", { name: "保存设置" }).click();
    await expect(
      page.getByText(
        "保存没有完成：设置刚在别处改成第 3 版（首页 5 秒、红包页 3 秒）。你的输入还在，确认后再保存一次。",
      ),
    ).toBeVisible();
    await expect(page.getByRole("textbox", { name: "首页" })).toHaveValue("8");
    await expect(page.getByRole("textbox", { name: "红包页" })).toHaveValue(
      "3",
    );
    await page.getByRole("button", { name: "保存设置" }).click();
    await expect(shown(page, "已保存，立即生效")).toBeVisible();
    expect(settings.sent[1]).toEqual({
      expectedVersion: 3,
      homeIntervalSeconds: 8,
      activityIntervalSeconds: 3,
    });
    await expect(page.getByText(/^第 4 版/)).toBeVisible();
  });

  test("网站设置：输入后切走再回来，读到的新版本不会被悄悄盖掉", async ({
    page,
  }) => {
    await mockSession(page, admin);
    const settings = await mockRateLimits(page);
    await openApp(page, "/admin/settings");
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
      page.getByText(/^保存没有完成：设置刚在别处改成第 3 版/),
    ).toBeVisible();
    expect(settings.sent[0]).toMatchObject({ expectedVersion: 2 });
    await expect(page.getByRole("textbox", { name: "首页" })).toHaveValue("8");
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
    let stats: ClaimConvertStats = {
      paid: { count: 10, amount: "82.00", credit: "69.70" },
      direct: { count: 2, credit: "3.74" },
      sending: 3,
    };
    await answer(page, "claim-conversions", () => ({ stats }));
    let saved: Record<string, unknown> = {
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
    const sent: Record<string, unknown>[] = [];
    await page.route(
      (url) => url.pathname === "/api/admin/balance/settings",
      (route) => {
        if (route.request().method() === "PATCH") {
          const { expectedVersion, ...next } = route
            .request()
            .postDataJSON() as Record<string, unknown> & {
            expectedVersion: number;
          };
          sent.push(next);
          saved = {
            ...next,
            version: expectedVersion + 1,
            updatedAt: Date.now(),
          };
          return route.fulfill({ json: { settings: saved } });
        }
        return route.fulfill({
          json: {
            settings: saved,
            recentChanges: [],
            platformApp: null,
            owner: null,
          },
        });
      },
    );
    await openApp(page, "/admin/settings");
    const fish = page.getByRole("region", { name: "🐟额" });
    const toggle = fish.getByRole("switch", { name: "发放失败转入🐟额" });
    const told =
      "开着时，商户直发的 LDC 红包可以由作者开启“对方没有 Credit 账户时，改发到对方的🐟额”：Credit 站找不到领取者的账户时，作者的商户把这一份发给平台应用所在的 Credit 账户，Credit 站确认后系统给领取者记🐟。关掉后不再新转入，已经在转入的照常完成。还没有平台应用，开着也不会转入。";
    await expect(toggle).toHaveAttribute("aria-checked", "false");
    await expect(toggle).toHaveAccessibleDescription(
      `${told}作者的商户已付到平台账户 10 笔，共 82.00 LDC，记入 69.70 🐟；3 笔正在转入。你自己发的红包直接记入 2 笔，共 3.74 🐟。`,
    );
    const fee = fish.getByRole("textbox", { name: "奖励转入的费率" });
    await expect(fee).toHaveValue("15");
    await expect(
      fish.getByText(
        "填 Credit 站最高一档的分发费率，0–50。领取者到账的🐟 = 面额 − 面额 × 费率。",
      ),
    ).toBeVisible();
    // Over Credit's highest: not saved.
    await fee.fill("60");
    await expect(fish.getByText("请填 0–50 的整数")).toBeVisible();
    await expect(
      fish.getByRole("button", { name: "保存🐟额设置" }),
    ).toHaveAttribute("aria-disabled", "true");
    await fee.fill("12");
    await toggle.click();
    await fish.getByRole("button", { name: "保存🐟额设置" }).click();
    await expect(fish.getByText("已保存，立即生效")).toBeVisible();
    expect(sent).toEqual([
      expect.objectContaining({
        claimConvertEnabled: true,
        claimConvertFeePercent: 12,
      }),
    ]);
    await expect(toggle).toHaveAttribute("aria-checked", "true");

    // A half with nothing to say is left out.
    stats = { ...stats, direct: { count: 0, credit: "0.00" }, sending: 0 };
    await openApp(page, "/admin/settings");
    await expect(toggle).toHaveAccessibleDescription(
      `${told}作者的商户已付到平台账户 10 笔，共 82.00 LDC，记入 69.70 🐟。`,
    );
    await openApp(page, "/admin/audit");
    await expect(
      page.getByText("发放失败转入🐟额 关 → 开；奖励转入的费率 15% → 12%", {
        exact: true,
      }),
    ).toBeVisible();
  });

  // 转入对所有人开放 (docs/topup-open-design.md §3.1).
  test("网站设置：🐟额里有“转入对所有人开放”和它的说明，打开后保存，发出去的带 topupOpenEnabled", async ({
    page,
  }) => {
    await mockSession(page, admin);
    await mockRateLimits(page);
    await answer(page, "audit", () => list([]));
    let saved = {
      version: 4,
      topupEnabled: true,
      topupOpenEnabled: false,
      withdrawEnabled: true,
      topupFeePercent: 12,
      withdrawFeePercent: 12,
      withdrawMaxMinor: 100_000,
      hongbaoEnabled: true,
      transferEnabled: true,
      pageEnabled: true,
      tipEnabled: true,
      tipPasswordFreeEnabled: true,
      creditVerifyEnabled: false,
      claimConvertEnabled: false,
      claimConvertFeePercent: 15,
      updatedAt: Date.now() - hour,
    };
    const sent: Record<string, unknown>[] = [];
    await page.route(
      (url) => url.pathname === "/api/admin/balance/settings",
      (route) => {
        if (route.request().method() === "PATCH") {
          const body = route.request().postDataJSON() as typeof saved & {
            expectedVersion: number;
          };
          sent.push(body);
          const { expectedVersion, ...next } = body;
          saved = {
            ...next,
            version: expectedVersion + 1,
            updatedAt: Date.now(),
          };
          return route.fulfill({ json: { settings: saved } });
        }
        return route.fulfill({
          json: {
            settings: saved,
            recentChanges: [],
            platformApp: null,
            owner: null,
          },
        });
      },
    );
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
    await expect(fish.getByText("已保存，立即生效")).toBeVisible();
    expect(sent).toEqual([
      expect.objectContaining({
        expectedVersion: 4,
        topupEnabled: true,
        topupOpenEnabled: true,
      }),
    ]);
    await expect(toggle).toHaveAttribute("aria-checked", "true");
    await expect(fish.getByText(/^第 5 版/)).toBeVisible();
  });
});
