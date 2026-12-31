import { expect, type Page, test } from "@playwright/test";
import {
  type AdminActivityDetail,
  type AdminActivityListItem,
  type AdminCursorList,
  type AdminJudgeBackends,
  type AdminJudgeCuration,
  type AdminJudgeFeature,
  type AdminJudgeUsage,
  type AdminUserDetail,
  type AdminUserListItem,
  JUDGE_OLDEST_PROTOCOL,
  type JudgeSettingChange,
  type JudgeSettings,
  type JudgeSettingsInput,
} from "../packages/contracts/src";
import {
  type MockUser,
  mockSession,
  openApp,
  shot,
  shown,
  viewer,
} from "./support/app";

// 网站管理 · 判定器 (redesign/07 §10) against a mocked admin API: 出错暂停的
// 红包 before 用量's bar, figures and its 30-day chart, 谁在用's rows opening
// their tab's detail, 判定器广场's 精选 and 已撤下, and 设置 keeping what was
// typed through a conflict and while another part is looked at.

const admin: MockUser = {
  ...viewer,
  id: "admin-e2e",
  username: "admin",
  displayName: "测试管理员",
  isAdmin: true,
};

const hour = 3_600_000;
const day = 24 * hour;
const activityId = "cccccccc-1111-4222-8333-444444444444";
const author = {
  id: "author-judge",
  username: "xiaoming",
  displayName: "小明",
  avatarUrl: null,
};

/** The UTC day of a time, as the server names it: 2026-10-25. */
const utcDay = (at: number) => new Date(at).toISOString().slice(0, 10);
/** "10月25日". */
const dayLabel = (at: number) => {
  const date = new Date(at);
  return `${date.getUTCMonth() + 1}月${date.getUTCDate()}日`;
};

function usage(patch: Partial<AdminJudgeUsage> = {}): AdminJudgeUsage {
  const now = Date.now();
  const counts = (rows: number) => ({
    rows,
    deploys: 0,
    reruns: 0,
    claims: 0,
    timeouts: 0,
    switches: 0,
    fetches: 0,
    tries: 0,
    fills: 0,
  });
  return {
    readAt: now,
    day: utcDay(now),
    month: utcDay(now).slice(0, 7),
    today: counts(3),
    // Past the free 1000: amber, and 24 × $0.002.
    thisMonth: {
      rows: 1024,
      deploys: 12,
      reruns: 1_205,
      claims: 340,
      timeouts: 2,
      switches: 1,
      fetches: 0,
      tries: 0,
      fills: 0,
    },
    freeRows: 1000,
    pricePerRow: 0.002,
    estimatedCost: 0.048,
    monthlyLimit: 2000,
    // Yesterday had 7; the others a few or none.
    days: Array.from({ length: 30 }, (_, index) => ({
      day: utcDay(now - (29 - index) * day),
      rows: index === 28 ? 7 : index === 29 ? 3 : index % 3,
    })),
    paused: [],
    people: [{ user: author, deploys: 4, rows: 6 }],
    hongbao: [
      {
        activity: {
          id: activityId,
          title: "猜数字",
          author,
          status: "active",
        },
        rows: 9,
        judgments: 120,
      },
    ],
    ...patch,
  };
}

/** Answers one admin path (with any query); records each query it got. */
async function answer(page: Page, path: string, body: () => unknown) {
  const seen: URLSearchParams[] = [];
  await page.route(
    (url) => url.pathname === `/api/admin/${path}`,
    (route) => {
      seen.push(new URL(route.request().url()).searchParams);
      return route.fulfill({ json: body() });
    },
  );
  return seen;
}

function list<T>(items: T[]): AdminCursorList<T> {
  return { items, nextCursor: null, readAt: Date.now(), total: items.length };
}

function authorRow(): AdminUserListItem {
  return {
    id: author.id,
    externalId: "2001",
    username: author.username,
    displayName: author.displayName,
    avatarUrl: null,
    active: true,
    admin: false,
    createdAt: Date.now() - 48 * hour,
    lastLoginAt: Date.now() - hour,
    trustLevel: 2,
    silenced: false,
    profileSeenAt: Date.now() - hour,
    fish: { availableMinor: 5000, lockedMinor: 0 },
    plus: true,
  };
}

function codeActivity(): AdminActivityListItem {
  const created = Date.now() - 2 * hour;
  return {
    id: activityId,
    title: "猜数字",
    authorId: author.id,
    authorDisplayName: author.displayName,
    participationMode: "code",
    rewardType: "ldc",
    paymentMode: "real",
    lifecycle: "active",
    totalCount: 10,
    claimedCount: 2,
    registeredCount: 0,
    drawState: null,
    topicId: null,
    postNumber: 0,
    createdAt: created,
    openedAt: created,
    endedAt: null,
    archivedAt: null,
    summary: {
      id: activityId,
      title: "猜数字",
      rewardType: "ldc",
      participationMode: "code",
      funding: "balance",
      forceDedicated: true,
      status: "active",
      version: 2,
      createdAt: new Date(created).toISOString(),
      openedAt: new Date(created).toISOString(),
      deadlineAt: new Date(created + day).toISOString(),
      topicUrl: null,
      totalCount: 10,
      claimedCount: 2,
      reward: {
        mode: "code",
        totalAmount: "10.00",
        count: 10,
        minEach: "0.01",
      },
    },
    author,
  };
}

/**
 * 判定器设置's API, checked by version like the server: a save against an
 * older version gets a 409. `saveElsewhere` is the 站长 saving in another
 * window.
 */
