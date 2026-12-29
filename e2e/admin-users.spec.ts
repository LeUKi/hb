import { expect, type Page, test } from "@playwright/test";
import type {
  AdminUserDetail,
  AdminUserJoined,
  AdminUserListItem,
  AdminUserSending,
  AdminUserToken,
} from "../packages/contracts/src";
import {
  activity,
  activityId,
  admin,
  answer,
  author,
  draftId,
  hour,
  list,
  mockAdminBasics,
  payment,
  recipientId,
  user,
} from "./support/admin";
import { csrfToken, mockSession, openApp, shown } from "./support/app";

// 网站管理 · 用户 against a mocked admin API (support/admin.ts).

function detailOf(
  item: AdminUserListItem,
  extra: Partial<AdminUserDetail> = {},
): AdminUserDetail {
  return {
    ...item,
    counts: {
      authoredActivities: 0,
      claims: 3,
      registrations: 1,
      merchants: 0,
      paymentTasks: 2,
    },
    lastSeenAt: Date.now() - hour,
    amounts: { sent: "0.00", received: "1.50" },
    tips: { cards: [], received: { count: 0, amountMinor: 0 }, given: 0 },
    ...extra,
  };
}

function joined(
  id: string,
  title: string,
  extra: Partial<AdminUserJoined> = {},
): AdminUserJoined {
  return {
    id,
    kind: "claim",
    at: Date.now() - hour,
    activity: {
      id: activityId,
      title,
      authorId: author.id,
      authorName: author.displayName,
    },
    byToken: false,
    amount: "0.50",
    payment: {
      id: `payment-${id}`,
      mode: "real",
      status: "confirmed",
      reason: null,
      confirmedAt: new Date().toISOString(),
    },
    self: false,
    result: null,
    ...extra,
  };
}

/** 小满 in the list, and their detail. */
async function xiaoman(page: Page, extra: Partial<AdminUserDetail> = {}) {
  await mockSession(page, admin);
  const item = user(recipientId, "小满");
  await answer(page, "users", () => list([item]));
  await answer(page, `users/${recipientId}`, () => ({
    user: detailOf(item, extra),
  }));
  return page.getByRole("complementary", { name: "详情" });
}

