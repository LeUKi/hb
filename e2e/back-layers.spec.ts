import { expect, type Page, test } from "@playwright/test";
import {
  type AdminUserDetail,
  type AdminUserListItem,
  emptyActivityInput,
  encodeActivityEmoji,
  type LimitedShareQuota,
  type ManagedActivity,
  type RoadmapItem,
  startOfBeijingWeek,
} from "../packages/contracts/src";
import {
  activity,
  activityDetail,
  activityId,
  admin,
  answer,
  author,
  hour,
  list,
  mockAdminBasics,
  payment,
  paymentDetail,
  recipientId,
  user,
} from "./support/admin";
import {
  csrfToken,
  expectPath,
  mockSession,
  openApp,
  stubLogin,
  viewer,
} from "./support/app";

// On a phone back closes the open dialog on top, one at a time, and only
// then leaves the page; anywhere else nothing changed (docs/redesign/
// 07-pages.md §1, apps/web/src/lib/back-layers.ts). Playwright's goBack is
// the browser's own step back, not a phone's gesture.

const phone = { width: 390, height: 844 };

/** From /help to the page as a link goes there: back leaves for /help. */
async function arrive(page: Page, path: string) {
  await openApp(page, "/help");
  await page.evaluate((to) => {
    document.querySelector("main > .view-scroll")?.setAttribute("data-old", "");
    const { __TSR_index: index } = history.state as { __TSR_index: number };
    // The key a page's place is kept by, as every entry of the router's has.
    history.pushState(
      { __TSR_index: index + 1, key: "arrived", __TSR_key: "arrived" },
      "",
      to,
    );
  }, path);
  // Faded out: what is measured below is the page's.
  await expect(page.locator("[data-old]")).toHaveCount(0);
}
const left = (page: Page) => expectPath(page, "/help");

/**
 * The entry shown is `count` dialogs over the page's own: they get theirs a
 * moment after they open, and give it back a moment after they close.
 */
const layers = (page: Page, count: number) =>
  expect
    .poll(() =>
      page.evaluate(() => (history.state as { layer?: number })?.layer ?? 0),
    )
    .toBe(count);
const entryIndex = (page: Page) =>
  page.evaluate(() => (history.state as { __TSR_index: number }).__TSR_index);
const scrolled = (page: Page) =>
  page.evaluate(() =>
    Math.round(document.querySelector("main > .view-scroll")?.scrollTop ?? -1),
  );
const scrollTo = (page: Page, top: number) =>
  page.evaluate((to) => {
    const scroller = document.querySelector("main > .view-scroll");
    // As the reader does it, so the page takes it for theirs.
    scroller?.dispatchEvent(new WheelEvent("wheel", { bubbles: true }));
    scroller?.scrollTo({ top: to });
  }, top);

const detailOf = (item: AdminUserListItem): AdminUserDetail => ({
  ...item,
  counts: {
    authoredActivities: 0,
    claims: 3,
    registrations: 1,
    merchants: 0,
    paymentTasks: 2,
  },
  lastSeenAt: Date.now() - hour,
  amounts: { sent: "0.00", received: "1.50" },
  tips: { cards: [], received: { count: 0, amountMinor: 0 }, given: 0 },
});

/** 用户, 小满 halfway down the list. */
async function mockUsers(page: Page) {
  await mockSession(page, admin);
  const people = [
    ...Array.from({ length: 12 }, (_, index) =>
      user(`u-${index}`, `甲${index}`),
    ),
    user(recipientId, "小满"),
    ...Array.from({ length: 11 }, (_, index) =>
      user(`w-${index}`, `乙${index}`),
    ),
    user(author.id, author.displayName),
  ];
  const queries = await answer(page, "users", () => list(people));
  for (const person of people)
    await answer(page, `users/${person.id}`, () => ({
      user: detailOf(person),
    }));
  await answer(page, `users/${recipientId}/tokens`, () => ({ tokens: [] }));
  return queries;
}
const userRow = (page: Page) => page.getByRole("button", { name: /小满 @/ });
const userDialog = (page: Page) =>
  page.getByRole("dialog", { name: "用户详情" });

const BUILDING = "11111111-1111-4111-8111-111111111111";
const HOT = "33333333-3333-4333-8333-333333333333";
const MADE = "66666666-6666-4666-8666-666666666666";

const wish = (
  over: Partial<RoadmapItem> & { id: string; title: string },
): RoadmapItem & { authorId: string } => ({
  status: "request",
  detail: "",
  author: { username: "xiaoming", displayName: "小明", avatarUrl: null },
  byOwner: false,
  votes: 3,
  voted: false,
  mine: false,
  createdAt: new Date(Date.now() - 72 * hour).toISOString(),
  startedAt: null,
  doneAt: null,
  reason: null,
  note: null,
  authorId: "asker-1",
  ...over,
});

/**
 * 施工: one in 功能请求, one in 施工中, and what 新建 adds there; 不做 is the
 * one move.
 */
async function mockWishes(page: Page) {
  await mockSession(page, admin);
  const rows = [
    wish({ id: HOT, title: "深色模式" }),
    wish({ id: BUILDING, title: "判定记录", status: "building" }),
  ];
  await page.route("**/api/admin/roadmap**", (route) => {
    const request = route.request();
    const url = new URL(request.url());
    const found = rows.find((row) => url.pathname.endsWith(row.id));
    if (request.method() === "POST" && found) {
      found.status = "declined";
      return route.fulfill({ json: { item: found } });
    }
    if (request.method() === "POST") {
      const { title } = request.postDataJSON() as { title: string };
      const made = wish({ id: MADE, title, status: "building", byOwner: true });
      rows.unshift(made);
      return route.fulfill({ status: 201, json: { item: made } });
    }
    if (url.pathname.endsWith("/similar"))
      return route.fulfill({ json: { items: [], nextCursor: null } });
    const of = (status: string) => rows.filter((row) => row.status === status);
    if (url.pathname === "/api/admin/roadmap")
      return route.fulfill({
        json: {
          items: of(url.searchParams.get("status") ?? ""),
          nextCursor: null,
          counts: {
            request: of("request").length,
            building: of("building").length,
            done: 0,
            declined: of("declined").length,
          },
        },
      });
    return found
      ? route.fulfill({ json: { item: found, notes: [] } })
      : route.fulfill({ status: 404, json: { error: {} } });
  });
}
/** The site's own 施工 page: one in 功能请求, one in 已完成. */
async function mockRoadmap(page: Page) {
  const hot = wish({ id: HOT, title: "深色模式" });
  const done = wish({ id: BUILDING, title: "定时开放", status: "done" });
  await page.route("**/api/roadmap**", (route) => {
    const { pathname, searchParams } = new URL(route.request().url());
    const found = [hot, done].find((item) => pathname.endsWith(item.id));
    return route.fulfill({
      json: found
        ? { item: found, notes: [] }
        : pathname === "/api/roadmap"
          ? { building: [], counts: { request: 1, done: 1, declined: 0 } }
          : {
              items: [hot, done].filter(
                (item) => item.status === searchParams.get("status"),
              ),
              nextCursor: null,
            },
    });
  });
}
const wishRow = (page: Page, title: string) =>
  page.getByRole("button", { name: new RegExp(title) });