async function mockSettings(page: Page) {
  const values: JudgeSettingsInput = {
    enabled: true,
    networkEnabled: false,
    dailyOpenLimit: 3,
    dailyOpenLimitPlus: 30,
    dailyDeployLimit: 10,
    dailyDeployLimitPlus: 10,
    monthlyLimit: 1000,
    hooksLevel: 0,
  };
  let settings: JudgeSettings = {
    ...values,
    version: 2,
    updatedAt: Date.now() - hour,
  };
  const changes: JudgeSettingChange[] = [
    {
      id: "change-2",
      actorUserId: admin.id,
      actorDisplayName: admin.displayName,
      previousVersion: 1,
      nextVersion: 2,
      previous: { ...values, monthlyLimit: 500 },
      next: values,
      createdAt: Date.now() - hour,
    },
  ];
  const save = (next: JudgeSettingsInput, by: MockUser) => {
    changes.unshift({
      id: `change-${settings.version + 1}`,
      actorUserId: by.id,
      actorDisplayName: by.displayName,
      previousVersion: settings.version,
      nextVersion: settings.version + 1,
      previous: settings,
      next,
      createdAt: Date.now(),
    });
    settings = {
      ...next,
      version: settings.version + 1,
      updatedAt: Date.now(),
    };
  };
  const sent: (JudgeSettingsInput & { expectedVersion: number })[] = [];
  await page.route(
    (url) => url.pathname === "/api/admin/judge/settings",
    (route) => {
      if (route.request().method() !== "PUT")
        return route.fulfill({ json: { settings, recentChanges: changes } });
      const body = route.request().postDataJSON() as (typeof sent)[number];
      sent.push(body);
      if (body.expectedVersion !== settings.version)
        return route.fulfill({
          status: 409,
          json: {
            error: {
              code: "JUDGE_SETTINGS_CONFLICT",
              message:
                "保存没有完成：这里刚在别处改过。你的输入还在，确认后再保存一次。",
            },
          },
        });
      const { expectedVersion: _, ...next } = body;
      save(next, admin);
      return route.fulfill({ json: { settings } });
    },
  );
  return {
    sent,
    saveElsewhere: (patch: Partial<JudgeSettingsInput>) =>
      save({ ...settings, ...patch }, admin),
  };
}

