import {
  expect,
  type Locator,
  type Page,
  test,
  type WebSocketRoute,
} from "@playwright/test";
import {
  type ActivityError,
  type ActivityPasswords,
  type ActivityViewersDetail,
  type AuthorClaim,
  type AuthorClaimList,
  type ClaimDetail,
  type ClaimResult,
  emptyActivityInput,
  encodeActivityEmoji,
  FORUM_EMOJI,
  forumShareLink,
  forumShareWithPassword,
  type ManagedActivity,
  type OpeningWatchView,
  type PublicActivity,
  type PublicRecipient,
  type SolveResult,
} from "../packages/contracts/src";
import {
  csrfToken,
  expectPath,
  haptics,
  type MockUser,
  mockSession,
  omniboxInput,
  openApp,
  recordHaptics,
  setInArial,
  shown,
  viewer,
} from "./support/app";

// The 红包 page (migration phase 2) against a mocked API that keeps its own
// state: the public read, the viewer's part, their 口令, the roster.

const id = "44444444-5555-4666-8777-888888888888";
const code = encodeActivityEmoji(id);
const path = `/🧧/${code}`;

const author: MockUser = {
  id: "author-e2e",
  username: "author",
  displayName: "小满",
  avatarUrl: null,
  isAdmin: false,
};

const openedAt = new Date(Date.now() - 5 * 60_000).toISOString();

function publicActivity(): PublicActivity {
  return {
    id,
    title: "周末红包",
    rewardType: "ldc",
    participationMode: "password",
    status: "active",
    author: {
      id: author.id,
      username: author.username,
      displayName: author.displayName,
      avatarUrl: null,
    },
    forceDedicated: false,
    topicUrl: null,
    openedAt,
    deadlineAt: new Date(Date.now() + 3_600_000).toISOString(),
    quantity: { mode: "exact", total: 3, claimed: 1, remaining: 2 },
    reward: {
      mode: "fixed",
      totalAmount: "0.30",
      unitAmount: "0.10",
      count: 3,
    },
    beforeInfo: [
      "**周末快乐**，口令在[帖子里](https://example.test/t/1)。",
      "",
      ...Array.from({ length: 12 }, (_, line) => `- 第 ${line + 1} 条说明`),
    ].join("\n"),
    paymentMode: "simulation",
  };
}

/** Forum avatars, served here as a small picture. */
const avatarOf = (name: string) =>
  `https://avatars.example.test/${encodeURIComponent(name)}.svg`;

function recipient(name: string, minutes: number): PublicRecipient {
  return {
    id: `claim-${name}`,
    username: name,
    displayName: name,
    avatarUrl: avatarOf(name),
    claimedAt: new Date(Date.parse(openedAt) + minutes * 60_000).toISOString(),
    amount: "0.10",
  };
}

const passwordOf = { mine: "周末口令2026", other: "公共口令2026" };

/** The public read as the server gives it (and pushes it, live). */
function publicRead(state: {
  activity: PublicActivity;
  recipients: PublicRecipient[];
}): PublicActivity {
  return {
    ...state.activity,
    // The 名单入口's faces: the latest five claims, in this read.
    rosterPreview: [...state.recipients]
      .reverse()
      .slice(0, 5)
      .map(({ id, username, displayName, avatarUrl }) => ({
        id,
        username,
        displayName,
        avatarUrl,
      })),
  };
}

/**
 * Turnstile, faked: a widget that shows its spinner and passes after
 * `window.__turnstileDelay` ms (400 unless a test changes it).
 */
async function fakeTurnstile(page: Page) {
  await page.route(
    "https://challenges.cloudflare.com/turnstile/v0/api.js**",
    (route) =>
      route.fulfill({
        contentType: "text/javascript",
        body: `window.__turnstileRenders = [];
          window.turnstile = {
            render(container, options) {
              window.__turnstileRenders.push({
                sitekey: options.sitekey,
                action: options.action,
                cData: options.cData,
                language: options.language,
              });
              container.textContent = "正在验证…";
              setTimeout(() => {
                container.textContent = "成功！";
                options.callback("e2e-turnstile-token");
              }, window.__turnstileDelay ?? 400);
              return "widget-" + window.__turnstileRenders.length;
            },
            reset() {},
            remove() {},
          };`,
      }),
  );
}

/** One 红包's server, mocked: answers reads and the two writes. */
async function mockHongbao(
  page: Page,
  /**
   * 领取前人机验证: a right 口令 asks for a token first. 🐟额红包: claims go
   * into 🐟额, with no payment (balance-design §14). `more`: 口令 past the
   * two, each one solvable. `note`: the 说明, in place of the long list.
   */
  options: {
    /** true: Turnstile, as 红包 from before the choice; "cap": Cap. */
    humanCheck?: true | "cap";
    fish?: boolean;
    more?: string[];
    note?: string;
  } = {},
) {
  // What a 🐟额红包's claimant has in 🐟额 then: under 1, not out yet.
  await page.route("**/api/me/balance/hongbao", (route) =>
    route.fulfill({ json: { available: false, availableMinor: 10 } }),
  );
  await page.route("https://avatars.example.test/**", (route) =>
    route.fulfill({
      contentType: "image/svg+xml",
      body: '<svg xmlns="http://www.w3.org/2000/svg" width="8" height="8"><rect width="8" height="8" fill="#c82a30"/></svg>',
    }),
  );
  const state = {
    activity: {
      ...publicActivity(),
      ...(options.humanCheck ? { humanCheck: true as const } : {}),
      ...(options.humanCheck === "cap"
        ? { humanCheckMethod: "cap" as const }
        : {}),
      ...(options.fish ? { funding: "balance" as const } : {}),
      ...(options.note !== undefined ? { beforeInfo: options.note } : {}),
    },
    claim: null as ClaimDetail | null,
    recipients: [recipient("早到的人", 1)],
    solved: [] as string[],
    claims: [] as unknown[],
    solves: [] as unknown[],
    /** Reads of each endpoint, to tell polling from pushes. */
    reads: { public: 0, participation: 0, passwords: 0, recipients: 0 },
    /** The viewer's claim, as the server records one. */
    claimMine() {
      state.claim = {
        id: "claim-mine",
        activity: {
          id,
          title: state.activity.title,
          status: "active",
          ...(options.fish ? { funding: "balance" as const } : {}),
        },
        rewardType: "ldc",
        claimedAt: new Date().toISOString(),
        sourcePassword: passwordOf.mine,
        amount: "0.10",
        afterClaimInfo: "谢谢你来，**记得**看帖子。",
        ...(options.fish
          ? {}
          : {
              payment: {
                id: "payment-mine",
                mode: "simulation" as const,
                status: "pending" as const,
                reason: null,
                confirmedAt: null,
              },
            }),
      };
      const { quantity } = state.activity;
      if (quantity.mode === "exact")
        state.activity = {
          ...state.activity,
          quantity: {
            ...quantity,
            claimed: quantity.claimed + 1,
            remaining: quantity.remaining - 1,
          },
        };
      state.recipients = [
        ...state.recipients,
        {
          ...recipient(viewer.username, 6),
          id: state.claim.id,
          displayName: viewer.displayName,
          claimedAt: state.claim.claimedAt,
        },
      ];
      return state.claim;
    },
  };
  const passwords = (): ActivityPasswords => {
    const known = state.claim
      ? [
          { text: passwordOf.mine, isClaimPassword: true, isSolved: false },
          ...state.solved.map((text) => ({
            text,
            isClaimPassword: false,
            isSolved: true,
          })),
        ]
      : [];
    return {
      passwords: known,
      hiddenCount: state.claim
        ? 2 + (options.more?.length ?? 0) - known.length
        : 0,
      canSolve: Boolean(state.claim),
    };
  };
  await page.route(`**/api/activities/${id}**`, async (route) => {
    const request = route.request();
    const rest = new URL(request.url()).pathname.slice(
      `/api/activities/${id}`.length,
    );
    if (rest === "" && request.method() === "GET") {
      state.reads.public += 1;
      return route.fulfill({ json: { activity: publicRead(state) } });
    }
    if (rest.startsWith("/participation")) {
      state.reads.participation += 1;
      return route.fulfill({
        json: { claim: state.claim, registration: null },
      });
    }
    if (rest === "/passwords") {
      state.reads.passwords += 1;
      return route.fulfill({ json: passwords() });
    }
    if (rest.startsWith("/recipients")) state.reads.recipients += 1;
    if (rest.startsWith("/recipients"))
      return route.fulfill({
        json: {
          items: state.recipients,
          nextCursor: null,
          // As the server: a row's title is one of these.
          titles: {
            highestClaimIds: state.recipients
              .filter((item) => item.title === "highest")
              .map((item) => item.id),
            lowestClaimIds: state.recipients
              .filter((item) => item.title === "lowest")
              .map((item) => item.id),
          },
        },
      });
    if (rest === "/claim" && request.method() === "POST") {
      const input = request.postDataJSON() as {
        password?: string;
        submissionId: string;
        humanToken?: string;
      };
      state.claims.push(input);
      if (input.password !== passwordOf.mine)
        return route.fulfill({
          json: { result: "incorrect" } satisfies ClaimResult,
        });
      if (options.humanCheck && !input.humanToken)
        return route.fulfill({
          status: 403,
          json: {
            error: {
              code: "HUMAN_CHECK_REQUIRED",
              message: "领取这个红包需要先通过人机验证。",
            },
            humanCheck:
              options.humanCheck === "cap"
                ? {
                    method: "cap",
                    siteKey: "hb-local",
                    action: "claim",
                    cData: id,
                    endpoint: `https://cap.example.test/hb-local/scope/claim:${id}/`,
                  }
                : {
                    siteKey: "1x00000000000000000000AA",
                    action: "claim",
                    cData: id,
                  },
          } satisfies ActivityError,
        });
      return route.fulfill({
        json: {
          result: "claimed",
          claim: state.claimMine(),
        } satisfies ClaimResult,
      });
    }
    if (rest === "/password-solves" && request.method() === "POST") {
      const input = request.postDataJSON() as { password: string };
      state.solves.push(input);
      const solved = [passwordOf.other, ...(options.more ?? [])].includes(
        input.password,
      );
      if (solved) state.solved.push(input.password);
      return route.fulfill({
        json: {
          outcome: solved ? "solved" : "incorrect",
          passwordMatched: solved,
        } satisfies SolveResult,
      });
    }
    return route.fulfill({ status: 404, json: { error: {} } });
  });
  return state;
}

/** A claim's payment, which the mock always makes. */
function paymentOf(claim: ClaimDetail) {
  if (!claim.payment) throw new Error("the mock claim has no payment");
  return claim.payment;
}

async function readClipboard(page: Page) {
  return page.evaluate(() => navigator.clipboard.readText());
}

