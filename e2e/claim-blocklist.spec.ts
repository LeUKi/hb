import { expect, type Page, test } from "@playwright/test";
import {
  type CreateActivityInput,
  emptyActivityInput,
  encodeActivityEmoji,
  type ManagedActivity,
} from "../packages/contracts/src";
import {
  expectPath,
  mockSession,
  omniboxInput,
  openApp,
  shown,
  viewer,
} from "./support/app";

// 黑名单 (docs/claim-blocklist-design.md §4, §3): filled in 更多设置 by the
// 红包's sender, and what someone on it is told when they press the seal.

const id = "66666666-7777-4888-9999-aaaaaaaaaaaa";
const path = `/🧧/${encodeActivityEmoji(id)}`;
const now = Date.now();
const iso = (ms: number) => new Date(ms).toISOString();

type Input = CreateActivityInput["activity"];

const input = (more: Partial<Input> = {}): Input => ({
  ...emptyActivityInput(),
  title: "老朋友的红包",
  funding: "balance",
  merchantId: "",
  passwords: ["表单口令2026"],
  money: { mode: "fixed", totalAmount: "0.30", count: 3 },
  ...more,
});

function managed(
  config: Input,
  status: ManagedActivity["status"],
): ManagedActivity {
  return {
    id,
    title: config.title,
    rewardType: "ldc",
    participationMode: config.participationMode ?? "password",
    forceDedicated: config.forceDedicated,
    status,
    version: 3,
    createdAt: iso(now - 600_000),
    openedAt: status === "draft" ? null : iso(now - 600_000),
    deadlineAt: null,
    topicUrl: null,
    totalCount: 3,
    claimedCount: 1,
    author: {
      id: viewer.id,
      username: viewer.username,
      displayName: viewer.displayName,
      avatarUrl: null,
    },
    config,
  };
}

const people = [
  {
    linuxDoId: "730001",
    username: "XiaoMan",
    displayName: "小满",
    avatarUrl: null,
  },
  {
    linuxDoId: "730002",
    username: "XiaoHong",
    displayName: "小红",
    avatarUrl: null,
  },
];

/** Who a name is here: 小满 and 小红 have been, the others have not. */
async function mockPeople(page: Page) {
  const found = (name: string | null) =>
    people.find((person) => person.username.toLowerCase() === name) ?? null;
  await page.route("**/api/people?**", (route) =>
    route.fulfill({
      json: {
        person: found(
          new URL(route.request().url()).searchParams.get("username"),
        ),
      },
    }),
  );
  await page.route("**/api/people/batch?**", (route) =>
    route.fulfill({
      json: {
        people: new URL(route.request().url()).searchParams
          .getAll("username")
          .flatMap((name) => found(name) ?? []),
      },
    }),
  );
}

/** The sender's 红包 on 📝 (or /new's saved draft); keeps what each save sent. */
async function mockSender(
  page: Page,
  activity: ManagedActivity = managed(input(), "draft"),
  /** What the server keeps of a save's input. */
  kept: (config: Input) => Input = (config) => config,
) {
  await mockSession(page, { ...viewer, balance: true });
  await page.route("**/api/me/balance/hongbao", (route) =>
    route.fulfill({
      json: { enabled: true, available: true, availableMinor: 10_000 },
    }),
  );
  await page.route("**/api/me/merchants", (route) =>
    route.fulfill({
      json: {
        items: [],
        nextCursor: null,
        currentMerchantId: null,
        canCreate: true,
        canSimulate: false,
      },
    }),
  );
  await mockPeople(page);
  const sent: Input[] = [];
  let current = activity;
  const save = (config: Input) => {
    sent.push(config);
    current = {
      ...current,
      version: current.version + 1,
      config: kept(config),
    };
    return { json: { activity: current } };
  };
  await page.route("**/api/activities", (route) =>
    route.request().method() === "POST"
      ? route.fulfill(save(route.request().postDataJSON().activity))
      : route.fallback(),
  );
  await page.route(`**/api/me/activities/${id}`, (route) =>
    route.request().method() === "GET"
      ? route.fulfill({ json: { activity: current } })
      : route.fulfill(save(route.request().postDataJSON().activity)),
  );
  await page.route(`**/api/activities/${id}`, (route) =>
    route.fulfill({
      json: {
        activity: {
          id,
          title: current.title,
          rewardType: "ldc",
          participationMode: current.participationMode,
          status: current.status,
          author: current.author,
          forceDedicated: false,
          topicUrl: null,
          openedAt: current.openedAt,
          deadlineAt: null,
          quantity: { mode: "exact", total: 3, claimed: 1, remaining: 2 },
          beforeInfo: "",
        },
      },
    }),
  );
  return sent;
}

