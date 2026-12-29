import { expect, type Page, test, type WebSocketRoute } from "@playwright/test";
import {
  type ActivityList,
  type BalanceTopup,
  emptyActivityInput,
  encodeActivityEmoji,
  type ManagedActivity,
  type MyRaise,
  type ParticipationList,
  type PublicActivity,
  type RaiseEntry,
  type RaiseInput,
} from "../packages/contracts/src";
import {
  expectPath,
  type MockUser,
  mockSession,
  openApp,
  shown,
  viewer,
} from "./support/app";

// 加注 (docs/raise-design.md §3.1–3.8) on the 红包 page, in 红包记录, on 📝
// and back from 转入, against a mocked API that keeps its own numbers.

const id = "55555555-6666-4777-8888-999999999999";
const path = `/🧧/${encodeActivityEmoji(id)}`;
const author: MockUser = {
  id: "author-e2e",
  username: "author",
  displayName: "小满",
  avatarUrl: null,
  isAdmin: false,
  balance: true,
};
const withFish: MockUser = { ...viewer, balance: true };
const profile = (user: MockUser) => ({
  id: user.id,
  username: user.username,
  displayName: user.displayName,
  avatarUrl: null,
});

const raiseOn = { on: true, everyone: true, count: 0, people: 0 };
const raised = { ...raiseOn, count: 5, people: 3, amount: "30.00", shares: 0 };

function publicActivity(extra: Partial<PublicActivity> = {}): PublicActivity {
  return {
    id,
    title: "周末红包",
    rewardType: "ldc",
    funding: "balance",
    participationMode: "direct",
    status: "active",
    author: profile(author),
    forceDedicated: false,
    topicUrl: null,
    openedAt: new Date(Date.now() - 300_000).toISOString(),
    deadlineAt: new Date(Date.now() + 3_600_000).toISOString(),
    quantity: { mode: "exact", total: 10, claimed: 4, remaining: 6 },
    reward: {
      mode: "random",
      algorithm: "double_mean_v1",
      totalAmount: "100.00",
      count: 10,
    },
    beforeInfo: "",
    ...extra,
  };
}

const fixed: Partial<PublicActivity> = {
  reward: {
    mode: "fixed",
    totalAmount: "100.00",
    unitAmount: "10.00",
    count: 10,
  },
};

const draw: Partial<PublicActivity> = {
  quantity: { mode: "exact", total: 3, claimed: 0, remaining: 3 },
  reward: {
    mode: "timed_draw",
    algorithm: "double_mean_v1",
    totalAmount: "100.00",
    count: 3,
    participantLimit: 50,
  },
  draw: {
    state: "waiting",
    deadlineAt: new Date(Date.now() + 3_600_000).toISOString(),
    closedAt: null,
    reason: null,
    registeredCount: 12,
    winnerCount: null,
    participantLimit: 50,
  },
};

const entry = (seq: number, extra: Partial<RaiseEntry> = {}): RaiseEntry => ({
  id: `raise-${seq}`,
  seq,
  kind: "amount",
  at: Date.now() - 60_000,
  user: {
    id: `raiser-${seq}`,
    username: `raiser${seq}`,
    name: `加注人${seq}`,
    avatar: null,
  },
  amount: "13.00",
  shares: 0,
  claimedBefore: 4,
  ...extra,
});

type Answer = { status: number; code?: string; message?: string } | "lost";

/** One 红包's server: its reads, its 加注名单, and what each 加注 sent. */
async function mockHongbao(
  page: Page,
  activity: PublicActivity,
  options: { availableMinor?: number; managed?: ManagedActivity } = {},
) {
  const state = {
    activity,
    availableMinor: options.availableMinor ?? 5_230,
    raises: [] as RaiseEntry[],
    /** Each POST, in order. */
    sent: [] as RaiseInput[],
    /** What the next POSTs answer; then they go through. */
    answers: [] as Answer[],
    /** Holds a POST until called. */
    gate: null as Promise<void> | null,
    /** What a 加注 that goes through makes of the 红包. */
    after: (current: PublicActivity) => current,
    listReads: 0,
  };
  await page.route("**/api/me/balance/hongbao", (route) =>
    route.fulfill({
      json: {
        enabled: true,
        available: true,
        availableMinor: state.availableMinor,
        raise: true,
      },
    }),
  );
  await page.route(`**/api/me/activities/${id}`, (route) =>
    route.fulfill({ json: { activity: options.managed } }),
  );
  await page.route(`**/api/me/activities/${id}/claims**`, (route) =>
    route.fulfill({ json: { items: [], nextCursor: null } }),
  );
  await page.route("**/api/me/merchants**", (route) =>
    route.fulfill({
      json: {
        items: [],
        nextCursor: null,
        callbackUrls: { notifyUrl: "", returnUrl: "" },
      },
    }),
  );
  await page.route(`**/api/activities/${id}**`, async (route) => {
    const request = route.request();
    const url = new URL(request.url());
    const rest = url.pathname.slice(`/api/activities/${id}`.length);
    if (rest === "/raises" && request.method() === "POST") {
      const input = request.postDataJSON() as RaiseInput;
      state.sent.push(input);
      await state.gate;
      const answer = state.answers.shift();
      if (answer === "lost") return route.abort();
      if (answer)
        return route.fulfill({
          status: answer.status,
          json: { error: { code: answer.code, message: answer.message } },
        });
      state.activity = state.after(state.activity);
      const made = entry(state.raises.length + 1, {
        kind: input.kind,
        amount: input.amount ?? input.maxAmount ?? "0.00",
        user: {
          id: viewer.id,
          username: viewer.username,
          name: viewer.displayName,
          avatar: null,
        },
      });
      state.raises.push(made);
      return route.fulfill({
        json: { raise: made, activity: state.activity },
      });
    }
    if (rest === "/raises") {
      state.listReads += 1;
      const from = Number(url.searchParams.get("cursor") ?? 0);
      return route.fulfill({
        json: {
          items: state.raises.slice(from, from + 20),
          nextCursor:
            state.raises.length > from + 20 ? String(from + 20) : null,
        },
      });
    }
    if (rest.startsWith("/participation"))
      return route.fulfill({ json: { claim: null, registration: null } });
    if (rest === "/passwords")
      return route.fulfill({
        json: { passwords: [], hiddenCount: 0, canSolve: false },
      });
    if (rest.startsWith("/recipients") || rest.startsWith("/registrations"))
      return route.fulfill({
        json: {
          items: [],
          nextCursor: null,
          titles: { highestClaimIds: [], lowestClaimIds: [] },
        },
      });
    if (rest === "")
      return route.fulfill({ json: { activity: state.activity } });
    return route.fulfill({ status: 404, json: { error: {} } });
  });
  return state;
}

