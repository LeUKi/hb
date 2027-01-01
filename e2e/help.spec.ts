import { expect, test } from "@playwright/test";
import { helpQuestions } from "../apps/web/src/lib/help-questions";
import { mockSession, openApp, viewer } from "./support/app";

// 帮助中心 (docs/help-center-design.md).

const entries = [
  ["领红包", "/help/claim"],
  ["发红包", "/help/send"],
  ["收打赏", "/help/tips"],
  ["🐟额和 PLUS", "/help/fish"],
  ["做玩法", "/help/start"],
  ["发行三方积分", "/help/points"],
] as const;

test.describe("帮助中心", () => {
  test("首页：先选要做的事；常问的十四条都落在一个真有的问题上", async ({
    page,
  }) => {
    // Fourteen pages, there and back.
    test.slow();
    await mockSession(page, viewer);
    await openApp(page, "/help");
    for (const [name, href] of entries)
      await expect(
        // The card says what it is and one line more.
        page.getByRole("link", { name: new RegExp(`^${name} `) }),
      ).toHaveAttribute("href", href);
    const asked = page
      .locator("section", {
        has: page.getByRole("heading", { name: /常问$/ }),
      })
      .getByRole("link");
    await expect(asked).toHaveCount(14);
    const targets = await asked.evaluateAll((links) =>
      links.map((link) => link.getAttribute("href") ?? ""),
    );
    for (const [index, href] of targets.entries()) {
      const [path, id] = href.split("#");
      await asked.nth(index).click();
      await expect(page).toHaveURL(new RegExp(`${path}#${id}$`));
      await expect(page.locator(`#${id}`)).toBeInViewport();
      await page.goBack();
      await expect(asked).toHaveCount(14);
    }
  });

  test("问题页：从常问进来滚到那一条并亮一下；右边的目录标着它，点章名滚过去", async ({
    page,
  }) => {
    await mockSession(page, viewer);
    await openApp(page, "/help");
    await page
      .getByRole("link", { name: "口令没错，为什么匹配不到红包？" })
      .click();
    await expect(page).toHaveURL(/\/help\/claim#q-no-match$/);
    const question = page.locator("#q-no-match");
    await expect(question).toBeInViewport();
    await expect(question).toHaveAttribute("data-flash", "");
    const rail = page.getByRole("complementary", { name: "本页目录" });
    await expect(
      rail.getByRole("button", { name: "口令没错，为什么匹配不到红包？" }),
    ).toHaveAttribute("aria-current", "location");

    await rail.getByRole("button", { name: "领到以后" }).click();
    await expect(page).toHaveURL(/\/help\/claim#after$/);
    await expect(page.locator("#after")).toBeInViewport();
    // Every question always listed: nothing opens or closes as one moves.
    await expect(
      rail.getByRole("button", { name: "领到的什么时候到账？" }),
    ).toBeVisible();
    await expect(
      rail.getByRole("button", { name: "口令没错，为什么匹配不到红包？" }),
    ).not.toHaveAttribute("aria-current");
    // The last one, which the page cannot bring to the top: still the one
    // marked once the scroll is over.
    const last = rail.getByRole("button", { name: "能用脚本领吗？" });
    await last.click();
    await expect(page).toHaveURL(/#q-token$/);
    await page.waitForTimeout(1200);
    await expect(last).toHaveAttribute("aria-current", "location");
    await expect(
      page
        .locator("#q-when-paid")
        .getByRole("button", { name: "复制这个问题的链接" }),
    ).toBeVisible();
  });

  test("手机：没有右栏，“目录”的弹层列出全部章和问题，选一项后收起并滚过去", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await mockSession(page, viewer);
    await openApp(page, "/help/claim");
    await expect(
      page.getByRole("complementary", { name: "本页目录" }),
    ).toBeHidden();
    await page.getByRole("button", { name: "目录" }).click();
    const sheet = page.getByRole("dialog", { name: "目录" });
    await sheet.getByRole("button", { name: "领不到", exact: true }).click();
    await expect(sheet).toBeHidden();
    await expect(page).toHaveURL(/\/help\/claim#cannot$/);
    await expect(page.locator("#cannot")).toBeInViewport();
    // A question of another section is right there, not behind a tap.
    await page.getByRole("button", { name: "目录" }).click();
    await sheet
      .getByRole("button", { name: "提示没有 Credit 账户怎么办？" })
      .click();
    await expect(sheet).toBeHidden();
    await expect(page).toHaveURL(/#q-no-credit$/);
    await expect(page.locator("#q-no-credit")).toBeInViewport();
  });

  test("手机：直接打开靠后的一问，只有内容滚，顶栏留在原处", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await mockSession(page, null);
    await openApp(page, "/help/claim#q-page-login");
    await expect(page.locator("#q-page-login")).toBeInViewport();
    const frame = page.locator("[data-window-layer]");
    expect(await frame.evaluate((element) => element.scrollTop)).toBe(0);
    // Not by anything that asks for it either.
    await frame.evaluate((element) => {
      element.scrollTop = 64;
    });
    expect(await frame.evaluate((element) => element.scrollTop)).toBe(0);
  });

  for (const path of ["/help/code", "/help/page", "/help/api", "/help/points"])
    test(`手机：${path} 没有一节比屏幕宽，长代码换行`, async ({ page }) => {
      await page.setViewportSize({ width: 390, height: 844 });
      await mockSession(page, null);
      await openApp(page, path);
      await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
      // What scrolls sideways itself (a code block) may hold more.
      const past = await page.evaluate(() =>
        [...document.querySelectorAll("#view section, #view dl, #view dd")]
          .filter((part) => part.getBoundingClientRect().right > innerWidth)
          .map((part) => part.textContent?.slice(0, 40)),
      );
      expect(past).toEqual([]);
    });

  test("开发文档也有目录：判定器开发文档跳到联网，例子里的代码有高亮", async ({
    page,
  }) => {
    await mockSession(page, viewer);
    await openApp(page, "/help/code");
    const rail = page.getByRole("complementary", { name: "本页目录" });
    await rail.getByRole("button", { name: "联网" }).click();
    await expect(page).toHaveURL(/\/help\/code#network$/);
    await expect(page.locator("#network")).toBeInViewport();
    // Its examples coloured as the 判定器 editor colours them; prose not.
    const example = page
      .locator("section", { has: page.locator("#network") })
      .locator("pre")
      .first();
    await expect(
      example.locator(".tok-keyword", { hasText: "export" }).first(),
    ).toBeVisible();
    await expect(
      page
        .locator("section", { has: page.locator("#ai") })
        .locator("pre [class^=tok-]"),
    ).toHaveCount(0);
  });

  test("每个入口页：标题对，问题编号是固定的短词且不重复", async ({ page }) => {
    await mockSession(page, viewer);
    for (const [name, path] of entries) {
      await openApp(page, path);
      const ids = await page
        .locator("[data-question]")
        .evaluateAll((blocks) => blocks.map((block) => block.id));
      expect(ids.length, path).toBeGreaterThan(3);
      expect(new Set(ids).size, path).toBe(ids.length);
      for (const id of ids) expect(id, path).toMatch(/^q-[a-z0-9-]+$/);
      // The Worker's list (link previews, ?q=) says each as the page does
      // (it has those this viewer is not shown too: 🐟额 PLUS's).
      const asked = await page
        .locator("[data-question]")
        .evaluateAll((blocks) =>
          blocks.map((block) => [
            block.id.replace(/^q-/, ""),
            block.querySelector("h3")?.textContent?.trim() ?? "",
          ]),
        );
      for (const [id, text] of asked)
        expect(helpQuestions[path]?.[id ?? ""], `${path} ${id}`).toBe(text);
      if (path !== "/help/start" && path !== "/help/points")
        await expect(
          page.getByRole("heading", { level: 1, name }),
        ).toBeVisible();
    }
  });

  // A question's own link (docs/link-preview-design.md §6): ?q= for link
  // previews, #q-… for the page; with only ?q= it still goes there.
  test("问题的链接带 ?q=，复制出来的也是；只有 ?q= 打开也滚到那一条", async ({
    page,
  }) => {
    await mockSession(page, viewer);
    await page
      .context()
      .grantPermissions(["clipboard-read", "clipboard-write"]);
    await openApp(page, "/help/claim?q=no-credit");
    const question = page.locator("#q-no-credit");
    await expect(question).toBeInViewport();
    await question.getByRole("button", { name: /这个问题的链接/ }).click();
    expect(await page.evaluate(() => navigator.clipboard.readText())).toMatch(
      /\/help\/claim\?q=no-credit#q-no-credit$/,
    );
  });

  // 转入对所有人开放 (docs/topup-open-design.md §3.6).
  test("🐟额和 PLUS：转入对所有人开放开着、没开通 PLUS 的人，“怎么转入？”在“🐟额”一章，“🐟额是什么？”写登录后就有🐟额，没有“转账”一章", async ({
    page,
  }) => {
    await mockSession(page, {
      ...viewer,
      balance: true,
      balanceTopupOpen: true,
    });
    await openApp(page, "/help/fish");
    await expect(page.getByText("转入、转出、受邀开通。")).toBeVisible();
    await expect(page.locator("#q-what")).toContainText(
      "登录后就有🐟额：可以从自己的 Credit 账户转入，领到的🐟额红包、收到的转账和打赏、转入🐟额的奖励也存在这里。",
    );
    // After 可用、转出中、发出未领, under its old address.
    const fish = page.locator("section", { has: page.locator("h2#fish") });
    await expect(fish.locator("#q-topup")).toContainText("怎么转入？");
    const ids = await fish
      .locator("[data-question]")
      .evaluateAll((blocks) => blocks.map((block) => block.id));
    expect(ids.slice(0, 3)).toEqual(["q-what", "q-columns", "q-topup"]);
    // 转账 is still PLUS's: its chapter is not shown to one without it.
    await expect(page.locator("h2#transfer")).toHaveCount(0);
    await expect(page.locator("#q-transfer")).toHaveCount(0);
    // The index beside the page is this page's.
    const rail = page.getByRole("complementary", { name: "本页目录" });
    await expect(
      rail.getByRole("button", { name: "怎么转入？" }),
    ).toBeVisible();
    await expect(
      rail.getByRole("button", { name: "转账", exact: true }),
    ).toHaveCount(0);
  });

  // A guest's session has no switch: told as it is once signed in.
  test("🐟额和 PLUS：没登录也看得到怎么转入", async ({ page }) => {
    await openApp(page, "/help/fish");
    await expect(page.getByText("转入、转出、受邀开通。")).toBeVisible();
    await expect(page.locator("#q-topup")).toContainText("怎么转入？");
    await expect(page.locator("#q-transfer")).toHaveCount(0);
    // 退回 takes no PLUS: everyone reads how.
    await expect(page.locator("#q-return")).toContainText(
      "点开这笔“收到转账”，再点“退回”",
    );
  });

  // What this page says follows the session, read again each time the window
  // is back; a failed check reads as a guest's. A question asked for is gone
  // to once it is on the page, and only once.
  test("🐟额和 PLUS：要找的问题登录检查好了才有，也滚到那一条；自己滚走以后，登录检查失败时还在，退出又登录时目录跟着变，页面不跳回去", async ({
    page,
  }) => {
    await mockSession(page, {
      ...viewer,
      balance: true,
      balancePlus: true,
      balanceTopupOpen: true,
    });
    type Answer = "failed" | "out" | "in";
    let answer: Answer = "failed";
    let asked = 0;
    await page.route("**/api/session", (route) => {
      asked += 1;
      return answer === "failed"
        ? route.fulfill({ status: 500, json: { error: {} } })
        : answer === "out"
          ? route.fulfill({
              json: { user: null, csrfToken: null, attemptCooldown: null },
            })
          : route.fallback();
    });
    const back = (next: Answer) => {
      answer = next;
      return page.evaluate(() =>
        document.dispatchEvent(
          new Event("visibilitychange", { bubbles: true }),
        ),
      );
    };
    await openApp(page, "/help/fish#q-transfer");
    const question = page.locator("#q-transfer");
    const entry = page
      .getByRole("complementary", { name: "本页目录" })
      .getByRole("button", { name: "怎么转给别人，收不收费？" });
    await expect(page.locator("#q-what")).toBeVisible();
    await expect(question).toHaveCount(0);

    await back("in");
    await expect(question).toBeInViewport();
    await expect(question).toHaveAttribute("data-flash", "");
    await expect(entry).toHaveAttribute("aria-current", "location");

    await page.locator("#q-what").hover();
    await page.mouse.wheel(0, -10_000);
    await expect(question).not.toBeInViewport();
    // A check without an answer changes nothing (02 §9); signed out does.
    const before = asked;
    await back("failed");
    await expect.poll(() => asked).toBeGreaterThan(before);
    await expect(entry).toBeVisible();
    await back("out");
    await expect(entry).toHaveCount(0);
    await back("in");
    await expect(entry).toBeVisible();
    await expect(question).toHaveCount(1);
    await expect(question).not.toBeInViewport();
    await expect(question).not.toHaveAttribute("data-flash");
  });

  // 验证 LINUX DO Credit 账户 (docs/ldc-verify-design.md §6).
  test("领红包：没有 Credit 账户那一问里验证 LINUX DO Credit 账户，先问一句，等结果，没找到账户说去开通", async ({
    page,
  }) => {
    await mockSession(page, viewer);
    type View = {
      block: string | null;
      retryAt: number | null;
      verifiedAt: number | null;
      latest: {
        id: string;
        result: string;
        wait: string | null;
        createdAt: number;
        endedAt: number | null;
      } | null;
    };
    let view: View = {
      block: null,
      retryAt: null,
      verifiedAt: null,
      latest: null,
    };
    const posts: unknown[] = [];
    await page.route("**/api/me/credit-verification", (route, request) => {
      if (request.method() === "POST") {
        posts.push(request.postDataJSON());
        view = {
          block: "sending",
          retryAt: null,
          verifiedAt: null,
          latest: {
            id: "v1",
            result: "sending",
            wait: "queued",
            createdAt: Date.now(),
            endedAt: null,
          },
        };
      }
      return route.fulfill({ json: { verification: view } });
    });
    await openApp(page, "/help/claim#q-no-credit");
    const question = page.locator("#q-no-credit");
    const button = question.getByRole("button", {
      name: "验证 LINUX DO Credit 账户",
    });
    await expect(button).toBeVisible();

    // Asked first; 再等等 sends nothing.
    await button.click();
    const ask = page.getByRole("dialog", { name: "确定验证？" });
    await expect(ask).toContainText("hb.lafi.sh 账户验证");
    await ask.getByRole("button", { name: "再等等" }).click();
    await expect(ask).toHaveCount(0);
    expect(posts).toEqual([]);
    await button.click();
    await ask.getByRole("button", { name: "验证", exact: true }).click();
    await expect(ask).toHaveCount(0);
    expect(posts).toEqual([{ requestId: expect.any(String) }]);
    await expect(question.locator("p[role=status]")).toHaveText(
      "正在排队，轮到后给你的 Credit 账户打 0.01 LDC，有结果后这里会更新。",
    );
    await expect(
      question.getByRole("button", { name: "正在验证…" }),
    ).toHaveAttribute("aria-disabled", "true");

    // Credit found no account: say so, where to open one, when to try again.
    const retryAt = Date.now() + 10 * 60_000;
    view = {
      block: "wait",
      retryAt,
      verifiedAt: null,
      latest: {
        id: "v1",
        result: "no_account",
        wait: null,
        createdAt: Date.now(),
        endedAt: Date.now(),
      },
    };
    await expect(question.locator("p[role=status]")).toHaveText(
      "Credit 站没有找到你的账户。去 credit.linux.do 开通后，再回来验证。",
      { timeout: 6_000 },
    );
    await expect(
      question.getByRole("link", { name: /开通 Credit 账户/ }),
    ).toHaveAttribute("href", "https://credit.linux.do");
    await expect(question).toContainText("以后可以再验证一次。");

    // Someone paid here before is told why, with no button.
    view = { block: "paid", retryAt: null, verifiedAt: null, latest: null };
    await page.reload();
    await expect(question).toContainText(
      "你在本站收到过 LDC，你的 Credit 账户没问题。",
    );
    await expect(button).toHaveCount(0);
  });

  test("领红包：人机验证两种分开测，不领任何红包；加载不出来时说原因，再按一次重测", async ({
    page,
  }) => {
    await mockSession(page, viewer);
    await page.route("**/api/site/human-check", (route) =>
      route.fulfill({
        json: {
          turnstile: { siteKey: "1x00000000000000000000AA", action: "test" },
          cap: { endpoint: "https://cap.example.test/hb-local/scope/test/" },
        },
      }),
    );
    // Turnstile's script: unreachable the first time, then a stand-in that
    // passes on its own.
    let turnstileLoads = 0;
    await page.route(
      "https://challenges.cloudflare.com/turnstile/v0/api.js**",
      (route) => {
        turnstileLoads += 1;
        if (turnstileLoads === 1) return route.abort();
        return route.fulfill({
          contentType: "text/javascript",
          body: `window.__turnstileRenders = [];
            window.turnstile = {
              render(container, options) {
                window.__turnstileRenders.push({ action: options.action, cData: options.cData });
                container.textContent = "成功！";
                setTimeout(() => options.callback("e2e-turnstile-token"), 200);
                return "widget";
              },
              reset() {},
              remove() {},
            };`,
        });
      },
    );
    const cors = {
      // Whatever port the site is on here.
      "Access-Control-Allow-Origin": "*",
      "Access-Control-Allow-Methods": "POST",
      "Access-Control-Allow-Headers": "Content-Type",
    };
    const cap: string[] = [];
    await page.route(
      "https://cap.example.test/hb-local/scope/test/*",
      (route, request) => {
        if (request.method() === "OPTIONS")
          return route.fulfill({ status: 204, headers: cors });
        const step = new URL(request.url()).pathname.split("/").pop() ?? "";
        cap.push(step);
        return route.fulfill({
          headers: cors,
          json:
            step === "challenge"
              ? {
                  challenge: { c: 3, s: 16, d: 2 },
                  token: "e2e-cap-challenge",
                  expires: Date.now() + 600_000,
                }
              : {
                  success: true,
                  token: "e2e-cap-token",
                  expires: Date.now() + 300_000,
                },
        });
      },
    );
    // A test goes to no 红包 and back to nothing on this site.
    const writes: string[] = [];
    page.on("request", (request) => {
      if (request.method() === "POST" && request.url().includes("/api/"))
        writes.push(request.url());
    });

    await openApp(page, "/help/claim#q-human-check");
    const question = page.locator("#q-human-check");
    await expect(question).toContainText(
      "可以先在这里分别测一下，不会领取任何红包。",
    );

    const cloudflare = question.getByRole("button", {
      name: "测试 Cloudflare 验证",
    });
    await cloudflare.click();
    await expect(question.getByRole("alert")).toHaveText(
      "人机验证加载不出来，可能是网络连不上 Cloudflare 的验证服务（中国大陆网络常见）。换个网络后再测一次。",
    );
    await cloudflare.click();
    const cloudflarePassed =
      "通过了，现在的网络和浏览器能完成 Cloudflare 验证。";
    await expect(
      question.getByRole("paragraph").filter({ hasText: cloudflarePassed }),
    ).toBeVisible();
    await expect(
      question.locator("p[role=status]").filter({ hasText: cloudflarePassed }),
    ).toHaveCount(1);
    await expect(question.getByRole("alert")).toBeHidden();
    expect(
      await page.evaluate(
        () => (window as { __turnstileRenders?: unknown[] }).__turnstileRenders,
      ),
    ).toEqual([{ action: "test" }]);

    await question.getByRole("button", { name: "测试 Cap 验证" }).click();
    // Cap's own line is drawn for the eye; the status line says it.
    const capPassed = "通过了，现在的网络和浏览器能完成 Cap 验证。";
    await expect(question.getByText(capPassed).first()).toBeVisible();
    await expect(
      question.locator("p[role=status]").filter({ hasText: capPassed }),
    ).toHaveCount(1);
    expect(cap).toEqual(["challenge", "redeem"]);
    expect(writes).toEqual([]);
  });
});
