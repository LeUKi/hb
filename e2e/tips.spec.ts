import { expect, type Page, test } from "@playwright/test";
import type {
  PublicTipCard,
  Tip,
  TipCard,
  TipViewer,
} from "../packages/contracts/src";
import { csrfToken, mockSession, openApp, viewer } from "./support/app";

// 打赏 (docs/tip-design.md) against a mocked API: a card on its ☕ page
// tipped from 🐟额 to done, a Credit 站 link with its manual check, a guest
// who only gets Credit 站, and 我的打赏 with the PLUS tag and its cards.

// Times are shown in the viewer's own zone.
test.use({ timezoneId: "Asia/Shanghai" });

const owner = { username: "lafish", displayName: "lafish", avatarUrl: null };
// 咖啡, as 红包站 serves it (apps/api/src/tips/palettes.ts).
const coffee = {
  light: { accent: "#9a5b23", ink: "#7a4515", button: "#9a5b23" },
  dark: { accent: "#e0a066", ink: "#f2c595", button: "#9a5b23" },
};

function card(extra: Partial<PublicTipCard> = {}): PublicTipCard {
  return {
    code: "k7Q2mX",
    version: 3,
    active: true,
    owner,
    style: "standard",
    palette: "coffee",
    colors: coffee,
    prompt: "觉得有用的话，请我喝杯咖啡",
    amounts: [1, 5, 10, 20].map((n) => ({ amountMinor: n * 100, label: "" })),
    defaultIndex: 2,
    allowOther: true,
    goal: null,
    tipperCount: 2,
    recent: null,
    top: null,
    ...extra,
  };
}

function signedInViewer(extra: Partial<TipViewer> = {}): TipViewer {
  return {
    signedIn: true,
    own: false,
    methods: {
      checkout: { available: true, reason: null },
      merchant: null,
      balance: { availableMinor: 3230 },
    },
    passwordFree: true,
    paused: false,
    capEndpoint: null,
    ...extra,
  };
}

function tip(extra: Partial<Tip> = {}): Tip {
  return {
    id: "aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee",
    card: { code: "k7Q2mX", name: null },
    direction: "out",
    counterpart: owner,
    amountMinor: 1000,
    method: "balance",
    message: null,
    messageHidden: false,
    status: "done",
    notSentReason: null,
    via: "web",
    createdAt: Date.now(),
    doneAt: Date.now(),
    ...extra,
  };
}

async function mockCard(
  page: Page,
  view: { card: PublicTipCard; viewer: TipViewer },
) {
  await page.route("**/api/tip/k7Q2mX", (route) =>
    route.request().method() === "GET"
      ? route.fulfill({ json: view })
      : route.fallback(),
  );
}

const tipCard = (page: Page) => page.locator(".tip-card");

/** One of one's own cards, as 我的打赏 lists it. */
function ownCard(code: string, name: string, extra: Partial<TipCard> = {}) {
  const { owner: _o, recent: _r, top: _t, ...rest } = card();
  return {
    ...rest,
    code,
    name,
    showRecent: false,
    showTop: false,
    link: { kind: "none" },
    createdAt: Date.now(),
    updatedAt: Date.now(),
    stoppedAt: null,
    stoppedByAdmin: false,
    stopReason: null,
    week: { count: 6, amountMinor: 5800 },
    ...extra,
  } satisfies TipCard;
}

type Stats = {
  count: number;
  people: number;
  guests: number;
  amountMinor: number;
  balanceMinor: number;
};

/** 我的打赏: its cards, and what 收到的 and 我打赏的 list. */
async function mockMine(
  page: Page,
  mine: {
    cards: TipCard[];
    limit?: number;
    incoming?: Tip[];
    outgoing?: Tip[];
    stats?: (method: string | null) => Stats;
  },
) {
  await mockSession(page, viewer);
  await page.route("**/api/me/tips", (route) =>
    route.fulfill({
      json: {
        cards: mine.cards,
        used: mine.cards.filter((one) => one.active).length,
        limit: mine.limit ?? 3,
        enabled: true,
        plus: {
          plus: false,
          owner: false,
          invitedBy: null,
          since: null,
          features: null,
          featureCount: 7,
        },
        palettes: [{ id: "coffee", name: "咖啡", colors: coffee }],
        receiving: { available: true, reason: null },
      },
    }),
  );
  await page.route("**/api/me/tips/list/**", (route) => {
    const url = new URL(route.request().url());
    const incoming = url.pathname.endsWith("/in");
    const method = url.searchParams.get("method");
    return route.fulfill({
      json: {
        tips: (incoming ? mine.incoming : mine.outgoing) ?? [],
        stats: incoming ? (mine.stats?.(method) ?? null) : null,
        cursor: null,
      },
    });
  });
}

const uid = (n: number) =>
  `aaaaaaaa-bbbb-4ccc-8ddd-${String(n).padStart(12, "0")}`;
/** 🧾: a tip's own page. */
const tipHref = (id: string) => `/☕/k7Q2mX/🧾/${id}`;
/** 打赏记录, title and all. */
const recordsOf = (page: Page) =>
  page.locator("section").filter({ has: page.locator("#records") });

