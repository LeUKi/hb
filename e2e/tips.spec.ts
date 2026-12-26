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
          stats: { count: 0, people: 0, amountMinor: 0 },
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
      const edit = [...document.querySelectorAll("button")].find(
        (button) => button.textContent?.trim() === "编辑",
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
    expect((await tipCard(page).boundingBox())?.height).toBe(height);
  });
});