async function liveChannel(page: Page) {
  const sockets: WebSocketRoute[] = [];
  await page.routeWebSocket(/\/api\/activities\/[^/]+\/live$/, (ws) => {
    sockets.push(ws);
    ws.onMessage((message) => {
      if (message === "ping") ws.send("pong");
    });
  });
  return sockets;
}

const unsureText =
  "没有收到结果，这笔加注可能已经加上了。再点一次“确认加注”就知道结果，不会重复扣。";
/** The same on the form, whose button is 加注. */
const unsureFormText =
  "没有收到结果，这笔加注可能已经加上了。点“加注”再确认一次就知道结果，不会重复扣。";
/** 加注名单's entry, beside the 名单入口 (docs/raise-design.md §3.1). */
const listEntry = (page: Page) => page.locator("#raise-list-entry");
const listDialog = (page: Page) =>
  page.getByRole("dialog", { name: /^加注名单/ });
const listAdd = (page: Page) =>
  listDialog(page).getByRole("button", { name: "加注", exact: true });
const dialog = (page: Page) =>
  page.getByRole("dialog", { name: "加注", exact: true });
const submit = (page: Page) =>
  dialog(page).getByRole("button", { name: "加注", exact: true });
const note = (page: Page, text: string) =>
  dialog(page)
    .getByText(text, { exact: true })
    .and(page.locator(":not(.sr-only)"))
    .filter({ visible: true });

/** Nobody has added yet: the entry opens it; else, 加注名单's 加注 does. */
async function openDialog(page: Page) {
  await listEntry(page).click();
  await expect(dialog(page).or(listDialog(page))).toBeVisible();
  if (await listDialog(page).isVisible()) await listAdd(page).click();
  await expect(dialog(page)).toBeVisible();
}

/** Its box beside the 名单入口's: the same line, to its right. */
async function besideRoster(page: Page) {
  const roster = await page.locator("#roster-entry").boundingBox();
  const box = await listEntry(page).boundingBox();
  return Boolean(
    roster &&
      box &&
      Math.abs(box.y + box.height / 2 - (roster.y + roster.height / 2)) < 2 &&
      box.x > roster.x + roster.width,
  );
}

const face = (at: number) => ({
  id: `face-${at}`,
  username: `face${at}`,
  displayName: `加注人${at}`,
  avatarUrl: null,
});

test.describe("加注名单的入口", () => {
  test("没人加过又不能加时没有；能加时在名单入口旁边，直接打开加注", async ({
    page,
  }) => {
    await mockSession(page, withFish);
    const state = await mockHongbao(page, publicActivity());
    await openApp(page, path);
    await expect(page.locator("#roster-entry")).toBeVisible();
    await expect(listEntry(page)).toHaveCount(0);
    // 加注的人 other than its sender need 允许加注.
    state.activity = publicActivity({ raise: { ...raiseOn, everyone: false } });
    await openApp(page, path);
    await expect(page.locator("#roster-entry")).toBeVisible();
    await expect(listEntry(page)).toHaveCount(0);
    state.activity = publicActivity({ raise: raiseOn });
    await openApp(page, path);
    await expect(listEntry(page)).toHaveText("加注名单");
    await expect.poll(() => besideRoster(page)).toBe(true);
    await openDialog(page);
    await expect(listDialog(page)).toHaveCount(0);
  });

  test("有人加过：头像和加注名单，加注在里面；网站开关关着或结束以后只能看", async ({
    page,
  }) => {
    await mockSession(page, withFish);
    const state = await mockHongbao(
      page,
      publicActivity({ raise: { ...raised, faces: [face(2), face(1)] } }),
    );
    await openApp(page, path);
    await expect(listEntry(page).locator(".hb-data-avatar")).toHaveCount(2);
    await listEntry(page).click();
    await expect(
      listDialog(page).getByText("加注 5 笔，共 30.00 LDC", { exact: true }),
    ).toBeVisible();
    // Only who took part in the 名单弹窗: no switch to it here.
    await expect(listDialog(page).getByRole("group")).toHaveCount(0);
    await listAdd(page).click();
    await expect(dialog(page)).toBeVisible();
    // Esc: the 加注 window, then the list it was opened over.
    await page.keyboard.press("Escape");
    await expect(dialog(page)).toHaveCount(0);
    await expect(listDialog(page)).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(page.getByRole("dialog")).toHaveCount(0);
    state.activity = publicActivity({ raise: { ...raised, on: false } });
    await openApp(page, path);
    await listEntry(page).click();
    await expect(listDialog(page)).toBeVisible();
    await expect(listAdd(page)).toHaveCount(0);
  });

  test("模糊的红包不写数，红包作者自己看得到，也能给自己加", async ({
    page,
  }) => {
    const fuzzy = publicActivity({
      quantity: { mode: "fuzzy", level: "plenty" },
      reward: {
        mode: "random",
        algorithm: "double_mean_v1",
        totalAmount: "100.00",
      },
      raise: { on: true, everyone: false, count: 2, people: 1 },
    });
    await mockSession(page, withFish);
    await mockHongbao(page, fuzzy, {
      managed: managed({
        raise: { amount: "20.00", people: 1, count: 2 },
        claimedCount: 4,
        totalCount: 10,
      }),
    });
    await openApp(page, path);
    await listEntry(page).click();
    await expect(
      listDialog(page).getByText("加注 2 笔", { exact: true }),
    ).toBeVisible();
    await expect(listAdd(page)).toHaveCount(0);
    await page.keyboard.press("Escape");
    await expect(page.getByRole("dialog")).toHaveCount(0);
    await page.unroute("**/api/session");
    await mockSession(page, author);
    await openApp(page, path);
    await listEntry(page).click();
    await expect(
      listDialog(page).getByText("加注 2 笔，共 20.00 LDC", { exact: true }),
    ).toBeVisible();
    await listAdd(page).click();
    await expect(note(page, "还没领的：6 份")).toBeVisible();
  });

  test("游客按加注去登录", async ({ page }) => {
    await mockSession(page, null);
    await mockHongbao(page, publicActivity({ raise: raiseOn }));
    await openApp(page, path);
    await listEntry(page).click();
    await expect(dialog(page)).toHaveCount(0);
    await expect(
      page.getByRole("button", { name: /登录/ }).last(),
    ).toBeVisible();
    await expectPath(page, path);
  });

  test("小红包皮上也在名单入口旁边", async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 760 });
    await mockSession(page, withFish);
    const state = await mockHongbao(
      page,
      publicActivity({
        raise: raised,
        beforeInfo: Array.from({ length: 12 }, (_, at) => `- ${at}`).join("\n"),
      }),
    );
    await page.route(`**/api/activities/${id}/participation**`, (route) =>
      route.fulfill({
        json: {
          claim: {
            id: "claim-mine",
            activity: { id, title: state.activity.title, status: "active" },
            rewardType: "ldc",
            claimedAt: new Date().toISOString(),
            amount: "8.00",
          },
          registration: null,
        },
      }),
    );
    await openApp(page, path);
    await expect(listEntry(page)).toBeVisible();
    await page
      .locator(".view-scroll")
      .first()
      .evaluate((element) => {
        element.scrollTop = 300;
      });
    await expect(page.locator('[data-cover="small"]')).toBeVisible();
    await expect.poll(() => besideRoster(page)).toBe(true);
  });
});

