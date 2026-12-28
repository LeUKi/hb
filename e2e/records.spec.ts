import { expect, type Locator, type Page, test } from "@playwright/test";
import {
  type AccountHistorySummary,
  type ActivityList,
  type ActivitySummary,
  type DiscoveryCard,
  type DiscoveryList,
  encodeActivityEmoji,
  type Merchant,
  type MerchantList,
  type ParticipationList,
} from "../packages/contracts/src";
import {
  expectPath,
  identityButton,
  mockSession,
  openApp,
  viewer,
} from "./support/app";

// 红包广场, 红包记录 and 账号资料 (migration phase 3) against a mocked API.

const hour = 3_600_000;
const author = {
  id: "author-e2e",
  username: "author",
  displayName: "小满",
  avatarUrl: null,
};

function card(id: string, title: string, extra: Partial<DiscoveryCard> = {}) {
  return {
    id,
    title,
    rewardType: "ldc",
    participationMode: "password",
    status: "active",
    author,
    forceDedicated: false,
    topicUrl: null,
    openedAt: new Date(Date.now() - hour).toISOString(),
    deadlineAt: new Date(Date.now() + hour).toISOString(),
    quantity: { mode: "exact", total: 5, claimed: 2, remaining: 3 },
    reward: {
      mode: "fixed",
      totalAmount: "0.50",
      unitAmount: "0.10",
      count: 5,
    },
    myClaim: null,
    ...extra,
  } satisfies DiscoveryCard;
}

const summary: AccountHistorySummary = {
  initiatedCount: 3,
  participatedCount: 2,
  sentAmount: "11.00",
  receivedAmount: "3.54",
  pendingAmount: "3.00",
  pendingCount: 2,
};

function sent(
  id: string,
  title: string,
  extra: Partial<ActivitySummary> = {},
): ActivitySummary {
  return {
    id,
    title,
    rewardType: "ldc",
    participationMode: "password",
    forceDedicated: false,
    status: "active",
    version: 2,
    createdAt: new Date(Date.now() - 2 * hour).toISOString(),
    openedAt: new Date(Date.now() - 2 * hour).toISOString(),
    deadlineAt: new Date(Date.now() + hour).toISOString(),
    topicUrl: null,
    totalCount: 3,
    claimedCount: 1,
    reward: {
      mode: "fixed",
      totalAmount: "0.30",
      unitAmount: "0.10",
      count: 3,
    },
    ...extra,
  };
}

/** Tomorrow at 20:00, on this device. */
function tomorrowAt20() {
  const at = new Date();
  at.setDate(at.getDate() + 1);
  at.setHours(20, 0, 0, 0);
  return at;
}

const statusCounts = { all: 3, draft: 1, active: 1, ended: 0, archived: 1 };

/** Answers the account's lists; records the status filters asked for. */
async function mockHistory(page: Page) {
  const statuses: string[] = [];
  await page.route("**/api/me/history-summary", (route) =>
    route.fulfill({ json: summary }),
  );
  await page.route("**/api/me/activities?**", (route) => {
    const status = new URL(route.request().url()).searchParams.get("status");
    statuses.push(status ?? "");
    const items =
      status === "finished"
        ? [
            sent("33333333-3333-4333-8333-333333333333", "旧红包", {
              status: "archived",
              deadlineAt: new Date(Date.now() - 100 * hour).toISOString(),
            }),
          ]
        : [
            sent("11111111-1111-4111-8111-111111111111", "周末红包"),
            // 代码判定, protocol 5: a pool (totalCount in 分), no shares.
            sent("66666666-6666-4666-8666-666666666666", "猜数字", {
              participationMode: "code",
              totalCount: 2000,
              claimedCount: 8,
              poolLeft: "12.00",
              reward: { mode: "code", totalAmount: "20.00" },
            }),
            sent("22222222-2222-4222-8222-222222222222", "还在写的", {
              status: "draft",
              openedAt: null,
              claimedCount: 0,
            }),
            // 定时开放: one timed, and one whose timing did not open it.
            sent("44444444-4444-4444-8444-444444444444", "明晚的红包", {
              status: "draft",
              openedAt: null,
              claimedCount: 0,
              scheduledOpenAt: tomorrowAt20().toISOString(),
            }),
            sent("55555555-5555-4555-8555-555555555555", "没开成的", {
              status: "draft",
              openedAt: null,
              claimedCount: 0,
              scheduleFailure: {
                at: new Date().toISOString(),
                reason: "🐟额可用不够",
              },
            }),
          ];
    return route.fulfill({
      json: {
        items,
        nextCursor: null,
        total: items.length,
        statusCounts,
      } satisfies ActivityList,
    });
  });
  await page.route("**/api/me/participations?**", (route) => {
    const search = new URL(route.request().url()).searchParams;
    statuses.push(
      `joined:${search.get("payout") ?? search.get("status") ?? ""}`,
    );
    // All paid by the time 还没到账 is asked for.
    if (search.get("payout"))
      return route.fulfill({
        json: {
          items: [],
          nextCursor: null,
          total: 0,
          statusCounts: { ...statusCounts, all: 4, draft: 0 },
        } satisfies ParticipationList,
      });
    return route.fulfill({
      json: {
        items: [
          {
            kind: "claim",
            claim: {
              id: "claim-1",
              activity: {
                id: "44444444-4444-4444-8444-444444444444",
                title: "读书会红包",
                status: "active",
                author,
              },
              rewardType: "ldc",
              claimedAt: new Date(Date.now() - hour).toISOString(),
              sourcePassword: "读书口令2026",
              amount: "3.54",
              payment: {
                id: "payment-1",
                mode: "real",
                status: "confirmed",
                reason: null,
                confirmedAt: new Date().toISOString(),
              },
            },
          },
          {
            kind: "claim",
            claim: {
              id: "claim-2",
              activity: {
                id: "66666666-6666-4666-8666-666666666666",
                title: "上周的红包",
                status: "ended",
                author,
              },
              rewardType: "ldc",
              claimedAt: new Date(Date.now() - 3 * hour).toISOString(),
              sourcePassword: "上周口令2026",
              amount: "1.00",
              payment: {
                id: "payment-2",
                mode: "real",
                status: "pending",
                reason: null,
                confirmedAt: null,
              },
            },
          },
          {
            kind: "registration",
            registration: {
              id: "registration-1",
              activity: {
                id: "55555555-5555-4555-8555-555555555555",
                title: "限时开奖",
                status: "active",
                author,
              },
              registeredAt: new Date(Date.now() - 2 * hour).toISOString(),
              status: "registered",
              drawAt: tomorrowAt20().toISOString(),
              claim: null,
            },
          },
          {
            kind: "claim",
            claim: {
              id: "claim-3",
              activity: {
                id: "77777777-7777-4777-8777-777777777777",
                title: "商户没钱了",
                status: "active",
                author,
              },
              rewardType: "ldc",
              claimedAt: new Date(Date.now() - 4 * hour).toISOString(),
              amount: "2.00",
              payment: {
                id: "payment-3",
                mode: "real",
                status: "waiting",
                reason: "funds",
                confirmedAt: null,
                fundsStopAt: tomorrowAt20().toISOString(),
              },
            },
          },
        ],
        nextCursor: null,
        total: 4,
        statusCounts: { ...statusCounts, all: 4, draft: 0 },
      } satisfies ParticipationList,
    });
  });
  return statuses;
}

