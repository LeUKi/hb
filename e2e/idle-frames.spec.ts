import { expect, type Page, test } from "@playwright/test";
import { encodeActivityEmoji } from "../packages/contracts/src";
import { mockSession, omniboxInput, openApp, viewer } from "./support/app";

// 闲着不画 (docs/redesign/09-idle-frames.md): a 红包 page left open, with
// its 附带网页 beside it, and the start page draw nothing once nobody is
// here. Every frame drawn draws the whole page again, with every live blur
// in it (§7), so a loop that never ends keeps the GPU busy (and the fans on).
// Loading looks (the skeleton's sheen, 开 while it waits) are allowed;
// nothing else may loop, and the page may change at most a few times a
// second (a clock ticking).

const id = "88888888-6666-4777-8888-999999999999";
const path = `/🧧/${encodeActivityEmoji(id)}`;
const now = Date.now();
const iso = (ms: number) => new Date(ms).toISOString();
const LOADING = new Set(["skeleton-sheen", "hb-seal-sheen-fast"]);

async function mock(page: Page) {
  await page.addInitScript(() =>
    localStorage.setItem("hb.page-sites", JSON.stringify(["game.example.com"])),
  );
  await page.route(`**/api/activities/${id}**`, (route) => {
    const rest = new URL(route.request().url()).pathname.slice(
      `/api/activities/${id}`.length,
    );
    if (rest === "")
      return route.fulfill({
        json: {
          activity: {
            id,
            title: "闲着不画",
            rewardType: "ldc",
            participationMode: "direct",
            status: "active",
            author: {
              id: "author-e2e",
              username: "xiaoman",
              displayName: "小满",
              avatarUrl: null,
            },
            forceDedicated: false,
            topicUrl: null,
            openedAt: iso(now - 600_000),
            deadlineAt: iso(now + 3_600_000),
            quantity: { mode: "exact", total: 5, claimed: 1, remaining: 4 },
            reward: {
              mode: "fixed",
              totalAmount: "0.50",
              unitAmount: "0.10",
              count: 5,
            },
            beforeInfo: "旁边是一个小游戏。",
            paymentMode: "simulation",
            rosterPreview: [],
            page: {
              url: "https://game.example.com/",
              host: "game.example.com",
              autoOpen: true,
            },
          },
        },
      });
    if (rest.startsWith("/participation") || rest === "/claim")
      return route.fulfill({ json: { claim: null, registration: null } });
    if (rest === "/passwords")
      return route.fulfill({
        json: { passwords: [], hiddenCount: 0, canSolve: false },
      });
    return route.fulfill({
      json: {
        items: [],
        nextCursor: null,
        titles: { highestClaimIds: [], lowestClaimIds: [] },
      },
    });
  });
  await page.route("https://game.example.com/**", (route) =>
    route.fulfill({
      contentType: "text/html; charset=utf-8",
      body: "<!doctype html><title>游戏</title><h1>小游戏</h1>",
    }),
  );
}

/** :root[data-awake]: someone is here (lib/awake.ts). */
const awake = (page: Page) =>
  page.evaluate(() => document.documentElement.hasAttribute("data-awake"));

/** Loops running now, other than the loading looks. */
const loops = (page: Page) =>
  page.evaluate(
    (loading) =>
      document
        .getAnimations()
        .filter(
          (animation) =>
            animation.playState === "running" &&
            animation.effect?.getTiming().iterations === Infinity &&
            !loading.includes((animation as CSSAnimation).animationName ?? ""),
        )
        .map((animation) => (animation as CSSAnimation).animationName ?? "?"),
    [...LOADING],
  );

/** How many times a second the page changes (MutationObserver batches), over `ms`. */
const changesPerSecond = (page: Page, ms: number) =>
  page.evaluate(
    (ms) =>
      new Promise<number>((resolve) => {
        let batches = 0;
        const observer = new MutationObserver(() => {
          batches += 1;
        });
        observer.observe(document, {
          subtree: true,
          childList: true,
          attributes: true,
          characterData: true,
        });
        setTimeout(() => {
          observer.disconnect();
          resolve((batches * 1000) / ms);
        }, ms);
      }),
    ms,
  );

