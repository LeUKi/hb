import { expect, type Page, test } from "@playwright/test";
import { expectPath, mockSession, openApp, viewer } from "./support/app";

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

function key(extra: Record<string, unknown> = {}) {
  return {
    accountId: "9",
    accountUsername: "viewer",
    status: "ok",
    checkedAt: Date.now() - DAY,
    updatedAt: Date.now() - DAY,
    ...extra,
  };
}

async function mockList(
  page: Page,
  list: {
    enabled?: boolean;
    online?: unknown[];
    keys?: unknown[];
    mine?: unknown[];
    plus?: boolean;
    canAdd?: boolean;
  } = {},
) {
  await mockSession(page, viewer);
  await page.route("**/api/points", (route) =>
    route.fulfill({
      json: {
        enabled: list.enabled ?? true,
        items: list.online ?? [system(1)],
      },
    }),
  );
  await page.route("**/api/me/points-keys", (route) =>
    route.fulfill({ json: { items: list.keys ?? [] } }),
  );
  await page.route("**/api/me/points", (route) =>
    route.fulfill({
      json: {
        items: list.mine ?? [],
        plus: list.plus ?? false,
        canAdd: list.canAdd ?? false,
        max: 3,
      },
    }),
  );
}

const rowsIn = (page: Page, title: string) =>
  page
    .locator("section")
    .filter({ has: page.getByRole("heading", { name: title }) })
    .getByRole("listitem");

test.describe("三方积分 /points", () => {
  test("谁都看得到能用的积分和自己的密钥；填过密钥、现在不在线的排在最后", async ({
    page,
  }) => {
    await mockList(page, {
      online: [
        system(1),
        system(2, { name: "金币", issuerName: "金币屋" }),
        system(3, { name: "月亮", issuerName: "月亮湾" }),
      ],
      keys: [
        { system: system(4, { status: "paused", name: "鱼干" }), key: key() },
        { system: system(1), key: key() },
        { system: system(2), key: key({ status: "invalid" }) },
      ],
    });
    await openApp(page, "/points");
    const rows = rowsIn(page, "能用的积分");
    await expect(rows).toHaveCount(4);
    await expect(rows.nth(0)).toContainText("已填密钥");
    await expect(rows.nth(1)).toContainText("密钥已失效");
    await expect(rows.nth(2)).not.toContainText("密钥");
    await expect(rows.nth(3)).toContainText("鱼干");
    await expect(rows.nth(3)).toContainText("已暂停");
    // Not a way in for someone who cannot add one: how to get it instead.
    await expect(page.getByText("开通🐟额 PLUS 才能添加")).toBeVisible();
    await expect(page.getByRole("button", { name: "添加积分" })).toHaveCount(0);
    await expect(page.getByText("我添加的积分")).toHaveCount(0);
    await expect(rows.nth(0).getByRole("link")).toHaveAttribute(
      "href",
      `/points/${idOf(1)}`,
    );
  });

  test("总开关关着时说暂时关闭，不列能用的；填过的密钥还能进去管", async ({
    page,
  }) => {
    await mockList(page, {
      enabled: false,
      online: [system(1), system(2, { name: "金币" })],
      keys: [{ system: system(1), key: key() }],
    });
    await openApp(page, "/points");
    await expect(page.getByText("三方积分红包暂时关闭。")).toBeVisible();
    await expect(rowsIn(page, "能用的积分")).toHaveCount(1);
  });

  test("我添加的积分：每行写当前最要紧的一句，已下架的排最后，满了按钮变灰", async ({
    page,
  }) => {
    await mockList(page, {
      plus: true,
      mine: [
        system(1, { status: "retired", name: "旧积分" }),
        system(2, { reviewNote: "不错" }),
        system(3, {
          status: "paused",
          pausedBy: "admin",
          pauseReason: "回复里没有带单号",
        }),
        system(4, {
          status: "draft",
          onlineAt: null,
          passed: false,
          reviewNote: "查单接口回了 500",
        }),
      ],
    });
    await openApp(page, "/points");
    const rows = rowsIn(page, "我添加的积分");
    await expect(rows.nth(0)).toContainText("stars.example.com");
    await expect(rows.nth(0)).not.toContainText("不错");
    await expect(rows.nth(1)).toContainText("站长暂停了它：回复里没有带单号");
    await expect(rows.nth(2)).toContainText("站长退回：查单接口回了 500");
    await expect(rows.nth(3)).toContainText("已下架");
    await expect(page.getByText("用了 3 个，最多 3 个")).toBeVisible();
    const add = page.getByRole("button", { name: "添加积分" });
    await expect(add).toHaveAttribute("data-disabled", "true");
    await add.click({ force: true });
    await expectPath(page, "/points");
  });
});

