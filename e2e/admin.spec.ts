import { expect, type Page, test } from "@playwright/test";
import type {
  AdminActivityDetail,
  AdminActivityListItem,
  AdminCursorList,
  AdminOverview,
  AdminPaymentDetailResponse,
  AdminPaymentListItem,
  AdminUserDetail,
  AdminUserListItem,
  AttemptRateLimitsResponse,
  ClaimConvertStats,
  MerchantPaymentDetail,
  PaymentConversion,
} from "../packages/contracts/src";
import {
  csrfToken,
  type MockUser,
  mockSession,
  openApp,
  shown,
  viewer,
} from "./support/app";

// 网站管理 (migration phase 4) against a mocked admin API: the overview's
// checks lead to filtered lists, filters reach the server, details read
// their own part, and 网站设置 keeps what was typed through a conflict.

const admin: MockUser = {
  ...viewer,
  id: "admin-e2e",
  username: "admin",
  displayName: "测试管理员",
  isAdmin: true,
};

const hour = 3_600_000;
const activityId = "aaaaaaaa-1111-4222-8333-444444444444";
const draftId = "aaaaaaaa-1111-4222-8333-555555555555";
const author = {
  id: "author-1",
  username: "linjian",
  displayName: "林间",
  avatarUrl: null,
};
const recipientId = "user-2";

/** Answers one admin path (with any query); records each query it got. */
async function answer(
  page: Page,
  path: string,
  body: (url: URL) => unknown,
  status = 200,
) {
  const seen: URLSearchParams[] = [];
  await page.route(
    (url) => url.pathname === `/api/admin/${path}`,
    (route) => {
      const url = new URL(route.request().url());
      seen.push(url.searchParams);
      return route.fulfill({ status, json: body(url) });
    },
  );
  return seen;
}

function list<T>(items: T[], total = items.length): AdminCursorList<T> {
  return { items, nextCursor: null, readAt: Date.now(), total };
}

function activity(
  id: string,
  title: string,
  extra: Partial<AdminActivityListItem> = {},
): AdminActivityListItem {
  const created = Date.now() - 2 * hour;
  const draft = extra.lifecycle === "draft";
  return {
    id,
    title,
    authorId: author.id,
    authorDisplayName: author.displayName,
    participationMode: "password",
    rewardType: "ldc",
    paymentMode: "real",
    lifecycle: "active",
    totalCount: 3,
    claimedCount: 1,
    registeredCount: 0,
    drawState: null,
    topicId: null,
    postNumber: 0,
    createdAt: created,
    openedAt: draft ? null : created,
    endedAt: null,
    archivedAt: null,
    summary: {
      id,
      title,
      rewardType: "ldc",
      participationMode: "password",
      forceDedicated: true,
      status: draft ? "draft" : "active",
      version: 2,
      createdAt: new Date(created).toISOString(),
      openedAt: draft ? null : new Date(created).toISOString(),
      deadlineAt: draft ? null : new Date(created + 24 * hour).toISOString(),
      topicUrl: null,
      totalCount: 3,
      claimedCount: draft ? 0 : 1,
      reward: {
        mode: "fixed",
        totalAmount: "0.30",
        unitAmount: "0.10",
        count: 3,
      },
    },
    author,
    ...extra,
  };
}

function activityDetail(item: AdminActivityListItem): AdminActivityDetail {
  return {
    ...item,
    updatedAt: item.createdAt,
    deadline: null,
    endReason: null,
    drawClosedAt: null,
    drawPublishedAt: null,
    passwordCount: 2,
    payments: { total: 1, pending: 0, confirmed: 1, attention: 0, unknown: 0 },
  };
}

function user(
  id: string,
  displayName: string,
  extra: Partial<AdminUserListItem> = {},
): AdminUserListItem {
  return {
    id,
    externalId: id === recipientId ? "1002" : "1001",
    username: id,
    displayName,
    avatarUrl: null,
    active: true,
    admin: false,
    createdAt: Date.now() - 48 * hour,
    lastLoginAt: Date.now() - hour,
    trustLevel: 2,
    silenced: false,
    profileSeenAt: Date.now() - hour,
    fish: null,
    plus: false,
    ...extra,
  };
}

function payment(
  extra: Partial<AdminPaymentListItem> = {},
): AdminPaymentListItem {
  return {
    id: "11111111-2222-4333-8444-555555555551",
    source: "claim",
    mode: "real",
    status: "waiting",
    reason: "credentials",
    unknownOutcome: false,
    amount: "0.10",
    businessNo: "hb_0123456789abcdef0123456789abcdef",
    externalOrderId: null,
    activityId,
    activityTitle: "周末红包",
    merchantId: "bbbbbbbb-1111-4222-8333-444444444444",
    merchantLabel: "默认商户",
    recipientId: "1002",
    recipientUsername: "xiaoman_old",
    currentRecipientUsername: "xiaoman",
    recipientDisplayName: "小满",
    recipientAvatarUrl: null,
    createdAt: Date.now() - 2 * hour,
    nextRunAt: Date.now() + hour,
    ...extra,
  };
}

