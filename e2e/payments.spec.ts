import { expect, type Page, test } from "@playwright/test";
import type {
  AccountPayment,
  AccountPaymentDetail,
  AccountPaymentList,
  Merchant,
  MerchantList,
  MerchantPaymentDetail,
  MerchantUsage,
  PublicActivity,
} from "../packages/contracts/src";
import { encodeActivityEmoji } from "../packages/contracts/src";
import { mockSession, openApp, shown, viewer } from "./support/app";

// 付款记录, 付款详情 and LDC 商户配置 (migration phase 3), mocked.

const activityId = "aaaaaaaa-1111-4222-8333-444444444444";
const merchantId = "bbbbbbbb-1111-4222-8333-444444444444";
const hour = 3_600_000;

function payment(
  id: string,
  status: AccountPayment["status"],
  extra: Partial<AccountPayment> = {},
): AccountPayment {
  return {
    id,
    mode: "real",
    status,
    reason: status === "attention" ? "recipient" : null,
    confirmedAt:
      status === "confirmed" ? new Date(Date.now() - hour).toISOString() : null,
    amount: "0.66",
    businessNo: `hb_${id.replaceAll("-", "")}`,
    externalOrderId: status === "confirmed" ? "ldc_order_1" : null,
    createdAt: new Date(Date.now() - 2 * hour).toISOString(),
    nextRunAt: new Date(Date.now() + hour).toISOString(),
    source: "claim",
    claimId: `claim-${id}`,
    activityId,
    acceptanceId: null,
    merchantId,
    recipientProfile: {
      username: "linjian",
      displayName: "林间",
      avatarUrl: null,
    },
    ...extra,
  };
}

const list: AccountPaymentList = {
  items: [
    payment("11111111-2222-4333-8444-555555555551", "waiting", {
      reason: "credentials",
    }),
    payment("11111111-2222-4333-8444-555555555552", "attention"),
    payment("11111111-2222-4333-8444-555555555553", "confirmed"),
    payment("11111111-2222-4333-8444-555555555554", "failed", {
      reason: "recipient",
    }),
  ],
  activities: {
    [activityId]: {
      id: activityId,
      title: "周末红包",
      rewardType: "ldc",
      participationMode: "password",
      forceDedicated: false,
      status: "active",
      version: 2,
      createdAt: new Date(Date.now() - 3 * hour).toISOString(),
      openedAt: new Date(Date.now() - 3 * hour).toISOString(),
      deadlineAt: new Date(Date.now() + hour).toISOString(),
      topicUrl: null,
      totalCount: 5,
      claimedCount: 3,
      reward: {
        mode: "fixed",
        totalAmount: "3.30",
        unitAmount: "0.66",
        count: 5,
      },
      confirmedAmount: "0.66",
      confirmedCount: 1,
      openCount: 2,
      failedCount: 1,
    },
  },
  summary: {
    confirmedAmount: "0.66",
    confirmedCount: 1,
    openAmount: "1.32",
    openCount: 2,
    attentionCount: 1,
    heldCount: 0,
    failedCount: 1,
    repairableCount: 1,
    firstRepairableId: "11111111-2222-4333-8444-555555555551",
    openMerchantIds: [merchantId],
  },
  total: 4,
  nextCursor: null,
};

function merchant(extra: Partial<Merchant> = {}): Merchant {
  return {
    id: merchantId,
    label: "默认商户",
    usageStatus: "current",
    publicationEligibility: {
      allowed: true,
      reason: null,
      credentialVersion: 2,
    },
    clientId: "new_client_2026",
    version: 3,
    credentialVersion: 2,
    pausedReason: null,
    createdAt: new Date(Date.now() - 48 * hour).toISOString(),
    updatedAt: new Date(Date.now() - hour).toISOString(),
    credentialVerification: {
      status: "passed",
      credentialVersion: 2,
      checkedAt: new Date(Date.now() - hour).toISOString(),
      nextCheckAt: null,
      reason: null,
    },
    capabilities: { canExecutePayments: true, canSimulate: false },
    mode: "real",
    ...extra,
  } as Merchant;
}

function detail(repaired: boolean): AccountPaymentDetail {
  const base = list.items[0] as AccountPayment;
  const payment: MerchantPaymentDetail = {
    ...base,
    status: repaired ? "reconciling" : "waiting",
    reason: repaired ? "unknown" : "credentials",
    config: {
      originalClientId: "old_client_2025",
      effectiveClientId: "old_client_2025",
      credentialVersion: 1,
      identityCorrectionVersion: 0,
      canRepairCredentials: !repaired,
    },
    identityCorrections: [],
    recipientProfile: base.recipientProfile,
    recoveryPolicy: "claim_same_order_v1",
    firstSendAt: base.createdAt,
    endedAt: null,
    usernameCorrection: null,
    nextAction: repaired ? "query" : "none",
    nextSendAt: null,
    nextQueryAt: repaired ? new Date(Date.now() + 60_000).toISOString() : null,
    sendBlockReason: null,
    orderObservedAt: null,
    orderEvidence: null,
    retryAuthorization: null,
    duplicateProbe: null,
    recipientId: "1001",
    recipientUsername: "linjian",
    attemptCount: 1,
    reconciliationCount: 0,
    unknownOutcome: repaired,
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
        recipientUsername: "linjian",
        credentialVersion: 1,
        startedAt: base.createdAt,
        finishedAt: base.createdAt,
      },
    ],
    nextAttemptsCursor: null,
  };
  return {
    payment,
    merchant: merchant(),
    activity: { id: activityId, title: "周末红包", draw: false },
  };
}

