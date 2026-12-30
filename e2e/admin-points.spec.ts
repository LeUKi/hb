import { expect, type Page, test } from "@playwright/test";
import { admin, mockAdminBasics } from "./support/admin";
import { mockSession, openApp, shown, viewer } from "./support/app";

// 网站管理 · 三方积分 against a mocked admin API (support/admin.ts).

/** One system as 网站管理's list has it; `extra` for what a test is about. */
const pointsSystem = (extra: Record<string, unknown> = {}) => ({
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
  pauseReason: null,
  retiredAt: null,
  breakerUntil: null,
  version: 3,
  createdAt: Date.now() - 2 * 86_400_000,
  updatedAt: Date.now() - 20 * 60_000,
  ownerId: "owner-1",
  ownerUsername: "stars_owner",
  missedInRow: 0,
  today: { calls: {}, total: 0, answeredRate: null, averageMs: null },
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
  ...extra,
});

const mockList = (page: Page, systems: unknown[]) =>
  page.route("**/api/admin/points", (route) =>
    route.fulfill({
      json: {
        settings: { enabled: true, version: 1, updatedAt: Date.now() },
        systems,
      },
    }),
  );

const sum = (count: number, amountMinor: number) => ({ count, amountMinor });
const noTotals = () => ({
  confirmed: sum(0, 0),
  waiting: sum(0, 0),
  failed: { ...sum(0, 0), noRecipient: 0, notAllowed: 0, other: 0 },
});
/** One payout as the 站长's records have it. */
const payoutRow = (extra: Record<string, unknown> = {}) => ({
  id: "payout-1",
  activityId: "aaaaaaaa-1111-4222-8333-444444444444",
  title: "周末星星",
  activityDeleted: false,
  authorId: "author-1",
  authorUsername: "linjian",
  recipientUserId: "user-2",
  recipientUsername: "starry",
  recipientId: "1002",
  amountMinor: 1000,
  status: "unknown",
  reason: "unknown",
  outTradeNo: "pp1001_1",
  tradeNo: null,
  attempts: 4,
  resent: false,
  createdAt: Date.now() - 3_600_000,
  updatedAt: Date.now() - 1_800_000,
  doneAt: null,
  ...extra,
});