test("闲着的红包页（旁边开着附带网页）不画：8 秒没人动以后没有一直循环的动画，每秒最多变几次；一动又醒", async ({
  page,
}) => {
  test.setTimeout(60_000);
  await page.setViewportSize({ width: 1440, height: 900 });
  await mockSession(page, viewer);
  await mock(page);
  await openApp(page, path);
  await expect(page.locator(".hb-seal").first()).toBeVisible();
  await expect(page.locator("iframe")).toBeAttached();
  // Awake at first: 开's sheen sweeps.
  expect(await awake(page)).toBe(true);
  // Nobody here for longer than AWAKE_MS (8 s).
  await page.waitForTimeout(9_500);
  expect(await awake(page)).toBe(false);
  expect(await loops(page)).toEqual([]);
  expect(await changesPerSecond(page, 3_000)).toBeLessThanOrEqual(5);
  // Someone moves the pointer: awake again, the sheen sweeps again.
  await page.mouse.move(200, 300);
  await page.mouse.move(240, 320);
  await expect.poll(() => awake(page)).toBe(true);
  await expect.poll(() => loops(page)).toContain("hb-seal-sheen");
});

// The start page's empty box says in turn what it takes, one each 2 s by
// the clock (02 §6). It goes on with nobody there (the user, 2026-11-22:
// the start page draws little); the 背景's glows under the window's glass
// still stop (09-idle-frames).
test("闲着的起始页：8 秒没人动以后背景的光停下，没有一直循环的动画；输入框的提示照常轮换", async ({
  page,
}) => {
  test.setTimeout(60_000);
  await page.setViewportSize({ width: 1440, height: 900 });
  await mockSession(page, viewer);
  await openApp(page, "/");
  // The moving placeholder drawn over the empty box (shell.spec.ts).
  const hint = omniboxInput(page).locator("xpath=preceding-sibling::div[1]");
  await expect(hint).toHaveText(/使用命令/);
  expect(await awake(page)).toBe(true);
  // Nobody here for longer than AWAKE_MS (8 s).
  await page.waitForTimeout(9_500);
  expect(await awake(page)).toBe(false);
  expect(await loops(page)).toEqual([]);
  const glows = () =>
    page
      .locator(".desktop-glow")
      .evaluateAll((spans) =>
        spans.map((span) => (span as HTMLElement).style.transform),
      );
  const before = await glows();
  expect(before).toHaveLength(3);
  // The hint goes on by the clock: within one period it moves on.
  const still = await hint.textContent();
  await expect(hint).not.toHaveText(still ?? "", { timeout: 3_000 });
  expect(await awake(page)).toBe(false);
  expect(await glows()).toEqual(before);
});

// 不闪 (09-idle-frames §5): with live blurs straight on the screen, Chrome on
// macOS now and then showed a frame half drawn. No screenshot sees that; this
// keeps the whole page drawn on its own first, every blur inside it.
test("看得见背景时整页先画完再交给屏幕，实时模糊都在里面；手机上不用", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await mockSession(page, viewer);
  await openApp(page, "/");
  const drawn = () =>
    page.evaluate(() => ({
      opacity: getComputedStyle(document.body).opacity,
      whole: getComputedStyle(document.body).filter,
      glass: getComputedStyle(
        document.querySelector(".window-glass") as Element,
      ).backdropFilter,
      outside: [...document.querySelectorAll("*")].filter(
        (el) =>
          getComputedStyle(el).backdropFilter !== "none" &&
          !document.body.contains(el),
      ).length,
      blurs: [...document.querySelectorAll("*")].filter(
        (el) => getComputedStyle(el).backdropFilter !== "none",
      ).length,
    }));
  const wide = await drawn();
  expect(wide.opacity).toBe("0.999");
  expect(wide.outside).toBe(0);
  expect(wide.blurs).toBeGreaterThan(0);
  // Never drawn in parts, or a blur at a part's edge leaves a line across
  // the window (09-idle-frames §7); the window's own glass blurs nothing.
  expect(wide.whole).toBe("blur(0px)");
  expect(wide.glass).toBe("saturate(1.4)");
  await page.setViewportSize({ width: 390, height: 844 });
  const phone = await drawn();
  expect(phone.opacity).toBe("1");
  expect(phone.whole).toBe("none");
});