const wishDialog = (page: Page) =>
  page.getByRole("dialog", { name: "需求详情" });

const party = (username: string, displayName: string) => ({
  userId: username,
  username,
  displayName,
  avatarUrl: null,
});
/** One 转账, as 网站管理's list of them has it. */
const sentFish = {
  id: "77777777-7777-4777-8777-777777777777",
  from: party("linjian", "林间"),
  to: party("xiaoman", "小满"),
  fromUserId: author.id,
  toUserId: recipientId,
  destination: "balance",
  amountMinor: 200,
  remark: "",
  apiKeyName: null,
  outTransferNo: null,
  status: "sent",
  withdrawalId: null,
  createdAt: Date.now() - hour,
};

const points = {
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
  reviewedAt: Date.now() - 24 * hour,
  reviewNote: null,
  onlineAt: Date.now() - 24 * hour,
  pausedBy: null,
  pausedAt: null,
  pauseReason: null,
  retiredAt: null,
  breakerUntil: null,
  version: 3,
  createdAt: Date.now() - 48 * hour,
  updatedAt: Date.now() - hour,
  ownerId: "owner-1",
  ownerUsername: "stars_owner",
  missedInRow: 0,
  today: { calls: {}, total: 0, answeredRate: null, averageMs: null },
  openHongbao: 2,
  unseenChanges: 0,
  attention: 0,
  week: {
    confirmed: 30,
    noRecipient: 0,
    notAllowed: 0,
    otherFailed: 0,
    waiting: 0,
  },
  day: {
    confirmed: 5,
    noRecipient: 0,
    notAllowed: 0,
    otherFailed: 0,
    waiting: 0,
  },
  failing: false,
};

const noMerchants = {
  items: [],
  nextCursor: null,
  currentMerchantId: null,
  canCreate: true,
  canSimulate: false,
};
/** What 发红包 and 编辑 read of the sender: no merchant, no 🐟额. */
async function mockSender(page: Page) {
  await mockSession(page, viewer);
  await page.route("**/api/me/merchants", (route) =>
    route.fulfill({ json: noMerchants }),
  );
  await page.route("**/api/me/balance/hongbao", (route) =>
    route.fulfill({
      json: { enabled: false, available: false, availableMinor: 0 },
    }),
  );
}

const token = (id: string, name: string) => ({
  id,
  name,
  lastFour: `${id}abc`.slice(0, 4),
  status: "active",
  createdAt: Date.now() - 48 * hour,
  expiresAt: null,
  lastUsedAt: null,
  revokedAt: null,
  revokeReason: null,
  useCount: 0,
  places: [],
});

/** 账号资料 with two 个人令牌, whose rows and 新建 open page dialogs. */
async function mockMe(page: Page) {
  await mockSession(page, viewer);
  const answers: Record<string, unknown> = {
    "": { user: { ...viewer, email: "viewer@example.test" }, csrfToken },
    "history-summary": {
      initiatedCount: 12,
      participatedCount: 48,
      sentAmount: "860.00",
      receivedAmount: "73.50",
    },
    activities: {
      items: [],
      nextCursor: null,
      total: 0,
      statusCounts: { all: 0, draft: 0, active: 0, ended: 0, archived: 0 },
    },
    "share-quota": { quota: { limited: false } },
    merchants: noMerchants,
    tips: {
      cards: [],
      used: 0,
      limit: 3,
      enabled: false,
      plus: {},
      palettes: [],
      receiving: { available: true },
    },
    "rank-visibility": { sent: true, received: false },
    "personal-tokens": {
      items: [token("t1", "脚本"), token("t2", "手表")],
      max: 10,
    },
    "points-keys": { items: [] },
  };
  await page.route(
    (url) => /^\/api\/me(\/|$)/.test(url.pathname),
    (route) => {
      const answer = answers[new URL(route.request().url()).pathname.slice(8)];
      return answer
        ? route.fulfill({ json: answer })
        : route.fulfill({ status: 503, json: { error: {} } });
    },
  );
}
const tokenRow = (page: Page, name: string) =>
  page.getByRole("button", { name: new RegExp(`^${name}`) });
const tokenDialog = (page: Page, name: string) =>
  page.getByRole("dialog", { name });
const newToken = (page: Page) =>
  page.getByRole("dialog", { name: "新建个人令牌" });

const draftId = "dddddddd-1111-4222-8333-444444444444";
const draftPath = `/🧧/${encodeActivityEmoji(draftId)}/📝`;

/** One's own draft on its 编辑 page, till it is deleted. */
async function mockDraft(page: Page) {
  await mockSender(page);
  const now = new Date().toISOString();
  const draft: ManagedActivity = {
    id: draftId,
    title: "周末红包",
    rewardType: "ldc",
    participationMode: "password",
    forceDedicated: false,
    status: "draft",
    version: 1,
    createdAt: now,
    openedAt: null,
    deadlineAt: null,
    topicUrl: null,
    totalCount: 3,
    claimedCount: 0,
    author: {
      id: viewer.id,
      username: viewer.username,
      displayName: viewer.displayName,
      avatarUrl: null,
    },
    config: {
      ...emptyActivityInput(),
      title: "周末红包",
      merchantId: "cccccccc-1111-4222-8333-444444444444",
      passwords: ["表单口令2026"],
      money: { mode: "fixed", totalAmount: "0.30", count: 3 },
    },
  };
  let deleted = false;
  await page.route(`**/api/activities/${draftId}`, (route) =>
    route.fulfill({
      json: {
        activity: {
          id: draftId,
          title: draft.title,
          rewardType: "ldc",
          participationMode: "password",
          status: "draft",
          author: draft.author,
          forceDedicated: false,
          topicUrl: null,
          openedAt: null,
          deadlineAt: null,
          quantity: { mode: "exact", total: 3, claimed: 0, remaining: 3 },
          beforeInfo: "",
        },
      },
    }),
  );
  await page.route(`**/api/me/activities/${draftId}`, (route) => {
    if (route.request().method() === "DELETE") {
      deleted = true;
      return route.fulfill({ json: { id: draftId } });
    }
    return deleted
      ? route.fulfill({
          status: 404,
          json: { error: { code: "NOT_FOUND", message: "未找到" } },
        })
      : route.fulfill({ json: { activity: draft } });
  });
}