test.describe("加注弹窗", () => {
  test("拼手气：两种加法的框和提示", async ({ page }) => {
    await mockSession(page, withFish);
    await mockHongbao(page, publicActivity({ raise: raiseOn }));
    await openApp(page, path);
    await openDialog(page);
    const box = dialog(page);
    await expect(note(page, "领取范围：所有人")).toBeVisible();
    await expect(note(page, "还没领的：6 份")).toBeVisible();
    await expect(note(page, "🐟额可用 52.30 🐟")).toBeVisible();
    await expect(submit(page)).toHaveAttribute("aria-disabled", "true");
    await expect(
      note(page, "按比例加到没领的 6 份上，原来金额大的份加得多。"),
    ).toBeVisible();
    await box.getByLabel("加多少").fill("0.5");
    await expect(note(page, "每笔加注至少 1 🐟。")).toBeVisible();
    await expect(submit(page)).toHaveAttribute("aria-disabled", "true");
    await box.getByLabel("加多少").fill("13");
    await expect(submit(page)).not.toHaveAttribute("aria-disabled", "true");
    await box.getByRole("button", { name: /^加名额/ }).click();
    await box.getByLabel("加几份").fill("2");
    await expect(
      note(
        page,
        "这几份用这个红包的算法随机分。现在平均每份 10.00 LDC，加 2 份至少要 20.00 🐟。",
      ),
    ).toBeVisible();
    await box.getByLabel("一共多少").fill("19.99");
    await expect(
      note(page, "现在平均每份 10.00 LDC，加 2 份至少要 20.00 🐟。"),
    ).toBeVisible();
    await box.getByLabel("加几份").fill("991");
    await expect(
      note(page, "一个红包最多 1,000 份，现在最多还能加 990 份。"),
    ).toBeVisible();
    await box.getByLabel("加几份").fill("2");
    await box.getByLabel("一共多少").fill("20");
    await submit(page).click();
    await expect(
      page.getByRole("dialog", { name: "加名额 2 份，共扣 20.00 🐟？" }),
    ).toBeVisible();
  });

  test("固定均分：按没领的份数算最多扣多少，加几份的钱自己算出来", async ({
    page,
  }) => {
    await mockSession(page, withFish);
    const state = await mockHongbao(
      page,
      publicActivity({ ...fixed, raise: raiseOn }),
    );
    await openApp(page, path);
    await openDialog(page);
    const box = dialog(page);
    await box.getByLabel("每份加多少").fill("1");
    await expect(
      note(
        page,
        "现在没领的 6 份，共扣 6.00 🐟。提交时没领的份数变少了，就按那时的份数少扣。",
      ),
    ).toBeVisible();
    await submit(page).click();
    await expect(
      page.getByRole("dialog", {
        name: "每份加 1.00 LDC，最多扣 6.00 🐟？",
      }),
    ).toBeVisible();
    await page.getByRole("button", { name: "返回" }).click();
    await box.getByRole("button", { name: /^加名额/ }).click();
    await box.getByLabel("加几份").fill("2");
    await expect(
      note(page, "每份 10.00 LDC，和现在没领的一样，共扣 20.00 🐟。"),
    ).toBeVisible();
    await submit(page).click();
    await page.getByRole("button", { name: "确认加注" }).click();
    await expect(box).toHaveCount(0);
    expect(state.sent).toEqual([
      {
        requestId: expect.any(String),
        kind: "shares",
        count: 2,
        amount: "20.00",
      },
    ]);
  });

  test("自定义金额加名额：一行一份，平均不能比现在低", async ({ page }) => {
    await mockSession(page, withFish);
    const state = await mockHongbao(
      page,
      publicActivity({
        reward: { mode: "custom", totalAmount: "100.00", count: 10 },
        raise: raiseOn,
      }),
    );
    await openApp(page, path);
    await openDialog(page);
    const box = dialog(page);
    await box.getByRole("button", { name: /^加名额/ }).click();
    await box.getByLabel("每份金额").fill("15\n4");
    await expect(
      note(page, "现在平均每份 10.00 LDC，加 2 份至少要 20.00 🐟。"),
    ).toBeVisible();
    await box.getByLabel("每份金额").fill("15\n10");
    await expect(
      note(
        page,
        "2 份，共 25.00 🐟。现在平均每份 10.00 LDC，新加的平均不能比它低。",
      ),
    ).toBeVisible();
    await submit(page).click();
    await page.getByRole("button", { name: "确认加注" }).click();
    await expect(box).toHaveCount(0);
    expect(state.sent[0]).toEqual({
      requestId: expect.any(String),
      kind: "shares",
      amounts: ["15.00", "10.00"],
    });
  });

  test("限时开奖：加奖池或中奖名额，比报名上限多时说清钱去哪", async ({
    page,
  }) => {
    await mockSession(page, withFish);
    await mockHongbao(
      page,
      publicActivity({
        ...draw,
        participationMode: "password",
        raise: raiseOn,
      }),
      { availableMinor: 1_000_000 },
    );
    await openApp(page, path);
    await openDialog(page);
    const box = dialog(page);
    await expect(
      note(page, "领取范围：所有人，要填对口令才能报名"),
    ).toBeVisible();
    await expect(
      note(page, "已报名 12 人，抽 3 人，奖池 100.00 LDC"),
    ).toBeVisible();
    await expect(note(page, "加进奖池，开奖时一起分。")).toBeVisible();
    await box.getByRole("button", { name: /^加名额/ }).click();
    await box.getByLabel("加几个中奖名额").fill("2");
    await expect(
      note(
        page,
        "现在平均每个名额 33.33 LDC，加 2 个至少要 66.67 🐟。报名上限不变。",
      ),
    ).toBeVisible();
    await box.getByLabel("加几个中奖名额").fill("48");
    await expect(
      note(
        page,
        "现在平均每个名额 33.33 LDC，加 48 个至少要 1,600.00 🐟。报名上限不变。报名上限 50 人，多出来的名额没有人能中，那部分退回红包作者。",
      ),
    ).toBeVisible();
    await box.getByLabel("加几个中奖名额").fill("2");
    await box.getByLabel("一共多少").fill("70");
    await submit(page).click();
    await expect(
      page.getByRole("dialog", { name: "加中奖名额 2 个，共扣 70.00 🐟？" }),
    ).toBeVisible();
  });

  test("🐟额读取失败能重试；可用不够时去🐟额，转入到账后回到刚才的红包", async ({
    page,
  }) => {
    await mockSession(page, withFish);
    const state = await mockHongbao(page, publicActivity({ raise: raiseOn }), {
      availableMinor: 500,
    });
    let failing = true;
    await page.route("**/api/me/balance/hongbao", (route) =>
      failing ? route.fulfill({ status: 500, json: {} }) : route.fallback(),
    );
    await openApp(page, path);
    await openDialog(page);
    const box = dialog(page);
    await expect(note(page, "读取失败")).toBeVisible();
    await box.getByLabel("加多少").fill("13");
    await expect(submit(page)).toHaveAttribute("aria-disabled", "true");
    failing = false;
    await box.getByRole("button", { name: "重试" }).click();
    await expect(note(page, "🐟额可用 5.00 🐟，不够这笔加注")).toBeVisible();
    await expect(submit(page)).toHaveAttribute("aria-disabled", "true");
    await page.route("**/api/me/balance?**", (route) =>
      route.fulfill({ status: 500, json: {} }),
    );
    await box.getByRole("link", { name: "去🐟额" }).click();
    await expectPath(page, "/balance");
    const topup = creditedTopup();
    await page.route(`**/api/me/balance/topups/${topup.id}/check`, (route) =>
      route.fulfill({ json: { topup } }),
    );
    await openApp(page, `/balance/${topup.id}`);
    await page.getByRole("link", { name: "回到刚才的红包" }).click();
    await expectPath(page, path);
    await expect(listEntry(page)).toBeVisible();
    // Opened again: nothing to go back to any more.
    await openApp(page, `/balance/${topup.id}`);
    await expect(shown(page, "转入").first()).toBeVisible();
    await expect(page.getByText("已到账").first()).toBeVisible();
    await expect(page.getByText("回到刚才的红包")).toHaveCount(0);
    expect(state.sent).toHaveLength(0);
  });

  test("没有🐟额入口的人不显示去🐟额", async ({ page }) => {
    await mockSession(page, viewer);
    await mockHongbao(page, publicActivity({ raise: raiseOn }), {
      availableMinor: 0,
    });
    await openApp(page, path);
    await openDialog(page);
    await dialog(page).getByLabel("加多少").fill("13");
    await expect(note(page, "🐟额可用 0.00 🐟，不够这笔加注")).toBeVisible();
    await expect(page.getByText("去🐟额")).toHaveCount(0);
  });
});

