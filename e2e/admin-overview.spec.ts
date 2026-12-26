import { expect, test } from "@playwright/test";
import type { AdminOverview } from "../packages/contracts/src";
import { admin, answer, list, mockAdminBasics, payment } from "./support/admin";
import { mockSession, openApp } from "./support/app";

// 网站管理 · 概览 against a mocked admin API (support/admin.ts).

test.describe("网站管理", () => {
  test.beforeEach(({ page }) => mockAdminBasics(page));

  test("概览：九项检查（含🐟额三项），不为零的能打开筛好的列表", async ({
    page,
  }) => {
    await mockSession(page, admin);
    const now = Date.now();
    const overview: AdminOverview = {
      readAt: now,
      counts: {
        users: 12,
        activities: 30,
        drafts: 4,
        payments: { total: 40, unconfirmed: 3 },
      },
      runtime: {
        environment: "production",
        realPayments: { allowed: false, blockers: ["LDC_STOP_SENDS"] },
        realActivityOpening: { allowed: true, blockers: [] },
        realClaims: { allowed: true, blockers: [] },
        timedDraw: { allowed: true, blockers: [] },
      },
      paymentQueue: { backlog: "未接入", note: "" },
      warnings: {
        stalePayments: 0,
        unknownPayments: 2,
        attentionPayments: 1,
        drawBacklog: 0,
        undeliveredPaymentTasks: 0,
        undeliveredPaymentTasksOverdue: 0,
        staleMaintenance: 1,
        balanceTopups: 0,
        balanceWithdrawals: 2,
        balanceConversions: 1,
      },
      paymentsByMode: [
        { mode: "real", status: "attention", count: 1, oldestAgeSeconds: 7200 },
      ],
      maintenance: [
        {
          job: "payments",
          scheduledAt: now - 60_000,
          startedAt: now - 60_000,
          finishedAt: now - 58_000,
          status: "failed",
          reason: "job_failed",
          stale: true,
        },
        {
          job: "payment_conversions",
          scheduledAt: now - 60_000,
          startedAt: now - 60_000,
          finishedAt: now - 59_000,
          status: "succeeded",
          reason: null,
          stale: false,
        },
      ],
    };
    await answer(page, "overview", () => overview);
    const payments = await answer(page, "payments", () => list([payment()]));
    await openApp(page, "/admin");
    await expect(
      page.getByText("5 项不为零，点开看具体是哪些。"),
    ).toBeVisible();
    await expect(
      page.getByRole("link", { name: /要看一下的转入/ }),
    ).toHaveCount(0);
    await expect(
      page.getByRole("link", { name: /卡住的转出/ }),
    ).toHaveAttribute("href", "/admin/balance");
    // Every job the server runs has its row.
    for (const name of [
      "未发出的付款收尾和自动转入",
      "转入🐟额补查",
      "超额度的付款收尾",
    ])
      await expect(page.getByText(name, { exact: true })).toBeVisible();
    await expect(page.getByText("草稿 4 个")).toBeVisible();
    await expect(page.getByText("付款发送已暂停")).toBeVisible();
    await expect(page.getByText("最久等了 2 小时")).toBeVisible();
    await expect(page.getByText("失败", { exact: true })).toBeVisible();
    await expect(page.getByText(/执行出错/)).toBeVisible();
    // Zero is grey and not a link; a count to look at is.
    await expect(
      page.getByRole("link", { name: /付款等待超过一小时/ }),
    ).toHaveCount(0);
    await page.getByRole("link", { name: /发放异常待处理/ }).click();
    await expect(page).toHaveURL(/\/admin\/payments\?state=attention$/);
    await expect
      .poll(() => payments.map((query) => query.get("status")))
      .toContain("attention");

    // 转入🐟额被拒: the payments page, narrowed to the ones it counts.
    await page.goBack();
    await page.getByRole("link", { name: /转入🐟额被拒/ }).click();
    await expect(page).toHaveURL(
      /\/admin\/payments\?anomaly=conversion_refused$/,
    );
    await expect(
      page.getByRole("button", { name: "转入🐟额被拒", exact: true }),
    ).toHaveAttribute("aria-pressed", "true");
    await expect
      .poll(() => payments.map((query) => query.get("anomaly")))
      .toContain("conversion_refused");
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
