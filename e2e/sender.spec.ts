import { expect, type Page, test } from "@playwright/test";
import {
  type ActivityStatistics,
  emptyActivityInput,
  encodeActivityEmoji,
  type ManagedActivity,
  type PublicActivity,
} from "../packages/contracts/src";
import { type MockUser, mockSession, openApp, viewer } from "./support/app";

// The sender's own pages under a 红包 (migration phase 3): who may open
// them, and 📊 尝试统计.

const id = "88888888-9999-4aaa-8bbb-cccccccccccc";
const code = encodeActivityEmoji(id);
const author: MockUser = {
  id: "author-e2e",
  username: "author",
  displayName: "小满",
  avatarUrl: null,
  isAdmin: false,
};
const openedAt = new Date(Date.now() - 3_600_000).toISOString();

function publicActivity(): PublicActivity {
  return {
    id,
    title: "周末红包",
    rewardType: "ldc",
    participationMode: "password",
    status: "active",
    author: {
      id: author.id,
      username: author.username,
      displayName: author.displayName,
      avatarUrl: null,
    },
    forceDedicated: true,
    topicUrl: null,
    openedAt,
    deadlineAt: new Date(Date.now() + 3_600_000).toISOString(),
    quantity: { mode: "exact", total: 3, claimed: 1, remaining: 2 },
    beforeInfo: "",
  };
}

async function mockActivity(page: Page) {
  await page.route(`**/api/activities/${id}`, (route) =>
    route.fulfill({ json: { activity: publicActivity() } }),
  );
  await page.route(`**/api/me/activities/${id}`, (route) =>
    route.fulfill({
      json: {
        activity: {
          id,
          title: "周末红包",
          rewardType: "ldc",
          participationMode: "password",
          forceDedicated: true,
          status: "active",
          version: 2,
          createdAt: openedAt,
          openedAt,
          deadlineAt: publicActivity().deadlineAt,
          topicUrl: null,
          totalCount: 3,
          claimedCount: 1,
          author: publicActivity().author,
          config: {
            ...emptyActivityInput(),
            title: "周末红包",
            forceDedicated: true,
            passwords: ["周末口令2026", "公共口令2026"],
            merchantId: "55555555-6666-4777-8888-999999999999",
            money: { mode: "fixed", totalAmount: "0.30", count: 3 },
          },
        } satisfies ManagedActivity,
      },
    }),
  );
  await page.route(`**/api/me/activities/${id}/statistics**`, (route) =>
    route.fulfill({
      json: {
        totalAttempts: 4,
        uniqueUsers: 2,
        matchedAttempts: 1,
        successfulClaims: 1,
        items: [
          {
            password: "猜猜看口令2026",
            attempts: 3,
            uniqueUsers: 2,
            matchedAttempts: 0,
            matchedUsers: 0,
            unmatchedAttempts: 3,
            successfulClaims: 0,
          },
          {
            password: "周末口令2026",
            attempts: 1,
            uniqueUsers: 1,
            matchedAttempts: 1,
            matchedUsers: 1,
            unmatchedAttempts: 0,
            successfulClaims: 1,
          },
        ],
        validPasswords: [
          { password: "周末口令2026", successfulClaims: 1, registrations: 0 },
          { password: "公共口令2026", successfulClaims: 0, registrations: 0 },
        ],
        nextCursor: null,
      } satisfies ActivityStatistics,
    }),
  );
}