test.describe("红包广场", () => {
  test("游客按状态浏览，计数各自来自服务端", async ({ page }) => {
    await mockSession(page, null);
    await page.route("**/api/discovery/activities?**", (route) => {
      const status = new URL(route.request().url()).searchParams.get("status");
      const items =
        status === "ended"
          ? [
              card("66666666-6666-4666-8666-666666666666", "已经领完", {
                status: "ended",
                quantity: { mode: "exact", total: 5, claimed: 5, remaining: 0 },
              }),
            ]
          : status === "active"
            ? [
                card("77777777-7777-4777-8777-777777777777", "周末红包", {
                  forceDedicated: true,
                  topicUrl: "https://linux.do/t/3033290/12",
                  page: {
                    url: "https://puzzle.example.com/today",
                    host: "puzzle.example.com",
                  },
                }),
              ]
            : [
                card("77777777-7777-4777-8777-777777777777", "周末红包", {
                  forceDedicated: true,
                  topicUrl: "https://linux.do/t/3033290/12",
                  page: {
                    url: "https://puzzle.example.com/today",
                    host: "puzzle.example.com",
                  },
                }),
                card("66666666-6666-4666-8666-666666666666", "已经领完", {
                  status: "ended",
                  quantity: {
                    mode: "exact",
                    total: 5,
                    claimed: 5,
                    remaining: 0,
                  },
                }),
              ];
      return route.fulfill({
        json: {
          items,
          nextCursor: null,
          total: items.length,
        } satisfies DiscoveryList,
      });
    });
    await openApp(page, "/square");
    await expect(page.getByRole("heading", { name: "红包广场" })).toBeVisible();
    const filter = page.getByRole("group", { name: "筛选" });
    await expect(
      filter.getByRole("button", { name: /进行中\s*1/ }),
    ).toBeVisible();
    await expect(
      filter.getByRole("button", { name: /全部\s*2/ }),
    ).toBeVisible();
    // 全部 by default: the running one and the recently ended one; one
    // with 首页领取 off says so, as it is entered from here.
    await expect(page.getByRole("button", { name: /周末红包/ })).toContainText(
      "关闭首页领取",
    );
    await expect(
      page.getByRole("button", { name: /已经领完/ }),
    ).not.toContainText("关闭首页领取");
    // One linked to a post says where it comes from, LINUX DO's logo
    // before it.
    const post = page
      .getByRole("button", { name: /周末红包/ })
      .getByText("来自帖子", { exact: true });
    await expect(post).toBeVisible();
    await expect(post.locator("svg.linux-do-mark")).toHaveCount(1);
    await expect(
      page.getByRole("button", { name: /已经领完/ }),
    ).not.toContainText("来自帖子");
    // One with a 附带网页 says so, its globe before it (the page opens on
    // the 红包 page: the card is one button).
    const attached = page
      .getByRole("button", { name: /周末红包/ })
      .getByText("附带网页", { exact: true });
    await expect(attached).toBeVisible();
    await expect(attached.locator("svg.lucide-globe")).toHaveCount(1);
    await expect(
      page.getByRole("button", { name: /已经领完/ }),
    ).not.toContainText("附带网页");
    await expect(page.getByRole("button", { name: /已经领完/ })).toBeVisible();
    await filter.getByRole("button", { name: /最近结束/ }).click();
    await expect(page).toHaveURL(/\/square\?filter=ended$/);
    const ended = page.getByRole("button", { name: /已经领完/ });
    await expect(ended).toContainText("已领完");
    await ended.click();
    await expectPath(
      page,
      `/🧧/${encodeActivityEmoji("66666666-6666-4666-8666-666666666666")}`,
    );
  });

  test("手机上筛选单独一行，四项放不下时在自己里面横着滚，页面不变宽", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 320, height: 760 });
    await mockSession(page, null);
    await page.route("**/api/discovery/activities?**", (route) =>
      route.fulfill({
        json: {
          items: [],
          nextCursor: null,
          total: 1234,
        },
      }),
    );
    await openApp(page, "/square");
    const filter = page.getByRole("group", { name: "筛选" });
    await expect(filter).toBeVisible();
    const box = await filter.boundingBox();
    expect(box && box.x + box.width).toBeLessThanOrEqual(320);
    // Under the title, not beside it, and nothing wider than the window.
    const title = await page
      .getByRole("heading", { name: "红包广场" })
      .boundingBox();
    expect(box && title && box.y > title.y + title.height).toBe(true);
    expect(
      await page.evaluate(() =>
        [...document.querySelectorAll("main, main *")].every(
          (element) =>
            element.getBoundingClientRect().right <= innerWidth + 1 ||
            element.closest("[aria-label=筛选]") !== null,
        ),
      ),
    ).toBe(true);
  });
  test("即将开放：加入广场的定时红包单独一栏，卡片写几点开放；空着时这样写", async ({
    page,
  }) => {
    await mockSession(page, null);
    let upcoming = [
      card("88888888-8888-4888-8888-888888888888", "明晚的红包", {
        status: "draft",
        openedAt: null,
        deadlineAt: null,
        scheduledOpenAt: tomorrowAt20().toISOString(),
      }),
    ];
    const asked: string[] = [];
    await page.route("**/api/discovery/activities?**", (route) => {
      const status = new URL(route.request().url()).searchParams.get("status");
      asked.push(status ?? "");
      const items =
        status === "upcoming"
          ? upcoming
          : [card("77777777-7777-4777-8777-777777777777", "周末红包")];
      return route.fulfill({
        json: {
          items,
          nextCursor: null,
          total: items.length,
        } satisfies DiscoveryList,
      });
    });
    await openApp(page, "/square");
    const filter = page.getByRole("group", { name: "筛选" });
    // 全部 / 即将开放 / 进行中 / 最近结束, in that order.
    await expect(filter.getByRole("button")).toHaveText([
      /全部/,
      /即将开放/,
      /进行中/,
      /最近结束/,
    ]);
    await expect(
      filter.getByRole("button", { name: /即将开放\s*1/ }),
    ).toBeVisible();
    // 全部 is the opened ones.
    await expect(page.getByRole("button", { name: /明晚的红包/ })).toHaveCount(
      0,
    );
    await filter.getByRole("button", { name: /即将开放/ }).click();
    await expect(page).toHaveURL(/\/square\?filter=upcoming$/);
    const timed = page.getByRole("button", { name: /明晚的红包/ });
    await expect(timed).toContainText("即将开放");
    await expect(timed).toContainText("明天 20:00 开放");
    expect(asked).toContain("upcoming");
    // Nothing timed: said so.
    upcoming = [];
    await page.reload();
    await expect(page.getByText("现在没有即将开放的红包")).toBeVisible();
  });
});