// A game in the 附带网页 draws 60 times a second: while it shows, the site is
// not drawn whole with each of its frames (09-idle-frames §7).
test("附带网页露着时整页不跟着它每帧重画，看不见了又恢复", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await mockSession(page, viewer);
  await mock(page);
  await openApp(page, path);
  await expect(page.locator("iframe")).toBeAttached();
  const whole = () =>
    page.evaluate(() => getComputedStyle(document.body).filter);
  await expect.poll(whole).toBe("none");
  await page.getByRole("button", { name: /^收起/ }).click();
  await expect.poll(whole).toBe("blur(0px)");
  // A narrow window: under the 红包 window in its sheet, which steps aside
  // for a dialog.
  await page
    .getByRole("button", { name: /附带网页/ })
    .first()
    .click();
  await expect.poll(whole).toBe("none");
  await page.setViewportSize({ width: 800, height: 900 });
  await expect.poll(whole).toBe("none");
  await page.locator("#identity-button").click();
  await expect.poll(whole).toBe("blur(0px)");
  await page.keyboard.press("Escape");
  await expect.poll(whole).toBe("none");
});

test("系统要求降低透明度时没有实时模糊，整页也不用每次全画", async ({
  page,
}) => {
  const devtools = await page.context().newCDPSession(page);
  await devtools.send("Emulation.setEmulatedMedia", {
    features: [{ name: "prefers-reduced-transparency", value: "reduce" }],
  });
  await page.setViewportSize({ width: 1440, height: 900 });
  await mockSession(page, viewer);
  await openApp(page, "/");
  expect(
    await page.evaluate(() => getComputedStyle(document.body).filter),
  ).toBe("none");
});

// An unfolded Android phone (09-idle-frames §6): its browser gives a page the
// same memory to draw in as folded, for twice the screen. No live blur, the
// 背景's glows still and without layers of their own, the page not drawn on
// one more. Folded, it is as every phone.
test.describe("安卓的宽触屏", () => {
  test.use({
    viewport: { width: 841, height: 720 },
    hasTouch: true,
    isMobile: true,
  });
  test("展开的折叠屏没有实时模糊，背景的光不动、不单独占层；合起来照旧", async ({
    page,
  }) => {
    await mockSession(page, viewer);
    await openApp(page, "/");
    const look = () =>
      page.evaluate(() => ({
        opacity: getComputedStyle(document.body).opacity,
        blurs: [...document.querySelectorAll("*")].filter(
          (el) => getComputedStyle(el).backdropFilter !== "none",
        ).length,
        glows: [...document.querySelectorAll<HTMLElement>(".desktop-glow")].map(
          (el) => `${getComputedStyle(el).willChange} ${el.style.transform}`,
        ),
      }));
    const unfolded = await look();
    expect(unfolded.opacity).toBe("1");
    expect(unfolded.blurs).toBe(0);
    expect(unfolded.glows).toHaveLength(3);
    for (const glow of unfolded.glows) expect(glow).toMatch(/^auto /);
    await page.waitForTimeout(1_200);
    expect((await look()).glows).toEqual(unfolded.glows);
    // What the blur kept from showing through covers it by itself: the
    // 顶栏 over the red cover and the black one, the open 指令框, light and
    // dark.
    const seeThrough = () =>
      page.evaluate(() => {
        const bar = document.querySelector<HTMLElement>(".window-bar");
        const box = document.querySelector<HTMLElement>(".omnibox-chrome");
        if (!bar || !box) throw new Error("NO_BAR");
        bar.style.transition = box.style.transition = "none";
        const alpha = (el: HTMLElement) => {
          const color = getComputedStyle(el).backgroundColor;
          return Number(/rgba\(.*, ([\d.]+)\)/.exec(color)?.[1] ?? 1);
        };
        const root = document.documentElement;
        const found: number[] = [];
        for (const dark of [false, true]) {
          root.toggleAttribute("data-site-dark", dark);
          bar.dataset.bleed = "";
          for (const lacquer of [false, true]) {
            bar.toggleAttribute("data-lacquer", lacquer);
            found.push(alpha(bar));
          }
          found.push(alpha(box));
        }
        root.removeAttribute("data-site-dark");
        return found;
      });
    for (const alpha of await seeThrough())
      expect(alpha).toBeGreaterThanOrEqual(0.97);
    await page.setViewportSize({ width: 384, height: 780 });
    expect((await look()).blurs).toBeGreaterThan(0);
  });
});