test.describe("红包页", () => {
  test("震动反馈：按印章轻触一下，口令不对震出错，领到时和打开的红包一起震成功；别的按钮轻点一下", async ({
    page,
  }) => {
    const felt = await recordHaptics(page);
    await mockSession(page, viewer);
    await mockHongbao(page);
    await openApp(page, path);
    // Nothing on the way in.
    expect(await felt()).toEqual([]);
    await page.getByRole("button", { name: "输入口令领取" }).click();
    await expect.poll(felt).toEqual([haptics.light]);
    await omniboxInput(page).fill("不对的口令123");
    await page.keyboard.press("Enter");
    await expect.poll(felt).toEqual([haptics.light, haptics.error]);
    await omniboxInput(page).fill(passwordOf.mine);
    await page.keyboard.press("Enter");
    await expect
      .poll(felt)
      .toEqual([haptics.light, haptics.error, haptics.success]);
    // Any other press: the lightest touch, once.
    await page.getByRole("button", { name: "验证其他口令" }).click();
    await expect
      .poll(felt)
      .toEqual([
        haptics.light,
        haptics.error,
        haptics.success,
        haptics.selection,
      ]);
  });

  test("🐟额红包：皮上写🐟额；领到后金额带小 🐟，状态是已存入🐟额，可以去转出", async ({
    page,
  }) => {
    await mockSession(page, viewer);
    await mockHongbao(page, { fish: true });
    await openApp(page, path);
    const cover = page.getByRole("button", { name: "🐟额" });
    await expect(cover).toBeVisible();
    await page.getByRole("button", { name: "输入口令领取" }).click();
    await omniboxInput(page).fill(passwordOf.mine);
    await page.keyboard.press("Enter");
    await expect(
      page
        .getByRole("status")
        .filter({ hasText: "已领取 0.10 LDC，存进了🐟额。" }),
    ).toHaveCount(1);
    const result = page.locator("[data-hb-part=result]");
    await expect(result.getByText("已存入🐟额")).toBeVisible();
    await expect(result.getByRole("button", { name: "在🐟额" })).toBeVisible();
    await expect(result.getByRole("link", { name: "转出" })).toHaveAttribute(
      "href",
      "/balance",
    );
    // No payment to follow: nothing about 待发放 or Credit accounts.
    await expect(result.getByText("待发放")).toHaveCount(0);
  });

  test("名单入口：真实头像和上面的数字同一次读取；名单只在弹窗开着时跟上", async ({
    page,
  }) => {
    await mockSession(page, null);
    const state = await mockHongbao(page);
    state.activity.quantity = {
      mode: "exact",
      total: 4,
      claimed: 1,
      remaining: 3,
    };
    await openApp(page, path);
    const entry = page.locator("#roster-entry");
    await expect(entry.locator("img")).toHaveAttribute(
      "src",
      avatarOf("早到的人"),
    );
    // The faces come with the public read: the 名单 waits for its 弹窗.
    expect(state.reads.recipients).toBe(0);
    await entry.click();
    const roster = page.getByRole("dialog", { name: /领取名单/ });
    await expect(roster.getByText("早到的人")).toBeVisible();
    // Someone else claims. The next read (every 5 s) shows the new count and
    // face, and the open 名单 follows within 10 s of its last read.
    state.recipients.push(recipient("后来的人", 2));
    state.activity.quantity = {
      mode: "exact",
      total: 4,
      claimed: 2,
      remaining: 2,
    };
    await expect(roster.getByText("后来的人")).toBeVisible({ timeout: 16_000 });
    await page.keyboard.press("Escape");
    await expect(entry.locator("img").first()).toHaveAttribute(
      "src",
      avatarOf("后来的人"),
    );
    await expect(page.getByText("2 / 4 份", { exact: true })).toBeVisible();
    // Closed, a new face reads nothing of it; opened again, it is read once.
    const closed = state.reads.recipients;
    state.recipients.push(recipient("又来的人", 3));
    state.activity.quantity = {
      mode: "exact",
      total: 4,
      claimed: 3,
      remaining: 1,
    };
    await expect(entry.locator("img").first()).toHaveAttribute(
      "src",
      avatarOf("又来的人"),
      { timeout: 9000 },
    );
    await page.waitForTimeout(1_000);
    expect(state.reads.recipients).toBe(closed);
    await entry.click();
    await expect(roster.getByText("又来的人")).toBeVisible();
    expect(state.reads.recipients).toBe(closed + 1);
  });

  test("登录后：连着时什么都不轮询，推送一到就更新，付款变了只读自己那份", async ({
    page,
  }) => {
    await mockSession(page, viewer);
    const state = await mockHongbao(page);
    state.activity.quantity = {
      mode: "exact",
      total: 5,
      claimed: 1,
      remaining: 4,
    };
    // Already claimed elsewhere; the payment is on its way.
    state.claimMine();
    const sockets: WebSocketRoute[] = [];
    await page.routeWebSocket(/\/api\/activities\/[^/]+\/live$/, (ws) => {
      sockets.push(ws);
      ws.onMessage((message) => {
        if (message === "ping") ws.send("pong");
      });
    });
    await openApp(page, path);
    const main = page.locator("main");
    const entry = page.locator("#roster-entry");
    await expect(page.getByText("2 / 5 份", { exact: true })).toBeVisible();
    await expect(main.getByText("待发放")).toBeVisible();
    await expect.poll(() => sockets.length).toBe(1);
    // Connected: nothing is read again on a clock, not even every 15 s.
    await page.waitForTimeout(1_000);
    const atConnect = { ...state.reads };
    await page.waitForTimeout(16_000);
    expect(state.reads).toEqual(atConnect);
    // Someone else claims: the 红包's DO pushes its public read, and the
    // 名单入口 shows the new face. The 名单 itself (its 弹窗 shut) is not
    // read again: every open page doing so on every claim overloaded D1.
    state.recipients.push(recipient("后来的人", 8));
    state.activity = {
      ...state.activity,
      quantity: { mode: "exact", total: 5, claimed: 3, remaining: 2 },
    };
    sockets[0]?.send(
      JSON.stringify({ type: "activity", activity: publicRead(state) }),
    );
    await expect(page.getByText("3 / 5 份", { exact: true })).toBeVisible({
      timeout: 1_500,
    });
    await expect(entry.locator("img").first()).toHaveAttribute(
      "src",
      avatarOf("后来的人"),
    );
    expect(state.reads.public).toBe(atConnect.public);
    expect(state.reads.participation).toBe(atConnect.participation);
    await page.waitForTimeout(1_000);
    expect(state.reads.recipients).toBe(atConnect.recipients);
    // The payment goes through: `mine`, and only the viewer's part is read.
    if (state.claim)
      state.claim.payment = {
        ...paymentOf(state.claim),
        status: "confirmed",
        confirmedAt: new Date().toISOString(),
      };
    const beforeMine = { ...state.reads };
    sockets[0]?.send(JSON.stringify({ type: "mine" }));
    await expect(main.getByText("已发放")).toBeVisible({ timeout: 1_500 });
    expect(state.reads.participation).toBe(beforeMine.participation + 1);
    expect(state.reads.public).toBe(beforeMine.public);
    expect(state.reads.passwords).toBe(beforeMine.passwords);
  });

  test("结束时：还可能有头衔的人把名单读一次，我的结果换上最后的头衔", async ({
    page,
  }) => {
    await mockSession(page, viewer);
    const state = await mockHongbao(page);
    // Equal shares have no 手气王: nobody reads the 名单 again for one.
    state.activity.reward = {
      mode: "random",
      totalAmount: "0.30",
      count: 3,
      algorithm: "double_mean_v1",
    };
    state.claimMine();
    const sockets: WebSocketRoute[] = [];
    await page.routeWebSocket(/\/api\/activities\/[^/]+\/live$/, (ws) => {
      sockets.push(ws);
      ws.onMessage((message) => {
        if (message === "ping") ws.send("pong");
      });
    });
    await openApp(page, path);
    const main = page.locator("main");
    await expect.poll(() => sockets.length).toBe(1);
    // Took part: the 名单 is read once, for their own row's titles.
    await expect.poll(() => state.reads.recipients).toBeGreaterThan(0);
    await page.waitForTimeout(1_000);
    const before = state.reads.recipients;
    await expect(main.getByText("手气王")).toHaveCount(0);
    // Over, and the viewer turned out to have the most: read once more,
    // within 10 s (not every page at the same moment).
    state.recipients = state.recipients.map((item) =>
      item.username === viewer.username
        ? { ...item, title: "highest" as const }
        : item,
    );
    state.activity = { ...state.activity, status: "ended" };
    sockets[0]?.send(
      JSON.stringify({ type: "activity", activity: publicRead(state) }),
    );
    await expect(main.getByText("手气王")).toBeVisible({ timeout: 12_000 });
    expect(state.reads.recipients).toBe(before + 1);
  });

  test("推送带序号（multi-prize §4.3）：接着的号不重读，跳了号就把红包整份读一次", async ({
    page,
  }) => {
    await mockSession(page, viewer);
    const state = await mockHongbao(page);
    const sockets: WebSocketRoute[] = [];
    await page.routeWebSocket(/\/api\/activities\/[^/]+\/live$/, (ws) => {
      sockets.push(ws);
      ws.onMessage((message) => {
        if (message === "ping") ws.send("pong");
      });
    });
    await openApp(page, path);
    await expect.poll(() => sockets.length).toBe(1);
    const viewers = page.locator('[data-hb-part="viewers"] button');
    sockets[0]?.send(
      JSON.stringify({ type: "activity", activity: publicRead(state), seq: 7 }),
    );
    sockets[0]?.send(JSON.stringify({ type: "viewers", count: 3, seq: 8 }));
    await expect(viewers).toHaveAccessibleName("3 人在看");
    await page.waitForTimeout(500);
    const before = state.reads.public;
    sockets[0]?.send(JSON.stringify({ type: "viewers", count: 4, seq: 9 }));
    await expect(viewers).toHaveAccessibleName("4 人在看");
    await page.waitForTimeout(500);
    expect(state.reads.public).toBe(before);
    // 10 and 11 never came: the 红包 read once, whole.
    sockets[0]?.send(JSON.stringify({ type: "viewers", count: 5, seq: 12 }));
    await expect(viewers).toHaveAccessibleName("5 人在看");
    await expect.poll(() => state.reads.public).toBe(before + 1);
  });

  test("登录后：进行中的红包左上角写着多少人在看，随推送变化，断线时收起", async ({
    page,
  }) => {
    await mockSession(page, viewer);
    await mockHongbao(page);
    const sockets: WebSocketRoute[] = [];
    await page.routeWebSocket(/\/api\/activities\/[^/]+\/live$/, (ws) => {
      sockets.push(ws);
      ws.onMessage((message) => {
        if (message === "ping") ws.send("pong");
      });
    });
    await openApp(page, path);
    await expect.poll(() => sockets.length).toBe(1);
    const viewers = page.locator('[data-hb-part="viewers"] button');
    // Nothing until the channel says how many.
    await expect(viewers).toHaveCount(0);
    sockets[0]?.send(JSON.stringify({ type: "viewers", count: 3 }));
    await expect(viewers).toHaveAccessibleName("3 人在看");
    sockets[0]?.send(JSON.stringify({ type: "viewers", count: 12 }));
    await expect(viewers).toHaveAccessibleName("12 人在看");
    // The line drops: the number goes until the next one comes.
    await sockets[0]?.close({ code: 1012, reason: "restart" });
    await expect(viewers).toHaveCount(0);
    await expect.poll(() => sockets.length, { timeout: 5_000 }).toBe(2);
    sockets[1]?.send(JSON.stringify({ type: "viewers", count: 11 }));
    await expect(viewers).toHaveAccessibleName("11 人在看");
  });

  test("在看人数（viewer-stats §6）：点开看此刻、同时最多、来看过和曲线；结束后谁都看得到看过几人", async ({
    page,
  }) => {
    await mockSession(page, viewer);
    const state = await mockHongbao(page);
    const minute = 60_000;
    const start = Math.floor((Date.now() - 30 * minute) / minute) * minute;
    const values = Array.from({ length: 30 }, (_, index) =>
      index === 12 ? 12 : 2 + (index % 5),
    );
    let curveReads = 0;
    await page.route(
      `**/api/activities/${state.activity.id}/viewers`,
      (route) => {
        curveReads += 1;
        return route.fulfill({
          json: {
            viewers: {
              peak: 12,
              peakAt: new Date(start + 12 * minute).toISOString(),
              total: 40,
            },
            curve: {
              start: new Date(start).toISOString(),
              stepSeconds: 60,
              values,
              last: 3,
            },
          } satisfies ActivityViewersDetail,
        });
      },
    );
    const sockets: WebSocketRoute[] = [];
    await page.routeWebSocket(/\/api\/activities\/[^/]+\/live$/, (ws) => {
      sockets.push(ws);
      ws.onMessage((message) => {
        if (message === "ping") ws.send("pong");
      });
    });
    await openApp(page, path);
    await expect.poll(() => sockets.length).toBe(1);
    const chip = page.locator('[data-hb-part="viewers"] button');
    sockets[0]?.send(
      JSON.stringify({
        type: "viewers",
        count: 3,
        peak: 12,
        peakAt: new Date(start + 12 * minute).toISOString(),
        total: 40,
      }),
    );
    await expect(chip).toHaveAccessibleName("3 人在看");
    await chip.click();
    const card = page.getByRole("dialog", { name: "在看人数" });
    await expect(card).toBeVisible();
    await expect(card.getByText("此刻在看")).toBeVisible();
    await expect(card.getByText("同时最多")).toBeVisible();
    await expect(card.getByText("来看过")).toBeVisible();
    await expect(card).toContainText("40");
    const curve = card.getByRole("slider");
    await expect(curve).toBeVisible();
    // Read on opening (dev's strict mode may mount it twice).
    const firstReads = curveReads;
    expect(firstReads).toBeGreaterThan(0);
    // The arrow keys step along it, the readout says each point.
    await curve.focus();
    await curve.press("ArrowLeft");
    await expect(card).toContainText("现在 3 人在看");
    // Someone comes while it is open: the numbers move with the channel.
    sockets[0]?.send(
      JSON.stringify({ type: "viewers", count: 4, peak: 12, total: 41 }),
    );
    await expect(card).toContainText("41");
    await page.keyboard.press("Escape");
    await expect(card).toBeHidden();
    await expect(chip).toBeFocused();

    // Over: in its place how many looked, for anyone; the card says the most at once.
    state.activity = {
      ...state.activity,
      status: "ended",
      viewers: {
        peak: 12,
        peakAt: new Date(start + 12 * minute).toISOString(),
        total: 41,
      },
    };
    sockets[0]?.send(
      JSON.stringify({ type: "activity", activity: publicRead(state) }),
    );
    await expect(chip).toHaveAccessibleName("41 人看过");
    await chip.click();
    await expect(card).toBeVisible();
    await expect(card.getByText("此刻在看")).toHaveCount(0);
    await expect(card.getByText("同时最多")).toBeVisible();
    await expect(card.getByRole("slider")).toBeVisible();
    // Read again on opening again: never a stale curve.
    expect(curveReads).toBeGreaterThan(firstReads);
    // A tap elsewhere puts it away.
    await page.mouse.click(600, 500);
    await expect(card).toBeHidden();
  });

  test("在看人数：游客看不到进行中的人数，结束后看得到看过几人", async ({
    page,
  }) => {
    const state = await mockHongbao(page);
    await openApp(page, path);
    const chip = page.locator('[data-hb-part="viewers"] button');
    await expect(page.locator("main")).toContainText(state.activity.title);
    await expect(chip).toHaveCount(0);
    state.activity = {
      ...state.activity,
      status: "ended",
      viewers: { peak: 5, peakAt: new Date().toISOString(), total: 9 },
    };
    await page.reload();
    await expect(chip).toHaveAccessibleName("9 人看过");
  });

  test("登录后：连接断了退回轮询，重连后补读自己那份", async ({ page }) => {
    await mockSession(page, viewer);
    const state = await mockHongbao(page);
    state.claimMine();
    const sockets: WebSocketRoute[] = [];
    await page.routeWebSocket(/\/api\/activities\/[^/]+\/live$/, (ws) => {
      sockets.push(ws);
      ws.onMessage((message) => {
        if (message === "ping") ws.send("pong");
      });
    });
    await openApp(page, path);
    await expect.poll(() => sockets.length).toBe(1);
    await page.waitForTimeout(1_000);
    const connected = { ...state.reads };
    // A deploy drops the line: until it is back the page polls.
    await sockets[0]?.close({ code: 1012, reason: "restart" });
    await expect.poll(() => sockets.length, { timeout: 5_000 }).toBe(2);
    // Back: whatever it missed of its own is read once.
    await expect
      .poll(() => state.reads.participation)
      .toBeGreaterThan(connected.participation);
  });

  test("登录后：到截止时间页面自己翻成已结束，推送再带来结束说明", async ({
    page,
  }) => {
    await mockSession(page, viewer);
    const state = await mockHongbao(page);
    state.activity.deadlineAt = new Date(Date.now() + 4_000).toISOString();
    const sockets: WebSocketRoute[] = [];
    await page.routeWebSocket(/\/api\/activities\/[^/]+\/live$/, (ws) => {
      sockets.push(ws);
    });
    await openApp(page, path);
    await expect.poll(() => sockets.length).toBe(1);
    const main = page.locator("main");
    // Nothing is pushed or read: the clock alone turns the page over.
    await expect(main.getByText("红包已过期").first()).toBeVisible({
      timeout: 6_000,
    });
    // The DO's alarm pushes the end: its 结束说明, and every 口令 now.
    const before = state.reads.passwords;
    state.activity = {
      ...state.activity,
      status: "ended",
      afterEndInfo: "感谢参加，下周再见。",
    };
    sockets[0]?.send(
      JSON.stringify({ type: "activity", activity: publicRead(state) }),
    );
    await expect(main.getByText("感谢参加，下周再见。")).toBeVisible({
      timeout: 1_500,
    });
    await expect.poll(() => state.reads.passwords).toBe(before + 1);
  });

  test("没有 Credit 账户：15 分钟内注册后自己重新发送一次，逾期发放终止", async ({
    page,
  }) => {
    await mockSession(page, viewer);
    const state = await mockHongbao(page);
    const claim = state.claimMine();
    claim.payment = {
      ...paymentOf(claim),
      mode: "real",
      status: "attention",
      reason: "recipient",
      resendUntil: new Date(Date.now() + 4 * 60_000).toISOString(),
    };
    const resends: (string | null)[] = [];
    await page.route("**/api/me/claims/claim-mine/resend", (route) => {
      resends.push(route.request().headers()["x-csrf-token"] ?? null);
      claim.payment = {
        ...paymentOf(claim),
        status: "reconciling",
        reason: "resend",
        resendUntil: undefined,
      };
      return route.fulfill({ json: { claim } });
    });
    const sockets: WebSocketRoute[] = [];
    await page.routeWebSocket(/\/api\/activities\/[^/]+\/live$/, (ws) => {
      sockets.push(ws);
    });
    await openApp(page, path);
    const main = page.locator("main");
    await expect(
      main.getByText("未找到你的 LINUX DO Credit 账户"),
    ).toBeVisible();
    // Where to open one: a new tab, never followed here.
    const register = main.getByRole("link", { name: /注册 Credit 账户/ });
    await expect(register).toHaveAttribute("href", "https://credit.linux.do");
    await expect(register).toHaveAttribute("target", "_blank");
    await expect(main.getByText(/请在 [34]:\d\d 内重新发送/)).toBeVisible();
    await expect(main.getByText(/重新发送仅限一次/)).toBeVisible();
    // Nothing is wrong with it: its claimant has the next move.
    await expect(main.getByText("待重新发送", { exact: true })).toBeVisible();
    await expect(main.getByText("发放异常")).toHaveCount(0);
    await expect(main.getByRole("button", { name: "转入🐟额" })).toHaveCount(0);

    // Once only, so it asks first; 再等等 sends nothing.
    await main.getByRole("button", { name: "重新发送" }).click();
    const ask = page.getByRole("dialog", { name: "确定重新发送？" });
    await expect(
      ask.getByText(/重新发送仅限一次。请先确认你已注册 LINUX DO Credit 账户/),
    ).toBeVisible();
    await ask.getByRole("button", { name: "再等等" }).click();
    await expect(ask).toHaveCount(0);
    expect(resends).toEqual([]);
    await main.getByRole("button", { name: "重新发送" }).click();
    await page
      .getByRole("dialog", { name: "确定重新发送？" })
      .getByRole("button", { name: "重新发送" })
      .click();
    await expect(
      main.getByText("正在重新发送，发出后这里会更新。"),
    ).toBeVisible();
    await expect(main.getByText("结果核对中")).toBeVisible();
    expect(resends).toEqual([csrfToken]);

    // Through: the 红包's DO says only the viewer's part moved.
    claim.payment = {
      ...paymentOf(claim),
      status: "confirmed",
      reason: null,
      confirmedAt: new Date().toISOString(),
    };
    await expect.poll(() => sockets.length).toBeGreaterThan(0);
    sockets.at(-1)?.send(JSON.stringify({ type: "mine" }));
    await expect(main.getByText("已发放")).toBeVisible({ timeout: 2_000 });

    // Another time, too late: nothing to press.
    claim.payment = {
      ...paymentOf(claim),
      status: "attention",
      reason: "recipient",
      confirmedAt: null,
      resendUntil: undefined,
    };
    await page.reload();
    await expect(main.getByText("发放失败", { exact: true })).toBeVisible();
    await expect(
      main.getByText(/现已无法重新发送，本次奖励发放已终止/),
    ).toBeVisible();
    await expect(main.getByRole("button", { name: "重新发送" })).toHaveCount(0);

    // Past it, the payments job ends it 发放失败: said the same way.
    claim.payment = { ...claim.payment, status: "failed" };
    await page.reload();
    await expect(main.getByText("发放失败", { exact: true })).toHaveCount(2);
    await expect(
      main.getByText(/现已无法重新发送，本次奖励发放已终止/),
    ).toBeVisible();
    await expect(main.getByText("发放异常")).toHaveCount(0);
    expect(resends).toHaveLength(1);

    // Under it, 验证 LINUX DO Credit 账户 for the next one (docs/ldc-verify-design.md §6).
    await page.route("**/api/me/credit-verification", (route) =>
      route.fulfill({
        json: {
          verification: {
            block: null,
            retryAt: null,
            verifiedAt: null,
            latest: null,
          },
        },
      }),
    );
    await page.reload();
    await expect(
      main.getByText(
        "开好账户后，可以验证一下你的 LINUX DO Credit 账户，下次领到的就能到账。",
      ),
    ).toBeVisible();
    await expect(
      main.getByRole("button", { name: "验证 LINUX DO Credit 账户" }),
    ).toHaveCount(1);
  });

  test("没有 Credit 账户，红包能改发到🐟额：重新发送和转入🐟额选一个，写明到账多少，转入后一路写到已转入", async ({
    page,
  }) => {
    await mockSession(page, viewer);
    const state = await mockHongbao(page);
    const claim = state.claimMine();
    claim.amount = "18.80";
    claim.payment = {
      ...paymentOf(claim),
      mode: "real",
      status: "attention",
      reason: "recipient",
      resendUntil: new Date(Date.now() + 4 * 60_000).toISOString(),
      convert: { credit: "15.98", fee: "2.82", feePercent: 15 },
    };
    const converts: unknown[] = [];
    let refuse = true;
    await page.route("**/api/me/claims/claim-mine/convert", (route) => {
      converts.push(route.request().postDataJSON());
      if (refuse)
        return route.fulfill({
          status: 409,
          json: {
            error: {
              code: "PAYMENT_CONVERT_CHANGED",
              message: "到账的🐟数量变了，请核对新的数量后再确认。",
            },
          },
        });
      claim.payment = {
        id: "payment-converted",
        mode: "real",
        status: "pending",
        reason: null,
        confirmedAt: null,
        conversion: {
          status: "sending",
          credit: "15.79",
          feePercent: 16,
          creditedAt: null,
        },
      };
      return route.fulfill({ json: { claim } });
    });
    const sockets: WebSocketRoute[] = [];
    await page.routeWebSocket(/\/api\/activities\/[^/]+\/live$/, (ws) => {
      sockets.push(ws);
    });
    await openApp(page, path);
    const main = page.locator("main");
    await expect(main.getByText("待重新发送", { exact: true })).toBeVisible();
    await expect(
      main.getByText(
        "LINUX DO Credit 站未找到你的账户，18.80 LDC 奖励暂未发放。你可以注册 Credit 账户后重新发送，也可以把这份奖励转入你在红包站的🐟额。两种方式只能选一种，选定后不能更改。",
      ),
    ).toBeVisible();
    await expect(
      main.getByText("转入🐟额：扣除 15% 的分发费后到账 15.98 🐟。"),
    ).toBeVisible();
    await expect(
      main.getByText(/请在 [34]:\d\d 内选择；逾期系统将自动转入🐟额。/),
    ).toBeVisible();
    await expect(
      main.getByRole("link", { name: /注册 Credit 账户/ }),
    ).toBeVisible();

    // 重新发送 refused again goes the same way: said before it is sent.
    await main.getByRole("button", { name: "重新发送" }).click();
    const resend = page.getByRole("dialog", { name: "确定重新发送？" });
    await expect(
      resend.getByText(
        "重新发送仅限一次。请先确认你已注册 LINUX DO Credit 账户；若仍未找到你的账户，系统将把这份 18.80 LDC 奖励自动转入你的🐟额。",
      ),
    ).toBeVisible();
    await resend.getByRole("button", { name: "再等等" }).click();
    await expect(resend).toHaveCount(0);

    // Asked with the numbers shown; they changed meanwhile: read again.
    const open = main.getByRole("button", { name: "转入🐟额" });
    const ask = page.getByRole("dialog", { name: "确定转入🐟额？" });
    await open.click();
    await expect(
      ask.getByText(
        "这份 18.80 LDC 奖励将转入你在红包站的🐟额，扣除 15% 的分发费（2.82 LDC）后到账 15.98 🐟。转入后不能改为发到 Credit 账户。以后想换成 LDC，可以注册 Credit 账户后从🐟额转出，Credit 站会再收一次分发费。",
      ),
    ).toBeVisible();
    claim.payment = {
      ...paymentOf(claim),
      convert: { credit: "15.79", fee: "3.01", feePercent: 16 },
    };
    await ask.getByRole("button", { name: "转入🐟额" }).click();
    await expect(
      ask.getByText("到账的🐟数量变了，请核对新的数量后再确认。"),
    ).toBeVisible();
    await ask.getByRole("button", { name: "关闭" }).click();
    await expect(ask).toHaveCount(0);
    await expect(
      main.getByText("转入🐟额：扣除 16% 的分发费后到账 15.79 🐟。"),
    ).toBeVisible();

    refuse = false;
    await open.click();
    await ask.getByRole("button", { name: "转入🐟额" }).click();
    await expect(
      main.getByText(
        "18.80 LDC 正在转入你的🐟额，LINUX DO Credit 站确认后到账 15.79 🐟。",
      ),
    ).toBeVisible();
    await expect(ask).toHaveCount(0);
    await expect(main.getByText("正在转入🐟额", { exact: true })).toBeVisible();
    await expect(main.getByRole("button", { name: "重新发送" })).toHaveCount(0);
    expect(converts).toEqual([{ credit: "15.98" }, { credit: "15.79" }]);

    // Credited: the 红包's DO says the viewer's part moved.
    claim.payment = {
      ...paymentOf(claim),
      status: "confirmed",
      confirmedAt: new Date().toISOString(),
      conversion: {
        status: "done",
        credit: "15.79",
        feePercent: 16,
        creditedAt: new Date().toISOString(),
      },
    };
    await expect.poll(() => sockets.length).toBeGreaterThan(0);
    sockets.at(-1)?.send(JSON.stringify({ type: "mine" }));
    await expect(main.getByText("已转入🐟额", { exact: true })).toBeVisible({
      timeout: 2_000,
    });
    await expect(main.getByText("18.80 LDC，转入🐟额 15.79 🐟")).toBeVisible();
    await expect(main.getByRole("link", { name: "查看🐟额" })).toHaveAttribute(
      "href",
      "/balance",
    );
  });

  test("能改发到🐟额而没有选：时间一到，卡片就地换成正在转入🐟额，只重读一次自己的领取", async ({
    page,
  }) => {
    await mockSession(page, viewer);
    const state = await mockHongbao(page);
    const claim = state.claimMine();
    claim.payment = {
      ...paymentOf(claim),
      mode: "real",
      status: "attention",
      reason: "recipient",
      resendUntil: new Date(Date.now() + 5_000).toISOString(),
      convert: { credit: "0.08", fee: "0.02", feePercent: 15 },
    };
    await page.routeWebSocket(/\/api\/activities\/[^/]+\/live$/, () => {});
    await openApp(page, path);
    const main = page.locator("main");
    await expect(main.getByRole("button", { name: "转入🐟额" })).toBeVisible();
    const before = state.reads.participation;
    await expect(
      main.getByText(
        "LINUX DO Credit 站未找到你的账户，系统将在几分钟内把这份奖励转入你的🐟额。",
      ),
    ).toBeVisible({ timeout: 8_000 });
    await expect(main.getByText("正在转入🐟额", { exact: true })).toBeVisible();
    await expect(main.getByRole("button", { name: "重新发送" })).toHaveCount(0);
    await expect.poll(() => state.reads.participation).toBe(before + 1);
    // The server's clock may be a little behind: still the same card, and
    // no second read.
    await page.waitForTimeout(1_500);
    expect(state.reads.participation).toBe(before + 1);

    // Credit refused the payment to the 站长 as well.
    claim.payment = {
      ...paymentOf(claim),
      status: "failed",
      reason: "convert",
      resendUntil: undefined,
      convert: undefined,
      conversion: {
        status: "failed",
        credit: "0.08",
        feePercent: 15,
        creditedAt: null,
      },
    };
    await page.reload();
    await expect(main.getByText("发放失败", { exact: true })).toBeVisible();
    await expect(
      main.getByText("系统未能把这份奖励转入🐟额，本次奖励发放已终止。"),
    ).toBeVisible();
  });

  test("红包已经结束、没有选：时间到了还连着实况，转入后就地写已转入；开着的重新发送确认不改口", async ({
    page,
  }) => {
    await mockSession(page, viewer);
    const state = await mockHongbao(page);
    const claim = state.claimMine();
    state.activity = { ...state.activity, status: "ended" };
    claim.amount = "18.80";
    claim.payment = {
      ...paymentOf(claim),
      mode: "real",
      status: "attention",
      reason: "recipient",
      resendUntil: new Date(Date.now() + 6_000).toISOString(),
      convert: { credit: "15.98", fee: "2.82", feePercent: 15 },
    };
    const sockets: WebSocketRoute[] = [];
    await page.routeWebSocket(/\/api\/activities\/[^/]+\/live$/, (ws) => {
      sockets.push(ws);
    });
    await openApp(page, path);
    const main = page.locator("main");
    await main.getByRole("button", { name: "重新发送" }).click();
    const ask = page.getByRole("dialog", { name: "确定重新发送？" });
    const promise = ask.getByText(
      "重新发送仅限一次。请先确认你已注册 LINUX DO Credit 账户；若仍未找到你的账户，系统将把这份 18.80 LDC 奖励自动转入你的🐟额。",
    );
    await expect(promise).toBeVisible();
    // The time is over by this device's clock alone: the one read again
    // still says 待重新发送, so only a push can move the card on.
    await expect(main.getByText("正在转入🐟额", { exact: true })).toBeVisible({
      timeout: 9_000,
    });
    await expect(promise).toBeVisible();
    await ask.getByRole("button", { name: "再等等" }).click();
    await expect(ask).toHaveCount(0);

    const creditedAt = new Date().toISOString();
    claim.payment = {
      id: "payment-converted",
      mode: "real",
      status: "confirmed",
      reason: null,
      confirmedAt: creditedAt,
      conversion: {
        status: "done",
        credit: "15.98",
        feePercent: 15,
        creditedAt,
      },
    };
    await expect.poll(() => sockets.length).toBeGreaterThan(0);
    sockets.at(-1)?.send(JSON.stringify({ type: "mine" }));
    await expect(main.getByText("已转入🐟额", { exact: true })).toBeVisible({
      timeout: 2_000,
    });
  });

  test("重新发送后又被拒，改为转入🐟额：说明写转入停在哪里，不再写正在重新发送", async ({
    page,
  }) => {
    await mockSession(page, viewer);
    const state = await mockHongbao(page);
    const claim = state.claimMine();
    claim.payment = {
      ...paymentOf(claim),
      mode: "real",
      status: "attention",
      reason: "recipient",
      resendUntil: new Date(Date.now() + 4 * 60_000).toISOString(),
      convert: { credit: "0.08", fee: "0.02", feePercent: 15 },
    };
    await page.route("**/api/me/claims/claim-mine/resend", (route) => {
      claim.payment = {
        ...paymentOf(claim),
        status: "reconciling",
        reason: "resend",
        resendUntil: undefined,
        convert: undefined,
      };
      return route.fulfill({ json: { claim } });
    });
    const sockets: WebSocketRoute[] = [];
    await page.routeWebSocket(/\/api\/activities\/[^/]+\/live$/, (ws) => {
      sockets.push(ws);
    });
    await openApp(page, path);
    const main = page.locator("main");
    await main.getByRole("button", { name: "重新发送" }).click();
    await page
      .getByRole("dialog", { name: "确定重新发送？" })
      .getByRole("button", { name: "重新发送" })
      .click();
    const resending = main.getByText("正在重新发送，发出后这里会更新。");
    await expect(resending).toBeVisible();

    // Refused again: its payment to the 站长 waits for the sender's limit.
    const conversion = {
      status: "sending" as const,
      credit: "0.08",
      feePercent: 15,
      creditedAt: null,
    };
    claim.payment = {
      id: "payment-converted",
      mode: "real",
      status: "waiting",
      reason: "quota",
      confirmedAt: null,
      conversion,
    };
    await expect.poll(() => sockets.length).toBeGreaterThan(0);
    sockets.at(-1)?.send(JSON.stringify({ type: "mine" }));
    await expect(
      main.getByText(/^红包作者今日在 Credit 站的发放额度已用完/),
    ).toBeVisible();
    await expect(main.getByText("正在转入🐟额", { exact: true })).toBeVisible();
    await expect(resending).toHaveCount(0);

    claim.payment = {
      ...claim.payment,
      status: "failed",
      reason: "convert",
      conversion: { ...conversion, status: "failed" },
    };
    sockets.at(-1)?.send(JSON.stringify({ type: "mine" }));
    await expect(
      main.getByText("系统未能把这份奖励转入🐟额，本次奖励发放已终止。"),
    ).toBeVisible();
    await expect(resending).toHaveCount(0);
  });

  test("社区里复制的地址，表情成了 :名字:：打开和粘进指令框都到这个红包", async ({
    page,
  }) => {
    await mockSession(page, null);
    await mockHongbao(page);
    await page.routeWebSocket(/\/live$/, () => {});
    const nameOf = new Map(
      [...FORUM_EMOJI].map(([name, emoji]) => [emoji, name]),
    );
    const copied = `/:red_envelope:/${[...code]
      .map((emoji) => `:${nameOf.get(emoji)}:`)
      .join("")}`;
    await openApp(page, copied);
    await expectPath(page, path);
    await expect(
      page.getByRole("heading", { name: "周末红包", level: 1 }),
    ).toBeVisible();

    await openApp(page);
    await omniboxInput(page).click();
    await omniboxInput(page).fill(copied);
    await page.keyboard.press("Enter");
    await expectPath(page, path);
  });

  test("说明在笺卡里：一个回车就换行；窗口矮时只压缩说明，不叠在别的上面", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 700, height: 560 });
    await mockSession(page, null);
    await mockHongbao(page, {
      note: [
        "周末快乐！口令藏在帖子一楼。",
        "每人限领一次。",
        "",
        ...Array.from({ length: 8 }, (_, line) => `第 ${line + 1} 行说明`),
      ].join("\n"),
    });
    await openApp(page, path);
    const card = page.locator(".hb-cover-note-card");
    await expect(card).toBeVisible();
    // One Enter is a new line (07 §5), a blank line a new paragraph; no
    // quotes around it any more (04 §3).
    const first = card.locator("p").first();
    await expect(first.locator("br")).toHaveCount(1);
    await expect(first).toHaveText(
      /^周末快乐！口令藏在帖子一楼。\n每人限领一次。$/,
    );
    expect(
      await first.evaluate((p) => getComputedStyle(p, "::before").content),
    ).toBe("none");

    // Short window: only the 说明 gives way, to two lines; the title keeps
    // its height and 展开全文 stays inside the card, above the numbers.
    const more = page.getByRole("button", { name: "展开全文" });
    await expect(more).toBeVisible();
    const layout = () =>
      page.evaluate(() => {
        const box = (selector: string) => {
          const element = document.querySelector(selector);
          if (!element) throw new Error(selector);
          return element.getBoundingClientRect();
        };
        const title = document.querySelector(".hb-cover-title") as HTMLElement;
        const face = document.querySelector(
          "[data-hb-part=cover]",
        ) as HTMLElement;
        return {
          titleClipped: title.scrollHeight - title.clientHeight,
          noteHeight: box(".hb-cover-note-text").height,
          moreBelowCard:
            box("#note-more").bottom - box(".hb-cover-note-card").bottom,
          cardIntoNumbers:
            box(".hb-cover-note-card").bottom -
            box("[data-hb-part=cover] dl").top,
          pastTheRed:
            (face.firstElementChild as HTMLElement).offsetHeight -
            face.offsetHeight,
          coverHeight: face.offsetHeight,
        };
      });
    await expect
      .poll(async () => (await layout()).pastTheRed)
      .toBeLessThanOrEqual(1);
    const roomy = await layout();
    expect(roomy.titleClipped).toBe(0);
    expect(roomy.noteHeight).toBeGreaterThanOrEqual(48);
    expect(roomy.moreBelowCard).toBeLessThan(0);
    expect(roomy.cardIntoNumbers).toBeLessThan(0);

    // Shorter than even that holds: the cover grows past the window and the
    // page scrolls, rather than one part being drawn over another.
    await page.setViewportSize({ width: 700, height: 460 });
    await expect
      .poll(async () => (await layout()).pastTheRed)
      .toBeLessThanOrEqual(1);
    const tight = await layout();
    expect(tight.titleClipped).toBe(0);
    expect(tight.noteHeight).toBeGreaterThanOrEqual(48);
    expect(tight.moreBelowCard).toBeLessThan(0);
    expect(tight.cardIntoNumbers).toBeLessThan(0);
    expect(tight.coverHeight).toBeGreaterThan(460);
  });

  test("游客：大红包皮、说明全文、领取名单和分享", async ({
    page,
    context,
  }) => {
    await context.grantPermissions(["clipboard-read", "clipboard-write"]);
    await mockSession(page, null);
    await mockHongbao(page);
    let live = 0;
    await page.routeWebSocket(/\/live$/, () => {
      live += 1;
    });
    await openApp(page, path);
    await expect(page).toHaveTitle("周末红包 · lafish的红包站");
    await expect(
      page.getByRole("heading", { name: "周末红包", level: 1 }),
    ).toBeVisible();
    await expect(page.getByText("小满的红包")).toBeVisible();
    // The labels say how to take part and the 玩法, each explaining itself;
    // the amounts are the numbers under them, not repeated in a label.
    const play = page.getByRole("button", { name: "固定均分" });
    await expect(page.getByRole("button", { name: "口令红包" })).toBeVisible();
    await expect(play).toHaveAccessibleDescription("每份金额一样。");
    // A squircle like every other label: its shape reaches the button.
    await expect(play).toHaveAttribute("data-squircle", "");
    await expect(page.getByText(/LDC \/ 份/)).toHaveCount(0);
    await expect(page.getByText("每份 0.10 LDC")).toBeVisible();
    const bubble = page.locator("p").filter({ hasText: "每份金额一样。" });
    await play.hover();
    await expect(bubble).toBeVisible();
    await page.mouse.move(0, 0);
    await expect(bubble).toBeHidden();
    await expect(page.getByRole("button", { name: "需人机验证" })).toHaveCount(
      0,
    );
    await expect(page.getByText("1 / 3 份")).toBeVisible();
    // The seal (not the 顶栏's account button) says how to take part.
    await expect(
      page.getByRole("button", { name: "登录", description: "登录后领取" }),
    ).toBeVisible();

    // A long 说明 is cut on the cover and opens in full.
    const link = page
      .locator("[data-hb-part=note]")
      .getByRole("link", { name: "帖子里" });
    await expect(link).toHaveAttribute("target", "_blank");
    await page.getByRole("button", { name: "展开全文" }).click();
    const note = page.getByRole("dialog", { name: "说明" });
    await expect(note.getByText("第 12 条说明")).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(note).toBeHidden();

    // The roster is public, oldest first, with 用时.
    await page.locator("#roster-entry").click();
    const roster = page.getByRole("dialog", { name: /领取名单/ });
    await expect(roster.getByText("早到的人")).toBeVisible();
    await expect(roster.getByText("1分00秒")).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(roster).toBeHidden();

    // 分享 opens its panel (05 §5): a guest sees no 口令, so 发到社区 offers
    // the link and the image, 发到别处 the plain link.
    const origin = new URL(page.url()).origin;
    const shareButton = page.getByRole("button", { name: "分享" });
    await shareButton.click();
    const share = page.getByRole("dialog", { name: "分享红包" });
    await expect(share).toBeVisible();
    const where = share.getByRole("group", { name: "发到哪" });
    const what = share.getByRole("group", { name: "发什么" });
    await expect(
      where.getByRole("button", { name: "发到社区" }),
    ).toHaveAttribute("aria-pressed", "true");
    await expect(what.getByRole("button")).toHaveText([
      "社区小程序嵌入帖子，在帖子里直接领",
      "红包链接点链接或整段粘贴都能打开",
      "红包实况图嵌入帖子，实时更新",
    ]);
    // 社区小程序 first, and chosen until another is.
    await expect(
      what.getByRole("button", { name: /^社区小程序/ }),
    ).toHaveAttribute("aria-pressed", "true");
    await what.getByRole("button", { name: /^红包链接/ }).click();
    // The preview shows the post, the copy waits behind 原文; 红包页 leads
    // to the site unless asked.
    await expect(share.getByText(`/🧧/${code}`)).toBeVisible();
    await expect(share.getByText("“红包页”链到这个红包")).toBeVisible();
    const copyButton = share.getByRole("button", { name: "复制红包链接" });
    await copyButton.click();
    await expect(
      page.getByRole("status").filter({ hasText: "已复制发到社区的红包链接" }),
    ).toHaveCount(1);
    await expect
      .poll(() => readClipboard(page))
      .toBe(
        `【周末红包】\n\`\`\`\n/🧧/${code}\n\`\`\`\n复制上面这段，粘贴到[红包页](${origin}/%F0%9F%A7%A7/${encodeURIComponent(code)})的输入框即可打开红包。`,
      );
    // Copied, it says so and stays open for another.
    await expect(share.getByRole("button", { name: "已复制" })).toBeVisible();
    await expect(share).toBeVisible();
    // Or the site's post, as before.
    await share
      .getByRole("switch", { name: "改链到社区里的红包站主贴" })
      .click();
    await expect(
      share.getByText("“红包站”链到社区里的红包站主贴"),
    ).toBeVisible();
    await expect(what.getByRole("button").nth(1)).toHaveText(
      "红包链接不直接链到站外，整段粘贴就能打开",
    );
    await share.getByRole("button", { name: "复制红包链接" }).click();
    await expect
      .poll(() => readClipboard(page))
      .toContain("粘贴到[红包站](https://linux.do/t/3033290)的输入框");

    // 原文 is a dialog over it: Esc closes only that one.
    await share.getByRole("button", { name: "原文" }).click();
    const raw = page.getByRole("dialog", { name: "原文" });
    await expect(raw.locator("pre")).toContainText(
      "粘贴到[红包站](https://linux.do/t/3033290)的输入框",
    );
    await page.keyboard.press("Escape");
    await expect(raw).toBeHidden();
    await expect(share).toBeVisible();

    // 社区小程序 (docs/mini-app-design.md §7): the 社区's own embed of its
    // mini app on this 红包; nothing to say where 红包站 leads.
    await what.getByRole("button", { name: /^社区小程序/ }).click();
    await expect(
      share.getByRole("switch", { name: "改链到社区里的红包站主贴" }),
    ).toHaveCount(0);
    await expect(
      share.getByText("帖子里直接显示这个红包，在帖子里就能领"),
    ).toBeVisible();
    // As tall as this 红包 needs: a 口令's field and a long 说明 (§4).
    await expect(share.getByText("宽度和帖子一样，高 760")).toBeVisible();
    await share.getByRole("button", { name: "复制小程序代码" }).click();
    await expect
      .poll(() => readClipboard(page))
      .toBe(
        `<iframe src="https://linux.do/apps/01a19ba5-b9d2-766f-9fb9-b7eddc10e0c7?embed_mode=true&hb=${id}" title="周末红包" width="100%" height="760" frameborder="0" loading="lazy" referrerpolicy="no-referrer" allow="fullscreen; clipboard-write" allowfullscreen style="display:block;width:100%;border:0;"></iframe>`,
      );

    // 红包实况图: its sizes, 300 × 400 first; the post's link, or this 红包.
    await what.getByRole("button", { name: /^红包实况图/ }).click();
    const sizes = share.getByRole("group", { name: "大小" });
    await expect(sizes.getByRole("button")).toHaveText([
      "300 × 400",
      "360 × 480",
      "420 × 560",
    ]);
    await expect(
      sizes.getByRole("button", { name: "300 × 400" }),
    ).toHaveAttribute("aria-pressed", "true");
    await expect(share.getByText("点图打开社区里的红包站主贴")).toBeVisible();
    await share.getByRole("button", { name: "复制实况图代码" }).click();
    await expect(
      page
        .getByRole("status")
        .filter({ hasText: "已复制发到社区的红包实况图 300 × 400" }),
    ).toHaveCount(1);
    await expect
      .poll(() => readClipboard(page))
      .toBe(
        [
          '<a href="https://linux.do/t/3033290">',
          `<picture><source type="image/svg+xml" srcset="${origin}/%F0%9F%A7%A7/${encodeURIComponent(code)}/%F0%9F%96%BC%EF%B8%8F.svg 1x"><img width="300" height="400" `,
          `alt="小满的红包：${code}"></picture>`,
          "</a>",
        ].join("\n"),
      );
    await share
      .getByRole("switch", { name: "改链到社区里的红包站主贴" })
      .click();
    await sizes.getByRole("button", { name: "420 × 560" }).click();
    await expect(share.getByText("点图打开这个红包")).toBeVisible();
    await share.getByRole("button", { name: "复制实况图代码" }).click();
    await expect
      .poll(() => readClipboard(page))
      .toMatch(
        new RegExp(
          `^<a href="${origin}/%F0%9F%A7%A7/${encodeURIComponent(code)}">\n.*<img width="420" height="560" `,
          "u",
        ),
      );

    // 发到别处: the plain link.
    await where.getByRole("button", { name: "发到别处" }).click();
    await expect(what.getByRole("button")).toHaveText([
      "网页链接完整网址，可直接打开",
    ]);
    await share.getByRole("button", { name: "复制网页链接" }).click();
    await expect.poll(() => readClipboard(page)).toBe(`${origin}/🧧/${code}`);
    // Esc closes it, focus back on 分享; it opens on the choice left.
    await page.keyboard.press("Escape");
    await expect(share).toBeHidden();
    await expect(shareButton).toBeFocused();
    await shareButton.click();
    await expect(
      share.getByRole("group", { name: "发到哪" }).getByRole("button", {
        name: "发到别处",
      }),
    ).toHaveAttribute("aria-pressed", "true");
    await page.keyboard.press("Escape");
    // A guest polls: no live channel.
    expect(live).toBe(0);
  });

  test("整段粘贴分享文案：起始页认出红包和口令，回车打开红包就自动领取", async ({
    page,
    context,
  }) => {
    await context.grantPermissions(["clipboard-read", "clipboard-write"]);
    await mockSession(page, viewer);
    const state = await mockHongbao(page);
    await openApp(page);
    // What 分享 hands out, as copied from the forum's code block.
    const shared = forumShareWithPassword(
      { id, title: "周末红包", draw: false, pageOnly: true },
      passwordOf.mine,
      { page: `https://hb.lafi.sh/🧧/${code}` },
    );
    await page.evaluate((text) => navigator.clipboard.writeText(text), shared);
    await omniboxInput(page).click();
    await page.keyboard.press("ControlOrMeta+V");
    await expect(omniboxInput(page)).toHaveValue(`/🧧/${code}`);
    await expect(shown(page, "已识别口令，打开红包后自动提交。")).toBeVisible();
    await page.keyboard.press("Enter");
    await expectPath(page, path);
    await expect(
      page.getByRole("status").filter({ hasText: "已领取 0.10 LDC。" }),
    ).toHaveCount(1);
    expect(state.claims).toMatchObject([{ password: passwordOf.mine }]);
  });

  // 链接参数 (liebian-design §1): nothing on the way to the 红包 drops it.
  test("粘贴带参数的分享文案、路径和链接：参数留在输入框里，打开后还在地址里；太长的只写头尾", async ({
    page,
    context,
  }) => {
    await context.grantPermissions(["clipboard-read", "clipboard-write"]);
    await mockSession(page, viewer);
    await mockHongbao(page);
    const input = omniboxInput(page);
    const long = `kT9x${"-a_B".repeat(14)}l7Aq`;
    expect(long).toHaveLength(64);
    const paste = async (text: string) => {
      await page.evaluate((all) => navigator.clipboard.writeText(all), text);
      await input.click();
      await page.keyboard.press("ControlOrMeta+A");
      await page.keyboard.press("ControlOrMeta+V");
    };
    const share = (param: string) =>
      forumShareLink(
        { id, title: "周末红包", code: { goesOn: "type", prompt: "" }, param },
        { page: `https://hb.lafi.sh/🧧/${code}?p=${param}` },
      );
    await openApp(page);
    // The whole text, then the path alone, with the longest one.
    await paste(share("12345"));
    await expect(input).toHaveValue(`/🧧/${code}?p=12345`);
    await expect(page.locator("search")).toContainText("参数 12345");
    await paste(share(long));
    await expect(input).toHaveValue(`/🧧/${code}?p=${long}`);
    await expect(page.locator("search")).toContainText("参数 kT9x…l7Aq");
    await page.keyboard.press("Enter");
    const at = (param: string) => (url: URL) =>
      decodeURIComponent(url.pathname) === path &&
      url.searchParams.get("p") === param;
    await expect(page).toHaveURL(at(long));
    // The bar says it too, after the code.
    const bar = page.getByRole("button", {
      name: "红包「周末红包」，带参数 kT9x…l7Aq",
    });
    await expect(bar).toContainText("参数 kT9x…l7Aq");
    // A full link of this site, typed.
    await openApp(page);
    await input.fill(`${new URL(page.url()).origin}${path}?p=room-7`);
    await page.keyboard.press("Enter");
    await expect(page).toHaveURL(at("room-7"));
    // One that breaks the rule is dropped; the 红包 opens all the same.
    await openApp(page);
    await input.fill(`/🧧/${code}?p=不行`);
    await expect(page.locator("search")).not.toContainText("参数");
    await page.keyboard.press("Enter");
    await expectPath(page, path);
    expect(new URL(page.url()).search).toBe("");
  });

  // Only 代码判定's box joins pasted lines (02 §6): a 口令's keeps them, to
  // be marked rather than quietly dropped.
  test("口令红包的框粘贴多行文字：换行照样留着、标出来，不换成空格", async ({
    page,
    context,
  }) => {
    await context.grantPermissions(["clipboard-read", "clipboard-write"]);
    await mockSession(page, viewer);
    await mockHongbao(page);
    await openApp(page, path);
    await page.evaluate(
      (text) => navigator.clipboard.writeText(text),
      "周末口令\n2026",
    );
    await page.getByRole("button", { name: "输入口令领取" }).click();
    await expect(omniboxInput(page)).toBeFocused();
    await page.keyboard.press("ControlOrMeta+V");
    await expect(omniboxInput(page)).toHaveValue("周末口令\n2026");
    await expect(shown(page, "粘贴的换行已换成空格")).toHaveCount(0);
  });

  // 分享's forum copy links to the 红包页 itself (05 §5): there the whole
  // paragraph goes into its box, which keeps only the 口令 (02 §6).
  test("红包页上整段粘贴分享文案：输入框只留下口令，按领取就领", async ({
    page,
    context,
  }) => {
    await context.grantPermissions(["clipboard-read", "clipboard-write"]);
    await mockSession(page, viewer);
    const state = await mockHongbao(page);
    await openApp(page, path);
    const shared = forumShareWithPassword(
      { id, title: "周末红包", draw: false, pageOnly: false },
      passwordOf.mine,
      { page: `${new URL(page.url()).origin}/🧧/${code}` },
    );
    await page.evaluate((text) => navigator.clipboard.writeText(text), shared);
    await page.getByRole("button", { name: "输入口令领取" }).click();
    await expect(omniboxInput(page)).toBeFocused();
    await page.keyboard.press("ControlOrMeta+V");
    await expect(omniboxInput(page)).toHaveValue(passwordOf.mine);
    await page.keyboard.press("Enter");
    await expect(
      page.getByRole("status").filter({ hasText: "已领取 0.10 LDC。" }),
    ).toHaveCount(1);
    expect(state.claims).toMatchObject([{ password: passwordOf.mine }]);
  });

  test("关闭了首页领取的红包：标签说明怎么领；输入口令时写明会汇总给红包作者", async ({
    page,
  }) => {
    await mockSession(page, viewer);
    const state = await mockHongbao(page);
    state.activity = { ...state.activity, forceDedicated: true };
    await openApp(page, path);
    await expect(
      page.getByRole("button", { name: "关闭首页领取", exact: true }),
    ).toHaveAccessibleDescription(/^红包作者关闭首页领取后/);
    await page.getByRole("button", { name: "输入口令领取" }).click();
    await expect(shown(page, "输入的口令会匿名汇总给红包作者。")).toBeVisible();
  });

  test("登录后：点印章输入口令领取，再验证其他口令", async ({
    page,
    context,
  }) => {
    await context.grantPermissions(["clipboard-read", "clipboard-write"]);
    await mockSession(page, viewer);
    const state = await mockHongbao(page);
    await openApp(page, path);
    await page.getByRole("button", { name: "输入口令领取" }).click();
    await expect(omniboxInput(page)).toBeFocused();
    await omniboxInput(page).fill("不对的口令2026");
    await page.keyboard.press("Enter");
    await expect(shown(page, /^口令不正确/)).toBeVisible();
    await expect(
      page.getByRole("button", { name: /还需等待 \d 秒/ }),
    ).toBeHidden({ timeout: 10_000 });
    await omniboxInput(page).fill(passwordOf.mine);
    await page.keyboard.press("Enter");

    await expect(
      page.getByRole("status").filter({ hasText: "已领取 0.10 LDC。" }),
    ).toHaveCount(1);
    await expect(
      page.locator("p", { hasText: /^\+0\.10\s*LDC$/ }),
    ).toBeVisible();
    await expect(page.getByText("待发放")).toBeVisible();
    await expect(page.getByText("2 / 3 份")).toBeVisible();
    await expect(page.getByText("记得")).toBeVisible();
    // The 口令 used is in the 口令区 only, not again on the result (05 §3),
    // and while it runs it starts hidden behind an eye: a screenshot must
    // not give it away. (The folded 指令框 still holds what was typed; it
    // is not on screen.)
    const main = page.getByRole("main");
    const result = page.locator("[data-hb-part=result]");
    const section = page.locator("[data-hb-part=passwords]");
    await expect(main.getByText(passwordOf.mine)).toHaveCount(0);
    await expect(result.getByRole("button", { name: "显示口令" })).toHaveCount(
      0,
    );
    await expect(result).toContainText(
      "公开的名单里不写发放状态，附言只有领到的人看得到",
    );
    const used = section
      .getByRole("listitem")
      .filter({ hasText: "已用此口令领取" });
    await expect(used).toContainText("已隐藏");
    await used.getByRole("button", { name: "显示口令 1" }).click();
    await expect(used).toContainText(passwordOf.mine);
    await expect(result.getByText(passwordOf.mine)).toHaveCount(0);
    expect(state.claims).toHaveLength(2);
    const [wrong, right] = state.claims as Array<{ submissionId: string }>;
    expect(right?.submissionId).not.toBe(wrong?.submissionId);
    // Nothing secret goes into the address.
    await expectPath(page, path);

    // The 口令 区: one known, one still hidden.
    await expect(page.getByText("口令 · 2 个 · 1 个未解出")).toBeVisible();
    await page.getByRole("button", { name: "验证其他口令" }).click();
    await omniboxInput(page).fill(passwordOf.mine);
    await page.keyboard.press("Enter");
    await expect(shown(page, "你已经用这个口令领过了。")).toBeVisible();
    expect(state.solves).toHaveLength(0);
    await omniboxInput(page).fill(passwordOf.other);
    await page.keyboard.press("Enter");
    await expect(page.getByText("口令已解出，不会再领一次。")).toBeVisible();
    const solved = section.getByRole("listitem").filter({ hasText: "已解出" });
    await expect(solved).toContainText("已隐藏");
    await section.getByRole("button", { name: "显示全部口令" }).click();
    await expect(solved).toContainText(passwordOf.other);
    // Everything solved: nothing left to verify.
    await expect(
      page.getByRole("button", { name: "验证其他口令" }),
    ).toBeHidden();

    // The roster now ends with the viewer.
    await page.locator("#roster-entry").click();
    const roster = page.getByRole("dialog", { name: /领取名单/ });
    await expect(roster.getByRole("listitem").last()).toContainText(
      viewer.displayName,
    );
    await page.keyboard.press("Escape");

    // 分享 now offers both links with a 口令: the ones the viewer knows (the
    // one used and the one verified), numbered, the chosen one previewed.
    await page.getByRole("button", { name: "分享" }).click();
    const share = page.getByRole("dialog", { name: "分享红包" });
    const what = share.getByRole("group", { name: "发什么" });
    await expect(what.getByRole("button")).toHaveText([
      "社区小程序嵌入帖子，在帖子里直接领",
      /^红包链接点链接或整段粘贴都能打开/,
      "红包链接与口令整段粘贴到输入框就能领",
      "红包实况图嵌入帖子，实时更新",
    ]);
    await what.getByRole("button", { name: /^红包链接与口令/ }).click();
    const which = share.getByRole("group", { name: "口令" });
    await expect(which.getByRole("button")).toHaveText(["口令 1", "口令 2"]);
    await expect(share.getByText(`口令：${passwordOf.mine}`)).toBeVisible();
    await which.getByRole("button", { name: "口令 2" }).click();
    await expect(share.getByText(`口令：${passwordOf.other}`)).toBeVisible();
    await which.getByRole("button", { name: "口令 1" }).click();
    await share.getByRole("button", { name: "复制红包链接与口令" }).click();
    const origin = new URL(page.url()).origin;
    await expect
      .poll(() => readClipboard(page))
      .toBe(
        `【周末红包】\n\`\`\`\n/🧧/${code}\n口令：${passwordOf.mine}\n\`\`\`\n复制上面这段，粘贴到[红包页](${origin}/%F0%9F%A7%A7/${encodeURIComponent(code)})的输入框即可领取。`,
      );
    await share
      .getByRole("group", { name: "发到哪" })
      .getByRole("button", { name: "发到别处" })
      .click();
    await what.getByRole("button", { name: /^网页链接与口令/ }).click();
    await share.getByRole("button", { name: "复制网页链接与口令" }).click();
    await expect
      .poll(() => readClipboard(page))
      .toBe(`【周末红包】\n${origin}/🧧/${code}\n口令：${passwordOf.mine}`);
    await page.keyboard.press("Escape");
    await expect(share).toBeHidden();

    // Ended (the last share went): every 口令 plain, and no eye anywhere.
    state.activity = {
      ...state.activity,
      quantity: { mode: "exact", total: 3, claimed: 3, remaining: 0 },
    };
    await page.reload();
    await expect(section.getByText(passwordOf.mine)).toBeVisible();
    await expect(section.getByText(passwordOf.other)).toBeVisible();
    await expect(page.getByRole("button", { name: /^显示/ })).toHaveCount(0);
  });

  test("口令多时折起：先显示 5 行，刚解出的在折起处就展开；分享时口令换成列表", async ({
    page,
  }) => {
    await mockSession(page, viewer);
    const more = Array.from(
      { length: 6 },
      (_, index) => `更多口令2026${index}`,
    );
    await mockHongbao(page, { more });
    await openApp(page, path);
    await page.getByRole("button", { name: "输入口令领取" }).click();
    await omniboxInput(page).fill(passwordOf.mine);
    await page.keyboard.press("Enter");
    await expect(
      page.getByRole("status").filter({ hasText: "已领取 0.10 LDC。" }),
    ).toHaveCount(1);
    const section = page.locator("[data-hb-part=passwords]");
    const rows = section.getByRole("listitem");
    await expect(section.getByText("口令 · 8 个 · 7 个未解出")).toBeVisible();
    await expect(rows).toHaveCount(5);
    await section.getByRole("button", { name: "展开全部 8 个" }).click();
    await expect(rows).toHaveCount(8);
    await section.getByRole("button", { name: "收起" }).click();
    await expect(rows).toHaveCount(5);

    // The fifth solved is the sixth row, folded away: the list opens on it.
    const solving = [passwordOf.other, ...more.slice(0, 4)];
    const lastSolved = more[3] ?? "";
    for (const [index, text] of solving.entries()) {
      await page.getByRole("button", { name: "验证其他口令" }).click();
      await omniboxInput(page).fill(text);
      await page.keyboard.press("Enter");
      await expect(
        section.getByText(`口令 · 8 个 · ${6 - index} 个未解出`),
      ).toBeVisible();
    }
    await expect(rows).toHaveCount(8);
    await expect(rows.nth(5)).toContainText("已解出");
    await expect(section.getByRole("button", { name: "收起" })).toBeVisible();

    // 分享: more than five known, so a list of them, numbered.
    await page.getByRole("button", { name: "分享" }).click();
    const share = page.getByRole("dialog", { name: "分享红包" });
    await share
      .getByRole("group", { name: "发什么" })
      .getByRole("button", { name: /^红包链接与口令/ })
      .click();
    const which = share.getByRole("group", { name: "口令" });
    const known = [passwordOf.mine, ...solving];
    await expect(which.getByRole("button")).toHaveText(
      known.map((text, index) => new RegExp(`^${index + 1}\\s*${text}$`)),
    );
    await expect(which.getByRole("button").first()).toHaveAttribute(
      "aria-pressed",
      "true",
    );
    const last = which.getByRole("button", { name: new RegExp(lastSolved) });
    await last.click();
    await expect(last).toHaveAttribute("aria-pressed", "true");
    await expect(share.getByText(`口令：${lastSolved}`)).toBeVisible();
  });

  test("拼手气的标签带上分法，奖池下面写平均每份多少", async ({ page }) => {
    await mockSession(page, null);
    const state = await mockHongbao(page);
    state.activity = {
      ...state.activity,
      reward: {
        mode: "random",
        totalAmount: "10.00",
        count: 3,
        algorithm: "bounded_mean_v1",
      },
    };
    await openApp(page, path);
    await expect(
      page.getByRole("button", { name: "拼手气 · 支付宝同款" }),
    ).toHaveAccessibleDescription(
      "均值上下 50%：每份在平均值上下 50% 之间随机，金额比较接近。",
    );
    await expect(page.getByText("平均约 3.33 LDC")).toBeVisible();
    await expect(page.getByText("10.00 LDC 奖池")).toHaveCount(0);
  });

  test("领取前人机验证：口令对了才弹窗，关掉不领，转圈通过后自动领取", async ({
    page,
  }) => {
    await mockSession(page, viewer);
    await fakeTurnstile(page);
    const state = await mockHongbao(page, { humanCheck: true });
    await openApp(page, path);
    // The cover says so up front, and what it may cost.
    await expect(
      page.getByRole("button", { name: "需人机验证" }),
    ).toHaveAccessibleDescription(/领取前要先通过 Cloudflare 人机验证/);
    await page.getByRole("button", { name: "输入口令领取" }).click();
    const dialog = page.getByRole("dialog", { name: "人机验证" });
    // A wrong 口令 never asks.
    await omniboxInput(page).fill("不对的口令2026");
    await page.keyboard.press("Enter");
    await expect(shown(page, /^口令不正确/)).toBeVisible();
    await expect(dialog).toBeHidden();
    await expect(
      page.getByRole("button", { name: /还需等待 \d 秒/ }),
    ).toBeHidden({ timeout: 10_000 });

    // Asked, then closed before it passes: nothing is claimed.
    await page.evaluate(() => {
      (window as { __turnstileDelay?: number }).__turnstileDelay = 60_000;
    });
    await omniboxInput(page).fill(passwordOf.mine);
    await page.keyboard.press("Enter");
    await expect(dialog).toBeVisible();
    await expect(dialog).toContainText(
      "这是 @author 的要求：领取这个红包需要先通过人机验证，通过后会自动领取。",
    );
    await expect(dialog.getByText("正在验证…")).toBeVisible();
    await dialog.getByRole("button", { name: "取消" }).click();
    await expect(dialog).toBeHidden();
    await expect(shown(page, "没有完成人机验证，这次没有领取。")).toBeVisible();
    expect(state.claims).toHaveLength(2);

    // Asked again: the spinner passes, and the same submission claims.
    await page.evaluate(() => {
      (window as { __turnstileDelay?: number }).__turnstileDelay = 400;
    });
    await page.keyboard.press("Enter");
    await expect(dialog).toBeVisible();
    await expect(
      page.getByRole("status").filter({ hasText: "已领取 0.10 LDC。" }),
    ).toHaveCount(1);
    await expect(dialog).toBeHidden();
    const [, , asked, passed] = state.claims as Array<{
      submissionId: string;
      humanToken?: string;
    }>;
    expect(state.claims).toHaveLength(4);
    expect(asked?.humanToken).toBeUndefined();
    expect(passed).toEqual({
      submissionId: asked?.submissionId,
      password: passwordOf.mine,
      humanToken: "e2e-turnstile-token",
    });
    expect(
      await page.evaluate(
        () => (window as { __turnstileRenders?: unknown[] }).__turnstileRenders,
      ),
    ).toEqual([
      {
        sitekey: "1x00000000000000000000AA",
        action: "claim",
        cData: id,
        language: "zh-cn",
      },
      {
        sitekey: "1x00000000000000000000AA",
        action: "claim",
        cData: id,
        language: "zh-cn",
      },
    ]);
  });

  test("领取前人机验证（Cap）：浏览器直连 Cap 算题，进度条走完自动领取，组件和 WASM 从本站加载", async ({
    page,
  }) => {
    await mockSession(page, viewer);
    // Cap at its own origin: a small challenge the real widget solves, and
    // its redeem answering as Cap would, both across origins (CORS).
    const cap: string[] = [];
    const cors = {
      // Whatever port the site is on here.
      "Access-Control-Allow-Origin": "*",
      "Access-Control-Allow-Methods": "POST",
      "Access-Control-Allow-Headers": "Content-Type",
    };
    await page.route(
      `https://cap.example.test/hb-local/scope/claim:${id}/*`,
      async (route, request) => {
        if (request.method() === "OPTIONS")
          return route.fulfill({ status: 204, headers: cors });
        const step = new URL(request.url()).pathname.split("/").pop() ?? "";
        cap.push(step);
        if (step === "challenge")
          return route.fulfill({
            headers: cors,
            json: {
              challenge: { c: 3, s: 16, d: 2 },
              token: "e2e-cap-challenge",
              expires: Date.now() + 600_000,
            },
          });
        const body = request.postDataJSON() as { solutions: number[] };
        expect(body.solutions).toHaveLength(3);
        return route.fulfill({
          headers: cors,
          json: {
            success: true,
            token: "e2e-cap-token",
            expires: Date.now() + 300_000,
          },
        });
      },
    );
    const elsewhere: string[] = [];
    page.on("request", (request) => {
      if (
        !request.url().startsWith("http://127.0.0.1") &&
        !request.url().startsWith("https://cap.example.test/")
      )
        elsewhere.push(request.url());
    });
    const state = await mockHongbao(page, { humanCheck: "cap" });
    await openApp(page, path);
    await expect(
      page.getByRole("button", { name: "需人机验证" }),
    ).toHaveAccessibleDescription(/人机验证（Cap）。浏览器会自己算一两秒/);
    await page.getByRole("button", { name: "输入口令领取" }).click();
    await omniboxInput(page).fill(passwordOf.mine);
    await page.keyboard.press("Enter");
    const dialog = page.getByRole("dialog", { name: "人机验证" });
    await expect(dialog).toBeVisible();
    await expect(dialog).toContainText(
      "浏览器正在自动验证，不用操作，一两秒就好。",
    );
    await expect(
      page.getByRole("status").filter({ hasText: "已领取 0.10 LDC。" }),
    ).toHaveCount(1);
    await expect(dialog).toBeHidden();
    expect(cap).toEqual(["challenge", "redeem"]);
    const [asked, passed] = state.claims as Array<{
      submissionId: string;
      humanToken?: string;
    }>;
    expect(asked?.humanToken).toBeUndefined();
    expect(passed).toEqual({
      submissionId: asked?.submissionId,
      password: passwordOf.mine,
      humanToken: "e2e-cap-token",
    });
    expect(
      elsewhere.filter(
        (url) => !url.startsWith("https://avatars.example.test"),
      ),
    ).toEqual([]);
  });

  test("我的结果：付款原因写成中文，不露出原因码", async ({ page }) => {
    await mockSession(page, viewer);
    const state = await mockHongbao(page);
    state.claim = {
      id: "claim-mine",
      activity: { id, title: "周末红包", status: "active" },
      rewardType: "ldc",
      claimedAt: new Date().toISOString(),
      sourcePassword: passwordOf.mine,
      amount: "0.10",
      afterClaimInfo: "",
      payment: {
        id: "payment-mine",
        mode: "real",
        status: "waiting",
        reason: "quota",
        confirmedAt: null,
        // A few minutes past the next midnight in Shanghai.
        quotaResumeAt: new Date(
          Math.floor((Date.now() + 8 * 3_600_000) / 86_400_000) * 86_400_000 +
            86_400_000 -
            8 * 3_600_000 +
            10 * 60_000,
        ).toISOString(),
      },
    };
    await openApp(page, path);
    const result = page.locator("[data-hb-part=result]");
    await expect(result.getByText("发放暂停")).toBeVisible();
    await expect(
      result.getByText(
        "红包作者今日在 Credit 站的发放额度已用完，系统将于明天 0 点后自动继续发放。",
      ),
    ).toBeVisible();
    await expect(result.getByText("quota")).toHaveCount(0);

    // Credit turned it down for good: nobody is said to be seeing to it,
    // and the payments job ends it (docs/claim-convert-design.md §6.4).
    state.claim = {
      ...state.claim,
      payment: {
        id: "payment-mine",
        mode: "real",
        status: "attention",
        reason: "self_payment",
        confirmedAt: null,
      },
    };
    await openApp(page, path);
    await expect(result.getByText("发放异常")).toBeVisible();
    await expect(
      result.getByText(
        "你的 Credit 账户就是这个红包的付款账户，不能付给自己，系统将在几分钟内终止本次奖励发放。",
      ),
    ).toBeVisible();
    for (const [reason, note] of [
      [
        "self_payment",
        "你的 Credit 账户就是这个红包的付款账户，不能付给自己，本次奖励发放已终止。",
      ],
      ["validation", "Credit 站没有接受这笔付款，本次奖励发放已终止。"],
    ] as const) {
      state.claim = {
        ...state.claim,
        payment: {
          id: "payment-mine",
          mode: "real",
          status: "failed",
          reason,
          confirmedAt: null,
        },
      };
      await openApp(page, path);
      await expect(result.getByText("发放失败")).toBeVisible();
      await expect(result.getByText(note)).toBeVisible();
    }
  });

  test("商户余额不足：发放暂停写明重试到何时，领取暂停；到期写发放失败（docs/payout-stop-design.md）", async ({
    page,
  }) => {
    await mockSession(page, viewer);
    const state = await mockHongbao(page);
    const stopAt = new Date(Date.now() + 2 * 86_400_000).toISOString();
    state.activity = { ...state.activity, fundsPaused: { stopAt } };
    state.claim = {
      id: "claim-mine",
      activity: { id, title: "周末红包", status: "active" },
      rewardType: "ldc",
      claimedAt: new Date().toISOString(),
      sourcePassword: passwordOf.mine,
      amount: "0.10",
      afterClaimInfo: "",
      payment: {
        id: "payment-mine",
        mode: "real",
        status: "waiting",
        reason: "funds",
        confirmedAt: null,
        fundsStopAt: stopAt,
      },
    };
    await openApp(page, path);
    const result = page.locator("[data-hb-part=result]");
    await expect(result.getByText("发放暂停")).toBeVisible();
    await expect(
      result.getByText(
        /^红包作者的 LDC 商户余额不足，奖励暂未发放。系统将自动重试，直至 .+；届时仍未成功，本次发放将终止。$/,
      ),
    ).toBeVisible();
    await expect(result.getByText("funds")).toHaveCount(0);

    // Three days on: 发放失败, and why.
    state.claim = {
      ...state.claim,
      payment: {
        id: "payment-mine",
        mode: "real",
        status: "failed",
        reason: "funds",
        confirmedAt: null,
      },
    };
    await page.reload();
    await expect(result.getByText("发放失败")).toBeVisible();
    await expect(
      result.getByText(
        "红包作者的 LDC 商户余额不足，系统自动重试 3 天仍未成功，本次奖励发放已终止。",
      ),
    ).toBeVisible();
  });

  test("红包作者：看到全部口令；也能自领，先确认一次，不付款，名单上是自领的屑", async ({
    page,
  }) => {
    await mockSession(page, author);
    const state = await mockHongbao(page);
    // The sender's own share, once taken (自领, docs/self-claim-design.md).
    let own: AuthorClaim | null = null;
    const managed: ManagedActivity = {
      id,
      title: "周末红包",
      rewardType: "ldc",
      participationMode: "password",
      forceDedicated: false,
      status: "active",
      version: 2,
      createdAt: openedAt,
      openedAt,
      deadlineAt: publicActivity().deadlineAt,
      topicUrl: null,
      totalCount: 3,
      claimedCount: 1,
      author: publicActivity().author,
      config: {
        ...emptyActivityInput(),
        title: "周末红包",
        passwords: [passwordOf.mine, passwordOf.other],
        merchantId: "55555555-6666-4777-8888-999999999999",
        money: { mode: "fixed", totalAmount: "0.30", count: 3 },
      },
    };
    await page.route(`**/api/me/activities/${id}`, (route) =>
      route.fulfill({ json: { activity: managed } }),
    );
    await page.route(`**/api/me/activities/${id}/claims**`, (route) =>
      route.fulfill({
        json: {
          items: [
            {
              id: "claim-viewer",
              activity: { id, title: "周末红包", status: "active" },
              rewardType: "ldc",
              claimedAt: new Date(Date.parse(openedAt) + 60_000).toISOString(),
              sourcePassword: passwordOf.mine,
              amount: "0.10",
              payment: {
                id: "payment-viewer",
                mode: "simulation",
                status: "confirmed",
                reason: null,
                confirmedAt: new Date().toISOString(),
              },
              claimant: {
                id: viewer.id,
                username: viewer.username,
                displayName: viewer.displayName,
                avatarUrl: null,
              },
            },
            ...(own ? [own] : []),
          ],
          nextCursor: null,
        } satisfies AuthorClaimList,
      }),
    );
    await openApp(page, path);
    const seal = page.getByRole("button", { name: "输入口令领取" });
    await expect(seal).toBeEnabled();
    // Even the sender's own 口令 start hidden while it runs.
    const section = page.locator("[data-hb-part=passwords]");
    await expect(
      section.getByRole("listitem").filter({ hasText: "你设置的" }),
    ).toHaveCount(2);
    const main = page.getByRole("main");
    await expect(main.getByText(passwordOf.mine)).toHaveCount(0);
    await section.getByRole("button", { name: "显示全部口令" }).click();
    for (const password of [passwordOf.mine, passwordOf.other])
      await expect(
        section.getByRole("listitem").filter({ hasText: password }),
      ).toContainText("你设置的");
    // So do the 口令 on the sender's 名单, behind one eye.
    await page.locator("#roster-entry").click();
    const roster = page.getByRole("dialog", { name: /领取名单/ });
    await expect(roster.getByText(viewer.displayName)).toBeVisible();
    await expect(roster.getByText(passwordOf.mine)).toHaveCount(0);
    await roster.getByRole("button", { name: "显示名单里的口令" }).click();
    await expect(roster.getByText(passwordOf.mine)).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(page.getByRole("link", { name: "编辑" })).toHaveAttribute(
      "href",
      `/🧧/${code}/📝`,
    );
    await expect(page.getByRole("link", { name: "付款记录" })).toBeVisible();
    await expect(page.getByText("关闭了首页领取", { exact: true })).toHaveCount(
      0,
    );

    // 首页领取 off: it is shared from here, so here it says how.
    state.activity = { ...state.activity, forceDedicated: true };
    await page.reload();
    await expect(
      page.getByText("关闭了首页领取", { exact: true }),
    ).toBeVisible();
    await expect(
      page.getByText(
        "领取者只能在红包页输入口令。请通过“分享”复制文案，文案中带有红包入口。",
      ),
    ).toBeVisible();

    // 自领: asked before it goes; 返回 sends nothing, the 口令 stays.
    const sent: unknown[] = [];
    await page.route(`**/api/activities/${id}/claim`, (route) => {
      sent.push(route.request().postDataJSON());
      const claimedAt = new Date().toISOString();
      state.claim = {
        id: "claim-own",
        activity: { id, title: "周末红包", status: "active" },
        rewardType: "ldc",
        claimedAt,
        sourcePassword: passwordOf.mine,
        amount: "0.10",
        afterClaimInfo: "",
        self: true,
      };
      own = {
        id: "claim-own",
        activity: { id, title: "周末红包", status: "active" },
        rewardType: "ldc",
        claimedAt,
        sourcePassword: passwordOf.mine,
        amount: "0.10",
        self: true,
        claimant: {
          id: author.id,
          username: author.username,
          displayName: author.displayName,
          avatarUrl: null,
        },
      };
      state.recipients = [
        ...state.recipients,
        {
          ...recipient(author.username, 7),
          displayName: author.displayName,
          claimedAt,
          self: true,
        },
      ];
      return route.fulfill({
        json: { result: "claimed", claim: state.claim } satisfies ClaimResult,
      });
    });
    await seal.click();
    await expect(omniboxInput(page)).toBeFocused();
    await omniboxInput(page).fill(passwordOf.mine);
    await page.keyboard.press("Enter");
    const confirm = page.getByRole("dialog", { name: "领自己的红包" });
    await expect(confirm).toContainText("会占掉一份，名单里显示「自领的屑」。");
    await expect(confirm).toContainText("确认后，这个红包不再问。");
    await confirm.getByRole("button", { name: "返回" }).click();
    await expect(confirm).toBeHidden();
    expect(sent).toHaveLength(0);
    await expect(omniboxInput(page)).toHaveValue(passwordOf.mine);
    await omniboxInput(page).press("Enter");
    await confirm.getByRole("button", { name: "领取" }).click();
    await expect.poll(() => sent.length).toBe(1);
    // Where it is, to the sender alone; 自领的屑 and no payment to follow.
    const result = page.locator("[data-hb-part=result]");
    await expect(result.getByText("自领", { exact: true })).toBeVisible();
    await expect(
      result.getByText("自领的奖励不发放，金额仍在你的 LDC 商户中。"),
    ).toBeVisible();
    await expect(result.getByText("自领的屑")).toBeVisible();
    await expect(result.getByText("待发放")).toHaveCount(0);
    // The 口令 it went with is marked as anyone's would be; the rest are theirs.
    await expect(
      section.getByRole("listitem").filter({ hasText: "已用此口令领取" }),
    ).toHaveCount(1);
    await expect(
      section.getByRole("listitem").filter({ hasText: "你设置的" }),
    ).toHaveCount(1);
  });

  test("别人打开草稿：未开放，「开」变淡点不了；能分享；开放后自己变成可以领取", async ({
    page,
  }) => {
    await mockSession(page, viewer);
    const state = await mockHongbao(page);
    const opened = state.activity;
    state.activity = {
      ...opened,
      status: "draft",
      openedAt: null,
      deadlineAt: null,
      quantity: { mode: "exact", total: 3, claimed: 0, remaining: 3 },
      draftDeadline: { mode: "duration", value: 7, unit: "days" },
    };
    state.recipients = [];
    await openApp(page, path);
    await expect(
      page.getByRole("heading", { name: "周末红包", level: 1 }),
    ).toBeVisible();
    const tag = page.getByRole("button", { name: "未开放" });
    await expect(tag).toHaveAccessibleDescription(
      "还没开放，开放后才能领取；开放前红包作者还能改。",
    );
    const seal = page.getByRole("button", {
      name: "还没开放，开放后才能领取",
    });
    await expect(seal).toHaveText("开");
    await expect(seal).toHaveAttribute("aria-disabled", "true");
    // Its deadline as set, counted from opening.
    await expect(page.getByText("开放后 7 天")).toBeVisible();
    // Not the sender's: no 草稿预览, no tools.
    await expect(page.locator("[data-hb-part=author]")).toHaveCount(0);
    await page.getByRole("button", { name: "分享" }).click();
    const share = page.getByRole("dialog", { name: "分享红包" });
    await expect(
      share.getByText("还没开放：拿到链接的人现在就能看到，开放后才能领取。"),
    ).toBeVisible();
    await page.keyboard.press("Escape");
    // It opens: the next read (every 5 s for a draft) turns it.
    state.activity = opened;
    await expect(page.getByRole("button", { name: "未开放" })).toHaveCount(0, {
      timeout: 8_000,
    });
    await expect(
      page.getByRole("button", { name: /输入口令领取/ }),
    ).toBeVisible();
  });

  /** The 红包 as a draft timed to open at `at`. */
  const timed = (opened: PublicActivity, at: number): PublicActivity => ({
    ...opened,
    status: "draft",
    openedAt: null,
    deadlineAt: null,
    quantity: { mode: "exact", total: 3, claimed: 0, remaining: 3 },
    draftDeadline: { mode: "duration", value: 7, unit: "days" },
    scheduledOpenAt: new Date(at).toISOString(),
  });

  test("别人打开定时开放的草稿：几点开放、倒计时，领不了；分享弹窗说几点开放", async ({
    page,
    context,
  }) => {
    await context.grantPermissions(["clipboard-read", "clipboard-write"]);
    await mockSession(page, viewer);
    const state = await mockHongbao(page);
    state.activity = timed(state.activity, Date.now() + 2 * 3_600_000);
    state.recipients = [];
    await page.route(`**/api/activities/${id}/claim`, (route) =>
      route.fulfill({ json: { result: "draft" } satisfies ClaimResult }),
    );
    await openApp(page);
    // Its share, 口令 and all, pasted on the start page: the 口令 goes in
    // once the 红包 is open, and is told when that is.
    const shared = forumShareWithPassword(
      { id, title: "周末红包", draw: false, pageOnly: true },
      passwordOf.mine,
      { page: `https://hb.lafi.sh/🧧/${code}` },
    );
    await page.evaluate((text) => navigator.clipboard.writeText(text), shared);
    await omniboxInput(page).click();
    await page.keyboard.press("ControlOrMeta+V");
    await page.keyboard.press("Enter");
    await expectPath(page, path);
    await expect(
      shown(page, /^红包 (今天|明天) \d{2}:\d{2} 开放，暂时不能领取。$/),
    ).toBeVisible();
    const tag = page.getByRole("button", { name: "未开放" });
    await expect(tag).toHaveAccessibleDescription(
      "到点自动开放。奖励已经定了，红包作者取消定时才能改。",
    );
    // Under the seal: when, then how long; the seal says when too.
    const seal = page.getByRole("button", {
      name: /^(今天|明天) \d{2}:\d{2} 开放$/,
    });
    await expect(seal).toHaveText("开");
    await expect(seal).toHaveAttribute("aria-disabled", "true");
    await expect(page.getByText(/^还有 0[12]:\d{2}:\d{2}$/)).toBeVisible();
    await page.getByRole("button", { name: "分享" }).click();
    const share = page.getByRole("dialog", { name: "分享红包" });
    await expect(
      share.getByText(
        /^定时开放：(今天|明天) \d{2}:\d{2} 开放，拿到链接的人现在就能看到。$/,
      ),
    ).toBeVisible();
  });

  test("定时红包的“开放时通知我”预留 1 条微通知；可用的都等不到开放时，引导去增加，回来就设好", async ({
    page,
  }) => {
    await mockSession(page, viewer);
    const state = await mockHongbao(page);
    state.activity = timed(state.activity, Date.now() + 9 * 86_400_000);
    state.recipients = [];
    // As the server counts them: two free, and neither lasts until then.
    let fit = 0;
    let watching = false;
    await page.route(`**/api/activities/${id}/opening-watch`, (route) => {
      const wanted =
        route.request().method() === "PUT" &&
        (route.request().postDataJSON() as { reserved: number }).reserved > 0;
      if (route.request().method() === "PUT")
        watching = wanted && (watching || fit > 0);
      return route.fulfill({
        json: {
          openingWatch: {
            watching,
            reserved: Number(watching),
            free: 2 + fit - Number(watching),
            fit: Math.max(0, fit - Number(watching)),
          },
          waiting: 11 + Number(watching),
          ...(wanted && !watching ? { short: 1 } : {}),
          ...(wanted ? {} : { released: 1 }),
        } satisfies OpeningWatchView,
      });
    });
    await openApp(page, path);
    const ask = page.getByRole("button", { name: "开放时通知我" });
    const waiting = page.locator("[data-hb-part=opening-waiting]");
    await expect(waiting).toHaveText(/人会收到开放通知$/);
    await expect(waiting.getByRole("img", { name: "11" })).toBeVisible();
    await ask.click();
    const dialog = page.getByRole("dialog", { name: "还差 1 条微通知" });
    await expect(
      dialog.getByText("你可用的 2 条在红包开放前就会过期，这次用不上。"),
    ).toBeVisible();
    // The 小程序 opens on 增加微通知 for this 红包, without the 社区's page
    // around it.
    await expect(
      dialog.getByRole("link", { name: "打开小程序" }),
    ).toHaveAttribute(
      "href",
      `https://linux.do/apps/01a19ba5-b9d2-766f-9fb9-b7eddc10e0c7?embed_mode=true&hb=${id}&page=notice&for=opening&n=1`,
    );
    // Back from it with a new one.
    fit = 1;
    await page.evaluate(() =>
      window.dispatchEvent(new Event("visibilitychange")),
    );
    await expect(dialog).toBeHidden();
    await expect(page.getByText("已预留 1 条，开放时私信你")).toBeVisible();
    // They are one of those told now.
    await expect(waiting.getByRole("img", { name: "12" })).toBeVisible();
    // The sentence closes and opens on one line: the row is as tall in
    // every frame, and what is under it stays.
    const heights = page
      .locator("[data-hb-part=opening-watch] > span:first-child")
      .evaluate(
        (row) =>
          new Promise<number[]>((done) => {
            const seen = new Set<number>();
            const from = performance.now();
            const look = () => {
              seen.add(Math.round(row.getBoundingClientRect().height));
              if (performance.now() - from < 2_000) requestAnimationFrame(look);
              else done([...seen]);
            };
            look();
          }),
      );
    await page.getByRole("button", { name: "取消预留" }).click();
    await expect(ask).toBeVisible();
    await expect(page.getByText("已取消，1 条恢复可用")).toBeVisible();
    await expect(waiting.getByRole("img", { name: "11" })).toBeVisible();
    await ask.click();
    await expect(page.getByText("已预留 1 条，开放时私信你")).toBeVisible();
    expect(await heights).toHaveLength(1);
  });

  test("没登录也看得到定时红包有多少人会收到开放通知，没有按钮；没人时不写", async ({
    page,
  }) => {
    await mockSession(page, null);
    const state = await mockHongbao(page);
    state.activity = timed(state.activity, Date.now() + 2 * 3_600_000);
    state.recipients = [];
    let waiting = 1_234;
    await page.route(`**/api/activities/${id}/opening-watch`, (route) =>
      route.fulfill({
        json: { openingWatch: null, waiting } satisfies OpeningWatchView,
      }),
    );
    await openApp(page, path);
    const line = page.locator("[data-hb-part=opening-waiting]");
    await expect(line).toHaveText(/人会收到开放通知$/);
    await expect(line.getByRole("img", { name: "1,234" })).toBeVisible();
    await expect(
      page.getByRole("button", { name: "开放时通知我" }),
    ).toHaveCount(0);
    // Everyone called it off meanwhile: read again on coming back.
    waiting = 0;
    await page.evaluate(() => window.dispatchEvent(new Event("focus")));
    await expect(line).toHaveCount(0);
  });

  test("红包作者看定时开放的草稿：待开放，取消定时先确认，退回草稿；没开成的写原因", async ({
    page,
  }) => {
    await mockSession(page, author);
    const state = await mockHongbao(page);
    const at = new Date();
    at.setDate(at.getDate() + 1);
    at.setHours(20, 0, 0, 0);
    state.activity = timed(state.activity, at.getTime());
    state.recipients = [];
    let managed: ManagedActivity = {
      id,
      title: "周末红包",
      rewardType: "ldc",
      participationMode: "password",
      forceDedicated: false,
      status: "draft",
      version: 3,
      createdAt: openedAt,
      openedAt: null,
      deadlineAt: null,
      topicUrl: null,
      totalCount: 3,
      claimedCount: 0,
      author: publicActivity().author,
      config: {
        ...emptyActivityInput(),
        title: "周末红包",
        passwords: [passwordOf.mine, passwordOf.other],
        merchantId: "55555555-6666-4777-8888-999999999999",
        money: { mode: "fixed", totalAmount: "0.30", count: 3 },
      },
      scheduledOpenAt: at.toISOString(),
    };
    await page.route(`**/api/me/activities/${id}`, (route) =>
      route.fulfill({ json: { activity: managed } }),
    );
    await page.route(`**/api/activities/${id}/opening-watch`, (route) =>
      route.fulfill({
        json: { openingWatch: null, waiting: 12 } satisfies OpeningWatchView,
      }),
    );
    const cancels: unknown[] = [];
    await page.route(`**/api/me/activities/${id}/schedule`, (route) => {
      cancels.push(route.request().postDataJSON());
      const { scheduledOpenAt: _, ...rest } = managed;
      managed = { ...rest, version: managed.version + 1 };
      const { scheduledOpenAt: __, ...draft } = state.activity;
      state.activity = draft;
      return route.fulfill({ json: { activity: managed } });
    });
    await openApp(page, path);
    const tools = page.locator("[data-hb-part=author]");
    await expect(tools.getByText("待开放", { exact: true })).toBeVisible();
    await expect(
      tools.getByText(
        "明天 20:00 自动开放。开放前，拿到链接的人能看到这一页，到点才能领取。",
      ),
    ).toBeVisible();
    // The sender has no countdown under the seal: theirs is the note. How
    // many will be told is there, and no button for them.
    await expect(page.getByText(/^还有 /)).toHaveCount(0);
    const waiting = page.locator("[data-hb-part=opening-waiting]");
    await expect(waiting).toHaveText(/人会收到开放通知$/);
    await expect(waiting.getByRole("img", { name: "12" })).toBeVisible();
    await expect(
      page.getByRole("button", { name: "开放时通知我" }),
    ).toHaveCount(0);
    await tools.getByRole("button", { name: "取消定时" }).click();
    const confirm = page.getByRole("dialog", { name: "取消定时？" });
    await expect(
      confirm.getByText("取消后退回草稿，到点不会自动开放。"),
    ).toBeVisible();
    await confirm.getByRole("button", { name: "返回" }).click();
    await expect(confirm).toBeHidden();
    expect(cancels).toEqual([]);
    await tools.getByRole("button", { name: "取消定时" }).click();
    await confirm.getByRole("button", { name: "取消定时" }).click();
    await expect(confirm).toBeHidden();
    expect(cancels).toEqual([{ version: 3, at: null }]);
    // A draft again: its usual note, and no timing.
    await expect(tools.getByText("待开放", { exact: true })).toHaveCount(0);
    await expect(waiting).toHaveCount(0);
    await expect(
      page.getByRole("button", { name: "未开放" }),
    ).toHaveAccessibleDescription(
      "还没开放，开放后才能领取；开放前红包作者还能改。",
    );

    // A timing that did not open: why, in red, on its page.
    managed = {
      ...managed,
      scheduleFailure: {
        at: new Date().toISOString(),
        reason: "🐟额可用不够",
      },
    };
    await page.reload();
    await expect(
      tools.getByText("定时开放没有成功", { exact: true }),
    ).toBeVisible();
    await expect(
      tools.getByText("🐟额可用不够。已退回草稿，可以重新定时，或者直接开放。"),
    ).toBeVisible();
  });

  test("定时开放的草稿到点：打开着的页面自己翻成可以领取，不等 5 秒一次的读取", async ({
    page,
  }) => {
    await mockSession(page, viewer);
    const state = await mockHongbao(page);
    const opened = state.activity;
    const at = Date.now() + 3_000;
    state.activity = timed(opened, at);
    state.recipients = [];
    await openApp(page, path);
    await expect(page.getByRole("button", { name: "未开放" })).toBeVisible();
    // The server opens it at its time; the page reads it then.
    state.activity = opened;
    await expect(page.getByRole("button", { name: "未开放" })).toHaveCount(0, {
      timeout: Math.max(1_000, at - Date.now() + 1_500),
    });
    await expect(
      page.getByRole("button", { name: /输入口令领取/ }),
    ).toBeVisible();
  });

  test("打开时已经过了开放时间、读到的还是草稿：每秒读一次，开了马上翻成能领", async ({
    page,
  }) => {
    await mockSession(page, viewer);
    const state = await mockHongbao(page);
    const opened = state.activity;
    // Its time has passed, but it has not opened yet (a little late).
    state.activity = timed(opened, Date.now() - 1_000);
    state.recipients = [];
    await openApp(page, path);
    await expect(page.getByRole("button", { name: "未开放" })).toBeVisible();
    state.activity = opened;
    await expect(page.getByRole("button", { name: "未开放" })).toHaveCount(0, {
      timeout: 2_500,
    });
  });

  test("别人打开口令草稿：不读口令，页面不会在“未找到红包”之间来回闪；开放后才读", async ({
    page,
  }) => {
    await mockSession(page, viewer);
    const state = await mockHongbao(page);
    const opened = state.activity;
    state.activity = timed(opened, Date.now() + 60 * 60_000);
    state.recipients = [];
    // As the API answered before: a draft's 口令 were 404 to anyone else.
    const asked: string[] = [];
    await page.route(`**/api/activities/${id}/passwords`, (route) => {
      asked.push(state.activity.status);
      return state.activity.status === "draft"
        ? route.fulfill({
            status: 404,
            json: {
              error: { code: "ACTIVITY_NOT_FOUND", message: "未找到红包" },
            },
          })
        : route.fallback();
    });
    await openApp(page, path);
    await expect(page.getByRole("button", { name: "未开放" })).toBeVisible();
    // Past a 5-second read of the draft: still the 红包, never 未找到.
    await page.waitForTimeout(6_500);
    await expect(page.getByText("未找到红包")).toHaveCount(0);
    await expect(page.getByRole("button", { name: "未开放" })).toBeVisible();
    expect(asked).toEqual([]);
    // Opened, its 口令 are read.
    state.activity = opened;
    await expect(
      page.getByRole("button", { name: /输入口令领取/ }),
    ).toBeVisible({ timeout: 10_000 });
    await expect.poll(() => asked.length).toBeGreaterThan(0);
    expect(asked.every((status) => status !== "draft")).toBe(true);
  });

  test("红包的其他读取回 404（草稿时）：页面只认红包本身的读取，一次也不闪“未找到红包”", async ({
    page,
  }) => {
    await mockSession(page, viewer);
    const state = await mockHongbao(page);
    state.activity = timed(state.activity, Date.now() + 60 * 60_000);
    state.recipients = [];
    // Watched all along, so a flash between two reads counts too.
    await page.addInitScript(() => {
      const w = window as unknown as { sawMissing?: boolean };
      new MutationObserver(() => {
        if (document.body?.textContent?.includes("未找到红包"))
          w.sawMissing = true;
      }).observe(document, {
        childList: true,
        subtree: true,
        characterData: true,
      });
    });
    // Every other read of it answers 404, as a scheduled 限时开奖's
    // participation did for a draft (2026-11-16) and a 口令 draft's 口令
    // before it (2026-11-04).
    const missed: string[] = [];
    await page.route(
      new RegExp(`/api/(me/)?activities/${id}/(?!live)[^/?]+`),
      (route) => {
        missed.push(
          new URL(route.request().url()).pathname.split("/").at(-1) ?? "",
        );
        return route.fulfill({
          status: 404,
          json: {
            error: { code: "ACTIVITY_NOT_FOUND", message: "未找到红包" },
          },
        });
      },
    );
    await openApp(page, path);
    await expect(page.getByRole("button", { name: "未开放" })).toBeVisible();
    await page.waitForTimeout(6_500);
    expect(missed.length).toBeGreaterThan(0);
    await expect(page.getByRole("button", { name: "未开放" })).toBeVisible();
    expect(
      await page.evaluate(
        () =>
          (window as unknown as { sawMissing?: boolean }).sawMissing ?? false,
      ),
    ).toBe(false);
  });

  test("定时开放的草稿：左上角也写着多少人在看；开放推过来，页面马上翻成能领", async ({
    page,
  }) => {
    await mockSession(page, viewer);
    const state = await mockHongbao(page);
    const opened = state.activity;
    state.activity = timed(opened, Date.now() + 60 * 60_000);
    state.recipients = [];
    const sockets: WebSocketRoute[] = [];
    await page.routeWebSocket(/\/api\/activities\/[^/]+\/live$/, (ws) => {
      sockets.push(ws);
      ws.onMessage((message) => {
        if (message === "ping") ws.send("pong");
      });
    });
    await openApp(page, path);
    await expect(page.getByRole("button", { name: "未开放" })).toBeVisible();
    await expect.poll(() => sockets.length).toBe(1);
    const viewers = page.locator('[data-hb-part="viewers"] button');
    sockets[0]?.send(JSON.stringify({ type: "viewers", count: 7 }));
    await expect(viewers).toHaveAccessibleName("7 人在看");
    // Its opening, pushed: no waiting for a read.
    sockets[0]?.send(JSON.stringify({ type: "activity", activity: opened }));
    await expect(
      page.getByRole("button", { name: /输入口令领取/ }),
    ).toBeVisible();
  });

  test("不存在的红包：未找到", async ({ page }) => {
    await mockSession(page, null);
    await page.route(`**/api/activities/${id}**`, (route) =>
      route.fulfill({
        status: 404,
        json: { error: { code: "ACTIVITY_NOT_FOUND", message: "未找到红包" } },
      }),
    );
    await openApp(page, path);
    await expect(page.getByText("未找到红包")).toBeVisible();
  });
});