async function mockPayments(page: Page, answer = list) {
  const filters: string[] = [];
  await page.route("**/api/me/payments?**", (route) => {
    filters.push(
      new URL(route.request().url()).searchParams.get("status") ?? "",
    );
    return route.fulfill({ json: answer });
  });
  return filters;
}

/** The account's merchants; how many times they were read. */
async function mockMerchants(page: Page, items: Merchant[]) {
  const reads = { count: 0 };
  await page.route("**/api/me/merchants", (route) => {
    reads.count += 1;
    return route.fulfill({
      json: {
        items,
        nextCursor: null,
        currentMerchantId: merchantId,
        canCreate: false,
        canSimulate: false,
      } satisfies MerchantList,
    });
  });
  return reads;
}

const rejected: Merchant["credentialVerification"] = {
  status: "rejected",
  credentialVersion: 2,
  checkedAt: new Date(Date.now() - hour).toISOString(),
  nextCheckAt: null,
  reason: "credentials",
};

test.describe("付款记录", () => {
  test("合计、两条提示、按红包分组和筛选", async ({ page }) => {
    await mockSession(page, viewer);
    const filters = await mockPayments(page);
    await mockMerchants(page, [merchant()]);
    await openApp(page, "/payments");
    // Two figures; 发放异常 is the red note's and its filter's.
    await expect(page.locator("main dt")).toHaveText(["已发放", "未完成"]);
    await expect(page.getByText("2 笔，其中 1 笔系统会继续处理")).toBeVisible();
    await expect(
      page.getByText("有 1 笔付款等你更新原来集市应用的密钥"),
    ).toBeVisible();
    await expect(page.getByText("有 1 笔付款发放异常")).toBeVisible();
    await expect(
      page.getByRole("heading", { name: "周末红包", level: 2 }),
    ).toBeVisible();
    await expect(
      page.getByText("已发放 1 / 4 笔2 笔未完成1 笔发放失败"),
    ).toBeVisible();
    // A list does not know which 集市应用 it is: a word for either.
    await expect(
      page.getByText("商户密钥未通过检查，发放已暂停。"),
    ).toBeVisible();
    // 查看 goes to those payments, and the choice takes the focus.
    const status = page.getByRole("group", { name: "付款状态" });
    await page.getByRole("link", { name: "查看" }).click();
    await expect(page).toHaveURL(/\/payments\?filter=attention$/);
    await expect.poll(() => filters).toContain("attention");
    await expect(page.getByRole("link", { name: "查看" })).toHaveCount(0);
    await expect(
      status.getByRole("button", { name: /发放异常/ }),
    ).toBeFocused();
    await page
      .getByRole("group", { name: "付款状态" })
      .getByRole("button", { name: /未完成/ })
      .click();
    await expect(page).toHaveURL(/\/payments\?filter=open$/);
    await expect.poll(() => filters).toContain("open");
    // 发放失败 is over: neither 未完成 nor 发放异常, a filter of its own.
    await expect(
      page
        .getByText(
          "收款人没有 LINUX DO Credit 账户，重新发送期限已过，本次发放已终止。",
        )
        .first(),
    ).toBeVisible();
    await page
      .getByRole("group", { name: "付款状态" })
      .getByRole("button", { name: /发放失败/ })
      .click();
    await expect(page).toHaveURL(/\/payments\?filter=failed$/);
    await expect.poll(() => filters).toContain("failed");
  });

  test("转入🐟额：停着的写等领取者选，转入的那一行写转入 @… 的🐟额；详情说清钱发给谁，两笔互相点得开", async ({
    page,
  }) => {
    await mockSession(page, viewer);
    await mockMerchants(page, [merchant()]);
    const original = "11111111-2222-4333-8444-666666666661";
    const converted = "11111111-2222-4333-8444-666666666662";
    const held = "11111111-2222-4333-8444-666666666663";
    const refused = "11111111-2222-4333-8444-666666666664";
    const conversion = {
      role: "payment",
      via: "payment",
      status: "done",
      credit: "0.56",
      feePercent: 15,
      triggeredBy: "lapse",
      creditedAt: new Date(Date.now() - hour).toISOString(),
      otherId: original,
    } satisfies AccountPayment["conversion"];
    const done = payment(converted, "confirmed", { conversion });
    await page.route("**/api/me/payments?**", (route) =>
      route.fulfill({
        json: {
          ...list,
          items: [
            payment(held, "attention", {
              resendUntil: new Date(Date.now() + 8 * 60_000).toISOString(),
              convertsAfter: true,
            }),
            done,
            payment(refused, "failed", {
              reason: "convert",
              conversion: {
                ...conversion,
                status: "failed",
                creditedAt: null,
              },
            }),
          ],
          summary: { ...list.summary, attentionCount: 0, heldCount: 1 },
          total: 3,
        } satisfies AccountPaymentList,
      }),
    );
    const base = detail(true);
    const one = (payment: AccountPayment): AccountPaymentDetail => ({
      ...base,
      payment: {
        ...base.payment,
        unknownOutcome: false,
        firstSendAt: payment.createdAt,
        attempts: [
          {
            ...(base.payment.attempts[0] as (typeof base.payment.attempts)[0]),
            outcome: payment.status === "confirmed" ? "succeeded" : "rejected",
            reason: payment.status === "confirmed" ? null : "recipient",
          },
        ],
        ...payment,
      },
    });
    await page.route(`**/api/me/payments/${converted}`, (route) =>
      route.fulfill({ json: one(done) }),
    );
    await page.route(`**/api/me/payments/${original}`, (route) =>
      route.fulfill({
        json: one(
          payment(original, "failed", {
            reason: "converted",
            conversion: {
              ...conversion,
              role: "original",
              otherId: converted,
            },
          }),
        ),
      }),
    );
    await openApp(page, "/payments");
    const rows = page.locator("main li");
    await expect(rows.nth(0)).toContainText("待重新发送");
    await expect(rows.nth(0)).toContainText(
      "领取者可在 15 分钟内重新发送一次或转入🐟额，逾期系统将自动转入对方的🐟额。",
    );
    // Nothing for the sender to see to: the sums say so too.
    await expect(page.getByText(/笔付款发放异常/)).toHaveCount(0);
    await expect(page.getByText("2 笔，系统会继续处理")).toBeVisible();
    await expect(rows.nth(1)).toContainText("已转入🐟额");
    await expect(rows.nth(1)).toContainText("转入 @linjian 的🐟额");
    await expect(rows.nth(2)).toContainText("发放失败");
    await expect(rows.nth(2)).toContainText(
      "转入 @linjian 的🐟额 · Credit 站拒绝了这笔付款，未能转入对方的🐟额，本次发放已终止。",
    );

    await rows.nth(1).getByRole("link").click();
    await expect(
      page.getByRole("heading", { name: "转入 林间 的🐟额" }),
    ).toBeVisible();
    await expect(page.getByText("改发到对方的🐟额")).toBeVisible();
    await expect(
      page.getByText(
        "LINUX DO Credit 站未找到 @linjian 的账户。按这个红包的设置，这份奖励由你的商户发给站长的 Credit 账户，Credit 站确认后系统给对方的🐟额记 0.56 🐟。",
      ),
    ).toBeVisible();
    await expect(
      page.getByText("0.66 LDC 由你的商户发给站长的 Credit 账户"),
    ).toBeVisible();
    await expect(
      page.getByText("确认到账，系统已给对方记 0.56 🐟"),
    ).toBeVisible();

    await page.getByRole("link", { name: "原来的付款" }).click();
    await expect(page).toHaveURL(new RegExp(`/payments/${original}$`));
    await expect(
      page.getByRole("heading", { name: "付给 林间" }),
    ).toBeVisible();
    await expect(
      page.getByText(
        "LINUX DO Credit 站未找到 @linjian 的账户，这一笔没有发出，已改为转入对方的🐟额。",
      ),
    ).toBeVisible();
    await expect(page.getByText("15 分钟内没有选择")).toBeVisible();
    await expect(page.getByText("发放失败")).toHaveCount(0);
    await page.getByRole("link", { name: "转入的付款" }).click();
    await expect(page).toHaveURL(new RegExp(`/payments/${converted}$`));
  });

  test("商户停着：付款记录写明等什么、到哪里处理，不另外轮询；付款结果在核对不提示", async ({
    page,
  }) => {
    await mockSession(page, viewer);
    const old = "bbbbbbbb-1111-4222-8333-555555555555";
    await mockPayments(page, {
      ...list,
      summary: {
        ...list.summary,
        openCount: 12,
        attentionCount: 0,
        repairableCount: 0,
        firstRepairableId: null,
        openMerchantIds: [merchantId],
      },
    });
    const reads = await mockMerchants(page, [
      merchant({
        pausedReason: "funds",
        fundsStopAt: new Date(Date.now() + 52 * hour).toISOString(),
      }),
      // Nothing waits for this one: its 密钥 is no news here.
      merchant({
        id: old,
        label: "去年的商户",
        usageStatus: "legacy",
        credentialVerification: rejected,
      }),
    ]);
    await openApp(page, "/payments");
    await expect(page.getByText("12 笔，等商户补足余额")).toBeVisible();
    await expect(
      page.getByText("发放已暂停：商户余额不足（默认商户）"),
    ).toBeVisible();
    await expect(
      page.getByText(
        /^在 Credit 站补足余额后，系统会自动继续发放。.+ 前仍不足，没发出的奖励会终止发放，进行中的红包也会结束。$/,
      ),
    ).toBeVisible();
    await expect(
      page.getByRole("link", { name: "前往 Credit 站" }),
    ).toHaveAttribute("href", "https://credit.linux.do/merchant");
    await expect(page.getByText(/去年的商户/)).toHaveCount(0);
    expect(reads.count).toBe(1);

    // Between a payment's sending and its check the engine says "unknown".
    await page.unroute("**/api/me/merchants");
    await mockMerchants(page, [merchant({ pausedReason: "unknown" })]);
    await openApp(page, "/payments");
    await expect(page.getByText("12 笔，系统会继续处理")).toBeVisible();
    await expect(page.getByText(/^发放已暂停：/)).toHaveCount(0);

    // Not read: only how many, never that they go on.
    await page.unroute("**/api/me/merchants");
    await page.route("**/api/me/merchants", (route) =>
      route.fulfill({ status: 500, json: { error: { message: "读取失败" } } }),
    );
    await openApp(page, "/payments");
    await expect(page.getByText("12 笔", { exact: true })).toBeVisible();
    await expect(page.getByText(/系统会继续处理/)).toHaveCount(0);

    await page.unroute("**/api/me/merchants");
    await mockMerchants(page, [merchant({ credentialVerification: rejected })]);
    await openApp(page, "/payments");
    await expect(page.getByText("12 笔，等你更新密钥")).toBeVisible();
    await expect(
      page.getByText("发放已暂停：商户的 Client ID 或密钥未通过检查"),
    ).toBeVisible();
    await expect(page.getByRole("link", { name: "去更新" })).toHaveAttribute(
      "href",
      "/merchant",
    );
  });

  test("商户缺余额、密钥又没通过：两条都写；只剩等领取者的，不写在等商户；截止时间定下以后自己出现", async ({
    page,
  }) => {
    await page.clock.install();
    await mockSession(page, viewer);
    const answer = {
      ...list,
      summary: {
        ...list.summary,
        openCount: 3,
        attentionCount: 0,
        heldCount: 0,
        repairableCount: 0,
        firstRepairableId: null,
      },
    };
    await page.route("**/api/me/payments?**", (route) =>
      route.fulfill({ json: answer }),
    );
    let reads = await mockMerchants(page, [
      merchant({ pausedReason: "funds", credentialVerification: rejected }),
    ]);
    await openApp(page, "/payments");
    await expect(page.getByText("3 笔，等商户补足余额")).toBeVisible();
    await expect(page.getByText("发放已暂停：商户余额不足")).toBeVisible();
    await expect(
      page.getByText("发放已暂停：商户的 Client ID 或密钥未通过检查"),
    ).toBeVisible();
    // Until when is not known yet.
    await expect(page.getByText(/前仍不足/)).toHaveCount(0);

    // Known a minute after: no count of the payments moved, but it is asked.
    await page.unroute("**/api/me/merchants");
    reads = await mockMerchants(page, [
      merchant({
        pausedReason: "funds",
        fundsStopAt: new Date(Date.now() + 52 * hour).toISOString(),
      }),
    ]);
    await page.clock.runFor(80_000);
    await expect(page.getByText(/前仍不足/)).toBeVisible();
    // Closing, it is out of reach at once (the clock moved by hand leaves the
    // animation behind).
    await expect(page.getByRole("link", { name: "去更新" })).toHaveCount(0);
    // Once known, not again.
    await page.clock.runFor(150_000);
    expect(reads.count).toBe(1);

    // The three wait for their claimants now: no merchant's to put right.
    answer.summary.heldCount = 3;
    await page.clock.runFor(16_000);
    await expect(page.getByText("3 笔，系统会继续处理")).toBeVisible();
  });

  test("从一个红包的付款记录点进一笔，返回还是这个红包的", async ({ page }) => {
    await mockSession(page, viewer);
    await mockPayments(page);
    await mockMerchants(page, [merchant()]);
    const id = "11111111-2222-4333-8444-555555555551";
    await page.route(`**/api/me/payments/${id}`, (route) =>
      route.fulfill({ json: detail(false) }),
    );
    await page.route(`**/api/activities/${activityId}**`, (route) =>
      route.fulfill({
        json: {
          activity: {
            id: activityId,
            title: "周末红包",
            rewardType: "ldc",
            participationMode: "password",
            status: "active",
            author: {
              id: viewer.id,
              username: viewer.username,
              displayName: viewer.displayName,
              avatarUrl: null,
            },
            forceDedicated: false,
            topicUrl: null,
            openedAt: new Date(Date.now() - hour).toISOString(),
            deadlineAt: new Date(Date.now() + hour).toISOString(),
            quantity: { mode: "exact", total: 50, claimed: 38, remaining: 12 },
            beforeInfo: "",
          } satisfies PublicActivity,
        },
      }),
    );
    const records = `/🧧/${encodeActivityEmoji(activityId)}/🧾`;
    await openApp(page, `${records}?filter=open`);
    await page.locator("main li").getByRole("link").first().click();
    await expect(
      page.getByRole("heading", { name: "付给 林间" }),
    ).toBeVisible();
    await page.getByRole("link", { name: "‹ 付款记录" }).click();
    await expect
      .poll(() => decodeURI(page.url()))
      .toMatch(new RegExp(`${records}\\?filter=open$`, "u"));
    // Opened by itself: to all of them.
    await openApp(page, `/payments/${id}`);
    await expect(
      page.getByRole("link", { name: "‹ 付款记录" }),
    ).toHaveAttribute("href", "/payments");
  });

  test("找一笔：搜索写在地址里，和筛选同时有效，结尾写找到几笔；从详情返回还在", async ({
    page,
  }) => {
    await mockSession(page, viewer);
    await mockMerchants(page, [merchant()]);
    const asked: string[] = [];
    await page.route("**/api/me/payments?**", (route) => {
      const query = new URL(route.request().url()).searchParams;
      const q = query.get("q");
      asked.push(`${query.get("status")}:${q ?? ""}`);
      const items = q
        ? list.items.slice(2, q === "nobody" ? 2 : 3)
        : list.items;
      return route.fulfill({
        json: {
          ...list,
          items,
          summary: { ...list.summary, confirmedCount: 30 },
          total: q ? items.length : 33,
        } satisfies AccountPaymentList,
      });
    });
    const one = list.items[2] as AccountPayment;
    await page.route(`**/api/me/payments/${one.id}`, (route) =>
      route.fulfill({
        json: {
          ...detail(true),
          payment: { ...detail(true).payment, ...one, unknownOutcome: false },
        } satisfies AccountPaymentDetail,
      }),
    );
    await openApp(page, "/payments");
    const box = page.getByRole("searchbox", { name: "找一笔付款" });
    await box.fill(" 小满 ");
    await expect(page).toHaveURL(/\?q=%E5%B0%8F%E6%BB%A1$/);
    await expect(shown(page, "共 1 笔")).toBeVisible();
    await expect(page.locator("main li")).toHaveCount(1);
    // The figures stay the account's.
    await expect(page.getByText("30 笔", { exact: true })).toBeVisible();
    await page
      .getByRole("group", { name: "付款状态" })
      .getByRole("button", { name: /已发放/ })
      .click();
    await expect.poll(() => asked).toContain("confirmed:小满");

    await page.locator("main li").getByRole("link").click();
    await expect(
      page.getByRole("heading", { name: "付给 林间" }),
    ).toBeVisible();
    await page.getByRole("link", { name: "‹ 付款记录" }).click();
    await expect(box).toHaveValue(/小满/);
    await expect(page).toHaveURL(/filter=confirmed/);
    // The address alone brings both back.
    await openApp(page, "/payments?q=%E5%B0%8F%E6%BB%A1&filter=confirmed");
    await expect(box).toHaveValue("小满");
    await expect(shown(page, "共 1 笔")).toBeVisible();

    await box.fill("nobody");
    await expect(page.getByText("没有找到相关的付款")).toBeVisible();
    await expect(
      page.getByText("换个筛选，或者改一下搜索的内容。"),
    ).toBeVisible();
    // 查看 is for all that stopped, not those of the search.
    await page.getByRole("link", { name: "查看" }).click();
    await expect(box).toHaveValue("");
    await expect(page).toHaveURL(/\/payments\?filter=attention$/);
    await expect.poll(() => asked.at(-1)).toBe("attention:");
  });

  test("付款详情：重试很多次时，经过写第一次发送的时间和一共几次，处理记录把同样的几次合成一行", async ({
    page,
  }) => {
    await mockSession(page, viewer);
    const at = (minutes: number) =>
      new Date(Date.now() - minutes * 60_000).toISOString();
    const base = detail(true);
    const id = "11111111-2222-4333-8444-777777777771";
    const stop = new Date(Date.now() + 20 * hour).toISOString();
    const attempt = base.payment
      .attempts[0] as (typeof base.payment.attempts)[0];
    const waiting: AccountPaymentDetail = {
      ...base,
      merchant: merchant({ pausedReason: "funds", fundsStopAt: stop }),
      payment: {
        ...base.payment,
        id,
        status: "waiting",
        reason: "funds",
        unknownOutcome: false,
        nextQueryAt: null,
        nextSendAt: at(-10),
        firstSendAt: at(50 * 60),
        createdAt: at(50 * 60),
        attemptCount: 131,
        nextAttemptsCursor: "more",
        // A check of the order before each send, and one after the last.
        attempts: Array.from({ length: 20 }, (_, index) => ({
          ...attempt,
          id: `attempt-${index}`,
          startedAt: at(1 + index),
          finishedAt: at(1 + index),
          httpStatus: index % 2 ? 400 : 404,
          operation: index % 2 ? ("send" as const) : ("query" as const),
          outcome: index % 2 ? "rejected" : "unknown",
          reason: "funds",
        })),
      },
    };
    await page.route(`**/api/me/payments/${id}`, (route) =>
      route.fulfill({ json: waiting }),
    );
    await openApp(page, `/payments/${id}`);
    await expect(
      page.getByText("商户余额不足，发放已暂停", { exact: true }),
    ).toBeVisible();
    await expect(
      page.getByText(
        /^在 Credit 站补足余额后自动继续，下次尝试约在 .+。.+ 前仍不足，这笔会终止发放。$/,
      ),
    ).toBeVisible();
    await expect(page.getByText("前后共发送 131 次")).toBeVisible();
    await expect(
      page.getByText(/^最近一次尝试仍未成功。商户余额不足，补足后自动继续/),
    ).toBeVisible();
    await expect(page.getByText("分发请求 10 次")).toBeVisible();
    await expect(
      page.getByText("商户余额不足。每次发送前都先查过原订单，没有重复付款。"),
    ).toBeVisible();
    await expect(page.getByText("没有查到订单")).toHaveCount(1);
    // What was to come next then is not said of what is past.
    await expect(page.getByText(/系统将自动重试/)).toHaveCount(0);

    // On a phone a long name is cut, never the amount beside it, and the
    // @用户名 stays whole.
    await page.setViewportSize({ width: 390, height: 844 });
    waiting.payment.recipientProfile = {
      displayName: "一个昵称特别特别长的社区用户阿巴阿巴",
      username: "a_very_long_username_2026",
      avatarUrl: null,
    };
    waiting.payment.amount = "1200.00";
    await openApp(page, `/payments/${id}`);
    for (const text of [/^1,200\.00\s*LDC$/, /^@a_very_long_username_2026$/]) {
      const box = await page.getByText(text).first().boundingBox();
      expect((box?.x ?? 999) + (box?.width ?? 999)).toBeLessThan(370);
    }
  });

  test("付款详情：集市应用不可用时写明换一个就能继续；排队的写前面还有几笔", async ({
    page,
  }) => {
    await mockSession(page, viewer);
    const base = detail(true);
    const id = "11111111-2222-4333-8444-777777777772";
    let answer: AccountPaymentDetail = {
      ...base,
      merchant: merchant({ id: "old", usageStatus: "legacy" }),
      payment: {
        ...base.payment,
        id,
        status: "attention",
        reason: "configuration",
        unknownOutcome: false,
      },
    };
    await page.route(`**/api/me/payments/${id}`, (route) =>
      route.fulfill({ json: answer }),
    );
    await openApp(page, `/payments/${id}`);
    await expect(
      page.getByText("Credit 站找不到这个集市应用的支付配置，发放已暂停。"),
    ).toBeVisible();
    await expect(page.getByText("换成新的集市应用后自动继续")).toBeVisible();
    await expect(page.getByRole("link", { name: "去更换" })).toHaveAttribute(
      "href",
      "/merchant/old",
    );

    const pending = {
      ...base.payment,
      id,
      status: "pending" as const,
      reason: null,
      unknownOutcome: false,
      firstSendAt: null,
      attempts: [],
    };
    answer = { ...base, payment: { ...pending, line: { ahead: 37 } } };
    await openApp(page, `/payments/${id}`);
    await expect(page.getByText("等待发放", { exact: true })).toBeVisible();
    await expect(
      page.getByText(
        "前面还有 37 笔，按先后一笔一笔发放。系统会自动发出，不会重复付款。",
      ),
    ).toBeVisible();
    await expect(page.getByText("还没有发给 Credit 站")).toBeVisible();
    // Its turn, and nothing moves.
    answer = {
      ...base,
      payment: { ...pending, line: { ahead: 0, stalled: true } },
    };
    await openApp(page, `/payments/${id}`);
    await expect(
      page.getByText(
        "等待的时间比平时长。系统会自动发出这笔 LDC，不会重复付款。",
      ),
    ).toBeVisible();
    answer = {
      ...base,
      merchant: merchant({
        pausedReason: "funds",
        fundsStopAt: new Date(Date.now() + 52 * hour).toISOString(),
      }),
      payment: { ...pending, line: null },
    };
    await openApp(page, `/payments/${id}`);
    await expect(
      page.getByText(
        /补足后系统会接着发放这一笔。.+ 前仍不足，这笔会终止发放。/,
      ),
    ).toBeVisible();
    answer = {
      ...base,
      merchant: merchant({ credentialVerification: rejected }),
      payment: { ...pending, line: null },
    };
    await openApp(page, `/payments/${id}`);
    await expect(
      page.getByText("商户的密钥未通过检查，更新后系统会接着发放这一笔。"),
    ).toBeVisible();
  });

  test("付款详情：Credit 站明确拒绝的，先写几分钟内终止，再写已终止和原因", async ({
    page,
  }) => {
    await mockSession(page, viewer);
    const base = detail(true);
    const id = "11111111-2222-4333-8444-777777777773";
    let answer = base;
    await page.route(`**/api/me/payments/${id}`, (route) =>
      route.fulfill({ json: answer }),
    );
    for (const [reason, soon, ended] of [
      [
        "self_payment",
        "收款人就是付款的账号，Credit 站不能付给自己，系统将在几分钟内终止本次发放。",
        "收款人就是付款的账号，Credit 站不能付给自己，本次发放已终止。",
      ],
      [
        "validation",
        "Credit 站没有接受这笔订单，系统将在几分钟内终止本次发放。",
        "Credit 站没有接受这笔订单，本次发放已终止。",
      ],
    ] as const) {
      const refused = {
        ...base.payment,
        id,
        reason,
        sendBlockReason: reason,
        unknownOutcome: false,
      };
      answer = { ...base, payment: { ...refused, status: "attention" } };
      await openApp(page, `/payments/${id}`);
      await expect(page.getByText("发放异常", { exact: true })).toBeVisible();
      await expect(page.getByText(soon)).toBeVisible();
      answer = { ...base, payment: { ...refused, status: "failed" } };
      await openApp(page, `/payments/${id}`);
      await expect(
        page.getByText("发放失败", { exact: true }).first(),
      ).toBeVisible();
      await expect(page.getByText(ended)).toBeVisible();
      await expect(page.getByText(/几分钟内/)).toHaveCount(0);
    }
  });

  test("切走再回到标签页：列表和详情都不闪骨架屏", async ({ page }) => {
    await mockSession(page, viewer);
    await mockPayments(page);
    await mockMerchants(page, [merchant()]);
    const id = "11111111-2222-4333-8444-555555555551";
    await page.route(`**/api/me/payments/${id}`, (route) =>
      route.fulfill({ json: detail(false) }),
    );
    let sessionReads = 0;
    await page.route("**/api/session", (route) => {
      sessionReads += 1;
      return route.fallback();
    });
    // Away and back (coming back reads the session again): the page must
    // stay as it is, never going back to its skeleton.
    const awayAndBack = async () => {
      await page.evaluate(() => {
        const flag = window as unknown as { sawSkeleton?: boolean };
        flag.sawSkeleton = false;
        new MutationObserver(() => {
          for (const node of document.querySelectorAll("[role=status]"))
            if (node.textContent === "正在读取…") flag.sawSkeleton = true;
        }).observe(document.body, {
          subtree: true,
          childList: true,
          characterData: true,
        });
      });
      const before = sessionReads;
      await page.evaluate(() => {
        const show = (state: "hidden" | "visible") => {
          Object.defineProperty(document, "visibilityState", {
            configurable: true,
            get: () => state,
          });
          document.dispatchEvent(new Event("visibilitychange"));
        };
        show("hidden");
        show("visible");
      });
      await expect.poll(() => sessionReads).toBeGreaterThan(before);
      await page.waitForTimeout(1000);
      return page.evaluate(
        () => (window as unknown as { sawSkeleton?: boolean }).sawSkeleton,
      );
    };

    await openApp(page, "/payments");
    const list = page.getByRole("heading", { name: "付款记录", level: 1 });
    await expect(list).toBeVisible();
    expect(await awayAndBack()).toBe(false);
    await expect(list).toBeVisible();

    await openApp(page, `/payments/${id}`);
    const one = page.getByRole("heading", { name: "付给 林间" });
    await expect(one).toBeVisible();
    expect(await awayAndBack()).toBe(false);
    await expect(one).toBeVisible();
  });

  test("付款详情：更新原来集市应用的密钥后转为核对中", async ({ page }) => {
    await mockSession(page, viewer);
    let repaired = false;
    const id = "11111111-2222-4333-8444-555555555551";
    await page.route(`**/api/me/payments/${id}`, (route) =>
      route.fulfill({ json: detail(repaired) }),
    );
    const sent: unknown[] = [];
    await page.route(
      `**/api/me/merchants/${merchantId}/payments/${id}/credentials`,
      (route) => {
        sent.push(route.request().postDataJSON());
        repaired = true;
        return route.fulfill({
          json: { merchant: merchant(), payment: detail(true).payment },
        });
      },
    );
    await openApp(page, `/payments/${id}`);
    await expect(
      page.getByRole("heading", { name: "付给 林间" }),
    ).toBeVisible();
    await expect(
      page.getByText("原来集市应用的密钥未通过检查，发放已暂停。"),
    ).toBeVisible();
    await expect(
      page.getByText(
        "这笔付款用的是更换前的集市应用。在下面填写它现在的密钥后继续。",
      ),
    ).toBeVisible();
    await expect(page.getByText("Credit 站拒绝：密钥未通过检查")).toBeVisible();
    await expect(
      page.getByText(
        "订单用的是更换前的 Client ID；商户现在是 new_client_2026。",
      ),
    ).toBeVisible();
    await expect(page.getByLabel("原来的 Client ID")).toHaveValue(
      "old_client_2025",
    );
    await page.getByLabel("原来的密钥").fill("local-test-only");
    await page.getByRole("button", { name: "保存密钥" }).click();
    await expect(
      page.getByText("付款结果尚未明确，正在核对原订单。").first(),
    ).toBeVisible();
    await expect(page.getByLabel("原来的密钥")).toBeHidden();
    expect(sent[0]).toMatchObject({ version: 3, secret: "local-test-only" });
  });
});