/** Changed elsewhere (another tab, or it ended): 📝 reads it within 15 s. */
async function readAgain(page: Page, activity: ManagedActivity) {
  await page.route(`**/api/me/activities/${id}`, (route) =>
    route.request().method() === "GET"
      ? route.fulfill({ json: { activity } })
      : route.fallback(),
  );
  const read = page.waitForResponse(
    (response) =>
      response.url().endsWith(`/api/me/activities/${id}`) &&
      response.request().method() === "GET",
  );
  await page.clock.fastForward(16_000);
  await read;
}

/** /new filled up to 起个标题: 固定均分, 0.10 LDC × 3, one 口令. */
async function fillNew(page: Page) {
  await openApp(page, "/new");
  await page
    .getByRole("button", { name: /^固定均分/ })
    .first()
    .click();
  await page.locator("#hb-fixed-unit").fill("0.10");
  await page.locator("#hb-fixed-count").fill("3");
  await page.keyboard.press("Enter");
  await page.getByLabel("口令 1").fill("表单口令2026");
  await page.keyboard.press("Enter");
  await expect(page.locator("#hb-title")).toBeVisible();
}

/** 更多设置 and its 黑名单. */
async function openSettings(page: Page) {
  await page.getByRole("button", { name: /更多设置/ }).click();
  const sheet = page.getByRole("dialog", { name: "更多设置" });
  await expect(sheet).toBeVisible();
  return { sheet, blocked: sheet.getByRole("region", { name: "黑名单" }) };
}

