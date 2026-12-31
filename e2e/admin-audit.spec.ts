import { expect, type Page, test } from "@playwright/test";
import type {
  AdminAuditEntry,
  AdminUserDetail,
  AdminUserToken,
} from "../packages/contracts/src";
import { admin, answer, list, mockAdminBasics } from "./support/admin";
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

/** 小满, as 用户's detail has them. */
const person = {
  id: "owner-2",
  externalId: "1002",
  username: "xiaoman",
  displayName: "小满",
  avatarUrl: null,
  active: true,
  admin: false,
  createdAt: noon(9),
  lastLoginAt: noon(1),
  trustLevel: 2,
  silenced: false,
  profileSeenAt: noon(1),
  fish: null,
  plus: false,
  counts: {
    authoredActivities: 0,
    claims: 0,
    registrations: 0,
    merchants: 0,
    paymentTasks: 0,
  },
  lastSeenAt: noon(1),
  amounts: { sent: "0.00", received: "0.00" },
  tips: { cards: [], received: { count: 0, amountMinor: 0 }, given: 0 },
} satisfies AdminUserDetail;
const minis = {
  noticesOn: true,
  opening: true,
  draw: true,
  square: true,
  sendOn: true,
};
const platform = { clientId: "hb_platform", credentialVersion: 1 };
/** Something done to 小满's 🐟额, its row in 🐟额's own records. */
const fish = (
  type: AdminAuditEntry["type"],
  id: string,
  balance: Partial<NonNullable<AdminAuditEntry["balance"]>>,
) =>
  entry(type, 1, {
    id,
    balance: {
      userId: "owner-2",
      name: "小满",
      action: "add",
      amountMinor: 1200,
      reason: null,
      ...balance,
    },
  });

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
  entry("backend_stop", 0, {
    backend: {
      origin: "https://game.example.com",
      action: "stop_with_hongbao",
      reason: "乱改结果",
    },
  }),
  entry("tip_stop", 1, {
    tipCard: {
      code: "ABC",
      name: "请我喝茶",
      ownerId: "owner-1",
      reason: "冒充别人收款",
    },
  }),
  fish("balance_adjustment", "adjustment-1", { reason: "活动补偿" }),
  fish("balance_adjustment", "adjustment-2", {
    action: "deduct",
    amountMinor: 550,
    reason: "多发了",
  }),
  // The 站长's own: its reason only says the same again.
  fish("balance_adjustment", "adjustment-3", {
    userId: admin.id,
    name: admin.displayName,
    amountMinor: 10_000,
    reason: "给自己补加",
  }),
  fish("topup_confirm", "topup-1", {
    action: "confirm",
    amountMinor: 880,
    reason: "Credit 后台核对过",
  }),
  fish("withdrawal_release", "withdrawal-1", {
    action: "release",
    reason: "Credit 站查过没有订单",
  }),
  fish("plus_cancel", "end-1", {
    action: "cancel_plus",
    amountMinor: null,
    reason: "转卖名额",
  }),
  entry("token_stop", 1, {
    token: {
      ownerId: "owner-2",
      ownerName: "小满",
      name: "备份脚本",
      reason: "请求太多",
    },
  }),
  entry("payment_pause", 1, { pause: { reason: "核对账目" } }),
  entry("judge_square", 1, {
    judge: { ...judge, action: "take_down", reason: "抄袭" },
  }),
  entry("judge_square", 1, { judge: { ...judge, action: "move", n: 2 } }),
  entry("judge_square", 1, { judge: { ...judge, action: "feature" } }),
  entry("judge_square", 1, { judge: { ...judge, action: "feature", n: 5 } }),
  entry("judge_square", 1, { judge: { ...judge, action: "version", n: 6 } }),
  entry("judge_square", 1, { judge: { ...judge, action: "pin", n: 7 } }),
  entry("judge_square", 1, { judge: { ...judge, action: "follow" } }),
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
  entry("mini_settings", 5, {
    previousVersion: 3,
    nextVersion: 4,
    before: { ...minis, noticesOn: false, board: "没有" },
    after: { ...minis, board: "「今晚十点维护」（小程序首页）" },
  }),
  entry("notice_settings", 5, {
    previousVersion: 1,
    nextVersion: 2,
    before: { anyGapSeconds: 20, cloudflareMonthlyCap: 3000 },
    after: { anyGapSeconds: 30, cloudflareMonthlyCap: 2000 },
  }),
  entry("personal_token_settings", 5, {
    previousVersion: 1,
    nextVersion: 2,
    before: { enabled: true },
    after: { enabled: false },
  }),
  entry("points_settings", 5, {
    previousVersion: 1,
    nextVersion: 2,
    before: { enabled: false },
    after: { enabled: true },
  }),
  entry("platform_app", 5, {
    previousVersion: 1,
    nextVersion: 2,
    before: { ...platform, label: "🐟额" },
    after: { ...platform, label: "🐟额 平台", credentialVersion: 2 },
  }),
  // Made: there was nothing to have changed from.
  entry("platform_app", 5, {
    nextVersion: 1,
    after: { ...platform, label: "🐟额" },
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
      settings.getByText("每月判定器上限 1,000 份 → 2,000 份"),
    ).toBeVisible();
    await expect(settings).toHaveAttribute(
      "href",
      "/admin/judge?part=settings",
    );
    for (const [text, href] of [
      ["停用代码判定红包「猜灯谜」", `/admin/activities?id=${activityId}`],
      ["停用红包「猜灯谜」的附带网页", `/admin/activities?id=${activityId}`],
      [
        "停用后端和用到它的红包：https://game.example.com",
        "/admin/judge?part=backends",
      ],
      ["冒充别人收款", "/admin/users?id=owner-1"],
      ["撤下判定器「猜数字」", `/judges/${judgeId}`],
      ["判定器「猜数字」在精选里移到第 2 位", `/judges/${judgeId}`],
      ["判定器「猜数字」选入精选，自动用最新版", `/judges/${judgeId}`],
      ["判定器「猜数字」选入精选，第 5 版", `/judges/${judgeId}`],
      ["判定器「猜数字」的精选换成第 6 版", `/judges/${judgeId}`],
      ["判定器「猜数字」的精选固定在第 7 版", `/judges/${judgeId}`],
      ["判定器「猜数字」的精选改成自动用最新版", `/judges/${judgeId}`],
      // Merged since: the one it went into.
      ["「深色模式」标为「夜间模式」的重复", `/admin/roadmap?id=${targetId}`],
      ["首页 8 秒 → 5 秒", "/admin/settings?part=claim"],
      ["开放微通知 关 → 开", "/admin/settings?part=mini"],
      ["任意两封之间 20 秒 → 30 秒", "/admin/settings?part=notice"],
      ["允许用个人令牌 开 → 关", "/admin/settings?part=tokens"],
      ["三方积分红包 关 → 开", "/admin/points"],
      ["名称 🐟额 → 🐟额 平台", "/admin/settings?part=app"],
      ["新建平台应用「🐟额」", "/admin/settings?part=app"],
      [
        "给 小满 补加 12.00 🐟",
        "/admin/balance?status=adjustments&id=adjustment-1",
      ],
      [
        "从 小满 扣回 5.50 🐟",
        "/admin/balance?status=adjustments&id=adjustment-2",
      ],
      [
        "给自己补加 100.00 🐟",
        "/admin/balance?status=adjustments&id=adjustment-3",
      ],
      ["确认 小满 的转入到账，8.80 🐟", "/admin/balance?status=all&id=topup-1"],
      [
        "结束 小满 的转出 12.00 🐟",
        "/admin/balance?status=withdrawals&id=withdrawal-1",
      ],
      ["取消 小满 的🐟额 PLUS", "/admin/users?id=owner-2&part=fish"],
      [
        "停用 小满 的个人令牌「备份脚本」",
        "/admin/users?id=owner-2&part=tokens",
      ],
      ["暂停真实付款", "/admin"],
    ] as const)
      await expect(
        page.getByRole("link").filter({ hasText: text }),
      ).toHaveAttribute("href", href);
    // Beside them, what is only words: a 公告 whole, which 版 of the key.
    for (const text of [
      "公告 没有 → 「今晚十点维护」（小程序首页）",
      "Cloudflare 每月最多发 3,000 封 → 2,000 封",
      "密钥 第 1 版 → 第 2 版",
      "Client ID 是 hb_platform",
    ])
      await expect(page.getByText(text, { exact: true })).toBeVisible();
    // Each reason under its line; the 站长's own has none to say.
    for (const reason of [
      "活动补偿",
      "多发了",
      "Credit 后台核对过",
      "Credit 站查过没有订单",
      "转卖名额",
      "请求太多",
      "核对账目",
    ])
      await expect(page.getByText(reason, { exact: true })).toBeVisible();
    await expect(page.getByText("给自己补加", { exact: true })).toHaveCount(0);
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
    await groups.getByRole("button", { name: "🐟额" }).click();
    await expect.poll(() => seen.at(-1)?.get("type")).toBe("balance");
    await groups.getByRole("button", { name: "设置" }).click();
    await expect(page).toHaveURL(/\/admin\/audit\?type=settings$/);
    await expect.poll(() => seen.at(-1)?.get("type")).toBe("settings");

    await page.getByRole("button", { name: "筛选" }).click();
    const filters = page.getByRole("dialog", { name: "筛选操作记录" });
    // The whole of 设置 is on: the others off leaves two.
    for (const kind of [
      "口令尝试间隔",
      "发放份数",
      "平台应用",
      "私信通知",
      "社区小程序",
      "个人令牌",
      "三方积分开关",
    ])
      await filters.getByRole("button", { name: kind, exact: true }).click();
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

  /**
   * 操作记录 is kept 15 s: what the 站长 does meanwhile must be there when
   * they come back. Opens it, goes to `path` with no reload, does `act`,
   * and comes back to a list that has one more line.
   */
  const comesBackWith = async (
    page: Page,
    path: string,
    line: AdminAuditEntry,
    text: string,
    act: () => Promise<void>,
  ) => {
    let done = false;
    await answer(page, "audit", () => list(done ? [line] : []));
    const go = (to: string) =>
      page.evaluate((url) => window.history.pushState(null, "", url), to);
    await openApp(page, "/admin/audit");
    await expect(page.getByText(/都会记在这里。$/)).toBeVisible();
    await go(path);
    done = true;
    await act();
    await go("/admin/audit");
    await expect(page.getByText(text)).toBeVisible();
  };

  test("停用了个人令牌，回到操作记录就有这一行", async ({ page }) => {
    await mockAdminBasics(page);
    await answer(page, "users", () => list([]));
    await answer(page, "users/owner-2", () => ({ user: person }));
    const token = {
      id: "token-1",
      name: "备份脚本",
      lastFour: "ab12",
      status: "active",
      createdAt: noon(2),
      expiresAt: Date.now() + 5 * day,
      lastUsedAt: null,
      useCount: 0,
      revokedAt: null,
      revokeReason: null,
    } satisfies AdminUserToken;
    await answer(page, "users/owner-2/tokens", () => ({ tokens: [token] }));
    await answer(page, "personal-tokens/token-1/revoke", () => ({
      personalToken: token,
    }));
    await comesBackWith(
      page,
      "/admin/users?id=owner-2&part=tokens",
      entry("token_stop", 0, {
        token: {
          ownerId: "owner-2",
          ownerName: "小满",
          name: "备份脚本",
          reason: "请求太多",
        },
      }),
      "停用 小满 的个人令牌「备份脚本」",
      async () => {
        await page
          .getByRole("button", { name: "停用令牌「备份脚本」" })
          .click();
        const dialog = page.getByRole("dialog", {
          name: "停用令牌「备份脚本」？",
        });
        await dialog.getByRole("textbox").fill("请求太多");
        await dialog.getByRole("button", { name: "停用", exact: true }).click();
        await expect(dialog).toHaveCount(0);
      },
    );
  });

  test("给人补加了，回到操作记录就有这一行", async ({ page }) => {
    await mockAdminBasics(page);
    await answer(page, "users", () => list([]));
    await answer(page, "users/owner-2", () => ({ user: person }));
    await answer(page, "balance/users/owner-2/adjustments", () => ({
      adjustment: { id: "adjustment-1" },
      account: { availableMinor: 1200, lockedMinor: 0 },
    }));
    await comesBackWith(
      page,
      "/admin/users?id=owner-2&part=fish",
      fish("balance_adjustment", "adjustment-1", { reason: "活动补偿" }),
      "给 小满 补加 12.00 🐟",
      async () => {
        await page.getByRole("button", { name: "调整🐟额" }).click();
        const dialog = page.getByRole("dialog", { name: "调整🐟额" });
        await dialog.getByLabel("数量").fill("12");
        await dialog.getByLabel("原因").fill("活动补偿");
        await dialog.getByRole("button", { name: "补加" }).last().click();
        await expect(dialog).toHaveCount(0);
      },
    );
  });

  test("给自己补加了，回到操作记录就有这一行", async ({ page }) => {
    await mockSession(page, { ...admin, balance: true, balancePlus: true });
    await page.route("**/api/me/balance?**", (route) =>
      route.fulfill({
        json: {
          settings: {
            version: 1,
            topupEnabled: false,
            withdrawEnabled: false,
            topupFeePercent: 12,
            withdrawFeePercent: 12,
            withdrawMaxMinor: 100_000,
            topupMinMinor: 100,
            topupMaxMinor: 200_000,
            topupDailyHintMinor: 80_000,
            withdrawMinMinor: 100,
            hongbaoEnabled: true,
            transferEnabled: false,
            transferToCreditBlock: "WITHDRAW_DISABLED",
          },
          account: {
            availableMinor: 0,
            lockedMinor: 0,
            withdrawingMinor: 0,
            unclaimedMinor: 0,
            scheduledMinor: 0,
          },
          access: { topup: false, invite: true, owner: true, transfer: false },
          plus: {
            plus: true,
            owner: true,
            invitedBy: null,
            since: null,
            ended: null,
            features: [],
            featureCount: 0,
            topupOpen: false,
          },
          openTopups: 0,
          items: [],
          nextCursor: null,
        },
      }),
    );
    await page.route("**/api/me/balance/owner-adjustments", (route) =>
      route.fulfill({ json: { adjustment: { id: "adjustment-3" } } }),
    );
    await comesBackWith(
      page,
      "/balance",
      fish("balance_adjustment", "adjustment-3", {
        userId: admin.id,
        name: admin.displayName,
        amountMinor: 10_000,
        reason: "给自己补加",
      }),
      "给自己补加 100.00 🐟",
      async () => {
        await page.getByRole("button", { name: "补加", exact: true }).click();
        const dialog = page.getByRole("dialog", { name: "补加🐟额" });
        await dialog.getByLabel("补加数量").fill("100");
        await dialog.getByRole("button", { name: "补加", exact: true }).click();
        await expect(dialog).toHaveCount(0);
      },
    );
  });

  test("确认到账以后，回到操作记录就有这一行", async ({ page }) => {
    await mockAdminBasics(page);
    const id = "aaaaaaaa-1111-4222-8333-000000000001";
    const item = {
      topup: {
        id,
        businessNo: "hb.lafi.sh_in_1",
        status: "pending",
        flag: null,
        debitMinor: 1000,
        feeMinor: 120,
        creditMinor: 880,
        feePercent: 12,
        externalOrderId: null,
        createdAt: noon(1),
        creditedAt: null,
      },
      user: {
        id: "owner-2",
        username: "xiaoman",
        displayName: "小满",
        avatarUrl: null,
      },
      lastCheckResult: null,
    };
    // What the page needs beside its list.
    const none = { count: 0, minor: 0 };
    await answer(page, "balance/overview", () => ({
      heldMinor: 0,
      availableMinor: 0,
      hongbaoMinor: 0,
      ownerMinor: 0,
      negative: none,
      recentTopupMinor: 0,
      platformApp: { status: "passed" },
      attention: { topups: 0, withdrawals: 0 },
      sending: none,
      paying: none,
    }));
    await answer(page, "balance/flow", () => ({ days: [] }));
    await answer(page, "balance/topups", () => list([item]));
    await answer(page, `balance/topups/${id}`, () => ({
      ...item,
      member: null,
      clientId: "platform-app",
      credentialVersion: 1,
      deducted: null,
      creditedByAdmin: null,
      checks: [],
    }));
    await answer(page, `balance/topups/${id}/confirm`, () => ({
      topup: item.topup,
    }));
    await comesBackWith(
      page,
      `/admin/balance?status=all&id=${id}`,
      fish("topup_confirm", id, {
        action: "confirm",
        amountMinor: 880,
        reason: "Credit 后台核对过",
      }),
      "确认 小满 的转入到账，8.80 🐟",
      async () => {
        await page.getByRole("button", { name: "确认到账" }).click();
        const dialog = page.getByRole("dialog", { name: "确认到账" });
        await dialog.getByLabel("原因").fill("Credit 后台核对过");
        await dialog.getByRole("button", { name: "确认到账" }).click();
        await expect(dialog).toHaveCount(0);
      },
    );
  });

  test("开了三方积分红包，回到操作记录就有这一行", async ({ page }) => {
    await mockAdminBasics(page);
    const settings = { enabled: false, version: 1, updatedAt: noon(5) };
    await answer(page, "points", () => ({ settings, systems: [] }));
    await answer(page, "points/settings", () => ({
      settings: { ...settings, enabled: true, version: 2 },
    }));
    await comesBackWith(
      page,
      "/admin/points",
      entry("points_settings", 0, {
        before: { enabled: false },
        after: { enabled: true },
      }),
      "三方积分红包 关 → 开",
      async () => {
        const saved = page.waitForResponse("**/api/admin/points/settings");
        await page.getByRole("switch", { name: "三方积分红包" }).click();
        await saved;
      },
    );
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
    await page
      .getByRole("group", { name: "看哪些操作" })
      .getByRole("button", { name: "全部" })
      .click();
    // The lines read a moment ago are kept: read again.
    await page.reload();
    await expect(
      page.getByText("停用红包、改网站设置、给人补加或扣回🐟，都会记在这里。"),
    ).toBeVisible();
  });
});