test.describe("红包记录", () => {
  test("顶栏里的入口：发红包右边、头像左边，只有图标", async ({ page }) => {
    await mockSession(page, viewer);
    await mockHistory(page);
    await openApp(page);
    const bar = page.getByRole("banner");
    const create = bar.getByRole("link", { name: "发红包" });
    const records = bar.getByRole("link", { name: "红包记录" });
    await expect(records).toHaveAttribute("href", "/history");
    await expect(records).toHaveText("");
    const x = async (locator: typeof records) =>
      (await locator.boundingBox())?.x ?? Number.NaN;
    expect(await x(create)).toBeLessThan(await x(records));
    expect(await x(records)).toBeLessThan(await x(identityButton(page)));
    await records.click();
    await expectPath(page, "/history");
    await expect(records).toHaveAttribute("aria-current", "page");
  });

  test("我发的：合计、状态筛选（已结束写怎么结束的）和行", async ({ page }) => {
    await mockSession(page, viewer);
    const statuses = await mockHistory(page);
    await openApp(page, "/history");
    // What each adds up is explained where it stands.
    const totals = page.locator("main header");
    await expect(totals).toContainText(/发出.* 11\.00 LDC · 领到.* 3\.54 LDC/);
    await expect(
      totals.getByRole("button", { name: "领到" }),
    ).toHaveAccessibleDescription(/^你领取和中奖的合计/);
    await expect(page.getByText("还没开放，拿到链接的人能看到")).toBeVisible();
    // 代码判定 with a pool: how many people got something, and what is
    // left (the 奖池 named just before).
    const code = page.getByRole("listitem").filter({ hasText: "猜数字" });
    await expect(code).toContainText("代码判定 · 20.00 LDC 奖池 · 已领 8 人");
    await expect(code).toContainText("还剩 12.00 LDC");
    // 定时开放: 待开放 and when; one that did not open says why.
    const timed = page.getByRole("listitem").filter({ hasText: "明晚的红包" });
    await expect(timed).toContainText("待开放");
    await expect(timed).toContainText("明天 20:00 开放");
    const failed = page.getByRole("listitem").filter({ hasText: "没开成的" });
    await expect(failed).toContainText("定时开放没有成功");
    await expect(
      failed.getByText("🐟额可用不够", { exact: true }),
    ).toBeVisible();
    // Each opened 红包 has its 名单 (opened in place); a draft has nobody yet.
    await expect(
      page.getByRole("button", { name: "名单「周末红包」" }),
    ).toHaveAttribute("aria-haspopup", "dialog");
    await expect(
      page.getByRole("button", { name: "名单「还在写的」" }),
    ).toHaveCount(0);
    const filter = page.getByRole("group", { name: "状态筛选" });
    await expect(
      filter.getByRole("button", { name: /已结束\s*1/ }),
    ).toBeVisible();
    await filter.getByRole("button", { name: /已结束/ }).click();
    await expect(page.getByText("旧红包")).toBeVisible();
    // However long ago, how it ended (07 §3), not 已归档.
    await expect(page.getByText("已过期")).toBeVisible();
    expect(statuses).toContain("finished");
    await expect(page).toHaveURL(/filter=ended/);
  });

  test("我发的：暂停和没到账的付款写在行里，图标上下对齐，手机上最后一行放得下", async ({
    page,
  }) => {
    await mockSession(page, viewer);
    await mockHistory(page);
    const row = (n: number, title: string, extra: Partial<ActivitySummary>) =>
      sent(`${n}0000000-1111-4111-8111-111111111111`, title, {
        totalCount: 1000,
        claimedCount: 999,
        ...extra,
      });
    const items = [
      row(1, "口令直发", { openPayments: 3 }),
      row(2, "口令鱼额", { funding: "balance" }),
      row(3, "直接直发", {
        participationMode: "direct",
        fundsPaused: { stopAt: tomorrowAt20().toISOString() },
      }),
      row(4, "直接鱼额", {
        participationMode: "direct",
        funding: "balance",
        claimsPaused: "judge",
      }),
      row(5, "奖池很大", {
        participationMode: "code",
        totalCount: 200_000,
        claimedCount: 8,
        poolLeft: "1888.88",
        reward: { mode: "code", totalAmount: "2000.00" },
      }),
    ];
    await page.route("**/api/me/activities?**", (route) =>
      route.fulfill({
        json: {
          items,
          nextCursor: null,
          total: items.length,
          statusCounts,
        } satisfies ActivityList,
      }),
    );
    await openApp(page, "/history");
    const of = (title: string) =>
      page.getByRole("listitem").filter({ hasText: title });
    await expect(of("口令直发")).toContainText("3 笔付款卡住了 · ");
    await expect(of("口令鱼额")).toContainText("🐟额 · 固定均分");
    await expect(of("口令鱼额")).not.toContainText("付款未完成");
    await expect(of("直接直发")).toContainText("领取已暂停");
    await expect(of("直接直发")).toContainText(
      "商户余额不足，明天 20:00 前补足会自动恢复",
    );
    await expect(of("直接鱼额")).toContainText("判定器连续出错，已暂停领取");
    // Held up payments: their list opens on 未完成.
    await expect(
      page.getByRole("link", { name: "付款记录「口令直发」" }),
    ).toHaveAttribute("href", /\/🧾\?filter=open$/);
    const x = async (name: string) =>
      (await page.getByLabel(name).boundingBox())?.x;
    const across = async () => {
      // 编辑, 尝试统计, 名单, 付款记录: each in one column, whichever a 红包 has.
      const edit = await x("编辑红包「口令直发」");
      const roster = await x("名单「口令直发」");
      const stats = await x("尝试统计「口令直发」");
      const payments = await x("付款记录「口令直发」");
      const inOrder = [edit, stats, roster, payments];
      expect(inOrder).toEqual(
        [...inOrder].sort((a, b) => Number(a) - Number(b)),
      );
      expect(await x("名单「口令鱼额」")).toBe(roster);
      expect(await x("尝试统计「口令鱼额」")).toBe(stats);
      expect(await x("名单「直接直发」")).toBe(roster);
      expect(await x("付款记录「直接直发」")).toBe(payments);
      expect(await x("编辑红包「直接鱼额」")).toBe(edit);
      expect(await x("名单「直接鱼额」")).toBe(roster);
      expect(await x("判定记录「奖池很大」")).toBe(stats);
    };
    await across();
    // In a wide one the number is under the title's line, not beside it.
    const title = await of("口令直发")
      .getByText("口令直发", { exact: true })
      .boundingBox();
    const claimed = await of("口令直发")
      .getByText("已领 999 / 1,000 份")
      .boundingBox();
    if (!title || !claimed) throw new Error("No row");
    expect(claimed.y).toBeGreaterThanOrEqual(title.y + title.height - 1);
    // In a narrow window the longest numbers stand left of four icons.
    await page.setViewportSize({ width: 360, height: 760 });
    // Read one after another: not while the window is still settling.
    await expect(across).toPass({ timeout: 5000 });
    for (const [title, text, icon] of [
      ["口令直发", "已领 999 / 1,000 份", "编辑红包「口令直发」"],
      ["奖池很大", "还剩 1,888.88 LDC", "编辑红包「奖池很大」"],
    ] as const) {
      const number = await of(title).getByText(text).boundingBox();
      const first = await page.getByLabel(icon).boundingBox();
      if (!number || !first) throw new Error("No last line");
      expect(number.x + number.width).toBeLessThanOrEqual(first.x);
      expect(number.y).toBeGreaterThanOrEqual(first.y);
      expect(number.y + number.height).toBeLessThanOrEqual(
        first.y + first.height,
      );
    }
    // The row is a link to the 红包.
    await page.getByRole("link", { name: /^口令直发/ }).click();
    await expectPath(page, `/🧧/${encodeActivityEmoji(items[0]?.id ?? "")}`);
  });

  test("我参与的：金额、发放状态和报名结果", async ({ page }) => {
    await mockSession(page, viewer);
    await mockHistory(page);
    await openApp(page, "/history?tab=joined");
    // A running 红包's 口令 stays off the list (a screenshot of it would give
    // the 口令 away); once it ended, the 口令 is public.
    await expect(page.getByText("小满的红包 · 用口令领取")).toBeVisible();
    await expect(page.getByText("读书口令2026")).toHaveCount(0);
    await expect(
      page.getByText("小满的红包 · 用口令 上周口令2026 领取"),
    ).toBeVisible();
    await expect(page.getByText("已发放")).toBeVisible();
    await expect(page.getByText("小满的红包 · 直接报名")).toBeVisible();
    await expect(page.getByText("已报名", { exact: true })).toBeVisible();
    // Signed up: when to come back for the result.
    await expect(page.getByText("明天 20:00 开奖")).toBeVisible();
    // One held up says why under its row, whole on a phone too.
    await page.setViewportSize({ width: 360, height: 760 });
    const why = page.getByText(
      "红包作者的商户余额不足，系统会重试到明天 20:00。",
      { exact: true },
    );
    await expect(why).toBeVisible();
    // There the amount is level with the title: the line under them has the
    // width to stay one line.
    await expect(async () => {
      const title = await page
        .getByText("读书会红包", { exact: true })
        .boundingBox();
      const amount = await page.getByText("+3.54").boundingBox();
      const how = await page.getByText("小满的红包 · 用口令领取").boundingBox();
      if (!title || !amount || !how) throw new Error("No row");
      expect(
        Math.abs(title.y + title.height / 2 - amount.y - amount.height / 2),
      ).toBeLessThan(2);
      expect(how.height).toBeLessThan(title.height * 1.5);
    }).toPass({ timeout: 5000 });
    expect(
      await why.evaluate(
        (line) =>
          line.scrollWidth <= line.clientWidth &&
          line.scrollHeight <= line.clientHeight,
      ),
    ).toBe(true);
  });

  test("我参与的：手机上带年份的日期也在一行里，放不下的状态换到下一行", async ({
    page,
  }) => {
    await mockSession(page, viewer);
    await mockHistory(page);
    const lastYear = new Date(new Date().getFullYear() - 1, 11, 17, 21, 23);
    await page.route("**/api/me/participations?**", (route) =>
      route.fulfill({
        json: {
          items: [
            {
              kind: "claim",
              claim: {
                id: "claim-1",
                activity: {
                  id: "44444444-4444-4444-8444-444444444444",
                  title: "去年的红包",
                  status: "ended",
                  author,
                },
                rewardType: "ldc",
                claimedAt: lastYear.toISOString(),
                amount: "3.54",
                payment: {
                  id: "payment-1",
                  mode: "real",
                  status: "failed",
                  reason: "funds",
                  confirmedAt: null,
                },
              },
            },
          ],
          nextCursor: null,
          total: 1,
          statusCounts: { ...statusCounts, all: 1, draft: 0 },
        } satisfies ParticipationList,
      }),
    );
    await page.setViewportSize({ width: 360, height: 760 });
    await openApp(page, "/history?tab=joined");
    const when = page.getByText(
      `${lastYear.getFullYear()}年12月17日 21:23 领取`,
    );
    const state = page.getByText("发放失败", { exact: true });
    await expect(when).toBeVisible();
    await expect(state).toBeVisible();
    await expect(async () => {
      const date = await when.boundingBox();
      const chip = await state.boundingBox();
      if (!date || !chip) throw new Error("No row");
      expect(date.height).toBeLessThan(24);
      expect(chip.y).toBeGreaterThanOrEqual(date.y + date.height);
    }).toPass({ timeout: 5000 });
  });
});