/** The answers of one tip's own page: its receipt, and what /check says. */
async function mockTipPage(
  page: Page,
  one: Tip,
  pay?: () => { tip: Tip; payUrl: string | null },
) {
  await page.route(`**/api/tip/k7Q2mX/tips/${one.id}/check`, (route) =>
    route.fulfill({ json: { tip: one, payUrl: null } }),
  );
  await page.route(`**/api/tip/k7Q2mX/tips/${one.id}/pay`, (route) => {
    expect(route.request().headers()["x-csrf-token"]).toBe(csrfToken);
    return route.fulfill({ json: pay?.() });
  });
  await page.route(`**/api/tip/k7Q2mX/tips/${one.id}`, (route) =>
    route.fulfill({
      json: {
        receipt: {
          id: one.id,
          card: { code: "k7Q2mX", owner, palette: "coffee" },
          amountMinor: one.amountMinor,
          method: one.method,
          status: one.status,
          createdAt: one.createdAt,
          doneAt: one.doneAt,
        },
      },
    }),
  );
}

test.describe("打赏", () => {
  test("☕ 页面：选数额，选🐟额，确认后打赏完成；请求带着卡的版本和数额", async ({
    page,
  }) => {
    await mockSession(page, viewer);
    await mockCard(page, { card: card(), viewer: signedInViewer() });
    const bodies: unknown[] = [];
    await page.route("**/api/tip/k7Q2mX", (route) => {
      if (route.request().method() !== "POST") return route.fallback();
      expect(route.request().headers()["x-csrf-token"]).toBe(csrfToken);
      bodies.push(route.request().postDataJSON());
      return route.fulfill({
        json: { tip: tip({ amountMinor: 2000 }), payUrl: null },
      });
    });
    await openApp(page, "/☕/k7Q2mX");
    await expect(
      page.getByRole("heading", { name: "打赏 lafish" }),
    ).toBeVisible();
    await expect(tipCard(page)).toContainText("打赏 10 LDC");
    await tipCard(page).getByRole("button", { name: /^20/ }).click();
    await expect(tipCard(page)).toContainText("打赏 20 LDC");
    await tipCard(page)
      .getByRole("button", { name: /打赏 20 LDC/ })
      .click();
    await expect(tipCard(page)).toContainText("20 LDC 打赏给 @lafish");
    await tipCard(page).getByRole("button", { name: /🐟额/ }).click();
    const confirm = tipCard(page).getByRole("button", { name: "确认打赏" });
    await expect(tipCard(page)).toContainText("从你的🐟额转出，不能撤回");
    await expect(confirm).toBeEnabled();
    await confirm.click();
    await expect(tipCard(page)).toContainText("已打赏 20 🐟");
    expect(bodies[0]).toMatchObject({
      cardVersion: 3,
      amount: "20.00",
      method: "balance",
    });
  });

  test("Credit 站：生成链接在新页面打开，查了还没付就倒数 5 秒", async ({
    page,
    context,
  }) => {
    await mockSession(page, viewer);
    await mockCard(page, { card: card(), viewer: signedInViewer() });
    await page.route("**/api/tip/k7Q2mX", (route) =>
      route.request().method() === "POST"
        ? route.fulfill({
            json: {
              tip: tip({ method: "checkout", status: "pending", doneAt: null }),
              payUrl: "https://credit.example.test/paying?order_no=1",
            },
          })
        : route.fallback(),
    );
    await page.route("**/api/tip/k7Q2mX/tips/*/check", (route) =>
      route.fulfill({
        json: {
          tip: tip({ method: "checkout", status: "pending", doneAt: null }),
          payUrl: null,
        },
      }),
    );
    await context.route("https://credit.example.test/**", (route) =>
      route.fulfill({ body: "<title>Credit</title>" }),
    );
    await openApp(page, "/☕/k7Q2mX");
    await tipCard(page)
      .getByRole("button", { name: /打赏 10 LDC/ })
      .click();
    await tipCard(page)
      .getByRole("button", { name: /Credit 站/ })
      .click();
    const open = tipCard(page).getByRole("button", {
      name: "去 Credit 站付款 ↗",
    });
    await expect(open).toBeVisible();
    const popup = page.waitForEvent("popup");
    await open.click();
    expect((await popup).url()).toContain("credit.example.test");
    await expect(tipCard(page)).toContainText("等你在新页面付款…");
    await tipCard(page)
      .getByRole("button", { name: "我付好了，查一下" })
      .click();
    await expect(tipCard(page)).toContainText("还没查到这笔付款");
    await expect(
      tipCard(page).getByRole("button", { name: /再查一下（/ }),
    ).toBeDisabled();
  });

  // tip-design §5: “过期了按“‹”回去重新生成（换一个新单号）” (sweep
  // 2026-11-21, TIP-REGEN).
  test("Credit 站：链接过期了，按 ‹ 回去再点 Credit 站就换一个新单号；加了留言也是新的一笔", async ({
    page,
    context,
  }) => {
    await mockSession(page, viewer);
    await mockCard(page, { card: card(), viewer: signedInViewer() });
    const bodies: { requestId: string; message?: string }[] = [];
    const tips = new Map<string, string>();
    await page.route("**/api/tip/k7Q2mX", (route) => {
      if (route.request().method() !== "POST") return route.fallback();
      const body = route.request().postDataJSON();
      bodies.push(body);
      const known = tips.get(body.requestId);
      if (!known) {
        const id = `aaaaaaaa-bbbb-4ccc-8ddd-${String(tips.size + 1).padStart(12, "0")}`;
        tips.set(body.requestId, id);
        return route.fulfill({
          json: {
            tip: tip({
              id,
              method: "checkout",
              status: "pending",
              doneAt: null,
            }),
            payUrl: `https://credit.example.test/paying?order_no=${id}`,
          },
        });
      }
      // The same request again: its order has expired at Credit 站.
      return route.fulfill({
        json: {
          tip: tip({
            id: known,
            method: "checkout",
            status: "unpaid",
            doneAt: null,
          }),
          payUrl: null,
        },
      });
    });
    await page.route("**/api/tip/k7Q2mX/tips/*/check", (route) =>
      route.fulfill({
        json: {
          tip: tip({ method: "checkout", status: "pending", doneAt: null }),
          payUrl: null,
        },
      }),
    );
    await context.route("https://credit.example.test/**", (route) =>
      route.fulfill({ body: "<title>Credit</title>" }),
    );
    // One step at a time: the last one has slid out.
    const settled = () =>
      expect(tipCard(page).locator("[data-step]")).toHaveCount(1);
    const back = async () => {
      await settled();
      await tipCard(page).getByRole("button", { name: "返回" }).click();
    };
    await openApp(page, "/☕/k7Q2mX");
    await tipCard(page)
      .getByRole("button", { name: /打赏 10 LDC/ })
      .click();
    await tipCard(page)
      .getByRole("button", { name: /^Credit 站/ })
      .click();
    const open = tipCard(page).getByRole("button", {
      name: "去 Credit 站付款 ↗",
    });
    await expect(open).toBeVisible();
    const popup = page.waitForEvent("popup");
    await open.click();
    await (await popup).close();
    await expect(tipCard(page)).toContainText("等你在新页面付款…");
    // ‹, Credit 站 again: the old request says 没付, a new one links anew,
    // to be opened, not “再打开”.
    await back();
    await tipCard(page)
      .getByRole("button", { name: /^Credit 站/ })
      .click();
    await expect(open).toBeVisible();
    expect(bodies).toHaveLength(3);
    expect(bodies[1]?.requestId).toBe(bodies[0]?.requestId);
    expect(bodies[2]?.requestId).not.toBe(bodies[0]?.requestId);
    // ‹, a 留言, Credit 站: not under the last request, which would refuse
    // other content.
    await back();
    await tipCard(page).getByRole("button", { name: "＋留言" }).click();
    await tipCard(page).getByRole("textbox", { name: "留言" }).fill("加油");
    await tipCard(page).getByRole("button", { name: "好" }).click();
    await tipCard(page)
      .getByRole("button", { name: /^Credit 站/ })
      .click();
    await expect(open).toBeVisible();
    expect(bodies).toHaveLength(4);
    expect(bodies[3]).toMatchObject({ message: "加油" });
    expect(bodies[3]?.requestId).not.toBe(bodies[2]?.requestId);
  });

  // A 🐟额 tip whose answer never came may have gone through: tried again,
  // it is the same request, so it cannot go out twice; the card says it
  // could not reach 红包站, not the browser's “Failed to fetch” (sweep
  // 2026-11-21, TIP-REGEN, TIP-RAW-ERRORS).
  test("🐟额 没等到回答：说连不上红包站；回去再确认还是同一笔", async ({
    page,
  }) => {
    await mockSession(page, viewer);
    await mockCard(page, { card: card(), viewer: signedInViewer() });
    const bodies: { requestId: string }[] = [];
    await page.route("**/api/tip/k7Q2mX", (route) => {
      if (route.request().method() !== "POST") return route.fallback();
      bodies.push(route.request().postDataJSON());
      return route.abort();
    });
    const settled = () =>
      expect(tipCard(page).locator("[data-step]")).toHaveCount(1);
    const confirmBalance = async () => {
      await tipCard(page).getByRole("button", { name: /🐟额/ }).click();
      const confirm = tipCard(page).getByRole("button", { name: "确认打赏" });
      await expect(confirm).toBeEnabled();
      await confirm.click();
      await expect(tipCard(page)).toContainText("连不上红包站，请再试一次。");
    };
    await openApp(page, "/☕/k7Q2mX");
    await tipCard(page)
      .getByRole("button", { name: /打赏 10 LDC/ })
      .click();
    await confirmBalance();
    await settled();
    await tipCard(page).getByRole("button", { name: "返回" }).click();
    await confirmBalance();
    expect(bodies).toHaveLength(2);
    expect(bodies[1]?.requestId).toBe(bodies[0]?.requestId);
  });

  test("其他数额：带千位分隔的照常认，卡上写的带分隔，发出去的不带", async ({
    page,
  }) => {
    await mockSession(page, viewer);
    await mockCard(page, {
      card: card(),
      viewer: signedInViewer({
        methods: {
          checkout: { available: true, reason: null },
          merchant: null,
          balance: { availableMinor: 200_000 },
        },
      }),
    });
    const bodies: { amount: string }[] = [];
    await page.route("**/api/tip/k7Q2mX", (route) => {
      if (route.request().method() !== "POST") return route.fallback();
      bodies.push(route.request().postDataJSON());
      return route.fulfill({
        json: { tip: tip({ amountMinor: 123_400 }), payUrl: null },
      });
    });
    await openApp(page, "/☕/k7Q2mX");
    const shown = tipCard(page);
    await shown.getByRole("button", { name: /^其他/ }).click();
    await expect(shown.getByText("1–2,000 LDC")).toBeVisible();
    await shown.getByLabel("其他数额").fill("1,234");
    await shown.getByRole("button", { name: "下一步" }).click();
    await expect(shown).toContainText("1,234 LDC 打赏给 @lafish");
    await shown.getByRole("button", { name: /🐟额/ }).click();
    await shown.getByRole("button", { name: "确认打赏" }).click();
    await expect(shown).toContainText("已打赏 1,234 🐟");
    expect(bodies[0]?.amount).toBe("1234.00");
  });

  test("没登录的人只能去 Credit 站付", async ({ page }) => {
    await mockSession(page, null);
    await mockCard(page, {
      card: card(),
      viewer: signedInViewer({
        signedIn: false,
        methods: {
          checkout: { available: true, reason: null },
          merchant: null,
          balance: null,
        },
        capEndpoint: "https://cap.example.test/hb/scope/tip:k7Q2mX/",
      }),
    });
    await openApp(page, "/☕/k7Q2mX");
    await tipCard(page)
      .getByRole("button", { name: /打赏 10 LDC/ })
      .click();
    await expect(
      tipCard(page).getByRole("button", { name: /去 Credit 站付/ }),
    ).toBeVisible();
    await expect(
      tipCard(page).getByRole("button", { name: /🐟额/ }),
    ).toHaveCount(0);
  });

  test("我的打赏：标题旁是 PLUS 标签，只写用了几张；卡片的预览放在最后", async ({
    page,
  }) => {
    await mockSession(page, viewer);
    const mine: TipCard = {
      ...card(),
      name: "个人页",
      showRecent: false,
      showTop: false,
      link: { kind: "profile" },
      createdAt: Date.now(),
      updatedAt: Date.now(),
      stoppedAt: null,
      stoppedByAdmin: false,
      stopReason: null,
      week: { count: 6, amountMinor: 5800 },
    };
    const {
      owner: _o,
      recent: _r,
      top: _t,
      ...rest
    } = mine as TipCard & PublicTipCard;
    await page.route("**/api/me/tips", (route) =>
      route.fulfill({
        json: {
          cards: [rest],
          used: 1,
          limit: 3,
          enabled: true,
          plus: {
            plus: false,
            owner: false,
            invitedBy: null,
            since: null,
            features: null,
            featureCount: 7,
          },
          palettes: [{ id: "coffee", name: "咖啡", colors: coffee }],
          receiving: { available: true, reason: null },
        },
      }),
    );
    await page.route("**/api/me/tips/list/**", (route) =>
      route.fulfill({
        json: {
          tips: [],
          stats: {
            count: 0,
            people: 0,
            guests: 0,
            amountMinor: 0,
            balanceMinor: 0,
          },
          cursor: null,
        },
      }),
    );
    await openApp(page, "/tips");
    await expect(page.getByRole("heading", { name: /我的打赏/ })).toBeVisible();
    await expect(page.getByText("用了 1 张，最多 3 张")).toBeVisible();
    await expect(page.getByText(/标准 · 咖啡/)).toBeVisible();
    await expect(page.getByText("开通🐟额 PLUS 能有")).toHaveCount(0);
    const panel = page
      .locator("li, section")
      .filter({ hasText: "个人页" })
      .first();
    await expect(panel).toBeVisible();
    // The preview comes after the name and the buttons.
    const order = await page.evaluate(() => {
      const preview = document.querySelector(".tip-card");
      const edit = [...document.querySelectorAll("a")].find(
        (link) => link.textContent?.trim() === "编辑",
      );
      return preview && edit
        ? edit.compareDocumentPosition(preview) &
            Node.DOCUMENT_POSITION_FOLLOWING
        : 0;
    });
    expect(order).toBeTruthy();
  });

  test("新建打赏卡：配色是红包站给的，第一套是默认，选了预览就换色", async ({
    page,
  }) => {
    await mockSession(page, viewer);
    const sea = {
      light: { accent: "#1d6f8a", ink: "#11536a", button: "#1a6680" },
      dark: { accent: "#5cc4e6", ink: "#a6e2f4", button: "#1a6680" },
    };
    await page.route("**/api/me/tips", (route) =>
      route.fulfill({
        json: {
          cards: [],
          used: 0,
          limit: 3,
          enabled: true,
          plus: {
            plus: false,
            owner: false,
            invitedBy: null,
            since: null,
            features: null,
            featureCount: 7,
          },
          palettes: [
            { id: "coffee", name: "咖啡", colors: coffee },
            { id: "sea", name: "海盐", colors: sea },
          ],
          receiving: { available: false, reason: "no_merchant" },
        },
      }),
    );
    await openApp(page, "/tips/new");
    // No LDC 商户: creating is not held back, but it says what that means.
    await expect(page.getByText("还没有配置 LDC 商户")).toBeVisible();
    await expect(
      page.getByRole("link", { name: "去配置商户" }),
    ).toHaveAttribute("href", "/merchant");
    // Each set of choices says what it chooses.
    await expect(page.getByText("样式", { exact: true })).toBeVisible();
    await expect(page.getByText("这张卡贴在哪")).toBeVisible();
    const accent = () =>
      tipCard(page).evaluate((card) =>
        (card as HTMLElement).style.getPropertyValue("--tp-accent"),
      );
    await expect(page.getByRole("button", { name: "咖啡" })).toHaveAttribute(
      "aria-pressed",
      "true",
    );
    await expect.poll(accent).toBe(coffee.light.accent);
    await page.getByRole("button", { name: "海盐" }).click();
    await expect.poll(accent).toBe(sea.light.accent);
  });

  test("作者看自己的卡：能一路点到最后一步，看到别人能用哪些付法，最后一步才拦下", async ({
    page,
  }) => {
    await mockSession(page, viewer);
    await mockCard(page, {
      card: card(),
      viewer: signedInViewer({
        own: true,
        methods: {
          checkout: { available: true, reason: null },
          merchant: null,
          balance: null,
        },
      }),
    });
    let posted = 0;
    await page.route("**/api/tip/k7Q2mX", (route) => {
      if (route.request().method() === "POST") posted += 1;
      return route.fallback();
    });
    await openApp(page, "/☕/k7Q2mX");
    await expect(tipCard(page)).toContainText(
      "你自己的打赏卡：点开看别人看到的样子",
    );
    // On the page too: a narrow card has no room for it.
    await expect(page.getByText(/^这是你自己的打赏卡/)).toHaveText(
      "这是你自己的打赏卡，可以点开看别人看到的样子，不会真的打赏。",
    );
    await tipCard(page)
      .getByRole("button", { name: /打赏 10 LDC/ })
      .click();
    await tipCard(page)
      .getByRole("button", { name: /Credit 站/ })
      .click();
    await expect(tipCard(page)).toContainText(
      "这是你自己的打赏卡，不能打赏自己。别人到这一步会去 Credit 站付款。",
    );
    expect(posted).toBe(0);
    // Stopped, it does not open, so nothing says it can be.
    await mockCard(page, {
      card: card({ active: false }),
      viewer: signedInViewer({ own: true }),
    });
    await page.reload();
    await expect(page.getByText(/^这是你自己的打赏卡/)).toHaveText(
      "这是你自己的打赏卡。",
    );
    await expect(tipCard(page)).toContainText("这张打赏卡已停用");
  });

  test("作者没开通收款：别人看卡就写着暂时不能打赏，作者自己点进去看到原因", async ({
    page,
  }) => {
    await mockSession(page, null);
    const nothing = {
      checkout: { available: false, reason: "no_merchant" as const },
      merchant: null,
      balance: null,
    };
    await mockCard(page, {
      card: card(),
      viewer: signedInViewer({ signedIn: false, methods: nothing }),
    });
    await openApp(page, "/☕/k7Q2mX");
    await expect(tipCard(page)).toContainText("作者还没开通收款，暂时不能打赏");
    await expect(
      tipCard(page).getByRole("button", { name: /打赏 10 LDC/ }),
    ).toBeDisabled();
  });

  test("收到的：留言整条看得到，合计写明其中多少 🐟，游客另说；只看🐟额时合计就是 🐟", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    const long =
      "这期图寻太难了，猜了三个小时才发现是冰岛的一个小渔村，请喝咖啡继续加油更新下去别停啊";
    const from = { username: "xiaoman", displayName: "小满", avatarUrl: null };
    const incoming = { direction: "in", counterpart: from } as const;
    const named = { code: "k7Q2mX", name: "个人页" };
    await mockMine(page, {
      cards: [ownCard("k7Q2mX", "个人页")],
      incoming: [
        tip({
          id: uid(1),
          ...incoming,
          card: named,
          method: "checkout",
          message: long,
          createdAt: Date.UTC(2025, 9, 27, 13, 24),
        }),
        tip({
          id: uid(2),
          ...incoming,
          card: named,
          method: "checkout",
          status: "pending",
          doneAt: null,
        }),
        tip({
          id: uid(3),
          ...incoming,
          counterpart: null,
          card: named,
          method: "checkout",
          message: "从博客来的",
          messageHidden: true,
        }),
      ],
      stats: (method) =>
        method === "balance"
          ? {
              count: 2,
              people: 1,
              guests: 0,
              amountMinor: 3666,
              balanceMinor: 3666,
            }
          : {
              count: 6,
              people: 3,
              guests: 2,
              amountMinor: 104266,
              balanceMinor: 3666,
            },
    });
    await openApp(page, "/tips?range=all");
    const message = page.getByText(long);
    await expect(message).toBeVisible();
    expect(
      await message.evaluate(
        (line) =>
          line.scrollWidth <= line.clientWidth &&
          line.scrollHeight <= line.clientHeight,
      ),
    ).toBe(true);
    const row = page.getByRole("listitem").filter({ hasText: long });
    await expect(row).toContainText("+10 LDC");
    await expect(row).toContainText("Credit 站 · 个人页");
    await expect(row).toContainText("2025年10月27日 21:24");
    const waiting = page.getByRole("listitem").filter({ hasText: "等付款" });
    await expect(waiting).toHaveCount(1);
    await expect(waiting.getByRole("button", { name: /留言/ })).toHaveCount(0);
    const guest = page.getByRole("listitem").filter({ hasText: "游客" });
    await expect(guest).toContainText("没登录");
    await expect(guest).toContainText("已隐藏，只有你看得到。");
    await expect(guest.getByRole("button", { name: "显示留言" })).toBeVisible();
    const records = recordsOf(page);
    await expect(records).toContainText("另有游客打赏 2 次");
    await expect(records).toContainText("1,042.66 LDC");
    await expect(records).toContainText("其中 36.66 🐟");
    await page.getByRole("button", { name: "🐟额", exact: true }).click();
    await expect(records).toContainText("36.66 🐟");
    await expect(records).not.toContainText("其中");
  });

  test("隐藏留言没有成功：原因写在这一行下面", async ({ page }) => {
    await mockMine(page, {
      cards: [ownCard("k7Q2mX", "个人页")],
      incoming: [
        tip({
          id: uid(1),
          direction: "in",
          counterpart: null,
          card: { code: "k7Q2mX", name: "个人页" },
          message: "加油",
        }),
      ],
    });
    await page.route("**/api/me/tips/*/message", (route) => route.abort());
    await openApp(page, "/tips?range=all");
    const row = page.getByRole("listitem").filter({ hasText: "加油" });
    await row.getByRole("button", { name: "隐藏留言" }).click();
    await expect(row.getByRole("alert")).toHaveText(
      "隐藏留言没有完成：网络或服务出了问题。可以再试一次。",
    );
    await expect(row.getByRole("button", { name: "隐藏留言" })).toBeVisible();
  });

  test("我打赏的：点一行到这笔自己的页面，等付款的能接着付；返回回到原来的页签", async ({
    page,
    context,
  }) => {
    const waiting = tip({
      id: uid(1),
      method: "checkout",
      status: "pending",
      doneAt: null,
      message: "加油更新",
    });
    await mockMine(page, {
      cards: [],
      outgoing: [waiting, tip({ id: uid(2), amountMinor: 888 })],
    });
    await mockTipPage(page, waiting, () => ({
      tip: waiting,
      payUrl: "https://credit.example.test/paying?order_no=1",
    }));
    await context.route("https://credit.example.test/**", (route) =>
      route.fulfill({
        contentType: "text/html",
        body: "<title>Credit</title>",
      }),
    );
    await openApp(page, "/tips?tab=out&range=all");
    await expect(recordsOf(page)).toContainText("8.88 🐟");
    const row = page.getByRole("link", { name: /lafish.*等付款/ });
    await expect(row).toHaveAttribute("href", tipHref(uid(1)));
    await row.click();
    await expect(page).toHaveURL(new RegExp(`${encodeURI(tipHref(uid(1)))}$`));
    // The page being left has it too, on its row.
    await expect(
      page.getByRole("definition").getByText("“加油更新”"),
    ).toBeVisible();
    await expect(
      page.getByRole("button", { name: /^(查一下|\d+ 秒后再查)$/ }),
    ).toBeVisible();
    await expect(page.getByRole("link", { name: "重新打赏" })).toHaveCount(0);
    await page.getByRole("link", { name: "我的打赏" }).click();
    await expect(page).toHaveURL(/\/tips\?tab=out&range=all$/);
    await page.getByRole("link", { name: /lafish.*等付款/ }).click();
    await page.getByRole("button", { name: "去 Credit 站付款" }).click();
    await page.waitForURL("https://credit.example.test/**");
  });

  test("一笔打赏的页面：未付款的能重新打赏；用🐟额付的不说 Credit 站；别人看不到留言", async ({
    page,
  }) => {
    await mockSession(page, viewer);
    const unpaid = tip({
      id: uid(1),
      method: "checkout",
      status: "unpaid",
      doneAt: null,
    });
    await mockTipPage(page, unpaid);
    await openApp(page, tipHref(uid(1)));
    await expect(page.getByText("未付款", { exact: true })).toBeVisible();
    await expect(
      page.getByRole("button", { name: "去 Credit 站付款" }),
    ).toHaveCount(0);
    await expect(page.getByRole("link", { name: "重新打赏" })).toHaveAttribute(
      "href",
      "/☕/k7Q2mX",
    );
    // Not from 我的打赏: up is the card.
    await expect(page.getByRole("link", { name: "打赏 lafish" })).toBeVisible();

    await mockTipPage(page, tip({ id: uid(2), message: "给你" }));
    await openApp(page, tipHref(uid(2)));
    await expect(page.getByText("已经从🐟额转给 @lafish。")).toBeVisible();
    await expect(page.getByText("Credit 站")).toHaveCount(0);
    await expect(page.getByText("“给你”")).toBeVisible();
    await expect(page.getByRole("link", { name: "再打赏一次" })).toBeVisible();

    // Someone else with its address: /check says 留言已隐藏 to them at
    // most, and never whose it is.
    await mockTipPage(
      page,
      tip({
        id: uid(3),
        direction: "in",
        counterpart: null,
        method: "checkout",
        status: "pending",
        doneAt: null,
        message: "悄悄话",
      }),
    );
    await openApp(page, tipHref(uid(3)));
    await expect(
      page.getByRole("button", { name: "我付好了，查一下" }),
    ).toBeVisible();
    await expect(
      page.getByRole("button", { name: "去 Credit 站付款" }),
    ).toHaveCount(0);
    await expect(page.getByText("悄悄话")).toHaveCount(0);
  });

  test("一笔打赏的页面：付款链接失效了说明白，过了十分钟不再给，只给重新打赏", async ({
    page,
  }) => {
    await mockSession(page, viewer);
    const waiting = {
      method: "checkout",
      status: "pending",
      doneAt: null,
    } as const;
    // Turned down by Credit 站 on the way there: not opened, and 未付款.
    const fresh = tip({ id: uid(1), ...waiting });
    await mockTipPage(page, fresh, () => {
      fresh.status = "unpaid";
      return { tip: fresh, payUrl: null };
    });
    await openApp(page, tipHref(uid(1)));
    await page.getByRole("button", { name: "去 Credit 站付款" }).click();
    await expect(page.getByRole("alert")).toHaveText(
      "这个付款链接已经失效，没有打开 Credit 站。",
    );
    await expect(page.getByText("未付款", { exact: true })).toBeVisible();
    await expect(page.getByRole("link", { name: "重新打赏" })).toBeVisible();

    // No dead way to the cashier while it is still 等付款.
    await mockTipPage(
      page,
      tip({ id: uid(2), ...waiting, createdAt: Date.now() - 11 * 60_000 }),
    );
    await openApp(page, tipHref(uid(2)));
    await expect(page.getByText("等付款", { exact: true })).toBeVisible();
    await expect(page.getByRole("link", { name: "重新打赏" })).toBeVisible();
    await expect(
      page.getByRole("button", { name: "去 Credit 站付款" }),
    ).toHaveCount(0);
    // Kept focusable while it counts down.
    const ask = page.getByRole("button", { name: /查一下|正在查|秒后再查/ });
    await ask.focus();
    await page.keyboard.press("Enter");
    await expect(ask).toHaveAttribute("aria-disabled", "true");
    await expect(ask).toBeFocused();
  });

  test("我的打赏：在用三张起每张一行，先列三张，停用的收成一行；/tips#records 直接到记录", async ({
    page,
  }) => {
    await mockMine(page, {
      limit: 5,
      cards: [
        ...[1, 2, 3, 4, 5].map((n) =>
          ownCard(`abc22${n + 1}`, `第 ${n} 张`, {
            link: {
              kind: "topic",
              topicId: "1234567",
              title: null,
              url: "https://linux.do/t/topic/1234567",
            },
          }),
        ),
        ownCard("def222", "旧的", {
          active: false,
          stoppedAt: Date.now(),
          stoppedByAdmin: true,
          stopReason: "一句话里有广告",
        }),
      ],
      incoming: Array.from({ length: 12 }, (_, i) =>
        tip({
          id: uid(i + 1),
          direction: "in",
          counterpart: null,
          card: { code: "abc222", name: "第 1 张" },
        }),
      ),
    });
    await openApp(page, "/tips?range=all#records");
    await expect(
      page.getByRole("heading", { name: "打赏记录" }),
    ).toBeInViewport();
    await expect(tipCard(page)).toHaveCount(0);
    await expect(page.getByText("第 3 张", { exact: true })).toBeVisible();
    await expect(page.getByText("第 4 张", { exact: true })).toHaveCount(0);
    const more = page.getByRole("button", { name: "还有 2 张" });
    await expect(more).toHaveAttribute("aria-expanded", "false");
    await more.click();
    await expect(page.getByText("第 5 张", { exact: true })).toBeVisible();
    await expect(page.getByText("站长说：一句话里有广告")).toHaveCount(0);
    await page.getByRole("button", { name: "已停用 1 张" }).click();
    await expect(page.getByText("站长说：一句话里有广告")).toBeVisible();
    // As many as one may have: grey, and why.
    await expect(
      page.getByRole("button", { name: "新建打赏卡" }),
    ).toHaveAttribute("data-disabled", "true");
    await expect(page.getByText("已经用满，停用一张才能新建。")).toBeVisible();
  });

  test("我的打赏：在用的比能开的多（PLUS 被取消了），写要停几张才能新建", async ({
    page,
  }) => {
    await mockMine(page, {
      cards: Array.from({ length: 5 }, (_, i) =>
        ownCard(`abc22${i}`, `第 ${i + 1} 张`),
      ),
      limit: 3,
    });
    await openApp(page, "/tips");
    await expect(page.getByText("用了 5 张，最多 3 张")).toBeVisible();
    await expect(page.getByText("已经用满，停用 3 张才能新建。")).toBeVisible();
  });

  test("我的打赏：停用的都是站长停用的，不说可以启用", async ({ page }) => {
    const byAdmin = ownCard("def222", "旧的", {
      active: false,
      stoppedAt: Date.now(),
      stoppedByAdmin: true,
      stopReason: "一句话里有广告",
    });
    await mockMine(page, { cards: [byAdmin] });
    await openApp(page, "/tips");
    await expect(page.getByText("没有在用的打赏卡")).toBeVisible();
    await expect(page.getByText("可以新建一张。")).toBeVisible();
    // Opened at once: there is nothing else to see.
    await expect(page.getByText("站长说：一句话里有广告")).toBeVisible();
    const buttons = page.getByRole("group", { name: "旧的" });
    await expect(buttons.getByRole("link", { name: "编辑" })).toHaveAttribute(
      "href",
      "/tips/def222",
    );
    await expect(buttons.getByRole("button", { name: "启用" })).toHaveCount(0);
  });

  test("停用一张卡：它收进“已停用”，焦点留在打赏卡这一节", async ({ page }) => {
    const first = ownCard("abc222", "个人页", {
      link: {
        kind: "topic",
        topicId: "1234567",
        title: null,
        url: "https://linux.do/t/topic/1234567",
      },
    });
    const other = ownCard("abc223", "博客");
    await mockMine(page, { cards: [first, other] });
    await openApp(page, "/tips");
    await expect(tipCard(page)).toHaveCount(2);
    // Where it is put opens the topic.
    await expect(
      page.getByRole("link", { name: "贴在帖子 1234567" }),
    ).toHaveAttribute("href", "https://linux.do/t/topic/1234567");
    await expect(page.getByText("没有关联")).toHaveCount(0);
    const stopped = { ...first, active: false, stoppedAt: Date.now() };
    await page.route("**/api/me/tips/cards/abc222/stop", async (route) => {
      await mockMine(page, { cards: [stopped, other] });
      return route.fulfill({ json: { card: stopped } });
    });
    await page
      .getByRole("button", { name: "停用", exact: true })
      .first()
      .click();
    const folded = page.getByRole("button", { name: "已停用 1 张" });
    await expect(folded).toBeVisible();
    await expect(tipCard(page)).toHaveCount(1);
    await expect
      .poll(() => page.evaluate(() => document.activeElement === document.body))
      .toBe(false);
    await folded.click();
    await expect(page.getByRole("button", { name: "启用" })).toBeVisible();
  });

  test("窄的打赏卡：四个四位数的数额都写得全，有说明的小字不出框", async ({
    page,
  }) => {
    await mockSession(page, viewer);
    for (const [width, labels] of [
      [320, ["", "", "", ""]],
      [360, ["咖啡豆子", "一顿饭", "一顿大餐", "请大家吃"]],
    ] as const) {
      await mockCard(page, {
        card: card({
          amounts: [100_000, 120_000, 150_000, 200_000].map(
            (amountMinor, index) => ({
              amountMinor,
              label: labels[index] ?? "",
            }),
          ),
        }),
        viewer: signedInViewer(),
      });
      await page.setViewportSize({ width, height: 780 });
      await openApp(page, "/☕/k7Q2mX");
      const options = tipCard(page).locator(".tip-option:not(.tip-other)");
      await expect(options).toHaveCount(4);
      await expect(options.last()).toContainText("2,000");
      // 3px of the button on either side of each of its two lines.
      const least = await options.evaluateAll((buttons) =>
        Math.min(
          ...buttons.flatMap((button) => {
            const box = button.getBoundingClientRect();
            return [...button.children].map((line) => {
              const text = document.createRange();
              text.selectNodeContents(line);
              return (box.width - text.getBoundingClientRect().width) / 2;
            });
          }),
        ),
      );
      expect(least).toBeGreaterThanOrEqual(2.9);
    }
  });

  test("窄的打赏卡：那句话排两行，目标数字放不下时写百分比，都不盖到按钮", async ({
    page,
  }) => {
    await mockSession(page, viewer);
    await mockCard(page, { card: card(), viewer: signedInViewer() });
    await page.setViewportSize({ width: 390, height: 844 });
    await openApp(page, "/☕/k7Q2mX");
    const prompt = tipCard(page).locator(".tip-prompt");
    await expect(prompt).toHaveText("觉得有用的话，请我喝杯咖啡");
    expect(
      await prompt.evaluate(
        (line) =>
          line.scrollHeight <= line.clientHeight + 1 &&
          line.scrollWidth <= line.clientWidth,
      ),
    ).toBe(true);
    const height = (await tipCard(page).boundingBox())?.height;
    await page.unrouteAll();
    await mockSession(page, viewer);
    await mockCard(page, {
      card: card({
        goal: { amountMinor: 10_000_000, reachedMinor: 1_234_567 },
      }),
      viewer: signedInViewer(),
    });
    await page.reload();
    const shown = () =>
      tipCard(page)
        .locator(".tip-goal")
        .evaluate((line) => {
          const box = line.getBoundingClientRect();
          return [...line.children]
            .filter((part) => part.getBoundingClientRect().top < box.bottom - 1)
            .map((part) => ({
              text: part.textContent,
              bar: part.querySelector(".tip-bar")?.getBoundingClientRect()
                .width,
              over: part.getBoundingClientRect().right > box.right + 1,
            }))
            .filter((part) => (part.bar ?? 0) > 0);
        });
    await expect.poll(async () => (await shown())[0]?.text).toBe("12%");
    const [short] = await shown();
    expect(short?.bar).toBeGreaterThanOrEqual(24);
    expect(short?.over).toBe(false);
    expect((await tipCard(page).boundingBox())?.height).toBeCloseTo(
      height ?? 0,
      1,
    );
  });
});
