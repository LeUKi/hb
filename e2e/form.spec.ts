import { expect, type Page, test } from "@playwright/test";
import {
  type CreateActivityInput,
  emptyActivityInput,
  encodeActivityEmoji,
  type ManagedActivity,
  type Merchant,
  type MerchantList,
} from "../packages/contracts/src";
import {
  arrived,
  expectPath,
  haptics,
  identityButton,
  mockSession,
  openApp,
  recordHaptics,
  shown,
  viewer,
} from "./support/app";

// 发红包 (migration phase 3) against a mocked API: the four steps, what is
// sent, a lost answer sent again as it was, and a missing merchant.

const merchantId = "cccccccc-1111-4222-8333-444444444444";
const createdId = "dddddddd-1111-4222-8333-444444444444";

const merchant = {
  id: merchantId,
  label: "默认商户",
  usageStatus: "current",
  publicationEligibility: { allowed: true, reason: null, credentialVersion: 1 },
  clientId: "my_client_2026",
  version: 1,
  credentialVersion: 1,
  pausedReason: null,
  createdAt: new Date().toISOString(),
  updatedAt: new Date().toISOString(),
  credentialVerification: {
    status: "passed",
    credentialVersion: 1,
    checkedAt: new Date().toISOString(),
    nextCheckAt: null,
    reason: null,
  },
  capabilities: { canExecutePayments: true, canSimulate: false },
  mode: "real",
} as Merchant;

async function mockMerchants(
  page: Page,
  items: Merchant[],
  fish: {
    enabled: boolean;
    available: boolean;
    availableMinor: number;
    page?: true;
    /** 代码判定红包 can be sent (its switch). */
    code?: { deploysLeft: number; deployLimit: number };
    /** 发放失败转入🐟额 is on (docs/claim-convert-design.md §7). */
    convert?: { feePercent: number };
  } = {
    enabled: false,
    available: false,
    availableMinor: 0,
  },
) {
  // 从哪发 (🐟额红包) shows only with 🐟额 to send.
  await page.route("**/api/me/balance/hongbao", (route) =>
    route.fulfill({ json: fish }),
  );
  await page.route("**/api/me/merchants", (route) =>
    route.fulfill({
      json: {
        items,
        nextCursor: null,
        currentMerchantId: items[0]?.id ?? null,
        canCreate: true,
        canSimulate: false,
      } satisfies MerchantList,
    }),
  );
}

/** What the server keeps of a create: the saved draft, as 📝 reads it. */
function managed(input: CreateActivityInput["activity"]): ManagedActivity {
  const now = new Date().toISOString();
  return {
    id: createdId,
    title: input.title,
    rewardType: "ldc",
    participationMode: input.participationMode ?? "password",
    forceDedicated: input.forceDedicated,
    status: "draft",
    version: 1,
    createdAt: now,
    openedAt: null,
    deadlineAt: null,
    topicUrl: null,
    totalCount:
      input.money.mode === "custom"
        ? input.money.amounts.length
        : (input.money.count ?? 1),
    claimedCount: 0,
    author: {
      id: viewer.id,
      username: viewer.username,
      displayName: viewer.displayName,
      avatarUrl: null,
    },
    config: input,
  };
}

const starsId = "eeeeeeee-1111-4222-8333-000000000001";

/** 星星 to send, its key filled in, with so much 可用. */
async function mockStars(
  page: Page,
  balance: { available: number; committed: number; unsure: number },
) {
  const id = starsId;
  await mockSession(page, { ...viewer, balance: true });
  await mockMerchants(page, [], {
    enabled: true,
    available: true,
    availableMinor: 1234,
  });
  await page.route("**/api/points", (route) =>
    route.fulfill({
      json: {
        enabled: true,
        items: [
          {
            id,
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
          },
        ],
      },
    }),
  );
  const key = {
    accountId: "9",
    accountUsername: "viewer",
    status: "ok",
    checkedAt: Date.now(),
    updatedAt: Date.now(),
  };
  await page.route(`**/api/me/points/${id}/balance`, (route) =>
    route.fulfill({
      json: {
        kind: "ok",
        ...balance,
        accountId: "9",
        accountUsername: "viewer",
        key,
      },
    }),
  );
}

/** Answers creates (the first `fail` of them with a 503); records them. */
async function mockCreate(page: Page, fail = 0) {
  const sent: CreateActivityInput[] = [];
  let saved: ManagedActivity | null = null;
  await page.route("**/api/activities", (route) => {
    if (route.request().method() !== "POST") return route.fallback();
    const body = route.request().postDataJSON() as CreateActivityInput;
    sent.push(body);
    if (sent.length <= fail)
      return route.fulfill({
        status: 503,
        json: { error: { code: "HTTP_503", message: "" } },
      });
    saved = managed(body.activity);
    return route.fulfill({ json: { activity: saved } });
  });
  await page.route(`**/api/me/activities/${createdId}`, (route) =>
    route.fulfill({ json: { activity: saved } }),
  );
  // 定时开放: timed, and read as timed from then on.
  await page.route(`**/api/me/activities/${createdId}/schedule`, (route) => {
    const { at } = route.request().postDataJSON() as { at: string | null };
    if (!saved) return route.fulfill({ status: 404, json: { error: {} } });
    const { scheduledOpenAt: _, ...rest } = saved;
    saved = {
      ...rest,
      version: saved.version + 1,
      ...(at ? { scheduledOpenAt: at } : {}),
    };
    return route.fulfill({ json: { activity: saved } });
  });
  await page.route(`**/api/activities/${createdId}`, (route) =>
    saved
      ? route.fulfill({
          json: {
            activity: {
              id: createdId,
              title: saved.title,
              rewardType: "ldc",
              participationMode: "password",
              status: "draft",
              author: saved.author,
              forceDedicated: false,
              topicUrl: null,
              openedAt: null,
              deadlineAt: null,
              quantity: { mode: "exact", total: 3, claimed: 0, remaining: 3 },
              beforeInfo: "",
              ...(saved.scheduledOpenAt
                ? { scheduledOpenAt: saved.scheduledOpenAt }
                : {}),
            },
          },
        })
      : route.fulfill({ status: 404, json: { error: {} } }),
  );
  return sent;
}

const convertName = "对方没有 Credit 账户时，改发到对方的🐟额";

/** One's own running 红包, 固定均分, with `config` on it; its saves. */
async function mockOpened(
  page: Page,
  config: Partial<CreateActivityInput["activity"]>,
) {
  const sent: CreateActivityInput["activity"][] = [];
  const openedAt = new Date().toISOString();
  let current: ManagedActivity = {
    ...managed({
      ...emptyActivityInput(),
      title: "周末红包",
      passwords: ["旧口令2026"],
      merchantId,
      money: { mode: "fixed", totalAmount: "0.30", count: 3 },
      ...config,
    }),
    status: "active",
    openedAt,
    deadlineAt: new Date(Date.now() + 3_600_000).toISOString(),
  };
  // The merchant it was opened with, as 更多设置 shows it.
  await page.route(`**/api/me/merchants/${merchantId}`, (route) =>
    route.fulfill({ json: { merchant } }),
  );
  await page.route(`**/api/me/activities/${createdId}`, (route) => {
    if (route.request().method() !== "GET") {
      const { activity } = route.request().postDataJSON();
      sent.push(activity);
      current = {
        ...current,
        version: current.version + 1,
        title: activity.title,
        // Left out, the one there stays, as the server has it.
        config: {
          ...activity,
          convertToBalance:
            activity.convertToBalance ?? current.config.convertToBalance,
        },
      };
    }
    return route.fulfill({ json: { activity: current } });
  });
  await page.route(`**/api/activities/${createdId}`, (route) =>
    route.fulfill({
      json: {
        activity: {
          id: createdId,
          title: current.title,
          rewardType: "ldc",
          participationMode: "password",
          status: "active",
          author: current.author,
          forceDedicated: false,
          topicUrl: null,
          openedAt,
          deadlineAt: current.deadlineAt,
          quantity: { mode: "exact", total: 3, claimed: 0, remaining: 3 },
          beforeInfo: "",
        },
      },
    }),
  );
  return sent;
}

/**
 * A new draft saved: on its 红包 page (07 §5), whose draft note says so
 * this once.
 */
async function expectDraftSaved(page: Page) {
  await expectPath(page, `/🧧/${encodeActivityEmoji(createdId)}`);
  await expect(
    page.locator("[data-hb-part=author]").getByText("草稿已保存", {
      exact: true,
    }),
  ).toBeVisible();
}

/** 拼手气, 0.30 LDC in 3 shares, one 口令: the four steps of /new. */
/** `password`: null leaves the 口令 the page opened with. */
async function fillRandom(
  page: Page,
  { password = "表单口令2026" }: { password?: string | null } = {},
) {
  await page
    .getByRole("button", { name: /拼手气/ })
    .first()
    .click();
  // Picking a 玩法 moves on by itself, to 发多少.
  await expect(page.locator("#hb-random-total")).toBeVisible();
  // Enter is 下一步 (the step's own button; the last card's is leaving).
  await page.locator("#hb-random-total").press("Enter");
  await expect(shown(page, "总额要大于 0，最多两位小数")).toBeVisible();
  await page.locator("#hb-random-total").fill("0.30");
  await page.locator("#hb-random-count").fill("3");
  await page.keyboard.press("Enter");
  const first = page.getByLabel("口令 1");
  if (password === null) await first.focus();
  else await first.fill(password);
  await page.keyboard.press("Enter");
  await expect(page.locator("#hb-title")).toBeVisible();
}