/** 代码判定 ones played and with no claim: 待结算, nothing yet, and 0. */
const played: ParticipationList["items"] = [
  {
    kind: "played",
    played: {
      id: "a1111111-1111-4111-8111-111111111111",
      activity: {
        id: "a1111111-1111-4111-8111-111111111111",
        title: "挖矿",
        status: "active",
        participationMode: "code",
        author,
      },
      startedAt: new Date(Date.now() - 2 * hour).toISOString(),
      pending: "1.20",
      settled: false,
    },
  },
  {
    kind: "played",
    played: {
      id: "a2222222-2222-4222-8222-222222222222",
      activity: {
        id: "a2222222-2222-4222-8222-222222222222",
        title: "星星矿",
        status: "active",
        participationMode: "code",
        funding: "points",
        points: {
          id: "star",
          name: "星星积分",
          unit: "星",
          step: 0.01,
          host: "points.example.test",
        },
        author,
      },
      startedAt: new Date(Date.now() - 3 * hour).toISOString(),
      pending: "120.00",
      settled: false,
    },
  },
  {
    kind: "played",
    played: {
      id: "a3333333-3333-4333-8333-333333333333",
      activity: {
        id: "a3333333-3333-4333-8333-333333333333",
        title: "猜数字",
        status: "active",
        participationMode: "code",
        author,
      },
      startedAt: new Date(Date.now() - 4 * hour).toISOString(),
      pending: "0.00",
      settled: false,
    },
  },
  {
    kind: "played",
    played: {
      id: "a4444444-4444-4444-8444-444444444444",
      activity: {
        id: "a4444444-4444-4444-8444-444444444444",
        title: "开盲盒",
        status: "ended",
        participationMode: "code",
        funding: "balance",
        author,
      },
      startedAt: new Date(Date.now() - 5 * hour).toISOString(),
      pending: "0.00",
      settled: true,
    },
  },
];

/** 我参与的 with those alone; what it asked the API for. */
async function mockPlayed(page: Page, rows = played) {
  const asked: URLSearchParams[] = [];
  const answer = { items: rows };
  await page.route("**/api/me/participations?**", (route) => {
    asked.push(new URL(route.request().url()).searchParams);
    return route.fulfill({
      json: {
        items: answer.items,
        nextCursor: null,
        total: answer.items.length,
        statusCounts: {
          all: answer.items.length,
          draft: 0,
          active: 3,
          ended: 1,
          archived: 0,
        },
      } satisfies ParticipationList,
    });
  });
  return { asked, answer };
}

