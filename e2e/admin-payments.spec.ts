import { expect, test } from "@playwright/test";
import type { PaymentConversion } from "../packages/contracts/src";
import {
  admin,
  answer,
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

  test("地址里的编号不完整：标签写编号无效，不参与筛选", async ({ page }) => {
    await mockSession(page, admin);
    const queries = await answer(page, "payments", () => list([payment()]));
    await openApp(page, "/admin/payments?activity=aaaa-bbbb");
    await expect(page.getByText("红包：编号无效")).toBeVisible();
    await expect(page.getByRole("button", { name: /小满/ })).toBeVisible();
    expect(queries.every((query) => !query.has("activityId"))).toBe(true);
  });
});