test.describe("代码判定的加注（§10）", () => {
  const pool = (left: string, total: string): Partial<PublicActivity> => ({
    participationMode: "code",
    forceDedicated: true,
    quantity: { mode: "pool", left },
    reward: { mode: "code", totalAmount: total, count: 100, minEach: "0.01" },
  });

  test("只加金额：没有怎么加，写奖池还剩；加完奖池是新的数", async ({
    page,
  }) => {
    await mockSession(page, withFish);
    const state = await mockHongbao(
      page,
      publicActivity({ ...pool("72.50", "100.00"), raise: raiseOn }),
    );
    state.after = (current) => ({
      ...current,
      ...pool("85.50", "113.00"),
      raise: { ...raiseOn, count: 1, people: 1, amount: "13.00", shares: 0 },
    });
    await openApp(page, path);
    await openDialog(page);
    const box = dialog(page);
    await expect(note(page, "奖池还剩 72.50 LDC")).toBeVisible();
    await expect(note(page, "加进奖池，玩法和参数都不变。")).toBeVisible();
    await expect(box.getByRole("button", { name: /^加名额/ })).toHaveCount(0);
    await box.getByLabel("加多少").fill("0.5");
    await expect(note(page, "每笔加注至少 1 🐟。")).toBeVisible();
    await box.getByLabel("加多少").fill("13");
    await submit(page).click();
    const confirm = page.getByRole("dialog", { name: "加金额 13.00 🐟？" });
    await expect(
      confirm.getByText("加注不能撤回。红包结束时没发完的，退回红包作者。"),
    ).toBeVisible();
    await confirm.getByRole("button", { name: "确认加注" }).click();
    await expect(page.getByRole("dialog")).toHaveCount(0);
    expect(state.sent).toEqual([
      { requestId: expect.any(String), kind: "amount", amount: "13.00" },
    ]);
    await expect(listEntry(page)).toHaveText("加注名单", { timeout: 8_000 });
  });
});