test.describe("我参与的：玩过、没有领到的代码判定红包", () => {
  test("待结算的金额不带加号；什么都没有的是已参与，结算是 0 的是没有领到；点行打开红包", async ({
    page,
  }) => {
    await mockSession(page, viewer);
    await mockHistory(page);
    const { asked } = await mockPlayed(page);
    await openApp(page, "/history?tab=joined");
    const row = (title: string) =>
      page.getByRole("link", { name: new RegExp(`^${title}`) });
    const mining = row("挖矿");
    await expect(mining).toContainText("小满的红包 · 代码判定");
    await expect(mining).not.toContainText("代码判定领取");
    await expect(mining).toContainText("开始玩");
    await expect(mining.getByText("待结算", { exact: true })).toBeVisible();
    const amount = mining.getByText(/^1\.20\s*LDC$/);
    await expect(amount).toBeVisible();
    await expect(mining).not.toContainText("+");
    // The text's own color: green is for what has come (redesign 04 §2).
    const color = (of: typeof amount) =>
      of.evaluate((element) => getComputedStyle(element).color);
    expect(await color(amount)).toBe(
      await color(mining.getByText("挖矿", { exact: true })),
    );
    await expect(row("星星矿")).toContainText(/120\.00\s*星/);
    await expect(row("星星矿")).toContainText("待结算");
    const nothing = row("猜数字");
    await expect(nothing.getByText("已参与", { exact: true })).toBeVisible();
    await expect(nothing).not.toContainText("0.00");
    const zero = row("开盲盒");
    await expect(zero.getByText("没有领到", { exact: true })).toBeVisible();
    await expect(zero).not.toContainText("0.00");
    await expect(zero).not.toContainText("在🐟额");
    // The page asks for them: one from before does not, and is not sent any.
    expect(asked.length).toBeGreaterThan(0);
    for (const search of asked) expect(search.get("played")).toBe("1");
    await mining.click();
    await expectPath(
      page,
      `/🧧/${encodeActivityEmoji(played[0]?.kind === "played" ? played[0].played.id : "")}`,
    );
  });

  test("页签的数量和我参与的一样多；只玩过的人先看到我参与的", async ({
    page,
  }) => {
    await mockSession(page, viewer);
    await mockHistory(page);
    await mockPlayed(page);
    await page.route("**/api/me/history-summary", (route) =>
      route.fulfill({
        json: {
          initiatedCount: 0,
          participatedCount: 0,
          playedCount: 4,
          sentAmount: "0.00",
          receivedAmount: "0.00",
          pendingAmount: "0.00",
          pendingCount: 0,
        } satisfies AccountHistorySummary,
      }),
    );
    await openApp(page, "/history");
    const tab = page.getByRole("button", { name: /我参与的/ });
    await expect(tab).toHaveAttribute("aria-pressed", "true");
    await expect(tab).toHaveText(/我参与的\s*4/);
    const filter = page.getByRole("group", { name: "状态筛选" });
    // Pending is not on its way: no 还没到账.
    await expect(filter.getByRole("button")).toHaveText([
      /全部\s*4/,
      /进行中\s*3/,
      /已结束\s*1/,
    ]);
    await expect(page.locator("main li")).toHaveCount(4);
  });

  test("结算以后变成一行领取，合计跟着重读", async ({ page }) => {
    await page.clock.install();
    await mockSession(page, viewer);
    await mockHistory(page);
    const [mining, ...rest] = played;
    if (mining?.kind !== "played") throw new Error("No row");
    const { answer, asked } = await mockPlayed(page);
    let summaries = 0;
    await page.route("**/api/me/history-summary", (route) => {
      summaries++;
      return route.fulfill({ json: { ...summary, playedCount: 4 } });
    });
    await openApp(page, "/history?tab=joined");
    // Not one that is closing: past the clock's jump it takes its time.
    const rows = page.locator("main li:not([inert])");
    await expect(rows).toHaveCount(4);
    // With nothing settled, a read of the list alone.
    const [lists, before] = [asked.length, summaries];
    await page.clock.fastForward(16_000);
    await expect.poll(() => asked.length).toBeGreaterThan(lists);
    expect(summaries).toBe(before);
    answer.items = [
      {
        kind: "claim",
        claim: {
          id: "claim-mining",
          activity: { ...mining.played.activity, status: "ended" },
          rewardType: "ldc",
          claimedAt: new Date().toISOString(),
          amount: "1.20",
          payment: {
            id: "payment-mining",
            mode: "real",
            status: "confirmed",
            reason: null,
            confirmedAt: new Date().toISOString(),
          },
        },
      },
      ...rest,
    ];
    await page.clock.fastForward(16_000);
    const claimed = rows.filter({ hasText: "挖矿" });
    await expect(claimed).toHaveCount(1);
    await expect(claimed).toContainText("+1.20");
    await expect(claimed).toContainText("代码判定领取");
    await expect(rows).toHaveCount(4);
    await expect.poll(() => summaries).toBe(before + 1);
  });
});

test.describe("红包记录打开时的页签", () => {
  test("只参与过的人先看到我参与的，没有合计时不写；换过的页签写进地址", async ({
    page,
  }) => {
    await mockSession(page, viewer);
    await mockHistory(page);
    await page.route("**/api/me/history-summary", (route) =>
      route.fulfill({
        json: {
          initiatedCount: 0,
          participatedCount: 4,
          sentAmount: "0.00",
          receivedAmount: "0.00",
        } satisfies AccountHistorySummary,
      }),
    );
    await openApp(page, "/history");
    await expect(page.getByText("读书会红包")).toBeVisible();
    await expect(
      page.getByRole("button", { name: /我参与的/ }),
    ).toHaveAttribute("aria-pressed", "true");
    await expect(page.locator("main header")).not.toContainText("LDC");
    await page.getByRole("button", { name: /我发的/ }).click();
    await expect(page).toHaveURL(/\?tab=sent$/);
    await page.reload();
    await expect(page.getByRole("button", { name: /我发的/ })).toHaveAttribute(
      "aria-pressed",
      "true",
    );
  });
});

test.describe("红包记录的筛选", () => {
  test("我参与的也有状态筛选；没到账的单独一项，都到了这样写", async ({
    page,
  }) => {
    await mockSession(page, viewer);
    const statuses = await mockHistory(page);
    // 草稿 is 我发的's alone: here it is 全部.
    await openApp(page, "/history?tab=joined&filter=draft");
    const filter = page.getByRole("group", { name: "状态筛选" });
    await expect(filter.getByRole("button")).toHaveText([
      /全部\s*4/,
      /进行中\s*1/,
      /已结束\s*1/,
      /还没到账\s*2/,
    ]);
    await expect(filter.getByRole("button", { name: /全部/ })).toHaveAttribute(
      "aria-pressed",
      "true",
    );
    expect(statuses).toContain("joined:all");
    await filter.getByRole("button", { name: /已结束/ }).click();
    await expect(page).toHaveURL(/tab=joined&filter=ended$/);
    await expect.poll(() => statuses).toContain("joined:finished");
    await filter.getByRole("button", { name: /还没到账/ }).click();
    await expect(page).toHaveURL(/filter=waiting$/);
    await expect(page.getByText("都已到账")).toBeVisible();
    // While it is chosen its number is its own list's: none left.
    await expect(
      filter.getByRole("button", { name: /^还没到账\s*0$/ }),
    ).toBeVisible();
    await expect(page.getByText("换个筛选看看。")).toBeVisible();
    expect(statuses).toContain("joined:waiting");
    // 我发的 has no 还没到账: its 全部.
    const before = statuses.length;
    await page.getByRole("button", { name: /我发的/ }).click();
    await expect(
      page.getByRole("link", { name: /^周末红包/ }).first(),
    ).toBeVisible();
    await expect(filter.getByRole("button", { name: /全部/ })).toHaveAttribute(
      "aria-pressed",
      "true",
    );
    expect(statuses.slice(before).every((status) => status === "all")).toBe(
      true,
    );
  });
});