test.describe("网站管理", () => {
  test.beforeEach(({ page }) => mockAdminBasics(page));

  test("三方积分：写明谁暂停的；添加的人自己暂停的，恢复前先问一次", async ({
    page,
  }) => {
    await mockSession(page, admin);
    const pausedAt = Date.now() - 20 * 60_000;
    const system = pointsSystem({
      status: "paused",
      pausedBy: "owner",
      pausedAt,
      pauseReason: "在升级接口，今晚恢复",
      today: {
        calls: { transfer: 20 },
        total: 20,
        answeredRate: 0.95,
        averageMs: 420,
      },
    });
    const acted: unknown[] = [];
    await mockList(page, [system]);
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
    // §17: worth a look, as filters with how many; and quality in the row
    // and the detail.
    for (const label of ["添加的人暂停的", "失败率高"])
      await expect(
        page.getByRole("button", { name: new RegExp(`^${label}\\s*1$`) }),
      ).toBeVisible();
    await expect(
      page.getByRole("button", { name: /^接口没回复，已暂停/ }),
    ).toHaveCount(0);
    await expect(
      page.getByText(/近 7 天到账 30 笔 · 失败 25% · 今天接口回复率 95%/),
    ).toBeVisible();
    await expect(
      page.getByText(
        "到账 30 笔，找不到收款人 8 笔，对方不让发 2 笔，处理中 1 笔",
      ),
    ).toBeVisible();
    await expect(page.getByText("失败 25%", { exact: true })).toBeVisible();
    // 第二批: 用量 and 14 days, the day's numbers on hover.
    await expect(page.getByText("6 人（1 人的已失效）")).toBeVisible();
    await expect(page.getByText("9 个，4 人发")).toBeVisible();
    await expect(page.getByText("300 星星（30 笔）")).toBeVisible();
    const chart = page.getByRole("slider", { name: /近 14 天/ });
    await chart.focus();
    await chart.press("ArrowLeft");
    await expect(chart).toHaveAttribute(
      "aria-valuetext",
      /到账 5 笔，失败 16 笔，接口平均 420 毫秒$/,
    );
    // What can be pressed is over what is read on its own.
    const resume = page.getByRole("button", { name: "恢复", exact: true });
    const usageTop = (await page.getByText("填了密钥").boundingBox())?.y ?? 0;
    expect((await resume.boundingBox())?.y ?? 0).toBeLessThan(usageTop);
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
    const system = pointsSystem();
    const paused: unknown[] = [];
    await mockList(page, [system]);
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
        json: { system, tests: [], changes: [] },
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
      page.getByText("接口连续 5 次没有回复，发放暂停 10 分钟"),
    ).toBeVisible();
    await expect(page.getByText("系统", { exact: true })).toBeVisible();
    await expect(page.getByText("改了每秒最多调用 10 → 5")).toBeVisible();
    await expect(page.getByText("添加的人 @stars_owner")).toBeVisible();
  });

  test("三方积分 · 接口测试记录：停在哪一步；红包站自己中途出错的写没有跑完", async ({
    page,
  }) => {
    await mockSession(page, admin);
    const system = pointsSystem({ status: "draft", passed: false });
    const run = (id: string, ...steps: boolean[]) => ({
      id,
      endpointVersion: 1,
      baseUrl: system.baseUrl,
      step: 100,
      status: "failed",
      steps: steps.map((ok, index) => ({
        n: index + 1,
        title: `第 ${index + 1} 件`,
        ok,
        sent: "",
        got: "",
        ms: 200,
      })),
      startedAt: Date.now() - 60_000,
      finishedAt: Date.now() - 50_000,
    });
    await page.route(`**/api/admin/points/${system.id}`, (route) =>
      route.fulfill({
        json: {
          system,
          tests: [run("t3", true, false), run("t2", true, true), run("t1")],
          changes: [],
        },
      }),
    );
    await openApp(page, `/admin/points/${system.id}/tests`);
    const rows = page.getByRole("button", { name: /stars\.example\.com/ });
    await expect(rows.nth(0)).toContainText("停在第 2 步：第 2 件");
    await expect(rows.nth(1)).toContainText("没有跑完，做到第 2 步");
    await expect(rows.nth(2)).toContainText(/没有跑完(?!，)/);
  });

  test("三方积分 · 发放记录：发红包的人一页，近 7 天发得多的在前，写密钥是否有效（§17）", async ({
    page,
  }) => {
    await mockSession(page, admin);
    const system = pointsSystem();
    await page.route(`**/api/admin/points/${system.id}`, (route) =>
      route.fulfill({
        json: { system, tests: [], changes: [] },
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
                attention: [],
              },
      });
    });
    await openApp(page, `/admin/points/${system.id}/records?tab=senders`);
    await expect(page.getByText("发放失败 16 笔，占 76%")).toBeVisible();
    await expect(
      page.getByText("（找不到收款人 14 笔，对方不让发 2 笔）"),
    ).toBeVisible();
    const rows = page.getByRole("listitem");
    await expect(rows.first()).toContainText("@big_sender");
    await expect(rows.first()).toContainText("5 个红包（1 个进行中）");
    await expect(rows.first()).toContainText(
      "近 7 天发出 300 星星 · 一共 800 星星（80 笔）",
    );
    await expect(rows.nth(1)).toContainText("@old_sender");
    await expect(rows.nth(1)).toContainText("密钥失效");
  });

  test("三方积分：待审核点了就是那个列表，再点回到全部；三个数加起来是页签上的数；审核在配置页上做", async ({
    page,
  }) => {
    await mockSession(page, admin);
    const online = pointsSystem({ attention: 1_234 });
    const waiting = pointsSystem({
      id: "eeeeeeee-1111-4222-8333-555555555555",
      name: "鱼干",
      unit: "块",
      issuerName: "鱼干铺",
      status: "reviewing",
      submittedAt: Date.now() - 600_000,
      onlineAt: null,
      reviewedAt: null,
      intro: "买鱼干用的积分",
      failing: false,
    });
    // As the server sends them: by state, not by what waits.
    await mockList(page, [
      pointsSystem({
        id: "eeeeeeee-1111-4222-8333-666666666666",
        name: "电量",
        issuerName: "电量站",
        failing: false,
      }),
      online,
      waiting,
    ]);
    const answers: unknown[] = [];
    await page.route(`**/api/admin/points/${waiting.id}/review`, (route) => {
      answers.push(route.request().postDataJSON());
      return route.fulfill({ json: { system: waiting } });
    });
    await page.route(`**/api/admin/points/${waiting.id}`, (route) =>
      route.fulfill({
        json: {
          system: answers.length ? { ...waiting, status: "draft" } : waiting,
          tests: [
            {
              id: "t1",
              endpointVersion: 1,
              baseUrl: waiting.baseUrl,
              step: 100,
              status: "passed",
              steps: [],
              startedAt: Date.now() - 900_000,
              finishedAt: Date.now() - 890_000,
            },
          ],
          changes: [],
        },
      }),
    );
    await openApp(page, "/admin/points");
    const rows = page
      .getByRole("listitem")
      .filter({ has: page.getByText(/近 7 天到账/) });
    await expect(rows).toHaveCount(3);
    // What waits comes first.
    await expect(rows.nth(2)).toContainText("电量站");
    const card = page.getByRole("link", { name: "待审核" });
    await expect(card).toContainText("1");
    await card.click();
    await expect(page).toHaveURL(/status=reviewing/);
    await expect(rows).toHaveCount(1);
    await expect(rows.first()).toContainText("鱼干铺");
    await expect(shown(page, "1,234")).toBeVisible();
    await page.getByRole("link", { name: "结果不明" }).click();
    await expect(page).toHaveURL(/anomaly=payouts/);
    await expect(page).not.toHaveURL(/status=/);
    await expect(rows).toHaveCount(1);
    await expect(rows.first()).toContainText("1,234 笔结果不明");
    await page.getByRole("link", { name: "结果不明" }).click();
    await expect(rows).toHaveCount(3);
    await expect(page).not.toHaveURL(/anomaly=/);

    await rows.filter({ hasText: "鱼干铺" }).getByRole("button").click();
    await page.getByRole("link", { name: "看设置并审核" }).click();
    await expect(page).toHaveURL(new RegExp(`${waiting.id}/config`));
    // What was filled in, the self-test and the answer, on one page.
    await expect(page.getByText("买鱼干用的积分")).toBeVisible();
    const review = page.getByRole("complementary", { name: "审核" });
    await expect(review.getByText("当前接口地址已通过")).toBeVisible();
    await expect(review.getByText(/^最近一次 .+，全部通过$/)).toBeVisible();
    // 退回 with nothing written: it asks what to change, and sends nothing.
    // The buttons stay where they were, measured from the field: focusing it
    // may scroll the page.
    const note = review.getByRole("textbox", { name: "审核意见" });
    const back = review.getByRole("button", { name: "退回" });
    const below = async () =>
      ((await back.boundingBox())?.y ?? 0) -
      ((await note.boundingBox())?.y ?? 0);
    const place = await below();
    await back.click();
    await expect(note).toBeFocused();
    await expect(note).toHaveAccessibleDescription(
      "写一下要改什么，再点“退回”。",
    );
    expect(await below()).toBeCloseTo(place, 0);
    expect(answers).toEqual([]);
    await note.fill("写一下怎么拿到密钥");
    await expect(note).toHaveAccessibleDescription(
      "写给添加的人 @stars_owner。通过时可以不写，退回时要写明改什么。",
    );
    await back.click();
    await expect(
      review.getByText("已经退回，对方改好以后可以再提交。"),
    ).toBeVisible();
    expect(answers).toEqual([{ approve: false, note: "写一下怎么拿到密钥" }]);
  });

  test("三方积分 · 发放记录：再查一次以后这一笔留在原处，写查到的结果；没发出的另外列", async ({
    page,
  }) => {
    await mockSession(page, admin);
    const system = pointsSystem({ attention: 1 });
    await page.route(`**/api/admin/points/${system.id}`, (route) =>
      route.fulfill({ json: { system, tests: [], changes: [] } }),
    );
    let state: "unknown" | "pending" | "confirmed" = "unknown";
    const kinds: string[] = [];
    await page.route(`**/api/admin/points/${system.id}/records*`, (route) => {
      const params = new URL(route.request().url()).searchParams;
      const kind = params.get("kind") ?? "overview";
      kinds.push(kind);
      if (kind === "search") {
        // Its 单号, once the issuer has answered.
        expect(params.get("q")).toBe("pp1001_1");
        state = "confirmed";
        return route.fulfill({
          json: {
            items: [payoutRow({ status: "confirmed", tradeNo: "t-9" })],
          },
        });
      }
      return route.fulfill({
        json:
          kind === "unsent"
            ? {
                items: [
                  payoutRow({
                    id: "payout-2",
                    status: "failed",
                    reason: "no_recipient",
                    recipientUsername: "newcomer",
                    outTradeNo: "pp1001_2",
                  }),
                ],
                next: null,
              }
            : {
                totals: { today: noTotals(), week: noTotals() },
                attention: state === "unknown" ? [payoutRow()] : [],
              },
      });
    });
    const asked: string[] = [];
    await page.route("**/api/admin/points/payouts/*/requery", (route) => {
      asked.push(route.request().url());
      state = "pending";
      return route.fulfill({ json: { ok: true } });
    });
    await openApp(page, `/admin/points/${system.id}/records`);
    const row = page.getByRole("listitem").filter({ hasText: "pp1001_1" });
    await expect(row).toContainText("结果不明");
    await expect(row.getByRole("link", { name: "@starry" })).toHaveAttribute(
      "href",
      "/admin/users?id=user-2",
    );
    await row.getByRole("button", { name: "再查一次" }).click();
    await expect(row).toContainText("正在向对方查单，结果会写在这里。");
    await expect(row.getByRole("button", { name: "再查一次" })).toHaveCount(0);
    await expect(row).toContainText("查到了，对方已经给领取者到账。", {
      timeout: 8_000,
    });
    expect(asked).toHaveLength(1);

    // 刷新 reads the records again, and the settled one leaves the list.
    const read = kinds.filter((kind) => kind === "overview").length;
    await page.getByRole("button", { name: "刷新" }).click();
    await expect(page.getByText("没有要处理的发放")).toBeVisible();
    expect(kinds.filter((kind) => kind === "overview").length).toBeGreaterThan(
      read,
    );

    await page.getByRole("button", { name: "近 7 天没发出" }).click();
    await expect(page).toHaveURL(/tab=unsent/);
    const refused = page.getByRole("listitem").filter({ hasText: "@newcomer" });
    await expect(refused).toContainText("发放失败");
    await expect(refused.getByRole("button")).toHaveCount(0);
  });

  for (const [status, reason, words] of [
    // No key to ask with: said, not put on the issuer.
    [
      "unknown",
      "key_removed",
      "红包作者的密钥删了或失效了，现在查不了单。请拿本站单号去问发行方；积分还在线的，也可以等红包作者填好同一个账户的密钥再查。",
    ],
    [
      "unknown",
      "retired",
      "这种积分下架前改过接口地址或最小单位，还没重新审核，查不了单。请拿本站单号去问发行方。",
    ],
    ["unknown", "network", "又查了一次，对方还是没有给出结果。"],
    // Its 红包 stopped since: asked all the same.
    ["failed", "stopped", "查过了，对方没有这一笔，已经记为发放失败。"],
  ] as const)
    test(`三方积分 · 发放记录：再查一次，结果是 ${status}（${reason}）`, async ({
      page,
    }) => {
      await mockSession(page, admin);
      const system = pointsSystem({ attention: 1 });
      await page.route(`**/api/admin/points/${system.id}`, (route) =>
        route.fulfill({ json: { system, tests: [], changes: [] } }),
      );
      await page.route(`**/api/admin/points/${system.id}/records*`, (route) =>
        route.fulfill({
          json: new URL(route.request().url()).searchParams.has("q")
            ? { items: [payoutRow({ status, reason })] }
            : {
                totals: { today: noTotals(), week: noTotals() },
                attention: [payoutRow()],
              },
        }),
      );
      await page.route("**/api/admin/points/payouts/*/requery", (route) =>
        route.fulfill({ json: { ok: true } }),
      );
      await openApp(page, `/admin/points/${system.id}/records`);
      const row = page.getByRole("listitem").filter({ hasText: "pp1001_1" });
      await row.getByRole("button", { name: "再查一次" }).click();
      await expect(row).toContainText(words, { timeout: 8_000 });
    });

  test("三方积分：带着红包编号来，直接到它的发放记录；没有的说清楚", async ({
    page,
  }) => {
    await mockSession(page, admin);
    const system = pointsSystem();
    const hongbao = "aaaaaaaa-1111-4222-8333-444444444444";
    await mockList(page, [system]);
    await page.route("**/api/admin/points/hongbao/*", (route) =>
      route.request().url().endsWith(hongbao)
        ? route.fulfill({ json: { systemId: system.id } })
        : route.fulfill({
            status: 404,
            json: {
              error: {
                code: "POINTS_HONGBAO_NOT_FOUND",
                message: "这个红包没有三方积分的发放记录",
              },
            },
          }),
    );
    await page.route(`**/api/admin/points/${system.id}`, (route) =>
      route.fulfill({ json: { system, tests: [], changes: [] } }),
    );
    const filters: (string | null)[] = [];
    await page.route(`**/api/admin/points/${system.id}/records*`, (route) => {
      const params = new URL(route.request().url()).searchParams;
      if (params.get("kind") !== "payouts")
        return route.fulfill({
          json:
            params.get("kind") === "hongbao"
              ? { items: [], next: null }
              : {
                  totals: { today: noTotals(), week: noTotals() },
                  attention: [],
                },
        });
      filters.push(params.get("filter"));
      return route.fulfill({
        json: {
          hongbao: {
            id: hongbao,
            title: "周末星星",
            authorId: "author-1",
            authorUsername: "linjian",
            openedAt: Date.now() - 3_600_000,
            endedAt: null,
            deleted: false,
            claimedCount: 1,
            confirmed: sum(1, 10_00),
            waiting: sum(0, 0),
            failed: sum(0, 0),
          },
          items: [payoutRow({ status: "confirmed", reason: null })],
          next: null,
        },
      });
    });
    await openApp(page, `/admin/points?hongbao=${hongbao}`);
    await expect(page).toHaveURL(
      new RegExp(`/admin/points/${system.id}/records.*hongbao=${hongbao}`),
    );
    await expect(
      page.getByRole("link", { name: "周末星星" }).first(),
    ).toHaveAttribute("href", `/admin/activities?id=${hongbao}`);
    await page.getByRole("button", { name: "已到账" }).click();
    await expect(page).toHaveURL(/filter=confirmed/);
    await expect.poll(() => filters.at(-1)).toBe("confirmed");
    await page.getByRole("button", { name: "所有红包" }).click();
    await expect(page.getByText("还没有用它发的红包")).toBeVisible();
    await expect(page).not.toHaveURL(/hongbao=a/);

    await openApp(page, "/admin/points?hongbao=no-such-one");
    await expect(page.getByText("没有找到这个红包的发放记录")).toBeVisible();
    await page.getByRole("link", { name: "看全部积分" }).click();
    await expect(page.getByText("星星乐园")).toBeVisible();
  });

  test("添加的人自己的发放记录：要留意的连没发出的一起列，没有站长才有的页签、按钮和链接", async ({
    page,
  }) => {
    await mockSession(page, viewer);
    const system = pointsSystem();
    await page.route(`**/api/me/points/${system.id}`, (route) =>
      route.fulfill({ json: { system, tests: [] } }),
    );
    // As the server answers the issuer: no ids of this site's users.
    const theirs = (extra: Record<string, unknown>) => {
      const {
        recipientUserId: _recipient,
        authorId: _author,
        activityDeleted: _deleted,
        ...row
      } = payoutRow(extra);
      return row;
    };
    await page.route(`**/api/me/points/${system.id}/records*`, (route) =>
      route.fulfill({
        json: {
          totals: { today: noTotals(), week: noTotals() },
          attention: [
            theirs({}),
            theirs({
              id: "payout-2",
              status: "failed",
              reason: "no_recipient",
              outTradeNo: "pp1001_2",
            }),
          ],
        },
      }),
    );
    await openApp(page, `/points/${system.id}/records`);
    // Each row opens its detail, and that is all it does.
    const rows = page.getByRole("listitem").filter({ hasText: "@starry" });
    await expect(rows).toHaveCount(2);
    await expect(rows.getByRole("button")).toHaveCount(2);
    await expect(rows.getByRole("link")).toHaveCount(0);
    await rows.first().getByRole("button").click();
    const detail = page.getByRole("dialog", { name: "发放详情" });
    await expect(detail).toContainText("pp1001_1");
    await expect(detail.getByRole("link", { name: "@starry" })).toHaveCount(0);
    await expect(
      detail.getByRole("link", { name: "周末星星" }),
    ).not.toHaveAttribute("href", /admin/);
    await expect(detail.getByRole("button", { name: /再查|标为/ })).toHaveCount(
      0,
    );
    await detail.getByRole("button", { name: "关闭" }).click();
    await expect(detail).toHaveCount(0);
    await expect(
      page.getByRole("button", { name: "近 7 天没发出" }),
    ).toHaveCount(0);
    await page.getByRole("button", { name: "按红包" }).click();
    await expect(page).toHaveURL(/tab=hongbao/);
  });

  test("三方积分：点两下只发一次；没做成的写出来，下一次打开不留着", async ({
    page,
  }) => {
    await mockSession(page, admin);
    const system = pointsSystem({
      status: "paused",
      pausedBy: "owner",
      pausedAt: Date.now() - 60_000,
      attention: 1,
      unseenChanges: 1,
    });
    await mockList(page, [system]);
    await page.route("**/api/admin/points/*/usage", (route) =>
      route.fulfill({ status: 500, json: { error: {} } }),
    );
    await page.route(`**/api/admin/points/${system.id}`, (route) =>
      route.fulfill({
        json: {
          system,
          tests: [],
          changes: [
            {
              id: "c1",
              field: "intro",
              before: "",
              after: "新的介绍",
              createdAt: Date.now() - 60_000,
              seenAt: null,
              username: "stars_owner",
            },
          ],
        },
      }),
    );
    await page.route(`**/api/admin/points/${system.id}/records*`, (route) =>
      route.fulfill({
        json: {
          totals: { today: noTotals(), week: noTotals() },
          attention: [payoutRow(), payoutRow({ id: "payout-2" })],
        },
      }),
    );
    const sent: string[] = [];
    await page.route(
      /\/api\/admin\/points\/.+\/(resume|seen|requery|fail)$/u,
      (route) => {
        const path = new URL(route.request().url()).pathname;
        sent.push(path.split("/").slice(-2).join("/"));
        return /requery|fail/u.test(path)
          ? route.fulfill({ json: { ok: true } })
          : route.fulfill({ status: 500, json: { error: {} } });
      },
    );
    await openApp(page, `/admin/points?id=${system.id}`);
    const resume = page.getByRole("dialog", { name: "恢复「星星」" });
    await page.getByRole("button", { name: "恢复", exact: true }).click();
    await resume.getByRole("button", { name: "恢复" }).dblclick();
    await expect(resume.getByRole("alert")).toBeVisible();
    expect(sent).toHaveLength(1);
    await resume.getByRole("button", { name: "返回" }).click();
    await expect(resume).toHaveCount(0);
    await page.getByRole("button", { name: "恢复", exact: true }).click();
    await expect(resume).toBeVisible();
    await expect(resume.getByRole("alert")).toHaveCount(0);

    await openApp(page, `/admin/points/${system.id}/changes`);
    await page.getByRole("button", { name: "都看过了" }).click();
    await expect(page.getByRole("alert")).toHaveText(
      "标记没有完成：网络或服务出了问题。可以再试一次。",
    );

    sent.length = 0;
    await openApp(page, `/admin/points/${system.id}/records`);
    const rows = page.getByRole("listitem").filter({ hasText: "本站单号" });
    await rows.first().getByRole("button", { name: "再查一次" }).dblclick();
    await expect(rows.first()).toContainText("正在向对方查单");
    expect(sent).toEqual(["payout-1/requery"]);
    await rows.last().getByRole("button", { name: "标为发放失败" }).click();
    await page
      .getByRole("dialog", { name: "标为发放失败？" })
      .getByRole("button", { name: "标为发放失败" })
      .dblclick();
    await expect(rows.last()).toContainText("站长标为发放失败");
    expect(sent).toEqual(["payout-1/requery", "payout-2/fail"]);
  });

  test("三方积分 · 发放记录：一个红包里换状态看，上面的数和分段都不动；没有这个红包时不留灰条", async ({
    page,
  }) => {
    await mockSession(page, admin);
    const system = pointsSystem();
    const hongbao = "aaaaaaaa-1111-4222-8333-444444444444";
    await page.route(`**/api/admin/points/${system.id}`, (route) =>
      route.fulfill({ json: { system, tests: [], changes: [] } }),
    );
    let show: () => void = () => {};
    const held = new Promise<void>((resolve) => {
      show = resolve;
    });
    await page.route(
      `**/api/admin/points/${system.id}/records*`,
      async (route) => {
        const params = new URL(route.request().url()).searchParams;
        if (params.get("kind") !== "payouts")
          return route.fulfill({
            json: {
              totals: { today: noTotals(), week: noTotals() },
              attention: [],
            },
          });
        if (params.get("hongbao") !== hongbao)
          return route.fulfill({
            status: 404,
            json: {
              error: {
                code: "POINTS_HONGBAO_NOT_FOUND",
                message: "没有这个红包",
              },
            },
          });
        if (params.get("filter") === "failed") await held;
        return route.fulfill({
          json: {
            hongbao: {
              id: hongbao,
              title: "周末星星",
              authorId: "author-1",
              authorUsername: "linjian",
              openedAt: Date.now() - 3_600_000,
              endedAt: null,
              deleted: false,
              claimedCount: 1,
              confirmed: sum(1, 10_00),
              waiting: sum(0, 0),
              failed: sum(0, 0),
            },
            items: [payoutRow({ status: "confirmed", reason: null })],
            next: null,
          },
        });
      },
    );
    const records = `/admin/points/${system.id}/records?tab=hongbao&hongbao=`;
    await openApp(page, `${records}${hongbao}`);
    const title = page.getByRole("link", { name: "周末星星" });
    await expect(title).toBeVisible();
    const press = page.getByRole("button", { name: "发放失败" });
    await page.waitForTimeout(400);
    const at = (await press.boundingBox())?.y;
    await press.click();
    await expect(page).toHaveURL(/filter=failed/);
    await page.waitForTimeout(200);
    await expect(title).toBeVisible();
    expect((await press.boundingBox())?.y).toBe(at);
    show();

    await openApp(page, `${records}bbbbbbbb-1111-4222-8333-444444444444`);
    await expect(page.getByText("没有找到这个红包的发放记录")).toBeVisible({
      timeout: 20_000,
    });
    await page.getByRole("button", { name: "所有红包" }).click();
    await expect(page).not.toHaveURL(/hongbao=b/);
  });
});