test.describe("红包页 · 手机", () => {
  test.use({ hasTouch: true, viewport: { width: 375, height: 812 } });

  test("点一下标签看说明，再点一下或点别处收起", async ({ page }) => {
    await mockSession(page, null);
    await mockHongbao(page);
    await openApp(page, path);
    const play = page.getByRole("button", { name: "固定均分" });
    const bubble = page.locator("p").filter({ hasText: "每份金额一样。" });
    await play.tap();
    await expect(bubble).toBeVisible();
    await play.tap();
    await expect(bubble).toBeHidden();
    await play.tap();
    await expect(bubble).toBeVisible();
    await page.getByRole("heading", { name: "周末红包", level: 1 }).tap();
    await expect(bubble).toBeHidden();
  });

  test("奖池六位数、份数四位数：三格都写得全，不出省略号", async ({ page }) => {
    await mockSession(page, null);
    const state = await mockHongbao(page);
    state.activity = {
      ...state.activity,
      reward: {
        mode: "random",
        totalAmount: "140000.89",
        count: 4200,
        algorithm: "bounded_mean_v1",
      },
      quantity: { mode: "exact", total: 4200, claimed: 3920, remaining: 280 },
    };
    await page.setViewportSize({ width: 360, height: 780 });
    await openApp(page, path);
    await setInArial(page);
    const stats = page.locator("[data-hb-part=stats]");
    await expect(stats).toContainText("140,000.89 LDC");
    await expect(stats).toContainText("3,920 / 4,200 份");
    await expect(stats).toContainText("平均约 33.33 LDC");
    expect(
      await stats
        .locator("dt, dd")
        .evaluateAll((lines) =>
          lines
            .filter((line) => line.scrollWidth > line.clientWidth)
            .map((line) => line.textContent),
        ),
    ).toEqual([]);
  });

  test("有系统分享时，两个按钮都在面板里；头像里的字在正中", async ({
    page,
  }) => {
    await page.addInitScript(() =>
      Object.assign(navigator, { share: () => Promise.resolve() }),
    );
    await mockSession(page, null);
    await mockHongbao(page);
    await openApp(page, path);
    // The letter's own box against its circle's, in lines taller than the
    // circle (the small ones on a claimed 红包's cover).
    const off = await page.evaluate(() =>
      [...document.querySelectorAll(".avatar-ring")]
        .filter((avatar) => !avatar.querySelector("img"))
        .map((avatar) => {
          if (avatar.parentElement)
            avatar.parentElement.style.lineHeight = "60px";
          const range = document.createRange();
          range.selectNodeContents(avatar);
          const letter = range.getBoundingClientRect();
          const circle = avatar.getBoundingClientRect();
          return Math.abs(
            letter.top + letter.height / 2 - circle.top - circle.height / 2,
          );
        }),
    );
    expect(off.length).toBeGreaterThan(0);
    expect(Math.max(...off)).toBeLessThan(1);

    await page.getByRole("button", { name: "分享", exact: true }).tap();
    const share = page.getByRole("dialog", { name: "分享红包" });
    await share.getByRole("button", { name: "发到别处" }).tap();
    const copy = share.getByRole("button", { name: "复制网页链接" });
    await expect(copy).toHaveText("复制");
    await expect(
      share.getByRole("button", { name: "系统分享…" }),
    ).toBeVisible();
    // Its right edge is the cards' own.
    const edge = async (part: Locator) => {
      const box = await part.boundingBox();
      return Math.round((box?.x ?? 0) + (box?.width ?? 0));
    };
    await expect
      .poll(async () => {
        const card = await edge(
          share.getByRole("button", { name: /^网页链接/ }).first(),
        );
        return (await edge(copy)) - card;
      })
      .toBeLessThanOrEqual(1);
  });
});

