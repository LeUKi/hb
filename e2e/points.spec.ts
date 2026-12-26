import { expect, type Page, test } from "@playwright/test";
import { mockSession, openApp, viewer } from "./support/app";

// 三方积分 (docs/third-party-points-design.md) against a mocked API: what
// anyone may send and what one added, 我的密钥 with its balance and 用它发
// 红包, the issuer's 发放记录 and the 设置页.

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const idOf = (n: number) =>
  `eeeeeeee-1111-4222-8333-${String(n).padStart(12, "0")}`;

function system(n: number, extra: Record<string, unknown> = {}) {
  return {
    id: idOf(n),
    name: "星星",
    unit: "星星",
    step: 100,
    issuerName: "星星乐园",
    host: "stars.example.com",
    status: "online",
    intro: "可以兑换头像框。",
    keyGuide: "",
    noRecipient: "",
    arrival: "",
    notAllowed: "",
    insufficient: "",
    keyInvalid: "",
    baseUrl: "https://stars.example.com/hb",
    rate: 5,
    endpointVersion: 1,
    hasTestKey: false,
    testRecipientId: null,
    passed: true,
    passedTestId: "t1",
    lastTestStartedAt: null,
    submittedAt: Date.now() - 9 * DAY,
    reviewedAt: Date.now() - 8 * DAY,
    reviewNote: null,
    onlineAt: Date.now() - 8 * DAY,
    pausedBy: null,
    pausedAt: null,
    pauseReason: null,
    retiredAt: null,
    breakerUntil: null,
    version: 3,
    createdAt: Date.now() - 10 * DAY,
    updatedAt: Date.now(),
    ownerUsername: "stars_owner",
    mine: false,
    ...extra,
  };
}

function payout(n: number, extra: Record<string, unknown> = {}) {
  return {
    id: `aaaaaaaa-bbbb-4ccc-8ddd-${String(n).padStart(12, "0")}`,
    outTradeNo: `hbp_${String(n).padStart(32, "0")}`,
    tradeNo: null,
    recipientId: String(10_000 + n),
    recipientUsername: `user_${n}`,
    amountMinor: 300_00,
    status: "failed",
    reason: "no_recipient",
    misses: 0,
    attempts: 1,
    resent: false,
    updatedAt: Date.now() - n * HOUR,
    activityId: "aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee",
    title: "圣诞快乐",
    authorUsername: "big_sender",
    ...extra,
  };
}

const span = (confirmed: number, waiting: number, failed: number) => ({
  confirmed: { count: confirmed, amountMinor: confirmed * 300_00 },
  waiting: { count: waiting, amountMinor: waiting * 300_00 },
  failed: {
    count: failed,
    amountMinor: failed * 300_00,
    noRecipient: failed,
    notAllowed: 0,
    other: 0,
  },
});

async function mockRecords(page: Page, attention: unknown[]) {
  const asked = { trend: 0, overview: 0, failing: false };
  await mockSession(page, viewer);
  await page.route("**/api/me/points/*", (route) =>
    route.fulfill({ json: { system: system(1), tests: [] } }),
  );
  await page.route("**/api/me/points/*/trend", (route) => {
    asked.trend += 1;
    return route.fulfill({
      json: {
        trend: Array.from({ length: 14 }, (_, index) => ({
          day: Date.now() - (13 - index) * DAY,
          confirmed: index,
          failed: 0,
          averageMs: 100,
        })),
      },
    });
  });
  await page.route("**/api/me/points/*/records*", (route) => {
    const kind = new URL(route.request().url()).searchParams.get("kind");
    if (kind === "calls")
      return route.fulfill({ json: { items: [], next: null } });
    asked.overview += 1;
    return asked.failing
      ? route.fulfill({ status: 500, json: { error: { message: "x" } } })
      : route.fulfill({
          json: {
            totals: { today: span(4, 0, 0), week: span(1893, 3, 5) },
            attention,
          },
        });
  });
  return asked;
}

const records = `/points/${idOf(1)}/records`;

test.describe("三方积分的发放记录", () => {
  const attention = [
    payout(1, { status: "unknown", reason: "network", attempts: 4 }),
    payout(2, { status: "held" }),
    payout(3),
    payout(4, { reason: "not_allowed" }),
    payout(5, { reason: "bad_request", tradeNo: "T-5" }),
  ];

  test("合计写占比，走势只读一次；没到账的能按原因筛选，筛选在地址里", async ({
    page,
  }) => {
    const asked = await mockRecords(page, attention);
    await openApp(page, `${records}?tab=calls`);
    await expect(page.getByText("已发放 1893 笔")).toBeVisible();
    await expect(page.getByText("近 14 天发放")).toBeVisible();
    // 近 7 天's failures lead to the list they are in.
    await page.getByRole("button", { name: "发放失败 5 笔" }).click();
    await expect(page).toHaveURL(new RegExp(`${idOf(1)}/records$`));
    await expect(page.getByText("不到 1%")).toBeVisible();
    await expect(page.getByRole("button", { name: /@user_/ })).toHaveCount(5);
    await page.getByRole("button", { name: /^接口出错/ }).click();
    await expect(page).toHaveURL(/why=issuer/);
    await expect(page.getByRole("button", { name: /@user_/ })).toHaveCount(2);
    await page.getByRole("button", { name: /^其他/ }).click();
    await expect(page.getByText("没有符合条件的发放")).toBeVisible();
    await page.getByRole("button", { name: "刷新" }).click();
    await expect.poll(() => asked.overview).toBeGreaterThan(1);
    expect(asked.trend).toBe(1);
  });

  test("一笔点开：发生了什么、接下来怎么办，单号能复制，红包是链接", async ({
    page,
  }) => {
    await mockRecords(page, attention);
    await openApp(page, records);
    await page.getByRole("button", { name: /@user_5/ }).click();
    const dialog = page.getByRole("dialog");
    await expect(dialog).toContainText(
      "你的接口回了 bad_request，请核对接口。这笔不会再发。",
    );
    await expect(dialog).toContainText("T-5");
    await expect(
      dialog.getByRole("link", { name: "圣诞快乐" }),
    ).toHaveAttribute("href", /%F0%9F%A7%A7|🧧/);
    await dialog.getByRole("button", { name: "关闭" }).click();
    await expect(dialog).toHaveCount(0);
    await page.getByRole("button", { name: /@user_1/ }).click();
    await expect(page.getByRole("dialog")).toContainText(
      "还不知道你的网站有没有收到这一笔。",
    );
    // Only the 站长 settles one.
    await expect(page.getByRole("button", { name: "再查一次" })).toHaveCount(0);
  });

  test("合计第一次读取失败：在别的页签说读取失败，重试后补上", async ({
    page,
  }) => {
    const asked = await mockRecords(page, attention);
    asked.failing = true;
    await openApp(page, `${records}?tab=calls`);
    await expect(page.getByText("合计读取失败")).toBeVisible({
      timeout: 20_000,
    });
    asked.failing = false;
    await page.getByRole("button", { name: "重试" }).click();
    await expect(page.getByText("已发放 1893 笔")).toBeVisible();
    await expect(page.getByText("合计读取失败")).toHaveCount(0);
  });
});
