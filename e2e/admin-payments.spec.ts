import { expect, test } from "@playwright/test";
import type {
  AdminMerchantDetailResponse,
  AdminMerchantList,
  AdminMerchantListItem,
  AdminPaymentList,
  PaymentConversion,
  PaymentResend,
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
    await expect(pane.getByText(/被拒绝 · HTTP 400/)).toBeVisible();
    await expect(
      pane.getByText("Credit 站说：数据库忙，请稍后再试"),
    ).toBeVisible();
  });

  test("付款详情：本站还会自己补发的写会再发和时间，没有回音的不说没接受，不会再发的照旧", async ({
    page,
  }) => {
    await mockSession(page, admin);
    const item = payment({
      status: "reconciling",
      reason: "checking_not_found",
      unknownOutcome: true,
    });
    let resend: PaymentResend | null = null;
    let nextQuery = 60_000;
    await answer(page, "payments", () => list([item]));
    await answer(page, `payments/${item.id}`, () => {
      const detail = paymentDetail();
      return {
        ...detail,
        view: detail.view && {
          ...detail.view,
          status: "reconciling" as const,
          reason: "checking_not_found",
          unknownOutcome: true,
          nextAction: "query" as const,
          nextQueryAt: new Date(Date.now() + nextQuery).toISOString(),
          nextSendAt: new Date(Date.now() - 3 * hour).toISOString(),
          resend,
        },
        payment: { ...detail.payment, ...item, nextAction: "query" as const },
      };
    });
    const pane = page.getByRole("complementary", { name: "详情" });
    const open = async () => {
      await openApp(page, `/admin/payments?id=${item.id}`);
      await expect(pane.getByText("结果核对中").first()).toBeVisible();
    };
    const old = pane.getByText("系统会继续核对，不会重复付款");
    await open();
    await expect(old).toBeVisible();
    await expect(
      pane.getByText(/^不会重复付款；下次核对约在(明天)? \d\d:\d\d。$/),
    ).toBeVisible();
    // Its next look-up is hours late: no time that is past.
    nextQuery = -2 * hour;
    await open();
    await expect(
      pane.getByText("不会重复付款。", { exact: true }),
    ).toBeVisible();
    await expect(pane.getByText("下次核对约在")).toHaveCount(0);
    nextQuery = 60_000;
    resend = {
      after: "refused",
      needsFunds: false,
      at: new Date(Date.now() + 2 * hour).toISOString(),
    };
    await open();
    await expect(pane.getByText("上次没有发成，会自动再发一次")).toBeVisible();
    await expect(
      pane.getByText(
        /^Credit 站没有接受上次发送。系统约在(明天)? \d\d:\d\d 再发，不会重复付款，不用处理。$/,
      ),
    ).toBeVisible();
    await expect(
      pane.getByText(
        /^Credit 站没有接受上次发送，约在(明天)? \d\d:\d\d 自动再发一次$/,
      ),
    ).toBeVisible();
    await expect(old).toHaveCount(0);
    resend = { after: "unknown", needsFunds: false, at: null };
    await open();
    await expect(
      pane.getByText(
        /^还不知道上次发送有没有到账，系统会先查原订单，没查到就再发一次，不会重复付款；下次核对约在(明天)? \d\d:\d\d。$/,
      ),
    ).toBeVisible();
    await expect(pane.getByText("没有接受")).toHaveCount(0);
    await expect(old).toHaveCount(0);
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
      amount: "1218.80",
      recipientId: "1",
      recipientUsername: "owner",
      conversion: { ...conversion, status: "failed" },
    });
    const refused = payment({
      id: "11111111-2222-4333-8444-555555555561",
      status: "failed",
      reason: "converted",
      amount: "1218.80",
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
      "1,218.80 LDC",
      "15%",
      "15.98 🐟",
      "到期自动",
      "转入失败",
      "小满 @xiaoman",
      "站长的 Credit 账户",
      "@owner",
    ])
      await expect(pane.getByText(text, { exact: true })).toBeVisible();
    // 经过 is about the 红包's sender, not whoever reads it here.
    await expect(
      pane.getByText("1,218.80 LDC 由红包作者的商户发给站长的 Credit 账户"),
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
      pane.getByRole("link", { name: "小蓝 @xiaoman" }),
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
    await expect(pane.getByText("小绿 @xiaoman")).toBeVisible();
  });

  test("结果核对中的行说在核对什么：上次没发出的原因、结果不明，不写成在等余额；没发过的下一步是发送", async ({
    page,
  }) => {
    await mockSession(page, admin);
    const row = (
      last: number,
      recipientDisplayName: string,
      extra: Parameters<typeof payment>[0],
    ) =>
      payment({
        id: `11111111-2222-4333-8444-5555555555${last}`,
        status: "reconciling",
        recipientDisplayName,
        ...extra,
      });
    const until = Date.now() + 48 * hour;
    const never = row(90, "小青", {
      status: "pending",
      reason: null,
      nextRunAt: Date.now() - 2 * hour,
    });
    const said: [ReturnType<typeof payment>, string | null][] = [
      [
        row(91, "小红", { reason: "funds", unknownOutcome: true }),
        "结果不明，上次重发时余额不足",
      ],
      [
        row(92, "小橙", { reason: "quota" }),
        "上次因为额度用完没发出，正在核对",
      ],
      [
        row(93, "小黄", {
          reason: "checking_not_found",
          unknownOutcome: true,
          hold: { by: "unknown", paymentId: null, until: null },
        }),
        "还没查到订单，继续核对",
      ],
      [
        row(94, "小绿", {
          reason: "resend",
          hold: { by: "funds", paymentId: never.id, until },
        }),
        "等商户补足余额，先核对再发",
      ],
      [
        row(95, "小蓝", {
          reason: "credentials",
          hold: { by: "credentials", paymentId: null, until: null },
        }),
        "商户密钥没有通过检查，核对不了",
      ],
      [row(96, "小紫", { status: "waiting", reason: "funds" }), "商户余额不足"],
      // A 转出 is sent by the 站长's own app, not by a 红包作者's merchant.
      [
        row(98, "小白", {
          source: "withdrawal",
          status: "waiting",
          reason: "funds",
          hold: { by: "funds", paymentId: never.id, until: null },
        }),
        "平台应用余额不足，要补",
      ],
      // On its way: what it last met is over.
      [row(97, "小灰", { status: "sending", reason: "funds" }), null],
    ];
    await answer(page, "payments", () =>
      list([never, ...said.map(([item]) => item)]),
    );
    await answer(page, `payments/${never.id}`, () => {
      const detail = paymentDetail();
      return {
        ...detail,
        payment: {
          ...detail.payment,
          ...never,
          attemptCount: 0,
          // As the row starts out: there is nothing to look up yet.
          nextAction: "query",
          lastSend: null,
        },
      };
    });
    await openApp(page, "/admin/payments?state=open");
    for (const [item, words] of said) {
      const shown = page.getByRole("button", {
        name: new RegExp(`${item.recipientDisplayName}.*(周末红包|转出)`),
      });
      if (words) await expect(shown).toContainText(words);
      else await expect(shown).not.toContainText("余额不足");
    }
    await page.getByRole("button", { name: /小青/ }).click();
    const pane = page.getByRole("complementary", { name: "详情" });
    await expect(pane.getByText("等待发送", { exact: true })).toBeVisible();
    await expect(pane.getByText(/核对原订单/)).toHaveCount(0);

    // 筛选's 清除 leaves the strip over the list where it is.
    await page.getByRole("button", { name: "筛选", exact: true }).click();
    const filters = page.getByRole("dialog", { name: "筛选付款" });
    await filters
      .getByRole("group", { name: "排序" })
      .getByText("最早的在前")
      .click();
    await expect(page).toHaveURL(/state=open.*sort=oldest/);
    await filters.getByRole("button", { name: "清除" }).click();
    await expect(page).not.toHaveURL(/sort=/);
    await expect(page).toHaveURL(/state=open/);
  });

  test("最前面那笔还在读的时候去了别的页：读完不再动地址", async ({ page }) => {
    await mockSession(page, admin);
    const front = payment({ id: "11111111-2222-4333-8444-555555555580" });
    const behind = payment({
      status: "pending",
      reason: null,
      hold: { by: "line", paymentId: front.id, until: null },
    });
    await answer(page, "payments", () => list([behind]));
    await answer(page, "users", () => list([]));
    const detailOf = (item: typeof front) => {
      const detail = paymentDetail();
      return { ...detail, payment: { ...detail.payment, ...item } };
    };
    await answer(page, `payments/${behind.id}`, () => detailOf(behind));
    let release = () => {};
    const held = new Promise<void>((done) => {
      release = done;
    });
    await page.route(`**/api/admin/payments/${front.id}`, async (route) => {
      await held;
      await route.fulfill({ json: detailOf(front) });
    });
    await openApp(page, `/admin/payments?id=${behind.id}`);
    const pane = page.getByRole("complementary", { name: "详情" });
    const read = page.waitForResponse(`**/api/admin/payments/${front.id}`);
    await pane.getByRole("link", { name: "最前面那笔" }).click();
    await page
      .getByRole("navigation", { name: "管理入口" })
      .getByRole("link", { name: "用户" })
      .click();
    await expect(page).toHaveURL(/\/admin\/users$/);
    release();
    await read;
    await page.waitForTimeout(300);
    await expect(page).toHaveURL(/\/admin\/users$/);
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
      aside: 0,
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
    const wrong = merchant({
      id: "bbbbbbbb-1111-4222-8333-666666666666",
      label: "小蓝的集市应用",
      open: 2,
      attention: 2,
    });
    const unclear = merchant({
      id: "bbbbbbbb-1111-4222-8333-777777777777",
      label: "小青的集市应用",
      open: 2,
      aside: 2,
    });
    let sending = true;
    await answer(
      page,
      "merchants",
      (): AdminMerchantList => ({
        items: [short, moving, wrong, unclear],
        more: false,
        sending,
        readAt: Date.now(),
      }),
    );
    await answer(
      page,
      `merchants/${short.id}`,
      (): AdminMerchantDetailResponse => ({
        merchant: {
          ...short,
          aside: 1,
          openAmount: "1234.50",
          people: 4,
          activities: [{ id: activityId, title: "周末红包", count: 5 }],
          activitiesFrom: null,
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
    const going = page.getByRole("button", { name: /小满的集市应用/ });
    await expect(going).toContainText("正常发放");
    // Nothing left in its line: only what went wrong.
    await expect(
      page.getByRole("button", { name: /小蓝的集市应用/ }),
    ).toContainText("发放异常");
    await expect(
      page.getByRole("button", { name: /小青的集市应用/ }),
    ).toContainText("结果不明");

    await row.click();
    const pane = page.getByRole("complementary", { name: "详情" });
    await expect(pane.getByText("1,234.50 LDC，发给 4 个人")).toBeVisible();
    await expect(
      pane.getByText("1 笔，还在查，后面的付款不用等它"),
    ).toBeVisible();
    await expect(pane.getByText(/^还能等 (1天23|2天0)小时$/)).toBeVisible();
    await pane.getByRole("link", { name: "没发完的付款" }).click();
    await expect
      .poll(() => queries.at(-1)?.toString())
      .toBe(`status=open&sort=oldest&merchantId=${short.id}`);
    await expect(page.getByText("商户：默认商户")).toBeVisible();

    // To its merchant again: the id in the address is not asked for as a
    // payment's in between.
    const asked: string[] = [];
    page.on("request", (request) => {
      asked.push(new URL(request.url()).pathname);
    });
    await answer(page, `payments/${payment().id}`, paymentDetail);
    await page.getByRole("button", { name: /小满.*周末红包/ }).click();
    await pane.getByRole("link", { name: "默认商户" }).click();
    await expect(pane.getByText("1,234.50 LDC，发给 4 个人")).toBeVisible();
    expect(asked).toContain(`/api/admin/payments/${payment().id}`);
    expect(asked).not.toContain(`/api/admin/payments/${short.id}`);

    // Real payments switched off: none is said to go out.
    sending = false;
    await openApp(page, "/admin/payments?part=merchants&filter=all");
    await expect(page.getByText("网站的真实付款现在关着")).toBeVisible();
    await expect(going).toContainText("付款关着");
    await expect(page.getByText("正常发放")).toHaveCount(0);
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
