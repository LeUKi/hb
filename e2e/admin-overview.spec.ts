import { expect, test } from "@playwright/test";
import type {
  AdminDays,
  AdminJobRun,
  AdminOverview,
} from "../packages/contracts/src";
import {
  admin,
  answer,
  hour,
  list,
  mockAdminBasics,
  payment,
} from "./support/admin";
import { mockSession, omniboxInput, openApp } from "./support/app";

// 网站管理 · 概览 against a mocked admin API (support/admin.ts).

const job = (
  name: AdminJobRun["job"],
  now: number,
  extra: Partial<AdminJobRun> = {},
): AdminJobRun => ({
  job: name,
  state: "ok",
  startedAt: now - 60_000,
  finishedAt: now - 58_000,
  since: null,
  failure: null,
  ...extra,
});

/** Nothing to do, everything on. */
const quiet = (now: number): AdminOverview => {
  const on = { allowed: true, blockers: [] };
  const none = { count: 0, since: null };
  return {
    readAt: now,
    runtime: {
      environment: "production",
      realPayments: on,
      realActivityOpening: on,
      realClaims: on,
      timedDraw: on,
      platformKeyFailed: false,
    },
    waiting: {
      activities: { draws: 0 },
      payments: { stuck: 0, attention: 0 },
      balance: { topups: 0, withdrawals: 0 },
      points: { count: 0 },
    },
    reminders: {
      overdue: none,
      undelivered: none,
      funds: { merchants: 0, payments: 0, since: null },
      quota: { merchants: 0, payments: 0 },
      conversionsRefused: 0,
      requests: 0,
    },
    openPayments: 0,
    jobs: [job("payments", now), job("activities", now)],
  };
};

const days = (): AdminDays => ({
  readAt: Date.now(),
  days: Array.from({ length: 30 }, (_, index) => ({
    day: new Date(Date.UTC(2026, 10, 27 + index)).toISOString().slice(0, 10),
    opened: 40 + index,
    claims: 910 + 10 * index,
    people: 500 + index,
    amount: `${300 + index}.50`,
    failed: 1 + index,
    users: index,
  })),
  totals: { users: 8000, opened: 5000, drafts: 120, payments: 49_000 },
});

const failure = (subject: string, at: number) => ({
  id: subject,
  kind: "draw",
  subject,
  reason: "对方关了邮件",
  createdAt: new Date(at).toISOString(),
});