test.describe("网站管理 · 判定器", () => {
  test.beforeEach(async ({ page }) => {
    // What a detail opened from here reads beyond its own mocks: not found,
    // never the local server, which would sign the page out.
    await page.route("**/api/admin/**", (route) =>
      route.fulfill({ status: 404, json: { error: {} } }),
    );
    await mockSession(page, admin);
    await answer(page, "judge/usage", usage);
    // 精选 and 已撤下: none, unless a test answers otherwise.
    await answer(page, "judge/curation", () => ({
      features: [],
      takenDown: [],
    }));
    // A user's 🐟额 in their detail: nothing to show.
    await page.route(
      (url) => url.pathname.startsWith("/api/admin/balance/users/"),
      (route) =>
        route.fulfill({
          json: {
            account: { availableMinor: 0, lockedMinor: 0 },
            member: null,
            apiKeys: [],
            invitedCount: 0,
            items: [],
            nextCursor: null,
          },
        }),
    );
  });

  test("用量：四个数、按用途分、30 天的柱状图和上限的虚线", async ({
    page,
  }) => {
    await mockSettings(page);
    await openApp(page, "/admin/judge");
    // Its tab sits between 🐟额 and 三方积分 (then 施工).
    const tabs = page.getByRole("navigation", { name: "管理入口" });
    await expect(tabs.getByRole("link")).toHaveText([
      "概览",
      "红包",
      "用户",
      "付款",
      "🐟额",
      "判定器",
      "三方积分",
      "施工",
      "网站设置",
      "操作记录",
    ]);
    await expect(page).toHaveTitle(/网站管理 · 判定器/);
    await expect(
      page.getByText("代码判定红包的用量、判定器广场、后端和设置。"),
    ).toBeVisible();
    // The part's name is on the control over it: its heading is for a
    // screen reader only.
    expect(
      (
        await page
          .getByRole("heading", { name: "用量", exact: true })
          .boundingBox()
      )?.width,
    ).toBeLessThanOrEqual(1);
    const section = page.locator("section").filter({
      has: page.getByRole("heading", { name: "用量", exact: true }),
    });
    await expect(section.getByText("本月1,024 份")).toBeVisible();
    await expect(section.getByText("上限 2,000 份")).toBeVisible();
    await expect(
      section.getByText("竖线是免费的 1,000 份，已经多用了 24 份。"),
    ).toBeVisible();
    const figures = section.locator("dl");
    await expect(figures).toContainText("今天3 份");
    await expect(figures).toContainText("本月估算费用约 $0.05");
    await expect(figures).toContainText("多用的 24 份 × $0.002");
    await expect(figures).toContainText(
      "领取时判定340 次超时 2 次，包括定时更新的",
    );
    await expect(figures).toContainText("部署新版本12 次");
    await expect(
      section.getByText(
        "本月还有：重新跑测试 1,205 次、超时后换一处运行 1 次。",
      ),
    ).toBeVisible();
    // None stopped on errors: nothing says so.
    await expect(
      page.getByRole("heading", { name: "出错暂停的红包" }),
    ).toHaveCount(0);

    // 30 columns, each said to a screen reader; hovering one shows its day.
    const chart = section.getByRole("figure");
    await expect(
      chart.getByRole("slider", { name: "最近 30 天，每天的用量" }),
    ).toBeVisible();
    await expect(chart.getByRole("listitem")).toHaveCount(30);
    const yesterday = Date.now() - day;
    await expect(chart.getByRole("listitem").nth(28)).toHaveText(
      `${dayLabel(yesterday)} 7 份`,
    );
    await chart.locator(`[data-day="${utcDay(yesterday)}"]`).hover();
    await expect(shown(page, `${dayLabel(yesterday)} · 7 份`)).toBeVisible();
    // 2000 份 over this month's days.
    const now = new Date();
    const monthDays = new Date(
      Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 0),
    ).getUTCDate();
    await expect(
      section.getByText(
        `本月上限平均到每天，约 ${Math.round(2000 / monthDays)} 份`,
      ),
    ).toBeVisible();
  });

  test("用量：到了本月上限，手机宽度下那句也写全", async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await mockSettings(page);
    // This month's 1024 份 are past a 1000 上限.
    await answer(page, "judge/usage", () => usage({ monthlyLimit: 1000 }));
    await openApp(page, "/admin/judge");
    const note = page.getByText(
      "到上限了，新版本暂时不能部署；已经开放的红包照常领取。",
    );
    await expect(note).toBeVisible();
    expect(
      await note.evaluate(
        (element) => element.scrollWidth <= element.clientWidth,
      ),
    ).toBe(true);
  });

  test("用量：免费的刚好用完，不写还没有用完", async ({ page }) => {
    await mockSettings(page);
    await answer(page, "judge/usage", () => {
      const now = usage();
      return { ...now, thisMonth: { ...now.thisMonth, rows: 1000 } };
    });
    await openApp(page, "/admin/judge");
    await expect(
      page.getByText("竖线是免费的 1,000 份，刚好用完。"),
    ).toBeVisible();
  });

  test("用量：上限小到每天不到 1 份，虚线那句不写约 0 份", async ({ page }) => {
    await mockSettings(page);
    await answer(page, "judge/usage", () => usage({ monthlyLimit: 10 }));
    await openApp(page, "/admin/judge");
    await expect(page.getByText("本月上限平均到每天，不到 1 份")).toBeVisible();
  });

  test("用量：上限调得比用量高得多，不画虚线，柱子照数据画", async ({
    page,
  }) => {
    await mockSettings(page);
    await answer(page, "judge/usage", () => usage({ monthlyLimit: 100_000 }));
    await openApp(page, "/admin/judge");
    const chart = page.getByRole("figure");
    await expect(chart.locator("[data-day]")).toHaveCount(30);
    await expect(page.getByText(/^本月上限平均到每天/)).toHaveCount(0);
    await expect(chart.locator(".border-dashed")).toHaveCount(0);
    // The tallest column (7 份) fills most of the chart.
    const tall = await chart
      .locator("[data-day]")
      .nth(28)
      .evaluate(
        (element) =>
          (element.firstElementChild?.getBoundingClientRect().height ?? 0) /
          element.getBoundingClientRect().height,
      );
    expect(tall).toBeGreaterThan(0.8);
  });

  test("出错暂停的红包排在最前面，点开就是它的详情；代码判定红包关着时写一句，能去设置", async ({
    page,
  }) => {
    const settings = await mockSettings(page);
    settings.saveElsewhere({ enabled: false });
    await answer(page, "activities", () => list([codeActivity()]));
    await answer(page, "judge/usage", () =>
      usage({
        paused: [
          {
            activity: { id: activityId, title: "猜数字", author },
            pausedAt: Date.now() - 3 * hour,
            claimed: 2,
            total: 10,
          },
        ],
      }),
    );
    await openApp(page, "/admin/judge");
    const headings = page.getByRole("heading", { level: 2 });
    await expect(headings).toHaveText(["出错暂停的红包", "用量", "谁在用"]);
    const row = page.getByRole("link", { name: /3 小时前暂停/ });
    await expect(row).toContainText("小明 · 领了 2/10 份");
    await expect(row).toHaveAttribute(
      "href",
      `/admin/activities?id=${activityId}`,
    );
    await expect(page.getByText("代码判定红包现在关着")).toBeVisible();
    await page.getByRole("link", { name: "去设置" }).click();
    await expect(page).toHaveURL(/\/admin\/judge\?part=settings$/);
    await expect(
      page.getByRole("switch", { name: "代码判定红包" }),
    ).toHaveAttribute("aria-checked", "false");
    await expect(page.getByText("代码判定红包现在关着")).toHaveCount(0);
  });

  test("设置里改到一半，去看用量再回来还在；没保存时页签写明，离开这一页会先问", async ({
    page,
  }) => {
    await mockSettings(page);
    await openApp(page, "/admin/judge?part=settings");
    const monthly = page.getByRole("textbox", { name: "每月判定器上限" });
    await monthly.fill("2000");
    const parts = page.getByRole("group", { name: "判定器的内容" });
    await expect(
      parts.getByRole("button", { name: "设置（没保存）" }),
    ).toBeVisible();
    await parts.getByRole("button", { name: "用量" }).click();
    await expect(page).toHaveURL(/\/admin\/judge$/);
    await expect(monthly).toBeHidden();
    await expect(
      page.getByRole("heading", { name: "用量", exact: true }),
    ).toBeVisible();
    // Another page: asked first, and staying keeps it.
    await page.getByRole("link", { name: "施工", exact: true }).click();
    await expect(
      page.getByText("判定器设置改过的内容还没保存，离开后会丢失。"),
    ).toBeVisible();
    await page.getByRole("button", { name: "继续编辑" }).click();
    await parts.getByRole("button", { name: /^设置/ }).click();
    await expect(monthly).toHaveValue("2000");
  });

  test("用量读不出来：设置照样在，开关能关；重试后用量回来", async ({
    page,
  }) => {
    const settings = await mockSettings(page);
    let failing = true;
    await page.route(
      (url) => url.pathname === "/api/admin/judge/usage",
      (route) =>
        failing
          ? route.fulfill({ status: 500, json: { error: {} } })
          : route.fallback(),
    );
    await openApp(page, "/admin/judge");
    await expect(shown(page, "用量读取失败。")).toBeVisible();
    await expect(
      page.getByRole("heading", { name: "用量", exact: true }),
    ).toHaveCount(0);

    // The switch, what holds when something goes wrong, still saves.
    const parts = page.getByRole("group", { name: "判定器的内容" });
    await parts.getByRole("button", { name: "设置" }).click();
    const toggle = page.getByRole("switch", { name: "代码判定红包" });
    await toggle.click();
    await expect(toggle).toHaveAttribute("aria-checked", "false");
    await page.getByRole("button", { name: "保存设置" }).click();
    await expect(shown(page, "已保存，马上生效")).toBeVisible();
    expect(settings.sent[0]).toMatchObject({
      expectedVersion: 2,
      enabled: false,
    });

    await parts.getByRole("button", { name: "用量" }).click();
    failing = false;
    await page.getByRole("button", { name: "重试" }).click();
    await expect(
      page.getByRole("heading", { name: "用量", exact: true }),
    ).toBeVisible();
    await expect(shown(page, "用量读取失败。")).toHaveCount(0);
  });

  test("谁在用：一行打开用户页签里他的详情，红包的打开红包页签里它的详情", async ({
    page,
  }) => {
    await mockSettings(page);
    await answer(page, "users", () => list([authorRow()]));
    await answer(page, `users/${author.id}`, () => ({
      user: {
        ...authorRow(),
        lastSeenAt: null,
        counts: {
          authoredActivities: 1,
          claims: 0,
          registrations: 0,
          merchants: 0,
          paymentTasks: 0,
        },
        amounts: { sent: "0.20", received: "0.00" },
        tips: { cards: [], received: { count: 0, amountMinor: 0 }, given: 0 },
      } satisfies AdminUserDetail,
    }));
    await answer(page, "activities", () => list([codeActivity()]));
    await answer(page, `activities/${activityId}`, () => ({
      activity: {
        ...codeActivity(),
        updatedAt: Date.now() - hour,
        deadline: null,
        endReason: null,
        drawClosedAt: null,
        drawPublishedAt: null,
        passwordCount: 0,
        code: {
          fingerprint: "a".repeat(64),
          failuresInRow: 0,
          pausedAt: null,
          stoppedAt: null,
          stoppedBy: null,
        },
        payments: {
          total: 0,
          pending: 0,
          confirmed: 0,
          attention: 0,
          failed: 0,
          unknown: 0,
        },
      } satisfies AdminActivityDetail,
    }));
    await openApp(page, "/admin/judge");

    const person = page.getByRole("link", { name: /小明.*@xiaoming/ });
    await expect(person).toContainText("部署了 4 个新版本 · 用量 6 份");
    await person.click();
    await expect(page).toHaveURL(new RegExp(`/admin/users\\?id=${author.id}$`));
    const pane = page.getByRole("complementary", { name: "详情" });
    await expect(pane.getByText("2001", { exact: true })).toBeVisible();
    await expect(
      page.getByRole("button", { name: /小明/ }).first(),
    ).toHaveAttribute("aria-current", "true");

    await page.goBack();
    const hongbao = page.getByRole("link", { name: /猜数字/ });
    await expect(hongbao).toContainText("进行中");
    await expect(hongbao).toContainText("小明 · 用量 9 份 · 判定 120 次");
    await hongbao.click();
    await expect(page).toHaveURL(
      new RegExp(`/admin/activities\\?id=${activityId}$`),
    );
    // There it can be stopped.
    await expect(pane.getByText("代码判定", { exact: true })).toBeVisible();
    await expect(pane.getByRole("button", { name: "停用" })).toBeVisible();
  });

  test("设置：提示照文档，别人先存了，改过的那一项保留，其余跟着新版本", async ({
    page,
  }) => {
    const settings = await mockSettings(page);
    await openApp(page, "/admin/judge?part=settings");
    // 最近改过, and the way to every one of them.
    await expect(
      page.getByText("每月判定器上限 500 份 → 1,000 份"),
    ).toBeVisible();
    await expect(
      page.getByRole("link", { name: "操作记录" }).last(),
    ).toHaveAttribute("href", "/admin/audit?type=judge_settings");
    await expect(
      page.getByRole("switch", { name: "代码判定红包" }),
    ).toHaveAttribute("aria-checked", "true");
    await expect(
      page.getByText("关着时不能新建、不能开放；已经开放的照常领、照常退回。"),
    ).toBeVisible();
    await expect(
      page.getByText("只算部署新版本；重新跑测试、换回部署过的版本不算"),
    ).toBeVisible();
    // PLUS deploys (2026-10-28) and opens (2026-11-07) its own number.
    await expect(
      page.getByRole("textbox", { name: "开通 PLUS 的人每天部署" }),
    ).toHaveValue("10");
    await expect(
      page.getByRole("textbox", { name: "开通 PLUS 的人每天最多开放" }),
    ).toHaveValue("30");
    await expect(
      page.getByText("开通🐟额 PLUS 的人和站长用这个数"),
    ).toHaveCount(2);
    await expect(
      page.getByText("到了上限，新版本暂时不能部署；已经开放的红包照常领取"),
    ).toBeVisible();
    const save = page.getByRole("button", { name: "保存设置" });
    await expect(save).toHaveAttribute("aria-disabled", "true");

    const monthly = page.getByRole("textbox", { name: "每月判定器上限" });
    await monthly.fill("0");
    await expect(shown(page, "请填 1–1,000,000 的整数")).toBeVisible();
    // With a separator, as the lines around it write theirs.
    await monthly.fill("2,000");
    // Saved in another window just before: 每人每天部署 becomes 20.
    settings.saveElsewhere({ dailyDeployLimit: 20 });
    await save.click();
    await expect(
      page.getByText(
        "保存没有完成：这里刚在别处改过，现在是每人每天部署 20 次。你的输入还在，确认后再保存一次。",
      ),
    ).toBeVisible();
    await expect(monthly).toHaveValue("2,000");
    await expect(
      page.getByRole("textbox", { name: "每人每天部署" }),
    ).toHaveValue("20");
    await save.click();
    await expect(shown(page, "已保存，马上生效")).toBeVisible();
    expect(settings.sent[1]).toEqual({
      expectedVersion: 3,
      enabled: true,
      networkEnabled: false,
      dailyOpenLimit: 3,
      dailyOpenLimitPlus: 30,
      dailyDeployLimit: 20,
      dailyDeployLimitPlus: 10,
      monthlyLimit: 2000,
      hooksLevel: 0,
    });
    await expect(
      page.getByText("每月判定器上限 1,000 份 → 2,000 份", { exact: true }),
    ).toBeVisible();
  });

  test("设置：代码判定联网单独一个开关，默认关，存的时候一起带上", async ({
    page,
  }) => {
    const settings = await mockSettings(page);
    await openApp(page, "/admin/judge?part=settings");
    const network = page.getByRole("switch", { name: "代码判定联网" });
    await expect(network).toHaveAttribute("aria-checked", "false");
    await expect(
      page.getByText(
        "关着时联网的判定器不能部署、不能开放；已经开放的照常领。",
      ),
    ).toBeVisible();
    await network.click();
    await page.getByRole("button", { name: "保存设置" }).click();
    await expect(shown(page, "已保存，马上生效")).toBeVisible();
    expect(settings.sent.at(-1)).toMatchObject({ networkEnabled: true });
  });

  test("设置：判定器新写法分四档，默认关；选一档写清楚谁能用，存下来记进最近改过", async ({
    page,
  }) => {
    const settings = await mockSettings(page);
    await openApp(page, "/admin/judge?part=settings");
    const levels = page.getByRole("group", { name: "判定器新写法" });
    await expect(levels.getByRole("button")).toHaveCount(4);
    await expect(levels.getByRole("button", { pressed: true })).toContainText(
      "新写法的判定器不能部署、不能开放",
    );
    await levels.getByRole("button", { name: "大家能用" }).click();
    await expect(
      shown(page, "改了 1 项：判定器新写法 关 → 大家能用"),
    ).toBeVisible();
    await page.getByRole("button", { name: "保存设置" }).click();
    await expect(shown(page, "已保存，马上生效")).toBeVisible();
    expect(settings.sent.at(-1)).toMatchObject({ hooksLevel: 2 });
    await expect(
      page.getByText("判定器新写法 关 → 大家能用", { exact: true }),
    ).toBeVisible();
  });

  test("精选：上移、下移、移出；默认自动用最新版，能固定在一版、再改回来；按编号或地址查找后选入；已撤下的能恢复", async ({
    page,
  }) => {
    await mockSettings(page);
    const GUESS = "33333333-4444-4555-8666-777777777777";
    const ANSWER = "88888888-9999-4aaa-8bbb-cccccccccccc";
    const QUIZ = "99999999-aaaa-4bbb-8ccc-dddddddddddd";
    const maker = { username: "maker", displayName: "做题家", avatarUrl: null };
    const feature = (
      judgeId: string,
      name: string,
      n: number,
      patch: Partial<AdminJudgeFeature> = {},
    ): AdminJudgeFeature => ({
      judgeId,
      name,
      author: maker,
      bySiteOwner: false,
      basedOn: null,
      n,
      pinned: false,
      newer: null,
      waiting: null,
      versions: Array.from({ length: n }, (_, index) => n - index),
      listed: true,
      ...patch,
    });
    let curation: AdminJudgeCuration = {
      features: [
        feature(GUESS, "猜数字", 3, { waiting: 4 }),
        feature(ANSWER, "答题", 1, {
          pinned: true,
          newer: 2,
          versions: [2, 1],
          bySiteOwner: true,
          basedOn: "quizzer",
        }),
      ],
      takenDown: [
        {
          judgeId: QUIZ,
          name: "抄来的",
          author: maker,
          reason: "抄袭别人的判定器",
          at: new Date(Date.now() - hour).toISOString(),
        },
      ],
    };
    const sent: { method: string; path: string; body: unknown }[] = [];
    await page.route(
      (url) =>
        url.pathname.startsWith("/api/admin/judge/features") ||
        url.pathname.startsWith("/api/admin/judges/") ||
        url.pathname === "/api/admin/judge/curation",
      (route) => {
        const request = route.request();
        const path = new URL(request.url()).pathname;
        if (request.method() === "GET")
          return route.fulfill({ json: curation });
        sent.push({
          method: request.method(),
          path,
          body: request.postData() ? request.postDataJSON() : undefined,
        });
        if (path.endsWith("/restore")) {
          curation = { ...curation, takenDown: [] };
          return route.fulfill({ json: { ok: true } });
        }
        const body = sent.at(-1)?.body as { n?: number; follow?: true };
        if (request.method() === "PUT" && (body.n || body.follow))
          curation = {
            ...curation,
            features: curation.features.map((row) =>
              !path.endsWith(row.judgeId)
                ? row
                : body.follow
                  ? {
                      ...row,
                      pinned: false,
                      n: row.newer ?? row.n,
                      newer: null,
                    }
                  : { ...row, n: body.n ?? row.n, pinned: true, waiting: null },
            ),
          };
        return route.fulfill({ json: curation });
      },
    );
    await page.route(`**/api/judges/${QUIZ}`, (route) =>
      route.fulfill({
        json: {
          judge: {
            id: QUIZ,
            name: "每日一题",
            description: "",
            author: maker,
            basedOn: null,
            featured: false,
            bySiteOwner: false,
            network: false,
            stats: { hongbao: 2, judged: 10, claimed: 4 },
            own: false,
            listed: true,
            codePublic: "always",
            version: null,
            versions: [
              { n: 2, deployedAt: new Date().toISOString(), opened: 1 },
              { n: 1, deployedAt: new Date().toISOString(), opened: 1 },
            ],
          },
        },
      }),
    );
    await openApp(page, "/admin/judge?part=square");
    const featured = page.getByRole("region", { name: "精选" });
    await expect(featured).toContainText(
      "作者用新版开放过一个红包后，这里自动换成新版；不想跟着换的，可以固定在某一版。",
    );
    // The name on a line of its own, whose it is under it.
    await expect(featured.getByText("猜数字", { exact: true })).toBeVisible();
    await expect(featured).toContainText("@maker · 第 3 版 · 自动用最新版");
    await expect(featured).toContainText(
      "作者用第 4 版开放一个红包后，这里自动换成第 4 版。",
    );
    await expect(featured).toContainText(
      "@maker · 固定在第 1 版 · 基于 @quizzer",
    );
    await expect(featured).toContainText("作者有更新的第 2 版");
    // Nowhere to move the first up or the last down: gray, not only inert.
    const nowhere = featured.locator(".btn[data-disabled]");
    await expect(nowhere).toHaveText(["上移", "下移"]);
    // 换版本 opens a row's versions, where it is now chosen; one that broke
    // goes back to the one before in a press.
    const row = (name: string) =>
      featured.getByRole("listitem").filter({ hasText: name });
    const choose = async (name: string, version: string) => {
      const change = row(name).getByRole("button", { name: "换版本" });
      await expect(change).toHaveAttribute("aria-expanded", "false");
      await change.click();
      const versions = row(name).getByRole("group", { name: "版本" });
      await versions.getByRole("button", { name: version }).click();
      // Saved: it closes, and the row says it.
      await expect(versions).toHaveCount(0);
    };
    await row("猜数字").getByRole("button", { name: "换版本" }).click();
    const versions = row("猜数字").getByRole("group", { name: "版本" });
    await expect(versions.getByRole("button")).toHaveText([
      "自动用最新版",
      "第 3 版",
      "第 2 版",
      "第 1 版",
    ]);
    await expect(
      versions.getByRole("button", { name: "自动用最新版" }),
    ).toHaveAttribute("aria-pressed", "true");
    // Where it is already: closed, nothing sent.
    await versions.getByRole("button", { name: "自动用最新版" }).click();
    await expect(versions).toHaveCount(0);
    expect(sent).toHaveLength(0);
    await choose("猜数字", "第 2 版");
    expect(sent.at(-1)).toMatchObject({
      path: `/api/admin/judge/features/${GUESS}`,
      body: { n: 2 },
    });
    await expect(row("猜数字")).toContainText("@maker · 固定在第 2 版");
    await choose("答题", "自动用最新版");
    expect(sent.at(-1)).toMatchObject({
      path: `/api/admin/judge/features/${ANSWER}`,
      body: { follow: true },
    });
    await expect(row("答题")).toContainText(
      "@maker · 第 2 版 · 自动用最新版 · 基于 @quizzer",
    );
    await expect(featured).not.toContainText("作者有更新的");
    await featured.getByRole("button", { name: "下移" }).first().click();
    await expect.poll(() => sent.at(-1)?.body).toEqual({ move: "down" });
    // Clicked twice: sent once.
    await featured.getByRole("button", { name: "移出" }).last().dblclick();
    await expect.poll(() => sent.at(-1)?.method).toBe("DELETE");
    await expect(
      featured.getByRole("button", { name: "正在保存…" }),
    ).toHaveCount(0);
    expect(sent.filter(({ method }) => method === "DELETE")).toHaveLength(1);
    await featured
      .getByRole("textbox", { name: "判定器的编号或地址" })
      .fill(`https://hb.lafi.sh/judges/${QUIZ}`);
    await featured.getByRole("button", { name: "查找" }).click();
    await expect(featured).toContainText("每日一题 · @maker");
    // On the newest by itself unless a version is picked.
    const choice = featured.getByRole("group", { name: "版本" });
    await expect(
      choice.getByRole("button", { name: "自动用最新版" }),
    ).toHaveAttribute("aria-pressed", "true");
    await featured.getByRole("button", { name: "选入" }).click();
    await expect.poll(() => sent.at(-1)?.body).toEqual({ judgeId: QUIZ });
    // In: the card closes and the box is empty for the next.
    await expect(choice).toHaveCount(0);
    await featured
      .getByRole("textbox", { name: "判定器的编号或地址" })
      .fill(QUIZ);
    await featured.getByRole("button", { name: "查找" }).click();
    await choice.getByRole("button", { name: "第 1 版" }).click();
    await featured.getByRole("button", { name: "选入" }).click();
    await expect.poll(() => sent.at(-1)?.body).toEqual({ judgeId: QUIZ, n: 1 });
    await featured
      .getByRole("textbox", { name: "判定器的编号或地址" })
      .fill("不是地址");
    await featured.getByRole("button", { name: "查找" }).click();
    await expect(featured.getByRole("alert")).toHaveText("没有这个判定器");
    const removed = page.getByRole("region", { name: "已撤下" });
    await expect(removed).toContainText("抄来的 · @maker");
    await expect(removed).toContainText("原因：抄袭别人的判定器");
    await removed.getByRole("button", { name: "恢复" }).click();
    const restore = page.getByRole("dialog", { name: "恢复到判定器广场？" });
    await expect(restore).toContainText(
      "新的红包又能选它，已经选进草稿的也能开放。",
    );
    await restore.getByRole("button", { name: "恢复" }).click();
    await expect(restore).toBeHidden();
    expect(sent.at(-1)?.path).toBe(`/api/admin/judges/${QUIZ}/restore`);
    await expect(page.getByRole("region", { name: "已撤下" })).toHaveCount(0);
  });

  test("精选：选入自己的判定器时，不列测试没过和撤回的版本", async ({
    page,
  }) => {
    await mockSettings(page);
    const id = "0c2a7e66-6f0f-4c80-9f8a-6f6f8a0b1c2d";
    const at = new Date().toISOString();
    const version = (
      n: number,
      passed: boolean,
      withdrawnAt: string | null,
    ) => ({
      n,
      fingerprint: "a".repeat(64),
      deployedAt: at,
      checkedAt: at,
      protocol: JUDGE_OLDEST_PROTOCOL,
      testsDigest: "b".repeat(64),
      passed,
      network: null,
      declarations: null,
      opened: 0,
      withdrawnAt,
    });
    let versions = [
      version(4, true, at),
      version(3, true, null),
      version(2, false, null),
      version(1, true, null),
    ];
    await answer(page, "judge/curation", () => ({
      features: [],
      takenDown: [],
    }));
    await page.route(`**/api/judges/${id}`, (route) =>
      route.fulfill({
        json: {
          judge: {
            id,
            name: "答题",
            description: "",
            author: { username: "admin", displayName: null, avatarUrl: null },
            basedOn: null,
            featured: false,
            bySiteOwner: true,
            network: false,
            stats: { hongbao: 0, judged: 0, claimed: 0 },
            own: true,
            listed: true,
            codePublic: "always",
            version: null,
            versions: [],
          },
        },
      }),
    );
    await page.route(`**/api/me/judges/${id}`, (route) =>
      route.fulfill({ json: { judge: { id, versions } } }),
    );
    await openApp(page, "/admin/judge?part=square");
    const featured = page.getByRole("region", { name: "精选" });
    await featured
      .getByRole("textbox", { name: "判定器的编号或地址" })
      .fill(id);
    await featured.getByRole("button", { name: "查找" }).click();
    const choice = featured.getByRole("group", { name: "版本" });
    await expect(choice.getByRole("button")).toHaveText([
      "自动用最新版",
      "第 3 版",
      "第 1 版",
    ]);
    // With none left, it says so instead of a button nobody can press.
    versions = [version(4, true, at)];
    await featured.getByRole("button", { name: "查找" }).click();
    await expect(featured).toContainText("没有能选入的版本");
    await expect(featured.getByRole("button", { name: "选入" })).toHaveCount(0);
  });

  /** 判定器广场 with two chosen and two taken down. */
  function twoAndTwo(): AdminJudgeCuration {
    const maker = { username: "maker", displayName: "做题家", avatarUrl: null };
    const feature = (judgeId: string, name: string): AdminJudgeFeature => ({
      judgeId,
      name,
      author: maker,
      bySiteOwner: false,
      basedOn: null,
      n: 1,
      pinned: false,
      newer: null,
      waiting: null,
      versions: [1],
      listed: true,
    });
    const removed = (judgeId: string, name: string) => ({
      judgeId,
      name,
      author: maker,
      reason: "抄袭别人的判定器",
      at: new Date(Date.now() - hour).toISOString(),
    });
    return {
      features: [feature("one", "猜数字"), feature("two", "答题")],
      takenDown: [removed("three", "抄来的"), removed("four", "也是抄的")],
    };
  }

  test("判定器广场：刷新还没读完就移出，晚到的旧列表不把它放回来", async ({
    page,
  }) => {
    await mockSettings(page);
    const before = twoAndTwo();
    let holding = false;
    const late: (() => void)[] = [];
    await page.route("**/api/admin/judge/curation", async (route) => {
      // 刷新's read, taken before the change, comes back after it.
      if (holding) await new Promise<void>((resolve) => late.push(resolve));
      return route.fulfill({ json: before }).catch(() => {});
    });
    await page.route("**/api/admin/judge/features/**", (route) =>
      route.fulfill({
        json: { ...before, features: before.features.slice(1) },
      }),
    );
    await openApp(page, "/admin/judge?part=square");
    const out = page
      .getByRole("region", { name: "精选" })
      .getByRole("button", { name: "移出" });
    await expect(out).toHaveCount(2);
    holding = true;
    await page.getByRole("button", { name: "刷新" }).click();
    await expect.poll(() => late.length).toBe(1);
    await out.first().click();
    await expect(out).toHaveCount(1);
    for (const answered of late) answered();
    await page.waitForTimeout(500);
    await expect(out).toHaveCount(1);
  });

  test("判定器广场：恢复失败写在弹窗里，下一次打开不留着", async ({ page }) => {
    await mockSettings(page);
    await answer(page, "judge/curation", twoAndTwo);
    await page.route("**/api/admin/judges/*/restore", (route) =>
      route.fulfill({ status: 500, json: { error: {} } }),
    );
    await openApp(page, "/admin/judge?part=square");
    const removed = page.getByRole("region", { name: "已撤下" });
    const restore = page.getByRole("dialog", { name: "恢复到判定器广场？" });
    await removed.getByRole("button", { name: "恢复" }).first().click();
    await restore.getByRole("button", { name: "恢复" }).click();
    await expect(restore.getByRole("alert")).toContainText("保存没有完成");
    await restore.getByRole("button", { name: "返回" }).click();
    await expect(restore).toHaveCount(0);
    await removed.getByRole("button", { name: "恢复" }).last().click();
    await expect(restore).toBeVisible();
    await expect(restore.getByRole("alert")).toHaveCount(0);
  });

  /** 后端's API: 停用 moves a site to 已停用, 恢复 takes it off. */
  async function mockBackends(page: Page) {
    const game = {
      origin: "https://game.example.com",
      pushes: true,
      hongbao: 3,
      judges: [
        { id: "one", name: "矿洞夺宝" },
        { id: "two", name: "抢地盘" },
      ],
      judgeCount: 4,
    };
    let answered: AdminJudgeBackends = {
      readAt: Date.now(),
      inUse: [
        game,
        {
          origin: "https://quiz.example.com",
          pushes: false,
          hongbao: 1,
          judges: [{ id: "three", name: "答题" }],
          judgeCount: 1,
          keysReplacedAt: Date.now() - 60_000,
        },
      ],
      stopped: [],
    };
    const sent: { path: string; body: unknown }[] = [];
    await page.route("**/api/admin/judge/backends**", (route) => {
      const { pathname } = new URL(route.request().url());
      if (route.request().method() === "POST") {
        const body = route.request().postDataJSON();
        sent.push({ path: pathname.slice("/api/admin".length), body });
        const [stop] = answered.stopped;
        answered = pathname.endsWith("/lift")
          ? { ...answered, inUse: [game, ...answered.inUse], stopped: [] }
          : pathname.endsWith("/stop-hongbao") && stop
            ? {
                ...answered,
                stopped: [{ ...stop, hongbaoStoppedAt: Date.now() }],
              }
            : {
                ...answered,
                inUse: answered.inUse.filter(
                  ({ origin }) => origin !== body.origin,
                ),
                stopped: [
                  {
                    id: "stop-1",
                    origin: body.origin,
                    reason: body.reason,
                    stoppedAt: Date.now(),
                    hongbaoStoppedAt: body.hongbao ? Date.now() : null,
                    hongbao: 3,
                  },
                ],
              };
      }
      return route.fulfill({ json: answered });
    });
    return sent;
  }

  test("后端：停用要写原因，可以连用到它的红包一起停；停用后能再停红包、能恢复", async ({
    page,
  }) => {
    await mockSettings(page);
    const sent = await mockBackends(page);
    await openApp(page, "/admin/judge");
    await page.getByRole("button", { name: "后端", exact: true }).click();
    await expect(page).toHaveURL(/part=backends/);
    const used = page.getByRole("region", { name: "正在用的后端" });
    await expect(used.getByRole("listitem")).toHaveText([
      /https:\/\/game\.example\.com3 个红包 · 矿洞夺宝、抢地盘 等 4 个判定器 · 会把结果推送过来/,
      /https:\/\/quiz\.example\.com1 个红包 · 答题它的公钥 .+ 全部换过，可能换了主人，或者有人在冒充它。停用/,
    ]);
    await shot(page, "admin-backends");
    await used
      .getByRole("button", { name: "停用 https://game.example.com" })
      .click();
    const dialog = page.getByRole("dialog", { name: "停用这个后端？" });
    await expect(dialog).toContainText("https://game.example.com");
    // Not without why.
    await dialog.getByRole("button", { name: "停用", exact: true }).click();
    await expect(dialog).toContainText("请写原因");
    expect(sent).toEqual([]);
    await dialog.getByRole("textbox", { name: "原因" }).fill("乱改结果");
    await shot(page, "admin-backends-stop");
    const too = dialog.getByRole("switch", {
      name: "把用到它的 3 个红包也停用",
    });
    await expect(too).not.toBeChecked();
    await expect(dialog).toContainText("正在进行的 3 个红包不会结束。");
    // For good: said once it is on, and on the button.
    const forGood = dialog.getByText("停用后不能恢复，恢复后端也不行。");
    await expect(forGood).toHaveCount(0);
    await too.click();
    await expect(forGood).toBeVisible();
    await expect(
      dialog.getByRole("button", { name: "停用后端和 3 个红包" }),
    ).toBeVisible();
    await page.waitForTimeout(400);
    await shot(page, "admin-backends-stop-all");
    await too.click();
    await expect(forGood).toHaveCount(0);
    await dialog.getByRole("button", { name: "停用", exact: true }).click();
    await expect(dialog).toHaveCount(0);
    expect(sent.pop()).toEqual({
      path: "/judge/backends",
      body: {
        origin: "https://game.example.com",
        reason: "乱改结果",
        hongbao: false,
      },
    });
    await expect(used.getByRole("listitem")).toHaveCount(1);
    const stopped = page.getByRole("region", { name: "已停用" });
    await expect(stopped).toContainText("停用，原因：乱改结果");
    await expect(stopped).toContainText("还有 3 个进行中的红包用到它");
    await shot(page, "admin-backends-stopped");
    // The 红包 later on: asked again, and then only 恢复 is left.
    await stopped
      .getByRole("button", {
        name: "把用到 https://game.example.com 的红包也停用",
      })
      .click();
    const those = page.getByRole("dialog", {
      name: "把用到它的 3 个红包也停用？",
    });
    await those.getByRole("button", { name: "停用", exact: true }).click();
    await expect(those).toHaveCount(0);
    expect(sent.pop()?.path).toBe("/judge/backends/stop-1/stop-hongbao");
    await expect(stopped).toContainText("用到它的红包正在停用，还剩 3 个");
    await expect(stopped.getByRole("button")).toHaveCount(1);
    await stopped
      .getByRole("button", { name: "恢复 https://game.example.com" })
      .click();
    const lift = page.getByRole("dialog", { name: "恢复这个后端？" });
    await lift.getByRole("button", { name: "恢复", exact: true }).click();
    await expect(lift).toHaveCount(0);
    expect(sent.pop()?.path).toBe("/judge/backends/stop-1/lift");
    await expect(stopped).toHaveCount(0);
    await expect(used.getByRole("listitem")).toHaveCount(2);
  });

  test("后端：没有红包用到的，填网址也能先停用；网址写错当场说", async ({
    page,
  }) => {
    await mockSettings(page);
    const sent = await mockBackends(page);
    await openApp(page, "/admin/judge?part=backends");
    const used = page.getByRole("region", { name: "正在用的后端" });
    const address = used.getByRole("textbox", { name: "停用别的后端" });
    await address.fill("game.example.com");
    await address.press("Enter");
    await expect(used).toContainText("要写 https:// 开头的网址");
    // One in use, by an address of its own: its 红包 can go with it.
    await address.fill("https://game.example.com/api/run");
    await address.press("Enter");
    const dialog = page.getByRole("dialog", { name: "停用这个后端？" });
    await expect(dialog.getByRole("switch")).toHaveCount(1);
    await dialog.getByRole("button", { name: "返回" }).click();
    await expect(dialog).toHaveCount(0);
    await address.fill("https://bad.example.com");
    await address.press("Enter");
    await expect(dialog).toContainText("https://bad.example.com");
    await expect(dialog.getByRole("switch")).toHaveCount(0);
    await dialog.getByRole("textbox", { name: "原因" }).fill("冒充别的游戏");
    await dialog.getByRole("textbox", { name: "原因" }).press("Enter");
    await expect(dialog).toHaveCount(0);
    expect(sent).toEqual([
      {
        path: "/judge/backends",
        body: {
          origin: "https://bad.example.com",
          reason: "冒充别的游戏",
          hongbao: false,
        },
      },
    ]);
  });
});