test.describe("红包记录的搜索", () => {
  test("超过 20 个才有搜索框：按标题找，词写进地址，没找到时这样写", async ({
    page,
  }) => {
    await mockSession(page, viewer);
    await mockHistory(page);
    await page.route("**/api/me/history-summary", (route) =>
      route.fulfill({
        json: { ...summary, initiatedCount: 25, participatedCount: 20 },
      }),
    );
    const asked: string[] = [];
    const rows = ["周末红包", "周末聚会", "猜数字"].map((title, index) =>
      sent(`${index + 1}1111111-1111-4111-8111-111111111111`, title),
    );
    await page.route("**/api/me/activities?**", (route) => {
      const q = new URL(route.request().url()).searchParams.get("q") ?? "";
      asked.push(q);
      const items = rows.filter((row) => row.title.includes(q));
      return route.fulfill({
        json: {
          items,
          nextCursor: null,
          total: items.length,
          statusCounts: { ...statusCounts, draft: 0, all: items.length },
        } satisfies ActivityList,
      });
    });
    await openApp(page, "/history?tab=joined");
    const box = page.getByRole("searchbox", { name: "搜索红包记录" });
    // 20 are one batch: looked through at a glance.
    await expect(page.getByText("读书会红包")).toBeVisible();
    await expect(box).toHaveCount(0);
    await page.getByRole("button", { name: /我发的/ }).click();
    await expect(box).toBeVisible();
    const rowsShown = page.locator("main li");
    await expect(rowsShown).toHaveCount(3);
    await box.fill("周末");
    await expect(rowsShown).toHaveCount(2);
    await expect(page.getByText("猜数字")).toHaveCount(0);
    // The filter counts what it found.
    await expect(
      page.getByRole("button", { name: /^全部\s*2$/ }),
    ).toBeVisible();
    await expect(page).toHaveURL(new RegExp(`q=${encodeURIComponent("周末")}`));
    // How many: at the list's end, and said to a screen reader.
    await expect(page.getByText("找到 2 个").last()).toBeVisible();
    await expect(page.getByRole("status").getByText("找到 2 个")).toHaveCount(
      1,
    );
    // Letters on their way to 汉字 are not searched for.
    await box.dispatchEvent("compositionstart");
    await box.fill("周末ju");
    await page.waitForTimeout(500);
    expect(asked).not.toContain("周末ju");
    await box.fill("周末聚");
    await box.dispatchEvent("compositionend");
    await expect(rowsShown).toHaveCount(1);
    // Kept with the filter, over a reload too.
    await box.fill("没有");
    await expect(page.getByText("没有找到相关的红包")).toBeVisible();
    await expect(page.getByText("换个词再搜。")).toBeVisible();
    await page
      .getByRole("group", { name: "状态筛选" })
      .getByRole("button", { name: /进行中/ })
      .click();
    // One, once the note before it has faded out.
    await expect(page.getByText("换个词，或者换个筛选看看。")).toHaveCount(1);
    // Opened anew, and waited for until it can be typed in.
    await openApp(page, page.url());
    await expect(box).toHaveValue("没有");
    await expect(page.getByText("没有找到相关的红包")).toBeVisible();
    // A page still coming in takes no keys; a click waits for it.
    await box.click();
    await box.fill("");
    await expect(rowsShown).toHaveCount(3);
    await expect(page).not.toHaveURL(/q=/);
    // Searched for here, it stays on 我参与的 too, whose 20 have none: also
    // emptied, with who is typing still in it. What comes next is not the
    // old words again.
    await box.fill("周末");
    await expect(rowsShown).toHaveCount(2);
    await page.getByRole("button", { name: /我参与的/ }).click();
    await expect(page.getByRole("link", { name: /读书会红包/ })).toBeVisible();
    await box.click();
    await box.fill("");
    await expect(page).not.toHaveURL(/q=/);
    await page.waitForTimeout(400);
    await expect(box).toBeFocused();
    await page.getByRole("button", { name: /我发的/ }).click();
    await expect(rowsShown).toHaveCount(3);
    asked.length = 0;
    await box.fill("猜数");
    await expect(rowsShown).toHaveCount(1);
    expect(asked.filter((words) => words !== "")).toEqual(["猜数"]);
    await box.fill("");
    await expect(rowsShown).toHaveCount(3);
    // Typed, and a 红包 opened before it was searched for: its page's address
    // gets none of it. Its row is found first: 0.3 s on, the list has gone.
    const row = await page
      .getByRole("link", { name: /^周末红包/ })
      .elementHandle();
    await box.fill("猜");
    await row?.evaluate((link) => (link as HTMLElement).click());
    await expectPath(page, `/🧧/${encodeActivityEmoji(rows[0]?.id ?? "")}`);
    await page.waitForTimeout(500);
    expect(new URL(page.url()).search).toBe("");
  });
});

test.describe("账号资料", () => {
  test("资料、红包合计和刷新资料的往返", async ({ page }) => {
    await mockSession(page, viewer);
    await mockHistory(page);
    await page.route("**/api/me", (route) =>
      route.fulfill({
        json: {
          user: { ...viewer, email: "viewer@example.test" },
          csrfToken: "csrf-e2e-token",
        },
      }),
    );
    await page.route("**/api/me/rank-visibility", (route) =>
      route.fulfill({ json: { sent: true, received: false } }),
    );
    const logins: string[] = [];
    await page.route("**/api/auth/login**", (route) => {
      logins.push(route.request().url());
      return route.fulfill({
        status: 302,
        headers: { Location: "/me?profile=refreshed" },
      });
    });
    // LDC 商户: whether it can pay now, its pause said (07 §4).
    const merchant = {
      id: "m-e2e",
      label: "我的商户",
      usageStatus: "current",
      clientId: "client_e2e",
      pausedReason: "funds",
      credentialVerification: {
        status: "passed",
        credentialVersion: 1,
        checkedAt: new Date().toISOString(),
        nextCheckAt: null,
        reason: null,
      },
    } as unknown as Merchant;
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
    // 打赏 (docs/tip-design.md): a card in use, its week, and why tips
    // cannot come in at Credit 站 yet.
    await page.route("**/api/me/tips", (route) =>
      route.fulfill({
        json: {
          cards: [
            {
              code: "k7Q2mX",
              version: 1,
              active: true,
              style: "standard",
              palette: "coffee",
              colors: {
                light: { accent: "#9a5b23", ink: "#7a4515", button: "#9a5b23" },
                dark: { accent: "#e0a066", ink: "#f2c595", button: "#9a5b23" },
              },
              prompt: "",
              amounts: [{ amountMinor: 500, label: "" }],
              defaultIndex: 0,
              allowOther: false,
              goal: null,
              tipperCount: 4,
              name: "个人页",
              showRecent: false,
              showTop: false,
              link: { kind: "profile" },
              createdAt: Date.now(),
              updatedAt: Date.now(),
              stoppedAt: null,
              stoppedByAdmin: false,
              stopReason: null,
              week: { count: 6, amountMinor: 5800 },
            },
          ],
          used: 1,
          limit: 3,
          enabled: true,
          plus: {
            plus: false,
            owner: false,
            invitedBy: null,
            since: null,
            features: null,
            featureCount: 7,
          },
          palettes: [],
          receiving: { available: false, reason: "unverified" },
        },
      }),
    );
    await openApp(page, "/me");
    await expect(page.getByText(viewer.id)).toBeVisible();
    // The often used first, 资料 after them (2026-10-28).
    // What needs doing goes over them, only while there is something.
    await expect(page.locator("main h2")).toHaveText([
      "需要处理",
      "红包",
      "打赏",
      "LDC 商户",
      "排行榜",
      "个人令牌",
      "资料",
    ]);
    const tips = page.getByRole("region", { name: "打赏" });
    await expect(tips).toContainText("1 张在用");
    await expect(tips).toContainText("58 LDC");
    await expect(tips).toContainText("6 次");
    await expect(tips).toContainText("LDC 商户的凭证还没通过检查");
    await expect(tips.getByRole("link", { name: /我的打赏/ })).toHaveAttribute(
      "href",
      "/tips",
    );
    const shop = page.getByRole("region", { name: "LDC 商户" });
    await expect(shop).toContainText("我的商户");
    await expect(shop).toContainText("凭证检查通过");
    await expect(shop).toContainText("发放已暂停：商户余额不足");
    await expect(shop.getByRole("link", { name: "商户" })).toHaveAttribute(
      "href",
      "/merchant",
    );
    await expect(page.getByText("viewer@example.test")).toBeVisible();
    await expect(page.getByText("11.00 LDC")).toBeVisible();
    await expect(page.getByText("3.54 LDC")).toBeVisible();
    // 草稿 is the way to them.
    await expect(page.getByRole("link", { name: "草稿 1 个" })).toHaveAttribute(
      "href",
      "/history?filter=draft",
    );
    // 排行榜: the two switches as chosen (07 §4).
    await expect(
      page.getByRole("switch", { name: "在发出榜上显示我" }),
    ).toHaveAttribute("aria-checked", "true");
    await expect(
      page.getByRole("switch", { name: "在领到榜上显示我" }),
    ).toHaveAttribute("aria-checked", "false");
    await page.getByRole("button", { name: "刷新资料" }).click();
    await expect(page.getByText("资料已是最新")).toBeVisible();
    // The flag is said once, then leaves the address.
    await expect(page).toHaveURL(/\/me$/);
    expect(new URL(logins[0] ?? "").searchParams.get("returnTo")).toBe(
      "/me?profile=refreshed",
    );
  });
});