test.describe("网站管理", () => {
  test.beforeEach(({ page }) => mockAdminBasics(page));

  test("概览：要处理的和页签上的数字一样，点开是筛好的列表；慢的放在下面，不算进去", async ({
    page,
  }) => {
    await mockSession(page, admin);
    const now = Date.now();
    await answer(page, "days", () => days());
    await answer(page, "overview", () => ({
      ...quiet(now),
      runtime: {
        ...quiet(now).runtime,
        realPayments: { allowed: false, blockers: ["LDC_STOP_SENDS"] },
      },
      waiting: {
        activities: { draws: 0, since: null },
        payments: { stuck: 1, attention: 2, since: now - 5 * hour },
        balance: { topups: 0, withdrawals: 2, since: now - hour },
        points: { count: 1, reviewing: 1, changes: 0, payouts: 0 },
      },
      reminders: {
        ...quiet(now).reminders,
        overdue: { count: 4, since: now - 2 * hour },
        conversionsRefused: 1,
      },
      jobs: [
        job("activities", now),
        job("payments", now, {
          state: "failed",
          since: now - 60_000,
          failure: { at: now - 60_000, cause: "database" },
        }),
      ],
    }));
    const payments = await answer(page, "payments", () => list([payment()]));
    await openApp(page, "/admin");

    const waiting = page.getByRole("link", { name: /3 笔付款要处理/ });
    await expect(waiting).toContainText("1 笔超过三小时还不知道结果");
    await expect(waiting).toContainText("2 笔发放异常");
    const tabs = page.getByRole("navigation", { name: "管理入口" });
    await expect(tabs.getByRole("link", { name: /付款/ })).toContainText("3");
    await expect(tabs.getByRole("link", { name: /🐟额/ })).toContainText("2");
    await expect(
      page.getByRole("link", { name: /2 笔🐟额进出要看/ }),
    ).toHaveAttribute("href", "/admin/balance?anomaly=attention");
    await expect(
      page.getByRole("link", { name: /三方积分有 1 项要看/ }),
    ).toHaveAttribute("href", "/admin/points");
    // The site's own, which no tab counts, lead further down.
    await expect(
      page.getByRole("button", { name: /真实付款停着/ }),
    ).toBeVisible();
    await expect(page.getByText("真实付款：部署里设了停止发送")).toBeVisible();
    await expect(
      page.getByRole("button", { name: /1 项维护出了问题/ }),
    ).toBeVisible();
    await expect(
      page.getByText(/付款的发送和查单：.*运行失败：读写数据库出错/),
    ).toBeVisible();
    // Nothing of zero is listed.
    await expect(page.getByText(/没有开奖/)).toHaveCount(0);
    await expect(
      page.getByRole("heading", { name: "不用马上处理" }),
    ).toBeVisible();

    await waiting.click();
    await expect(page).toHaveURL(/\/admin\/payments\?anomaly=waiting$/);
    await expect
      .poll(() => payments.map((query) => query.get("anomaly")))
      .toContain("waiting");
    await page.goBack();
    await page.getByRole("link", { name: /4 笔付款等了超过一小时/ }).click();
    await expect(page).toHaveURL(/\/admin\/payments\?anomaly=overdue$/);
    await page.goBack();
    await page.getByRole("link", { name: /1 笔奖励没能转入🐟额/ }).click();
    await expect(page).toHaveURL(
      /\/admin\/payments\?anomaly=conversion_refused$/,
    );
  });

  test("概览：都正常时一句话说完；每天的数字和私信通知各读各的，读不到不挡别的", async ({
    page,
  }) => {
    await mockSession(page, admin);
    const read = await answer(page, "days", () => days());
    await answer(page, "overview", () => quiet(Date.now()));
    let broken = true;
    await page.route(
      (url) => url.pathname === "/api/admin/notifications",
      (route) =>
        broken
          ? route.fulfill({ status: 500, json: {} })
          : route.fulfill({
              json: {
                today: { sent: 8, skipped: 3, failed: 1, queued: 0 },
                configured: true,
                usage: {
                  linuxDo: { used: 8, cap: 80, configured: true },
                  cloudflare: { used: 600, cap: 3000, configured: true },
                },
                failures: [
                  failure("新的", Date.now() - hour),
                  failure("上个月的", Date.now() - 20 * 24 * hour),
                ],
              },
            }),
    );
    await openApp(page, "/admin");
    await expect(page.getByText("现在没有要处理的事。")).toBeVisible();
    await expect(page.getByText("2 项维护都正常")).toBeVisible();
    await expect(
      page.getByText("真实红包的开放、领取、付款和限时开奖都开着"),
    ).toBeVisible();
    await expect(
      page.getByRole("heading", { name: "不用马上处理" }),
    ).toHaveCount(0);

    await page.getByRole("button", { name: "每一项" }).click();
    await expect(page.getByText("红包到点结束和开奖")).toBeVisible();

    await expect(page.getByText("昨天 1,190")).toBeVisible();
    const chart = page.getByRole("slider");
    await expect(chart).toHaveAttribute(
      "aria-valuetext",
      /1,200 份，30 份发放失败$/,
    );
    await page.getByRole("button", { name: "新用户", exact: true }).click();
    await expect(chart).toHaveAttribute("aria-valuetext", / 29 人$/);
    await expect(
      page.getByRole("link", { name: "付款都发完了" }),
    ).toHaveAttribute("href", "/admin/payments?state=open");

    // Its own line and 重试, with the rest of the page in place.
    await expect(page.getByText("私信通知的统计读取失败。")).toBeVisible();
    broken = false;
    await page.getByRole("button", { name: "重试" }).click();
    await expect(page.getByText("600 / 3000")).toBeVisible();
    await expect(page.getByText("新的", { exact: true })).toBeVisible();
    await expect(page.getByText("上个月的", { exact: true })).toHaveCount(0);
    // Not read with 私信通知's 重试; 刷新 reads it again.
    const reads = read.length;
    await page.getByRole("button", { name: "刷新" }).click();
    await expect.poll(() => read.length).toBe(reads + 1);
  });

  test("指令框：站长输入名字能直接到网站管理的那一页，自己的同名页面排在前面", async ({
    page,
  }) => {
    await mockSession(page, admin);
    await answer(page, "payments", () => list([payment()]));
    await openApp(page, "/");
    await omniboxInput(page).fill("/付款");
    const options = page.getByRole("option");
    await expect(options.nth(0)).toContainText("付款记录");
    await expect(options.nth(1)).toContainText("网站管理 · 付款");
    await options.nth(1).click();
    await expect(page).toHaveURL(/\/admin\/payments$/);
  });

  test("手机上直接打开靠后的页签：页签条停在它那里，看得到选中的是哪个", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await mockSession(page, admin);
    await answer(page, "audit", () => list([]));
    await openApp(page, "/admin/audit");
    await expect(
      page
        .getByRole("navigation", { name: "管理入口" })
        .getByRole("link", { name: "操作记录" }),
    ).toBeInViewport({ ratio: 1 });
  });

  test("站长：付款卡住超过三小时，头像上有红点，用户卡片里网站管理写几笔要处理", async ({
    page,
  }) => {
    await mockSession(page, { ...admin, stuckPayments: 2 });
    await openApp(page, "/");
    const avatar = page.getByRole("button", {
      name: /打开用户卡片，有 2 笔付款要处理/,
    });
    await expect(avatar).toBeVisible();
    await avatar.click();
    await expect(page.getByText("2 笔付款要处理")).toBeVisible();
  });

  test("站长：三方积分有要看的（待审核、改过的文案、结果不明），头像上有红点，网站管理写几项", async ({
    page,
  }) => {
    await mockSession(page, { ...admin, pointsAttention: 3 });
    await openApp(page, "/");
    const avatar = page.getByRole("button", {
      name: /打开用户卡片，三方积分有 3 项要看/,
    });
    await expect(avatar).toBeVisible();
    await avatar.click();
    await expect(page.getByText("三方积分 3 项要看")).toBeVisible();
  });
});