test.describe("发红包", () => {
  test("玩法：经典玩法 2 × 2，进阶玩法的代码判定在右边竖着排、和两行一样高；窄了上下排", async ({
    page,
  }) => {
    await mockSession(page, viewer);
    await mockMerchants(page, [merchant]);
    // 代码判定 can be sent: its presence offers it.
    await page.route("**/api/me/balance/hongbao", (route) =>
      route.fulfill({
        json: {
          enabled: false,
          available: false,
          availableMinor: 0,
          code: { deploysLeft: 2, deployLimit: 2 },
        },
      }),
    );
    await openApp(page, "/new");
    const classic = page.getByRole("group", { name: "经典玩法" });
    const advanced = page.getByRole("group", { name: "进阶玩法" });
    await expect(classic.getByRole("button")).toHaveText([
      /拼手气/,
      /限时开奖/,
      /固定均分/,
      /自定义金额/,
    ]);
    await expect(advanced.getByRole("button")).toHaveText([/代码判定/]);
    await expect(page.getByRole("button", { name: "更多玩法" })).toHaveCount(0);
    const box = async (name: RegExp) =>
      (await page.getByRole("button", { name }).boundingBox()) ?? {
        x: 0,
        y: 0,
        width: 0,
        height: 0,
      };
    const [first, second, third, fourth, code] = await Promise.all([
      box(/^拼手气/),
      box(/^限时开奖/),
      box(/^固定均分/),
      box(/^自定义金额/),
      box(/^代码判定/),
    ]);
    // Two by two, 代码判定 to their right, standing as tall as both rows.
    expect(Math.round(third.x)).toBe(Math.round(first.x));
    expect(second.x).toBeGreaterThan(first.x + first.width);
    expect(code.x).toBeGreaterThan(second.x + second.width);
    expect(Math.abs(code.y - first.y)).toBeLessThan(1);
    expect(
      Math.abs(code.y + code.height - (fourth.y + fourth.height)),
    ).toBeLessThan(1);
    // Its words under its icon.
    const tall = page.getByRole("button", { name: /^代码判定/ });
    const tallIcon = await tall.locator(".choice-icon").boundingBox();
    const tallTitle = await tall.getByText("代码判定").boundingBox();
    expect(tallTitle?.y ?? 0).toBeGreaterThan(
      (tallIcon?.y ?? 0) + (tallIcon?.height ?? 0),
    );
    // The icon beside the words, not above them.
    const card = page.getByRole("button", { name: /^拼手气/ });
    const icon = await card.locator(".choice-icon").boundingBox();
    const title = await card.getByText("拼手气").boundingBox();
    expect(Math.abs((icon?.y ?? 0) - (title?.y ?? 0))).toBeLessThan(20);
    expect(title?.x ?? 0).toBeGreaterThan((icon?.x ?? 0) + (icon?.width ?? 0));

    // A phone: one above the other, 经典玩法 one to a row.
    await page.setViewportSize({ width: 375, height: 812 });
    await expect
      .poll(async () => {
        const [top, next] = await Promise.all([
          box(/^拼手气/),
          box(/^限时开奖/),
        ]);
        return top.width > 0 && Math.round(top.x) === Math.round(next.x);
      })
      .toBe(true);
    await expect
      .poll(async () => {
        const [last, code] = await Promise.all([
          box(/^自定义金额/),
          box(/^代码判定/),
        ]);
        return last.width > 0 && code.y > last.y + last.height;
      })
      .toBe(true);
  });

  test("玩法：不能发代码判定时，代码判定留在原处，灰着，写暂时关闭", async ({
    page,
  }) => {
    await mockSession(page, viewer);
    await mockMerchants(page, [merchant]);
    await openApp(page, "/new");
    const modes = page.getByRole("group", { name: "玩法" });
    await expect(modes.getByRole("button")).toHaveCount(5);
    await expect(page.getByText("经典玩法")).toBeVisible();
    await expect(page.getByText("进阶玩法")).toBeVisible();
    const code = modes.getByRole("button", { name: /代码判定/ });
    await expect(code).toBeDisabled();
    await expect(code).toContainText("暂时关闭");
  });

  test("玩法：开关读回来以前代码判定就在原处，灰着、扫着光；读回来开着就能点，什么都不挪", async ({
    page,
  }) => {
    await mockSession(page, viewer);
    await mockMerchants(page, [merchant]);
    let release = () => {};
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    await page.route("**/api/me/balance/hongbao", async (route) => {
      await held;
      return route.fulfill({
        json: {
          enabled: false,
          available: false,
          availableMinor: 0,
          code: { deploysLeft: 2, deployLimit: 2 },
        },
      });
    });
    await openApp(page, "/new");
    const code = page
      .getByRole("group", { name: "玩法" })
      .getByRole("button", { name: /代码判定/ });
    await expect(code).toBeDisabled();
    await expect(code).toHaveAttribute("aria-busy", "true");
    await expect(code).toHaveClass(/loading-sheen/);
    await arrived(page);
    const before = await code.boundingBox();
    release();
    await expect(code).toBeEnabled();
    await expect(code).not.toHaveAttribute("aria-busy");
    expect(await code.boundingBox()).toEqual(before);
  });

  test("更多设置：窗口在宽和手机宽之间来回拉，它一直开着，表单也停在原来那一步", async ({
    page,
  }) => {
    await mockSession(page, viewer);
    await mockMerchants(page, [merchant]);
    await openApp(page, "/new");
    await page.getByRole("button", { name: /^拼手气/ }).click();
    await page.locator("#hb-random-total").fill("0.30");
    await page.locator("#hb-random-count").fill("3");
    await page.keyboard.press("Enter");
    await page.getByLabel("口令 1").fill("表单口令2026");
    await page.keyboard.press("Enter");
    const title = page.locator("#hb-title");
    await expect(title).toBeVisible();
    await page.getByRole("button", { name: /更多设置/ }).click();
    const sheet = page.getByRole("dialog", { name: "更多设置" });
    await expect(sheet).toBeVisible();
    // A phone's square window used to swap the page's layer, losing both.
    await page.setViewportSize({ width: 390, height: 844 });
    await expect(sheet).toBeVisible();
    await page.setViewportSize({ width: 1440, height: 900 });
    await expect(sheet).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(sheet).toBeHidden();
    await expect(title).toBeVisible();
  });

  test("四步填完存草稿：发出去的就是生产要的输入", async ({ page }) => {
    await mockSession(page, viewer);
    await mockMerchants(page, [merchant]);
    const sent = await mockCreate(page);
    await openApp(page, "/new");
    await fillRandom(page);
    await page.getByRole("button", { name: "存草稿" }).first().click();
    await expectDraftSaved(page);
    expect(sent).toHaveLength(1);
    expect(sent[0]?.activity).toMatchObject({
      title: "拼手气红包 · 3 份",
      participationMode: "password",
      passwords: ["表单口令2026"],
      allocation: "random",
      deadline: { mode: "duration", value: 24, unit: "hours" },
      merchantId,
      money: {
        mode: "random",
        algorithm: "double_mean_v1",
        totalAmount: "0.30",
        count: 3,
      },
    });
    // Off, it is left out: an older request keeps its parsed shape.
    expect(sent[0]?.activity).not.toHaveProperty("humanCheck");
  });

  test("换玩法：查过的发多少不跟着换过去，新玩法的空框等按下一步才红（sweep 2026-11-21）", async ({
    page,
  }) => {
    await mockSession(page, viewer);
    await mockMerchants(page, [merchant]);
    await openApp(page, "/new");
    await fillRandom(page);
    await page.getByRole("button", { name: /^第 1 步 玩法：/ }).click();
    await page.getByRole("button", { name: /^固定均分/ }).click();
    await expect(page.locator("#hb-fixed-unit")).toBeVisible();
    await expect(shown(page, "每份金额要大于 0，最多两位小数")).toHaveCount(0);
    await expect(shown(page, "份数要在 1 到 1,000 之间")).toHaveCount(0);
    await page.locator("#hb-fixed-unit").press("Enter");
    await expect(shown(page, "每份金额要大于 0，最多两位小数")).toBeVisible();
  });

  test("手机宽：最后一步的卡片里也写开放后哪些不能再改（sweep 2026-11-21）", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 375, height: 812 });
    await mockSession(page, viewer);
    await mockMerchants(page, [merchant]);
    await openApp(page, "/new");
    await fillRandom(page);
    await expect(
      shown(page, "开放后奖励、参与方式和时间都不能再改，口令只能添加。"),
    ).toBeVisible();
  });

  for (const width of [320, 375])
    test(`手机宽 ${width}：开放时检查商户密钥，操作条不把表单撑出右边`, async ({
      page,
    }) => {
      await page.setViewportSize({ width, height: 812 });
      await mockSession(page, viewer);
      await mockMerchants(page, [merchant]);
      await page.route("**/api/activities", (route) => {
        const { activity } = route.request().postDataJSON();
        return route.fulfill({
          json: { activity: { ...managed(activity), paymentMode: "real" } },
        });
      });
      await page.route(`**/api/me/merchants/${merchantId}`, (route) =>
        route.fulfill({ json: { merchant } }),
      );
      // Its key is still being checked: the bar as it is meanwhile.
      await page.route(`**/api/me/activities/${createdId}/open`, (route) =>
        route.fulfill({
          status: 409,
          json: {
            error: { code: "MERCHANT_CREDENTIALS_CHECKING", message: "" },
          },
        }),
      );
      await page.route(`**/api/me/activities/${createdId}`, () => {});
      await openApp(page, "/new");
      await fillRandom(page);
      const bar = page.locator("[data-submit-bar]");
      await bar
        .getByRole("button", { name: "保存并开放", exact: true })
        .click();
      await expect(
        bar.getByRole("button", { name: "正在检查…", exact: true }),
      ).toBeVisible();
      await expect
        .poll(async () => {
          const box = await bar.boundingBox();
          return box ? box.x + box.width : width;
        })
        .toBeLessThan(width);
      // Neither is anything in it cut: the last button ends inside it.
      const [outer, arrow] = await Promise.all([
        bar.boundingBox(),
        bar.getByRole("button", { name: "更多开放方式" }).boundingBox(),
      ]);
      expect((arrow?.x ?? 0) + (arrow?.width ?? 0)).toBeLessThanOrEqual(
        (outer?.x ?? 0) + (outer?.width ?? 0),
      );
    });

  test("口令：拼音还没选字时，旁边不冒出“优化”", async ({ page }) => {
    await mockSession(page, viewer);
    await mockMerchants(page, [merchant]);
    await openApp(page, "/new");
    await fillRandom(page);
    await page.getByRole("button", { name: /怎么领/ }).click();
    const field = page.getByLabel("口令 1", { exact: true });
    await field.fill("");
    const fix = page.getByRole("button", { name: "优化口令 1" });
    await field.focus();
    const input = await page.context().newCDPSession(page);
    await input.send("Input.imeSetComposition", {
      text: "zhou mo",
      selectionStart: 7,
      selectionEnd: 7,
    });
    await expect(field).toHaveValue("zhou mo");
    await page.waitForTimeout(100);
    await expect(fix).toHaveCount(0);
    // The word chosen as it was typed: the space is there to stay now.
    await input.send("Input.insertText", { text: "zhou mo" });
    await expect(fix).toBeVisible();
  });

  test.describe("手机键盘（触屏）", () => {
    test.use({ hasTouch: true, viewport: { width: 375, height: 664 } });

    test("漏填时让 Safari 自己给键盘让位；操作条不停在键盘上方点不到的那一条里", async ({
      page,
    }) => {
      await page.addInitScript(() => {
        // The keyboard, as visualViewport tells it.
        const view = Object.assign(new EventTarget(), {
          height: 664,
          width: 375,
          offsetTop: 0,
          offsetLeft: 0,
          pageTop: 0,
          scale: 1,
        });
        Object.defineProperty(window, "visualViewport", { value: view });
        const held: string[] = [];
        const focus = HTMLElement.prototype.focus;
        HTMLElement.prototype.focus = function (options) {
          if (this instanceof HTMLInputElement && options?.preventScroll)
            held.push(this.id);
          focus.call(this, options);
        };
        Object.assign(window, { heldFocus: held });
      });
      await mockSession(page, viewer);
      await mockMerchants(page, [merchant]);
      await openApp(page, "/new");
      const next = page
        .locator("[data-submit-bar]")
        .getByRole("button", { name: "下一步" });
      await page.getByRole("button", { name: /固定均分/ }).click();
      await next.click();
      await next.click();
      await expect(page.getByLabel("每份金额")).toBeFocused();
      expect(
        await page.evaluate(
          () => (window as unknown as { heldFocus: string[] }).heldFocus,
        ),
      ).toEqual([]);

      // 份数 is too low to show above the keyboard, so Safari's pan stays.
      const count = page.getByLabel("份数", { exact: true });
      await count.evaluate((element) => {
        element.scrollIntoView({ block: "end" });
        element.focus();
      });
      const bar = page.locator("[data-submit-bar]");
      const rest = (await bar.boundingBox())?.y ?? 0;
      const keyboard = (height: number, offsetTop: number) =>
        page.evaluate(
          ([height, offsetTop]) => {
            const view = window.visualViewport as VisualViewport;
            Object.assign(view, { height, offsetTop, pageTop: offsetTop });
            view.dispatchEvent(new Event("resize"));
          },
          [height, offsetTop],
        );
      // 351px show, from 270 down: the bar's own place is in the strip.
      await keyboard(351, 270);
      await expect
        .poll(async () => rest - ((await bar.boundingBox())?.y ?? 0))
        .toBe(43);
      // Further down it is all behind the keyboard: left where it is.
      await keyboard(351, 100);
      await expect
        .poll(async () => rest - ((await bar.boundingBox())?.y ?? 0))
        .toBe(0);
      await keyboard(664, 0);
      await expect
        .poll(async () => rest - ((await bar.boundingBox())?.y ?? 0))
        .toBe(0);
    });
  });

  test("口令：粘贴多行拆成多个口令，最多 32 个，多出来的写明", async ({
    page,
    context,
  }) => {
    await context.grantPermissions(["clipboard-read", "clipboard-write"]);
    await mockSession(page, viewer);
    await mockMerchants(page, [merchant]);
    await openApp(page, "/new");
    await page
      .getByRole("button", { name: /拼手气/ })
      .first()
      .click();
    await page.locator("#hb-random-total").fill("0.30");
    await page.locator("#hb-random-count").fill("3");
    await page.keyboard.press("Enter");
    const row = (n: number) => page.getByLabel(`口令 ${n}`, { exact: true });
    const paste = async (n: number, text: string) => {
      await page.evaluate(
        (value) => navigator.clipboard.writeText(value),
        text,
      );
      await row(n).focus();
      await page.keyboard.press("ControlOrMeta+V");
    };
    await expect(page.getByText("粘贴多行会拆成多个口令。")).toBeVisible();

    // Into the empty first row: one 口令 a line, blank lines skipped.
    await paste(1, "周末口令2026\n\n  公共口令2026  \r\n第三个口令88");
    await expect(row(1)).toHaveValue("周末口令2026");
    await expect(row(2)).toHaveValue("公共口令2026");
    await expect(row(3)).toHaveValue("第三个口令88");
    await expect(row(4)).toHaveCount(0);
    await expect(row(3)).toBeFocused();
    await expect(page.getByText("3 / 32", { exact: true })).toBeVisible();

    // Into a filled row: under it, up to 32; the rest are said.
    const batch = Array.from(
      { length: 31 },
      (_, index) => `批量口令${String(index + 1).padStart(2, "0")}`,
    );
    await paste(1, batch.join("\n"));
    await expect(row(1)).toHaveValue("周末口令2026");
    await expect(row(2)).toHaveValue("批量口令01");
    await expect(row(30)).toHaveValue("批量口令29");
    await expect(row(31)).toHaveValue("公共口令2026");
    await expect(row(32)).toHaveValue("第三个口令88");
    await expect(row(30)).toBeFocused();
    await expect(row(30)).toBeInViewport();
    await expect(page.getByText("32 / 32", { exact: true })).toBeVisible();
    // Said under the list, so it is in view by the rows just put in.
    const note = page.getByText("最多 32 个口令，后面 2 行没有加进来。");
    await expect(note).toBeInViewport();
    await expect(page.getByRole("button", { name: "再加一个" })).toBeHidden();
    // Typing again folds the note away.
    await row(2).fill("改过的口令01");
    await expect(note).toBeHidden();
  });

  test("发多少：总额和份数带千位分隔的照常认，合计写的带分隔，发出去的不带", async ({
    page,
  }) => {
    await mockSession(page, viewer);
    await mockMerchants(page, [merchant]);
    const sent = await mockCreate(page);
    await openApp(page, "/new");
    await page
      .getByRole("button", { name: /拼手气/ })
      .first()
      .click();
    // As they stand on a page that was copied from.
    await page.locator("#hb-random-total").fill("12,345.60");
    await page.locator("#hb-random-count").fill("1,000");
    await expect(
      page.locator("p").filter({ hasText: /^总额 12,345\.60 LDC/ }),
    ).toHaveText(/·\s1,000 份$/);
    await page.keyboard.press("Enter");
    await page.getByLabel("口令 1").fill("表单口令2026");
    await page.keyboard.press("Enter");
    await expect(page.locator("#hb-title")).toBeVisible();
    await page.getByRole("button", { name: "存草稿" }).first().click();
    await expectDraftSaved(page);
    expect(sent[0]?.activity.money).toMatchObject({
      mode: "random",
      totalAmount: "12345.60",
      count: 1000,
    });
  });

  test("发多少：手续费按红包作者的 Credit 等级；超过 800 提示可能顺延", async ({
    page,
  }) => {
    await mockSession(page, viewer);
    await mockMerchants(page, [merchant]);
    await openApp(page, "/new");
    await page
      .getByRole("button", { name: /拼手气/ })
      .first()
      .click();
    await expect(
      page.getByText(
        "填的是每份发出的金额。领取者到账时，Credit 站会按你在 Credit 站的等级扣分发费（4%–15%）。",
        { exact: false },
      ),
    ).toBeVisible();
    const overflow = page.getByText(
      "Credit 站每天最多能发 800–2,000 LDC（按你在 Credit 站的等级），超出的部分可能顺延到第二天发放。",
    );
    await page.locator("#hb-random-total").fill("800");
    await page.locator("#hb-random-count").fill("3");
    await expect(overflow).toBeHidden();
    await page.locator("#hb-random-total").fill("800.01");
    await expect(overflow).toBeVisible();
    // 每人上限 (docs/payout-cap-design.md §1): offered once one share could
    // go over 800 LDC; over 800 × 份数, told how to send more.
    const large = page.getByText("单份可以超过 800 LDC", { exact: true });
    await expect(large).toBeHidden();
    await page.locator("#hb-random-total").fill("2400.01");
    await expect(large).toBeVisible();
    // Enter is the step's own 下一步.
    await page.locator("#hb-random-count").press("Enter");
    await expect(
      page.getByText(
        "每份最多 800 LDC，这样分总额最多 2,400 LDC。要发更多，打开下面的“单份可以超过 800 LDC”。",
        { exact: true },
      ),
    ).toBeVisible();
    await page.getByRole("switch", { name: "单份可以超过 800 LDC" }).click();
    await expect(
      page.getByText(/^每份最多 800 LDC，这样分总额最多/),
    ).toBeHidden();
  });

  test("更多设置：领取前人机验证写明代价，默认 Cap，打开后摘要和保存的输入都带上", async ({
    page,
  }) => {
    await mockSession(page, viewer);
    await mockMerchants(page, [merchant]);
    const sent = await mockCreate(page);
    await openApp(page, "/new");
    await fillRandom(page);
    await page.getByRole("button", { name: /更多设置/ }).click();
    const sheet = page.getByRole("dialog", { name: "更多设置" });
    const toggle = sheet.getByRole("switch", { name: "领取前人机验证" });
    await expect(toggle).toHaveAttribute("aria-checked", "false");
    await expect(sheet).toContainText(
      "领取前要先通过人机验证，挡住抢红包的脚本。开放后也能改。",
    );
    const methods = sheet.getByRole("group", { name: "人机验证方式" });
    await expect(methods).toBeHidden();
    await toggle.click();
    await expect(toggle).toHaveAttribute("aria-checked", "true");
    // Cap unless chosen otherwise; each card says what it costs.
    const capCard = methods.getByRole("button", { name: /^Cap/ });
    await expect(capCard).toHaveAttribute("aria-pressed", "true");
    await expect(methods).toContainText("中国大陆网络常加载不出");
    await methods.getByRole("button", { name: /Cloudflare Turnstile/ }).click();
    await expect(capCard).toHaveAttribute("aria-pressed", "false");
    await capCard.click();
    await sheet.getByRole("button", { name: "完成" }).click();
    await expect(page.getByRole("button", { name: /更多设置/ })).toContainText(
      "领取前人机验证（Cap）",
    );
    await page.getByRole("button", { name: "存草稿" }).first().click();
    await expectDraftSaved(page);
    expect(sent[0]?.activity).toMatchObject({
      humanCheck: true,
      humanCheckMethod: "cap",
    });
  });

  test("发多少：改发到对方的🐟额只在商户直发 LDC 时有，存下的写明开或关", async ({
    page,
  }) => {
    await mockSession(page, { ...viewer, balance: true });
    await mockMerchants(page, [merchant], {
      enabled: true,
      available: true,
      availableMinor: 10_000,
      convert: { feePercent: 15 },
    });
    const sent = await mockCreate(page);
    await openApp(page, "/new");
    await fillRandom(page);
    // Where the source is picked, not in 更多设置 (07 §5).
    const more = page.getByRole("button", { name: /更多设置/ });
    await expect(more).toContainText("黑名单、人机验证、附言、关联帖子");
    await more.click();
    const sheet = page.getByRole("dialog", { name: "更多设置" });
    const toggle = page.getByRole("switch", { name: convertName });
    await expect(sheet.getByText("付款商户")).toBeVisible();
    await expect(toggle).toHaveCount(0);
    await sheet.getByRole("button", { name: "完成" }).click();
    const amount = page.getByRole("button", { name: /发多少/ });
    await amount.click();
    await expect(toggle).toHaveAttribute("aria-checked", "false");
    await expect(toggle).toHaveAccessibleDescription(
      "不打开的话，这样的一份会发放失败。打开后由站长的 Credit 账户代收，再记入对方的🐟额，你付的 LDC 不变。开放后还能打开，不能关闭。",
    );
    await toggle.click();
    const next = page.getByRole("button", { name: "下一步" }).first();
    const toLast = async () => {
      await next.click();
      await expect(page.getByLabel("口令 1")).toBeVisible();
      await next.click();
      await expect(page.locator("#hb-title")).toBeVisible();
    };
    await toLast();
    await expect(amount).toContainText("没有 Credit 账户时改发到🐟额");

    // From 🐟额 there is no such thing, whatever was chosen.
    await amount.click();
    await page.getByRole("button", { name: /^🐟额/ }).click();
    await expect(toggle).toHaveCount(0);
    await toLast();
    await expect(amount).not.toContainText("没有 Credit 账户时改发到🐟额");
    await page.getByRole("button", { name: "存草稿" }).first().click();
    await expectDraftSaved(page);
    expect(sent[0]?.activity).toMatchObject({
      funding: "balance",
      convertToBalance: false,
    });
  });

  for (const on of [true, false])
    test(`改发到对方的🐟额，再发一个同样的：网站的开关${on ? "开着，带上上次的选择" : "关着，看不到，送关"}`, async ({
      page,
    }) => {
      await mockSession(page, viewer);
      await mockMerchants(page, [merchant], {
        enabled: false,
        available: false,
        availableMinor: 0,
        ...(on ? { convert: { feePercent: 15 } } : {}),
      });
      const sent = await mockCreate(page);
      await mockOpened(page, { convertToBalance: true });
      await openApp(page, `/new?from=${createdId}`);
      const next = page.getByRole("button", { name: "下一步" }).first();
      await next.click();
      await expect(page.locator("#hb-fixed-unit")).toHaveValue("0.10");
      await next.click();
      await page.getByLabel("口令 1").fill("新口令2026");
      await page.keyboard.press("Enter");
      await expect(page.locator("#hb-title")).toBeVisible();
      const amount = page.getByRole("button", { name: /发多少/ });
      const line = "没有 Credit 账户时改发到🐟额";
      if (on) await expect(amount).toContainText(line);
      else await expect(amount).not.toContainText(line);
      await page.getByRole("button", { name: "存草稿" }).first().click();
      await expect.poll(() => sent.length).toBe(1);
      expect(sent[0]?.activity.convertToBalance).toBe(on);
    });

  test("改发到对方的🐟额，开放后：还能打开，打开并保存后置灰；网站的开关关着时不提交", async ({
    page,
  }) => {
    await mockSession(page, viewer);
    const fish = {
      enabled: false,
      available: false,
      availableMinor: 0,
    };
    await mockMerchants(page, [merchant], {
      ...fish,
      convert: { feePercent: 15 },
    });
    const sent = await mockOpened(page, {});
    const edit = `/🧧/${encodeActivityEmoji(createdId)}/📝`;
    await openApp(page, edit);
    // What can still change, on its state: this too while it can be turned on.
    const tag = page.getByText("进行中", { exact: true }).first();
    const still = shown(
      page,
      /^开放后还能改标题.*对方没有 Credit 账户时改发到🐟额（只能打开）/,
    );
    await tag.hover();
    await expect(still).toBeVisible();
    const amount = page.getByRole("button", { name: /发多少/ });
    const toggle = page.getByRole("switch", { name: convertName });
    const save = page.getByRole("button", { name: "保存修改" }).first();
    await expect(amount).not.toHaveAccessibleName(/不能修改/);
    await amount.click();
    // Until it is saved, it can still be taken back.
    await toggle.click();
    await toggle.click();
    await expect(toggle).toHaveAttribute("aria-checked", "false");
    await toggle.click();
    await expect(toggle).toBeEnabled();
    await save.click();
    await expect.poll(() => sent.length).toBe(1);
    expect(sent[0]?.convertToBalance).toBe(true);
    await expect(toggle).toBeDisabled();
    await expect(toggle).toHaveAttribute("aria-checked", "true");
    await expect(toggle).toHaveAccessibleDescription(
      "已开启，开放后不能关闭。",
    );
    // Nothing in it changes any more: shut, as the other steps.
    await expect(amount).toHaveAccessibleName(/不能修改/);

    // The site's switch off: not shown, and what is saved is left alone.
    await page.route("**/api/me/balance/hongbao", (route) =>
      route.fulfill({ json: fish }),
    );
    await openApp(page, edit);
    await tag.hover();
    await expect(shown(page, /^开放后还能改标题/)).toBeVisible();
    await expect(still).toHaveCount(0);
    await amount.click();
    await expect(page.getByText("开放后不能修改。")).toBeVisible();
    await expect(toggle).toHaveCount(0);
    await page.getByRole("button", { name: /起个标题/ }).click();
    await page.locator("#hb-title").fill("改个标题");
    await save.click();
    await expect.poll(() => sent.length).toBe(2);
    expect(sent[1]).toMatchObject({ title: "改个标题" });
    expect(sent[1]).not.toHaveProperty("convertToBalance");
  });

  test("更多设置：附带网页的地址按规矩检查、整理，能选自动打开，存草稿时带上", async ({
    page,
  }) => {
    await mockSession(page, viewer);
    await mockMerchants(page, [merchant], {
      enabled: false,
      available: false,
      availableMinor: 0,
      page: true,
    });
    const sent = await mockCreate(page);
    // The page's own headers, read by the API: this one refuses frames.
    const checked: string[] = [];
    await page.route("**/api/me/attached-page/check**", (route) => {
      checked.push(
        new URL(route.request().url()).searchParams.get("url") ?? "",
      );
      return route.fulfill({ json: { embeddable: "no" } });
    });
    await openApp(page, "/new");
    await fillRandom(page);
    await page.getByRole("button", { name: /更多设置/ }).click();
    const sheet = page.getByRole("dialog", { name: "更多设置" });
    const field = sheet.getByRole("region", { name: "附带网页" });
    await expect(field).toContainText(
      "选填。红包页旁边会显示这个网页（手机上在底部），比如题目、规则或排行榜。开放后到结束前不能改。说明里写 [文字](#附带网页) 会显示成打开它的按钮。",
    );
    const input = sheet.locator("#hb-page");
    const byItself = sheet.getByRole("switch", {
      name: "打开红包页时自动打开",
    });
    // With an address only (attached-page §2.7).
    await expect(byItself).toHaveCount(0);
    await input.fill("http://example.com/题目");
    await expect(field).toContainText("只能用 https:// 开头的地址");
    await input.fill("https://Puzzle.Example.com/题目?day=3");
    await input.blur();
    await expect(input).toHaveValue(
      "https://puzzle.example.com/%E9%A2%98%E7%9B%AE?day=3",
    );
    const refused =
      "这个网站不允许被嵌入，红包页上会显示不出来，只能在新标签页打开。";
    await expect(field).toContainText(refused);
    // 怎么让它能嵌入 and 怎么做: help in a new tab (the form stays).
    const how = field.getByRole("link", { name: "怎么让它能嵌入 ↗" });
    await expect(how).toHaveAttribute("href", "/help/page#embed");
    await expect(how).toHaveAttribute("target", "_blank");
    const guide = field.getByRole("link", { name: "怎么做 ↗" });
    await expect(guide).toHaveAttribute("href", "/help/start");
    await expect(guide).toHaveAttribute("target", "_blank");
    expect(checked).toEqual([
      "https://puzzle.example.com/%E9%A2%98%E7%9B%AE?day=3",
    ]);
    // Typing again: the warning is for the address it was read for.
    await input.fill("https://puzzle.example.com/other");
    await expect(field).not.toContainText(refused);
    await input.blur();
    await expect(byItself).not.toBeChecked();
    await expect(field).toContainText(
      "第一次打开某个网站前，仍会先问看的人。看的人自己关掉过，下次就不再自动打开。开放后到结束前不能改。",
    );
    await byItself.click();
    await expect(byItself).toBeChecked();
    await sheet.getByRole("button", { name: "完成" }).click();
    // With a page, the 说明 offers 插入网页按钮: the link at the cursor,
    // its words selected to type over.
    await page.getByRole("button", { name: "加一段红包说明" }).click();
    const note = page.locator("#hb-before-info");
    // Typed as a person does, the cursor after the words (fill() may leave
    // it at the start).
    await note.click();
    await page.keyboard.type("今天的题在旁边，");
    await page.getByRole("button", { name: "插入网页按钮" }).click();
    await expect(note).toHaveValue("今天的题在旁边，[打开网页](#附带网页)");
    await page.keyboard.type("看题");
    await expect(note).toHaveValue("今天的题在旁边，[看题](#附带网页)");
    await page.getByRole("button", { name: "存草稿" }).first().click();
    await expectDraftSaved(page);
    // Only a warning: it is saved all the same.
    expect(sent[0]?.activity).toMatchObject({
      pageUrl: "https://puzzle.example.com/other",
      pageAutoOpen: true,
      beforeInfo: "今天的题在旁边，[看题](#附带网页)",
    });
  });

  test("附带网页 · 接入说明：独立的帮助子页，复制给 AI 的说明在 #ai", async ({
    page,
  }) => {
    await mockSession(page, { ...viewer, balancePlus: true });
    // 帮助 → 做玩法 → its 详细文档 (docs/help-center-design.md §1).
    await openApp(page, "/help");
    await page.getByRole("link", { name: /^做玩法/ }).click();
    await page
      .locator("section", {
        has: page.getByRole("heading", { name: "详细文档" }),
      })
      .getByRole("link", { name: "附带网页 · 接入说明" })
      .click();
    await expect(page).toHaveURL(/\/help\/page$/);
    // 做一个玩法 has its own #ai: let it finish leaving.
    await expect(page.locator("#ai")).toHaveCount(1);
    await expect(
      page.getByRole("heading", { name: /附带网页 · 接入说明/ }),
    ).toBeVisible();
    for (const title of [
      "给 AI 的说明",
      "1. 允许红包站嵌入",
      "2. 认出看的人：用红包站的身份",
      "3. 沿用网站自己的登录",
      "4. 没登录过：在新窗口里登录",
      "5. 知道是哪个红包",
      "6. 接入红包站的 SDK",
      "7. 从你的网站去发红包",
      "8. 能做和不能做的",
    ])
      await expect(page.getByRole("heading", { name: title })).toBeVisible();
    // 接上 SDK (judge-page §11.8): the one line, from this site.
    await expect(
      page.getByText(/^<script src="https?:\/\/\S+\/sdk\/v1\.js"><\/script>$/),
    ).toBeVisible();
    await expect(
      page.getByText(/7\. 附带网页可以接红包站的 SDK/),
    ).toBeVisible();
    // 只填不交 (§11.11): any 红包's page; submitting is 代码判定's only.
    await expect(
      page.getByText(/hb\.fill\(text\) 把内容填进这个红包的指令框/),
    ).toBeVisible();
    await expect(
      page.getByText(/代码判定红包才能用 await hb\.submit\(input\)/),
    ).toBeVisible();
    // The prompt says where this page is; the steps carry the lines.
    await expect(page.getByText(/说明文档：.*\/help\/page/)).toBeVisible();
    await expect(
      page.getByText(
        /^Content-Security-Policy: frame-ancestors 'self' https?:\/\/\S+$/,
      ),
    ).toBeVisible();
    await expect(
      page.getByText("Set-Cookie: session=…; Path=/; Secure; HttpOnly"),
    ).toBeVisible();
    // 认人 (page-identity-design §5): the page asks, its server checks.
    await expect(
      page.getByText(
        /await hb\.identity\(\{ nonce \}\) 拿一个红包站签名的身份令牌/,
      ),
    ).toBeVisible();
    await expect(
      page.getByText(
        /createRemoteJWKSet\(new URL\("https?:\/\/\S+\/api\/page-identity\/keys"\)\)/,
      ),
    ).toBeVisible();
    // The anchors the form's links open at.
    for (const id of ["ai", "embed", "identity", "login", "sdk"])
      await expect(page.locator(`#${id}`)).toHaveCount(1);
  });

  test("三方积分 · 接入说明：帮助子页写清三个接口、自检和每种回复，复制给 AI 的说明在 #ai", async ({
    page,
  }) => {
    await mockSession(page, viewer);
    await openApp(page, "/help");
    await page.getByRole("link", { name: /^发行三方积分/ }).click();
    await expect(page).toHaveURL(/\/help\/points$/);
    for (const title of [
      "给 AI 的说明",
      "1. 怎么接进来",
      "2. 共同的规则",
      "3. 查余额",
      "4. 发放",
      "5. 查单",
      "6. 接口测试",
      "7. 红包站怎么处理你的回复",
      "8. 密钥和说明文字",
      "9. 发放记录",
      "10. 示例发行方",
    ])
      await expect(page.getByRole("heading", { name: title })).toBeVisible();
    await expect(page.getByText(/说明文档：.*\/help\/points/)).toBeVisible();
    await expect(
      page.getByText(/除了 ok，其他回复都必须保证没有建单、没有转/).first(),
    ).toBeVisible();
    await expect(page.getByText("第 11 步")).toBeVisible();
    await expect(
      page.getByRole("link", { name: "examples/points-issuer ↗" }),
    ).toHaveAttribute("href", /examples\/points-issuer$/);
    await expect(page.locator("#ai")).toHaveCount(1);
  });

  test("做一个玩法：从想玩法开始，八种做法接着读哪里，一段给 AI 的说明，详细文档都能到", async ({
    page,
  }) => {
    await mockSession(page, viewer);
    await openApp(page, "/help");
    await page.getByRole("link", { name: /^做玩法/ }).click();
    await expect(page).toHaveURL(/\/help\/start$/);
    await expect(
      page.getByRole("heading", { name: "做一个玩法" }),
    ).toBeVisible();
    // The order the page walks in: the game first, the code last.
    await expect(page.locator("main section h2")).toHaveText([
      "先想玩法",
      "红包的一生",
      "按需要挑能力",
      "选一种做法",
      "写、测、开一个小红包试",
      "给 AI 的说明",
      "常见问题",
      "详细文档",
    ]);
    const list = page.locator("section", {
      has: page.getByRole("heading", { name: "选一种做法" }),
    });
    await expect(list.getByRole("listitem")).toHaveCount(8);
    await expect(list.getByText(/跨天/)).toBeVisible();
    await expect(
      list.getByRole("link", { name: "附带网页 · 接入说明" }),
    ).toHaveAttribute("href", "/help/page");
    await expect(
      list.getByRole("link", {
        name: "中大型游戏：游戏放在自己的服务上 ↗",
      }),
    ).toHaveAttribute("href", /AGENTS\.md#中大型游戏游戏放在自己的服务上$/);
    await expect(page.getByText(/人机验证默认不开/)).toBeVisible();
    await expect(
      page.getByText(/玩的游戏：游戏放在自己的服务上。要写：/),
    ).toBeVisible();
    await page
      .locator("section", {
        has: page.getByRole("heading", { name: "详细文档" }),
      })
      .getByRole("link", { name: "代码判定红包 · 开发文档" })
      .click();
    await expect(page).toHaveURL(/\/help\/code$/);
    await page.getByRole("link", { name: /先看“做一个玩法”/ }).click();
    await expect(page).toHaveURL(/\/help\/start$/);
  });

  test("更多设置：附带网页的开关关着时看不到这一项，存草稿不带", async ({
    page,
  }) => {
    await mockSession(page, viewer);
    await mockMerchants(page, [merchant]);
    const sent = await mockCreate(page);
    await openApp(page, "/new");
    await fillRandom(page);
    await page.getByRole("button", { name: /更多设置/ }).click();
    const sheet = page.getByRole("dialog", { name: "更多设置" });
    await expect(sheet.getByRole("region", { name: "关联帖子" })).toBeVisible();
    await expect(sheet.locator("#hb-page")).toHaveCount(0);
    await sheet.getByRole("button", { name: "完成" }).click();
    await page.getByRole("button", { name: "存草稿" }).first().click();
    await expectDraftSaved(page);
    expect(sent[0]?.activity).not.toHaveProperty("pageUrl");
  });

  test("震动反馈：下一步被拦下震出错；选择类的控件换了才轻震；存草稿成功震成功", async ({
    page,
  }) => {
    const felt = await recordHaptics(page);
    await mockSession(page, viewer);
    await mockMerchants(page, [merchant]);
    await mockCreate(page);
    await openApp(page, "/new");
    // 发多少 left empty, Enter is turned back: an error.
    await fillRandom(page);
    expect(await felt()).toContainEqual(haptics.error);
    await page.getByRole("button", { name: /更多设置/ }).click();
    const sheet = page.getByRole("dialog", { name: "更多设置" });
    const scope = sheet.getByRole("region", { name: "领取范围" });
    const count = async () => (await felt()).length;
    const start = await count();
    await scope.getByRole("button", { name: /^限定/ }).click();
    await expect
      .poll(felt)
      .toEqual(expect.arrayContaining([haptics.selection]));
    await expect.poll(count).toBe(start + 1);
    // The one already picked: nothing.
    await scope.getByRole("button", { name: /^限定/ }).click();
    await page.waitForTimeout(100);
    await scope.getByRole("button", { name: /^Lv2/ }).click();
    await expect.poll(count).toBe(start + 2);
    // A person's next tap: picks closer than 45 ms are felt as one.
    await page.waitForTimeout(100);
    await sheet.getByRole("switch", { name: "首页领取" }).click();
    await expect.poll(count).toBe(start + 3);
    expect((await felt()).slice(start)).toEqual([
      haptics.selection,
      haptics.selection,
      haptics.selection,
    ]);
    await sheet.getByRole("button", { name: "完成" }).click();
    await page.getByRole("button", { name: "存草稿" }).first().click();
    await expectDraftSaved(page);
    expect((await felt()).at(-1)).toEqual(haptics.success);
  });

  test("领取范围：等级加指定的人，“或”说清楚，保存的输入带上", async ({
    page,
  }) => {
    await mockSession(page, viewer);
    await mockMerchants(page, [merchant]);
    const sent = await mockCreate(page);
    // Who that name is here: one has been, one has not.
    await page.route("**/api/people?**", (route) => {
      const name = new URL(route.request().url()).searchParams.get("username");
      return route.fulfill({
        json: {
          person:
            name === "xiaoman"
              ? {
                  linuxDoId: "730001",
                  username: "XiaoMan",
                  displayName: "小满",
                  avatarUrl: null,
                }
              : null,
        },
      });
    });
    await openApp(page, "/new");
    await fillRandom(page);
    await page.getByRole("button", { name: /更多设置/ }).click();
    const sheet = page.getByRole("dialog", { name: "更多设置" });
    const scope = sheet.getByRole("region", { name: "领取范围" });
    await expect(
      scope.getByRole("button", { name: /^所有人/ }),
    ).toHaveAttribute("aria-pressed", "true");
    await scope.getByRole("button", { name: /^限定/ }).click();
    // Both parts start empty: it says what to pick, and stays open.
    const level = (name: string) =>
      scope.getByRole("button", { name: new RegExp(`^${name}`) });
    for (const name of ["Lv0", "Lv1", "Lv2", "Lv3", "Lv4"])
      await expect(level(name)).toHaveAttribute("aria-pressed", "false");
    await expect(scope).toContainText("至少选一项：指定的人，或按等级");
    await expect(sheet).toBeVisible();
    // Each card names its level as LINUX DO does.
    await expect(level("Lv3")).toHaveText("Lv3活跃用户");
    for (const name of ["Lv2", "Lv3", "Lv4"]) await level(name).click();
    await expect(level("Lv2")).toHaveAttribute("aria-pressed", "true");
    await expect(scope).toContainText("Lv2 及以上的人能领。");
    const field = scope.getByLabel("指定的人");
    await field.fill("@xiaoman");
    await expect(scope).toContainText("小满 @XiaoMan");
    await field.press("Enter");
    await field.fill("newcomer");
    await expect(scope).toContainText(
      "这个人还没来过本站，等对方登录时按用户名认出来。",
    );
    await scope.getByRole("button", { name: "添加", exact: true }).click();
    await expect(scope.getByRole("button", { name: /^去掉 @/ })).toHaveCount(2);
    await expect(scope).toContainText(
      "Lv2 及以上的人，或指定的 2 位，都能领。",
    );
    await sheet.getByRole("button", { name: "完成" }).click();
    await page.getByRole("button", { name: "存草稿" }).first().click();
    await expectDraftSaved(page);
    expect(sent[0]?.activity.scope).toEqual({
      levels: [2, 3, 4],
      users: [
        { username: "XiaoMan", linuxDoId: null },
        { username: "newcomer", linuxDoId: null },
      ],
    });
  });

  test("领取范围：批量导入，粘贴一串用户名一次查、一次加", async ({ page }) => {
    await mockSession(page, viewer);
    await mockMerchants(page, [merchant]);
    const sent = await mockCreate(page);
    const asked: string[][] = [];
    await page.route("**/api/people/batch?**", (route) => {
      const names = new URL(route.request().url()).searchParams.getAll(
        "username",
      );
      asked.push(names);
      return route.fulfill({
        json: {
          people: names.includes("xiaoman")
            ? [
                {
                  linuxDoId: "730001",
                  username: "XiaoMan",
                  displayName: "小满",
                  avatarUrl: null,
                },
              ]
            : [],
        },
      });
    });
    await openApp(page, "/new");
    await fillRandom(page);
    await page.getByRole("button", { name: /更多设置/ }).click();
    const sheet = page.getByRole("dialog", { name: "更多设置" });
    const scope = sheet.getByRole("region", { name: "领取范围" });
    await scope.getByRole("button", { name: /^限定/ }).click();
    await scope.getByRole("button", { name: "批量导入" }).click();
    const batch = page.getByRole("dialog", { name: "批量导入指定的人" });
    await batch
      .getByLabel("用户名")
      .fill(
        "@XiaoMan, newcomer\nhttps://linux.do/u/third/summary 张三 xiaoman",
      );
    await expect(batch).toContainText(
      "灰色的 2 人还没来过本站，等对方登录时按用户名认出来。",
    );
    await expect(batch).toContainText("这些不是用户名，不会加：张三");
    // All of them in one request.
    expect(asked).toEqual([["newcomer", "third", "xiaoman"]]);
    await batch.getByRole("button", { name: "添加 3 人" }).click();
    await expect(batch).toBeHidden();
    await expect(scope.getByRole("button", { name: /^去掉 @/ })).toHaveCount(3);
    await expect(scope).toContainText("只有指定的 3 位能领。");
    // Pasted again, nobody is added twice.
    await scope.getByRole("button", { name: "批量导入" }).click();
    await batch.getByLabel("用户名").fill("NEWCOMER");
    await expect(batch).toContainText("已经加过的 1 人不再加。");
    await batch.getByRole("button", { name: "返回" }).click();
    await expect(batch).toBeHidden();
    await sheet.getByRole("button", { name: "完成" }).click();
    await page.getByRole("button", { name: "存草稿" }).first().click();
    await expectDraftSaved(page);
    expect(sent[0]?.activity.scope).toEqual({
      users: [
        { username: "XiaoMan", linuxDoId: null },
        { username: "newcomer", linuxDoId: null },
        { username: "third", linuxDoId: null },
      ],
    });
  });

  test("批量导入：从网址读取，名单填进输入框，加进去以后不再读；读不到说怎么办", async ({
    page,
  }) => {
    await mockSession(page, viewer);
    await mockMerchants(page, [merchant]);
    const sent = await mockCreate(page);
    await page.route("**/api/people/batch?**", (route) =>
      route.fulfill({ json: { people: [] } }),
    );
    const file = "https://raw.githubusercontent.com/me/lists/main/block.txt";
    let reads = 0;
    await page.route(file, (route) => {
      reads += 1;
      // Nothing of the one who asks goes along.
      expect(route.request().headers()).not.toHaveProperty("cookie");
      expect(route.request().headers()).not.toHaveProperty("referer");
      return route.fulfill({
        headers: { "access-control-allow-origin": "*" },
        contentType: "text/plain",
        body: "# 黑名单\n@alice\nbob, carol\n张三\n",
      });
    });
    // A site that does not let others read it fails as one not reached
    // (a fulfilled route always allows it, so it is dropped here).
    await page.route("https://no-cors.example/list.txt", (route) =>
      route.abort(),
    );
    await page.route("https://page.example/**", (route) =>
      route.fulfill({
        headers: { "access-control-allow-origin": "*" },
        contentType: "text/html",
        body: "<!doctype html><p>alice</p>",
      }),
    );
    await openApp(page, "/new");
    await fillRandom(page);
    await page.getByRole("button", { name: /更多设置/ }).click();
    const sheet = page.getByRole("dialog", { name: "更多设置" });
    const scope = sheet.getByRole("region", { name: "领取范围" });
    const blocked = sheet.getByRole("region", { name: "黑名单" });
    await scope.getByRole("button", { name: /^限定/ }).click();
    // At the end of the line that names the list, in both.
    const open = blocked.getByRole("button", { name: "批量导入" });
    const twin = scope.getByRole("button", { name: "批量导入" });
    await expect(twin).toBeVisible();
    for (const [button, name] of [
      [twin, scope.getByText("指定的人", { exact: true })],
      [open, blocked.getByRole("heading", { name: "黑名单" })],
    ] as const) {
      // Once 限定 has opened.
      await expect
        .poll(async () => {
          const at = await button.boundingBox();
          const line = await name.boundingBox();
          if (!at || !line) return Number.POSITIVE_INFINITY;
          return Math.abs(at.y + at.height / 2 - line.y - line.height / 2);
        })
        .toBeLessThan(4);
    }
    expect((await open.boundingBox())?.x).toBeCloseTo(
      (await twin.boundingBox())?.x ?? 0,
      0,
    );
    await scope.getByRole("button", { name: /^所有人/ }).click();

    await open.click();
    const batch = page.getByRole("dialog", { name: "批量导入到黑名单" });
    const box = batch.getByLabel("用户名");
    const address = batch.getByLabel("从网址读取");
    const read = batch.getByRole("button", { name: "读取", exact: true });
    const cases: [string, string][] = [
      ["http://lists.example/a.txt", "请填 https:// 开头的网址。"],
      [
        "https://no-cors.example/list.txt",
        "读不到。网址打不开，或者对方网站不允许别的网站读取。请打开它，复制用户名粘贴到上面。",
      ],
      [
        "https://page.example/list",
        "这是一个网页，不是名单文件。请打开它，复制用户名粘贴到上面。",
      ],
    ];
    for (const [url, words] of cases) {
      await address.fill(url);
      await read.click();
      await expect(batch).toContainText(words);
      await expect(box).toHaveValue("");
    }
    // After what is there; a GitHub file's own page is read as the file.
    await box.fill("dave");
    await address.fill("https://github.com/me/lists/blob/main/block.txt");
    await address.press("Enter");
    await expect(batch).toContainText(
      "读到 3 个用户名，已经填进上面。另有 1 处不是用户名，没有填。",
    );
    await expect(box).toHaveValue("dave\nalice\nbob\ncarol");
    // As pasted ones: changed before they are added.
    await box.fill("dave\nalice\ncarol");
    await batch.getByRole("button", { name: "添加 3 人" }).click();
    await expect(batch).toBeHidden();
    await sheet.getByRole("button", { name: "完成" }).click();
    await page.getByRole("button", { name: "存草稿" }).first().click();
    await expectDraftSaved(page);
    expect(sent[0]?.activity.blocked).toEqual([
      { username: "dave", linuxDoId: null },
      { username: "alice", linuxDoId: null },
      { username: "carol", linuxDoId: null },
    ]);
    expect(reads).toBe(1);
  });

  test("领取范围：等级任意组合，不连着的分开写；全选不行", async ({ page }) => {
    await mockSession(page, viewer);
    await mockMerchants(page, [merchant]);
    const sent = await mockCreate(page);
    await openApp(page, "/new");
    await fillRandom(page);
    await page.getByRole("button", { name: /更多设置/ }).click();
    const sheet = page.getByRole("dialog", { name: "更多设置" });
    const scope = sheet.getByRole("region", { name: "领取范围" });
    await scope.getByRole("button", { name: /^限定/ }).click();
    const level = (name: string) =>
      scope.getByRole("button", { name: new RegExp(`^${name}`) });
    // One level alone.
    await level("Lv3").click();
    await expect(scope).toContainText("Lv3 的人能领。");
    // Two apart: each said, a 顿号 between, picked in any order.
    await level("Lv1").click();
    await expect(scope).toContainText("Lv1、Lv3 的人能领。");
    // Every level is everyone: it says so.
    for (const name of ["Lv0", "Lv2", "Lv4"]) await level(name).click();
    await expect(scope).toContainText("等级全选就等于所有人");
    // One off again (Lv2): two runs.
    await level("Lv2").click();
    await expect(level("Lv2")).toHaveAttribute("aria-pressed", "false");
    await expect(scope).toContainText("Lv0–1、Lv3–4 的人能领。");
    await expect(scope).not.toContainText("等级全选就等于所有人");
    await sheet.getByRole("button", { name: "完成" }).click();
    await page.getByRole("button", { name: "存草稿" }).first().click();
    await expectDraftSaved(page);
    expect(sent[0]?.activity.scope).toEqual({ levels: [0, 1, 3, 4] });
  });

  test("更多设置：关掉首页领取，加入红包广场跟着打开并锁住，摘要和保存的输入都带上", async ({
    page,
  }) => {
    await mockSession(page, viewer);
    await mockMerchants(page, [merchant]);
    const sent = await mockCreate(page);
    await openApp(page, "/new");
    await fillRandom(page);
    await page.getByRole("button", { name: /更多设置/ }).click();
    const sheet = page.getByRole("dialog", { name: "更多设置" });
    const home = sheet.getByRole("switch", { name: "首页领取" });
    const square = sheet.getByRole("switch", { name: "加入红包广场" });
    await expect(home).toHaveAttribute("aria-checked", "true");
    await expect(square).toHaveAttribute("aria-checked", "false");
    await expect(sheet).not.toContainText("领取者只能在红包页输入口令");
    await home.click();
    await expect(home).toHaveAttribute("aria-checked", "false");
    // A 口令 sent alone would match nothing: it says how to share.
    await expect(sheet).toContainText(
      "领取者只能在红包页输入口令。开放后请通过“分享”复制文案，文案中带有红包入口。",
    );
    // Found in 红包广场 by those without the link: it goes on, and stays.
    await expect(square).toHaveAttribute("aria-checked", "true");
    await expect(square).toBeDisabled();
    await expect(square).toHaveAccessibleDescription(
      "关闭首页领取的红包要加入红包广场，方便大家找到。",
    );
    await sheet.getByRole("button", { name: "完成" }).click();
    await expect(page.getByRole("button", { name: /更多设置/ })).toContainText(
      "关闭首页领取",
    );
    await page.getByRole("button", { name: "存草稿" }).first().click();
    await expectDraftSaved(page);
    expect(sent[0]?.activity).toMatchObject({
      forceDedicated: true,
      joinSquare: true,
    });
  });

  test("限时开奖：最晚开奖默认 180 秒，时长可以按秒填", async ({ page }) => {
    await mockSession(page, viewer);
    await mockMerchants(page, [merchant]);
    const sent = await mockCreate(page);
    await openApp(page, "/new");
    await page
      .getByRole("button", { name: /限时开奖/ })
      .first()
      .click();
    await expect(page.locator("#hb-draw-pool")).toBeVisible();
    await page.locator("#hb-draw-pool").fill("0.20");
    await page.locator("#hb-draw-winners").fill("1");
    await page.locator("#hb-draw-winners").press("Enter");
    const timing = page.locator("#hb-quiet-timing");
    await expect(timing).toContainText("开放后 180 秒内开奖");
    await timing.click();
    const units = page.getByRole("group", { name: "时长单位" });
    await expect(units.getByRole("button", { name: "秒" })).toHaveAttribute(
      "aria-pressed",
      "true",
    );
    await expect(page.locator("#hb-timing-value")).toHaveValue("180");
    await page.locator("#hb-timing-value").fill("90");
    await page.keyboard.press("Escape");
    await expect(timing).toContainText("开放后 90 秒内开奖");
    await page.getByLabel("口令 1").fill("开奖口令2026");
    await page.keyboard.press("Enter");
    await expect(page.locator("#hb-title")).toBeVisible();
    await page.getByRole("button", { name: "存草稿" }).first().click();
    await expect.poll(() => sent.length).toBe(1);
    expect(sent[0]?.activity).toMatchObject({
      deadline: { mode: "duration" },
      money: { mode: "timed_draw", countdownSeconds: 90 },
    });
  });

  test("截止时间没有秒：普通红包的时长单位从分钟起", async ({ page }) => {
    await mockSession(page, viewer);
    await mockMerchants(page, [merchant]);
    await openApp(page, "/new");
    await page
      .getByRole("button", { name: /拼手气/ })
      .first()
      .click();
    await page.locator("#hb-random-total").fill("0.30");
    await page.locator("#hb-random-count").fill("3");
    await page.keyboard.press("Enter");
    const timing = page.locator("#hb-quiet-timing");
    await expect(timing).toContainText("开放后 24 小时截止");
    await timing.click();
    await expect(
      page.getByRole("group", { name: "时长单位" }).getByRole("button"),
    ).toHaveText(["分钟", "小时", "天"]);
  });

  test("没收到保存结果：重试原提交，发的是同一个请求", async ({ page }) => {
    await mockSession(page, viewer);
    await mockMerchants(page, [merchant]);
    const sent = await mockCreate(page, 1);
    await openApp(page, "/new");
    await fillRandom(page);
    await page.getByRole("button", { name: "存草稿" }).first().click();
    await expect(
      shown(
        page,
        "还没确认有没有保存成功，点“重试原提交”再确认一次，不会重复保存。",
      ).first(),
    ).toBeVisible();
    await page.getByRole("button", { name: "重试原提交" }).first().click();
    await expectPath(page, `/🧧/${encodeActivityEmoji(createdId)}`);
    expect(sent).toHaveLength(2);
    expect(sent[1]?.requestId).toBe(sent[0]?.requestId);
  });

  test("定时开放：保存并开放的下拉选时间，更多设置里也有开放时间；定了以后主按钮是保存并定时，按钮上方写时间，存下再定时，落到红包页写已定时", async ({
    page,
  }) => {
    await mockSession(page, viewer);
    await mockMerchants(page, [merchant]);
    const sent = await mockCreate(page);
    await openApp(page, "/new");
    await fillRandom(page);
    const line = page.locator("#hb-schedule");
    // Not timed: no line; the way in is 保存并开放's arrow.
    await expect(line).toHaveCount(0);
    await expect(
      page.getByText("开放后奖励、参与方式和时间都不能再改，口令只能添加。"),
    ).toBeVisible();
    const arrow = page.getByRole("button", { name: "更多开放方式" }).first();
    await arrow.click();
    await expect(page.getByRole("menuitem")).toHaveText(["定时开放…"]);
    await page.getByRole("menuitem", { name: "定时开放…" }).click();
    const dialog = page.getByRole("dialog", { name: "定时开放" });
    await expect(
      dialog.getByText("按这台设备的时区。最早 5 分钟后，最晚 30 天后。"),
    ).toBeVisible();
    await expect(
      dialog.getByText(
        "到点自动开放。开放前，拿到链接的人能看到红包，但不能领。",
      ),
    ).toBeVisible();
    await expect(dialog.getByRole("button", { name: "不定时了" })).toHaveCount(
      0,
    );
    // datetime-local's value, in this device's zone.
    const local = (at: Date) =>
      new Date(at.getTime() - at.getTimezoneOffset() * 60_000)
        .toISOString()
        .slice(0, 16);
    const input = dialog.locator("#hb-schedule-at");
    await input.fill(local(new Date(Date.now() + 2 * 60_000)));
    await dialog.getByRole("button", { name: "好" }).click();
    await expect(shown(page, "开放时间要在 5 分钟以后。")).toBeVisible();
    await input.fill(local(new Date(Date.now() + 31 * 86_400_000)));
    await dialog.getByRole("button", { name: "好" }).click();
    await expect(shown(page, "最晚定到 30 天以后。")).toBeVisible();
    const tomorrow = new Date();
    tomorrow.setDate(tomorrow.getDate() + 1);
    tomorrow.setHours(20, 0, 0, 0);
    await input.fill(local(tomorrow));
    await dialog.getByRole("button", { name: "好" }).click();
    await expect(dialog).toBeHidden();
    await expect(line).toHaveText("开放：明天 20:00改");
    // The arrow now changes it or drops it; dropping it needs no asking.
    await arrow.click();
    await expect(page.getByRole("menuitem")).toHaveText([
      "改开放时间…",
      "不定时了",
    ]);
    await page.getByRole("menuitem", { name: "不定时了" }).click();
    await expect(line).toHaveCount(0);
    await expect(
      page.getByRole("button", { name: "保存并开放" }).first(),
    ).toBeVisible();
    // 更多设置's 开放时间: the same dialog, over it.
    await page
      .getByRole("button", { name: /更多设置/ })
      .first()
      .click();
    const sheet = page.getByRole("dialog", { name: "更多设置" });
    const openAt = sheet.getByRole("button", { name: /开放时间/ });
    await expect(openAt).toContainText("保存后马上开放");
    await openAt.click();
    await input.fill(local(tomorrow));
    await dialog.getByRole("button", { name: "好" }).click();
    await expect(dialog).toBeHidden();
    await expect(openAt).toContainText("明天 20:00");
    await page.keyboard.press("Escape");
    await expect(sheet).toBeHidden();
    await expect(line).toHaveText("开放：明天 20:00改");
    await expect(
      page.getByText(
        "定时以后奖励、参与方式和时间就不能再改，口令只能添加，要改先取消定时。",
      ),
    ).toBeVisible();
    // 改 opens it again, with 不定时了.
    await line.click();
    await expect(
      dialog.getByRole("button", { name: "不定时了" }),
    ).toBeVisible();
    await dialog.getByRole("button", { name: "取消" }).click();
    const timing = page.waitForRequest((request) =>
      request.url().endsWith(`/api/me/activities/${createdId}/schedule`),
    );
    await page.getByRole("button", { name: "保存并定时" }).first().click();
    // Saved as a draft, then timed.
    expect((await timing).postDataJSON()).toEqual({
      version: 1,
      at: tomorrow.toISOString(),
    });
    await expectPath(page, `/🧧/${encodeActivityEmoji(createdId)}`);
    expect(sent).toHaveLength(1);
    const author = page.locator("[data-hb-part=author]");
    await expect(author.getByText("已定时", { exact: true })).toBeVisible();
    await expect(
      author.getByText(
        "明天 20:00 自动开放。开放前，拿到链接的人能看到这一页，到点才能领取。",
      ),
    ).toBeVisible();
    await expect(
      author.getByRole("button", { name: "取消定时" }),
    ).toBeVisible();
    // 分享 opens by itself for what is open, not for what is timed (05 §12b).
    await page.waitForTimeout(2_000);
    await expect(page.getByRole("dialog")).toHaveCount(0);
  });

  test("定时开放的草稿在编辑页：待开放，钱和规则锁住，删除草稿换成取消定时", async ({
    page,
  }) => {
    await mockSession(page, viewer);
    await mockMerchants(page, [merchant]);
    const at = new Date();
    at.setDate(at.getDate() + 1);
    at.setHours(20, 0, 0, 0);
    const timed: ManagedActivity = {
      ...managed({
        ...emptyActivityInput(),
        title: "明晚的红包",
        merchantId,
        passwords: ["表单口令2026"],
        money: { mode: "fixed", totalAmount: "0.30", count: 3 },
      }),
      version: 4,
      scheduledOpenAt: at.toISOString(),
    };
    await page.route(`**/api/me/activities/${createdId}`, (route) =>
      route.fulfill({ json: { activity: timed } }),
    );
    await page.route(`**/api/activities/${createdId}`, (route) =>
      route.fulfill({
        json: {
          activity: {
            id: createdId,
            title: timed.title,
            rewardType: "ldc",
            participationMode: "password",
            status: "draft",
            author: timed.author,
            forceDedicated: false,
            topicUrl: null,
            openedAt: null,
            deadlineAt: null,
            quantity: { mode: "exact", total: 3, claimed: 0, remaining: 3 },
            beforeInfo: "",
            scheduledOpenAt: at.toISOString(),
          },
        },
      }),
    );
    const cancels: unknown[] = [];
    await page.route(`**/api/me/activities/${createdId}/schedule`, (route) => {
      cancels.push(route.request().postDataJSON());
      return route.fulfill({ status: 503, json: { error: {} } });
    });
    await openApp(page, `/🧧/${encodeActivityEmoji(createdId)}/📝`);
    const tag = page.getByText("待开放", { exact: true });
    await expect(tag).toBeVisible();
    await tag.hover();
    await expect(
      shown(
        page,
        "和开放后一样，奖励、怎么领、领取范围、附带网页和时间都不能改，口令只能添加；要改这些，先取消定时。",
      ),
    ).toBeVisible();
    // The money and the rules: as once it is open.
    await expect(
      page.getByRole("button", { name: /^第 2 步 .*，定时以后不能修改/ }),
    ).toBeVisible();
    await expect(page.getByRole("button", { name: "删除草稿" })).toHaveCount(0);
    await page.getByRole("button", { name: "取消定时" }).first().click();
    const confirm = page.getByRole("dialog", { name: "取消定时？" });
    await expect(
      confirm.getByText("取消后退回草稿，到点不会自动开放。"),
    ).toBeVisible();
    // Not taken back: the timing stays, and it can be tried again.
    await confirm.getByRole("button", { name: "取消定时" }).click();
    await expect(
      confirm.getByText(
        "取消没有完成：网络或服务出了问题，定时还在。可以再试一次。",
      ),
    ).toBeVisible();
    await expect(
      confirm.getByRole("button", { name: "再试一次" }),
    ).toBeVisible();
    expect(cancels).toEqual([{ version: 4, at: null }]);
  });

  test("附带网页开放后到结束前只读，结束后又能改", async ({ page }) => {
    await mockSession(page, { ...viewer, balance: true });
    await mockMerchants(page, [], {
      enabled: true,
      available: true,
      availableMinor: 1000,
      page: true,
    });
    let status: ManagedActivity["status"] = "active";
    const input = {
      ...emptyActivityInput(),
      title: "带网页的红包",
      funding: "balance" as const,
      merchantId: "",
      passwords: ["表单口令2026"],
      money: { mode: "fixed" as const, totalAmount: "0.30", count: 3 },
      pageUrl: "https://example.com/a",
    };
    const base = managed(input);
    const saved: Record<string, unknown>[] = [];
    await page.route(`**/api/me/activities/${createdId}`, (route) => {
      const request = route.request();
      if (request.method() !== "GET")
        saved.push(request.postDataJSON().activity);
      return route.fulfill({
        json: {
          activity: { ...base, status, version: 3, openedAt: base.createdAt },
        },
      });
    });
    await page.route(`**/api/activities/${createdId}`, (route) =>
      route.fulfill({
        json: {
          activity: {
            id: createdId,
            title: input.title,
            rewardType: "ldc",
            participationMode: "password",
            status,
            author: base.author,
            forceDedicated: false,
            topicUrl: null,
            openedAt: base.createdAt,
            deadlineAt: null,
            quantity: { mode: "exact", total: 3, claimed: 0, remaining: 3 },
            beforeInfo: "",
          },
        },
      }),
    );
    await page.route("**/api/me/attached-page/check**", (route) =>
      route.fulfill({ json: { embeddable: "yes" } }),
    );
    const fieldOf = async () => {
      await page.getByRole("button", { name: /更多设置/ }).click();
      const sheet = page.getByRole("dialog", { name: "更多设置" });
      return {
        field: sheet.getByRole("region", { name: "附带网页" }),
        input: sheet.locator("#hb-page"),
        byItself: sheet.getByRole("switch", { name: "打开红包页时自动打开" }),
      };
    };
    await openApp(page, `/🧧/${encodeActivityEmoji(createdId)}/📝`);
    let { field, input: address, byItself } = await fieldOf();
    await expect(field).toContainText(
      "结束后才能改。说明里写 [文字](#附带网页) 会显示成打开它的按钮。",
    );
    await expect(address).not.toBeEditable();
    await expect(byItself).toBeDisabled();

    status = "ended";
    await page.keyboard.press("Escape");
    await page.reload();
    ({ field, input: address, byItself } = await fieldOf());
    await expect(field).toContainText(
      "选填。红包页旁边会显示这个网页（手机上在底部），比如题目、规则或排行榜。说明里写 [文字](#附带网页) 会显示成打开它的按钮。",
    );
    await expect(field).not.toContainText("不能改");
    await expect(address).toBeEditable();
    await expect(byItself).toBeEnabled();
    await address.fill("https://example.com/b");
    await expect(address).toHaveValue("https://example.com/b");
    // Saved, the new address goes with it (it did not, at first).
    await page.keyboard.press("Escape");
    await page.getByRole("button", { name: "保存修改" }).click();
    await expect.poll(() => saved.length).toBe(1);
    expect(saved[0]).toMatchObject({
      pageUrl: "https://example.com/b",
      pageAutoOpen: false,
    });
  });

  test("口令红包开放后：已有的口令只读，还能再加，存下的输入加在后面；结束后不能再加", async ({
    page,
  }) => {
    await mockSession(page, { ...viewer, balance: true });
    await mockMerchants(page, [], {
      enabled: true,
      available: true,
      availableMinor: 1000,
    });
    let status: ManagedActivity["status"] = "active";
    const input = {
      ...emptyActivityInput(),
      title: "进行中的口令红包",
      funding: "balance" as const,
      merchantId: "",
      passwords: ["表单口令2026"],
      money: { mode: "fixed" as const, totalAmount: "0.30", count: 3 },
    };
    const base = managed(input);
    const saved: Record<string, unknown>[] = [];
    await page.route(`**/api/me/activities/${createdId}`, (route) => {
      const request = route.request();
      if (request.method() !== "GET")
        saved.push(request.postDataJSON().activity);
      return route.fulfill({
        json: {
          activity: { ...base, status, version: 3, openedAt: base.createdAt },
        },
      });
    });
    await page.route(`**/api/activities/${createdId}`, (route) =>
      route.fulfill({
        json: {
          activity: {
            id: createdId,
            title: input.title,
            rewardType: "ldc",
            participationMode: "password",
            status,
            author: base.author,
            forceDedicated: false,
            topicUrl: null,
            openedAt: base.createdAt,
            deadlineAt: null,
            quantity: { mode: "exact", total: 3, claimed: 0, remaining: 3 },
            beforeInfo: "",
          },
        },
      }),
    );
    await openApp(page, `/🧧/${encodeActivityEmoji(createdId)}/📝`);
    // Not shut like the money's step: it opens, the 口令 it has read-only.
    const step = page.getByRole("button", { name: /^第 3 步/ });
    await expect(step).not.toHaveAccessibleName(/开放后不能修改/);
    await step.click();
    await expect(page.getByLabel("口令 1", { exact: true })).toHaveValue(
      "表单口令2026",
    );
    await expect(page.getByLabel("口令 1", { exact: true })).not.toBeEditable();
    await expect(page.getByRole("button", { name: "删除口令 1" })).toHaveCount(
      0,
    );
    await expect(
      page.getByText("开放后只能添加口令，别的不能修改。"),
    ).toBeVisible();
    await expect(
      page.getByText(
        "6–32 个字：汉字、英文字母或数字，区分大小写。保存后马上能用，之前输过这个口令的人要再输一次。红包结束、口令公开时，会标出哪些是开放后添加的。",
      ),
    ).toBeVisible();
    await page.getByRole("button", { name: "再加一个" }).click();
    await page.getByLabel("口令 2", { exact: true }).fill("后加的口令2026");
    await expect(
      page.getByRole("button", { name: "删除口令 2" }),
    ).toBeVisible();
    await page.getByRole("button", { name: "保存修改" }).click();
    await expect.poll(() => saved.length).toBe(1);
    expect(saved[0]).toMatchObject({
      passwords: ["表单口令2026", "后加的口令2026"],
    });

    status = "ended";
    await page.reload();
    await page.getByRole("button", { name: /^第 3 步/ }).click();
    await expect(page.getByText("开放后不能修改。").first()).toBeVisible();
    await expect(page.getByRole("button", { name: "再加一个" })).toHaveCount(0);
  });

  test("从哪发：没有商户、有🐟额就默认🐟额；卡片不变灰，选中的那种下面一行写现状和按钮，超过可用当场说，存下的输入不带商户", async ({
    page,
  }) => {
    await mockSession(page, { ...viewer, balance: true });
    await mockMerchants(page, [], {
      enabled: true,
      available: true,
      availableMinor: 1234,
    });
    const sent = await mockCreate(page);
    await openApp(page, "/new");
    await page
      .getByRole("button", { name: /拼手气/ })
      .first()
      .click();
    const fish = page.getByRole("button", { name: /^🐟额/ });
    await expect(fish).toHaveAttribute("aria-pressed", "true");
    await expect(fish).toContainText("领到的进领取者的🐟额");
    await expect(shown(page, "可用 12.34 🐟")).toBeVisible();
    await expect(page.getByRole("link", { name: "去🐟额" })).toBeVisible();
    // The merchant's card only says what it is, and can be picked.
    const merchant = page.getByRole("button", { name: /^LDC 商户/ });
    await expect(merchant).toBeEnabled();
    await expect(merchant).not.toContainText("还没有配置");
    await merchant.click();
    await expect(shown(page, "还没有配置 LDC 商户")).toBeVisible();
    await page.getByRole("button", { name: "配置商户" }).click();
    const dialog = page.getByRole("dialog", { name: "配置商户" });
    await expect(dialog.getByLabel("Client ID")).toBeVisible();
    await expect(dialog.getByLabel("商户密钥")).toBeVisible();
    await dialog.getByRole("button", { name: "返回" }).click();
    await expect(dialog).toHaveCount(0);
    await fish.click();
    await expect(
      page.getByText(/Credit 站会按你在 Credit 站的等级扣分发费/),
    ).toHaveCount(0);
    await page.locator("#hb-random-total").fill("20");
    await page.locator("#hb-random-count").fill("3");
    await expect(
      shown(page, "可用只有 12.34 🐟，不够发这个红包"),
    ).toBeVisible();
    await page.locator("#hb-random-total").fill("0.30");
    await expect(shown(page, "可用 12.34 🐟")).toBeVisible();
    await page.keyboard.press("Enter");
    await page.getByLabel("口令 1").fill("表单口令2026");
    await page.keyboard.press("Enter");
    await expect(page.locator("#hb-title")).toBeVisible();
    await page.getByRole("button", { name: "存草稿" }).first().click();
    await expect.poll(() => sent.length).toBe(1);
    expect(sent[0]?.activity).toMatchObject({
      funding: "balance",
      merchantId: "",
      money: { mode: "random", totalAmount: "0.30", count: 3 },
    });
  });

  test("三方积分详情页的“用它发红包”：/new?points= 打开就选好这种积分，有🐟额也不换成🐟额", async ({
    page,
  }) => {
    await mockStars(page, { available: 1234_00, committed: 0, unsure: 0 });
    const sent = await mockCreate(page);
    await openApp(page, `/new?points=${starsId}`);
    await page
      .getByRole("button", { name: /拼手气/ })
      .first()
      .click();
    const points = page.getByRole("button", { name: /更换/ });
    await expect(points).toHaveAttribute("aria-pressed", "true");
    await expect(points).toContainText("星星");
    await expect(
      shown(page, "可用 1,234 星星，将从 @viewer 的账户扣"),
    ).toBeVisible();
    await page.locator("#hb-random-total").fill("30");
    await page.locator("#hb-random-count").fill("3");
    await page.keyboard.press("Enter");
    await page.getByLabel("口令 1").fill("表单口令2026");
    await page.keyboard.press("Enter");
    await expect(page.locator("#hb-title")).toBeVisible();
    await page.getByRole("button", { name: "存草稿" }).first().click();
    await expect.poll(() => sent.length).toBe(1);
    expect(sent[0]?.activity).toMatchObject({
      funding: "points",
      pointsSystemId: starsId,
    });
  });

  test("三方积分不够发：别的红包还要发多少；只差在还没确定的，说请稍后再试", async ({
    page,
  }) => {
    await mockStars(page, {
      available: 60_00,
      committed: 40_00,
      unsure: 30_00,
    });
    await openApp(page, `/new?points=${starsId}`);
    await page
      .getByRole("button", { name: /拼手气/ })
      .first()
      .click();
    await page.locator("#hb-random-count").fill("3");
    await page.locator("#hb-random-total").fill("20");
    await expect(
      shown(page, "可用 60 星星，将从 @viewer 的账户扣"),
    ).toBeVisible();
    await page.locator("#hb-random-total").fill("50");
    await expect(
      shown(page, "可用 60 星星，你其他红包还有 40 星星没发完，请稍后再试"),
    ).toBeVisible();
    await page.locator("#hb-random-total").fill("51");
    await expect(
      shown(page, "可用 60 星星，你其他红包还要发 40 星星，不够发这个红包"),
    ).toBeVisible();
  });

  test("还没有商户：发多少里一行提示，配置商户在叠层窗口里；草稿照样存", async ({
    page,
  }) => {
    await mockSession(page, viewer);
    await mockMerchants(page, []);
    const sent = await mockCreate(page);
    await openApp(page, "/new");
    // Not over the whole form: where the money is set.
    await expect(page.getByText(/还没有配置 LDC 商户/)).toHaveCount(0);
    await page
      .getByRole("button", { name: /拼手气/ })
      .first()
      .click();
    await expect(shown(page, "还没有配置 LDC 商户")).toBeVisible();
    await page.getByRole("button", { name: "配置商户" }).click();
    const dialog = page.getByRole("dialog", { name: "配置商户" });
    await expect(dialog.getByLabel("商户名称")).toHaveValue("默认商户");
    await expect(dialog.getByRole("button", { name: "怎么填" })).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(dialog).toHaveCount(0);
    await page.locator("#hb-random-total").fill("0.30");
    await page.locator("#hb-random-count").fill("3");
    await page.keyboard.press("Enter");
    await page.getByLabel("口令 1").fill("表单口令2026");
    await page.keyboard.press("Enter");
    await expect(page.locator("#hb-title")).toBeVisible();
    await page.getByRole("button", { name: "存草稿" }).first().click();
    await expect.poll(() => sent.length).toBe(1);
    // 商户直发 leaves funding out, as before 🐟额红包; no merchant yet.
    expect(sent[0]?.activity.funding).toBeUndefined();
    expect(sent[0]?.activity).toMatchObject({ merchantId: "" });
  });
});