async function mockDetail(
  page: Page,
  shown: ReturnType<typeof system>,
  saved: ReturnType<typeof key> | null,
  balance?: unknown,
  enabled = true,
) {
  const asked = { balance: 0 };
  await mockSession(page, viewer);
  await page.route("**/api/points", (route) =>
    route.fulfill({ json: { enabled, items: [shown] } }),
  );
  await page.route("**/api/points/*", (route) =>
    route.fulfill({ json: { system: shown, key: saved } }),
  );
  await page.route("**/api/me/points/*/balance", (route) => {
    asked.balance += 1;
    return route.fulfill({ json: balance });
  });
  return asked;
}

const headings = (page: Page) =>
  page.getByRole("heading", { level: 2 }).allTextContents();

test.describe("三方积分详情页", () => {
  test("填过密钥：最上面是可用多少、红包还要发多少；用它发红包时已经选好", async ({
    page,
  }) => {
    await mockDetail(page, system(1), key(), {
      kind: "ok",
      available: 1234_00,
      committed: 300_00,
      unsure: 0,
      accountId: "9",
      accountUsername: "viewer",
      key: key(),
    });
    await openApp(page, `/points/${idOf(1)}`);
    const mine = page
      .locator("section")
      .filter({ has: page.getByRole("heading", { name: "我的密钥" }) });
    await expect(mine).toContainText("1,234");
    await expect(mine).toContainText("你的红包还要发 300 星星");
    await expect(mine).toContainText("从 @viewer 的账户扣");
    expect((await headings(page)).slice(0, 2)).toEqual([
      "我的密钥",
      "怎么领到",
    ]);
    await mine.getByRole("link", { name: "用它发红包" }).click();
    await expect(page).toHaveURL(new RegExp(`/new\\?points=${idOf(1)}`));
  });

  test("还有发放没拿到回复，换另一个账户的密钥：弹窗里写明为什么，填的还在", async ({
    page,
  }) => {
    await mockDetail(page, system(1), key(), {
      kind: "ok",
      available: 1234_00,
      committed: 0,
      unsure: 0,
      accountId: "9",
      accountUsername: "viewer",
      key: key(),
    });
    const why =
      "你有 2 笔发放还不确定 stars.example.com 有没有收到，只有原来的账户 @viewer 查得到。等有了结果，才能换成别的账户的密钥。";
    await page.route("**/api/me/points/*/key", (route) =>
      route.fulfill({
        status: 409,
        json: { error: { code: "POINTS_KEY_ACCOUNT", message: why } },
      }),
    );
    await openApp(page, `/points/${idOf(1)}`);
    await page.getByRole("button", { name: "换密钥" }).click();
    const dialog = page.getByRole("dialog");
    await dialog.getByLabel("密钥").fill("another-account-key");
    await dialog.getByRole("button", { name: "保存" }).click();
    await expect(dialog).toContainText(`保存没有完成：${why}`);
    await expect(dialog.getByLabel("密钥")).toHaveValue("another-account-key");
  });

  test("没填密钥：先写怎么领到，再是填密钥，不问余额", async ({ page }) => {
    const asked = await mockDetail(page, system(1), null);
    await openApp(page, `/points/${idOf(1)}`);
    await expect(page.getByRole("button", { name: "填密钥" })).toBeVisible();
    expect((await headings(page)).slice(0, 2)).toEqual([
      "怎么领到",
      "我的密钥",
    ]);
    await expect(page.getByRole("link", { name: "用它发红包" })).toHaveCount(0);
    expect(asked.balance).toBe(0);
  });

  test("暂停的积分不问余额，也不能用它发红包，密钥还能删", async ({ page }) => {
    const asked = await mockDetail(
      page,
      system(1, { status: "paused", pausedBy: "owner" }),
      key(),
    );
    await openApp(page, `/points/${idOf(1)}`);
    await expect(page.getByRole("button", { name: "删掉" })).toBeVisible();
    await expect(page.getByRole("link", { name: "用它发红包" })).toHaveCount(0);
    await expect(page.getByRole("button", { name: "换密钥" })).toHaveCount(0);
    expect(asked.balance).toBe(0);
  });

  test("密钥失效了：说换一把才能发红包，不给用它发红包", async ({ page }) => {
    await mockDetail(page, system(1), key(), {
      kind: "key_invalid",
      key: key({ status: "invalid" }),
    });
    await openApp(page, `/points/${idOf(1)}`);
    await expect(
      page.getByText("stars.example.com 说你的密钥失效了，换一把才能发红包"),
    ).toBeVisible();
    await expect(page.getByRole("link", { name: "用它发红包" })).toHaveCount(0);
  });

  test("可用的不够发还要发的：说红包会提前结束、不会补发；密钥已经在别处删掉的，当没填", async ({
    page,
  }) => {
    await mockDetail(page, system(1), key(), {
      kind: "ok",
      available: 100_00,
      committed: 300_00,
      unsure: 0,
      accountId: "9",
      accountUsername: "viewer",
      key: key(),
    });
    await openApp(page, `/points/${idOf(1)}`);
    await expect(
      page.getByText(
        "现在的余额不够。余额用完后，还没发出的不会补发，开放中的红包也会提前结束。",
      ),
    ).toBeVisible();
    // Short only by what may have been taken already: no warning.
    await page.unrouteAll();
    await mockDetail(page, system(1), key(), {
      kind: "ok",
      available: 100_00,
      committed: 300_00,
      unsure: 200_00,
      accountId: "9",
      accountUsername: "viewer",
      key: key(),
    });
    await openApp(page, `/points/${idOf(1)}`);
    await expect(page.getByText("你的红包还要发 300 星星")).toBeVisible();
    await expect(page.getByText("现在的余额不够")).toHaveCount(0);
    await page.unrouteAll();
    await mockDetail(page, system(1), key(), { kind: "no_key", key: null });
    await openApp(page, `/points/${idOf(1)}`);
    await expect(page.getByRole("button", { name: "填密钥" })).toBeVisible();
    await expect(page.getByRole("button", { name: "删掉" })).toHaveCount(0);
  });

  test("总开关关着：写三方积分红包暂时关闭，不给用它发红包", async ({
    page,
  }) => {
    await mockDetail(
      page,
      system(1),
      key(),
      {
        kind: "ok",
        available: 1234_00,
        committed: 0,
        unsure: 0,
        accountId: "9",
        accountUsername: "viewer",
        key: key(),
      },
      false,
    );
    await openApp(page, `/points/${idOf(1)}`);
    await expect(
      page.getByText("三方积分红包暂时关闭，现在不能用它发红包。"),
    ).toBeVisible();
    await expect(page.getByText("1,234")).toBeVisible();
    await expect(page.getByRole("link", { name: "用它发红包" })).toHaveCount(0);
  });
});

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
  // Reads that came through: StrictMode's first mount drops its own.
  page.on("requestfinished", (request) => {
    if (request.url().endsWith("/trend")) asked.trend += 1;
  });
  await page.route("**/api/me/points/*/trend", (route) =>
    route.fulfill({
      json: {
        trend: Array.from({ length: 14 }, (_, index) => ({
          day: Date.now() - (13 - index) * DAY,
          confirmed: index,
          failed: 0,
          averageMs: 100,
        })),
      },
    }),
  );
  await page.route("**/api/me/points/*/records*", (route) => {
    const query = new URL(route.request().url()).searchParams;
    const kind = query.get("kind");
    if (kind === "search")
      return route.fulfill({
        json: { items: query.get("q") === "user_3" ? [payout(3)] : [] },
      });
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
    await page.setViewportSize({ width: 390, height: 700 });
    await openApp(page, `${records}?tab=calls&why=not_allowed`);
    await expect(page.getByText("已发放 1,893 笔")).toBeVisible();
    await expect(page.getByText("近 14 天发放")).toBeVisible();
    // 近 7 天's failures lead to the list they are in, all of them.
    await page.getByRole("button", { name: "发放失败 5 笔" }).click();
    await expect(page).toHaveURL(new RegExp(`${idOf(1)}/records$`));
    await expect(
      page.getByRole("button", { name: /@user_1/ }),
    ).toBeInViewport();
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

  test("找一笔：搜什么记在地址里，刷新后还在，清空就回到原来的页签", async ({
    page,
  }) => {
    await mockRecords(page, attention);
    await openApp(page, `${records}?why=issuer`);
    const box = page.getByRole("searchbox", { name: "找一笔发放" });
    await box.fill("user_3");
    await expect(page.getByRole("button", { name: /@user_/ })).toHaveCount(1);
    await expect(page).toHaveURL(/[?&]q=user_3/);
    await openApp(page, page.url());
    await expect(box).toHaveValue("user_3");
    await expect(page.getByRole("button", { name: /@user_/ })).toHaveCount(1);
    await box.fill("没有这个人");
    await expect(page.getByText("没找到")).toBeVisible();
    await box.fill("");
    await expect(page.getByRole("button", { name: /@user_/ })).toHaveCount(2);
    await expect(page).toHaveURL(/records\?why=issuer$/);
  });

  test("一笔点开：发生了什么、接下来怎么办，单号能复制，红包是链接", async ({
    page,
  }) => {
    await mockRecords(page, [
      ...attention,
      payout(6, { status: "unknown", reason: "interrupted" }),
    ]);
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
    // 发放中断 is this site's own, not the issuer's 接口出错.
    await page.getByRole("button", { name: "关闭" }).click();
    await page.getByRole("button", { name: /^其他/ }).click();
    await page.getByRole("button", { name: /@user_6/ }).click();
    await expect(page.getByRole("dialog")).toContainText("发放中断");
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
    await expect(page.getByText("已发放 1,893 笔")).toBeVisible();
    await expect(page.getByText("合计读取失败")).toHaveCount(0);
  });
});

