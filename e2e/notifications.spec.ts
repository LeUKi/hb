import { expect, test } from "@playwright/test";
import {
  NOTICE_CATEGORIES,
  type NoticeCategory,
  type NoticeSettingsView,
} from "../packages/contracts/src";
import { mockSession, openApp, viewer } from "./support/app";

// 私信通知's settings page (docs/notification-design.md §4).

test("私信通知：领红包组里有“奖励自动转入🐟额”，关掉后发给服务器", async ({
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
  const claim = page.locator("section", {
    has: page.getByRole("heading", { name: "领红包" }),
  });
  // After 领到的奖励发放失败, which names the other way a 转入 can end.
  await expect(claim.getByRole("switch")).toHaveCount(3);
  await expect(
    claim.getByRole("switch", { name: "领到的奖励发放失败" }),
  ).toHaveAccessibleDescription(/；或者系统未能把这份奖励转入你的🐟额。$/);
  const converted = claim.getByRole("switch", { name: "奖励自动转入🐟额" });
  await expect(converted).toHaveAttribute("aria-checked", "true");
  await expect(converted).toHaveAccessibleDescription(
    "你没有 LINUX DO Credit 账户，在期限内没有选择，或者重新发送后仍未找到账户时，系统把领到的奖励自动转入了🐟额。",
  );
  await converted.click();
  await expect(converted).toHaveAttribute("aria-checked", "false");
  expect(sent).toEqual([{ category: "claim_converted", enabled: false }]);
});
