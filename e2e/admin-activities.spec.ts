import { expect, test } from "@playwright/test";
import {
  activity,
  activityDetail,
  activityId,
  admin,
  answer,
  draftId,
  list,
  mockAdminBasics,
  payment,
  recipientId,
  user,
} from "./support/admin";
import { mockSession, openApp } from "./support/app";

// 网站管理 · 红包 against a mocked admin API (support/admin.ts).

test.describe("网站管理", () => {
  test.beforeEach(({ page }) => mockAdminBasics(page));

  test("红包：筛选写进地址并发给服务器，详情读口令个数和付款", async ({
    page,
  }) => {
    await mockSession(page, admin);
    const item = activity(activityId, "周末红包");
    const draft = activity(draftId, "草稿红包", {
      lifecycle: "draft",
      claimedCount: 0,
    });
    const queries = await answer(page, "activities", () => list([item, draft]));
    await answer(page, `activities/${activityId}`, () => ({
      activity: activityDetail(item),
    }));
    await answer(page, "payments", () => list([payment()]));
    await openApp(page, "/admin/activities");
    await expect(page.getByText("2 个", { exact: true })).toBeVisible();
    await expect(
      page.getByRole("button", { name: /周末红包.*进行中/ }),
    ).toBeVisible();
    await expect(
      page.getByText("林间 · 参与 1 / 3", { exact: false }),
    ).toBeVisible();

    await page.getByRole("searchbox", { name: "搜索红包" }).fill("周末");
    await expect
      .poll(() => queries.map((query) => query.get("q")))
      .toContain("周末");
    await page
      .getByRole("group", { name: "状态" })
      .getByRole("button", { name: "草稿" })
      .click();
    await expect(page).toHaveURL(/\/admin\/activities\?status=draft$/);
    await expect.poll(() => queries.at(-1)?.get("status")).toBe("draft");
    await page.getByRole("button", { name: "开奖异常" }).click();
    await expect(page).toHaveURL(/anomaly=draw/);
    await expect.poll(() => queries.at(-1)?.get("drawException")).toBe("1");

    await page.getByRole("button", { name: /周末红包/ }).click();
    const pane = page.getByRole("complementary", { name: "详情" });
    await expect(pane.getByText("口令 2 个 · 关闭首页领取")).toBeVisible();
    await expect(pane.getByText("1 笔 · 未确认 0 · 发放异常 0")).toBeVisible();
    // The chosen row is in the address: a reload keeps it open.
    await expect(page).toHaveURL(new RegExp(`id=${activityId}`));
    await page.reload();
    await expect(pane.getByText("口令 2 个 · 关闭首页领取")).toBeVisible();
    await pane.getByRole("button", { name: "看它的付款" }).click();
    await expect(page).toHaveURL(
      new RegExp(`/admin/payments\\?activity=${activityId}$`),
    );
    await expect(page.getByText("红包：周末红包")).toBeVisible();
    // So does the way back from its payments.
    await page.goBack();
    await expect(pane.getByText("口令 2 个 · 关闭首页领取")).toBeVisible();
  });

  test("下一批没读到：列表末尾可重试，不当作刷新失败", async ({ page }) => {
    await mockSession(page, admin);
    await page.route(
      (url) => url.pathname === "/api/admin/users",
      (route) =>
        new URL(route.request().url()).searchParams.has("cursor")
          ? route.fulfill({ status: 500, json: { error: {} } })
          : route.fulfill({
              json: {
                ...list(
                  [user("admin-1", "站长"), user(recipientId, "小满")],
                  3,
                ),
                nextCursor: `${Date.now()}:${recipientId}`,
              },
            }),
    );
    await openApp(page, "/admin/users");
    await expect(
      page.getByText("后续记录读取失败，可重试加载。"),
    ).toBeVisible();
    await expect(page.getByRole("button", { name: "重试加载" })).toBeVisible();
    await expect(page.getByText("刷新失败，当前内容已保留。")).toHaveCount(0);
  });
});
