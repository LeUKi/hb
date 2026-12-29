import { expect, type Page, test } from "@playwright/test";
import {
  BALANCE_LIMITS,
  type BalanceApiKey,
  type BalanceTopup,
  type BalanceTransfer,
  type BalanceTransferDetail,
  type BalanceWithdrawal,
  encodeActivityEmoji,
} from "../packages/contracts/src";
import {
  arrived,
  expectPath,
  haptics,
  identityButton,
  mockNoMerchant,
  mockSession,
  omniboxInput,
  openApp,
  recordHaptics,
  setInArial,
  viewer,
} from "./support/app";

// 🐟额 (docs/balance-design.md) against a mocked API: who sees it, the
// page, the 转入 and 转出 dialogs' two boxes, and a 转出 as it is sent.

const topupId = "11111111-2222-4333-8444-555555555555";
const withdrawalId = "66666666-7777-4888-8999-aaaaaaaaaaaa";

function withdrawal(extra: Partial<BalanceWithdrawal> = {}): BalanceWithdrawal {
  return {
    id: withdrawalId,
    businessNo: "hb.lafi.sh_out_0123456789abcdef0123456789abcdef",
    externalOrderId: null,
    status: "sending",
    debitMinor: 1000,
    feeMinor: 120,
    creditMinor: 880,
    feePercent: 12,
    recipientUsername: viewer.username,
    createdAt: Date.now() - 30_000,
    sentAt: null,
    failedAt: null,
    failure: null,
    wait: "queued",
    resumeAt: null,
    ...extra,
  };
}

function topup(extra: Partial<BalanceTopup> = {}): BalanceTopup {
  const now = Date.now();
  return {
    id: topupId,
    businessNo: "hb.lafi.sh_in_0123456789abcdef0123456789abcdef",
    externalOrderId: null,
    status: "pending",
    flag: null,
    debitMinor: 11_364,
    feeMinor: 1364,
    creditMinor: 10_000,
    feePercent: 12,
    createdAt: now - 60_000,
    payableUntil: now + 9 * 60_000,
    creditedAt: null,
    creditedBy: null,
    lastCheckedAt: null,
    ...extra,
  };
}

const friend = {
  userId: "200",
  username: "Friend",
  displayName: "新朋友",
  avatarUrl: null,
};

function transfer(extra: Partial<BalanceTransfer> = {}): BalanceTransfer {
  return {
    id: "22222222-3333-4444-8555-666666666666",
    direction: "out",
    destination: "balance",
    purpose: "transfer",
    returnOf: null,
    shares: null,
    amountMinor: 1000,
    remark: null,
    counterpart: friend,
    apiKeyName: null,
    outTransferNo: null,
    status: "sent",
    withdrawal: null,
    createdAt: Date.now() - 60_000,
    ...extra,
  };
}

/** One 转账 as its own page reads it. */
const detail = (
  item: BalanceTransfer,
  extra: Partial<BalanceTransferDetail> = {},
): BalanceTransferDetail => ({
  ...item,
  tip: null,
  original: null,
  returned: null,
  returnableMinor: 0,
  ...extra,
});

/** One's keys, for the page that lists them. */
const apiKeys = (page: Page) => ({
  key: (extra: Partial<BalanceApiKey> = {}): BalanceApiKey => ({
    id: "key-1",
    name: "我的小站",
    lastFour: "aZ9_",
    status: "active",
    dailyLimitMinor: null,
    usedTodayMinor: 0,
    createdAt: Date.now() - 86_400_000,
    lastTransferAt: null,
    lastTransferIp: null,
    transferCount: 0,
    transferTotalMinor: 0,
    revokedAt: null,
    revokeReason: null,
    ...extra,
  }),
  mockKeys: (items: BalanceApiKey[]) =>
    page.route("**/api/me/balance/api-keys", (route) =>
      route.fulfill({ json: { items, max: 10 } }),
    ),
});

const transferRecord = (extra: Partial<BalanceTransfer> = {}) => {
  const item = transfer(extra);
  return { type: "transfer", createdAt: item.createdAt, transfer: item };
};

const plusFeatures = [
  { name: "转入", text: "把 Credit 的 LDC 转进🐟额" },
  { name: "转账", text: "转给别人的🐟额或 Credit 账户" },
  { name: "开放接口", text: "接入网站或程序" },
  { name: "邀请", text: "请别人也开通" },
];

async function mockBalance(
  page: Page,
  options: {
    withdraw?: boolean;
    invited?: boolean;
    /** Not invited (any more): the 站长 cancelled their PLUS. */
    ended?: { at: number; reason: string };
    /** Not invited, whether a key of theirs works: read on each request. */
    liveKey?: () => boolean;
    hongbao?: boolean;
    /** 可用, 12.34 unless said. */
    availableMinor?: number;
    /** 转出中, 发出未领 and what of it is 定时开放. */
    account?: Record<string, number>;
    openTopups?: number;
    /** 转入对所有人开放 is on (docs/topup-open-design.md). */
    topupOpen?: boolean;
    /** 转账 is on, unless said. */
    transferEnabled?: boolean;
    /** 明细 in place of the two below. */
    items?: unknown[];
  } = {},
) {
  const sent: unknown[] = [];
  const invited = options.invited ?? true;
  const topupOpen = options.topupOpen ?? false;
  // PLUS 多出 no longer has 转入 once it is everyone's.
  const features = plusFeatures.filter(
    (feature) => !topupOpen || feature.name !== "转入",
  );
  await page.route("**/api/me/balance/api-keys", (route) =>
    route.fulfill({ json: { items: [], max: 10 } }),
  );
  await page.route("**/api/me/balance?**", (route) =>
    route.fulfill({
      json: {
        settings: {
          version: 3,
          topupEnabled: true,
          withdrawEnabled: options.withdraw ?? false,
          topupFeePercent: 12,
          withdrawFeePercent: 12,
          withdrawMaxMinor: 100_000,
          topupMinMinor: 100,
          topupMaxMinor: 200_000,
          topupDailyHintMinor: 80_000,
          withdrawMinMinor: 100,
          hongbaoEnabled: options.hongbao ?? false,
          transferEnabled: options.transferEnabled ?? true,
          transferToCreditBlock: options.withdraw ? null : "WITHDRAW_DISABLED",
        },
        account: {
          availableMinor: options.availableMinor ?? 1234,
          lockedMinor: 0,
          withdrawingMinor: 0,
          unclaimedMinor: 0,
          scheduledMinor: 0,
          ...options.account,
        },
        access: {
          topup: invited || topupOpen,
          invite: invited,
          owner: false,
          transfer: invited,
          keys: invited || (options.liveKey?.() ?? false),
        },
        plus: {
          plus: invited,
          owner: false,
          invitedBy: invited
            ? { username: "lafish", displayName: "Lafish", avatarUrl: null }
            : null,
          since: invited ? Date.now() - 86_400_000 : null,
          ended: options.ended ?? null,
          features: invited ? features : null,
          featureCount: features.length,
          topupOpen,
        },
        openTopups: options.openTopups ?? 1,
        items: options.items ?? [
          { type: "topup", createdAt: Date.now() - 60_000, topup: topup() },
          {
            type: "adjustment",
            createdAt: Date.now() - 120_000,
            adjustment: {
              id: "adj-e2e-1",
              direction: "deduct",
              amountMinor: 200,
              reason: "Credit 退款后扣回",
              createdAt: Date.now() - 120_000,
            },
          },
        ],
        nextCursor: null,
      },
    }),
  );
  await page.route("**/api/me/balance/topups/check-open", (route) =>
    route.fulfill({ json: { credited: 0 } }),
  );
  await page.route("**/api/me/balance/topups", (route) => {
    sent.push(route.request().postDataJSON());
    return route.fulfill({ json: { topup: topup(), cashierUrl: null } });
  });
  await page.route(`**/api/me/balance/topups/${topupId}/check`, (route) =>
    route.fulfill({ json: { topup: topup() } }),
  );
  return sent;
}

