import { expect, test } from "@playwright/test";
import type { AdminUserDetail } from "../packages/contracts/src";
import {
  admin,
  answer,
  list,
  mockAdminBasics,
  payment,
  recipientId,
  user,
} from "./support/admin";
import { csrfToken, mockSession, openApp, shown } from "./support/app";

// 网站管理 · 用户 against a mocked admin API (support/admin.ts).

test.describe("网站管理", () => {
  test.beforeEach(({ page }) => mockAdminBasics(page));

  test("用户：站长和停用标签，详情计数，去收到的付款", async ({ page }) => {
    await mockSession(page, admin);
    const xiaoman = user(recipientId, "小满", { active: false });
    const queries = await answer(page, "users", () =>
      list([user("admin-1", "站长", { admin: true }), xiaoman]),
    );
    await answer(page, `users/${recipientId}`, () => ({
      user: {
        ...xiaoman,
        counts: {
          authoredActivities: 0,
          claims: 3,
          registrations: 1,
          merchants: 0,
          paymentTasks: 2,
        },
        amounts: { sent: "0.00", received: "1.50" },
        tips: {
          cards: [
            {
              code: "k7Q2mX",
              name: "个人页",
              style: "standard",
              active: true,
              stoppedByAdmin: false,
              stopReason: null,
              createdAt: Date.now(),
              tips: 2,
            },
            {
              code: "p3Rt8z",
              name: "旧帖子",
              style: "simple",
              active: false,
              stoppedByAdmin: true,
              stopReason: "冒充别人收款",
              createdAt: Date.now(),
              tips: 0,
            },
          ],
          received: { count: 2, amountMinor: 1500 },
          given: 1,
        },
      } satisfies AdminUserDetail,
    }));
    const stops: unknown[] = [];
    await page.route("**/api/admin/tip-cards/*/stop", (route) => {
      stops.push(route.request().postDataJSON());
      expect(route.request().headers()["x-csrf-token"]).toBe(csrfToken);
      return route.fulfill({ json: { stopped: true } });
    });
    const payments = await answer(page, "payments", () => list([payment()]));
    // 停用 in the address is the API's disabled.
    await openApp(page, "/admin/users?status=inactive");
    await expect
      .poll(() => queries.map((query) => query.get("state")))
      .toContain("disabled");
    // Named 站长 and marked so.
    await expect(shown(page, "站长")).toHaveCount(2);
    await page.getByRole("button", { name: /小满/ }).click();
    const pane = page.getByRole("complementary", { name: "详情" });
    await expect(pane.getByText("停用（LINUX DO 账号已停用）")).toBeVisible();
    await expect(pane.getByText("领取 3 次 · 报名 1 次")).toBeVisible();
    await expect(pane.getByText("2 笔")).toBeVisible();
    // 打赏: its numbers, its cards, and 停用 with why.
    await expect(
      pane.getByText("收到 2 次 · 15 LDC；打赏别人 1 次"),
    ).toBeVisible();
    await expect(pane.getByText("站长停用：冒充别人收款")).toBeVisible();
    await pane.getByRole("button", { name: "停用", exact: true }).click();
    const dialog = page.getByRole("alertdialog").or(page.getByRole("dialog"));
    await expect(dialog.getByText("停用打赏卡「个人页」？")).toBeVisible();
    await dialog.getByRole("textbox").fill("刷单");
    await dialog.getByRole("button", { name: "停用", exact: true }).click();
    await expect.poll(() => stops).toEqual([{ reason: "刷单" }]);
    await expect(
      pane.getByRole("button", { name: "查看发出的红包" }),
    ).toHaveCount(0);
    await pane.getByRole("button", { name: "查看收到的付款" }).click();
    await expect(page).toHaveURL(
      new RegExp(`/admin/payments\\?recipient=${recipientId}$`),
    );
    await expect
      .poll(() => payments.map((query) => query.get("recipientUserId")))
      .toContain(recipientId);
    await expect(page.getByText("收款人：小满")).toBeVisible();
  });

  test("用户：筛选弹窗写进地址，生效的条件可以一个个删掉", async ({ page }) => {
    await mockSession(page, admin);
    const queries = await answer(page, "users", () =>
      list([
        user("admin-1", "站长", {
          admin: true,
          trustLevel: 3,
          plus: true,
          fish: { availableMinor: 12_345, lockedMinor: 0 },
        }),
        user(recipientId, "小满", { trustLevel: null, silenced: true }),
      ]),
    );
    await openApp(page, "/admin/users");
    // Each row: the level (or 等级未知), 🐟额 when there is some, 禁言.
    await expect(shown(page, "Lv3 活跃用户")).toBeVisible();
    await expect(shown(page, "123.45")).toBeVisible();
    await expect(shown(page, "等级未知")).toBeVisible();
    await expect(shown(page, "禁言")).toBeVisible();

    await page.getByRole("button", { name: /^筛选/ }).click();
    const dialog = page.getByRole("dialog", { name: "筛选用户" });
    await dialog.getByRole("button", { name: "最近登录" }).click();
    await dialog.getByRole("button", { name: /^Lv2/ }).click();
    await dialog.getByRole("button", { name: /^未知/ }).click();
    await dialog.getByRole("button", { name: "PLUS" }).click();
    await dialog.getByRole("button", { name: "7 天内" }).click();
    await dialog.getByRole("button", { name: "禁言" }).click();
    // 禁言 in the address is the API's silenced; 等级 is lv2 there.
    await expect
      .poll(() => Object.fromEntries(queries.at(-1) ?? []))
      .toEqual({
        state: "silenced",
        sort: "login",
        level: "2,unknown",
        fish: "plus",
        login: "week",
      });
    await expect(page).toHaveURL(
      /sort=login.*level=lv2(%2C|,)unknown.*fish=plus.*login=week.*status=silenced/,
    );
    await dialog.getByRole("button", { name: "完成" }).click();
    await expect(dialog).toHaveCount(0);

    await expect(page.getByRole("button", { name: "筛选 · 5" })).toBeVisible();
    // The conditions in force, each with its own ×.
    const tags = page
      .getByRole("button", { name: "清除这个筛选" })
      .locator("xpath=..");
    await expect(tags).toHaveText([
      "排序：最近登录",
      "Lv2、未知",
      "PLUS",
      "7 天内登录",
      "禁言",
    ]);
    // Taking one off leaves the others.
    await tags.nth(1).getByRole("button", { name: "清除这个筛选" }).click();
    await expect.poll(() => queries.at(-1)?.get("level")).toBeNull();
    await expect(page).not.toHaveURL(/level=/);
    await expect(page).toHaveURL(/sort=login/);
    await expect(page.getByRole("button", { name: "筛选 · 4" })).toBeVisible();
    await expect(tags).toHaveText([
      "排序：最近登录",
      "PLUS",
      "7 天内登录",
      "禁言",
    ]);
  });
});
