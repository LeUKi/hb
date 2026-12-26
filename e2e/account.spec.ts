import { expect, type Locator, type Page, test } from "@playwright/test";
import type { Merchant } from "../packages/contracts/src";
import {
  csrfToken,
  identityButton,
  type MockUser,
  mockSession,
  openApp,
  shown,
  viewer,
} from "./support/app";

// 账号资料 /me and the 用户卡片, against a mocked API: what is to be done, what
// one part failing leaves standing, and that a part arriving late moves nothing.

const DAY = 86_400_000;
const iso = (ms: number) => new Date(Date.now() + ms).toISOString();
const withFish = { ...viewer, balance: true, linuxDoId: "128866" };

const merchant = (extra: Partial<Merchant> = {}) =>
  ({
    id: "m-e2e",
    label: "我的商户",
    usageStatus: "current",
    clientId: "client_e2e",
    pausedReason: null,
    credentialVerification: {
      status: "passed",
      credentialVersion: 1,
      checkedAt: iso(-DAY),
      nextCheckAt: null,
      reason: null,
    },
    ...extra,
  }) as unknown as Merchant;

const rejected = {
  status: "rejected",
  credentialVersion: 1,
  checkedAt: iso(-DAY),
  nextCheckAt: null,
  reason: "credentials",
} as const;

/** Where it is laid out: a part coming up is drawn some pixels under that. */
const layoutTop = (part: Locator) =>
  part.evaluate((element) => {
    let top = 0;
    for (
      let at: Element | null = element;
      at instanceof HTMLElement;
      at = at.offsetParent
    )
      top += at.offsetTop;
    return top;
  });

/** A draft whose 定时开放 did not open it, so long ago. */
const unopened = (id: string, title: string, ago: number) => ({
  id,
  title,
  status: "draft",
  participationMode: "password",
  totalCount: 10,
  claimedCount: 0,
  openedAt: null,
  deadlineAt: null,
  reward: { mode: "fixed", totalAmount: "10", unitAmount: "1", count: 10 },
  scheduleFailure: { at: iso(-ago), reason: "🐟额可用不够" },
});

const pointsKey = (id: string, status: string, key: object = {}) => ({
  system: {
    id,
    name: `积分 ${id}`,
    unit: "积分",
    step: 1,
    issuerName: "x",
    host: `api.a-long-hostname-for-${id}.example.org`,
    status,
  },
  key: {
    accountId: "1",
    accountUsername: "viewer",
    status: "ok",
    checkedAt: Date.now() - DAY,
    updatedAt: Date.now(),
    ...key,
  },
});

const tipCard = (code: string, active: boolean, week: object) => ({
  code,
  active,
  name: code,
  week,
});

type Answer = unknown | (() => unknown);
/** /me's reads; one given as null answers 503. Counts what was asked. */
async function mockMe(
  page: Page,
  user: MockUser,
  answers: Record<string, Answer> = {},
) {
  const all: Record<string, Answer> = {
    "": {
      user: { ...user, email: "viewer@example.test" },
      csrfToken,
    },
    "history-summary": {
      initiatedCount: 12,
      participatedCount: 48,
      sentAmount: "860.00",
      receivedAmount: "73.50",
    },
    activities: {
      items: [],
      nextCursor: null,
      total: 0,
      statusCounts: { all: 0, draft: 0, active: 0, ended: 0, archived: 0 },
    },
    "share-quota": { quota: { limited: false } },
    merchants: {
      items: [],
      nextCursor: null,
      currentMerchantId: null,
      canCreate: true,
      canSimulate: false,
    },
    tips: {
      cards: [],
      used: 0,
      limit: 3,
      enabled: false,
      plus: {},
      palettes: [],
      receiving: { available: true },
    },
    "rank-visibility": { sent: true, received: false },
    "personal-tokens": { items: [], max: 10 },
    "points-keys": { items: [] },
    ...answers,
  };
  const asked: Record<string, number> = {};
  await page.route(
    (url) => /^\/api\/me(\/|$)/.test(url.pathname),
    (route) => {
      const part = new URL(route.request().url()).pathname.slice(8);
      asked[part] = (asked[part] ?? 0) + 1;
      const answer = all[part];
      const body = typeof answer === "function" ? answer() : answer;
      return body === undefined || body === null
        ? route.fulfill({ status: 503, json: { error: { code: "HTTP_503" } } })
        : route.fulfill({ json: body as object });
    },
  );
  return asked;
}
const oneMerchant = (extra: Partial<Merchant> = {}) => ({
  items: [merchant(extra)],
  nextCursor: null,
  currentMerchantId: "m-e2e",
  canCreate: true,
  canSimulate: false,
});

