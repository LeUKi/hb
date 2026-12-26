import { expect, test } from "@playwright/test";
import {
  type AdminDays,
  type AdminJobRun,
  type AdminLedgerCheck,
  type AdminOverview,
  type AdminSendControl,
  resumePaymentsCommand,
} from "../packages/contracts/src";
import {
  admin,
  answer,
  hour,
  list,
  mockAdminBasics,
  payment,
} from "./support/admin";
import {
  csrfToken,
  type MockUser,
  mockSession,
  omniboxInput,
  openApp,
} from "./support/app";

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
      sendControl: { version: 7, on: true, pause: null },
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

/** Everything on but what the switch for sending says. */
const sending = (control: AdminSendControl): AdminOverview => {
  const well = quiet(Date.now());
  return {
    ...well,
    runtime: {
      ...well.runtime,
      ...(control.on
        ? {}
        : { realPayments: { allowed: false, blockers: ["PLATFORM_CONTROL"] } }),
      sendControl: control,
    },
  };
};

const pausedFor = (reason: string): AdminSendControl => ({
  version: 8,
  on: false,
  pause: {
    at: Date.now(),
    reason,
    by: { username: "admin", displayName: "测试管理员" },
  },
});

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
        overdue: { count: 1204, since: now - 2 * hour },
        conversionsRefused: 1,
      },
      ledger: { count: 2, since: now - hour },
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
    await expect(waiting).toContainText("1 笔结果不明超过三小时");
    await expect(waiting).toContainText("2 笔发放异常");
    const tabs = page.getByRole("navigation", { name: "管理入口" });
    await expect(tabs.getByRole("link", { name: /付款/ })).toContainText("3");
    await expect(tabs.getByRole("link", { name: /🐟额/ })).toContainText("2");
    await expect(
      page.getByRole("link", { name: /2 笔🐟额进出要处理/ }),
    ).toHaveAttribute("href", "/admin/balance?anomaly=attention");
    await expect(
      page.getByRole("link", { name: /三方积分有 1 项要处理/ }),
    ).toHaveAttribute("href", "/admin/points");
    // 🐟额's ledger, two 对账 in a row: the site's own, in no tab's number.
    const ledger = page.getByRole("link", { name: /🐟额账目有 2 处对不上/ });
    await expect(ledger).toHaveAttribute("href", "/admin/balance");
    await expect(ledger).toContainText(/连着两次对账都没对上，从 .+ 起。/);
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
    await page
      .getByRole("link", { name: /1,204 笔付款等了超过一小时/ })
      .click();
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
    // Money keeps both decimals.
    await expect(page.getByText("329.50", { exact: true })).toBeVisible();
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
    await expect(page.getByText("600 / 3,000")).toBeVisible();
    await expect(page.getByText("新的", { exact: true })).toBeVisible();
    await expect(page.getByText("上个月的", { exact: true })).toHaveCount(0);
    // Not read with 私信通知's 重试; 刷新 reads it again.
    const reads = read.length;
    await page.getByRole("button", { name: "刷新" }).click();
    await expect.poll(() => read.length).toBe(reads + 1);
  });

  test("概览：定时维护停了只说这一件，最后那一次失败的也写原因；每天的数字没读到时不写成 0", async ({
    page,
  }) => {
    await mockSession(page, admin);
    const now = Date.now();
    const since = now - 2 * hour;
    await answer(page, "overview", () => ({
      ...quiet(now),
      waiting: { ...quiet(now).waiting, maintenance: { stoppedSince: since } },
      jobs: [
        job("activities", now, { state: "late", since }),
        job("payments", now, {
          state: "late",
          since,
          failure: { at: since, cause: "database" },
        }),
      ],
    }));
    // On its way for as long as the test looks.
    await page.route(
      (url) => url.pathname === "/api/admin/days",
      () => undefined,
    );
    await openApp(page, "/admin");
    await expect(
      page.getByRole("button", { name: /定时维护停了/ }),
    ).toBeVisible();
    await expect(page.getByText(/项维护出了问题/)).toHaveCount(0);
    await page.getByRole("button", { name: "每一项" }).click();
    await expect(
      page.getByText(/之后没有再跑，那一次运行失败：读写数据库出错$/),
    ).toBeVisible();
    await expect(page.getByRole("slider")).toHaveAttribute(
      "aria-valuetext",
      /日 正在读取…$/,
    );
    await expect(page.getByText(/ 0 份$/)).toHaveCount(0);
  });

  test("概览：暂停付款要写原因，停了以后写什么时候、为什么停的，和在电脑上恢复的命令", async ({
    page,
    context,
  }) => {
    await context.grantPermissions(["clipboard-read", "clipboard-write"]);
    await mockSession(page, admin);
    await answer(page, "days", () => days());
    let overview = quiet(Date.now());
    await answer(page, "overview", () => overview);
    const asked: unknown[] = [];
    await page.route(
      (url) => url.pathname === "/api/admin/real-payments/pause",
      (route) => {
        const request = route.request();
        asked.push({
          method: request.method(),
          csrf: request.headers()["x-csrf-token"],
          body: request.postDataJSON(),
        });
        // The first press meets a server in trouble, and nothing was done.
        if (asked.length === 1) return route.fulfill({ status: 500, json: {} });
        overview = sending(pausedFor("Credit 站在维护"));
        return route.fulfill({
          json: { control: overview.runtime.sendControl },
        });
      },
    );
    await openApp(page, "/admin");
    const health = page.getByRole("region", { name: "运行情况" });
    await expect(health.getByText(/付款和限时开奖都开着/)).toBeVisible();
    await expect(health.getByText(/platform:controls/)).toHaveCount(0);

    await health.getByRole("button", { name: "暂停付款" }).click();
    const dialog = page.getByRole("dialog", { name: "暂停真实付款？" });
    await expect(dialog).toContainText("排着队等恢复");
    await expect(dialog).toContainText("网页上不能恢复。");
    const reason = dialog.getByLabel("原因");
    const press = dialog.getByRole("button", { name: "暂停付款" });
    await press.click();
    await expect(dialog.getByText("写一下暂停的原因")).toBeVisible();
    await reason.fill("长".repeat(201));
    await expect(dialog.getByText("原因最多 200 个字")).toBeVisible();
    await press.click();
    expect(asked).toEqual([]);

    await reason.fill(" Credit 站在维护 ");
    await press.click();
    await expect(dialog.getByRole("alert")).toHaveText(
      "暂停没有完成：网络或服务出了问题，结果还没确认。可以再试一次。",
    );
    await press.click();
    await expect(dialog).toHaveCount(0);
    const request = {
      method: "POST",
      csrf: csrfToken,
      body: { reason: "Credit 站在维护" },
    };
    expect(asked).toEqual([request, request]);

    await expect(
      page.getByRole("button", { name: /真实付款停着/ }),
    ).toBeVisible();
    await expect(
      health.getByText(/^真实付款：\d\d:\d\d 暂停，原因：Credit 站在维护$/),
    ).toBeVisible();
    await expect(health.getByRole("button", { name: "暂停付款" })).toHaveCount(
      0,
    );
    await expect(health.getByText(resumePaymentsCommand(8))).toBeVisible();
    await health.getByRole("button", { name: "复制恢复付款的命令" }).click();
    await expect(health.getByText("已复制")).toBeVisible();
    expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(
      resumePaymentsCommand(8),
    );
  });

  test("概览：付款停了、接着概览却读不出来，也照样写已经停了和怎么恢复", async ({
    page,
  }) => {
    await mockSession(page, admin);
    await answer(page, "days", () => days());
    // One of its two reads, and none after the pause: the site is in trouble.
    let up = true;
    let after = 0;
    await page.route(
      (url) => url.pathname === "/api/admin/overview",
      (route) => {
        if (up) return route.fulfill({ json: quiet(Date.now()) });
        after += 1;
        return route.fulfill({ status: 503, json: {} });
      },
    );
    await page.route(
      (url) => url.pathname === "/api/admin/real-payments/pause",
      (route) => {
        up = false;
        return route.fulfill({ json: { control: pausedFor("先停一下") } });
      },
    );
    await openApp(page, "/admin");
    const health = page.getByRole("region", { name: "运行情况" });
    await health.getByRole("button", { name: "暂停付款" }).click();
    const dialog = page.getByRole("dialog", { name: "暂停真实付款？" });
    await dialog.getByLabel("原因").fill("先停一下");
    await dialog.getByRole("button", { name: "暂停付款" }).click();
    await expect(dialog).toHaveCount(0);
    await expect.poll(() => after).toBeGreaterThan(0);
    await expect(
      health.getByText(/^真实付款：\d\d:\d\d 暂停，原因：先停一下$/),
    ).toBeVisible();
    await expect(
      page.getByRole("button", { name: /真实付款停着/ }),
    ).toBeVisible();
    await expect(health.getByText(resumePaymentsCommand(8))).toBeVisible();
    await expect(health.getByText(/付款和限时开奖都开着/)).toHaveCount(0);
    await expect(health.getByRole("button", { name: "暂停付款" })).toHaveCount(
      0,
    );
  });

  test("概览：暂停的请求没有回答、其实已经停了，弹窗自己关掉；用命令停的也写怎么恢复，别的环境都没有", async ({
    page,
  }) => {
    await mockSession(page, admin);
    await answer(page, "days", () => days());
    let overview = quiet(Date.now());
    await answer(page, "overview", () => overview);
    await page.route(
      (url) => url.pathname === "/api/admin/real-payments/pause",
      (route) => {
        overview = sending(pausedFor("先停一下"));
        return route.abort();
      },
    );
    await openApp(page, "/admin");
    const health = page.getByRole("region", { name: "运行情况" });
    await health.getByRole("button", { name: "暂停付款" }).click();
    const dialog = page.getByRole("dialog", { name: "暂停真实付款？" });
    await dialog.getByLabel("原因").fill("先停一下");
    await dialog.getByRole("button", { name: "暂停付款" }).click();
    await expect(dialog).toHaveCount(0);
    await expect(health.getByText(/原因：先停一下$/)).toBeVisible();
    await expect(health.getByText(resumePaymentsCommand(8))).toBeVisible();

    // Stopped by the command since: no old reason, and still how to go on.
    overview = sending({ version: 10, on: false, pause: null });
    await page.getByRole("button", { name: "刷新" }).click();
    await expect(
      health.getByText("真实付款：数据库里的总开关没有打开"),
    ).toBeVisible();
    await expect(health.getByText(resumePaymentsCommand(10))).toBeVisible();

    // Nothing real goes out elsewhere: neither to pause nor to let go on.
    for (const on of [false, true]) {
      const elsewhere = sending({ version: 10, on, pause: null });
      elsewhere.runtime.environment = on ? "local" : "staging";
      overview = elsewhere;
      await page.getByRole("button", { name: "刷新" }).click();
      await expect(
        health.getByText(`这里是${on ? "本机" : "预发"}环境，不会发出真的 LDC`),
      ).toBeVisible();
      await expect(health.getByText(/platform:controls/)).toHaveCount(0);
      await expect(
        health.getByRole("button", { name: "暂停付款" }),
      ).toHaveCount(0);
    }
  });

  test("页签上的数字：按刷新时和列表一起重读，处理完就没有了", async ({
    page,
  }) => {
    const waiting = (stuck: number) => ({
      activities: { draws: 0 },
      payments: { stuck, attention: 0 },
      balance: { topups: 0, withdrawals: 1 },
      points: { count: 0 },
    });
    await mockSession(page, { ...admin, adminWaiting: waiting(2) });
    await answer(page, "payments", () => list([payment()]));
    await openApp(page, "/admin/payments");
    const tab = page
      .getByRole("navigation", { name: "管理入口" })
      .getByRole("link", { name: /付款/ });
    await expect(tab).toContainText("2");
    await mockSession(page, { ...admin, adminWaiting: waiting(0) });
    await page.getByRole("button", { name: "刷新" }).click();
    await expect(tab).not.toContainText("件要处理");
  });

  test("指令框：站长输入名字能直接到网站管理的那一页，自己的同名页面排在前面", async ({
    page,
  }) => {
    await mockSession(page, admin);
    await answer(page, "payments", () => list([payment()]));
    await openApp(page, "/");
    const options = page.getByRole("option");
    // 概览 is the first tab, which is 网站管理 itself.
    await omniboxInput(page).fill("/概览");
    await expect(options.filter({ hasText: "网站管理" })).toHaveCount(1);
    // 红包 is that page's whole name, and only the start of one's own.
    await omniboxInput(page).fill("/红包");
    await expect(options.filter({ hasText: "网站管理 · 红包" })).toHaveCount(1);
    await expect(options.nth(0)).not.toContainText("网站管理");
    await expect(options.nth(1)).not.toContainText("网站管理");
    await omniboxInput(page).fill("/付款");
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

  test("站长：三方积分有要处理的（待审核、改过的文案、结果不明），头像上有红点，网站管理写几项", async ({
    page,
  }) => {
    await mockSession(page, { ...admin, pointsAttention: 1_234 });
    await openApp(page, "/");
    const avatar = page.getByRole("button", {
      name: /打开用户卡片，三方积分有 1,234 项要处理/,
    });
    await expect(avatar).toBeVisible();
    await avatar.click();
    await expect(page.getByText("三方积分 1,234 项要处理")).toBeVisible();
  });

  test("站长：付款和三方积分都有要处理的，网站管理写一共几项", async ({
    page,
  }) => {
    await mockSession(page, {
      ...admin,
      pointsAttention: 1_234,
      stuckPayments: 2,
    });
    await openApp(page, "/");
    await page
      .getByRole("button", {
        name: /有 2 笔付款要处理，三方积分有 1,234 项要处理/,
      })
      .click();
    await expect(page.getByText("1,236 项要处理")).toBeVisible();
  });

  test("站长：定时维护停了，头像上有红点，网站管理写出来；和别的一起时合成几项", async ({
    page,
  }) => {
    const account: MockUser = {
      ...admin,
      stuckPayments: 0,
      pointsAttention: 0,
      adminWaiting: {
        ...quiet(Date.now()).waiting,
        maintenance: { stoppedSince: Date.now() - hour },
      },
    };
    await mockSession(page, account);
    await openApp(page, "/");
    await page
      .getByRole("button", { name: /打开用户卡片，定时维护停了$/ })
      .click();
    const tag = page.getByText("定时维护停了", { exact: true });
    await expect(tag).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(tag).toHaveCount(0);

    account.stuckPayments = 2;
    await openApp(page, "/");
    await page
      .getByRole("button", {
        name: /打开用户卡片，定时维护停了，有 2 笔付款要处理$/,
      })
      .click();
    await expect(page.getByText("3 项要处理", { exact: true })).toBeVisible();
  });

  test("概览：定时维护停了、又跑起来了，头像上的红点跟着变，不用离开窗口再回来", async ({
    page,
  }) => {
    await page.clock.install();
    const waiting = (stoppedSince: number | null) => ({
      ...quiet(Date.now()).waiting,
      maintenance: { stoppedSince },
    });
    const since = Date.now() - hour;
    let stopped: number | null = null;
    const account: MockUser = { ...admin, adminWaiting: waiting(null) };
    await mockSession(page, account);
    let sessions = 0;
    page.on("request", (request) => {
      if (new URL(request.url()).pathname === "/api/session") sessions += 1;
    });
    await answer(page, "days", () => days());
    const polls = await answer(page, "overview", () => ({
      ...quiet(Date.now()),
      waiting: waiting(stopped),
    }));
    /** The page's next 30-second read, and what it leads to. */
    const poll = async () => {
      const seen = polls.length;
      await page.clock.runFor(31_000);
      await expect.poll(() => polls.length).toBeGreaterThan(seen);
    };
    await openApp(page, "/admin");
    const well = page.getByRole("button", { name: /打开用户卡片$/ });
    const dot = page.getByRole("button", { name: /，定时维护停了$/ });
    await expect(page.getByText("现在没有要处理的事。")).toBeVisible();
    await expect(well).toBeVisible();

    stopped = since;
    account.adminWaiting = waiting(since);
    await poll();
    await expect(dot).toBeVisible();
    stopped = null;
    account.adminWaiting = waiting(null);
    await poll();
    await expect(well).toBeVisible();

    // A session that goes on saying otherwise is asked once, not each time.
    const before = sessions;
    stopped = since;
    await poll();
    await expect(
      page.getByRole("button", { name: /^定时维护停了/ }),
    ).toBeVisible();
    await expect.poll(() => sessions).toBe(before + 1);
    await poll();
    await poll();
    expect(sessions).toBe(before + 1);
  });

  test("概览写🐟额账目对不上，点进去是新对的一次，不是上次打开时的", async ({
    page,
  }) => {
    await mockSession(page, admin);
    let check: AdminLedgerCheck = {
      checkedAt: Date.now() - hour,
      count: 0,
      parts: [],
    };
    const attention = { topups: 0, withdrawals: 0 };
    const none = { count: 0, minor: 0 };
    await answer(page, "balance/overview", () => ({
      heldMinor: 120_000,
      availableMinor: 120_000,
      hongbaoMinor: 0,
      ownerMinor: 0,
      negative: none,
      recentTopupMinor: 0,
      platformApp: { status: "passed" },
      attention,
      sending: none,
      paying: none,
    }));
    await answer(page, "balance/waiting", () => ({
      attention,
      sending: none,
      paying: none,
    }));
    await answer(page, "balance/flow", () => ({ days: [] }));
    await answer(page, "balance/attention", () => list([]));
    await answer(page, "balance/ledger-check", () => check);
    await answer(page, "days", () => days());
    await answer(page, "overview", () => ({
      ...quiet(Date.now()),
      ledger: { count: 2, since: Date.now() - hour },
    }));
    await openApp(page, "/admin/balance");
    await expect(page.getByText(/账目都对得上/)).toBeVisible();
    await page
      .getByRole("navigation", { name: "管理入口" })
      .getByRole("link", { name: "概览" })
      .click();
    check = {
      checkedAt: Date.now(),
      count: 2,
      parts: [
        {
          kind: "account",
          count: 2,
          items: [
            { id: "user-1", label: "@linjian" },
            { id: "user-2", label: "@xiaoman" },
          ],
        },
      ],
    };
    await page.getByRole("link", { name: /🐟额账目有 2 处对不上/ }).click();
    await expect(page).toHaveURL(/\/admin\/balance$/);
    await expect(
      page.getByText("账目有 2 处对不上", { exact: true }),
    ).toBeVisible();
    await expect(page.getByRole("link", { name: "@xiaoman" })).toBeVisible();
  });
});