test.describe("手机上的返回：网站管理的详情", () => {
  test.use({ viewport: phone });
  test.beforeEach(({ page }) => mockAdminBasics(page));

  test("点开一行，返回关掉详情、回到列表原来的位置，再返回才离开", async ({
    page,
  }) => {
    await mockUsers(page);
    await arrive(page, "/admin/users");
    await expect(userRow(page)).toBeVisible();
    await scrollTo(page, 500);
    const before = await scrolled(page);
    expect(before).toBeGreaterThan(200);
    // Two presses in one moment: one step.
    await userRow(page).evaluate((row: HTMLElement) => {
      row.click();
      row.click();
    });
    await expect(userDialog(page)).toBeVisible();
    await expect(page).toHaveURL(new RegExp(`id=${recipientId}`));
    await page.goBack();
    await expect(userDialog(page)).toHaveCount(0);
    await expect(page).toHaveURL(/\/admin\/users$/);
    expect(await scrolled(page)).toBe(before);
    await page.goBack();
    await left(page);
  });

  test("在详情里换过页签，按 × 回到列表，返回一次就离开", async ({ page }) => {
    await mockUsers(page);
    await arrive(page, "/admin/users");
    await userRow(page).click();
    await userDialog(page)
      .getByRole("button", { name: "令牌", exact: true })
      .click();
    await expect(page).toHaveURL(/part=tokens/);
    await userDialog(page).getByRole("button", { name: "关闭" }).click();
    await expect(userDialog(page)).toHaveCount(0);
    await expect(page).toHaveURL(/\/admin\/users$/);
    await page.goBack();
    await left(page);
  });

  test("链接直接打开的详情：× 留在列表上；从详情去了别处，返回详情还在", async ({
    page,
  }) => {
    await mockUsers(page);
    await answer(page, "payments", () => list([payment()]));
    await answer(page, `users/${recipientId}/joined`, () => list([]));
    await arrive(page, `/admin/users?id=${recipientId}&part=joined`);
    await userDialog(page)
      .getByRole("link", { name: /收到的付款/ })
      .click();
    await expect(page).toHaveURL(/\/admin\/payments\?recipient=/);
    await page.goBack();
    await expect(userDialog(page)).toBeVisible();
    await userDialog(page).getByRole("button", { name: "关闭" }).click();
    await expect(userDialog(page)).toHaveCount(0);
    await expect(page).toHaveURL(/\/admin\/users\?part=joined$/);
    await page.goBack();
    await left(page);
  });

  test("红包详情里开名单：返回一次关名单，再一次关详情，再一次才离开", async ({
    page,
  }) => {
    await mockSession(page, admin);
    const item = activity(activityId, "周末红包");
    await answer(page, "activities", () => list([item]));
    await answer(page, `activities/${activityId}`, () => ({
      activity: activityDetail(item),
    }));
    await arrive(page, "/admin/activities");
    await page.getByRole("button", { name: /周末红包/ }).click();
    const detail = page.getByRole("dialog", { name: "红包详情" });
    await detail.getByRole("button", { name: "名单" }).click();
    const roster = page.getByRole("dialog", { name: /领取名单/ });
    await expect(roster).toBeVisible();
    await page.goBack();
    await expect(roster).toHaveCount(0);
    await expect(detail).toBeVisible();
    await page.goBack();
    await expect(detail).toHaveCount(0);
    await expect(page).toHaveURL(/\/admin\/activities$/);
    await page.goBack();
    await left(page);
  });

  test("三方积分：点开一种，返回关掉，再返回离开", async ({ page }) => {
    await mockSession(page, admin);
    await page.route("**/api/admin/points", (route) =>
      route.fulfill({
        json: {
          settings: { enabled: true, version: 1, updatedAt: Date.now() },
          systems: [points],
        },
      }),
    );
    await arrive(page, "/admin/points");
    await page.getByRole("button", { name: /星星乐园/ }).click();
    const detail = page.getByRole("dialog", { name: "积分详情" });
    await expect(detail).toBeVisible();
    await expect(page).toHaveURL(new RegExp(`id=${points.id}`));
    await page.goBack();
    await expect(detail).toHaveCount(0);
    await expect(page).toHaveURL(/\/admin\/points$/);
    await page.goBack();
    await left(page);
  });

  test("施工：换一段照常；点开一个，返回关掉；上面问着的那一句先关", async ({
    page,
  }) => {
    await mockWishes(page);
    await arrive(page, "/admin/roadmap");
    await expect(wishRow(page, "深色模式")).toBeVisible();
    await page.getByRole("button", { name: /^施工中/ }).click();
    await expect(page).toHaveURL(/\/admin\/roadmap\?status=building$/);
    await expect(wishRow(page, "判定记录")).toBeVisible();
    await page.getByRole("button", { name: /^功能请求/ }).click();
    await expect(page).toHaveURL(/\/admin\/roadmap$/);
    await wishRow(page, "深色模式").click();
    await wishDialog(page).getByRole("button", { name: "不做" }).click();
    const ask = page.getByRole("dialog", { name: "不做「深色模式」？" });
    await expect(ask).toBeVisible();
    await layers(page, 1);
    await page.goBack();
    await expect(ask).toHaveCount(0);
    await expect(wishDialog(page)).toBeVisible();
    await page.goBack();
    await expect(wishDialog(page)).toHaveCount(0);
    await expect(page).toHaveURL(/\/admin\/roadmap$/);
    await page.goBack();
    await left(page);
  });

  for (const way of ["×", "返回"])
    test(`施工：新建到施工中，按${way}关掉它，还在施工中，新的那一个在列表里`, async ({
      page,
    }) => {
      await mockWishes(page);
      await arrive(page, "/admin/roadmap");
      await page.getByRole("button", { name: "新建" }).click();
      const create = page.getByRole("dialog", { name: "新建" });
      await layers(page, 1);
      await create.getByLabel("标题").fill("施工页");
      await create.getByRole("button", { name: "新建" }).click();
      await expect(create).toHaveCount(0);
      await expect(wishDialog(page)).toContainText("施工页");
      await expect(page).toHaveURL(new RegExp(`id=${MADE}`));
      await layers(page, 0);
      if (way === "×")
        await wishDialog(page).getByRole("button", { name: "关闭" }).click();
      else await page.goBack();
      await expect(wishDialog(page)).toHaveCount(0);
      await expect(page).toHaveURL(/\/admin\/roadmap\?status=building$/);
      await expect(wishRow(page, "施工页")).toBeVisible();
      await page.goBack();
      await left(page);
    });

  test("施工：去“不做”里看以后按 × 关掉，留在不做那一段", async ({ page }) => {
    await mockWishes(page);
    await arrive(page, "/admin/roadmap");
    await wishRow(page, "深色模式").click();
    await wishDialog(page).getByRole("button", { name: "不做" }).click();
    const ask = page.getByRole("dialog", { name: "不做「深色模式」？" });
    await ask.getByLabel("原因").fill("先把亮色做好");
    await ask.getByRole("button", { name: "不做" }).click();
    await expect(ask).toHaveCount(0);
    await layers(page, 0);
    await wishDialog(page)
      .getByRole("button", { name: "去“不做”里看" })
      .click();
    await expect(page).toHaveURL(/status=declined/);
    await wishDialog(page).getByRole("button", { name: "关闭" }).click();
    await expect(wishDialog(page)).toHaveCount(0);
    await expect(page).toHaveURL(/\/admin\/roadmap\?status=declined$/);
    await expect(wishRow(page, "深色模式")).toBeVisible();
    // The list it was opened from, then away.
    await page.goBack();
    await expect(page).toHaveURL(/\/admin\/roadmap$/);
    await page.goBack();
    await left(page);
  });

  const lists = [
    {
      name: "用户",
      path: "/admin/users",
      box: "搜索用户",
      typed: "小满",
      mock: mockUsers,
      row: userRow,
    },
    {
      name: "付款",
      path: "/admin/payments",
      box: "搜索付款",
      typed: "xiaoman",
      mock: async (page: Page) => {
        await mockSession(page, admin);
        await answer(page, "payments", () => list([payment()]));
        await answer(page, `payments/${payment().id}`, paymentDetail);
      },
      row: (page: Page) => page.getByRole("button", { name: /小满/ }),
    },
    {
      name: "施工",
      path: "/admin/roadmap",
      box: "搜索需求",
      typed: "深色",
      mock: mockWishes,
      row: (page: Page) => wishRow(page, "深色模式"),
    },
    {
      name: "🐟额的转账",
      path: "/admin/balance?status=transfers",
      box: "搜索转账",
      typed: "xiaoman",
      mock: async (page: Page) => {
        await mockSession(page, admin);
        const none = { count: 0, minor: 0 };
        const waiting = {
          attention: { topups: 0, withdrawals: 0 },
          sending: none,
          paying: none,
        };
        await answer(page, "balance/waiting", () => waiting);
        await answer(page, "balance/overview", () => ({
          heldMinor: 0,
          availableMinor: 0,
          hongbaoMinor: 0,
          ownerMinor: 0,
          negative: none,
          recentTopupMinor: 0,
          platformApp: null,
          ...waiting,
        }));
        await answer(page, "balance/transfers", () => list([sentFish]));
      },
      row: (page: Page) => page.getByRole("button", { name: /@xiaoman/ }),
    },
  ];
  for (const { name, path, box, typed, mock, row } of lists)
    test(`${name}：刚打完字就点开一行，关掉以后搜索还在，返回一次就离开`, async ({
      page,
    }) => {
      await mock(page);
      await arrive(page, path);
      await expect(row(page)).toBeVisible();
      const search = page.getByRole("searchbox", { name: box });
      // One frame between the last key and the press: typing has not paused.
      const field = await search.elementHandle();
      await row(page).evaluate(
        async (button: HTMLElement, { input, text }) => {
          const set = Object.getOwnPropertyDescriptor(
            HTMLInputElement.prototype,
            "value",
          )?.set;
          set?.call(input, text);
          input?.dispatchEvent(new Event("input", { bubbles: true }));
          await new Promise((resolve) => requestAnimationFrame(resolve));
          button.click();
        },
        { input: field, text: typed },
      );
      const detail = page.getByRole("dialog", { name: /详情$/ });
      const searched = () => new URL(page.url()).searchParams.get("q");
      await expect(detail).toBeVisible();
      // Past the pause: nothing is written over the row's own entry.
      await page.waitForTimeout(500);
      expect(searched()).toBe(typed);
      await detail.getByRole("button", { name: "关闭" }).click();
      await expect(detail).toHaveCount(0);
      await expect(search).toHaveValue(typed);
      expect(searched()).toBe(typed);
      await expect(page).not.toHaveURL(/[?&]id=/);
      await page.goBack();
      await left(page);
    });

  test("手机横着拿：详情还是盖着列表，返回关掉它", async ({ page }) => {
    await page.setViewportSize({ width: 844, height: 390 });
    await mockUsers(page);
    await arrive(page, "/admin/users");
    await userRow(page).click();
    await expect(userDialog(page)).toBeVisible();
    await page.goBack();
    await expect(userDialog(page)).toHaveCount(0);
    await expect(page).toHaveURL(/\/admin\/users$/);
    await page.goBack();
    await left(page);
  });

  test("施工：链接带来的一个在别的段里，× 以后留在它那一段", async ({
    page,
  }) => {
    await mockWishes(page);
    await arrive(page, `/admin/roadmap?id=${BUILDING}`);
    await expect(wishDialog(page)).toContainText("判定记录");
    await expect(page).toHaveURL(/status=building/);
    await wishDialog(page).getByRole("button", { name: "关闭" }).click();
    await expect(wishDialog(page)).toHaveCount(0);
    await expect(page).toHaveURL(/\/admin\/roadmap\?status=building$/);
    await page.goBack();
    await left(page);
  });
});

