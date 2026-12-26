import { expect, test } from "@playwright/test";
import type { AdminAuditEntry } from "../packages/contracts/src";
import { admin, answer, list } from "./support/admin";
import { mockSession, openApp } from "./support/app";

// 网站管理 · 操作记录 (redesign/07 §10) against a mocked admin API: by day,
// what each change moved from and to, a line opening what it changed, and
// 类型, 日期 and the search in the address.

const day = 86_400_000;
const activityId = "aaaaaaaa-1111-4222-8333-444444444444";
const judgeId = "bbbbbbbb-1111-4222-8333-444444444444";
const itemId = "cccccccc-1111-4222-8333-444444444444";
const targetId = "dddddddd-1111-4222-8333-444444444444";

/** Noon in Beijing, `back` days ago: never on the edge of a day. */
const noon = (back: number) => {
  const today = new Date(Date.now() + 8 * 3_600_000).toISOString().slice(0, 10);
  return Date.parse(`${today}T04:00:00Z`) - back * day;
};
/** "2026-12-05" of that day, and as the page says it. */
const dayOf = (back: number) => new Date(noon(back)).toISOString().slice(0, 10);

let made = 0;
const entry = (
  type: AdminAuditEntry["type"],
  back: number,
  more: Partial<AdminAuditEntry> = {},
): AdminAuditEntry => ({
  id: `change-${++made}`,
  type,
  actorUserId: admin.id,
  actorDisplayName: admin.displayName,
  actorAvatarUrl: null,
  previousVersion: 0,
  nextVersion: 0,
  before: {},
  after: {},
  createdAt: noon(back) - made * 1000,
  ...more,
});

const judge = { id: judgeId, name: "猜数字", reason: null, n: null };
const judgeSettings = {
  enabled: true,
  networkEnabled: false,
  dailyOpenLimit: 3,
  dailyDeployLimit: 10,
  monthlyLimit: 1000,
};

const entries = () => [
  entry("judge_settings", 0, {
    previousVersion: 2,
    nextVersion: 3,
    before: judgeSettings,
    after: { ...judgeSettings, networkEnabled: true, monthlyLimit: 2000 },
  }),
  entry("code_stop", 0, {
    id: activityId,
    activity: { id: activityId, title: "猜灯谜" },
  }),
  // The same 红包, its 附带网页 stopped too: both are kept on it, by its id.
  entry("page_stop", 0, {
    id: activityId,
    activity: { id: activityId, title: "猜灯谜" },
  }),
  entry("tip_stop", 1, {
    tipCard: {
      code: "ABC",
      name: "请我喝茶",
      ownerId: "owner-1",
      reason: "冒充别人收款",
    },
  }),
  entry("judge_square", 1, {
    judge: { ...judge, action: "take_down", reason: "抄袭" },
  }),
  entry("judge_square", 1, { judge: { ...judge, action: "move", n: 2 } }),
  entry("roadmap", 5, {
    roadmap: {
      id: itemId,
      openId: targetId,
      title: "深色模式",
      action: "merge",
      reason: "夜间模式",
    },
  }),
  entry("attempt_rate_limits", 5, {
    before: { homeIntervalSeconds: 8, activityIntervalSeconds: 3 },
    after: { homeIntervalSeconds: 5, activityIntervalSeconds: 3 },
    actorUserId: "another",
    actorDisplayName: "以前的站长",
  }),
];