// 也发一个 and 再发一个同样的 (docs/play-again-design.md §2): /new opened
// on a 玩法, or on one's own sent 红包.
test.describe("发红包：带着玩法打开", () => {
  test("也发一个：/new?mode=timed_draw&participation=direct 打开就是限时开奖", async ({
    page,
  }) => {
    await mockSession(page, viewer);
    await mockMerchants(page, [merchant]);
    await openApp(page, "/new?mode=timed_draw&participation=direct");
    await expect(
      page.getByRole("button", { name: /^限时开奖/ }),
    ).toHaveAttribute("aria-pressed", "true");
    // A 玩法 there is not is left alone.
    await openApp(page, "/new?mode=lottery");
    await expect(page.getByRole("button", { name: /^拼手气/ })).toHaveAttribute(
      "aria-pressed",
      "true",
    );
  });

  test("/new?mode=code 打开就是代码判定；暂时关闭时停在第 1 步说明，换一个玩法就能往下", async ({
    page,
  }) => {
    await mockSession(page, viewer);
    await mockMerchants(page, [merchant], {
      enabled: false,
      available: false,
      availableMinor: 0,
      code: { deploysLeft: 2, deployLimit: 2 },
    });
    const code = page.getByRole("button", { name: /^代码判定/ });
    const next = page.getByRole("button", { name: "下一步" }).first();
    await openApp(page, "/new?mode=code");
    await expect(code).toHaveAttribute("aria-pressed", "true");
    await next.click();
    await expect(
      page.getByRole("heading", { name: /^第 2 步，共 4 步/ }),
    ).toBeVisible();
    // Its switch is off.
    await mockMerchants(page, [merchant]);
    await openApp(page, "/new?mode=code");
    await expect(code).toHaveAttribute("aria-pressed", "true");
    await expect(code).toContainText("暂时关闭");
    const why = page.getByText("代码判定红包暂时关闭，请换一个玩法。");
    await expect(why).toHaveCount(1);
    await next.click();
    await expect(page.getByRole("alert")).toHaveText(
      "代码判定红包暂时关闭，请换一个玩法。",
    );
    await expect(
      page.getByRole("heading", { name: /^第 1 步，共 4 步/ }),
    ).toBeVisible();
    await page.getByRole("button", { name: /^拼手气/ }).click();
    await expect(page.locator("#hb-random-total")).toBeVisible();
    await expect(why).toHaveCount(0);
  });

  test("游戏的设置页带来的：/new?page= 填好附带网页并自动打开，“更多设置”那行写着域名，不合规矩的地址不认", async ({
    page,
  }) => {
    await mockSession(page, viewer);
    await mockMerchants(page, [merchant], {
      enabled: false,
      available: false,
      availableMinor: 0,
      page: true,
    });
    const sent = await mockCreate(page);
    await page.route("**/api/me/attached-page/check**", (route) =>
      route.fulfill({ json: { embeddable: "yes" } }),
    );
    const at = (address: string) =>
      `/new?mode=random&participation=password&page=${encodeURIComponent(address)}`;
    await openApp(page, at("https://Game.Example.com/r/abc"));
    await fillRandom(page);
    await expect(page.getByRole("button", { name: /更多设置/ })).toContainText(
      "附带网页 game.example.com",
    );
    await page.getByRole("button", { name: "存草稿" }).first().click();
    await expectDraftSaved(page);
    expect(sent[0]?.activity).toMatchObject({
      participationMode: "password",
      pageUrl: "https://game.example.com/r/abc",
      pageAutoOpen: true,
    });
    await openApp(page, at("http://game.example.com/"));
    await fillRandom(page);
    await expect(
      page.getByRole("button", { name: /更多设置/ }),
    ).not.toContainText("example.com");
  });

  test("游戏的设置页带来的：标题、三处说明和口令填好，# 后面的不留在地址里，也不跟着登录发出去", async ({
    page,
  }) => {
    const query = `/new?${new URLSearchParams({
      mode: "random",
      participation: "password",
      page: "https://game.example.com/r/abc",
      title: "3.10",
    })}`;
    const notes = {
      beforeInfo: "跟到结束就能拿到口令。\n\nA&B=1+1，100% #1",
      afterClaimInfo: "恭喜",
      afterEndInfo: "[看轨迹图](#附带网页)",
    };
    await mockSession(page, null);
    await mockMerchants(page, [merchant], {
      enabled: false,
      available: false,
      availableMinor: 0,
      page: true,
    });
    const sent = await mockCreate(page);
    await page.route("**/api/me/attached-page/check**", (route) =>
      route.fulfill({ json: { embeddable: "yes" } }),
    );
    let asked = "";
    await page.route("**/api/auth/login**", (route) => {
      asked = route.request().url();
      return route.fulfill({ status: 204 });
    });
    await openApp(
      page,
      `${query}#${new URLSearchParams({ password: "跟住橘猫2026", ...notes })}`,
    );
    await expect(page.getByText("登录后可以使用。")).toBeVisible();
    expect(new URL(page.url()).hash).toBe("");
    await page
      .getByRole("main")
      .getByRole("button", { name: "登录" })
      .first()
      .click();
    await page
      .getByRole("button", { name: /LINUX DO/ })
      .first()
      .click();
    await expect.poll(() => asked).toContain("returnTo=");
    expect(decodeURIComponent(asked)).not.toContain("跟住橘猫");
    expect(decodeURIComponent(asked)).not.toContain("beforeInfo");
    // Away to sign in and back, in the same tab.
    await page.goto("about:blank");
    await mockSession(page, viewer);
    await openApp(page, new URL(asked).searchParams.get("returnTo") ?? "");
    await fillRandom(page, { password: null });
    await expect(page.locator("#hb-title")).toHaveValue("3.10");
    // What came folded away in 更多设置 is named, the page by its whole host,
    // until it is changed.
    const brought = page.getByText(/^链接带来了/);
    await expect(brought).toContainText(
      "链接带来了附带网页 game.example.com、领取后附言、结束说明，开放前请看一遍。",
    );
    await brought.getByRole("button", { name: "去看" }).click();
    const settings = page.getByRole("dialog");
    await settings.getByRole("button", { name: /领取后附言 恭喜/ }).click();
    await expect(settings.locator("#hb-after-claim-info")).toHaveValue("恭喜");
    await settings.locator("#hb-after-claim-info").fill("");
    await page
      .getByRole("dialog", { name: "领取后附言" })
      .getByRole("button", { name: "完成" })
      .click();
    await page
      .getByRole("dialog", { name: "更多设置" })
      .getByRole("button", { name: "完成" })
      .click();
    await expect(brought).toContainText(
      "链接带来了附带网页 game.example.com、结束说明，",
    );
    await page.getByRole("button", { name: "存草稿" }).first().click();
    await expectDraftSaved(page);
    expect(sent[0]?.activity).toMatchObject({
      title: "3.10",
      passwords: ["跟住橘猫2026"],
      pageUrl: "https://game.example.com/r/abc",
      ...notes,
      afterClaimInfo: "",
    });
    // Another link in the same tab has none of it.
    await openApp(page, "/new?mode=random&participation=password");
    await fillRandom(page);
    await expect(page.locator("#hb-title")).toHaveValue("");
    await expect(page.getByText(/^链接带来了/)).toHaveCount(0);
  });

  test("游戏的设置页带来的：# 后面的只归那一次打开的，换了口令再打开就换，别的链接拿不到，没跟过来就说明", async ({
    page,
    context,
  }) => {
    await mockSession(page, viewer);
    await mockMerchants(page, [merchant]);
    const bare = "/new?mode=random&participation=password";
    const first = page.getByLabel("口令 1");
    const lost = page.getByText(/链接里的口令和说明没有跟到这个标签页/);
    const toPassword = async () => {
      await page
        .getByRole("button", { name: /拼手气/ })
        .first()
        .click();
      await page.locator("#hb-random-total").fill("0.30");
      await page.locator("#hb-random-count").fill("3");
      await page.keyboard.press("Enter");
      await expect(first).toBeVisible();
    };
    await openApp(page, `${bare}#password=口令甲甲甲甲甲&beforeInfo=说明甲`);
    await toPassword();
    await expect(first).toHaveValue("口令甲甲甲甲甲");
    const one = page.url();
    // The same address but for its #: the browser does not load it again.
    await page.evaluate((href) => {
      location.href = href;
    }, `${bare}#password=口令乙乙乙乙乙`);
    await expect(page.locator("#hb-random-total")).toHaveCount(0);
    await toPassword();
    await expect(first).toHaveValue("口令乙乙乙乙乙");
    // Back to the first by its own address, in the same tab.
    await openApp(page, one);
    await toPassword();
    await expect(first).toHaveValue("口令甲甲甲甲甲");
    await expect(lost).toHaveCount(0);
    // 也发一个 has the same address without a 口令: it gets none.
    await openApp(page, bare);
    await toPassword();
    await expect(first).toHaveValue("");
    await expect(lost).toHaveCount(0);
    // Its address in another tab has the mark, not what it stood for.
    const other = await context.newPage();
    await mockSession(other, viewer);
    await mockMerchants(other, [merchant]);
    await openApp(other, one);
    await expect(
      other.getByText(/链接里的口令和说明没有跟到这个标签页/),
    ).toBeVisible();
    // Encoded once more on the way, = and all: still read, and off the address.
    await openApp(
      page,
      `${bare}#${encodeURIComponent(`password=${encodeURIComponent("口令丙丙丙丙丙")}`)}`,
    );
    expect(new URL(page.url()).hash).toBe("");
    await toPassword();
    await expect(first).toHaveValue("口令丙丙丙丙丙");
  });

  test("登录失效前填的内容，不盖掉另一个链接带来的，直接打开发红包页还在", async ({
    page,
  }) => {
    await mockSession(page, viewer);
    await mockMerchants(page, [merchant]);
    const at = (title: string) =>
      `/new?${new URLSearchParams({ mode: "random", participation: "password", title })}#password=跟住橘猫2026`;
    await openApp(page, at("跟住那只猫 · 简单"));
    await fillRandom(page, { password: null });
    await page.locator("#hb-title").fill("填到一半");
    // The sign-in ends under the form: the save says so.
    await mockSession(page, null);
    await page.route("**/api/activities", (route) =>
      route.request().method() === "POST"
        ? route.fulfill({
            status: 401,
            json: { error: { code: "AUTH_REQUIRED", message: "" } },
          })
        : route.fallback(),
    );
    await page.getByRole("button", { name: "存草稿" }).first().click();
    await expect(page.getByText(/登录已失效。重新登录后/)).toBeVisible();
    // Signed in again, but by another link: that one's 红包.
    await mockSession(page, viewer);
    await openApp(page, at("跟住那只猫 · 困难"));
    await fillRandom(page, { password: null });
    await expect(page.locator("#hb-title")).toHaveValue("跟住那只猫 · 困难");
    await expect(page.getByText(/登录失效前填的内容/)).toHaveCount(0);
    // Its own page has it back.
    await openApp(page, "/new");
    await expect(page.getByText(/登录失效前填的内容已恢复/)).toBeVisible();
    await page
      .getByRole("button", { name: /拼手气/ })
      .first()
      .click();
    await expect(page.locator("#hb-random-total")).toHaveValue("0.30");
    await page.locator("#hb-random-total").press("Enter");
    await page.getByLabel("口令 1").press("Enter");
    await expect(page.locator("#hb-title")).toHaveValue("填到一半");
  });

  test("回到标签页时身份没查成：账号和填到一半的表单都在，之后自己再查；真的退出了才要登录", async ({
    page,
  }) => {
    await page.clock.install();
    await mockSession(page, viewer);
    await mockMerchants(page, [merchant]);
    await openApp(page, "/new?mode=random&participation=password");
    await page
      .getByRole("button", { name: /拼手气/ })
      .first()
      .click();
    const total = page.locator("#hb-random-total");
    await total.fill("0.30");
    // Back at the tab, the network not there yet.
    let asked = 0;
    let answer: "none" | "out" = "none";
    await page.route("**/api/session", (route) => {
      asked += 1;
      return answer === "none"
        ? route.abort()
        : route.fulfill({
            json: { user: null, csrfToken: null, attemptCooldown: null },
          });
    });
    const avatar = `${viewer.displayName}，打开用户卡片`;
    await page.evaluate(() => window.dispatchEvent(new Event("focus")));
    await expect.poll(() => asked).toBeGreaterThan(0);
    await page.clock.runFor(1_000);
    await expect(identityButton(page)).toHaveAccessibleName(avatar);
    await expect(total).toHaveValue("0.30");
    // Asked again by itself; still no answer, still as it was.
    const before = asked;
    await page.clock.runFor(20_000);
    await expect.poll(() => asked).toBeGreaterThan(before);
    await expect(total).toHaveValue("0.30");
    // An answer: signed out elsewhere meanwhile.
    answer = "out";
    await page.clock.runFor(20_000);
    await expect(page.getByText(/登录已失效。重新登录后/)).toBeVisible();
    await expect(identityButton(page)).toHaveAccessibleName("登录");
  });

  test("手机上几个口令都要优化：输入框让出位置，卡片不会被撑宽、右边不会切掉", async ({
    page,
  }) => {
    await mockSession(page, viewer);
    await mockMerchants(page, [merchant]);
    await page.setViewportSize({ width: 320, height: 740 });
    await openApp(page, "/new?mode=random&participation=password");
    await page
      .getByRole("button", { name: /拼手气/ })
      .first()
      .click();
    await page.locator("#hb-random-total").fill("0.30");
    await page.locator("#hb-random-count").fill("3");
    await page.getByRole("button", { name: "下一步" }).click();
    await page.getByLabel("口令 1", { exact: true }).fill("周末，口令2026");
    await page.getByRole("button", { name: "再加一个" }).click();
    await page.getByLabel("口令 2", { exact: true }).fill("周末，红包2026");
    for (const width of [320, 390]) {
      await page.setViewportSize({ width, height: 740 });
      for (const name of ["优化口令 1", "删除口令 1", "优化口令 2"]) {
        const button = page.getByRole("button", { name });
        await expect(button).toBeVisible();
        // The card keeps 1rem to the window's edge.
        await expect
          .poll(async () => {
            const box = await button.boundingBox();
            return box ? box.x + box.width : Number.POSITIVE_INFINITY;
          })
          .toBeLessThanOrEqual(width - 16);
      }
    }
  });

  test("再发一个同样的：/new?from= 照自己发过的红包填好，口令空着，黑名单连同 ID 带上", async ({
    page,
  }) => {
    await mockSession(page, viewer);
    await mockMerchants(page, [merchant]);
    const sent = await mockCreate(page);
    const blocked = [
      { username: "XiaoMan", linuxDoId: "730001" },
      { username: "newcomer", linuxDoId: null },
    ];
    const input = {
      ...emptyActivityInput(),
      title: "周末红包",
      passwords: ["旧口令2026"],
      merchantId,
      money: { mode: "fixed", totalAmount: "0.30", count: 3 },
      beforeInfo: "周末快乐",
      blocked,
    } satisfies CreateActivityInput["activity"];
    await page.route(`**/api/me/activities/${createdId}`, (route) =>
      route.fulfill({
        json: {
          activity: {
            ...managed(input),
            status: "active",
            openedAt: new Date().toISOString(),
          },
        },
      }),
    );
    await openApp(page, `/new?from=${createdId}`);
    await expect(
      page.getByRole("button", { name: /^固定均分/ }),
    ).toHaveAttribute("aria-pressed", "true");
    await page.getByRole("button", { name: "下一步" }).click();
    await expect(page.locator("#hb-fixed-unit")).toHaveValue("0.10");
    await expect(page.locator("#hb-fixed-count")).toHaveValue("3");
    await page.locator("#hb-fixed-count").press("Enter");
    await expect(page.getByLabel("口令 1")).toHaveValue("");
    await page.getByLabel("口令 1").fill("新口令2026");
    await page.getByLabel("口令 1").press("Enter");
    await expect(page.locator("#hb-title")).toHaveValue("周末红包");
    await page.getByRole("button", { name: "存草稿" }).first().click();
    await expect.poll(() => sent.length).toBe(1);
    expect(sent[0]?.activity.blocked).toEqual(blocked);
  });
});