test.describe("红包作者的页面", () => {
  test("别人打开：只有红包作者能看", async ({ page }) => {
    await mockSession(page, viewer);
    await mockActivity(page);
    await openApp(page, `/🧧/${code}/📊`);
    await expect(
      page.getByText("只有发这个红包的人能打开这一页。"),
    ).toBeVisible();
    await expect(page.getByRole("button", { name: "回到红包" })).toBeVisible();
  });

  test("尝试统计：合计、每个口令和提交的内容", async ({ page }) => {
    await mockSession(page, author);
    await mockActivity(page);
    await openApp(page, `/🧧/${code}/📊`);
    await expect(page).toHaveTitle("尝试统计 · 周末红包 · lafish的红包站");
    await expect(page.getByText("4 次", { exact: true })).toBeVisible();
    await expect(page.getByText("25%")).toBeVisible();
    // How often stands on the bar's line, once; what came of it above it.
    await expect(page.getByText("3 次 · 2 人")).toBeVisible();
    await expect(page.getByText("1 次 · 1 人")).toBeVisible();
    await expect(page.getByText("领取 1 人")).toBeVisible();
    await expect(page.getByText("是口令", { exact: true })).toBeVisible();
    // Two texts: nothing to filter.
    await expect(page.getByRole("button", { name: "不是口令" })).toHaveCount(0);
  });

  test("尝试统计：口令多时领过的在前，先列 5 个；手机上长口令换行，份数不出面板", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await mockSession(page, author);
    await mockActivity(page);
    const long = "口令藏在帖子一楼最后一句话里面的那几个字";
    const used: Record<number, number> = { 0: 0, 7: 3, 20: 12 };
    const answer = {
      totalAttempts: 40_000,
      uniqueUsers: 900,
      matchedAttempts: 15,
      successfulClaims: 15,
      items: [],
      validPasswords: Array.from({ length: 32 }, (_, index) => ({
        password: `${long}${index}`,
        successfulClaims: used[index] ?? 0,
        registrations: 0,
      })),
      nextCursor: null,
    } satisfies ActivityStatistics;
    await page.route(`**/api/me/activities/${id}/statistics**`, (route) =>
      route.fulfill({ json: answer }),
    );
    await openApp(page, `/🧧/${code}/📊`);
    await expect(page.getByText("不到 1%")).toBeVisible();
    await expect(page.getByText("32 个口令里有 2 个领过。")).toBeVisible();
    const rows = page.getByRole("listitem").filter({ hasText: long });
    await expect(rows).toHaveCount(5);
    await expect(rows.nth(0)).toHaveText(`${long}2012 份`);
    await expect(rows.nth(1)).toHaveText(`${long}73 份`);
    await expect(rows.nth(2)).toHaveText(`${long}00 份`);
    const panel = await rows.first().locator("..").boundingBox();
    for (const count of await rows.getByText(/^\d+ 份$/).all()) {
      const box = await count.boundingBox();
      expect((box?.x ?? 0) + (box?.width ?? 0)).toBeLessThanOrEqual(
        (panel?.x ?? 0) + (panel?.width ?? 0) + 0.5,
      );
    }
    // Read again by 刷新 only are the rows put in order anew.
    answer.validPasswords[3] = {
      password: `${long}3`,
      successfulClaims: 40,
      registrations: 0,
    };
    await page.getByRole("button", { name: "刷新" }).click();
    await expect(rows.nth(0)).toHaveText(`${long}340 份`);
    await page.getByRole("button", { name: "展开全部 32 个" }).click();
    await expect(rows).toHaveCount(32);
    await page.getByRole("button", { name: "收起" }).click();
    await expect(rows).toHaveCount(5);
  });

  test("尝试统计：只看是口令或不是口令的，记在地址里；没有就说换个筛选", async ({
    page,
  }) => {
    await mockSession(page, author);
    await mockActivity(page);
    const row = (password: string, hit: boolean) => ({
      password,
      attempts: 4,
      uniqueUsers: 3,
      matchedAttempts: hit ? 1 : 0,
      matchedUsers: hit ? 1 : 0,
      unmatchedAttempts: hit ? 3 : 4,
      successfulClaims: hit ? 1 : 0,
    });
    const asked: (string | null)[] = [];
    await page.route(`**/api/me/activities/${id}/statistics**`, (route) => {
      const filter = new URL(route.request().url()).searchParams.get("filter");
      asked.push(filter);
      return route.fulfill({
        json: {
          totalAttempts: 90,
          uniqueUsers: 9,
          matchedAttempts: 1,
          successfulClaims: 1,
          items:
            filter === "hit"
              ? [row("周末口令2026", true)]
              : filter === "miss"
                ? []
                : Array.from({ length: 20 }, (_, index) =>
                    row(`猜测${index}`, false),
                  ),
          validPasswords: [],
          nextCursor: null,
        } satisfies ActivityStatistics,
      });
    });
    await openApp(page, `/🧧/${code}/📊`);
    const rows = page.getByRole("listitem").filter({ hasText: "次 ·" });
    await expect(rows).toHaveCount(20);
    await page.getByRole("button", { name: "是口令", exact: true }).click();
    await expect(rows).toHaveCount(1);
    await expect(page.getByText("其中 3 次是在它成为口令之前")).toBeVisible();
    expect(new URL(page.url()).searchParams.get("filter")).toBe("hit");
    await page.reload();
    await expect(rows).toHaveCount(1);
    await page.getByRole("button", { name: "不是口令", exact: true }).click();
    await expect(page.getByText("换个筛选看看。")).toBeVisible();
    expect(asked).toEqual([null, "hit", "hit", "miss"]);
  });

  test("尝试统计：换筛选时筛选一直在、焦点不丢，读到之前不把旧的结果说成新的", async ({
    page,
  }) => {
    await mockSession(page, author);
    await mockActivity(page);
    let answer = () => {};
    const all = new Promise<void>((resolve) => {
      answer = resolve;
    });
    await page.route(
      `**/api/me/activities/${id}/statistics**`,
      async (route) => {
        const hit = route.request().url().includes("filter=hit");
        if (!hit) await all;
        return route.fulfill({
          json: {
            totalAttempts: 8,
            uniqueUsers: 2,
            matchedAttempts: 0,
            successfulClaims: 0,
            items: hit
              ? []
              : ["猜测一", "猜测二"].map((password) => ({
                  password,
                  attempts: 4,
                  uniqueUsers: 2,
                  matchedAttempts: 0,
                  matchedUsers: 0,
                  unmatchedAttempts: 4,
                  successfulClaims: 0,
                })),
            validPasswords: [],
            nextCursor: null,
          } satisfies ActivityStatistics,
        });
      },
    );
    await openApp(page, `/🧧/${code}/📊?filter=hit`);
    await expect(page.getByText("还没有人猜中")).toBeVisible();
    const choice = page.getByRole("button", { name: "全部", exact: true });
    await choice.focus();
    await page.keyboard.press("Enter");
    await expect(choice).toHaveAttribute("aria-pressed", "true");
    // Still the old answer, dimmed: what was asked before, not now.
    await expect(page.getByText("还没有人猜中")).toBeVisible();
    await expect(page.getByText("还没有人提交口令")).toHaveCount(0);
    answer();
    await expect(page.getByText("猜测一")).toBeVisible();
    await expect(choice).toBeFocused();
  });
});