test.describe("网站管理 · 操作记录", () => {
  test.beforeEach(async ({ page }) => {
    await mockSession(page, admin);
  });

  test("按天分组，每行说清从多少改成多少，点一行去到改的地方", async ({
    page,
  }) => {
    await answer(page, "audit", () => list(entries()));
    await openApp(page, "/admin/audit");
    const [, month, date] = dayOf(5).split("-").map(Number);
    await expect(page.getByRole("heading", { level: 2 })).toHaveText([
      "今天",
      "昨天",
      new RegExp(`${month}月${date}日$`),
    ]);
    // A line a setting, each with where it was and is.
    const settings = page.getByRole("link", { name: /判定器设置/ });
    await expect(settings.getByText("代码判定联网 关 → 开")).toBeVisible();
    await expect(
      settings.getByText("每月判定器上限 1000 份 → 2000 份"),
    ).toBeVisible();
    await expect(settings).toHaveAttribute(
      "href",
      "/admin/judge?part=settings",
    );
    for (const [text, href] of [
      ["停用代码判定红包「猜灯谜」", `/admin/activities?id=${activityId}`],
      ["停用红包「猜灯谜」的附带网页", `/admin/activities?id=${activityId}`],
      ["冒充别人收款", "/admin/users?id=owner-1"],
      ["撤下判定器「猜数字」", `/judges/${judgeId}`],
      ["判定器「猜数字」在精选里移到第 2 位", `/judges/${judgeId}`],
      // Merged since: the one it went into.
      ["「深色模式」标为「夜间模式」的重复", `/admin/roadmap?id=${targetId}`],
      ["首页 8 秒 → 5 秒", "/admin/settings?part=claim"],
    ] as const)
      await expect(
        page.getByRole("link").filter({ hasText: text }),
      ).toHaveAttribute("href", href);
    // One 站长: a name only when it was another account.
    await expect(page.getByText(`由 ${admin.displayName} 操作`)).toHaveCount(0);
    await expect(page.getByText("由 以前的站长 操作")).toHaveCount(1);
  });

  test("类型、日期和搜索都在地址里，刷新还在；一下切到一类，也能只看一两种", async ({
    page,
  }) => {
    const seen = await answer(page, "audit", () => list(entries()));
    await openApp(page, "/admin/audit");
    const groups = page.getByRole("group", { name: "看哪些操作" });
    await groups.getByRole("button", { name: "设置" }).click();
    await expect(page).toHaveURL(/\/admin\/audit\?type=settings$/);
    await expect.poll(() => seen.at(-1)?.get("type")).toBe("settings");

    await page.getByRole("button", { name: "筛选" }).click();
    const filters = page.getByRole("dialog", { name: "筛选操作记录" });
    // The whole of 设置 is on: two off leaves two.
    for (const kind of ["尝试间隔", "发放份数"])
      await filters.getByRole("button", { name: kind }).click();
    await expect
      .poll(() => seen.at(-1)?.get("type"))
      .toBe("balance_settings,judge_settings");
    await filters.getByLabel("开始日期").fill(dayOf(5));
    await filters.getByLabel("结束日期").fill(dayOf(1));
    // The days are Beijing's, both of them whole.
    await expect
      .poll(() => [seen.at(-1)?.get("from"), seen.at(-1)?.get("to")])
      .toEqual([
        String(Date.parse(`${dayOf(5)}T00:00:00+08:00`)),
        String(Date.parse(`${dayOf(1)}T00:00:00+08:00`) + day - 1),
      ]);
    await filters.getByRole("button", { name: "完成" }).click();
    await expect(page.getByText("🐟额设置、判定器设置")).toBeVisible();

    await page.getByRole("searchbox", { name: "搜索操作记录" }).fill("上限");
    await expect.poll(() => seen.at(-1)?.get("q")).toBe("上限");
    await page.reload();
    await expect(
      page.getByRole("searchbox", { name: "搜索操作记录" }),
    ).toHaveValue("上限");
    await expect
      .poll(() => Object.fromEntries(seen.at(-1) ?? []))
      .toMatchObject({ q: "上限", type: "balance_settings,judge_settings" });
    // Each tag comes off on its own.
    await page.getByRole("button", { name: "清除这个筛选" }).first().click();
    await expect(page).not.toHaveURL(/type=/);
    await expect(page).toHaveURL(/from=/);
  });

  test("手机上一行也不横向溢出，什么都没有时说清楚", async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    let empty = false;
    await answer(page, "audit", () => list(empty ? [] : entries()));
    await openApp(page, "/admin/audit");
    await expect(page.getByText("代码判定联网 关 → 开")).toBeVisible();
    expect(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= window.innerWidth,
      ),
    ).toBe(true);
    empty = true;
    await page
      .getByRole("group", { name: "看哪些操作" })
      .getByRole("button", { name: "施工" })
      .click();
    await expect(page.getByText("没有符合条件的记录")).toBeVisible();
  });
});