function paymentDetail(): AdminPaymentDetailResponse {
  const item = payment();
  const created = new Date(item.createdAt).toISOString();
  const view: MerchantPaymentDetail = {
    id: item.id,
    mode: "real",
    status: "waiting",
    reason: "credentials",
    confirmedAt: null,
    amount: item.amount,
    businessNo: item.businessNo,
    externalOrderId: null,
    createdAt: created,
    nextRunAt: new Date(item.nextRunAt).toISOString(),
    source: "claim",
    claimId: "claim-1",
    activityId,
    acceptanceId: null,
    config: {
      originalClientId: "old_client_2025",
      effectiveClientId: "old_client_2025",
      credentialVersion: 1,
      identityCorrectionVersion: 0,
      canRepairCredentials: false,
    },
    identityCorrections: [],
    recipientProfile: {
      username: "xiaoman",
      displayName: "小满",
      avatarUrl: null,
    },
    recoveryPolicy: "claim_same_order_v1",
    firstSendAt: created,
    endedAt: null,
    usernameCorrection: null,
    nextAction: "none",
    nextSendAt: null,
    nextQueryAt: null,
    sendBlockReason: null,
    orderObservedAt: null,
    orderEvidence: null,
    retryAuthorization: null,
    duplicateProbe: null,
    recipientId: item.recipientId,
    recipientUsername: item.recipientUsername,
    attemptCount: 1,
    reconciliationCount: 0,
    unknownOutcome: false,
    sendAcknowledgedAt: null,
    attempts: [
      {
        id: "attempt-1",
        operation: "send",
        purpose: "recovery",
        outcome: "rejected",
        reason: "credentials",
        httpStatus: 400,
        diagnosticSummary: null,
        recipientUsername: item.recipientUsername,
        credentialVersion: 1,
        startedAt: created,
        finishedAt: created,
      },
    ],
    nextAttemptsCursor: null,
  };
  return {
    draw: false,
    view,
    payment: {
      ...item,
      merchantClientId: "new_client_2026",
      claimId: "claim-1",
      acceptanceId: null,
      withdrawalId: null,
      attemptCount: 1,
      reconciliationCount: 0,
      nextAction: "none",
      nextSendAt: null,
      nextQueryAt: null,
      sendBlockReason: null,
      orderObservedAt: null,
      orderEvidence: null,
      sendAcknowledgedAt: null,
      confirmedAt: null,
      attempts: [],
      nextAttemptsCursor: null,
      lastSend: {
        at: item.createdAt,
        outcome: "unknown",
        reason: "http",
        httpStatus: 400,
        message: "数据库忙，请稍后再试",
      },
    },
  };
}

/**
 * 网站设置's API, checked by version like the server: a save against an
 * older version gets a 409. `saveElsewhere` is another admin saving.
 */
async function mockRateLimits(page: Page) {
  const versions: AttemptRateLimitsResponse[] = [
    {
      config: {
        version: 2,
        homeIntervalSeconds: 5,
        activityIntervalSeconds: 2,
        updatedAt: Date.now() - hour,
        updatedByUserId: admin.id,
      },
      recentChanges: [
        {
          id: "change-2",
          actorUserId: admin.id,
          actorDisplayName: "测试管理员",
          previousVersion: 1,
          nextVersion: 2,
          previousHomeIntervalSeconds: 4,
          homeIntervalSeconds: 5,
          previousActivityIntervalSeconds: 2,
          activityIntervalSeconds: 2,
          createdAt: Date.now() - hour,
        },
      ],
    },
  ];
  const latest = () => versions.at(-1) as AttemptRateLimitsResponse;
  const save = (home: number, activity: number, by: string) =>
    versions.push({
      config: {
        version: latest().config.version + 1,
        homeIntervalSeconds: home,
        activityIntervalSeconds: activity,
        updatedAt: Date.now(),
        updatedByUserId: by,
      },
      recentChanges: latest().recentChanges,
    });
  const sent: {
    expectedVersion: number;
    homeIntervalSeconds: number;
    activityIntervalSeconds: number;
  }[] = [];
  let reads = 0;
  await page.route(
    (url) => url.pathname === "/api/admin/rate-limits",
    (route) => {
      if (route.request().method() !== "PATCH") {
        reads += 1;
        return route.fulfill({ json: latest() });
      }
      const body = route.request().postDataJSON() as (typeof sent)[number];
      sent.push(body);
      if (body.expectedVersion !== latest().config.version)
        return route.fulfill({
          status: 409,
          json: { error: { code: "RATE_LIMIT_CONFIG_CONFLICT", message: "" } },
        });
      save(body.homeIntervalSeconds, body.activityIntervalSeconds, admin.id);
      return route.fulfill({ json: latest() });
    },
  );
  return {
    sent,
    reads: () => reads,
    saveElsewhere: (home: number, activity: number) =>
      save(home, activity, "admin-other"),
  };
}