test.describe("确认加注", () => {
  test("正在加注，成功后两个弹窗都关，红包页是新的数，那一行说一句再换回来", async ({
    page,
  }) => {
    await mockSession(page, withFish);
    const state = await mockHongbao(page, publicActivity({ raise: raiseOn }));
    state.after = (current) => ({
      ...current,
      reward: { mode: "random", totalAmount: "113.00", count: 10 },
      raise: { ...raiseOn, count: 1, people: 1, amount: "13.00", shares: 0 },
    });
    let release = () => {};
    state.gate = new Promise((resolve) => {
      release = resolve;
    });
    await openApp(page, path);
    await openDialog(page);
    await dialog(page).getByLabel("加多少").fill("13");
    await submit(page).click();
    const confirm = page.getByRole("dialog", { name: "加金额 13.00 🐟？" });
    await expect(
      confirm.getByText("加注不能撤回。红包结束时没领完的，退回红包作者。"),
    ).toBeVisible();
    await confirm.getByRole("button", { name: "确认加注" }).click();
    await expect(
      confirm.getByRole("button", { name: "正在加注…" }),
    ).toBeVisible();
    release();
    await expect(page.getByRole("dialog")).toHaveCount(0);
    expect(state.sent).toEqual([
      { requestId: expect.any(String), kind: "amount", amount: "13.00" },
    ]);
    await expect(
      shown(page, `${viewer.displayName} 加注 13.00 LDC`),
    ).toBeVisible();
    await expect(page.locator('[data-hb-part="stats"]')).toContainText(
      "113.00",
    );
    await expect(
      shown(page, `${viewer.displayName} 加注 13.00 LDC`),
    ).toHaveCount(0, { timeout: 8_000 });
    await expect(listEntry(page)).toHaveText("加注名单");
  });

  test("回答丢了：写没有收到结果，关掉再打开还是那一笔，再按是同一个编号", async ({
    page,
  }) => {
    await mockSession(page, withFish);
    const state = await mockHongbao(
      page,
      publicActivity({ ...fixed, raise: raiseOn }),
    );
    state.answers = ["lost"];
    await openApp(page, path);
    await openDialog(page);
    await dialog(page).getByLabel("每份加多少").fill("1");
    await submit(page).click();
    const confirm = page.getByRole("dialog", {
      name: "每份加 1.00 LDC，最多扣 6.00 🐟？",
    });
    // Some shares went meanwhile: what goes again is the first as it was.
    state.activity = publicActivity({
      ...fixed,
      raise: raiseOn,
      quantity: { mode: "exact", total: 10, claimed: 7, remaining: 3 },
    });
    await confirm.getByRole("button", { name: "确认加注" }).click();
    await expect(confirm.getByText(unsureText)).toBeVisible();
    await confirm.getByRole("button", { name: "返回" }).click();
    await dialog(page).getByRole("button", { name: "取消" }).click();
    await expect(page.getByRole("dialog")).toHaveCount(0);
    await openDialog(page);
    await expect(dialog(page).getByLabel("每份加多少")).toHaveValue("1.00");
    await expect(dialog(page).getByText(unsureFormText)).toBeVisible();
    await submit(page).click();
    await confirm.getByRole("button", { name: "确认加注" }).click();
    await expect(page.getByRole("dialog")).toHaveCount(0);
    expect(state.sent).toHaveLength(2);
    expect(state.sent[1]).toEqual(state.sent[0]);
    expect(state.sent[0]).toMatchObject({
      perShare: "1.00",
      maxAmount: "6.00",
    });
  });

  // The numbers by then would turn the same 加注 down: it goes again all
  // the same, and the answer is the first one's.
  const lostThenMoved: {
    what: string;
    before: Partial<PublicActivity>;
    after: Partial<PublicActivity>;
    fill: (box: ReturnType<typeof dialog>) => Promise<void>;
    question: string;
  }[] = [
    {
      what: "红包已经领完",
      before: {},
      after: {
        status: "ended",
        quantity: { mode: "exact", total: 10, claimed: 10, remaining: 0 },
        raise: undefined,
      },
      fill: (box) => box.getByLabel("加多少").fill("13"),
      question: "加金额 13.00 🐟？",
    },
    {
      what: "没领的份数少到不足 1 🐟",
      before: fixed,
      after: {
        quantity: { mode: "exact", total: 10, claimed: 9, remaining: 1 },
      },
      fill: (box) => box.getByLabel("每份加多少").fill("0.25"),
      question: "每份加 0.25 LDC，最多扣 1.50 🐟？",
    },
    {
      what: "就是这一笔把份数加满了",
      before: {
        quantity: { mode: "exact", total: 990, claimed: 4, remaining: 986 },
        reward: {
          mode: "fixed",
          totalAmount: "990.00",
          unitAmount: "1.00",
          count: 990,
        },
      },
      after: {
        quantity: { mode: "exact", total: 996, claimed: 4, remaining: 992 },
        reward: {
          mode: "fixed",
          totalAmount: "996.00",
          unitAmount: "1.00",
          count: 996,
        },
        raise: { ...raiseOn, count: 1, people: 1, amount: "6.00", shares: 6 },
      },
      fill: async (box) => {
        await box.getByRole("button", { name: /^加名额/ }).click();
        await box.getByLabel("加几份").fill("6");
      },
      question: "加名额 6 份，共扣 6.00 🐟？",
    },
  ];
  for (const { what, before, after, fill, question } of lostThenMoved)
    test(`回答丢了以后${what}：再按照样发原来那一笔`, async ({ page }) => {
      await mockSession(page, withFish);
      const state = await mockHongbao(
        page,
        publicActivity({ ...before, raise: raiseOn }),
      );
      state.answers = ["lost"];
      await openApp(page, path);
      await openDialog(page);
      await fill(dialog(page));
      await submit(page).click();
      const confirm = page.getByRole("dialog", { name: question });
      await expect(confirm).toBeVisible();
      state.activity = publicActivity({ ...before, raise: raiseOn, ...after });
      await confirm.getByRole("button", { name: "确认加注" }).click();
      await expect(confirm.getByText(unsureText)).toBeVisible();
      await confirm.getByRole("button", { name: "返回" }).click();
      await dialog(page).getByRole("button", { name: "取消" }).click();
      await expect(page.getByRole("dialog")).toHaveCount(0);
      // 加注 stays for it, though this 红包 may take no more.
      await openDialog(page);
      await expect(dialog(page).getByText(unsureFormText)).toBeVisible();
      await expect(submit(page)).not.toHaveAttribute("aria-disabled", "true");
      await submit(page).click();
      await confirm.getByRole("button", { name: "确认加注" }).click();
      // Back where it was opened: the page, or the 加注名单 once it has one.
      await expect(confirm).toHaveCount(0);
      await expect(dialog(page)).toHaveCount(0);
      expect(state.sent).toHaveLength(2);
      expect(state.sent[1]).toEqual(state.sent[0]);
    });

  test("没领的份数变少，服务器没收：框下面写服务器的原因和没有扣款，改了填的再按自己算的", async ({
    page,
  }) => {
    await mockSession(page, withFish);
    const state = await mockHongbao(
      page,
      publicActivity({ ...fixed, raise: raiseOn }),
    );
    const small = "没领的份数变少了，这笔加注不到 1 🐟。没有扣款。";
    state.answers = [{ status: 400, code: "RAISE_TOO_SMALL", message: small }];
    await openApp(page, path);
    await openDialog(page);
    const box = dialog(page);
    await box.getByLabel("每份加多少").fill("0.25");
    await submit(page).click();
    const confirm = page.getByRole("dialog", {
      name: "每份加 0.25 LDC，最多扣 1.50 🐟？",
    });
    await expect(confirm).toBeVisible();
    state.activity = publicActivity({
      ...fixed,
      raise: raiseOn,
      quantity: { mode: "exact", total: 10, claimed: 9, remaining: 1 },
    });
    await confirm.getByRole("button", { name: "确认加注" }).click();
    await expect(confirm).toHaveCount(0);
    await expect(note(page, small)).toBeVisible();
    await expect(note(page, "还没领的：1 份")).toBeVisible();
    await expect(submit(page)).toHaveAttribute("aria-disabled", "true");
    await box.getByLabel("每份加多少").fill("0.5");
    await expect(note(page, "每笔加注至少 1 🐟。")).toBeVisible();
    await expect(note(page, small)).toHaveCount(0);
  });

  test("领完了：写原因和没有扣款；数变了的写在框下面，框下面已经是新的数", async ({
    page,
  }) => {
    await mockSession(page, withFish);
    const state = await mockHongbao(
      page,
      publicActivity({ ...fixed, raise: raiseOn }),
    );
    const exhausted = "红包已经领完。没有扣款。";
    const changed = "红包刚刚有变化，请看过新的数字再确认。没有扣款。";
    state.answers = [
      { status: 409, code: "RAISE_CHANGED", message: changed },
      { status: 409, code: "RAISE_EXHAUSTED", message: exhausted },
    ];
    await openApp(page, path);
    await openDialog(page);
    const box = dialog(page);
    await box.getByRole("button", { name: /^加名额/ }).click();
    await box.getByLabel("加几份").fill("2");
    await submit(page).click();
    state.activity = publicActivity({
      ...fixed,
      raise: { ...raised, amount: "6.00" },
      reward: {
        mode: "fixed",
        totalAmount: "106.00",
        unitAmount: "11.00",
        count: 10,
      },
    });
    await page.getByRole("button", { name: "确认加注" }).click();
    await expect(note(page, changed)).toBeVisible();
    await expect(page.getByRole("dialog", { name: /共扣/ })).toHaveCount(0);
    await submit(page).click();
    const confirm = page.getByRole("dialog", {
      name: "加名额 2 份，共扣 22.00 🐟？",
    });
    await confirm.getByRole("button", { name: "确认加注" }).click();
    await expect(confirm.getByText(exhausted)).toBeVisible();
    // Each turned down for good: the next is a request of its own.
    expect(state.sent[0]?.requestId).not.toBe(state.sent[1]?.requestId);
    expect(state.sent[1]?.amount).toBe("22.00");
  });
});