test.describe("黑名单：发红包的人", () => {
  test("草稿：一个个加，也能批量加；没来过的写明可能拦不住；存下的输入带上，查到的带 ID；怎么领那一行写几人", async ({
    page,
  }) => {
    const sent = await mockSender(page);
    await fillNew(page);
    const { sheet, blocked } = await openSettings(page);
    await expect(blocked).toContainText(
      "填 LINUX DO 用户名，最多 100 人。这些人不能领这个红包，来领的时候会知道自己在黑名单里。名单只有你看得到。",
    );
    const field = blocked.getByLabel("黑名单", { exact: true });
    await field.fill("@xiaoman");
    await expect(blocked).toContainText("小满 @XiaoMan");
    await field.press("Enter");
    await expect(
      blocked.getByRole("button", { name: "去掉 @XiaoMan" }),
    ).toBeVisible();
    await field.fill("newcomer");
    await expect(blocked).toContainText(
      "本站没有这个用户名的记录，先按用户名拦。对方改过用户名的话，可能拦不住。",
    );
    await blocked.getByRole("button", { name: "添加", exact: true }).click();
    await field.fill("xiaoman");
    await expect(blocked).toContainText("已经加过了。");
    await field.fill("");

    await blocked.getByRole("button", { name: "批量导入" }).click();
    const batch = page.getByRole("dialog", { name: "批量导入到黑名单" });
    await batch
      .getByLabel("用户名")
      .fill("@XiaoHong, third\nhttps://linux.do/u/xiaoman");
    await expect(batch).toContainText(
      "灰色的 1 人在本站没有记录，先按用户名拦。改过用户名的人可能拦不住。",
    );
    await expect(batch).toContainText("已经加过的 1 人不再加。");
    await batch.getByRole("button", { name: "添加 2 人" }).click();
    await expect(batch).toBeHidden();
    await expect(blocked.getByRole("button", { name: /^去掉 @/ })).toHaveCount(
      4,
    );
    await sheet.getByRole("button", { name: "完成" }).click();
    await expect(sheet).toBeHidden();
    await expect(page.locator("#hb-quiet-more")).toContainText("黑名单 4 人");
    await page.getByRole("button", { name: /^第 3 步/ }).click();
    await expect(page.locator("#hb-quiet-scope")).toContainText(
      "领取范围：所有人 · 黑名单 4 人",
    );
    await page.getByRole("button", { name: "下一步" }).first().click();
    await page.getByRole("button", { name: "存草稿" }).first().click();
    await expectPath(page, path);
    expect(sent).toHaveLength(1);
    expect(sent[0]?.blocked).toEqual([
      { username: "XiaoMan", linuxDoId: "730001" },
      { username: "newcomer", linuxDoId: null },
      { username: "XiaoHong", linuxDoId: "730002" },
      { username: "third", linuxDoId: null },
    ]);
    expect(sent[0]?.scope).toBeUndefined();
  });

  test("草稿：同一个人既是指定的人又在黑名单里，标红，存不了；从一边去掉以后能存", async ({
    page,
  }) => {
    const sent = await mockSender(page);
    await fillNew(page);
    const { sheet, blocked } = await openSettings(page);
    const scope = sheet.getByRole("region", { name: "领取范围" });
    await scope.getByRole("button", { name: /^限定/ }).click();
    for (const list of [
      scope.getByLabel("指定的人"),
      blocked.getByLabel("黑名单", { exact: true }),
    ]) {
      await list.fill("xiaoman");
      await expect(sheet).toContainText("小满 @XiaoMan");
      await list.press("Enter");
      await expect(list).toHaveValue("");
    }
    const problem = "@XiaoMan 也在“指定的人”里，从其中一边去掉才能保存。";
    await expect(blocked).toContainText(problem);
    await sheet.getByRole("button", { name: "完成" }).click();
    await expect(sheet).toBeHidden();
    await expect(page.locator("#hb-quiet-more")).toContainText(problem);
    await page.getByRole("button", { name: "存草稿" }).first().click();
    await expect(shown(page, /1 处要改/).first()).toBeVisible();
    expect(sent).toHaveLength(0);

    // The line it is said on opens the panel at 黑名单.
    await page.locator("#hb-quiet-more").click();
    await blocked.getByRole("button", { name: "去掉 @XiaoMan" }).click();
    await expect(blocked).not.toContainText(problem);
    await sheet.getByRole("button", { name: "完成" }).click();
    await page.getByRole("button", { name: "存草稿" }).first().click();
    await expectPath(page, path);
    expect(sent).toHaveLength(1);
    expect(sent[0]?.blocked).toBeUndefined();
    expect(sent[0]?.scope).toEqual({
      users: [{ username: "XiaoMan", linuxDoId: null }],
    });
  });

  test("进行中：没有领取范围，有黑名单，写明保存后马上生效；加人、全部去掉都能保存", async ({
    page,
  }) => {
    const sent = await mockSender(
      page,
      managed(
        input({
          // 小红 under the name she had then, and someone else who had 小满's.
          scope: {
            users: [
              { username: "OldHong", linuxDoId: "730002" },
              { username: "XiaoMan", linuxDoId: "730009" },
            ],
          },
        }),
        "active",
      ),
    );
    await openApp(page, `${path}/📝`);
    await page.getByText("进行中", { exact: true }).first().hover();
    await expect(
      shown(
        page,
        "开放后还能改标题、关联帖子、加入红包广场、说明、数量展示和领取前人机验证，还能改黑名单、添加口令。",
      ),
    ).toBeVisible();
    const { sheet, blocked } = await openSettings(page);
    await expect(sheet.getByRole("region", { name: "领取范围" })).toHaveCount(
      0,
    );
    await expect(blocked).toContainText(
      "保存后马上生效。已经领到的人不受影响。",
    );
    const field = blocked.getByLabel("黑名单", { exact: true });
    for (const name of ["xiaoman", "xiaohong"]) {
      await field.fill(name);
      await expect(blocked.locator(".loading-sheen")).toHaveCount(0);
      await expect(blocked).toContainText(
        name === "xiaoman" ? "小满 @XiaoMan" : "小红 @XiaoHong",
      );
      await field.press("Enter");
      await expect(field).toHaveValue("");
    }
    // Named in its range, which is fixed by now: said, not refused.
    await expect(blocked).toContainText(
      "“指定的人”里有 1 人也在黑名单里，这些人不能领。红包页上的领取范围仍然写着他们。",
    );
    await sheet.getByRole("button", { name: "完成" }).click();
    await expect(sheet).toBeHidden();
    await page.getByRole("button", { name: /^第 3 步/ }).click();
    await expect(page.getByText("领取范围：仅限 指定的 2 人")).toBeVisible();
    await expect(page.getByText(/ · 黑名单 2 人$/)).toHaveCount(0);
    await page.getByRole("button", { name: "保存修改" }).click();
    await expect.poll(() => sent.length).toBe(1);
    expect(sent[0]?.blocked).toEqual([
      { username: "XiaoMan", linuxDoId: "730001" },
      { username: "XiaoHong", linuxDoId: "730002" },
    ]);

    await page.reload();
    const again = await openSettings(page);
    for (const name of ["XiaoMan", "XiaoHong"])
      await again.blocked
        .getByRole("button", { name: `去掉 @${name}` })
        .click();
    await again.sheet.getByRole("button", { name: "完成" }).click();
    await page.getByRole("button", { name: "保存修改" }).click();
    await expect.poll(() => sent.length).toBe(2);
    expect(sent[1]?.blocked).toEqual([]);
  });

  test("保存时才认出来的人：不重新打开再存一次，带的是记下的 ID", async ({
    page,
  }) => {
    const sent = await mockSender(
      page,
      managed(input(), "active"),
      (config) => ({
        ...config,
        blocked: config.blocked?.map((user) =>
          user.username === "newcomer"
            ? { username: "NewComer", linuxDoId: "730009" }
            : user,
        ),
      }),
    );
    await openApp(page, `${path}/📝`);
    const first = await openSettings(page);
    const unknown = "本站没有这个用户名的记录，按用户名拦";
    const field = first.blocked.getByLabel("黑名单", { exact: true });
    await field.fill("newcomer");
    await expect(first.blocked).toContainText("先按用户名拦");
    await field.press("Enter");
    await expect(first.blocked.getByTitle(unknown)).toHaveCount(1);
    await first.sheet.getByRole("button", { name: "完成" }).click();
    await expect(first.sheet).toBeHidden();
    await page.getByRole("button", { name: "保存修改" }).click();
    await expect.poll(() => sent.length).toBe(1);
    expect(sent[0]?.blocked).toEqual([
      { username: "newcomer", linuxDoId: null },
    ]);

    await expect(shown(page, "已保存修改").first()).toBeVisible();
    const again = await openSettings(page);
    await expect(
      again.blocked.getByRole("button", { name: "去掉 @NewComer" }),
    ).toBeVisible();
    await expect(again.blocked.getByTitle(unknown)).toHaveCount(0);
    await again.blocked.getByLabel("黑名单", { exact: true }).fill("xiaoman");
    await expect(again.blocked).toContainText("小满 @XiaoMan");
    await again.blocked
      .getByRole("button", { name: "添加", exact: true })
      .click();
    await again.sheet.getByRole("button", { name: "完成" }).click();
    await expect(again.sheet).toBeHidden();
    await page.getByRole("button", { name: "保存修改" }).click();
    await expect.poll(() => sent.length).toBe(2);
    expect(sent[1]?.blocked).toEqual([
      { username: "NewComer", linuxDoId: "730009" },
      { username: "XiaoMan", linuxDoId: "730001" },
    ]);
  });

  test("开着编辑页时黑名单在别处改过：只改标题再保存，不把它改回去", async ({
    page,
  }) => {
    const sent = await mockSender(page, managed(input(), "active"));
    await page.clock.install();
    await openApp(page, `${path}/📝`);
    const blocked = [{ username: "XiaoMan", linuxDoId: "730001" }];
    await readAgain(page, managed(input({ blocked }), "active"));
    await page.getByRole("button", { name: /^第 4 步/ }).click();
    await page.locator("#hb-title").fill("改过的标题");
    await page.getByRole("button", { name: "保存修改" }).click();
    await expect.poll(() => sent.length).toBe(1);
    expect(sent[0]?.title).toBe("改过的标题");
    expect(sent[0]?.blocked).toEqual(blocked);
  });

  test("改了黑名单还没保存，红包就结束了：列出的是存下的那份，也不再算没保存的修改", async ({
    page,
  }) => {
    const config = input({
      blocked: [{ username: "XiaoMan", linuxDoId: "730001" }],
    });
    await mockSender(page, managed(config, "active"));
    await page.clock.install();
    await openApp(page, `${path}/📝`);
    const { sheet, blocked } = await openSettings(page);
    await blocked.getByRole("button", { name: "去掉 @XiaoMan" }).click();
    const field = blocked.getByLabel("黑名单", { exact: true });
    await field.fill("xiaohong");
    await expect(blocked).toContainText("小红 @XiaoHong");
    await field.press("Enter");
    await expect(
      blocked.getByRole("button", { name: "去掉 @XiaoHong" }),
    ).toBeVisible();
    await readAgain(page, managed(config, "ended"));
    await expect(blocked).toContainText("红包已经结束，黑名单不能再修改。");
    await expect(blocked).toContainText("@XiaoMan");
    await expect(blocked).not.toContainText("@XiaoHong");
    await sheet.getByRole("button", { name: "完成" }).click();
    await expect(page.locator("#hb-quiet-settings")).toContainText(
      "黑名单 1 人",
    );
    await expect(
      page.getByRole("button", { name: "保存修改" }).first(),
    ).toHaveAttribute("aria-disabled", "true");
  });

  test("已结束：有黑名单的只列出人，不能改；没有的没有这一项", async ({
    page,
  }) => {
    await mockSender(
      page,
      managed(
        input({ blocked: [{ username: "XiaoMan", linuxDoId: "730001" }] }),
        "ended",
      ),
    );
    await openApp(page, `${path}/📝`);
    const { sheet, blocked } = await openSettings(page);
    await expect(blocked).toContainText("@XiaoMan");
    await expect(blocked).toContainText("红包已经结束，黑名单不能再修改。");
    await expect(blocked.getByRole("textbox")).toHaveCount(0);
    await expect(blocked.getByRole("button")).toHaveCount(0);
    await sheet.getByRole("button", { name: "完成" }).click();
    await expect(sheet).toBeHidden();

    await mockSender(page, managed(input(), "ended"));
    await page.reload();
    const none = await openSettings(page);
    await expect(
      none.sheet.getByRole("region", { name: "关联帖子" }),
    ).toBeVisible();
    await expect(none.blocked).toHaveCount(0);
  });
});

