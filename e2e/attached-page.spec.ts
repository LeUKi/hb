import { expect, type Page, test } from "@playwright/test";
import { encodeActivityEmoji } from "../packages/contracts/src";
import { mockSession, omniboxInput, openApp, viewer } from "./support/app";

// 附带网页 (docs/attached-page-design.md §2): the page beside a 红包 on a
// wide screen and in a sheet on a narrow one, loaded once opened (not
// before), kept loaded while put away (docked, §2.8) and closed from there.

const id = "77777777-6666-4777-8888-999999999999";
const path = `/🧧/${encodeActivityEmoji(id)}`;
const now = Date.now();
const iso = (ms: number) => new Date(ms).toISOString();
const pageUrl = "https://puzzle.example.com/today";

const note = "今天的题在旁边，[打开谜题](#附带网页)，答对就能领。";

function activity(page?: { url: string; host: string }, beforeInfo = note) {
  return {
    id,
    title: "谜题红包",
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
    beforeInfo,
    paymentMode: "simulation",
    rosterPreview: [],
    ...(page ? { page } : {}),
  };
}

/** The 红包 (with its page or not), and the page itself, counted. */
/** Who the page was told sent it (the Referer of each load). */
let referrers: (string | undefined)[] = [];

async function mock(
  page: Page,
  attached = true,
  beforeInfo = note,
  accepted = true,
  autoOpen = false,
  standing: object | null = null,
) {
  const loads: string[] = [];
  referrers = [];
  // 打开附带网页？ (§2.5) answered before, unless a test asks it.
  if (accepted)
    await page.addInitScript(() =>
      localStorage.setItem(
        "hb.page-sites",
        JSON.stringify(["puzzle.example.com"]),
      ),
    );
  await page.route(`**/api/activities/${id}**`, (route) => {
    const rest = new URL(route.request().url()).pathname.slice(
      `/api/activities/${id}`.length,
    );
    if (rest === "")
      return route.fulfill({
        json: {
          activity: activity(
            attached
              ? {
                  url: pageUrl,
                  host: "puzzle.example.com",
                  ...(autoOpen ? { autoOpen: true } : {}),
                }
              : undefined,
            beforeInfo,
          ),
        },
      });
    if (rest.startsWith("/participation") || rest === "/claim")
      return route.fulfill({
        json: {
          claim: null,
          registration: null,
          ...(standing ? { standing } : {}),
        },
      });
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
  await page.route("https://puzzle.example.com/**", (route) => {
    loads.push(route.request().url());
    referrers.push(route.request().headers().referer);
    return route.fulfill({
      contentType: "text/html; charset=utf-8",
      body: "<!doctype html><title>谜题</title><h1>今日第 3 题</h1>",
    });
  });
  return loads;
}

const frameWidth = (page: Page) =>
  page
    .locator(".app-window-frame")
    .evaluate((element) => element.getBoundingClientRect().width);

const frameHeight = (page: Page) =>
  page
    .locator(".app-window-frame")
    .evaluate((element) => Math.round(element.getBoundingClientRect().height));

/** The sheet's top edge on the screen; `up`: pulled up, its bar says 收起. */
const sheetTop = (page: Page, up = false) =>
  page
    // Not by its role: under a dialog the sheet is inert.
    .locator(
      up
        ? "button[aria-label='收起']"
        : "button[aria-label^='上拉查看附带网页']",
    )
    .evaluate((bar) => Math.round(bar.getBoundingClientRect().top));

test.describe("附带网页", () => {
  test("不是代码判定的红包：网页接得上 SDK，hb.mine() 是空的，hb.submit() 拿到 not_code（judge-page §11.8），直接领的 hb.fill() 拿到 no_input（§11.11）；hb.form() 是 null（judge-wake §7.2）", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    // The SDK comes from this machine's dev server here (hb.lafi.sh is not).
    await page.context().grantPermissions(["local-network-access"]);
    await mockSession(page, viewer);
    await mock(page);
    await page.route("https://puzzle.example.com/**", (route) =>
      route.fulfill({
        contentType: "text/html; charset=utf-8",
        body: `<!doctype html><title>谜题</title><h1>今日第 3 题</h1><script src="${new URL(page.url()).origin}/sdk/v1.js"></script>`,
      }),
    );
    await openApp(page, path);
    await page.locator("#page-button").click();
    await expect(
      page
        .frameLocator("iframe[title='puzzle.example.com 的网页']")
        .getByText("今日第 3 题"),
    ).toBeVisible();
    const frame = page.frame({ url: pageUrl });
    if (!frame) throw new Error("PAGE_FRAME_MISSING");
    // The heading shows before the SDK has loaded.
    await frame.waitForFunction(() => "hb" in window);
    type PageWindow = {
      hb: {
        ready(): Promise<unknown>;
        mine(): Promise<unknown>;
        people(): Promise<unknown>;
        submit(input: string): Promise<unknown>;
        fill(text: string): Promise<unknown>;
        form(): Promise<unknown>;
        setParams(params: unknown): Promise<unknown>;
      };
    };
    expect(
      await frame.evaluate(() => (window as unknown as PageWindow).hb.ready()),
    ).toMatchObject({ hongbao: { code: false, title: "谜题红包" } });
    expect(
      await frame.evaluate(() => (window as unknown as PageWindow).hb.mine()),
    ).toEqual({ total: 0, items: [], next: null });
    // Nobody is judged in it (judge-wake §6).
    expect(
      await frame.evaluate(() => (window as unknown as PageWindow).hb.people()),
    ).toEqual([]);
    expect(
      await frame.evaluate(() =>
        (window as unknown as PageWindow).hb.submit("答案"),
      ),
    ).toEqual({ judged: false, reason: "not_code" });
    expect(
      await frame.evaluate(() =>
        (window as unknown as PageWindow).hb.fill("答案"),
      ),
    ).toEqual({ filled: false, reason: "no_input" });
    // Nobody fills a 判定器's params here.
    expect(
      await frame.evaluate(() => (window as unknown as PageWindow).hb.form()),
    ).toBeNull();
    expect(
      await frame.evaluate(() =>
        (window as unknown as PageWindow).hb.setParams({ level: "hard" }).then(
          () => "taken",
          (error: { code?: string }) => error.code,
        ),
      ),
    ).toBe("not_filling");
  });

  test("hb.identity()（page-identity-design）：第一次先问“让这个网页知道你是谁？”，不允许拿到 denied；允许后拿到令牌，带上网页的 nonce，再要不再问；nonce 不合规矩直接报错", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.context().grantPermissions(["local-network-access"]);
    await mockSession(page, viewer);
    await mock(page);
    const asked: { body: unknown; csrf: string | null }[] = [];
    await page.route(`**/api/activities/${id}/page-identity`, (route) => {
      asked.push({
        body: route.request().postDataJSON(),
        csrf: route.request().headers()["x-csrf-token"] ?? null,
      });
      return route.fulfill({
        json: {
          token: "header.claims.signature",
          expiresAt: iso(now + 600_000),
          user: { id: "10086", username: "xiaoming", name: "小明", level: 2 },
        },
      });
    });
    await page.route("https://puzzle.example.com/**", (route) =>
      route.fulfill({
        contentType: "text/html; charset=utf-8",
        body: `<!doctype html><title>谜题</title><h1>今日第 3 题</h1><script src="${new URL(page.url()).origin}/sdk/v1.js"></script>`,
      }),
    );
    await openApp(page, path);
    await page.locator("#page-button").click();
    await expect(
      page
        .frameLocator("iframe[title='puzzle.example.com 的网页']")
        .getByText("今日第 3 题"),
    ).toBeVisible();
    const frame = page.frame({ url: pageUrl });
    if (!frame) throw new Error("PAGE_FRAME_MISSING");
    await frame.waitForFunction(() => "hb" in window);
    type IdentityWindow = {
      hb: {
        identity(options?: { nonce?: string }): Promise<unknown>;
        me(): Promise<{ allowed?: boolean }>;
        on(kind: "me", listener: (me: { allowed?: boolean }) => void): void;
      };
      answer?: unknown;
      pushed?: (boolean | undefined)[];
    };
    // hb.me().allowed (judge-protocol-additions §2): whether it would ask.
    const allowed = () =>
      frame.evaluate(() =>
        (window as unknown as IdentityWindow).hb.me().then((me) => me.allowed),
      );
    await frame.evaluate(() => {
      const win = window as unknown as IdentityWindow;
      win.pushed = [];
      win.hb.on("me", (me) => win.pushed?.push(me.allowed));
    });
    const identity = (nonce?: string) =>
      frame.evaluate((value) => {
        const win = window as unknown as IdentityWindow;
        win.answer = undefined;
        win.hb
          .identity(value === undefined ? undefined : { nonce: value })
          .then((answer) => {
            win.answer = answer;
          });
      }, nonce);
    const answer = async () => {
      await frame.waitForFunction(
        () => (window as unknown as IdentityWindow).answer !== undefined,
      );
      return frame.evaluate(() => (window as unknown as IdentityWindow).answer);
    };
    // Not a 代码判定红包: who they are, only.
    await identity("nonce-1234");
    const ask = page.getByRole("dialog", { name: "让这个网页知道你是谁？" });
    await expect(ask).toContainText(
      "puzzle.example.com 会知道你的用户名、ID 和信任等级。只对这个红包有效。",
    );
    await ask.getByRole("button", { name: "不允许" }).click();
    expect(await answer()).toEqual({ identified: false, reason: "denied" });
    expect(asked).toEqual([]);
    expect(await allowed()).toBe(false);
    // Asked again, not at once (lib/page-asks.ts); 允许 gives the token, the nonce signed in.
    await page.waitForTimeout(800);
    await identity("nonce-1234");
    await ask.getByRole("button", { name: "允许", exact: true }).click();
    expect(await answer()).toEqual({
      identified: true,
      token: "header.claims.signature",
      expiresAt: iso(now + 600_000),
      user: { id: "10086", username: "xiaoming", name: "小明", level: 2 },
    });
    expect(asked).toEqual([
      { body: { nonce: "nonce-1234" }, csrf: expect.any(String) },
    ]);
    expect(await allowed()).toBe(true);
    expect(
      await frame.evaluate(() => (window as unknown as IdentityWindow).pushed),
    ).toContain(true);
    // Allowed: not asked again.
    await identity();
    expect(await answer()).toMatchObject({ identified: true });
    await expect(ask).toHaveCount(0);
    expect(asked[1]).toEqual({ body: {}, csrf: expect.any(String) });
    // A nonce outside the rules never leaves the page.
    expect(
      await frame.evaluate(() =>
        (window as unknown as IdentityWindow).hb.identity({ nonce: "短" }).then(
          () => "answered",
          (error: Error) => error.message,
        ),
      ),
    ).toBe("hb.identity：nonce 要是 8–128 个字母、数字或 -_.~");
  });

  test("链接参数和 hb.share()（liebian-design §1）：用 UUID 加 ?p= 打开，换到正式地址还带着，hb.ready() 读到；点了按钮 hb.share() 弹出分享窗口，第一行是网页写的、链接带上判定器给他的参数，红包页自己的分享也带；没点按钮、写了 param 都报错", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.context().grantPermissions(["local-network-access"]);
    await mockSession(page, viewer);
    // The judge wrote them player.param: their own 分享 carries it.
    await mock(page, true, note, true, false, {
      pending: "0.00",
      settled: false,
      view: null,
      link: "me-2",
    });
    // What share() said as the page loaded, told to the route before
    // Playwright runs anything in the frame, which counts as a click there
    // (as the hb.login() test below).
    const early: string[] = [];
    await page.route("https://puzzle.example.com/**", (route) => {
      const said = new URL(route.request().url()).searchParams.get("early");
      if (said) early.push(said);
      return route.fulfill({
        contentType: "text/html; charset=utf-8",
        body: `<!doctype html><title>谜题</title><h1>今日第 3 题</h1><button id="share" type="button">叫佬友来砍</button><script src="${new URL(page.url()).origin}/sdk/v1.js"></script><script>
          hb.share().then(() => "answered", (error) => error.code).then((said) => { new Image().src = "/said?early=" + said; });
          document.getElementById("share").addEventListener("click", () => {
            hb.share({ text: "是佬友就砍我" }).then((answer) => { window.shared = answer; }, (error) => { window.shared = { error: error.code ?? error.message }; });
          });
        </script>`,
      });
    });
    // A bare UUID settles on the 红包's address; its 链接参数 stays.
    await openApp(page, `/🧧/${id}?p=990000001`);
    await expect(page).toHaveURL(
      (url) =>
        decodeURIComponent(url.pathname) === path &&
        url.searchParams.get("p") === "990000001",
    );
    await page.locator("#page-button").click();
    // Called as the page loads, with nobody's click: refused, nothing opens.
    await expect.poll(() => early[0]).toBe("no_gesture");
    await expect(page.getByRole("dialog", { name: "分享红包" })).toHaveCount(0);
    const frameView = page.frameLocator(
      "iframe[title='puzzle.example.com 的网页']",
    );
    await expect(frameView.getByText("今日第 3 题")).toBeVisible();
    const frame = page.frame({ url: pageUrl });
    if (!frame) throw new Error("PAGE_FRAME_MISSING");
    await frame.waitForFunction(() => "hb" in window);
    type ShareWindow = {
      hb: {
        ready(): Promise<{ param: string | null }>;
        share(options?: { param?: string; text?: string }): Promise<unknown>;
      };
      shared?: unknown;
    };
    expect(
      await frame.evaluate(() =>
        (window as unknown as ShareWindow).hb
          .ready()
          .then((ready) => ready.param),
      ),
    ).toBe("990000001");
    // From the page's button: the site's own 分享, the page's line first,
    // the judge's parameter for them on the link.
    // Chrome drops a click on a cross-origin frame that has just moved
    // (its window sliding in): click once it has stayed put a while.
    const frameBox = page.locator(`iframe[src^="${pageUrl}"]`);
    await expect
      .poll(async () => {
        const before = await frameBox.boundingBox();
        await page.waitForTimeout(400);
        return (
          JSON.stringify(before) ===
          JSON.stringify(await frameBox.boundingBox())
        );
      })
      .toBe(true);
    await page.waitForTimeout(600);
    await frameView.getByRole("button", { name: "叫佬友来砍" }).click();
    await frame.waitForFunction(
      () => (window as unknown as ShareWindow).shared !== undefined,
    );
    expect(
      await frame.evaluate(() => (window as unknown as ShareWindow).shared),
    ).toEqual({ shared: true });
    const share = page.getByRole("dialog", { name: "分享红包" });
    await expect(share).toContainText(
      "附带网页请你分享这个红包：第一行是附带网页写的。",
    );
    // The tag beside the title explains itself, as the site's tags do.
    const tag = share.getByRole("button", { name: "带参数" });
    await expect(tag).toHaveAccessibleDescription(
      "这个红包的玩法在链接里加了一段标记，别人从这里打开时会带上它。",
    );
    // The bubble's own plate: the dialog's surface is a .glass-pop as well.
    const bubble = share.locator("span.glass-pop", { hasText: "加了一段标记" });
    await expect(bubble).toHaveCount(0);
    await tag.hover();
    await expect(bubble).toBeVisible();
    // Esc closes the note alone; the dialog stays.
    await page.keyboard.press("Escape");
    await expect(bubble).toHaveCount(0);
    await expect(share).toBeVisible();
    await share
      .getByRole("group", { name: "发到哪" })
      .getByRole("button", { name: "发到别处" })
      .click();
    const copied = share.locator("p.whitespace-pre-wrap");
    await expect(copied).toHaveText(/^是佬友就砍我\n\S+\?p=me-2$/);
    await page.keyboard.press("Escape");
    await expect(share).toHaveCount(0);
    // The 红包 page's own 分享 carries it too, without the page's line.
    await page.locator("#share-button").click();
    await expect(tag).toBeVisible();
    await expect(share).not.toContainText("附带网页请你分享");
    await share
      .getByRole("group", { name: "发到哪" })
      .getByRole("button", { name: "发到别处" })
      .click();
    await expect(copied).toContainText("?p=me-2");
    await expect(copied).not.toContainText("是佬友就砍我");
    // To the 社区: in the code line, and on the 实况图 and its preview.
    await share
      .getByRole("group", { name: "发到哪" })
      .getByRole("button", { name: "发到社区" })
      .click();
    await expect(
      share.getByRole("button", { name: /^红包链接/ }),
    ).toHaveAttribute("aria-pressed", "true");
    await expect(share.locator("div.font-mono")).toHaveText(
      /^\/🧧\/\S+\?p=me-2$/u,
    );
    // The 实况图 leads to this 红包, or a click on it would lose the
    // parameter: no 改链到主贴 for it, though asked for the link.
    const post = share.getByRole("switch", {
      name: /^改链到社区里的红包站主贴/,
    });
    await post.click();
    await share.getByRole("button", { name: /^红包实况图/ }).click();
    await expect(post).toHaveCount(0);
    await expect(share).toContainText("点图打开这个红包");
    await expect(share.locator("img[src*='.svg']")).toHaveAttribute(
      "src",
      /\.svg\?p=me-2$/,
    );
    // The 社区小程序 has no link to carry it: not offered.
    await expect(
      share.getByRole("button", { name: /^社区小程序/ }),
    ).toHaveCount(0);
    await page.keyboard.press("Escape");
    await expect(share).toHaveCount(0);
    // The page cannot set the parameter: the judge does.
    expect(
      await frame.evaluate(() =>
        (window as unknown as ShareWindow).hb.share({ param: "x" }).then(
          () => "answered",
          (error: Error) => error.message,
        ),
      ),
    ).toBe("hb.share：链接参数由判定器写（player.param），这里只收 text");
  });

  test("hb.me()、hb.now()、hb.login()（judge-page §11.12）：登录的人读到自己的情况和服务器时间；游客 me() 是没登录，login() 要点按钮才弹登录卡片", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.context().grantPermissions(["local-network-access"]);
    await mockSession(page, viewer);
    await mock(page);
    // What login() said as the page loaded, told to the route: Playwright
    // running anything in the frame counts as a click there, and under load
    // it came before the page's own scripts.
    const early: string[] = [];
    await page.route("https://puzzle.example.com/**", (route) => {
      const said = new URL(route.request().url()).searchParams.get("early");
      if (said) early.push(said);
      return route.fulfill({
        contentType: "text/html; charset=utf-8",
        body: `<!doctype html><title>谜题</title><h1>今日第 3 题</h1><button id="go" style="margin-top: 240px" onclick="hb.login().then((r) => { window.result = r; })">登录后开始</button><script src="${new URL(page.url()).origin}/sdk/v1.js"></script><script>hb.login().then(() => "opened", (error) => error.code).then((said) => { new Image().src = "/said?early=" + said; });</script>`,
      });
    });
    await openApp(page, path);
    await page.locator("#page-button").click();
    const frameLocator = page.frameLocator(
      "iframe[title='puzzle.example.com 的网页']",
    );
    await expect(frameLocator.getByText("今日第 3 题")).toBeVisible();
    const frame = page.frame({ url: pageUrl });
    if (!frame) throw new Error("PAGE_FRAME_MISSING");
    await frame.waitForFunction(() => "hb" in window);
    type PageWindow = {
      hb: {
        ready(): Promise<unknown>;
        me(): Promise<unknown>;
        now(): number;
        login(): Promise<unknown>;
      };
    };
    expect(
      await frame.evaluate(() => (window as unknown as PageWindow).hb.me()),
    ).toEqual({
      signedIn: true,
      name: viewer.displayName,
      avatar: viewer.avatarUrl,
      // Not asked in this browser yet (judge-protocol-additions §2).
      allowed: false,
      open: true,
      cooldownUntil: null,
      claim: null,
      registered: false,
      joined: false,
      // Not a 红包 one wins at several times (multi-prize §4.4).
      pending: null,
      settled: false,
      // It keeps no 微通知 for this 红包 (judge-wake §4).
      notices: null,
      // Nor a time of their own (judge-hooks §5).
      timers: [],
    });
    const skew = await frame.evaluate(
      () => (window as unknown as PageWindow).hb.now() - Date.now(),
    );
    expect(Math.abs(skew)).toBeLessThan(5_000);
    expect(
      await frame.evaluate(() => (window as unknown as PageWindow).hb.login()),
    ).toEqual({ signedIn: true });
    // A guest: no standing, and the login card only from a click.
    await mockSession(page, null);
    await expect.poll(() => early.length).toBe(1);
    await page.reload();
    await page.waitForFunction(
      () =>
        (window as unknown as { hbBoot?: { done: boolean } }).hbBoot?.done ===
        true,
    );
    // Still open: this browser remembers the window was. Its login(), called
    // as it loads with nobody's click: refused, no card.
    await expect.poll(() => early[1]).toBe("no_gesture");
    await expect(page.getByRole("dialog")).toHaveCount(0);
    await expect(frameLocator.getByText("今日第 3 题")).toBeVisible();
    const guest = page.frame({ url: pageUrl });
    if (!guest) throw new Error("PAGE_FRAME_MISSING");
    await guest.waitForFunction(() => "hb" in window);
    expect(
      await guest.evaluate(() => (window as unknown as PageWindow).hb.me()),
    ).toEqual({ signedIn: false });
    // Chrome drops a click's activation on a cross-origin frame that has
    // just moved (its window sliding in after the reload): click once it
    // has stayed put a while.
    const frameBox = page.locator(`iframe[src^="${pageUrl}"]`);
    await expect
      .poll(async () => {
        const before = await frameBox.boundingBox();
        await page.waitForTimeout(400);
        return (
          JSON.stringify(before) ===
          JSON.stringify(await frameBox.boundingBox())
        );
      })
      .toBe(true);
    await page.waitForTimeout(600);
    await frameLocator.getByRole("button", { name: "登录后开始" }).click();
    await expect(page.getByRole("dialog")).toBeVisible();
    await expect
      .poll(() =>
        guest.evaluate(
          () => (window as unknown as { result?: unknown }).result,
        ),
      )
      .toEqual({ signedIn: false, opened: true });
  });

  test("口令红包，手机：hb.fill() 把内容填进指令框、不提交，抽屉让开；指令框关上，抽屉回来（judge-page §11.11）", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await page.emulateMedia({ reducedMotion: "reduce" });
    await page.context().grantPermissions(["local-network-access"]);
    await mockSession(page, viewer);
    await mock(page);
    await page.route(
      (url) => url.pathname === `/api/activities/${id}`,
      (route) =>
        route.fulfill({
          json: {
            activity: {
              ...activity({ url: pageUrl, host: "puzzle.example.com" }),
              participationMode: "password",
            },
          },
        }),
    );
    await page.route("https://puzzle.example.com/**", (route) =>
      route.fulfill({
        contentType: "text/html; charset=utf-8",
        body: `<!doctype html><title>谜题</title><h1>今日第 3 题</h1><script src="${new URL(page.url()).origin}/sdk/v1.js"></script>`,
      }),
    );
    const sent: string[] = [];
    page.on("request", (request) => {
      if (request.method() === "POST") sent.push(request.url());
    });
    await openApp(page, path);
    await page
      .getByRole("button", { name: "上拉查看附带网页：puzzle.example.com" })
      .click();
    await expect(
      page
        .frameLocator("iframe[title='puzzle.example.com 的网页']")
        .getByText("今日第 3 题"),
    ).toBeVisible();
    // Pulled up: half the 顶栏 above it.
    const pulled = 32;
    await expect.poll(() => sheetTop(page, true)).toBe(pulled);
    const frame = page.frame({ url: pageUrl });
    if (!frame) throw new Error("PAGE_FRAME_MISSING");
    // The heading shows before the SDK has loaded.
    await frame.waitForFunction(() => "hb" in window);
    type PageWindow = { hb: { fill(text: string): Promise<unknown> } };
    expect(
      await frame.evaluate(() =>
        (window as unknown as PageWindow).hb.fill("一\n二"),
      ),
    ).toEqual({
      filled: false,
      reason: "invalid_input",
      message: "不能有换行",
    });
    expect(
      await frame.evaluate(() =>
        (window as unknown as PageWindow).hb.fill("芝麻开门"),
      ),
    ).toEqual({ filled: true });
    await expect(omniboxInput(page)).toHaveValue("芝麻开门");
    await expect.poll(() => sheetTop(page)).toBeGreaterThan(844);
    await page.keyboard.press("Escape");
    await expect(omniboxInput(page)).toHaveCount(0);
    await expect.poll(() => sheetTop(page, true)).toBe(pulled);
    expect(sent).toEqual([]);
  });

  test("宽屏：分享下面的“附带网页”打开右边的网页窗口，打开才加载，再点收起、还在", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await mockSession(page, viewer);
    const loads = await mock(page);
    await openApp(page, path);
    const toggle = page.locator("#page-button");
    await expect(toggle).toBeVisible();
    await expect(toggle).toHaveAttribute("aria-pressed", "false");
    // Under 分享, not beside it (the author's name runs there).
    const share = await page.locator("#share-button").boundingBox();
    const below = await toggle.boundingBox();
    expect(below?.y ?? 0).toBeGreaterThan(
      (share?.y ?? 0) + (share?.height ?? 0),
    );
    expect(await frameWidth(page)).toBeCloseTo(1200, 0);
    // Only looking at the 红包: its page knows nothing yet.
    expect(loads).toEqual([]);
    await toggle.click();
    await expect(toggle).toHaveAttribute("aria-pressed", "true");
    // The 红包 window narrows beside it; the page loads, nothing asked,
    // the title bar saying whose it is and what it sees.
    await expect.poll(() => frameWidth(page)).toBeCloseTo(460, 0);
    await expect(page.getByRole("separator")).toBeVisible();
    // As tall as the 红包 window's 顶栏, in line with it.
    const bar = await page.locator("header.window-bar").boundingBox();
    const title = await page
      .getByText("来自 @xiaoman 的红包")
      .locator("xpath=../../..")
      .boundingBox();
    expect(title?.y).toBeCloseTo(bar?.y ?? 0, 0);
    expect(title?.height).toBeCloseTo(bar?.height ?? 0, 0);
    const frame = page.locator("iframe[title='puzzle.example.com 的网页']");
    await expect(frame).toHaveAttribute("src", pageUrl);
    await expect(frame).toHaveAttribute(
      "sandbox",
      "allow-scripts allow-forms allow-same-origin allow-popups allow-popups-to-escape-sandbox allow-modals allow-downloads allow-pointer-lock allow-orientation-lock allow-presentation allow-storage-access-by-user-activation",
    );
    // Never the page away; never the camera, the microphone, the place.
    await expect(frame).not.toHaveAttribute("sandbox", /allow-top-navigation/);
    await expect(frame).not.toHaveAttribute(
      "allow",
      /camera|microphone|geolocation|payment/,
    );
    await expect(frame).toHaveAttribute(
      "allow",
      /fullscreen; clipboard-write; .*accelerometer; gyroscope; magnetometer; storage-access/,
    );
    // It is told which 红包 page it is on.
    await expect(frame).toHaveAttribute(
      "referrerpolicy",
      "no-referrer-when-downgrade",
    );
    await expect(
      page
        .frameLocator("iframe[title='puzzle.example.com 的网页']")
        .getByText("今日第 3 题"),
    ).toBeVisible();
    expect(loads).toEqual([pageUrl]);
    expect(decodeURI(referrers[0] ?? "")).toContain(path);

    // Hidden, it stays loaded: back again, the same page, not read again.
    await page.getByRole("button", { name: "收起（网页不会关闭）" }).click();
    await expect.poll(() => frameWidth(page)).toBeCloseTo(1200, 0);
    await expect(toggle).toHaveAttribute("aria-pressed", "false");
    await expect(frame).toHaveCount(1);
    await toggle.click();
    await expect.poll(() => frameWidth(page)).toBeCloseTo(460, 0);
    expect(loads).toEqual([pageUrl]);
    // The same button closes it.
    await toggle.click();
    await expect.poll(() => frameWidth(page)).toBeCloseTo(1200, 0);
  });

  // §2.8 (2026-12-19): 收起 does not close the page, and hidden it went on
  // playing with nothing on the screen to say so, on every page of the
  // site. Loaded and out of sight, it is docked at the screen's edge.
  test("宽屏：收起后网页窗口缩成红包窗口右上角外的停靠条，点它展开（别的页面上先回红包页）；× 才关闭网页，再打开重新加载", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await mockSession(page, viewer);
    const loads = await mock(page);
    await openApp(page, path);
    const toggle = page.locator("#page-button");
    const dock = page.locator("[data-page-dock]");
    const frame = page.locator("iframe[title='puzzle.example.com 的网页']");
    const putAway = page.getByRole("button", { name: "收起（网页不会关闭）" });
    // Nothing loaded, nothing docked.
    await expect(toggle).toBeVisible();
    await expect(dock).toBeHidden();
    await toggle.click();
    await expect(frame).toHaveCount(1);
    await expect(dock).toBeHidden();
    await putAway.click();
    await expect.poll(() => frameWidth(page)).toBeCloseTo(1200, 0);
    await expect(dock).toBeVisible();
    await expect(frame).toHaveCount(1);
    // Beside the 红包 window's upper right corner, a strip only as long as
    // what it holds: ×, then 展开, the page's mark and the 红包's title.
    const main = page.locator(".app-window-frame");
    await expect
      .poll(async () => {
        const [strip, window] = await Promise.all([
          dock.boundingBox(),
          main.boundingBox(),
        ]);
        if (!strip || !window) return null;
        return {
          gap: Math.round(strip.x - (window.x + window.width)),
          top: Math.round(strip.y - window.y),
          width: Math.round(strip.width),
          short: strip.height < 361 && strip.height < window.height / 2,
        };
      })
      .toEqual({ gap: 16, top: 0, width: 56, short: true });
    await expect(dock).toContainText("谜题红包");
    await dock
      .getByRole("button", { name: "展开附带网页：puzzle.example.com" })
      .click();
    await expect.poll(() => frameWidth(page)).toBeCloseTo(460, 0);
    await expect(dock).toBeHidden();
    // Off its 红包's page it is docked too (it was open); from there it
    // goes back to the 红包's page and opens, the same page, not read again.
    await page.getByRole("link", { name: "首页" }).click();
    await expect(dock).toBeVisible();
    await expect(frame).toHaveCount(1);
    await dock
      .getByRole("button", {
        name: "回到红包页，展开附带网页：puzzle.example.com",
      })
      .click();
    await expect.poll(() => decodeURI(page.url())).toContain(path);
    await expect.poll(() => frameWidth(page)).toBeCloseTo(460, 0);
    expect(loads).toEqual([pageUrl]);
    // × closes it: the page is gone; opened again, it is read again.
    await putAway.click();
    await dock.getByRole("button", { name: "关闭附带网页" }).click();
    await expect(frame).toHaveCount(0);
    await expect(dock).toBeHidden();
    await toggle.click();
    await expect(frame).toHaveCount(1);
    expect(loads).toEqual([pageUrl, pageUrl]);
  });

  // The same on a narrow screen, where the sheet's bar is the dock on the
  // 红包's page and a pill in the corner is elsewhere.
  test("手机：加载过的网页，横栏上有 × 关闭；离开红包页留一个小圆钮，点它回红包页、抽屉拉满", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await mockSession(page, viewer);
    const loads = await mock(page);
    await openApp(page, path);
    const bar = page.getByRole("button", {
      name: "上拉查看附带网页：puzzle.example.com",
    });
    const down = page.getByRole("button", { name: "收起", exact: true });
    const close = page.getByRole("button", { name: "关闭附带网页" });
    const dock = page.locator("[data-page-dock]");
    const frame = page.locator("iframe[title='puzzle.example.com 的网页']");
    await expect(bar).toBeVisible();
    // Not loaded: nothing to close.
    await expect(close).toHaveCount(0);
    await bar.click();
    await expect(frame).toHaveCount(1);
    await down.click();
    await expect(close).toBeVisible();
    await expect(dock).toHaveCount(0);
    // Off its 红包's page: a pill in the lower right corner.
    await page.getByRole("link", { name: "首页" }).click();
    await expect(dock).toBeVisible();
    await expect
      .poll(async () => {
        const box = await dock.boundingBox();
        return box ? Math.round(box.x + box.width) : 0;
      })
      .toBeGreaterThan(390 - 24);
    const box = await dock.boundingBox();
    expect((box?.y ?? 0) + (box?.height ?? 0)).toBeGreaterThan(844 - 24);
    await expect(frame).toHaveCount(1);
    await dock
      .getByRole("button", {
        name: "回到红包页，展开附带网页：puzzle.example.com",
      })
      .click();
    await expect(down).toBeVisible();
    expect(loads).toEqual([pageUrl]);
    await down.click();
    await close.click();
    await expect(frame).toHaveCount(0);
    await expect(close).toHaveCount(0);
    await expect(bar).toBeVisible();
  });

  test("手机：小圆钮可以拖开，松手停到那一边的下角，下次还在那边；拖完松手不算点", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await page.emulateMedia({ reducedMotion: "reduce" });
    await mockSession(page, viewer);
    await mock(page);
    await openApp(page, path);
    await page
      .getByRole("button", { name: "上拉查看附带网页：puzzle.example.com" })
      .click();
    await expect(
      page.locator("iframe[title='puzzle.example.com 的网页']"),
    ).toHaveCount(1);
    await page.getByRole("button", { name: "收起", exact: true }).click();
    await page.getByRole("link", { name: "首页" }).click();
    const dock = page.locator("[data-page-dock]");
    const mark = dock.getByRole("button", {
      name: "回到红包页，展开附带网页：puzzle.example.com",
    });
    await expect(mark).toBeVisible();
    await expect(dock).toHaveAttribute("data-side", "right");
    const dragTo = async (x: number, y: number) => {
      const at = await mark.boundingBox();
      if (!at) throw new Error("no pill");
      await page.mouse.move(at.x + at.width / 2, at.y + at.height / 2);
      await page.mouse.down();
      await page.mouse.move(x + 40, y + 40, { steps: 6 });
      await page.mouse.move(x, y, { steps: 6 });
      await page.mouse.up();
    };
    // Its bottom where it rests: 12 above the screen's, within the pill.
    const resting = async () => {
      const at = await mark.boundingBox();
      return at ? Math.round(at.y + at.height) : 0;
    };
    const restingAt = await resting();
    // Up and over the middle: in the lower left corner, and the drag was
    // no tap (still here).
    await dragTo(120, 420);
    await expect(dock).toHaveAttribute("data-side", "left");
    await expect
      .poll(async () => Math.round((await mark.boundingBox())?.x ?? 0))
      .toBe(12 + 6);
    await expect.poll(resting).toBe(restingAt);
    expect(new URL(page.url()).pathname).toBe("/");
    // Kept: back to the 红包 and away again, still on the left.
    await mark.click();
    await page.getByRole("button", { name: "收起", exact: true }).click();
    await page.getByRole("link", { name: "首页" }).click();
    await expect(mark).toBeVisible();
    await expect(dock).toHaveAttribute("data-side", "left");
    // Not past the middle: back where it was.
    await dragTo(150, 300);
    await expect(dock).toHaveAttribute("data-side", "left");
    await expect.poll(resting).toBe(restingAt);
    await dragTo(330, 500);
    await expect(dock).toHaveAttribute("data-side", "right");
    await expect
      .poll(async () => {
        const at = await dock.boundingBox();
        return at ? Math.round(at.x + at.width) : 0;
      })
      .toBe(390 - 12);
    await expect.poll(resting).toBe(restingAt);
  });

  // 2026-12-02: while a dialog was open the page beside it was out of
  // reach and a click there did nothing at all. Now it is the dialog's, as
  // a click on its 压暗层 is; the page itself never gets it.
  test("宽屏：弹窗开着时点旁边的网页窗口，等于点压暗层：弹窗关上，网页没收到这一下", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await mockSession(page, viewer);
    await mock(page);
    await openApp(page, path);
    await page.locator("#page-button").click();
    const frame = page.locator("iframe[title='puzzle.example.com 的网页']");
    await expect(
      page
        .frameLocator("iframe[title='puzzle.example.com 的网页']")
        .getByText("今日第 3 题"),
    ).toBeVisible();
    const middle = async () => {
      const at = await frame.boundingBox();
      return {
        x: (at?.x ?? 0) + (at?.width ?? 0) / 2,
        y: (at?.y ?? 0) + (at?.height ?? 0) / 2,
      };
    };
    // Counted inside the page (another origin: read through its frame).
    const inner = page.frames().find((each) => each.url() === pageUrl);
    if (!inner) throw new Error("no page frame");
    await inner.evaluate(() => {
      window.addEventListener("click", () => {
        document.body.dataset.clicks = String(
          Number(document.body.dataset.clicks ?? 0) + 1,
        );
      });
    });
    const clicks = () =>
      inner.evaluate(() => Number(document.body.dataset.clicks ?? 0));
    // It opens from its edge: there to be clicked once it is that wide.
    await expect
      .poll(async () => {
        const { x, y } = await middle();
        return page.evaluate(
          ([x, y]) => document.elementFromPoint(x, y)?.tagName,
          [x, y] as const,
        );
      })
      .toBe("IFRAME");
    // A window dialog (分享), then a 红包 panel (参与名单).
    for (const open of [
      () => page.getByRole("button", { name: "分享" }).click(),
      () => page.locator("#roster-entry").click(),
    ]) {
      await open();
      const dialog = page.getByRole("dialog");
      await expect(dialog).toBeVisible();
      const { x, y } = await middle();
      await page.mouse.click(x, y);
      await expect(dialog).toHaveCount(0);
      expect(await clicks()).toBe(0);
    }
    // No dialog: the page has its clicks again.
    const { x, y } = await middle();
    await page.mouse.click(x, y);
    await expect.poll(clicks).toBe(1);
  });

  test("宽屏：这个浏览器记住开着的网页窗口，下次进来照样开着；关了就不再开", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await mockSession(page, viewer);
    const loads = await mock(page);
    await openApp(page, path);
    await page.locator("#page-button").click();
    await expect.poll(() => frameWidth(page)).toBeCloseTo(460, 0);
    await page.reload();
    await expect.poll(() => frameWidth(page)).toBeCloseTo(460, 0);
    await expect(page.locator("#page-button")).toHaveAttribute(
      "aria-pressed",
      "true",
    );
    await expect.poll(() => loads.length).toBe(2);
    // Closed, it stays closed next time, and nothing is loaded.
    await page.locator("#page-button").click();
    await expect.poll(() => frameWidth(page)).toBeCloseTo(1200, 0);
    await page.reload();
    await expect(page.locator("#page-button")).toHaveAttribute(
      "aria-pressed",
      "false",
    );
    expect(await frameWidth(page)).toBeCloseTo(1200, 0);
    expect(loads.length).toBe(2);
  });

  test("第一次打开某个网站先确认（§2.5），在网页窗口里：收起就不加载、窗口收起；打开后在原地加载，记住这个网站，刷新再打开不问", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await mockSession(page, viewer);
    const loads = await mock(page, true, note, false);
    await openApp(page, path);
    const toggle = page.locator("#page-button");
    await expect(
      page.getByRole("region", { name: "打开附带网页？" }),
    ).toHaveCount(0);
    await toggle.click();
    const ask = page.getByRole("region", { name: "打开附带网页？" });
    await expect(ask).toBeVisible();
    // Not a dialog over the 红包 window: it stays usable beside it.
    await expect(page.getByRole("dialog")).toHaveCount(0);
    await expect(ask).toContainText(
      "puzzle.example.com 不是红包站的网页，是 @xiaoman 附带的。它能看到你的 IP 和浏览器信息；你登录了的话，还能认出你是哪个 LINUX DO 用户。不要在里面付款、转账或做任何交易；发现违规推广，请联系站长 @lafish。",
    );
    await expect(ask).toContainText("确认后，这个网站下次直接打开。");
    await expect(ask.getByRole("link", { name: "@lafish" })).toHaveAttribute(
      "href",
      "https://linux.do/u/lafish",
    );
    expect(loads).toEqual([]);
    await ask.getByRole("button", { name: "收起" }).click();
    await expect(ask).toBeHidden();
    await expect(toggle).toHaveAttribute("aria-pressed", "false");
    expect(loads).toEqual([]);
    // Asked again; 打开 loads it.
    await toggle.click();
    await ask.getByRole("button", { name: "打开" }).click();
    await expect(
      page
        .frameLocator("iframe[title='puzzle.example.com 的网页']")
        .getByText("今日第 3 题"),
    ).toBeVisible();
    expect(loads).toEqual([pageUrl]);
    await expect(toggle).toHaveAttribute("aria-pressed", "true");
    // Remembered: the window opens again as it was left, unasked.
    await page.reload();
    await expect(
      page
        .frameLocator("iframe[title='puzzle.example.com 的网页']")
        .getByText("今日第 3 题"),
    ).toBeVisible();
    await expect(ask).toHaveCount(0);
  });

  test("宽屏：两扇窗合起来最宽 1680", async ({ page }) => {
    await page.setViewportSize({ width: 2560, height: 1000 });
    await mockSession(page, viewer);
    await mock(page);
    await openApp(page, path);
    await page.locator("#page-button").click();
    await expect.poll(() => frameWidth(page)).toBeCloseTo(460, 0);
    // From the 红包 window's left edge to the page window's right one.
    const both = () =>
      page.evaluate(() => {
        const main = document.querySelector(".app-window-frame");
        const side = main?.nextElementSibling;
        if (!main || !side) return 0;
        return (
          side.getBoundingClientRect().right - main.getBoundingClientRect().left
        );
      });
    await expect.poll(both).toBeCloseTo(1680, 0);
  });

  test("宽屏：全屏是浏览器自己的全屏，网页窗口贴满，标题栏变成一行细条，只留刷新和退出全屏；红包窗口原地不动、点不到；退出或 Esc 缩回原处", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await mockSession(page, viewer);
    await mock(page);
    await openApp(page, path);
    await page.locator("#page-button").click();
    // All the way there: what follows is measured from it.
    await expect.poll(() => frameWidth(page)).toBe(460);
    const frame = page.locator("iframe[title='puzzle.example.com 的网页']");
    await expect(
      page
        .frameLocator("iframe[title='puzzle.example.com 的网页']")
        .getByText("今日第 3 题"),
    ).toBeVisible();
    const box = () =>
      frame.evaluate((element) => {
        const { left, right, bottom } = element.getBoundingClientRect();
        return { left, right, bottom };
      });
    const beside = await box();
    const main = page.locator(".app-window-frame");
    const mainBox = () =>
      main.evaluate((element) => element.getBoundingClientRect().toJSON());
    const before = await mainBox();
    // Each frame of the move: the 红包 window stays where it was.
    const watch = () =>
      main.evaluate(
        (element) =>
          new Promise<string[]>((resolve) => {
            const seen = new Set<string>();
            const start = performance.now();
            const look = () => {
              const { x, y, width, height } = element.getBoundingClientRect();
              seen.add(`${x},${y},${width},${height}`);
              if (performance.now() - start < 800) requestAnimationFrame(look);
              else resolve([...seen]);
            };
            look();
          }),
      );

    let moves = watch();
    await page.getByRole("button", { name: "全屏", exact: true }).click();
    expect(await moves).toEqual([
      `${before.x},${before.y},${before.width},${before.height}`,
    ]);
    // The browser's own full screen, the whole document (its dialogs come
    // over it as ever).
    const browserFull = () =>
      page.evaluate(
        () => document.fullscreenElement === document.documentElement,
      );
    await expect.poll(browserFull).toBe(true);
    // To the page's edges, its title bar one thin line on top.
    await expect.poll(box).toEqual({ left: 0, right: 1440, bottom: 900 });
    const title = await page
      .getByText("@xiaoman · puzzle.example.com", { exact: true })
      .boundingBox();
    expect(title?.y ?? 99).toBeLessThan(32);
    await expect(page.getByText("来自 @xiaoman 的红包")).toHaveCount(0);
    await expect
      .poll(() =>
        frame.evaluate((element) => element.getBoundingClientRect().top),
      )
      .toBeCloseTo(32, 0);
    // Only what is for the page itself: 刷新 and 退出全屏.
    await expect(page.getByRole("button", { name: "刷新" })).toBeVisible();
    for (const name of [
      "在新标签页打开",
      "收窄",
      "放宽",
      "收起（网页不会关闭）",
    ])
      await expect(page.getByRole("button", { name })).toHaveCount(0);
    await expect(page.getByRole("separator")).toHaveCount(0);
    // The 红包 window under it, as it was, out of reach: none of its parts
    // over it, not even the 指令框 (hit-tested as if it were in reach).
    await expect(main).toHaveAttribute("inert", "");
    const over = await main.evaluate((element) => {
      const omnibox = element.querySelector("search")?.getBoundingClientRect();
      if (!omnibox) return "no 指令框";
      element.removeAttribute("inert");
      const hit = document.elementFromPoint(
        omnibox.x + omnibox.width / 2,
        omnibox.y + omnibox.height / 2,
      );
      element.setAttribute("inert", "");
      return hit && element.contains(hit) ? hit.outerHTML.slice(0, 80) : null;
    });
    expect(over).toBeNull();
    expect(await frameWidth(page)).toBeCloseTo(460, 0);

    // Esc (the page itself not in focus): back where it was.
    moves = watch();
    await page.keyboard.press("Escape");
    expect(await moves).toHaveLength(1);
    await expect.poll(box).toEqual(beside);
    await expect.poll(browserFull).toBe(false);
    await expect(main).not.toHaveAttribute("inert");
    await expect(page.getByRole("separator")).toBeVisible();
    for (const name of ["在新标签页打开", "收窄", "收起（网页不会关闭）"])
      await expect(page.getByRole("button", { name })).toBeVisible();

    // And with its button; not kept: reloaded, the windows side by side.
    await page.getByRole("button", { name: "全屏", exact: true }).click();
    await expect.poll(box).toEqual({ left: 0, right: 1440, bottom: 900 });
    await expect.poll(browserFull).toBe(true);
    await page.getByRole("button", { name: "退出全屏" }).click();
    await expect.poll(box).toEqual(beside);
    await expect.poll(browserFull).toBe(false);
    // Left by the browser itself: the window goes back too.
    await page.getByRole("button", { name: "全屏", exact: true }).click();
    await expect.poll(browserFull).toBe(true);
    await page.evaluate(() => document.exitFullscreen());
    await expect.poll(box).toEqual(beside);
    await expect(
      page.getByRole("button", { name: "全屏", exact: true }),
    ).toBeVisible();
    await page.getByRole("button", { name: "全屏", exact: true }).click();
    await expect(page.getByRole("button", { name: "退出全屏" })).toBeVisible();
    await page.reload();
    await expect.poll(() => frameWidth(page)).toBeCloseTo(460, 0);
    await expect(
      page.getByRole("button", { name: "全屏", exact: true }),
    ).toBeVisible();
    await expect(main).not.toHaveAttribute("inert");
  });

  test("宽屏：红包皮上的“附带网页”和说明里的按钮都打开网页窗口", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await mockSession(page, viewer);
    const loads = await mock(page);
    await openApp(page, path);
    // The cover's tag (the button under 分享 has the same name).
    await page.locator("button.hb-chip-hit", { hasText: "附带网页" }).click();
    await expect.poll(() => frameWidth(page)).toBeCloseTo(460, 0);
    await expect.poll(() => loads).toEqual([pageUrl]);
    await page.getByRole("button", { name: "收起（网页不会关闭）" }).click();
    await expect.poll(() => frameWidth(page)).toBeCloseTo(1200, 0);
    // `[打开谜题](#附带网页)` in the 说明 is a button, not a link.
    await expect(page.getByRole("link", { name: "打开谜题" })).toHaveCount(0);
    await page.getByRole("button", { name: "打开谜题" }).click();
    await expect.poll(() => frameWidth(page)).toBeCloseTo(460, 0);
  });

  test("宽屏：把手拖过头，松手收起网页窗口；拖回来就不关", async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await mockSession(page, viewer);
    await mock(page);
    await openApp(page, path);
    await page.locator("#page-button").click();
    await expect.poll(() => frameWidth(page)).toBeCloseTo(460, 0);
    const handle = page.getByRole("separator");
    const box = await handle.boundingBox();
    if (!box) throw new Error("no handle");
    const x = box.x + box.width / 2;
    const y = box.y + box.height / 2;
    const closing = page.getByText("松手收起网页");
    // Past the end (1000 wide here) and 96 more: it would close…
    await page.mouse.move(x, y);
    await page.mouse.down();
    await page.mouse.move(x + 700, y, { steps: 20 });
    await expect(closing).toBeVisible();
    await expect(page.getByText("往回拖可以取消")).toBeVisible();
    // …but back within it, it would not; let go there, it stays.
    await page.mouse.move(x + 560, y, { steps: 8 });
    await expect(closing).toBeHidden();
    await page.mouse.up();
    await expect(handle).toBeVisible();
    await expect.poll(() => frameWidth(page)).toBeCloseTo(1000, 0);
    // Far past it, let go: the page window hides, the 红包 window whole.
    const again = await handle.boundingBox();
    if (!again) throw new Error("no handle");
    await page.mouse.move(again.x + again.width / 2, y);
    await page.mouse.down();
    await page.mouse.move(again.x + 300, y, { steps: 12 });
    await expect(closing).toBeVisible();
    await page.mouse.up();
    await expect(handle).toHaveCount(0);
    await expect.poll(() => frameWidth(page)).toBeCloseTo(1200, 0);
  });

  test("宽屏：拖把手时红包皮跟着手：宽和窗口一样，高不落在内容后面，跨过 640 也是；拖到一半返回，不留下拖动", async ({
    page,
  }) => {
    // 120 steps of the pointer, each drawn: long where frames are few.
    test.slow();
    await page.setViewportSize({ width: 1440, height: 900 });
    await mockSession(page, viewer);
    await mock(page);
    await openApp(page, "/help");
    await page.evaluate((to) => {
      const { __TSR_index: index } = history.state as { __TSR_index: number };
      history.pushState({ __TSR_index: index + 1, key: "to" }, "", to);
    }, path);
    await page.locator("#page-button").click();
    const handle = page.getByRole("separator");
    await expect(handle).toBeVisible();
    await expect.poll(() => frameWidth(page)).toBeCloseTo(460, 0);
    const box = await handle.boundingBox();
    if (!box) throw new Error("no handle");
    const x = box.x + box.width / 2;
    const y = box.y + box.height / 2;
    await page.mouse.move(x, y);
    await page.mouse.down();
    // Each frame as it was drawn: how far the red is from the window's
    // width and from its content's height.
    await page.evaluate(() => {
      const off = { frames: 0, wide: 0, tall: 0 };
      (window as unknown as { hbOff: typeof off }).hbOff = off;
      const box = (at: string) =>
        document.querySelector(at)?.getBoundingClientRect() ?? new DOMRect();
      const drawn = () => {
        const cover = box("[data-hb-part='cover']");
        const inside = box("[data-hb-part='cover'] > :first-child");
        const frame = box(".app-window-frame");
        off.frames += 1;
        off.wide = Math.max(off.wide, Math.abs(cover.width - frame.width));
        off.tall = Math.max(off.tall, Math.abs(cover.height - inside.height));
      };
      const next = () =>
        requestAnimationFrame(() => {
          const { port1, port2 } = new MessageChannel();
          port1.onmessage = drawn;
          port2.postMessage(null);
          next();
        });
      next();
    });
    await page.mouse.move(x + 380, y, { steps: 40 });
    await page.mouse.move(x + 60, y, { steps: 40 });
    await page.mouse.move(x + 300, y, { steps: 40 });
    const off = await page.evaluate(
      () =>
        (
          window as unknown as {
            hbOff: { frames: number; wide: number; tall: number };
          }
        ).hbOff,
    );
    expect(off.frames).toBeGreaterThan(10);
    expect(off.wide).toBeLessThan(1);
    // It was some 60 behind for 0.4 s at each crossing.
    expect(off.tall).toBeLessThan(24);
    // Back with the line still in the hand: the window whole again, and the
    // next drag begins anew.
    await page.goBack();
    await page.mouse.move(x + 340, y, { steps: 5 });
    await expect(handle).toHaveCount(0);
    await expect.poll(() => frameWidth(page)).toBeCloseTo(1200, 0);
    await page.mouse.up();
    await page.goForward();
    await expect(handle).toBeVisible();
    await expect.poll(() => frameWidth(page)).toBeCloseTo(760, 0);
    await expect(page.getByText("松手收起网页")).toHaveCount(0);
  });

  test("没有附带网页的红包：没有按钮、标签，说明里只有文字", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await mockSession(page, viewer);
    await mock(page, false);
    await openApp(page, path);
    await expect(page.getByRole("heading", { name: "谜题红包" })).toBeVisible();
    await expect(page.locator("#share-button")).toBeVisible();
    await expect(page.locator("#page-button")).toHaveCount(0);
    await expect(
      page.getByRole("button", { name: "附带网页", exact: true }),
    ).toHaveCount(0);
    await expect(page.getByText("打开谜题")).toBeVisible();
    await expect(page.getByRole("button", { name: "打开谜题" })).toHaveCount(0);
  });

  test("打开红包页时自动打开（§2.7），宽屏：一进来网页窗口就开着；自己收起以后，刷新不再自动打开", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await mockSession(page, viewer);
    const loads = await mock(page, true, note, true, true);
    await openApp(page, path);
    const toggle = page.locator("#page-button");
    await expect(toggle).toHaveAttribute("aria-pressed", "true");
    await expect(
      page
        .frameLocator("iframe[title='puzzle.example.com 的网页']")
        .getByText("今日第 3 题"),
    ).toBeVisible();
    expect(loads).toEqual([pageUrl]);
    await page.getByRole("button", { name: "收起（网页不会关闭）" }).click();
    await expect(toggle).toHaveAttribute("aria-pressed", "false");
    await page.reload();
    await expect(toggle).toBeVisible();
    await page.waitForTimeout(600);
    await expect(toggle).toHaveAttribute("aria-pressed", "false");
    expect(loads).toEqual([pageUrl]);
  });

  test("打开红包页时自动打开（§2.7），宽屏，标签页在后台加载（一帧画面都没有）：网页窗口照样就位、网页照样加载，不等画面", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    // A tab opened in the background: hidden, and no frame is drawn.
    await page.addInitScript(() => {
      if (window.top !== window) return;
      window.requestAnimationFrame = () => 0;
      Object.defineProperty(document, "hidden", { get: () => true });
      Object.defineProperty(document, "visibilityState", {
        get: () => "hidden",
      });
    });
    await mockSession(page, viewer);
    const loads = await mock(page, true, note, true, true);
    await page.goto(path);
    // openApp's wait is paced by frames: by the clock here.
    await page.waitForFunction(
      () =>
        (window as unknown as { hbBoot?: { done: boolean } }).hbBoot?.done ===
        true,
      null,
      { polling: 100 },
    );
    await expect(page.locator("#page-button")).toHaveAttribute(
      "aria-pressed",
      "true",
    );
    // Beside its page, not left whole with the button pressed in.
    await expect.poll(() => frameWidth(page)).toBe(460);
    await expect.poll(() => loads).toEqual([pageUrl]);
  });

  test("打开红包页时自动打开（§2.7），手机：一进来抽屉就拉满；没确认过的网站在抽屉里先问；自己拉回去以后，刷新不再拉起", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await mockSession(page, viewer);
    const loads = await mock(page, true, note, false, true);
    await openApp(page, path);
    const ask = page.getByRole("region", { name: "打开附带网页？" });
    await expect(ask).toBeVisible();
    await expect(page.getByRole("dialog")).toHaveCount(0);
    expect(loads).toEqual([]);
    await ask.getByRole("button", { name: "打开" }).click();
    await expect(
      page
        .frameLocator("iframe[title='puzzle.example.com 的网页']")
        .getByText("今日第 3 题"),
    ).toBeVisible();
    expect(loads).toEqual([pageUrl]);
    await page.getByRole("button", { name: "收起" }).click();
    const bar = page.getByRole("button", {
      name: "上拉查看附带网页：puzzle.example.com",
    });
    await expect(bar).toBeVisible();
    await page.reload();
    await expect(bar).toBeVisible();
    await page.waitForTimeout(600);
    await expect(page.getByRole("button", { name: "收起" })).toHaveCount(0);
    await expect(ask).toHaveCount(0);
  });

  test("手机：第一次拉起抽屉先确认，在抽屉里；打开后在原地加载，收起就回到横栏", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await mockSession(page, viewer);
    const loads = await mock(page, true, note, false);
    await openApp(page, path);
    const bar = page.getByRole("button", {
      name: "上拉查看附带网页：puzzle.example.com",
    });
    const ask = page.getByRole("region", { name: "打开附带网页？" });
    // Out of reach while the sheet is down.
    await expect(ask).toHaveCount(0);
    await bar.click();
    await expect(ask).toBeVisible();
    await ask.getByRole("button", { name: "收起" }).click();
    await expect(bar).toBeVisible();
    await expect(ask).toHaveCount(0);
    expect(loads).toEqual([]);
    await bar.click();
    await ask.getByRole("button", { name: "打开" }).click();
    await expect(
      page
        .frameLocator("iframe[title='puzzle.example.com 的网页']")
        .getByText("今日第 3 题"),
    ).toBeVisible();
    await expect(page.getByRole("button", { name: "收起" })).toBeVisible();
    expect(loads).toEqual([pageUrl]);
  });

  test("手机：点底部横栏拉满抽屉才加载，收起回到横栏", async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await mockSession(page, viewer);
    const loads = await mock(page);
    await openApp(page, path);
    const bar = page.getByRole("button", {
      name: "上拉查看附带网页：puzzle.example.com",
    });
    await expect(bar).toBeVisible();
    expect(loads).toEqual([]);
    const elsewhere = page.getByRole("button", { name: "在新标签页打开" });
    await expect(elsewhere).toHaveCount(0);
    await bar.click();
    await expect(
      page
        .frameLocator("iframe[title='puzzle.example.com 的网页']")
        .getByText("今日第 3 题"),
    ).toBeVisible();
    // Pulled up, it opens whole too (a site that refuses frames shows
    // nothing in the sheet), beside 刷新, as beside the 红包 window.
    await expect(page.getByRole("button", { name: "刷新" })).toBeVisible();
    await page.context().route(pageUrl, (route) =>
      route.fulfill({
        contentType: "text/html",
        body: "<title>谜题</title>",
      }),
    );
    const [opened] = await Promise.all([
      page.context().waitForEvent("page"),
      elsewhere.click(),
    ]);
    await expect.poll(() => opened.url()).toBe(pageUrl);
    await opened.close();
    await page.getByRole("button", { name: "收起" }).click();
    await expect(bar).toBeVisible();
    await expect(elsewhere).toHaveCount(0);
    expect(loads).toEqual([pageUrl]);
    // The button under 分享 pulls it up too.
    await page.locator("#page-button").click();
  });

  test("手机：拉起来露出一半顶栏、没有把手；按钮依次是刷新、在新标签页打开、全屏；全屏是浏览器自己的全屏，抽屉铺满屏幕，一行细条只留刷新和退出全屏", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await page.emulateMedia({ reducedMotion: "reduce" });
    await mockSession(page, viewer);
    await mock(page);
    await openApp(page, path);
    await page
      .getByRole("button", { name: "上拉查看附带网页：puzzle.example.com" })
      .click();
    const frame = page.locator("iframe[title='puzzle.example.com 的网页']");
    await expect(
      page
        .frameLocator("iframe[title='puzzle.example.com 的网页']")
        .getByText("今日第 3 题"),
    ).toBeVisible();
    // Half the 顶栏 (64) above it, its head on top: no handle.
    await expect.poll(() => sheetTop(page, true)).toBe(32);
    const box = () =>
      frame.evaluate((element) => {
        const { top, left, right, bottom } = element.getBoundingClientRect();
        return {
          top: Math.round(top),
          left: Math.round(left),
          right: Math.round(right),
          bottom: Math.round(bottom),
        };
      });
    await expect
      .poll(box)
      .toEqual({ top: 80, left: 0, right: 390, bottom: 844 });
    const xOf = async (name: string) =>
      (await page.getByRole("button", { name, exact: true }).boundingBox())
        ?.x ?? 0;
    const order = [
      await xOf("刷新"),
      await xOf("在新标签页打开"),
      await xOf("全屏"),
    ];
    expect([...order].sort((a, b) => a - b)).toEqual(order);
    const browserFull = () =>
      page.evaluate(
        () => document.fullscreenElement === document.documentElement,
      );
    await page.getByRole("button", { name: "全屏", exact: true }).click();
    await expect.poll(browserFull).toBe(true);
    // The whole screen, the thin bar over the page.
    await expect
      .poll(box)
      .toEqual({ top: 32, left: 0, right: 390, bottom: 844 });
    await expect(
      page.getByText("@xiaoman · puzzle.example.com", { exact: true }),
    ).toBeVisible();
    await expect(page.getByRole("button", { name: "刷新" })).toBeVisible();
    for (const name of ["在新标签页打开", "收起"])
      await expect(page.getByRole("button", { name, exact: true })).toHaveCount(
        0,
      );
    // Its button, then the browser's own way out.
    await page.getByRole("button", { name: "退出全屏" }).click();
    await expect.poll(browserFull).toBe(false);
    await expect.poll(() => sheetTop(page, true)).toBe(32);
    await page.getByRole("button", { name: "全屏", exact: true }).click();
    await expect.poll(browserFull).toBe(true);
    await page.evaluate(() => document.exitFullscreen());
    await expect.poll(() => sheetTop(page, true)).toBe(32);
    await expect(
      page.getByRole("button", { name: "全屏", exact: true }),
    ).toBeVisible();
  });

  test("手机：浏览器没有全屏（iPhone）就没有全屏按钮", async ({ page }) => {
    await page.addInitScript(() => {
      for (const name of ["fullscreenEnabled", "webkitFullscreenEnabled"])
        Object.defineProperty(Document.prototype, name, { get: () => false });
    });
    await page.setViewportSize({ width: 390, height: 844 });
    await mockSession(page, viewer);
    await mock(page);
    await openApp(page, path);
    await page
      .getByRole("button", { name: "上拉查看附带网页：puzzle.example.com" })
      .click();
    await expect(
      page.getByRole("button", { name: "在新标签页打开" }),
    ).toBeVisible();
    await expect(
      page.getByRole("button", { name: "全屏", exact: true }),
    ).toHaveCount(0);
  });

  test("手机：弹窗打开时抽屉让到屏幕下面，红包窗口铺到底、压暗盖满；关上弹窗抽屉回来", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    // Still, so where it rests is where it is (no bounce, no nod).
    await page.emulateMedia({ reducedMotion: "reduce" });
    await mockSession(page, viewer);
    await mock(page);
    await openApp(page, path);
    await expect(
      page.getByRole("button", { name: /^上拉查看附带网页/ }),
    ).toBeVisible();
    await expect.poll(() => sheetTop(page)).toBeGreaterThan(700);
    const resting = await sheetTop(page);
    // The 红包 window ends above the sheet.
    await expect.poll(() => frameHeight(page)).toBeLessThan(844);
    await page.getByRole("button", { name: "分享" }).click();
    const dialog = page.getByRole("dialog");
    await expect(dialog).toBeVisible();
    // Below the screen; the window, and its 压暗层, reach the bottom: one
    // 压暗层 over everything, none of the sheet's own.
    await expect.poll(() => sheetTop(page)).toBeGreaterThan(844);
    await expect.poll(() => frameHeight(page)).toBe(844);
    const scrim = await page
      .locator("[data-window-layer] .scrim")
      .last()
      .boundingBox();
    expect((scrim?.y ?? 0) + (scrim?.height ?? 0)).toBeCloseTo(844, 0);
    await page.mouse.click(195, 40);
    await expect(dialog).toHaveCount(0);
    // Back: the sheet where it was, the window above it again.
    await expect.poll(() => sheetTop(page)).toBe(resting);
    await expect.poll(() => frameHeight(page)).toBeLessThan(844);
  });

  test("手机：说明弹窗里的按钮先关上弹窗，再拉满抽屉", async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await mockSession(page, viewer);
    const loads = await mock(
      page,
      true,
      `${"规则写在这里，一行一行地往下写。\n\n".repeat(10)}[打开谜题](#附带网页)`,
    );
    await openApp(page, path);
    await page.getByRole("button", { name: "展开全文" }).click();
    const dialog = page.getByRole("dialog");
    await expect(dialog).toBeVisible();
    await dialog.getByRole("button", { name: "打开谜题" }).click();
    await expect(dialog).toHaveCount(0);
    await expect.poll(() => loads).toEqual([pageUrl]);
  });

  /** The page with the SDK, running `script`; opened, its frame handed back. */
  async function openHostile(
    page: Page,
    script: string,
    as: typeof viewer | null = viewer,
  ) {
    await page.context().grantPermissions(["local-network-access"]);
    await mockSession(page, as);
    await mock(page);
    await page.route("https://puzzle.example.com/**", (route) =>
      route.fulfill({
        contentType: "text/html; charset=utf-8",
        body: `<!doctype html><title>谜题</title><h1>今日第 3 题</h1><script src="${new URL(page.url()).origin}/sdk/v1.js"></script><script>${script}</script>`,
      }),
    );
    await openApp(page, path);
  }
  const wide = { width: 1440, height: 900 };

  test("网页一直要身份：点了不允许以后不再问，直到它停下来；网页收得起来", async ({
    page,
  }) => {
    await page.setViewportSize(wide);
    await openHostile(
      page,
      "window.loop=true;(async()=>{while(window.loop)await hb.identity()})()",
    );
    await page.locator("#page-button").click();
    const ask = page.getByRole("dialog", { name: "让这个网页知道你是谁？" });
    await ask.getByRole("button", { name: "不允许" }).click();
    await expect(ask).toHaveCount(0);
    // Longer than it stays quiet for one that asks once.
    await page.waitForTimeout(3_000);
    await expect(ask).toHaveCount(0);
    // It stopped, and asks again later: as any page may.
    const frame = page.frame({ url: pageUrl });
    await frame?.evaluate(() => {
      (window as unknown as { loop: boolean }).loop = false;
    });
    await page.waitForTimeout(2_200);
    await frame?.evaluate(() => {
      void (
        window as unknown as { hb: { identity(): Promise<unknown> } }
      ).hb.identity();
    });
    await expect(ask).toBeVisible();
    await ask.getByRole("button", { name: "不允许" }).click();
    const away = page.getByRole("button", { name: "收起（网页不会关闭）" });
    await away.click();
    await expect(away).toHaveCount(0);
  });

  test("网页一直弹登录、分享：关掉以后不再跟着弹出来", async ({ page }) => {
    await page.setViewportSize(wide);
    const loop = (type: string) =>
      `setInterval(()=>parent.postMessage({hb:1,id:1,type:"${type}",text:"来玩"},"*"),100)`;
    await openHostile(page, loop("share"));
    await page.locator("#page-button").click();
    const share = page.getByRole("dialog").filter({ hasText: "分享红包" });
    await expect(share).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(share).toHaveCount(0);
    await page.waitForTimeout(3_000);
    await expect(page.getByRole("dialog")).toHaveCount(0);
  });

  test("没登录，网页一直要登录：关掉登录卡片以后不再跟着弹出来", async ({
    page,
  }) => {
    await page.setViewportSize(wide);
    await openHostile(
      page,
      `setInterval(()=>parent.postMessage({hb:1,id:1,type:"login"},"*"),100)`,
      null,
    );
    await page.locator("#page-button").click();
    await expect(page.getByRole("dialog")).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(page.getByRole("dialog")).toHaveCount(0);
    await page.waitForTimeout(3_500);
    await expect(page.getByRole("dialog")).toHaveCount(0);
  });

  for (const [speed, slow] of [
    ["", 1],
    ["很慢的", 6],
  ] as const)
    test(`${speed}手机：网页里连着点的时候弹出来的许可，“允许”不接这几下；停手以后点才算`, async ({
      page,
    }) => {
      await page.setViewportSize({ width: 390, height: 844 });
      await openHostile(
        page,
        `let taps=0;addEventListener("pointerdown",()=>{if(++taps===3)parent.postMessage({hb:1,id:9,type:"identity"},"*")})`,
      );
      let given = 0;
      await page.route(`**/api/activities/${id}/page-identity`, (route) => {
        given += 1;
        return route.fulfill({
          json: {
            token: "header.claims.signature",
            expiresAt: iso(now + 600_000),
            user: { id: "10086", username: "xiaoming", name: "小明", level: 2 },
          },
        });
      });
      await page.locator("button[aria-label^='上拉查看附带网页']").click();
      await expect(
        page.frameLocator("iframe").getByText("今日第 3 题"),
      ).toBeVisible();
      const ask = page.getByRole("dialog", { name: "让这个网页知道你是谁？" });
      const yes = ask.getByRole("button", { name: "允许", exact: true });
      await page.waitForTimeout(800);
      // A busy or an old phone: the dialog is long on its way up, and 允许
      // came under the finger ready (2026-12-29).
      const phone = await page.context().newCDPSession(page);
      await phone.send("Emulation.setCPUThrottlingRate", { rate: slow });
      // Where 允许 comes at this size.
      const at = { x: 300, y: 800 };
      // On the finger's own time, not once the page has answered the last
      // (page.mouse waits for it): a slow one would space them out until
      // each is a press of its own.
      const taps: Promise<unknown>[] = [];
      let tapping = true;
      const finger = (async () => {
        while (tapping) {
          for (const type of ["mousePressed", "mouseReleased"] as const)
            taps.push(
              phone.send("Input.dispatchMouseEvent", {
                type,
                ...at,
                button: "left",
                clickCount: 1,
              }),
            );
          await new Promise((next) => setTimeout(next, 150));
        }
      })();
      await expect(ask).toBeVisible({ timeout: 15_000 });
      await page.waitForTimeout(2_000);
      tapping = false;
      await finger;
      await Promise.all(taps);
      await expect(ask).toBeVisible();
      const box = await yes.boundingBox();
      expect(box && at.x > box.x && at.x < box.x + box.width).toBe(true);
      expect(box && at.y > box.y && at.y < box.y + box.height).toBe(true);
      expect(given).toBe(0);
      // No more taps for a moment: this one is for it.
      await page.waitForTimeout(700);
      await yes.click();
      await expect.poll(() => given).toBe(1);
      await expect(ask).toHaveCount(0);
    });

  test("网页自己往历史里加了几条：分享窗口照样一次就关掉", async ({ page }) => {
    await page.setViewportSize(wide);
    await openHostile(page, "");
    await page.locator("#page-button").click();
    await expect(
      page.frameLocator("iframe").getByText("今日第 3 题"),
    ).toBeVisible();
    const frame = page.frames().find((one) => one.url().startsWith(pageUrl));
    const share = page.getByRole("dialog").filter({ hasText: "分享红包" });
    for (const script of [
      `location.hash="room-1"`,
      `history.pushState({},"","");addEventListener("popstate",()=>history.pushState({},"",""))`,
    ]) {
      await frame?.evaluate(() =>
        parent.postMessage({ hb: 1, id: 5, type: "share", text: "来玩" }, "*"),
      );
      await expect(share).toBeVisible();
      await page.waitForTimeout(500);
      await frame?.evaluate(script);
      await share.getByRole("button", { name: "关闭" }).first().click();
      await expect(share).toHaveCount(0);
      await page.waitForTimeout(2_200);
      await expect(share).toHaveCount(0);
    }
    expect(decodeURIComponent(new URL(page.url()).pathname)).toBe(path);
  });
});