test.describe("小消息和加注名单", () => {
  test("推送来的加注在那一行说四秒，接进已经到底的名单", async ({ page }) => {
    await mockSession(page, withFish);
    const state = await mockHongbao(
      page,
      publicActivity({
        raise: { ...raised, count: 2, people: 2, amount: "33.00" },
      }),
    );
    state.raises = [
      entry(1),
      entry(2, { kind: "shares", shares: 2, amount: "20.00" }),
    ];
    const sockets = await liveChannel(page);
    await openApp(page, path);
    await expect.poll(() => sockets.length).toBe(1);
    const push = (raises: RaiseEntry[], raise: PublicActivity["raise"]) =>
      sockets[0]?.send(
        JSON.stringify({
          type: "activity",
          activity: { ...state.activity, raise },
          raises,
        }),
      );
    const third = entry(3, { amount: "6.00", unit: "1.00" });
    const now = { ...raised, count: 3, people: 3, amount: "39.00" };
    push([third], now);
    await expect(shown(page, "加注人3 加注 6.00 LDC")).toBeVisible();
    // Another within the four seconds: in its place, counted anew.
    push([entry(4), entry(5)], { ...now, count: 5 });
    await expect(shown(page, "刚刚有 2 笔加注，共 26.00 LDC")).toBeVisible();
    state.raises = [...state.raises, third, entry(4), entry(5)];
    await expect(shown(page, "刚刚有 2 笔加注，共 26.00 LDC")).toHaveCount(0, {
      timeout: 8_000,
    });
    await listEntry(page).click();
    const panel = page.getByRole("dialog", { name: "加注名单 · 3 人" });
    await expect(
      panel.getByText("加注 5 笔，共 39.00 LDC", { exact: true }),
    ).toBeVisible();
    const rows = panel.locator("ol > li");
    await expect(rows).toHaveCount(5);
    await expect(rows.nth(0)).toContainText("13.00");
    await expect(rows.nth(0)).not.toContainText("加金额");
    await expect(rows.nth(1)).toContainText("2 份，共 20.00");
    await expect(rows.nth(2)).toContainText("每份加 1.00，共 6.00");
    const reads = state.listReads;
    push([entry(6, { amount: "7.00" })], {
      ...now,
      count: 6,
      people: 4,
      amount: "46.00",
    });
    const updated = page.getByRole("dialog", { name: "加注名单 · 4 人" });
    await expect(updated.locator("ol > li")).toHaveCount(6);
    await expect(updated.locator("ol > li").last()).toContainText("7.00");
    expect(state.listReads).toBe(reads);
  });

  test("模糊的红包：红包作者自己加的，小消息写数；打开弹窗时再读一次没领的份数", async ({
    page,
  }) => {
    await mockSession(page, author);
    const numbers = managed({ claimedCount: 4, totalCount: 10 });
    const state = await mockHongbao(
      page,
      publicActivity({
        quantity: { mode: "fuzzy", level: "plenty" },
        reward: {
          mode: "random",
          algorithm: "double_mean_v1",
          totalAmount: "100.00",
        },
        raise: { ...raiseOn, everyone: false },
      }),
      { managed: numbers },
    );
    state.after = (current) => ({
      ...current,
      raise: { ...raiseOn, everyone: false, count: 1, people: 1 },
    });
    const sockets = await liveChannel(page);
    await openApp(page, path);
    await expect.poll(() => sockets.length).toBe(1);
    const push = (raises?: RaiseEntry[]) =>
      sockets[0]?.send(
        JSON.stringify({ type: "activity", activity: state.activity, raises }),
      );
    push();
    numbers.claimedCount = 7;
    await openDialog(page);
    await expect(note(page, "还没领的：3 份")).toBeVisible();
    await dialog(page).getByLabel("加多少").fill("13");
    await submit(page).click();
    await page.getByRole("button", { name: "确认加注" }).click();
    await expect(page.getByRole("dialog")).toHaveCount(0);
    const said = shown(page, `${viewer.displayName} 加注 13.00 LDC`);
    await expect(said).toBeVisible();
    // The push of the same one has no numbers: what was said stays.
    const [made] = state.raises;
    if (!made) throw new Error("no 加注 was made");
    const { amount: _amount, shares: _shares, ...plain } = made;
    state.activity = { ...state.activity, title: "推送来的标题" };
    push([plain]);
    await expect(shown(page, "推送来的标题").first()).toBeVisible();
    await expect(said).toBeVisible();
    await expect(page.getByText("给这个红包加注了")).toHaveCount(0);
  });

  test("没到底时新的一笔只改笔数；限时开奖的名单弹窗里没有加注", async ({
    page,
  }) => {
    await mockSession(page, withFish);
    const state = await mockHongbao(
      page,
      publicActivity({ ...draw, raise: { ...raised, count: 45 } }),
    );
    state.raises = Array.from({ length: 45 }, (_, at) =>
      entry(at + 1, { kind: "shares", shares: 1, amount: "40.00" }),
    );
    await openApp(page, path);
    await page.locator("#roster-entry").click();
    const panel = page.getByRole("dialog", { name: /^报名名单/ });
    await expect(panel).toBeVisible();
    await expect(panel.getByRole("button", { name: /^中奖名单/ })).toHaveCount(
      0,
    );
    await expect(panel.getByRole("button", { name: /^加注/ })).toHaveCount(0);
    expect(state.listReads).toBe(0);
    await page.keyboard.press("Escape");
    await expect(page.getByRole("dialog")).toHaveCount(0);
    await listEntry(page).click();
    const list = listDialog(page);
    await expect(list.locator("ol > li").first()).toContainText(
      "1 个中奖名额，共 40.00",
    );
    // Near its end, the next twenty; at the end, how many in all.
    await list.locator(".view-scroll").evaluate(async (element) => {
      for (let step = 0; step < 40; step += 1) {
        element.scrollTop = element.scrollHeight;
        await new Promise((resolve) => setTimeout(resolve, 50));
      }
    });
    await expect(list.locator("ol > li")).toHaveCount(45);
    await expect(shown(page, "共 45 笔").first()).toBeVisible();
  });
});