const hongbao = {
  id,
  title: "老朋友的红包",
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
  reward: { mode: "fixed", totalAmount: "0.50", unitAmount: "0.10", count: 5 },
  beforeInfo: "",
  paymentMode: "simulation",
  rosterPreview: [],
};

/** Someone else's 红包; its claims are refused as 黑名单 and counted. */
async function mockHongbao(
  page: Page,
  more: Record<string, unknown>,
  /** Their participation says so already. */
  known: () => boolean,
) {
  const claims: unknown[] = [];
  let reads = 0;
  await page.route(`**/api/activities/${id}**`, (route) => {
    const rest = new URL(route.request().url()).pathname.slice(
      `/api/activities/${id}`.length,
    );
    if (rest === "/claim" && route.request().method() === "POST") {
      claims.push(route.request().postDataJSON());
      return route.fulfill({
        status: 403,
        json: {
          error: {
            code: "CLAIM_BLOCKED",
            message: "你在这个红包的黑名单里，不能领取。",
          },
        },
      });
    }
    if (rest === "")
      return route.fulfill({ json: { activity: { ...hongbao, ...more } } });
    if (rest.startsWith("/participation")) {
      reads++;
      return route.fulfill({
        json: {
          claim: null,
          registration: null,
          ...(known() ? { blocked: true } : {}),
        },
      });
    }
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
  return { claims, reads: () => reads };
}

test.describe("黑名单：被拦的人", () => {
  test("点印章：说在黑名单里，不说领取范围，没有重新登录，不发领取请求；同时重读一次自己的情况，去掉以后再按就不再拦", async ({
    page,
  }) => {
    await mockSession(page, { ...viewer, trustLevel: 1 });
    let blocked = true;
    // Outside its range as well: the 黑名单 is what is said.
    const { claims, reads } = await mockHongbao(
      page,
      { scope: { levels: [3, 4] } },
      () => blocked,
    );
    const read = page.waitForResponse(/\/participation/);
    await openApp(page, path);
    await read;
    const before = reads();
    const again = page.waitForResponse(/\/participation/);
    blocked = false;
    await page.getByRole("button", { name: "领取红包" }).click();
    const dialog = page.getByRole("dialog", { name: "你不能领这个红包" });
    await expect(dialog).toContainText(
      "你（@viewer）在这个红包的黑名单里。黑名单由红包作者设置。",
    );
    await expect(dialog).not.toContainText("信任等级");
    await expect(dialog.getByRole("button", { name: "重新登录" })).toHaveCount(
      0,
    );
    await again;
    expect(reads()).toBe(before + 1);
    expect(claims).toHaveLength(0);
    await dialog.getByRole("button", { name: "知道了" }).click();
    await expect(dialog).toBeHidden();
    // Taken off it meanwhile: the next press asks the range, as ever.
    await page.getByRole("button", { name: "领取红包" }).click();
    await expect(
      page.getByRole("dialog", { name: "这个红包只有部分人能领" }),
    ).toBeVisible();
    expect(reads()).toBe(before + 1);
  });

  test("限时开奖：写的是不能报名", async ({ page }) => {
    await mockSession(page, viewer);
    const { claims } = await mockHongbao(
      page,
      {
        reward: {
          mode: "timed_draw",
          totalAmount: "0.50",
          count: 5,
          participantLimit: null,
          distributeFullPool: true,
        },
        draw: {
          state: "waiting",
          registeredCount: 2,
          participantLimit: null,
          deadlineAt: iso(now + 3_600_000),
        },
      },
      () => true,
    );
    const read = page.waitForResponse(/\/participation/);
    await openApp(page, path);
    await read;
    await page.getByRole("button", { name: "报名", exact: true }).click();
    await expect(
      page.getByRole("dialog", { name: "你不能报名这个红包" }),
    ).toContainText("你（@viewer）在这个红包的黑名单里。");
    expect(claims).toHaveLength(0);
  });

  test("输口令被服务端退回：弹同一个说明", async ({ page }) => {
    await mockSession(page, viewer);
    const { claims } = await mockHongbao(
      page,
      { participationMode: "password" },
      () => claims.length > 0,
    );
    await openApp(page, path);
    await page.getByRole("button", { name: "输入口令领取" }).click();
    await omniboxInput(page).fill("表单口令2026");
    await omniboxInput(page).press("Enter");
    await expect(
      page.getByRole("dialog", { name: "你不能领这个红包" }),
    ).toContainText("你（@viewer）在这个红包的黑名单里。");
    expect(claims).toHaveLength(1);
  });
});