async function mockEdit(page: Page, shown: ReturnType<typeof system>) {
  await mockSession(page, viewer);
  let saved = shown;
  await page.route("**/api/me/points/*", (route) => {
    const request = route.request();
    if (request.method() === "GET")
      return route.fulfill({ json: { system: saved, tests: [] } });
    const body = request.postDataJSON() as { config?: object };
    saved = { ...saved, ...body.config, version: saved.version + 1 };
    return route.fulfill({ json: { system: saved } });
  });
}

test.describe("三方积分的设置页", () => {
  test("草稿没通过测试：主按钮带到接口测试；通过后才是提交审核", async ({
    page,
  }) => {
    await mockEdit(
      page,
      system(1, { status: "draft", onlineAt: null, passed: false }),
    );
    await openApp(page, `/points/${idOf(1)}/edit`);
    await expect(page.getByRole("button", { name: "提交审核" })).toHaveCount(0);
    const heading = page.getByRole("heading", { name: "接口测试" });
    await expect(heading).not.toBeInViewport();
    await page.getByRole("button", { name: "去测试接口" }).click();
    await expect(heading).toBeInViewport();
    await expect(
      page.getByRole("button", { name: "开始测试" }),
    ).toHaveAttribute("data-disabled", "true");
  });

  test("接口测试：红包站自己中途出错的写没有跑完，不写没通过", async ({
    page,
  }) => {
    const draft = system(1, { status: "draft", onlineAt: null, passed: false });
    await mockEdit(page, { ...draft, hasTestKey: true } as typeof draft);
    const step = (n: number, ok: boolean) => ({
      n,
      title: `第 ${n} 件`,
      ok,
      sent: "",
      got: "",
      ms: 200,
    });
    const runs = [
      [step(1, true), step(2, true)],
      [],
      [step(1, true), step(2, false)],
    ];
    await page.route("**/api/me/points/*/self-test", (route) =>
      route.fulfill({
        json: {
          test: { id: "t", passed: false, steps: runs.shift() },
          system: draft,
        },
      }),
    );
    await openApp(page, `/points/${idOf(1)}/edit`);
    await page.getByLabel("测试收款人的 LINUX DO ID").fill("1024");
    const start = page.getByRole("button", { name: "开始测试" });
    const cut = page.getByText("最近一次：没有跑完，请稍后再测");
    await start.click();
    await expect(cut).toBeVisible();
    await expect(page.getByText("2. 第 2 件")).toBeVisible();
    // Broken off before its first step was done.
    await start.click();
    await expect(page.getByText("2. 第 2 件")).toHaveCount(0);
    await expect(cut).toBeVisible();
    await start.click();
    await expect(page.getByText("最近一次：没通过")).toBeVisible();
  });

  test("站长暂停的写怎么恢复；已下架的没有表单和接口测试", async ({ page }) => {
    await mockEdit(
      page,
      system(1, {
        status: "paused",
        pausedBy: "admin",
        pauseReason: "回复里没有带单号",
      }),
    );
    await openApp(page, `/points/${idOf(1)}/edit`);
    await expect(page.getByText(/改好以后，请.*私信站长/)).toBeVisible();
    await page.unroute("**/api/me/points/*");
    await mockEdit(page, system(1, { status: "retired" }));
    await openApp(page, `/points/${idOf(1)}/edit`);
    await expect(
      page.getByText("已经下架，不能再改。要重新接入，请添加一个新的。"),
    ).toBeVisible();
    await expect(page.getByRole("link", { name: "发放记录" })).toBeVisible();
    await expect(page.getByRole("textbox")).toHaveCount(0);
    await expect(page.getByText("接口测试")).toHaveCount(0);
  });

  test("手机上改了东西，保存就在窗口底部；存好后说已保存再收起", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await mockEdit(page, system(1));
    await openApp(page, `/points/${idOf(1)}/edit`);
    const name = page.getByLabel("名称", { exact: true });
    await expect(name).toBeVisible();
    await expect(page.getByRole("button", { name: "保存" })).toHaveCount(0);
    await name.fill("小星星");
    await expect(page.getByText("修改还没保存")).toBeInViewport();
    await page.getByRole("button", { name: "保存" }).click();
    await expect(page.getByText("已保存")).toBeInViewport();
    await expect(page.getByRole("button", { name: "保存" })).toHaveCount(0);
  });
});