test.describe("网站管理", () => {
  test.beforeEach(({ page }) => mockAdminBasics(page));

  test("用户：一共多少人，列表上面和最后写的一样，都带千位分隔", async ({
    page,
  }) => {
    await mockSession(page, admin);
    await answer(page, "users", (url) =>
      url.searchParams.has("cursor")
        ? list([user("user-3", "林间")], 1234)
        : { ...list([user(recipientId, "小满")], 1234), nextCursor: "1:next" },
    );
    await openApp(page, "/admin/users");
    await expect(shown(page, "共 1,234 人")).toBeVisible();
    await expect(shown(page, "1,234 人")).toBeVisible();
  });

  test("用户：站长和停用标签，资料里的数字，去收到的付款", async ({ page }) => {
    await mockSession(page, admin);
    const item = user(recipientId, "小满", {
      active: false,
      fish: { availableMinor: -250, lockedMinor: 0 },
    });
    const queries = await answer(page, "users", () =>
      list([user("admin-1", "站长", { admin: true }), item]),
    );
    await answer(page, `users/${recipientId}`, () => ({
      user: detailOf(item),
    }));
    await answer(page, `users/${recipientId}/joined`, () => list([]));
    const payments = await answer(page, "payments", () => list([payment()]));
    // 停用 in the address is the API's disabled.
    await openApp(page, "/admin/users?status=inactive");
    await expect
      .poll(() => queries.map((query) => query.get("state")))
      .toContain("disabled");
    // Named 站长 and marked so.
    await expect(shown(page, "站长")).toHaveCount(2);
    await page.getByRole("button", { name: /小满/ }).click();
    await expect(page).toHaveURL(new RegExp(`id=${recipientId}`));
    const pane = page.getByRole("complementary", { name: "详情" });
    await expect(pane.getByText("停用（LINUX DO 账号已停用）")).toBeVisible();
    await expect(pane.getByText("领取 3 次 · 报名 1 次")).toBeVisible();
    await expect(pane.getByText("没有发过红包")).toBeVisible();
    await pane.getByRole("button", { name: "领到", exact: true }).click();
    await expect(page).toHaveURL(/part=joined/);
    await expect(pane.getByText("还没有领过红包。")).toBeVisible();
    await pane.getByRole("link", { name: "收到的付款 2 笔" }).click();
    await expect(page).toHaveURL(
      new RegExp(`/admin/payments\\?recipient=${recipientId}$`),
    );
    await expect
      .poll(() => payments.map((query) => query.get("recipientUserId")))
      .toContain(recipientId);
  });

  test("用户：领到的每一份写明钱在哪，点得到红包、作者和付款", async ({
    page,
  }) => {
    const pane = await xiaoman(page);
    await answer(page, `users/${author.id}`, () => ({
      user: detailOf(user(author.id, author.displayName)),
    }));
    const reads = await answer(page, `users/${recipientId}/joined`, (url) =>
      url.searchParams.get("cursor")
        ? list([joined("claim-3", "更早的一个")])
        : {
            ...list([
              joined("claim-1", "周末快乐"),
              joined("claim-2", "🐟额红包", {
                payment: null,
                byToken: true,
                activity: {
                  ...joined("x", "🐟额红包").activity,
                  funding: "balance",
                },
              }),
              joined("registration-1", "限时开奖", {
                kind: "registration",
                byToken: true,
                amount: null,
                payment: null,
                result: "not_won",
              }),
            ]),
            nextCursor: "1:claim-2",
          },
    );
    await openApp(page, `/admin/users?id=${recipientId}&part=joined`);
    const rows = pane.getByRole("listitem");
    // The next twenty come as the end is reached.
    await expect(rows).toHaveCount(4);
    expect(reads.at(-1)?.get("cursor")).toBe("1:claim-2");
    await expect(rows.nth(0)).toContainText("0.50 LDC");
    await expect(
      rows.nth(0).getByRole("link", { name: "已发放" }),
    ).toHaveAttribute("href", "/admin/payments?id=payment-claim-1");
    await expect(
      rows.nth(0).getByRole("link", { name: "周末快乐" }),
    ).toHaveAttribute("href", `/admin/activities?id=${activityId}`);
    await expect(rows.nth(1)).toContainText("已到🐟额");
    await expect(rows.nth(1)).toContainText("用令牌领的");
    await expect(rows.nth(2)).toContainText("未中奖");
    await expect(rows.nth(2)).toContainText("用令牌报名的");
    // Its sender opens here, from 资料, though not among the rows.
    await rows.nth(0).getByRole("link", { name: author.displayName }).click();
    await expect(page).toHaveURL(new RegExp(`/admin/users\\?id=${author.id}$`));
    await expect(pane.getByText(`@${author.id}`)).toBeVisible();
    await expect(pane.getByText("LINUX DO ID")).toHaveCount(1);
  });

  test("用户：发出的份数和商户，被什么停住", async ({ page }) => {
    const pane = await xiaoman(page, {
      counts: {
        authoredActivities: 12,
        claims: 0,
        registrations: 0,
        merchants: 2,
        paymentTasks: 0,
      },
    });
    const latest = await answer(page, "activities", () =>
      list([
        activity(activityId, "周末红包"),
        activity(draftId, "还没发的", { lifecycle: "draft", claimedCount: 0 }),
      ]),
    );
    const week = new Date();
    week.setUTCHours(-8, 0, 0, 0);
    while (new Date(week.getTime() + 8 * hour).getUTCDay() !== 1)
      week.setTime(week.getTime() - 24 * hour);
    await answer(
      page,
      `users/${recipientId}/sending`,
      () =>
        ({
          quota: {
            limited: true,
            weekly: 100,
            weeks: [{ at: week.toISOString(), used: 40 }],
            packs: [
              {
                id: "pack-1",
                shares: 50,
                left: 20,
                expiresAt: new Date(Date.now() + 72 * hour).toISOString(),
              },
            ],
            offers: null,
            availableMinor: null,
          },
          merchants: [
            {
              id: "merchant-1",
              label: "常用商户",
              current: true,
              mode: "real",
              createdAt: Date.now() - 48 * hour,
              credential: "passed",
              stop: {
                by: "funds",
                paymentId: "payment-1",
                since: Date.now() - hour,
                until: Date.now() + 48 * hour,
              },
            },
            {
              id: "merchant-3",
              label: "刚换密钥的商户",
              current: true,
              mode: "real",
              createdAt: Date.now() - 72 * hour,
              credential: "checking",
              stop: null,
            },
            {
              id: "merchant-2",
              label: "以前的商户",
              current: false,
              mode: "real",
              createdAt: Date.now() - 96 * hour,
              credential: "passed",
              stop: null,
            },
          ],
        }) satisfies AdminUserSending,
    );
    await openApp(page, `/admin/users?id=${recipientId}&part=sent`);
    await expect(pane.getByText("80 份", { exact: true })).toBeVisible();
    await expect(pane.getByText("每周 100 份，已用 40 份")).toBeVisible();
    await expect(pane.getByText("额度包还剩 20 / 50 份")).toBeVisible();
    await expect(pane.getByText("余额不足")).toBeVisible();
    await expect(pane.getByText(/旧商户/)).toBeVisible();
    // In the words its sender reads of it.
    await expect(pane.getByText("正在检查凭证")).toBeVisible();
    await expect(pane.getByRole("link", { name: "常用商户" })).toHaveAttribute(
      "href",
      "/admin/payments?merchant=merchant-1",
    );
    expect(latest.at(-1)?.get("authorId")).toBe(recipientId);
    await expect(
      pane.getByRole("listitem").filter({ hasText: "周末红包" }),
    ).toContainText("创建 · 1 人领到");
    // A draft has nobody to count yet.
    await expect(
      pane.getByRole("listitem").filter({ hasText: "还没发的" }),
    ).not.toContainText("人领到");
    await expect(
      pane.getByRole("link", { name: "全部 12 个" }),
    ).toHaveAttribute("href", `/admin/activities?author=${recipientId}`);
    // 刷新 reads the latest 红包 again too, not only the rest of the tab.
    const before = latest.length;
    await page.getByRole("button", { name: "刷新" }).click();
    await expect.poll(() => latest.length).toBe(before + 1);
  });

  test("用户：打赏卡停用要写原因，已经停用的说清楚", async ({ page }) => {
    let stopped = false;
    await mockSession(page, admin);
    const item = user(recipientId, "小满");
    await answer(page, "users", () => list([item]));
    await answer(page, `users/${recipientId}`, () => ({
      user: detailOf(item, {
        tips: {
          cards: [
            {
              code: "k7Q2mX",
              name: "个人页",
              style: "standard",
              active: !stopped,
              stoppedByAdmin: stopped,
              stopReason: stopped ? "刷单" : null,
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
      }),
    }));
    const stops: unknown[] = [];
    await page.route("**/api/admin/tip-cards/*/stop", (route) => {
      stops.push(route.request().postDataJSON());
      expect(route.request().headers()["x-csrf-token"]).toBe(csrfToken);
      stopped = true;
      return route.fulfill({ json: { stopped: true } });
    });
    await openApp(page, `/admin/users?id=${recipientId}`);
    const pane = page.getByRole("complementary", { name: "详情" });
    await pane.getByRole("button", { name: "打赏", exact: true }).click();
    await expect(pane.getByText("2 次，共 15 LDC")).toBeVisible();
    await expect(pane.getByText("站长停用：冒充别人收款")).toBeVisible();
    await pane.getByRole("button", { name: "停用打赏卡「个人页」" }).click();
    const dialog = page.getByRole("dialog", { name: "停用打赏卡「个人页」？" });
    await dialog.getByRole("textbox").fill("刷单");
    await dialog.getByRole("button", { name: "停用", exact: true }).click();
    await expect.poll(() => stops).toEqual([{ reason: "刷单" }]);
    await expect(dialog).toHaveCount(0);
    await expect(pane.getByText("站长停用：刷单")).toBeVisible();
  });

  test("用户：取消🐟额 PLUS 要写原因，没收到结果能再按一次；取消后写着哪天、为什么，🐟不变", async ({
    page,
  }) => {
    let ended = false;
    let owner = false;
    await mockSession(page, admin);
    const person = () =>
      user(recipientId, "小满", { username: "xiaoman", plus: !ended });
    await answer(page, "users", () => list([person()]));
    await answer(page, `users/${recipientId}`, () => ({
      user: detailOf(person()),
    }));
    await answer(page, `balance/users/${recipientId}`, () => ({
      account: {
        availableMinor: 1200,
        lockedMinor: 0,
        withdrawingMinor: 0,
        unclaimedMinor: 0,
      },
      member: ended
        ? null
        : {
            invitedBy: author,
            inviterId: "admin-1",
            viaLink: false,
            since: Date.now() - 48 * hour,
          },
      plusEnd: ended
        ? { at: Date.now(), reason: "转账太多", by: author }
        : null,
      plusOwner: owner,
      apiKeys: [],
      invitedCount: 2,
      items: [],
      nextCursor: null,
    }));
    const asked: unknown[] = [];
    await page.route(
      `**/api/admin/balance/users/${recipientId}/cancel-plus`,
      (route) => {
        asked.push(route.request().postDataJSON());
        expect(route.request().headers()["x-csrf-token"]).toBe(csrfToken);
        if (asked.length === 1) return route.abort("failed");
        ended = true;
        return route.fulfill({
          json: {
            member: null,
            ended: { at: Date.now(), reason: "转账太多", by: author },
          },
        });
      },
    );
    await openApp(page, `/admin/users?id=${recipientId}&part=fish`);
    const pane = page.getByRole("complementary", { name: "详情" });
    await expect(pane.getByText(/@linjian 邀请，.+开通/)).toBeVisible();
    // In the list and beside the name in the detail.
    await expect(page.getByTitle("🐟额 PLUS：受邀开通")).toHaveCount(2);
    await pane.getByRole("button", { name: "取消🐟额 PLUS" }).click();
    const dialog = page.getByRole("dialog", {
      name: "取消 @xiaoman 的🐟额 PLUS？",
    });
    await expect(
      dialog.getByText(/没有对所有人开放转入的时候，也不能再转入。🐟都还在/),
    ).toBeVisible();
    await expect(
      dialog.getByText(
        /以对方名义生成的通用链接还能用，要停就去“邀请”里停。要再开通，得由你按用户名重新邀请，通用链接不行。原因会显示给对方。/,
      ),
    ).toBeVisible();
    const press = dialog.getByRole("button", { name: "取消 PLUS" });
    await expect(press).toBeDisabled();
    await dialog.getByLabel("原因").fill("转账太多");
    await press.click();
    await expect(dialog.getByRole("alert")).toHaveText(
      "取消没有完成：网络或服务出了问题，结果还没确认。可以再试一次。",
    );
    await press.click();
    await expect(dialog).toHaveCount(0);
    expect(asked).toEqual([{ reason: "转账太多" }, { reason: "转账太多" }]);
    await expect(pane.getByText(/取消，原因：转账太多$/)).toBeVisible();
    await expect(
      pane.getByRole("button", { name: "取消🐟额 PLUS" }),
    ).toHaveCount(0);
    await expect(page.getByTitle("🐟额 PLUS：受邀开通")).toHaveCount(0);
    // Whom they invited stay, and so does what they have.
    await expect(pane.getByText("2 人")).toBeVisible();
    await expect(pane.getByRole("img", { name: "12.00" })).toBeVisible();

    // The 站长 has it anyway: nothing to press.
    ended = false;
    owner = true;
    await page.reload();
    await expect(pane.getByText(/@linjian 邀请，.+开通/)).toBeVisible();
    await expect(
      pane.getByRole("button", { name: "取消🐟额 PLUS" }),
    ).toHaveCount(0);
  });

  test("用户：个人令牌可以停用，没有 IP，别处先停了也说清楚", async ({
    page,
  }) => {
    const pane = await xiaoman(page);
    const token = (
      id: string,
      name: string,
      extra: Partial<AdminUserToken> = {},
    ): AdminUserToken => ({
      id,
      name,
      lastFour: "ab12",
      status: "active",
      createdAt: Date.now() - 48 * hour,
      expiresAt: Date.now() + 48 * hour,
      lastUsedAt: Date.now() - hour,
      useCount: 1234,
      revokedAt: null,
      revokeReason: null,
      ...extra,
    });
    let tokens = [token("token-1", "脚本"), token("token-2", "手表")];
    await answer(page, `users/${recipientId}/tokens`, () => ({ tokens }));
    const stops: unknown[] = [];
    await page.route("**/api/admin/personal-tokens/*/revoke", (route) => {
      stops.push(route.request().postDataJSON());
      expect(route.request().headers()["x-csrf-token"]).toBe(csrfToken);
      const id = new URL(route.request().url()).pathname.split("/").at(-2);
      tokens = tokens.map((item) =>
        item.id === id
          ? {
              ...item,
              status: "admin_revoked",
              revokedAt: Date.now(),
              revokeReason: "领得太频繁",
            }
          : item,
      );
      return id === "token-1"
        ? route.fulfill({ json: { personalToken: tokens[0] } })
        : route.fulfill({
            status: 409,
            json: {
              error: {
                code: "PERSONAL_TOKEN_STOPPED",
                message: "这个令牌已经停用",
              },
            },
          });
    });
    await openApp(page, `/admin/users?id=${recipientId}&part=tokens`);
    await expect(pane.getByText(/用过 1,234 次/).first()).toBeVisible();
    await pane.getByRole("button", { name: "停用令牌「脚本」" }).click();
    let dialog = page.getByRole("dialog", { name: "停用令牌「脚本」？" });
    // Nothing goes out without why.
    await expect(
      dialog.getByRole("button", { name: "停用", exact: true }),
    ).toBeDisabled();
    await dialog.getByRole("textbox").fill("领得太频繁");
    // Both presses of a double click: one request, and no refusal after it.
    await dialog
      .getByRole("button", { name: "停用", exact: true })
      .evaluate((button: HTMLElement) => {
        button.click();
        button.click();
      });
    await expect(dialog).toHaveCount(0);
    expect(stops).toEqual([{ reason: "领得太频繁" }]);
    await expect(pane.getByText("站长停用：领得太频繁")).toHaveCount(1);
    // Stopped from elsewhere meanwhile: said, with nothing left to press.
    await pane.getByRole("button", { name: "停用令牌「手表」" }).click();
    dialog = page.getByRole("dialog", { name: "停用令牌「手表」？" });
    await dialog.getByRole("textbox").fill("再停一次");
    await dialog.getByRole("button", { name: "停用", exact: true }).click();
    await expect(dialog.getByRole("alert")).toHaveText("这个令牌已经停用");
    await expect(dialog.getByRole("button", { name: /停用|再试/ })).toHaveCount(
      0,
    );
    await dialog.getByRole("button", { name: "关闭" }).click();
    await expect(pane.getByText("站长停用：领得太频繁")).toHaveCount(2);
  });

  test("用户：手机上换页签，页签留在原处", async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await xiaoman(page);
    await answer(page, `users/${recipientId}/tokens`, () => ({ tokens: [] }));
    await answer(page, `users/${recipientId}/joined`, () =>
      list(
        Array.from({ length: 20 }, (_, index) =>
          joined(`claim-${index}`, `第 ${index} 个`),
        ),
      ),
    );
    await openApp(page, `/admin/users?id=${recipientId}`);
    const dialog = page.getByRole("dialog", { name: "用户详情" });
    const tab = dialog.getByRole("button", { name: "令牌", exact: true });
    await expect(dialog.getByText("LINUX DO ID")).toBeVisible();
    const place = async () => Math.round((await tab.boundingBox())?.y ?? -1);
    // Past its way in.
    await page.waitForTimeout(400);
    const before = await place();
    await tab.click();
    await expect(dialog.getByText("没有建过个人令牌。")).toBeVisible();
    await page.waitForTimeout(400);
    expect(await place()).toBe(before);
    await dialog.getByRole("button", { name: "领到", exact: true }).click();
    await expect(dialog.getByText("第 19 个")).toBeAttached();
    await page.waitForTimeout(400);
    expect(await place()).toBe(before);
    // Nothing runs off the side.
    expect(
      await dialog.evaluate(
        (element) => element.scrollWidth - element.clientWidth,
      ),
    ).toBeLessThanOrEqual(0);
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
    // Those who owe: the API's negative, the same word in the address.
    await dialog.getByRole("button", { name: "🐟额为负" }).click();
    await expect.poll(() => queries.at(-1)?.get("fish")).toBe("negative");
    await expect(page).toHaveURL(/fish=negative/);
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