// 发出 (docs/redesign/05 §12b): the form becomes the letter, the cover comes
// down over it, and 分享 opens by itself, once.
test.describe("发出", () => {
  /**
   * mockCreate, and a server that opens what was saved. `lost`: it opened,
   * and more happened to it, but no answer came; to the first `unread`
   * reads after it neither.
   */
  async function mockSend(
    page: Page,
    refuse = false,
    { lost = false, unread = 0 } = {},
  ) {
    let opened: ManagedActivity | null = null;
    const sent = await mockCreate(page);
    await page.route(`**/api/me/merchants/${merchantId}`, (route) =>
      route.fulfill({ json: { merchant } }),
    );
    await page.route(`**/api/me/activities/${createdId}/open`, (route) => {
      const input = sent[0]?.activity;
      if (refuse || !input)
        return route.fulfill({
          status: 409,
          json: { error: { code: "INSUFFICIENT_FUNDS", message: "" } },
        });
      opened = {
        ...managed(input),
        status: "active",
        version: lost ? 5 : 2,
        openedAt: new Date().toISOString(),
        deadlineAt: new Date(Date.now() + 3_600_000).toISOString(),
      };
      return lost
        ? route.abort()
        : route.fulfill({ json: { activity: opened } });
    });
    let failing = unread;
    await page.route(`**/api/me/activities/${createdId}`, (route) => {
      if (!opened) return route.fallback();
      if (failing > 0) {
        failing -= 1;
        return route.abort();
      }
      return route.fulfill({ json: { activity: opened } });
    });
    // Its sender's own reads: a real 401 would clear the page as signed out.
    await page.route(`**/api/activities/${createdId}/participation`, (route) =>
      route.fulfill({ json: { claim: null, registration: null } }),
    );
    await page.route(`**/api/me/activities/${createdId}/claims*`, (route) =>
      route.fulfill({ json: { items: [], nextCursor: null } }),
    );
    await page.route(`**/api/activities/${createdId}`, (route) =>
      opened
        ? route.fulfill({
            json: {
              activity: {
                id: createdId,
                title: opened.title,
                rewardType: "ldc",
                participationMode: "password",
                status: "active",
                author: opened.author,
                forceDedicated: false,
                topicUrl: null,
                openedAt: opened.openedAt,
                deadlineAt: opened.deadlineAt,
                quantity: { mode: "exact", total: 3, claimed: 0, remaining: 3 },
                beforeInfo: "",
              },
            },
          })
        : route.fallback(),
    );
  }

  /** Counts the film's layers, and how often 分享 came, from now on. */
  async function watch(page: Page) {
    await page.evaluate(() => {
      const seen = { films: 0, shares: 0 };
      (window as unknown as { hbSent: typeof seen }).hbSent = seen;
      new MutationObserver((records) => {
        for (const node of records.flatMap((record) => [...record.addedNodes]))
          if (node instanceof HTMLElement) {
            if (node.matches(".hb-send:not(.hb-send-over)")) seen.films += 1;
            if (
              node.matches("[role=dialog]") ||
              node.querySelector("[role=dialog]")
            )
              seen.shares += 1;
          }
      }).observe(document.body, { childList: true, subtree: true });
    });
    return () =>
      page.evaluate(
        () =>
          (window as unknown as { hbSent: { films: number; shares: number } })
            .hbSent,
      );
  }

  async function filled(page: Page) {
    await mockSession(page, viewer);
    await mockMerchants(page, [merchant]);
    await openApp(page, "/new");
    await fillRandom(page);
  }
  const send = (page: Page) =>
    page
      .getByRole("button", { name: "保存并开放", exact: true })
      .first()
      .click();
  const share = (page: Page) => page.getByRole("dialog", { name: "分享红包" });
  const path = `/🧧/${encodeActivityEmoji(createdId)}`;

  test("保存并开放成功：红包皮盖下来，自己打开分享一次；返回关掉它，留在红包页，再返回和刷新都不再打开", async ({
    page,
  }) => {
    await mockSend(page);
    await filled(page);
    const seen = await watch(page);
    await send(page);
    await expect(share(page)).toBeVisible();
    await expectPath(page, path);
    expect(await seen()).toEqual({ films: 1, shares: 1 });
    // Nothing of it is left on the page.
    await expect(page.locator(".hb-send")).toHaveCount(0);
    // The keyboard is in the dialog; closed, on 分享.
    expect(
      await share(page).evaluate((dialog) =>
        dialog.contains(document.activeElement),
      ),
    ).toBe(true);
    await page.goBack();
    await expect(share(page)).toBeHidden();
    await expectPath(page, path);
    await expect(page.locator("#share-button")).toBeFocused();
    await page.reload();
    await expect(page.locator("#share-button")).toBeVisible();
    // Longer than the film: it would have come by now.
    await page.waitForTimeout(2_000);
    await expect(page.getByRole("dialog")).toHaveCount(0);
    await page.goBack();
    await expectPath(page, "/new");
    await expect(page.getByRole("dialog")).toHaveCount(0);
  });

  test("开放了但没收到回答，读到时版本已经又变了：照样当开放了", async ({
    page,
  }) => {
    await mockSend(page, false, { lost: true });
    await filled(page);
    await send(page);
    await expect(share(page)).toBeVisible();
    await expectPath(page, path);
    await expect(page.getByText("开放没有完成")).toHaveCount(0);
  });

  test("开放和之后的读取都没收到回答：说可能已经开放了，不说草稿还在", async ({
    page,
  }) => {
    await mockSend(page, false, { lost: true, unread: 1 });
    await filled(page);
    await send(page);
    await expect(
      page
        .getByText(
          "没有收到回答，可能已经开放了。请刷新看看，还没开放就再点一次。",
        )
        .last(),
    ).toBeVisible();
    await expect(page.getByText("草稿已保存")).toHaveCount(0);
  });

  test("点一下直接到分享，那一下不点到页面上的东西", async ({ page }) => {
    await mockSend(page);
    await filled(page);
    await send(page);
    await page.locator(".hb-send").first().waitFor({ state: "attached" });
    // Where the cover's title is: nothing there may take it.
    await page.mouse.click(400, 200);
    await expect(share(page)).toBeVisible();
    await expect(page.locator(".hb-send")).toHaveCount(0);
    await expect(page.getByRole("dialog")).toHaveCount(1);
  });

  test("减少动态效果：不演，直接打开分享", async ({ page }) => {
    await page.emulateMedia({ reducedMotion: "reduce" });
    await mockSend(page);
    await filled(page);
    const seen = await watch(page);
    await send(page);
    await expect(share(page)).toBeVisible();
    expect(await seen()).toEqual({ films: 0, shares: 1 });
  });

  test("中途返回：停下，不打开分享", async ({ page }) => {
    await mockSend(page);
    await filled(page);
    await send(page);
    await page.locator(".hb-send").first().waitFor({ state: "attached" });
    await page.goBack();
    await expectPath(page, "/new");
    await page.waitForTimeout(2_000);
    await expect(page.locator(".hb-send")).toHaveCount(0);
    await expect(page.getByRole("dialog")).toHaveCount(0);
  });

  for (const [name, refuse, button] of [
    ["存草稿", false, "存草稿"],
    ["开放失败", true, "保存并开放"],
  ] as const)
    test(`${name}：不演，也不打开分享`, async ({ page }) => {
      await mockSend(page, refuse);
      await filled(page);
      const seen = await watch(page);
      await page
        .getByRole("button", { name: button, exact: true })
        .first()
        .click();
      await expect
        .poll(() => decodeURIComponent(new URL(page.url()).pathname))
        .toContain(path);
      await page.waitForTimeout(2_000);
      expect(await seen()).toEqual({ films: 0, shares: 0 });
    });
});