test.describe("网站管理", () => {
  test.beforeEach(async ({ page }) => {
    // 🐟额's reads (a user's detail, 网站设置): nothing set up yet.
    await page.route(
      (url) => url.pathname.startsWith("/api/admin/balance/"),
      (route) => {
        const path = new URL(route.request().url()).pathname;
        if (path === "/api/admin/balance/settings")
          return route.fulfill({
            json: {
              settings: {
                version: 1,
                topupEnabled: false,
                withdrawEnabled: false,
                topupFeePercent: 12,
                withdrawFeePercent: 12,
                withdrawMaxMinor: 100_000,
                claimConvertEnabled: false,
                claimConvertFeePercent: 15,
                allowlistEnabled: true,
                allowlist: [],
                updatedAt: Date.now() - hour,
              },
              recentChanges: [],
              platformApp: null,
            },
          });
        if (path.startsWith("/api/admin/balance/users/"))
          return route.fulfill({
            json: {
              account: { availableMinor: 0, lockedMinor: 0 },
              member: null,
              apiKeys: [],
              invitedCount: 0,
              items: [],
              nextCursor: null,
            },
          });
        return route.fulfill({
          status: 404,
          json: { error: { code: "NOT_FOUND", message: "未找到" } },
        });
      },
    );
    // 网站设置 reads them beside 发放失败转入🐟额: none made yet.
    await answer(page, "claim-conversions", () => ({
      stats: {
        paid: { count: 0, amount: "0.00", credit: "0.00" },
        direct: { count: 0, credit: "0.00" },
        sending: 0,
      } satisfies ClaimConvertStats,
    }));
  });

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

  test("红包：筛选写进地址并发给服务器，详情读口令个数和付款", async ({
    page,
  }) => {
    await mockSession(page, admin);
    const item = activity(activityId, "周末红包");
    const draft = activity(draftId, "草稿红包", {
      lifecycle: "draft",
      claimedCount: 0,
    });
    const queries = await answer(page, "activities", () => list([item, draft]));
    await answer(page, `activities/${activityId}`, () => ({
      activity: activityDetail(item),
    }));
    await answer(page, "payments", () => list([payment()]));
    await openApp(page, "/admin/activities");
    await expect(page.getByText("2 个", { exact: true })).toBeVisible();
    await expect(
      page.getByRole("button", { name: /周末红包.*进行中/ }),
    ).toBeVisible();
    await expect(
      page.getByText("林间 · 参与 1 / 3", { exact: false }),
    ).toBeVisible();

    await page.getByRole("searchbox", { name: "搜索红包" }).fill("周末");
    await expect
      .poll(() => queries.map((query) => query.get("q")))
      .toContain("周末");
    await page
      .getByRole("group", { name: "状态" })
      .getByRole("button", { name: "草稿" })
      .click();
    await expect(page).toHaveURL(/\/admin\/activities\?status=draft$/);
    await expect.poll(() => queries.at(-1)?.get("status")).toBe("draft");
    await page.getByRole("button", { name: "开奖异常" }).click();
    await expect(page).toHaveURL(/anomaly=draw/);
    await expect.poll(() => queries.at(-1)?.get("drawException")).toBe("1");

    await page.getByRole("button", { name: /周末红包/ }).click();
    const pane = page.getByRole("complementary", { name: "详情" });
    await expect(pane.getByText("口令 2 个 · 关闭首页领取")).toBeVisible();
    await expect(pane.getByText("1 笔 · 未确认 0 · 发放异常 0")).toBeVisible();
    // The chosen row is in the address: a reload keeps it open.
    await expect(page).toHaveURL(new RegExp(`id=${activityId}`));
    await page.reload();
    await expect(pane.getByText("口令 2 个 · 关闭首页领取")).toBeVisible();
    await pane.getByRole("button", { name: "看它的付款" }).click();
    await expect(page).toHaveURL(
      new RegExp(`/admin/payments\\?activity=${activityId}$`),
    );
    await expect(page.getByText("红包：周末红包")).toBeVisible();
    // So does the way back from its payments.
    await page.goBack();
    await expect(pane.getByText("口令 2 个 · 关闭首页领取")).toBeVisible();
  });

  test("用户：站长和停用标签，详情计数，去收到的付款", async ({ page }) => {
    await mockSession(page, admin);
    const xiaoman = user(recipientId, "小满", { active: false });
    const queries = await answer(page, "users", () =>
      list([user("admin-1", "站长", { admin: true }), xiaoman]),
    );
    await answer(page, `users/${recipientId}`, () => ({
      user: {
        ...xiaoman,
        counts: {
          authoredActivities: 0,
          claims: 3,
          registrations: 1,
          merchants: 0,
          paymentTasks: 2,
        },
        amounts: { sent: "0.00", received: "1.50" },
        tips: {
          cards: [
            {
              code: "k7Q2mX",
              name: "个人页",
              style: "standard",
              active: true,
              stoppedByAdmin: false,
              stopReason: null,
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
      } satisfies AdminUserDetail,
    }));
    const stops: unknown[] = [];
    await page.route("**/api/admin/tip-cards/*/stop", (route) => {
      stops.push(route.request().postDataJSON());
      expect(route.request().headers()["x-csrf-token"]).toBe(csrfToken);
      return route.fulfill({ json: { stopped: true } });
    });
    const payments = await answer(page, "payments", () => list([payment()]));
    // 停用 in the address is the API's disabled.
    await openApp(page, "/admin/users?status=inactive");
    await expect
      .poll(() => queries.map((query) => query.get("state")))
      .toContain("disabled");
    // Named 站长 and marked so.
    await expect(shown(page, "站长")).toHaveCount(2);
    await page.getByRole("button", { name: /小满/ }).click();
    const pane = page.getByRole("complementary", { name: "详情" });
    await expect(pane.getByText("停用（LINUX DO 账号已停用）")).toBeVisible();
    await expect(pane.getByText("领取 3 次 · 报名 1 次")).toBeVisible();
    await expect(pane.getByText("2 笔")).toBeVisible();
    // 打赏: its numbers, its cards, and 停用 with why.
    await expect(
      pane.getByText("收到 2 次 · 15 LDC；打赏别人 1 次"),
    ).toBeVisible();
    await expect(pane.getByText("站长停用：冒充别人收款")).toBeVisible();
    await pane.getByRole("button", { name: "停用", exact: true }).click();
    const dialog = page.getByRole("alertdialog").or(page.getByRole("dialog"));
    await expect(dialog.getByText("停用打赏卡「个人页」？")).toBeVisible();
    await dialog.getByRole("textbox").fill("刷单");
    await dialog.getByRole("button", { name: "停用", exact: true }).click();
    await expect.poll(() => stops).toEqual([{ reason: "刷单" }]);
    await expect(
      pane.getByRole("button", { name: "查看发出的红包" }),
    ).toHaveCount(0);
    await pane.getByRole("button", { name: "查看收到的付款" }).click();
    await expect(page).toHaveURL(
      new RegExp(`/admin/payments\\?recipient=${recipientId}$`),
    );
    await expect
      .poll(() => payments.map((query) => query.get("recipientUserId")))
      .toContain(recipientId);
    await expect(page.getByText("收款人：小满")).toBeVisible();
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

  test("付款详情：红包作者看到的说明、经过和带 HTTP 状态的处理记录", async ({
    page,
  }) => {
    await mockSession(page, admin);
    await answer(page, "payments", () => list([payment()]));
    await answer(page, `payments/${payment().id}`, () => paymentDetail());
    await openApp(page, "/admin/payments");
    await page.getByRole("button", { name: /小满/ }).click();
    const pane = page.getByRole("complementary", { name: "详情" });
    await expect(
      pane.getByText("要等红包作者更新商户密钥，检查通过后继续。"),
    ).toBeVisible();
    await expect(
      pane.getByText("默认商户 · old_client_2025（更换前的应用）"),
    ).toBeVisible();
    await expect(
      pane.getByText("@xiaoman_old（现在是 @xiaoman）"),
    ).toBeVisible();
    await expect(pane.getByText("还没查到订单")).toBeVisible();
    await expect(
      pane.getByText(
        "商户的 Client ID 或密钥未通过检查，发放已暂停，等待红包作者更新。 · HTTP 400",
      ),
    ).toBeVisible();
    // 上次发送, however far back, and what the upstream said to it.
    await expect(pane.getByText(/结果未知 · HTTP 400/)).toBeVisible();
    await expect(pane.getByText("对方说：数据库忙，请稍后再试")).toBeVisible();
  });

  // 发放失败转入🐟额 (docs/claim-convert-design.md §2.2, §8.6).
  test("付款：转入🐟额的两笔都列，写法和标记不同，转入记录里能去另一笔", async ({
    page,
  }) => {
    await mockSession(page, admin);
    const conversion: PaymentConversion = {
      role: "payment",
      via: "payment",
      status: "sending",
      credit: "15.98",
      feePercent: 15,
      triggeredBy: "lapse",
      creditedAt: null,
      otherId: "11111111-2222-4333-8444-555555555561",
    };
    const sent = payment({
      id: "11111111-2222-4333-8444-555555555562",
      status: "failed",
      reason: "recipient",
      amount: "18.80",
      recipientId: "1",
      recipientUsername: "owner",
      conversion: { ...conversion, status: "failed" },
    });
    const refused = payment({
      id: "11111111-2222-4333-8444-555555555561",
      status: "failed",
      reason: "converted",
      amount: "18.80",
      conversion: { ...conversion, role: "original", otherId: sent.id },
    });
    const own = payment({
      id: "11111111-2222-4333-8444-555555555563",
      status: "failed",
      reason: "converted",
      amount: "2.20",
      recipientDisplayName: "小红",
      conversion: {
        ...conversion,
        role: "original",
        via: "direct",
        status: "done",
        credit: "1.87",
        triggeredBy: "claimant",
        creditedAt: new Date().toISOString(),
        otherId: null,
      },
    });
    const held = payment({
      id: "11111111-2222-4333-8444-555555555564",
      status: "attention",
      reason: "recipient",
      recipientDisplayName: "小蓝",
      resendUntil: new Date(Date.now() + 8 * 60_000).toISOString(),
      convertsAfter: true,
    });
    const all = [sent, refused, own, held];
    const queries = await answer(page, "payments", (url) => {
      const q = url.searchParams.get("q");
      const refusedOnly =
        url.searchParams.get("anomaly") === "conversion_refused";
      return list(
        all.filter(
          (item) =>
            (!q || item.id === q) && (!refusedOnly || item.id === sent.id),
        ),
      );
    });
    for (const item of all)
      await answer(page, `payments/${item.id}`, () => {
        const detail = paymentDetail();
        return {
          ...detail,
          view:
            item === sent && detail.view
              ? {
                  ...detail.view,
                  id: sent.id,
                  status: "failed" as const,
                  reason: "convert",
                  amount: sent.amount,
                  conversion: sent.conversion,
                }
              : null,
          payment: { ...detail.payment, ...item },
        };
      });
    await openApp(page, "/admin/payments");
    const rows = page.getByRole("listitem").filter({ hasText: "周末红包" });
    await expect(rows).toHaveCount(4);
    // Failed, the state alone would not say it was a 转入.
    await expect(rows.nth(0)).toContainText("转入🐟额");
    await expect(rows.nth(0)).toContainText("发放失败");
    await expect(rows.nth(1)).toContainText("已改为转入🐟额");
    await expect(rows.nth(2)).toContainText("已转入🐟额");
    // Its claimant's move, as the sender's list has it.
    await expect(rows.nth(3)).toContainText("待重新发送");

    // Narrowed to the refused ones: the other payment is searched for.
    await page.getByRole("button", { name: "转入🐟额被拒" }).click();
    await expect
      .poll(() => queries.at(-1)?.get("anomaly"))
      .toBe("conversion_refused");
    await expect(rows).toHaveCount(1);
    await rows.nth(0).getByRole("button").click();
    const pane = page.getByRole("complementary", { name: "详情" });
    await expect(pane.getByRole("heading", { name: "转入记录" })).toBeVisible();
    for (const text of [
      "18.80 LDC",
      "15%",
      "15.98 🐟",
      "到期自动",
      "转入失败",
      "小满 @xiaoman",
      "站长的 Credit 账户 · LINUX DO ID 1",
      "@owner",
    ])
      await expect(pane.getByText(text, { exact: true })).toBeVisible();
    // 经过 is about the 红包's sender, not whoever reads it here.
    await expect(
      pane.getByText("18.80 LDC 由红包作者的商户发给站长的 Credit 账户"),
    ).toBeVisible();
    await pane.getByRole("link", { name: "原来的付款" }).click();
    await expect(page).toHaveURL(
      new RegExp(`/admin/payments\\?id=${refused.id}$`),
    );
    await expect(page.getByRole("searchbox", { name: "搜索付款" })).toHaveValue(
      refused.id,
    );
    await expect(pane.getByText("已改为转入🐟额")).toBeVisible();
    await expect(pane.getByRole("link", { name: "转入的付款" })).toBeVisible();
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

  test("三方积分：写明谁暂停的；添加的人自己暂停的，恢复前先问一次", async ({
    page,
  }) => {
    await mockSession(page, admin);
    const pausedAt = Date.now() - 20 * 60_000;
    const system = {
      id: "eeeeeeee-1111-4222-8333-444444444444",
      name: "星星",
      unit: "星星",
      step: 100,
      issuerName: "星星乐园",
      host: "stars.example.com",
      status: "paused",
      intro: "",
      keyGuide: "",
      noRecipient: "",
      arrival: "",
      notAllowed: "",
      insufficient: "",
      keyInvalid: "",
      baseUrl: "https://stars.example.com/hb",
      rate: 5,
      endpointVersion: 1,
      hasTestKey: true,
      testRecipientId: "1",
      passed: true,
      passedTestId: "t1",
      lastTestStartedAt: null,
      submittedAt: null,
      reviewedAt: Date.now() - 86_400_000,
      reviewNote: null,
      onlineAt: Date.now() - 86_400_000,
      pausedBy: "owner",
      pausedAt,
      retiredAt: null,
      breakerUntil: null,
      version: 3,
      createdAt: Date.now() - 2 * 86_400_000,
      updatedAt: pausedAt,
      ownerUsername: "stars_owner",
      missedInRow: 0,
      today: { calls: {}, total: 0, answeredRate: null, averageMs: null },
      pauseReason: "在升级接口，今晚恢复",
      openHongbao: 2,
      unseenChanges: 0,
      attention: 0,
      week: {
        confirmed: 30,
        noRecipient: 8,
        notAllowed: 2,
        otherFailed: 0,
        waiting: 1,
      },
      day: {
        confirmed: 5,
        noRecipient: 14,
        notAllowed: 2,
        otherFailed: 0,
        waiting: 0,
      },
      failing: true,
    };
    const acted: unknown[] = [];
    await page.route("**/api/admin/points", (route) =>
      route.fulfill({
        json: {
          settings: { enabled: true, version: 1, updatedAt: Date.now() },
          systems: [system],
        },
      }),
    );
    const today = new Date();
    today.setHours(0, 0, 0, 0);
    await page.route("**/api/admin/points/*/usage", (route) =>
      route.fulfill({
        json: {
          usage: {
            keys: 6,
            invalidKeys: 1,
            hongbao: 9,
            senders: 4,
            claimants: 120,
            week: { count: 30, amountMinor: 300_00 },
            all: { count: 140, amountMinor: 1400_00 },
          },
          trend: Array.from({ length: 14 }, (_, index) => ({
            day: today.getTime() - (13 - index) * 86_400_000,
            confirmed: index === 13 ? 5 : index,
            failed: index === 13 ? 16 : 0,
            averageMs: index === 13 ? 420 : null,
          })),
        },
      }),
    );
    await page.route("**/api/admin/points/*/resume", (route) => {
      acted.push(route.request().url());
      return route.fulfill({
        json: { system: { ...system, status: "online" } },
      });
    });
    await openApp(page, `/admin/points?id=${system.id}`);
    await expect(page.getByText("添加的人暂停的").first()).toBeVisible();
    await expect(page.getByText(/^添加的人 .+ 暂停的$/)).toBeVisible();
    await expect(page.getByText("原因：在升级接口，今晚恢复")).toBeVisible();
    // §17: the two new cards, and quality in the row and the detail.
    for (const label of ["添加的人暂停的", "失败率高"])
      await expect(
        page.getByRole("link", { name: new RegExp(`${label}\\s*1`) }),
      ).toBeVisible();
    await expect(
      page.getByText(/近 7 天到账 30 笔 · 失败 25% · 今天有回复/),
    ).toBeVisible();
    await expect(
      page.getByText(
        "到账 30 笔 · 找不到收款人 8 · 不允许 2 · 处理中 1（失败 25%）",
      ),
    ).toBeVisible();
    // 第二批: 用量 and 14 days, the day's numbers on hover.
    await expect(page.getByText("6 人（1 把失效）")).toBeVisible();
    await expect(page.getByText("9 个，4 人发")).toBeVisible();
    await expect(page.getByText("300 星星（30 笔）")).toBeVisible();
    await page
      .getByRole("button", { name: /到账 5 笔，发放失败 16 笔/ })
      .hover();
    await expect(
      page.getByText(/：到账 5 笔，发放失败 16 笔，接口平均 420 ms$/),
    ).toBeVisible();
    await expect(
      page
        .getByRole("navigation", { name: "这种积分的页面" })
        .getByRole("link", { name: "操作记录" }),
    ).toHaveAttribute("href", `/admin/points/${system.id}/events`);
    await page.getByRole("button", { name: "恢复", exact: true }).click();
    const ask = page.getByRole("dialog", { name: "恢复「星星」" });
    await expect(
      ask.getByText(/这是添加它的 @stars_owner 在 .+ 自己暂停的/),
    ).toBeVisible();
    await ask.getByRole("button", { name: "返回" }).click();
    await expect(ask).toHaveCount(0);
    expect(acted).toEqual([]);
    await page.getByRole("button", { name: "恢复", exact: true }).click();
    await page
      .getByRole("dialog", { name: "恢复「星星」" })
      .getByRole("button", { name: "恢复" })
      .click();
    await expect.poll(() => acted.length).toBe(1);
  });

  test("三方积分：暂停时可以写原因；操作记录一条条写谁、几点、做了什么（§17）", async ({
    page,
  }) => {
    await mockSession(page, admin);
    const pausedAt = Date.now() - 20 * 60_000;
    const system = {
      id: "eeeeeeee-1111-4222-8333-444444444444",
      name: "星星",
      unit: "星星",
      step: 100,
      issuerName: "星星乐园",
      host: "stars.example.com",
      status: "online",
      intro: "",
      keyGuide: "",
      noRecipient: "",
      arrival: "",
      notAllowed: "",
      insufficient: "",
      keyInvalid: "",
      baseUrl: "https://stars.example.com/hb",
      rate: 5,
      endpointVersion: 1,
      hasTestKey: true,
      testRecipientId: "1",
      passed: true,
      passedTestId: "t1",
      lastTestStartedAt: null,
      submittedAt: null,
      reviewedAt: Date.now() - 86_400_000,
      reviewNote: null,
      onlineAt: Date.now() - 86_400_000,
      pausedBy: null,
      pausedAt: null,
      retiredAt: null,
      breakerUntil: null,
      version: 3,
      createdAt: Date.now() - 2 * 86_400_000,
      updatedAt: pausedAt,
      ownerUsername: "stars_owner",
      missedInRow: 0,
      today: { calls: {}, total: 0, answeredRate: null, averageMs: null },
      pauseReason: null,
      openHongbao: 2,
      unseenChanges: 0,
      attention: 0,
      week: {
        confirmed: 30,
        noRecipient: 8,
        notAllowed: 2,
        otherFailed: 0,
        waiting: 1,
      },
      day: {
        confirmed: 5,
        noRecipient: 14,
        notAllowed: 2,
        otherFailed: 0,
        waiting: 0,
      },
      failing: true,
    };
    void pausedAt;
    const paused: unknown[] = [];
    await page.route("**/api/admin/points", (route) =>
      route.fulfill({
        json: {
          settings: { enabled: true, version: 1, updatedAt: Date.now() },
          systems: [system],
        },
      }),
    );
    await page.route("**/api/admin/points/*/usage", (route) =>
      route.fulfill({
        json: {
          usage: {
            keys: 0,
            invalidKeys: 0,
            hongbao: 0,
            senders: 0,
            claimants: 0,
            week: { count: 0, amountMinor: 0 },
            all: { count: 0, amountMinor: 0 },
          },
          trend: [],
        },
      }),
    );
    const rates: unknown[] = [];
    await page.route("**/api/admin/points/*/rate", (route) => {
      rates.push(route.request().postDataJSON());
      return route.fulfill({ json: { system: { ...system, rate: 2 } } });
    });
    await page.route("**/api/admin/points/*/pause", (route) => {
      paused.push(route.request().postDataJSON());
      return route.fulfill({
        json: { system: { ...system, status: "paused" } },
      });
    });
    await openApp(page, `/admin/points?id=${system.id}`);
    await page.getByRole("button", { name: "暂停", exact: true }).click();
    const ask = page.getByRole("dialog", { name: "暂停「星星」" });
    await expect(
      ask.getByText(/添加的人 @stars_owner 会收到私信/),
    ).toBeVisible();
    await ask.getByRole("textbox", { name: /原因/ }).fill("对方接口在升级");
    await ask.getByRole("button", { name: "暂停", exact: true }).click();
    await expect.poll(() => paused).toEqual([{ reason: "对方接口在升级" }]);

    // 第三批: the 站长 turns the rate down.
    await page.getByRole("button", { name: "调整" }).click();
    const rate = page.getByRole("dialog", {
      name: "调整「星星」的每秒最多调用",
    });
    await rate.getByRole("textbox", { name: "每秒最多调用" }).fill("2");
    await rate.getByRole("button", { name: "保存" }).click();
    await expect.poll(() => rates).toEqual([{ rate: 2 }]);
    // The list's order is in the address.
    await page.getByRole("button", { name: "失败率最高" }).click();
    await expect(page).toHaveURL(/sort=failed/);

    // 操作记录, newest first.
    await page.route(`**/api/admin/points/${system.id}`, (route) =>
      route.fulfill({
        json: { system, tests: [], changes: [], attention: [] },
      }),
    );
    await page.route(`**/api/admin/points/${system.id}/events*`, (route) =>
      route.fulfill({
        json: {
          items: [
            {
              id: "e3",
              at: Date.now() - 60_000,
              actor: "admin",
              actorUsername: "admin",
              action: "pause",
              note: "对方接口在升级",
            },
            {
              id: "e2",
              at: Date.now() - 3_600_000,
              actor: "system",
              actorUsername: null,
              action: "breaker",
              note: "连续 5 次没有回复，发放暂停 10 分钟",
            },
            {
              id: "e1",
              at: Date.now() - 86_400_000,
              actor: "owner",
              actorUsername: "stars_owner",
              action: "rate",
              note: "每秒最多调用 10 → 5",
            },
          ],
          nextCursor: null,
        },
      }),
    );
    await openApp(page, `/admin/points/${system.id}/events`);
    await expect(page.getByText("暂停：对方接口在升级")).toBeVisible();
    await expect(page.getByText("站长 @admin")).toBeVisible();
    await expect(
      page.getByText("熔断：连续 5 次没有回复，发放暂停 10 分钟"),
    ).toBeVisible();
    await expect(page.getByText("系统", { exact: true })).toBeVisible();
    await expect(page.getByText("改了每秒最多调用 10 → 5")).toBeVisible();
    await expect(page.getByText("添加的人 @stars_owner")).toBeVisible();
  });

  test("三方积分 · 发放记录：红包作者一页，近 7 天发得多的在前，写密钥是否有效（§17）", async ({
    page,
  }) => {
    await mockSession(page, admin);
    const pausedAt = Date.now();
    const system = {
      id: "eeeeeeee-1111-4222-8333-444444444444",
      name: "星星",
      unit: "星星",
      step: 100,
      issuerName: "星星乐园",
      host: "stars.example.com",
      status: "paused",
      intro: "",
      keyGuide: "",
      noRecipient: "",
      arrival: "",
      notAllowed: "",
      insufficient: "",
      keyInvalid: "",
      baseUrl: "https://stars.example.com/hb",
      rate: 5,
      endpointVersion: 1,
      hasTestKey: true,
      testRecipientId: "1",
      passed: true,
      passedTestId: "t1",
      lastTestStartedAt: null,
      submittedAt: null,
      reviewedAt: Date.now() - 86_400_000,
      reviewNote: null,
      onlineAt: Date.now() - 86_400_000,
      pausedBy: "owner",
      pausedAt,
      retiredAt: null,
      breakerUntil: null,
      version: 3,
      createdAt: Date.now() - 2 * 86_400_000,
      updatedAt: pausedAt,
      ownerUsername: "stars_owner",
      missedInRow: 0,
      today: { calls: {}, total: 0, answeredRate: null, averageMs: null },
      pauseReason: "在升级接口，今晚恢复",
      openHongbao: 2,
      unseenChanges: 0,
      attention: 0,
      week: {
        confirmed: 30,
        noRecipient: 8,
        notAllowed: 2,
        otherFailed: 0,
        waiting: 1,
      },
      day: {
        confirmed: 5,
        noRecipient: 14,
        notAllowed: 2,
        otherFailed: 0,
        waiting: 0,
      },
      failing: true,
    };
    void pausedAt;
    const sum = (count: number, amountMinor: number) => ({
      count,
      amountMinor,
    });
    await page.route(`**/api/admin/points/${system.id}`, (route) =>
      route.fulfill({
        json: { system, tests: [], changes: [], attention: [] },
      }),
    );
    await page.route(`**/api/admin/points/${system.id}/records*`, (route) => {
      const kind = new URL(route.request().url()).searchParams.get("kind");
      return route.fulfill({
        json:
          kind === "senders"
            ? {
                items: [
                  {
                    username: "big_sender",
                    hongbao: 5,
                    open: 1,
                    lastOpenedAt: Date.now() - 3_600_000,
                    all: sum(80, 800_00),
                    weekAmountMinor: 300_00,
                    key: "ok",
                  },
                  {
                    username: "old_sender",
                    hongbao: 2,
                    open: 0,
                    lastOpenedAt: Date.now() - 10 * 86_400_000,
                    all: sum(20, 200_00),
                    weekAmountMinor: 0,
                    key: "invalid",
                  },
                ],
              }
            : {
                totals: {
                  today: {
                    confirmed: sum(5, 50_00),
                    waiting: sum(0, 0),
                    failed: {
                      ...sum(16, 160_00),
                      noRecipient: 14,
                      notAllowed: 2,
                      other: 0,
                    },
                  },
                  week: {
                    confirmed: sum(30, 300_00),
                    waiting: sum(1, 10_00),
                    failed: {
                      ...sum(10, 100_00),
                      noRecipient: 8,
                      notAllowed: 2,
                      other: 0,
                    },
                  },
                },
                attention: [
                  {
                    id: "aaaaaaaa-bbbb-4ccc-8ddd-000000000001",
                    outTradeNo: "hbp_1",
                    tradeNo: null,
                    recipientId: "10001",
                    recipientUsername: "lucky",
                    amountMinor: 10_00,
                    status: "unknown",
                    reason: "network",
                    misses: 4,
                    attempts: 4,
                    resent: false,
                    updatedAt: Date.now(),
                    activityId: "aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee",
                    title: "圣诞快乐",
                    authorUsername: "big_sender",
                  },
                ],
              },
      });
    });
    await openApp(page, `/admin/points/${system.id}/records?tab=senders`);
    await expect(page.getByText("发放失败 16 笔")).toBeVisible();
    await expect(page.getByText("占 76%")).toBeVisible();
    const rows = page.getByRole("listitem");
    await expect(rows.first()).toContainText("@big_sender");
    await expect(rows.first()).toContainText("5 个红包（1 个进行中）");
    await expect(rows.first()).toContainText("近 7 天发出 300 星星");
    await expect(rows.first()).toContainText("一共 800 星星（80 笔）");
    await expect(rows.nth(1)).toContainText("@old_sender");
    await expect(rows.nth(1)).toContainText("密钥失效");
    // The issuer's 没到账的 is the 站长's to settle, and keeps its name.
    await page.getByRole("button", { name: "要处理的" }).click();
    await expect(page.getByText("@lucky")).toBeVisible();
    await expect(page.getByRole("button", { name: "再查一次" })).toBeVisible();
    await expect(
      page.getByRole("button", { name: "标为发放失败" }),
    ).toBeVisible();
  });

  test("网站设置：别人先存了，改过的那一项保留，其余跟着新版本", async ({
    page,
  }) => {
    await mockSession(page, admin);
    const settings = await mockRateLimits(page);
    await answer(page, "audit", () => list([]));
    await openApp(page, "/admin/settings");
    await expect(
      page.getByText(/第 2 版 · .* 由 测试管理员 修改/),
    ).toBeVisible();
    await page.getByRole("textbox", { name: "首页" }).fill("8");
    // Saved elsewhere (another window) as version 3 just before.
    settings.saveElsewhere(5, 3);
    await page.getByRole("button", { name: "保存设置" }).click();
    await expect(
      page.getByText(
        "保存没有完成：设置刚在别处改成第 3 版（首页 5 秒、红包页 3 秒）。你的输入还在，确认后再保存一次。",
      ),
    ).toBeVisible();
    await expect(page.getByRole("textbox", { name: "首页" })).toHaveValue("8");
    await expect(page.getByRole("textbox", { name: "红包页" })).toHaveValue(
      "3",
    );
    await page.getByRole("button", { name: "保存设置" }).click();
    await expect(shown(page, "已保存，立即生效")).toBeVisible();
    expect(settings.sent[1]).toEqual({
      expectedVersion: 3,
      homeIntervalSeconds: 8,
      activityIntervalSeconds: 3,
    });
    await expect(page.getByText(/^第 4 版/)).toBeVisible();
  });

  test("网站设置：输入后切走再回来，读到的新版本不会被悄悄盖掉", async ({
    page,
  }) => {
    await mockSession(page, admin);
    const settings = await mockRateLimits(page);
    await openApp(page, "/admin/settings");
    await page.getByRole("textbox", { name: "首页" }).fill("8");
    // Meanwhile it is saved elsewhere; coming back to the window reads it.
    settings.saveElsewhere(10, 2);
    const reads = settings.reads();
    await page.evaluate(() =>
      document.dispatchEvent(new Event("visibilitychange", { bubbles: true })),
    );
    await expect.poll(() => settings.reads()).toBeGreaterThan(reads);
    await page.getByRole("button", { name: "保存设置" }).click();
    // Checked against the version the typing started from: a conflict.
    await expect(
      page.getByText(/^保存没有完成：设置刚在别处改成第 3 版/),
    ).toBeVisible();
    expect(settings.sent[0]).toMatchObject({ expectedVersion: 2 });
    await expect(page.getByRole("textbox", { name: "首页" })).toHaveValue("8");
  });

  // 发放失败转入🐟额 (docs/claim-convert-design.md §8.6).
  test("网站设置：发放失败转入🐟额的开关、数字和费率，保存后发出去的带这两项，操作记录写得出来", async ({
    page,
  }) => {
    await mockSession(page, admin);
    await mockRateLimits(page);
    await answer(page, "audit", () =>
      list([
        {
          id: "change-5",
          type: "balance_settings",
          actorUserId: admin.id,
          actorDisplayName: admin.displayName,
          actorAvatarUrl: null,
          previousVersion: 4,
          nextVersion: 5,
          before: { claimConvertEnabled: false, claimConvertFeePercent: 15 },
          after: { claimConvertEnabled: true, claimConvertFeePercent: 12 },
          createdAt: Date.now(),
        },
      ]),
    );
    let stats: ClaimConvertStats = {
      paid: { count: 10, amount: "82.00", credit: "69.70" },
      direct: { count: 2, credit: "3.74" },
      sending: 3,
    };
    await answer(page, "claim-conversions", () => ({ stats }));
    let saved: Record<string, unknown> = {
      version: 4,
      topupEnabled: true,
      topupOpenEnabled: false,
      withdrawEnabled: true,
      topupFeePercent: 12,
      withdrawFeePercent: 12,
      withdrawMaxMinor: 100_000,
      hongbaoEnabled: true,
      raiseEnabled: false,
      transferEnabled: true,
      pageEnabled: true,
      tipEnabled: true,
      tipPasswordFreeEnabled: true,
      creditVerifyEnabled: false,
      claimConvertEnabled: false,
      claimConvertFeePercent: 15,
      updatedAt: Date.now() - hour,
    };
    const sent: Record<string, unknown>[] = [];
    await page.route(
      (url) => url.pathname === "/api/admin/balance/settings",
      (route) => {
        if (route.request().method() === "PATCH") {
          const { expectedVersion, ...next } = route
            .request()
            .postDataJSON() as Record<string, unknown> & {
            expectedVersion: number;
          };
          sent.push(next);
          saved = {
            ...next,
            version: expectedVersion + 1,
            updatedAt: Date.now(),
          };
          return route.fulfill({ json: { settings: saved } });
        }
        return route.fulfill({
          json: {
            settings: saved,
            recentChanges: [],
            platformApp: null,
            owner: null,
          },
        });
      },
    );
    await openApp(page, "/admin/settings");
    const fish = page.getByRole("region", { name: "🐟额" });
    const toggle = fish.getByRole("switch", { name: "发放失败转入🐟额" });
    const told =
      "开着时，商户直发的 LDC 红包可以由作者开启“对方没有 Credit 账户时，改发到对方的🐟额”：Credit 站找不到领取者的账户时，作者的商户把这一份发给平台应用所在的 Credit 账户，Credit 站确认后系统给领取者记🐟。关掉后不再新转入，已经在转入的照常完成。还没有平台应用，开着也不会转入。";
    await expect(toggle).toHaveAttribute("aria-checked", "false");
    await expect(toggle).toHaveAccessibleDescription(
      `${told}作者的商户已付到平台账户 10 笔，共 82.00 LDC，记入 69.70 🐟；3 笔正在转入。你自己发的红包直接记入 2 笔，共 3.74 🐟。`,
    );
    const fee = fish.getByRole("textbox", { name: "奖励转入的费率" });
    await expect(fee).toHaveValue("15");
    await expect(
      fish.getByText(
        "填 Credit 站最高一档的分发费率，0–50。领取者到账的🐟 = 面额 − 面额 × 费率。",
      ),
    ).toBeVisible();
    // Over Credit's highest: not saved.
    await fee.fill("60");
    await expect(fish.getByText("请填 0–50 的整数")).toBeVisible();
    await expect(
      fish.getByRole("button", { name: "保存🐟额设置" }),
    ).toHaveAttribute("aria-disabled", "true");
    await fee.fill("12");
    await toggle.click();
    await fish.getByRole("button", { name: "保存🐟额设置" }).click();
    await expect(fish.getByText("已保存，立即生效")).toBeVisible();
    expect(sent).toEqual([
      expect.objectContaining({
        claimConvertEnabled: true,
        claimConvertFeePercent: 12,
      }),
    ]);
    await expect(toggle).toHaveAttribute("aria-checked", "true");

    // A half with nothing to say is left out.
    stats = { ...stats, direct: { count: 0, credit: "0.00" }, sending: 0 };
    await openApp(page, "/admin/settings");
    await expect(toggle).toHaveAccessibleDescription(
      `${told}作者的商户已付到平台账户 10 笔，共 82.00 LDC，记入 69.70 🐟。`,
    );
    await openApp(page, "/admin/audit");
    await expect(
      page.getByText("发放失败转入🐟额 关 → 开；奖励转入的费率 15% → 12%", {
        exact: true,
      }),
    ).toBeVisible();
  });

  // 转入对所有人开放 (docs/topup-open-design.md §3.1).
  test("网站设置：🐟额里有“转入对所有人开放”和它的说明，打开后保存，发出去的带 topupOpenEnabled", async ({
    page,
  }) => {
    await mockSession(page, admin);
    await mockRateLimits(page);
    await answer(page, "audit", () => list([]));
    let saved = {
      version: 4,
      topupEnabled: true,
      topupOpenEnabled: false,
      withdrawEnabled: true,
      topupFeePercent: 12,
      withdrawFeePercent: 12,
      withdrawMaxMinor: 100_000,
      hongbaoEnabled: true,
      transferEnabled: true,
      pageEnabled: true,
      tipEnabled: true,
      tipPasswordFreeEnabled: true,
      creditVerifyEnabled: false,
      claimConvertEnabled: false,
      claimConvertFeePercent: 15,
      updatedAt: Date.now() - hour,
    };
    const sent: Record<string, unknown>[] = [];
    await page.route(
      (url) => url.pathname === "/api/admin/balance/settings",
      (route) => {
        if (route.request().method() === "PATCH") {
          const body = route.request().postDataJSON() as typeof saved & {
            expectedVersion: number;
          };
          sent.push(body);
          const { expectedVersion, ...next } = body;
          saved = {
            ...next,
            version: expectedVersion + 1,
            updatedAt: Date.now(),
          };
          return route.fulfill({ json: { settings: saved } });
        }
        return route.fulfill({
          json: {
            settings: saved,
            recentChanges: [],
            platformApp: null,
            owner: null,
          },
        });
      },
    );
    await openApp(page, "/admin/settings");
    const fish = page.getByRole("region", { name: "🐟额" });
    // Right under 转入, which keeps its own name.
    await expect(fish.getByRole("switch").nth(1)).toHaveAccessibleName(
      "转入对所有人开放",
    );
    const toggle = fish.getByRole("switch", { name: "转入对所有人开放" });
    await expect(toggle).toHaveAttribute("aria-checked", "false");
    await expect(toggle).toHaveAccessibleDescription(
      "关着时只有开通🐟额 PLUS 的人能转入。打开后，登录的人都能转入。",
    );
    await toggle.click();
    await fish.getByRole("button", { name: "保存🐟额设置" }).click();
    await expect(fish.getByText("已保存，立即生效")).toBeVisible();
    expect(sent).toEqual([
      expect.objectContaining({
        expectedVersion: 4,
        topupEnabled: true,
        topupOpenEnabled: true,
      }),
    ]);
    await expect(toggle).toHaveAttribute("aria-checked", "true");
    await expect(fish.getByText(/^第 5 版/)).toBeVisible();
  });

  test("地址里的编号不完整：标签写编号无效，不参与筛选", async ({ page }) => {
    await mockSession(page, admin);
    const queries = await answer(page, "payments", () => list([payment()]));
    await openApp(page, "/admin/payments?activity=aaaa-bbbb");
    await expect(page.getByText("红包：编号无效")).toBeVisible();
    await expect(page.getByRole("button", { name: /小满/ })).toBeVisible();
    expect(queries.every((query) => !query.has("activityId"))).toBe(true);
  });

  test("下一批没读到：列表末尾可重试，不当作刷新失败", async ({ page }) => {
    await mockSession(page, admin);
    await page.route(
      (url) => url.pathname === "/api/admin/users",
      (route) =>
        new URL(route.request().url()).searchParams.has("cursor")
          ? route.fulfill({ status: 500, json: { error: {} } })
          : route.fulfill({
              json: {
                ...list(
                  [user("admin-1", "站长"), user(recipientId, "小满")],
                  3,
                ),
                nextCursor: `${Date.now()}:${recipientId}`,
              },
            }),
    );
    await openApp(page, "/admin/users");
    await expect(
      page.getByText("后续记录读取失败，可重试加载。"),
    ).toBeVisible();
    await expect(page.getByRole("button", { name: "重试加载" })).toBeVisible();
    await expect(page.getByText("刷新失败，当前内容已保留。")).toHaveCount(0);
  });
});
