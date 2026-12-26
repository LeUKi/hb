import { expect, test } from "@playwright/test";
import {
  type MiniSettings,
  NOTICE_CATEGORIES,
  type NoticeCategory,
  type NoticeSettingsView,
  type UpdateMiniSettingsInput,
} from "../packages/contracts/src";
import { mockSession, openApp, viewer } from "./support/app";

// 私信通知's settings page (docs/notification-design.md §4).

test("私信通知：关掉“领到的奖励发放失败”后发给服务器，还能看到小程序通知剩几条", async ({
  page,
}) => {
  await mockSession(page, viewer);
  const switches = Object.fromEntries(
    NOTICE_CATEGORIES.map((category) => [category, true]),
  ) as Record<NoticeCategory, boolean>;
  const view = (): NoticeSettingsView => ({
    availability: "ok",
    switches,
    groups: { judge: false, points: false },
    recent: [],
    mini: { ready: 2, soonest: Date.now() + 86_400_000 },
  });
  const sent: { category: string; enabled: boolean }[] = [];
  await page.route("**/api/me/notifications**", (route) =>
    route.fulfill({ json: view() }),
  );
  await page.route("**/api/me/notifications/*", (route) => {
    const category = new URL(route.request().url()).pathname
      .split("/")
      .at(-1) as NoticeCategory;
    const { enabled } = route.request().postDataJSON() as { enabled: boolean };
    sent.push({ category, enabled });
    switches[category] = enabled;
    return route.fulfill({ json: view() });
  });
  await openApp(page, "/notifications");
  await expect(page.getByText("小程序通知还能收 2 条")).toBeVisible();
  const claim = page.locator("section", {
    has: page.getByRole("heading", { name: "领红包" }),
  });
  await expect(claim.getByRole("switch")).toHaveCount(2);
  const failed = claim.getByRole("switch", { name: "领到的奖励发放失败" });
  await expect(failed).toHaveAttribute("aria-checked", "true");
  await expect(failed).toHaveAccessibleDescription(
    /；或者系统未能把这份奖励转入你的🐟额；或者 Credit 站拒绝了这笔付款。$/,
  );
  await failed.click();
  await expect(failed).toHaveAttribute("aria-checked", "false");
  expect(sent).toEqual([{ category: "payout_failed", enabled: false }]);
});

test("红包广场：设好提醒后问要不要改用小程序通知，“不用了”之后不再问", async ({
  page,
}) => {
  await mockSession(page, viewer);
  await page.route("**/api/discovery/activities?**", (route) =>
    route.fulfill({ json: { total: 0, items: [], nextCursor: null } }),
  );
  let watching = false;
  await page.route("**/api/square/watch", (route) => {
    if (route.request().method() === "PUT")
      watching = (route.request().postDataJSON() as { watching: boolean })
        .watching;
    return route.fulfill({
      json: {
        squareWatch: { watching },
        waiting: watching ? 1 : 0,
        ...(watching ? { miniOffer: true } : {}),
      },
    });
  });
  await openApp(page, "/square");
  const ask = page.getByRole("button", { name: "下一个红包开放时提醒我" });
  await ask.click();
  const dialog = page.getByRole("dialog", {
    name: "提醒设好了，要不要改用小程序通知",
  });
  await expect(dialog).toBeVisible();
  await dialog.getByRole("button", { name: "不用了" }).click();
  await expect(dialog).toBeHidden();
  // The reminder itself stays; set again, it is not asked again.
  await page.getByRole("button", { name: "取消", exact: true }).click();
  await ask.click();
  await expect(page.getByText("已设提醒")).toBeVisible();
  await expect(dialog).toBeHidden();
});

test("社区小程序的设置：公告没填好会说明；别处刚改过时，没动过的跟着最新的，自己改的还在", async ({
  page,
}) => {
  await page.route("**/api/admin/**", (route) =>
    route.fulfill({ status: 404, json: { error: {} } }),
  );
  await mockSession(page, { ...viewer, isAdmin: true });
  await page.route("**/api/admin/rate-limits", (route) =>
    route.fulfill({
      json: {
        config: {
          version: 1,
          homeIntervalSeconds: 5,
          activityIntervalSeconds: 2,
          updatedAt: Date.now(),
          updatedByUserId: null,
        },
        recentChanges: [],
      },
    }),
  );
  const entry = (id: string, text: string) => ({
    id,
    places: ["home" as const],
    text,
    label: "",
    to: "",
    maxVersion: null,
    on: true,
  });
  let settings: MiniSettings = {
    version: 4,
    noticesOn: true,
    kinds: { opening: true, draw: true, square: true },
    sendOn: false,
    board: [entry("a", "第一条")],
    updatedAt: new Date().toISOString(),
  };
  await page.route("**/api/admin/mini", (route) => {
    if (route.request().method() === "PATCH") {
      const { expectedVersion, ...next } = route
        .request()
        .postDataJSON() as UpdateMiniSettingsInput;
      if (expectedVersion !== settings.version)
        return route.fulfill({
          status: 409,
          json: { error: { code: "MINI_SETTINGS_CHANGED", message: "" } },
        });
      settings = { ...settings, ...next, version: settings.version + 1 };
    }
    return route.fulfill({ json: { settings } });
  });
  await openApp(page, "/admin/settings?part=mini");
  const all = page.getByRole("switch", { name: "开放小程序通知" });
  await expect(all).toHaveAttribute("aria-checked", "true");
  const section = page.locator("section", {
    has: page.getByRole("heading", { name: "社区小程序" }),
  });
  await section.getByRole("button", { name: "加一条公告" }).click();
  const save = section.getByRole("button", { name: "保存设置" });
  await save.click();
  await expect(section.getByText("第 2 条公告还没填好。")).toBeVisible();
  const second = section.getByLabel("内容").nth(1);
  await expect(second).toBeFocused();
  await second.fill("第二条");
  // Meanwhile, elsewhere: all of it turned off, and another 公告.
  settings = {
    ...settings,
    version: 5,
    noticesOn: false,
    board: [...settings.board, entry("b", "别处加的")],
  };
  await save.click();
  await expect(section.getByText("这里刚在别处改过。")).toBeVisible();
  await expect(all).toHaveAttribute("aria-checked", "false");
  await save.click();
  await expect(section.getByText("已保存，马上生效")).toBeVisible();
  expect(settings.noticesOn).toBe(false);
  expect(settings.board.map(({ text }) => text)).toEqual([
    "第一条",
    "别处加的",
    "第二条",
  ]);

  // Another change is one of its own, 在小程序里发红包 like the rest.
  await section.getByRole("switch", { name: "开放在小程序里发红包" }).click();
  await expect(section.getByText("开放在小程序里发红包 关 → 开")).toBeVisible();
  await save.click();
  await expect(section.getByText("已保存，马上生效")).toBeVisible();
  expect(settings.sendOn).toBe(true);
});