// 点开 (docs/redesign/05 §12a): a card's red grows into its page's cover, and
// Back shrinks it into the card. Either way nothing of it may stay behind.
test.describe("点开", () => {
  const plain = "77777777-7777-4777-8777-777777777777";
  const code = "88888888-8888-4888-8888-888888888888";
  const codeOver = "99999999-9999-4999-8999-999999999999";
  const paged = "66666666-6666-4666-8666-666666666666";
  const pagedToo = "55555555-5555-4555-8555-555555555555";
  const path = (id: string) => `/🧧/${encodeActivityEmoji(id)}`;

  async function square(page: Page, byItself = false) {
    await mockSession(page, null);
    const cards = [
      card(plain, "周末红包"),
      card(code, "猜数字", {
        participationMode: "code",
        reward: { mode: "code", totalAmount: "20.00" },
      }),
      card(codeOver, "猜完了", {
        participationMode: "code",
        reward: { mode: "code", totalAmount: "20.00" },
        status: "ended",
      }),
      card(paged, "看旁边的网页", {
        page: {
          url: "https://puzzle.example.com/today",
          host: "puzzle.example.com",
        },
      }),
      card(pagedToo, "另一个网页", {
        page: {
          url: "https://maze.example.com/",
          host: "maze.example.com",
          ...(byItself ? { autoOpen: true } : {}),
        },
      }),
    ];
    await page.route("**/api/discovery/activities?**", (route) =>
      route.fulfill({
        json: {
          items: cards,
          nextCursor: null,
          total: cards.length,
        } satisfies DiscoveryList,
      }),
    );
    for (const { myClaim: _, ...activity } of cards)
      await page.route(`**/api/activities/${activity.id}`, (route) =>
        route.fulfill({ json: { activity: { ...activity, beforeInfo: "" } } }),
      );
    // Counts the travelling layers from the first page on.
    await page.addInitScript(() => {
      const seen = { flights: 0 };
      (window as unknown as { hbFlown: typeof seen }).hbFlown = seen;
      new MutationObserver((records) => {
        for (const node of records.flatMap((record) => [...record.addedNodes]))
          if (node instanceof HTMLElement && node.matches(".hb-flight"))
            seen.flights += 1;
      }).observe(document, { childList: true, subtree: true });
    });
  }
  const flights = (page: Page) =>
    page.evaluate(
      () =>
        (window as unknown as { hbFlown: { flights: number } }).hbFlown.flights,
    );
  /** The layer is gone, and what it stood in for shows again. */
  async function landed(page: Page) {
    await expect(page.locator(".hb-flight, [data-flown]")).toHaveCount(0);
    expect(
      await page
        .locator('.hb-card-cover, [data-hb-part="cover"]')
        .evaluateAll((covers) =>
          covers.every(
            (cover) => getComputedStyle(cover).visibility === "visible",
          ),
        ),
    ).toBe(true);
  }

  // 代码判定's black lacquer goes the same way as the red.
  for (const [look, id, title] of [
    ["红", plain, "周末红包"],
    ["代码判定的黑漆", code, "猜数字"],
    ["结束了的代码判定", codeOver, "猜完了"],
  ] as const)
    test(`${look}：卡片长成红包皮，返回缩回卡片；落定后什么都不留下`, async ({
      page,
    }) => {
      await square(page);
      await openApp(page, "/square");
      await page.getByRole("button", { name: new RegExp(title) }).click();
      await expectPath(page, path(id));
      await expect(page.getByRole("heading", { name: title })).toBeVisible();
      await landed(page);
      const there = await flights(page);
      expect(there).toBeGreaterThan(0);
      await page.goBack();
      await expectPath(page, "/square");
      await expect(
        page.getByRole("button", { name: new RegExp(title) }),
      ).toBeVisible();
      await landed(page);
      expect(await flights(page)).toBeGreaterThan(there);
    });

  test("附带网页开着的红包：窗口一边收窄，红包皮一边长到收窄后的位置；返回时窗口变宽，它落回卡片", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await square(page);
    // Left open in this browser before, its site let in.
    await page.addInitScript((id) => {
      localStorage.setItem("hb.attached-page", JSON.stringify([id]));
      localStorage.setItem(
        "hb.page-sites",
        JSON.stringify(["puzzle.example.com"]),
      );
    }, paged);
    await page.route("https://puzzle.example.com/**", (route) =>
      route.fulfill({
        contentType: "text/html; charset=utf-8",
        body: "<!doctype html><title>谜题</title>",
      }),
    );
    await openApp(page, "/square");
    // Until the loader has left, the 附带网页's window waits for it.
    await page.waitForFunction(
      () => (window as unknown as { hbBoot?: { gone?: boolean } }).hbBoot?.gone,
    );
    // Where the travelling red is sent, from the window's left edge (which
    // still moves meanwhile), and every width the cover had.
    await page.evaluate(() => {
      const seen = { left: 0, width: 0, covers: [] as number[] };
      (window as unknown as { hbSeen: typeof seen }).hbSeen = seen;
      const next = () => {
        const red = document.querySelector<HTMLElement>(".hb-flight-window");
        const effect = red?.getAnimations().at(-1)?.effect;
        const end = (effect as KeyframeEffect | undefined)
          ?.getKeyframes()
          .at(-1)?.transform;
        if (red && end) {
          const { e: left, a: scale } = new DOMMatrix(String(end));
          Object.assign(seen, { left, width: red.offsetWidth * scale });
        }
        const cover = document.querySelector<HTMLElement>(
          "[data-hb-part='cover']",
        );
        if (cover && !seen.covers.includes(cover.offsetWidth))
          seen.covers.push(cover.offsetWidth);
        requestAnimationFrame(next);
      };
      next();
    });
    const seen = () =>
      page.evaluate(
        () =>
          (
            window as unknown as {
              hbSeen: { left: number; width: number; covers: number[] };
            }
          ).hbSeen,
      );
    const boxOf = async (part: Locator) => {
      const box = await part.boundingBox();
      if (!box) throw new Error("not there");
      return box;
    };
    const its = page.locator(`[data-fly-card="${paged}"]`);
    await its.click();
    await expectPath(page, path(paged));
    await landed(page);
    const frame = page.locator(".app-window-frame");
    await expect
      .poll(async () => (await boxOf(frame)).width)
      .toBeCloseTo(460, 0);
    // Where a part is in the window.
    const inside = async (part: Locator) => {
      const [box, window] = [await boxOf(part), await boxOf(frame)];
      return { left: box.x - window.x, width: box.width };
    };
    const cover = await inside(page.locator("[data-hb-part='cover']"));
    const there = await seen();
    expect(cover.width).toBeCloseTo(460, 0);
    expect(Math.abs(there.left - cover.left)).toBeLessThan(3);
    expect(Math.abs(there.width - cover.width)).toBeLessThan(3);
    // Laid out for where the window is going from its first frame on, not
    // for the 1200 it comes from. (Where frames are few it is let go of
    // before the window is there, and goes the rest of the way with it.)
    expect(there.covers[0]).toBe(460);
    // Away from the card, which grows a little under the pointer.
    await page.mouse.move(2, 2);
    await page.goBack();
    await expectPath(page, "/square");
    await landed(page);
    await expect
      .poll(async () => (await boxOf(frame)).width)
      .toBeCloseTo(1200, 0);
    const card = await inside(its.locator(".hb-card-cover"));
    const back = await seen();
    expect(Math.abs(back.left - card.left)).toBeLessThan(3);
    expect(Math.abs(back.width - card.width)).toBeLessThan(3);
  });

  /** Both 附带网页, their sites (let in or not), and the pages asked for. */
  async function sites(page: Page, letIn: string[]) {
    const asked: string[] = [];
    await page.addInitScript(
      (hosts) => localStorage.setItem("hb.page-sites", JSON.stringify(hosts)),
      letIn,
    );
    for (const host of ["puzzle.example.com", "maze.example.com"])
      await page.route(`https://${host}/**`, (route) => {
        asked.push(host);
        return route.fulfill({
          contentType: "text/html; charset=utf-8",
          body: "<!doctype html><title>网页</title>",
        });
      });
    return asked;
  }
  /** Holds the reading of a 红包 until let go. */
  async function heldRead(page: Page, id: string) {
    let letGo = () => {};
    const gone = new Promise<void>((resolve) => {
      letGo = resolve;
    });
    await page.route(`**/api/activities/${id}`, async (route) => {
      await gone;
      return route.fallback();
    });
    return letGo;
  }

  test("一个附带网页还在跑，点开另一个红包：它的网页一次都不放进来，等看的人打开", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await square(page);
    const asked = await sites(page, ["puzzle.example.com"]);
    // Every frame ever put in the page, however short.
    await page.addInitScript(() => {
      const put: string[] = [];
      (window as unknown as { hbFrames: string[] }).hbFrames = put;
      new MutationObserver((records) => {
        for (const node of records.flatMap((record) => [...record.addedNodes]))
          if (node instanceof HTMLElement)
            for (const frame of node.matches("iframe")
              ? [node]
              : node.querySelectorAll("iframe"))
              put.push(new URL((frame as HTMLIFrameElement).src).hostname);
      }).observe(document, { childList: true, subtree: true });
    });
    await openApp(page, "/square");
    await page.getByRole("button", { name: /看旁边的网页/ }).click();
    await page.locator("#page-button").click();
    await expect.poll(() => asked).toEqual(["puzzle.example.com"]);
    await page.goBack();
    await expectPath(page, "/square");
    await landed(page);
    await page.getByRole("button", { name: /另一个网页/ }).click();
    await expectPath(page, path(pagedToo));
    await landed(page);
    await page.locator("#page-button").click();
    await expect(
      page.getByRole("region", { name: "打开附带网页？" }),
    ).toContainText("maze.example.com");
    expect(asked).toEqual(["puzzle.example.com"]);
    expect(
      await page.evaluate(
        () => (window as unknown as { hbFrames: string[] }).hbFrames,
      ),
    ).toEqual(["puzzle.example.com"]);
  });

  test("红包还没读到就点了确认里的打开：读到以后才加载", async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await square(page, true);
    const asked = await sites(page, []);
    const letGo = await heldRead(page, pagedToo);
    await openApp(page, "/square");
    await page.getByRole("button", { name: /另一个网页/ }).click();
    const ask = page.getByRole("region", { name: "打开附带网页？" });
    await ask.getByRole("button", { name: "打开" }).click();
    await expect(ask).toHaveCount(0);
    await page.waitForTimeout(400);
    expect(asked).toEqual([]);
    letGo();
    await expect.poll(() => asked).toEqual(["maze.example.com"]);
  });

  test("手机：自动打开的附带网页，红包没读到就返回，再点开照样拉起抽屉", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await square(page, true);
    await sites(page, ["maze.example.com"]);
    const letGo = await heldRead(page, pagedToo);
    await openApp(page, "/square");
    const its = page.getByRole("button", { name: /另一个网页/ });
    await its.click();
    await expectPath(page, path(pagedToo));
    await page.goBack();
    await expectPath(page, "/square");
    await landed(page);
    await its.click();
    await expectPath(page, path(pagedToo));
    letGo();
    await expect(page.getByRole("button", { name: "收起" })).toBeVisible();
  });

  test("手机：拉满着抽屉返回，点开另一个红包只露出横栏，不加载它的网页", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await square(page);
    const asked = await sites(page, ["puzzle.example.com", "maze.example.com"]);
    await openApp(page, "/square");
    await page.getByRole("button", { name: /看旁边的网页/ }).click();
    await page.getByRole("button", { name: /^上拉查看附带网页/ }).click();
    await expect.poll(() => asked).toEqual(["puzzle.example.com"]);
    await page.goBack();
    await expectPath(page, "/square");
    await landed(page);
    await page.getByRole("button", { name: /另一个网页/ }).click();
    await expectPath(page, path(pagedToo));
    await landed(page);
    await expect(
      page.getByRole("button", {
        name: "上拉查看附带网页：maze.example.com",
      }),
    ).toBeVisible();
    await page.waitForTimeout(600);
    await expect(page.getByRole("button", { name: "收起" })).toHaveCount(0);
    expect(asked).toEqual(["puzzle.example.com"]);
  });

  test("半路返回也落回卡片", async ({ page }) => {
    await square(page);
    await openApp(page, "/square");
    await page.getByRole("button", { name: /周末红包/ }).click();
    await page.locator(".hb-flight").first().waitFor({ state: "attached" });
    await page.goBack();
    await expectPath(page, "/square");
    await landed(page);
    await expect(page.getByRole("button", { name: /周末红包/ })).toBeVisible();
  });

  test("直接打开的链接、减少动态效果：照旧淡入，不飞", async ({ page }) => {
    await square(page);
    await openApp(page, path(plain));
    await expect(page.getByRole("heading", { name: "周末红包" })).toBeVisible();
    expect(await flights(page)).toBe(0);
    await page.emulateMedia({ reducedMotion: "reduce" });
    await openApp(page, "/square");
    await page.getByRole("button", { name: /周末红包/ }).click();
    await expectPath(page, path(plain));
    await expect(page.getByRole("heading", { name: "周末红包" })).toBeVisible();
    expect(await flights(page)).toBe(0);
    await landed(page);
  });
});