const section = (page: Page, name: string) =>
  page.getByRole("region", { name, exact: true });

test.describe("账号资料：需要处理", () => {
  test("商户、定时开放、三方积分密钥各一行，点哪行去哪里；没有事就没有这一节", async ({
    page,
  }) => {
    await mockSession(page, withFish);
    await mockMe(page, withFish, {
      merchants: oneMerchant({
        pausedReason: "funds",
        fundsStopAt: iso(1.5 * DAY),
        credentialVerification: rejected,
      }),
      activities: {
        items: [
          unopened("11111111-1111-4111-8111-111111111111", "周末红包", DAY),
          unopened("22222222-2222-4222-8222-222222222222", "旧的", 9 * DAY),
        ],
        nextCursor: null,
        total: 2,
        statusCounts: { all: 2, draft: 2, active: 0, ended: 0, archived: 0 },
      },
      "points-keys": {
        items: [
          pointsKey("a", "online", { status: "invalid" }),
          // Its page cannot change the key now: nothing to do.
          pointsKey("b", "retired", { status: "invalid" }),
          pointsKey("c", "online"),
        ],
      },
    });
    await openApp(page, "/me");
    const rows = section(page, "需要处理").getByRole("link");
    await expect(rows).toHaveCount(4);
    await expect(rows.nth(0)).toContainText("商户余额不足");
    await expect(rows.nth(0)).toContainText(
      /前没有补足，未发放的奖励会终止发放，进行中的红包也会结束。/,
    );
    await expect(rows.nth(0)).toHaveAttribute("href", "/merchant");
    await expect(rows.nth(1)).toContainText("LDC 商户的凭证未通过");
    await expect(rows.nth(1)).toHaveAttribute("href", "/merchant");
    await expect(rows.nth(2)).toContainText("「周末红包」定时开放没有成功");
    await expect(rows.nth(2)).toContainText("🐟额可用不够。");
    await expect(rows.nth(3)).toContainText("「积分 a」的密钥已失效");
    // Until when is said once, up there; the section itself says it stopped.
    const shop = section(page, "LDC 商户");
    await expect(shop).toContainText("商户余额不足");
    await expect(shop).not.toContainText("自动重试至");
    await expect(shop).toContainText("需要重新填写密钥");
    await rows.nth(3).click();
    await expect(page).toHaveURL(/\/points\/a#my-key$/);
  });

  test("密钥换好了、发放还没恢复：不再说凭证未通过", async ({ page }) => {
    await mockSession(page, viewer);
    // Why the last payment stopped stays until the next one goes.
    await mockMe(page, viewer, {
      merchants: oneMerchant({ pausedReason: "credentials" }),
    });
    await openApp(page, "/me");
    await expect(section(page, "LDC 商户")).toContainText("凭证检查通过");
    await expect(section(page, "LDC 商户")).not.toContainText("发放已暂停");
    await expect(section(page, "需要处理")).toHaveCount(0);
    await identityButton(page).click();
    await expect(
      page.getByRole("link", { name: /LDC 商户配置/ }),
    ).toContainText("/merchant");
  });

  test("页面显示以后才到的不插到顶上，写在自己那一节", async ({ page }) => {
    await mockSession(page, viewer);
    await mockMe(page, viewer);
    await page.route("**/api/me/merchants", async (route) => {
      await new Promise((resolve) => setTimeout(resolve, 1500));
      return route.fulfill({
        json: oneMerchant({ fundsStopAt: iso(1.5 * DAY) }),
      });
    });
    await openApp(page, "/me");
    await expect(section(page, "资料")).toBeVisible();
    await expect(section(page, "LDC 商户")).toHaveCount(0);
    await expect(section(page, "LDC 商户")).toContainText("将自动重试至");
    await expect(section(page, "需要处理")).toHaveCount(0);
  });

  test("今日额度用完会自己继续：只在商户一节写什么时候", async ({ page }) => {
    await mockSession(page, viewer);
    await mockMe(page, viewer, {
      merchants: oneMerchant({ pausedReason: "quota" }),
    });
    await openApp(page, "/me");
    await expect(section(page, "LDC 商户")).toContainText(
      /今日.*额度.*0 点.*自动继续/,
    );
    await expect(section(page, "需要处理")).toHaveCount(0);
  });
});

test.describe("账号资料：一样读不到，别的照常", () => {
  test("红包合计和商户读失败：各在自己那一节说，按一个重试都重读", async ({
    page,
  }) => {
    await mockSession(page, viewer);
    let up = false;
    const asked = await mockMe(page, viewer, {
      "history-summary": () =>
        up
          ? {
              initiatedCount: 3,
              participatedCount: 1,
              sentAmount: "11.00",
              receivedAmount: "3.54",
            }
          : null,
      merchants: () => (up ? oneMerchant() : null),
      // Nobody is told of keys they never had.
      "points-keys": null,
    });
    await openApp(page, "/me");
    await expect(section(page, "红包")).toContainText("红包合计读取失败。");
    await expect(section(page, "LDC 商户")).toContainText("LDC 商户读取失败。");
    await expect(page.getByText("三方积分密钥")).toHaveCount(0);
    await expect(section(page, "资料")).toContainText("viewer@example.test");
    await expect(page.getByRole("button", { name: "退出登录" })).toBeVisible();
    up = true;
    const before = asked.merchants ?? 0;
    await section(page, "红包").getByRole("button", { name: "重试" }).click();
    await expect(section(page, "红包")).toContainText("11.00 LDC");
    await expect(section(page, "LDC 商户")).toContainText("我的商户");
    expect(asked.merchants).toBe(before + 1);
  });

  test("数字 ID 和隐私邮箱读失败：只有这两行说", async ({ page }) => {
    await mockSession(page, viewer);
    await mockMe(page, viewer, { "": null });
    await openApp(page, "/me");
    const rows = section(page, "资料");
    await expect(rows.getByText("读取失败")).toHaveCount(2);
    await expect(rows).toContainText(viewer.id);
    await expect(section(page, "红包")).toContainText("860.00 LDC");
  });

  test("这一页的两样都读不到：整页说一次", async ({ page }) => {
    await mockSession(page, viewer);
    await mockMe(page, viewer, { "": null, "history-summary": null });
    await openApp(page, "/me");
    await expect(
      page.getByRole("heading", { level: 1, name: "读取失败" }),
    ).toBeVisible();
    await expect(page.getByRole("button", { name: "重试" })).toHaveCount(1);
  });
});

test.describe("账号资料：各节", () => {
  test("参与的红包和我参与的一样多，领到里还没到账的是链接，本月的接在合计后面", async ({
    page,
  }) => {
    await mockSession(page, viewer);
    await mockMe(page, viewer, {
      "history-summary": {
        initiatedCount: 12,
        participatedCount: 48,
        // 代码判定 ones played and with no claim: 我参与的 lists them too.
        playedCount: 5,
        sentAmount: "860.00",
        receivedAmount: "73.50",
        pendingAmount: "10.00",
        pendingCount: 3,
        sentThisMonth: "46.00",
        receivedThisMonth: "6.00",
      },
    });
    await openApp(page, "/me");
    const panel = section(page, "红包");
    await expect(panel).toContainText(/参与的红包\s*53 个/);
    await expect(panel).toContainText("大家领到的合计，本月 46.00 LDC");
    await expect(
      panel.getByRole("link", { name: "其中 10.00 LDC 还没到账" }),
    ).toHaveAttribute("href", "/history?tab=joined&filter=waiting");
  });

  test("都到账了、这个月没有：只写合计", async ({ page }) => {
    await mockSession(page, viewer);
    await mockMe(page, viewer, {
      "history-summary": {
        initiatedCount: 12,
        participatedCount: 48,
        sentAmount: "860.00",
        receivedAmount: "73.50",
        pendingAmount: "0.00",
        pendingCount: 0,
        sentThisMonth: "0.00",
        receivedThisMonth: "6.00",
      },
    });
    await openApp(page, "/me");
    const panel = section(page, "红包");
    await expect(shown(page, "大家领到的合计")).toBeVisible();
    await expect(shown(page, "领取和中奖的合计，本月 6.00 LDC")).toBeVisible();
    await expect(panel).not.toContainText("还没到账");
  });

  test("打赏：近 7 天算上停用的卡，收不了时有去处", async ({ page }) => {
    await mockSession(page, viewer);
    await mockMe(page, viewer, {
      tips: {
        cards: [
          tipCard("a", true, { count: 6, amountMinor: 5800 }),
          tipCard("b", false, { count: 9, amountMinor: 9000 }),
        ],
        used: 1,
        limit: 3,
        enabled: true,
        plus: {},
        palettes: [],
        receiving: { available: false, reason: "none" },
      },
    });
    await openApp(page, "/me");
    const tips = section(page, "打赏");
    await expect(tips).toContainText("1 张在用");
    await expect(tips).toContainText("148 LDC");
    await expect(tips).toContainText("15 次");
    await expect(tips.getByRole("link", { name: "去配置" })).toHaveAttribute(
      "href",
      "/merchant",
    );
  });

  test("打赏：没建过卡的先不提醒没配商户", async ({ page }) => {
    await mockSession(page, viewer);
    await mockMe(page, viewer, {
      tips: {
        cards: [],
        used: 0,
        limit: 3,
        enabled: true,
        plus: {},
        palettes: [],
        receiving: { available: false, reason: "none" },
      },
    });
    await openApp(page, "/me");
    const tips = section(page, "打赏");
    await expect(tips.getByRole("link", { name: "新建打赏卡" })).toBeVisible();
    await expect(tips).not.toContainText("LDC 商户");
  });

  test("个人令牌：没调用过不画图，没被限流过不写限流说明", async ({ page }) => {
    await mockSession(page, viewer);
    const bucket = { read: 0, square: 0, claim: 0, identity: 0, judge: 0 };
    let day = { ...bucket, limited: 0, paused: 0 };
    await mockMe(page, viewer, {
      "personal-tokens": {
        items: [
          {
            id: "t1",
            name: "脚本",
            lastFour: "a9Xk",
            status: "active",
            createdAt: Date.now(),
            expiresAt: Date.now() + 9 * DAY,
            lastUsedAt: null,
            lastUsedIp: null,
            useCount: 0,
            revokedAt: null,
            revokeReason: null,
          },
        ],
        max: 10,
      },
      "personal-tokens/usage": () => ({
        usage: {
          available: true,
          hours: [{ at: iso(0), ...day }],
          days: [{ at: iso(0), ...day }],
          tokens: [],
        },
        limits: {},
      }),
    });
    const tokens = section(page, "个人令牌");
    const usage = page.waitForResponse("**/api/me/personal-tokens/usage");
    await openApp(page, "/me");
    await usage;
    await expect(tokens).toContainText("脚本");
    await expect(tokens.getByRole("button", { name: "30 天" })).toHaveCount(0);
    day = { ...day, read: 4 };
    await openApp(page, "/me");
    await expect(tokens).toContainText("最近 24 小时 4 次");
    await expect(tokens).not.toContainText("每个账号每分钟最多");
    day = { ...day, limited: 2 };
    await openApp(page, "/me");
    await expect(tokens).toContainText("每个账号每分钟最多");
  });

  test("个人令牌的用量图晚到：位置先占着，下面的不动", async ({ page }) => {
    await mockSession(page, viewer);
    const day = {
      at: iso(0),
      read: 4,
      square: 0,
      claim: 0,
      identity: 0,
      judge: 0,
      limited: 0,
      paused: 0,
    };
    await mockMe(page, viewer, {
      "personal-tokens": {
        items: [
          {
            id: "t1",
            name: "脚本",
            lastFour: "a9Xk",
            status: "active",
            createdAt: Date.now() - DAY,
            expiresAt: Date.now() + 9 * DAY,
            lastUsedAt: Date.now() - DAY,
            lastUsedIp: null,
            useCount: 4,
            revokedAt: null,
            revokeReason: null,
          },
        ],
        max: 10,
      },
      "personal-tokens/usage": {
        usage: { available: true, hours: [day], days: [day], tokens: [] },
        limits: {},
      },
    });
    let answer = () => {};
    const late = new Promise<void>((resolve) => {
      answer = resolve;
    });
    await page.route("**/api/me/personal-tokens/usage", async (route) => {
      await late;
      return route.fallback();
    });
    await openApp(page, "/me");
    const top = () => layoutTop(page.locator("#me-profile"));
    await expect(
      page.getByRole("status", { name: "正在读取用量" }),
    ).toBeVisible();
    await page.waitForTimeout(600);
    const first = await top();
    answer();
    await expect(section(page, "个人令牌")).toContainText("最近 24 小时 4 次");
    await page.waitForTimeout(600);
    expect(Math.abs((await top()) - first)).toBeLessThan(3);
  });

  test("手机上：几节晚一点到，下面的不动；密钥的域名不压到标签", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await mockSession(page, viewer);
    await mockMe(page, viewer, {
      merchants: oneMerchant({ pausedReason: "funds" }),
      "points-keys": {
        items: [pointsKey("a", "online", { status: "invalid" })],
      },
    });
    for (const part of ["merchants", "share-quota", "points-keys", "tips"])
      await page.route(`**/api/me/${part}`, async (route) => {
        await new Promise((resolve) => setTimeout(resolve, 200));
        return route.fallback();
      });
    await openApp(page, "/me");
    const top = () => layoutTop(page.locator("#me-personal-tokens"));
    const first = await top();
    await page.waitForTimeout(1200);
    expect(Math.abs((await top()) - first)).toBeLessThan(2);
    await expect(section(page, "LDC 商户")).toBeVisible();
    const row = section(page, "三方积分密钥").getByRole("link");
    await expect(row).toContainText("点开更换密钥");
    const [host, chip] = await Promise.all([
      row.getByText(/example\.org/).boundingBox(),
      row.getByText("已失效", { exact: true }).boundingBox(),
    ]);
    expect((host?.x ?? 0) + (host?.width ?? 0)).toBeLessThanOrEqual(
      chip?.x ?? 0,
    );
  });
});