test.describe("红包页 · 排队", () => {
  test("排着队：说前面几人、大约几秒，可以关页面，也可以取消排队", async ({
    page,
  }) => {
    await mockSession(page, viewer);
    await mockHongbao(page);
    const sockets: WebSocketRoute[] = [];
    await page.routeWebSocket(/\/api\/activities\/[^/]+\/live$/, (ws) => {
      sockets.push(ws);
      ws.onMessage((message) => {
        if (message === "ping") ws.send("pong");
      });
    });
    // The claim waits in the line until it is cancelled.
    let answer: (body: unknown) => void = () => {};
    let submissionId = "";
    await page.route(`**/api/activities/*/claim`, async (route) => {
      if (route.request().method() !== "POST") return route.fallback();
      submissionId = (
        route.request().postDataJSON() as { submissionId: string }
      ).submissionId;
      const body = await new Promise<unknown>((resolve) => {
        answer = resolve;
      });
      await route.fulfill({ json: body });
    });
    const cancels: unknown[] = [];
    await page.route(`**/api/activities/*/claim/cancel`, async (route) => {
      cancels.push(route.request().postDataJSON());
      answer({ result: "cancelled" });
      await route.fulfill({ json: { result: "cancelled" } });
    });
    await openApp(page, path);
    await expect.poll(() => sockets.length).toBe(1);
    await page.getByRole("button", { name: "输入口令领取" }).click();
    await omniboxInput(page).fill(passwordOf.mine);
    await page.keyboard.press("Enter");
    await expect.poll(() => submissionId).not.toBe("");
    sockets[0]?.send(
      JSON.stringify({ type: "queued", ahead: 5, seconds: 3, submissionId }),
    );
    const hint = page.locator('[data-hb-part="hint"]');
    await expect(hint).toContainText("排队中，前面还有 5 人，大约 3 秒");
    await expect(hint).toContainText(
      "可以关掉页面，领到后在红包记录里看得到。",
    );
    await hint.getByRole("button", { name: "取消排队" }).click();
    await expect(shown(page, /^已取消排队，这次没有领取。/)).toBeVisible();
    expect(cancels).toEqual([{ submissionId }]);
    await expect(hint.getByRole("button", { name: "取消排队" })).toHaveCount(0);
  });

  test("刷新后还在排：显示领取中，可以取消", async ({ page }) => {
    await mockSession(page, viewer);
    await mockHongbao(page);
    const submissionId = crypto.randomUUID();
    let waiting = true;
    await page.route(`**/api/activities/*/participation**`, (route) =>
      route.fulfill({
        json: {
          claim: null,
          registration: null,
          ...(waiting ? { waiting: { submissionId } } : {}),
        },
      }),
    );
    const cancels: unknown[] = [];
    await page.route(`**/api/activities/*/claim/cancel`, async (route) => {
      cancels.push(route.request().postDataJSON());
      waiting = false;
      await route.fulfill({ json: { result: "cancelled" } });
    });
    await openApp(page, path);
    const hint = page.locator('[data-hb-part="hint"]');
    await expect(hint).toContainText("领取中，马上就好");
    await hint.getByRole("button", { name: "取消排队" }).click();
    expect(cancels).toEqual([{ submissionId }]);
    await expect(hint).toContainText("输入口令领取");
    await expect(hint.getByRole("button", { name: "取消排队" })).toHaveCount(0);
  });
});