test.describe("LDC 商户配置", () => {
  test.beforeEach(async ({ page }) => {
    // 收到的付款 (none here): its list, and its check as the page opens.
    await page.route("**/api/me/balance/checkouts/received**", (route) =>
      route.fulfill({
        json:
          route.request().method() === "POST"
            ? { paid: 0 }
            : { items: [], nextCursor: null },
      }),
    );
  });

  const usage: MerchantUsage = {
    activities: 3,
    activeActivities: 1,
    payments: 3,
    openPayments: 2,
    openAmount: "1.32",
    failedPayments: 0,
    confirmedAmount: "0.66",
  };

  test("当前商户：凭证未通过、付款暂停和三个数", async ({ page }) => {
    await mockSession(page, viewer);
    await page.route("**/api/me/merchants", (route) =>
      route.fulfill({
        json: {
          items: [
            merchant({
              pausedReason: "funds",
              credentialVerification: {
                status: "rejected",
                credentialVersion: 2,
                checkedAt: new Date().toISOString(),
                nextCheckAt: null,
                reason: "credentials",
              },
            }),
          ],
          nextCursor: null,
          currentMerchantId: merchantId,
          canCreate: true,
          canSimulate: false,
        } satisfies MerchantList,
      }),
    );
    await page.route(`**/api/me/merchants/${merchantId}/usage`, (route) =>
      route.fulfill({ json: usage }),
    );
    await openApp(page, "/merchant");
    await expect(page.getByText("凭证未通过", { exact: true })).toBeVisible();
    await expect(
      page.getByText("凭证认证未通过，请核对 Client ID 和密钥。"),
    ).toBeVisible();
    await expect(
      page.getByText(
        "新红包暂时不能开放，已领取的奖励也暂停发放。在下面填写现在的密钥，检查通过后自动继续。",
      ),
    ).toBeVisible();
    await expect(page.getByText("发放已暂停：商户余额不足")).toBeVisible();
    await expect(
      page.getByText(
        "还有 2 笔付款未完成，补足余额后自动继续。在此期间，用它发的红包暂停领取，也不能开放新红包。",
      ),
    ).toBeVisible();
    await expect(
      page.getByRole("link", { name: "前往 Credit 站" }),
    ).toBeVisible();
    await expect(page.getByText("进行中 1 个")).toBeVisible();
    await expect(page.getByText("1.32 LDC")).toBeVisible();
    // A new Client ID needs its own key.
    await page
      .getByRole("textbox", { name: "Client ID" })
      .fill("another_client");
    await expect(
      shown(page, "改了 Client ID，请同时填写这个应用的密钥"),
    ).toBeVisible();
  });

  test("每日额度用完：写明什么时候继续、几笔在排队", async ({ page }) => {
    await mockSession(page, viewer);
    await page.route("**/api/me/merchants", (route) =>
      route.fulfill({
        json: {
          items: [
            merchant({
              pausedReason: "quota",
              quotaResumeAt: new Date(
                Math.floor((Date.now() + 8 * 3_600_000) / 86_400_000) *
                  86_400_000 +
                  86_400_000 -
                  8 * 3_600_000 +
                  12 * 60_000,
              ).toISOString(),
            }),
          ],
          nextCursor: null,
          currentMerchantId: merchantId,
          canCreate: true,
          canSimulate: false,
        } satisfies MerchantList,
      }),
    );
    await page.route(`**/api/me/merchants/${merchantId}/usage`, (route) =>
      route.fulfill({ json: usage }),
    );
    await openApp(page, "/merchant");
    await expect(
      page.getByText("发放已暂停：今日在 Credit 站的发放额度已用完"),
    ).toBeVisible();
    await expect(
      page.getByText(
        "系统将于明天 0 点后自动继续发放，2 笔在排队，无需在此操作。领取不受影响。",
      ),
    ).toBeVisible();
  });

  test("密钥未通过只有一条提示；历史商户的行写清还有几笔、出了什么事", async ({
    page,
  }) => {
    await mockSession(page, viewer);
    const old = "bbbbbbbb-1111-4222-8333-555555555555";
    await mockMerchants(page, [
      merchant({
        pausedReason: "credential_rejected",
        credentialVerification: rejected,
      }),
      merchant({
        id: old,
        label: "去年的商户",
        usageStatus: "legacy",
        credentialVerification: rejected,
      }),
    ]);
    await page.route("**/api/me/merchants/*/usage", (route) =>
      route.fulfill({
        json: route.request().url().includes(old)
          ? { ...usage, activities: 4 }
          : {
              ...usage,
              openPayments: 0,
              openAmount: "0.00",
              failedPayments: 4,
            },
      }),
    );
    await openApp(page, "/merchant");
    await expect(
      page.getByText("凭证认证未通过，请核对 Client ID 和密钥。"),
    ).toBeVisible();
    await expect(page.getByText("另有 4 笔发放失败")).toBeVisible();
    await expect(page.getByText(/发放已暂停/)).toHaveCount(0);
    await expect(page.getByText(/无需在此操作/)).toHaveCount(0);
    const row = page.getByRole("link", { name: /去年的商户/ });
    await expect(row).toContainText("4 个红包用它付款2 笔未完成");
    await expect(row).toContainText("凭证未通过");
  });

  test("还没有商户：填好三项保存后显示商户", async ({ page, context }) => {
    await context.grantPermissions(["clipboard-read", "clipboard-write"]);
    await mockSession(page, viewer);
    let created = false;
    await page.route("**/api/me/merchants", (route) => {
      if (route.request().method() === "POST") {
        created = true;
        return route.fulfill({
          json: {
            merchant: merchant({
              credentialVerification: {
                status: "checking",
                credentialVersion: 1,
                checkedAt: null,
                nextCheckAt: null,
                reason: null,
              },
            }),
          },
        });
      }
      return route.fulfill({
        json: {
          items: created ? [merchant()] : [],
          nextCursor: null,
          currentMerchantId: created ? merchantId : null,
          canCreate: true,
          canSimulate: false,
        } satisfies MerchantList,
      });
    });
    await page.route(`**/api/me/merchants/${merchantId}/usage`, (route) =>
      route.fulfill({
        json: {
          ...usage,
          activities: 0,
          activeActivities: 0,
          payments: 0,
          openPayments: 0,
          openAmount: "0.00",
          confirmedAmount: "0.00",
        },
      }),
    );
    await openApp(page, "/merchant");
    await expect(page.getByLabel("商户名称")).toHaveValue("默认商户");

    // 怎么填: the two steps in LDC, with the address to paste.
    const help = page.getByRole("button", { name: "怎么填" });
    await help.click();
    const guide = page.getByRole("dialog", {
      name: "在 Credit 站创建集市应用",
    });
    await expect(guide.getByText("第 1 步：创建集市应用")).toBeVisible();
    // It starts on LDC's 集市应用 page, in a new tab.
    const credit = guide.getByRole("link", {
      name: "打开 credit.linux.do/merchant",
    });
    await expect(credit).toHaveAttribute(
      "href",
      "https://credit.linux.do/merchant",
    );
    await expect(credit).toHaveAttribute("target", "_blank");
    await expect(guide.getByText("第 2 步：复制 API 配置")).toBeVisible();
    await expect(guide.getByRole("img")).toHaveCount(2);
    await guide.getByRole("button", { name: "复制建议地址" }).click();
    await expect
      .poll(() => page.evaluate(() => navigator.clipboard.readText()))
      .toBe("http://localhost:3000/");
    await guide.getByRole("button", { name: "知道了" }).click();
    await expect(guide).toHaveCount(0);
    await expect(help).toBeFocused();

    await page
      .getByRole("textbox", { name: "Client ID" })
      .fill("my_client_2026");
    await page.getByLabel("商户密钥").fill("local-test-only");
    await page.getByRole("button", { name: "保存配置" }).click();
    // Exact: the form fading out says 每个账号有一个当前商户 too.
    await expect(page.getByText("当前商户", { exact: true })).toBeVisible();
    await expect(page.getByText("还没有红包用它")).toBeVisible();
  });
});