function creditedTopup(): BalanceTopup {
  return {
    id: "66666666-7777-4888-8999-000000000000",
    businessNo: "hb.lafi.sh_in_0123456789abcdef0123456789abcdef",
    externalOrderId: null,
    status: "credited",
    flag: null,
    debitMinor: 2_000,
    feeMinor: 0,
    creditMinor: 2_000,
    feePercent: 0,
    createdAt: Date.now() - 60_000,
    payableUntil: Date.now() + 9 * 60_000,
    creditedAt: Date.now() - 30_000,
    creditedBy: "auto",
    lastCheckedAt: null,
  };
}

function managed(extra: Partial<ManagedActivity> = {}): ManagedActivity {
  return {
    id,
    title: "周末红包",
    rewardType: "ldc",
    funding: "balance",
    participationMode: "direct",
    forceDedicated: false,
    status: "active",
    version: 3,
    createdAt: new Date(Date.now() - 600_000).toISOString(),
    openedAt: new Date(Date.now() - 300_000).toISOString(),
    deadlineAt: new Date(Date.now() + 3_600_000).toISOString(),
    topicUrl: null,
    totalCount: 10,
    claimedCount: 1,
    reward: {
      mode: "random",
      algorithm: "double_mean_v1",
      totalAmount: "100.00",
      count: 10,
    },
    author: profile(author),
    config: {
      ...emptyActivityInput(),
      title: "周末红包",
      funding: "balance",
      merchantId: "",
      participationMode: "direct",
      allocation: "random",
      money: {
        mode: "random",
        algorithm: "double_mean_v1",
        totalAmount: "100.00",
        count: 10,
      },
    },
    ...extra,
  } as ManagedActivity;
}