// 待发放的位次 (docs/payout-line-design.md §4).
test.describe("红包页 · 待发放的位次", () => {
  test("说前面还有几笔、大约多久；一直没变化就不说时间，再慢慢重读自己的部分", async ({
    page,
  }) => {
    await page.clock.install();
    await mockSession(page, viewer);
    const state = await mockHongbao(page);
    state.claimMine();
    const sockets: WebSocketRoute[] = [];
    await page.routeWebSocket(/\/api\/activities\/[^/]+\/live$/, (ws) => {
      sockets.push(ws);
      ws.onMessage((message) => {
        if (message === "ping") ws.send("pong");
      });
    });
    let reads = 0;
    page.on("request", (request) => {
      if (/\/participation(\?|$)/.test(request.url())) reads += 1;
    });
    await openApp(page, path);
    await expect.poll(() => sockets.length).toBe(1);
    const result = page.locator('[data-hb-part="result"]');
    await expect(result.getByText("待发放")).toBeVisible();
    await expect(result.getByText("前面还有")).toHaveCount(0);
    const place = (ahead: number) =>
      sockets[0]?.send(JSON.stringify({ type: "place", ahead }));
    /** The sentence as it is read out: rolling figures by their names, the
     * one fading out (stopped by the fake clock's jump) not at all. */
    const line = (words: string) =>
      expect
        .poll(() =>
          result.locator("p").evaluateAll((all) =>
            all.map((p) => {
              const copy = p.cloneNode(true) as HTMLElement;
              for (const gone of copy.querySelectorAll("[aria-hidden=true]"))
                gone.remove();
              for (const figure of copy.querySelectorAll("[role=img]"))
                figure.replaceWith(figure.getAttribute("aria-label") ?? "");
              return copy.textContent;
            }),
          ),
        )
        .toContain(words);
    const leave = result.getByText("可以离开这个页面，不影响到账。");

    place(37);
    await line("前面还有 37 笔，大约 4 分钟");
    await expect(leave).toBeVisible();
    place(36);
    await line("前面还有 36 笔，大约 3 分钟");
    place(6);
    await line("前面还有 6 笔，不到 1 分钟");
    await expect(leave).toBeHidden();
    await expect(result.getByText("待发放")).toBeVisible();

    // Standing still: no time any more, then its own part read, ever less
    // often.
    const before = reads;
    await page.clock.fastForward(31_000);
    await line("前面还有 6 笔");
    await expect(leave).toBeVisible();
    expect(reads).toBe(before);
    await page.clock.fastForward(60_000);
    await expect.poll(() => reads).toBe(before + 1);
    await page.clock.fastForward(60_000);
    expect(reads).toBe(before + 1);
    await page.clock.fastForward(90_000);
    await expect.poll(() => reads).toBe(before + 2);

    // It moves again.
    place(0);
    await line("马上就发");
  });

  test("发放暂停以后，队伍又动了：自己重读一次，换回待发放和位次", async ({
    page,
  }) => {
    await page.clock.install();
    await mockSession(page, viewer);
    const state = await mockHongbao(page);
    const mine = state.claimMine();
    let held = true;
    let reads = 0;
    await page.route(/\/participation(\?|$)/, (route) => {
      reads += 1;
      return route.fulfill({
        json: {
          claim: {
            ...mine,
            payment: held
              ? {
                  ...mine.payment,
                  status: "waiting",
                  reason: "quota",
                  quotaResumeAt: new Date(Date.now() + 600_000).toISOString(),
                }
              : { ...mine.payment, line: { ahead: 11 } },
          },
          registration: null,
        },
      });
    });
    const sockets: WebSocketRoute[] = [];
    await page.routeWebSocket(/\/api\/activities\/[^/]+\/live$/, (ws) => {
      sockets.push(ws);
      ws.onMessage((message) => {
        if (message === "ping") ws.send("pong");
      });
    });
    await openApp(page, path);
    await expect.poll(() => sockets.length).toBe(1);
    const result = page.locator('[data-hb-part="result"]');
    await expect(result.getByText("发放暂停")).toBeVisible();
    const before = reads;
    await page.clock.fastForward(120_000);
    expect(reads).toBe(before);

    held = false;
    for (const ahead of [14, 13, 12])
      sockets[0]?.send(JSON.stringify({ type: "place", ahead }));
    // Within half a minute of hearing them, whenever that is.
    await expect
      .poll(async () => {
        await page.clock.runFor(5_000);
        return reads;
      })
      .toBe(before + 1);
    await expect(result.getByText("待发放")).toBeVisible();
    await expect(result.getByText("前面还有")).toBeVisible();
    await page.clock.runFor(30_000);
    expect(reads).toBe(before + 1);
  });
});