test.describe("用户卡片", () => {
  test("商户余额不足、凭证未通过写在 LDC 商户配置那一行，一分钟内不重读", async ({
    page,
  }) => {
    await mockSession(page, viewer);
    let state: Partial<Merchant> = { fundsStopAt: iso(DAY) };
    const asked = await mockMe(page, viewer, {
      merchants: () => oneMerchant(state),
    });
    await openApp(page, "/help");
    const row = page.getByRole("link", { name: /LDC 商户配置/ });
    await identityButton(page).click();
    await expect(row).toContainText("余额不足");
    const asks = asked.merchants;
    await page.keyboard.press("Escape");
    await expect(row).toHaveCount(0);
    await identityButton(page).click();
    await expect(row).toContainText("余额不足");
    expect(asked.merchants).toBe(asks);
    // Both at once: the one that stops new 红包 too.
    state = { ...state, credentialVerification: rejected };
    await page.keyboard.press("Escape");
    await expect(row).toHaveCount(0);
    await openApp(page, "/help");
    await identityButton(page).click();
    await expect(row).toContainText("凭证未通过");
    // The day's limit passes by itself: nothing to say here.
    state = { pausedReason: "quota" };
    await page.keyboard.press("Escape");
    await expect(row).toHaveCount(0);
    await openApp(page, "/help");
    await identityButton(page).click();
    await page.waitForTimeout(400);
    await expect(row).toContainText("/merchant");
  });
});