test.describe("红包记录和编辑页", () => {
  async function mockHistory(page: Page, raisedCount: number) {
    await mockSession(page, withFish);
    await page.route("**/api/me/history-summary", (route) =>
      route.fulfill({
        json: {
          initiatedCount: 2,
          participatedCount: 0,
          sentAmount: "0.00",
          receivedAmount: "0.00",
          ...(raisedCount > 0 ? { raisedCount } : {}),
        },
      }),
    );
    await page.route("**/api/me/activities?**", (route) => {
      const { author: _author, config: _config, ...summary } = managed();
      return route.fulfill({
        json: {
          items: [
            {
              ...summary,
              title: "加过注的红包",
              reward: {
                ...summary.reward,
                mode: "random",
                totalAmount: "130.00",
              },
              raise: { amount: "30.00", people: 3, count: 5 },
            },
            {
              ...summary,
              id: "77777777-8888-4999-8aaa-bbbbbbbbbbbb",
              title: "没人加注的红包",
            },
          ],
          nextCursor: null,
          total: 2,
          statusCounts: { all: 2, active: 2, draft: 0, ended: 0, archived: 0 },
        } satisfies ActivityList,
      });
    });
    await page.route("**/api/me/participations?**", (route) =>
      route.fulfill({
        json: { items: [], nextCursor: null, total: 0 } as ParticipationList,
      }),
    );
  }

  test("我发的写含加注；没加过注的人没有我加注的", async ({ page }) => {
    await mockHistory(page, 0);
    await openApp(page, "/history?tab=raised");
    const rows = page.locator("main li");
    await expect(rows.nth(0)).toContainText("含加注 30.00（3 人）");
    await expect(rows.nth(1)).toContainText("没人加注的红包");
    await expect(rows.nth(1)).not.toContainText("含加注");
    await expect(page.getByRole("button", { name: /^我加注的/ })).toHaveCount(
      0,
    );
  });

  test("我加注的：新的在上，读失败能重试，点开是那个红包", async ({ page }) => {
    await mockHistory(page, 2);
    await mockHongbao(page, publicActivity({ raise: raised }));
    const mine = (
      seq: number,
      title: string,
      extra: Partial<MyRaise>,
    ): MyRaise => ({
      id: `mine-${seq}`,
      seq,
      kind: "amount",
      at: Date.now() - seq * 60_000,
      amount: "13.00",
      shares: 0,
      activity: { id, title, status: "active", author: profile(author) },
      ...extra,
    });
    let failing = true;
    await page.route("**/api/me/raises**", (route) =>
      failing
        ? route.fulfill({ status: 500, json: {} })
        : route.fulfill({
            json: {
              items: [
                mine(1, "新的那个", {
                  kind: "shares",
                  shares: 2,
                  amount: "20.00",
                }),
                mine(2, "早的那个", {}),
              ],
              nextCursor: null,
            },
          }),
    );
    await openApp(page, "/history");
    await page.getByRole("button", { name: /^我加注的/ }).click();
    await expect(page.getByRole("button", { name: "重试" })).toBeVisible();
    failing = false;
    await page.getByRole("button", { name: "重试" }).click();
    const rows = page.locator("main li");
    // Whose 红包 and what was added; its 🐟 and the 红包's state at the right.
    await expect(rows.nth(0)).toContainText("的红包 · 加名额 2 份");
    await expect(rows.nth(0)).toContainText("20.00🐟");
    await expect(rows.nth(0)).toContainText("进行中");
    await expect(rows.nth(1)).toContainText("的红包 · 加金额");
    await expect(rows.nth(1)).toContainText("13.00🐟");
    expect(new URL(page.url()).searchParams.get("tab")).toBe("raised");
    await rows.nth(1).getByRole("link").click();
    await expectPath(page, path);
  });

  test("编辑页锁住的发多少下面写现在一共多少", async ({ page }) => {
    await mockSession(page, author);
    await mockHongbao(page, publicActivity({ raise: raised }), {
      managed: managed({
        totalCount: 12,
        raise: { amount: "30.00", people: 3, count: 5 },
      }),
    });
    await openApp(page, `${path}/📝`);
    await page.getByRole("button", { name: /发多少/ }).click();
    await expect(
      shown(page, "含加注 30.00，现在共 130.00 LDC · 12 份"),
    ).toBeVisible();
  });
});