// 接着玩 (docs/play-again-design.md, user 2026-11-20).
test.describe("接着玩", () => {
  test("领完以后：一行也发一个同样玩法的红包，一行判定器广场，一行红包广场；按钮只有字那么宽", async ({
    page,
  }) => {
    await mockSession(page, viewer);
    const state = await mockHongbao(page);
    await openApp(page, path);
    await expect(page.locator("main")).toContainText(state.activity.title);
    // Not before taking part: nothing to pull them away from 开.
    await expect(page.locator('[data-hb-part="play-again"]')).toHaveCount(0);

    state.claimMine();
    await page.reload();
    const again = page.locator('[data-hb-part="play-again"]');
    await expect(again.getByRole("heading")).toHaveText("接着玩");
    await expect(again.getByRole("listitem")).toHaveCount(3);
    const same = again.locator('[data-hb-line="same-mode"]');
    await expect(same).toContainText("也发一个同样玩法的红包");
    await expect(same).toContainText("口令 · 固定均分");
    // To 发红包 on the same 玩法 (form.spec opens it so).
    await expect(same.getByRole("link", { name: "发红包" })).toHaveAttribute(
      "href",
      "/new?mode=fixed&participation=password",
    );
    const line = await same.boundingBox();
    const button = await same
      .getByRole("link", { name: "发红包" })
      .boundingBox();
    expect(button && line && button.width < line.width / 3).toBe(true);
    await expect(
      again
        .locator('[data-hb-line="judge-square"]')
        .getByRole("link", { name: "判定器广场" }),
    ).toHaveAttribute("href", "/judges");
    // 红包广场 as a way there, not a list of other 红包.
    await expect(
      again
        .locator('[data-hb-line="square"]')
        .getByRole("link", { name: "红包广场" }),
    ).toHaveAttribute("href", "/square");
  });

  test("发红包的人自己看：只有再发一个同样的", async ({ page }) => {
    await mockSession(page, author);
    await mockHongbao(page);
    const managed: ManagedActivity = {
      id,
      title: "周末红包",
      rewardType: "ldc",
      participationMode: "password",
      forceDedicated: false,
      status: "active",
      version: 2,
      createdAt: openedAt,
      openedAt,
      deadlineAt: publicActivity().deadlineAt,
      topicUrl: null,
      totalCount: 3,
      claimedCount: 1,
      author: publicActivity().author,
      config: {
        ...emptyActivityInput(),
        title: "周末红包",
        passwords: [passwordOf.mine, passwordOf.other],
        merchantId: "55555555-6666-4777-8888-999999999999",
        money: { mode: "fixed", totalAmount: "0.30", count: 3 },
      },
    };
    await page.route(`**/api/me/activities/${id}`, (route) =>
      route.fulfill({ json: { activity: managed } }),
    );
    await page.route(`**/api/me/activities/${id}/claims**`, (route) =>
      route.fulfill({
        json: { items: [], nextCursor: null } satisfies AuthorClaimList,
      }),
    );
    await openApp(page, path);
    const again = page.locator('[data-hb-part="play-again"]');
    await expect(again.getByRole("heading")).toHaveText("再发一个");
    await expect(again.getByRole("listitem")).toHaveCount(1);
    await expect(again).toContainText("照这个红包填好，口令要重新写");
    await expect(again.getByRole("link", { name: "再发一个" })).toHaveAttribute(
      "href",
      `/new?from=${id}`,
    );
  });
});