test.describe("手机上的返回：弹窗", () => {
  test.use({ viewport: phone });

  test("筛选弹窗：选的条件都留下，返回或完成关掉它，再返回一次就离开", async ({
    page,
  }) => {
    await mockAdminBasics(page);
    const queries = await mockUsers(page);
    await arrive(page, "/admin/users");
    const dialog = page.getByRole("dialog", { name: "筛选用户" });
    await page.getByRole("button", { name: /^筛选/ }).click();
    await layers(page, 1);
    await dialog.getByRole("button", { name: "PLUS" }).click();
    await dialog.getByRole("button", { name: "7 天内" }).click();
    await expect(page).toHaveURL(/fish=plus.*login=week/);
    await page.goBack();
    await expect(dialog).toHaveCount(0);
    await expect(page).toHaveURL(/fish=plus.*login=week/);
    await expect(page.getByRole("button", { name: "筛选 · 2" })).toBeVisible();
    // Closed by its own button: its entry goes along.
    await page.getByRole("button", { name: /^筛选/ }).click();
    await layers(page, 1);
    await dialog.getByRole("button", { name: "禁言" }).click();
    await expect(page).toHaveURL(/status=silenced/);
    await dialog.getByRole("button", { name: "完成" }).click();
    await expect(dialog).toHaveCount(0);
    await layers(page, 0);
    await expect(page).toHaveURL(/fish=plus.*login=week.*status=silenced/);
    expect(Object.fromEntries(queries.at(-1) ?? [])).toMatchObject({
      fish: "plus",
      login: "week",
      state: "silenced",
    });
    await page.goBack();
    await left(page);
  });

  test("一层叠一层：返回一次只关最上面的一层", async ({ page }) => {
    await mockMe(page);
    await arrive(page, "/me");
    await tokenRow(page, "脚本").click();
    const detail = tokenDialog(page, "脚本");
    await detail.getByRole("button", { name: "停用" }).click();
    const ask = page.getByRole("dialog", { name: "停用令牌「脚本」？" });
    await expect(ask).toBeVisible();
    await layers(page, 2);
    await page.goBack();
    await expect(ask).toHaveCount(0);
    await expect(detail).toBeVisible();
    await page.goBack();
    await expect(detail).toHaveCount(0);
    await expectPath(page, "/me");
    await page.goBack();
    await left(page);
  });

  test("施工页：地址里带着打开的那一个，返回关掉它，地址里也没有了", async ({
    page,
  }) => {
    await mockSession(page, null);
    await mockRoadmap(page);
    await arrive(page, "/roadmap");
    const dialogs = page.getByRole("dialog");
    await page.getByRole("button", { name: /^深色模式/ }).click();
    await layers(page, 1);
    await expect(page).toHaveURL(new RegExp(`/roadmap\\?item=${HOT}$`));
    await page.goBack();
    await expect(dialogs).toHaveCount(0);
    await expect(page).toHaveURL(/\/roadmap$/);
    // One opened from 已完成's own dialog: that one is there again first.
    await page.getByRole("button", { name: /^已完成/ }).click();
    await layers(page, 1);
    await dialogs.getByRole("button", { name: /^定时开放/ }).click();
    await layers(page, 2);
    await expect(page).toHaveURL(new RegExp(`/roadmap\\?item=${BUILDING}$`));
    await page.goBack();
    await expect(dialogs).toHaveCount(1);
    await expect(page).toHaveURL(/\/roadmap$/);
    await page.goBack();
    await expect(dialogs).toHaveCount(0);
    await expect(page).toHaveURL(/\/roadmap$/);
    await page.goBack();
    await left(page);
  });

  /** 没登录时在需求里点赞: 登录's card, over the 需求. */
  async function askToSignIn(page: Page) {
    await mockRoadmap(page);
    await arrive(page, "/roadmap");
    await page.getByRole("button", { name: /^深色模式/ }).click();
    await layers(page, 1);
    const before = await entryIndex(page);
    const wanted = page.getByRole("dialog", { name: "深色模式" });
    const card = page.getByRole("dialog", { name: "登录" });
    await wanted.getByRole("button", { name: /^点赞/ }).click();
    await expect(card).toBeVisible();
    return { wanted, card, before };
  }

  test("登录卡片盖在需求上面：返回先关卡片，再关需求，再返回才离开", async ({
    page,
  }) => {
    await mockSession(page, null);
    const { wanted, card } = await askToSignIn(page);
    await page.waitForTimeout(300);
    await page.goBack();
    await expect(card).toHaveCount(0);
    await expect(wanted).toBeVisible();
    await expect(page).toHaveURL(new RegExp(`/roadmap\\?item=${HOT}$`));
    await page.goBack();
    await expect(wanted).toHaveCount(0);
    await expect(page).toHaveURL(/\/roadmap$/);
    await page.goBack();
    await left(page);
  });

  for (const way of ["Esc", "点外面"])
    test(`登录卡片盖在需求上面：按${way}关掉它，需求还开着，返回关得掉`, async ({
      page,
    }) => {
      await mockSession(page, null);
      const { wanted, card, before } = await askToSignIn(page);
      if (way === "Esc") await page.keyboard.press("Escape");
      else await page.mouse.click(4, 4);
      await expect(card).toHaveCount(0);
      await expect(wanted).toBeVisible();
      await layers(page, 1);
      // One step back: the 需求's entry is the one it had.
      expect(await entryIndex(page)).toBe(before);
      await page.goBack();
      await expect(wanted).toHaveCount(0);
      await expect(page).toHaveURL(/\/roadmap$/);
      await page.goBack();
      await left(page);
    });

  test("登录卡片下面的需求先关了：卡片留着，返回关掉它，再返回离开", async ({
    page,
  }) => {
    await mockSession(page, null);
    const { wanted, card } = await askToSignIn(page);
    await wanted.getByRole("button", { name: "关闭" }).click();
    await expect(wanted).toHaveCount(0);
    await page.waitForTimeout(300);
    await expect(card).toBeVisible();
    await page.goBack();
    await expect(card).toHaveCount(0);
    await layers(page, 0);
    await expect(page).toHaveURL(/\/roadmap$/);
    await page.goBack();
    await left(page);
  });

  test("从需求上面的登录卡片去登录，没登录就退回来：只有需求开着，返回关掉它，再返回离开", async ({
    page,
  }) => {
    await mockSession(page, null);
    await stubLogin(page);
    const { wanted, card } = await askToSignIn(page);
    await card.getByRole("button", { name: "通过 LINUX DO 登录" }).click();
    await expect(page).toHaveTitle("login");
    await page.goBack();
    await expect(wanted).toBeVisible();
    await expect(card).toHaveCount(0);
    await layers(page, 1);
    await page.goBack();
    await expect(wanted).toHaveCount(0);
    await expect(page).toHaveURL(/\/roadmap$/);
    await page.goBack();
    await left(page);
  });

  test("在别处登录好了，从需求上面的卡片去账号资料：返回回到施工页", async ({
    page,
  }) => {
    await mockSession(page, null);
    const { card } = await askToSignIn(page);
    await mockMe(page);
    // The window is looked at again: who is signed in is read again.
    await page.evaluate(() =>
      window.dispatchEvent(new Event("visibilitychange")),
    );
    await page
      .getByRole("dialog")
      .getByRole("link", { name: /账号资料/ })
      .click();
    await expect(card).toHaveCount(0);
    await expectPath(page, "/me");
    await expect(tokenRow(page, "脚本")).toBeVisible();
    await expect(page.getByRole("dialog")).toHaveCount(0);
    await page.goBack();
    // The 需求 is in the page's address: open again, and back closes it.
    await expectPath(page, "/roadmap");
    const wanted = page.getByRole("dialog", { name: "深色模式" });
    await expect(wanted).toBeVisible();
    await layers(page, 1);
    await page.goBack();
    await expect(wanted).toHaveCount(0);
    await expect(page).toHaveURL(/\/roadmap$/);
    await page.goBack();
    await left(page);
  });

  test("两下返回按得很快：两层都关，不离开", async ({ page }) => {
    await mockMe(page);
    await arrive(page, "/me");
    await tokenRow(page, "脚本").click();
    await tokenDialog(page, "脚本")
      .getByRole("button", { name: "停用" })
      .click();
    await layers(page, 2);
    await page.evaluate(() => {
      history.go(-1);
      history.go(-1);
    });
    await expect(page.getByRole("dialog")).toHaveCount(0);
    await expectPath(page, "/me");
    await page.goBack();
    await left(page);
  });

  test("正在提交的弹窗返回关不掉，也不离开；有了结果自己关，那一条跟着去掉", async ({
    page,
  }) => {
    await mockMe(page);
    let answerIt = () => {};
    const held = new Promise<void>((resolve) => {
      answerIt = resolve;
    });
    let asked = 0;
    await page.route("**/api/me/personal-tokens/t1/revoke", async (route) => {
      asked += 1;
      await held;
      return route.fulfill({
        json: {
          personalToken: {
            ...token("t1", "脚本"),
            status: "revoked",
            revokedAt: Date.now(),
          },
        },
      });
    });
    await arrive(page, "/me");
    await tokenRow(page, "脚本").click();
    await tokenDialog(page, "脚本")
      .getByRole("button", { name: "停用" })
      .click();
    const ask = page.getByRole("dialog", { name: "停用令牌「脚本」？" });
    await layers(page, 2);
    await ask.getByRole("button", { name: "停用", exact: true }).click();
    await expect(ask.getByRole("button", { name: "正在停用…" })).toBeVisible();
    await expect.poll(() => asked).toBe(1);
    for (let press = 0; press < 2; press += 1) {
      await page.goBack();
      await layers(page, 2);
      await expect(ask).toBeVisible();
      await expectPath(page, "/me");
    }
    answerIt();
    await expect(ask).toHaveCount(0);
    await expect
      .poll(async () =>
        (await page.getByRole("dialog").count()) ===
        (await page.evaluate(
          () => (history.state as { layer?: number }).layer ?? 0,
        ))
          ? "even"
          : "not yet",
      )
      .toBe("even");
    if ((await page.getByRole("dialog").count()) > 0) await page.goBack();
    await expect(page.getByRole("dialog")).toHaveCount(0);
    await layers(page, 0);
    await page.goBack();
    await left(page);
  });

  test("弹窗里的链接去别的页：返回回到没有弹窗的这一页，再返回才离开", async ({
    page,
  }) => {
    await mockSession(page, viewer);
    const sum = { count: 0, amountMinor: 0 };
    const totals = {
      confirmed: sum,
      waiting: sum,
      failed: { ...sum, noRecipient: 0, notAllowed: 0, other: 0 },
    };
    await page.route(`**/api/me/points/${points.id}`, (route) =>
      route.fulfill({ json: { system: points, tests: [] } }),
    );
    await page.route(`**/api/me/points/${points.id}/records*`, (route) =>
      route.fulfill({
        json: {
          totals: { today: totals, week: totals },
          attention: [
            {
              id: "payout-1",
              activityId: draftId,
              title: "周末星星",
              authorUsername: "linjian",
              recipientUsername: "starry",
              recipientId: "1002",
              amountMinor: 1000,
              status: "unknown",
              reason: "unknown",
              outTradeNo: "pp1001_1",
              tradeNo: null,
              attempts: 4,
              resent: false,
              createdAt: Date.now() - hour,
              updatedAt: Date.now() - hour / 2,
              doneAt: null,
            },
          ],
        },
      }),
    );
    const here = `/points/${points.id}/records`;
    await arrive(page, here);
    await page
      .getByRole("listitem")
      .filter({ hasText: "@starry" })
      .getByRole("button")
      .click();
    const detail = page.getByRole("dialog", { name: "发放详情" });
    await layers(page, 1);
    await detail.getByRole("link", { name: "周末星星" }).click();
    await expectPath(page, `/🧧/${encodeActivityEmoji(draftId)}`);
    await layers(page, 0);
    await page.goBack();
    await expectPath(page, here);
    await expect(page.getByText("@starry").first()).toBeVisible();
    await expect(page.getByRole("dialog")).toHaveCount(0);
    await page.goBack();
    await left(page);
  });

  test("删除草稿：到了红包记录，返回不会回到删掉的草稿", async ({ page }) => {
    await mockDraft(page);
    await arrive(page, draftPath);
    await page.getByRole("button", { name: "删除草稿" }).click();
    const ask = page.getByRole("dialog", { name: "删除这个草稿？" });
    await layers(page, 1);
    await ask.getByRole("button", { name: "删除草稿" }).click();
    await expectPath(page, "/history");
    await layers(page, 0);
    await page.goBack();
    await left(page);
  });

  test("有没保存的修改：返回先关弹窗，再返回才问；继续编辑以后照样", async ({
    page,
  }) => {
    await mockDraft(page);
    await arrive(page, draftPath);
    await page.getByRole("button", { name: /^第 4 步 起个标题/ }).click();
    await page.locator("#hb-title").fill("改过的标题");
    const ask = page.getByRole("dialog", { name: "删除这个草稿？" });
    const leave = page.getByRole("dialog", { name: "还有没保存的修改" });
    for (let round = 0; round < 2; round += 1) {
      await page.getByRole("button", { name: "删除草稿" }).click();
      await layers(page, 1);
      await page.goBack();
      await expect(ask).toHaveCount(0);
      await expect(leave).toHaveCount(0);
      await page.goBack();
      await expect(leave).toBeVisible();
      await leave.getByRole("button", { name: "继续编辑" }).click();
      await expect(leave).toHaveCount(0);
      await expectPath(page, draftPath);
      await expect(page.locator("#hb-title")).toHaveValue("改过的标题");
    }
    await page.goBack();
    await leave.getByRole("button", { name: "放弃修改并离开" }).click();
    await left(page);
  });

  test("发红包：开过又关掉弹窗，一步步返回照旧", async ({ page }) => {
    await mockSender(page);
    await arrive(page, "/new");
    await page
      .getByRole("button", { name: /拼手气/ })
      .first()
      .click();
    await page.locator("#hb-random-total").fill("0.30");
    await page.locator("#hb-random-count").fill("3");
    await page.keyboard.press("Enter");
    await page.getByLabel("口令 1").fill("表单口令2026");
    await page.keyboard.press("Enter");
    await expect(page.locator("#hb-title")).toBeVisible();
    const dialog = page.getByRole("dialog", { name: "定时开放" });
    const open = async () => {
      await page.getByRole("button", { name: "更多开放方式" }).click();
      await page.getByRole("menuitem", { name: "定时开放…" }).click();
      await layers(page, 1);
    };
    await open();
    await dialog.getByRole("button", { name: "取消" }).click();
    await expect(dialog).toHaveCount(0);
    await layers(page, 0);
    await open();
    await page.goBack();
    await expect(dialog).toHaveCount(0);
    await expect(page.locator("#hb-title")).toBeVisible();
    await page.goBack();
    await expect(page.getByLabel("口令 1")).toBeVisible();
    await page.goBack();
    await expect(page.locator("#hb-random-total")).toBeVisible();
    await page.goBack();
    await expect(page.locator("#hb-random-total")).toHaveCount(0);
    await expectPath(page, "/new");
    await page.goBack();
    await page
      .getByRole("dialog", { name: "还有没保存的修改" })
      .getByRole("button", { name: "放弃修改并离开" })
      .click();
    await left(page);
  });

  test("开着弹窗刷新：回到没有弹窗的这一页，返回一次就离开；关掉以后前进也不再打开", async ({
    page,
  }) => {
    await mockMe(page);
    await arrive(page, "/me");
    await tokenRow(page, "脚本").click();
    await layers(page, 1);
    await page.reload();
    await expect(tokenRow(page, "脚本")).toBeVisible();
    await layers(page, 0);
    await expect(page.getByRole("dialog")).toHaveCount(0);
    await tokenRow(page, "脚本").click();
    await layers(page, 1);
    await tokenDialog(page, "脚本")
      .getByRole("button", { name: "关闭" })
      .click();
    await layers(page, 0);
    await page.evaluate(() => history.forward());
    await page.waitForTimeout(500);
    await expect(page.getByRole("dialog")).toHaveCount(0);
    await layers(page, 0);
    await expectPath(page, "/me");
    await page.goBack();
    await left(page);
  });

  test("一个弹窗的那一条还在退，另一个就打开了：新的留着，返回关得掉", async ({
    page,
  }) => {
    await page.emulateMedia({ reducedMotion: "reduce" });
    await mockMe(page);
    await arrive(page, "/me");
    await expect(tokenRow(page, "脚本")).toBeVisible();
    const before = await entryIndex(page);
    for (const wait of [0, 1, 4, 12, 30, 80]) {
      await tokenRow(page, "脚本").click();
      await layers(page, 1);
      await page.evaluate(async (ms) => {
        const press = (label: string) =>
          [...document.querySelectorAll("button")]
            .find((button) =>
              [button.textContent, button.ariaLabel].includes(label),
            )
            ?.click();
        press("关闭");
        await new Promise((resolve) => setTimeout(resolve, ms));
        press("新建");
      }, wait);
      await expect(newToken(page)).toBeVisible();
      await page.waitForTimeout(300);
      await expect(newToken(page)).toBeVisible();
      await layers(page, 1);
      await page.goBack();
      await expect(page.getByRole("dialog")).toHaveCount(0);
      await layers(page, 0);
      expect(await entryIndex(page)).toBe(before);
    }
    await page.goBack();
    await left(page);
  });

  test("帮助的目录：选一条，弹窗关掉以后地址里是那一条；滚开再开关目录，页面不动", async ({
    page,
  }) => {
    await mockSession(page, viewer);
    await arrive(page, "/help/claim");
    const contents = page.getByRole("button", { name: "目录" });
    const sheet = page.getByRole("dialog", { name: "目录" });
    await contents.click();
    await layers(page, 1);
    await sheet.getByRole("button", { name: "领不到", exact: true }).click();
    await expect(sheet).toHaveCount(0);
    await layers(page, 0);
    await expect(page).toHaveURL(/\/help\/claim#cannot$/);
    await expect(page.locator("#cannot")).toBeInViewport();
    await page.waitForTimeout(600);
    await scrollTo(page, 40);
    const place = await scrolled(page);
    expect(place).toBe(40);
    for (const back of [true, false]) {
      await contents.click();
      await layers(page, 1);
      if (back) await page.goBack();
      else await page.keyboard.press("Escape");
      await expect(sheet).toHaveCount(0);
      await layers(page, 0);
      await page.waitForTimeout(400);
      expect(await scrolled(page)).toBe(place);
    }
    await expect(page).toHaveURL(/\/help\/claim#cannot$/);
    await page.goBack();
    await left(page);
  });

  test("地址里带 #… 的页面：滚开以后开关弹窗，不会滚回那一节；刷新照样滚到那一节", async ({
    page,
  }) => {
    await mockMe(page);
    await page.setViewportSize({ width: 390, height: 600 });
    await arrive(page, "/me#me-personal-tokens");
    await expect(tokenRow(page, "脚本")).toBeInViewport();
    await page.waitForTimeout(1_000);
    const there = await scrolled(page);
    expect(there).toBeGreaterThan(200);
    const place = there - 120;
    await scrollTo(page, place);
    // Opened without a press, which would first scroll the row into view.
    const open = () =>
      tokenRow(page, "脚本").evaluate((row: HTMLElement) => row.click());
    for (const back of [true, false]) {
      await open();
      await layers(page, 1);
      if (back) await page.goBack();
      else await page.keyboard.press("Escape");
      await expect(page.getByRole("dialog")).toHaveCount(0);
      await layers(page, 0);
      await page.waitForTimeout(400);
      expect(Math.abs((await scrolled(page)) - place)).toBeLessThanOrEqual(1);
    }
    await expect(page).toHaveURL(/#me-personal-tokens$/);
    await open();
    await layers(page, 1);
    await page.reload();
    await expect.poll(() => scrolled(page)).toBe(there);
    await expect(page.getByRole("dialog")).toHaveCount(0);
    await layers(page, 0);
    await page.waitForTimeout(400);
    expect(await scrolled(page)).toBe(there);
    await page.goBack();
    await left(page);
  });

  for (const hash of ["", "#me-personal-tokens"])
    test(`从弹窗里的链接走，再返回：页面还在原来的位置（/me${hash}）`, async ({
      page,
    }) => {
      await mockMe(page);
      const week = startOfBeijingWeek(Date.now());
      const quota: LimitedShareQuota = {
        limited: true,
        weekly: 3000,
        weeks: [{ at: new Date(week).toISOString(), used: 0 }],
        packs: [],
        offers: {
          smallShares: 100,
          smallMinor: 1000,
          largeShares: 1000,
          largeMinor: 9000,
          days: 14,
        },
        // Too little for either, so the dialog leads to 🐟额.
        availableMinor: 0,
      };
      await page.route("**/api/me/share-quota", (route) =>
        route.fulfill({ json: { quota } }),
      );
      await page.setViewportSize({ width: 390, height: 600 });
      await arrive(page, `/me${hash}`);
      await expect(tokenRow(page, "脚本")).toBeAttached();
      await page.waitForTimeout(1_000);
      await scrollTo(page, 150);
      expect(await scrolled(page)).toBe(150);
      await page
        .getByRole("button", { name: "额度包" })
        .evaluate((button: HTMLElement) => button.click());
      const packs = page.getByRole("dialog", { name: "额度包" });
      await layers(page, 1);
      await packs.getByRole("link", { name: "去🐟额" }).click();
      await expectPath(page, "/balance");
      await layers(page, 0);
      // Gone: coming back, it is a new one that has to be put in its place.
      await expect(tokenRow(page, "脚本")).toHaveCount(0);
      await page.goBack();
      await expectPath(page, "/me");
      await expect(tokenRow(page, "脚本")).toBeAttached();
      await expect.poll(() => scrolled(page)).toBe(150);
      await page.waitForTimeout(400);
      expect(await scrolled(page)).toBe(150);
      await page.goBack();
      await left(page);
    });

  test("手机横着拿也一样", async ({ page }) => {
    await page.setViewportSize({ width: 844, height: 390 });
    await mockMe(page);
    await arrive(page, "/me");
    await tokenRow(page, "脚本").click();
    await layers(page, 1);
    await page.goBack();
    await expect(page.getByRole("dialog")).toHaveCount(0);
    await expectPath(page, "/me");
    await page.goBack();
    await left(page);
  });

  test("滑回来的返回：弹窗已经被手机滑走，不再演一遍退场；再打开照常", async ({
    page,
  }) => {
    // What a phone says of a back it drew itself.
    await page.addInitScript(() => {
      Object.defineProperty(PopStateEvent.prototype, "hasUAVisualTransition", {
        get: () => true,
      });
    });
    await mockMe(page);
    await arrive(page, "/me");
    await tokenRow(page, "脚本").click();
    await layers(page, 1);
    const shown = await page.evaluate(async () => {
      const dialog = document.querySelector("[role=dialog]");
      const back = new Promise((resolve) =>
        window.addEventListener("popstate", resolve, { once: true }),
      );
      history.back();
      await back;
      // Drawn once: its way out has only begun.
      await new Promise((resolve) => requestAnimationFrame(resolve));
      return dialog ? getComputedStyle(dialog).visibility : null;
    });
    expect(shown).toBe("hidden");
    await expect(page.getByRole("dialog")).toHaveCount(0);
    await tokenRow(page, "脚本").click();
    await expect(tokenDialog(page, "脚本")).toBeVisible();
  });
});

test.describe("电脑和平板上的返回照旧", () => {
  test("网站管理：选一行、换一行都不占历史记录，返回离开", async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 800 });
    await mockAdminBasics(page);
    await mockUsers(page);
    await arrive(page, "/admin/users");
    const before = await entryIndex(page);
    await userRow(page).click();
    await expect(page).toHaveURL(new RegExp(`id=${recipientId}`));
    await page.getByRole("button", { name: /甲11 @/ }).click();
    await expect(page).toHaveURL(/id=u-11/);
    expect(await entryIndex(page)).toBe(before);
    await page.goBack();
    await left(page);
  });

  test("矮的电脑窗口：详情在列表旁边，选一行、新建到别的段都不占历史记录", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1280, height: 545 });
    await mockAdminBasics(page);
    await mockUsers(page);
    await arrive(page, "/admin/users");
    const before = await entryIndex(page);
    await userRow(page).click();
    await expect(page).toHaveURL(new RegExp(`id=${recipientId}`));
    await expect(page.getByRole("dialog")).toHaveCount(0);
    expect(await entryIndex(page)).toBe(before);
    await page.goBack();
    await left(page);

    await mockWishes(page);
    await arrive(page, "/admin/roadmap");
    const start = await entryIndex(page);
    await page.getByRole("button", { name: "新建" }).click();
    const create = page.getByRole("dialog", { name: "新建" });
    await layers(page, 1);
    await create.getByLabel("标题").fill("施工页");
    await create.getByRole("button", { name: "新建" }).click();
    await expect(create).toHaveCount(0);
    await expect(page).toHaveURL(new RegExp(`id=${MADE}`));
    await layers(page, 0);
    expect(await entryIndex(page)).toBe(start);
    await page.goBack();
    await left(page);
  });

  test("窄的电脑窗口：详情在弹窗里，也不占历史记录", async ({ page }) => {
    await page.setViewportSize({ width: 700, height: 900 });
    await mockAdminBasics(page);
    await mockUsers(page);
    await arrive(page, "/admin/users");
    const before = await entryIndex(page);
    await userRow(page).click();
    await expect(userDialog(page)).toBeVisible();
    expect(await entryIndex(page)).toBe(before);
    await page.goBack();
    await left(page);
  });

  for (const [name, width, height] of [
    ["电脑", 1280, 800],
    ["平板", 820, 1180],
    ["窄的电脑窗口", 700, 900],
  ] as const)
    test(`${name}：开着弹窗按返回，直接离开这一页`, async ({ page }) => {
      await page.setViewportSize({ width, height });
      await mockMe(page);
      await arrive(page, "/me");
      const before = await entryIndex(page);
      await tokenRow(page, "脚本").click();
      await expect(tokenDialog(page, "脚本")).toBeVisible();
      await page.waitForTimeout(300);
      expect(await entryIndex(page)).toBe(before);
      await layers(page, 0);
      await page.goBack();
      await left(page);
      await expect(page.getByRole("dialog")).toHaveCount(0);
    });
});