test.describe("🐟额", () => {
  test("没受邀、也没有记录的人：用户卡片和命令里都没有，直接打开说仅对受邀用户开放", async ({
    page,
  }) => {
    await mockSession(page, viewer);
    await page.route("**/api/me/balance?**", (route) =>
      route.fulfill({
        status: 404,
        json: {
          error: {
            code: "BALANCE_NOT_OPEN",
            message: "本功能仅对受邀用户开放。",
          },
        },
      }),
    );
    await openApp(page);
    await omniboxInput(page).click();
    await omniboxInput(page).fill("/余额");
    await expect(page.getByRole("option", { name: /🐟额/ })).toHaveCount(0);
    await openApp(page, "/balance");
    await expect(
      page.getByText(
        "还没有🐟额。受邀开通🐟额 PLUS，或者领到🐟额红包、收到转账、领到的奖励转入🐟额后就有了。",
      ),
    ).toBeVisible();
  });

  test("有记录、没开通 PLUS 的人：能转出，没有转入和转账；灰色 PLUS 里多出的是乱码", async ({
    page,
  }) => {
    await mockSession(page, { ...viewer, balance: true });
    await mockBalance(page, { withdraw: true, invited: false });
    await openApp(page, "/balance");
    await expect(page.getByRole("heading", { name: /🐟额/ })).toBeVisible();
    const header = page.locator("header");
    await expect(
      header.getByRole("button", { name: "转出", exact: true }),
    ).toBeVisible();
    for (const name of ["转入", "转账", "邀请"])
      await expect(
        header.getByRole("button", { name, exact: true }),
      ).toHaveCount(0);
    await expect(page.getByRole("link", { name: /开放接口密钥/ })).toHaveCount(
      0,
    );
    await header
      .getByRole("button", { name: "🐟额 PLUS，还没开通", exact: true })
      .click();
    const bubble = page.getByRole("dialog", { name: "🐟额 PLUS，还没开通" });
    await expect(bubble.getByText("你现在能")).toBeVisible();
    await expect(bubble.getByText("开通后多出")).toBeVisible();
    await expect(
      bubble.getByText("要由已经开通的人邀请才能开通。"),
    ).toBeVisible();
    await expect(bubble.getByText("接入网站或程序")).toHaveCount(0);
    await expect(
      bubble.getByRole("button", { name: /邀请别人开通/ }),
    ).toHaveCount(0);
    await page.keyboard.press("Escape");
    await expect(bubble).toHaveCount(0);
  });

  test("PLUS 被站长取消的人：气泡写哪天取消、为什么、怎么再开通，标签的名字也这么念", async ({
    page,
  }) => {
    await mockSession(page, { ...viewer, balance: true });
    const at = Date.parse("2026-12-20T09:00:00+08:00");
    await mockBalance(page, {
      withdraw: true,
      invited: false,
      ended: { at, reason: "转账太多？" },
    });
    await openApp(page, "/balance");
    const name = "🐟额 PLUS，12 月 20 日由站长取消";
    await page
      .locator("header")
      .getByRole("button", { name, exact: true })
      .click();
    const bubble = page.getByRole("dialog", { name });
    await expect(
      bubble.getByText("12 月 20 日由站长取消", { exact: true }),
    ).toBeVisible();
    // The reason ends as it was written, with no mark added.
    await expect(
      bubble.getByText("原因：转账太多？", { exact: true }),
    ).toBeVisible();
    await expect(
      bubble.getByText("要站长按你的用户名重新邀请才能再开通。", {
        exact: true,
      }),
    ).toBeVisible();
    await expect(bubble.getByText(/还没开通|要由已经开通的人邀请/)).toHaveCount(
      0,
    );
  });

  test("PLUS 被站长取消的人：原因写满 200 个字，手机上气泡不出屏幕，在里面滚到最后，方向键也行", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 390, height: 664 });
    await mockSession(page, { ...viewer, balance: true });
    await mockBalance(page, {
      invited: false,
      ended: { at: Date.now(), reason: "转账太多。".repeat(40) },
    });
    await openApp(page, "/balance");
    const tag = page
      .locator("header")
      .getByRole("button", { name: /^🐟额 PLUS，.+由站长取消$/ });
    const bubble = page.getByRole("dialog", { name: /由站长取消$/ });
    const last = bubble.getByText("要站长按你的用户名重新邀请才能再开通。");
    // The page's own first scroll, as it settles, closes a bubble too.
    await expect(async () => {
      if ((await bubble.count()) === 0) await tag.click();
      await page.waitForTimeout(300);
      await expect(bubble).toHaveCount(1, { timeout: 100 });
    }).toPass();
    const box = await bubble.boundingBox();
    if (!box) throw new Error("No bubble");
    expect(box.y + box.height).toBeLessThanOrEqual(664 - 8 + 0.5);
    await expect(last).not.toBeInViewport();
    await page.mouse.move(box.x + 60, box.y + 60);
    await page.mouse.wheel(0, 2000);
    await expect(last).toBeInViewport({ ratio: 1 });
    // Scrolled past its end, it stays open and the page stays put.
    await page.mouse.wheel(0, 2000);
    await expect(last).toBeInViewport({ ratio: 1 });

    await page.keyboard.press("Escape");
    await expect(bubble).toHaveCount(0);
    await expect(tag).toBeFocused();
    await page.keyboard.press("Enter");
    await expect(bubble).toBeVisible();
    await expect(last).not.toBeInViewport();
    await page.keyboard.press("End");
    await expect(last).toBeInViewport({ ratio: 1 });
  });

  test("PLUS 被站长取消、还有密钥能用的人：🐟额页有开放接口密钥一行，停了最后一个，回来就没有了", async ({
    page,
  }) => {
    const { key } = apiKeys(page);
    let live = true;
    await mockSession(page, { ...viewer, balance: true, balancePlus: false });
    await mockBalance(page, {
      invited: false,
      ended: { at: Date.now(), reason: "转账太多" },
      liveKey: () => live,
    });
    const mine = () =>
      key(live ? {} : { status: "revoked", revokedAt: Date.now() });
    await page.route("**/api/me/balance/api-keys", (route) =>
      route.fulfill({ json: { items: [mine()], max: 10 } }),
    );
    const none = { count: 0, totalMinor: 0 };
    await page.route("**/api/me/balance/api-keys/key-1", (route) =>
      route.fulfill({
        json: {
          key: mine(),
          totals: { today: none, week: none, all: none },
          transfers: [],
          nextCursor: null,
        },
      }),
    );
    await page.route("**/api/me/balance/api-keys/key-1/revoke", (route) => {
      live = false;
      return route.fulfill({ json: { key: mine() } });
    });
    await openApp(page, "/balance");
    const header = page.locator("header");
    await expect(
      header.getByRole("button", { name: "转账", exact: true }),
    ).toHaveCount(0);
    const entry = page.getByRole("link", { name: /^开放接口密钥/ });
    await expect(entry).toContainText("1 个有效");
    await entry.click();
    await expectPath(page, "/balance/keys");
    await page.getByRole("button", { name: /我的小站/ }).click();
    const detail = page.getByRole("dialog", { name: "密钥「我的小站」" });
    await detail.getByRole("button", { name: "停用" }).click();
    const reread = page.waitForResponse("**/api/me/balance?**");
    await page
      .getByRole("dialog", { name: /停用密钥/ })
      .getByRole("button", { name: "停用", exact: true })
      .click();
    // Read before they go back: the row is not there to be seen going.
    await reread;
    await expect(detail.getByText("已停用").first()).toBeVisible();
    await detail.getByRole("button", { name: "关闭" }).click();
    await page.getByRole("link", { name: "‹ 🐟额", exact: true }).click();
    await expectPath(page, "/balance");
    await expect(page.getByText("Credit 退款后扣回")).toBeVisible();
    await expect(entry).toHaveCount(0);
  });

  // 转入对所有人开放 (docs/topup-open-design.md §3.2, §3.3).
  test("转入对所有人开放开着、没开通 PLUS 的人：头像菜单里有🐟额；有转入，按钮和弹窗标题上没有 PLUS；气泡“你现在能”里有转入", async ({
    page,
  }) => {
    await mockSession(page, {
      ...viewer,
      balance: true,
      balanceTopupOpen: true,
    });
    await mockBalance(page, { invited: false, topupOpen: true });
    await mockNoMerchant(page);
    await openApp(page);
    await identityButton(page).click();
    await expect(
      page
        .getByRole("dialog", { name: viewer.displayName })
        .getByRole("link", { name: /🐟额/ }),
    ).toHaveAttribute("href", "/balance");

    await openApp(page, "/balance");
    const header = page.locator("header");
    const topupButton = header.getByRole("button", {
      name: "转入",
      exact: true,
    });
    await expect(topupButton).toBeVisible();
    await expect(topupButton.getByTitle("🐟额 PLUS 才有")).toHaveCount(0);
    // 转账 stays PLUS's.
    await expect(
      header.getByRole("button", { name: "转账", exact: true }),
    ).toHaveCount(0);

    await header
      .getByRole("button", { name: "🐟额 PLUS，还没开通", exact: true })
      .click();
    const bubble = page.getByRole("dialog", { name: "🐟额 PLUS，还没开通" });
    // 转入 between 发红包 and 转出, in the words PLUS 多出 had for it.
    await expect(bubble.locator("dt")).toContainText([
      "你现在能",
      "收",
      "发红包",
      "转入",
      "转出",
      "打赏卡",
      "开通后多出",
    ]);
    await expect(bubble.getByText("把 Credit 的 LDC 转进🐟额")).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(bubble).toHaveCount(0);

    await topupButton.click();
    const dialog = page.getByRole("dialog", { name: "转入🐟额" });
    await expect(dialog.getByLabel("到账")).toBeVisible();
    await expect(dialog.getByTitle("🐟额 PLUS 才有")).toHaveCount(0);
  });

  // Turned off again under an open 转入🐟额 (docs/topup-open-design.md §2):
  // someone with nothing in 🐟额 loses the page too, but reads why first.
  test("转入对所有人开放又关上、没有记录的人正开着转入🐟额：按下确认，弹窗里说开通🐟额 PLUS 才能转入；关掉弹窗后是还没有🐟额", async ({
    page,
  }) => {
    await mockSession(page, {
      ...viewer,
      balance: true,
      balanceTopupOpen: true,
    });
    await mockBalance(page, { invited: false, topupOpen: true });
    let open = true;
    await page.route("**/api/me/balance?**", (route) =>
      open
        ? route.fallback()
        : route.fulfill({
            status: 404,
            json: {
              error: {
                code: "BALANCE_NOT_OPEN",
                message: "本功能仅对受邀用户开放。",
              },
            },
          }),
    );
    await page.route("**/api/me/balance/topups", (route) => {
      open = false;
      return route.fulfill({
        status: 403,
        json: {
          error: {
            code: "BALANCE_NOT_INVITED",
            message: "开通🐟额 PLUS 才能转入。",
          },
        },
      });
    });
    await openApp(page, "/balance");
    await page
      .locator("header")
      .getByRole("button", { name: "转入", exact: true })
      .click();
    const dialog = page.getByRole("dialog", { name: "转入🐟额" });
    await dialog.getByLabel("到账").fill("100");
    await dialog.getByRole("button", { name: "去 Credit 站确认" }).click();
    // The page behind has read again by now, and was told it is not theirs.
    await expect(page.getByText("读取失败", { exact: true })).toBeVisible();
    await expect(dialog.getByText("开通🐟额 PLUS 才能转入。")).toBeVisible();
    await dialog.getByRole("button", { name: "返回" }).click();
    await expect(dialog).toHaveCount(0);
    await expect(
      page.getByText(
        "还没有🐟额。受邀开通🐟额 PLUS，或者领到🐟额红包、收到转账、领到的奖励转入🐟额后就有了。",
      ),
    ).toBeVisible();
  });

  test("邀请：输入用户名看到是谁，自己和已受邀的不给链接，生成后能复制，下面列着最近的邀请", async ({
    page,
  }) => {
    await mockSession(page, { ...viewer, balance: true });
    await mockBalance(page);
    await page.route("**/api/me/balance/invites/preview?**", (route) => {
      const username = new URL(route.request().url()).searchParams.get(
        "username",
      );
      return route.fulfill({
        json:
          username === "viewer"
            ? { user: null, self: true, member: true }
            : username === "taken"
              ? {
                  user: {
                    username: "Taken",
                    displayName: "老朋友",
                    avatarUrl: null,
                  },
                  self: false,
                  member: true,
                }
              : username === "friend"
                ? {
                    user: {
                      username: "Friend",
                      displayName: "新朋友",
                      avatarUrl: null,
                    },
                    self: false,
                    member: false,
                  }
                : { user: null, self: false, member: false },
      });
    });
    const made: unknown[] = [];
    await page.route("**/api/me/balance/invites", (route) => {
      if (route.request().method() === "POST") {
        made.push(route.request().postDataJSON());
        return route.fulfill({
          json: {
            url: "https://hb.lafi.sh/invite/AbCdEfGhIjKlMnOpQrStUvWxYz0123456789-_abcd",
            invite: {
              id: "inv-1",
              username: "friend",
              status: "pending",
              createdAt: Date.now(),
              expiresAt: Date.now() + 86_400_000,
              acceptedAt: null,
              acceptedBy: null,
            },
          },
        });
      }
      return route.fulfill({
        json: {
          items: [
            {
              id: "inv-0",
              username: "oldfriend",
              status: "accepted",
              createdAt: Date.now() - 3_600_000,
              expiresAt: Date.now() + 82_800_000,
              acceptedAt: Date.now() - 3_000_000,
              acceptedBy: {
                username: "OldFriend",
                displayName: "旧朋友",
                avatarUrl: null,
              },
            },
          ],
        },
      });
    });
    await openApp(page, "/balance");
    // Its bubble goes at a scroll.
    await arrived(page);
    // 邀请 lives in PLUS's bubble now (balance-design §13).
    await page
      .locator("header")
      .getByRole("button", { name: "🐟额 PLUS", exact: true })
      .click();
    const bubble = page.getByRole("dialog", { name: "🐟额 PLUS" });
    await expect(
      bubble.getByText("由 @lafish 邀请", { exact: false }),
    ).toBeVisible();
    await expect(bubble.getByText("接入网站或程序")).toBeVisible();
    await bubble.getByRole("button", { name: /邀请别人开通/ }).click();
    const dialog = page.getByRole("dialog", { name: "邀请开通🐟额 PLUS" });
    await expect(dialog.getByText("对方接受后开通🐟额 PLUS。")).toBeVisible();
    await expect(dialog.getByText("@OldFriend")).toBeVisible();
    await expect(dialog.getByText("已接受")).toBeVisible();
    const input = dialog.getByLabel("对方的用户名");
    await input.fill("viewer");
    await expect(dialog.getByText("不能邀请自己")).toBeVisible();
    await expect(
      dialog.getByRole("button", { name: "生成链接" }),
    ).toHaveAttribute("aria-disabled", "true");
    // Pasted with its @: the box keeps one, in front.
    await input.fill("@taken");
    await expect(input).toHaveValue("taken");
    await expect(dialog.getByText("@Taken 已经开通")).toBeVisible();
    await input.fill("stranger");
    await expect(
      dialog.getByText("这个人还没来过本站，确认用户名没拼错就行。"),
    ).toBeVisible();
    await input.fill("friend");
    await expect(dialog.getByText("新朋友 @Friend")).toBeVisible();
    await dialog.getByRole("button", { name: "生成链接" }).click();
    await expect(dialog.getByRole("textbox", { name: "邀请链接" })).toHaveValue(
      /\/invite\/AbCdEf/,
    );
    await expect(dialog.getByText("1 天内有效，只能用一次。")).toBeVisible();
    expect(made).toEqual([{ username: "friend" }]);
    await dialog.getByRole("button", { name: "再邀请一个" }).click();
    await expect(dialog.getByLabel("对方的用户名")).toHaveValue("");
  });

  test("接受页：写明谁邀请、Credit 收全部流转费，接受后去🐟额；账号不对时说清楚", async ({
    page,
  }) => {
    const token = "AbCdEfGhIjKlMnOpQrStUvWxYz0123456789-_abcd";
    let matches = false;
    const accepted: unknown[] = [];
    await mockSession(page, { ...viewer, balance: false });
    await mockBalance(page);
    await page.route(`**/api/invites/${token}`, (route) =>
      route.fulfill({
        json: {
          invite: {
            inviter: {
              username: "lafish",
              displayName: "Lafish",
              avatarUrl: null,
            },
            username: "viewer",
            status: "pending",
            expiresAt: Date.now() + 3_600_000,
          },
          topupFeePercent: 12,
          hongbaoEnabled: true,
          features: plusFeatures,
          viewer: {
            username: matches ? "viewer" : "someone",
            matches,
            isInviter: false,
            member: false,
            acceptedThis: false,
          },
        },
      }),
    );
    await page.route(`**/api/invites/${token}/accept`, (route) => {
      accepted.push(true);
      return route.fulfill({ json: { accepted: true } });
    });
    await openApp(page, `/invite/${token}`);
    const heading = page.getByRole("heading", {
      name: /Lafish（@lafish）邀请你开通🐟额 PLUS/,
    });
    await expect(heading).toBeVisible();
    // Its PLUS is the gold tag, as beside 🐟额's title.
    await expect(heading.getByText("PLUS", { exact: true })).toHaveClass(
      /bg-gold-soft/,
    );
    await expect(
      page.getByText("🐟额是由本站托管的 LDC，1 🐟 = 1 LDC，可用于发红包。"),
    ).toBeVisible();
    // What PLUS adds, in plain words for one holding an invitation.
    await expect(page.getByText("接入网站或程序")).toBeVisible();
    await expect(
      page.getByText(/流转费（12%）全部由 Credit 站收取，本站没有任何收益/),
    ).toBeVisible();
    await expect(
      page.getByText(
        "这个邀请是给 @viewer 的，你现在登录的是 @someone。用那个账号登录后再打开这个链接。",
      ),
    ).toBeVisible();
    await expect(page.getByRole("button", { name: "接受邀请" })).toHaveCount(0);

    matches = true;
    await page.reload();
    await page.getByRole("button", { name: "接受邀请" }).click();
    await expectPath(page, "/balance");
    expect(accepted).toHaveLength(1);
  });

  test("通用链接的接受页：不核对用户名，谁登录都能接受；用完了、PLUS 被取消过写清楚", async ({
    page,
  }) => {
    const token = "LinkLinkLinkLinkLinkLinkLinkLinkLinkLink123";
    let status = "pending";
    let ended = false;
    await mockSession(page, { ...viewer, balance: false });
    await mockBalance(page);
    await page.route(`**/api/invites/${token}`, (route) =>
      route.fulfill({
        json: {
          invite: {
            inviter: {
              username: "lafish",
              displayName: "Lafish",
              avatarUrl: null,
            },
            username: null,
            status,
            expiresAt: null,
            note: "example.com 的用户\n在这里开通",
          },
          topupFeePercent: 12,
          features: plusFeatures,
          viewer: {
            username: "someone",
            matches: true,
            isInviter: false,
            member: false,
            acceptedThis: false,
            ended,
          },
        },
      }),
    );
    await openApp(page, `/invite/${token}`);
    await expect(
      page.getByRole("heading", {
        name: /Lafish（@lafish）邀请你开通🐟额 PLUS/,
      }),
    ).toBeVisible();
    await expect(page.getByRole("button", { name: "接受邀请" })).toBeVisible();
    await expect(page.getByText(/这个邀请是给/)).toHaveCount(0);
    // Its 附言 under the title, line breaks kept.
    await expect(
      page.getByText("example.com 的用户\n在这里开通", { exact: true }),
    ).toBeVisible();
    // 🐟额红包 off: nothing said about sending 红包.
    await expect(
      page.getByText("🐟额是由本站托管的 LDC，1 🐟 = 1 LDC。", { exact: true }),
    ).toBeVisible();

    status = "used_up";
    await page.reload();
    await expect(
      page.getByText("这条邀请链接的名额已经用完了。"),
    ).toBeVisible();
    await expect(page.getByRole("button", { name: "接受邀请" })).toHaveCount(0);

    // PLUS cancelled for this one: another of these would not help either.
    ended = true;
    await page.reload();
    await expect(
      page.getByText(
        "你的🐟额 PLUS 已经取消，要站长按你的用户名重新邀请才能再开通。",
      ),
    ).toBeVisible();
    await expect(page.getByRole("button", { name: "接受邀请" })).toHaveCount(0);
  });

  test("名单里的人：能搜到；页面写着可用和明细；转入两个框互算，越界不能确认", async ({
    page,
  }) => {
    await mockSession(page, { ...viewer, balance: true });
    const sent = await mockBalance(page);
    await openApp(page);
    await omniboxInput(page).click();
    await omniboxInput(page).fill("/余额");
    await expect(page.getByRole("option", { name: /🐟额/ })).toBeVisible();

    await openApp(page, "/balance");
    await expect(page.getByRole("heading", { name: /🐟额/ })).toBeVisible();
    await expect(page.locator("dl dd").first()).toHaveText(/12\.34\s*🐟/);
    await expect(page.getByText("1 🐟 = 1 LDC，由本站托管。")).toBeVisible();
    await expect(
      page.getByText("有 1 笔转入还没到账", { exact: false }),
    ).toBeVisible();
    await expect(page.getByText("Credit 退款后扣回")).toBeVisible();
    await expect(page.getByText("站长扣回")).toBeVisible();

    const topupButton = page
      .locator("header")
      .getByRole("button", { name: "转入", exact: true });
    // PLUS's own while 转入对所有人开放 is off: its mark on the button and
    // on the dialog's title.
    await expect(topupButton.getByTitle("🐟额 PLUS 才有")).toBeVisible();
    await topupButton.click();
    const dialog = page.getByRole("dialog", { name: "转入🐟额" });
    await expect(dialog.getByTitle("🐟额 PLUS 才有")).toBeVisible();
    await dialog.getByLabel("到账").fill("100");
    await expect(dialog.getByLabel("Credit 扣除")).toHaveValue("113.64");
    await dialog.getByLabel("Credit 扣除").fill("100");
    await expect(dialog.getByLabel("到账")).toHaveValue("88.00");
    await dialog.getByLabel("Credit 扣除").fill("900");
    await expect(
      dialog.getByText(/每天最多能花出 800–2,000 LDC/),
    ).toBeVisible();
    // The bounds show only once an amount is past one, and say which.
    await expect(dialog.getByText(/一笔转入/)).toHaveCount(0);
    await dialog.getByLabel("Credit 扣除").fill("2000.01");
    await expect(dialog.getByText("一笔转入最多 2,000.00 LDC。")).toBeVisible();
    await expect(dialog.getByText(/每天最多能花出/)).toHaveCount(0);
    await expect(
      dialog.getByRole("button", { name: "去 Credit 站确认" }),
    ).toHaveAttribute("aria-disabled", "true");
    await dialog.getByLabel("到账").fill("0.5");
    await expect(dialog.getByText("一笔转入至少 1.00 LDC。")).toBeVisible();

    await dialog.getByLabel("到账").fill("100");
    await dialog.getByRole("button", { name: "去 Credit 站确认" }).click();
    // No cashier this time: the 转入 itself, waiting to be confirmed.
    await expectPath(page, `/balance/${topupId}`);
    await expect(page.getByText("等你在 Credit 站确认。")).toBeVisible();
    await expect(
      page.getByRole("button", { name: "去 Credit 站确认" }),
    ).toBeVisible();
    expect(sent).toEqual([
      expect.objectContaining({
        settingsVersion: 3,
        by: "credit",
        amount: "100",
      }),
    ]);
  });

  test("明细：奖励转入写着是哪个红包，归在红包筛选下，点开去红包页", async ({
    page,
  }) => {
    await mockSession(page, { ...viewer, balance: true });
    const activityId = "aaaaaaaa-1111-4222-8333-444444444444";
    const createdAt = Date.now() - 60_000;
    await mockBalance(page, {
      items: [
        {
          type: "hongbao",
          createdAt,
          hongbao: {
            id: "entry-converted",
            kind: "converted",
            activityId,
            title: "周末红包",
            amountMinor: 1598,
            createdAt,
          },
        },
      ],
    });
    const read = page.waitForRequest(/\/api\/me\/balance\?.*filter=hongbao/);
    await openApp(page, "/balance?filter=hongbao");
    await read;
    const row = page.getByRole("link", { name: /奖励转入 周末红包/ });
    await expect(row).toBeVisible();
    await expect(row).toContainText("+15.98");
    // A link of its own, to open in another tab too.
    await expect(row).toHaveAttribute(
      "href",
      `/🧧/${encodeActivityEmoji(activityId)}`,
    );
    await row.click();
    await expectPath(page, `/🧧/${encodeActivityEmoji(activityId)}`);
  });

  test("明细：先写做了什么，再写对方和备注；打赏和额度包按记录认，不看备注；发放中的写着在等什么", async ({
    page,
  }) => {
    const resumeAt = new Date();
    resumeAt.setDate(resumeAt.getDate() + 1);
    resumeAt.setHours(2, 27, 0, 0);
    await mockSession(page, { ...viewer, balance: true, balancePlus: true });
    await mockBalance(page, {
      items: [
        transferRecord({
          id: "in",
          direction: "in",
          remark: "打赏",
          amountMinor: 88,
        }),
        transferRecord({
          id: "credit",
          destination: "credit",
          status: "sending",
          withdrawal: withdrawal({
            wait: "quota",
            resumeAt: resumeAt.getTime(),
          }),
        }),
        transferRecord({
          id: "tip",
          direction: "in",
          purpose: "tip",
          remark: "打赏",
        }),
        transferRecord({
          id: "pack",
          purpose: "share_pack",
          shares: 1000,
          remark: "发红包的额度包 1,000 份",
        }),
        {
          type: "topup",
          createdAt: Date.now() - 90_000,
          topup: topup({ flag: "mismatch" }),
        },
        {
          type: "checkout",
          createdAt: Date.now() - 100_000,
          checkout: {
            id: "77777777-8888-4777-8666-555555555555",
            direction: "out",
            counterpart: friend,
            amountMinor: 10_000,
            remark: "键盘的钱",
            status: "paid",
            mismatch: false,
            businessNo: "hb.lafi.sh_tr_0123456789abcdef0123456789abcdef",
            externalOrderId: "credit_1",
            createdAt: Date.now() - 100_000,
            payableUntil: Date.now(),
            paidAt: Date.now() - 80_000,
            lastCheckedAt: Date.now() - 80_000,
          },
        },
      ],
    });
    await openApp(page, "/balance?filter=all");
    // Someone's own 备注 “打赏” does not make it one.
    const received = page.getByRole("button", { name: /^收到转账/ });
    await expect(received).toContainText("@Friend · 打赏");
    await expect(received).toContainText("+0.88");
    const credit = page.getByRole("button", { name: /^转账到 Credit 账户/ });
    await expect(credit).toContainText("明天 02:27 后继续发");
    await expect(credit).toContainText("发放中");
    const tip = page.getByRole("button", { name: /^收到打赏/ });
    await expect(tip).toContainText("@Friend");
    await expect(tip).not.toContainText("打赏 ·");
    const pack = page.getByRole("button", { name: /^买额度包 ?1,000 份/ });
    await expect(pack).toBeVisible();
    await expect(pack).not.toContainText("@Friend");
    // Credit 站 answered with an order that is not this one.
    await expect(page.getByRole("link", { name: /^转入/ })).toContainText(
      "核对中",
    );
    // Whose, and what for; that it was not 🐟额 stands by the time, whole.
    const cashier = page.getByRole("link", { name: /^付到收银台/ });
    await expect(cashier.getByText("@Friend · 键盘的钱")).toBeVisible();
    await expect(
      cashier.getByText("不经过🐟额", { exact: true }),
    ).toBeVisible();
    await expect(cashier).toContainText("−100.00 LDC");
  });

  test("转账详情：编号写在地址里，后退关掉；打赏写着留言，去我的打赏；没有备注就不写", async ({
    page,
  }) => {
    await mockSession(page, { ...viewer, balance: true, balancePlus: true });
    const tip = transfer({
      id: "33333333-3333-4444-8555-666666666666",
      direction: "in",
      purpose: "tip",
      remark: "打赏",
    });
    const plain = transfer();
    await mockBalance(page, {
      items: [transferRecord(tip), transferRecord(plain)],
    });
    await page.route("**/api/me/balance/transfers/*", (route) => {
      const id = new URL(route.request().url()).pathname.split("/").at(-1);
      if (id === tip.id)
        return route.fulfill({
          json: {
            transfer: detail(tip, {
              tip: { message: "谢谢你的判定器", messageHidden: false },
            }),
          },
        });
      if (id === plain.id)
        return route.fulfill({ json: { transfer: detail(plain) } });
      return route.fulfill({
        status: 404,
        json: { error: { code: "NOT_FOUND", message: "x" } },
      });
    });
    await page.route("**/api/me/tips?**", (route) =>
      route.fulfill({
        status: 500,
        json: { error: { code: "X", message: "x" } },
      }),
    );
    await openApp(page, "/balance");
    await page.getByRole("button", { name: /^转账 @Friend/ }).click();
    const dialog = page.getByRole("dialog", { name: "转账" });
    await expect(dialog.getByText("网页")).toBeVisible();
    await expect(dialog.getByText("备注")).toHaveCount(0);
    await expect(dialog.getByText("我的打赏")).toHaveCount(0);
    expect(new URL(page.url()).searchParams.get("transfer")).toBe(plain.id);
    await page.goBack();
    await expect(dialog).toHaveCount(0);
    await expectPath(page, "/balance");

    // By its link, without the list first.
    await openApp(page, `/balance?transfer=${tip.id}`);
    const received = page.getByRole("dialog", { name: "收到打赏" });
    await expect(received.getByText("谢谢你的判定器")).toBeVisible();
    await expect(received.getByText("备注")).toHaveCount(0);
    await expect(received.getByText("从哪转")).toHaveCount(0);
    await expect(
      received.getByRole("link", { name: "我的打赏" }),
    ).toHaveAttribute("href", "/tips?range=all&method=balance#records");
    await received.getByRole("button", { name: "关闭" }).click();
    await expect(received).toHaveCount(0);
    expect(new URL(page.url()).searchParams.has("transfer")).toBe(false);

    await openApp(page, "/balance?transfer=nothing-here");
    await expect(page.getByText("没有找到这笔转账。")).toBeVisible();
  });

  test("转账详情开着时发完了：明细和转出中跟着重新读取", async ({ page }) => {
    await mockSession(page, { ...viewer, balance: true, balancePlus: true });
    let sent = false;
    const credit = () =>
      transfer({
        destination: "credit",
        status: sent ? "sent" : "sending",
        withdrawal: withdrawal(
          sent ? { status: "sent", wait: null, sentAt: Date.now() } : {},
        ),
      });
    const items: unknown[] = [];
    await mockBalance(page, { withdraw: true, items });
    items.push(transferRecord(credit()));
    await page.route("**/api/me/balance/transfers/*", (route) =>
      route.fulfill({ json: { transfer: detail(credit()) } }),
    );
    await openApp(page, "/balance");
    const row = page.getByRole("button", { name: /^转账到 Credit 账户/ });
    await expect(row).toContainText("发放中");
    await row.click();
    const dialog = page.getByRole("dialog", { name: "转账到 Credit 账户" });
    await expect(dialog.getByText("发放中")).toBeVisible();
    sent = true;
    items[0] = transferRecord(credit());
    await expect(dialog.getByText("已发放")).toBeVisible();
    await expect(page.locator("li", { hasText: "已发放" })).toHaveCount(1);
  });

  test("转入打开后才查出对不上：返回明细，那一笔也写核对中", async ({
    page,
  }) => {
    await mockSession(page, { ...viewer, balance: true });
    const items: unknown[] = [];
    await mockBalance(page, { items });
    const pending = topup();
    const line = (item: BalanceTopup) => ({
      type: "topup",
      createdAt: item.createdAt,
      topup: item,
    });
    items.push(line(pending));
    const mismatch = { ...pending, flag: "mismatch" as const };
    await page.route(`**/api/me/balance/topups/${topupId}/check`, (route) => {
      items[0] = line(mismatch);
      return route.fulfill({ json: { topup: mismatch } });
    });
    await openApp(page, "/balance");
    const row = page.getByRole("link", { name: /^转入/ });
    await expect(row).toContainText("待确认");
    await row.click();
    // Only its own page says this: the row may read 核对中 as it leaves.
    await expect(page.getByText("等站长核对")).toBeVisible();
    await page.goBack();
    // Not the list kept from before, whose status is the same.
    await expect(row).toContainText("核对中");
  });

  test("🐟额红包开着时，说明写上可用于发红包", async ({ page }) => {
    await mockSession(page, { ...viewer, balance: true });
    await mockBalance(page, { hongbao: true });
    await openApp(page, "/balance");
    await expect(
      page.getByText("1 🐟 = 1 LDC，由本站托管，可用于发红包。"),
    ).toBeVisible();
  });

  test("还没到账的转入：提示里直接打开那一笔；不止一笔时去看转入", async ({
    page,
  }) => {
    await mockSession(page, { ...viewer, balance: true });
    await mockBalance(page);
    await openApp(page, "/balance");
    await expect(
      page.getByText(/^有 1 笔转入还没到账：100\.00 🐟，.*下单。$/),
    ).toBeVisible();
    await page.getByRole("link", { name: "看这一笔" }).click();
    await expectPath(page, `/balance/${topupId}`);

    await mockBalance(page, { openTopups: 2 });
    await openApp(page, "/balance");
    await expect(page.getByText("有 2 笔转入还没到账。")).toBeVisible();
    const read = page.waitForRequest(/\/api\/me\/balance\?.*filter=topup/);
    await page.getByRole("link", { name: "去看" }).click();
    await read;
    await expect(page).toHaveURL(/\/balance\?filter=topup$/);
  });

  test("转出中和发出未领写着是哪些，点得到；负数时说明原因；筛选下没有时换个筛选", async ({
    page,
  }) => {
    await mockSession(page, { ...viewer, balance: true });
    await mockBalance(page, {
      hongbao: true,
      availableMinor: -2500,
      openTopups: 0,
      items: [],
      account: {
        withdrawingMinor: 100_000,
        unclaimedMinor: 45_000,
        scheduledMinor: 20_000,
      },
    });
    await openApp(page, "/balance");
    await expect(page.getByText("还没有明细")).toBeVisible();
    await expect(page.getByText("含定时开放的 200.00 🐟")).toBeVisible();
    // Nothing to send 红包 with.
    await expect(
      page.getByText("1 🐟 = 1 LDC，由本站托管。", { exact: true }),
    ).toBeVisible();
    await page.getByRole("button", { name: "看是哪几笔" }).click();
    await expect(page).toHaveURL(/\/balance\?filter=withdrawal$/);
    // One fades in over the last one fading out.
    await expect(page.getByText("没有转出记录").last()).toBeVisible();
    await expect(page.getByText("换个筛选看看。").last()).toBeVisible();
    await page
      .getByRole("button", { name: "站长扣回时不够扣，之后收到的🐟会先补上" })
      .click();
    await expect(page).toHaveURL(/\/balance\?filter=adjustment$/);
    await expect(page.getByText("没有补加或扣回的记录").last()).toBeVisible();
    await page.getByRole("link", { name: "红包结束后退回可用" }).click();
    await expectPath(page, "/history");
  });

  test("转出：可用不到 1 🐟 时只能一次全部转出，别的数说清可用多少", async ({
    page,
  }) => {
    await mockSession(page, { ...viewer, balance: true });
    await mockBalance(page, { withdraw: true, availableMinor: 37 });
    const asked: { amount: string }[] = [];
    await page.route("**/api/me/balance/withdrawals", (route) => {
      asked.push(route.request().postDataJSON());
      return route.fulfill({ json: { withdrawal: withdrawal() } });
    });
    await page.route(`**/api/me/balance/withdrawals/${withdrawalId}`, (route) =>
      route.fulfill({ json: { withdrawal: withdrawal() } }),
    );
    await openApp(page, "/balance");
    await page
      .locator("header")
      .getByRole("button", { name: "转出", exact: true })
      .click();
    const dialog = page.getByRole("dialog", { name: "转出🐟额" });
    const send = dialog.getByRole("button", { name: "转出", exact: true });
    // The one amount that goes is there already.
    await expect(dialog.getByLabel("转出数量")).toHaveValue("0.37");
    await expect(
      dialog.getByText("可用 0.37 🐟，不到 1.00 🐟 时只能全部转出"),
    ).toBeVisible();
    await expect(dialog.getByRole("button", { name: "全部" })).toHaveCount(0);
    // Part of it, or more than there is: all of it or nothing.
    for (const amount of ["0.2", "0.5", "1"]) {
      await dialog.getByLabel("转出数量").fill(amount);
      await expect(
        dialog.getByText("现在只能转出全部的 0.37 🐟。"),
      ).toBeVisible();
      await expect(send).toHaveAttribute("aria-disabled", "true");
    }
    await dialog.getByRole("button", { name: "全部" }).click();
    await expect(dialog.getByLabel("转出数量")).toHaveValue("0.37");
    await expect(dialog.getByText(/现在只能|至少|可用只有/)).toHaveCount(0);
    await send.click();
    await expectPath(page, `/balance/out/${withdrawalId}`);
    expect(asked.map(({ amount }) => amount)).toEqual(["0.37"]);
  });

  test("转出和转账的数量框下面写着可用，按一下填上最多能转的；弹窗比窗口高时按钮一直在底部", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 390, height: 664 });
    await mockSession(page, { ...viewer, balance: true, balancePlus: true });
    await mockBalance(page, { withdraw: true, availableMinor: 123_456 });
    await openApp(page, "/balance");
    const header = page.locator("header");
    await header.getByRole("button", { name: "转出", exact: true }).click();
    const out = page.getByRole("dialog", { name: "转出🐟额" });
    await expect(
      out.getByText("可用 1,234.56 🐟，一笔最多 1,000.00 🐟"),
    ).toBeVisible();
    await out.getByRole("button", { name: "填 1,000.00" }).click();
    await expect(out.getByLabel("转出数量")).toHaveValue("1000.00");
    await out.getByRole("button", { name: "返回" }).click();
    await expect(out).toHaveCount(0);

    await header.getByRole("button", { name: "转账", exact: true }).click();
    const dialog = page.getByRole("dialog", { name: "转账" });
    // Said once, under the amount.
    await expect(dialog.getByText(/可用 1,234\.56 🐟/)).toHaveCount(1);
    await dialog.getByRole("button", { name: "全部" }).click();
    await expect(dialog.getByLabel("数量")).toHaveValue("1234.56");
    // The answers stay in sight as the rest scrolls, and so does the amount
    // from the start: the two pairs of cards are side by side.
    const send = dialog.getByRole("button", { name: "转账", exact: true });
    await expect(send).toBeInViewport({ ratio: 1 });
    await dialog.getByLabel("备注").scrollIntoViewIfNeeded();
    await expect(send).toBeInViewport({ ratio: 1 });
    const cards = await Promise.all(
      ["对方的🐟额", "对方的 Credit 账户"].map((name) =>
        dialog.getByRole("button", { name }).boundingBox(),
      ),
    );
    expect(cards[0]?.y).toBe(cards[1]?.y);
    await dialog.getByRole("button", { name: "对方的 Credit 账户" }).click();
    await dialog.getByRole("button", { name: "填 1,000.00" }).click();
    await expect(dialog.getByLabel("数量")).toHaveValue("1000.00");
  });

  test("从页面上复制来的数量带千位分隔，贴进去照常认，发出去的不带", async ({
    page,
  }) => {
    await mockSession(page, { ...viewer, balance: true });
    const topups = await mockBalance(page, {
      withdraw: true,
      availableMinor: 123_456,
    });
    const asked: { amount: string }[] = [];
    await page.route("**/api/me/balance/withdrawals", (route) => {
      asked.push(route.request().postDataJSON());
      return route.fulfill({ json: { withdrawal: withdrawal() } });
    });
    await page.route(`**/api/me/balance/withdrawals/${withdrawalId}`, (route) =>
      route.fulfill({ json: { withdrawal: withdrawal() } }),
    );
    await openApp(page, "/balance");
    const header = page.locator("header");
    await header.getByRole("button", { name: "转入", exact: true }).click();
    const add = page.getByRole("dialog", { name: "转入🐟额" });
    await add.getByLabel("Credit 扣除").fill("1,234.50");
    // The other box is worked out in plain digits.
    await expect(add.getByLabel("到账")).toHaveValue("1086.36");
    await add.getByRole("button", { name: "去 Credit 站确认" }).click();
    await expectPath(page, `/balance/${topupId}`);
    expect(topups).toEqual([
      expect.objectContaining({ by: "debit", amount: "1234.50" }),
    ]);

    await openApp(page, "/balance");
    await header.getByRole("button", { name: "转出", exact: true }).click();
    const out = page.getByRole("dialog", { name: "转出🐟额" });
    const send = out.getByRole("button", { name: "转出", exact: true });
    // A comma that groups nothing may be a slip for a point: never 15.
    await out.getByLabel("转出数量").fill("1,5");
    await expect(send).toHaveAttribute("aria-disabled", "true");
    await out.getByLabel("转出数量").fill("1,000.00");
    await send.click();
    await expectPath(page, `/balance/out/${withdrawalId}`);
    expect(asked.map(({ amount }) => amount)).toEqual(["1000.00"]);
  });

  test("手机上可用很长时，单位换到下一行，不被截掉", async ({ page }) => {
    await page.setViewportSize({ width: 360, height: 780 });
    await mockSession(page, { ...viewer, balance: true });
    await mockBalance(page, { availableMinor: 1_234_567_890 });
    await openApp(page, "/balance");
    await setInArial(page);
    const available = page.locator("dl dd").first();
    await expect(available).toHaveText(/12,345,678\.90\s*🐟/);
    expect(
      await available.evaluate(
        (value) => value.scrollWidth <= value.clientWidth,
      ),
    ).toBe(true);
  });

  test("可用是负数时照实写，不能转出也不能转账", async ({ page }) => {
    await mockSession(page, { ...viewer, balance: true, balancePlus: true });
    await mockBalance(page, { withdraw: true, availableMinor: -2500 });
    await openApp(page, "/balance");
    const header = page.locator("header");
    await header.getByRole("button", { name: "转出", exact: true }).click();
    const out = page.getByRole("dialog", { name: "转出🐟额" });
    await expect(out.getByText("现在没有可以转出的🐟")).toBeVisible();
    await expect(out.getByRole("button", { name: "全部" })).toHaveCount(0);
    await page.keyboard.press("Escape");
    await expect(out).toHaveCount(0);
    await header.getByRole("button", { name: "转账", exact: true }).click();
    const dialog = page.getByRole("dialog", { name: "转账" });
    await expect(dialog.getByText("可用 −25.00 🐟")).toBeVisible();
    await dialog.getByLabel("数量").fill("1");
    await expect(dialog.getByText("现在没有可以转的🐟。")).toBeVisible();
  });

  test("最近转过的人一按就填上；详情里能转给对方；Credit 没发成的能原样再转一次", async ({
    page,
  }) => {
    await mockSession(page, { ...viewer, balance: true, balancePlus: true });
    const long = {
      userId: "300",
      username: "lin_xia_de_feng_2026",
      displayName: "名字很长的朋友",
      avatarUrl: null,
    };
    const failed = transfer({
      destination: "credit",
      status: "not_sent",
      amountMinor: 250,
      remark: "午饭钱",
      withdrawal: withdrawal({
        status: "failed",
        wait: null,
        failure: "recipient",
      }),
    });
    const received = transfer({
      id: "44444444-3333-4444-8555-666666666666",
      direction: "in",
      counterpart: { ...friend, userId: "400", username: "Giver" },
      createdAt: Date.now() - 120_000,
    });
    await mockBalance(page, {
      withdraw: true,
      items: [
        transferRecord(failed),
        transferRecord(received),
        transferRecord({ id: "a", counterpart: long }),
        // The same person again, and a 打赏: neither adds a name.
        transferRecord({ id: "b", counterpart: long }),
        transferRecord({
          id: "c",
          purpose: "tip",
          counterpart: { ...friend, userId: "500", username: "Tipped" },
        }),
      ],
    });
    await page.route("**/api/me/balance/transfers/*", (route) =>
      route.fulfill({
        json: {
          transfer: detail(
            route.request().url().endsWith(failed.id) ? failed : received,
          ),
        },
      }),
    );
    await page.route("**/api/me/balance/recipients?**", (route) => {
      const name = new URL(route.request().url()).searchParams.get("username");
      const user = [friend, long].find(({ username }) => username === name);
      return route.fulfill({
        json: { user: user ?? null, self: false, owner: false },
      });
    });
    await openApp(page, "/balance");
    const header = page.locator("header");
    await header.getByRole("button", { name: "转账", exact: true }).click();
    const dialog = page.getByRole("dialog", { name: "转账" });
    await expect(dialog.getByText("最近转过")).toBeVisible();
    await expect(dialog.getByRole("button", { name: /^填上 @/ })).toHaveCount(
      2,
    );
    await dialog
      .getByRole("button", { name: "填上 @lin_xia_de_feng_2026" })
      .click();
    await expect(dialog.getByText("数字 ID 300")).toBeVisible();
    await expect(dialog.getByText("最近转过")).toHaveCount(0);
    await expect(dialog.getByLabel("数量")).toBeFocused();
    await page.keyboard.press("Escape");
    await expect(dialog).toHaveCount(0);

    // All of it again, still to be confirmed.
    await page.getByRole("button", { name: /^转账到 Credit 账户/ }).click();
    await page.getByRole("button", { name: "再转一次" }).click();
    await expect(dialog.getByLabel("收款人")).toHaveValue("Friend");
    await expect(dialog.getByLabel("数量")).toHaveValue("2.50");
    await expect(dialog.getByLabel("备注")).toHaveValue("午饭钱");
    await expect(
      dialog.getByRole("button", { name: /对方的 Credit 账户/ }),
    ).toHaveAttribute("aria-pressed", "true");
    await dialog.getByRole("button", { name: "返回" }).click();
    await expect(dialog).toHaveCount(0);

    // The person alone.
    await page.getByRole("button", { name: /^收到转账/ }).click();
    await page.getByRole("button", { name: "转给对方" }).click();
    await expect(dialog.getByLabel("收款人")).toHaveValue("Giver");
    await expect(dialog.getByLabel("数量")).toHaveValue("");
    await dialog.getByRole("button", { name: "返回" }).click();
    await expect(dialog).toHaveCount(0);
    // Opened by itself, it is blank again.
    await header.getByRole("button", { name: "转账", exact: true }).click();
    await expect(dialog.getByLabel("收款人")).toHaveValue("");
  });

  test("收到的转账能退回，不用开通 PLUS：先填好能退的，越界说清楚；没收到结果再按一次还是同一笔；退完两笔互相点得到", async ({
    page,
  }) => {
    await mockSession(page, { ...viewer, balance: true });
    const received = transfer({
      id: "44444444-3333-4444-8555-666666666666",
      direction: "in",
      amountMinor: 5000,
      remark: "饭钱",
    });
    const returns: BalanceTransfer[] = [];
    const options = {
      invited: false,
      availableMinor: 1234,
      items: [transferRecord(received)],
    };
    await mockBalance(page, options);
    const ref = ({ id, amountMinor, createdAt }: BalanceTransfer) => ({
      id,
      amountMinor,
      createdAt,
    });
    const total = () =>
      returns.reduce((sum, { amountMinor }) => sum + amountMinor, 0);
    await page.route("**/api/me/balance/transfers/*", (route) => {
      const id = new URL(route.request().url()).pathname.split("/").at(-1);
      const made = returns.find((one) => one.id === id);
      return route.fulfill({
        json: {
          transfer: made
            ? detail(made, { original: ref(received) })
            : detail(received, {
                returned: returns.length
                  ? { totalMinor: total(), items: returns.map(ref) }
                  : null,
                returnableMinor: received.amountMinor - total(),
              }),
        },
      });
    });
    const sent: { requestId: string; amount: string; remark?: string }[] = [];
    await page.route(
      `**/api/me/balance/transfers/${received.id}/returns`,
      (route) => {
        sent.push(route.request().postDataJSON());
        if (sent.length === 1)
          return route.fulfill({ status: 502, body: "Bad Gateway" });
        const made = transfer({
          id: "55555555-3333-4444-8555-666666666666",
          amountMinor: 1000,
          remark: "多转了",
          returnOf: received.id,
          createdAt: Date.now(),
        });
        returns.push(made);
        options.availableMinor -= made.amountMinor;
        options.items.unshift(transferRecord(made));
        return route.fulfill({ json: { transfer: made } });
      },
    );
    await openApp(page, "/balance");
    // Nothing else of 转账 is theirs.
    await expect(
      page.locator("header").getByRole("button", { name: "转账", exact: true }),
    ).toHaveCount(0);
    await page.getByRole("button", { name: /^收到转账 @Friend/ }).click();
    const original = page.getByRole("dialog", {
      name: "收到转账",
      exact: true,
    });
    await expect(
      original.getByRole("button", { name: "转给对方" }),
    ).toHaveCount(0);
    await original.getByRole("button", { name: "退回", exact: true }).click();
    const dialog = page.getByRole("dialog", { name: "退回转账" });
    await expect(dialog.getByText("新朋友 @Friend")).toBeVisible();
    // 可用 is less than what is left of it.
    const amount = dialog.getByLabel("数量");
    await expect(amount).toHaveValue("12.34");
    await expect(
      dialog.getByText("还能退 50.00 🐟，可用 12.34 🐟"),
    ).toBeVisible();
    const confirm = dialog.getByRole("button", { name: /^退回/ });
    await expect(confirm).toHaveText("退回 12.34 🐟");
    // Over both, the lower one is said: 50.00 would be refused as well.
    for (const over of ["50.01", "12.35"]) {
      await amount.fill(over);
      await expect(dialog.getByText("可用只有 12.34 🐟。")).toBeVisible();
      await expect(dialog.getByText("最多还能退")).toHaveCount(0);
      await expect(confirm).toHaveAttribute("aria-disabled", "true");
    }
    await dialog.getByRole("button", { name: "全部" }).click();
    await expect(amount).toHaveValue("12.34");
    await amount.fill("10");
    await dialog.getByLabel("备注").fill("多转了");
    await confirm.click();
    const unsure =
      "没有收到结果，这笔可能已经退回给对方了。再点一次“退回”就知道结果，不会重复退。";
    await expect(dialog.getByText(unsure)).toBeVisible();
    // Closed and opened again, it is still the one to ask about.
    await dialog.getByRole("button", { name: "返回" }).click();
    await expect(dialog).toHaveCount(0);
    await original.getByRole("button", { name: "退回", exact: true }).click();
    await expect(amount).toHaveValue("10");
    await expect(dialog.getByLabel("备注")).toHaveValue("多转了");
    await expect(dialog.getByText(unsure)).toBeVisible();
    await confirm.click();
    await expect(dialog.getByText("已退回给 @Friend 10.00 🐟。")).toBeVisible();
    expect(sent).toHaveLength(2);
    expect(sent[1]).toEqual(sent[0]);
    expect(sent[0]).toMatchObject({ amount: "10", remark: "多转了" });
    await dialog.getByRole("button", { name: "关闭" }).click();
    await expect(dialog).toHaveCount(0);

    // The 转账 says what went back, and the way to it: in the same place.
    await original.getByRole("link", { name: /^10\.00 🐟/ }).click();
    const back = page.getByRole("dialog", { name: "退回转账" });
    await expect(back.getByText("退给")).toBeVisible();
    await expect(back.getByText("从哪转")).toHaveCount(0);
    await expect(
      back.getByRole("button", { name: "退回", exact: true }),
    ).toHaveCount(0);
    await expect(back).toBeFocused();
    expect(new URL(page.url()).searchParams.get("transfer")).toBe(
      returns[0]?.id,
    );
    await back.getByRole("link", { name: /50\.00 🐟/ }).click();
    await expect(original).toBeVisible();
    // What is left is what the next one starts at.
    await original.getByRole("button", { name: "退回", exact: true }).click();
    await expect(amount).toHaveValue("2.34");
    await expect(
      dialog.getByText("还能退 40.00 🐟，可用 2.34 🐟"),
    ).toBeVisible();
    await dialog.getByRole("button", { name: "返回" }).click();
    await expect(dialog).toHaveCount(0);
    // One step of the browser's history, however many were looked at.
    await page.goBack();
    await expect(original).toHaveCount(0);
    await expectPath(page, "/balance");
    await expect(
      page.getByRole("button", { name: /^退回转账 @Friend/ }),
    ).toBeVisible();
  });

  test("全部退回了、或者转账关着：不给退回；对方退回来的写着退的是哪一笔，退给过的人不算最近转过", async ({
    page,
  }) => {
    await mockSession(page, { ...viewer, balance: true, balancePlus: true });
    const received = transfer({
      id: "44444444-3333-4444-8555-666666666666",
      direction: "in",
    });
    const mine = transfer({ id: "66666666-3333-4444-8555-666666666666" });
    const sentBack = transfer({
      id: "55555555-3333-4444-8555-666666666666",
      returnOf: received.id,
    });
    const cameBack = transfer({
      id: "77777777-3333-4444-8555-666666666666",
      direction: "in",
      returnOf: mine.id,
    });
    const options = {
      transferEnabled: true,
      items: [transferRecord(sentBack), transferRecord(cameBack)],
    };
    await mockBalance(page, options);
    const left = { minor: 0 };
    await page.route("**/api/me/balance/transfers/*", (route) => {
      const id = new URL(route.request().url()).pathname.split("/").at(-1);
      return route.fulfill({
        json: {
          transfer:
            id === cameBack.id
              ? detail(cameBack, { original: mine })
              : detail(received, {
                  returned: {
                    totalMinor: 1000,
                    items: [
                      sentBack,
                      { ...sentBack, id: "second", amountMinor: 300 },
                    ],
                  },
                  returnableMinor: left.minor,
                }),
        },
      });
    });
    await openApp(page, `/balance?transfer=${received.id}`);
    const original = page.getByRole("dialog", { name: "收到转账" });
    await expect(original.getByText("一共 10.00 🐟，分 2 次")).toBeVisible();
    const giveBack = original.getByRole("button", {
      name: "退回",
      exact: true,
    });
    await expect(giveBack).toHaveCount(0);
    // Something is left: there it is, unless 转账 is off.
    left.minor = 700;
    await openApp(page, `/balance?transfer=${received.id}`);
    await expect(giveBack).toBeVisible();
    options.transferEnabled = false;
    await openApp(page, `/balance?transfer=${received.id}`);
    await expect(original.getByText("分 2 次")).toBeVisible();
    await expect(page.getByText("转账暂停")).toHaveCount(1);
    await expect(giveBack).toHaveCount(0);
    options.transferEnabled = true;

    await openApp(page, "/balance?filter=transfer");
    await page.getByRole("button", { name: /^收到退回的转账 @Friend/ }).click();
    const back = page.getByRole("dialog", { name: "收到退回的转账" });
    await expect(back.getByText("退的是")).toBeVisible();
    await expect(back.getByRole("link")).toHaveAttribute(
      "href",
      `/balance?transfer=${mine.id}`,
    );
    await back.getByRole("button", { name: "关闭" }).click();
    await expect(back).toHaveCount(0);
    await page
      .locator("header")
      .getByRole("button", { name: "转账", exact: true })
      .click();
    const dialog = page.getByRole("dialog", { name: "转账" });
    await expect(dialog.getByLabel("收款人")).toBeVisible();
    await expect(dialog.getByText("最近转过")).toHaveCount(0);
  });

  test("一千以上的转账也能退回：先填好的和贴进来的数，发出去都不带分隔", async ({
    page,
  }) => {
    await mockSession(page, { ...viewer, balance: true });
    const received = transfer({
      id: "44444444-3333-4444-8555-777777777777",
      direction: "in",
      amountMinor: 123_450,
    });
    await mockBalance(page, {
      invited: false,
      availableMinor: 500_000,
      transferEnabled: true,
      items: [transferRecord(received)],
    });
    await page.route("**/api/me/balance/transfers/*", (route) =>
      route.fulfill({
        json: { transfer: detail(received, { returnableMinor: 123_450 }) },
      }),
    );
    const sent: string[] = [];
    await page.route(
      `**/api/me/balance/transfers/${received.id}/returns`,
      (route) => {
        sent.push(route.request().postDataJSON().amount);
        return route.abort();
      },
    );
    await openApp(page, `/balance?transfer=${received.id}`);
    await page
      .getByRole("dialog", { name: "收到转账" })
      .getByRole("button", { name: "退回", exact: true })
      .click();
    const dialog = page.getByRole("dialog", { name: "退回转账" });
    await expect(dialog.getByLabel("数量")).toHaveValue("1234.50");
    await dialog.getByRole("button", { name: "退回 1,234.50 🐟" }).click();
    await expect.poll(() => sent).toEqual(["1234.50"]);
    await dialog.getByLabel("数量").fill("1,200");
    await dialog.getByRole("button", { name: "退回 1,200.00 🐟" }).click();
    await expect.poll(() => sent).toEqual(["1234.50", "1200"]);
  });

  test("退回开着时转账被关掉：弹窗留着，写明转账暂时关闭；可用不到 0 时说没有可以退的🐟；次数用完时写明；接口退回旧版时照样能看", async ({
    page,
  }) => {
    await mockSession(page, { ...viewer, balance: true });
    const received = transfer({
      id: "44444444-3333-4444-8555-666666666666",
      direction: "in",
    });
    const options = {
      invited: false,
      availableMinor: 5000,
      transferEnabled: true,
      items: [transferRecord(received)],
    };
    await mockBalance(page, options);
    let shown: unknown = detail(received, { returnableMinor: 1000 });
    await page.route("**/api/me/balance/transfers/*", (route) =>
      route.fulfill({ json: { transfer: shown } }),
    );
    await page.route(
      `**/api/me/balance/transfers/${received.id}/returns`,
      (route) => {
        options.transferEnabled = false;
        return route.fulfill({
          status: 403,
          json: {
            error: { code: "TRANSFER_DISABLED", message: "转账暂时关闭" },
          },
        });
      },
    );
    await openApp(page, `/balance?transfer=${received.id}`);
    const original = page.getByRole("dialog", { name: "收到转账" });
    const giveBack = original.getByRole("button", {
      name: "退回",
      exact: true,
    });
    await giveBack.click();
    const dialog = page.getByRole("dialog", { name: "退回转账" });
    await dialog.getByLabel("数量").fill("10.01");
    await expect(dialog.getByText("最多还能退 10.00 🐟。")).toBeVisible();
    await dialog.getByRole("button", { name: "全部" }).click();
    await dialog.getByRole("button", { name: "退回 10.00 🐟" }).click();
    await expect(giveBack).toHaveCount(0);
    await expect(dialog.getByRole("alert")).toHaveText("转账暂时关闭");
    await dialog.getByRole("button", { name: "返回" }).click();
    await expect(dialog).toHaveCount(0);

    options.transferEnabled = true;
    options.availableMinor = -500;
    await openApp(page, `/balance?transfer=${received.id}`);
    await giveBack.click();
    await expect(
      dialog.getByText("可用 −5.00 🐟，现在没有可以退的🐟"),
    ).toBeVisible();
    await expect(dialog.getByText("还能退")).toHaveCount(0);
    await expect(dialog.getByRole("button", { name: "全部" })).toHaveCount(0);
    await expect(dialog.getByRole("button", { name: /^退回/ })).toHaveAttribute(
      "aria-disabled",
      "true",
    );

    // In as many parts as it may be, and not all of it: why it is no more.
    const parts = Array.from(
      { length: BALANCE_LIMITS.returnsPerTransfer },
      (_, index) => ({
        id: `part-${index}`,
        amountMinor: 1,
        createdAt: Date.now() - index * 60_000,
      }),
    );
    shown = detail(received, {
      returned: { totalMinor: parts.length, items: parts },
    });
    await openApp(page, `/balance?transfer=${received.id}`);
    await expect(
      original.getByText("一笔转账最多分 20 次退回，这笔不能再退了。"),
    ).toBeVisible();
    await expect(giveBack).toHaveCount(0);

    // An API rolled back to before it: the 转账 reads as it did.
    shown = { ...received, returnOf: undefined, tip: null };
    await openApp(page, `/balance?transfer=${received.id}`);
    await expect(original.getByText("新朋友 @Friend")).toBeVisible();
    await expect(giveBack).toHaveCount(0);
  });

  test("转出：只填🐟，说明 Credit 站可能收分发费，越界说是哪一头，申请后跟着它发出去", async ({
    page,
  }) => {
    await mockSession(page, { ...viewer, balance: true });
    await mockBalance(page, { withdraw: true });
    const asked: unknown[] = [];
    await page.route("**/api/me/balance/withdrawals", (route) => {
      asked.push(route.request().postDataJSON());
      return route.fulfill({ json: { withdrawal: withdrawal() } });
    });
    // Behind others for a while, payments paused, then the queue moves it:
    // held by the daily limit, then 已发放.
    let reads = 0;
    await page.route(
      `**/api/me/balance/withdrawals/${withdrawalId}`,
      (route) => {
        reads += 1;
        return route.fulfill({
          json: {
            withdrawal:
              [
                withdrawal({ createdAt: Date.now() - 120_000 }),
                withdrawal({ wait: "paused" }),
                withdrawal({
                  wait: "quota",
                  resumeAt: Date.now() + 3_600_000,
                }),
              ][reads - 1] ??
              withdrawal({
                status: "sent",
                wait: null,
                sentAt: Date.now(),
                externalOrderId: "credit_9",
              }),
          },
        });
      },
    );
    await openApp(page, "/balance");
    await page
      .locator("header")
      .getByRole("button", { name: "转出", exact: true })
      .click();
    const dialog = page.getByRole("dialog", { name: "转出🐟额" });
    await expect(
      dialog.getByText(`@${viewer.username}`, { exact: false }),
    ).toBeVisible();
    // One box, in 🐟: what arrives is Credit's to say, after its 分发费.
    await expect(dialog.getByText(/Credit 站可能会收取分发费/)).toBeVisible();
    await expect(dialog.getByLabel("预计到账")).toHaveCount(0);
    await dialog.getByLabel("转出数量").fill("10");
    // 可用 is 12.34: more is refused, and so is less than 1.
    await expect(dialog.getByText(/一笔转出|可用只有/)).toHaveCount(0);
    await dialog.getByLabel("转出数量").fill("20");
    await expect(dialog.getByText("可用只有 12.34 🐟。")).toBeVisible();
    await expect(
      dialog.getByRole("button", { name: "转出", exact: true }),
    ).toHaveAttribute("aria-disabled", "true");
    await dialog.getByLabel("转出数量").fill("0.5");
    await expect(dialog.getByText("一笔转出至少 1.00 🐟。")).toBeVisible();
    await dialog.getByLabel("转出数量").fill("10");
    await dialog.getByRole("button", { name: "转出", exact: true }).click();

    await expectPath(page, `/balance/out/${withdrawalId}`);
    await expect(
      page.getByText("排队的时间比平时长，轮到后会自动发出。").first(),
    ).toBeVisible();
    await expect(
      page.getByText("本站暂停了付款，恢复后会自动继续发。").first(),
    ).toBeVisible({ timeout: 10_000 });
    await expect(
      page.getByText(/本站今天能发出的额度用完了/).first(),
    ).toBeVisible({
      timeout: 10_000,
    });
    await expect(page.getByText("已发放", { exact: true }).first()).toBeVisible(
      { timeout: 10_000 },
    );
    await expect(
      page.getByText(`已发到你的 Credit 账户 @${viewer.username}。`),
    ).toBeVisible();
    await expect(page.getByText("credit_9")).toBeVisible();
    expect(asked).toEqual([
      expect.objectContaining({
        settingsVersion: 3,
        by: "debit",
        amount: "10",
      }),
    ]);
  });

  // A requestId is the server's only guard against doing it twice
  // (balance-design §9.2): a new one only after a definite answer
  // (sweep 2026-11-21 E1).
  test("转出：被拒绝后换一个新请求；没收到结果时说清楚，再按一次还是同一个，页面重新读取", async ({
    page,
  }) => {
    await mockSession(page, { ...viewer, balance: true });
    await mockBalance(page, { withdraw: true });
    // The page's reads (its figures and 明细), counted, then as mocked.
    let reads = 0;
    await page.route("**/api/me/balance?**", (route) => {
      reads += 1;
      return route.fallback();
    });
    const asked: { requestId: string }[] = [];
    await page.route("**/api/me/balance/withdrawals", (route) => {
      asked.push(route.request().postDataJSON());
      // Turned down: a rate changed meanwhile.
      if (asked.length === 1)
        return route.fulfill({
          status: 409,
          json: {
            error: {
              code: "BALANCE_SETTINGS_CHANGED",
              message: "分发费率或上限刚刚改了，请看一下新的数量再确认。",
            },
          },
        });
      // The answer lost on the way, then a gateway's error: it may be done.
      if (asked.length === 2) return route.abort("failed");
      if (asked.length === 3)
        return route.fulfill({ status: 502, body: "Bad Gateway" });
      return route.fulfill({ json: { withdrawal: withdrawal() } });
    });
    await page.route(`**/api/me/balance/withdrawals/${withdrawalId}`, (route) =>
      route.fulfill({ json: { withdrawal: withdrawal() } }),
    );
    await openApp(page, "/balance");
    await page
      .locator("header")
      .getByRole("button", { name: "转出", exact: true })
      .click();
    const dialog = page.getByRole("dialog", { name: "转出🐟额" });
    // Named 转出 only while it is not on its way (正在申请…).
    const send = dialog.getByRole("button", { name: "转出", exact: true });
    await dialog.getByLabel("转出数量").fill("10");
    const before = reads;
    await send.click();
    await expect(
      dialog.getByText("分发费率或上限刚刚改了，请看一下新的数量再确认。"),
    ).toBeVisible();
    // Read again, so the next try goes with the new rate.
    await expect.poll(() => reads).toBeGreaterThan(before);
    await send.click();
    const unsure =
      "没有收到结果，这笔转出可能已经申请好了。再点一次“转出”就知道结果，不会重复转出。";
    await expect(dialog.getByText(unsure)).toBeVisible();
    await send.click();
    await expect.poll(() => asked.length).toBe(3);
    await expect(dialog.getByText(unsure)).toBeVisible();
    await send.click();
    await expectPath(page, `/balance/out/${withdrawalId}`);
    const ids = asked.map(({ requestId }) => requestId);
    expect(ids).toHaveLength(4);
    expect(ids[1]).not.toBe(ids[0]);
    expect(ids.slice(2)).toEqual([ids[1], ids[1]]);
  });

  test("转账：找到人才能转，选到哪，确认后说转给了谁；发到 Credit 有它的限制", async ({
    page,
  }) => {
    const felt = await recordHaptics(page);
    await mockSession(page, { ...viewer, balance: true, balancePlus: true });
    await mockBalance(page, { withdraw: true });
    await page.route("**/api/me/balance/recipients?**", (route) => {
      const username = new URL(route.request().url()).searchParams.get(
        "username",
      );
      return route.fulfill({
        json:
          username === "friend"
            ? {
                user: {
                  userId: "12345",
                  username: "Friend",
                  displayName: "新朋友",
                  avatarUrl: null,
                },
                self: false,
                owner: false,
              }
            : username === "lafish"
              ? {
                  user: {
                    userId: "1",
                    username: "lafish",
                    displayName: "站长",
                    avatarUrl: null,
                  },
                  self: false,
                  owner: true,
                }
              : { user: null, self: false, owner: false },
      });
    });
    const sent: Record<string, unknown>[] = [];
    await page.route("**/api/me/balance/transfers", (route) => {
      const body = route.request().postDataJSON() as Record<string, unknown>;
      sent.push(body);
      return route.fulfill({
        json: {
          transfer: {
            id: "77777777-8888-4999-8aaa-bbbbbbbbbbbb",
            direction: "out",
            destination: body.destination,
            amountMinor: 250,
            remark: body.remark ?? null,
            counterpart: {
              userId: "12345",
              username: "Friend",
              displayName: "新朋友",
              avatarUrl: null,
            },
            apiKeyName: null,
            outTransferNo: null,
            status: "sent",
            withdrawal: null,
            createdAt: Date.now(),
          },
        },
      });
    });
    await openApp(page, "/balance");
    await page
      .locator("header")
      .getByRole("button", { name: "转账", exact: true })
      .click();
    const dialog = page.getByRole("dialog", { name: "转账" });
    const name = dialog.getByLabel("收款人");
    await name.fill("stranger");
    await expect(
      dialog.getByText("这个人还没来过本站，来过才能收🐟。"),
    ).toBeVisible();
    await name.fill("lafish");
    await expect(
      dialog.getByText(
        "不能发到 Credit：站长的 Credit 账户收不了本站发出的 LDC",
      ),
    ).toBeVisible();
    await name.fill("@friend");
    await expect(dialog.getByText("新朋友 @Friend")).toBeVisible();
    await expect(dialog.getByText("数字 ID 12345")).toBeVisible();
    await dialog.getByRole("button", { name: /对方的 Credit 账户/ }).click();
    await dialog.getByLabel("数量").fill("0.5");
    await expect(dialog.getByText("发到 Credit 至少 1.00 🐟。")).toBeVisible();
    await dialog.getByRole("button", { name: /对方的🐟额/ }).click();
    await dialog.getByLabel("数量").fill("20");
    await expect(dialog.getByText("可用只有 12.34 🐟。")).toBeVisible();
    await dialog.getByLabel("数量").fill("2.5");
    await dialog.getByLabel("备注").fill("午饭钱");
    await dialog.getByRole("button", { name: "转账", exact: true }).click();
    const confirm = page.getByRole("dialog", {
      name: "转给 @Friend 2.50 🐟？",
    });
    await expect(confirm.getByText("转出去不能撤回。")).toBeVisible();
    await confirm.getByRole("button", { name: "确认转账" }).click();
    await expect(dialog.getByText("已转给 @Friend 2.50 🐟。")).toBeVisible();
    // 震动反馈: the press a light touch, the answer a success.
    expect((await felt()).slice(-2)).toEqual([haptics.light, haptics.success]);
    expect(sent).toEqual([
      expect.objectContaining({
        toUserId: "12345",
        toUsername: "Friend",
        destination: "balance",
        amount: "2.5",
        remark: "午饭钱",
      }),
    ]);
  });

  test("转账：没收到结果时说清楚，再按一次还是同一个请求，读到的可用变少也不拦着，不会转两次", async ({
    page,
  }) => {
    await mockSession(page, { ...viewer, balance: true, balancePlus: true });
    await mockBalance(page, { withdraw: true });
    await page.route("**/api/me/balance/recipients?**", (route) =>
      route.fulfill({
        json: {
          user: {
            userId: "12345",
            username: "Friend",
            displayName: "新朋友",
            avatarUrl: null,
          },
          self: false,
          owner: false,
        },
      }),
    );
    const sent: { requestId: string }[] = [];
    await page.route("**/api/me/balance/transfers", (route) => {
      sent.push(route.request().postDataJSON());
      // The answer lost on the way, then the server's unexpected error.
      if (sent.length === 1) return route.abort("failed");
      if (sent.length === 2)
        return route.fulfill({
          status: 500,
          json: {
            error: {
              code: "INTERNAL_SERVER_ERROR",
              message: "Unexpected API error",
            },
          },
        });
      return route.fulfill({
        json: {
          transfer: {
            id: "77777777-8888-4999-8aaa-bbbbbbbbbbbb",
            direction: "out",
            destination: "balance",
            amountMinor: 1200,
            remark: null,
            counterpart: {
              userId: "12345",
              username: "Friend",
              displayName: "新朋友",
              avatarUrl: null,
            },
            apiKeyName: null,
            outTransferNo: null,
            status: "sent",
            withdrawal: null,
            createdAt: Date.now(),
          },
        },
      });
    });
    await openApp(page, "/balance");
    await page
      .locator("header")
      .getByRole("button", { name: "转账", exact: true })
      .click();
    const dialog = page.getByRole("dialog", { name: "转账" });
    await dialog.getByLabel("收款人").fill("friend");
    await expect(dialog.getByText("新朋友 @Friend")).toBeVisible();
    await dialog.getByLabel("数量").fill("12");
    await dialog.getByRole("button", { name: "转账", exact: true }).click();
    const confirm = page.getByRole("dialog", {
      name: "转给 @Friend 12.00 🐟？",
    });
    // It went through, only its answer was lost: read again, 可用 is less.
    await mockBalance(page, { withdraw: true, availableMinor: 34 });
    // Named 确认转账 only while it is not on its way (正在转账…).
    const again = confirm.getByRole("button", { name: "确认转账" });
    await again.click();
    const unsure =
      "没有收到结果，这笔可能已经转给对方了。再点一次“确认转账”就知道结果，不会重复转。";
    await expect(confirm.getByText(unsure)).toBeVisible();
    await expect(dialog.getByText("可用 0.34 🐟").first()).toBeAttached();
    await again.click();
    await expect.poll(() => sent.length).toBe(2);
    await expect(confirm.getByText(unsure)).toBeVisible();
    await again.click();
    await expect(dialog.getByText("已转给 @Friend 12.00 🐟。")).toBeVisible();
    expect(sent).toHaveLength(3);
    expect(new Set(sent.map(({ requestId }) => requestId)).size).toBe(1);
  });

  // Closing the dialog after an unknown outcome no longer forgets the
  // request: opened again, the same ask is back and said to be unknown,
  // and goes as the very same request (sweep 2026-11-21 E1, the gap left
  // at close).
  test("转出：没收到结果后关掉再打开，还是那一笔并说清楚，再按一次是同一个请求", async ({
    page,
  }) => {
    await mockSession(page, { ...viewer, balance: true });
    await mockBalance(page, { withdraw: true });
    const asked: { requestId: string }[] = [];
    await page.route("**/api/me/balance/withdrawals", (route) => {
      asked.push(route.request().postDataJSON());
      if (asked.length === 1)
        return route.fulfill({ status: 502, body: "Bad Gateway" });
      return route.fulfill({ json: { withdrawal: withdrawal() } });
    });
    await page.route(`**/api/me/balance/withdrawals/${withdrawalId}`, (route) =>
      route.fulfill({ json: { withdrawal: withdrawal() } }),
    );
    await openApp(page, "/balance");
    const opener = page
      .locator("header")
      .getByRole("button", { name: "转出", exact: true });
    await opener.click();
    const dialog = page.getByRole("dialog", { name: "转出🐟额" });
    const amount = dialog.getByLabel("转出数量");
    const send = dialog.getByRole("button", { name: "转出", exact: true });
    await amount.fill("10");
    await send.click();
    const unsure =
      "没有收到结果，这笔转出可能已经申请好了。再点一次“转出”就知道结果，不会重复转出。";
    await expect(dialog.getByText(unsure)).toBeVisible();
    await dialog.getByRole("button", { name: "返回" }).click();
    await expect(dialog).toBeHidden();
    await opener.click();
    await expect(amount).toHaveValue("10");
    await expect(dialog.getByText(unsure)).toBeVisible();
    // Another amount is another ask; back to the same one, it is said again.
    await amount.fill("11");
    await expect(dialog.getByText(unsure)).toBeHidden();
    await amount.fill("10");
    await expect(dialog.getByText(unsure)).toBeVisible();
    await send.click();
    await expectPath(page, `/balance/out/${withdrawalId}`);
    expect(asked).toHaveLength(2);
    expect(new Set(asked.map(({ requestId }) => requestId)).size).toBe(1);
  });

  test("转入：没收到结果后关掉再打开，还是那一笔并说清楚，再按一次是同一个订单", async ({
    page,
  }) => {
    await mockSession(page, { ...viewer, balance: true });
    await mockBalance(page);
    const asked: { requestId: string; by: string; amount: string }[] = [];
    await page.route("**/api/me/balance/topups", (route) => {
      asked.push(route.request().postDataJSON());
      if (asked.length === 1)
        return route.fulfill({ status: 503, body: "Service Unavailable" });
      return route.fulfill({ json: { topup: topup(), cashierUrl: null } });
    });
    await openApp(page, "/balance");
    const opener = page
      .locator("header")
      .getByRole("button", { name: "转入", exact: true });
    await opener.click();
    const dialog = page.getByRole("dialog", { name: "转入🐟额" });
    const send = dialog.getByRole("button", { name: "去 Credit 站确认" });
    await dialog.getByLabel("Credit 扣除").fill("100");
    await send.click();
    const unsure =
      "没有收到结果，这笔转入可能已经下单。再点一次“去 Credit 站确认”，会接着用这一笔，不会重复下单。";
    await expect(dialog.getByText(unsure)).toBeVisible();
    await dialog.getByRole("button", { name: "返回" }).click();
    await expect(dialog).toBeHidden();
    await opener.click();
    // The box it was asked by, as typed; the other worked out again.
    await expect(dialog.getByLabel("Credit 扣除")).toHaveValue("100");
    await expect(dialog.getByLabel("到账")).toHaveValue("88.00");
    await expect(dialog.getByText(unsure)).toBeVisible();
    await send.click();
    await expectPath(page, `/balance/${topupId}`);
    expect(asked).toHaveLength(2);
    expect(asked[1]).toEqual(asked[0]);
    expect(asked[0]).toEqual(
      expect.objectContaining({ by: "debit", amount: "100" }),
    );
  });

  test("转账：没收到结果后关掉再打开，还是那一笔并说清楚，再确认是同一个请求，不会转两次", async ({
    page,
  }) => {
    await mockSession(page, { ...viewer, balance: true, balancePlus: true });
    await mockBalance(page, { withdraw: true });
    await page.route("**/api/me/balance/recipients?**", (route) =>
      route.fulfill({
        json: {
          user: {
            userId: "12345",
            username: "Friend",
            displayName: "新朋友",
            avatarUrl: null,
          },
          self: false,
          owner: false,
        },
      }),
    );
    const sent: { requestId: string }[] = [];
    await page.route("**/api/me/balance/transfers", (route) => {
      sent.push(route.request().postDataJSON());
      if (sent.length === 1)
        return route.fulfill({
          status: 500,
          json: {
            error: {
              code: "INTERNAL_SERVER_ERROR",
              message: "Unexpected API error",
            },
          },
        });
      return route.fulfill({
        json: {
          transfer: {
            id: "77777777-8888-4999-8aaa-bbbbbbbbbbbb",
            direction: "out",
            destination: "balance",
            amountMinor: 1200,
            remark: "午饭钱",
            counterpart: {
              userId: "12345",
              username: "Friend",
              displayName: "新朋友",
              avatarUrl: null,
            },
            apiKeyName: null,
            outTransferNo: null,
            status: "sent",
            withdrawal: null,
            createdAt: Date.now(),
          },
        },
      });
    });
    await openApp(page, "/balance");
    const opener = page
      .locator("header")
      .getByRole("button", { name: "转账", exact: true });
    await opener.click();
    const dialog = page.getByRole("dialog", { name: "转账" });
    await dialog.getByLabel("收款人").fill("friend");
    await expect(dialog.getByText("新朋友 @Friend")).toBeVisible();
    await dialog.getByLabel("数量").fill("12");
    await dialog.getByLabel("备注").fill("午饭钱");
    await dialog.getByRole("button", { name: "转账", exact: true }).click();
    const confirm = page.getByRole("dialog", {
      name: "转给 @Friend 12.00 🐟？",
    });
    await confirm.getByRole("button", { name: "确认转账" }).click();
    const unsure =
      "没有收到结果，这笔可能已经转给对方了。再点一次“确认转账”就知道结果，不会重复转。";
    await expect(confirm.getByText(unsure)).toBeVisible();
    await confirm.getByRole("button", { name: "返回" }).click();
    await expect(confirm).toBeHidden();
    await dialog.getByRole("button", { name: "返回" }).click();
    await expect(dialog).toBeHidden();
    await opener.click();
    await expect(dialog.getByLabel("收款人")).toHaveValue("Friend");
    await expect(dialog.getByLabel("数量")).toHaveValue("12");
    await expect(dialog.getByLabel("备注")).toHaveValue("午饭钱");
    // The form's own button is 转账: 确认转账 comes after it.
    await expect(
      dialog.getByText(
        "没有收到结果，这笔可能已经转给对方了。点“转账”再确认一次就知道结果，不会重复转。",
      ),
    ).toBeVisible();
    await dialog.getByRole("button", { name: "转账", exact: true }).click();
    await confirm.getByRole("button", { name: "确认转账" }).click();
    await expect(dialog.getByText("已转给 @Friend 12.00 🐟。")).toBeVisible();
    expect(sent).toHaveLength(2);
    expect(new Set(sent.map(({ requestId }) => requestId)).size).toBe(1);
  });

  test("转账走对方的收银台：没收到结果后关掉再打开，还是那一笔，再去 Credit 站确认是同一个订单", async ({
    page,
  }) => {
    await mockSession(page, { ...viewer, balance: true, balancePlus: true });
    await mockBalance(page, { withdraw: true });
    const friend = {
      userId: "12345",
      username: "Friend",
      displayName: "新朋友",
      avatarUrl: null,
    };
    await page.route("**/api/me/balance/recipients?**", (route) =>
      route.fulfill({
        json: { user: friend, self: false, owner: false, checkoutBlock: null },
      }),
    );
    const sent: { requestId: string }[] = [];
    await page.route("**/api/me/balance/checkouts", (route) => {
      sent.push(route.request().postDataJSON());
      if (sent.length === 1)
        return route.fulfill({ status: 502, body: "Bad Gateway" });
      return route.fulfill({
        json: {
          checkout: {
            id: "99999999-8888-4777-8666-555555555555",
            direction: "out",
            counterpart: friend,
            amountMinor: 10_000,
            remark: null,
            status: "pending",
            mismatch: false,
            businessNo: "hb.lafi.sh_tr_0123456789abcdef0123456789abcdef",
            externalOrderId: null,
            createdAt: Date.now(),
            payableUntil: Date.now() + 600_000,
            paidAt: null,
            lastCheckedAt: null,
          },
          cashierUrl: "https://credit.linux.do/paying?order_no=sealed-1",
        },
      });
    });
    await page.route("https://credit.linux.do/**", (route) =>
      route.fulfill({
        contentType: "text/html",
        body: "<p>Credit 站收银台</p>",
      }),
    );
    await openApp(page, "/balance");
    const opener = page
      .locator("header")
      .getByRole("button", { name: "转账", exact: true });
    await opener.click();
    const dialog = page.getByRole("dialog", { name: "转账" });
    const checkoutCard = dialog.getByRole("button", { name: /对方的收银台/ });
    await dialog.getByLabel("收款人").fill("friend");
    await expect(checkoutCard).toContainText("在 Credit 站付 LDC");
    await checkoutCard.click();
    await dialog.getByLabel("付多少").fill("100");
    const send = dialog.getByRole("button", { name: "去 Credit 站确认" });
    await send.click();
    const unsure =
      "没有收到结果，这笔付款可能已经下单。再点一次“去 Credit 站确认”，会接着用这一笔，不会重复下单。";
    await expect(dialog.getByText(unsure)).toBeVisible();
    await dialog.getByRole("button", { name: "返回" }).click();
    await expect(dialog).toBeHidden();
    await opener.click();
    // Back on 对方的收银台, with what it was asked for.
    await expect(dialog.getByLabel("付多少")).toHaveValue("100");
    await expect(dialog.getByText(unsure)).toBeVisible();
    await send.click();
    await page.waitForURL(/credit\.linux\.do\/paying/);
    expect(sent).toHaveLength(2);
    expect(new Set(sent.map(({ requestId }) => requestId)).size).toBe(1);
  });

  test("转账走对方的收银台：对方有可用的商户才能选，只填付多少，列出各等级实收，直接去 Credit 站确认", async ({
    page,
  }) => {
    await mockSession(page, { ...viewer, balance: true, balancePlus: true });
    await mockBalance(page, { withdraw: true });
    const person = (username: string, userId: string) => ({
      userId,
      username,
      displayName: `${username}昵称`,
      avatarUrl: null,
    });
    await page.route("**/api/me/balance/recipients?**", (route) => {
      const username = new URL(route.request().url()).searchParams.get(
        "username",
      );
      return route.fulfill({
        json:
          username === "friend"
            ? {
                user: person("Friend", "12345"),
                self: false,
                owner: false,
                checkoutBlock: null,
              }
            : {
                user: person("Plain", "54321"),
                self: false,
                owner: false,
                checkoutBlock: "no_merchant",
              },
      });
    });
    const sent: Record<string, unknown>[] = [];
    await page.route("**/api/me/balance/checkouts", (route) => {
      sent.push(route.request().postDataJSON() as Record<string, unknown>);
      return route.fulfill({
        json: {
          checkout: {
            id: "99999999-8888-4777-8666-555555555555",
            direction: "out",
            counterpart: person("Friend", "12345"),
            amountMinor: 10_000,
            remark: "饭钱",
            status: "pending",
            mismatch: false,
            businessNo: "hb.lafi.sh_tr_0123456789abcdef0123456789abcdef",
            externalOrderId: null,
            createdAt: Date.now(),
            payableUntil: Date.now() + 600_000,
            paidAt: null,
            lastCheckedAt: null,
          },
          cashierUrl: "https://credit.linux.do/paying?order_no=sealed-1",
        },
      });
    });
    await page.route("https://credit.linux.do/**", (route) =>
      route.fulfill({
        contentType: "text/html",
        body: "<p>Credit 站收银台</p>",
      }),
    );
    await openApp(page, "/balance");
    await page
      .locator("header")
      .getByRole("button", { name: "转账", exact: true })
      .click();
    const dialog = page.getByRole("dialog", { name: "转账" });
    const checkoutCard = dialog.getByRole("button", { name: /对方的收银台/ });
    await dialog.getByLabel("收款人").fill("plain");
    await expect(checkoutCard).toContainText("对方还没有配置 LDC 商户");
    await expect(checkoutCard).toBeDisabled();
    await dialog.getByLabel("收款人").fill("friend");
    await expect(checkoutCard).toContainText("在 Credit 站付 LDC");
    await checkoutCard.click();
    // No 到哪: it goes into their LDC 商户.
    await expect(
      dialog.getByRole("button", { name: /对方的🐟额/ }),
    ).toHaveCount(0);
    const amount = dialog.getByLabel("付多少");
    await amount.fill("0.5");
    await expect(dialog.getByText("一笔至少 1.00 LDC。")).toBeVisible();
    await amount.fill("100");
    for (const line of [
      "Level 0（15%）85.00",
      "Level 1（12%）88.00",
      "Level 2（9%）91.00",
      "Level 3（5%）95.00 LDC",
    ])
      await expect(dialog.getByText(line, { exact: true })).toBeVisible();
    await expect(
      dialog.getByText("本站看不到对方的等级，付之前先和对方确认好。"),
    ).toBeVisible();
    await dialog.getByLabel("备注").fill("饭钱");
    await dialog.getByRole("button", { name: "去 Credit 站确认" }).click();
    await page.waitForURL(/credit\.linux\.do\/paying/);
    expect(sent).toEqual([
      expect.objectContaining({
        toUserId: "12345",
        toUsername: "Friend",
        amount: "100",
        remark: "饭钱",
      }),
    ]);
  });

  test("收银台付款页：写着付给谁、付了多少和对方各等级的实收", async ({
    page,
  }) => {
    await mockSession(page, { ...viewer, balance: true, balancePlus: true });
    const id = "99999999-8888-4777-8666-555555555555";
    await page.route(`**/api/me/balance/checkouts/${id}/check`, (route) =>
      route.fulfill({
        json: {
          checkout: {
            id,
            direction: "out",
            counterpart: {
              userId: "12345",
              username: "Friend",
              displayName: "新朋友",
              avatarUrl: null,
            },
            amountMinor: 10_000,
            remark: "饭钱",
            status: "paid",
            mismatch: false,
            businessNo: "hb.lafi.sh_tr_0123456789abcdef0123456789abcdef",
            externalOrderId: "credit_1",
            createdAt: Date.now() - 60_000,
            payableUntil: Date.now() + 540_000,
            paidAt: Date.now() - 30_000,
            lastCheckedAt: Date.now() - 30_000,
          },
        },
      }),
    );
    await openApp(page, `/balance/pay/${id}`);
    await expect(
      page.getByRole("heading", { name: "付给 @Friend 的收银台" }),
    ).toBeVisible();
    await expect(page.getByText("已付到 @Friend 的 LDC 商户。")).toBeVisible();
    await expect(page.getByText("100.00 LDC").first()).toBeVisible();
    await expect(page.getByText("Level 3（5%）95.00 LDC")).toBeVisible();
  });

  test("🐟额页上开放接口密钥只占一行，点了去 /balance/keys，返回行回来；没开通的人不能新建", async ({
    page,
  }) => {
    const { mockKeys, key } = apiKeys(page);
    await mockSession(page, { ...viewer, balance: true, balancePlus: true });
    await mockBalance(page);
    await mockKeys([
      key({ usedTodayMinor: 12_340 }),
      key({ id: "key-2", name: "旧网站", status: "revoked" }),
      key({ id: "key-3", name: "被停的", status: "admin_revoked" }),
    ]);
    // Matched before /balance/<编号>: no 转入 of that id is asked for.
    const topups: string[] = [];
    page.on("request", (request) => {
      if (request.url().includes("/topups/keys")) topups.push(request.url());
    });
    await openApp(page, "/balance");
    const entry = page.getByRole("link", { name: /^开放接口密钥/ });
    await expect(entry).toContainText(
      "1 个有效 · 今天已转 123.40 🐟 · 1 个由站长停用",
    );
    await expect(page.getByRole("button", { name: "新建" })).toHaveCount(0);
    await entry.click();
    await expectPath(page, "/balance/keys");
    await expect(
      page.getByRole("heading", { name: "开放接口密钥" }),
    ).toBeVisible();
    await expect(page.getByRole("button", { name: /我的小站/ })).toBeVisible();
    await expect(page.getByRole("button", { name: "新建" })).toBeVisible();
    await page.getByRole("link", { name: "‹ 🐟额", exact: true }).click();
    await expectPath(page, "/balance");
    expect(topups).toEqual([]);

    await mockSession(page, { ...viewer, balance: true, balancePlus: false });
    await mockKeys([]);
    await openApp(page, "/balance/keys");
    await expect(
      page.getByText("开通🐟额 PLUS 后才能新建密钥。"),
    ).toBeVisible();
    await expect(page.getByText("还没有密钥")).toBeVisible();
    await expect(page.getByRole("button", { name: "新建" })).toHaveCount(0);
  });

  test("Credit 站的回复对不上：转入写核对中、先不要再付，收银台请对方看看，都能复制业务号", async ({
    page,
  }) => {
    await mockSession(page, { ...viewer, balance: true, balancePlus: true });
    const checkoutId = "99999999-8888-4777-8666-555555555555";
    // Still payable by the clock: it must not be paid again all the same.
    await page.route(`**/api/me/balance/topups/${topupId}/check`, (route) =>
      route.fulfill({
        json: {
          topup: topup({ flag: "mismatch", lastCheckedAt: Date.now() }),
        },
      }),
    );
    await page.route(
      `**/api/me/balance/checkouts/${checkoutId}/check`,
      (route) =>
        route.fulfill({
          json: {
            checkout: {
              id: checkoutId,
              direction: "out",
              counterpart: friend,
              amountMinor: 10_000,
              remark: null,
              status: "unpaid",
              mismatch: true,
              businessNo: "hb.lafi.sh_tr_0123456789abcdef0123456789abcdef",
              externalOrderId: null,
              createdAt: Date.now() - 60_000,
              payableUntil: Date.now() + 540_000,
              paidAt: null,
              lastCheckedAt: Date.now() - 30_000,
            },
          },
        }),
    );
    // The button with the words, not the order row's icon.
    const copyNumber = page
      .getByRole("button")
      .filter({ hasText: "复制本站业务号" });
    await openApp(page, `/balance/${topupId}`);
    await expect(
      page.getByText(
        "Credit 站的回复和这笔转入对不上，站长会核对。先不要再付一次。",
      ),
    ).toBeVisible();
    await expect(page.getByText("核对中")).toBeVisible();
    await expect(page.getByText("等站长核对")).toBeVisible();
    await expect(copyNumber).toBeVisible();
    for (const name of ["去 Credit 站确认", "重新查询", "重新转入"])
      await expect(page.getByRole("button", { name })).toHaveCount(0);
    // Credit 站 gave no number: no empty row for it.
    await expect(page.getByText("Credit 订单号")).toHaveCount(0);

    await openApp(page, `/balance/pay/${checkoutId}`);
    await expect(
      page.getByText(
        "Credit 站的回复和这笔付款对不上。先不要再付一次，请 @Friend 看看 Credit 站有没有收到。",
      ),
    ).toBeVisible();
    await expect(copyNumber).toBeVisible();
    await expect(page.getByRole("button", { name: "重新查询" })).toBeVisible();
    await expect(page.getByText("备注")).toHaveCount(0);
  });

  test("没转入成的能重新转入，没转出成的能再转出一次，数量都填好；找不到账户的先去登录 Credit 站", async ({
    page,
  }) => {
    await mockSession(page, { ...viewer, balance: true, balancePlus: true });
    await mockBalance(page, { withdraw: true });
    let answered = Promise.resolve();
    await page.route(
      `**/api/me/balance/topups/${topupId}/check`,
      async (route) => {
        await answered;
        await route.fulfill({
          json: {
            topup: topup({ status: "unpaid", lastCheckedAt: Date.now() }),
          },
        });
      },
    );
    const failed = withdrawal({
      status: "failed",
      wait: null,
      failedAt: Date.now(),
      failure: "recipient",
    });
    await page.route(`**/api/me/balance/withdrawals/${withdrawalId}`, (route) =>
      route.fulfill({ json: { withdrawal: failed } }),
    );
    await openApp(page, `/balance/${topupId}`);
    await expect(
      page.getByText(
        "没有查到这笔转入。在 Credit 站付过的，点“重新查询”；没付过的，重新转入一笔就行。",
      ),
    ).toBeVisible();
    let answer = () => {};
    answered = new Promise((done) => {
      answer = done;
    });
    await page.getByRole("button", { name: "重新查询" }).click();
    await expect(page.getByRole("button", { name: "正在查询…" })).toBeVisible();
    answer();
    await expect(page.getByRole("button", { name: "重新查询" })).toBeVisible();
    await page.getByRole("button", { name: "重新转入" }).click();
    const into = page.getByRole("dialog", { name: "转入🐟额" });
    await expect(into.getByLabel("到账")).toHaveValue("100.00");
    await expect(into.getByLabel("Credit 扣除")).toHaveValue("113.64");

    await openApp(page, `/balance/out/${withdrawalId}`);
    await expect(
      page.getByRole("link", { name: "去登录 Credit 站" }),
    ).toHaveAttribute("href", "https://credit.linux.do");
    await page.getByRole("button", { name: "再转出一次" }).click();
    const out = page.getByRole("dialog", { name: "转出🐟额" });
    await expect(out.getByLabel("转出数量")).toHaveValue("10.00");
  });

  test("开放接口密钥：名称和上限，生成后只显示一次，说清拿到它能做什么", async ({
    page,
  }) => {
    await mockSession(page, { ...viewer, balance: true, balancePlus: true });
    await mockBalance(page);
    const made: unknown[] = [];
    await page.route("**/api/me/balance/api-keys", (route) => {
      if (route.request().method() === "POST") {
        made.push(route.request().postDataJSON());
        return route.fulfill({
          json: {
            token: "hbk_abcdefghijklmnopqrstuvwxyz012345",
            key: {
              id: "key-1",
              name: "我的小站",
              lastFour: "2345",
              status: "active",
              dailyLimitMinor: 10_000,
              usedTodayMinor: 0,
              createdAt: Date.now(),
              lastTransferAt: null,
              lastTransferIp: null,
              transferCount: 0,
              transferTotalMinor: 0,
              revokedAt: null,
              revokeReason: null,
            },
          },
        });
      }
      return route.fulfill({ json: { items: [], max: 10 } });
    });
    await openApp(page, "/balance/keys");
    await expect(
      page.getByRole("heading", { name: "开放接口密钥" }),
    ).toBeVisible();
    await expect(page.getByRole("link", { name: "接口说明" })).toHaveAttribute(
      "href",
      "/help/api",
    );
    await page.getByRole("button", { name: "新建", exact: true }).click();
    const dialog = page.getByRole("dialog", { name: "新建开放接口密钥" });
    await dialog.getByLabel("名称").fill("我的小站");
    await dialog.getByLabel("每日上限").fill("100");
    await dialog.getByRole("button", { name: "生成" }).click();
    await expect(dialog.getByLabel("密钥", { exact: true })).toHaveValue(
      "hbk_abcdefghijklmnopqrstuvwxyz012345",
    );
    await expect(
      dialog.getByText("只显示这一次。丢了就停用它，再新建一个。"),
    ).toBeVisible();
    await expect(
      dialog.getByText("拿到密钥的人能用它转走你的🐟，也能看到你收到的转账。"),
    ).toBeVisible();
    expect(made).toEqual([{ name: "我的小站", dailyLimit: "100" }]);
  });

  test("开放接口密钥：详情写着每日上限，有效的能改，不高于今天已转的先说清楚", async ({
    page,
  }) => {
    await mockSession(page, { ...viewer, balance: true, balancePlus: true });
    await mockBalance(page);
    const current: BalanceApiKey = {
      id: "key-1",
      name: "我的小站",
      lastFour: "2345",
      status: "active",
      dailyLimitMinor: 10_000,
      usedTodayMinor: 2_000,
      createdAt: Date.now() - 86_400_000,
      lastTransferAt: null,
      lastTransferIp: null,
      transferCount: 0,
      transferTotalMinor: 0,
      revokedAt: null,
      revokeReason: null,
    };
    const changes: unknown[] = [];
    await page.route("**/api/me/balance/api-keys", (route) =>
      route.fulfill({ json: { items: [current], max: 10 } }),
    );
    await page.route("**/api/me/balance/api-keys/key-1*", (route) => {
      if (route.request().method() === "PATCH") {
        const input = route.request().postDataJSON() as { dailyLimit: string };
        changes.push(input);
        current.dailyLimitMinor = Number(input.dailyLimit) * 100;
        return route.fulfill({ json: { key: current } });
      }
      const none = { count: 0, totalMinor: 0 };
      return route.fulfill({
        json: {
          key: current,
          totals: { today: none, week: none, all: none },
          transfers: [],
          nextCursor: null,
        },
      });
    });
    await openApp(page, "/balance/keys");
    await page.getByRole("button", { name: /我的小站/ }).click();
    const detail = page.getByRole("dialog", { name: "密钥「我的小站」" });
    await expect(detail.getByText("每日上限", { exact: true })).toBeVisible();
    await expect(detail.getByText("100.00 🐟", { exact: true })).toBeVisible();

    await detail.getByRole("button", { name: "修改每日上限" }).click();
    const form = page.getByRole("dialog", { name: "修改每日上限" });
    const box = form.getByLabel("每日上限");
    const save = form.getByRole("button", { name: "保存" });
    await expect(box).toHaveValue("100.00");
    await expect(save).toHaveAttribute("aria-disabled", "true");
    await box.fill("15");
    await expect(
      form.getByText(/保存后今天不能再用这个密钥转账/),
    ).toBeVisible();
    await box.fill("50");
    await expect(form.getByText(/保存后今天不能再用这个密钥转账/)).toHaveCount(
      0,
    );
    await save.click();
    await expect(form).toHaveCount(0);
    await expect(detail.getByText("50.00 🐟", { exact: true })).toBeVisible();
    expect(changes).toEqual([{ dailyLimit: "50" }]);
  });

  test("开放接口密钥：详情没读到时说读取失败，能重试，不一直停在正在读取", async ({
    page,
  }) => {
    await mockSession(page, { ...viewer, balance: true, balancePlus: true });
    await mockBalance(page);
    const current: BalanceApiKey = {
      id: "key-1",
      name: "我的小站",
      lastFour: "2345",
      status: "active",
      dailyLimitMinor: null,
      usedTodayMinor: 0,
      createdAt: Date.now() - 86_400_000,
      lastTransferAt: null,
      lastTransferIp: null,
      transferCount: 0,
      transferTotalMinor: 0,
      revokedAt: null,
      revokeReason: null,
    };
    await page.route("**/api/me/balance/api-keys", (route) =>
      route.fulfill({ json: { items: [current], max: 10 } }),
    );
    let reads = 0;
    await page.route("**/api/me/balance/api-keys/key-1*", (route) => {
      reads += 1;
      if (reads === 1)
        return route.fulfill({
          status: 500,
          json: {
            error: {
              code: "INTERNAL_SERVER_ERROR",
              message: "Unexpected API error",
            },
          },
        });
      const none = { count: 0, totalMinor: 0 };
      return route.fulfill({
        json: {
          key: current,
          totals: { today: none, week: none, all: none },
          transfers: [],
          nextCursor: null,
        },
      });
    });
    await openApp(page, "/balance/keys");
    await page.getByRole("button", { name: /我的小站/ }).click();
    const waiting = page.getByRole("dialog", { name: "密钥", exact: true });
    await expect(waiting.getByText("读取失败")).toBeVisible();
    await expect(waiting.getByText("正在读取…")).toHaveCount(0);
    await waiting.getByRole("button", { name: "重试" }).click();
    const detail = page.getByRole("dialog", { name: "密钥「我的小站」" });
    await expect(detail.getByText("每日上限", { exact: true })).toBeVisible();
  });

  test("开放接口密钥：停用的收进二级弹窗，详情里的停用不用翻流水", async ({
    page,
  }) => {
    await mockSession(page, { ...viewer, balance: true, balancePlus: true });
    await mockBalance(page);
    const now = Date.now();
    const key = (extra: Partial<BalanceApiKey>): BalanceApiKey => ({
      id: "key-1",
      name: "我的小站",
      lastFour: "2345",
      status: "active",
      dailyLimitMinor: null,
      usedTodayMinor: 0,
      createdAt: now - 86_400_000,
      lastTransferAt: now - 60_000,
      lastTransferIp: null,
      transferCount: 25,
      transferTotalMinor: 2500,
      revokedAt: null,
      revokeReason: null,
      ...extra,
    });
    const keys = [
      key({}),
      key({
        id: "key-2",
        name: "旧网站",
        lastFour: "1111",
        status: "revoked",
        revokedAt: now - 3_600_000,
      }),
      key({
        id: "key-3",
        name: "被停的",
        lastFour: "3333",
        status: "admin_revoked",
        revokedAt: now - 7_200_000,
        revokeReason: "滥用",
      }),
    ];
    const sentTransfer = (index: number) =>
      transfer({
        id: `transfer-${index}`,
        amountMinor: 100,
        remark: `第 ${index} 笔`,
        apiKeyName: "我的小站",
        outTransferNo: `out-${index}`,
        createdAt: now - index * 1000,
      });
    const totals = (count: number) => ({
      today: { count, totalMinor: count * 100 },
      week: { count, totalMinor: count * 100 },
      all: { count, totalMinor: count * 100 },
    });
    await page.route("**/api/me/balance/api-keys", (route) =>
      route.fulfill({ json: { items: keys, max: 10 } }),
    );
    await page.route("**/api/me/balance/api-keys/*", (route) => {
      const url = new URL(route.request().url());
      const id = url.pathname.split("/").at(-1);
      const found = keys.find((item) => item.id === id) ?? keys[0];
      const later = url.searchParams.has("cursor");
      const count = found?.id === "key-1" ? 25 : 0;
      return route.fulfill({
        json: {
          key: found,
          totals: totals(count),
          transfers:
            count === 0
              ? []
              : Array.from({ length: later ? 5 : 20 }, (_, index) =>
                  sentTransfer(later ? 20 + index : index),
                ),
          nextCursor: count > 0 && !later ? "next" : null,
        },
      });
    });
    await openApp(page, "/balance/keys");
    // The working key alone, with no word for it.
    await expect(page.getByRole("button", { name: /我的小站/ })).toBeVisible();
    await expect(page.getByText("有效", { exact: true })).toHaveCount(0);
    await expect(page.getByText("旧网站")).toHaveCount(0);

    await page
      .getByRole("button", { name: "已停用的密钥 2 个（1 个由站长停用）" })
      .click();
    const stopped = page.getByRole("dialog", { name: "已停用的密钥 · 2 个" });
    await expect(stopped.getByText("旧网站")).toBeVisible();
    await expect(stopped.getByText("站长停用")).toBeVisible();
    await stopped.getByRole("button", { name: /被停的/ }).click();
    const stoppedKey = page.getByRole("dialog", { name: "密钥「被停的」" });
    await expect(stoppedKey.getByText("站长停用：滥用")).toBeVisible();
    await expect(stoppedKey.getByRole("button", { name: "停用" })).toHaveCount(
      0,
    );
    await expect(stoppedKey.getByText("不限", { exact: true })).toBeVisible();
    await expect(
      stoppedKey.getByRole("button", { name: "修改每日上限" }),
    ).toHaveCount(0);
    await stoppedKey.getByRole("button", { name: "关闭" }).click();
    await expect(stoppedKey).toHaveCount(0);
    await stopped.getByRole("button", { name: "关闭" }).click();
    await expect(stopped).toHaveCount(0);

    // Its detail: 停用 in reach, what it sent one step further.
    await page.getByRole("button", { name: /我的小站/ }).click();
    const detail = page.getByRole("dialog", { name: "密钥「我的小站」" });
    await expect(detail.getByRole("button", { name: "停用" })).toBeInViewport();
    await expect(detail.getByText("第 3 笔")).toHaveCount(0);
    await detail.getByRole("button", { name: "用它转的 25 笔" }).click();
    const sent = page.getByRole("dialog", { name: "用它转的 · 25 笔" });
    await expect(sent.getByText("@Friend · 第 3 笔")).toBeVisible();
    await sent.getByText("@Friend · 第 19 笔").scrollIntoViewIfNeeded();
    await expect(sent.getByText("@Friend · 第 24 笔")).toBeAttached();
    await expect(sent.getByText("共 25 笔").last()).toBeAttached();
  });
});
