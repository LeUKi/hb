import { expect, test } from "@playwright/test";
import type {
  AdminMerchantDetailResponse,
  AdminMerchantList,
  AdminMerchantListItem,
  AdminPaymentList,
  PaymentConversion,
} from "../packages/contracts/src";
import {
  activityId,
  admin,
  answer,
  author,
  hour,
  list,
  mockAdminBasics,
  payment,
  paymentDetail,
} from "./support/admin";
import { mockSession, openApp } from "./support/app";

// 网站管理 · 付款 against a mocked admin API (support/admin.ts).

test.describe("网站管理", () => {
  test.beforeEach(({ page }) => mockAdminBasics(page));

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
      pane.getByText("old_client_2025（更换前的应用）"),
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

    // Narrowed to the refused ones: the other payment opens all the same.
    await page.getByRole("button", { name: "筛选", exact: true }).click();
    const filters = page.getByRole("dialog", { name: "筛选付款" });
    await filters.getByRole("button", { name: "没能转入🐟额" }).click();
    await filters.getByRole("button", { name: "完成" }).click();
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
      "小满（@xiaoman）",
      "站长的 Credit 账户",
      "@owner",
    ])
      await expect(pane.getByText(text, { exact: true })).toBeVisible();
    // 经过 is about the 红包's sender, not whoever reads it here.
    await expect(
      pane.getByText("18.80 LDC 由红包作者的商户发给站长的 Credit 账户"),
    ).toBeVisible();
    await pane.getByRole("link", { name: "原来的付款" }).click();
    await expect(page).toHaveURL(new RegExp(`[?&]id=${refused.id}(&|$)`));
    // The list and its filter stay as they were.
    await expect(rows).toHaveCount(1);
    await expect(pane.getByText("已改为转入🐟额")).toBeVisible();
    await expect(pane.getByRole("link", { name: "转入的付款" })).toBeVisible();
  });

  test("地址里的编号不完整：标签写编号无效，不参与筛选", async ({ page }) => {
    await mockSession(page, admin);
    const queries = await answer(page, "payments", () => list([payment()]));
    await openApp(page, "/admin/payments?activity=aaaa-bbbb");
    await expect(page.getByText("红包：编号无效")).toBeVisible();
    await expect(page.getByRole("button", { name: /小满/ })).toBeVisible();
    expect(queries.every((query) => !query.has("activityId"))).toBe(true);
  });

  test("筛选：要处理和没发完在外面，其余在筛选里，条件能单独去掉；模拟付款只在能模拟的环境里有", async ({
    page,
  }) => {
    await mockSession(page, { ...admin, adminWaiting: waiting(3) });
    let simulates = false;
    const queries = await answer(
      page,
      "payments",
      (): AdminPaymentList => ({ ...list([payment()]), simulates }),
    );
    await openApp(page, "/admin/payments");
    const strip = page.getByRole("group", { name: "看哪些付款" });
    await strip.getByText("要处理").click();
    await expect.poll(() => queries.at(-1)?.get("anomaly")).toBe("waiting");
    await strip.getByText("没发完").click();
    await expect.poll(() => queries.at(-1)?.get("status")).toBe("open");
    expect(queries.at(-1)?.has("anomaly")).toBe(false);
    await strip.getByText("全部").click();

    await page.getByRole("button", { name: "筛选", exact: true }).click();
    const filters = page.getByRole("dialog", { name: "筛选付款" });
    await expect(filters.getByText("付款模式")).toHaveCount(0);
    await filters.getByRole("button", { name: "结果不明超过三小时" }).click();
    await filters
      .getByRole("group", { name: "付款类型" })
      .getByText("🐟额转出")
      .click();
    await filters
      .getByRole("group", { name: "排序" })
      .getByText("最早的在前")
      .click();
    await expect
      .poll(() => queries.at(-1)?.toString())
      .toBe("anomaly=stuck&type=withdrawal&sort=oldest");
    await filters.getByRole("button", { name: "完成" }).click();
    await expect(page.getByRole("button", { name: "筛选 · 3" })).toBeVisible();
    await page
      .locator("span", { hasText: /^🐟额转出$/ })
      .getByRole("button", { name: "清除这个筛选" })
      .click();
    await expect.poll(() => queries.at(-1)?.has("type")).toBe(false);
    await expect(page).toHaveURL(/anomaly=stuck&sort=oldest$/);

    // Local and Stage: payments can be simulated.
    simulates = true;
    await page.reload();
    await page.getByRole("button", { name: "筛选 · 2" }).click();
    await expect(
      filters.getByRole("group", { name: "付款模式" }),
    ).toBeVisible();
  });

  test("地址带来的筛选：status 和 state 一样，搜索写进地址，编号单独打开", async ({
    page,
  }) => {
    await mockSession(page, admin);
    const other = payment({
      id: "11111111-2222-4333-8444-555555555570",
      recipientDisplayName: "小蓝",
    });
    const queries = await answer(page, "payments", () => list([payment()]));
    await answer(page, `payments/${other.id}`, () => {
      const detail = paymentDetail();
      return {
        ...detail,
        payment: { ...detail.payment, ...other, recipientUserId: "user-9" },
      };
    });
    await openApp(page, `/admin/payments?status=attention&id=${other.id}`);
    await expect.poll(() => queries.at(-1)?.get("status")).toBe("attention");
    // Not among the rows, and open all the same; its people and 红包 lead on.
    const pane = page.getByRole("complementary", { name: "详情" });
    await expect(
      pane.getByRole("link", { name: "小蓝（@xiaoman）" }),
    ).toHaveAttribute("href", "/admin/users?id=user-9");
    await expect(pane.getByRole("link", { name: "周末红包" })).toHaveAttribute(
      "href",
      `/admin/activities?id=${activityId}`,
    );
    await expect(pane.getByRole("link", { name: "默认商户" })).toHaveAttribute(
      "href",
      `/admin/payments?part=merchants&id=${payment().merchantId}`,
    );
    await page.getByRole("searchbox", { name: "搜索付款" }).fill("@xiaoman");
    await expect(page).toHaveURL(/q=(%40|@)xiaoman/);
    await expect.poll(() => queries.at(-1)?.get("q")).toBe("@xiaoman");
  });

  test("排在后面的付款说出原因，能去最前面那笔", async ({ page }) => {
    await mockSession(page, admin);
    const front = payment({
      id: "11111111-2222-4333-8444-555555555580",
      status: "reconciling",
      reason: "timeout",
      unknownOutcome: true,
      recipientDisplayName: "小绿",
      hold: { by: "unknown", paymentId: null, until: null },
    });
    const behind = payment({
      status: "pending",
      reason: null,
      hold: { by: "unknown", paymentId: front.id, until: null },
    });
    const spent = payment({
      id: "11111111-2222-4333-8444-555555555581",
      status: "pending",
      reason: null,
      recipientDisplayName: "小红",
      hold: {
        by: "quota",
        paymentId: null,
        until: Date.now() + 24 * hour,
      },
    });
    await answer(page, "payments", () => list([behind, spent]));
    for (const item of [behind, front])
      await answer(page, `payments/${item.id}`, () => {
        const detail = paymentDetail();
        return {
          ...detail,
          payment: {
            ...detail.payment,
            ...item,
            ahead: item === behind ? 12 : 0,
          },
        };
      });
    await openApp(page, "/admin/payments?state=open");
    await expect(
      page.getByRole("button", { name: /小满.*排在一笔结果不明的付款后面/ }),
    ).toBeVisible();
    await expect(
      page.getByRole("button", {
        name: /小红.*商户当天的额度用完了，明天 0 点后继续/,
      }),
    ).toBeVisible();
    await page.getByRole("button", { name: /小满/ }).click();
    const pane = page.getByRole("complementary", { name: "详情" });
    await expect(pane.getByText("前面一笔结果不明")).toBeVisible();
    await expect(pane.getByText("前面还有 12 笔。")).toBeVisible();
    await pane.getByRole("link", { name: "最前面那笔" }).click();
    await expect(pane.getByText("小绿（@xiaoman）")).toBeVisible();
  });

  test("商户：停住的在前，写在等什么、从什么时候起，点进去是它没发完的付款", async ({
    page,
  }) => {
    await mockSession(page, admin);
    const merchant = (
      extra: Partial<AdminMerchantListItem>,
    ): AdminMerchantListItem => ({
      id: payment().merchantId,
      label: "林间的集市应用",
      clientId: "client_linjian",
      kind: "author",
      mode: "real",
      author,
      open: 5,
      attention: 0,
      oldestAt: Date.now() - 3 * hour,
      stop: null,
      ...extra,
    });
    const short = merchant({
      stop: {
        by: "funds",
        paymentId: payment().id,
        since: Date.now() - 24 * hour,
        until: Date.now() + 48 * hour,
      },
    });
    const moving = merchant({
      id: "bbbbbbbb-1111-4222-8333-555555555555",
      label: "小满的集市应用",
      open: 1,
    });
    await answer(
      page,
      "merchants",
      (): AdminMerchantList => ({
        items: [short, moving],
        more: false,
        sending: true,
        readAt: Date.now(),
      }),
    );
    await answer(
      page,
      `merchants/${short.id}`,
      (): AdminMerchantDetailResponse => ({
        merchant: {
          ...short,
          openAmount: "12.50",
          people: 4,
          activities: [{ id: activityId, title: "周末红包", count: 5 }],
          activitiesFrom: null,
          front: payment(),
        },
        sending: true,
      }),
    );
    const queries = await answer(page, "payments", () => list([payment()]));
    await openApp(page, "/admin/payments");
    await page
      .getByRole("group", { name: "看哪些付款" })
      .getByText("商户")
      .click();
    await expect(page).toHaveURL(/\/admin\/payments\?part=merchants$/);
    const row = page.getByRole("button", { name: /林间的集市应用/ });
    await expect(row).toContainText("5 笔");
    await expect(row).toContainText("余额不足");
    await expect(row).toContainText("最早一笔 3 小时前");
    await expect(row).toContainText("重试到");
    // The ones that go out are under 全部.
    await expect(page.getByText("小满的集市应用")).toHaveCount(0);
    await page
      .getByRole("group", { name: "看哪些商户" })
      .getByText("全部没发完的")
      .click();
    await expect(page.getByText("小满的集市应用")).toBeVisible();

    await row.click();
    const pane = page.getByRole("complementary", { name: "详情" });
    await expect(pane.getByText("12.50 LDC，发给 4 个人")).toBeVisible();
    await expect(pane.getByText(/^还能等 (1天23|2天0)小时$/)).toBeVisible();
    await pane.getByRole("link", { name: "没发完的付款" }).click();
    await expect
      .poll(() => queries.at(-1)?.toString())
      .toBe(`status=open&sort=oldest&merchantId=${short.id}`);
    await expect(page.getByText("商户：默认商户")).toBeVisible();
  });
});

/** The tabs' numbers with this many payments to look at. */
function waiting(stuck: number) {
  return {
    activities: { draws: 0 },
    payments: { stuck, attention: 0 },
    balance: { topups: 0, withdrawals: 0 },
    points: { count: 0 },
  };
}
